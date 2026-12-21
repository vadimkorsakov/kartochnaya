import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { CLOUD_APP } from './documents.mjs';
import { epochFor, resolveHeads, revisionKey, validateCatalogRevisionFile } from './catalog.mjs';
import { FOLDER_MIME, changes, startPageToken, validId } from './transport.mjs';
import { keyFor } from './unified-model.mjs';

const projectsStore = 'cloud_projects';
const catalogStore = 'cloud_catalog';
const docsStore = 'cloud_docs';
const range = prefix => IDBKeyRange.bound(prefix, [...prefix, []], false, true);
const syncKey = prefix => [...prefix, ['sync'], ['changes'], ''];
const syncRecord = (prefix, value) => ({
  clientId: prefix[0],
  accountId: prefix[1],
  projectId: ['sync'],
  docId: ['changes'],
  revisionId: '',
  value,
});

function serializeStops(stopsMap, projectStopsMap) {
  const stops = {};
  for (const [projId, docsMap] of stopsMap) {
    const entries = {};
    for (const [docId, ids] of docsMap) {
      if (ids.size) entries[docId] = [...ids].sort();
    }
    if (Object.keys(entries).length) stops[projId] = entries;
  }
  const projectStops = {};
  for (const [projId, ids] of projectStopsMap) {
    if (ids.size) projectStops[projId] = [...ids].sort();
  }
  return { stops, projectStops };
}

function deserializeStops(checkpoint) {
  const stopsMap = new Map();
  for (const [projId, docsObj] of Object.entries(checkpoint?.stops || {})) {
    const docsMap = new Map();
    for (const [docId, ids] of Object.entries(docsObj || {})) {
      if (Array.isArray(ids) && ids.length) docsMap.set(docId, new Set(ids));
    }
    if (docsMap.size) stopsMap.set(projId, docsMap);
  }
  const projectStopsMap = new Map();
  for (const [projId, ids] of Object.entries(checkpoint?.projectStops || {})) {
    if (Array.isArray(ids) && ids.length) projectStopsMap.set(projId, new Set(ids));
  }
  return { stopsMap, projectStopsMap };
}

export async function readSyncCheckpoint(db, prefix, signal) {
  const rec = await runStoreRequest(db, docsStore, 'readonly', s => s.get(syncKey(prefix)), signal);
  return rec?.value || null;
}

export async function writeSyncCheckpoint(db, prefix, value, signal) {
  if (!value) {
    await runStoreRequest(db, docsStore, 'readwrite', s => s.delete(syncKey(prefix)), signal);
    return null;
  }
  await runStoreRequest(db, docsStore, 'readwrite', s => s.put(syncRecord(prefix, value)), signal);
  return value;
}

export async function bootstrapChanges({ db, prefix, remote, check, signal, library }) {
  check();
  signal?.throwIfAborted();
  // Capture the Drive change token BEFORE scanning projects/documents so any
  // mutation occurring during initial enumeration is re-delivered on next sync.
  const startToken = await remote(op => startPageToken(op), signal);
  check();
  signal?.throwIfAborted();

  const projectsList = await library.listProjects(signal);
  const stopsMap = new Map();
  const projectStopsMap = new Map();
  const changedProjects = new Set();
  const changedDocs = new Set();
  const stoppingProjects = new Set();
  let invalidProjects = 0;

  for (const project of projectsList) {
    check();
    signal?.throwIfAborted();
    if (project.missingRemote && !project.retired) {
      changedProjects.add(project.projectId);
      continue;
    }
    const { rows, invalid, stops, projectStops } = await library.listDocuments(project.projectId, signal);
    if (invalid) invalidProjects++;
    changedProjects.add(project.projectId);
    for (const r of rows) changedDocs.add(keyFor(project.projectId, r.docId));
    if (stops?.size) stopsMap.set(project.projectId, stops);
    if (projectStops?.size) {
      projectStopsMap.set(project.projectId, projectStops);
      if (!project.retired) stoppingProjects.add(project.projectId);
    }
  }

  check();
  signal?.throwIfAborted();
  const now = Date.now();
  const { stops, projectStops } = serializeStops(stopsMap, projectStopsMap);
  const checkpoint = {
    changeToken: startToken,
    stops,
    projectStops,
    initializedAt: now,
    lastSyncAt: now,
  };
  await writeSyncCheckpoint(db, prefix, checkpoint, signal);
  return {
    mode: 'full',
    changedProjects,
    changedDocs,
    changedResourceProjects: new Set(changedProjects),
    changedFolderProjects: new Set(changedProjects),
    changedFonts: true,
    changedBlobs: true,
    reconcileAssetBlobs: true,
    reconcileFontBlobs: true,
    blobReconcileEpoch: 1,
    needResourceRoots: false,
    stoppingProjects,
    changeCount: changedDocs.size,
    hasChanges: true,
    invalidProjects,
    lastSyncAt: now,
  };
}

export async function clearBlobReconcileIntent(db, prefix, { assets = false, fonts = false, expectedEpoch } = {}, signal) {
  if (!assets && !fonts) return false;
  let cleared = false;
  await runStoreTransaction(db, [docsStore], 'readwrite', access => {
    signal?.throwIfAborted();
    const table = access(docsStore);
    const req = table.get(syncKey(prefix));
    req.onsuccess = () => {
      const latest = req.result?.value;
      if (!latest) return;
      if (expectedEpoch !== undefined && Number(latest.blobReconcileEpoch || 0) !== Number(expectedEpoch)) return;
      const next = { ...latest };
      if (assets) next.reconcileAssetBlobs = false;
      if (fonts) next.reconcileFontBlobs = false;
      if (!next.reconcileAssetBlobs && !next.reconcileFontBlobs) next.needResourceRoots = false;
      table.put(syncRecord(prefix, next));
      cleared = true;
    };
  });
  return cleared;
}

export async function markBlobReconcileIntent(db, prefix, { assets = false, fonts = false, needResourceRoots = false } = {}, signal) {
  if (!assets && !fonts && !needResourceRoots) return false;
  await runStoreTransaction(db, [docsStore], 'readwrite', access => {
    signal?.throwIfAborted();
    const table = access(docsStore);
    const req = table.get(syncKey(prefix));
    req.onsuccess = () => {
      const latest = req.result?.value;
      if (!latest) return;
      table.put(syncRecord(prefix, {
        ...latest,
        reconcileAssetBlobs: Boolean(latest.reconcileAssetBlobs || assets),
        reconcileFontBlobs: Boolean(latest.reconcileFontBlobs || fonts),
        needResourceRoots: Boolean(latest.needResourceRoots || needResourceRoots),
        blobReconcileEpoch: Number(latest.blobReconcileEpoch || 0) + 1,
      }));
    };
  });
  return true;
}

function classifyPage(pageChanges, stopsMap, projectStopsMap, changedTitles, changedRevMeta, resourceEvents) {
  const folderEvents = [];
  const docGroups = new Map();
  const stopEvents = [];
  const unknownRemovedIds = new Set();

  const addDocEvent = (projId, docId, event) => {
    const k = keyFor(projId, docId);
    if (!docGroups.has(k)) docGroups.set(k, { projectId: projId, docId, events: [] });
    docGroups.get(k).events.push(event);
  };

  for (const change of pageChanges) {
    if (!change || !validId(change.fileId)) continue;
    const fileId = change.fileId;
    const file = change.file || null;
    const removed = !!change.removed || !!file?.trashed;
    const p = file?.appProperties;

    if (p?.app === CLOUD_APP) {
      const kind = p.kind;
      const projId = p.projId;
      if (kind === 'doc-meta' && validId(projId)) {
        changedTitles.add(projId);
        continue;
      }
      if (kind === 'rev-meta' && validId(projId)) {
        changedRevMeta.add(projId);
        continue;
      }
      if (kind === 'res-meta' && validId(projId)) {
        resourceEvents.resourceProjects.add(projId);
        continue;
      }
      if (kind === 'folder-meta' && validId(projId)) {
        resourceEvents.folderProjects.add(projId);
        continue;
      }
      if (kind === 'font-meta') {
        resourceEvents.fontsChanged = true;
        continue;
      }
      if (kind === 'asset-blob') {
        resourceEvents.blobsChanged = true;
        resourceEvents.assetBlobsChanged = true;
        continue;
      }
      if (kind === 'font-blob') {
        resourceEvents.blobsChanged = true;
        resourceEvents.fontBlobsChanged = true;
        continue;
      }
      if (file?.mimeType === FOLDER_MIME && ['assets-root', 'asset-thumbs-dir', 'fonts-root'].includes(kind)) {
        resourceEvents.needResourceRoots = true;
        continue;
      }
      if (kind === 'project-meta' && validId(projId)) {
        folderEvents.push({fileId,removed,kind,projId});
        continue;
      }
      if (file?.mimeType === FOLDER_MIME && ['project-root', 'cards-dir', 'templates-dir', 'thumbs-dir', 'retired-project'].includes(kind)) {
        folderEvents.push({ fileId, removed, file, kind, projId });
        continue;
      }
      if (kind === 'project-stop' && projId) {
        stopEvents.push({ fileId, removed, kind, projId });
        continue;
      }
      if (kind === 'doc-stop' && projId && p.docId) {
        stopEvents.push({ fileId, removed, kind, projId, docId: p.docId });
        continue;
      }
      if (kind === 'doc-rev' && projId && p.docId) {
        addDocEvent(projId, p.docId, { fileId, removed, file });
        continue;
      }
      if (kind === 'doc-thumb' || kind === 'asset-thumb') {
        // Thumbnails are loaded lazily on visible tiles, never eagerly during catalog sync.
        continue;
      }
    }

    if (removed) {
      let matchedStop = false;
      for (const [projId, ids] of projectStopsMap) {
        if (ids.has(fileId)) {
          stopEvents.push({ fileId, removed: true, kind: 'project-stop', projId });
          matchedStop = true;
        }
      }
      for (const [projId, docsMap] of stopsMap) {
        for (const [docId, ids] of docsMap) {
          if (ids.has(fileId)) {
            stopEvents.push({ fileId, removed: true, kind: 'doc-stop', projId, docId });
            matchedStop = true;
          }
        }
      }
      if (!matchedStop) unknownRemovedIds.add(fileId);
    }
  }

  return { folderEvents, docGroups, stopEvents, unknownRemovedIds };
}

export async function syncChanges({ db, prefix, remote, check, signal, library }) {
  check();
  signal?.throwIfAborted();
  const initial = await readSyncCheckpoint(db, prefix, signal);
  if (!initial?.changeToken) {
    return bootstrapChanges({ db, prefix, remote, check, signal, library });
  }

  const [clientId, accountId] = prefix;
  const scope = { clientId, accountId };
  const { stopsMap, projectStopsMap } = deserializeStops(initial);
  const changedProjects = new Set();
  const changedDocs = new Set();
  // Persist follow-up work with each page. A failed list or a reload must
  // not turn a committed cursor into an acknowledgement of that work.
  const reconcileProjects = new Set(initial.reconcileProjects || []);
  const changedTitles = new Set(), changedRevMeta = new Set(), removedFiles = new Set();
  const resourceEvents = {
    resourceProjects: new Set(),
    folderProjects: new Set(),
    fontsChanged: false,
    blobsChanged: false,
    assetBlobsChanged: false,
    fontBlobsChanged: false,
    needResourceRoots: !!initial.needResourceRoots,
  };
  let reconcileAssetBlobs = !!initial.reconcileAssetBlobs;
  let reconcileFontBlobs = !!initial.reconcileFontBlobs;
  let blobReconcileEpoch = Number(initial.blobReconcileEpoch || 0);
  let needFolders = !!initial.needFolders;
  let pageId;
  let changeCount = 0;
  let invalidProjects = 0;
  let lastSyncAt = initial.lastSyncAt || Date.now();

  try {
    await remote(op => changes(op, initial.changeToken, async (pageChanges, meta) => {
      check();
      signal?.throwIfAborted();
      const nextToken = meta?.nextPageToken || meta?.newStartPageToken;
      if (!nextToken) throw Error('Нет следующего токена Drive');

      const { folderEvents, docGroups, stopEvents, unknownRemovedIds } = classifyPage(
        pageChanges, stopsMap, projectStopsMap, changedTitles, changedRevMeta, resourceEvents,
      );
      const prevAssetChanged = resourceEvents.assetBlobsChanged;
      const prevFontChanged = resourceEvents.fontBlobsChanged;
      const prevRootsChanged = resourceEvents.needResourceRoots;
      for (const id of unknownRemovedIds) removedFiles.add(id);
      const now = Date.now();
      lastSyncAt = now;

      await runStoreTransaction(db, [projectsStore, catalogStore, docsStore], 'readwrite', access => {
        const projTable = access(projectsStore);
        const catTable = access(catalogStore);
        const docTable = access(docsStore);
        const abortIfCancelled = () => {
          if (signal?.aborted) {
            try { catTable.transaction.abort(); } catch {}
            return true;
          }
          return false;
        };

        const applyCatalogDocUpdate = (projId, docId, existingRows, events, removedSourceIds) => {
          const byRev = new Map(existingRows.map(r => [r.revisionId, { ...r }]));
          const retiredProject = (projectStopsMap.get(projId)?.size || 0) > 0;
          const docStops = stopsMap.get(projId)?.get(docId);
          const expectedEpoch = docStops?.size ? epochFor(docStops) : '';
          let touched = false;

          for (const id of removedSourceIds || []) {
            for (const row of byRev.values()) {
              if (row.sourceFileId === id && !row.missingRemote) {
                row.missingRemote = true;
                row.deleted = row.deleted || retiredProject || row.epoch !== expectedEpoch;
                touched = true;
              }
            }
          }

          for (const ev of events || []) {
            if (ev.removed) {
              for (const row of byRev.values()) {
                if (row.sourceFileId === ev.fileId) {
                  if (!row.missingRemote) touched = true;
                  row.missingRemote = true;
                  row.deleted = row.deleted || retiredProject || row.epoch !== expectedEpoch;
                }
              }
              continue;
            }
            const parsed = validateCatalogRevisionFile(ev.file, projId);
            if (!parsed) {
              invalidProjects++;
              continue;
            }
            const deleted = parsed.deleted || retiredProject || parsed.epoch !== expectedEpoch;
            const prior = byRev.get(parsed.revisionId);
            if (prior) {
              if (prior.sourceFileId !== parsed.sourceFileId || prior.sourceSha256 !== parsed.sourceSha256) {
                if (!prior.duplicate) touched = true;
                prior.duplicate = true;
                prior.scannedAt = now;
              } else {
                const nextRow = {
                  ...prior,
                  ...parsed,
                  ...scope,
                  deleted,
                  missingRemote: false,
                  scannedAt: now,
                  ...(prior.lastAccessedAt && { lastAccessedAt: prior.lastAccessedAt }),
                };
                byRev.set(parsed.revisionId, nextRow);
                touched = true;
              }
            } else {
              byRev.set(parsed.revisionId, { ...parsed, ...scope, deleted, scannedAt: now });
              touched = true;
            }
          }

          if (!touched) return;
          const mergedRows = [...byRev.values()];
          resolveHeads(mergedRows);
          for (const row of mergedRows) {
            catTable.put({ ...row, ...scope, scannedAt: row.scannedAt || now });
          }
          changedProjects.add(projId);
          changedDocs.add(keyFor(projId, docId));
          changeCount++;
        };

        const projectsReq = projTable.getAll(range(prefix));
        projectsReq.onsuccess = () => {
          if (abortIfCancelled()) return;
          const projectsById = new Map((projectsReq.result || []).filter(p => p.projectId).map(p => [p.projectId, { ...p }]));
          const pendingDocGroups = new Map(docGroups);
          const touchedStopProjects = new Set();
          const touchedStopDocs = new Set();

          for (const ev of folderEvents) {
            if (ev.removed || ev.kind === 'project-meta') {
              needFolders = true;
              if (ev.projId) changedProjects.add(ev.projId);
              continue;
            }
            if (!ev.projId) continue;
            const existing = projectsById.get(ev.projId);
            if (ev.kind === 'project-root') {
              const nextProj = existing
                ? { ...existing, name: existing.metaId ? existing.name : String(ev.file.name || ev.projId), folderId: ev.fileId, missingRemote: false, retired: false }
                : { ...scope, projectId: ev.projId, name: String(ev.file.name || ev.projId), folderId: ev.fileId, dirs: {} };
              if (!['cards-dir', 'templates-dir', 'thumbs-dir'].every(k => nextProj.dirs?.[k])) needFolders = true;
              projectsById.set(ev.projId, nextProj);
              projTable.put({ ...nextProj, ...scope });
              changedProjects.add(ev.projId);
              changeCount++;
            } else if (['cards-dir', 'templates-dir', 'thumbs-dir'].includes(ev.kind)) {
              if (existing && (!existing.folderId || ev.file.parents?.includes(existing.folderId))) {
                existing.dirs = { ...(existing.dirs || {}), [ev.kind]: ev.fileId };
                projTable.put({ ...existing, ...scope });
                changedProjects.add(ev.projId);
              } else {
                needFolders = true;
              }
            } else if (ev.kind === 'retired-project') {
              if (!projectStopsMap.has(ev.projId)) projectStopsMap.set(ev.projId, new Set());
              projectStopsMap.get(ev.projId).add(ev.fileId);
              if (existing) {
                const retiredProj = { ...existing, missingRemote: true, retired: true };
                projectsById.set(ev.projId, retiredProj);
                projTable.put({ ...retiredProj, ...scope });
              }
              touchedStopProjects.add(ev.projId);
              changedProjects.add(ev.projId);
              changeCount++;
            }
          }

          for (const ev of stopEvents) {
            if (ev.removed) {
              reconcileProjects.add(ev.projId);
              if (ev.kind === 'project-stop') projectStopsMap.get(ev.projId)?.delete(ev.fileId);
              else if (ev.docId) stopsMap.get(ev.projId)?.get(ev.docId)?.delete(ev.fileId);
              changedProjects.add(ev.projId);
              continue;
            }
            if (ev.kind === 'project-stop') {
              if (!projectStopsMap.has(ev.projId)) projectStopsMap.set(ev.projId, new Set());
              projectStopsMap.get(ev.projId).add(ev.fileId);
              touchedStopProjects.add(ev.projId);
              changedProjects.add(ev.projId);
              changeCount++;
            } else if (ev.kind === 'doc-stop') {
              if (!stopsMap.has(ev.projId)) stopsMap.set(ev.projId, new Map());
              const docsMap = stopsMap.get(ev.projId);
              if (!docsMap.has(ev.docId)) docsMap.set(ev.docId, new Set());
              docsMap.get(ev.docId).add(ev.fileId);
              touchedStopDocs.add(keyFor(ev.projId, ev.docId));
              changedProjects.add(ev.projId);
              changeCount++;
            }
          }

          for (const ev of docGroups.values()) {
            if (!projectsById.has(ev.projectId) && !reconcileProjects.has(ev.projectId)) needFolders = true;
          }

          if (unknownRemovedIds.size) {
            for (const p of projectsById.values()) {
              if (unknownRemovedIds.has(p.metaId) || unknownRemovedIds.has(p.folderId) || Object.values(p.dirs || {}).some(id => unknownRemovedIds.has(id))) {
                needFolders = true;
                changedProjects.add(p.projectId);
              }
            }
          }

          const processDocQueues = () => {
            if (abortIfCancelled()) return;
            for (const key of touchedStopDocs) {
              if (!pendingDocGroups.has(key)) {
                const [projId, docId] = JSON.parse(key);
                pendingDocGroups.set(key, { projectId: projId, docId, events: [], stopOnly: true });
              }
            }
            for (const [key, group] of pendingDocGroups) {
              const req = catTable.getAll(range([...prefix, group.projectId, group.docId]));
              req.onsuccess = () => {
                if (abortIfCancelled()) return;
                const existingRows = req.result || [];
                const docStops = stopsMap.get(group.projectId)?.get(group.docId);
                const expectedEpoch = docStops?.size ? epochFor(docStops) : '';
                const retired = (projectStopsMap.get(group.projectId)?.size || 0) > 0;
                if (group.stopOnly) {
                  let changed = false;
                  const rows = existingRows.map(r => {
                    const shouldDelete = r.deleted || retired || r.epoch !== expectedEpoch;
                    if (shouldDelete !== r.deleted) changed = true;
                    return { ...r, deleted: shouldDelete };
                  });
                  if (changed) {
                    resolveHeads(rows);
                    for (const r of rows) catTable.put({ ...r, ...scope });
                    changedProjects.add(group.projectId);
                    changedDocs.add(keyFor(group.projectId, group.docId));
                  }
                } else {
                  applyCatalogDocUpdate(group.projectId, group.docId, existingRows, group.events, group.removedSourceIds);
                }
              };
            }
          };

          const processStopProjects = () => {
            if (abortIfCancelled()) return;
            const queue = [...touchedStopProjects];
            if (!queue.length) {
              processDocQueues();
              return;
            }
            let remaining = queue.length;
            for (const projId of queue) {
              const req = catTable.getAll(range([...prefix, projId]));
              req.onsuccess = () => {
                if (abortIfCancelled()) return;
                const rows = (req.result || []).map(r => ({ ...r, deleted: true }));
                const byDoc = new Map();
                for (const r of rows) {
                  if (!byDoc.has(r.docId)) byDoc.set(r.docId, []);
                  byDoc.get(r.docId).push(r);
                }
                for (const [docId, docRows] of byDoc) {
                  resolveHeads(docRows);
                  for (const r of docRows) catTable.put({ ...r, ...scope });
                  changedDocs.add(keyFor(projId, docId));
                }
                if (--remaining === 0) processDocQueues();
              };
            }
          };

          if (unknownRemovedIds.size) {
            const matchedByDoc = new Map();
            const cursorReq = catTable.openCursor(range(prefix));
            cursorReq.onsuccess = () => {
              if (abortIfCancelled()) return;
              const cursor = cursorReq.result;
              if (cursor) {
                const row = cursor.value;
                if (unknownRemovedIds.has(row.sourceFileId) && !row.missingRemote) {
                  const k = keyFor(row.projectId, row.docId);
                  if (!matchedByDoc.has(k)) matchedByDoc.set(k, { projectId: row.projectId, docId: row.docId, ids: [] });
                  matchedByDoc.get(k).ids.push(row.sourceFileId);
                }
                cursor.continue();
                return;
              }
              for (const [k, match] of matchedByDoc) {
                const existing = pendingDocGroups.get(k) || { projectId: match.projectId, docId: match.docId, events: [] };
                existing.removedSourceIds = [...(existing.removedSourceIds || []), ...match.ids];
                pendingDocGroups.set(k, existing);
              }
              processStopProjects();
            };
          } else {
            processStopProjects();
          }

          const writeCheckpoint = () => {
            const { stops, projectStops } = serializeStops(stopsMap, projectStopsMap);
            docTable.put(syncRecord(prefix, {
              changeToken: nextToken,
              pageId: pageId = crypto.randomUUID(),
              needFolders, reconcileProjects: [...reconcileProjects],
              reconcileAssetBlobs,
              reconcileFontBlobs,
              needResourceRoots: resourceEvents.needResourceRoots,
              blobReconcileEpoch,
              stops,
              projectStops,
              initializedAt: initial.initializedAt || now,
              lastSyncAt: now,
            }));
          };

          let pageBlobReconcilePending = false;
          const finishBlobChecks = () => {
            if (abortIfCancelled()) return;
            if (resourceEvents.assetBlobsChanged || resourceEvents.needResourceRoots) {
              reconcileAssetBlobs = true;
            }
            if (resourceEvents.fontBlobsChanged || resourceEvents.needResourceRoots) {
              reconcileFontBlobs = true;
            }
            if (pageBlobReconcilePending ||
                resourceEvents.assetBlobsChanged !== prevAssetChanged ||
                resourceEvents.fontBlobsChanged !== prevFontChanged ||
                resourceEvents.needResourceRoots !== prevRootsChanged ||
                resourceEvents.assetBlobsChanged ||
                resourceEvents.fontBlobsChanged) {
              if (pageBlobReconcilePending || resourceEvents.assetBlobsChanged || resourceEvents.fontBlobsChanged || resourceEvents.needResourceRoots) {
                blobReconcileEpoch++;
              }
            }
            writeCheckpoint();
          };

          if (unknownRemovedIds.size) {
            let blobChecksRemaining = 3;
            const onBlobCheck = () => {
              if (--blobChecksRemaining === 0) finishBlobChecks();
            };
            const rootsReq = docTable.get([...prefix, ['sync'], ['resource-roots'], '']);
            rootsReq.onsuccess = () => {
              const r = rootsReq.result?.value;
              if (r && [r.cloudRootId, r.assetsDirId, r.assetThumbsDirId, r.fontsDirId].some(id => id && unknownRemovedIds.has(id))) {
                resourceEvents.needResourceRoots = true;
                reconcileAssetBlobs = true;
                reconcileFontBlobs = true;
                pageBlobReconcilePending = true;
              }
              onBlobCheck();
            };
            const assetIdxRange = IDBKeyRange.bound(
              [...prefix, ['blobs'], ['asset-blob-index', ''], ''],
              [...prefix, ['blobs'], ['asset-blob-index', []], []],
              false,
              true,
            );
            const assetKeysReq = docTable.getAllKeys(assetIdxRange);
            assetKeysReq.onsuccess = () => {
              if ((assetKeysReq.result || []).some(k => unknownRemovedIds.has(k[4]))) {
                resourceEvents.assetBlobsChanged = true;
                resourceEvents.blobsChanged = true;
                reconcileAssetBlobs = true;
                pageBlobReconcilePending = true;
              }
              onBlobCheck();
            };
            const fontIdxRange = IDBKeyRange.bound(
              [...prefix, ['blobs'], ['font-blob-index', ''], ''],
              [...prefix, ['blobs'], ['font-blob-index', []], []],
              false,
              true,
            );
            const fontKeysReq = docTable.getAllKeys(fontIdxRange);
            fontKeysReq.onsuccess = () => {
              if ((fontKeysReq.result || []).some(k => unknownRemovedIds.has(k[4]))) {
                resourceEvents.fontBlobsChanged = true;
                resourceEvents.blobsChanged = true;
                reconcileFontBlobs = true;
                pageBlobReconcilePending = true;
              }
              onBlobCheck();
            };
          } else {
            finishBlobChecks();
          }
        };
      });
    }), signal);
  } catch (error) {
    if (error?.code === 'invalid_change_token') {
      await writeSyncCheckpoint(db, prefix, null, signal).catch(() => {});
      return bootstrapChanges({ db, prefix, remote, check, signal, library });
    }
    throw error;
  }

  check();
  signal?.throwIfAborted();

  if (needFolders) {
    const updatedProjects = await library.listProjects(signal);
    for (const p of updatedProjects) {
      if (p.retired) reconcileProjects.add(p.projectId);
      changedProjects.add(p.projectId);
    }
  }

  if (reconcileProjects.size) {
    for (const projId of reconcileProjects) {
      check();
      signal?.throwIfAborted();
      const { rows, invalid, stops, projectStops } = await library.listDocuments(projId, signal);
      if (invalid) invalidProjects++;
      changedProjects.add(projId);
      for (const r of rows) changedDocs.add(keyFor(projId, r.docId));
      if (stops?.size) stopsMap.set(projId, stops);
      else stopsMap.delete(projId);
      if (projectStops?.size) projectStopsMap.set(projId, projectStops);
      else projectStopsMap.delete(projId);
    }
  }

  if (needFolders || reconcileProjects.size) {
    await runStoreTransaction(db,[docsStore],'readwrite',access => {
      signal?.throwIfAborted();
      const table = access(docsStore), req = table.get(syncKey(prefix));
      req.onsuccess = () => {
        const latest = req.result?.value;
        // A different tab may already have advanced the stream.
        if (!latest || latest.pageId !== pageId) return;
        const {needFolders, reconcileProjects, ...checkpoint} = latest;
        table.put(syncRecord(prefix,{...checkpoint,...serializeStops(stopsMap,projectStopsMap)}));
      };
    });
  }

  const stoppingProjects = new Set();
  for (const [projId, ids] of projectStopsMap) {
    if (ids.size) stoppingProjects.add(projId);
  }
  const latestProjects = await runStoreRequest(db, projectsStore, 'readonly', s => s.getAll(range(prefix)), signal);
  for (const p of latestProjects) {
    if (p?.projectId && p.retired) stoppingProjects.delete(p.projectId);
  }

  return {
    mode: 'incremental', changedTitles, changedRevMeta, removedFiles,
    changedResourceProjects: resourceEvents.resourceProjects,
    changedFolderProjects: resourceEvents.folderProjects,
    changedFonts: resourceEvents.fontsChanged,
    changedBlobs: resourceEvents.blobsChanged || reconcileAssetBlobs || reconcileFontBlobs,
    reconcileAssetBlobs,
    reconcileFontBlobs,
    blobReconcileEpoch,
    needResourceRoots: resourceEvents.needResourceRoots,
    changedProjects,
    changedDocs,
    stoppingProjects,
    changeCount,
    hasChanges: changedProjects.size > 0 || changedDocs.size > 0 || needFolders || reconcileProjects.size > 0 ||
      changedRevMeta.size > 0 || resourceEvents.resourceProjects.size > 0 ||
      resourceEvents.folderProjects.size > 0 || resourceEvents.fontsChanged ||
      resourceEvents.blobsChanged || reconcileAssetBlobs || reconcileFontBlobs,
    invalidProjects,
    lastSyncAt,
  };
}
