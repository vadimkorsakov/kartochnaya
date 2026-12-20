import { uploadWriter } from './upload-state.mjs';
import { sha256Hex } from '../../exchange/sha256.mjs';
import { isSystemFont } from '../../render/system-fonts.mjs';
import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { CLOUD_APP, assertAppPropertiesBudget } from './documents.mjs';
import {
  cacheCloudFontLocally,
  decodeDataUrl,
  downloadVerifiedFontBlob,
  encodeDataUrl,
  ensureResourceRoots,
  findOrUploadFontBlob,
  inspectFontBytes,
  readCachedCloudFont,
  verifyFontBlobOnDrive,
} from './asset-blobs.mjs';
import {
  FONT_META_KIND,
  META_MAX_BYTES,
  META_MIME,
  reconcileFolderMeta,
  resolveDagHeads,
  validMetaEntityId,
} from './resource-metadata.mjs';
import { advice } from './library-feedback.mjs';
import { downloadMedia, generateIds, pages, resumableUpload, validId } from './transport.mjs';

const docsStore = 'cloud_docs';
const fontsStore = 'fonts';
const cloudFontsStore = 'cloud_fonts';
const range = prefix => IDBKeyRange.bound(prefix, [...prefix, []], false, true);
const filter = (k, v) => `appProperties has { key='${k}' and value='${v}' }`;
const isSha = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const parentsOf = p => Array.from({ length: 8 }, (_, i) => p['parent' + i]).filter(Boolean);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const problem = msg => Object.assign(Error(msg), { userMessage: true });

function ensureMaps(ctx) {
  if (!ctx.fontMeta) ctx.fontMeta = new Map();
  if (!ctx.fontOptOut) ctx.fontOptOut = new Set();
  if (!ctx.cachedFontShas) ctx.cachedFontShas = new Set();
  if (!ctx.pinnedFontShas) ctx.pinnedFontShas = new Set();
  if (!ctx.loadedCloudFonts) ctx.loadedCloudFonts = new Map();
  if (!ctx.fontSending) ctx.fontSending = new Set();
  if (!ctx.fontFlight) ctx.fontFlight = new Map();
  if (!ctx.fontErrors) ctx.fontErrors = new Map();
}

export function checkedFontMetaFile(fontsDirId, file) {
  const p = file?.appProperties;
  const size = Number(file?.size);
  if (!validId(file?.id) || !file.ownedByMe || file.mimeType !== META_MIME || file.trashed ||
      file.parents?.length !== 1 || file.parents[0] !== fontsDirId ||
      p?.app !== CLOUD_APP || p.kind !== FONT_META_KIND || p.schema !== '1' ||
      !validMetaEntityId(p.fontId) || !isSha(p.metaSha) || file.sha256Checksum !== p.metaSha ||
      !Number.isSafeInteger(size) || size <= 0 || size > META_MAX_BYTES) {
    throw problem('Метаданные шрифта в Drive не прошли проверку.');
  }
  return {
    id: file.id,
    parent: fontsDirId,
    fontId: p.fontId,
    kind: FONT_META_KIND,
    mime: META_MIME,
    sha: p.metaSha,
    parents: parentsOf(p),
    size,
  };
}

export async function listFontMeta(op, db, scope, fontId = null) {
  const roots = await ensureResourceRoots(op, db, scope);
  const q = ['trashed = false', filter('app', CLOUD_APP), filter('kind', FONT_META_KIND)];
  if (fontId) q.push(filter('fontId', fontId));
  const groups = new Map();
  await pages(op, { q: q.join(' and '), pageSize: 1000 }, files => {
    for (const f of files) {
      const p = f.appProperties;
      if (f.trashed || p?.app !== CLOUD_APP || p.kind !== FONT_META_KIND ||
          !validMetaEntityId(p.fontId) || (fontId && p.fontId !== fontId)) continue;
      if (!groups.has(p.fontId)) groups.set(p.fontId, new Map());
      groups.get(p.fontId).set(f.id, f);
    }
  });
  return { roots, groups };
}

async function readFontMetaNodes(op, fontsDirId, fontId, filesMap, cachedNodes = new Map()) {
  const { headIds, checked } = resolveDagHeads(filesMap, f => checkedFontMetaFile(fontsDirId, f));
  const nodes = new Map();
  const queue = [...headIds];
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    const meta = checked.get(id);
    const cached = cachedNodes.get(id);
    if (cached && cached.sha === meta.sha && sameJson(cached.parents, meta.parents)) {
      nodes.set(id, cached);
      for (const p of cached.parents) queue.push(p);
      continue;
    }
    const bytes = await downloadMedia(op, id, meta.size, META_MAX_BYTES);
    if (sha256Hex(bytes) !== meta.sha) throw problem('Контрольная сумма метаданных шрифта не совпадает.');
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (data.schema !== 1 || data.fontId !== fontId || !sameJson(data.parents || [], meta.parents) ||
        !isSha(data.fontSha) || !data.family || typeof data.deleted !== 'boolean') {
      throw problem('Некорректный формат метаданных шрифта.');
    }
    const node = {
      id,
      sha: meta.sha,
      parents: data.parents || [],
      fontId: data.fontId,
      name: String(data.name || data.family),
      family: String(data.family),
      weight: Number(data.weight || 400),
      style: data.style || 'normal',
      exchangeStyle: data.exchangeStyle || '',
      fontSha: data.fontSha,
      blobFileId: data.blobFileId || '',
      mime: data.mime || 'font/woff2',
      size: Number(data.size || 0),
      deleted: !!data.deleted,
      createdAt: Number(data.createdAt || 0),
      updatedAt: Number(data.updatedAt || 0),
    };
    nodes.set(id, node);
    for (const p of node.parents) queue.push(p);
  }
  return { headIds, nodes };
}

export function reconcileFontMeta(nodes, headIds, baseMeta = null) {
  if (!headIds.length) return { headIds: [], meta: null, conflict: null, merged: false };
  if (headIds.length === 1) return { headIds, meta: nodes.get(headIds[0]), conflict: null, merged: false };
  // Reuse folder-like LCA merge for deleted + name/family; fontSha differences conflict explicitly
  const versions = headIds.map(id => nodes.get(id)).filter(Boolean);
  const shaSet = new Set(versions.map(v => v.fontSha));
  if (shaSet.size > 1) {
    return {
      headIds,
      meta: versions[0],
      merged: false,
      conflict: { kind: 'concurrent-content', headIds, versions, fields: ['fontSha'] },
    };
  }
  const adapted = new Map();
  for (const [id, n] of nodes) {
    adapted.set(id, { ...n, parentId: n.family, name: n.name });
  }
  const res = reconcileFolderMeta(adapted, headIds, baseMeta ? { ...baseMeta, parentId: baseMeta.family } : null);
  if (res.conflict) {
    return { headIds, meta: versions[0], merged: false, conflict: { ...res.conflict, versions } };
  }
  return {
    headIds,
    merged: res.merged,
    conflict: null,
    meta: {
      ...versions[0],
      name: res.meta.name,
      family: res.meta.parentId || versions[0].family,
      deleted: res.meta.deleted,
      parents: headIds,
      updatedAt: res.meta.updatedAt,
    },
  };
}

async function publishFontMeta(op, fontsDirId, payload, { id, parents = [] }) {
  const clean = {
    schema: 1,
    fontId: payload.fontId,
    parents,
    name: String(payload.name || payload.family || '').trim().slice(0, 180),
    family: String(payload.family || '').trim().slice(0, 180),
    weight: Number(payload.weight || 400),
    style: ['normal', 'italic', 'oblique'].includes(payload.style) ? payload.style : 'normal',
    exchangeStyle: String(payload.exchangeStyle || ''),
    fontSha: payload.fontSha,
    blobFileId: payload.blobFileId || '',
    mime: payload.mime || 'font/woff2',
    size: Number(payload.size || 0),
    deleted: !!payload.deleted,
    createdAt: Number(payload.createdAt || Date.now()),
    updatedAt: Number(payload.updatedAt || Date.now()),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(clean));
  if (bytes.byteLength > META_MAX_BYTES) throw problem('Метаданные шрифта превышают 4 КБ.');
  const metaSha = sha256Hex(bytes);
  const props = {
    app: CLOUD_APP,
    kind: FONT_META_KIND,
    schema: '1',
    fontId: clean.fontId,
    metaSha,
  };
  parents.slice(0, 8).forEach((pid, i) => { props['parent' + i] = pid; });
  const file = await resumableUpload(op, bytes, {
    id,
    name: `font-meta__${clean.fontId}__${id}.json`,
    mimeType: META_MIME,
    parents: [fontsDirId],
    appProperties: assertAppPropertiesBudget(props),
  }, { maxBytes: META_MAX_BYTES });
  return { ...clean, id: file.id || id, sha: metaSha };
}

export function fontSync({ host, connected, update, current, locks = globalThis.navigator?.locks }) {
  async function readLocalFonts() {
    const db = host.db();
    if (!db) return (host.fonts?.() || []).filter(f => !isSystemFont(f.family) && !isSystemFont(f.name));
    const all = await runStoreRequest(db, fontsStore, 'readonly', s => s.getAll());
    return (all || []).filter(f => f && !isSystemFont(f.family) && !isSystemFont(f.name));
  }

  async function saveFontState(ctx, fontId, value, { clearOptOutSha = '', addOptOutSha = '' } = {}) {
    ensureMaps(ctx);
    const db = host.db();
    await runStoreTransaction(db, [docsStore], 'readwrite', access => {
      const table = access(docsStore);
      const key = [ctx.clientId, ctx.accountId, ['fonts'], ['font-state', fontId], ''];
      if (value) {
        table.put({
          clientId: ctx.clientId,
          accountId: ctx.accountId,
          projectId: ['fonts'],
          docId: ['font-state', fontId],
          revisionId: '',
          value,
        });
      } else {
        table.delete(key);
      }
      if (clearOptOutSha) {
        table.delete([ctx.clientId, ctx.accountId, ['fonts'], ['font-local-optout', clearOptOutSha], '']);
      }
      if (addOptOutSha) {
        table.put({
          clientId: ctx.clientId,
          accountId: ctx.accountId,
          projectId: ['fonts'],
          docId: ['font-local-optout', addOptOutSha],
          revisionId: '',
          value: { optedOut: true, updatedAt: Date.now() },
        });
      }
    });
    if (value) ctx.fontMeta.set(fontId, value);
    else ctx.fontMeta.delete(fontId);
    if (clearOptOutSha) ctx.fontOptOut.delete(clearOptOutSha);
    if (addOptOutSha) ctx.fontOptOut.add(addOptOutSha);
  }

  async function loadCachedNodes(ctx, fontId) {
    const db = host.db();
    if (!db) return new Map();
    const recs = await runStoreRequest(
      db, docsStore, 'readonly',
      s => s.getAll(range([ctx.clientId, ctx.accountId, ['fonts'], ['font-meta', fontId]])),
    );
    return new Map(recs.map(r => [r.revisionId, r.value]));
  }

  async function cacheMetaNodes(ctx, nodes) {
    const db = host.db();
    if (!db || !nodes?.size) return;
    await runStoreTransaction(db, [docsStore], 'readwrite', access => {
      const table = access(docsStore);
      for (const [nodeId, node] of nodes) {
        table.put({
          clientId: ctx.clientId,
          accountId: ctx.accountId,
          projectId: ['fonts'],
          docId: ['font-meta', node.fontId],
          revisionId: nodeId,
          value: node,
        });
      }
    });
  }

  async function load(ctx) {
    ensureMaps(ctx);
    const db = host.db();
    if (!db) return;
    const [fontRecs, cachedRecords, localFonts] = await Promise.all([
      runStoreRequest(
        db, docsStore, 'readonly',
        s => s.getAll(IDBKeyRange.bound(
          [ctx.clientId, ctx.accountId, ['fonts']],
          [ctx.clientId, ctx.accountId, ['fonts'], [[]]],
          false,
          true,
        )),
      ),
      runStoreRequest(db, cloudFontsStore, 'readonly', s => s.getAll(range([ctx.clientId, ctx.accountId]))),
      runStoreRequest(db, fontsStore, 'readonly', s => s.getAll()),
    ]);
    ctx.localFontsSnapshot = (localFonts || []).filter(f => f && !isSystemFont(f.family) && !isSystemFont(f.name));
    for (const rec of fontRecs) {
      if (!Array.isArray(rec.docId)) continue;
      const [tag, id] = rec.docId;
      if (tag === 'font-state' && id && rec.value) ctx.fontMeta.set(id, rec.value);
      else if (tag === 'font-local-optout' && id && rec.value?.optedOut) ctx.fontOptOut.add(id);
    }
    for (const c of cachedRecords) {
      if (c?.sha256) {
        ctx.cachedFontShas.add(c.sha256);
        if (c.pinned) ctx.pinnedFontShas.add(c.sha256);
      }
    }
  }

  async function pull(ctx) {
    ensureMaps(ctx);
    const epoch = ctx.connectionEpoch;
    const scope = { clientId: ctx.clientId, accountId: ctx.accountId };
    let roots, groups;
    try {
      ({ roots, groups } = await ctx.library.titleOperation(op => listFontMeta(op, host.db(), scope)));
    } catch (error) {
      if (['auth_expired', 'auth_required', 'storage_quota', 'insufficient_permissions', 'service_disabled'].includes(error?.code)) {
        throw error;
      }
      return;
    }

    const sameIds = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
    const fontWork = [];
    for (const [fontId, filesMap] of groups) {
      if (epoch !== ctx.connectionEpoch || ctx !== current()) return;
      if (ctx.fontSending.has(fontId)) continue;
      const prior = ctx.fontMeta.get(fontId) || null;
      try {
        const { headIds } = resolveDagHeads(filesMap, f => checkedFontMetaFile(roots.fontsDirId, f));
        if (prior?.meta && !prior.conflict && !prior.flight && !prior.pending &&
            !ctx.fontErrors.has(fontId) && sameIds(prior.headIds, headIds)) {
          continue;
        }
        fontWork.push([fontId, filesMap, prior]);
      } catch (error) {
        ctx.fontErrors.set(fontId, advice(error));
      }
    }

    const pendingFontStates = [];
    const pendingNodeCaches = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < fontWork.length) {
        const [fontId, filesMap, prior] = fontWork[cursor++];
        if (epoch !== ctx.connectionEpoch || ctx !== current()) return;
        try {
          const cached = await loadCachedNodes(ctx, fontId);
          const { headIds, nodes } = await ctx.library.titleOperation(
            op => readFontMetaNodes(op, roots.fontsDirId, fontId, filesMap, cached),
          );
          pendingNodeCaches.push(nodes);
          const reconciled = reconcileFontMeta(nodes, headIds, prior?.baseMeta || null);
          const acked = prior?.flight && headIds.includes(prior.flight.id);
          const nextState = {
            ...(prior || {}),
            meta: reconciled.meta,
            baseMeta: reconciled.conflict ? prior?.baseMeta || null : reconciled.meta,
            headIds,
            pending: acked && !reconciled.conflict && prior.pending === prior.flight.token
              ? ''
              : reconciled.merged ? crypto.randomUUID() : (prior?.pending || ''),
            pendingPayload: reconciled.merged ? reconciled.meta : prior?.pendingPayload,
            flight: acked ? null : prior?.flight || null,
            blobFlight: acked ? null : prior?.blobFlight || null,
            conflict: reconciled.conflict,
            updatedAt: Date.now(),
          };
          pendingFontStates.push([fontId, nextState, prior]);
          ctx.fontErrors.delete(fontId);
        } catch (error) {
          ctx.fontErrors.set(fontId, advice(error));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, fontWork.length) }, worker));
    if (epoch !== ctx.connectionEpoch || ctx !== current()) return;
    const db = host.db();
    if (pendingFontStates.some(([id,,prior]) => (ctx.fontMeta.get(id) || null) !== prior)) return;
    if (db && (pendingFontStates.length || pendingNodeCaches.length)) {
      await runStoreTransaction(db, [docsStore], 'readwrite', access => {
        const docs = access(docsStore);
        for (const nodes of pendingNodeCaches) {
          for (const [nodeId, node] of nodes) {
            docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId: ['fonts'], docId: ['font-meta', node.fontId], revisionId: nodeId, value: node });
          }
        }
        for (const [fontId, value] of pendingFontStates) {
          docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId: ['fonts'], docId: ['font-state', fontId], revisionId: '', value });
        }
      });
      for (const [fontId, value] of pendingFontStates) ctx.fontMeta.set(fontId, value);
    }
    if (ctx === current()) update();
  }

  function schedule(ctx) {
    if (!ctx || !connected(ctx) || ctx.removing || !host.canWrite()) return;
    if (ctx.fontQueueTimer) return;
    ctx.fontQueueTimer = setTimeout(() => { void drain(ctx); }, 120);
  }

  async function processFontUpload(ctx, fontId, state) {
    const write = uploadWriter(host.db(),ctx,current,['fonts'],'font-state',fontId,ctx.fontMeta,state);
    const scope = { clientId: ctx.clientId, accountId: ctx.accountId };
    const roots = await ctx.library.titleOperation(op => ensureResourceRoots(op, host.db(), scope));
    let currentState = state;
    let payload = { ...(currentState.pendingPayload || currentState.meta || {}), fontId };

    if (currentState.pendingContent) {
      const localFonts = await readLocalFonts();
      const localFont = localFonts.find(f => f.id === fontId || (payload.fontSha && f.signature === payload.fontSha));
      if (!localFont?.data) throw problem('Локальный файл шрифта не найден.');
      const decoded = decodeDataUrl(localFont.data);
      const info = inspectFontBytes(decoded.bytes);
      const uploadedBlob = await ctx.library.titleOperation(op => findOrUploadFontBlob(op, host.db(), scope, {
        bytes: decoded.bytes,
        flight: currentState.blobFlight || null,
        onFlight: async blobFlight => {
          currentState = { ...currentState, blobFlight };
          if (!await write(currentState)) return;
        },
      }));
      ctx.cachedFontShas.add(uploadedBlob.sha256);
      payload = {
        ...payload,
        name: localFont.name || localFont.family,
        family: localFont.family,
        weight: Number(localFont.weight || 400),
        style: localFont.style || 'normal',
        exchangeStyle: localFont.exchangeStyle || '',
        fontSha: uploadedBlob.sha256,
        blobFileId: uploadedBlob.fileId,
        mime: info.mime,
        size: uploadedBlob.size,
        updatedAt: Date.now(),
      };
      currentState = { ...currentState, pendingPayload: payload };
      if (!await write(currentState)) return;
    }

    if (!currentState.flight || currentState.flight.token !== currentState.pending) {
      const [id] = await ctx.library.titleOperation(op => generateIds(op, 1));
      currentState = { ...currentState, flight: { id, token: currentState.pending, payload } };
      if (!await write(currentState)) return;
    }

    const node = await ctx.library.titleOperation(
      op => publishFontMeta(op, roots.fontsDirId, currentState.flight.payload, {
        id: currentState.flight.id,
        parents: currentState.headIds || [],
      }),
    );
    await cacheMetaNodes(ctx, new Map([[node.id, node]]));

    const { groups } = await ctx.library.titleOperation(op => listFontMeta(op, host.db(), scope, fontId));
    const filesMap = groups.get(fontId);
    let finalState;
    if (filesMap?.size) {
      const cached = await loadCachedNodes(ctx, fontId);
      const { headIds, nodes } = await ctx.library.titleOperation(
        op => readFontMetaNodes(op, roots.fontsDirId, fontId, filesMap, cached),
      );
      await cacheMetaNodes(ctx, nodes);
      const reconciled = reconcileFontMeta(nodes, headIds, node);
      finalState = {
        ...currentState,
        meta: reconciled.meta || node,
        baseMeta: reconciled.conflict ? node : (reconciled.meta || node),
        headIds,
        pending: reconciled.merged ? crypto.randomUUID() : '',
        pendingContent: false,
        pendingPayload: reconciled.merged ? reconciled.meta : null,
        flight: null,
        blobFlight: null,
        conflict: reconciled.conflict,
        updatedAt: Date.now(),
      };
    } else {
      finalState = {
        ...currentState,
        meta: node,
        baseMeta: node,
        headIds: [node.id],
        pending: '',
        pendingContent: false,
        pendingPayload: null,
        flight: null,
        blobFlight: null,
        conflict: null,
        updatedAt: Date.now(),
      };
    }
    await write(finalState,true);
  }

  async function drain(ctx) {
    ensureMaps(ctx);
    ctx.fontQueueTimer = null;
    if (!connected(ctx) || ctx.removing || !host.canWrite()) return;
    const epoch = ctx.connectionEpoch;
    for (const [fontId, st] of [...ctx.fontMeta]) {
      if (epoch !== ctx.connectionEpoch || !connected(ctx)) return;
      if (!st?.pending || st.conflict || ctx.fontSending.has(fontId) || ctx.fontErrors.has(fontId)) continue;
      ctx.fontSending.add(fontId);
      const p = processFontUpload(ctx, fontId, st)
        .catch(error => {
          if (epoch === ctx.connectionEpoch && ctx.fontMeta.get(fontId)?.pending === st.pending) {
            ctx.fontErrors.set(fontId, advice(error));
          }
        })
        .finally(() => {
          ctx.fontSending.delete(fontId);
          ctx.fontFlight.delete(fontId);
          if (ctx === current()) update();
        });
      ctx.fontFlight.set(fontId, p);
      await p;
    }
    if (epoch === ctx.connectionEpoch && ctx === current() && connected(ctx) && hasPending(ctx)) {
      schedule(ctx);
    }
  }

  async function waitIdle(ctx) {
    if (!ctx) return;
    if (ctx.fontQueueTimer) { clearTimeout(ctx.fontQueueTimer); ctx.fontQueueTimer = null; }
    const pending = [...(ctx.fontFlight?.values() || [])];
    if (pending.length) await Promise.allSettled(pending);
  }

  function hasPending(ctx) {
    if (!ctx?.fontMeta) return false;
    for (const [fid, st] of ctx.fontMeta) {
      if (st?.pending && !st.conflict && !ctx.fontErrors?.has(fid)) return true;
    }
    return false;
  }

  async function uploadFonts(fontIds, { clearOptOut = true } = {}) {
    const ctx = current();
    if (!ctx) throw problem('Выбери аккаунт Google Drive.');
    ensureMaps(ctx);
    const localFonts = await readLocalFonts();
    const targetFonts = localFonts.filter(f => fontIds.includes(f.id));
    let queued = 0;
    for (const font of targetFonts) {
      if (isSystemFont(font.family) || isSystemFont(font.name)) continue;
      const decoded = decodeDataUrl(font.data);
      const sha = font.signature && isSha(font.signature) ? font.signature : sha256Hex(decoded.bytes);
      if (!clearOptOut && ctx.fontOptOut.has(sha)) continue;
      const existing = ctx.fontMeta.get(font.id);
      const needContent = !existing?.meta || existing.meta.deleted || existing.meta.fontSha !== sha;
      const payload = {
        fontId: font.id,
        name: font.name || font.family,
        family: font.family,
        weight: Number(font.weight || 400),
        style: font.style || 'normal',
        exchangeStyle: font.exchangeStyle || '',
        fontSha: sha,
        mime: decoded.mime,
        size: decoded.bytes.byteLength,
        deleted: false,
        createdAt: existing?.meta?.createdAt || Date.now(),
        updatedAt: Date.now(),
      };
      ctx.fontErrors.delete(font.id);
      await saveFontState(ctx, font.id, {
        ...(existing || {}),
        meta: existing?.meta && !existing.meta.deleted ? existing.meta : payload,
        pending: crypto.randomUUID(),
        pendingContent: needContent,
        pendingPayload: payload,
        conflict: null,
      }, { clearOptOutSha: clearOptOut ? sha : '' });
      queued++;
    }
    update();
    if (connected(ctx)) await drain(ctx);
    return { queued };
  }

  async function uploadAllLocalCustomFonts({ includeOptOut = false } = {}) {
    const ctx = current();
    if (!ctx) throw problem('Выбери аккаунт Google Drive.');
    ensureMaps(ctx);
    const localFonts = await readLocalFonts();
    const ids = localFonts
      .filter(f => {
        if (isSystemFont(f.family) || isSystemFont(f.name)) return false;
        if (!includeOptOut && f.signature && ctx.fontOptOut.has(f.signature)) return false;
        const existing = ctx.fontMeta.get(f.id);
        return !existing?.meta || existing.meta.deleted;
      })
      .map(f => f.id);
    if (!ids.length) return { queued: 0 };
    return uploadFonts(ids, { clearOptOut: includeOptOut });
  }

  async function estimateFontUploadScope() {
    const ctx = current();
    const localFonts = await readLocalFonts();
    let count = 0;
    let approxBytes = 0;
    for (const f of localFonts) {
      if (isSystemFont(f.family) || isSystemFont(f.name)) continue;
      if (ctx && f.signature && ctx.fontOptOut.has(f.signature)) continue;
      const existing = ctx?.fontMeta?.get(f.id);
      if (existing?.meta && !existing.meta.deleted) continue;
      count++;
      approxBytes += Math.round((f.data?.length || 0) * 0.75);
    }
    return { count, approxBytes };
  }

  function listUnifiedFonts() {
    const ctx = current();
    const rawLocal = host.fonts ? host.fonts() : (ctx?.localFontsSnapshot || []);
    const localFonts = rawLocal.filter(f => !isSystemFont(f.family) && !isSystemFont(f.name));
    const localBySha = new Map();
    const localById = new Map();
    for (const f of localFonts) {
      localById.set(f.id, f);
      const sha = f.signature;
      if (sha) localBySha.set(sha, f);
    }
    const items = [];
    const seenIds = new Set();
    const seenShas = new Set();

    // Local fonts (potentially also synced to cloud)
    for (const f of localFonts) {
      const cloud = ctx?.fontMeta?.get(f.id) || null;
      const hasCloud = !!(cloud?.meta && !cloud.meta.deleted);
      seenIds.add(f.id);
      if (f.signature) seenShas.add(f.signature);
      items.push({
        id: f.id,
        name: f.name,
        family: f.family,
        weight: Number(f.weight || 400),
        style: f.style || 'normal',
        exchangeStyle: f.exchangeStyle || '',
        signature: f.signature || '',
        local: f,
        cloud: hasCloud ? cloud.meta : null,
        status: cloud?.error ? 'error' : cloud?.pending ? 'pending' : hasCloud ? 'both' : 'local',
        error: cloud?.error || '',
      });
    }

    // Remote-only or cached cloud fonts
    if (ctx?.fontMeta) {
      for (const [fontId, st] of ctx.fontMeta) {
        if (seenIds.has(fontId) || !st?.meta || st.meta.deleted) continue;
        const m = st.meta;
        if (localBySha.has(m.fontSha)) continue;
        if (seenShas.has(m.fontSha)) continue;
        seenShas.add(m.fontSha);
        const cached = ctx.cachedFontShas?.has(m.fontSha);
        const pinned = ctx.pinnedFontShas?.has(m.fontSha);
        // Check slot collision against local fonts with DIFFERENT binary SHA
        const slotCollision = localFonts.some(lf =>
          lf.family.toLowerCase() === m.family.toLowerCase() &&
          Number(lf.weight || 400) === Number(m.weight || 400) &&
          (lf.style || 'normal') === (m.style || 'normal') &&
          lf.signature !== m.fontSha);
        const effectiveFamily = slotCollision ? `${m.family} · ${m.fontSha.slice(0, 8)}` : m.family;
        items.push({
          id: fontId,
          name: slotCollision ? effectiveFamily : (m.name || effectiveFamily),
          family: effectiveFamily,
          originalFamily: m.family,
          weight: Number(m.weight || 400),
          style: m.style || 'normal',
          exchangeStyle: m.exchangeStyle || '',
          signature: m.fontSha,
          size: m.size,
          local: null,
          cloud: m,
          pinned: !!pinned,
          cached: !!cached,
          status: st.error ? 'error' : st.pending ? 'pending' : pinned ? 'pinned' : cached ? 'cached' : 'cloud',
          error: st.error || '',
        });
      }
    }
    return items;
  }

  async function ensureFontLoaded(fontId, { signal, pin = false } = {}) {
    const unified = listUnifiedFonts().find(f => f.id === fontId || f.signature === fontId);
    if (!unified) throw problem('Шрифт не найден.');
    if (unified.local) {
      if (host.prepareCloudFont) await host.prepareCloudFont(unified.local);
      return { record: unified.local, fromLocal: true };
    }
    const ctx = current();
    if (!ctx || !unified.cloud) throw problem('Облачный шрифт недоступен.');
    const m = unified.cloud;
    const scope = { clientId: ctx.clientId, accountId: ctx.accountId };

    const runFetch = async () => {
      const cached = await readCachedCloudFont(host.db(), scope, m.fontSha, signal);
      let loaded = cached;
      if (!loaded) {
        if (!connected(ctx)) throw problem('Нужен интернет для загрузки шрифта из Google Drive.');
        loaded = await ctx.library.titleOperation(
          op => downloadVerifiedFontBlob(op, host.db(), scope, {
            sha256: m.fontSha,
            fileId: m.blobFileId,
            expectedSize: m.size,
            pinned: pin,
          }),
          signal,
        );
      } else if (pin) {
        await cacheCloudFontLocally(host.db(), scope, {
          sha256: m.fontSha,
          bytes: cached.bytes,
          mime: cached.mime,
          byteLength: cached.byteLength,
          fileId: cached.fileId,
          pinned: true,
        });
      }
      if (ctx !== current() || ctx.fontMeta.get(unified.id)?.meta?.fontSha !== m.fontSha ||
          ctx.fontMeta.get(unified.id)?.meta?.deleted) throw problem('Шрифт или аккаунт изменился.');
      ctx.cachedFontShas.add(m.fontSha);
      if (pin || loaded.pinned) ctx.pinnedFontShas.add(m.fontSha);

      const record = {
        id: unified.id,
        name: unified.name,
        family: unified.family,
        weight: unified.weight,
        style: unified.style,
        exchangeStyle: unified.exchangeStyle,
        signature: m.fontSha,
        data: encodeDataUrl(loaded.bytes, loaded.mime || m.mime),
        fromCloud: true,
      };
      if (host.prepareCloudFont) await host.prepareCloudFont(record);
      ctx.loadedCloudFonts.set(unified.id, record);
      return { record, bytes: loaded.bytes, fromLocal: false, fromCache: !!loaded.fromCache };
    };

    const lockKey = 'karto-drive:' + JSON.stringify(['font-blob', ctx.clientId, ctx.accountId, m.fontSha]);
    const res = locks
      ? await locks.request(lockKey, { mode: 'shared', signal }, runFetch)
      : await runFetch();
    update();
    return res;
  }

  async function pinFont(fontId) {
    await ensureFontLoaded(fontId, { pin: true });
    update();
  }

  async function unpinFont(fontId) {
    const ctx = current();
    if (!ctx) return;
    const item = listUnifiedFonts().find(f => f.id === fontId);
    if (!item?.signature) return;
    const db = host.db();
    await runStoreTransaction(db, [cloudFontsStore], 'readwrite', access => {
      const table = access(cloudFontsStore);
      const req = table.get([ctx.clientId, ctx.accountId, item.signature]);
      req.onsuccess = () => {
        if (req.result) table.put({ ...req.result, pinned: false });
      };
    });
    ctx.pinnedFontShas.delete(item.signature);
    update();
  }

  async function removeFontFromDevice(fontId) {
    const ctx = current();
    if (!ctx || !connected(ctx)) throw problem('Подключи Google Drive, чтобы проверить облачную копию шрифта перед удалением с устройства.');
    const item = listUnifiedFonts().find(f => f.id === fontId);
    if (!item?.cloud) throw problem('Шрифт ещё не сохранён в облаке.');
    const scope = { clientId: ctx.clientId, accountId: ctx.accountId };
    const verified = await ctx.library.titleOperation(op => verifyFontBlobOnDrive(op, host.db(), scope, {
      sha256: item.cloud.fontSha,
      fileId: item.cloud.blobFileId,
      expectedSize: item.cloud.size,
    }));
    if (!verified) throw problem('Облачная копия шрифта не подтверждена в Google Drive.');
    if (ctx !== current() || ctx.fontMeta.get(fontId)?.meta !== item.cloud)
      throw problem('Аккаунт или шрифт изменился. Повтори проверку.');
    if (item.local) {
      await runStoreTransaction(host.db(), [fontsStore], 'readwrite', access => {
        const fonts = access(fontsStore);
        const req = fonts.get(item.local.id);
        req.onsuccess = () => {
          if (ctx !== current() || !req.result || sha256Hex(decodeDataUrl(req.result.data).bytes) !== item.cloud.fontSha)
            return fonts.transaction.abort();
          fonts.delete(item.local.id);
        };
      });
      host.onLocalFontRemoved?.(item.local);
    }
    await unpinFont(fontId);
    update();
  }

  async function removeFontFromCloud(fontId) {
    const ctx = current();
    if (!ctx) throw problem('Выбери аккаунт Google Drive.');
    ensureMaps(ctx);
    const item = listUnifiedFonts().find(f => f.id === fontId);
    if (!item) return;
    // Materialize to local fonts store first if remote-only so user doesn't lose it
    if (!item.local && item.cloud) {
      const { record } = await ensureFontLoaded(fontId);
      if (ctx !== current()) throw problem('Аккаунт изменился.');
      const localRecord = { ...record, fromCloud: undefined };
      await runStoreRequest(host.db(), fontsStore, 'readwrite', s => s.add(localRecord));
      host.onLocalFontAdded?.(localRecord);
    }
    if (ctx !== current()) throw problem('Аккаунт изменился.');
    let nextState = null, clearedState = false, optOutSha = '', failure = null;
    try {
      await runStoreTransaction(host.db(), [docsStore], 'readwrite', access => {
        const table = access(docsStore);
        const failTx = error => {
          failure ||= error;
          try { table.transaction.abort(); } catch {}
        };
        if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
        const key = [ctx.clientId, ctx.accountId, ['fonts'], ['font-state', fontId], ''];
        const req = table.get(key);
        req.onsuccess = () => {
          if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
          const st = req.result?.value;
          if (st?.meta && !st.meta.deleted) {
            const payload = { ...(st.pendingPayload || st.meta), deleted: true, updatedAt: Date.now() };
            nextState = {
              ...st,
              meta: payload,
              pending: crypto.randomUUID(),
              pendingContent: false,
              pendingPayload: payload,
              conflict: null,
            };
            table.put({
              clientId: ctx.clientId,
              accountId: ctx.accountId,
              projectId: ['fonts'],
              docId: ['font-state', fontId],
              revisionId: '',
              value: nextState,
            });
            optOutSha = st.meta.fontSha || '';
          } else {
            if (st && !st.meta) {
              table.delete(key);
              clearedState = true;
            }
            optOutSha = st?.meta?.fontSha || item.signature || '';
          }
          if (optOutSha) {
            table.put({
              clientId: ctx.clientId,
              accountId: ctx.accountId,
              projectId: ['fonts'],
              docId: ['font-local-optout', optOutSha],
              revisionId: '',
              value: { optedOut: true, updatedAt: Date.now() },
            });
          }
        };
      });
    } catch (error) {
      throw failure || error;
    }
    if (ctx !== current()) return;
    ctx.fontErrors.delete(fontId);
    if (nextState) ctx.fontMeta.set(fontId, nextState);
    else if (clearedState) ctx.fontMeta.delete(fontId);
    if (optOutSha) ctx.fontOptOut.add(optOutSha);
    schedule(ctx);
    update();
  }

  async function deleteFontCompletely(fontId) {
    const ctx = current();
    if (ctx) ensureMaps(ctx);
    const item = listUnifiedFonts().find(f => f.id === fontId);
    let deletedLocal = null, nextState = null, clearedState = false, failure = null;
    const stores = ctx ? [fontsStore, docsStore] : [fontsStore];
    try {
      await runStoreTransaction(host.db(), stores, 'readwrite', access => {
        const fonts = access(fontsStore);
        const failTx = error => {
          failure ||= error;
          try { fonts.transaction.abort(); } catch {}
        };
        if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
        if (item?.local) {
          const req = fonts.get(item.local.id);
          req.onsuccess = () => {
            if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
            if (req.result) {
              deletedLocal = req.result;
              fonts.delete(item.local.id);
            }
          };
        }
        if (ctx) {
          const docs = access(docsStore);
          const key = [ctx.clientId, ctx.accountId, ['fonts'], ['font-state', fontId], ''];
          const req = docs.get(key);
          req.onsuccess = () => {
            if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
            const st = req.result?.value;
            if (st?.meta && !st.meta.deleted) {
              const payload = { ...(st.pendingPayload || st.meta), deleted: true, updatedAt: Date.now() };
              nextState = {
                ...st,
                meta: payload,
                pending: crypto.randomUUID(),
                pendingContent: false,
                pendingPayload: payload,
                conflict: null,
              };
              docs.put({
                ...req.result,
                value: nextState,
              });
            } else if (st && !st.meta) {
              docs.delete(key);
              clearedState = true;
            }
          };
        }
      });
    } catch (error) {
      throw failure || error;
    }
    if (deletedLocal) host.onLocalFontRemoved?.(deletedLocal);
    if (ctx && ctx === current()) {
      ctx.loadedCloudFonts.delete(fontId);
      ctx.fontErrors.delete(fontId);
      if (nextState) {
        ctx.fontMeta.set(fontId, nextState);
        schedule(ctx);
      } else if (clearedState) {
        ctx.fontMeta.delete(fontId);
      }
    }
    update();
  }

  function loadedCloudFontRecords() {
    const ctx = current();
    return ctx?.loadedCloudFonts ? [...ctx.loadedCloudFonts.values()] : [];
  }

  return {
    load,
    pull,
    schedule,
    drain,
    waitIdle,
    hasPending,
    uploadFonts,
    uploadAllLocalCustomFonts,
    estimateFontUploadScope,
    listUnifiedFonts,
    ensureFontLoaded,
    pinFont,
    unpinFont,
    removeFontFromDevice,
    removeFontFromCloud,
    deleteFontCompletely,
    loadedCloudFontRecords,
  };
}
