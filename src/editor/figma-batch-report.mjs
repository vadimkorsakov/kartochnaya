import { BATCH_LIMITS } from './figma-batch-container.mjs';
import { BATCH_DOC_STATUS, BATCH_HISTORY_VERSION } from './figma-batch-history.mjs';

export const MAX_FIGMA_REPORT_BYTES = 2 * 1024 * 1024;
const VALID_JOB_STATUSES = new Set(['completed', 'partial', 'cancelled', 'stopped-on-error', 'failed']);
const VALID_OUTCOMES = new Set(['imported', 'skipped', 'failed', 'pending', 'cancelled']);

export class BatchReportError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'BatchReportError';
    this.code = code;
    this.detail = detail;
  }
}

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mapOutcomeToDocStatus(outcome, reason) {
  if (outcome === 'imported') return BATCH_DOC_STATUS.IMPORTED;
  if (outcome === 'skipped') {
    // Only an explicit `exact-duplicate` confirms that this exact revision is already in Figma.
    if (reason === 'exact-duplicate') return BATCH_DOC_STATUS.SKIPPED;
    // `existing-document-skipped` means Figma only has an older revision; the new revision was NOT imported.
    if (reason === 'existing-document-skipped') return BATCH_DOC_STATUS.SKIPPED_EXISTING;
    // Conservative fallback when skip reason is absent or ambiguous.
    return BATCH_DOC_STATUS.UNKNOWN;
  }
  if (outcome === 'failed') return BATCH_DOC_STATUS.FAILED;
  return BATCH_DOC_STATUS.UNKNOWN;
}

function formatDocDiagnosticsSummary(diagnostics) {
  if (!Array.isArray(diagnostics) || !diagnostics.length) return '';
  return diagnostics
    .slice(0, 5)
    .map(d => (d && typeof d.code === 'string' ? d.code : 'diagnostic'))
    .join(', ');
}

export function parseAndValidateFigmaReport(rawInput, history, options = {}) {
  let raw;
  if (typeof rawInput === 'string') {
    if (rawInput.length === 0 || rawInput.length > MAX_FIGMA_REPORT_BYTES) {
      throw new BatchReportError('report.size', 'Размер файла отчёта превышает 2 МиБ или файл пуст.');
    }
    try {
      raw = JSON.parse(rawInput);
    } catch {
      throw new BatchReportError('report.json', 'Не удалось прочитать JSON-отчёт плагина Figma.');
    }
  } else if (rawInput instanceof Uint8Array) {
    if (rawInput.byteLength === 0 || rawInput.byteLength > MAX_FIGMA_REPORT_BYTES) {
      throw new BatchReportError('report.size', 'Размер файла отчёта превышает 2 МиБ или файл пуст.');
    }
    try {
      raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawInput));
    } catch {
      throw new BatchReportError('report.json', 'Не удалось декодировать JSON-отчёт плагина Figma.');
    }
  } else {
    raw = rawInput;
  }

  if (!isPlainRecord(raw)) {
    throw new BatchReportError('report.format', 'Отчёт должен быть JSON-объектом.');
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    throw new BatchReportError('report.version', 'Неподдерживаемая версия отчёта плагина.', String(raw.schemaVersion));
  }
  if (typeof raw.jobId !== 'string' || !raw.jobId.trim() || raw.jobId.length > 200) {
    throw new BatchReportError('report.job-id', 'В отчёте отсутствует корректный идентификатор задания jobId.');
  }
  if (typeof raw.projectId !== 'string' || !raw.projectId.trim() || raw.projectId.length > 200) {
    throw new BatchReportError('report.project-id', 'В отчёте отсутствует идентификатор проекта projectId.');
  }
  if (!VALID_JOB_STATUSES.has(raw.status)) {
    throw new BatchReportError('report.status', 'Недопустимый итоговый статус задания в отчёте.', String(raw.status));
  }
  if (!Array.isArray(raw.documents) || raw.documents.length === 0 || raw.documents.length > BATCH_LIMITS.documents) {
    throw new BatchReportError('report.documents', 'В отчёте отсутствует корректный список документов.');
  }

  const expectedSourceKind = options?.expectedSourceKind === 'cloud' || options?.expectedSourceKind === 'local'
    ? options.expectedSourceKind
    : null;
  const expectedProjectPrefix = typeof options?.expectedProjectPrefix === 'string' && options.expectedProjectPrefix
    ? options.expectedProjectPrefix
    : null;
  const expectedProjectIdOpt = typeof options?.expectedProjectId === 'string' && options.expectedProjectId
    ? options.expectedProjectId
    : null;

  if (expectedProjectPrefix && !raw.projectId.startsWith(expectedProjectPrefix)) {
    throw new BatchReportError(
      'report.scope-mismatch',
      'Отчёт принадлежит другому облачному аккаунту или источнику.',
      raw.projectId,
    );
  }
  if (expectedProjectIdOpt && raw.projectId !== expectedProjectIdOpt) {
    throw new BatchReportError(
      'report.project-mismatch',
      'Проект в отчёте не совпадает с выбранным проектом.',
      `${raw.projectId} !== ${expectedProjectIdOpt}`,
    );
  }

  const jobs = Array.isArray(history?.jobs) ? history.jobs : [];
  const targetJob = jobs.find(job => job.jobId === raw.jobId);
  if (!targetJob) {
    throw new BatchReportError(
      'report.job-unknown',
      `Задание ${raw.jobId} не найдено в локальном журнале выгрузок.`,
      raw.jobId,
    );
  }
  const jobSourceKind = targetJob.sourceKind === 'cloud' ? 'cloud' : 'local';
  if (expectedSourceKind && jobSourceKind !== expectedSourceKind) {
    throw new BatchReportError(
      'report.scope-mismatch',
      'Отчёт относится к другому источнику выгрузки.',
      `${jobSourceKind} !== ${expectedSourceKind}`,
    );
  }
  const expectedJobProjectId = targetJob.archiveProjectId || targetJob.projectId;
  if (expectedJobProjectId !== raw.projectId) {
    throw new BatchReportError(
      'report.project-mismatch',
      'Проект в отчёте не совпадает с проектом исходной выгрузки.',
      `${raw.projectId} !== ${expectedJobProjectId}`,
    );
  }

  const seenIndices = new Set();
  const normalizedDocs = [];
  for (let i = 0; i < raw.documents.length; i++) {
    const entry = raw.documents[i];
    if (!isPlainRecord(entry)) {
      throw new BatchReportError('report.doc-entry', `Некорректная запись документа #${i + 1}.`);
    }
    if (!Number.isSafeInteger(entry.docIndex) || entry.docIndex < 0) {
      throw new BatchReportError('report.doc-index', `Отсутствует или некорректен docIndex в записи #${i + 1}.`);
    }
    if (seenIndices.has(entry.docIndex)) {
      throw new BatchReportError('report.duplicate-index', `Повторяющийся docIndex ${entry.docIndex} в отчёте.`);
    }
    seenIndices.add(entry.docIndex);

    const expectedDoc = targetJob.documents.find(d => d.docIndex === entry.docIndex);
    if (!expectedDoc) {
      throw new BatchReportError(
        'report.index-mismatch',
        `docIndex ${entry.docIndex} отсутствует в манифесте задания ${targetJob.jobId}.`,
      );
    }
    if (entry.documentId !== expectedDoc.documentId) {
      throw new BatchReportError(
        'report.document-mismatch',
        `Документ по индексу ${entry.docIndex} не совпадает с журналом выгрузки.`,
        `${String(entry.documentId)} !== ${expectedDoc.documentId}`,
      );
    }
    if (entry.revisionId !== expectedDoc.revisionId) {
      throw new BatchReportError(
        'report.revision-mismatch',
        `Ревизия документа ${expectedDoc.documentId} не совпадает с журналом выгрузки.`,
        `${String(entry.revisionId)} !== ${expectedDoc.revisionId}`,
      );
    }
    if (!VALID_OUTCOMES.has(entry.outcome)) {
      throw new BatchReportError(
        'report.outcome',
        `Недопустимый статус документа ${expectedDoc.documentId} в отчёте.`,
        String(entry.outcome),
      );
    }
    if (entry.reason !== undefined && (typeof entry.reason !== 'string' || entry.reason.length > 100)) {
      throw new BatchReportError(
        'report.reason',
        `Некорректная причина пропуска/действия для документа ${expectedDoc.documentId} в отчёте.`,
      );
    }

    normalizedDocs.push({
      docIndex: entry.docIndex,
      documentId: entry.documentId,
      revisionId: entry.revisionId,
      outcome: entry.outcome,
      reason: entry.reason,
      status: mapOutcomeToDocStatus(entry.outcome, entry.reason),
      diagnosticsSummary: formatDocDiagnosticsSummary(entry.diagnostics),
    });
  }

  return {
    jobId: raw.jobId,
    projectId: raw.projectId,
    status: raw.status,
    documents: normalizedDocs,
  };
}

export function applyFigmaBatchReport(history, validatedReport, appliedAt = new Date().toISOString()) {
  const jobs = Array.isArray(history?.jobs) ? history.jobs : [];
  const byIndex = new Map(validatedReport.documents.map(doc => [doc.docIndex, doc]));
  let appliedCount = 0;
  let unchangedCount = 0;
  const summary = { imported: 0, skipped: 0, skippedExisting: 0, failed: 0, unknown: 0 };
  const retryDocumentIds = [];

  const updatedJobs = jobs.map(job => {
    if (job.jobId !== validatedReport.jobId) return job;
    let jobMutated = job.status !== validatedReport.status;

    const updatedDocs = job.documents.map(doc => {
      const incoming = byIndex.get(doc.docIndex);
      if (!incoming) {
        if (doc.status === BATCH_DOC_STATUS.IMPORTED) summary.imported++;
        else if (doc.status === BATCH_DOC_STATUS.SKIPPED) summary.skipped++;
        else if (doc.status === BATCH_DOC_STATUS.SKIPPED_EXISTING) {
          summary.skippedExisting++;
          retryDocumentIds.push(doc.documentId);
        } else if (doc.status === BATCH_DOC_STATUS.FAILED) {
          summary.failed++;
          retryDocumentIds.push(doc.documentId);
        } else {
          summary.unknown++;
          retryDocumentIds.push(doc.documentId);
        }
        return doc;
      }

      if (incoming.status === BATCH_DOC_STATUS.IMPORTED) summary.imported++;
      else if (incoming.status === BATCH_DOC_STATUS.SKIPPED) summary.skipped++;
      else if (incoming.status === BATCH_DOC_STATUS.SKIPPED_EXISTING) {
        summary.skippedExisting++;
        retryDocumentIds.push(doc.documentId);
      } else if (incoming.status === BATCH_DOC_STATUS.FAILED) {
        summary.failed++;
        retryDocumentIds.push(doc.documentId);
      } else {
        summary.unknown++;
        retryDocumentIds.push(doc.documentId);
      }

      const nextConfirmedAt = (incoming.status === BATCH_DOC_STATUS.IMPORTED || incoming.status === BATCH_DOC_STATUS.SKIPPED)
        ? (doc.confirmedAt || appliedAt)
        : null;
      const changed = doc.status !== incoming.status ||
        doc.diagnosticsSummary !== incoming.diagnosticsSummary ||
        doc.confirmedAt !== nextConfirmedAt;

      if (changed) {
        appliedCount++;
        jobMutated = true;
        return {
          ...doc,
          status: incoming.status,
          diagnosticsSummary: incoming.diagnosticsSummary,
          confirmedAt: nextConfirmedAt,
        };
      }
      unchangedCount++;
      return doc;
    });

    return {
      ...job,
      status: validatedReport.status,
      reportAppliedAt: jobMutated ? appliedAt : (job.reportAppliedAt || appliedAt),
      documents: updatedDocs,
    };
  });

  return {
    history: {
      version: BATCH_HISTORY_VERSION,
      jobs: updatedJobs,
    },
    jobId: validatedReport.jobId,
    projectId: validatedReport.projectId,
    reportStatus: validatedReport.status,
    appliedCount,
    unchangedCount,
    alreadyApplied: appliedCount === 0,
    summary,
    retryDocumentIds: [...new Set(retryDocumentIds)],
  };
}
