import { decodeExchange } from '../exchange/index.mjs';
import { FIGMA_EXCHANGE_LIMITS } from '../exchange/adapters/figma-profile.mjs';
import {
  BATCH_EXTENSION,
  BATCH_LIMITS,
  BatchError,
  buildBatchArchive,
  computeContentFingerprint,
} from './figma-batch-container.mjs';
import {
  computeCalendarKeys,
  detectUserTimeZone,
  formatDateRangeLabel,
  resolveOffsetMinutesAt,
} from './figma-batch-calendar.mjs';

const UNSAFE_FILENAME_RE = /[<>:"/\\|?*\u0000-\u001f]/g;
const CONSERVATIVE_ZIP_CONTAINER_MARGIN = 4 * 1024 * 1024;
const MiB = 1024 ** 2;

export const BATCH_MEMORY_BUDGET = Object.freeze({
  desktopBytes: 64 * MiB,
  mobileBytes: 24 * MiB,
});

export function resolveBatchMemoryBudget() {
  try {
    const devMem = typeof navigator !== 'undefined' ? Number(navigator.deviceMemory) : NaN;
    if (Number.isFinite(devMem) && devMem > 0 && devMem <= 4) {
      return BATCH_MEMORY_BUDGET.mobileBytes;
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      if (window.matchMedia('(max-width: 760px), (pointer: coarse)').matches) {
        return BATCH_MEMORY_BUDGET.mobileBytes;
      }
    }
  } catch {
    // Non-browser environment.
  }
  return BATCH_MEMORY_BUDGET.desktopBytes;
}

export function releasePreparedItems(items) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (item && typeof item === 'object' && 'kartofxBytes' in item) {
      item.kartofxBytes = null;
    }
  }
}

export function releaseAssembledParts(parts) {
  if (!Array.isArray(parts)) return;
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    part.bytes = null;
    if (Array.isArray(part.sourceDocs)) {
      releasePreparedItems(part.sourceDocs);
    }
  }
}

export function deriveRevisionId(contentFingerprint) {
  return 'rev-' + String(contentFingerprint).slice(0, 12);
}

export function sanitizeArchiveFileName(projectName, dateRangeLabel, partIndex = 1, partCount = 1) {
  const cleanProject = String(projectName || 'Проект')
    .replace(UNSAFE_FILENAME_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Проект';
  const cleanRange = String(dateRangeLabel || 'без-даты')
    .replace(UNSAFE_FILENAME_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'без-даты';
  const suffix = partCount > 1 ? ` — ${String(partIndex).padStart(2, '0')}` : '';
  return `${cleanProject} — ${cleanRange}${suffix}${BATCH_EXTENSION}`;
}

function estimateManifestDocBytes(doc) {
  const slideCount = doc.slideCount || 1;
  return 1024 + slideCount * 180;
}

function estimateZipEntryOverhead() {
  return 160;
}

/**
 * Splits prepared documents into one or more parts respecting `BATCH_LIMITS`
 * (max documents, max total slides, max payload/archive bytes) without ever splitting a series.
 */
export function planBatchParts(preparedDocs, limits = BATCH_LIMITS) {
  if (!Array.isArray(preparedDocs) || !preparedDocs.length) return [];
  const maxDocs = limits.documents ?? BATCH_LIMITS.documents;
  const maxSlides = limits.totalSlides ?? BATCH_LIMITS.totalSlides;
  const maxPackageBytes = limits.packageBytes ?? BATCH_LIMITS.packageBytes;
  const rawPayloadCap = limits.payloadBytes ?? BATCH_LIMITS.payloadBytes;
  const rawArchiveCap = limits.archiveBytes ?? BATCH_LIMITS.archiveBytes;
  const safetyMargin = Math.min(CONSERVATIVE_ZIP_CONTAINER_MARGIN, Math.floor(rawArchiveCap * 0.1));
  const maxPartPayloadBytes = Math.min(rawPayloadCap, Math.max(1024, rawArchiveCap - safetyMargin));
  const manifestBudget = limits.manifestBytes ?? BATCH_LIMITS.manifestBytes;

  const parts = [];
  let current = {
    docs: [],
    slideCount: 0,
    payloadBytes: 0,
    manifestBytes: 512,
  };

  for (const doc of preparedDocs) {
    const pkgBytes = doc.kartofxBytes.byteLength;
    const slides = doc.slideCount || 1;
    if (pkgBytes <= 0 || pkgBytes > maxPackageBytes) {
      throw new BatchError(
        'batch.package-limit',
        `/documents/${doc.documentId}`,
        `Размер .kartofx (${pkgBytes} Б) превышает лимит одного документа (${maxPackageBytes} Б).`,
      );
    }
    if (slides > Math.min(64, maxSlides)) {
      throw new BatchError(
        'batch.slides-limit',
        `/documents/${doc.documentId}`,
        `Количество холстов серии (${slides}) превышает лимит одного документа.`,
      );
    }

    const docManifestCost = estimateManifestDocBytes(doc);
    const docPayloadCost = pkgBytes + docManifestCost + estimateZipEntryOverhead();
    const wouldExceedDocs = current.docs.length + 1 > maxDocs;
    const wouldExceedSlides = current.slideCount + slides > maxSlides;
    const wouldExceedBytes = current.payloadBytes + docPayloadCost > maxPartPayloadBytes;
    const wouldExceedManifest = current.manifestBytes + docManifestCost > manifestBudget;

    if (current.docs.length > 0 && (wouldExceedDocs || wouldExceedSlides || wouldExceedBytes || wouldExceedManifest)) {
      parts.push(current);
      current = {
        docs: [],
        slideCount: 0,
        payloadBytes: 0,
        manifestBytes: 512,
      };
    }

    current.docs.push(doc);
    current.slideCount += slides;
    current.payloadBytes += docPayloadCost;
    current.manifestBytes += docManifestCost;
  }

  if (current.docs.length > 0) parts.push(current);
  return parts;
}

export const DOC_PREP_STATUS = Object.freeze({
  READY: 'ready',
  WARNING: 'warning',
  ERROR: 'error',
  OVERSIZED: 'oversized',
  DEFERRED: 'deferred',
  CANCELLED: 'cancelled',
});

/**
 * Sequentially reads saved snapshots from `source`, exports each whole document via `createExport`,
 * enforces a bounded per-run RAM budget (deferring remaining documents to a follow-up group),
 * validates `.kartofx` limits, computes canonical `contentFingerprint` and per-date `calendar` keys,
 * and discards raw snapshots immediately to keep memory bounded.
 */
export async function prepareBatchDocuments({
  source,
  project,
  selectedDocs,
  createExport,
  timeZone = detectUserTimeZone(),
  signal,
  assertSession,
  onProgress,
  packageBytesLimit = BATCH_LIMITS.packageBytes,
  memoryBudgetBytes = resolveBatchMemoryBudget(),
}) {
  const items = [];
  const readyItems = [];
  const failedItems = [];
  const deferredItems = [];
  const total = selectedDocs.length;
  const isCloudSource = source?.capabilities?.sourceKind === 'cloud';
  let cancelled = false;
  let abortedBySessionChange = false;
  let abortReason = null;
  let memoryLimitReached = false;
  let accumulatedBytes = 0;

  const isSessionLostError = err =>
    err?.code === 'source.account-changed' ||
    err?.code === 'source.session-changed' ||
    err?.code === 'source.account-required';

  for (let i = 0; i < total; i++) {
    const docMeta = selectedDocs[i];
    if (signal?.aborted) {
      cancelled = true;
      for (let rest = i; rest < total; rest++) {
        items.push({
          documentId: selectedDocs[rest].documentId,
          title: selectedDocs[rest].title,
          kind: selectedDocs[rest].kind,
          slideCount: selectedDocs[rest].slideCount,
          status: DOC_PREP_STATUS.CANCELLED,
          diagnostics: [{ severity: 'info', code: 'operation.cancelled', path: '/document' }],
          message: 'Отменено пользователем',
        });
      }
      break;
    }

    onProgress?.({ index: i, total, documentId: docMeta.documentId, title: docMeta.title });

    try {
      assertSession?.();
      const snapshotResult = await source.getDocumentSnapshot(project.id, docMeta.documentId, { signal, expectedMeta: docMeta });
      assertSession?.();
      const { snapshot, meta } = snapshotResult;
      if (signal?.aborted) {
        snapshotResult.dispose?.();
        cancelled = true;
        items.push({
          documentId: docMeta.documentId,
          title: docMeta.title,
          kind: docMeta.kind,
          slideCount: docMeta.slideCount,
          status: DOC_PREP_STATUS.CANCELLED,
          diagnostics: [{ severity: 'info', code: 'operation.cancelled', path: '/document' }],
          message: 'Отменено пользователем',
        });
        continue;
      }

      const changedSinceSelection = !isCloudSource && Boolean(docMeta.savedSignature && meta.savedSignature !== docMeta.savedSignature);
      const extraFonts = snapshotResult.dependencies?.fonts;
      let exportResult;
      try {
        exportResult = extraFonts?.length
          ? await createExport(signal, true, snapshot, { extraFonts })
          : await createExport(signal, true, snapshot);
      } finally {
        snapshotResult.dispose?.();
      }
      assertSession?.();
      if (typeof source?.verifyDocumentUnchanged === 'function') {
        await source.verifyDocumentUnchanged(project.id, meta.documentId, meta, { signal });
      }
      assertSession?.();

      if (signal?.aborted) {
        cancelled = true;
        items.push({
          documentId: meta.documentId,
          title: meta.title,
          kind: meta.kind,
          slideCount: meta.slideCount,
          status: DOC_PREP_STATUS.CANCELLED,
          diagnostics: [{ severity: 'info', code: 'operation.cancelled', path: '/document' }],
          message: 'Отменено пользователем',
        });
        continue;
      }

      const diagnostics = [...(exportResult?.diagnostics || [])];
      if (changedSinceSelection) {
        diagnostics.unshift({
          severity: 'warning',
          code: 'batch-export.doc-changed-since-selection',
          path: '/document',
          detail: meta.title,
        });
      }

      if (!exportResult?.ok || !(exportResult.bytes instanceof Uint8Array)) {
        const failed = {
          documentId: meta.documentId,
          title: meta.title,
          kind: meta.kind,
          isSeries: meta.isSeries,
          slideCount: meta.slideCount,
          createdAt: meta.createdAt,
          updatedAt: meta.updatedAt,
          status: DOC_PREP_STATUS.ERROR,
          diagnostics,
          message: 'Экспорт документа остановлен из-за ошибок в слоях или структуре.',
        };
        items.push(failed);
        failedItems.push(failed);
        continue;
      }

      if (exportResult.bytes.byteLength > packageBytesLimit) {
        const oversized = {
          documentId: meta.documentId,
          title: meta.title,
          kind: meta.kind,
          isSeries: meta.isSeries,
          slideCount: meta.slideCount,
          createdAt: meta.createdAt,
          updatedAt: meta.updatedAt,
          status: DOC_PREP_STATUS.OVERSIZED,
          packageBytes: exportResult.bytes.byteLength,
          diagnostics: [
            ...diagnostics,
            {
              severity: 'error',
              code: 'batch-export.document-too-large',
              path: '/document',
              detail: `${exportResult.bytes.byteLength} > ${packageBytesLimit}`,
            },
          ],
          message: 'Размер пакета одного документа превышает 24 МиБ. Разделение batch-архива не уменьшит размер этого документа.',
        };
        items.push(oversized);
        failedItems.push(oversized);
        continue;
      }

      // Enforce per-operation memory budget without deadlocking the first valid document.
      if (readyItems.length > 0 && memoryBudgetBytes > 0 && accumulatedBytes + exportResult.bytes.byteLength > memoryBudgetBytes) {
        memoryLimitReached = true;
        for (let rest = i; rest < total; rest++) {
          const rem = selectedDocs[rest];
          const deferred = {
            documentId: rem.documentId,
            title: rem.title,
            kind: rem.kind,
            isSeries: rem.isSeries,
            slideCount: rem.slideCount,
            status: DOC_PREP_STATUS.DEFERRED,
            diagnostics: [{ severity: 'info', code: 'batch-export.memory-budget-deferred', path: '/document' }],
            message: 'Отложено для следующей группы выгрузки по лимиту памяти.',
          };
          items.push(deferred);
          deferredItems.push(deferred);
        }
        break;
      }

      const decoded = decodeExchange(exportResult.bytes, { limits: FIGMA_EXCHANGE_LIMITS });
      const contentFingerprint = computeContentFingerprint(decoded.value);
      const revisionId = deriveRevisionId(contentFingerprint);
      const calendar = computeCalendarKeys(meta.createdAt, timeZone);
      const packetKind = decoded.value.documents[0]?.kind ?? meta.kind;

      const hasWarnings = diagnostics.some(d => d && d.severity !== 'info');
      const ready = {
        documentId: meta.documentId,
        title: meta.title,
        kind: packetKind,
        sourceKind: meta.kind,
        isSeries: meta.isSeries,
        slideCount: decoded.value.documents[0]?.slides?.length ?? meta.slideCount,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        calendar,
        revisionId,
        contentFingerprint,
        ...(meta.cloudRevisionId ? { sourceRevisionId: meta.cloudRevisionId } : {}),
        ...(meta.sourceSha256 ? { sourceSha256: meta.sourceSha256 } : {}),
        ...(meta.epoch !== undefined ? { sourceEpoch: meta.epoch } : {}),
        changedSinceSelection,
        kartofxBytes: exportResult.bytes,
        packageBytes: exportResult.bytes.byteLength,
        status: hasWarnings ? DOC_PREP_STATUS.WARNING : DOC_PREP_STATUS.READY,
        diagnostics,
      };
      accumulatedBytes += exportResult.bytes.byteLength;
      items.push(ready);
      readyItems.push(ready);
    } catch (error) {
      if (isSessionLostError(error)) {
        abortedBySessionChange = true;
        abortReason = error.message || 'Сеанс Google Drive изменился. Операция остановлена.';
        cancelled = true;
        items.push({
          documentId: docMeta.documentId,
          title: docMeta.title,
          kind: docMeta.kind,
          slideCount: docMeta.slideCount,
          status: DOC_PREP_STATUS.CANCELLED,
          diagnostics: [{ severity: 'error', code: error.code, path: '/document', detail: abortReason }],
          message: abortReason,
        });
        break;
      }
      if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'operation.cancelled' ||
          error?.diagnostic?.code === 'operation.cancelled') {
        cancelled = true;
        items.push({
          documentId: docMeta.documentId,
          title: docMeta.title,
          kind: docMeta.kind,
          slideCount: docMeta.slideCount,
          status: DOC_PREP_STATUS.CANCELLED,
          diagnostics: [{ severity: 'info', code: 'operation.cancelled', path: '/document' }],
          message: 'Отменено пользователем',
        });
        continue;
      }
      const failed = {
        documentId: docMeta.documentId,
        title: docMeta.title,
        kind: docMeta.kind,
        isSeries: docMeta.isSeries,
        slideCount: docMeta.slideCount,
        createdAt: docMeta.createdAt,
        updatedAt: docMeta.updatedAt,
        status: DOC_PREP_STATUS.ERROR,
        diagnostics: error?.diagnostic
          ? [error.diagnostic]
          : [{ severity: 'error', code: error?.code || 'batch-export.prepare-failed', path: '/document', detail: error?.message }],
        message: error?.message || 'Не удалось подготовить документ.',
      };
      items.push(failed);
      failedItems.push(failed);
    }
  }

  if (cancelled) {
    releasePreparedItems(readyItems);
    readyItems.length = 0;
    accumulatedBytes = 0;
  }

  onProgress?.({ index: total, total, documentId: null, title: '' });
  return {
    cancelled,
    abortedBySessionChange,
    abortReason,
    memoryLimitReached,
    memoryBudgetBytes,
    accumulatedBytes,
    items,
    readyItems,
    failedItems,
    deferredItems,
  };
}

export function assembleBatchParts({
  project,
  preparedReadyItems,
  groupingMode = 'week',
  timeZone = detectUserTimeZone(),
  producer = { id: 'kartochnaya-web', version: '1.0.0' },
  limits = BATCH_LIMITS,
  jobIdPrefix,
  createdAt = new Date().toISOString(),
  releaseInputs = true,
}) {
  const planned = planBatchParts(preparedReadyItems, limits);
  const partCount = planned.length;
  const archiveProjectId = project.archiveProjectId || project.id;
  const sourceKind = project.sourceKind === 'cloud' ? 'cloud' : 'local';
  const baseId = jobIdPrefix || `kb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const parts = [];

  for (let i = 0; i < partCount; i++) {
    const partIndex = i + 1;
    const part = planned[i];
    const jobId = partCount > 1 ? `${baseId}-p${String(partIndex).padStart(2, '0')}` : baseId;
    const dateRangeLabel = formatDateRangeLabel(part.docs, timeZone);
    const fileName = sanitizeArchiveFileName(project.name, dateRangeLabel, partIndex, partCount);
    const firstDated = part.docs.find(d => d.createdAt)?.createdAt ?? createdAt;
    const utcOffsetMinutes = resolveOffsetMinutesAt(firstDated, timeZone);

    const built = buildBatchArchive({
      jobId,
      createdAt,
      producer,
      project: { id: archiveProjectId, name: project.name },
      grouping: {
        mode: groupingMode,
        ...(timeZone ? { timeZone } : {}),
        ...(utcOffsetMinutes !== undefined ? { utcOffsetMinutes } : {}),
      },
      documents: part.docs.map(doc => ({
        documentId: doc.documentId,
        title: doc.title,
        kind: doc.kind,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
        ...(doc.calendar ? { calendar: doc.calendar } : {}),
        revisionId: doc.revisionId,
        kartofxBytes: doc.kartofxBytes,
      })),
    });

    const compactDocs = part.docs.map(doc => ({
      documentId: doc.documentId,
      title: doc.title,
      kind: doc.kind,
      sourceKind: doc.sourceKind ?? doc.kind,
      isSeries: doc.isSeries,
      slideCount: doc.slideCount,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      revisionId: doc.revisionId,
      contentFingerprint: doc.contentFingerprint,
      ...(doc.sourceRevisionId ? { sourceRevisionId: doc.sourceRevisionId } : {}),
      ...(doc.sourceSha256 ? { sourceSha256: doc.sourceSha256 } : {}),
      ...(doc.sourceEpoch !== undefined ? { sourceEpoch: doc.sourceEpoch } : {}),
      diagnostics: doc.diagnostics,
    }));

    if (releaseInputs) {
      releasePreparedItems(part.docs);
    }

    parts.push({
      partIndex,
      partCount,
      jobId,
      archiveProjectId,
      sourceKind,
      fileName,
      bytes: built.bytes,
      manifest: built.manifest,
      stats: built.stats,
      documentCount: part.docs.length,
      slideCount: part.slideCount,
      sourceDocs: compactDocs,
    });
  }

  return { parts };
}
