import { runStoreTransaction, runStoreRequest } from '../../storage/indexeddb.mjs';
import { sha256Hex } from '../../exchange/sha256.mjs';
import { mergePersonalListMarkers, mergeShapeCatalogs } from '../../backup/selective-restore.mjs';
import { listMarkerLibraryKey } from '../../storage/list-marker-library.mjs';
import { normaliseFont, sameFontData } from '../../render/font-resource.mjs';

// The local document stays in docs (and in independent ZIP backups). Only
// account-scoped metadata belongs in cloud_docs. A restore must never enqueue
// an unrelated or older snapshot merely because it has the same ID.
const signatures = new WeakMap();
export function signature(confirmed) {
  if (!signatures.has(confirmed))
    signatures.set(confirmed,sha256Hex(new TextEncoder().encode(JSON.stringify(confirmed))));
  return signatures.get(confirmed);
}

export async function writeLinked(db,scope,doc,{attach = false, explicit = false, write = true, expected, signal} = {}) {
  const {clientId,accountId} = scope, projectId = doc.projectId;
  const key = [clientId,accountId,projectId,['state'],doc.id];
  const digest = signature(doc);
  let result, failure;
  signal?.throwIfAborted();
  await runStoreTransaction(db,['docs','cloud_docs'],'readwrite',access => {
    const local = access('docs'), cloud = access('cloud_docs');
    const cancel = () => { try { local.transaction.abort(); } catch {} };
    signal?.addEventListener('abort',cancel,{once:true});
    const cleanup = () => signal?.removeEventListener('abort',cancel);
    local.transaction.addEventListener('abort',cleanup);
    local.transaction.addEventListener('complete',cleanup);
    const preference = [clientId,accountId,projectId,['local'],doc.id];
    const localOnly = cloud.get(preference);
    const ticket = cloud.get([clientId,accountId,projectId,['removal'],doc.id]);
    const removal = cloud.get([clientId,accountId,projectId,['removal'],'']);
    const previous = local.get(doc.id), request = cloud.get(key);
    request.onsuccess = () => {
      const old = request.result?.value;
      const plan = removal.result?.value;
      if (ticket.result || plan && (plan.mode === 'project' || plan.ids.includes(doc.id)) || localOnly.result && !explicit) {
        failure = Object.assign(Error('Документ защищён от автоматической отправки.'),{userMessage:true,stale:true});
        cancel();
        return;
      }
      if (expected && (old?.digest !== expected || !previous.result || signature(previous.result) !== expected)) {
        failure = Object.assign(Error('Документ изменён в другой вкладке. Скачай правки отдельно.'),{stale:true});
        cancel();
        return;
      }
      if ((!write && (!previous.result || signature(previous.result) !== digest)) ||
          (old && !old.linked) || (!attach && !old?.linked)) {
        failure = Error('Документ изменился. Обнови библиотеку перед отправкой.');
        cancel();
        return;
      }
      if (localOnly.result) cloud.delete(preference);
      if (write) local.put(doc);
      result = {base:{revisionId:null,docType:doc.type},...old,...(localOnly.result && {epoch:localOnly.result.epoch}),linked:true,dirty:true,
        generation:(old?.generation || 0)+1,digest};
      cloud.put({clientId,accountId,projectId,docId:['state'],revisionId:doc.id,value:result});
    };
  }).catch(error => { throw failure || error; });
  return result;
}

// A bulk action must respect a deliberate choice of device-only storage,
// even if the user has since changed the default Drive account.
export async function devicePreferences(db) {
  const keys = await runStoreRequest(db,'cloud_docs','readonly',s => s.getAllKeys());
  const projects = new Map();
  for (const [,,id,tag,docId] of keys) {
    if (!Array.isArray(tag) || tag[0] !== 'local') continue;
    if (!projects.has(id)) projects.set(id,new Set());
    projects.get(id).add(docId);
  }
  return projects;
}
export async function deviceOnlyIds(db,projectId) {
  return (await devicePreferences(db)).get(projectId) || new Set();
}

// A disconnected account can still have an unsent local original. Inspect
// keys only on explicit deletion, never load packages or surface identities.
export async function protectsOriginal(db,projectId,docId) {
  const keys = await runStoreRequest(db,'cloud_docs','readonly',s => s.getAllKeys());
  return keys.some(([, ,p,tag,id]) => p === projectId && Array.isArray(tag) &&
    tag[0] === 'state' && (!docId || id === docId));
}

const cleanBaseRow = row => {
  if (!row) return null;
  const { work, ...clean } = row;
  return clean;
};

export async function applyCloudUpdateToLinked(db, scope, docId, {
  doc,
  headRow,
  expectedBaseRevId = undefined,
  expectedDigest = undefined,
  forceReplace = false,
  guardLocalDigest = undefined,
  guardTab,
  deleteCloudKeys = [],
  fontRecords = [],
  includeMarkers = false,
  archiveMarkersRecord = null,
  includeShapeCatalog = false,
  archiveShapeSections = null,
  fallbackShapes = null,
  generateId = null,
  signal,
}) {
  const { clientId, accountId } = scope;
  const projectId = headRow.projectId;
  const stateKey = [clientId, accountId, projectId, ['state'], docId];
  const updatedDoc = { ...structuredClone(doc), id: docId, projectId };
  const nextDigest = signature(updatedDoc);
  const base = cleanBaseRow(headRow);
  let nextState, markersResult = null, shapeResult = null, addedFonts = [], failure;
  signal?.throwIfAborted();

  await runStoreTransaction(db, ['docs', 'cloud_docs', 'fonts', 'settings'], 'readwrite', access => {
    const docsTable = access('docs');
    const cloudTable = access('cloud_docs');
    const fontsTable = access('fonts');
    const settingsTable = access('settings');
    const failTx = error => {
      failure ||= error;
      try { docsTable.transaction.abort(); } catch {}
    };

    const existingDocReq = docsTable.get(docId);
    const stateReq = cloudTable.get(stateKey);
    const fontsReq = fontsTable.getAll();
    const markersReq = includeMarkers && archiveMarkersRecord ? settingsTable.get(listMarkerLibraryKey) : null;
    const shapesReq = includeShapeCatalog && Array.isArray(archiveShapeSections) ? settingsTable.get('shapes-v1') : null;

    let remaining = 3 + (markersReq ? 1 : 0) + (shapesReq ? 1 : 0);
    let existingDoc, existingRecord, liveFonts, liveMarkers, liveShapes;

    const finish = () => {
      try {
        signal?.throwIfAborted();
        const old = existingRecord?.value;
        if (!forceReplace) {
          if (!old?.linked || old.dirty || old.pending || old.conflict ||
              (expectedBaseRevId !== undefined && old.base?.revisionId !== expectedBaseRevId) ||
              (expectedDigest !== undefined && (!existingDoc || signature(existingDoc) !== expectedDigest))) {
            throw Object.assign(Error('Документ изменился на устройстве во время обновления.'), { conflict: true, userMessage: true });
          }
        }
        guardTab?.();
        if (guardLocalDigest !== undefined) {
          if (!existingDoc || signature(existingDoc) !== guardLocalDigest) {
            throw Object.assign(Error('Во время восстановления на устройстве появились новые правки. Открой разрешение конфликтов, чтобы сохранить нужные изменения.'), {
              conflict: true,
              localChangedDuringRestore: true,
              userMessage: true,
            });
          }
        }
        if (fontRecords.length) {
          const normalized = liveFonts.map(f => normaliseFont({ ...f }));
          const slotOf = f => {
            const n = normaliseFont({ ...f });
            return JSON.stringify([String(n.family || '').toLowerCase(), String(n.weight || 400), String(n.style || 'normal').toLowerCase()]);
          };
          const bySlot = new Map();
          for (const f of normalized) {
            const k = slotOf(f);
            if (!bySlot.has(k)) bySlot.set(k, []);
            bySlot.get(k).push(f);
          }
          for (const font of fontRecords) {
            const matches = bySlot.get(slotOf(font)) || [];
            if (matches.some(existing => sameFontData(existing, font))) continue;
            addedFonts.push(font);
            fontsTable.put(font);
          }
        }
        if (markersReq) {
          markersResult = mergePersonalListMarkers(liveMarkers, archiveMarkersRecord);
          if (markersResult.changed) settingsTable.put({ key: listMarkerLibraryKey, markers: markersResult.markers });
        }
        if (shapesReq) {
          shapeResult = mergeShapeCatalogs(liveShapes ?? (fallbackShapes && { sections: fallbackShapes }), archiveShapeSections, [updatedDoc], { generateId });
          if (shapeResult.changed) settingsTable.put({ key: 'shapes-v1', sections: shapeResult.sections });
        }
        docsTable.put(updatedDoc);
        cloudTable.delete([clientId, accountId, projectId, ['draft'], docId]);
        cloudTable.delete([clientId, accountId, projectId, ['outbox'], docId]);
        cloudTable.delete([clientId, accountId, projectId, ['local'], docId]);
        for (const key of deleteCloudKeys) cloudTable.delete(key);
        nextState = {
          ...(old || {}),
          base,
          linked: true,
          dirty: false,
          pending: null,
          conflict: false,
          error: false,
          summary: null,
          epoch: base.epoch || old?.epoch || '',
          generation: (old?.generation || 0) + 1,
          digest: nextDigest,
          lastAccessedAt: Date.now(),
        };
        cloudTable.put({ clientId, accountId, projectId, docId: ['state'], revisionId: docId, value: nextState });
      } catch (error) {
        failTx(error);
      }
    };

    const onSuccess = setter => event => {
      setter(event.target.result);
      if (--remaining === 0) finish();
    };
    existingDocReq.onsuccess = onSuccess(v => { existingDoc = v; });
    stateReq.onsuccess = onSuccess(v => { existingRecord = v; });
    fontsReq.onsuccess = onSuccess(v => { liveFonts = v || []; });
    if (markersReq) markersReq.onsuccess = onSuccess(v => { liveMarkers = v; });
    if (shapesReq) shapesReq.onsuccess = onSuccess(v => { liveShapes = v; });
  }).catch(error => { throw failure || error; });

  if (failure) throw failure;
  return { doc: updatedDoc, state: nextState, addedFonts, markersResult, shapeResult };
}

export async function readLinkedDocAndState(db, scope, projectId, docId) {
  let doc = null, state = null;
  const { clientId, accountId } = scope || {};
  const hasScope = !!(clientId && accountId && projectId);
  const stores = hasScope ? ['docs', 'cloud_docs'] : ['docs'];
  await runStoreTransaction(db, stores, 'readonly', access => {
    const docReq = access('docs').get(docId);
    docReq.onsuccess = () => { doc = docReq.result || null; };
    if (hasScope) {
      const stateReq = access('cloud_docs').get([clientId, accountId, projectId, ['state'], docId]);
      stateReq.onsuccess = () => { state = stateReq.result?.value || null; };
    }
  });
  return { doc, state };
}

// Reconcile IndexedDB with live editor edits if a user modified or started a
// gesture in the open tab between the restore transaction commit and applying
// the restored document to memory. Preserves both the committed base head and
// the user's newer edits under conflict=true.
export async function reconcilePostCommitTabConflict(
  db,
  scope,
  docId,
  liveTabDoc,
  committedState,
  { signal, checkActive, expectedDocDigest = committedState?.digest } = {},
) {
  signal?.throwIfAborted();
  checkActive?.();
  const { clientId, accountId } = scope;
  const projectId = liveTabDoc.projectId;
  const stateKey = [clientId, accountId, projectId, ['state'], docId];
  const updatedDoc = { ...structuredClone(liveTabDoc), id: docId, projectId };
  const nextDigest = signature(updatedDoc);
  let nextState = null, applied = false, failure = null;
  try {
    await runStoreTransaction(db, ['docs', 'cloud_docs'], 'readwrite', access => {
      const docsTable = access('docs');
      const cloudTable = access('cloud_docs');
      const cancel = () => { try { docsTable.transaction.abort(); } catch {} };
      const onAbort = () => {
        failure ||= signal.reason || new DOMException('Operation aborted', 'AbortError');
        cancel();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => signal?.removeEventListener('abort', onAbort);
      docsTable.transaction.addEventListener('abort', cleanup);
      docsTable.transaction.addEventListener('complete', cleanup);

      let remaining = 2;
      let existingDoc, existingRecord;
      const finish = () => {
        try {
          signal?.throwIfAborted();
          checkActive?.();
          const old = existingRecord?.value;
          if (!old || old.generation !== committedState?.generation) return;
          if (expectedDocDigest !== undefined && (!existingDoc || signature(existingDoc) !== expectedDocDigest)) return;
          docsTable.put(updatedDoc);
          nextState = {
            ...old,
            dirty: true,
            conflict: true,
            digest: nextDigest,
            generation: (old.generation || 0) + 1,
            lastAccessedAt: Date.now(),
          };
          cloudTable.put({ clientId, accountId, projectId, docId: ['state'], revisionId: docId, value: nextState });
          applied = true;
        } catch (error) {
          failure ||= error;
          cancel();
        }
      };
      const docReq = docsTable.get(docId);
      const stateReq = cloudTable.get(stateKey);
      docReq.onsuccess = () => { existingDoc = docReq.result; if (--remaining === 0) finish(); };
      stateReq.onsuccess = () => { existingRecord = stateReq.result; if (--remaining === 0) finish(); };
    });
  } catch (error) {
    throw failure || error;
  }
  if (failure) throw failure;
  return applied ? { doc: updatedDoc, state: nextState } : null;
}

export async function detachLinkedLocal(db, scope, projectId, docId, epoch = '', signal) {
  const { clientId, accountId } = scope;
  const range = prefix => IDBKeyRange.bound(prefix, [...prefix, []], false, true);
  signal?.throwIfAborted();
  await runStoreTransaction(db, ['cloud_docs', 'cloud_catalog', 'cloud_thumbs'], 'readwrite', access => {
    const cloud = access('cloud_docs');
    for (const tag of ['state', 'draft', 'outbox']) cloud.delete([clientId, accountId, projectId, [tag], docId]);
    cloud.delete(range([clientId, accountId, projectId, docId]));
    cloud.put({ clientId, accountId, projectId, docId: ['local'], revisionId: docId, epoch: epoch || '' });
    access('cloud_catalog').delete(range([clientId, accountId, projectId, docId]));
    const cursor = access('cloud_thumbs').openCursor(range([clientId, accountId]));
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c) return;
      if (c.value.projectId === projectId && c.value.docId === docId) c.delete();
      c.continue();
    };
  });
}
