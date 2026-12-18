import { performance } from 'node:perf_hooks';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { workspaceSync } from '../src/cloud/google-drive/workspace-sync.mjs';
import { buildUnifiedResourceView, publishResMeta, validateAndNormalizeFolderTree } from '../src/cloud/google-drive/resource-metadata.mjs';
import { findOrUploadAssetBlob } from '../src/cloud/google-drive/asset-blobs.mjs';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
import { sha256Hex } from '../src/exchange/sha256.mjs';
import { mockDrive } from '../tests/cloud-drive-mock.mjs';

globalThis.IDBKeyRange = IDBKeyRange;
if (!globalThis.document) {
  const d = new EventTarget();
  d.visibilityState = 'visible';
  globalThis.document = d;
}
if (!globalThis.window) globalThis.window = new EventTarget();

function makeMemoryStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
}

function lockManager() {
  const held = new Map();
  return {
    async request(name, opts, fn) {
      if (typeof opts === 'function') { fn = opts; opts = {}; }
      const mode = opts?.mode || 'exclusive';
      const cur = held.get(name);
      if (opts?.ifAvailable && cur && (mode === 'exclusive' || cur.mode === 'exclusive')) return fn(null);
      const next = { mode, count: (cur?.count || 0) + 1 };
      held.set(name, next);
      try { return await fn({ name }); }
      finally {
        const now = held.get(name);
        if (!now || now.count <= 1) held.delete(name);
        else now.count--;
      }
    },
  };
}

async function measureCatalog(resourceCount) {
  const drive = mockDrive();
  const clientId = 'c62-bench.apps.googleusercontent.com';
  const accountId = 'bench-user';
  globalThis.localStorage = makeMemoryStorage();
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, locks: lockManager() }, configurable: true });
  const db = await openDatabase({ indexedDB: new IDBFactory() });

  const session = {
    view: () => ({ accountId, clientId, status: 'connected' }),
    checkExpiry: () => {},
    withDriveOperation: (fn, { signal = new AbortController().signal } = {}) =>
      fn({ request: drive.request, signal, check: () => signal.throwIfAborted() }),
  };
  const accountObj = { id: accountId, name: 'Bench', session };
  const manager = { get: id => (id === accountId ? accountObj : null), list: () => [accountObj], view: () => ({ clientId, accounts: [accountObj] }) };
  const projectId = `proj-bench-${resourceCount}`;
  const folders = [];
  const folderCount = Math.min(200, Math.max(5, Math.floor(resourceCount / 20)));
  for (let f = 0; f < folderCount; f++) {
    folders.push({
      id: `fld-${f}`,
      name: `Категория ${f}`,
      parentId: f > 0 && f % 4 !== 0 ? `fld-${Math.floor(f / 4)}` : null,
      createdAt: 1000 + f,
    });
  }
  const localProject = { id: projectId, name: `Каталог ${resourceCount}`, cover: '', resources: [], resourceFolders: folders, createdAt: 1000, updatedAt: 1000 };
  const host = {
    db: () => db,
    canWrite: () => true,
    limits: () => undefined,
    verifyImage: async () => true,
    localDocs: () => [],
    projectList: () => [localProject],
    fonts: () => [],
    home: () => true,
    render: () => {},
    refreshStatus: () => {},
    notify: () => {},
    activateProject: () => {},
    removed: () => {},
    exclusive: async (_o, fn) => fn(),
    materialize: async () => {},
    tabSyncState: () => ({ open: false }),
    onLocalProjectChanged: () => {},
  };
  const editor = { has: () => false, sessionFor: () => null, owns: () => false, onExternalChanges: async () => {} };

  const sync = workspaceSync(manager, host, editor, () => {});
  globalThis.document.dispatchEvent(new Event('karto-workspace-ready'));
  globalThis.localStorage.setItem('kartochnaya-drive-workspace-v1', JSON.stringify({ clientId, accountId, auto: false }));
  sync.select(accountId, false);
  await sync.refresh(true, true);

  const cloudProj = await sync.context.library.ensureLocalProject(projectId);
  sync.context.projects.set(projectId, cloudProj);
  const samplePng = createSyntheticPng({ width: 24, height: 24, background: [70, 90, 210, 255] });
  const sampleSha = sha256Hex(samplePng);
  const uploadedBlob = await sync.context.library.titleOperation(op => findOrUploadAssetBlob(op, db, { clientId, accountId }, {
    bytes: samplePng, mime: 'image/png', width: 24, height: 24,
  }));

  // Seed synthetic cloud res-state & folder-state in IDB for exact scale profiling
  await runStoreTransaction(db, ['cloud_docs'], 'readwrite', access => {
    const t = access('cloud_docs');
    for (const f of folders) {
      t.put({
        clientId, accountId, projectId, docId: ['folder-state', f.id], revisionId: '',
        value: {
          meta: { id: `fn-${f.id}`, folderId: f.id, name: f.name, parentId: f.parentId || '', deleted: false, createdAt: 1000, updatedAt: 2000 },
          baseMeta: { id: `fn-${f.id}`, folderId: f.id, name: f.name, parentId: f.parentId || '', deleted: false, createdAt: 1000, updatedAt: 2000 },
          headIds: [`fn-${f.id}`], pending: '',
        },
      });
    }
    for (let i = 0; i < resourceCount; i++) {
      const resId = `res-${String(i).padStart(5, '0')}`;
      const fid = folders[i % folderCount].id;
      const meta = {
        id: `rn-${resId}`,
        resId,
        name: `Карточка_${i}_баннер.png`,
        folderId: fid,
        assetSha: sampleSha,
        blobFileId: uploadedBlob.fileId,
        thumbId: uploadedBlob.thumbId,
        thumbSha: uploadedBlob.thumbSha,
        mime: 'image/png',
        size: samplePng.byteLength,
        width: 24,
        height: 24,
        deleted: false,
        createdAt: 1000 + i,
        updatedAt: 2000 + i,
      };
      t.put({
        clientId, accountId, projectId, docId: ['res-state', resId], revisionId: '',
        value: { meta, baseMeta: meta, headIds: [meta.id], pending: '' },
      });
    }
  });

  // Also publish 1 real res-meta node so incremental pull & rename/move exercise full Drive path
  const realMeta = await sync.context.library.titleOperation(op => publishResMeta(op, cloudProj, {
    resId: 'res-00000',
    name: 'Карточка_0_баннер.png',
    folderId: folders[0].id,
    assetSha: sampleSha,
    blobFileId: uploadedBlob.fileId,
    thumbId: uploadedBlob.thumbId,
    thumbSha: uploadedBlob.thumbSha,
    mime: 'image/png',
    size: samplePng.byteLength,
    width: 24,
    height: 24,
    deleted: false,
    createdAt: 1000,
    updatedAt: 2000,
  }, { id: 'real-res-node-0', parents: [] }));

  const heapStart = process.memoryUsage().heapUsed;
  let maxTimerGapMs = 0;
  let lastTick = performance.now();
  const ticker = setInterval(() => {
    const now = performance.now();
    maxTimerGapMs = Math.max(maxTimerGapMs, now - lastTick);
    lastTick = now;
  }, 16);

  // 1. Catalog load from IDB
  sync.context.resMeta.delete(projectId);
  sync.context.folderMeta.delete(projectId);
  const tLoad0 = performance.now();
  await sync.resources.load(sync.context, projectId);
  const catalogLoadMs = performance.now() - tLoad0;

  const fullBlobDownloadsOnCatalog = drive.calls.filter(c =>
    c.method === 'GET' && String(c.url).includes('alt=media') &&
    ['asset-blob', 'font-blob'].includes(drive.files.get(c.fileId)?.appProperties?.kind)).length;

  // 2. Folder tree build & unified view construction
  const tTree0 = performance.now();
  const fMap = sync.context.folderMeta.get(projectId);
  const rMap = sync.context.resMeta.get(projectId);
  const normalizedTree = validateAndNormalizeFolderTree(folders.map(f => fMap.get(f.id)?.meta || f));
  const unifiedView = buildUnifiedResourceView({
    projectId,
    localProject: null,
    cloudFolders: fMap,
    cloudResources: rMap,
    cachedAssetShas: sync.context.cachedAssetShas,
  });
  const folderTreeBuildMs = performance.now() - tTree0;

  // 3. Search + folder filter + sort
  const tSearch0 = performance.now();
  const query = '99_баннер';
  const searchHits = unifiedView.resources
    .filter(r => r.name.toLowerCase().includes(query))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const searchMs = performance.now() - tSearch0;

  // 4. Metadata-only rename & move + incremental pull compute vs simulated 15ms RTT
  const callsBeforeOps = drive.calls.length;
  const st0 = rMap.get('res-00000');
  st0.headIds = [realMeta.id];
  st0.meta = realMeta;
  st0.baseMeta = realMeta;

  const tRename0 = performance.now();
  await sync.resources.renameResource(projectId, 'res-00000', 'Переименованный_баннер.png');
  await sync.resources.drain(sync.context);
  const renameMs = performance.now() - tRename0;

  const tMove0 = performance.now();
  await sync.resources.moveResources(projectId, ['res-00000'], folders[1].id);
  await sync.resources.drain(sync.context);
  const moveMs = performance.now() - tMove0;

  const tPull0 = performance.now();
  await sync.resources.pull(sync.context, [projectId]);
  const incrementalSyncComputeMs = performance.now() - tPull0;

  const opCalls = drive.calls.slice(callsBeforeOps);
  const fullBlobTransfersDuringMetaOps = opCalls.filter(c =>
    String(c.url).includes('alt=media') || (c.method === 'POST' && c.kind === 'asset-blob')).length;

  // Simulate 15ms Drive latency for incremental pull separation metric
  const origReq = drive.request;
  drive.request = async (u, i) => {
    await new Promise(r => setTimeout(r, 15));
    return origReq(u, i);
  };
  const tPullNet0 = performance.now();
  await sync.resources.pull(sync.context, [projectId]);
  const incrementalSyncWith15msRttMs = performance.now() - tPullNet0;
  drive.request = origReq;

  // 5. Duplicate check against already-uploaded blob
  const dupRes = await sync.context.library.titleOperation(op => findOrUploadAssetBlob(op, db, { clientId, accountId }, {
    bytes: samplePng, mime: 'image/png', width: 24, height: 24,
  }));

  clearInterval(ticker);
  const heapDeltaMb = (process.memoryUsage().heapUsed - heapStart) / (1024 * 1024);
  sync.select('');
  db.close();

  return {
    resources: resourceCount,
    folders: unifiedView.folders.length,
    catalogLoadMs: Number(catalogLoadMs.toFixed(2)),
    folderTreeBuildMs: Number(folderTreeBuildMs.toFixed(2)),
    searchMs: Number(searchMs.toFixed(2)),
    searchMatches: searchHits.length,
    renameAndDrainComputeMs: Number(renameMs.toFixed(2)),
    moveAndDrainComputeMs: Number(moveMs.toFixed(2)),
    incrementalSyncComputeMs: Number(incrementalSyncComputeMs.toFixed(2)),
    incrementalSyncWith15msRttMs: Number(incrementalSyncWith15msRttMs.toFixed(2)),
    driveRequestsForMetaOpsAndPull: opCalls.length,
    fullBinaryDownloadsOnCatalog: fullBlobDownloadsOnCatalog,
    fullBlobTransfersDuringMetaOps,
    dedupReusedExisting: dupRes.deduplicated,
    maxTimerGapMs: Number(maxTimerGapMs.toFixed(1)),
    heapDeltaMb: Number(Math.max(0, heapDeltaMb).toFixed(2)),
  };
}

async function measureHeavyBinaries() {
  // Process representative 2 MiB and 5 MiB buffers sequentially so all heavy binaries are never held in memory simultaneously
  const results = [];
  for (const mb of [2, 5]) {
    const size = mb * 1024 * 1024;
    let buf = new Uint8Array(size);
    buf[0] = 0x89; buf[1] = 0x50; buf[2] = 0x4e; buf[3] = 0x47;
    buf[4] = 0x0d; buf[5] = 0x0a; buf[6] = 0x1a; buf[7] = 0x0a;
    for (let i = 8; i < size; i += 1024) buf[i] = (i * 31) & 0xff;
    const t0 = performance.now();
    const sha = sha256Hex(buf);
    const hashMs = performance.now() - t0;
    results.push({ sizeMiB: mb, shaPrefix: sha.slice(0, 12), sequentialSha256Ms: Number(hashMs.toFixed(2)) });
    buf = null;
  }
  return results;
}

const catalogBenchmarks = [];
for (const n of [100, 1000, 10000]) {
  catalogBenchmarks.push(await measureCatalog(n));
}
const heavyBinarySequentialHashing = await measureHeavyBinaries();
console.log(JSON.stringify({
  environment: 'Synthetic mockDrive + fake-indexeddb (Node ' + process.version + ', ' + process.platform + ')',
  note: 'mockDrive measures client compute + protocol request counts, not real Google Drive network speed',
  catalogBenchmarks,
  heavyBinarySequentialHashing,
}, null, 2));
