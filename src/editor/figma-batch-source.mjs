import { runStoreRequest } from '../storage/indexeddb.mjs';
import { normalizeTimestampToIso } from './figma-batch-calendar.mjs';

export class BatchSourceError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'BatchSourceError';
    this.code = code;
    this.detail = detail;
  }
}

function abortError(signal) {
  return signal?.reason instanceof Error
    ? signal.reason
    : new BatchSourceError('operation.cancelled', 'Операция отменена.');
}

function cloneSnapshot(record) {
  if (typeof globalThis.structuredClone === 'function') {
    return globalThis.structuredClone(record);
  }
  return JSON.parse(JSON.stringify(record));
}

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateSavedDocumentRecord(record, expectedProjectId) {
  if (!isPlainRecord(record)) {
    throw new BatchSourceError('source.doc-invalid', 'Сохранённая запись документа повреждена.');
  }
  if (typeof record.id !== 'string' || !record.id) {
    throw new BatchSourceError('source.doc-invalid', 'У документа отсутствует идентификатор.');
  }
  if (expectedProjectId && record.projectId !== expectedProjectId) {
    throw new BatchSourceError(
      'source.project-mismatch',
      'Документ больше не принадлежит выбранному проекту.',
      String(record.projectId ?? ''),
    );
  }
  if (record.type != null && record.type !== 'card' && record.type !== 'template') {
    throw new BatchSourceError('source.doc-invalid', 'Неподдерживаемый тип документа.', String(record.type));
  }
  if (!Number.isFinite(record.width) || record.width <= 0 || record.width > 5000 ||
      !Number.isFinite(record.height) || record.height <= 0 || record.height > 5000) {
    throw new BatchSourceError('source.doc-invalid', 'Некорректные размеры холста документа.');
  }
  if (!Array.isArray(record.elements)) {
    throw new BatchSourceError('source.doc-invalid', 'У документа отсутствует список слоёв.');
  }
  if (record.slides != null) {
    if (!Array.isArray(record.slides) || record.slides.length === 0) {
      throw new BatchSourceError('source.doc-invalid', 'Некорректная структура слайдов серии.');
    }
    for (const slide of record.slides) {
      if (!isPlainRecord(slide)) {
        throw new BatchSourceError('source.doc-invalid', 'Повреждённый слайд внутри серии.');
      }
    }
  }
}

function computeSavedSignature(record) {
  const slidePart = Array.isArray(record.slides)
    ? record.slides.map(s => `${s?.id ?? ''}:${s?.width ?? ''}x${s?.height ?? ''}:${Array.isArray(s?.elements) ? s.elements.length : 0}`).join(',')
    : '';
  return [
    String(record.projectId ?? ''),
    String(record.updatedAt ?? ''),
    String(record.createdAt ?? ''),
    String(record.title ?? ''),
    String(record.type ?? ''),
    String(record.width ?? ''),
    String(record.height ?? ''),
    String(Array.isArray(record.elements) ? record.elements.length : -1),
    String(record.activeSlideIndex ?? 0),
    slidePart,
  ].join('|');
}

export function extractDocumentMetadata(record) {
  const slideCount = Array.isArray(record.slides) && record.slides.length > 0 ? record.slides.length : 1;
  const createdAt = normalizeTimestampToIso(record.createdAt);
  const updatedAt = normalizeTimestampToIso(record.updatedAt);
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : 'Без названия';
  const kind = record.type === 'card' ? 'card' : 'template';

  let validStructure = true;
  let invalidReason = null;
  try {
    validateSavedDocumentRecord(record);
  } catch (error) {
    validStructure = false;
    invalidReason = error.message;
  }

  return {
    documentId: String(record.id),
    projectId: typeof record.projectId === 'string' ? record.projectId : '',
    title,
    rawTitle: typeof record.title === 'string' ? record.title : '',
    kind,
    isSeries: slideCount > 1,
    slideCount,
    width: Number.isFinite(record.width) ? Math.round(record.width) : 0,
    height: Number.isFinite(record.height) ? Math.round(record.height) : 0,
    createdAt,
    updatedAt,
    hasDate: Boolean(createdAt),
    validStructure,
    invalidReason,
    savedSignature: computeSavedSignature(record),
    thumbnailUrl: null,
  };
}

function readAllProjectsFromDb(db, signal) {
  return runStoreRequest(db, 'projects', 'readonly', store => store.getAll(), signal);
}

function streamProjectDocumentsFromDb(db, projectId, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    if (!db) {
      reject(new BatchSourceError('source.db-unavailable', 'Локальное хранилище недоступно.'));
      return;
    }
    let tx;
    let settled = false;
    const docs = [];
    const finishError = err => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    };
    const onAbort = () => {
      try { tx?.abort(); } catch { /* Already inactive. */ }
      finishError(abortError(signal));
    };
    try {
      tx = db.transaction('docs', 'readonly');
      signal?.addEventListener('abort', onAbort, { once: true });
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(docs);
      };
      tx.onerror = () => finishError(tx.error || new BatchSourceError('source.read-failed', 'Ошибка чтения базы документов.'));
      tx.onabort = () => finishError(signal?.aborted ? abortError(signal) : (tx.error || new BatchSourceError('source.read-aborted', 'Чтение базы прервано.')));
      const store = tx.objectStore('docs');
      const request = store.openCursor();
      request.onsuccess = () => {
        if (signal?.aborted) {
          onAbort();
          return;
        }
        const cursor = request.result;
        if (!cursor) return;
        const value = cursor.value;
        if (isPlainRecord(value) && value.projectId === projectId && typeof value.id === 'string' && value.id) {
          docs.push(extractDocumentMetadata(value));
        }
        cursor.continue();
      };
      request.onerror = () => finishError(request.error || new BatchSourceError('source.read-failed', 'Ошибка курсора документов.'));
    } catch (error) {
      finishError(error);
    }
  });
}

/**
 * Creates a read-only document source over the application's already-open IndexedDB connection
 * (`getContext().db`). Compatible with both IndexedDB v3 and future v4 schemas.
 */
export function createLocalBatchSource({ getProjects, getContext, getFonts }) {
  const getDb = () => getContext?.()?.db ?? null;

  return {
    capabilities: Object.freeze({
      sourceKind: 'local',
      savedOnly: true,
      thumbnails: false,
    }),

    async listProjects({ signal } = {}) {
      if (signal?.aborted) throw abortError(signal);
      let list = typeof getProjects === 'function' ? getProjects() : [];
      if ((!Array.isArray(list) || list.length === 0) && getDb()) {
        const stored = await readAllProjectsFromDb(getDb(), signal);
        if (Array.isArray(stored)) list = stored;
      }
      if (!Array.isArray(list)) return [];
      return list
        .filter(p => isPlainRecord(p) && typeof p.id === 'string' && p.id)
        .map(p => ({
          id: p.id,
          name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Без названия',
          sourceKind: 'local',
          createdAt: normalizeTimestampToIso(p.createdAt),
          updatedAt: normalizeTimestampToIso(p.updatedAt),
        }));
    },

    async listDocuments(projectId, { signal } = {}) {
      if (signal?.aborted) throw abortError(signal);
      if (typeof projectId !== 'string' || !projectId) {
        throw new BatchSourceError('source.project-required', 'Не выбран проект.');
      }
      const db = getDb();
      if (!db) {
        throw new BatchSourceError('source.db-unavailable', 'Локальное хранилище недоступно.');
      }
      return streamProjectDocumentsFromDb(db, projectId, signal);
    },

    async getDocumentSnapshot(projectId, documentId, { signal } = {}) {
      if (signal?.aborted) throw abortError(signal);
      if (typeof projectId !== 'string' || !projectId) {
        throw new BatchSourceError('source.project-required', 'Не выбран проект.');
      }
      if (typeof documentId !== 'string' || !documentId) {
        throw new BatchSourceError('source.doc-missing', 'Не указан идентификатор документа.');
      }
      const db = getDb();
      if (!db) {
        throw new BatchSourceError('source.db-unavailable', 'Локальное хранилище недоступно.');
      }
      const record = await runStoreRequest(db, 'docs', 'readonly', store => store.get(documentId), signal);
      if (signal?.aborted) throw abortError(signal);
      if (!record) {
        throw new BatchSourceError('source.doc-missing', 'Документ удалён или отсутствует в сохранённой базе.');
      }
      validateSavedDocumentRecord(record, projectId);
      return {
        snapshot: cloneSnapshot(record),
        meta: extractDocumentMetadata(record),
      };
    },

    async getFonts() {
      return typeof getFonts === 'function' ? getFonts() : [];
    },
  };
}
