export const BATCH_HISTORY_STORAGE_KEY = 'kartochnaya-figma-batch-history-v1';
export const BATCH_HISTORY_VERSION = 1;
export const BATCH_HISTORY_MAX_JOBS = 50;
export const BATCH_HISTORY_MAX_CHARS = 180_000;

export const BATCH_DOC_STATUS = Object.freeze({
  BUILT: 'built',
  DOWNLOADED: 'downloaded',
  IMPORTED: 'imported',
  SKIPPED: 'skipped',
  SKIPPED_EXISTING: 'skipped-existing',
  FAILED: 'failed',
  UNKNOWN: 'unknown',
});

export const BATCH_DOC_STATUS_LABELS = Object.freeze({
  [BATCH_DOC_STATUS.BUILT]: 'Пакет сформирован (импорт в Figma не подтверждён)',
  [BATCH_DOC_STATUS.DOWNLOADED]: 'Файл скачан (импорт в Figma не подтверждён)',
  [BATCH_DOC_STATUS.IMPORTED]: 'Импорт в Figma подтверждён',
  [BATCH_DOC_STATUS.SKIPPED]: 'Подтверждён в Figma (точный дубликат)',
  [BATCH_DOC_STATUS.SKIPPED_EXISTING]: 'Пропущен политикой skip-existing (новая ревизия не выгружена)',
  [BATCH_DOC_STATUS.FAILED]: 'Ошибка импорта в Figma',
  [BATCH_DOC_STATUS.UNKNOWN]: 'Результат импорта неизвестен',
});

export function isConfirmedDocStatus(status) {
  return status === BATCH_DOC_STATUS.IMPORTED || status === BATCH_DOC_STATUS.SKIPPED;
}

const VALID_DOC_STATUSES = new Set(Object.values(BATCH_DOC_STATUS));

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function createEmptyBatchHistory() {
  return { version: BATCH_HISTORY_VERSION, jobs: [] };
}

const HEX_64_RE = /^[a-f0-9]{64}$/;

function sanitizeDocEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.documentId !== 'string' || !entry.documentId) return null;
  const status = VALID_DOC_STATUSES.has(entry.status) ? entry.status : BATCH_DOC_STATUS.UNKNOWN;
  const sourceRevisionId = typeof entry.sourceRevisionId === 'string' && entry.sourceRevisionId
    ? entry.sourceRevisionId.slice(0, 200)
    : undefined;
  const sourceSha256 = typeof entry.sourceSha256 === 'string' && HEX_64_RE.test(entry.sourceSha256)
    ? entry.sourceSha256
    : undefined;
  return {
    docIndex: Number.isInteger(entry.docIndex) && entry.docIndex >= 0 ? entry.docIndex : 0,
    documentId: entry.documentId,
    title: typeof entry.title === 'string' ? entry.title.slice(0, 200) : '',
    kind: entry.kind === 'card' ? 'card' : 'template',
    isSeries: Boolean(entry.isSeries),
    slideCount: Number.isInteger(entry.slideCount) && entry.slideCount > 0 ? entry.slideCount : 1,
    revisionId: typeof entry.revisionId === 'string' ? entry.revisionId.slice(0, 200) : '',
    contentFingerprint: typeof entry.contentFingerprint === 'string' ? entry.contentFingerprint.slice(0, 64) : '',
    ...(sourceRevisionId ? { sourceRevisionId } : {}),
    ...(sourceSha256 ? { sourceSha256 } : {}),
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
    status,
    partIndex: Number.isInteger(entry.partIndex) && entry.partIndex >= 1 ? entry.partIndex : 1,
    diagnosticsSummary: typeof entry.diagnosticsSummary === 'string' ? entry.diagnosticsSummary.slice(0, 300) : '',
    confirmedAt: typeof entry.confirmedAt === 'string' ? entry.confirmedAt : null,
  };
}

function sanitizeJobEntry(job) {
  if (!job || typeof job !== 'object') return null;
  if (typeof job.jobId !== 'string' || !job.jobId || typeof job.projectId !== 'string' || !job.projectId) {
    return null;
  }
  const documents = Array.isArray(job.documents)
    ? job.documents.map(sanitizeDocEntry).filter(Boolean)
    : [];
  if (!documents.length) return null;
  const sourceKind = job.sourceKind === 'cloud' || job.sourceKind === 'local' ? job.sourceKind : undefined;
  const archiveProjectId = typeof job.archiveProjectId === 'string' && job.archiveProjectId
    ? job.archiveProjectId.slice(0, 200)
    : undefined;
  return {
    jobId: job.jobId.slice(0, 200),
    projectId: job.projectId.slice(0, 200),
    ...(archiveProjectId ? { archiveProjectId } : {}),
    ...(sourceKind ? { sourceKind } : {}),
    projectName: typeof job.projectName === 'string' ? job.projectName.slice(0, 200) : '',
    createdAt: typeof job.createdAt === 'string' ? job.createdAt : new Date().toISOString(),
    downloadedAt: typeof job.downloadedAt === 'string' ? job.downloadedAt : null,
    reportAppliedAt: typeof job.reportAppliedAt === 'string' ? job.reportAppliedAt : null,
    groupingMode: job.groupingMode === 'day' || job.groupingMode === 'month' ? job.groupingMode : 'week',
    partIndex: Number.isInteger(job.partIndex) && job.partIndex >= 1 ? job.partIndex : 1,
    partCount: Number.isInteger(job.partCount) && job.partCount >= 1 ? job.partCount : 1,
    fileName: typeof job.fileName === 'string' ? job.fileName.slice(0, 240) : '',
    status: typeof job.status === 'string' ? job.status.slice(0, 40) : BATCH_DOC_STATUS.BUILT,
    documents,
  };
}

function trimHistoryBudget(history) {
  let jobs = history.jobs.slice(-BATCH_HISTORY_MAX_JOBS);
  let serialized = JSON.stringify({ version: BATCH_HISTORY_VERSION, jobs });
  while (serialized.length > BATCH_HISTORY_MAX_CHARS && jobs.length > 1) {
    jobs = jobs.slice(1);
    serialized = JSON.stringify({ version: BATCH_HISTORY_VERSION, jobs });
  }
  if (serialized.length > BATCH_HISTORY_MAX_CHARS) {
    jobs = [];
    serialized = JSON.stringify({ version: BATCH_HISTORY_VERSION, jobs });
  }
  return { history: { version: BATCH_HISTORY_VERSION, jobs }, serialized };
}

export function loadBatchHistory(storage = defaultStorage(), storageKey = BATCH_HISTORY_STORAGE_KEY) {
  if (!storage || typeof storage.getItem !== 'function') return createEmptyBatchHistory();
  try {
    const raw = storage.getItem(storageKey);
    if (!raw || raw.length > BATCH_HISTORY_MAX_CHARS * 2) return createEmptyBatchHistory();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.version !== BATCH_HISTORY_VERSION || !Array.isArray(parsed.jobs)) {
      return createEmptyBatchHistory();
    }
    return {
      version: BATCH_HISTORY_VERSION,
      jobs: parsed.jobs.map(sanitizeJobEntry).filter(Boolean).slice(-BATCH_HISTORY_MAX_JOBS),
    };
  } catch {
    return createEmptyBatchHistory();
  }
}

export function saveBatchHistory(history, storage = defaultStorage(), storageKey = BATCH_HISTORY_STORAGE_KEY) {
  const normalized = {
    version: BATCH_HISTORY_VERSION,
    jobs: Array.isArray(history?.jobs) ? history.jobs.map(sanitizeJobEntry).filter(Boolean) : [],
  };
  const { history: trimmed, serialized } = trimHistoryBudget(normalized);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(storageKey, serialized);
    } catch {
      // If quota is tight, drop older jobs aggressively and retry once.
      const compact = {
        version: BATCH_HISTORY_VERSION,
        jobs: trimmed.jobs.slice(-10),
      };
      try {
        storage.setItem(storageKey, JSON.stringify(compact));
        return compact;
      } catch {
        return trimmed;
      }
    }
  }
  return trimmed;
}

export function recordBuiltJob(history, jobSpec) {
  const base = history?.version === BATCH_HISTORY_VERSION && Array.isArray(history.jobs)
    ? history
    : createEmptyBatchHistory();
  const nextJob = sanitizeJobEntry({
    ...jobSpec,
    status: BATCH_DOC_STATUS.BUILT,
    downloadedAt: null,
    reportAppliedAt: null,
    documents: (jobSpec.documents || []).map((doc, idx) => ({
      ...doc,
      docIndex: Number.isInteger(doc.docIndex) ? doc.docIndex : idx,
      status: BATCH_DOC_STATUS.BUILT,
      confirmedAt: null,
    })),
  });
  if (!nextJob) return base;
  const filtered = base.jobs.filter(j => j.jobId !== nextJob.jobId);
  return {
    version: BATCH_HISTORY_VERSION,
    jobs: [...filtered, nextJob].slice(-BATCH_HISTORY_MAX_JOBS),
  };
}

export function markJobDownloaded(history, jobId, downloadedAt = new Date().toISOString()) {
  if (!history || !Array.isArray(history.jobs)) return createEmptyBatchHistory();
  const jobs = history.jobs.map(job => {
    if (job.jobId !== jobId) return job;
    return {
      ...job,
      downloadedAt: job.downloadedAt || downloadedAt,
      status: job.status === BATCH_DOC_STATUS.BUILT ? BATCH_DOC_STATUS.DOWNLOADED : job.status,
      documents: job.documents.map(doc => (
        doc.status === BATCH_DOC_STATUS.BUILT
          ? { ...doc, status: BATCH_DOC_STATUS.DOWNLOADED }
          : doc
      )),
    };
  });
  return { version: BATCH_HISTORY_VERSION, jobs };
}

/**
 * Evaluates whether a document has a confirmed Figma archive state.
 * Only `imported` or `skipped` statuses (from a validated C7a JSON report) count as confirmed.
 * `built` and `downloaded` files NEVER count as confirmed archive states.
 */
export function getDocumentArchiveState(
  history,
  projectId,
  documentId,
  { updatedAt = null, contentFingerprint = null, sourceRevisionId = null, sourceSha256 = null } = {},
) {
  const jobs = Array.isArray(history?.jobs) ? history.jobs : [];
  let lastConfirmed = null;
  let lastAttempt = null;

  for (let i = jobs.length - 1; i >= 0; i--) {
    const job = jobs[i];
    if (job.projectId !== projectId) continue;
    for (let d = job.documents.length - 1; d >= 0; d--) {
      const entry = job.documents[d];
      if (entry.documentId !== documentId) continue;
      if (!lastAttempt) {
        lastAttempt = { ...entry, jobId: job.jobId, createdAt: job.createdAt };
      }
      if (!lastConfirmed && isConfirmedDocStatus(entry.status)) {
        lastConfirmed = { ...entry, jobId: job.jobId, createdAt: job.createdAt };
      }
      if (lastAttempt && lastConfirmed) break;
    }
    if (lastAttempt && lastConfirmed) break;
  }

  if (lastConfirmed) {
    if (contentFingerprint && lastConfirmed.contentFingerprint) {
      if (lastConfirmed.contentFingerprint === contentFingerprint) {
        return {
          state: 'confirmed-current',
          matchBasis: 'fingerprint',
          lastConfirmed,
          lastAttempt,
        };
      }
      return {
        state: 'changed-since-confirmed',
        matchBasis: 'fingerprint',
        lastConfirmed,
        lastAttempt,
      };
    }

    if (sourceRevisionId && lastConfirmed.sourceRevisionId) {
      const shaMatches = !sourceSha256 || !lastConfirmed.sourceSha256 || lastConfirmed.sourceSha256 === sourceSha256;
      if (lastConfirmed.sourceRevisionId === sourceRevisionId && shaMatches) {
        return {
          state: 'confirmed-current',
          matchBasis: 'cloud-revision',
          lastConfirmed,
          lastAttempt,
        };
      }
      return {
        state: 'changed-since-confirmed',
        matchBasis: 'cloud-revision',
        lastConfirmed,
        lastAttempt,
      };
    }

    if (updatedAt && lastConfirmed.updatedAt && updatedAt === lastConfirmed.updatedAt) {
      return {
        state: 'confirmed-current',
        matchBasis: 'updatedAt-preliminary',
        lastConfirmed,
        lastAttempt,
      };
    }

    return {
      state: 'changed-since-confirmed',
      matchBasis: updatedAt && lastConfirmed.updatedAt ? 'updatedAt-preliminary' : 'none',
      lastConfirmed,
      lastAttempt,
    };
  }

  if (lastAttempt) {
    if (lastAttempt.status === BATCH_DOC_STATUS.FAILED) {
      return { state: 'failed-last', matchBasis: 'none', lastConfirmed: null, lastAttempt };
    }
    return { state: 'pending-confirmation', matchBasis: 'none', lastConfirmed: null, lastAttempt };
  }

  return { state: 'never', matchBasis: 'none', lastConfirmed: null, lastAttempt: null };
}

export function getUnconfirmedDocumentIds(history, projectId, jobId = null) {
  const jobs = Array.isArray(history?.jobs) ? history.jobs : [];
  if (jobId) {
    const job = jobs.find(j => j.jobId === jobId && (!projectId || j.projectId === projectId));
    if (!job) return [];
    return [...new Set(job.documents.filter(d => !isConfirmedDocStatus(d.status)).map(d => d.documentId))];
  }
  const latestByDoc = new Map();
  for (const job of jobs) {
    if (projectId && job.projectId !== projectId) continue;
    for (const doc of job.documents) {
      latestByDoc.set(doc.documentId, doc);
    }
  }
  const out = [];
  for (const [docId, doc] of latestByDoc) {
    if (!isConfirmedDocStatus(doc.status)) out.push(docId);
  }
  return out;
}
