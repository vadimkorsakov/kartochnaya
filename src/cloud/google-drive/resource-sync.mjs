import { uploadWriter } from './upload-state.mjs';
import { sha256Hex } from '../../exchange/sha256.mjs';
import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { advice } from './library-feedback.mjs';
import {
  cacheAssetBlobLocally,
  decodeDataUrl,
  downloadVerifiedAssetBlob,
  encodeDataUrl,
  findOrUploadAssetBlob,
  inspectAssetBytes,
  loadAssetThumbnail,
  readCachedAssetBlob,
  readCachedAssetThumbnail,
  verifyAssetBlobOnDrive,
} from './asset-blobs.mjs';
import {
  checkedFolderMetaFile,
  checkedResMetaFile,
  listFolderMeta,
  listResMeta,
  normalizeSortOrder,
  publishFolderMeta,
  publishResMeta,
  readFolderMetaNodes,
  readResMetaNodes,
  reconcileFolderMeta,
  reconcileResourceMeta,
  resolveDagHeads,
  validFolderName,
  validResourceName,
  wouldCreateFolderCycle,
} from './resource-metadata.mjs';
import { generateIds } from './transport.mjs';

const docsStore = 'cloud_docs';
const projectsStore = 'projects';
const range = prefix => IDBKeyRange.bound(prefix, [...prefix, []], false, true);
const problem = msg => Object.assign(Error(msg), { userMessage: true });
const itemKey = (projectId, id) => JSON.stringify([projectId, id]);
const cloneValue = v => structuredClone(v);
const sameIds = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

async function runPool(items, concurrency, fn) {
  if (!items.length) return;
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

function ensureMaps(ctx) {
  if (!ctx.resMeta) ctx.resMeta = new Map();
  if (!ctx.folderMeta) ctx.folderMeta = new Map();
  if (!ctx.resOptOut) ctx.resOptOut = new Map();
  if (!ctx.cachedAssetShas) ctx.cachedAssetShas = new Set();
  if (!ctx.resSending) ctx.resSending = new Set();
  if (!ctx.resFlight) ctx.resFlight = new Map();
  if (!ctx.resErrors) ctx.resErrors = new Map();
  if (!ctx.folderSending) ctx.folderSending = new Set();
  if (!ctx.folderFlight) ctx.folderFlight = new Map();
  if (!ctx.folderErrors) ctx.folderErrors = new Map();
  if (!ctx.projectEnsurePromises) ctx.projectEnsurePromises = new Map();
}

async function ensureProjectOnce(ctx, projectId) {
  ensureMaps(ctx);
  if (ctx.projectEnsurePromises.has(projectId)) {
    return ctx.projectEnsurePromises.get(projectId);
  }
  const p = ctx.library.ensureLocalProject(projectId).finally(() => {
    if (ctx.projectEnsurePromises.get(projectId) === p) {
      ctx.projectEnsurePromises.delete(projectId);
    }
  });
  ctx.projectEnsurePromises.set(projectId, p);
  return p;
}

function projectMap(root, projectId) {
  if (!root.has(projectId)) root.set(projectId, new Map());
  return root.get(projectId);
}

function projectOptOut(ctx, projectId) {
  if (!ctx.resOptOut.has(projectId)) ctx.resOptOut.set(projectId, new Set());
  return ctx.resOptOut.get(projectId);
}

export function resourceSync({ host, connected, update, current, localRemovals = new Set(), locks = globalThis.navigator?.locks }) {
  async function readLocalProject(projectId) {
    const inMem = host.projectList?.().find(p => p.id === projectId);
    const db = host.db();
    if (!db) return inMem ? cloneValue(inMem) : null;
    const stored = await runStoreRequest(db, projectsStore, 'readonly', s => s.get(projectId));
    if (stored) return stored;
    return inMem ? cloneValue(inMem) : null;
  }

  function applyLocalProjectToHost(updated) {
    if (!updated) return;
    host.onLocalProjectChanged?.(updated);
  }

  async function saveResState(ctx, projectId, resId, value, { localProject = null, clearOptOut = false, addOptOut = false } = {}) {
    ensureMaps(ctx);
    const db = host.db();
    const stores = localProject ? [docsStore, projectsStore] : [docsStore];
    await runStoreTransaction(db, stores, 'readwrite', access => {
      const docs = access(docsStore);
      const stateKey = [ctx.clientId, ctx.accountId, projectId, ['res-state', resId], ''];
      if (value) {
        docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId, docId: ['res-state', resId], revisionId: '', value });
      } else {
        docs.delete(stateKey);
      }
      const optKey = [ctx.clientId, ctx.accountId, projectId, ['res-local-optout', resId], ''];
      if (clearOptOut) docs.delete(optKey);
      if (addOptOut) {
        docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId, docId: ['res-local-optout', resId], revisionId: '', value: { optedOut: true, updatedAt: Date.now() } });
      }
      if (localProject) access(projectsStore).put(cloneValue(localProject));
    });
    const map = projectMap(ctx.resMeta, projectId);
    if (value) map.set(resId, value);
    else map.delete(resId);
    if (clearOptOut) projectOptOut(ctx, projectId).delete(resId);
    if (addOptOut) projectOptOut(ctx, projectId).add(resId);
    if (localProject) applyLocalProjectToHost(localProject);
  }

  async function saveFolderState(ctx, projectId, folderId, value, { localProject = null } = {}) {
    ensureMaps(ctx);
    const db = host.db();
    const stores = localProject ? [docsStore, projectsStore] : [docsStore];
    await runStoreTransaction(db, stores, 'readwrite', access => {
      const docs = access(docsStore);
      const key = [ctx.clientId, ctx.accountId, projectId, ['folder-state', folderId], ''];
      if (value) {
        docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId, docId: ['folder-state', folderId], revisionId: '', value });
      } else {
        docs.delete(key);
      }
      if (localProject) access(projectsStore).put(cloneValue(localProject));
    });
    const map = projectMap(ctx.folderMeta, projectId);
    if (value) map.set(folderId, value);
    else map.delete(folderId);
    if (localProject) applyLocalProjectToHost(localProject);
  }

  async function mutateResState(ctx, projectId, resId, mutator, { localProject = null, clearOptOut = false, addOptOut = false } = {}) {
    ensureMaps(ctx);
    const db = host.db();
    const stores = localProject ? [docsStore, projectsStore] : [docsStore];
    let changed = false, deleted = false, nextValue = undefined, failure = null;
    try {
      await runStoreTransaction(db, stores, 'readwrite', access => {
        const docs = access(docsStore);
        const failTx = error => {
          failure ||= error;
          try { docs.transaction.abort(); } catch {}
        };
        if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
        const stateKey = [ctx.clientId, ctx.accountId, projectId, ['res-state', resId], ''];
        const req = docs.get(stateKey);
        req.onsuccess = () => {
          if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
          const live = req.result?.value;
          const result = mutator(live, failTx);
          if (failure) return;
          if (result === null) {
            if (req.result) {
              docs.delete(stateKey);
              deleted = true;
            }
          } else if (result !== undefined) {
            docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId, docId: ['res-state', resId], revisionId: '', value: result });
            nextValue = result;
            changed = true;
          }
          const optKey = [ctx.clientId, ctx.accountId, projectId, ['res-local-optout', resId], ''];
          if (clearOptOut) docs.delete(optKey);
          if (addOptOut) {
            docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId, docId: ['res-local-optout', resId], revisionId: '', value: { optedOut: true, updatedAt: Date.now() } });
          }
          if (localProject) access(projectsStore).put(cloneValue(localProject));
        };
      });
    } catch (error) {
      throw failure || error;
    }
    if (ctx !== current()) return { changed: false, deleted: false, value: undefined };
    const map = projectMap(ctx.resMeta, projectId);
    if (changed) map.set(resId, nextValue);
    else if (deleted) map.delete(resId);
    if (clearOptOut) projectOptOut(ctx, projectId).delete(resId);
    if (addOptOut) projectOptOut(ctx, projectId).add(resId);
    if (localProject) applyLocalProjectToHost(localProject);
    return { changed, deleted, value: nextValue };
  }

  async function mutateFolderState(ctx, projectId, folderId, mutator, { localProject = null } = {}) {
    ensureMaps(ctx);
    const db = host.db();
    const stores = localProject ? [docsStore, projectsStore] : [docsStore];
    let changed = false, deleted = false, nextValue = undefined, failure = null;
    try {
      await runStoreTransaction(db, stores, 'readwrite', access => {
        const docs = access(docsStore);
        const failTx = error => {
          failure ||= error;
          try { docs.transaction.abort(); } catch {}
        };
        if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
        const key = [ctx.clientId, ctx.accountId, projectId, ['folder-state', folderId], ''];
        const req = docs.get(key);
        req.onsuccess = () => {
          if (ctx !== current()) return failTx(problem('Аккаунт изменился.'));
          const live = req.result?.value;
          const result = mutator(live, failTx);
          if (failure) return;
          if (result === null) {
            if (req.result) {
              docs.delete(key);
              deleted = true;
            }
          } else if (result !== undefined) {
            docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId, docId: ['folder-state', folderId], revisionId: '', value: result });
            nextValue = result;
            changed = true;
          }
          if (localProject) access(projectsStore).put(cloneValue(localProject));
        };
      });
    } catch (error) {
      throw failure || error;
    }
    if (ctx !== current()) return { changed: false, deleted: false, value: undefined };
    const map = projectMap(ctx.folderMeta, projectId);
    if (changed) map.set(folderId, nextValue);
    else if (deleted) map.delete(folderId);
    if (localProject) applyLocalProjectToHost(localProject);
    return { changed, deleted, value: nextValue };
  }

  async function cacheMetaNodes(ctx, projectId, kindTag, nodes) {
    const db = host.db();
    if (!db || !nodes?.size) return;
    await runStoreTransaction(db, [docsStore], 'readwrite', access => {
      const table = access(docsStore);
      for (const [nodeId, node] of nodes) {
        table.put({
          clientId: ctx.clientId,
          accountId: ctx.accountId,
          projectId,
          docId: [kindTag, node.resId || node.folderId],
          revisionId: nodeId,
          value: node,
        });
      }
    });
  }

  async function loadCachedNodes(ctx, projectId, kindTag, entityId) {
    const db = host.db();
    if (!db) return new Map();
    const recs = await runStoreRequest(
      db, docsStore, 'readonly',
      s => s.getAll(range([ctx.clientId, ctx.accountId, projectId, [kindTag, entityId]])),
    );
    return new Map(recs.map(r => [r.revisionId, r.value]));
  }

  async function load(ctx, projectId) {
    ensureMaps(ctx);
    const db = host.db();
    if (!db) return;
    const [projRecs, blobKeys] = await Promise.all([
      runStoreRequest(
        db, docsStore, 'readonly',
        s => s.getAll(IDBKeyRange.bound(
          [ctx.clientId, ctx.accountId, projectId],
          [ctx.clientId, ctx.accountId, projectId, [[]]],
          false,
          true,
        )),
      ),
      runStoreRequest(
        db, docsStore, 'readonly',
        s => s.getAllKeys(IDBKeyRange.bound(
          [ctx.clientId, ctx.accountId, ['blobs'], ['asset-blob', ''], ''],
          [ctx.clientId, ctx.accountId, ['blobs'], ['asset-blob', '\uffff'], '\uffff'],
        )),
      ),
    ]);
    const rMap = projectMap(ctx.resMeta, projectId);
    const fMap = projectMap(ctx.folderMeta, projectId);
    const optSet = projectOptOut(ctx, projectId);
    for (const rec of projRecs) {
      if (!Array.isArray(rec.docId)) continue;
      const [tag, id] = rec.docId;
      if (tag === 'res-state' && id && rec.value) rMap.set(id, rec.value);
      else if (tag === 'folder-state' && id && rec.value) fMap.set(id, rec.value);
      else if (tag === 'res-local-optout' && id && rec.value?.optedOut) optSet.add(id);
    }
    for (const key of blobKeys) {
      if (Array.isArray(key[3]) && key[3][0] === 'asset-blob' && key[3][1]) {
        ctx.cachedAssetShas.add(key[3][1]);
      }
    }
  }

  async function pull(ctx, projectIds) {
    ensureMaps(ctx);
    const epoch = ctx.connectionEpoch;
    for (const projectId of projectIds) {
      if (epoch !== ctx.connectionEpoch || ctx !== current()) return;
      const project = ctx.projects.get(projectId);
      if (!project || project.retired || project.missingRemote || ctx.foreign.has(projectId)) continue;
      if (!project.folderId) continue;

      let folderGroups, resGroups;
      try {
        [folderGroups, resGroups] = await ctx.library.titleOperation(async op => [
          await listFolderMeta(op, projectId),
          await listResMeta(op, projectId),
        ]);
      } catch (error) {
        if (['auth_expired', 'auth_required', 'storage_quota', 'insufficient_permissions', 'service_disabled'].includes(error?.code)) {
          throw error;
        }
        continue;
      }

      const localProject = await readLocalProject(projectId);
      let localDirty = false;
      const fMap = projectMap(ctx.folderMeta, projectId);
      const rMap = projectMap(ctx.resMeta, projectId);
      const originalFolders = new Map(fMap), originalResources = new Map(rMap);
      const originalProject = host.projectList?.().find(p => p.id === projectId);
      const pendingFolderStates = [];
      const pendingResStates = [];
      const pendingNodeCaches = [];

      const syncLocalFolderMirror = (folderId, nextState, { unchanged = false } = {}) => {
        if (!localProject || nextState.pending || nextState.conflict || !nextState.meta) return;
        localProject.resourceFolders ||= [];
        const idx = localProject.resourceFolders.findIndex(f => f.id === folderId);
        if (nextState.meta.deleted) {
          if (idx >= 0) {
            const hasLocalKids = (localProject.resources || []).some(a => a.folderId === folderId) ||
              localProject.resourceFolders.some(f => f.parentId === folderId);
            if (!hasLocalKids) {
              localProject.resourceFolders.splice(idx, 1);
              localDirty = true;
            }
          }
        } else if (idx >= 0) {
          const cur = localProject.resourceFolders[idx];
          const remoteSort = normalizeSortOrder(nextState.meta.sortOrder);
          const localSort = normalizeSortOrder(cur.sortOrder);
          const preserveLocalSort = unchanged && !remoteSort && !!localSort;
          const nextSort = preserveLocalSort ? localSort : remoteSort;
          if (cur.name !== nextState.meta.name || (cur.parentId || '') !== (nextState.meta.parentId || '') ||
              localSort !== nextSort) {
            localProject.resourceFolders[idx] = {
              ...cur,
              name: nextState.meta.name,
              parentId: nextState.meta.parentId || null,
              ...(nextSort ? { sortOrder: nextSort } : {}),
            };
            if (!nextSort) delete localProject.resourceFolders[idx].sortOrder;
            localDirty = true;
          }
        }
      };

      const syncLocalResMirror = (resId, nextState, { unchanged = false } = {}) => {
        if (!localProject || nextState.pending || nextState.conflict || !nextState.meta ||
            projectOptOut(ctx,projectId).has(resId)) return;
        localProject.resources ||= [];
        const idx = localProject.resources.findIndex(a => a.id === resId);
        if (nextState.meta.deleted) {
          if (idx >= 0) {
            localProject.resources.splice(idx, 1);
            localDirty = true;
          }
        } else if (idx >= 0) {
          const cur = localProject.resources[idx];
          const remoteSort = normalizeSortOrder(nextState.meta.sortOrder);
          const localSort = normalizeSortOrder(cur.sortOrder);
          const preserveLocalSort = unchanged && !remoteSort && !!localSort;
          const nextSort = preserveLocalSort ? localSort : remoteSort;
          if (cur.name !== nextState.meta.name || (cur.folderId || '') !== (nextState.meta.folderId || '') ||
              localSort !== nextSort) {
            localProject.resources[idx] = {
              ...cur,
              name: nextState.meta.name,
              folderId: nextState.meta.folderId || null,
              ...(nextSort ? { sortOrder: nextSort } : {}),
            };
            if (!nextSort) delete localProject.resources[idx].sortOrder;
            localDirty = true;
          }
        }
      };

      // Filter unchanged folders via Drive metadata headIds before hitting IDB/network
      const folderWork = [];
      for (const [folderId, filesMap] of folderGroups) {
        if (epoch !== ctx.connectionEpoch) return;
        const fk = itemKey(projectId, folderId);
        if (ctx.folderSending.has(fk) || ctx.removing) continue;
        const prior = fMap.get(folderId) || null;
        try {
          const { headIds } = resolveDagHeads(filesMap, f => checkedFolderMetaFile(project, f));
          if (prior?.meta && !prior.conflict && !prior.flight && !prior.pending &&
              !ctx.folderErrors.has(fk) && sameIds(prior.headIds, headIds)) {
            syncLocalFolderMirror(folderId, prior, { unchanged: true });
            continue;
          }
          folderWork.push([folderId, filesMap, prior]);
        } catch (error) {
          ctx.folderErrors.set(fk, advice(error));
        }
      }

      await runPool(folderWork, 4, async ([folderId, filesMap, prior]) => {
        if (epoch !== ctx.connectionEpoch) return;
        const fk = itemKey(projectId, folderId);
        try {
          const cached = await loadCachedNodes(ctx, projectId, 'folder-meta', folderId);
          const { headIds, nodes } = await ctx.library.titleOperation(
            op => readFolderMetaNodes(op, project, folderId, filesMap, cached),
          );
          pendingNodeCaches.push(['folder-meta', nodes]);
          const reconciled = reconcileFolderMeta(nodes, headIds, prior?.baseMeta || null);
          const acked = prior?.flight && headIds.includes(prior.flight.id);
          let nextState;
          if (acked && !reconciled.conflict) {
            nextState = {
              meta: reconciled.meta,
              baseMeta: reconciled.meta,
              headIds,
              pending: prior.pending === prior.flight.token ? '' : prior.pending,
              pendingPayload: prior.pending === prior.flight.token ? null : prior.pendingPayload,
              flight: null,
              conflict: null,
              updatedAt: Date.now(),
            };
          } else if (prior?.pending && !acked && !reconciled.conflict && reconciled.headIds.length) {
            const remoteChanged = !prior.baseMeta || reconciled.headIds.some(id => id !== prior.baseMeta.id);
            if (remoteChanged && prior.baseMeta) {
              const fakeRemote = reconciled.meta;
              const localTarget = prior.pendingPayload || {};
              const nameConflict = localTarget.name && fakeRemote.name !== prior.baseMeta.name && localTarget.name !== fakeRemote.name;
              const parentConflict = localTarget.parentId !== undefined && (fakeRemote.parentId || '') !== (prior.baseMeta.parentId || '') &&
                (localTarget.parentId || '') !== (fakeRemote.parentId || '');
              const delConflict = fakeRemote.deleted && !localTarget.deleted;
              if (nameConflict || parentConflict || delConflict) {
                nextState = {
                  ...prior,
                  meta: fakeRemote,
                  headIds,
                  conflict: {
                    kind: delConflict ? 'delete-vs-edit' : nameConflict ? 'concurrent-rename' : 'concurrent-move',
                    headIds,
                    versions: [
                      { id: 'local', ...localTarget, folderId, projectId },
                      fakeRemote,
                    ],
                  },
                };
              } else {
                const mergedPayload = {
                  folderId,
                  name: localTarget.name !== undefined && localTarget.name !== prior.baseMeta.name ? localTarget.name : fakeRemote.name,
                  parentId: localTarget.parentId !== undefined && (localTarget.parentId || '') !== (prior.baseMeta.parentId || '') ? localTarget.parentId : (fakeRemote.parentId || ''),
                  sortOrder: localTarget.sortOrder !== undefined && normalizeSortOrder(localTarget.sortOrder) !== normalizeSortOrder(prior.baseMeta.sortOrder)
                    ? normalizeSortOrder(localTarget.sortOrder)
                    : normalizeSortOrder(fakeRemote.sortOrder),
                  deleted: !!(localTarget.deleted || fakeRemote.deleted),
                  createdAt: fakeRemote.createdAt || localTarget.createdAt || Date.now(),
                  updatedAt: Date.now(),
                };
                nextState = {
                  ...prior,
                  meta: mergedPayload,
                  baseMeta: fakeRemote,
                  headIds,
                  pendingPayload: mergedPayload,
                  conflict: null,
                };
              }
            } else {
              nextState = { ...prior, headIds };
            }
          } else {
            nextState = {
              meta: reconciled.meta,
              baseMeta: reconciled.conflict ? prior?.baseMeta || null : reconciled.meta,
              headIds,
              pending: reconciled.merged ? crypto.randomUUID() : (prior?.pending || ''),
              pendingPayload: reconciled.merged ? reconciled.meta : prior?.pendingPayload,
              flight: acked ? null : prior?.flight || null,
              conflict: reconciled.conflict,
              updatedAt: Date.now(),
            };
          }
          syncLocalFolderMirror(folderId, nextState);
          pendingFolderStates.push([folderId, nextState]);
          ctx.folderErrors.delete(fk);
        } catch (error) {
          ctx.folderErrors.set(fk, advice(error));
        }
      });

      // Filter unchanged resources via Drive metadata headIds before hitting IDB/network
      const resWork = [];
      for (const [resId, filesMap] of resGroups) {
        if (epoch !== ctx.connectionEpoch) return;
        const rk = itemKey(projectId, resId);
        if (ctx.resSending.has(rk) || ctx.removing) continue;
        const prior = rMap.get(resId) || null;
        try {
          const { headIds } = resolveDagHeads(filesMap, f => checkedResMetaFile(project, f));
          if (prior?.meta && !prior.conflict && !prior.flight && !prior.pending &&
              !ctx.resErrors.has(rk) && sameIds(prior.headIds, headIds)) {
            syncLocalResMirror(resId, prior, { unchanged: true });
            continue;
          }
          resWork.push([resId, filesMap, prior]);
        } catch (error) {
          ctx.resErrors.set(rk, advice(error));
        }
      }

      await runPool(resWork, 4, async ([resId, filesMap, prior]) => {
        if (epoch !== ctx.connectionEpoch) return;
        const rk = itemKey(projectId, resId);
        try {
          const cached = await loadCachedNodes(ctx, projectId, 'res-meta', resId);
          const { headIds, nodes } = await ctx.library.titleOperation(
            op => readResMetaNodes(op, project, resId, filesMap, cached),
          );
          pendingNodeCaches.push(['res-meta', nodes]);
          const reconciled = reconcileResourceMeta(nodes, headIds, prior?.baseMeta || null);
          const acked = prior?.flight && headIds.includes(prior.flight.id);
          let nextState;
          if (acked && !reconciled.conflict) {
            nextState = {
              ...(prior || {}),
              meta: reconciled.meta,
              baseMeta: reconciled.meta,
              headIds,
              pending: prior.pending === prior.flight.token ? '' : prior.pending,
              pendingContent: prior.pending === prior.flight.token ? false : prior.pendingContent,
              flight: null,
              blobFlight: null,
              conflict: null,
              updatedAt: Date.now(),
            };
          } else if (prior?.pending && !acked && !reconciled.conflict && reconciled.headIds.length) {
            const remoteMeta = reconciled.meta;
            const localTarget = prior.pendingPayload || {};
            const base = prior.baseMeta;
            const remoteChanged = !base || reconciled.headIds.some(id => id !== base.id);
            if (remoteChanged && base) {
              const nameChangedL = localTarget.name !== undefined && localTarget.name !== base.name;
              const nameChangedR = remoteMeta.name !== base.name;
              const folderChangedL = localTarget.folderId !== undefined && (localTarget.folderId || '') !== (base.folderId || '');
              const folderChangedR = (remoteMeta.folderId || '') !== (base.folderId || '');
              const contentChangedL = !!prior.pendingContent && localTarget.assetSha && localTarget.assetSha !== base.assetSha;
              const contentChangedR = remoteMeta.assetSha !== base.assetSha;
              const delConflict = remoteMeta.deleted && !localTarget.deleted;
              if (delConflict ||
                  (nameChangedL && nameChangedR && localTarget.name !== remoteMeta.name) ||
                  (folderChangedL && folderChangedR && (localTarget.folderId || '') !== (remoteMeta.folderId || '')) ||
                  (contentChangedL && contentChangedR && localTarget.assetSha !== remoteMeta.assetSha)) {
                nextState = {
                  ...prior,
                  meta: remoteMeta,
                  headIds,
                  conflict: {
                    kind: delConflict ? 'delete-vs-edit' : contentChangedL ? 'concurrent-content' : nameChangedL ? 'concurrent-rename' : 'concurrent-move',
                    headIds,
                    versions: [
                      { id: 'local', ...localTarget, resId, projectId },
                      remoteMeta,
                    ],
                  },
                };
              } else {
                const sortChangedL = localTarget.sortOrder !== undefined && normalizeSortOrder(localTarget.sortOrder) !== normalizeSortOrder(base.sortOrder);
                const mergedPayload = {
                  ...remoteMeta,
                  name: nameChangedL ? localTarget.name : remoteMeta.name,
                  folderId: folderChangedL ? (localTarget.folderId || '') : (remoteMeta.folderId || ''),
                  sortOrder: sortChangedL ? normalizeSortOrder(localTarget.sortOrder) : normalizeSortOrder(remoteMeta.sortOrder),
                  ...(contentChangedL ? {
                    assetSha: localTarget.assetSha,
                    blobFileId: localTarget.blobFileId || '',
                    thumbId: localTarget.thumbId || '',
                    thumbSha: localTarget.thumbSha || '',
                    mime: localTarget.mime,
                    size: localTarget.size,
                    width: localTarget.width,
                    height: localTarget.height,
                  } : {}),
                  deleted: !!(localTarget.deleted || remoteMeta.deleted),
                  updatedAt: Date.now(),
                };
                nextState = {
                  ...prior,
                  meta: mergedPayload,
                  baseMeta: remoteMeta,
                  headIds,
                  pendingPayload: mergedPayload,
                  conflict: null,
                };
              }
            } else {
              nextState = { ...prior, headIds };
            }
          } else {
            nextState = {
              ...(prior || {}),
              meta: reconciled.meta,
              baseMeta: reconciled.conflict ? prior?.baseMeta || null : reconciled.meta,
              headIds,
              pending: reconciled.merged ? crypto.randomUUID() : (prior?.pending || ''),
              pendingPayload: reconciled.merged ? reconciled.meta : prior?.pendingPayload,
              flight: acked ? null : prior?.flight || null,
              conflict: reconciled.conflict,
              updatedAt: Date.now(),
            };
          }

          syncLocalResMirror(resId, nextState);
          pendingResStates.push([resId, nextState]);
          ctx.resErrors.delete(rk);
        } catch (error) {
          ctx.resErrors.set(rk, advice(error));
        }
      });

      if (epoch !== ctx.connectionEpoch || ctx !== current()) return;
      // A slow pull cannot replace a newer move, deletion, rename or upload.
      if (originalProject !== host.projectList?.().find(p => p.id === projectId) ||
          pendingFolderStates.some(([id])=>originalFolders.get(id) !== fMap.get(id)) ||
          pendingResStates.some(([id])=>originalResources.get(id) !== rMap.get(id))) continue;
      const db = host.db();
      if (db && (pendingFolderStates.length || pendingResStates.length || pendingNodeCaches.length || (localDirty && localProject))) {
        const stores = (localDirty && localProject) ? [docsStore, projectsStore] : [docsStore];
        await runStoreTransaction(db, stores, 'readwrite', access => {
          const docs = access(docsStore);
          for (const [kindTag, nodes] of pendingNodeCaches) {
            for (const [nodeId, node] of nodes) {
              docs.put({
                clientId: ctx.clientId,
                accountId: ctx.accountId,
                projectId,
                docId: [kindTag, node.resId || node.folderId],
                revisionId: nodeId,
                value: node,
              });
            }
          }
          for (const [folderId, value] of pendingFolderStates) {
            docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId, docId: ['folder-state', folderId], revisionId: '', value });
          }
          for (const [resId, value] of pendingResStates) {
            docs.put({ clientId: ctx.clientId, accountId: ctx.accountId, projectId, docId: ['res-state', resId], revisionId: '', value });
          }
          if (localDirty && localProject) access(projectsStore).put(cloneValue(localProject));
        });
        for (const [folderId, value] of pendingFolderStates) fMap.set(folderId, value);
        for (const [resId, value] of pendingResStates) rMap.set(resId, value);
        if (localDirty && localProject) applyLocalProjectToHost(localProject);
      }
    }
    if (ctx === current()) update();
  }

  function schedule(ctx) {
    if (!ctx || !connected(ctx) || ctx.removing || !host.canWrite()) return;
    if (ctx.resQueueTimer) return;
    ctx.resQueueTimer = setTimeout(() => { void drain(ctx); }, 100);
  }

  async function processFolderUpload(ctx, projectId, folderId, state) {
    const write = uploadWriter(host.db(),ctx,current,projectId,'folder-state',folderId,projectMap(ctx.folderMeta, projectId),state);
    const project = await ensureProjectOnce(ctx, projectId);
    let currentState = state;
    if (!currentState.flight || currentState.flight.token !== currentState.pending) {
      const [id] = await ctx.library.titleOperation(op => generateIds(op, 1));
      const payload = currentState.pendingPayload || currentState.meta || {};
      currentState = {
        ...currentState,
        flight: { id, token: currentState.pending, payload: { ...payload, folderId } },
      };
      if (!await write(currentState)) return;
    }
    const { id, payload } = currentState.flight;
    const node = await ctx.library.titleOperation(
      op => publishFolderMeta(op, project, payload, { id, parents: currentState.headIds || [] }),
    );
    await cacheMetaNodes(ctx, projectId, 'folder-meta', new Map([[node.id, node]]));
    // Re-check for concurrent edits
    const groups = await ctx.library.titleOperation(op => listFolderMeta(op, projectId, folderId));
    const filesMap = groups.get(folderId);
    let finalState;
    if (filesMap?.size) {
      const cached = await loadCachedNodes(ctx, projectId, 'folder-meta', folderId);
      const { headIds, nodes } = await ctx.library.titleOperation(
        op => readFolderMetaNodes(op, project, folderId, filesMap, cached),
      );
      await cacheMetaNodes(ctx, projectId, 'folder-meta', nodes);
      const reconciled = reconcileFolderMeta(nodes, headIds, node);
      finalState = {
        meta: reconciled.meta || node,
        baseMeta: reconciled.conflict ? node : (reconciled.meta || node),
        headIds,
        pending: reconciled.merged ? crypto.randomUUID() : '',
        pendingPayload: reconciled.merged ? reconciled.meta : null,
        flight: null,
        conflict: reconciled.conflict,
        updatedAt: Date.now(),
      };
    } else {
      finalState = {
        meta: node,
        baseMeta: node,
        headIds: [node.id],
        pending: '',
        pendingPayload: null,
        flight: null,
        conflict: null,
        updatedAt: Date.now(),
      };
    }
    await write(finalState,true);
  }

  async function processResourceUpload(ctx, projectId, resId, state) {
    const write = uploadWriter(host.db(),ctx,current,projectId,'res-state',resId,projectMap(ctx.resMeta, projectId),state);
    const project = await ensureProjectOnce(ctx, projectId);
    let currentState = state;
    let payload = { ...(currentState.pendingPayload || currentState.meta || {}), resId };

    if (currentState.pendingContent) {
      const localProject = await readLocalProject(projectId);
      const localAsset = localProject?.resources?.find(a => a.id === resId);
      if (!localAsset?.src) throw problem('Локальный исходник ресурса не найден.');
      const decoded = decodeDataUrl(localAsset.src);
      const info = inspectAssetBytes(decoded.bytes, decoded.mime);
      const thumbBytes = host.makeAssetThumb
        ? await host.makeAssetThumb(localAsset.src, info.mime)
        : (decoded.bytes.byteLength <= 128 * 1024 ? decoded.bytes : null);
      const thumbMime = thumbBytes && thumbBytes === decoded.bytes ? info.mime : '';
      const scope = { clientId: ctx.clientId, accountId: ctx.accountId };
      const uploadedBlob = await ctx.library.titleOperation(op => findOrUploadAssetBlob(op, host.db(), scope, {
        bytes: decoded.bytes,
        mime: info.mime,
        width: localAsset.width || payload.width || 0,
        height: localAsset.height || payload.height || 0,
        thumbBytes,
        thumbMime,
        flight: currentState.blobFlight || null,
        onFlight: async blobFlight => {
          currentState = { ...currentState, blobFlight };
          if (!await write(currentState)) return;
        },
      }));
      ctx.cachedAssetShas.add(uploadedBlob.sha256);
      payload = {
        ...payload,
        name: localAsset.name || payload.name,
        folderId: localAsset.folderId || '',
        assetSha: uploadedBlob.sha256,
        blobFileId: uploadedBlob.fileId,
        thumbId: uploadedBlob.thumbId || '',
        thumbSha: uploadedBlob.thumbSha || '',
        mime: uploadedBlob.mime,
        size: uploadedBlob.size,
        width: uploadedBlob.width,
        height: uploadedBlob.height,
        createdAt: localAsset.createdAt || payload.createdAt || Date.now(),
        updatedAt: Date.now(),
      };
      currentState = {
        ...currentState,
        localSha: uploadedBlob.sha256,
        localSize: uploadedBlob.size,
        pendingPayload: payload,
      };
      if (!await write(currentState)) return;
    }

    if (!currentState.flight || currentState.flight.token !== currentState.pending) {
      const [id] = await ctx.library.titleOperation(op => generateIds(op, 1));
      currentState = {
        ...currentState,
        flight: { id, token: currentState.pending, payload },
      };
      if (!await write(currentState)) return;
    }

    const node = await ctx.library.titleOperation(
      op => publishResMeta(op, project, currentState.flight.payload, {
        id: currentState.flight.id,
        parents: currentState.headIds || [],
      }),
    );
    await cacheMetaNodes(ctx, projectId, 'res-meta', new Map([[node.id, node]]));

    const groups = await ctx.library.titleOperation(op => listResMeta(op, projectId, resId));
    const filesMap = groups.get(resId);
    let finalState;
    if (filesMap?.size) {
      const cached = await loadCachedNodes(ctx, projectId, 'res-meta', resId);
      const { headIds, nodes } = await ctx.library.titleOperation(
        op => readResMetaNodes(op, project, resId, filesMap, cached),
      );
      await cacheMetaNodes(ctx, projectId, 'res-meta', nodes);
      const reconciled = reconcileResourceMeta(nodes, headIds, node);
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
    ctx.resQueueTimer = null;
    if (!connected(ctx) || ctx.removing || !host.canWrite()) return;
    const epoch = ctx.connectionEpoch;

    // 1. Folders first (parent-before-child)
    const folderTasks = [];
    for (const [projectId, map] of ctx.folderMeta) {
      if (ctx.foreign.has(projectId)) continue;
      const pendingFolders = [...map.entries()].filter(([fid, st]) =>
        st?.pending && !st.conflict && !ctx.folderSending.has(itemKey(projectId, fid)) && !ctx.folderErrors.has(itemKey(projectId, fid)));
      // Topological order: parents first
      const byId = new Map(pendingFolders);
      const depth = (fid, seen = new Set()) => {
        const st = byId.get(fid);
        const pid = st?.pendingPayload?.parentId || st?.meta?.parentId || '';
        if (!pid || !byId.has(pid) || seen.has(fid)) return 0;
        seen.add(fid);
        return 1 + depth(pid, seen);
      };
      pendingFolders.sort((a, b) => depth(a[0]) - depth(b[0]));
      for (const [folderId, state] of pendingFolders) {
        folderTasks.push({ projectId, folderId, state });
      }
    }

    for (const task of folderTasks) {
      if (epoch !== ctx.connectionEpoch || !connected(ctx)) return;
      const fk = itemKey(task.projectId, task.folderId);
      if (ctx.folderSending.has(fk)) continue;
      ctx.folderSending.add(fk);
      const promise = processFolderUpload(ctx, task.projectId, task.folderId, task.state)
        .catch(error => {
          if (epoch === ctx.connectionEpoch &&
              projectMap(ctx.folderMeta, task.projectId).get(task.folderId)?.pending === task.state.pending) {
            ctx.folderErrors.set(fk, advice(error));
          }
        })
        .finally(() => {
          ctx.folderSending.delete(fk);
          ctx.folderFlight.delete(fk);
          if (ctx === current()) update();
        });
      ctx.folderFlight.set(fk, promise);
      await promise;
    }

    // 2. Resources (concurrency max 2)
    const resQueue = [];
    for (const [projectId, map] of ctx.resMeta) {
      if (ctx.foreign.has(projectId)) continue;
      for (const [resId, st] of map) {
        const rk = itemKey(projectId, resId);
        if (!st?.pending || st.conflict || ctx.resSending.has(rk) || ctx.resErrors.has(rk)) continue;
        // Wait if parent folder is still pending or errored
        const targetFolder = st.pendingPayload?.folderId || st.meta?.folderId || '';
        if (targetFolder && ctx.folderMeta.get(projectId)?.get(targetFolder)?.pending) continue;
        resQueue.push({ projectId, resId, state: st });
      }
    }

    let cursor = 0;
    const worker = async () => {
      while (cursor < resQueue.length) {
        if (epoch !== ctx.connectionEpoch || !connected(ctx) || ctx.removing) return;
        const item = resQueue[cursor++];
        const rk = itemKey(item.projectId, item.resId);
        if (ctx.resSending.has(rk)) continue;
        ctx.resSending.add(rk);
        const promise = processResourceUpload(ctx, item.projectId, item.resId, item.state)
          .catch(error => {
            if (epoch === ctx.connectionEpoch &&
                projectMap(ctx.resMeta, item.projectId).get(item.resId)?.pending === item.state.pending) {
              ctx.resErrors.set(rk, advice(error));
            }
          })
          .finally(() => {
            ctx.resSending.delete(rk);
            ctx.resFlight.delete(rk);
            if (ctx === current()) update();
          });
        ctx.resFlight.set(rk, promise);
        await promise;
      }
    };

    const workers = Array.from({ length: Math.min(2, resQueue.length) }, worker);
    if (workers.length) {
      update();
      await Promise.all(workers);
    }
    // Schedule another pass if folder upload unblocked child resources or auto-merge created follow-up pending
    if (ctx === current() && connected(ctx) && hasPending(ctx)) {
      schedule(ctx);
    }
  }

  function hasPending(ctx) {
    if (!ctx) return false;
    for (const [pid, map] of ctx.folderMeta || []) {
      for (const [fid, st] of map) {
        if (st?.pending && !st.conflict && !ctx.folderErrors?.has(itemKey(pid, fid))) return true;
      }
    }
    for (const [pid, map] of ctx.resMeta || []) {
      for (const [rid, st] of map) {
        if (st?.pending && !st.conflict && !ctx.resErrors?.has(itemKey(pid, rid))) return true;
      }
    }
    return false;
  }

  function hasSending(ctx, projectId = null) {
    if (!ctx) return false;
    for (const k of [...(ctx.resSending || []), ...(ctx.folderSending || [])]) {
      const [pid] = JSON.parse(k);
      if (!projectId || pid === projectId) return true;
    }
    return false;
  }

  async function waitIdle(ctx, projectId = null) {
    if (!ctx) return;
    if (ctx.resQueueTimer) { clearTimeout(ctx.resQueueTimer); ctx.resQueueTimer = null; }
    const pending = [];
    for (const [k, p] of [...(ctx.folderFlight || []), ...(ctx.resFlight || [])]) {
      const [pid] = JSON.parse(k);
      if (!projectId || pid === projectId) pending.push(p);
    }
    if (pending.length) await Promise.allSettled(pending);
  }

  async function stageLocalFolders(ctx, projectId, folderIds) {
    ensureMaps(ctx);
    const localProject = await readLocalProject(projectId);
    if (!localProject) return;
    const fMap = projectMap(ctx.folderMeta, projectId);
    const needed = new Set();
    const byId = new Map((localProject.resourceFolders || []).map(f => [f.id, f]));
    for (const fid of folderIds) {
      let cur = fid;
      const seen = new Set();
      while (cur && byId.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        needed.add(cur);
        cur = byId.get(cur).parentId || '';
      }
    }
    for (const fid of needed) {
      const f = byId.get(fid);
      const existing = fMap.get(fid);
      if (existing?.meta && !existing.meta.deleted &&
          existing.meta.name === f.name && (existing.meta.parentId || '') === (f.parentId || '')) continue;
      await saveFolderState(ctx, projectId, fid, {
        ...(existing || {}),
        meta: existing?.meta || {
          folderId: fid,
          name: f.name,
          parentId: f.parentId || '',
          ...(normalizeSortOrder(f.sortOrder) ? { sortOrder: normalizeSortOrder(f.sortOrder) } : {}),
          deleted: false,
          createdAt: f.createdAt || Date.now(),
          updatedAt: Date.now(),
        },
        pending: crypto.randomUUID(),
        pendingPayload: {
          folderId: fid,
          name: f.name,
          parentId: f.parentId || '',
          ...(normalizeSortOrder(f.sortOrder) ? { sortOrder: normalizeSortOrder(f.sortOrder) } : {}),
          deleted: false,
          createdAt: f.createdAt || Date.now(),
          updatedAt: Date.now(),
        },
      });
    }
  }

  async function uploadResources(projectId, resourceIds, { clearOptOut = true } = {}) {
    const ctx = current();
    if (!ctx) throw problem('Выбери аккаунт Google Drive.');
    ensureMaps(ctx);
    const localProject = await readLocalProject(projectId);
    if (!localProject) throw problem('Проект не найден.');
    const rMap = projectMap(ctx.resMeta, projectId);
    const optSet = projectOptOut(ctx, projectId);
    const targetAssets = (localProject.resources || []).filter(a => resourceIds.includes(a.id));
    if (!targetAssets.length) return { queued: 0 };

    const folderIds = targetAssets.map(a => a.folderId).filter(Boolean);
    if (folderIds.length) await stageLocalFolders(ctx, projectId, folderIds);

    let queued = 0;
    for (const asset of targetAssets) {
      if (!clearOptOut && optSet.has(asset.id)) continue;
      const existing = rMap.get(asset.id);
      const decoded = decodeDataUrl(asset.src);
      const sha = sha256Hex(decoded.bytes);
      const needContent = !existing?.meta || existing.meta.deleted || existing.meta.assetSha !== sha;
      const payload = {
        resId: asset.id,
        name: asset.name,
        folderId: asset.folderId || '',
        ...(normalizeSortOrder(asset.sortOrder) ? { sortOrder: normalizeSortOrder(asset.sortOrder) } : {}),
        assetSha: sha,
        mime: decoded.mime,
        size: decoded.bytes.byteLength,
        width: asset.width || 0,
        height: asset.height || 0,
        deleted: false,
        createdAt: asset.createdAt || Date.now(),
        updatedAt: Date.now(),
      };
      ctx.resErrors.delete(itemKey(projectId, asset.id));
      await saveResState(ctx, projectId, asset.id, {
        ...(existing || {}),
        meta: existing?.meta && !existing.meta.deleted ? existing.meta : payload,
        localSha: sha,
        localSize: decoded.bytes.byteLength,
        pending: crypto.randomUUID(),
        pendingContent: needContent,
        pendingPayload: payload,
        conflict: null,
      }, { clearOptOut });
      queued++;
    }
    update();
    if (connected(ctx)) await drain(ctx);
    return { queued };
  }

  async function uploadProjectResources(projectId, { includeOptOut = false } = {}) {
    const ctx = current();
    if (!ctx) throw problem('Выбери аккаунт Google Drive.');
    ensureMaps(ctx);
    const localProject = await readLocalProject(projectId);
    if (!localProject) return { queued: 0 };
    const optSet = projectOptOut(ctx, projectId);
    const ids = (localProject.resources || [])
      .filter(a => includeOptOut || !optSet.has(a.id))
      .map(a => a.id);
    // Also stage empty folders
    const allFolderIds = (localProject.resourceFolders || []).map(f => f.id);
    if (allFolderIds.length) await stageLocalFolders(ctx, projectId, allFolderIds);
    const res = ids.length ? await uploadResources(projectId, ids, { clearOptOut: includeOptOut }) : { queued: 0 };
    if (allFolderIds.length && connected(ctx)) await drain(ctx);
    return res;
  }

  async function estimateUploadScope(projectId, resourceIds = null) {
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    if (!localProject) return { count: 0, approxBytes: 0, folderCount: 0 };
    const rMap = ctx ? projectMap(ctx.resMeta, projectId) : new Map();
    const optSet = ctx ? projectOptOut(ctx, projectId) : new Set();
    const candidates = (localProject.resources || []).filter(a => {
      if (resourceIds && !resourceIds.includes(a.id)) return false;
      if (!resourceIds && optSet.has(a.id)) return false;
      const st = rMap.get(a.id);
      return !st?.meta || st.meta.deleted || st.pending;
    });
    let approxBytes = 0;
    for (const a of candidates) {
      approxBytes += Math.round((a.src?.length || 0) * 0.75);
    }
    return {
      count: candidates.length,
      approxBytes,
      folderCount: (localProject.resourceFolders || []).length,
    };
  }

  async function renameResource(projectId, resId, newName) {
    const clean = String(newName || '').trim();
    if (!validResourceName(clean)) throw problem('Некорректное название ресурса.');
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    const localIdx = localProject?.resources?.findIndex(a => a.id === resId) ?? -1;
    if (localIdx >= 0) {
      localProject.resources[localIdx] = { ...localProject.resources[localIdx], name: clean };
    }
    const existing = ctx ? projectMap(ctx.resMeta, projectId).get(resId) : null;
    if (ctx && existing?.meta && !existing.meta.deleted) {
      const res = await mutateResState(ctx, projectId, resId, live => {
        if (!live?.meta || live.meta.deleted) return undefined;
        const payload = { ...(live.pendingPayload || live.meta), name: clean, updatedAt: Date.now() };
        return {
          ...live,
          meta: payload,
          pending: crypto.randomUUID(),
          pendingContent: !!live.pendingContent,
          pendingPayload: payload,
          conflict: null,
        };
      }, { localProject: localIdx >= 0 ? localProject : null });
      if (res.changed) {
        ctx.resErrors.delete(itemKey(projectId, resId));
        schedule(ctx);
      }
      update();
      return true;
    }
    if (localIdx >= 0 && localProject) {
      await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(localProject)));
      applyLocalProjectToHost(localProject);
      update();
      return true;
    }
    throw problem('Ресурс не найден.');
  }

  async function moveResources(projectId, resIds, targetFolderId = '') {
    const folderId = targetFolderId || '';
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    let localChanged = false;
    if (ctx && folderId) {
      const localFolder = localProject?.resourceFolders?.find(f => f.id === folderId);
      const cloudFolder = projectMap(ctx.folderMeta, projectId).get(folderId);
      if (!localFolder && (!cloudFolder?.meta || cloudFolder.meta.deleted)) {
        throw problem('Целевая папка не найдена.');
      }
      if (localFolder && (!cloudFolder?.meta || cloudFolder.meta.deleted)) {
        await stageLocalFolders(ctx, projectId, [folderId]);
      }
    }
    for (const resId of resIds) {
      const localIdx = localProject?.resources?.findIndex(a => a.id === resId) ?? -1;
      if (localIdx >= 0) {
        localProject.resources[localIdx] = { ...localProject.resources[localIdx], folderId: folderId || null };
        localChanged = true;
      }
      const existing = ctx ? projectMap(ctx.resMeta, projectId).get(resId) : null;
      if (ctx && existing?.meta && !existing.meta.deleted) {
        const res = await mutateResState(ctx, projectId, resId, live => {
          if (!live?.meta || live.meta.deleted) return undefined;
          const payload = { ...(live.pendingPayload || live.meta), folderId, updatedAt: Date.now() };
          return {
            ...live,
            meta: payload,
            pending: crypto.randomUUID(),
            pendingContent: !!live.pendingContent,
            pendingPayload: payload,
            conflict: null,
          };
        });
        if (res.changed) ctx.resErrors.delete(itemKey(projectId, resId));
      }
    }
    if (localChanged && localProject) {
      await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(localProject)));
      applyLocalProjectToHost(localProject);
    }
    update();
    if (ctx) schedule(ctx);
  }

  async function duplicateResource(projectId, resId) {
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    const localAsset = localProject?.resources?.find(a => a.id === resId);
    const existing = ctx ? projectMap(ctx.resMeta, projectId).get(resId) : null;
    if (!localAsset && (!existing?.meta || existing.meta.deleted)) throw problem('Ресурс не найден.');

    const baseName = localAsset?.name || existing.meta.name;
    const newName = `${baseName} (копия)`.slice(0, 180);
    const newId = crypto.randomUUID();
    const now = Date.now();

    if (localAsset && localProject) {
      const copy = {
        ...cloneValue(localAsset),
        id: newId,
        name: newName,
        createdAt: now,
      };
      localProject.resources ||= [];
      localProject.resources.push(copy);
    }

    if (ctx && existing?.meta && !existing.meta.deleted) {
      // Reuse the exact verified cloud blob without re-uploading binary bytes!
      const payload = {
        ...existing.meta,
        resId: newId,
        name: newName,
        parents: [],
        createdAt: now,
        updatedAt: now,
      };
      await saveResState(ctx, projectId, newId, {
        meta: payload,
        baseMeta: null,
        headIds: [],
        localSha: existing.meta.assetSha,
        localSize: existing.meta.size,
        pending: crypto.randomUUID(),
        pendingContent: false,
        pendingPayload: payload,
        pinned: !!existing.pinned,
        conflict: null,
        updatedAt: now,
      }, { localProject: localAsset ? localProject : null });
      update();
      schedule(ctx);
      return newId;
    }

    if (localAsset && localProject) {
      await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(localProject)));
      applyLocalProjectToHost(localProject);
      update();
      return newId;
    }
    return newId;
  }

  async function createFolder(projectId, { name, parentId = '', syncToCloud = false }) {
    const clean = String(name || '').trim().slice(0, 100);
    if (!validFolderName(clean)) throw problem('Некорректное название папки.');
    const ctx = current();
    const folderId = crypto.randomUUID();
    const now = Date.now();
    const localProject = await readLocalProject(projectId);
    if (localProject) {
      localProject.resourceFolders ||= [];
      localProject.resourceFolders.push({ id: folderId, name: clean, parentId: parentId || null, createdAt: now });
      await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(localProject)));
      applyLocalProjectToHost(localProject);
    }
    if (ctx && (syncToCloud || ctx.autoResources || !localProject)) {
      if (parentId) await stageLocalFolders(ctx, projectId, [parentId]);
      const payload = { folderId, name: clean, parentId: parentId || '', deleted: false, createdAt: now, updatedAt: now };
      await saveFolderState(ctx, projectId, folderId, {
        meta: payload,
        baseMeta: null,
        headIds: [],
        pending: crypto.randomUUID(),
        pendingPayload: payload,
        conflict: null,
        updatedAt: now,
      });
      schedule(ctx);
    }
    update();
    return folderId;
  }

  async function renameFolder(projectId, folderId, newName) {
    const clean = String(newName || '').trim().slice(0, 100);
    if (!validFolderName(clean)) throw problem('Некорректное название папки.');
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    const localFolder = localProject?.resourceFolders?.find(f => f.id === folderId);
    if (localFolder) {
      localFolder.name = clean;
      await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(localProject)));
      applyLocalProjectToHost(localProject);
    }
    const existing = ctx ? projectMap(ctx.folderMeta, projectId).get(folderId) : null;
    if (ctx && existing?.meta && !existing.meta.deleted) {
      const res = await mutateFolderState(ctx, projectId, folderId, live => {
        if (!live?.meta || live.meta.deleted) return undefined;
        const payload = { ...(live.pendingPayload || live.meta), name: clean, updatedAt: Date.now() };
        return {
          ...live,
          meta: payload,
          pending: crypto.randomUUID(),
          pendingPayload: payload,
          conflict: null,
        };
      });
      if (res.changed) {
        ctx.folderErrors.delete(itemKey(projectId, folderId));
        schedule(ctx);
      }
    }
    update();
  }

  async function moveFolder(projectId, folderId, targetParentId = '') {
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    const fMap = ctx ? projectMap(ctx.folderMeta, projectId) : new Map();
    const allFolders = new Map();
    for (const f of localProject?.resourceFolders || []) allFolders.set(f.id, { id: f.id, parentId: f.parentId || '', deleted: false });
    for (const [id, st] of fMap) {
      if (st?.meta && !st.meta.deleted && !allFolders.has(id)) {
        allFolders.set(id, { id, parentId: st.meta.parentId || '', deleted: false });
      }
    }
    if (wouldCreateFolderCycle([...allFolders.values()], folderId, targetParentId || '')) {
      throw problem('Нельзя переместить папку внутрь самой себя или вложенной папки.');
    }
    const localFolder = localProject?.resourceFolders?.find(f => f.id === folderId);
    if (localFolder) {
      localFolder.parentId = targetParentId || null;
      await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(localProject)));
      applyLocalProjectToHost(localProject);
    }
    const existing = fMap.get(folderId);
    if (ctx && existing?.meta && !existing.meta.deleted) {
      if (targetParentId) await stageLocalFolders(ctx, projectId, [targetParentId]);
      const res = await mutateFolderState(ctx, projectId, folderId, live => {
        if (!live?.meta || live.meta.deleted) return undefined;
        const payload = { ...(live.pendingPayload || live.meta), parentId: targetParentId || '', updatedAt: Date.now() };
        return {
          ...live,
          meta: payload,
          pending: crypto.randomUUID(),
          pendingPayload: payload,
          conflict: null,
        };
      });
      if (res.changed) {
        ctx.folderErrors.delete(itemKey(projectId, folderId));
        schedule(ctx);
      }
    }
    update();
  }

  async function deleteFolder(projectId, folderId, { deleteContents = false, expectedIds, expectedFolders } = {}) {
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    const fMap = ctx ? projectMap(ctx.folderMeta, projectId) : new Map();
    const rMap = ctx ? projectMap(ctx.resMeta, projectId) : new Map();

    // Collect all descendant folder IDs across local + cloud
    const allFolders = new Map();
    for (const f of localProject?.resourceFolders || []) allFolders.set(f.id, f.parentId || '');
    for (const [id, st] of fMap) {
      if (st?.meta && !st.meta.deleted) allFolders.set(id, st.meta.parentId || '');
    }
    const descendants = new Set([folderId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, pid] of allFolders) {
        if (descendants.has(pid) && !descendants.has(id)) {
          descendants.add(id);
          changed = true;
        }
      }
    }

    const affectedResIds = new Set();
    for (const a of localProject?.resources || []) {
      if (descendants.has(a.folderId || '')) affectedResIds.add(a.id);
    }
    for (const [id, st] of rMap) {
      if (st?.meta && !st.meta.deleted && descendants.has(st.meta.folderId || '')) affectedResIds.add(id);
    }

    if (ctx !== current() || expectedIds && (expectedIds.length !== affectedResIds.size || expectedIds.some(id=>!affectedResIds.has(id))) ||
        expectedFolders && (expectedFolders.size !== descendants.size || [...expectedFolders].some(id=>!descendants.has(id))))
      throw problem('Состав папки изменился. Проверь содержимое и повтори удаление.');
    const queued = [...descendants].some(id=>fMap.get(id)?.meta && !fMap.get(id).meta.deleted) ||
      [...affectedResIds].some(id=>rMap.get(id)?.meta && !rMap.get(id).meta.deleted);
    if (deleteContents) {
      await deleteCompletely(projectId, [...affectedResIds]);
    } else if (affectedResIds.size) {
      await moveResources(projectId, [...affectedResIds], '');
    }

    if (ctx !== current()) throw problem('Аккаунт изменился. Проверь состав папки.');
    const updatedLocal = await readLocalProject(projectId);
    if (updatedLocal) {
      updatedLocal.resourceFolders = (updatedLocal.resourceFolders || []).filter(f => !descendants.has(f.id));
      await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(updatedLocal)));
      applyLocalProjectToHost(updatedLocal);
    }

    if (ctx) {
      let scheduled = false;
      for (const fid of descendants) {
        const res = await mutateFolderState(ctx, projectId, fid, live => {
          if (live?.meta && !live.meta.deleted) {
            const payload = { ...(live.pendingPayload || live.meta), deleted: true, updatedAt: Date.now() };
            return {
              ...live,
              meta: payload,
              pending: crypto.randomUUID(),
              pendingPayload: payload,
              conflict: null,
            };
          }
          if (live && !live.meta) return null;
          return undefined;
        });
        if (res.changed) {
          ctx.folderErrors.delete(itemKey(projectId, fid));
          scheduled = true;
        }
      }
      if (scheduled) schedule(ctx);
    }
    update();
    return queued;
  }

  async function ensureResourceData(projectId, resId, { signal, pin = false, materializeLocal = false } = {}) {
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    if (ctx !== current()) throw problem('Аккаунт изменился.');
    const localAsset = localProject?.resources?.find(a => a.id === resId);
    const state = ctx ? projectMap(ctx.resMeta, projectId).get(resId) : null;
    if (localAsset?.src) {
      if (pin && ctx && state) {
        await saveResState(ctx, projectId, resId, { ...state, pinned: true });
      }
      return {
        resId,
        name: localAsset.name,
        src: localAsset.src,
        width: localAsset.width || 0,
        height: localAsset.height || 0,
        fromLocal: true,
      };
    }

    if (!ctx || !state?.meta || state.meta.deleted) {
      throw problem('Ресурс не найден.');
    }
    const { assetSha, blobFileId, size, mime, width, height, name } = state.meta;
    const scope = { clientId: ctx.clientId, accountId: ctx.accountId };
    const runFetch = async () => {
      const cached = await readCachedAssetBlob(host.db(), scope, assetSha, signal);
      let loaded = cached;
      if (!loaded) {
        if (!connected(ctx)) throw problem('Нужен интернет для загрузки ресурса из Google Drive.');
        loaded = await ctx.library.titleOperation(
          op => downloadVerifiedAssetBlob(op, host.db(), scope, { sha256: assetSha, fileId: blobFileId, expectedSize: size, mime }),
          signal,
        );
      }
      if (ctx !== current() || projectMap(ctx.resMeta,projectId).get(resId) !== state)
        throw problem('Ресурс или аккаунт изменился. Открой ресурс повторно.');
      ctx.cachedAssetShas.add(assetSha);
      const src = encodeDataUrl(loaded.bytes, loaded.mime || mime);
      if (pin || materializeLocal) {
        let nextLocal = null;
        if (materializeLocal) {
          const localProject = await readLocalProject(projectId);
          if (!localProject || ctx !== current() || projectMap(ctx.resMeta,projectId).get(resId) !== state)
            throw problem('Не удалось подтвердить локальную копию ресурса. Проверь проект.');
          localProject.resources ||= [];
          if (!localProject.resources.some(a => a.id === resId)) {
            localProject.resources.push({
              id: resId,
              name,
              src,
              folderId: state.meta.folderId || null,
              createdAt: state.meta.createdAt || Date.now(),
              width: width || loaded.width || 0,
              height: height || loaded.height || 0,
            });
            nextLocal = localProject;
          }
        }
        await saveResState(ctx, projectId, resId, {
          ...state,
          pinned: !!(pin || state.pinned),
          lastAccessedAt: Date.now(),
        }, { localProject: nextLocal });
      }
      return {
        resId,
        name,
        src,
        bytes: loaded.bytes,
        mime: loaded.mime || mime,
        width: width || loaded.width || 0,
        height: height || loaded.height || 0,
        fromLocal: false,
      };
    };

    const lockKey = 'karto-drive:' + JSON.stringify(['asset-blob', ctx.clientId, ctx.accountId, assetSha]);
    const result = locks
      ? await locks.request(lockKey, { mode: 'shared', signal }, runFetch)
      : await runFetch();
    update();
    return result;
  }

  async function loadThumbnailUrl(projectId, resId, signal) {
    const ctx = current();
    const state = ctx ? projectMap(ctx.resMeta, projectId).get(resId) : null;
    if (!ctx || !state?.meta || state.meta.deleted) return null;
    const scope = { clientId: ctx.clientId, accountId: ctx.accountId };
    if (state.meta.thumbId) {
      const cached = await readCachedAssetThumbnail(host.db(), scope, {
        thumbId: state.meta.thumbId,
        assetSha: state.meta.assetSha,
        thumbSha: state.meta.thumbSha,
      }, signal);
      if (cached) return encodeDataUrl(cached.bytes, cached.mime);
    }
    if (state.meta.assetSha) {
      const cachedBlob = await readCachedAssetBlob(host.db(), scope, state.meta.assetSha, signal).catch(() => null);
      if (cachedBlob?.bytes) return encodeDataUrl(cachedBlob.bytes, cachedBlob.mime);
    }
    if (!state.meta.thumbId || !connected(ctx)) return null;
    const loaded = await ctx.library.titleOperation(
      op => loadAssetThumbnail(op, host.db(), scope, {
        thumbId: state.meta.thumbId,
        assetSha: state.meta.assetSha,
        thumbSha: state.meta.thumbSha,
      }),
      signal,
    );
    return loaded ? encodeDataUrl(loaded.bytes, loaded.mime) : null;
  }

  async function pinResources(projectId, resIds) {
    for (const id of resIds) {
      await ensureResourceData(projectId, id, { pin: true });
    }
    update();
  }

  async function unpinResources(projectId, resIds) {
    const ctx = current();
    if (!ctx) return;
    const rMap = projectMap(ctx.resMeta, projectId);
    for (const id of resIds) {
      const st = rMap.get(id);
      if (st?.pinned) await saveResState(ctx, projectId, id, { ...st, pinned: false });
    }
    update();
  }

  async function removeFromDevice(projectId, resIds) {
    const ctx = current();
    if (!ctx || !connected(ctx)) throw problem('Подключи Google Drive, чтобы проверить облачную копию перед удалением с устройства.');
    const rMap = projectMap(ctx.resMeta, projectId);
    const localProject = await readLocalProject(projectId);
    if (!localProject) return 0;
    let removed = 0;
    for (const resId of resIds) {
      const st = rMap.get(resId);
      if (!st?.meta || st.meta.deleted || st.pending || st.conflict) {
        throw problem('Сначала заверши синхронизацию ресурса перед удалением с устройства.');
      }
      // Verify blob metadata exists on Drive without downloading full binary
      const verified = await ctx.library.titleOperation(op => verifyAssetBlobOnDrive(op, host.db(), { clientId: ctx.clientId, accountId: ctx.accountId }, {
        sha256: st.meta.assetSha,
        fileId: st.meta.blobFileId,
        expectedSize: st.meta.size,
      }));
      if (!verified) {
        throw problem('Облачная копия ресурса не подтверждена в Google Drive.');
      }
      if (ctx !== current() || rMap.get(resId) !== st)
        throw problem('Аккаунт или ресурс изменился. Повтори проверку.');
      const before = localProject.resources?.length || 0;
      localProject.resources = (localProject.resources || []).filter(a => a.id !== resId);
      if (localProject.resources.length < before) removed++;
      if (st.pinned) await saveResState(ctx, projectId, resId, { ...st, pinned: false });
    }
    if (removed) {
      let updated;
      await runStoreTransaction(host.db(),[projectsStore],'readwrite',access => {
        const projects = access(projectsStore);
        const req = projects.get(projectId);
        req.onsuccess = () => {
          updated = req.result;
          if (!updated || ctx !== current() || resIds.some(id => {
            const asset = updated.resources?.find(r => r.id === id);
            const state = rMap.get(id);
            return !asset || !state?.meta || state.pending || state.conflict ||
              sha256Hex(decodeDataUrl(asset.src).bytes) !== state.meta.assetSha;
          })) return projects.transaction.abort();
          updated.resources = updated.resources.filter(a => !resIds.includes(a.id));
          projects.put(updated);
        };
      });
      applyLocalProjectToHost(updated);
    }
    update();
    return removed;
  }

  async function removeFromCloud(projectId, resIds) {
    const ctx = current();
    if (!ctx) throw problem('Выбери аккаунт Google Drive.');
    const rMap = projectMap(ctx.resMeta, projectId);
    let scheduled = false;
    for (const resId of resIds) {
      const st = rMap.get(resId);
      const expectedSha = st?.meta?.assetSha || '';
      const localProject = await readLocalProject(projectId);
      const hasLocal = !!localProject?.resources?.some(a => a.id === resId && a.src);
      if (ctx !== current()) throw problem('Аккаунт изменился.');
      if (!hasLocal && st?.meta && !st.meta.deleted) {
        if (!localProject) await host.ensureLocalProject?.(projectId);
        if (ctx !== current()) throw problem('Аккаунт изменился.');
        await ensureResourceData(projectId, resId, { materializeLocal: true });
        if (ctx !== current() || rMap.get(resId)?.meta?.assetSha !== st.meta.assetSha)
          throw problem('Ресурс изменился. Проверь локальную копию.');
      }
      const res = await mutateResState(ctx, projectId, resId, (live, failTx) => {
        if (live?.meta && !live.meta.deleted) {
          if (expectedSha && live.meta.assetSha && live.meta.assetSha !== expectedSha) {
            failTx(problem('Ресурс изменился. Проверь локальную копию.'));
            return undefined;
          }
          const payload = { ...(live.pendingPayload || live.meta), deleted: true, updatedAt: Date.now() };
          return {
            ...live,
            meta: payload,
            pinned: false,
            pending: crypto.randomUUID(),
            pendingContent: false,
            pendingPayload: payload,
            conflict: null,
          };
        }
        if (live && !live.meta) return null;
        return undefined;
      }, { addOptOut: true });
      if (res.changed) {
        ctx.resErrors.delete(itemKey(projectId, resId));
        scheduled = true;
      }
    }
    if (scheduled) schedule(ctx);
    update();
  }

  async function deleteCompletely(projectId, resIds) {
    const ctx = current();
    if (ctx?.foreign.has(projectId)) throw problem('Проект связан с другим аккаунтом.');
    const ids = new Set(resIds);
    const changes = new Map();
    let local;
    // Delete library entries and persist their cloud intents together.
    // Shared asset blobs and embedded document data are never touched here.
    await runStoreTransaction(host.db(),[projectsStore,docsStore],'readwrite',access=>{
      const projects = access(projectsStore), docs = access(docsStore);
      const project = projects.get(projectId);
      project.onsuccess = () => {
        if (ctx !== current()) return projects.transaction.abort();
        local = project.result;
        if (!local) return;
        local.resources = (local.resources || []).filter(a=>!ids.has(a.id));
        projects.put(local);
      };
      if (!ctx) return;
      for (const id of ids) {
        const key = [ctx.clientId,ctx.accountId,projectId,['res-state',id],''];
        const req = docs.get(key);
        req.onsuccess = () => {
          const st = req.result?.value;
          if (!st?.meta || st.meta.deleted) return;
          const payload = {...(st.pendingPayload || st.meta),deleted:true,updatedAt:Date.now()};
          const value = {...st,meta:payload,pinned:false,pending:crypto.randomUUID(),
            pendingContent:false,pendingPayload:payload,conflict:null};
          docs.put({...req.result,value});
          changes.set(id,value);
        };
      }
    });
    if (local) applyLocalProjectToHost(local);
    for (const [id,value] of changes) {
      projectMap(ctx.resMeta,projectId).set(id,value);
      ctx.resErrors.delete(itemKey(projectId,id));
    }
    if (changes.size) schedule(ctx);
    update();
    return !!changes.size;
  }

  async function resolveResourceConflict(projectId, resId, resolution) {
    const ctx = current();
    if (!ctx) return;
    const st = projectMap(ctx.resMeta, projectId).get(resId);
    if (!st?.conflict) return;
    const versions = st.conflict.versions || [];
    if (resolution === 'keep-both') {
      const localV = versions[0];
      const cloudV = versions.find(v => v.id !== 'local') || versions[1] || st.meta;
      // Keep cloud on original resId, clone local as a separate resource ID
      const newId = crypto.randomUUID();
      const localProject = await readLocalProject(projectId);
      const localAsset = localProject?.resources?.find(a => a.id === resId);
      if (localAsset && localProject) {
        localProject.resources.push({
          ...cloneValue(localAsset),
          id: newId,
          name: `${localV.name || localAsset.name} (копия)`.slice(0, 180),
          createdAt: Date.now(),
        });
        await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(localProject)));
        applyLocalProjectToHost(localProject);
      }
      // Update original to cloud version
      await saveResState(ctx, projectId, resId, {
        ...st,
        meta: cloudV,
        baseMeta: cloudV,
        pending: st.headIds?.length > 1 ? crypto.randomUUID() : '',
        pendingPayload: cloudV,
        pendingContent: false,
        conflict: null,
      });
      await uploadResources(projectId, [newId]);
      return;
    }

    const chosen = typeof resolution === 'object'
      ? { ...st.meta, ...resolution, updatedAt: Date.now() }
      : resolution === 'keep-local'
        ? { ...(versions[0] || st.meta), deleted: false, updatedAt: Date.now() }
        : resolution === 'delete'
          ? { ...st.meta, deleted: true, updatedAt: Date.now() }
          : { ...(versions.find(v => v.id !== 'local') || versions[0] || st.meta), deleted: false, updatedAt: Date.now() };

    await saveResState(ctx, projectId, resId, {
      ...st,
      meta: chosen,
      pending: crypto.randomUUID(),
      pendingPayload: chosen,
      pendingContent: resolution === 'keep-local' && !!st.pendingContent,
      conflict: null,
    });
    update();
    if (connected(ctx)) await drain(ctx);
  }

  async function resolveFolderConflict(projectId, folderId, resolution) {
    const ctx = current();
    if (!ctx) return;
    const st = projectMap(ctx.folderMeta, projectId).get(folderId);
    if (!st?.conflict) return;
    const versions = st.conflict.versions || [];
    const chosen = typeof resolution === 'object'
      ? { ...st.meta, ...resolution, updatedAt: Date.now() }
      : resolution === 'keep-local'
        ? { ...(versions[0] || st.meta), deleted: false, updatedAt: Date.now() }
        : resolution === 'delete'
          ? { ...st.meta, deleted: true, updatedAt: Date.now() }
          : { ...(versions.find(v => v.id !== 'local') || versions[0] || st.meta), deleted: false, updatedAt: Date.now() };

    await saveFolderState(ctx, projectId, folderId, {
      ...st,
      meta: chosen,
      pending: crypto.randomUUID(),
      pendingPayload: chosen,
      conflict: null,
    });
    update();
    if (connected(ctx)) await drain(ctx);
  }

  async function reorderResources(projectId, updates) {
    if (!updates?.length) return;
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    let localChanged = false;
    const now = Date.now();
    for (const { id: resId, sortOrder } of updates) {
      const cleanOrder = normalizeSortOrder(sortOrder);
      const localIdx = localProject?.resources?.findIndex(a => a.id === resId) ?? -1;
      if (localIdx >= 0) {
        const nextItem = { ...localProject.resources[localIdx] };
        if (cleanOrder) nextItem.sortOrder = cleanOrder;
        else delete nextItem.sortOrder;
        localProject.resources[localIdx] = nextItem;
        localChanged = true;
      }
      const existing = ctx ? projectMap(ctx.resMeta, projectId).get(resId) : null;
      if (ctx && existing?.meta && !existing.meta.deleted) {
        const res = await mutateResState(ctx, projectId, resId, live => {
          if (!live?.meta || live.meta.deleted) return undefined;
          const basePayload = live.pendingPayload || live.meta;
          const payload = { ...basePayload, sortOrder: cleanOrder, updatedAt: now };
          return {
            ...live,
            meta: { ...live.meta, sortOrder: cleanOrder, updatedAt: now },
            pending: crypto.randomUUID(),
            pendingContent: !!live.pendingContent,
            pendingPayload: payload,
            conflict: live.conflict || null,
          };
        });
        if (res.changed) ctx.resErrors.delete(itemKey(projectId, resId));
      }
    }
    if (localChanged && localProject) {
      await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(localProject)));
      applyLocalProjectToHost(localProject);
    }
    update();
    if (ctx) schedule(ctx);
  }

  async function reorderFolders(projectId, updates) {
    if (!updates?.length) return;
    const ctx = current();
    const localProject = await readLocalProject(projectId);
    let localChanged = false;
    const now = Date.now();
    for (const { id: folderId, sortOrder } of updates) {
      const cleanOrder = normalizeSortOrder(sortOrder);
      const localFolder = localProject?.resourceFolders?.find(f => f.id === folderId);
      if (localFolder) {
        if (cleanOrder) localFolder.sortOrder = cleanOrder;
        else delete localFolder.sortOrder;
        localChanged = true;
      }
      const existing = ctx ? projectMap(ctx.folderMeta, projectId).get(folderId) : null;
      if (ctx && existing?.meta && !existing.meta.deleted) {
        const res = await mutateFolderState(ctx, projectId, folderId, live => {
          if (!live?.meta || live.meta.deleted) return undefined;
          const basePayload = live.pendingPayload || live.meta;
          const payload = { ...basePayload, sortOrder: cleanOrder, updatedAt: now };
          return {
            ...live,
            meta: { ...live.meta, sortOrder: cleanOrder, updatedAt: now },
            pending: crypto.randomUUID(),
            pendingPayload: payload,
            conflict: live.conflict || null,
          };
        });
        if (res.changed) ctx.folderErrors.delete(itemKey(projectId, folderId));
      }
    }
    if (localChanged && localProject) {
      await runStoreRequest(host.db(), projectsStore, 'readwrite', s => s.put(cloneValue(localProject)));
      applyLocalProjectToHost(localProject);
    }
    update();
    if (ctx) schedule(ctx);
  }

  const reorderResource = (projectId, resId, sortOrder) => reorderResources(projectId, [{ id: resId, sortOrder }]);
  const reorderFolder = (projectId, folderId, sortOrder) => reorderFolders(projectId, [{ id: folderId, sortOrder }]);

  // Cover the interval before the first durable resource/folder intent.
  const active = new Map();
  const tracked = operation => async (id,...args) => {
    if (localRemovals.has(id)) throw problem('Проект удаляется.');
    active.set(id,(active.get(id) || 0) + 1);
    try { return await operation(id,...args); }
    finally {
      if (active.get(id) === 1) active.delete(id);
      else active.set(id,active.get(id) - 1);
    }
  };

  return {
    load,
    pull,
    schedule,
    drain,
    active: id => active.has(id),
    hasPending,
    hasSending,
    waitIdle,
    uploadResources: tracked(uploadResources),
    uploadProjectResources: tracked(uploadProjectResources),
    estimateUploadScope,
    renameResource: tracked(renameResource),
    moveResources: tracked(moveResources),
    reorderResource: tracked(reorderResource),
    reorderResources: tracked(reorderResources),
    reorderFolder: tracked(reorderFolder),
    reorderFolders: tracked(reorderFolders),
    duplicateResource: tracked(duplicateResource),
    createFolder: tracked(createFolder),
    renameFolder: tracked(renameFolder),
    moveFolder: tracked(moveFolder),
    deleteFolder: tracked(deleteFolder),
    ensureResourceData: tracked(ensureResourceData),
    loadThumbnailUrl,
    pinResources: tracked(pinResources),
    unpinResources: tracked(unpinResources),
    removeFromDevice: tracked(removeFromDevice),
    removeFromCloud: tracked(removeFromCloud),
    deleteCompletely: tracked(deleteCompletely),
    resolveResourceConflict: tracked(resolveResourceConflict),
    resolveFolderConflict: tracked(resolveFolderConflict),
  };
}
