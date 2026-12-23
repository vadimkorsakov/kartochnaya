import { sha256Hex } from '../exchange/sha256.mjs';
import { BUILTIN_FONT_FAMILIES } from '../backup/selective-restore.mjs';
import { fontBuffer, readFontMetadata } from '../render/font-metadata.mjs';
import { resolveRichTextStyle, richTextSpans } from '../render/rich-text-layout.mjs';
import { embeddedFontPermitted, isSystemFont } from '../render/system-fonts.mjs';
import { normalizeTimestampToIso } from './figma-batch-calendar.mjs';
import { hasValidFontMagic } from './figma-batch-font-alias.mjs';
import { BATCH_HISTORY_STORAGE_KEY } from './figma-batch-history.mjs';
import { BatchSourceError } from './figma-batch-source.mjs';

const SCOPE_PREFIX = 'karto-cloud-figma-scope-v1:';
const UNSAFE_ID_RE = /[\u0000-\u001f\u007f]/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const isSha = value => typeof value === 'string' && SHA256_HEX_RE.test(value);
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

function clearTransientFonts(fonts) {
  if (!Array.isArray(fonts)) return;
  for (const font of fonts) {
    if (font && typeof font === 'object' && 'data' in font) {
      font.data = '';
    }
  }
  fonts.length = 0;
}

function findMatchingFontRecords(list, face) {
  const fam = face.family.toLowerCase();
  return list.filter(item => {
    if (!item || typeof item !== 'object') return false;
    const origFam = typeof item.originalFamily === 'string' ? item.originalFamily.toLowerCase() : '';
    const itemFam = typeof item.family === 'string' ? item.family.toLowerCase() : '';
    if (itemFam !== fam && origFam !== fam) return false;
    return normalizeWeightNumber(item.weight) === face.weight &&
      normalizeFontStyle(item.style) === face.style;
  });
}

function fontMetaMatchesFace(st, fontId, face, localById) {
  const fam = face.family.toLowerCase();
  const candidates = [
    st?.meta,
    st?.pendingPayload,
    ...(Array.isArray(st?.conflict?.versions) ? st.conflict.versions : []),
    localById?.get(fontId),
  ];
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    const cFam = typeof c.family === 'string' ? c.family.toLowerCase() : '';
    const cOrig = typeof c.originalFamily === 'string' ? c.originalFamily.toLowerCase() : '';
    const cSha = typeof c.fontSha === 'string' && c.fontSha.length >= 8
      ? c.fontSha
      : (typeof c.signature === 'string' && c.signature.length >= 8 ? c.signature : '');
    const shaPrefix = cSha ? `${cFam} · ${cSha.slice(0, 8)}` : '';
    if (cFam !== fam && cOrig !== fam && shaPrefix !== fam) continue;
    if (normalizeWeightNumber(c.weight) === face.weight && normalizeFontStyle(c.style) === face.style) {
      return true;
    }
  }
  return false;
}

function collectAuthoritativeCloudFontRecords(sync, binding) {
  if (typeof sync.fonts?.listCloudFontRecords === 'function') {
    return sync.fonts.listCloudFontRecords() || [];
  }
  const ctx = binding?.ctx;
  if (ctx?.fontMeta instanceof Map) {
    const items = [];
    for (const [fontId, st] of ctx.fontMeta) {
      const m = st?.meta || null;
      const fontErr = ctx.fontErrors?.get?.(fontId) || st?.error || '';
      const conflict = st?.conflict || null;
      const pending = Boolean(st?.pending);
      const cloudDeleted = Boolean(m?.deleted);
      const hasCloud = Boolean(m && !m.deleted);
      const sha = m?.fontSha || '';
      const originalFamily = m?.family || st?.pendingPayload?.family || '';
      const disambiguatedFamily = (originalFamily && isSha(sha) &&
        !originalFamily.toLowerCase().endsWith(' · ' + sha.slice(0, 8)))
        ? `${originalFamily} · ${sha.slice(0, 8)}`
        : '';
      items.push({
        id: fontId,
        name: m?.name || originalFamily,
        family: originalFamily,
        originalFamily,
        disambiguatedFamily,
        weight: normalizeWeightNumber(m?.weight ?? st?.pendingPayload?.weight ?? 400),
        style: normalizeFontStyle(m?.style || st?.pendingPayload?.style || 'normal'),
        exchangeStyle: m?.exchangeStyle || '',
        signature: sha,
        cloudSignature: hasCloud ? sha : '',
        size: Number(m?.size || 0),
        cloud: hasCloud ? m : null,
        rawMeta: m,
        pendingPayload: st?.pendingPayload || null,
        conflict,
        pending,
        cloudDeleted,
        error: fontErr,
        status: fontErr ? 'error' : conflict ? 'conflict' : pending ? 'pending' : cloudDeleted ? 'deleted' : hasCloud ? 'cloud' : 'unknown',
      });
    }
    return items;
  }
  return typeof sync.fonts?.listUnifiedFonts === 'function'
    ? (sync.fonts.listUnifiedFonts() || [])
    : [];
}

function isCloudFontEntry(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.cloud && !item.cloud.deleted && !item.cloudDeleted) return true;
  return !item.local && item.status !== 'local' && item.status !== undefined && !item.cloudDeleted;
}

function fontEntryHasBlockingIssue(entry) {
  if (!entry || typeof entry !== 'object') return false;
  return Boolean(
    entry.status === 'error' ||
    entry.error ||
    entry.status === 'conflict' ||
    entry.conflict ||
    entry.status === 'pending' ||
    entry.pending,
  );
}

function validateResolvedFontRecord(record, face, { expectedSha, requireSignature = false } = {}) {
  if (!record || typeof record.data !== 'string' || !record.data) {
    throw new BatchSourceError('source.font-load-failed', `Шрифт «${face.family}» вернул пустые данные.`);
  }
  const buf = fontBuffer(record.data);
  if (!buf || !hasValidFontMagic(buf)) {
    throw new BatchSourceError('source.font-load-failed', `Данные шрифта «${face.family}» повреждены или имеют недопустимый формат.`);
  }
  const actualSha = sha256Hex(new Uint8Array(buf));
  if (requireSignature && !isSha(expectedSha)) {
    throw new BatchSourceError('source.font-load-failed', `Отсутствует обязательная подпись SHA-256 шрифта «${face.family}».`);
  }
  if (expectedSha) {
    if (!isSha(expectedSha) || actualSha !== expectedSha) {
      throw new BatchSourceError('source.font-load-failed', `Контрольная сумма SHA-256 шрифта «${face.family}» не совпадает.`);
    }
    if (requireSignature && (!isSha(record.signature) || record.signature !== expectedSha)) {
      throw new BatchSourceError('source.font-load-failed', `Подпись загруженного шрифта «${face.family}» отсутствует или не совпадает.`);
    }
    if (!requireSignature && record.signature !== undefined && record.signature !== '' &&
        (!isSha(record.signature) || record.signature !== expectedSha)) {
      throw new BatchSourceError('source.font-load-failed', `Подпись шрифта «${face.family}» не совпадает.`);
    }
  } else if (record.signature !== undefined && record.signature !== '' &&
      (!isSha(record.signature) || record.signature !== actualSha)) {
    throw new BatchSourceError('source.font-load-failed', `Подпись шрифта «${face.family}» не совпадает с содержимым файла.`);
  }
  if (isSystemFont(record.family || face.family) && !embeddedFontPermitted(buf)) {
    throw new BatchSourceError('source.font-load-failed', `Использование системного шрифта «${face.family}» не разрешено.`);
  }
  let names;
  try {
    names = readFontMetadata(buf);
  } catch {
    throw new BatchSourceError('source.font-load-failed', `Не удалось прочитать метаданные шрифта «${face.family}».`);
  }
  const byteExchangeStyle = (typeof names?.typographicSubfamily === 'string' && names.typographicSubfamily.trim())
    ? names.typographicSubfamily.trim()
    : (typeof names?.subfamily === 'string' && names.subfamily.trim() ? names.subfamily.trim() : '');
  const exchangeStyle = byteExchangeStyle ||
    ((typeof record.exchangeStyle === 'string' && record.exchangeStyle.trim())
      ? record.exchangeStyle.trim()
      : '');
  if (!exchangeStyle) {
    throw new BatchSourceError('source.font-load-failed', `Не удалось определить начертание (exchangeStyle) шрифта «${face.family}».`);
  }
  return {
    ...record,
    family: face.family,
    weight: face.weight,
    style: face.style,
    signature: actualSha,
    exchangeStyle,
  };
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
    const cloudRecords = collectAuthoritativeCloudFontRecords(sync, binding);

    const docFonts = [];
    const seenSlots = new Set();

    const loadTransientCloudFont = async (cloudCandidate, face, expectedSha) => {
      if (typeof sync.fonts?.readFontForTransientUse !== 'function') {
        throw new BatchSourceError(
          'source.font-load-failed',
          `Изолированная загрузка облачного шрифта «${face.family}» недоступна.`,
        );
      }
      let loaded;
      try {
        loaded = await sync.fonts.readFontForTransientUse(cloudCandidate.id, {
          signal: combinedSignal,
          expectedSignature: expectedSha,
        });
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
      return validateResolvedFontRecord(loaded?.record, face, {
        expectedSha,
        requireSignature: true,
      });
    };

    try {
      for (const face of referencedFaces) {
        if (combinedSignal?.aborted) throw abortSourceError(combinedSignal);
        const slotKey = `${face.family.toLowerCase()}\u0000${face.weight}\u0000${face.style}`;
        if (seenSlots.has(slotKey)) continue;
        seenSlots.add(slotKey);

        // 1. Embedded font inside this .kartodoc revision always takes priority over local fonts.
        const embeddedMatches = findMatchingFontRecords(embeddedList, face);
        if (embeddedMatches.length > 0) {
          const validated = embeddedMatches.map(item =>
            validateResolvedFontRecord(item, face, {
              expectedSha: item.signature || undefined,
              requireSignature: false,
            }));
          const uniqueShas = new Set(validated.map(v => v.signature));
          if (uniqueShas.size > 1) {
            throw new BatchSourceError('source.font-load-failed', `Встроенный шрифт «${face.family}» неоднозначен (несколько разных файлов).`);
          }
          docFonts.push(validated[0]);
          continue;
        }

        // 2. Check raw cloud font state (conflicts, fontErrors, pending) BEFORE any local reuse.
        const localById = new Map(localList.filter(f => f && f.id).map(f => [f.id, f]));
        const ctxFontMeta = binding?.ctx?.fontMeta;
        const ctxFontErrors = binding?.ctx?.fontErrors;
        if (ctxFontMeta instanceof Map) {
          for (const [fontId, st] of ctxFontMeta) {
            if (!fontMetaMatchesFace(st, fontId, face, localById)) continue;
            if (st?.conflict) {
              throw new BatchSourceError('source.font-load-failed', `Облачный шрифт «${face.family}» содержит конфликт синхронизации.`);
            }
            if (ctxFontErrors?.has?.(fontId) || st?.error) {
              throw new BatchSourceError('source.font-load-failed', `Облачный шрифт «${face.family}» содержит ошибку синхронизации: ${ctxFontErrors?.get?.(fontId) || st?.error}`);
            }
            if (st?.pending) {
              throw new BatchSourceError('source.font-load-failed', `Синхронизация облачного шрифта «${face.family}» ещё не завершена.`);
            }
          }
        }
        if (ctxFontErrors instanceof Map) {
          for (const [fontId, err] of ctxFontErrors) {
            if (ctxFontMeta instanceof Map && ctxFontMeta.has(fontId)) continue;
            const localRec = localById.get(fontId);
            if (!localRec || !fontMetaMatchesFace(null, fontId, face, localById)) continue;
            throw new BatchSourceError('source.font-load-failed', `Облачный шрифт «${face.family}» содержит ошибку синхронизации: ${err || 'ошибка синхронизации'}`);
          }
        }

        // Resolve full undeduplicated authoritative cloud candidates (independent of UI listUnifiedFonts).
        const famLower = face.family.toLowerCase();
        const exactDisambiguatedCloud = [];
        const allSlotMatches = [];
        for (const item of cloudRecords) {
          if (!item || typeof item !== 'object') continue;
          if (normalizeWeightNumber(item.weight) !== face.weight || normalizeFontStyle(item.style) !== face.style) continue;
          const origFam = typeof item.originalFamily === 'string' ? item.originalFamily.toLowerCase() : '';
          const itemFam = typeof item.family === 'string' ? item.family.toLowerCase() : '';
          const sha = item.cloud?.fontSha || item.rawMeta?.fontSha || item.cloudSignature || item.signature || '';
          const disambigFam = (typeof item.disambiguatedFamily === 'string' && item.disambiguatedFamily)
            ? item.disambiguatedFamily.toLowerCase()
            : ((origFam && isSha(sha)) ? `${origFam} · ${sha.slice(0, 8)}` : '');
          const isExactDisambig =
            (disambigFam && disambigFam === famLower && disambigFam !== origFam) ||
            (itemFam === famLower && origFam && itemFam !== origFam);
          if (isExactDisambig) {
            exactDisambiguatedCloud.push(item);
          }
          if (itemFam === famLower || origFam === famLower || (disambigFam && disambigFam === famLower)) {
            allSlotMatches.push(item);
          }
        }

        const scopedCandidates = exactDisambiguatedCloud.length > 0
          ? exactDisambiguatedCloud
          : allSlotMatches;
        for (const candidate of scopedCandidates) {
          if (fontEntryHasBlockingIssue(candidate)) {
            throw new BatchSourceError('source.font-load-failed', `Облачный шрифт «${face.family}» содержит ошибку, конфликт или незавершённую синхронизацию.`);
          }
        }

        const localMatches = findMatchingFontRecords(localList, face);
        const cloudMatches = scopedCandidates.filter(isCloudFontEntry);
        const deletedMatches = scopedCandidates.filter(item =>
          Boolean(item.cloudDeleted || item.rawMeta?.deleted || item.cloud?.deleted));

        if (cloudMatches.length > 0) {
          const cloudShas = new Set();
          for (const candidate of cloudMatches) {
            // Authoritative SHA for cloud-referenced fonts is strictly cloud.fontSha (never local signature).
            const candidateSha = candidate.cloud?.fontSha || '';
            if (!isSha(candidateSha)) {
              throw new BatchSourceError('source.font-load-failed', `У облачного шрифта «${face.family}» отсутствует валидная подпись SHA-256.`);
            }
            cloudShas.add(candidateSha);
          }
          if (cloudShas.size > 1) {
            throw new BatchSourceError(
              'source.font-load-failed',
              `Найдено несколько разных облачных шрифтов для «${face.family}» (${face.weight} ${face.style}). Выберите точное начертание.`,
            );
          }
          const [cloudSha] = cloudShas;

          // Reuse a local font ONLY after all conflict/error/pending/deleted checks pass AND
          // its actual binary SHA-256 matches the authoritative cloud.fontSha (regardless of local ID).
          let verifiedLocal = null;
          for (const localItem of localMatches) {
            const buf = fontBuffer(localItem?.data);
            if (!buf || !hasValidFontMagic(buf)) continue;
            if (sha256Hex(new Uint8Array(buf)) === cloudSha) {
              verifiedLocal = validateResolvedFontRecord(localItem, face, {
                expectedSha: cloudSha,
                requireSignature: false,
              });
              break;
            }
          }
          if (verifiedLocal) {
            continue;
          }

          docFonts.push(await loadTransientCloudFont(cloudMatches[0], face, cloudSha));
          continue;
        }

        if (deletedMatches.length > 0) {
          throw new BatchSourceError(
            'source.font-missing',
            `Шрифт «${face.family}» (${face.weight} ${face.style}) удалён в облачной библиотеке. Локальная копия не подставлена автоматически.`,
          );
        }

        // 3. Built-in / system fonts are resolved by createBrowserExchangeFonts.
        if (isBuiltinOrSystemCompat(face.family)) {
          continue;
        }

        // 4. Unsynchronized local-only font cannot safely prove identity for a cloud revision.
        if (localMatches.length > 0) {
          throw new BatchSourceError(
            'source.font-missing',
            `Шрифт «${face.family}» (${face.weight} ${face.style}) не встроен в облачную ревизию и отсутствует в облачной библиотеке. Локальный одноимённый шрифт не подставлен без подтверждения идентичности.`,
          );
        }

        // 5. Missing non-builtin font: fail explicitly rather than silently substituting.
        throw new BatchSourceError(
          'source.font-missing',
          `Шрифт «${face.family}» (${face.weight} ${face.style}) отсутствует в документе, на устройстве и в облачной библиотеке.`,
        );
      }

      return docFonts;
    } catch (error) {
      clearTransientFonts(docFonts);
      throw error;
    }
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
        const hasValidKind = head.docType === 'card' || head.docType === 'template';
        const kind = hasValidKind ? head.docType : 'unknown';
        const hasValidSlideCount = Number.isInteger(head.slideCount) && head.slideCount > 0;
        const slideCount = hasValidSlideCount ? head.slideCount : null;
        const hasValidDimensions =
          Number.isFinite(head.width) && head.width > 0 && head.width <= 5000 &&
          Number.isFinite(head.height) && head.height > 0 && head.height <= 5000;
        const width = hasValidDimensions ? Math.round(head.width) : null;
        const height = hasValidDimensions ? Math.round(head.height) : null;
        const hasValidRevision = typeof head.revisionId === 'string' && head.revisionId.length > 0;
        const sourceSizeBytes = Number.isFinite(head.sourceSizeBytes) && head.sourceSizeBytes >= 0
          ? head.sourceSizeBytes
          : null;

        let validStructure = true;
        let invalidReason = null;
        if (removing) {
          validStructure = false;
          invalidReason = 'Документ удаляется в Google Drive.';
        } else if (hasConflict) {
          validStructure = false;
          invalidReason = 'Обнаружен конфликт версий — разрешите конфликт перед экспортом.';
        } else if (!hasValidRevision) {
          validStructure = false;
          invalidReason = 'В метаданных каталога отсутствует идентификатор ревизии.';
        } else if (!hasValidKind) {
          validStructure = false;
          invalidReason = 'Неизвестный тип документа в метаданных каталога.';
        } else if (!hasValidSlideCount) {
          validStructure = false;
          invalidReason = 'Некорректное число холстов в метаданных каталога.';
        } else if (offlineUnavailable) {
          validStructure = false;
          invalidReason = 'Только в облаке — нет проверенного локального кэша для работы офлайн.';
        } else if (!hasValidDimensions) {
          validStructure = false;
          invalidReason = 'Некорректные размеры холста в метаданных.';
        }

        const metadataStructurallyIncomplete = !hasValidKind || !hasValidSlideCount || !hasValidDimensions || !hasValidRevision;
        const metadataIncomplete = titleTruncated || metadataStructurallyIncomplete;
        const metadataHint = titleTruncated && metadataStructurallyIncomplete
          ? 'Название сокращено в индексе Drive, и часть метаданных каталога отсутствует или повреждена; обновите каталог.'
          : metadataStructurallyIncomplete
            ? 'Часть метаданных каталога отсутствует или повреждена; обновите каталог.'
            : titleTruncated
              ? 'Название сокращено в индексе Drive; полное название уточнится при загрузке.'
              : null;

        const savedSignature = computeCloudSignature(head, title);
        const meta = {
          documentId: docId,
          projectId,
          accountId: binding.accountId,
          revisionId: hasValidRevision ? head.revisionId : null,
          cloudRevisionId: hasValidRevision ? head.revisionId : null,
          sourceSha256: head.sourceSha256 || '',
          sourceSizeBytes,
          epoch: head.epoch || '',
          title,
          rawTitle,
          kind,
          isSeries: hasValidSlideCount ? slideCount > 1 : false,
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
          titleTruncated,
          metadataStructurallyIncomplete,
          metadataIncomplete,
          metadataHint,
        };

        selectedCatalogMeta.set(metaCacheKey(projectId, docId), {
          projectId,
          docId,
          revisionId: meta.revisionId,
          cloudRevisionId: meta.cloudRevisionId,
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

    // Fail-closed drift verification across critical intervals (before/after `source`,
    // after lazy font loading, after `createExport`, and right before archive assembly /
    // history persistence including delayed `partial-confirm`).
    // Boundary note: Google Drive API v3 has no atomic multi-document snapshots, so a
    // narrow remote TOCTOU window after the final `scanDocument` HTTP response remains
    // fundamentally irreducible on the Drive side.
    async verifyDocumentsUnchanged(projectId, expectedMetas, { signal, checkRemote = true } = {}) {
      if (typeof projectId !== 'string' || !projectId) {
        throw new BatchSourceError('source.project-required', 'Не выбран облачный проект.');
      }
      if (!Array.isArray(expectedMetas) || !expectedMetas.length) return;
      const { sync, binding } = checkActive({ signal, allowOfflineTransition: false });
      const { ctx } = binding;
      const combinedSignal = combineSignals(signal, binding.controllerSignal);

      if (binding.online && checkRemote && !sync.online) {
        throw new BatchSourceError(
          'source.network-unavailable',
          'Соединение с Google Drive потеряно — невозможно подтвердить актуальность облачной ревизии.',
        );
      }

      const normalized = expectedMetas.map(raw => {
        const docId = raw?.documentId || raw?.docId || '';
        const cached = selectedCatalogMeta.get(metaCacheKey(projectId, docId));
        const expected = raw || cached;
        const expectedRevId = expected?.cloudRevisionId || expected?.sourceRevisionId ||
          (expected?.sourceEpoch === undefined ? expected?.revisionId : '') || cached?.cloudRevisionId || '';
        if (!docId || !expectedRevId) {
          throw new BatchSourceError('source.doc-missing', 'Выбранная облачная ревизия не найдена. Обновите список.');
        }
        return {
          docId,
          expectedRevId,
          expectedEpoch: expected?.sourceEpoch ?? expected?.epoch ?? cached?.epoch ?? '',
          expectedSha: expected?.sourceSha256 || cached?.sourceSha256 || '',
        };
      });

      const assertLocalFlags = () => {
        for (const item of normalized) {
          if (isDocRemoving(ctx, projectId, item.docId)) {
            throw new BatchSourceError('source.doc-missing', 'Документ удаляется в Google Drive.');
          }
          const key = docMapKey(projectId, item.docId);
          const work = ctx.states?.get?.(key);
          const titleState = ctx.titles?.get?.(key);
          if (work?.conflict || ctx.conflicts?.has?.(key) || titleState?.conflict) {
            throw new BatchSourceError('source.doc-conflict', 'В документе есть неразрешённый конфликт версий или названия.');
          }
          if (titleState && !titleState.pending && titleState.epoch && titleState.epoch !== item.expectedEpoch) {
            throw new BatchSourceError(
              'source.revision-changed',
              'Документ обновился в Google Drive после выбора. Обновите список и выберите актуальную ревизию.',
            );
          }
        }
      };

      assertLocalFlags();

      // Remote metadata-only freshness check (1 doc -> single doc scan; >1 docs -> 1 project metadata scan).
      if (sync.online && checkRemote && typeof ctx.library?.scanDocument === 'function') {
        let scan;
        const onlyDoc = normalized.length === 1 ? normalized[0].docId : null;
        try {
          scan = await ctx.library.scanDocument(projectId, onlyDoc, combinedSignal);
        } catch (error) {
          throw mapCloudError(error, combinedSignal, 'source.network-unavailable', 'Не удалось проверить актуальность документа в Google Drive.');
        }
        assertCloudBinding(sync, binding, { signal, allowOfflineTransition: false });
        assertLocalFlags();
        if (scan?.retired) {
          throw new BatchSourceError('source.doc-missing', 'Проект удалён из Google Drive.');
        }
        if (scan?.invalid) {
          throw new BatchSourceError(
            'source.doc-conflict',
            'В метаданных проекта в Google Drive обнаружены повреждённые записи. Обновите список.',
          );
        }
        const allRows = Array.isArray(scan?.rows) ? scan.rows : [];
        for (const item of normalized) {
          const docRows = allRows.filter(r => r.docId === item.docId);
          const active = docRows.filter(r => !r.deleted && !r.missingRemote);
          const heads = active.filter(r => r.head);
          if (active.some(r => r.conflict || r.duplicate || r.cycle || r.missingParent) || heads.length > 1) {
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
            liveHead.revisionId !== item.expectedRevId ||
            (item.expectedSha && liveHead.sourceSha256 !== item.expectedSha) ||
            (liveHead.epoch || '') !== item.expectedEpoch
          ) {
            throw new BatchSourceError(
              'source.revision-changed',
              'Документ обновился в Google Drive после выбора. Обновите список и выберите актуальную ревизию.',
            );
          }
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
        assertCloudBinding(sync, binding, { signal, allowOfflineTransition: false });
        assertLocalFlags();
        for (const item of normalized) {
          const localDocRows = (Array.isArray(catalogRows) ? catalogRows : [])
            .filter(r => r.clientId === binding.clientId && r.accountId === binding.accountId && r.projectId === projectId && r.docId === item.docId);
          const localActive = localDocRows.filter(r => !r.deleted && !r.missingRemote);
          const localHeads = localActive.filter(r => r.head);
          if (localActive.some(r => r.conflict || r.duplicate || r.cycle || r.missingParent) || localHeads.length > 1) {
            throw new BatchSourceError('source.doc-conflict', 'В локальном каталоге обнаружен конфликт версий документа.');
          }
          if (localHeads.length === 0) {
            throw new BatchSourceError('source.doc-missing', 'Документ отсутствует в локальном каталоге. Обновите список.');
          }
          const lh = localHeads[0];
          if (
            lh.revisionId !== item.expectedRevId ||
            (item.expectedSha && lh.sourceSha256 !== item.expectedSha) ||
            (lh.epoch || '') !== item.expectedEpoch
          ) {
            throw new BatchSourceError(
              'source.revision-changed',
              'Документ обновился после выбора. Обновите список и выберите актуальную ревизию.',
            );
          }
        }
      }

      const statusRows = new Map();
      for (const item of normalized) {
        let statusRow;
        try {
          statusRow = await ctx.library.status(projectId, item.docId, item.expectedRevId);
        } catch (error) {
          throw mapCloudError(error, combinedSignal, 'source.doc-missing', 'Выбранная ревизия отсутствует в каталоге.');
        }
        assertCloudBinding(sync, binding, { signal, allowOfflineTransition: false });
        assertLocalFlags();
        if (statusRow.deleted || statusRow.missingRemote) {
          throw new BatchSourceError('source.doc-missing', 'Выбранная облачная ревизия удалена или недоступна.');
        }
        if (statusRow.conflict || statusRow.duplicate || statusRow.cycle || statusRow.missingParent) {
          throw new BatchSourceError('source.doc-conflict', 'В документе обнаружен конфликт версий.');
        }
        if (item.expectedSha && statusRow.sourceSha256 && statusRow.sourceSha256 !== item.expectedSha) {
          throw new BatchSourceError('source.revision-changed', 'Подпись ревизии изменилась после выбора. Обновите список.');
        }
        if ((statusRow.epoch || '') !== item.expectedEpoch) {
          throw new BatchSourceError('source.revision-changed', 'Состояние ревизии изменилось после выбора. Обновите список.');
        }
        if (!sync.online && !statusRow.cached) {
          throw new BatchSourceError(
            'source.network-unavailable',
            'Документ отсутствует в проверенном локальном кэше и недоступен офлайн.',
          );
        }
        statusRows.set(item.docId, statusRow);
      }

      return statusRows;
    },

    async verifyDocumentUnchanged(projectId, documentId, expectedMeta, { signal, checkRemote = true } = {}) {
      const expected = expectedMeta || selectedCatalogMeta.get(metaCacheKey(projectId, documentId));
      const map = await this.verifyDocumentsUnchanged(projectId, [{ ...expected, documentId }], { signal, checkRemote });
      return map?.get(documentId) || null;
    },

    async getDocumentSnapshot(projectId, documentId, { signal, expectedMeta } = {}) {
      if (typeof projectId !== 'string' || !projectId) {
        throw new BatchSourceError('source.project-required', 'Не выбран облачный проект.');
      }
      if (typeof documentId !== 'string' || !documentId) {
        throw new BatchSourceError('source.doc-missing', 'Не указан идентификатор документа.');
      }

      const { sync, binding } = checkActive({ signal, allowOfflineTransition: false });
      const { ctx } = binding;
      const combinedSignal = combineSignals(signal, binding.controllerSignal);

      const expected = expectedMeta || selectedCatalogMeta.get(metaCacheKey(projectId, documentId));
      const expectedRevId = expected?.cloudRevisionId || expected?.revisionId || '';
      if (!expected || !expectedRevId) {
        throw new BatchSourceError('source.doc-missing', 'Выбранная облачная ревизия не найдена. Обновите список.');
      }
      const expectedEpoch = expected.epoch || '';
      const expectedSha = expected.sourceSha256 || '';
      const key = docMapKey(projectId, documentId);
      const preWork = ctx.states?.get?.(key);

      // 1. Pre-read drift & conflict check (remote metadata + local catalog/status).
      const statusRow = await this.verifyDocumentUnchanged(projectId, documentId, expected, {
        signal,
        checkRemote: true,
      });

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
      assertCloudBinding(sync, binding, { signal, allowOfflineTransition: false });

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

      // 2. Post-source local drift check before touching fonts/shapes.
      await this.verifyDocumentUnchanged(projectId, documentId, expected, {
        signal,
        checkRemote: false,
      });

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
        liveTitleState.epoch === (expectedEpoch || statusRow?.epoch || '') &&
        typeof liveTitleState.title === 'string' &&
        liveTitleState.title.trim()
      ) {
        doc.title = liveTitleState.title.trim();
      } else if (typeof manifest.title === 'string' && manifest.title.trim()) {
        doc.title = manifest.title.trim();
      }

      // Lazily resolve only fonts referenced by THIS document (transient, zero resident leak).
      const docFonts = await resolvePerDocumentFonts(doc, dependencies?.fonts, sync, binding, combinedSignal);
      assertCloudBinding(sync, binding, { signal, allowOfflineTransition: false });

      // 3. Post-source & post-font drift check (closes both long async windows).
      try {
        await this.verifyDocumentUnchanged(projectId, documentId, expected, {
          signal,
          checkRemote: true,
        });
      } catch (error) {
        clearTransientFonts(docFonts);
        throw error;
      }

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
        sourceSizeBytes: statusRow?.sourceSizeBytes || 0,
        epoch: statusRow?.epoch || expectedEpoch,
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
          epoch: statusRow?.epoch || expectedEpoch,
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
        titleTruncated: false,
        metadataStructurallyIncomplete: false,
        metadataIncomplete: false,
        metadataHint: null,
      };

      return {
        snapshot: doc,
        meta,
        dependencies: { fonts: docFonts },
        dispose() {
          clearTransientFonts(docFonts);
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
      const list = collectAuthoritativeCloudFontRecords(sync, binding);
      const brokenById = new Map();
      for (const f of list) {
        if (!f) continue;
        if (f.status === 'error' || f.status === 'conflict' || f.error || f.conflict) {
          const family = f.originalFamily || f.family;
          const reason = f.error || (f.conflict ? 'конфликт синхронизации' : 'ошибка синхронизации');
          brokenById.set(f.id || family, { family, reason });
        }
      }
      const ctx = binding?.ctx;
      if (ctx?.fontMeta instanceof Map) {
        for (const [fontId, st] of ctx.fontMeta) {
          if (brokenById.has(fontId)) continue;
          const err = ctx.fontErrors?.get?.(fontId) || st?.error || '';
          if (err || st?.conflict) {
            const family = st?.meta?.family || fontId;
            const reason = err || 'конфликт синхронизации';
            brokenById.set(fontId, { family, reason });
          }
        }
      }
      if (ctx?.fontErrors instanceof Map) {
        for (const [fontId, err] of ctx.fontErrors) {
          if (brokenById.has(fontId)) continue;
          const family = ctx.fontMeta?.get?.(fontId)?.meta?.family || fontId;
          brokenById.set(fontId, { family, reason: String(err || 'ошибка синхронизации') });
        }
      }
      const broken = [...brokenById.values()];
      return {
        ready: broken.length === 0,
        missingFamilies: [...new Set(broken.map(f => f.family).filter(Boolean))],
        details: broken.map(f => `${f.family}: ${f.reason}`),
      };
    },
  };
}
