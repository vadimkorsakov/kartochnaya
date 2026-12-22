import { sha256Hex } from '../exchange/sha256.mjs';
import { BUILTIN_FONT_FAMILIES } from '../backup/selective-restore.mjs';
import { fontBuffer, readFontMetadata } from '../render/font-metadata.mjs';
import { resolveRichTextStyle, richTextSpans } from '../render/rich-text-layout.mjs';
import { embeddedFontPermitted, isSystemFont } from '../render/system-fonts.mjs';
import { normalizeTimestampToIso } from './figma-batch-calendar.mjs';
import { BATCH_HISTORY_STORAGE_KEY } from './figma-batch-history.mjs';
import { BatchSourceError } from './figma-batch-source.mjs';

const SCOPE_PREFIX = 'karto-cloud-figma-scope-v1:';
const UNSAFE_ID_RE = /[\u0000-\u001f\u007f]/;
const BUILTIN_FAMILY_SET = new Set(BUILTIN_FONT_FAMILIES.map(f => f.toLowerCase()));
const LOCAL_SYSTEM_COMPAT = new Set([
  'arial', 'georgia', 'verdana', 'trebuchet ms', 'times new roman',
  'courier new', 'liberation sans', 'liberation serif', 'liberation mono',
  'tahoma', 'impact', 'roboto', 'sans-serif', 'serif', 'monospace',
]);
const encoder = new TextEncoder();

const docMapKey = (projectId, docId) => JSON.stringify([projectId, docId]);
const metaCacheKey = (projectId, docId) => `${projectId}\u0000${docId}`;

function normalizeWeightNumber(weight) {
  if (weight === 'bold') return 700;
  if (weight === 'normal' || weight === undefined || weight === null || weight === '') return 400;
  const n = Number(weight);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 400;
}

function normalizeFontStyle(style) {
  if (style === 'italic' || style === 'oblique') return style;
  return 'normal';
}

function isAbortLike(error, signal) {
  return Boolean(
    signal?.aborted ||
    error?.name === 'AbortError' ||
    error?.code === 'operation.cancelled' ||
    error?.diagnostic?.code === 'operation.cancelled',
  );
}

function isOfflineLike(error) {
  const msg = String(error?.message || '');
  return (
    error?.code === 'source.network-unavailable' ||
    error?.code === 'network_error' ||
    error?.code === 'offline' ||
    /нет интернет|нет доступной копии этой ревизии|подключи google|срок доступа|нет связи|offline|failed to fetch|networkerror/i.test(msg)
  );
}

function isAccountChangedLike(error) {
  const msg = String(error?.message || '');
  return (
    error?.code === 'source.account-changed' ||
    error?.accountChanged === true ||
    /выбран другой аккаунт|аккаунт изменился|шрифт или аккаунт изменился/i.test(msg)
  );
}

function combineSignals(primary, secondary) {
  if (!primary) return secondary;
  if (!secondary) return primary;
  if (typeof AbortSignal?.any === 'function') {
    return AbortSignal.any([primary, secondary]);
  }
  const controller = new AbortController();
  const onAbort = src => {
    if (!controller.signal.aborted) {
      controller.abort(src.reason);
    }
  };
  if (primary.aborted) {
    controller.abort(primary.reason);
    return controller.signal;
  }
  if (secondary.aborted) {
    controller.abort(secondary.reason);
    return controller.signal;
  }
  primary.addEventListener('abort', () => onAbort(primary), { once: true });
  secondary.addEventListener('abort', () => onAbort(secondary), { once: true });
  return controller.signal;
}

function abortSourceError(signal) {
  if (signal?.reason instanceof BatchSourceError) return signal.reason;
  return new BatchSourceError('operation.cancelled', 'Операция отменена.');
}

function normalizeCloudTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return normalizeTimestampToIso(value);
  }
  if (typeof value === 'string') {
    return normalizeTimestampToIso(value);
  }
  return null;
}

function computeCloudSignature(head, title) {
  return [
    String(head.projectId ?? ''),
    String(head.docId ?? ''),
    String(head.revisionId ?? ''),
    String(head.sourceSha256 ?? ''),
    String(head.epoch ?? ''),
    String(head.updatedAt ?? ''),
    String(head.createdAt ?? ''),
    String(title ?? ''),
    String(head.docType ?? ''),
    String(head.width ?? ''),
    String(head.height ?? ''),
    String(head.slideCount ?? 1),
  ].join('|');
}

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hydrateEmbeddedShapes(doc, shapeCatalogEntries) {
  if (!Array.isArray(shapeCatalogEntries) || !shapeCatalogEntries.length) return;
  const shapes = new Map();
  for (const entry of shapeCatalogEntries) {
    if (entry?.shape?.id) shapes.set(entry.shape.id, entry.shape);
  }
  if (!shapes.size) return;
  const canvases = Array.isArray(doc.slides) && doc.slides.length ? [doc, ...doc.slides] : [doc];
  for (const canvas of canvases) {
    if (!Array.isArray(canvas?.elements)) continue;
    for (const el of canvas.elements) {
      if (!el?.vectorId) continue;
      const shape = shapes.get(el.vectorId);
      if (shape && !el.vectorD && !el.vectorParts?.length) {
        el.vectorD = shape.d;
        if (shape.parts) el.vectorParts = shape.parts;
      }
    }
  }
}

function collectReferencedFontFaces(doc) {
  const faces = new Map();
  const slides = Array.isArray(doc?.slides) && doc.slides.length > 0 ? doc.slides : null;
  const activeIdx = slides
    ? Math.max(0, Math.min(Number.isInteger(doc.activeSlideIndex) ? doc.activeSlideIndex : 0, slides.length - 1))
    : 0;
  const canvases = slides
    ? slides.map((s, idx) => (idx === activeIdx ? doc : s))
    : [doc];

  const registerStyle = style => {
    const family = typeof style?.fontFamily === 'string' && style.fontFamily.trim()
      ? style.fontFamily.trim()
      : '';
    if (!family) return;
    const weight = normalizeWeightNumber(style.fontWeight);
    const fontStyle = normalizeFontStyle(style.fontStyle);
    const key = `${family.toLowerCase()}\u0000${weight}\u0000${fontStyle}`;
    if (!faces.has(key)) {
      faces.set(key, { family, weight, style: fontStyle });
    }
  };

  for (const canvas of canvases) {
    if (!Array.isArray(canvas?.elements)) continue;
    for (const element of canvas.elements) {
      if (element?.type !== 'text') continue;
      registerStyle(resolveRichTextStyle(element));
      for (const span of richTextSpans(element)) {
        registerStyle(span.style);
      }
    }
  }
  return [...faces.values()];
}

function withExchangeStyle(record, buf) {
  if (record.exchangeStyle) return record;
  try {
    const names = readFontMetadata(buf);
    const exchangeStyle = names.typographicSubfamily || names.subfamily;
    return exchangeStyle ? { ...record, exchangeStyle } : record;
  } catch {
    return record;
  }
}

function matchFontRecord(list, face) {
  const fam = face.family.toLowerCase();
  return list.find(item => {
    if (!item || typeof item !== 'object') return false;
    const origFam = typeof item.originalFamily === 'string' ? item.originalFamily.toLowerCase() : '';
    const itemFam = typeof item.family === 'string' ? item.family.toLowerCase() : '';
    if (itemFam !== fam && origFam !== fam) return false;
    return normalizeWeightNumber(item.weight) === face.weight &&
      normalizeFontStyle(item.style) === face.style;
  }) || null;
}

function isBuiltinOrSystemCompat(family) {
  const lower = family.toLowerCase();
  return BUILTIN_FAMILY_SET.has(lower) || LOCAL_SYSTEM_COMPAT.has(lower) || isSystemFont(family);
}

/**
 * Computes a deterministic, opaque 16-hex-char scope digest bound to `(clientId, accountId)`.
 * Never exposes email, raw accountId, raw clientId, OAuth tokens, or Drive URLs.
 */
export function computeCloudScopeDigest(clientId, accountId) {
  const input = `${SCOPE_PREFIX}${String(clientId ?? '')}\u0000${String(accountId ?? '')}`;
  return sha256Hex(encoder.encode(input)).slice(0, 16);
}

/**
 * Derives an account-isolated `project.id` for `.kartobatch` manifests and Figma C7a bindings.
 * Keeps full backward compatibility with `.kartobatch` wire format (`<= 200` chars, no control chars)
 * and prevents cross-account false skip/update collisions when two accounts share identical IDs.
 */
export function buildCloudArchiveProjectId(clientId, accountId, projectId) {
  const digest = computeCloudScopeDigest(clientId, accountId);
  const prefix = `cloud:${digest}:`;
  if (
    typeof projectId === 'string' &&
    projectId.length > 0 &&
    !UNSAFE_ID_RE.test(projectId) &&
    prefix.length + projectId.length <= 200
  ) {
    return `${prefix}${projectId}`;
  }
  return `${prefix}h:${sha256Hex(encoder.encode(String(projectId ?? ''))).slice(0, 24)}`;
}

/**
 * Returns the isolated localStorage key for cloud batch export history of a single `(clientId, accountId)`.
 */
export function buildCloudHistoryStorageKey(clientId, accountId) {
  return `${BATCH_HISTORY_STORAGE_KEY}:cloud:${computeCloudScopeDigest(clientId, accountId)}`;
}

/**
 * Captures the active Google Drive workspace session binding for race-safe batch export.
 */
export function captureCloudBinding(sync) {
  const ctx = sync?.context;
  if (!ctx || typeof ctx.clientId !== 'string' || !ctx.clientId || typeof ctx.accountId !== 'string' || !ctx.accountId) {
    return null;
  }
  const sessionView = ctx.account?.session?.view?.() || null;
  const scopeDigest = computeCloudScopeDigest(ctx.clientId, ctx.accountId);
  return Object.freeze({
    ctx,
    clientId: ctx.clientId,
    accountId: ctx.accountId,
    accountName: typeof ctx.account?.name === 'string' && ctx.account.name.trim()
      ? ctx.account.name.trim()
      : 'Google Drive',
    scopeDigest,
    historyStorageKey: `${BATCH_HISTORY_STORAGE_KEY}:cloud:${scopeDigest}`,
    connectionEpoch: Number.isInteger(ctx.connectionEpoch) ? ctx.connectionEpoch : 0,
    sessionGeneration: Number.isInteger(sessionView?.generation) ? sessionView.generation : null,
    sessionStatus: typeof sessionView?.status === 'string' ? sessionView.status : null,
    online: Boolean(sync?.online),
    controllerSignal: ctx.controller?.signal || null,
  });
}

/**
 * Verifies that the active cloud workspace still matches the captured binding.
 * Throws `BatchSourceError` on abort, account switch, disconnect, or session epoch change.
 */
export function assertCloudBinding(sync, expected, { signal, requireOnline = false, allowOfflineTransition = false } = {}) {
  if (signal?.aborted) throw abortSourceError(signal);
  if (!expected) {
    throw new BatchSourceError('source.account-required', 'Выберите активный облачный аккаунт Google Drive.');
  }
  const ctx = sync?.context;
  if (
    !ctx ||
    ctx !== expected.ctx ||
    ctx.clientId !== expected.clientId ||
    ctx.accountId !== expected.accountId ||
    expected.controllerSignal?.aborted ||
    ctx.controller?.signal?.aborted
  ) {
    throw new BatchSourceError(
      'source.account-changed',
      'Облачный аккаунт Google Drive изменился или был отключён. Операция остановлена.',
    );
  }
  const sessionView = ctx.account?.session?.view?.() || null;
  if (sessionView?.accountId && sessionView.accountId !== expected.accountId) {
    throw new BatchSourceError(
      'source.account-changed',
      'Облачный аккаунт Google Drive изменился. Операция остановлена.',
    );
  }
  if (requireOnline && (!sync.online || (sessionView && sessionView.status !== 'connected'))) {
    throw new BatchSourceError(
      'source.network-unavailable',
      'Нет подключения к Google Drive.',
    );
  }
  if (!allowOfflineTransition) {
    const currentEpoch = Number.isInteger(ctx.connectionEpoch) ? ctx.connectionEpoch : 0;
    if (currentEpoch !== expected.connectionEpoch) {
      throw new BatchSourceError(
        'source.session-changed',
        'Сеанс Google Drive изменился во время операции. Обновите список и повторите.',
      );
    }
    if (expected.sessionGeneration !== null && Number.isInteger(sessionView?.generation) &&
        sessionView.generation !== expected.sessionGeneration) {
      throw new BatchSourceError(
        'source.session-changed',
        'Сеанс Google Drive был переподключён во время операции. Обновите список и повторите.',
      );
    }
  }
}

function mapCloudError(error, signal, fallbackCode = 'source.read-failed', fallbackMessage = 'Не удалось прочитать облачный документ.') {
  if (error instanceof BatchSourceError) return error;
  if (isAbortLike(error, signal)) return abortSourceError(signal);
  if (isAccountChangedLike(error)) {
    return new BatchSourceError('source.account-changed', 'Облачный аккаунт Google Drive изменился. Операция остановлена.');
  }
  if (isOfflineLike(error)) {
    return new BatchSourceError('source.network-unavailable', error?.message || 'Нет подключения к Google Drive.');
  }
  const msg = String(error?.message || fallbackMessage);
  if (/повреждён|подмена ревизии|sha-256|манифест/i.test(msg)) {
    return new BatchSourceError('source.doc-invalid', msg);
  }
  if (/отсутствует в каталоге|не найден|удалён/i.test(msg)) {
    return new BatchSourceError('source.doc-missing', msg);
  }
  return new BatchSourceError(fallbackCode, msg);
}

/**
 * Creates a read-only `BatchDocumentSource` adapter over the active Google Drive cloud library.
 * - `listProjects`/`listDocuments` use scoped index metadata only (zero mass `.kartodoc` / blob downloads).
 * - `getDocumentSnapshot` verifies account/session/revision identity and loads only one saved revision
 *   and only the fonts referenced by that document.
 * - Never mutates source documents, drafts, outboxes, or linked states.
 */
export function createCloudBatchSource({ getCloudSync, getLocalFonts, binding: initialBinding = null } = {}) {
  const selectedCatalogMeta = new Map();

  function resolveSync() {
    return typeof getCloudSync === 'function' ? getCloudSync() : null;
  }

  function resolveBinding(requireExisting = false) {
    const sync = resolveSync();
    if (initialBinding) {
      return { sync, binding: initialBinding };
    }
    const live = captureCloudBinding(sync);
    if (!live && requireExisting) {
      throw new BatchSourceError('source.account-required', 'Выберите активный облачный аккаунт Google Drive.');
    }
    return { sync, binding: live };
  }

  function checkActive({ signal, requireOnline = false, allowOfflineTransition = false } = {}) {
    const { sync, binding } = resolveBinding(true);
    assertCloudBinding(sync, binding, { signal, requireOnline, allowOfflineTransition });
    return { sync, binding };
  }

  function getDocRowsFromCatalog(rows, binding, projectId) {
    const grouped = new Map();
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!isPlainRecord(r)) continue;
      if (r.clientId !== binding.clientId || r.accountId !== binding.accountId || r.projectId !== projectId) continue;
      if (typeof r.docId !== 'string' || !r.docId) continue;
      if (!grouped.has(r.docId)) grouped.set(r.docId, []);
      grouped.get(r.docId).push(r);
    }
    return grouped;
  }

  function isDocRemoving(ctx, projectId, docId) {
    return Boolean(ctx.removals?.some(p =>
      p?.projectId === projectId && (p.mode === 'project' || p.ids?.includes(docId))));
  }

  function resolveHeadTitle(head, titleState) {
    const syncedTitle = (
      titleState &&
      !titleState.conflict &&
      !titleState.pending &&
      titleState.epoch === (head.epoch || '') &&
      typeof titleState.title === 'string' &&
      titleState.title.trim()
    ) ? titleState.title.trim() : null;
    const fullKnownTitle = syncedTitle || (typeof head.fullTitle === 'string' && head.fullTitle.trim() ? head.fullTitle.trim() : null);
    const titleTruncated = Boolean(head.titleTruncated && !fullKnownTitle);
    const baseTitle = typeof head.title === 'string' && head.title.trim() ? head.title.trim() : '';
    const title = fullKnownTitle || (baseTitle ? (titleTruncated ? baseTitle + '…' : baseTitle) : 'Без названия');
    return { title, rawTitle: fullKnownTitle || baseTitle, titleTruncated };
  }

  async function resolvePerDocumentFonts(doc, embeddedFonts, sync, binding, combinedSignal) {
    const referencedFaces = collectReferencedFontFaces(doc);
    if (!referencedFaces.length) return [];

    const embeddedList = Array.isArray(embeddedFonts) ? embeddedFonts : [];
    const localList = typeof getLocalFonts === 'function' ? (getLocalFonts() || []) : [];
    const unifiedFonts = typeof sync.fonts?.listUnifiedFonts === 'function'
      ? (sync.fonts.listUnifiedFonts() || [])
      : [];

    const docFonts = [];
    const seenSlots = new Set();

    for (const face of referencedFaces) {
      if (combinedSignal?.aborted) throw abortSourceError(combinedSignal);
      const slotKey = `${face.family.toLowerCase()}\u0000${face.weight}\u0000${face.style}`;
      if (seenSlots.has(slotKey)) continue;
      seenSlots.add(slotKey);

      // 1. Check font already embedded inside this .kartodoc revision.
      const embedded = matchFontRecord(embeddedList, face);
      if (embedded) {
        const buf = fontBuffer(embedded.data);
        if (!buf) {
          throw new BatchSourceError('source.font-load-failed', `Повреждён встроенный шрифт «${face.family}».`);
        }
        if (isSystemFont(embedded.family || face.family) && !embeddedFontPermitted(buf)) {
          throw new BatchSourceError('source.font-load-failed', `Встраивание системного шрифта «${face.family}» не разрешено.`);
        }
        docFonts.push(withExchangeStyle({
          ...embedded,
          family: face.family,
          weight: face.weight,
          style: face.style,
        }, buf));
        continue;
      }

      // 2. Check already-installed local fonts (no network download needed).
      const localMatch = matchFontRecord(localList, face);
      if (localMatch) {
        continue;
      }

      // 3. Check unified cloud font catalog (metadata only) and lazily load only this face.
      const cloudMatch = matchFontRecord(unifiedFonts, face);
      if (cloudMatch) {
        if (typeof sync.fonts?.ensureFontLoaded !== 'function') {
          throw new BatchSourceError('source.font-load-failed', `Загрузка облачного шрифта «${face.family}» недоступна.`);
        }
        let loaded;
        try {
          loaded = await sync.fonts.ensureFontLoaded(cloudMatch.id, { signal: combinedSignal });
        } catch (error) {
          if (isAbortLike(error, combinedSignal)) throw abortSourceError(combinedSignal);
          if (isAccountChangedLike(error)) {
            throw new BatchSourceError('source.account-changed', 'Облачный аккаунт Google Drive изменился во время загрузки шрифта.');
          }
          if (isOfflineLike(error)) {
            throw new BatchSourceError('source.network-unavailable', `Шрифт «${face.family}» недоступен офлайн.`);
          }
          throw new BatchSourceError('source.font-load-failed', `Не удалось загрузить шрифт «${face.family}»: ${error?.message || 'ошибка загрузки'}`);
        }
        assertCloudBinding(sync, binding, { signal: combinedSignal });
        const record = loaded?.record;
        if (!record || typeof record.data !== 'string') {
          throw new BatchSourceError('source.font-load-failed', `Облачный шрифт «${face.family}» вернул пустые данные.`);
        }
        const buf = fontBuffer(record.data);
        if (!buf) {
          throw new BatchSourceError('source.font-load-failed', `Данные облачного шрифта «${face.family}» повреждены.`);
        }
        if (cloudMatch.signature && record.signature && record.signature !== cloudMatch.signature) {
          throw new BatchSourceError('source.font-load-failed', `Подпись загруженного шрифта «${face.family}» не совпадает.`);
        }
        if (isSystemFont(record.family || face.family) && !embeddedFontPermitted(buf)) {
          throw new BatchSourceError('source.font-load-failed', `Использование системного шрифта «${face.family}» не разрешено.`);
        }
        docFonts.push(withExchangeStyle({
          ...record,
          family: face.family,
          weight: face.weight,
          style: face.style,
        }, buf));
        continue;
      }

      // 4. Built-in / system fonts are resolved by createBrowserExchangeFonts.
      if (isBuiltinOrSystemCompat(face.family)) {
        continue;
      }

      // 5. Missing non-builtin font: fail explicitly rather than silently substituting.
      throw new BatchSourceError(
        'source.font-missing',
        `Шрифт «${face.family}» (${face.weight} ${face.style}) отсутствует в документе, на устройстве и в облачной библиотеке.`,
      );
    }

    return docFonts;
  }

  return {
    capabilities: Object.freeze({
      sourceKind: 'cloud',
      savedOnly: true,
      thumbnails: false,
      supportsDependencyCheck: true,
    }),

    getBinding() {
      return initialBinding || captureCloudBinding(resolveSync());
    },

    assertActive: checkActive,

    async listProjects({ signal, refresh = false } = {}) {
      const { sync, binding } = checkActive({ signal });
      const { ctx } = binding;
      const combinedSignal = combineSignals(signal, binding.controllerSignal);

      if (refresh && sync.online && typeof ctx.library?.listProjects === 'function') {
        try {
          await ctx.library.listProjects(combinedSignal);
        } catch (error) {
          throw mapCloudError(error, combinedSignal, 'source.read-failed', 'Не удалось обновить список облачных проектов.');
        }
        assertCloudBinding(sync, binding, { signal });
      }

      let cached = [];
      if (typeof ctx.library?.cachedProjects === 'function') {
        try {
          cached = await ctx.library.cachedProjects();
        } catch (error) {
          throw mapCloudError(error, combinedSignal, 'source.db-unavailable', 'Облачный индекс проектов недоступен.');
        }
        assertCloudBinding(sync, binding, { signal });
      }

      const byId = new Map();
      for (const p of Array.isArray(cached) ? cached : []) {
        if (!isPlainRecord(p) || !p.projectId || p.retired || ctx.foreign?.has(p.projectId)) continue;
        byId.set(p.projectId, p);
      }
      if (ctx.projects instanceof Map) {
        for (const [id, p] of ctx.projects) {
          if (!isPlainRecord(p) || p.retired || ctx.foreign?.has(id) || byId.has(id)) continue;
          if (p.clientId && p.clientId !== binding.clientId) continue;
          if (p.accountId && p.accountId !== binding.accountId) continue;
          byId.set(id, { ...p, projectId: p.projectId || id });
        }
      }

      return [...byId.values()].map(p => ({
        id: p.projectId,
        archiveProjectId: buildCloudArchiveProjectId(binding.clientId, binding.accountId, p.projectId),
        name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Без названия',
        sourceKind: 'cloud',
        accountId: binding.accountId,
        clientId: binding.clientId,
        accountName: binding.accountName,
        createdAt: null,
        updatedAt: null,
        missingRemote: Boolean(p.missingRemote),
        ambiguous: Boolean(p.ambiguous),
      }));
    },

    async listDocuments(projectId, { signal, refresh = false } = {}) {
      if (typeof projectId !== 'string' || !projectId) {
        throw new BatchSourceError('source.project-required', 'Не выбран облачный проект.');
      }
      const { sync, binding } = checkActive({ signal });
      const { ctx } = binding;
      const combinedSignal = combineSignals(signal, binding.controllerSignal);

      let rows;
      const hasCachedCatalog = Array.isArray(ctx.catalog?.get?.(projectId)) && ctx.catalog.get(projectId).length > 0;
      if ((refresh || !hasCachedCatalog) && sync.online && typeof ctx.library?.listDocuments === 'function') {
        try {
          const scanned = await ctx.library.listDocuments(projectId, combinedSignal);
          rows = Array.isArray(scanned) ? scanned : (scanned?.rows || []);
        } catch (error) {
          if (refresh || isAbortLike(error, combinedSignal) || isAccountChangedLike(error)) {
            throw mapCloudError(error, combinedSignal, 'source.read-failed', 'Не удалось обновить каталог облачных документов.');
          }
          rows = await ctx.library.readCatalog(projectId);
        }
      } else if (typeof ctx.library?.readCatalog === 'function') {
        try {
          rows = await ctx.library.readCatalog(projectId);
        } catch (error) {
          throw mapCloudError(error, combinedSignal, 'source.db-unavailable', 'Облачный каталог недоступен.');
        }
      } else {
        throw new BatchSourceError('source.db-unavailable', 'Облачная библиотека недоступна.');
      }
      assertCloudBinding(sync, binding, { signal });

      // Refresh cached selection metadata for this project only.
      for (const key of [...selectedCatalogMeta.keys()]) {
        if (key.startsWith(`${projectId}\u0000`)) selectedCatalogMeta.delete(key);
      }

      const grouped = getDocRowsFromCatalog(rows, binding, projectId);
      const out = [];

      for (const [docId, versions] of grouped) {
        const activeVersions = versions.filter(r => !r.deleted && !r.missingRemote);
        if (!activeVersions.length) continue;

        const heads = activeVersions.filter(r => r.head);
        const hasGraphConflict = heads.length !== 1 ||
          activeVersions.some(r => r.conflict || r.duplicate || r.cycle || r.missingParent);
        const head = heads.length === 1 ? heads[0] : (heads[0] || activeVersions[0]);
        const key = docMapKey(projectId, docId);
        const work = head.work || ctx.states?.get?.(key) || null;
        const hasWorkConflict = Boolean(work?.conflict || ctx.conflicts?.has?.(key));
        const titleState = ctx.titles?.get?.(key) || null;
        const hasTitleConflict = Boolean(titleState?.conflict);
        const hasConflict = hasGraphConflict || hasWorkConflict || hasTitleConflict;
        const removing = isDocRemoving(ctx, projectId, docId);
        const hasUnsavedLocalDraft = Boolean(work?.dirty || work?.pending);
        const isCachedLocally = Boolean(head.cached);
        const offlineUnavailable = !sync.online && !isCachedLocally;
        const { title, rawTitle, titleTruncated } = resolveHeadTitle(head, titleState);
        const createdAt = normalizeCloudTimestamp(head.createdAt);
        const updatedAt = normalizeCloudTimestamp(head.updatedAt);
        const width = Number.isFinite(head.width) ? Math.round(head.width) : 0;
        const height = Number.isFinite(head.height) ? Math.round(head.height) : 0;
        const slideCount = Number.isInteger(head.slideCount) && head.slideCount > 0 ? head.slideCount : 1;
        const kind = head.docType === 'card' ? 'card' : 'template';

        let validStructure = true;
        let invalidReason = null;
        if (removing) {
          validStructure = false;
          invalidReason = 'Документ удаляется в Google Drive.';
        } else if (hasConflict) {
          validStructure = false;
          invalidReason = 'Обнаружен конфликт версий — разрешите конфликт перед экспортом.';
        } else if (offlineUnavailable) {
          validStructure = false;
          invalidReason = 'Только в облаке — нет проверенного локального кэша для работы офлайн.';
        } else if (!(width > 0 && width <= 5000 && height > 0 && height <= 5000)) {
          validStructure = false;
          invalidReason = 'Некорректные размеры холста в метаданных.';
        }

        const savedSignature = computeCloudSignature(head, title);
        const meta = {
          documentId: docId,
          projectId,
          accountId: binding.accountId,
          revisionId: head.revisionId,
          cloudRevisionId: head.revisionId,
          sourceSha256: head.sourceSha256 || '',
          sourceSizeBytes: Number.isFinite(head.sourceSizeBytes) ? head.sourceSizeBytes : 0,
          epoch: head.epoch || '',
          title,
          rawTitle,
          kind,
          isSeries: slideCount > 1,
          slideCount,
          width,
          height,
          createdAt,
          updatedAt,
          hasDate: Boolean(createdAt),
          validStructure,
          invalidReason,
          savedSignature,
          thumbnailUrl: null,
          isCachedLocally,
          offlineUnavailable,
          hasConflict,
          hasUnsavedLocalDraft,
          metadataIncomplete: titleTruncated,
          metadataHint: titleTruncated ? 'Название сокращено в индексе Drive; полное название уточнится при загрузке.' : null,
        };

        selectedCatalogMeta.set(metaCacheKey(projectId, docId), {
          projectId,
          docId,
          revisionId: head.revisionId,
          sourceSha256: head.sourceSha256 || '',
          sourceFileId: head.sourceFileId || '',
          sourceSizeBytes: meta.sourceSizeBytes,
          epoch: head.epoch || '',
          title,
          createdAt,
          updatedAt,
          width,
          height,
          slideCount,
          kind,
        });
        out.push(meta);
      }

      return out;
    },

    async getDocumentSnapshot(projectId, documentId, { signal, expectedMeta } = {}) {
      if (typeof projectId !== 'string' || !projectId) {
        throw new BatchSourceError('source.project-required', 'Не выбран облачный проект.');
      }
      if (typeof documentId !== 'string' || !documentId) {
        throw new BatchSourceError('source.doc-missing', 'Не указан идентификатор документа.');
      }

      const { sync, binding } = checkActive({ signal });
      const { ctx } = binding;
      const combinedSignal = combineSignals(signal, binding.controllerSignal);

      const expected = expectedMeta || selectedCatalogMeta.get(metaCacheKey(projectId, documentId));
      const expectedRevId = expected?.cloudRevisionId || expected?.revisionId || '';
      if (!expected || !expectedRevId) {
        throw new BatchSourceError('source.doc-missing', 'Выбранная облачная ревизия не найдена. Обновите список.');
      }
      const expectedEpoch = expected.epoch || '';
      const expectedSha = expected.sourceSha256 || '';

      if (isDocRemoving(ctx, projectId, documentId)) {
        throw new BatchSourceError('source.doc-missing', 'Документ удаляется в Google Drive.');
      }

      const key = docMapKey(projectId, documentId);
      const preWork = ctx.states?.get?.(key);
      const preTitleState = ctx.titles?.get?.(key);
      if (preWork?.conflict || ctx.conflicts?.has?.(key) || preTitleState?.conflict) {
        throw new BatchSourceError('source.doc-conflict', 'В документе есть неразрешённый конфликт версий или названия.');
      }

      // Remote freshness check for THIS document only when online (never silently substitute revision).
      if (sync.online && typeof ctx.library?.scanDocument === 'function') {
        let scan;
        try {
          scan = await ctx.library.scanDocument(projectId, documentId, combinedSignal);
        } catch (error) {
          throw mapCloudError(error, combinedSignal, 'source.network-unavailable', 'Не удалось проверить актуальность документа в Google Drive.');
        }
        assertCloudBinding(sync, binding, { signal });
        if (scan?.retired) {
          throw new BatchSourceError('source.doc-missing', 'Проект удалён из Google Drive.');
        }
        const docRows = (scan?.rows || []).filter(r => r.docId === documentId);
        const active = docRows.filter(r => !r.deleted && !r.missingRemote);
        const heads = active.filter(r => r.head);
        if (scan?.invalid || active.some(r => r.conflict || r.duplicate || r.cycle || r.missingParent) || heads.length > 1) {
          throw new BatchSourceError(
            'source.doc-conflict',
            'В документе обнаружен конфликт версий в Google Drive. Обновите список и разрешите конфликт.',
          );
        }
        if (!active.length || !heads.length) {
          throw new BatchSourceError(
            'source.doc-missing',
            'Документ удалён или перенесён из проекта в Google Drive после выбора.',
          );
        }
        const liveHead = heads[0];
        if (
          liveHead.revisionId !== expectedRevId ||
          (expectedSha && liveHead.sourceSha256 !== expectedSha) ||
          (liveHead.epoch || '') !== expectedEpoch
        ) {
          throw new BatchSourceError(
            'source.revision-changed',
            'Документ обновился в Google Drive после выбора. Обновите список и выберите актуальную ревизию.',
          );
        }
      }

      // Local scoped catalog & status check (runs both online and offline).
      let catalogRows = [];
      if (typeof ctx.library?.readCatalog === 'function') {
        try {
          catalogRows = await ctx.library.readCatalog(projectId);
        } catch (error) {
          throw mapCloudError(error, combinedSignal, 'source.db-unavailable', 'Облачный каталог недоступен.');
        }
        assertCloudBinding(sync, binding, { signal });
      }
      const localDocRows = (Array.isArray(catalogRows) ? catalogRows : [])
        .filter(r => r.clientId === binding.clientId && r.accountId === binding.accountId && r.projectId === projectId && r.docId === documentId);
      const localActive = localDocRows.filter(r => !r.deleted && !r.missingRemote);
      const localHeads = localActive.filter(r => r.head);
      if (localActive.some(r => r.conflict || r.duplicate || r.cycle || r.missingParent) || localHeads.length > 1) {
        throw new BatchSourceError('source.doc-conflict', 'В локальном каталоге обнаружен конфликт версий документа.');
      }
      if (localHeads.length === 1) {
        const lh = localHeads[0];
        if (lh.revisionId !== expectedRevId || (expectedSha && lh.sourceSha256 !== expectedSha)) {
          throw new BatchSourceError(
            'source.revision-changed',
            'Документ обновился после выбора. Обновите список и выберите актуальную ревизию.',
          );
        }
      }

      let statusRow;
      try {
        statusRow = await ctx.library.status(projectId, documentId, expectedRevId);
      } catch (error) {
        throw mapCloudError(error, combinedSignal, 'source.doc-missing', 'Выбранная ревизия отсутствует в каталоге.');
      }
      assertCloudBinding(sync, binding, { signal });
      if (statusRow.deleted || statusRow.missingRemote) {
        throw new BatchSourceError('source.doc-missing', 'Выбранная облачная ревизия удалена или недоступна.');
      }
      if (statusRow.conflict || statusRow.duplicate || statusRow.cycle || statusRow.missingParent) {
        throw new BatchSourceError('source.doc-conflict', 'В документе обнаружен конфликт версий.');
      }
      if (expectedSha && statusRow.sourceSha256 && statusRow.sourceSha256 !== expectedSha) {
        throw new BatchSourceError('source.revision-changed', 'Подпись ревизии изменилась после выбора. Обновите список.');
      }
      if (!sync.online && !statusRow.cached) {
        throw new BatchSourceError(
          'source.network-unavailable',
          'Документ отсутствует в проверенном локальном кэше и недоступен офлайн.',
        );
      }

      // Read strictly ONE saved cloud revision (never drafts, never working copies).
      let decoded;
      try {
        decoded = await ctx.library.source(projectId, documentId, expectedRevId, {
          cacheOnly: !sync.online,
          cancel: combinedSignal,
          touchAccess: true,
        });
      } catch (error) {
        throw mapCloudError(error, combinedSignal, 'source.read-failed', 'Не удалось загрузить облачную ревизию документа.');
      }
      assertCloudBinding(sync, binding, { signal });

      // Release raw .kartodoc bytes immediately once unpacked.
      const packageSha256 = decoded?.packageSha256 || '';
      const manifest = decoded?.manifest;
      const doc = decoded?.doc;
      const dependencies = decoded?.dependencies;
      if (decoded && typeof decoded === 'object') decoded.bytes = null;

      if (!isPlainRecord(manifest) || !isPlainRecord(doc)) {
        throw new BatchSourceError('source.doc-invalid', 'Распакованная облачная ревизия повреждена.');
      }
      if (manifest.projectId !== projectId || doc.projectId !== projectId) {
        throw new BatchSourceError('source.project-mismatch', 'Документ принадлежит другому проекту.');
      }
      if (manifest.docId !== documentId || manifest.revisionId !== expectedRevId || doc.id !== documentId) {
        throw new BatchSourceError('source.doc-invalid', 'Идентичность загруженной облачной ревизии не совпадает с выбранной.');
      }
      if (expectedSha && packageSha256 !== expectedSha) {
        throw new BatchSourceError('source.doc-invalid', 'Контрольная сумма SHA-256 загруженной ревизии не совпадает.');
      }

      // Hydrate embedded vector shapes without mutating global app shape catalog.
      hydrateEmbeddedShapes(doc, dependencies?.shapeCatalogEntries);

      // Apply confirmed cloud title (or full manifest title resolving catalog truncation).
      const liveTitleState = ctx.titles?.get?.(key);
      if (liveTitleState?.conflict) {
        throw new BatchSourceError('source.doc-conflict', 'В документе обнаружен конфликт названия.');
      }
      if (
        liveTitleState &&
        !liveTitleState.pending &&
        liveTitleState.epoch === (expectedEpoch || statusRow.epoch || '') &&
        typeof liveTitleState.title === 'string' &&
        liveTitleState.title.trim()
      ) {
        doc.title = liveTitleState.title.trim();
      } else if (typeof manifest.title === 'string' && manifest.title.trim()) {
        doc.title = manifest.title.trim();
      }

      // Lazily resolve only fonts referenced by THIS document.
      const docFonts = await resolvePerDocumentFonts(doc, dependencies?.fonts, sync, binding, combinedSignal);
      assertCloudBinding(sync, binding, { signal });

      const createdAt = normalizeCloudTimestamp(manifest.createdAt);
      const updatedAt = normalizeCloudTimestamp(manifest.updatedAt);
      const slideCount = Array.isArray(doc.slides) && doc.slides.length > 0 ? doc.slides.length : 1;
      const title = typeof doc.title === 'string' && doc.title.trim() ? doc.title.trim() : 'Без названия';
      const meta = {
        documentId,
        projectId,
        accountId: binding.accountId,
        revisionId: manifest.revisionId,
        cloudRevisionId: manifest.revisionId,
        sourceSha256: packageSha256,
        sourceSizeBytes: statusRow.sourceSizeBytes || 0,
        epoch: statusRow.epoch || expectedEpoch,
        title,
        rawTitle: typeof doc.title === 'string' ? doc.title : '',
        kind: doc.type === 'card' ? 'card' : 'template',
        isSeries: slideCount > 1,
        slideCount,
        width: Number.isFinite(doc.width) ? Math.round(doc.width) : Math.round(manifest.width || 0),
        height: Number.isFinite(doc.height) ? Math.round(doc.height) : Math.round(manifest.height || 0),
        createdAt,
        updatedAt,
        hasDate: Boolean(createdAt),
        validStructure: true,
        invalidReason: null,
        savedSignature: computeCloudSignature({
          projectId,
          docId: documentId,
          revisionId: manifest.revisionId,
          sourceSha256: packageSha256,
          epoch: statusRow.epoch || expectedEpoch,
          createdAt: manifest.createdAt,
          updatedAt: manifest.updatedAt,
          docType: doc.type,
          width: doc.width,
          height: doc.height,
          slideCount,
        }, title),
        thumbnailUrl: null,
        isCachedLocally: true,
        offlineUnavailable: false,
        hasConflict: false,
        hasUnsavedLocalDraft: Boolean(preWork?.dirty || preWork?.pending),
        metadataIncomplete: false,
        metadataHint: null,
      };

      return {
        snapshot: doc,
        meta,
        dependencies: { fonts: docFonts },
        dispose() {
          docFonts.length = 0;
        },
      };
    },

    async getFonts({ signal } = {}) {
      const { sync, binding } = checkActive({ signal });
      assertCloudBinding(sync, binding, { signal });
      if (typeof sync.fonts?.listUnifiedFonts === 'function') {
        return sync.fonts.listUnifiedFonts() || [];
      }
      return typeof getLocalFonts === 'function' ? (getLocalFonts() || []) : [];
    },

    async diagnoseFonts(_projectId, _documentIds, { signal } = {}) {
      const { sync, binding } = checkActive({ signal });
      assertCloudBinding(sync, binding, { signal });
      const list = typeof sync.fonts?.listUnifiedFonts === 'function'
        ? (sync.fonts.listUnifiedFonts() || [])
        : [];
      const broken = list.filter(f => f?.status === 'error');
      return {
        ready: broken.length === 0,
        missingFamilies: [...new Set(broken.map(f => f.originalFamily || f.family).filter(Boolean))],
        details: broken.map(f => `${f.originalFamily || f.family}: ${f.error || 'ошибка синхронизации'}`),
      };
    },
  };
}
