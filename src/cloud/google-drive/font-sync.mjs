import { uploadWriter } from './upload-state.mjs';
import { sha256Hex } from '../../exchange/sha256.mjs';
import { readFontMetadata } from '../../render/font-metadata.mjs';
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
import { downloadMedia, generateIds, metadata, pages, resumableUpload, validId } from './transport.mjs';

const docsStore = 'cloud_docs';
const fontsStore = 'fonts';
const cloudFontsStore = 'cloud_fonts';
const range = prefix => IDBKeyRange.bound(prefix, [...prefix, []], false, true);
const filter = (k, v) => `appProperties has { key='${k}' and value='${v}' }`;
const isSha = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const parentsOf = p => Array.from({ length: 8 }, (_, i) => p['parent' + i]).filter(Boolean);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const problem = msg => Object.assign(Error(msg), { userMessage: true });
const conflictError = () => Object.assign(
  problem('Обнаружен конфликт синхронизации шрифта. Сначала разреши конфликт.'),
  { code: 'resource_conflict', conflict: true },
);

function readExchangeStyleFromBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12) return '';
  try {
    const buf = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const names = readFontMetadata(buf);
    return (typeof names?.typographicSubfamily === 'string' && names.typographicSubfamily.trim())
      ? names.typographicSubfamily.trim()
      : (typeof names?.subfamily === 'string' && names.subfamily.trim() ? names.subfamily.trim() : '');
  } catch {
    return '';
  }
}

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
          const sameIntent = !!(acked && prior.pending === prior.flight.token);
          const nextState = {
            ...(prior || {}),
            meta: (acked && !reconciled.conflict && !sameIntent) ? prior.meta : reconciled.meta,
            baseMeta: reconciled.conflict ? prior?.baseMeta || null : reconciled.meta,
            headIds,
            pending: sameIntent && !reconciled.conflict
              ? ''
              : reconciled.merged ? crypto.randomUUID() : (prior?.pending || ''),
            pendingContent: sameIntent && !reconciled.conflict ? false : prior?.pendingContent,
            pendingPayload: sameIntent && !reconciled.conflict
              ? null
              : reconciled.merged ? reconciled.meta : prior?.pendingPayload,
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
    if (!hasRunnablePending(ctx)) return;
    ctx.fontQueueTimer = setTimeout(() => { void drain(ctx); }, 120);
  }

  function enrichFontBlobFields(payload, source) {
    if (!source) return payload;
    return {
      ...payload,
      fontSha: payload.fontSha || source.fontSha,
      blobFileId: payload.blobFileId || source.blobFileId || '',
      mime: payload.mime || source.mime,
      size: payload.size || source.size,
    };
  }

  async function reconcileStaleFontFlight(ctx, roots, scope, fontId, state, payload, write) {
    const prevFlight = state.flight;
    let file;
    try {
      file = await ctx.library.titleOperation(op => metadata(op, prevFlight.id));
    } catch (error) {
      if (error?.code === 'not_found') {
        const cleared = { ...state, flight: null };
        return (await write(cleared)) ? { state: cleared, payload, stop: false } : { state: cleared, payload, stop: true };
      }
      throw error;
    }
    if (file.trashed) {
      const cleared = { ...state, flight: null };
      return (await write(cleared)) ? { state: cleared, payload, stop: false } : { state: cleared, payload, stop: true };
    }
    checkedFontMetaFile(roots.fontsDirId, file);
    const { groups } = await ctx.library.titleOperation(op => listFontMeta(op, host.db(), scope, fontId));
    const filesMap = groups.get(fontId) || new Map();
    if (!filesMap.has(file.id)) filesMap.set(file.id, file);
    const cached = await loadCachedNodes(ctx, fontId);
    const { headIds, nodes } = await ctx.library.titleOperation(
      op => readFontMetaNodes(op, roots.fontsDirId, fontId, filesMap, cached),
    );
    await cacheMetaNodes(ctx, nodes);
    const prevNode = nodes.get(prevFlight.id) || null;
    const reconciled = reconcileFontMeta(nodes, headIds, prevNode || state.baseMeta || null);
    if (reconciled.conflict) {
      const next = {
        ...state,
        baseMeta: prevNode || state.baseMeta || null,
        headIds,
        flight: null,
        blobFlight: null,
        conflict: reconciled.conflict,
        updatedAt: Date.now(),
      };
      await write(next);
      return { state: next, payload, stop: true };
    }
    let nextPayload = state.pendingContent ? payload : enrichFontBlobFields(payload, reconciled.meta || prevNode);
    if (prevNode && !(headIds.length === 1 && headIds[0] === prevFlight.id)) {
      const remoteMeta = reconciled.meta;
      const nameChangedL = nextPayload.name !== undefined && nextPayload.name !== prevNode.name;
      const nameChangedR = remoteMeta.name !== prevNode.name;
      const familyChangedL = nextPayload.family !== undefined && nextPayload.family !== prevNode.family;
      const familyChangedR = remoteMeta.family !== prevNode.family;
      const contentChangedL = !!state.pendingContent && nextPayload.fontSha && nextPayload.fontSha !== prevNode.fontSha;
      const contentChangedR = remoteMeta.fontSha !== prevNode.fontSha;
      const delConflict = remoteMeta.deleted && !nextPayload.deleted;
      if (delConflict ||
          (nameChangedL && nameChangedR && nextPayload.name !== remoteMeta.name) ||
          (familyChangedL && familyChangedR && nextPayload.family !== remoteMeta.family) ||
          (contentChangedL && contentChangedR && nextPayload.fontSha !== remoteMeta.fontSha)) {
        const next = {
          ...state,
          meta: remoteMeta,
          baseMeta: prevNode,
          headIds,
          flight: null,
          blobFlight: null,
          conflict: {
            kind: delConflict ? 'delete-vs-edit' : contentChangedL ? 'concurrent-content' : 'concurrent-rename',
            headIds,
            versions: [{ id: 'local', ...nextPayload, fontId }, remoteMeta],
          },
          updatedAt: Date.now(),
        };
        await write(next);
        return { state: next, payload: nextPayload, stop: true };
      }
      nextPayload = {
        ...remoteMeta,
        name: nameChangedL ? nextPayload.name : remoteMeta.name,
        family: familyChangedL ? nextPayload.family : remoteMeta.family,
        deleted: !!(nextPayload.deleted || remoteMeta.deleted),
        updatedAt: Date.now(),
      };
    }
    const advanced = {
      ...state,
      baseMeta: reconciled.meta || prevNode || state.baseMeta || null,
      headIds,
      pendingPayload: nextPayload,
      flight: null,
      blobFlight: null,
      updatedAt: Date.now(),
    };
    return (await write(advanced)) ? { state: advanced, payload: nextPayload, stop: false } : { state: advanced, payload: nextPayload, stop: true };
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

    if (currentState.flight && currentState.flight.token !== currentState.pending) {
      const reconciled = await reconcileStaleFontFlight(ctx, roots, scope, fontId, currentState, payload, write);
      if (reconciled.stop) return;
      currentState = reconciled.state;
      payload = reconciled.payload;
    }

    if (!currentState.pendingContent && currentState.baseMeta) {
      payload = enrichFontBlobFields(payload, currentState.baseMeta);
    }

    if (!currentState.flight || currentState.flight.token !== currentState.pending) {
      const [id] = await ctx.library.titleOperation(op => generateIds(op, 1));
      currentState = { ...currentState, flight: { id, token: currentState.pending, payload, parents: [...(currentState.headIds || [])] } };
      if (!await write(currentState)) return;
    }

    const node = await ctx.library.titleOperation(
      op => publishFontMeta(op, roots.fontsDirId, currentState.flight.payload, {
        id: currentState.flight.id,
        parents: currentState.flight.parents ?? currentState.headIds ?? [],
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
    if (epoch === ctx.connectionEpoch && ctx === current() && connected(ctx) && hasRunnablePending(ctx)) {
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

  function hasRunnablePending(ctx) {
    if (!ctx?.fontMeta) return false;
    for (const [fid, st] of ctx.fontMeta) {
      if (st?.pending && !st.conflict && !ctx.fontErrors?.has(fid) && !ctx.fontSending?.has(fid)) return true;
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
      let nextState = null, failure = null, liveConflict = null;
      try {
        await runStoreTransaction(host.db(), [docsStore], 'readwrite', access => {
          const table = access(docsStore);
          const failTx = err => {
            failure ||= err;
            try { table.transaction.abort(); } catch {}
          };
          if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
          const key = [ctx.clientId, ctx.accountId, ['fonts'], ['font-state', font.id], ''];
          const req = table.get(key);
          req.onsuccess = () => {
            if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
            const live = req.result?.value;
            if (live?.conflict) {
              liveConflict = live;
              return failTx(conflictError());
            }
            const need = !live?.meta || live.meta.deleted || live.meta.fontSha !== sha;
            nextState = {
              ...(live || existing || {}),
              meta: live?.meta && !live.meta.deleted ? live.meta : payload,
              pending: crypto.randomUUID(),
              pendingContent: need,
              pendingPayload: payload,
              conflict: null,
            };
            table.put({
              clientId: ctx.clientId,
              accountId: ctx.accountId,
              projectId: ['fonts'],
              docId: ['font-state', font.id],
              revisionId: '',
              value: nextState,
            });
            if (clearOptOut) {
              table.delete([ctx.clientId, ctx.accountId, ['fonts'], ['font-local-optout', sha], '']);
            }
          };
        });
      } catch (error) {
        if (liveConflict && ctx === current()) { ctx.fontMeta.set(font.id, liveConflict); update(); }
        throw failure || error;
      }
      if (ctx === current() && nextState) {
        ctx.fontMeta.set(font.id, nextState);
        if (clearOptOut) ctx.fontOptOut.delete(sha);
      }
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
      const fontErr = ctx?.fontErrors?.get(f.id) || cloud?.error || '';
      const conflict = cloud?.conflict || null;
      const pending = Boolean(cloud?.pending);
      const cloudDeleted = Boolean(cloud?.meta?.deleted);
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
        cloudSignature: hasCloud ? (cloud.meta.fontSha || '') : '',
        local: f,
        cloud: hasCloud ? cloud.meta : null,
        conflict,
        pending,
        cloudDeleted,
        status: fontErr ? 'error' : conflict ? 'conflict' : pending ? 'pending' : hasCloud ? 'both' : 'local',
        error: fontErr,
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
        const fontErr = ctx.fontErrors?.get(fontId) || st.error || '';
        const conflict = st.conflict || null;
        const pending = Boolean(st.pending);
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
          cloudSignature: m.fontSha || '',
          size: m.size,
          local: null,
          cloud: m,
          conflict,
          pending,
          cloudDeleted: false,
          pinned: !!pinned,
          cached: !!cached,
          status: fontErr ? 'error' : conflict ? 'conflict' : pending ? 'pending' : pinned ? 'pinned' : cached ? 'cached' : 'cloud',
          error: fontErr,
        });
      }
    }
    return items;
  }

  function listCloudFontRecords() {
    const ctx = current();
    if (!ctx?.fontMeta) return [];
    const items = [];
    for (const [fontId, st] of ctx.fontMeta) {
      const m = st?.meta || null;
      const fontErr = ctx.fontErrors?.get(fontId) || st?.error || '';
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
        weight: Number(m?.weight ?? st?.pendingPayload?.weight ?? 400),
        style: m?.style || st?.pendingPayload?.style || 'normal',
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

  async function readFontForTransientUse(fontId, { signal, expectedSignature } = {}) {
    signal?.throwIfAborted();
    const ctx = current();
    if (!ctx) throw problem('Облачный шрифт недоступен.');
    let resolvedFontId = '';
    let st = null;
    if (ctx.fontMeta?.has(fontId)) {
      resolvedFontId = fontId;
      st = ctx.fontMeta.get(fontId);
    } else if (isSha(fontId) && ctx.fontMeta) {
      const matches = [];
      for (const [fid, entry] of ctx.fontMeta) {
        if (entry?.meta?.fontSha === fontId) matches.push([fid, entry]);
      }
      for (const [fid, entry] of matches) {
        if (entry?.conflict) throw conflictError();
        if (ctx.fontErrors?.has(fid) || entry?.error) {
          throw problem(ctx.fontErrors?.get(fid) || entry?.error || 'Ошибка синхронизации шрифта.');
        }
        if (entry?.pending) throw problem('Синхронизация шрифта ещё не завершена.');
      }
      const chosen = matches.find(([, entry]) => entry?.meta && !entry.meta.deleted) || matches[0] || null;
      if (chosen) {
        [resolvedFontId, st] = chosen;
      }
    }
    if (!st) {
      if (ctx.fontErrors?.has(fontId)) {
        throw problem(ctx.fontErrors.get(fontId) || 'Ошибка синхронизации шрифта.');
      }
      throw problem('Шрифт не найден.');
    }
    if (st.conflict) throw conflictError();
    if (ctx.fontErrors?.has(resolvedFontId) || st.error) {
      throw problem(ctx.fontErrors?.get(resolvedFontId) || st.error || 'Ошибка синхронизации шрифта.');
    }
    if (st.pending) {
      throw problem('Синхронизация шрифта ещё не завершена.');
    }
    if (expectedSignature != null && expectedSignature !== '' && !isSha(expectedSignature)) {
      throw problem('Некорректная подпись шрифта.');
    }
    const m = st.meta;
    if (!m || m.deleted) throw problem('Облачный шрифт недоступен.');
    if (!isSha(m.fontSha)) throw problem('Отсутствует подпись облачного шрифта.');
    if (expectedSignature && m.fontSha !== expectedSignature) {
      throw problem('Подпись облачного шрифта не совпадает.');
    }
    const rawLocal = host.fonts ? host.fonts() : (ctx.localFontsSnapshot || []);
    const mFamilyLower = String(m.family || '').toLowerCase();
    const localCandidates = rawLocal
      .filter(f => f && !isSystemFont(f.family) && !isSystemFont(f.name) && typeof f.data === 'string' && f.data &&
        (f.id === resolvedFontId || f.signature === m.fontSha ||
          (!isSha(f.signature) && String(f.family || '').toLowerCase() === mFamilyLower)))
      .sort((a, b) => {
        const aExact = (a.id === resolvedFontId || a.signature === m.fontSha) ? 0 : 1;
        const bExact = (b.id === resolvedFontId || b.signature === m.fontSha) ? 0 : 1;
        return aExact - bExact;
      });
    for (const localFont of localCandidates) {
      try {
        const decoded = decodeDataUrl(localFont.data);
        const info = inspectFontBytes(decoded.bytes);
        const actualSha = sha256Hex(decoded.bytes);
        if (actualSha === m.fontSha && (!expectedSignature || actualSha === expectedSignature)) {
          const byteStyle = readExchangeStyleFromBytes(decoded.bytes);
          const cloudMetaStyle = typeof m.exchangeStyle === 'string' ? m.exchangeStyle.trim() : '';
          const localStyle = typeof localFont.exchangeStyle === 'string' ? localFont.exchangeStyle.trim() : '';
          const originalFamily = m.family;
          return {
            record: {
              id: resolvedFontId,
              name: originalFamily,
              family: originalFamily,
              originalFamily,
              weight: Number(m.weight || 400),
              style: m.style || 'normal',
              exchangeStyle: byteStyle || cloudMetaStyle || localStyle,
              signature: actualSha,
              data: localFont.data || encodeDataUrl(decoded.bytes, decoded.mime || info.mime),
              fromCloud: false,
              transient: true,
            },
            bytes: decoded.bytes,
            fromLocal: true,
            fromCache: true,
            transient: true,
          };
        }
      } catch {
        // Corrupt or unreadable local font bytes: fall through to authoritative cloud fetch.
      }
    }
    const scope = { clientId: ctx.clientId, accountId: ctx.accountId };
    const runFetch = async () => {
      signal?.throwIfAborted();
      const cached = await readCachedCloudFont(host.db(), scope, m.fontSha, signal);
      let loaded = cached;
      if (!loaded) {
        if (!connected(ctx)) {
          throw Object.assign(problem('Нужен интернет для загрузки шрифта из Google Drive.'), { code: 'offline' });
        }
        loaded = await ctx.library.titleOperation(
          op => downloadVerifiedFontBlob(op, host.db(), scope, {
            sha256: m.fontSha,
            fileId: m.blobFileId,
            expectedSize: m.size,
            pinned: false,
            touchAccess: true,
          }),
          signal,
        );
      }
      signal?.throwIfAborted();
      const bytes = loaded?.bytes instanceof Uint8Array
        ? loaded.bytes
        : (loaded?.bytes ? new Uint8Array(loaded.bytes) : null);
      if (!bytes || !bytes.byteLength || sha256Hex(bytes) !== m.fontSha) {
        throw problem('Контрольная сумма загруженного шрифта не совпадает.');
      }
      const info = inspectFontBytes(bytes);
      const liveState = ctx.fontMeta.get(resolvedFontId);
      if (ctx !== current() || liveState?.conflict || liveState?.pending || ctx.fontErrors?.has(resolvedFontId) ||
          liveState?.meta?.fontSha !== m.fontSha || liveState?.meta?.deleted) {
        throw problem('Шрифт или аккаунт изменился.');
      }
      if (!loaded.quotaExceeded) {
        ctx.cachedFontShas.add(m.fontSha);
      }
      const originalFamily = m.family;
      const cloudExchangeStyle = readExchangeStyleFromBytes(bytes) ||
        (typeof m.exchangeStyle === 'string' ? m.exchangeStyle.trim() : '');
      return {
        record: {
          id: resolvedFontId,
          name: originalFamily,
          family: originalFamily,
          originalFamily,
          weight: Number(m.weight || 400),
          style: m.style || 'normal',
          exchangeStyle: cloudExchangeStyle,
          signature: m.fontSha,
          data: encodeDataUrl(bytes, loaded.mime || info.mime || m.mime),
          fromCloud: true,
          transient: true,
        },
        bytes,
        fromLocal: false,
        fromCache: !!loaded.fromCache,
        transient: true,
      };
    };

    const lockKey = 'karto-drive:' + JSON.stringify(['font-blob', ctx.clientId, ctx.accountId, m.fontSha]);
    return locks
      ? locks.request(lockKey, { mode: 'shared', signal }, runFetch)
      : runFetch();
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
      let failure = null;
      try {
        await runStoreTransaction(host.db(), [fontsStore, docsStore], 'readwrite', access => {
          const fonts = access(fontsStore);
          const docs = access(docsStore);
          const failTx = err => {
            failure ||= err;
            try { fonts.transaction.abort(); } catch {}
          };
          let localRec, stateRec, remaining = 2;
          const finish = () => {
            if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
            const st = stateRec?.value;
            if (!st?.meta || st.meta.deleted || st.pending || st.conflict || st.meta.fontSha !== item.cloud.fontSha) {
              return failTx(problem('Состояние облачной копии шрифта изменилось. Удаление с устройства отменено.'));
            }
            if (!localRec || sha256Hex(decodeDataUrl(localRec.data).bytes) !== item.cloud.fontSha) {
              return failTx(problem('Локальный файл шрифта изменился. Удаление отменено.'));
            }
            fonts.delete(item.local.id);
          };
          const fReq = fonts.get(item.local.id);
          const sReq = docs.get([ctx.clientId, ctx.accountId, ['fonts'], ['font-state', fontId], '']);
          fReq.onsuccess = () => { localRec = fReq.result || null; if (--remaining === 0) finish(); };
          sReq.onsuccess = () => { stateRec = sReq.result || null; if (--remaining === 0) finish(); };
        });
      } catch (error) {
        throw failure || error;
      }
      host.onLocalFontRemoved?.(item.local);
    }
    await unpinFont(fontId);
    update();
  }

  function fontMatchesSha(rec, targetSha) {
    if (!rec || !targetSha) return false;
    if (rec.signature && rec.signature === targetSha) return true;
    try {
      return sha256Hex(decodeDataUrl(rec.data).bytes) === targetSha;
    } catch {
      return false;
    }
  }

  async function removeFontFromCloud(fontId) {
    const ctx = current();
    if (!ctx) throw problem('Выбери аккаунт Google Drive.');
    ensureMaps(ctx);
    const item = listUnifiedFonts().find(f => f.id === fontId);
    if (!item) return;
    let materializedRecord = null;
    let nextState = null, clearedState = false, optOutSha = '', wroteMaterialized = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      const liveLocalFonts = await readLocalFonts();
      const targetShaHint = ctx.fontMeta.get(fontId)?.meta?.fontSha || item.signature || '';
      const hasLiveLocal = liveLocalFonts.some(f => f.id === fontId || (targetShaHint && fontMatchesSha(f, targetShaHint)));
      if (!hasLiveLocal && !materializedRecord) {
        const { record } = await ensureFontLoaded(fontId);
        if (ctx !== current()) throw problem('Аккаунт изменился.');
        materializedRecord = { ...record, fromCloud: undefined };
      }
      if (ctx !== current()) throw problem('Аккаунт изменился.');

      let needsMaterialize = false, failure = null, liveConflict = null;
      nextState = null; clearedState = false; optOutSha = ''; wroteMaterialized = false;
      try {
        await runStoreTransaction(host.db(), [fontsStore, docsStore], 'readwrite', access => {
          const fonts = access(fontsStore);
          const table = access(docsStore);
          const failTx = error => {
            failure ||= error;
            try { table.transaction.abort(); } catch {}
          };
          if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
          const key = [ctx.clientId, ctx.accountId, ['fonts'], ['font-state', fontId], ''];
          let allFonts, stateRec, remaining = 2;
          const finish = () => {
            if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
            const st = stateRec?.value;
            if (st?.conflict) {
              liveConflict = st;
              return failTx(conflictError());
            }
            const targetSha = st?.meta?.fontSha || item.signature || '';
            const localCopyExists = (allFonts || []).some(f => f && !isSystemFont(f.family) && !isSystemFont(f.name) &&
              (f.id === fontId && (!targetSha || fontMatchesSha(f, targetSha)) || (targetSha && fontMatchesSha(f, targetSha))));
            if (!localCopyExists) {
              if (materializedRecord && (!targetSha || fontMatchesSha(materializedRecord, targetSha))) {
                fonts.put(materializedRecord);
                wroteMaterialized = true;
              } else {
                needsMaterialize = true;
                return failTx(Object.assign(Error('needs-materialize'), { needsMaterialize: true }));
              }
            }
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
          const fReq = fonts.getAll();
          const sReq = table.get(key);
          fReq.onsuccess = () => { allFonts = fReq.result || []; if (--remaining === 0) finish(); };
          sReq.onsuccess = () => { stateRec = sReq.result || null; if (--remaining === 0) finish(); };
        });
      } catch (error) {
        if (liveConflict && ctx === current()) { ctx.fontMeta.set(fontId, liveConflict); update(); }
        if (needsMaterialize && attempt === 0) continue;
        throw failure || error;
      }
      break;
    }
    if (ctx !== current()) return;
    if (wroteMaterialized && materializedRecord) host.onLocalFontAdded?.(materializedRecord);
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
    let deletedLocal = null, nextState = null, clearedState = false, failure = null, liveConflict = null;
    const stores = ctx ? [fontsStore, docsStore] : [fontsStore];
    try {
      await runStoreTransaction(host.db(), stores, 'readwrite', access => {
        const fonts = access(fontsStore);
        const failTx = error => {
          failure ||= error;
          try { fonts.transaction.abort(); } catch {}
        };
        if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
        const localId = item?.local?.id || fontId;
        let localRec = null, stateRec = null;
        let remaining = ctx ? 2 : 1;
        const finish = () => {
          if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
          const st = stateRec?.value;
          if (st?.conflict) {
            liveConflict = st;
            return failTx(conflictError());
          }
          if (localRec) {
            deletedLocal = localRec;
            fonts.delete(localRec.id);
          }
          if (ctx) {
            const docs = access(docsStore);
            const key = [ctx.clientId, ctx.accountId, ['fonts'], ['font-state', fontId], ''];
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
                ...stateRec,
                value: nextState,
              });
            } else if (st && !st.meta) {
              docs.delete(key);
              clearedState = true;
            }
          }
        };
        const fReq = fonts.get(localId);
        fReq.onsuccess = () => { localRec = fReq.result || null; if (--remaining === 0) finish(); };
        if (ctx) {
          const docs = access(docsStore);
          const key = [ctx.clientId, ctx.accountId, ['fonts'], ['font-state', fontId], ''];
          const sReq = docs.get(key);
          sReq.onsuccess = () => { stateRec = sReq.result || null; if (--remaining === 0) finish(); };
        }
      });
    } catch (error) {
      if (liveConflict && ctx === current()) { ctx.fontMeta.set(fontId, liveConflict); update(); }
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
    hasRunnablePending,
    uploadFonts,
    uploadAllLocalCustomFonts,
    estimateFontUploadScope,
    listUnifiedFonts,
    listCloudFontRecords,
    ensureFontLoaded,
    readFontForTransientUse,
    pinFont,
    unpinFont,
    removeFontFromDevice,
    removeFontFromCloud,
    deleteFontCompletely,
    loadedCloudFontRecords,
  };
}
