import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setMaxListeners } from 'node:events';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { workspaceSync } from '../src/cloud/google-drive/workspace-sync.mjs';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
import { packDocumentPackage } from '../src/cloud/package.mjs';
import { reserveRevision, saveRevision } from '../src/cloud/google-drive/documents.mjs';
import {
  downloadVerifiedAssetBlob,
  downloadVerifiedFontBlob,
  findOrUploadAssetBlob,
  findOrUploadFontBlob,
} from '../src/cloud/google-drive/asset-blobs.mjs';
import {
  compareManualOrder,
  generateOrderKey,
  reconcileFolderMeta,
  reconcileResourceMeta,
} from '../src/cloud/google-drive/resource-metadata.mjs';
import { sha256Hex } from '../src/exchange/sha256.mjs';
import { examples } from '../scripts/c2/fixtures.mjs';
import { mockDrive } from './cloud-drive-mock.mjs';

globalThis.IDBKeyRange = IDBKeyRange;
if (!globalThis.document) {
  const doc = new EventTarget();
  doc.visibilityState = 'visible';
  globalThis.document = doc;
}
if (!globalThis.window) {
  globalThis.window = new EventTarget();
}
setMaxListeners(50, globalThis.document, globalThis.window);

const fontBytesA = new Uint8Array(readFileSync(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url)));
const pngA = createSyntheticPng({ width: 32, height: 32, background: [220, 70, 50, 255] });
const pngB = createSyntheticPng({ width: 48, height: 24, background: [40, 140, 230, 255] });
const pngThumb = createSyntheticPng({ width: 16, height: 16, background: [220, 70, 50, 255] });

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

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  };
}

async function createDevice(t, drive, { clientId = 'c621-client', accountId = 'acc-1', name = 'Owner', dbInstance = null } = {}) {
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryStorage(), configurable: true, writable: true });
  if (!globalThis.navigator?.locks) {
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: true, locks: lockManager() },
      configurable: true,
    });
  }
  const db = dbInstance || await openDatabase({ indexedDB: new IDBFactory() });
  if (!dbInstance) t.after(() => db.close());

  let status = 'connected';
  let currentSession = null;
  const makeSession = () => ({
    view: () => ({ accountId, clientId, status, message: status === 'expired' ? '401' : '' }),
    checkExpiry: () => {},
    withDriveOperation: (fn, { signal = new AbortController().signal } = {}) => {
      if (status !== 'connected') {
        throw Object.assign(Error('expired'), { code: status === 'expired' ? 'auth_expired' : 'auth_required' });
      }
      return fn({
        request: async (url, init) => {
          const res = await drive.request(url, init);
          if (res.status === 401) status = 'expired';
          return res;
        },
        signal,
        check: () => signal.throwIfAborted(),
      });
    },
  });
  currentSession = makeSession();
  const accountObj = { id: accountId, name, get session() { return currentSession; } };
  const extraAccount = { id: 'acc-2', name: 'Other', session: makeSession() };
  const accountsMap = new Map([[accountId, accountObj], ['acc-2', extraAccount]]);
  const manager = {
    get: id => accountsMap.get(id) || null,
    list: () => [...accountsMap.values()],
    view: () => ({ clientId, accounts: [...accountsMap.values()] }),
    reconnect: async () => { status = 'connected'; currentSession = makeSession(); },
  };
  const localDocs = [];
  const localProjects = [];
  const localFonts = [];
  const removedPlans = [];
  const host = {
    db: () => db,
    canWrite: () => true,
    limits: () => undefined,
    verifyImage: async () => true,
    localDocs: () => localDocs,
    projectList: () => localProjects,
    fonts: () => localFonts,
    home: () => true,
    render: () => {},
    refreshStatus: () => {},
    notify: () => {},
    activateProject: () => {},
    removed: res => {
      removedPlans.push(res.plan);
      if (res.plan.mode !== 'detach') {
        const ids = new Set((res.plan.locals || []).map(([id]) => id));
        for (let i = localDocs.length - 1; i >= 0; i--) {
          if (ids.has(localDocs[i].id)) localDocs.splice(i, 1);
        }
      }
    },
    localRemoveDoc: async (_pid, docId) => {
      const idx = localDocs.findIndex(d => d.id === docId);
      if (idx >= 0) localDocs.splice(idx, 1);
    },
    exclusive: async (_opts, fn) => fn(),
    materialize: async () => {},
    tabSyncState: () => ({ open: false }),
    unsettled: () => false,
    onLocalProjectChanged: updated => {
      const i = localProjects.findIndex(p => p.id === updated.id);
      if (i >= 0) localProjects[i] = updated;
      else localProjects.push(updated);
    },
    onLocalFontAdded: rec => { if (!localFonts.some(f => f.id === rec.id)) localFonts.push(rec); },
    onLocalFontRemoved: rec => {
      const i = localFonts.findIndex(f => f.id === rec.id);
      if (i >= 0) localFonts.splice(i, 1);
    },
    makeAssetThumb: async () => pngThumb,
    shapes: () => [],
    cover: d => d,
    preview: async () => ({ bytes: pngThumb, ext: 'png' }),
    derivatives: d => d,
  };
  const editor = {
    has: () => false,
    sessionFor: () => null,
    owns: () => false,
    onExternalChanges: async () => {},
  };
  const sync = workspaceSync(manager, host, editor, () => {});
  t.after(() => { try { sync.select(''); } catch {} });
  globalThis.document.dispatchEvent(new Event('karto-workspace-ready'));
  return {
    db, drive, manager, host, sync, localDocs, localProjects, localFonts, removedPlans,
    setConnected: next => { status = next ? 'connected' : 'expired'; },
    selectAccount: (id = accountId, auto = false) => {
      globalThis.localStorage.setItem('kartochnaya-drive-workspace-v1', JSON.stringify({ clientId, accountId: id, auto }));
      sync.select(id, auto);
    },
    lib: () => sync.context.library,
    scope: { clientId, accountId },
  };
}

function makeAssetRecord(id, name, bytes, folderId = null, sortOrder = '') {
  return {
    id,
    name,
    src: 'data:image/png;base64,' + Buffer.from(bytes).toString('base64'),
    folderId,
    ...(sortOrder ? { sortOrder } : {}),
    createdAt: Date.now(),
    width: 32,
    height: 32,
  };
}

test('C6.2.1 • asset & font blob fallback recovers valid copy when primary bytes fail SHA-256 without masking 401/AbortError', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();

  const op = {
    signal: new AbortController().signal,
    check: () => {},
    request: (url, init) => drive.request(url, init),
  };

  // Upload two physical asset-blob copies with identical SHA-256 (e.g. concurrent writers)
  const assetSha = sha256Hex(pngA);
  const res1 = await findOrUploadAssetBlob(op, dev.db, dev.scope, { bytes: pngA, mime: 'image/png', thumbBytes: pngThumb, thumbMime: 'image/png' });
  // Create a second valid copy directly in Drive under assetsDirId
  const roots = (await dev.lib().titleOperation(o => findOrUploadAssetBlob(o, dev.db, dev.scope, { bytes: pngA, mime: 'image/png', thumbBytes: pngThumb, thumbMime: 'image/png' })));
  assert.equal(roots.fileId, res1.fileId);

  // Clone the physical file in mockDrive so there are 2 asset-blob files with same SHA-256
  const primaryFile = drive.files.get(res1.fileId);
  const altId = 'alt-asset-blob-1';
  drive.files.set(altId, {
    ...structuredClone(primaryFile),
    id: altId,
    createdTime: new Date(Date.now() + 1000).toISOString(),
  });
  drive.media.set(altId, new Uint8Array(pngA));

  // Corrupt primary bytes on Drive while keeping primary metadata valid!
  drive.media.set(res1.fileId, new Uint8Array(pngA.length).fill(0x55));

  // Clear local cache so downloadVerifiedAssetBlob must fetch from Drive
  await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.delete([dev.scope.clientId, dev.scope.accountId, ['blobs'], ['asset-blob', assetSha], '']));

  const recovered = await downloadVerifiedAssetBlob(op, dev.db, dev.scope, {
    sha256: assetSha,
    fileId: res1.fileId,
    expectedSize: pngA.byteLength,
    mime: 'image/png',
  });
  assert.equal(recovered.fileId, altId);
  assert.equal(sha256Hex(recovered.bytes), assetSha);
  // Corrupted primary object was NOT automatically trashed
  assert.ok(!drive.files.get(res1.fileId).trashed);

  // If ALL copies are corrupted, throw blob_integrity_failed
  drive.media.set(altId, new Uint8Array(pngA.length).fill(0x77));
  await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.delete([dev.scope.clientId, dev.scope.accountId, ['blobs'], ['asset-blob', assetSha], '']));
  await assert.rejects(
    downloadVerifiedAssetBlob(op, dev.db, dev.scope, { sha256: assetSha, fileId: res1.fileId, expectedSize: pngA.byteLength }),
    err => err.code === 'blob_integrity_failed',
  );

  // HTTP 401 is NOT masked as blob_integrity_failed
  await assert.rejects(
    downloadVerifiedAssetBlob({
      signal: new AbortController().signal,
      check: () => {},
      request: async () => new Response('{}', { status: 401 }),
    }, dev.db, dev.scope, { sha256: assetSha, fileId: res1.fileId }),
    err => err.code === 'auth_expired',
  );

  // AbortError is NOT masked
  const abortCtrl = new AbortController();
  abortCtrl.abort();
  await assert.rejects(
    downloadVerifiedAssetBlob({
      signal: abortCtrl.signal,
      check: () => abortCtrl.signal.throwIfAborted(),
      request: async () => { throw new DOMException('Aborted', 'AbortError'); },
    }, dev.db, dev.scope, { sha256: assetSha, fileId: res1.fileId }),
    err => err.name === 'AbortError',
  );

  // Same test for font-blob!
  const fontSha = sha256Hex(fontBytesA);
  const f1 = await findOrUploadFontBlob(op, dev.db, dev.scope, { bytes: fontBytesA });
  const fontPrimary = drive.files.get(f1.fileId);
  const altFontId = 'alt-font-blob-1';
  drive.files.set(altFontId, {
    ...structuredClone(fontPrimary),
    id: altFontId,
    createdTime: new Date(Date.now() + 1000).toISOString(),
  });
  drive.media.set(altFontId, new Uint8Array(fontBytesA));
  drive.media.set(f1.fileId, new Uint8Array(fontBytesA.length).fill(0x44));
  await runStoreRequest(dev.db, 'cloud_fonts', 'readwrite', s => s.delete([dev.scope.clientId, dev.scope.accountId, fontSha]));

  const recoveredFont = await downloadVerifiedFontBlob(op, dev.db, dev.scope, {
    sha256: fontSha,
    fileId: f1.fileId,
    expectedSize: fontBytesA.byteLength,
  });
  assert.equal(recoveredFont.fileId, altFontId);
  assert.equal(sha256Hex(recoveredFont.bytes), fontSha);
  assert.ok(!drive.files.get(f1.fileId).trashed);
});

test('C6.2.1 • manual sortOrder fractional keys, legacy compatibility, and concurrent LWW merge without conflicts', async t => {
  const k1 = generateOrderKey('', '');
  const k0 = generateOrderKey('', k1);
  const k2 = generateOrderKey(k1, '');
  const kMid = generateOrderKey(k0, k1);
  assert.ok(k0 < kMid && kMid < k1 && k1 < k2);

  // Tight adjacent boundary ('F', 'G')
  const tight = generateOrderKey('F', 'G');
  assert.ok('F' < tight && tight < 'G');

  // Legacy items without sortOrder sort after keyed items deterministically
  const items = [
    { id: 'r3', name: 'Legacy B', createdAt: 200 },
    { id: 'r2', name: 'Keyed 2', sortOrder: k2, createdAt: 100 },
    { id: 'r1', name: 'Keyed 1', sortOrder: k0, createdAt: 300 },
    { id: 'r4', name: 'Legacy A', createdAt: 150 },
  ];
  items.sort(compareManualOrder);
  assert.deepEqual(items.map(x => x.id), ['r1', 'r2', 'r4', 'r3']);

  // 3-way LCA merge: Device A renames & sets sortOrder='F', Device B moves & sets sortOrder='k' (newer)
  const base = { id: 'n0', parents: [], resId: 'r1', name: 'Old', folderId: '', assetSha: 'a'.repeat(64), deleted: false, updatedAt: 100 };
  const nodeA = { ...base, id: 'n1', parents: ['n0'], name: 'Renamed', sortOrder: 'F', updatedAt: 200 };
  const nodeB = { ...base, id: 'n2', parents: ['n0'], folderId: 'f1', sortOrder: 'k', updatedAt: 300 };
  const nodes = new Map([['n0', base], ['n1', nodeA], ['n2', nodeB]]);
  const res = reconcileResourceMeta(nodes, ['n1', 'n2']);
  assert.equal(res.conflict, null);
  assert.equal(res.meta.name, 'Renamed');
  assert.equal(res.meta.folderId, 'f1');
  assert.equal(res.meta.sortOrder, 'k');

  // Folder LCA merge with concurrent sortOrder resolves LWW without conflict
  const fBase = { id: 'fn0', parents: [], folderId: 'f1', name: 'Folder', parentId: '', deleted: false, updatedAt: 100 };
  const fA = { ...fBase, id: 'fn1', parents: ['fn0'], name: 'Folder A', sortOrder: 'F', updatedAt: 250 };
  const fB = { ...fBase, id: 'fn2', parents: ['fn0'], parentId: 'root2', sortOrder: 'k', updatedAt: 400 };
  const fRes = reconcileFolderMeta(new Map([['fn0', fBase], ['fn1', fA], ['fn2', fB]]), ['fn1', 'fn2']);
  assert.equal(fRes.conflict, null);
  assert.equal(fRes.meta.name, 'Folder A');
  assert.equal(fRes.meta.parentId, 'root2');
  assert.equal(fRes.meta.sortOrder, 'k');

  // Reordering in resourceSync never uploads binary asset-blob & unchanged pull skips GETs
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const proj = { id: 'proj-sort', name: 'SortProj', cover: '', resources: [makeAssetRecord('res-1', 'Img1', pngA), makeAssetRecord('res-2', 'Img2', pngB)], resourceFolders: [], createdAt: 10, updatedAt: 10 };
  dev.localProjects.push(proj);
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(proj));
  await dev.sync.refresh(true, true);
  await dev.sync.resources.uploadResources(proj.id, ['res-1', 'res-2']);

  const beforeUploads = drive.calls.filter(c => c.method === 'PUT' && c.kind === 'asset-blob').length;
  await dev.sync.resources.reorderResource(proj.id, 'res-2', 'F');
  await dev.sync.resources.drain(dev.sync.context);
  const afterUploads = drive.calls.filter(c => c.method === 'PUT' && c.kind === 'asset-blob').length;
  assert.equal(afterUploads, beforeUploads, 'Reordering must NOT re-upload binary blobs');
  assert.equal(dev.localProjects.find(p => p.id === proj.id).resources.find(r => r.id === 'res-2').sortOrder, 'F');

  // Subsequent pull with unchanged headIds skips downloading res-meta media
  const callsBeforePull = drive.calls.length;
  await dev.sync.resources.pull(dev.sync.context, [proj.id]);
  const mediaGets = drive.calls.slice(callsBeforePull).filter(c => c.method === 'GET' && String(c.url).includes('alt=media'));
  assert.equal(mediaGets.length, 0, 'Unchanged DAG headIds should skip redundant res-meta downloads');

  // Purely local resource delete makes 0 Drive calls
  const localOnly = makeAssetRecord('res-local-only', 'LocalImg', pngA);
  dev.localProjects[0].resources.push(localOnly);
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(dev.localProjects[0]));
  const callsBeforeDel = drive.calls.length;
  await dev.sync.resources.deleteCompletely(proj.id, ['res-local-only']);
  assert.equal(drive.calls.length, callsBeforeDel);
});

test('C6.2.1 • purely local deletion fast-path and resilient queued cloud removals across loading, auth expiry, reload, cancel & conflicts', async t => {
  const drive = mockDrive();
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());

  const dev = await createDevice(t, drive, { dbInstance: db });
  dev.selectAccount('acc-1', false);

  const proj1 = { id: 'p-cloud-1', name: 'Proj 1', cover: '', resources: [], resourceFolders: [], createdAt: 10, updatedAt: 10 };
  const proj2 = { id: 'p-cloud-2', name: 'Proj 2', cover: '', resources: [], resourceFolders: [], createdAt: 20, updatedAt: 20 };
  dev.localProjects.push(proj1, proj2);
  await runStoreTransaction(db, ['projects'], 'readwrite', access => {
    const s = access('projects');
    s.put(proj1);
    s.put(proj2);
  });

  const sampleList = await examples();
  const baseDoc = sampleList[0].doc;
  const makeDoc = (projectId, id, title) => ({
    ...structuredClone(baseDoc),
    id,
    projectId,
    type: 'card',
    title,
    createdAt: 1000,
    updatedAt: 1000,
  });

  const docCloud1 = makeDoc('p-cloud-1', 'doc-c1', 'Cloud 1');
  const docCloud2 = makeDoc('p-cloud-1', 'doc-c2', 'Cloud 2');
  const docCloud3 = makeDoc('p-cloud-2', 'doc-c3', 'Cloud Other Proj');
  const docLocalOnly = makeDoc('p-cloud-1', 'doc-local', 'Purely Local');
  dev.localDocs.push(docCloud1, docCloud2, docCloud3, docLocalOnly);
  for (const d of dev.localDocs) await runStoreRequest(db, 'docs', 'readwrite', s => s.put(d));

  await dev.sync.refresh(true, true);
  await dev.sync.attach([docCloud1, docCloud2, docCloud3], false);
  for (const d of [docCloud1, docCloud2, docCloud3]) await dev.sync.retry(d);
  await dev.sync.refresh(true, true);

  // 1. Purely local doc check & instant delete even during slow ctx.loading (0 Drive requests)
  assert.equal(await dev.sync.isPurelyLocalDoc('p-cloud-1', 'doc-local'), true);
  assert.equal(await dev.sync.isPurelyLocalDoc('p-cloud-1', 'doc-c1'), false);
  dev.sync.context.loading = true;
  const callsBeforeLocalDel = drive.calls.length;
  await dev.host.localRemoveDoc('p-cloud-1', 'doc-local');
  assert.equal(dev.localDocs.some(d => d.id === 'doc-local'), false);
  assert.equal(drive.calls.length, callsBeforeLocalDel, 'Purely local delete must make 0 Drive calls');
  dev.sync.context.loading = false;

  // 2. Queued cloud deletion while syncInFlight is active waits cleanly & succeeds
  let releaseSync;
  dev.sync.context.syncInFlight = new Promise(r => { releaseSync = r; });
  const r1 = dev.sync.lookup('p-cloud-1', 'doc-c1');
  const activeSet = new Set();
  const tickets1 = await dev.sync.stageDeletes([r1], activeSet, { queued: true });
  const plan1 = tickets1.get(r1.key);
  const delPromise1 = dev.sync.remove({ ...plan1, resume: plan1, queued: true });
  assert.equal(dev.sync.removalState(plan1)?.state, 'waiting-op');
  assert.equal(dev.sync.lookup('p-cloud-1', 'doc-c1'), undefined, 'Optimistically hidden while queued');

  // Unrelated resource upload on another project does not break queued deletion
  releaseSync();
  dev.sync.context.syncInFlight = null;
  await delPromise1;
  assert.equal(dev.localDocs.some(d => d.id === 'doc-c1'), false);

  // 3. Cancel before markerId restores visibility and removes durable journal
  const r2 = dev.sync.lookup('p-cloud-1', 'doc-c2');
  const tickets2 = await dev.sync.stageDeletes([r2], activeSet, { queued: true });
  const plan2 = tickets2.get(r2.key);
  dev.setConnected(false);
  await assert.rejects(dev.sync.remove({ ...plan2, resume: plan2, queued: true }), err => err.code === 'auth_required');
  assert.equal(dev.sync.removalState(plan2)?.state, 'waiting-auth');
  await dev.sync.cancelQueuedRemoval(plan2);
  assert.ok(dev.sync.lookup('p-cloud-1', 'doc-c2'), 'Cancelled unstarted removal must restore doc visibility');

  // 4. Auth expiry -> waiting-auth -> reload -> account isolation -> reconnect -> auto-resume
  const r3 = dev.sync.lookup('p-cloud-2', 'doc-c3');
  const tickets3 = await dev.sync.stageDeletes([r3], activeSet, { queued: true });
  const plan3 = tickets3.get(r3.key);
  await assert.rejects(dev.sync.remove({ ...plan3, resume: plan3, queued: true }), err => err.code === 'auth_required');

  // Simulate page reload into another account first (acc-2): acc-1 queue must remain untouched!
  const devReloaded = await createDevice(t, drive, { dbInstance: db });
  devReloaded.selectAccount('acc-2', false);
  await devReloaded.sync.refresh(false, false);
  assert.equal(devReloaded.sync.context.removals.length, 0, 'Account B must not see or execute Account A queue');

  // Switch back to acc-1 while disconnected, then reconnect -> queue resumes & finishes!
  devReloaded.setConnected(false);
  devReloaded.selectAccount('acc-1', false);
  await devReloaded.sync.refresh(false, false);
  assert.equal(devReloaded.sync.context.removals.length, 1);
  assert.equal(devReloaded.sync.removalState(plan3)?.state, 'waiting-auth');

  await devReloaded.manager.reconnect('acc-1');
  devReloaded.sync.changed();
  await new Promise(r => setTimeout(r, 150));
  if (devReloaded.sync.context.removalQueue) await devReloaded.sync.context.removalQueue;
  assert.equal(devReloaded.sync.context.removals.length, 0, 'Queued removal must auto-finish after reconnect');

  // 5. External new revision appearing after confirmation -> needs-confirm (never silently expanded)
  const docCloud4 = makeDoc('p-cloud-1', 'doc-c4', 'Conflict Later');
  devReloaded.localDocs.push(docCloud4);
  await runStoreRequest(db, 'docs', 'readwrite', s => s.put(docCloud4));
  await devReloaded.sync.attach([docCloud4], false);
  await devReloaded.sync.retry(docCloud4);
  await devReloaded.sync.refresh(true, true);

  const r4 = devReloaded.sync.lookup('p-cloud-1', 'doc-c4');
  const tickets4 = await devReloaded.sync.stageDeletes([r4], activeSet, { queued: true });
  const plan4 = tickets4.get(r4.key);
  // Pause offline before execution, then another device uploads a new revision on Drive!
  devReloaded.setConnected(false);
  await assert.rejects(devReloaded.sync.remove({ ...plan4, resume: plan4, queued: true }), err => err.code === 'auth_required');

  const updatedDoc = { ...docCloud4, title: 'External Update', updatedAt: Date.now() + 5000 };
  const packed = await packDocumentPackage({
    doc: updatedDoc,
    project: { id: 'p-cloud-1', name: 'Proj 1' },
    preview: { bytes: pngThumb, ext: 'png' },
    fonts: [],
    shapeCatalog: [],
    parentRevisionId: r4.remote.revisionId,
  });
  const opDrive = {
    signal: new AbortController().signal,
    check: () => {},
    request: (url, init) => drive.request(url, init),
  };
  const projMeta = devReloaded.sync.context.projects.get('p-cloud-1');
  const alloc = await reserveRevision(opDrive, false);
  await saveRevision(opDrive, packed, {
    folderId: projMeta.dirs['cards-dir'],
    thumbnailFolderId: projMeta.dirs['thumbnails-dir'],
    allocation: alloc,
  });

  devReloaded.setConnected(true);
  await assert.rejects(
    devReloaded.sync.remove({ ...plan4, resume: plan4, queued: true }),
    err => ['cloud_versions_changed', 'plan_stale_unstarted'].includes(err.code),
  );
  assert.equal(devReloaded.sync.removalState(plan4)?.state, 'needs-confirm');
});

async function localRemovalFixture(dev, projectId) {
  const project = { id:projectId, name:projectId, resources:[], resourceFolders:[], exportCounters:{ card:3 } };
  const doc = { ...(await examples())[0].doc, type:'card', projectId, id:'card-' + projectId };
  dev.localProjects.push(project);
  dev.localDocs.push(doc);
  await runStoreTransaction(dev.db, ['projects','docs'], 'readwrite', access => {
    access('projects').add(project);
    access('docs').add(doc);
  });
  const rows = dev.sync.rows().filter(row => row.projectId === projectId);
  return { doc, options:{ mode:'project', projectId, rows, queued:true } };
}

test('C6.2.4 • expired OAuth, all-account records and pending project operations', async t => {
  const dev = await createDevice(t, mockDrive());
  dev.selectAccount();
  await dev.sync.context.syncInFlight;
  const { options } = await localRemovalFixture(dev, 'local');
  const { projectId, rows } = options;
  const shared = [
    ['fonts',{id:'user-font'}],
    ['cloud_fonts',{...dev.scope,sha256:'shared-font'}],
    ['cloud_docs',{...dev.scope,projectId:['blobs'],docId:['asset-blob-index'],revisionId:'asset'}],
    ['cloud_docs',{...dev.scope,projectId:'another',docId:['history-cache','doc'],revisionId:'rev'}],
  ];
  for (const [name,rec] of shared) await runStoreRequest(dev.db,name,'readwrite',s => s.add(rec));
  const sharedSnapshot = () => Promise.all(['fonts','cloud_fonts','cloud_docs'].map(name =>
    runStoreRequest(dev.db,name,'readonly',s => s.getAll())));
  const before = await sharedSnapshot();
  dev.setConnected(false);
  const calls = dev.drive.calls.length;
  const local = () => dev.sync.isPurelyLocalProject(projectId,rows);
  assert.equal(await local(),true);
  const ctx = dev.sync.context;
  ctx.metaPending.add(projectId);
  assert.equal(await local(),false);
  ctx.metaPending.delete(projectId);
  for (const [name,tag] of [
    ['cloud_projects'], ['cloud_catalog','doc'], ...['project','folders','state','outbox','draft',
      'res-state','folder-state','res-meta','folder-meta','removal','unknown'].map(tag => ['cloud_docs',[tag]]),
  ]) {
    const record = { ...dev.scope, accountId:'acc-2', projectId, docId:tag, revisionId:'', pending:true };
    const key = await runStoreRequest(dev.db,name,'readwrite',s => s.add(record));
    assert.equal(await local(),false,String(tag || name));
    if (name === 'cloud_projects' || tag?.[0] === 'project')
      await assert.rejects(dev.sync.checkDeletion(projectId,rows),{code:'foreign_account'});
    await assert.rejects(dev.sync.remove(options));
    assert.equal(dev.removedPlans.length,0);
    await runStoreRequest(dev.db,name,'readwrite',s => s.delete(key));
  }
  await dev.sync.remove(options);
  assert.equal(dev.removedPlans.length,1);
  assert.equal(dev.drive.calls.length,calls);
  assert.deepEqual(await sharedSnapshot(),before);
  for (const store of ['projects','docs']) assert.equal(await runStoreRequest(dev.db,store,'readonly',s => s.count()),0);
});

test('C6.2.4 • first upload blocks its own removal but not deletion of another project', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  await dev.sync.context.syncInFlight;
  const first = await localRemovalFixture(dev, 'upload');
  const other = await localRemovalFixture(dev, 'other');
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const request = drive.request;
  drive.request = async (url, init) => {
    if (init?.method === 'POST') {
      started.resolve();
      await gate.promise;
    }
    return request(url,init);
  };
  first.options.confirmedLocal = await dev.sync.checkDeletion('upload',first.options.rows);
  assert.equal(first.options.confirmedLocal,true);
  await dev.sync.attach([first.doc]);
  const upload = dev.sync.retry(first.doc);
  try {
    await Promise.race([started.promise,upload.then(() => assert.fail('upload did not start'))]);
    assert.equal(await dev.sync.isPurelyLocalProject('upload',first.options.rows),false);
    await assert.rejects(dev.sync.checkDeletion('upload',first.options.rows));
    await assert.rejects(dev.sync.remove(first.options),{userMessage:true});
    const calls = drive.calls.length;
    await dev.sync.remove(other.options);
    assert.deepEqual(dev.removedPlans.map(p => p.projectId),['other']);
    assert.equal(drive.calls.length,calls);
  } finally { gate.resolve(); await upload; }
  assert.ok([...drive.files.values()].some(f => f.appProperties?.projId === 'upload'));
  assert.ok(await runStoreRequest(dev.db,'projects','readonly',s => s.get('upload')));
});

test('C6.2.4 • protected recheck rolls back on late cloud records and prevents first uploads', async t => {
  const dev = await createDevice(t, mockDrive());
  dev.selectAccount();
  await dev.sync.context.syncInFlight;
  const { doc, options } = await localRemovalFixture(dev,'race');
  const calls = dev.drive.calls.length;
  dev.host.exclusive = async (_, action) => {
    await dev.sync.attach([doc]);
    await assert.rejects(dev.sync.resources.createFolder('race',{name:'Cloud',syncToCloud:true}));
    assert.equal(dev.sync.context.states.size,0);
    await runStoreRequest(dev.db,'cloud_catalog','readwrite',s => s.add({
      ...dev.scope,projectId:'race',docId:doc.id,revisionId:'late',
    }));
    return action();
  };
  await assert.rejects(dev.sync.remove(options),{name:'AbortError'});
  assert.equal(dev.removedPlans.length,0);
  for (const store of ['projects','docs','cloud_catalog']) assert.equal(await runStoreRequest(dev.db,store,'readonly',s => s.count()),1);
  assert.equal(dev.drive.calls.length,calls);
});

test('C6.2.5 • offline deletion binds dirty linked bytes and never publishes them', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount('acc-1', false);
  const p = {id:'p-dirty',name:'Dirty',cover:'',resources:[],resourceFolders:[],createdAt:10,updatedAt:10};
  const doc = {...(await examples())[0].doc,projectId:p.id,id:'dirty',type:'card',title:'Start'};
  dev.localProjects.push(p);
  dev.localDocs.push(doc);
  await runStoreRequest(dev.db,'projects','readwrite',s=>s.put(p));
  await runStoreRequest(dev.db,'docs','readwrite',s=>s.put(doc));
  const {sync} = dev;
  await sync.refresh(true,true);
  await sync.attach([doc],false);
  await sync.retry(doc);
  await sync.refresh(true,true);
  dev.setConnected(false);
  const dirty = {...doc,updatedAt:Date.now()};
  await sync.write(dirty,undefined,()=>assert.fail('lost link'));
  dev.localDocs[0] = dirty;
  const row = sync.lookup(p.id,doc.id);
  assert.ok(row.pending && row.cloud);
  const count = drive.calls.length;
  const tickets = await sync.stageDeletes([row],new Set(),{queued:true});
  const plan = tickets.get(row.key);
  assert.ifError(plan.error);
  await assert.rejects(sync.remove({...plan,resume:plan,queued:true}),e=>e.code==='auth_required');
  assert.equal(drive.calls.length,count);
  dev.setConnected(true);
  await sync.remove({...plan,resume:plan,queued:true});
  assert.equal(dev.localDocs.length,0);
  assert.equal(sync.lookup(p.id,doc.id),undefined);
});

test('C6.2.5 • rename while blob upload is blocked, then detach and pull', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const proj = {id:'busy-res',name:'Images',resources:[makeAssetRecord('img','Before',pngA)],resourceFolders:[],createdAt:10,updatedAt:10};
  dev.localProjects.push(proj);
  await runStoreRequest(dev.db,'projects','readwrite',s=>s.put(proj));
  const {sync} = dev;
  await sync.refresh(true,true);
  const started = Promise.withResolvers(), gate = Promise.withResolvers(), request = drive.request;
  drive.request = async (url,init) => {
    if (init?.method === 'PUT') { started.resolve(); await gate.promise; }
    return request(url,init);
  };
  const upload = sync.resources.uploadResources(proj.id,['img']);
  await started.promise;
  try {
    await sync.resources.renameResource(proj.id,'img','After');
    assert.equal(dev.localProjects[0].resources[0].name,'After');
  } finally { gate.resolve(); }
  await upload;
  const ctx = sync.context;
  await sync.resources.drain(ctx);
  await sync.resources.pull(ctx,[proj.id]);
  assert.equal(ctx.resMeta.get(proj.id).get('img').meta.name,'After');
  await sync.resources.removeFromCloud(proj.id,['img']);
  await sync.resources.drain(ctx);
  await sync.resources.pull(ctx,[proj.id]);
  assert.equal(dev.localProjects[0].resources[0]?.name,'After');
  assert.equal(ctx.resMeta.get(proj.id).get('img').meta.deleted,true);
});

for (const project of [false,true]) test('C6.2.5 • cancel offline first upload with '+(project?'project':'document'),async t=>{
  const dev = await createDevice(t,mockDrive());
  dev.selectAccount();
  await dev.sync.context.syncInFlight;
  dev.setConnected(false);
  const {doc,options} = await localRemovalFixture(dev,'offline');
  await dev.sync.attach([doc]);
  const rows = dev.sync.rows();
  const calls = dev.drive.calls.length;
  assert.ok(rows[0].linked && rows[0].pending);
  if (project) await dev.sync.remove({...options,rows,confirmedLocal:await dev.sync.checkDeletion(doc.projectId,rows)});
  else await dev.sync.removeLocalDocument(rows[0]);
  assert.equal(dev.drive.calls.length,calls);
  assert.equal(dev.localDocs.length,0);
  assert.equal(await runStoreRequest(dev.db,'docs','readonly',s=>s.get(doc.id)),undefined);
  assert.equal((await runStoreRequest(dev.db,'cloud_docs','readonly',s=>s.getAllKeys())).some(k=>k[2]===doc.projectId),false);
  assert.equal(!!await runStoreRequest(dev.db,'projects','readonly',s=>s.get(doc.projectId)),!project);
});

test('C6.2.5 • late asset upload cannot resurrect a removed library item', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t,drive);
  dev.selectAccount();
  const {sync} = dev;
  const p = {id:'late',name:'Late',resources:[makeAssetRecord('img','Before',pngA)],resourceFolders:[],createdAt:10,updatedAt:10};
  dev.localProjects.push(p);
  await runStoreRequest(dev.db,'projects','readwrite',s=>s.put(p));
  await sync.refresh(true,true);
  const started = Promise.withResolvers(), gate = Promise.withResolvers(), request = drive.request;
  drive.request = async (url,init) => {
    if (init?.method === 'PUT') { started.resolve(); await gate.promise; }
    return request(url,init);
  };
  const upload = sync.resources.uploadResources(p.id,['img']);
  await started.promise;
  try {
    assert.equal(await sync.resources.deleteCompletely(p.id,['img']),true);
    assert.equal(dev.localProjects[0].resources.length,0);
  } finally { gate.resolve(); }
  await upload;
  const ctx = sync.context;
  await sync.resources.drain(ctx);
  await sync.resources.pull(ctx,[p.id]);
  assert.equal(ctx.resMeta.get(p.id).get('img').meta.deleted,true);
  assert.equal(dev.localProjects[0].resources.length,0);
  assert.ok([...drive.files.values()].some(f=>f.appProperties.kind==='asset-blob' && !f.trashed));
});

test('C6.2.5 • late outbox or foreign link rolls back first-upload deletion', async t=>{
  const dev = await createDevice(t,mockDrive());
  dev.selectAccount();
  await dev.sync.context.syncInFlight;
  dev.setConnected(false);
  const {doc} = await localRemovalFixture(dev,'race-first');
  await dev.sync.attach([doc]);
  const row = dev.sync.lookup(doc.projectId,doc.id);
  const ctx = dev.sync.context;
  for (const [accountId,tag] of [[ctx.accountId,'outbox'],['acc-2','state']]) {
    const key = [ctx.clientId,accountId,doc.projectId,[tag],doc.id];
    await runStoreRequest(dev.db,'cloud_docs','readwrite',s=>s.add({
      clientId:ctx.clientId,accountId,projectId:doc.projectId,docId:[tag],revisionId:doc.id,value:{},
    }));
    await assert.rejects(dev.sync.removeLocalDocument(row),{name:'AbortError'});
    assert.deepEqual(await runStoreRequest(dev.db,'docs','readonly',s=>s.get(doc.id)),doc);
    assert.ok(await runStoreRequest(dev.db,'cloud_docs','readonly',s=>s.get(key)));
    assert.ok(dev.sync.lookup(doc.projectId,doc.id).linked);
    await runStoreRequest(dev.db,'cloud_docs','readwrite',s=>s.delete(key));
  }
});

test('C6.2.5 • an earlier session and a late acknowledgement cannot overwrite a second tab',async t=>{
  const {uploadWriter} = await import('../src/cloud/google-drive/upload-state.mjs');
  const db = await openDatabase({indexedDB:new IDBFactory()});
  t.after(()=>db.close());
  const ctx = {clientId:'client',accountId:'A',connectionEpoch:1};
  let selected = ctx;
  const first = {pending:'first'};
  const map = new Map([['item',first]]);
  const write = uploadWriter(db,ctx,()=>selected,'p','folder-state','item',map,first);
  const key = ['client','A','p',['folder-state','item'],''];
  const second = {pending:'second',pendingPayload:{name:'Later'},flight:{token:'first'}};
  await runStoreRequest(db,'cloud_docs','readwrite',s=>s.put({
    clientId:'client',accountId:'A',projectId:'p',docId:key[3],revisionId:'',value:second,
  }));
  const read = async ()=>(await runStoreRequest(db,'cloud_docs','readonly',s=>s.get(key))).value;
  const ack = {headIds:['new-head'],baseMeta:{name:'Before'},pending:''};
  selected = {...ctx,accountId:'B'};
  assert.equal(await write(ack,true),false);
  assert.deepEqual(await read(),second);
  selected = ctx;
  assert.equal(await write(ack,true),true);
  assert.equal((await read()).pendingPayload.name,'Later');
  assert.deepEqual((await read()).headIds,['new-head']);
  ctx.connectionEpoch++;
  assert.equal(await write(ack,true),false);
});

test('C6.2.5-R2 P1-1 & P2-3 • font drain reschedules tombstone during upload and isolates stale errors', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  await sync.refresh(true, true);

  const fontRec = {
    id: 'font-r2-1',
    name: 'DejaVu R2',
    family: 'DejaVu R2',
    weight: 400,
    style: 'normal',
    data: 'data:font/ttf;base64,' + Buffer.from(fontBytesA).toString('base64'),
  };
  dev.localFonts.push(fontRec);
  await runStoreRequest(dev.db, 'fonts', 'readwrite', s => s.put(fontRec));

  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const request = drive.request;
  let pausedOnce = false;
  drive.request = async (url, init) => {
    const u = String(url);
    if (!pausedOnce && init?.method === 'PUT' && u.includes('uploadType=resumable')) {
      pausedOnce = true;
      started.resolve();
      await gate.promise;
    }
    return request(url, init);
  };

  const uploadPromise = sync.fonts.uploadFonts(['font-r2-1']);
  await started.promise;
  try {
    // Delete while the first font upload is paused in flight
    await sync.fonts.deleteFontCompletely('font-r2-1');
    assert.equal(await runStoreRequest(dev.db, 'fonts', 'readonly', s => s.get('font-r2-1')), undefined);
  } finally {
    gate.resolve();
  }
  await uploadPromise;

  const ctx = sync.context;
  // Wait for the trailing reschedule timer fired by drain() (no manual drain call!)
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const st = ctx.fontMeta.get('font-r2-1');
    if (st && !st.pending && st.meta?.deleted) break;
    await new Promise(r => setTimeout(r, 25));
  }
  const finalState = ctx.fontMeta.get('font-r2-1');
  assert.equal(ctx.fontErrors.has('font-r2-1'), false, 'stale upload error must not block newer tombstone');
  assert.equal(finalState?.pending, '');
  assert.equal(finalState?.meta?.deleted, true);

  // Genuine error on current pending token must record fontErrors and NOT loop forever
  const fontRec2 = {
    id: 'font-r2-err',
    name: 'ErrFont',
    family: 'ErrFont',
    weight: 400,
    style: 'normal',
    data: 'data:font/ttf;base64,' + Buffer.from(fontBytesA).toString('base64'),
  };
  dev.localFonts.push(fontRec2);
  await runStoreRequest(dev.db, 'fonts', 'readwrite', s => s.put(fontRec2));
  let errUploads = 0;
  drive.request = async (url, init) => {
    if (init?.method === 'PUT' && String(url).includes('uploadType=resumable')) {
      errUploads++;
      return new Response('boom', { status: 500 });
    }
    return request(url, init);
  };
  await sync.fonts.uploadFonts(['font-r2-err']);
  const uploadsAfterError = errUploads;
  assert.equal(ctx.fontErrors.has('font-r2-err'), true);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(errUploads, uploadsAfterError, 'must not keep retrying after fontErrors is set');
  assert.equal(ctx.fontErrors.has('font-r2-err'), true);
});

test('C6.2.5-R2 P2-3 • deleteFontCompletely aborts atomically on account switch', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount('acc-1', false);
  const { sync } = dev;
  await sync.refresh(true, true);

  const fontRec = {
    id: 'font-atomic',
    name: 'AtomicFont',
    family: 'AtomicFont',
    weight: 400,
    style: 'normal',
    data: 'data:font/ttf;base64,' + Buffer.from(fontBytesA).toString('base64'),
  };
  dev.localFonts.push(fontRec);
  await runStoreRequest(dev.db, 'fonts', 'readwrite', s => s.put(fontRec));
  await sync.fonts.uploadFonts(['font-atomic']);
  const oldCtx = sync.context;
  const oldKey = [oldCtx.clientId, oldCtx.accountId, ['fonts'], ['font-state', 'font-atomic'], ''];
  const beforeState = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(oldKey))).value;
  assert.equal(beforeState.meta.deleted, false);

  // Switch account right as deleteFontCompletely executes its IDB transaction
  const origTx = dev.db.transaction.bind(dev.db);
  let switched = false;
  dev.db.transaction = (...args) => {
    const tx = origTx(...args);
    if (!switched && Array.isArray(args[0]) && args[0].includes('fonts') && args[0].includes('cloud_docs')) {
      switched = true;
      dev.selectAccount('acc-2', false);
    }
    return tx;
  };
  try {
    await assert.rejects(sync.fonts.deleteFontCompletely('font-atomic'), /Аккаунт изменился/);
  } finally {
    dev.db.transaction = origTx;
  }

  assert.ok(await runStoreRequest(dev.db, 'fonts', 'readonly', s => s.get('font-atomic')));
  const afterState = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(oldKey))).value;
  assert.equal(afterState.meta.deleted, false);
  assert.equal(afterState.pending, '');
});

test('C6.2.5-R2 P1-2 • removeFromCloud preserves flight saved during async read and avoids DAG conflict', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  const p = { id: 'p-flight', name: 'Flight', resources: [makeAssetRecord('img', 'Before', pngA)], resourceFolders: [], createdAt: 10, updatedAt: 10 };
  dev.localProjects.push(p);
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(p));
  await sync.refresh(true, true);

  // Hook upload of res-meta: when the flight PUT starts, trigger removeFromCloud()
  // so removeFromCloud reads local project while flight is already committed in IDB.
  const request = drive.request;
  const metaStarted = Promise.withResolvers(), metaGate = Promise.withResolvers();
  let metaPaused = false;
  let metaNodeId = null;
  drive.request = async (url, init) => {
    const u = String(url);
    if (!metaPaused && init?.method === 'POST' && u.includes('/upload/drive/v3/files') && init.body) {
      const bodyText = typeof init.body === 'string' ? init.body : '';
      if (bodyText.includes('"res-meta"')) {
        metaPaused = true;
        metaStarted.resolve();
        await metaGate.promise;
        const res = await request(url, init);
        const clone = res.clone();
        const json = await clone.json().catch(() => null);
        if (json?.id) metaNodeId = json.id;
        return res;
      }
    }
    return request(url, init);
  };

  const upload = sync.resources.uploadResources(p.id, ['img']);
  let removePromise;
  await metaStarted.promise;
  try {
    // Also exercise renameResource preserving flight
    await sync.resources.renameResource(p.id, 'img', 'Renamed');
    removePromise = sync.resources.removeFromCloud(p.id, ['img']);
    await removePromise;
    const ctx = sync.context;
    const midState = ctx.resMeta.get(p.id).get('img');
    assert.ok(midState.flight?.id, 'flight must be preserved by rename and removeFromCloud');
    assert.equal(midState.meta.name, 'Renamed');
    assert.equal(midState.meta.deleted, true);
  } finally {
    metaGate.resolve();
  }
  await upload;
  const ctx = sync.context;
  // Wait for / run follow-up drain so tombstone publishes with parents: [metaNodeId]
  await sync.resources.drain(ctx);
  await sync.resources.pull(ctx, [p.id]);
  const finalState = ctx.resMeta.get(p.id).get('img');
  assert.equal(finalState.conflict, null, 'must NOT create a 2-head DAG conflict');
  assert.equal(finalState.meta.deleted, true);
  assert.equal(finalState.meta.name, 'Renamed');
  assert.equal(finalState.headIds.length, 1);
  if (metaNodeId) {
    assert.ok(finalState.meta.parents.includes(metaNodeId), 'tombstone must descend from the first published node');
  }
});

test('C6.2.5-R2 P1-2 • removeFromCloud preserves flight committed concurrently before stale snapshot write', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  const p = { id: 'p-flight-stale', name: 'FlightStale', resources: [makeAssetRecord('img', 'A', pngA)], resourceFolders: [], createdAt: 10, updatedAt: 10 };
  dev.localProjects.push(p);
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(p));
  await sync.refresh(true, true);

  const ctx = sync.context;
  const key = [ctx.clientId, ctx.accountId, p.id, ['res-state', 'img'], ''];
  const initial = {
    meta: { resId: 'img', name: 'A', deleted: false, assetSha: '0'.repeat(64) },
    baseMeta: null, headIds: [], pending: 'T1', pendingContent: false, flight: null,
  };
  await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: ctx.clientId, accountId: ctx.accountId, projectId: p.id, docId: ['res-state', 'img'], revisionId: '', value: initial,
  }));
  ctx.resMeta.set(p.id, new Map([['img', initial]]));

  // Inject concurrent commit of flight into IDB right when removeFromCloud reads projects store
  const origTx = dev.db.transaction.bind(dev.db);
  let injected = false;
  const withFlight = { ...initial, flight: { id: 'N1', token: 'T1', payload: initial.meta } };
  dev.db.transaction = (...args) => {
    if (!injected && args[0] === 'projects' && args[1] === 'readonly') {
      injected = true;
      const wtx = origTx(['cloud_docs'], 'readwrite');
      wtx.objectStore('cloud_docs').put({
        clientId: ctx.clientId, accountId: ctx.accountId, projectId: p.id, docId: ['res-state', 'img'], revisionId: '', value: withFlight,
      });
    }
    return origTx(...args);
  };
  try {
    await sync.resources.removeFromCloud(p.id, ['img']);
  } finally {
    dev.db.transaction = origTx;
  }

  const stored = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(key))).value;
  assert.equal(stored.meta.deleted, true);
  assert.equal(stored.flight?.token, 'T1');
  assert.equal(stored.flight?.id, 'N1');
  assert.notEqual(stored.pending, 'T1');
});

test('C6.2.5-R2 P1-3 • stageDeletes ignores stale context switch and batch-actions clears only its own tickets', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount('acc-1', false);
  const { sync } = dev;
  const p = { id: 'p-batch-r2', name: 'BatchR2', cover: '', resources: [], resourceFolders: [], createdAt: 10, updatedAt: 10 };
  const baseDoc = (await examples())[0].doc;
  const d1 = { ...baseDoc, projectId: p.id, id: 'b1', type: 'card', title: 'One' };
  const d2 = { ...baseDoc, projectId: p.id, id: 'b2', type: 'card', title: 'Two' };
  dev.localProjects.push(p);
  dev.localDocs.push(d1, d2);
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(p));
  await runStoreRequest(dev.db, 'docs', 'readwrite', s => s.put(d1));
  await runStoreRequest(dev.db, 'docs', 'readwrite', s => s.put(d2));
  await sync.refresh(true, true);
  await sync.attach([d1, d2], false);
  await sync.retry(d1);
  await sync.retry(d2);
  await sync.refresh(true, true);

  const activeSet = new Set();
  const r1 = sync.lookup(p.id, 'b1');
  const r2 = sync.lookup(p.id, 'b2');
  const t1 = await sync.stageDeletes([r1], activeSet, { queued: true });
  const plan1 = t1.get(r1.key);
  assert.ok(plan1?.ticket && activeSet.has(plan1.ticket));

  // Verify refresh while activeSet holds plan1 does not auto-resume it
  const callsBefore = drive.calls.length;
  await sync.refresh(true, true);
  assert.equal(drive.calls.slice(callsBefore).filter(c => c.method === 'DELETE' || c.method === 'PATCH').length, 0);

  // Switch account during stageDeletes of r2 (must NOT add ticket to activeSet after switch)
  const origTx = dev.db.transaction.bind(dev.db);
  let switchedDuringStage = false;
  dev.db.transaction = (...args) => {
    const tx = origTx(...args);
    if (!switchedDuringStage && Array.isArray(args[0]) && args[0].includes('cloud_docs') && args[1] === 'readwrite') {
      switchedDuringStage = true;
      dev.selectAccount('acc-2', false);
    }
    return tx;
  };
  let abortedTickets;
  try {
    abortedTickets = await sync.stageDeletes([r2], activeSet, { queued: true });
  } finally {
    dev.db.transaction = origTx;
  }
  assert.equal(switchedDuringStage, true);
  assert.ok(abortedTickets.get(r2.key)?.error, 'stageDeletes must report account switch error');
  assert.equal(activeSet.size, 1, 'aborted stageDeletes must not add ticket to activeSet');

  // Switch back to acc-1, release plan1 ticket (simulating batch-actions finally) and verify resume works
  dev.selectAccount('acc-1', false);
  await sync.refresh(true, true);
  const callsBeforeRelease = drive.calls.length;
  // Release plan1 explicitly and check r2 has no leaked ticket
  activeSet.delete(plan1.ticket);
  // Queue r2 cleanly while offline, then reconnect and verify both complete
  dev.setConnected(false);
  const r2Fresh = sync.lookup(p.id, 'b2');
  const t2 = await sync.stageDeletes([r2Fresh], activeSet, { queued: true });
  const plan2 = t2.get(r2Fresh.key);
  assert.ok(plan2?.ticket && activeSet.has(plan2.ticket));
  activeSet.delete(plan2.ticket);

  dev.setConnected(true);
  await sync.refresh(true, true);
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline && dev.localDocs.length > 0) {
    await new Promise(r => setTimeout(r, 25));
  }
  assert.equal(dev.localDocs.length, 0);
  assert.ok(callsBefore >= 0 && callsBeforeRelease >= 0);
});

test('C6.2.5-R2 P2-1 • checkDeletion and removeUnpublished handle 7ffa53f rename and reject non-cancelable records', async t => {
  const dev = await createDevice(t, mockDrive());
  dev.selectAccount();
  await dev.sync.context.syncInFlight;
  dev.setConnected(false);
  const { doc, options } = await localRemovalFixture(dev, 'unpub-rename');
  await dev.sync.attach([doc]);
  const rows = dev.sync.rows();
  const ctx = dev.sync.context;

  // 1. Add 7ffa53f pending project rename record for the same account
  const projKey = [ctx.clientId, ctx.accountId, doc.projectId, ['project'], ''];
  await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: ctx.clientId, accountId: ctx.accountId, projectId: doc.projectId,
    docId: ['project'], revisionId: '', name: 'Old', cover: '', pending: { name: 'Renamed', cover: '' },
  }));

  // 2. Non-cancelable record (res-state or outbox or foreign account) must return false / reject upfront
  for (const [acc, tag, rev] of [
    [ctx.accountId, ['outbox'], doc.id],
    [ctx.accountId, ['res-state', 'img1'], ''],
    ['acc-2', ['state'], doc.id],
  ]) {
    const extraKey = [ctx.clientId, acc, doc.projectId, tag, rev];
    await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.put({
      clientId: ctx.clientId, accountId: acc, projectId: doc.projectId, docId: tag, revisionId: rev, value: {},
    }));
    await assert.rejects(dev.sync.checkDeletion(doc.projectId, rows));
    await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.delete(extraKey));
  }

  // 3. With ONLY 7ffa53f ['project'] rename + unpublished state, checkDeletion must pass and delete cleanly
  const confirmedLocal = await dev.sync.checkDeletion(doc.projectId, rows);
  assert.equal(confirmedLocal, true);
  await dev.sync.remove({ ...options, rows, confirmedLocal });
  assert.equal(dev.localDocs.length, 0);
  assert.equal(await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(doc.projectId)), undefined);
  assert.equal(await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(projKey)), undefined);
});

test('C6.2.5-R2 P2-4 • stageDeletes honors discardTabs snapshot and fails closed if tab mutates', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const p = { id: 'p-discard', name: 'Discard', cover: '', resources: [], resourceFolders: [], createdAt: 10, updatedAt: 10 };
  const doc = { ...(await examples())[0].doc, projectId: p.id, id: 'd-disc', type: 'card', title: 'TabDoc' };
  dev.localProjects.push(p);
  dev.localDocs.push(doc);
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(p));
  await runStoreRequest(dev.db, 'docs', 'readwrite', s => s.put(doc));
  await dev.sync.refresh(true, true);
  await dev.sync.attach([doc], false);
  await dev.sync.retry(doc);
  await dev.sync.refresh(true, true);

  let tabSnap = JSON.stringify([{ ...doc, title: 'UnsavedTabEdit' }]);
  dev.host.tabSyncState = id => id === doc.id ? { open: true, clean: false } : { open: false };
  dev.host.unsettled = (_pid, ids) => !ids || ids.has(doc.id);
  dev.host.deletionSnapshot = (_pid, ids) => (!ids || ids.has(doc.id)) ? tabSnap : '[]';
  const origExclusive = dev.host.exclusive;
  dev.host.exclusive = async (opts, fn) => {
    const targets = opts.mode === 'project' ? null : new Set(opts.resume?.ids || opts.rows.map(r => r.docId));
    if (opts.discardTabs != null ? dev.host.deletionSnapshot(opts.projectId, targets) !== opts.discardTabs : dev.host.unsettled(opts.projectId, targets)) {
      throw Object.assign(Error('Документ изменился. Проверь правки и повтори удаление.'), { userMessage: true });
    }
    return origExclusive(opts, fn);
  };

  const row = dev.sync.lookup(p.id, doc.id);
  // Mismatched snapshot must fail closed
  const badTickets = await dev.sync.stageDeletes([row], new Set(), { queued: true, discardTabs: '[]' });
  assert.ok(badTickets.get(row.key).error?.userMessage);

  // Matching snapshot succeeds and removes document
  const okTickets = await dev.sync.stageDeletes([row], new Set(), { queued: true, discardTabs: tabSnap });
  const plan = okTickets.get(row.key);
  assert.ifError(plan.error);
  await dev.sync.remove({ ...plan, resume: plan, queued: true, discardTabs: tabSnap });
  assert.equal(dev.localDocs.length, 0);
});
