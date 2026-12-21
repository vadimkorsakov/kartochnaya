import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setMaxListeners } from 'node:events';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { workspaceSync } from '../src/cloud/google-drive/workspace-sync.mjs';
import { reconcilePostCommitTabConflict, signature } from '../src/cloud/google-drive/linked-local.mjs';
import { restoreHistoricalVersion } from '../src/cloud/google-drive/revision-restore.mjs';
import { removeUnpublished } from '../src/cloud/google-drive/lifecycle.mjs';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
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
const pngC = createSyntheticPng({ width: 24, height: 24, background: [60, 190, 110, 255] });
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

async function createDevice(t, drive, {
  clientId = 'c625r4-client',
  accountId = 'acc-1',
  name = 'Owner',
  dbInstance = null,
  locksInstance = null,
} = {}) {
  const storage = makeMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  if (!globalThis.navigator?.locks) {
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: true, locks: locksInstance || lockManager() },
      configurable: true,
    });
  }
  const db = dbInstance || await openDatabase({ indexedDB: new IDBFactory() });
  if (!dbInstance) t.after(() => db.close());

  let status = 'connected';
  const makeSession = accId => ({
    view: () => ({ accountId: accId, clientId, status, message: status === 'expired' ? '401' : '' }),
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
  const accountsMap = new Map([
    [accountId, { id: accountId, name, session: makeSession(accountId) }],
    ['acc-2', { id: 'acc-2', name: 'Other', session: makeSession('acc-2') }],
  ]);
  const manager = {
    get: id => accountsMap.get(id) || null,
    list: () => [...accountsMap.values()],
    view: () => ({ clientId, accounts: [...accountsMap.values()] }),
    reconnect: async () => {
      status = 'connected';
      accountsMap.set(accountId, { id: accountId, name, session: makeSession(accountId) });
    },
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
    ensureLocalProject: async projectId => {
      let p = localProjects.find(x => x.id === projectId);
      if (!p) {
        p = { id: projectId, name: projectId, cover: '', resources: [], resourceFolders: [], createdAt: 10, updatedAt: 10 };
        localProjects.push(p);
        await runStoreRequest(db, 'projects', 'readwrite', s => s.put(p));
      }
      return p;
    },
    removed: res => {
      removedPlans.push(res.plan);
      if (res.plan.mode === 'project') {
        const idx = localProjects.findIndex(p => p.id === res.plan.projectId);
        if (idx >= 0) localProjects.splice(idx, 1);
      }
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
      storage.setItem('kartochnaya-drive-workspace-v1', JSON.stringify({ clientId, accountId: id, auto }));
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

function makeFontRecord(id, family = 'DejaVu R4', bytes = fontBytesA) {
  return {
    id,
    name: family,
    family,
    weight: 400,
    style: 'normal',
    signature: sha256Hex(bytes),
    data: 'data:font/ttf;base64,' + Buffer.from(bytes).toString('base64'),
  };
}

// ---------- P0-1 ----------

test('C6.2.5-R4 P0-1 • unpublished project deletion rejects when a resource is duplicated after checkDeletion', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  await dev.sync.context.syncInFlight;
  dev.setConnected(false);

  const pid = 'p0-1-unpub';
  const baseDoc = (await examples())[0].doc;
  const doc = { ...baseDoc, projectId: pid, id: 'd-unpub', type: 'card', title: 'Draft' };
  const proj = {
    id: pid, name: 'Unpub', cover: '',
    resources: [makeAssetRecord('res-1', 'Orig', pngA)],
    resourceFolders: [], createdAt: 10, updatedAt: 10,
  };
  dev.localProjects.push(proj);
  dev.localDocs.push(doc);
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(proj)));
  await runStoreRequest(dev.db, 'docs', 'readwrite', s => s.put(structuredClone(doc)));
  await dev.sync.attach([doc]);

  const rows = dev.sync.rows();
  const confirmedLocal = await dev.sync.checkDeletion(pid, rows);
  assert.equal(confirmedLocal, true);

  // Duplicate resource concurrently right after confirmation and before/during remove
  const dupId = await dev.sync.resources.duplicateResource(pid, 'res-1');
  assert.ok(dupId);

  const storedBefore = await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(pid));
  assert.equal(storedBefore.resources.length, 2);

  await assert.rejects(
    dev.sync.remove({ mode: 'project', projectId: pid, rows, confirmedLocal }),
    err => err.name === 'AbortError' && err.code === 'cloud_versions_changed' && err.userMessage === true,
  );

  const storedAfter = await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(pid));
  assert.ok(storedAfter, 'project must be preserved after concurrent resource duplication');
  assert.equal(storedAfter.resources.length, 2, 'both original and duplicated resources must survive');
  assert.ok(await runStoreRequest(dev.db, 'docs', 'readonly', s => s.get(doc.id)), 'doc must survive');
});

test('C6.2.5-R4 P0-1 • purely local project deletion rejects when a resource is added after checkDeletion', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount('');

  const pid = 'p0-1-local';
  const baseDoc = (await examples())[0].doc;
  const doc = { ...baseDoc, projectId: pid, id: 'd-local', type: 'card', title: 'Local' };
  const proj = {
    id: pid, name: 'LocalOnly', cover: '',
    resources: [makeAssetRecord('res-1', 'Orig', pngA)],
    resourceFolders: [], createdAt: 10, updatedAt: 10,
  };
  dev.localProjects.push(proj);
  dev.localDocs.push(doc);
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(proj)));
  await runStoreRequest(dev.db, 'docs', 'readwrite', s => s.put(structuredClone(doc)));

  const rows = dev.sync.rows();
  const confirmedLocal = await dev.sync.checkDeletion(pid, rows);
  assert.equal(confirmedLocal, true);

  await dev.sync.resources.duplicateResource(pid, 'res-1');
  assert.equal((await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(pid))).resources.length, 2);

  await assert.rejects(
    dev.sync.remove({ mode: 'project', projectId: pid, rows, confirmedLocal }),
    err => ['cloud_versions_changed', 'metadata_changed'].includes(err.code) && err.userMessage === true,
  );

  const storedAfter = await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(pid));
  assert.ok(storedAfter, 'purely local project must be preserved');
  assert.equal(storedAfter.resources.length, 2);
});

// ---------- P0-2 ----------

test('C6.2.5-R4 P0-2 • renameResource does not overwrite concurrently inserted sibling resource in projects', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  const pid = 'p0-2-rename';
  const p = {
    id: pid, name: 'Atomic', cover: '',
    resources: [makeAssetRecord('res-a', 'Before', pngA)],
    resourceFolders: [], createdAt: 10, updatedAt: 10,
  };
  dev.localProjects.push(structuredClone(p));
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(p)));
  await sync.refresh(true, true);
  await sync.resources.uploadResources(pid, ['res-a']);

  // Inject concurrent insert of res-b into IDB projects right before renameResource's readwrite transaction
  const origTx = dev.db.transaction.bind(dev.db);
  let injected = false;
  dev.db.transaction = (...args) => {
    const stores = Array.isArray(args[0]) ? args[0] : [args[0]];
    if (!injected && stores.includes('projects') && args[1] === 'readwrite') {
      injected = true;
      const wtx = origTx(['projects'], 'readwrite');
      const store = wtx.objectStore('projects');
      const g = store.get(pid);
      g.onsuccess = () => {
        const cur = g.result;
        cur.resources.push(makeAssetRecord('res-b', 'Unique', pngB));
        store.put(cur);
      };
    }
    return origTx(...args);
  };
  try {
    await sync.resources.renameResource(pid, 'res-a', 'After');
  } finally {
    dev.db.transaction = origTx;
  }
  assert.equal(injected, true);
  const stored = await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(pid));
  assert.deepEqual(
    stored.resources.map(r => [r.id, r.name]).sort(),
    [['res-a', 'After'], ['res-b', 'Unique']],
    'concurrently added resource must not be lost during renameResource',
  );
});

test('C6.2.5-R4 P0-2 • concurrent renameResource and reorderResources keep projects and cloud_docs consistent', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  const pid = 'p0-2-rename-reorder';
  const p = {
    id: pid, name: 'Consistent', cover: '',
    resources: [makeAssetRecord('res-a', 'Before', pngA, null, 'A1')],
    resourceFolders: [], createdAt: 10, updatedAt: 10,
  };
  dev.localProjects.push(structuredClone(p));
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(p)));
  await sync.refresh(true, true);
  await sync.resources.uploadResources(pid, ['res-a']);

  await Promise.all([
    sync.resources.renameResource(pid, 'res-a', 'After'),
    sync.resources.reorderResources(pid, [{ id: 'res-a', sortOrder: 'Z1' }]),
  ]);

  const storedProj = await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(pid));
  const resItem = storedProj.resources.find(r => r.id === 'res-a');
  const ctx = sync.context;
  const resState = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get([ctx.clientId, ctx.accountId, pid, ['res-state', 'res-a'], '']))).value;

  assert.equal(resItem.name, 'After');
  assert.equal(resItem.sortOrder, 'Z1');
  assert.equal(resState.meta.name, resItem.name, 'cloud_docs name must match projects name');
  assert.equal(resState.meta.sortOrder, resItem.sortOrder, 'cloud_docs sortOrder must match projects sortOrder');
});

test('C6.2.5-R4 P0-2 • moveResources, createFolder, renameFolder, moveFolder preserve concurrent sibling resource', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  const pid = 'p0-2-ops';
  const p = {
    id: pid, name: 'Ops', cover: '',
    resources: [makeAssetRecord('res-a', 'A', pngA)],
    resourceFolders: [{ id: 'f-1', name: 'Folder1', parentId: null, createdAt: 10 }],
    createdAt: 10, updatedAt: 10,
  };
  dev.localProjects.push(structuredClone(p));
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(p)));
  await sync.refresh(true, true);
  await sync.resources.uploadProjectResources(pid);

  const runWithSiblingInsert = async (siblingId, fn) => {
    const origTx = dev.db.transaction.bind(dev.db);
    let injected = false;
    dev.db.transaction = (...args) => {
      const stores = Array.isArray(args[0]) ? args[0] : [args[0]];
      if (!injected && stores.includes('projects') && args[1] === 'readwrite') {
        injected = true;
        const wtx = origTx(['projects'], 'readwrite');
        const store = wtx.objectStore('projects');
        const g = store.get(pid);
        g.onsuccess = () => {
          const cur = g.result;
          if (!cur.resources.some(r => r.id === siblingId)) {
            cur.resources.push(makeAssetRecord(siblingId, siblingId, pngC));
            store.put(cur);
          }
        };
      }
      return origTx(...args);
    };
    try {
      await fn();
    } finally {
      dev.db.transaction = origTx;
    }
    const stored = await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(pid));
    assert.ok(stored.resources.some(r => r.id === siblingId), `${siblingId} must survive`);
  };

  await runWithSiblingInsert('sib-move', () => sync.resources.moveResources(pid, ['res-a'], 'f-1'));
  await runWithSiblingInsert('sib-create', () => sync.resources.createFolder(pid, { name: 'Folder2', syncToCloud: true }));
  await runWithSiblingInsert('sib-renf', () => sync.resources.renameFolder(pid, 'f-1', 'Folder1-Renamed'));
  const f2 = (await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(pid))).resourceFolders.find(f => f.name === 'Folder2');
  await runWithSiblingInsert('sib-movef', () => sync.resources.moveFolder(pid, f2.id, 'f-1'));
});

// ---------- P1-1 ----------

test('C6.2.5-R4 P1-1 • lost Drive response during initial resource upload reconciles cleanly with queued delete', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  const pid = 'p1-1-res';
  const p = {
    id: pid, name: 'LostRes', cover: '',
    resources: [makeAssetRecord('res-lost', 'Lost', pngA)],
    resourceFolders: [], createdAt: 10, updatedAt: 10,
  };
  dev.localProjects.push(structuredClone(p));
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(p)));
  await sync.refresh(true, true);

  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const origReq = drive.request.bind(drive);
  let dropMetaPut = true;
  let uploadedMetaId = null;

  drive.request = async (url, init) => {
    const u = String(url);
    if (dropMetaPut && init?.method === 'PUT' && u.includes('uploadType=resumable')) {
      const uploadId = new URL(u).searchParams.get('upload_id');
      const res = await origReq(url, init);
      if (drive.files.get(uploadId)?.appProperties?.kind === 'res-meta') {
        dropMetaPut = false;
        uploadedMetaId = uploadId;
        started.resolve();
        await gate.promise;
        // Simulate lost response after server actually persisted metadata
        throw new TypeError('Failed to fetch (lost response)');
      }
      return res;
    }
    return origReq(url, init);
  };

  const uploadPromise = sync.resources.uploadResources(pid, ['res-lost']);
  await started.promise;
  // User deletes while first metadata upload response is in-flight
  await sync.resources.deleteCompletely(pid, ['res-lost']);
  dev.setConnected(false);
  gate.resolve();
  await uploadPromise.catch(() => {});

  // Reconnect and drain
  dev.setConnected(true);
  drive.request = origReq;
  const ctx = sync.context;
  ctx.resErrors.clear();
  await sync.resources.drain(ctx);
  await sync.resources.drain(ctx);

  const st = ctx.resMeta.get(pid).get('res-lost');
  assert.equal(st.conflict, null, 'must NOT create fake delete-vs-edit conflict against own lost upload');
  assert.equal(st.meta.deleted, true, 'tombstone must win cleanly');
  assert.equal(st.pending, '', 'queue must be drained');
  assert.equal(st.headIds.length, 1, 'DAG must have a single head');
  assert.ok(uploadedMetaId);
  assert.ok(st.meta.parents.includes(uploadedMetaId), 'tombstone must descend from the persisted first upload node');
});

test('C6.2.5-R4 P1-1 • lost Drive response during initial font upload reconciles cleanly with queued delete', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  await sync.refresh(true, true);

  const fontRec = makeFontRecord('font-lost', 'LostFont');
  dev.localFonts.push(fontRec);
  await runStoreRequest(dev.db, 'fonts', 'readwrite', s => s.put(fontRec));

  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const origReq = drive.request.bind(drive);
  let dropMetaPut = true;
  let uploadedMetaId = null;

  drive.request = async (url, init) => {
    const u = String(url);
    if (dropMetaPut && init?.method === 'PUT' && u.includes('uploadType=resumable')) {
      const uploadId = new URL(u).searchParams.get('upload_id');
      const res = await origReq(url, init);
      if (drive.files.get(uploadId)?.appProperties?.kind === 'font-meta') {
        dropMetaPut = false;
        uploadedMetaId = uploadId;
        started.resolve();
        await gate.promise;
        throw new TypeError('Failed to fetch (lost response)');
      }
      return res;
    }
    return origReq(url, init);
  };

  const uploadPromise = sync.fonts.uploadFonts(['font-lost']);
  await started.promise;
  await sync.fonts.deleteFontCompletely('font-lost');
  dev.setConnected(false);
  gate.resolve();
  await uploadPromise.catch(() => {});

  dev.setConnected(true);
  drive.request = origReq;
  const ctx = sync.context;
  ctx.fontErrors.clear();
  await sync.fonts.drain(ctx);
  await sync.fonts.drain(ctx);

  const st = ctx.fontMeta.get('font-lost');
  assert.equal(st.conflict, null, 'must NOT create fake delete-vs-edit conflict for font');
  assert.equal(st.meta.deleted, true, 'font tombstone must win cleanly');
  assert.equal(st.pending, '');
  assert.equal(st.headIds.length, 1);
  assert.ok(uploadedMetaId);
  assert.ok(st.meta.parents.includes(uploadedMetaId), 'font tombstone must descend from persisted first node');
});

test('C6.2.5-R4 P1-1 • lost Drive response during initial folder upload reconciles cleanly with queued delete', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  const pid = 'p1-1-folder';
  const p = {
    id: pid, name: 'LostFolder', cover: '',
    resources: [],
    resourceFolders: [{ id: 'f-lost', name: 'LostF', parentId: null, createdAt: 10 }],
    createdAt: 10, updatedAt: 10,
  };
  dev.localProjects.push(structuredClone(p));
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(p)));
  await sync.refresh(true, true);

  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const origReq = drive.request.bind(drive);
  let dropMetaPut = true;
  let uploadedMetaId = null;

  drive.request = async (url, init) => {
    const u = String(url);
    if (dropMetaPut && init?.method === 'PUT' && u.includes('uploadType=resumable')) {
      const uploadId = new URL(u).searchParams.get('upload_id');
      const res = await origReq(url, init);
      if (drive.files.get(uploadId)?.appProperties?.kind === 'folder-meta') {
        dropMetaPut = false;
        uploadedMetaId = uploadId;
        started.resolve();
        await gate.promise;
        throw new TypeError('Failed to fetch (lost response)');
      }
      return res;
    }
    return origReq(url, init);
  };

  const uploadPromise = sync.resources.uploadProjectResources(pid);
  await started.promise;
  await sync.resources.deleteFolder(pid, 'f-lost');
  dev.setConnected(false);
  gate.resolve();
  await uploadPromise.catch(() => {});

  dev.setConnected(true);
  drive.request = origReq;
  const ctx = sync.context;
  ctx.folderErrors.clear();
  await sync.resources.drain(ctx);
  await sync.resources.drain(ctx);

  const st = ctx.folderMeta.get(pid).get('f-lost');
  assert.equal(st.conflict, null);
  assert.equal(st.meta.deleted, true);
  assert.equal(st.pending, '');
  assert.equal(st.headIds.length, 1);
  assert.ok(uploadedMetaId);
  assert.ok(st.meta.parents.includes(uploadedMetaId));
});

test('C6.2.5-R4 P1-1 • transient error during stale-flight metadata check preserves flight until next online drain', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  await sync.refresh(true, true);

  const fontRec = makeFontRecord('font-keep-flight', 'KeepFlight');
  dev.localFonts.push(fontRec);
  await runStoreRequest(dev.db, 'fonts', 'readwrite', s => s.put(fontRec));

  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const origReq = drive.request.bind(drive);
  let dropMetaPut = true;
  let uploadedMetaId = null;

  drive.request = async (url, init) => {
    const u = String(url);
    if (dropMetaPut && init?.method === 'PUT' && u.includes('uploadType=resumable')) {
      const uploadId = new URL(u).searchParams.get('upload_id');
      const res = await origReq(url, init);
      if (drive.files.get(uploadId)?.appProperties?.kind === 'font-meta') {
        dropMetaPut = false;
        uploadedMetaId = uploadId;
        started.resolve();
        await gate.promise;
        throw new TypeError('Failed to fetch');
      }
      return res;
    }
    return origReq(url, init);
  };

  const uploadPromise = sync.fonts.uploadFonts(['font-keep-flight']);
  await started.promise;
  await sync.fonts.deleteFontCompletely('font-keep-flight');
  dev.setConnected(false);
  gate.resolve();
  await uploadPromise.catch(() => {});

  // Fail metadata GET transiently on first reconnect attempt
  dev.setConnected(true);
  drive.request = async (url, init) => {
    if (init?.method !== 'POST' && String(url).includes('/drive/v3/files/' + uploadedMetaId)) {
      throw new TypeError('Transient network error');
    }
    return origReq(url, init);
  };
  const ctx = sync.context;
  ctx.fontErrors.clear();
  await sync.fonts.drain(ctx);
  assert.equal(ctx.fontMeta.get('font-keep-flight').flight?.id, uploadedMetaId, 'flight must stay preserved when metadata check fails');

  // Recover network and drain again -> must reconcile cleanly
  drive.request = origReq;
  ctx.fontErrors.clear();
  await sync.fonts.drain(ctx);
  const st = ctx.fontMeta.get('font-keep-flight');
  assert.equal(st.conflict, null);
  assert.equal(st.meta.deleted, true);
  assert.equal(st.headIds.length, 1);
  assert.ok(st.meta.parents.includes(uploadedMetaId));
});

// ---------- P1-2 ----------

test('C6.2.5-R4 P1-2 • reconcilePostCommitTabConflict rejects aborted signal, failed checkActive, and digest mismatch', async t => {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());
  const scope = { clientId: 'c-r4', accountId: 'acc-1' };
  const docId = 'doc-r4-p12';
  const projectId = 'proj-r4-p12';
  const baseDoc = (await examples())[0].doc;
  const restoredDoc = { ...baseDoc, id: docId, projectId, title: 'Restored' };
  const liveTabDoc = { ...baseDoc, id: docId, projectId, title: 'LiveEdit' };
  const committedState = {
    linked: true, dirty: false, pending: null, conflict: false, error: false,
    base: { revisionId: 'r-2' }, generation: 5, digest: signature(restoredDoc),
  };
  await runStoreRequest(db, 'docs', 'readwrite', s => s.put(structuredClone(restoredDoc)));
  await runStoreRequest(db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: scope.clientId, accountId: scope.accountId, projectId, docId: ['state'], revisionId: docId, value: committedState,
  }));

  // 1. Aborted signal must throw and leave IDB untouched
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    reconcilePostCommitTabConflict(db, scope, docId, liveTabDoc, committedState, { signal: aborted.signal }),
    { name: 'AbortError' },
  );
  assert.equal((await runStoreRequest(db, 'docs', 'readonly', s => s.get(docId))).title, 'Restored');

  // 2. Account switch (checkActive throws) must reject and leave IDB untouched
  await assert.rejects(
    reconcilePostCommitTabConflict(db, scope, docId, liveTabDoc, committedState, {
      checkActive: () => { throw Object.assign(Error('Аккаунт изменился.'), { accountChanged: true }); },
    }),
    /Аккаунт изменился/,
  );
  assert.equal((await runStoreRequest(db, 'docs', 'readonly', s => s.get(docId))).title, 'Restored');

  // 3. Digest mismatch even with matching generation must return null and leave IDB untouched
  const otherDoc = { ...baseDoc, id: docId, projectId, title: 'ExternalEdit' };
  await runStoreRequest(db, 'docs', 'readwrite', s => s.put(structuredClone(otherDoc)));
  const staleDigest = await reconcilePostCommitTabConflict(db, scope, docId, liveTabDoc, committedState, {
    expectedDocDigest: signature(restoredDoc),
  });
  assert.equal(staleDigest, null);
  assert.equal((await runStoreRequest(db, 'docs', 'readonly', s => s.get(docId))).title, 'ExternalEdit');
});

test('C6.2.5-R4 P1-2 • restoreHistoricalVersion catch does not mark conflict on newer generation or skipConflictMark', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  await sync.refresh(true, true);

  const projectId = 'proj-r4-rev';
  const docId = 'doc-r4-rev';
  const baseDoc = (await examples())[0].doc;
  const doc = { ...baseDoc, id: docId, projectId, title: 'V1' };
  const proj = { id: projectId, name: 'RevP', cover: '', resources: [], resourceFolders: [], createdAt: 10, updatedAt: 10 };
  dev.localProjects.push(structuredClone(proj));
  dev.localDocs.push(structuredClone(doc));
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(proj)));
  await runStoreRequest(dev.db, 'docs', 'readwrite', s => s.put(structuredClone(doc)));
  await sync.attach([doc]);
  await sync.retry(doc);
  await sync.refresh(true, true);

  // Create second revision (sync.write expects host.localDocs to still hold the previous confirmed doc)
  const docV2 = { ...doc, title: 'V2', updatedAt: Date.now() + 100 };
  await sync.write(docV2, new AbortController().signal, async () => {});
  dev.localDocs[0] = structuredClone(docV2);
  await sync.retry(docV2);
  await sync.refresh(true, true);

  const hist = await sync.inspectHistory(sync.lookup(projectId, docId));
  const headRev = hist.currentHead;
  const targetRev = hist.timeline.find(item => item.revisionId !== headRev?.revisionId);
  assert.ok(targetRev && headRev && targetRev.revisionId !== headRev.revisionId);

  const ctx = sync.context;
  const stateKey = [ctx.clientId, ctx.accountId, projectId, ['state'], docId];
  const origApply = dev.host.applyLinkedCloudUpdate;
  dev.host.applyLinkedCloudUpdate = async () => {
    // Advance IDB state to a newer generation while applyLocalDoc throws skipConflictMark
    const cur = await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(stateKey));
    await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.put({
      ...cur,
      value: { ...cur.value, generation: cur.value.generation + 10, conflict: false },
    }));
    throw Object.assign(Error('stale gen'), {
      localChangedDuringRestore: true,
      skipConflictMark: true,
      committedGeneration: cur.value.generation,
    });
  };
  try {
    await assert.rejects(
      sync.restoreRevision(sync.lookup(projectId, docId), {
        targetRevisionId: targetRev.revisionId,
        expectedHeadId: headRev.revisionId,
      }),
      /stale gen/,
    );
  } finally {
    dev.host.applyLinkedCloudUpdate = origApply;
  }
  const stored = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(stateKey))).value;
  assert.equal(stored.conflict, false, 'must NOT stamp conflict onto a newer generation');
});

// ---------- P1-3 ----------

test('C6.2.5-R4 P1-3 • two tabs removing device copy and cloud copy of a font never leave 0 accessible copies', async t => {
  const drive = mockDrive();
  const sharedDb = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => sharedDb.close());
  const sharedLocks = lockManager();

  const dev1 = await createDevice(t, drive, { dbInstance: sharedDb, locksInstance: sharedLocks });
  const dev2 = await createDevice(t, drive, { dbInstance: sharedDb, locksInstance: sharedLocks });
  dev1.selectAccount();
  dev2.selectAccount();
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true)]);

  const fontRec = makeFontRecord('font-two-tab', 'TwoTabFont');
  dev1.localFonts.push(structuredClone(fontRec));
  dev2.localFonts.push(structuredClone(fontRec));
  await runStoreRequest(sharedDb, 'fonts', 'readwrite', s => s.put(structuredClone(fontRec)));
  await dev1.sync.fonts.uploadFonts(['font-two-tab']);
  await dev2.sync.refresh(true, true);

  // Order A: tab 1 removes local copy; stale tab 2 removes cloud copy
  await dev1.sync.fonts.removeFontFromDevice('font-two-tab');
  assert.equal((await runStoreRequest(sharedDb, 'fonts', 'readonly', s => s.getAll())).length, 0);

  // Tab 2 still thinks it has a local copy in memory!
  await dev2.sync.fonts.removeFontFromCloud('font-two-tab');
  await dev2.sync.fonts.drain(dev2.sync.context);

  const localFontsAfter = await runStoreRequest(sharedDb, 'fonts', 'readonly', s => s.getAll());
  const cloudStateAfter = (await runStoreRequest(sharedDb, 'cloud_docs', 'readonly', s => s.get([dev1.scope.clientId, dev1.scope.accountId, ['fonts'], ['font-state', 'font-two-tab'], '']))).value;
  assert.ok(
    localFontsAfter.length > 0 || !cloudStateAfter?.meta?.deleted,
    `user must keep at least one accessible font copy (local=${localFontsAfter.length}, cloudDeleted=${cloudStateAfter?.meta?.deleted})`,
  );
});

test('C6.2.5-R4 P1-3 • removeFontFromDevice aborts when another tab tombstoned the cloud font first', async t => {
  const drive = mockDrive();
  const sharedDb = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => sharedDb.close());
  const sharedLocks = lockManager();

  const dev1 = await createDevice(t, drive, { dbInstance: sharedDb, locksInstance: sharedLocks });
  const dev2 = await createDevice(t, drive, { dbInstance: sharedDb, locksInstance: sharedLocks });
  dev1.selectAccount();
  dev2.selectAccount();
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true)]);

  const fontRec = makeFontRecord('font-order-b', 'OrderBFont');
  dev1.localFonts.push(structuredClone(fontRec));
  dev2.localFonts.push(structuredClone(fontRec));
  await runStoreRequest(sharedDb, 'fonts', 'readwrite', s => s.put(structuredClone(fontRec)));
  await dev1.sync.fonts.uploadFonts(['font-order-b']);
  await dev2.sync.refresh(true, true);

  // Order B: tab 2 removes cloud copy first
  await dev2.sync.fonts.removeFontFromCloud('font-order-b');
  // Now stale tab 1 tries to remove device copy
  await assert.rejects(dev1.sync.fonts.removeFontFromDevice('font-order-b'));

  const localFontsAfter = await runStoreRequest(sharedDb, 'fonts', 'readonly', s => s.getAll());
  assert.equal(localFontsAfter.length, 1, 'local copy must survive when cloud copy was already tombstoned');
});

test('C6.2.5-R4 P1-3 adjacent • two tabs removing device copy and cloud copy of a resource preserve at least one copy', async t => {
  const drive = mockDrive();
  const sharedDb = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => sharedDb.close());
  const sharedLocks = lockManager();

  const dev1 = await createDevice(t, drive, { dbInstance: sharedDb, locksInstance: sharedLocks });
  const dev2 = await createDevice(t, drive, { dbInstance: sharedDb, locksInstance: sharedLocks });
  dev1.selectAccount();
  dev2.selectAccount();
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true)]);

  const pid = 'p1-3-res';
  const p = {
    id: pid, name: 'ResTwoTab', cover: '',
    resources: [makeAssetRecord('res-1', 'Pic', pngA)],
    resourceFolders: [], createdAt: 10, updatedAt: 10,
  };
  dev1.localProjects.push(structuredClone(p));
  dev2.localProjects.push(structuredClone(p));
  await runStoreRequest(sharedDb, 'projects', 'readwrite', s => s.put(structuredClone(p)));
  await dev1.sync.resources.uploadResources(pid, ['res-1']);
  await dev2.sync.refresh(true, true);

  await dev2.sync.resources.removeFromCloud(pid, ['res-1']);
  await assert.rejects(dev1.sync.resources.removeFromDevice(pid, ['res-1']));

  const storedProj = await runStoreRequest(sharedDb, 'projects', 'readonly', s => s.get(pid));
  assert.equal(storedProj.resources.length, 1, 'local resource copy must survive when cloud copy is tombstoned');
});

// ---------- P1-4 ----------

test('C6.2.5-R4 P1-4 • resource and folder mutations refuse to clear a live IDB conflict without explicit resolution', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  const pid = 'p1-4-conflict';
  const p = {
    id: pid, name: 'Conflict', cover: '',
    resources: [makeAssetRecord('res-c', 'Orig', pngA)],
    resourceFolders: [{ id: 'f-c', name: 'OrigF', parentId: null, createdAt: 10 }],
    createdAt: 10, updatedAt: 10,
  };
  dev.localProjects.push(structuredClone(p));
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(p)));
  await sync.refresh(true, true);
  await sync.resources.uploadProjectResources(pid);

  const ctx = sync.context;
  const resKey = [ctx.clientId, ctx.accountId, pid, ['res-state', 'res-c'], ''];
  const folKey = [ctx.clientId, ctx.accountId, pid, ['folder-state', 'f-c'], ''];
  const liveResConflict = { kind: 'concurrent-rename', headIds: ['h1', 'h2'], versions: [], fields: ['name'] };
  const liveFolConflict = { kind: 'concurrent-rename', headIds: ['f1', 'f2'], versions: [], fields: ['name'] };

  // Inject conflicts ONLY into IDB (memory still looks clean!)
  const origRes = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(resKey))).value;
  const origFol = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(folKey))).value;
  await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: ctx.clientId, accountId: ctx.accountId, projectId: pid, docId: ['res-state', 'res-c'], revisionId: '',
    value: { ...origRes, conflict: liveResConflict },
  }));
  await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: ctx.clientId, accountId: ctx.accountId, projectId: pid, docId: ['folder-state', 'f-c'], revisionId: '',
    value: { ...origFol, conflict: liveFolConflict },
  }));

  for (const [label, fn] of [
    ['renameResource', () => sync.resources.renameResource(pid, 'res-c', 'NewName')],
    ['moveResources', () => sync.resources.moveResources(pid, ['res-c'], 'f-c')],
    ['removeFromCloud', () => sync.resources.removeFromCloud(pid, ['res-c'])],
    ['deleteCompletely', () => sync.resources.deleteCompletely(pid, ['res-c'])],
    ['uploadResources', () => sync.resources.uploadResources(pid, ['res-c'])],
    ['renameFolder', () => sync.resources.renameFolder(pid, 'f-c', 'NewF')],
    ['moveFolder', () => sync.resources.moveFolder(pid, 'f-c', '')],
    ['deleteFolder', () => sync.resources.deleteFolder(pid, 'f-c')],
  ]) {
    await assert.rejects(fn, { code: 'resource_conflict' }, `${label} must reject live conflict`);
  }

  const resAfter = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(resKey))).value;
  const folAfter = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(folKey))).value;
  assert.deepEqual(resAfter.conflict, liveResConflict, 'resource conflict must remain intact in IDB');
  assert.deepEqual(folAfter.conflict, liveFolConflict, 'folder conflict must remain intact in IDB');
  const projAfter = await runStoreRequest(dev.db, 'projects', 'readonly', s => s.get(pid));
  assert.equal(projAfter.resources[0].name, 'Orig');
  assert.equal(projAfter.resourceFolders[0].name, 'OrigF');
});

test('C6.2.5-R4 P1-4 • font mutations refuse to clear a live IDB conflict without explicit resolution', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  await sync.refresh(true, true);

  const fontRec = makeFontRecord('font-c', 'ConflictFont');
  dev.localFonts.push(structuredClone(fontRec));
  await runStoreRequest(dev.db, 'fonts', 'readwrite', s => s.put(structuredClone(fontRec)));
  await sync.fonts.uploadFonts(['font-c']);

  const ctx = sync.context;
  const fKey = [ctx.clientId, ctx.accountId, ['fonts'], ['font-state', 'font-c'], ''];
  const liveConflict = { kind: 'concurrent-content', headIds: ['h1', 'h2'], versions: [], fields: ['fontSha'] };
  const orig = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(fKey))).value;
  await runStoreRequest(dev.db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: ctx.clientId, accountId: ctx.accountId, projectId: ['fonts'], docId: ['font-state', 'font-c'], revisionId: '',
    value: { ...orig, conflict: liveConflict },
  }));

  for (const [label, fn] of [
    ['uploadFonts', () => sync.fonts.uploadFonts(['font-c'])],
    ['removeFontFromCloud', () => sync.fonts.removeFontFromCloud('font-c')],
    ['deleteFontCompletely', () => sync.fonts.deleteFontCompletely('font-c')],
  ]) {
    await assert.rejects(fn, { code: 'resource_conflict' }, `${label} must reject live conflict`);
  }

  const after = (await runStoreRequest(dev.db, 'cloud_docs', 'readonly', s => s.get(fKey))).value;
  assert.deepEqual(after.conflict, liveConflict, 'font conflict must remain intact in IDB');
  assert.equal((await runStoreRequest(dev.db, 'fonts', 'readonly', s => s.getAll())).length, 1, 'local font must survive');
});

// ---------- P2-1 ----------

test('C6.2.5-R4 P2-1 • removeUnpublished throws CloudVersionsChangedError instead of DOMException.code TypeError', async t => {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());
  const pid = 'p2-1-err';
  const baseDoc = (await examples())[0].doc;
  const doc = { ...baseDoc, projectId: pid, id: 'd-p21', type: 'card', title: 'Test' };
  const proj = { id: pid, name: 'P21', cover: '', resources: [], resourceFolders: [], createdAt: 10, updatedAt: 10 };
  await runStoreRequest(db, 'projects', 'readwrite', s => s.put(proj));
  await runStoreRequest(db, 'docs', 'readwrite', s => s.put(doc));
  await runStoreRequest(db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: 'c1', accountId: 'a1', projectId: pid, docId: ['state'], revisionId: doc.id,
    value: { linked: true, dirty: true, conflict: false, pending: null, base: { revisionId: null }, generation: 1, digest: signature(doc) },
  }));
  await runStoreRequest(db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: 'c1', accountId: 'a1', projectId: pid, docId: ['outbox'], revisionId: doc.id, value: {},
  }));

  const row = { projectId: pid, docId: doc.id, local: doc, linked: true, work: { generation: 1 } };
  await assert.rejects(
    removeUnpublished(db, { clientId: 'c1', accountId: 'a1' }, [row], proj, () => {}),
    err => {
      assert.equal(err.name, 'AbortError');
      assert.equal(err.code, 'cloud_versions_changed');
      assert.equal(err.userMessage, true);
      assert.match(err.message, /незавершённые записи Drive/);
      return true;
    },
  );
  assert.ok(await runStoreRequest(db, 'docs', 'readonly', s => s.get(doc.id)));
  assert.ok(await runStoreRequest(db, 'projects', 'readonly', s => s.get(pid)));
});

// ---------- P2-2 ----------

test('C6.2.5-R4 P2-2 • blocked child resource does not cause idle 100ms rescheduling loop', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  dev.selectAccount();
  const { sync } = dev;
  const pid = 'p2-2-loop';
  const p = {
    id: pid, name: 'Loop', cover: '',
    resources: [makeAssetRecord('res-child', 'Child', pngA, 'f-parent')],
    resourceFolders: [{ id: 'f-parent', name: 'Parent', parentId: null, createdAt: 10 }],
    createdAt: 10, updatedAt: 10,
  };
  dev.localProjects.push(structuredClone(p));
  await runStoreRequest(dev.db, 'projects', 'readwrite', s => s.put(structuredClone(p)));
  await sync.refresh(true, true);

  const origReq = drive.request.bind(drive);
  drive.request = async (url, init) => {
    if (init?.method === 'POST' && String(url).includes('uploadType=resumable')) {
      const body = JSON.parse(init.body || '{}');
      if (body.appProperties?.kind === 'folder-meta') {
        return Response.json({ error: { code: 500, message: 'Server error' } }, { status: 500 });
      }
    }
    return origReq(url, init);
  };

  let timerSchedules = 0;
  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 100) timerSchedules++;
    return origSetTimeout(fn, ms, ...args);
  };
  try {
    await sync.resources.uploadResources(pid, ['res-child']);
    const ctx = sync.context;
    const afterFirstDrain = timerSchedules;
    assert.equal(sync.resources.hasPending(ctx), true);
    assert.equal(sync.resources.hasRunnablePending(ctx), false, 'blocked child must not count as runnable');
    assert.equal(ctx.resQueueTimer, null, 'no idle timer must be armed when nothing is runnable');

    await new Promise(r => origSetTimeout(r, 350));
    assert.equal(timerSchedules, afterFirstDrain, 'must not keep rescheduling 100ms timer while parent folder is errored');

    // Recover folder upload and confirm both finish cleanly
    drive.request = origReq;
    ctx.folderErrors.clear();
    await sync.resources.drain(ctx);
    await sync.resources.drain(ctx);
    assert.equal(ctx.folderMeta.get(pid).get('f-parent').pending, '');
    assert.equal(ctx.resMeta.get(pid).get('res-child').pending, '');
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});
