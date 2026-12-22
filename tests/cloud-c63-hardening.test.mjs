import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { readWorkspaceSnapshot } from '../src/backup/storage.mjs';
import { createBackup, readBackup, STORES } from '../src/backup/archive.mjs';
import { replaceWorkspace, createReplacementSession } from '../src/backup/replace.mjs';
import { CLOUD_STORES, classifyCloudDocKey, inspectCloudStores, WORKSPACE_PREF_KEY } from '../src/backup/cloud-safety.mjs';
import {
  buildTransferConsentKey,
  createBackupPreflight,
  inspectBackupCompleteness,
  materializeMissingForBackup,
} from '../src/cloud/google-drive/backup-preflight.mjs';
import { createCloudCoordinator } from '../src/backup/cloud-coordinator.mjs';
import { createDriveAccounts } from '../src/cloud/google-drive/accounts.mjs';
import { createDriveSession, CLIENT_ID_KEY, DRIVE_SCOPE } from '../src/cloud/google-drive/session.mjs';
import { createOAuth } from '../src/cloud/yandex-disk/oauth.mjs';
import { createYandexClient } from '../src/cloud/yandex-disk/client.mjs';
import {
  assetBlobMetaKey,
  cacheAssetBlobLocally,
  diagnoseSharedBlobs,
  listAssetBlobs,
  listFontBlobs,
  touchAssetBlobAccess,
} from '../src/cloud/google-drive/asset-blobs.mjs';
import { inventory, lru } from '../src/cloud/google-drive/storage-budget.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { bootstrapChanges, clearBlobReconcileIntent, readSyncCheckpoint, syncChanges } from '../src/cloud/google-drive/changes-sync.mjs';
import { CLOUD_APP } from '../src/cloud/google-drive/documents.mjs';
import { mockDrive } from './cloud-drive-mock.mjs';
import { sha256Hex } from '../src/exchange/sha256.mjs';

globalThis.IDBKeyRange = IDBKeyRange;

const ALL_STORES = [...STORES, ...CLOUD_STORES];
const sampleDoc = (id = 'doc-1', projectId = 'proj-1', title = 'Карточка') => ({
  id,
  projectId,
  type: 'card',
  title,
  width: 320,
  height: 240,
  elements: [],
  createdAt: 100,
  updatedAt: 200,
});

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    _map: map,
  };
}

async function freshDb(t) {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());
  return db;
}

async function snapshotAll(db) {
  const out = {};
  await runStoreTransaction(db, ALL_STORES, 'readonly', store => {
    for (const name of ALL_STORES) {
      const req = store(name).getAll();
      req.onsuccess = () => { out[name] = req.result; };
    }
  });
  return out;
}

// ---------- GAP-1: Unified cloud-aware preflightBackup ----------

test('C6.3-A1 GAP-1: all five backup entry points invoke preflightBackup and verifySnapshot', async () => {
  const files = [
    ['src/backup/ui.mjs', /preflightBackup\([\s\S]*local-zip/, /verifySnapshot/],
    ['src/backup/ui.mjs', /preflightBackup\([\s\S]*replace-safety/, /cloudCoverage/],
    ['src/backup/cloud-ui.mjs', /preflightBackup\([\s\S]*cloud-dialog/, /verifySnapshot/],
    ['src/cloud/google-drive/ui.mjs', /preflightBackup\([\s\S]*google-drive/, /verifySnapshot/],
    ['src/cloud/yandex-disk/ui.mjs', /preflightBackup\([\s\S]*yandex-disk/, /verifySnapshot/],
    ['scripts/netlify.mjs', /installYandexUI\(\{[\s\S]*preflightBackup/, /cloudLibraryHost\.preflightBackup/],
  ];
  for (const [path, re1, re2] of files) {
    const src = await readFile(new URL('../' + path, import.meta.url), 'utf8');
    assert.match(src, re1, `${path} must wire preflightBackup`);
    assert.match(src, re2, `${path} must wire snapshot verification`);
  }
});

test('C6.3-A1 GAP-1: pure local workspace with no cloud_* data and no workspace pref passes silently', async t => {
  const db = await freshDb(t);
  const storage = makeStorage();
  let prompted = false;
  const preflight = createBackupPreflight({
    getDb: () => db,
    storage,
    sync: { context: null, online: false, rows: () => [], projects: () => [], fonts: { listUnifiedFonts: () => [] } },
    host: { projectList: () => [], localDocs: () => [], fonts: () => [] },
    manager: { get: () => null },
    choose: async () => { prompted = true; return { action: 'cancel' }; },
  });
  const res = await preflight({ selectedIds: null, recipients: ['google:acc-zip-only'], entryPoint: 'cloud-dialog' });
  assert.equal(res.ok, true);
  assert.equal(res.complete, true);
  assert.equal(res.partial, false);
  assert.equal(prompted, false);
});

test('C6.3-A1 GAP-1: detects cloud-only project, doc, draft, conflict, pending op, resource, font, and unavailable account', async t => {
  const db = await freshDb(t);
  const clientId = 'cli-1', accountId = 'acc-1';
  const storage = makeStorage({
    [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId, accountId, auto: true }),
  });
  await runStoreTransaction(db, ['projects', 'cloud_projects', 'cloud_catalog', 'cloud_docs'], 'readwrite', s => {
    s('projects').put({ id: 'p-local', name: 'Local', resources: [] });
    s('cloud_projects').put({ clientId, accountId, projectId: 'p-cloud', name: 'Cloud Only' });
    s('cloud_catalog').put({ clientId, accountId, projectId: 'p-cloud', docId: 'd-cloud', revisionId: 'r1', head: true, title: 'Only Cloud' });
    s('cloud_docs').put({ clientId, accountId, projectId: 'p-cloud', docId: ['draft'], revisionId: 'd-draft', value: { generation: 1, doc: sampleDoc('d-draft', 'p-cloud') } });
    s('cloud_docs').put({ clientId, accountId, projectId: 'p-local', docId: ['removal'], revisionId: 'd-rem', value: { mode: 'delete', ids: ['d-rem'] } });
    s('cloud_docs').put({ clientId, accountId, projectId: 'p-local', docId: ['state'], revisionId: 'd-conf', value: { linked: true, conflict: true, base: { revisionId: 'r1' } } });
    // Foreign account data must be detected as otherAccounts, never silently mixed
    s('cloud_projects').put({ clientId, accountId: 'acc-2', projectId: 'p-other', name: 'Other Acc' });
  });

  // Disconnected workspace account -> unavailableAccounts populated
  const offlineReport = await inspectBackupCompleteness({
    db,
    storage,
    sync: { context: null, online: false, rows: () => [], projects: () => [], fonts: { listUnifiedFonts: () => [] } },
    host: { projectList: () => [{ id: 'p-local', resources: [] }], localDocs: () => [], fonts: () => [] },
    manager: { get: id => (id === 'acc-1' ? { name: 'Acc One' } : id === 'acc-2' ? { name: 'Acc Two' } : null) },
  });
  assert.equal(offlineReport.complete, false);
  assert.equal(offlineReport.needsPrompt, true);
  assert.equal(offlineReport.excludesDriveHistory, true);
  assert.equal(offlineReport.unavailableAccounts.length, 1);
  assert.equal(offlineReport.missingProjects.length, 1);
  assert.equal(offlineReport.missingDocs.length, 1);
  assert.equal(offlineReport.cloudDrafts.length, 1);
  assert.equal(offlineReport.conflicts.length, 1);
  assert.equal(offlineReport.pendingOperations.length, 1);
  assert.equal(offlineReport.otherAccounts.length, 1);

  // Manifest extension contains strictly numeric non-PII counts
  const extJson = JSON.stringify(offlineReport.manifestExtension);
  assert.ok(!extJson.includes('acc-1'));
  assert.ok(!extJson.includes('acc-2'));
  assert.ok(!extJson.includes('Acc One'));
  assert.ok(!extJson.includes('cli-1'));

  // Passing non-PII extension into createBackup preserves kartochnaya-backup-v1 compatibility
  const snap = await readWorkspaceSnapshot(db);
  const zip = await createBackup(snap, { extensions: offlineReport.manifestExtension });
  const parsed = await readBackup(zip.bytes);
  assert.equal(parsed.manifest.format, 'kartochnaya-backup-v1');
  assert.equal(parsed.manifest.extensions.c63BackupCoverage.complete, false);
  assert.equal(parsed.manifest.extensions.c63BackupCoverage.excludesDriveHistory, true);
});

test('C6.3-A1 GAP-1: materialization downloads missing items, never overwrites local edits, re-verifies, and handles failures', async t => {
  const db = await freshDb(t);
  const clientId = 'cli-1', accountId = 'acc-1';
  const storage = makeStorage({
    [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId, accountId, auto: true }),
  });
  const localProjects = [];
  const localDocs = [];
  const localFonts = [];
  const cloudRes = new Map([['r-1', { id: 'r-1', name: 'img.png', cloud: true, local: false }]]);
  const cloudFont = { id: 'f-1', family: 'CloudFont', cloud: true, local: false };
  const ctx = {
    clientId,
    accountId,
    bootstrapped: true,
    connectionError: '',
    connectionEpoch: 1,
    account: { session: { view: () => ({ status: 'connected' }) } },
    projects: new Map([['p-cloud', { clientId, accountId, projectId: 'p-cloud', name: 'CloudP' }]]),
    resMeta: new Map(),
    library: {
      async source(pid, did) {
        if (did === 'd-fail') throw Error('Simulated network failure');
        return { doc: sampleDoc(did, pid, 'Downloaded'), dependencies: { fonts: [], shapeCatalogEntries: [], listMarkers: [] } };
      },
    },
  };
  let overwriteAttempted = false;
  const host = {
    projectList: () => localProjects,
    localDocs: () => localDocs,
    fonts: () => localFonts,
    async materializeForBackup(decoded, project) {
      if (localDocs.some(d => d.id === decoded.doc.id)) {
        overwriteAttempted = true;
        return { skipped: true };
      }
      localDocs.push(decoded.doc);
      return { skipped: false, doc: decoded.doc };
    },
    async persistCloudFontLocally(rec) {
      cloudFont.local = true;
      localFonts.push(rec);
    },
  };
  const sync = {
    context: ctx,
    online: true,
    projects: () => [...localProjects, { id: 'p-cloud', name: 'CloudP', resources: [] }],
    rows: () => [
      { projectId: 'p-cloud', docId: 'd-ok', title: 'OK Doc', cloud: true, local: localDocs.find(d => d.id === 'd-ok'), remote: { revisionId: 'r1' } },
      { projectId: 'p-cloud', docId: 'd-existing', title: 'Local Edit', cloud: true, local: localDocs.find(d => d.id === 'd-existing'), remote: { revisionId: 'r1' } },
      { projectId: 'p-cloud', docId: 'd-fail', title: 'Fail Doc', cloud: true, local: localDocs.find(d => d.id === 'd-fail'), remote: { revisionId: 'r1' } },
    ],
    lookup: (pid, did) => sync.rows().find(r => r.projectId === pid && r.docId === did),
    async materializeProject(view) {
      localProjects.push({ id: view.id, name: view.name, resources: [] });
    },
    resources: {
      async ensureResourceData(_pid, resId) {
        cloudRes.get(resId).local = true;
      },
    },
    fonts: {
      listUnifiedFonts: () => [cloudFont],
      async ensureFontLoaded() {
        return { record: { id: 'f-1', family: 'CloudFont', data: 'data:font/ttf;base64,AA==' } };
      },
    },
  };

  // Pre-seed a local edit on d-existing that appears concurrently right before download
  const prompts = [];
  const preflight = createBackupPreflight({
    getDb: () => db,
    storage,
    sync,
    host,
    manager: { get: () => ({ name: 'Acc One' }) },
    projectView: pid => ({ resources: pid === 'p-cloud' ? [...cloudRes.values()] : [] }),
    choose: async (report, meta) => {
      prompts.push({ complete: report.complete, failures: meta.failures.length, canDownload: meta.canDownload });
      if (prompts.length === 1) {
        // Simulate concurrent local creation of d-existing
        localDocs.push({ ...sampleDoc('d-existing', 'p-cloud', 'My Local Edit'), edited: true });
        return { action: 'download' };
      }
      return { action: 'partial' };
    },
  });

  const result = await preflight({ selectedIds: null, entryPoint: 'local-zip' });
  assert.equal(prompts.length, 2, 'must re-verify and prompt again after partial download failure');
  assert.equal(prompts[1].failures, 1, 'd-fail error must be surfaced to user');
  assert.equal(overwriteAttempted, false, 'existing local edit must NEVER be overwritten');
  assert.equal(localDocs.find(d => d.id === 'd-existing').title, 'My Local Edit');
  assert.ok(localDocs.some(d => d.id === 'd-ok'));
  assert.ok(localProjects.some(p => p.id === 'p-cloud'));
  assert.equal(cloudRes.get('r-1').local, true);
  assert.equal(cloudFont.local, true);
  assert.equal(result.ok, true);
  assert.equal(result.partial, true, 'must stay explicitly partial because d-fail failed');
  assert.equal(result.missingDocs, 1);
});

test('C6.3-A1 GAP-1: cross-account upload requires explicit consent and drift aborts verifySnapshot', async t => {
  const db = await freshDb(t);
  const clientId = 'cli-1', accountId = 'acc-A';
  const storage = makeStorage({
    [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId, accountId, auto: true }),
  });
  const localProjects = [{ id: 'p1', name: 'P1', resources: [] }];
  const localDocs = [sampleDoc('d1', 'p1', 'Doc1')];
  const ctx = {
    clientId,
    accountId,
    bootstrapped: true,
    connectionError: '',
    connectionEpoch: 1,
    account: { session: { view: () => ({ status: 'connected' }) } },
    projects: new Map([['p1', { clientId, accountId, projectId: 'p1', name: 'P1' }]]),
    resMeta: new Map(),
  };
  const sync = {
    context: ctx,
    online: true,
    projects: () => localProjects,
    rows: () => [{ projectId: 'p1', docId: 'd1', local: localDocs[0], cloud: true, linked: true, remote: { revisionId: 'r1' } }],
    fonts: { listUnifiedFonts: () => [] },
  };
  const host = { projectList: () => localProjects, localDocs: () => localDocs, fonts: () => [] };
  const manager = { get: id => ({ name: id === 'acc-A' ? 'Account A' : 'Account B' }) };

  // Denied cross-account consent blocks upload
  const denied = createBackupPreflight({
    getDb: () => db, storage, sync, host, manager,
    choose: async report => {
      assert.equal(report.crossAccountTransfer.required, true);
      return { action: 'proceed', crossAccountConsent: false };
    },
  });
  const blockedRes = await denied({ selectedIds: null, recipients: ['google:acc-B'], entryPoint: 'google-drive' });
  assert.equal(blockedRes.ok, false);
  assert.match(blockedRes.reason, /разными облачными аккаунтами/);

  // Approved cross-account consent allows proceeding, then concurrent drift aborts verifySnapshot
  const approved = createBackupPreflight({
    getDb: () => db, storage, sync, host, manager,
    choose: async () => ({ action: 'proceed', crossAccountConsent: true }),
  });
  const okRes = await approved({ selectedIds: null, recipients: ['yandex'], entryPoint: 'yandex-disk' });
  assert.equal(okRes.ok, true);
  // Concurrent mutation while preparing snapshot
  localDocs.push(sampleDoc('d2', 'p1', 'Concurrent'));
  await assert.rejects(
    okRes.verifySnapshot({ projects: localProjects, docs: localDocs, fonts: [], settings: [] }),
    /изменился во время подготовки/,
  );
});

// ---------- GAP-2: Safe IDB v4 workspace replacement ----------

test('C6.3-A1 GAP-2: classifyCloudDocKey fails closed on unknown tags and blocks every unsafe record type', () => {
  const base = ['c1', 'a1', 'p1'];
  for (const tag of ['draft', 'outbox', 'removal', 'restore', 'resolution', 'history-copy', 'folders', 'future-unknown-tag']) {
    const res = classifyCloudDocKey([...base, [tag], 'id-1'], {});
    assert.equal(res.safe, false, `tag ${tag} must block replace`);
  }
  assert.equal(classifyCloudDocKey([...base, 'doc-1', ''], { confirmed: null }).safe, false, 'unconfirmed first-upload receipt must block');
  assert.equal(classifyCloudDocKey([...base, 'doc-1', ''], { confirmed: 'rev-1' }).safe, true, 'confirmed receipt is clean');
  assert.equal(classifyCloudDocKey([...base, ['state'], 'doc-1'], { value: { dirty: true } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['state'], 'doc-1'], { value: { pending: true } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['state'], 'doc-1'], { value: { conflict: true } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['state'], 'doc-1'], { value: { error: true } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['state'], 'doc-1'], { value: { linked: true, dirty: false } }).safe, true);
  assert.equal(classifyCloudDocKey([...base, ['asset-blob-meta', 'sha'], ''], { value: { verified: false, byteLength: 10 } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['asset-blob-meta', 'sha'], ''], { value: { verified: true, byteLength: 10 } }).safe, true);
  assert.equal(classifyCloudDocKey([...base, ['title'], 'doc-1'], { value: { pending: true } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['rev-meta', 'doc-1'], 'r1'], { value: { flight: true } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['res-state', 'res-1'], ''], { value: { pending: true } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['folder-state', 'f-1'], ''], { value: { flight: true } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['font-state', 'fn-1'], ''], { value: { conflict: true } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['project'], ''], { pending: { name: 'New' } }).safe, false);
  assert.equal(classifyCloudDocKey([...base, ['project'], ''], { name: 'Clean' }).safe, true);
});

test('C6.3-A1 GAP-2: replaceWorkspace and prepare() block on EVERY unresolved cloud blocker without clearing any store', async t => {
  const old = { projects: [{ id: 'old-p' }], docs: [sampleDoc('old-d', 'old-p')], fonts: [], settings: [] };
  const incoming = { projects: [{ id: 'new-p' }], docs: [sampleDoc('new-d', 'new-p')], fonts: [], settings: [] };
  const zip = await createBackup(incoming);
  const sha = sha256Hex(new Uint8Array([1, 2, 3, 4]));

  const cases = [
    ['cloud_draft', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['draft'], revisionId: 'd1', value: { generation: 1 } })],
    ['cloud_outbox', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['outbox'], revisionId: 'd1', value: { bytes: new Uint8Array([1]) } })],
    ['cloud_removal', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['removal'], revisionId: 'd1', value: { mode: 'delete', ids: ['d1'] } })],
    ['cloud_restore', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['restore', 'd1'], revisionId: '', value: {} })],
    ['cloud_resolution', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['resolution', 'd1'], revisionId: '', value: {} })],
    ['cloud_history_copy', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['history-copy', 'd1'], revisionId: '', value: {} })],
    ['cloud_folders', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['folders'], revisionId: '', value: {} })],
    ['unconfirmed_receipt', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: 'd1', revisionId: '', packed: {} })],
    ['dirty_state', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['state'], revisionId: 'd1', value: { dirty: true } })],
    ['pending_project_creation', s => s('cloud_projects').put({ clientId: 'c1', accountId: 'a1', projectId: '', name: 'Pending' })],
    ['unverified_asset_blob', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: ['blobs'], docId: ['asset-blob', sha], revisionId: '', value: { bytes: new Uint8Array([1, 2, 3, 4]), byteLength: 4, verified: false } })],
    ['unverified_cloud_font', s => s('cloud_fonts').put({ clientId: 'c1', accountId: 'a1', sha256: sha, bytes: new Uint8Array([1, 2, 3, 4]), byteLength: 4, verified: false, fileId: 'f1' })],
    ['unknown_tag', s => s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['unknown-future'], revisionId: '', value: {} })],
  ];

  for (const [label, seed] of cases) {
    const db = await freshDb(t);
    await runStoreTransaction(db, ALL_STORES, 'readwrite', s => {
      for (const name of STORES) for (const r of old[name]) s(name).put(r);
      s('cloud_catalog').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: 'old-d', revisionId: 'r1', head: true });
      seed(s);
    });
    const before = await snapshotAll(db);
    await assert.rejects(replaceWorkspace(db, zip.bytes, old), { code: 'cloud_blockers' }, `replaceWorkspace must block ${label}`);
    assert.deepEqual(await snapshotAll(db), before, `all 9 stores must remain intact on ${label}`);

    const storage = makeStorage();
    let ended = 0;
    const session = createReplacementSession({
      db: () => db,
      begin: () => readWorkspaceSnapshot(db),
      end: () => { ended++; },
      storage,
      download: () => {},
      stop: () => assert.fail('must not stop on blocked prepare'),
      reload: () => assert.fail('must not reload on blocked prepare'),
    });
    await assert.rejects(session.prepare(), { code: 'cloud_blockers' }, `session.prepare() must block ${label}`);
    assert.equal(ended, 1);
    assert.deepEqual(await snapshotAll(db), before);
  }
});

test('C6.3-A1 GAP-2: cloud drift between prepare() and commit(), rollback across all 9 stores, and clean replace resets workspace pref', async t => {
  const old = { projects: [{ id: 'old-p' }], docs: [sampleDoc('old-d', 'old-p')], fonts: [], settings: [] };
  const incoming = { projects: [{ id: 'new-p' }], docs: [sampleDoc('new-d', 'new-p')], fonts: [], settings: [] };
  const zip = await createBackup(incoming);
  const sha = sha256Hex(new Uint8Array([9, 8, 7, 6]));

  // 1. Drift in cloud_* between prepare() and commit() aborts before clearing anything
  {
    const db = await freshDb(t);
    await runStoreTransaction(db, ALL_STORES, 'readwrite', s => {
      for (const name of STORES) for (const r of old[name]) s(name).put(r);
      s('cloud_projects').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', name: 'Old' });
    });
    const storage = makeStorage({ [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId: 'c1', accountId: 'a1' }) });
    const session = createReplacementSession({
      db: () => db, begin: () => readWorkspaceSnapshot(db), end: () => {}, storage,
      download: () => {}, stop: () => {}, reload: () => {},
    });
    await session.prepare();
    await runStoreRequest(db, 'cloud_docs', 'readwrite', s => s.put({
      clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['state'], revisionId: 'old-d', value: { linked: true, dirty: false, generation: 2 },
    }));
    const before = await snapshotAll(db);
    await assert.rejects(session.commit(zip.bytes), { code: 'cloud_drift' });
    assert.deepEqual(await snapshotAll(db), before);
  }

  // 2. Clean replace clears ONLY proven-recoverable caches & clean states, resets workspace pref, leaves unrelated keys intact
  {
    const db = await freshDb(t);
    await runStoreTransaction(db, ALL_STORES, 'readwrite', s => {
      for (const name of STORES) for (const r of old[name]) s(name).put(r);
      s('cloud_projects').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', name: 'Old' });
      s('cloud_catalog').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: 'old-d', revisionId: 'r1', head: true });
      s('cloud_thumbs').put({ clientId: 'c1', accountId: 'a1', thumbFileId: 't1', revisionId: 'r1', bytes: new Uint8Array([1]) });
      s('cloud_fonts').put({ clientId: 'c1', accountId: 'a1', sha256: sha, bytes: new Uint8Array([9, 8, 7, 6]), byteLength: 4, verified: true, fileId: 'f1' });
      s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['state'], revisionId: 'old-d', value: { linked: true, dirty: false, generation: 1 } });
      s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: ['blobs'], docId: ['asset-blob-meta', sha], revisionId: '', value: { sha256: sha, byteLength: 4, verified: true, fileId: 'b1' } });
      s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: ['blobs'], docId: ['asset-blob', sha], revisionId: '', value: { bytes: new Uint8Array([9, 8, 7, 6]), byteLength: 4, verified: true, fileId: 'b1' } });
    });
    const storage = makeStorage({
      [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId: 'c1', accountId: 'a1', auto: true }),
      'kartochnaya-cloud-accounts-v1': '[{"provider":"google-drive","id":"a1","name":"A1"}]',
    });
    let stopped = false, reloaded = false;
    const session = createReplacementSession({
      db: () => db, begin: () => readWorkspaceSnapshot(db), end: () => {}, storage,
      download: () => {}, stop: () => { stopped = true; }, reload: () => { reloaded = true; },
    });
    await session.prepare();
    assert.equal(session.cloudCoverage().hasCloudData, true);
    await session.commit(zip.bytes);
    assert.equal(stopped, true);
    assert.equal(reloaded, true);
    assert.equal(storage.getItem(WORKSPACE_PREF_KEY), null, 'stale cloud workspace binding must be cleared');
    assert.ok(storage.getItem('kartochnaya-cloud-accounts-v1'), 'accounts registry must remain untouched');
    const after = await snapshotAll(db);
    assert.deepEqual(after.projects, incoming.projects);
    for (const storeName of CLOUD_STORES) {
      assert.equal(after[storeName].length, 0, `${storeName} must be cleared after proven-clean replace`);
    }
    assert.equal((await inspectCloudStores(db)).hasCloudData, false);
  }

  // 3. Transaction rollback after writes start restores ALL 9 stores (local + cloud_*)
  {
    const db = await freshDb(t);
    await runStoreTransaction(db, ALL_STORES, 'readwrite', s => {
      for (const name of STORES) for (const r of old[name]) s(name).put(r);
      s('cloud_projects').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', name: 'Old' });
      s('cloud_docs').put({ clientId: 'c1', accountId: 'a1', projectId: 'old-p', docId: ['state'], revisionId: 'old-d', value: { linked: true, dirty: false, generation: 1 } });
    });
    const before = await snapshotAll(db);
    const origTx = db.transaction.bind(db);
    let clears = 0;
    db.transaction = (...args) => {
      const tx = origTx(...args);
      if (args[1] === 'readwrite') {
        const origObj = tx.objectStore.bind(tx);
        const patched = new WeakSet();
        tx.objectStore = name => {
          const st = origObj(name);
          if (patched.has(st)) return st;
          patched.add(st);
          const origClear = st.clear.bind(st);
          st.clear = () => {
            const req = origClear();
            if (++clears === 5) tx.abort(); // abort midway through clearing cloud_*
            return req;
          };
          return st;
        };
      }
      return tx;
    };
    await assert.rejects(replaceWorkspace(db, zip.bytes, old));
    db.transaction = origTx;
    assert.deepEqual(await snapshotAll(db), before, 'rollback must restore ALL 9 stores including cloud_*');
  }
});

// ---------- GAP-3: Memory-safe eviction & metadataOnly LRU ----------

function makeDriveHarness(drive, db, scope = { clientId: 'c1', accountId: 'a1' }) {
  const rootId = 'root-' + scope.accountId;
  const assetsId = 'assets-' + scope.accountId;
  const thumbsId = 'thumbs-' + scope.accountId;
  const fontsId = 'fonts-' + scope.accountId;
  drive.files.set(rootId, { id: rootId, mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false, appProperties: { app: CLOUD_APP, kind: 'cloud-root' } });
  drive.files.set(assetsId, { id: assetsId, mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false, parents: [rootId], appProperties: { app: CLOUD_APP, kind: 'assets-root' } });
  drive.files.set(thumbsId, { id: thumbsId, mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false, parents: [assetsId], appProperties: { app: CLOUD_APP, kind: 'asset-thumbs-dir' } });
  drive.files.set(fontsId, { id: fontsId, mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false, parents: [rootId], appProperties: { app: CLOUD_APP, kind: 'fonts-root' } });

  const session = {
    view: () => ({ status: 'connected', accountId: scope.accountId, clientId: scope.clientId }),
    withDriveOperation: (fn, opts = {}) => fn({ signal: opts.signal, check: () => opts.signal?.throwIfAborted(), request: (u, o) => drive.request(u, o) }),
  };
  const accObj = { session };
  const manager = { get: id => (id === scope.accountId ? accObj : undefined), view: () => ({ clientId: scope.clientId }) };
  const held = new Map();
  const locks = {
    async request(name, opts, fn) {
      if (typeof opts === 'function') { fn = opts; opts = {}; }
      if (opts?.ifAvailable && held.has(name)) return fn(null);
      held.set(name, true);
      try { return await fn({ name }); } finally { held.delete(name); }
    },
  };
  const lib = createCloudLibrary({ db, manager, accountId: scope.accountId, locks });
  return { rootId, assetsId, thumbsId, fontsId, lib, locks, session };
}

test('C6.3-A2 GAP-3: evictAssetBlob never reads unrelated binaries across 100, 1000, and 10000 records and deletes meta atomically', async t => {
  for (const totalRecords of [100, 1000, 10000]) {
    const db = await freshDb(t);
    const scope = { clientId: 'c1', accountId: 'a1' };
    const drive = mockDrive();
    const { assetsId, lib, rootId, thumbsId, fontsId } = makeDriveHarness(drive, db, scope);
    const targetBytes = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
    const targetSha = sha256Hex(targetBytes);
    drive.files.set('blob-target', {
      id: 'blob-target', mimeType: 'image/png', size: String(targetBytes.byteLength),
      sha256Checksum: targetSha, ownedByMe: true, trashed: false, parents: [assetsId],
      appProperties: { app: CLOUD_APP, kind: 'asset-blob', schema: '1', assetSha: targetSha, dims: '2x2' },
    });
    drive.media.set('blob-target', targetBytes);
    await cacheAssetBlobLocally(db, scope, { bytes: targetBytes, mime: 'image/png', sha256: targetSha, fileId: 'blob-target' });
    await runStoreTransaction(db, ['cloud_docs'], 'readwrite', s => {
      const table = s('cloud_docs');
      table.put({ ...scope, projectId: ['sync'], docId: ['resource-roots'], revisionId: '', value: { cloudRootId: rootId, assetsDirId: assetsId, assetThumbsDirId: thumbsId, fontsDirId: fontsId } });
      for (let i = 0; i < totalRecords; i++) {
        const p = 'proj-' + (i % 5);
        if (i % 3 === 0) table.put({ ...scope, projectId: p, docId: 'doc-' + i, revisionId: 'rev-' + i, bytes: new Uint8Array(64), sha256: 'x'.repeat(64), verified: true });
        else if (i % 3 === 1) table.put({ ...scope, projectId: p, docId: ['history-cache', 'doc-' + i], revisionId: 'rev-' + i, bytes: new Uint8Array(64), sha256: 'y'.repeat(64), verified: true });
        else table.put({ ...scope, projectId: p, docId: ['res-state', 'res-' + i], revisionId: '', value: { meta: { assetSha: '0'.repeat(64), deleted: false }, pinned: false, pending: false } });
      }
    });

    const stats = { getAllCalls: 0, getAllRecords: 0, openCursorCalls: 0, openKeyCursorCalls: 0, binaryRecordsRead: 0 };
    const origTx = db.transaction.bind(db);
    db.transaction = (...args) => {
      const tx = origTx(...args);
      const origObj = tx.objectStore.bind(tx);
      tx.objectStore = name => {
        const st = origObj(name);
        if (name === 'cloud_docs') {
          const og = st.get.bind(st), oga = st.getAll.bind(st), ooc = st.openCursor.bind(st), ookc = st.openKeyCursor.bind(st);
          st.get = k => {
            const r = og(k);
            r.addEventListener('success', () => { if (r.result?.bytes || r.result?.value?.bytes) stats.binaryRecordsRead++; });
            return r;
          };
          st.getAll = (q, c) => {
            stats.getAllCalls++;
            const r = oga(q, c);
            r.addEventListener('success', () => {
              const rows = r.result || [];
              stats.getAllRecords += rows.length;
              for (const row of rows) if (row?.bytes || row?.value?.bytes) stats.binaryRecordsRead++;
            });
            return r;
          };
          st.openCursor = (q, d) => { stats.openCursorCalls++; return ooc(q, d); };
          st.openKeyCursor = (q, d) => { stats.openKeyCursorCalls++; return ookc(q, d); };
        }
        return st;
      };
      return tx;
    };

    const t0 = performance.now();
    const freed = await lib.evictAssetBlob(targetSha, { expectedSize: targetBytes.byteLength, fileId: 'blob-target' });
    const ms = (performance.now() - t0).toFixed(2);
    db.transaction = origTx;

    assert.equal(freed, targetBytes.byteLength);
    assert.equal(stats.openCursorCalls, 0, 'must never use value cursor over cloud_docs');
    assert.equal(stats.openKeyCursorCalls, 1, 'must use single key-only cursor skipping per project');
    assert.equal(stats.binaryRecordsRead, 1, `only target asset-blob may be read at N=${totalRecords}, got ${stats.binaryRecordsRead}`);
    assert.equal(await runStoreRequest(db, 'cloud_docs', 'readonly', s => s.get(assetBlobMetaKey(scope, targetSha))), undefined, 'companion meta must be removed atomically');
    t.diagnostic(`evictAssetBlob N=${totalRecords}: ${ms}ms, getAllCalls=${stats.getAllCalls}, getAllRecords=${stats.getAllRecords}, binaryRecordsRead=${stats.binaryRecordsRead}`);
  }
});

test('C6.3-A2 GAP-3: evictAssetBlob preserves pinned/pending/flight and Web Lock protection', async t => {
  const db = await freshDb(t);
  const scope = { clientId: 'c1', accountId: 'a1' };
  const drive = mockDrive();
  const { assetsId, lib, locks, rootId, thumbsId, fontsId } = makeDriveHarness(drive, db, scope);
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const sha = sha256Hex(bytes);
  drive.files.set('b1', {
    id: 'b1', mimeType: 'image/png', size: '4', sha256Checksum: sha, ownedByMe: true, trashed: false, parents: [assetsId],
    appProperties: { app: CLOUD_APP, kind: 'asset-blob', schema: '1', assetSha: sha, dims: '1x1' },
  });
  await cacheAssetBlobLocally(db, scope, { bytes, mime: 'image/png', sha256: sha, fileId: 'b1' });
  await runStoreRequest(db, 'cloud_docs', 'readwrite', s => s.put({ ...scope, projectId: ['sync'], docId: ['resource-roots'], revisionId: '', value: { cloudRootId: rootId, assetsDirId: assetsId, assetThumbsDirId: thumbsId, fontsDirId: fontsId } }));

  for (const flag of ['pinned', 'pending', 'flight']) {
    await runStoreRequest(db, 'cloud_docs', 'readwrite', s => s.put({
      ...scope, projectId: 'proj-z', docId: ['res-state', 'res-1'], revisionId: '',
      value: { meta: { assetSha: sha, deleted: false }, [flag]: true },
    }));
    await assert.rejects(lib.evictAssetBlob(sha, { expectedSize: 4, fileId: 'b1' }), /защищён/);
  }
  await runStoreRequest(db, 'cloud_docs', 'readwrite', s => s.delete([...Object.values(scope), 'proj-z', ['res-state', 'res-1'], '']));
  const lockKey = 'karto-drive:' + JSON.stringify(['asset-blob', scope.clientId, scope.accountId, sha]);
  await locks.request(lockKey, async () => {
    await assert.rejects(lib.evictAssetBlob(sha, { expectedSize: 4, fileId: 'b1' }), /используется/);
  });
  assert.equal(await lib.evictAssetBlob(sha, { expectedSize: 4, fileId: 'b1' }), 4);
});

test('C6.3-A2 GAP-3: metadataOnly LRU uses real lastAccessedAt/byteLength, fails closed on unverified, supports legacy cache', async t => {
  const db = await freshDb(t);
  const scope = { clientId: 'c1', accountId: 'a1' };
  const bOld = new Uint8Array([1, 2, 3, 4]);
  const bNew = new Uint8Array([5, 6, 7, 8, 9, 10]);
  const bBad = new Uint8Array([11, 12, 13, 14]);
  const bLeg = new Uint8Array([21, 22, 23, 24, 25]);
  const shaOld = sha256Hex(bOld), shaNew = sha256Hex(bNew), shaBad = sha256Hex(bBad), shaLeg = sha256Hex(bLeg);

  await cacheAssetBlobLocally(db, scope, { bytes: bOld, mime: 'image/png', sha256: shaOld, fileId: 'fOld' });
  await cacheAssetBlobLocally(db, scope, { bytes: bNew, mime: 'image/png', sha256: shaNew, fileId: 'fNew' });
  await cacheAssetBlobLocally(db, scope, { bytes: bBad, mime: 'image/png', sha256: shaBad, fileId: 'fBad' });

  await runStoreTransaction(db, ['cloud_docs'], 'readwrite', s => {
    const tbl = s('cloud_docs');
    // Set distinct lastAccessedAt values in companion meta; poison remote index sizes
    tbl.put({ ...scope, projectId: ['blobs'], docId: ['asset-blob-meta', shaOld], revisionId: '', value: { sha256: shaOld, byteLength: 4, fileId: 'fOld', verified: true, cachedAt: 100, lastAccessedAt: 1000 } });
    tbl.put({ ...scope, projectId: ['blobs'], docId: ['asset-blob-meta', shaNew], revisionId: '', value: { sha256: shaNew, byteLength: 6, fileId: 'fNew', verified: true, cachedAt: 200, lastAccessedAt: 5000 } });
    // Unverified local blob WITH valid-looking remote index -> MUST fail closed!
    tbl.put({ ...scope, projectId: ['blobs'], docId: ['asset-blob-meta', shaBad], revisionId: '', value: { sha256: shaBad, byteLength: 4, fileId: 'fBad', verified: false, cachedAt: 50, lastAccessedAt: 50 } });
    tbl.put({ ...scope, projectId: ['blobs'], docId: ['asset-blob-index', shaOld], revisionId: 'fOld', value: { sha256: shaOld, fileId: 'fOld', size: 9999, trashed: false } });
    tbl.put({ ...scope, projectId: ['blobs'], docId: ['asset-blob-index', shaNew], revisionId: 'fNew', value: { sha256: shaNew, fileId: 'fNew', size: 8888, trashed: false } });
    tbl.put({ ...scope, projectId: ['blobs'], docId: ['asset-blob-index', shaBad], revisionId: 'fBad', value: { sha256: shaBad, fileId: 'fBad', size: 7777, trashed: false } });
    // Legacy cache record WITHOUT asset-blob-meta
    tbl.put({ ...scope, projectId: ['blobs'], docId: ['asset-blob', shaLeg], revisionId: '', value: { bytes: bLeg, byteLength: 5, fileId: 'fLeg', verified: true, cachedAt: 300, lastAccessedAt: 3000 } });
  });

  // Instrument inventory(metadataOnly=true) to confirm new blobs' binaries aren't read
  const inv = await inventory(db, scope, () => false, true);
  const ordered = lru(inv.candidates.filter(c => c.kind === 'asset-blob'));
  assert.deepEqual(ordered.map(c => ({ sha: c.sha256, bytes: c.bytes, time: c.time })), [
    { sha: shaOld, bytes: 4, time: 1000 },
    { sha: shaLeg, bytes: 5, time: 3000 },
    { sha: shaNew, bytes: 6, time: 5000 },
  ]);
  assert.ok(!ordered.some(c => c.sha256 === shaBad), 'unverified local blob must never be evictable even when indexed remotely');

  // touchAssetBlobAccess bumps shaOld in companion meta AND backfills legacy shaLeg
  await touchAssetBlobAccess(db, scope, shaOld);
  await touchAssetBlobAccess(db, scope, shaLeg);
  const metaLeg = await runStoreRequest(db, 'cloud_docs', 'readonly', s => s.get(assetBlobMetaKey(scope, shaLeg)));
  assert.equal(metaLeg?.value?.verified, true);
  assert.equal(metaLeg?.value?.byteLength, 5);
  const invAfter = await inventory(db, scope, () => false, true);
  const orderedAfter = lru(invAfter.candidates.filter(c => c.kind === 'asset-blob'));
  assert.equal(orderedAfter[0].sha256, shaNew, 'after touching older blobs, shaNew is now least-recently-used');
});

// ---------- GAP-4: Shared binary index reconciliation ----------

test('C6.3-A2 GAP-4: add, trash, permanent remove without file/appProperties, re-add, pagination, partial failure, abort, durable retry, and account isolation', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  drive.pageSize = 2;
  const scopeA = { clientId: 'c1', accountId: 'accA' };
  const scopeB = { clientId: 'c1', accountId: 'accB' };
  const hA = makeDriveHarness(drive, db, scopeA);
  const prefixA = [scopeA.clientId, scopeA.accountId];
  const remoteA = fn => hA.session.withDriveOperation(fn);

  const addAsset = (id, sha, parent = hA.assetsId) => {
    drive.files.set(id, {
      id, mimeType: 'image/png', size: '16', sha256Checksum: sha, ownedByMe: true, trashed: false, parents: [parent],
      appProperties: { app: CLOUD_APP, kind: 'asset-blob', schema: '1', assetSha: sha, dims: '4x4' },
    });
  };
  const addFont = (id, sha, parent = hA.fontsId) => {
    drive.files.set(id, {
      id, mimeType: 'font/ttf', size: '32', sha256Checksum: sha, ownedByMe: true, trashed: false, parents: [parent],
      appProperties: { app: CLOUD_APP, kind: 'font-blob', schema: '1', fontSha: sha },
    });
  };

  // Seed 5 asset blobs (3 pages at pageSize=2) + 1 font blob in Account A
  const shas = ['1', '2', '3', '4', '5'].map(c => c.repeat(64));
  const fSha = 'f'.repeat(64);
  shas.forEach((sha, idx) => addAsset('a-' + (idx + 1), sha));
  addFont('fn-1', fSha);

  // Seed unrelated Account B blob index entry — MUST remain completely untouched!
  const bSha = 'b'.repeat(64);
  await runStoreRequest(db, 'cloud_docs', 'readwrite', s => s.put({
    ...scopeB, projectId: ['blobs'], docId: ['asset-blob-index', bSha], revisionId: 'b-file-1',
    value: { fileId: 'b-file-1', sha256: bSha, size: 99, trashed: false },
  }));

  // Initial bootstrap + reconcile
  const boot = await bootstrapChanges({ db, prefix: prefixA, remote: remoteA, check: () => {}, library: hA.lib });
  assert.equal(boot.changedBlobs, true);
  await hA.lib.reconcileBlobs({ assets: true, fonts: true });
  await hA.lib.clearBlobReconcileIntent({ assets: true, fonts: true, expectedEpoch: boot.blobReconcileEpoch });

  let diag = await diagnoseSharedBlobs(db, scopeA);
  assert.equal(diag.uniqueAssetBlobs, 5);
  assert.equal(diag.uniqueFontBlobs, 1);

  // Permanently remove a-1 (emits removed=true with NO file/appProperties -> unknownRemovedIds!)
  // and trash fn-1
  drive.removeFile('a-1');
  drive.trashFile('fn-1');

  const sync1 = await syncChanges({ db, prefix: prefixA, remote: remoteA, check: () => {}, library: hA.lib });
  assert.equal(sync1.changedBlobs, true);
  assert.equal(sync1.reconcileAssetBlobs, true);
  assert.equal(sync1.reconcileFontBlobs, true);
  assert.equal(sync1.hasChanges, true);

  // Simulate partial pagination failure (fail on page 2 of asset-blob list) -> ZERO deletions & durable intent persists!
  let assetListCalls = 0;
  drive.fault = (call, q) => {
    if (call.id === 'files' && (q.get('q') || '').includes("value='asset-blob'")) {
      assetListCalls++;
      if (assetListCalls >= 2) return Response.json({ error: { message: 'boom' } }, { status: 403 });
    }
    return null;
  };
  await assert.rejects(listAssetBlobs({ signal: undefined, check: () => {}, request: (u, o) => drive.request(u, o) }, db, scopeA));
  drive.fault = null;
  diag = await diagnoseSharedBlobs(db, scopeA);
  assert.equal(diag.uniqueAssetBlobs, 5, 'partial pagination failure must NEVER delete index entries');
  const cpAfterFail = await readSyncCheckpoint(db, prefixA);
  assert.equal(cpAfterFail.reconcileAssetBlobs, true, 'durable intent must survive failed reconcile after token advance');

  // Simulate reload: fresh syncChanges with ZERO new Drive events still reports reconcileAssetBlobs=true!
  const sync2 = await syncChanges({ db, prefix: prefixA, remote: remoteA, check: () => {}, library: hA.lib });
  assert.equal(sync2.reconcileAssetBlobs, true);
  assert.equal(sync2.reconcileFontBlobs, true);

  // Abort mid-scan -> ZERO deletions
  const ac = new AbortController();
  drive.fault = (call, q) => {
    if (call.id === 'files' && (q.get('q') || '').includes("value='asset-blob'") && q.get('pageToken')) {
      ac.abort(Error('cancelled'));
    }
    return null;
  };
  await assert.rejects(hA.lib.reconcileBlobs({ assets: true, fonts: true, cancel: ac.signal }));
  drive.fault = null;
  diag = await diagnoseSharedBlobs(db, scopeA);
  assert.equal(diag.uniqueAssetBlobs, 5, 'aborted scan must NEVER delete index entries');

  // Complete reconcile now succeeds; stale epoch must NOT clear intent, exact epoch MUST clear intent
  await hA.lib.reconcileBlobs({ assets: true, fonts: true });
  assert.equal(await hA.lib.clearBlobReconcileIntent({ assets: true, fonts: true, expectedEpoch: sync2.blobReconcileEpoch - 1 }), false, 'stale epoch must not clear newer intent');
  assert.equal((await readSyncCheckpoint(db, prefixA)).reconcileAssetBlobs, true);
  assert.equal(await hA.lib.clearBlobReconcileIntent({ assets: true, fonts: true, expectedEpoch: sync2.blobReconcileEpoch }), true);
  assert.equal((await readSyncCheckpoint(db, prefixA)).reconcileAssetBlobs, false);

  diag = await diagnoseSharedBlobs(db, scopeA);
  assert.equal(diag.uniqueAssetBlobs, 4, 'removed a-1 must be gone from index');
  assert.equal(diag.uniqueFontBlobs, 0, 'trashed last font blob must drop count to 0');

  // Re-discover a-1 with a new fileId
  addAsset('a-1-new', shas[0]);
  const sync3 = await syncChanges({ db, prefix: prefixA, remote: remoteA, check: () => {}, library: hA.lib });
  assert.equal(sync3.reconcileAssetBlobs, true);
  await hA.lib.reconcileBlobs({ assets: true, fonts: false });
  await hA.lib.clearBlobReconcileIntent({ assets: true, fonts: false, expectedEpoch: sync3.blobReconcileEpoch });
  diag = await diagnoseSharedBlobs(db, scopeA);
  assert.equal(diag.uniqueAssetBlobs, 5);

  // Account B index MUST be completely untouched, and ZERO Drive DELETE/PATCH calls occurred
  const diagB = await diagnoseSharedBlobs(db, scopeB);
  assert.equal(diagB.uniqueAssetBlobs, 1);
  assert.equal(drive.calls.filter(c => ['DELETE', 'PATCH'].includes(c.method)).length, 0);
});

// ---------- C6.3-A-R1 GAP-1 Regression Tests ----------

function makeActiveCloudFixture({
  clientId = 'cli-1',
  accountId = 'acc-A',
  epoch = 1,
  projects = [{ id: 'p1', name: 'P1', resources: [{ id: 'r1', name: 'img.png', src: 'data:image/png;base64,AA==' }] }],
  docs = [sampleDoc('d1', 'p1', 'Doc1')],
  fonts = [{ id: 'f1', family: 'MyFont', signature: 'sig-f1', data: 'data:font/ttf;base64,AA==' }],
  cloudResources = [],
  cloudFonts = [],
  rows = null,
} = {}) {
  const storage = makeStorage({
    [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId, accountId, auto: true }),
  });
  const ctx = {
    clientId,
    accountId,
    bootstrapped: true,
    connectionError: '',
    connectionEpoch: epoch,
    account: { session: { view: () => ({ status: 'connected' }) } },
    projects: new Map(projects.map(p => [p.id, { clientId, accountId, projectId: p.id, name: p.name }])),
    resMeta: new Map(),
  };
  const sync = {
    context: ctx,
    online: true,
    projects: () => projects.map(p => ({ id: p.id, name: p.name, resources: p.resources || [] })),
    rows: () => rows ?? docs.map(d => ({
      projectId: d.projectId, docId: d.id, title: d.title, local: d, cloud: true, linked: true, remote: { revisionId: 'r1' },
    })),
    fonts: { listUnifiedFonts: () => cloudFonts },
  };
  const host = {
    projectList: () => projects,
    localDocs: () => docs,
    fonts: () => fonts,
  };
  const projectView = pid => ({
    resources: cloudResources.filter(r => r.projectId === pid).map(r => r.resource),
  });
  return { storage, ctx, sync, host, projectView, projects, docs, fonts };
}

test('C6.3-A-R1 GAP-1 (P1): verifySnapshot catches missing project/doc/resource/font and empty src/data even when live host is stable', async t => {
  const db = await freshDb(t);
  const f = makeActiveCloudFixture();
  const preflight = createBackupPreflight({
    getDb: () => db,
    storage: f.storage,
    sync: f.sync,
    host: f.host,
    manager: { get: () => ({ name: 'Account A' }) },
    projectView: f.projectView,
    choose: async () => ({ action: 'proceed' }),
  });
  const res = await preflight({ selectedIds: null, recipients: ['google:acc-A'], entryPoint: 'google-drive' });
  assert.equal(res.ok, true);
  assert.equal(res.complete, true);

  // Valid snapshot passes
  await res.verifySnapshot({ projects: f.projects, docs: f.docs, fonts: f.fonts, settings: [] });

  // Missing project in actual snapshotData while live host is unchanged
  await assert.rejects(
    res.verifySnapshot({ projects: [], docs: f.docs, fonts: f.fonts, settings: [] }),
    { code: 'backup_snapshot_incomplete' },
  );

  // Missing doc in actual snapshotData while live host is unchanged
  await assert.rejects(
    res.verifySnapshot({ projects: f.projects, docs: [], fonts: f.fonts, settings: [] }),
    { code: 'backup_snapshot_incomplete' },
  );

  // Missing resource in actual snapshotData while project ID p1 is still present
  await assert.rejects(
    res.verifySnapshot({ projects: [{ id: 'p1', name: 'P1', resources: [] }], docs: f.docs, fonts: f.fonts, settings: [] }),
    { code: 'backup_snapshot_incomplete' },
  );

  // Resource with empty src in actual snapshotData
  await assert.rejects(
    res.verifySnapshot({ projects: [{ id: 'p1', name: 'P1', resources: [{ id: 'r1', name: 'img.png', src: '' }] }], docs: f.docs, fonts: f.fonts, settings: [] }),
    { code: 'backup_snapshot_incomplete' },
  );

  // Missing font in actual snapshotData
  await assert.rejects(
    res.verifySnapshot({ projects: f.projects, docs: f.docs, fonts: [], settings: [] }),
    { code: 'backup_snapshot_incomplete' },
  );

  // Font with empty data in actual snapshotData
  await assert.rejects(
    res.verifySnapshot({ projects: f.projects, docs: f.docs, fonts: [{ id: 'f1', family: 'MyFont', signature: 'sig-f1', data: '' }], settings: [] }),
    { code: 'backup_snapshot_incomplete' },
  );

  // Extra unexpected doc in actual snapshotData
  await assert.rejects(
    res.verifySnapshot({ projects: f.projects, docs: [...f.docs, sampleDoc('d-extra', 'p1')], fonts: f.fonts, settings: [] }),
    { code: 'backup_snapshot_drift' },
  );
});

test('C6.3-A-R1 GAP-1 (P1): local-only transition to cloud scope and local resource/font omissions are caught by verifySnapshot', async t => {
  const db = await freshDb(t);
  const storage = makeStorage();
  const projects = [{ id: 'p-local', name: 'Local', resources: [{ id: 'r-local', name: 'a.png', src: 'data:image/png;base64,AA==' }] }];
  const docs = [sampleDoc('d-local', 'p-local', 'Local Doc')];
  const fonts = [{ id: 'f-local', family: 'LocalFont', signature: 'sig-l', data: 'data:font/ttf;base64,AA==' }];
  const sync = { context: null, online: false, rows: () => [], projects: () => [], fonts: { listUnifiedFonts: () => [] } };
  const host = { projectList: () => projects, localDocs: () => docs, fonts: () => fonts };

  const preflight = createBackupPreflight({
    getDb: () => db,
    storage,
    sync,
    host,
    manager: { get: () => null },
    choose: async () => assert.fail('pure local must not prompt'),
  });
  const res = await preflight({ selectedIds: null, recipients: [], entryPoint: 'local-zip' });
  assert.equal(res.ok, true);
  assert.equal(res.report.hasCloudData, false);
  assert.deepEqual(res.manifestExtension, {});

  // Even in pure local mode, missing resource/font in actual snapshotData is rejected!
  await assert.rejects(
    res.verifySnapshot({ projects: [{ id: 'p-local', name: 'Local', resources: [] }], docs, fonts, settings: [] }),
    { code: 'backup_snapshot_incomplete' },
  );
  await assert.rejects(
    res.verifySnapshot({ projects, docs, fonts: [], settings: [] }),
    { code: 'backup_snapshot_incomplete' },
  );

  // Transition from local-only to cloud scope BEFORE snapshot creation must be rejected!
  storage.setItem(WORKSPACE_PREF_KEY, JSON.stringify({ clientId: 'cli-1', accountId: 'acc-1', auto: true }));
  await assert.rejects(
    res.verifySnapshot({ projects, docs, fonts, settings: [] }),
    { code: 'session_changed' },
  );
});

test('C6.3-A-R1 GAP-1 (P1): resource composition/exclusion change under same project ID and selectedIds scoping', async t => {
  const db = await freshDb(t);
  const f = makeActiveCloudFixture({
    projects: [
      { id: 'p1', name: 'P1', resources: [{ id: 'r1', name: 'a.png', src: 'data:image/png;base64,AA==' }] },
      { id: 'p2', name: 'P2', resources: [{ id: 'r2', name: 'b.png', src: 'data:image/png;base64,BB==' }] },
    ],
    docs: [sampleDoc('d1', 'p1'), sampleDoc('d2', 'p2')],
    cloudResources: [
      { projectId: 'p1', resource: { id: 'r-cloud-1', name: 'c1.png', cloud: true, local: false } },
    ],
  });

  const preflight = createBackupPreflight({
    getDb: () => db,
    storage: f.storage,
    sync: f.sync,
    host: f.host,
    manager: { get: () => ({ name: 'Account A' }) },
    projectView: f.projectView,
    choose: async () => ({ action: 'partial' }),
  });

  // Selective archive for p1 ONLY: omits p2 intentionally
  const sel = await preflight({ selectedIds: ['p1'], recipients: [], entryPoint: 'local-zip' });
  assert.equal(sel.ok, true);
  assert.equal(sel.partial, true);
  // Passing p1-only snapshot passes (p2 omitted)
  await sel.verifySnapshot({
    projects: [f.projects[0]],
    docs: [f.docs[0]],
    fonts: f.fonts,
    settings: [],
  });
  // Missing p1's local resource still fails
  await assert.rejects(
    sel.verifySnapshot({
      projects: [{ id: 'p1', name: 'P1', resources: [] }],
      docs: [f.docs[0]],
      fonts: f.fonts,
      settings: [],
    }),
    { code: 'backup_snapshot_incomplete' },
  );

  // Changing resource exclusions while keeping project ID p1 unchanged changes fingerprint -> drift!
  f.projects[0].resources.push({ id: 'r1-new', name: 'new.png', src: 'data:image/png;base64,CC==' });
  await assert.rejects(
    sel.verifySnapshot({
      projects: [f.projects[0]],
      docs: [f.docs[0]],
      fonts: f.fonts,
      settings: [],
    }),
    { code: 'backup_snapshot_drift' },
  );
});

test('C6.3-A-R1 GAP-1 (P1): context switch or epoch change before/during materialize and before snapshot aborts with session_changed', async t => {
  const db = await freshDb(t);

  // 1. Account switch A -> B during choose() before materialize -> 0 downloads
  {
    const localProjects = [];
    const storage = makeStorage({ [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId: 'cli-1', accountId: 'acc-A', auto: true }) });
    const ctxA = {
      clientId: 'cli-1', accountId: 'acc-A', bootstrapped: true, connectionError: '', connectionEpoch: 1,
      account: { session: { view: () => ({ status: 'connected' }) } },
      projects: new Map([['p-cloud', { clientId: 'cli-1', accountId: 'acc-A', projectId: 'p-cloud', name: 'CloudP' }]]),
      resMeta: new Map(),
    };
    const ctxB = {
      clientId: 'cli-1', accountId: 'acc-B', bootstrapped: true, connectionError: '', connectionEpoch: 2,
      account: { session: { view: () => ({ status: 'connected' }) } },
      projects: new Map(),
      resMeta: new Map(),
    };
    let downloads = 0;
    const sync = {
      context: ctxA,
      online: true,
      projects: () => [{ id: 'p-cloud', name: 'CloudP', resources: [] }],
      rows: () => [],
      fonts: { listUnifiedFonts: () => [] },
      async materializeProject() { downloads++; },
    };
    const host = { projectList: () => localProjects, localDocs: () => [], fonts: () => [] };
    const preflight = createBackupPreflight({
      getDb: () => db, storage, sync, host, manager: { get: id => ({ name: id }) },
      choose: async () => {
        // Switch account while dialog is open!
        sync.context = ctxB;
        storage.setItem(WORKSPACE_PREF_KEY, JSON.stringify({ clientId: 'cli-1', accountId: 'acc-B', auto: true }));
        return { action: 'download' };
      },
    });
    const res = await preflight({ selectedIds: null, recipients: ['google:acc-A'], entryPoint: 'google-drive' });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'session_changed');
    assert.equal(downloads, 0, 'materialize must NOT start after account switch');

    // Direct call to materializeMissingForBackup with stale report also executes 0 downloads
    const direct = await materializeMissingForBackup({ report: res.report, sync, host, storage });
    assert.equal(direct.sessionChanged, true);
    assert.equal(downloads, 0);
  }

  // 2. Account switch A -> B mid-download (complete on B, recipient is google:acc-A) must abort as session_changed
  {
    const storage = makeStorage({ [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId: 'cli-1', accountId: 'acc-A', auto: true }) });
    const ctxA = {
      clientId: 'cli-1', accountId: 'acc-A', bootstrapped: true, connectionError: '', connectionEpoch: 1,
      account: { session: { view: () => ({ status: 'connected' }) } },
      projects: new Map([['p1', { clientId: 'cli-1', accountId: 'acc-A', projectId: 'p1', name: 'P1' }]]),
      resMeta: new Map(),
      library: {
        async source(pid, did) {
          // Simulate switching from A to B while downloading doc from A!
          sync.context = ctxB;
          storage.setItem(WORKSPACE_PREF_KEY, JSON.stringify({ clientId: 'cli-1', accountId: 'acc-B', auto: true }));
          return { doc: sampleDoc(did, pid), dependencies: { fonts: [], shapeCatalogEntries: [], listMarkers: [] } };
        },
      },
    };
    const ctxB = {
      clientId: 'cli-1', accountId: 'acc-B', bootstrapped: true, connectionError: '', connectionEpoch: 2,
      account: { session: { view: () => ({ status: 'connected' }) } },
      projects: new Map(),
      resMeta: new Map(),
    };
    let resourceDownloads = 0;
    const sync = {
      context: ctxA,
      online: true,
      projects: () => [{ id: 'p1', name: 'P1', resources: [] }],
      rows: () => [{ projectId: 'p1', docId: 'd1', title: 'D1', cloud: true, local: null, remote: { revisionId: 'r1' } }],
      lookup: () => sync.rows()[0],
      resources: { async ensureResourceData() { resourceDownloads++; } },
      fonts: { listUnifiedFonts: () => [] },
    };
    const host = {
      projectList: () => [{ id: 'p1', name: 'P1', resources: [] }],
      localDocs: () => [],
      fonts: () => [],
      async materializeForBackup() { assert.fail('must not persist downloaded doc after session change'); },
    };
    const prompts = [];
    const preflight = createBackupPreflight({
      getDb: () => db, storage, sync, host, manager: { get: id => ({ name: id }) },
      projectView: () => ({ resources: [{ id: 'r-miss', name: 'miss.png', cloud: true, local: false }] }),
      choose: async report => {
        prompts.push(report.activeScope?.accountId);
        return { action: 'download' };
      },
    });
    const res = await preflight({ selectedIds: null, recipients: ['google:acc-A'], entryPoint: 'google-drive' });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'session_changed');
    assert.equal(resourceDownloads, 0, 'subsequent resource download loop must abort immediately');
    assert.equal(prompts.length, 1);
  }

  // 3. Epoch change before snapshot/verifySnapshot rejects with session_changed
  {
    const f = makeActiveCloudFixture({ epoch: 1 });
    const preflight = createBackupPreflight({
      getDb: () => db, storage: f.storage, sync: f.sync, host: f.host,
      manager: { get: () => ({ name: 'Acc A' }) }, projectView: f.projectView,
      choose: async () => ({ action: 'proceed' }),
    });
    const res = await preflight({ selectedIds: null, recipients: ['google:acc-A'], entryPoint: 'google-drive' });
    assert.equal(res.ok, true);
    f.ctx.connectionEpoch = 2;
    await assert.rejects(
      res.verifySnapshot({ projects: f.projects, docs: f.docs, fonts: f.fonts, settings: [] }),
      { code: 'session_changed' },
    );
  }
});

test('C6.3-A-R1 GAP-1 (P1): secondary prompt NEVER inherits old cross-account consent for a new source/destination pair', async t => {
  const db = await freshDb(t);
  const storage = makeStorage({ [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId: 'cli-1', accountId: 'acc-A', auto: true }) });
  const localProjects = [{ id: 'p1', name: 'P1', resources: [] }];
  const localDocs = [];
  const ctx = {
    clientId: 'cli-1', accountId: 'acc-A', bootstrapped: true, connectionError: '', connectionEpoch: 1,
    account: { session: { view: () => ({ status: 'connected' }) } },
    projects: new Map([['p1', { clientId: 'cli-1', accountId: 'acc-A', projectId: 'p1', name: 'P1' }]]),
    resMeta: new Map(),
    library: {
      async source(pid, did) {
        return { doc: sampleDoc(did, pid, 'Cloud Doc'), dependencies: { fonts: [], shapeCatalogEntries: [], listMarkers: [] } };
      },
    },
  };
  let docRowCloud = false;
  let downloaded = false;
  const sync = {
    context: ctx,
    online: true,
    projects: () => localProjects,
    rows: () => [{ projectId: 'p1', docId: 'd1', title: 'Cloud Doc', cloud: docRowCloud, local: localDocs[0] || null, remote: docRowCloud ? { revisionId: 'r1' } : null }],
    lookup: () => sync.rows()[0],
    resources: {
      async ensureResourceData() {
        // After downloading the resource, a cloud-linked doc for acc-A appears so transfer A -> B NOW requires consent!
        docRowCloud = true;
        downloaded = true;
      },
    },
    fonts: { listUnifiedFonts: () => [] },
  };
  const host = { projectList: () => localProjects, localDocs: () => localDocs, fonts: () => [] };
  const projectView = () => ({
    resources: downloaded ? [] : [{ id: 'r1', name: 'r1.png', cloud: true, local: false }],
  });

  // First attempt: prompt 1 gives valid consent for pair A->B, download triggers a partial failure
  // so prompt 2 opens; prompt 2 does NOT confirm consent -> MUST NOT inherit prompt 1 consent!
  let promptCalls = 0;
  let forceFail = true;
  const resourcesFail = {
    async ensureResourceData() {
      downloaded = true;
      if (forceFail) throw Error('Simulated failure after download');
      docRowCloud = true;
    },
  };
  sync.resources = resourcesFail;
  const deniedPreflight = createBackupPreflight({
    getDb: () => db, storage, sync, host, manager: { get: id => ({ name: id }) }, projectView,
    choose: async (report) => {
      promptCalls++;
      if (promptCalls === 1) {
        const key1 = buildTransferConsentKey(report);
        assert.ok(key1);
        return { action: 'download', crossAccountConsent: true, consentKey: key1 };
      }
      assert.equal(report.crossAccountTransfer.required, true);
      // User does NOT re-confirm consent on the secondary prompt!
      return { action: 'partial', crossAccountConsent: false, consentKey: null };
    },
  });
  const denied = await deniedPreflight({ selectedIds: null, recipients: ['google:acc-B'], entryPoint: 'google-drive' });
  assert.equal(promptCalls, 2);
  assert.equal(denied.ok, false);
  assert.match(denied.reason, /разными облачными аккаунтами/);

  // Second attempt: stale consentKey from another pair on secondary prompt is rejected!
  docRowCloud = false;
  downloaded = false;
  promptCalls = 0;
  const staleKeyPreflight = createBackupPreflight({
    getDb: () => db, storage, sync, host, manager: { get: id => ({ name: id }) }, projectView,
    choose: async (report) => {
      promptCalls++;
      const exactKey = buildTransferConsentKey(report);
      if (promptCalls === 1) {
        return { action: 'download', crossAccountConsent: true, consentKey: exactKey };
      }
      return { action: 'partial', crossAccountConsent: true, consentKey: 'stale-other-pair-key' };
    },
  });
  const staleDenied = await staleKeyPreflight({ selectedIds: null, recipients: ['google:acc-B'], entryPoint: 'google-drive' });
  assert.equal(promptCalls, 2);
  assert.equal(staleDenied.ok, false);
  assert.match(staleDenied.reason, /разными облачными аккаунтами/);

  // Third attempt: user explicitly confirms exact consentKey on secondary prompt -> succeeds!
  docRowCloud = false;
  downloaded = false;
  forceFail = false;
  promptCalls = 0;
  const okPreflight = createBackupPreflight({
    getDb: () => db, storage, sync, host, manager: { get: id => ({ name: id }) }, projectView,
    choose: async (report) => {
      promptCalls++;
      const exactKey = buildTransferConsentKey(report);
      if (promptCalls === 1) {
        return { action: 'download', crossAccountConsent: true, consentKey: exactKey };
      }
      assert.ok(exactKey);
      return { action: 'proceed', crossAccountConsent: true, consentKey: exactKey };
    },
  });
  const allowed = await okPreflight({ selectedIds: null, recipients: ['google:acc-B'], entryPoint: 'google-drive' });
  assert.equal(promptCalls, 2, 'missing cloud doc after resource download opens secondary prompt which succeeds only with fresh consent');
  assert.equal(allowed.ok, true);
});

test('C6.3-A-R1 GAP-1 (P2): c63BackupCoverage is preserved in REAL ZIP bytes across ALL 5 backup paths (and U6 holds)', async t => {
  const db = await freshDb(t);
  const clientId = 'cli-1', accountId = 'acc-A';
  await runStoreTransaction(db, ['projects', 'docs', 'cloud_projects'], 'readwrite', s => {
    s('projects').put({ id: 'p1', name: 'P1', resources: [] });
    s('docs').put(sampleDoc('d1', 'p1', 'Doc1'));
    s('cloud_projects').put({ clientId, accountId, projectId: 'p-cloud', name: 'Cloud Only' });
  });
  const snap = await readWorkspaceSnapshot(db);
  const storage = makeStorage({
    [WORKSPACE_PREF_KEY]: JSON.stringify({ clientId, accountId, auto: true }),
  });
  const preflight = createBackupPreflight({
    getDb: () => db,
    storage,
    sync: { context: null, online: false, rows: () => [], projects: () => [], fonts: { listUnifiedFonts: () => [] } },
    host: null,
    manager: { get: () => ({ name: 'Acc A' }) },
    choose: async () => ({ action: 'partial', crossAccountConsent: false }),
  });

  const assertCoverage = async (bytes, expectedComplete, expectedExcludesHistory, label) => {
    const parsed = await readBackup(bytes);
    assert.equal(parsed.manifest.format, 'kartochnaya-backup-v1', label);
    const cov = parsed.manifest.extensions?.c63BackupCoverage;
    assert.ok(cov, `${label} must persist extensions.c63BackupCoverage in real ZIP manifest`);
    assert.equal(cov.complete, expectedComplete, `${label} complete`);
    assert.equal(cov.excludesDriveHistory, expectedExcludesHistory, `${label} excludesDriveHistory`);
    const text = JSON.stringify(parsed.manifest);
    assert.ok(!text.includes('cli-1') && !text.includes('acc-A'), `${label} must not leak account IDs`);
  };

  // Path 1: local-zip
  {
    const pre = await preflight({ selectedIds: null, recipients: [], entryPoint: 'local-zip' });
    assert.equal(pre.partial, true);
    const zip = await createBackup(snap, { extensions: pre.manifestExtension });
    await assertCoverage(zip.bytes, false, true, 'local-zip');

    // Pure local keeps empty extensions
    const pureDb = await freshDb(t);
    const purePreflight = createBackupPreflight({
      getDb: () => pureDb, storage: makeStorage(),
      sync: { context: null, online: false, rows: () => [], projects: () => [], fonts: { listUnifiedFonts: () => [] } },
      host: null, manager: { get: () => null }, choose: async () => assert.fail('must not prompt'),
    });
    const purePre = await purePreflight({ selectedIds: null, recipients: [], entryPoint: 'local-zip' });
    const pureZip = await createBackup({ projects: [], docs: [], fonts: [], settings: [] }, { extensions: purePre.manifestExtension });
    const parsedPure = await readBackup(pureZip.bytes);
    assert.deepEqual(parsedPure.manifest.extensions, {});
  }

  // Path 2: replace-safety (MUST NOT reread IDB — U6 contract!)
  {
    let savedBytes = null;
    const session = createReplacementSession({
      db: () => db,
      begin: () => readWorkspaceSnapshot(db),
      end: () => {},
      storage,
      download: async blob => { savedBytes = new Uint8Array(await blob.arrayBuffer()); },
      stop: () => {},
      reload: () => {},
    });
    await session.prepare();
    const origTx = db.transaction.bind(db);
    let txCalls = 0;
    db.transaction = (...args) => { txCalls++; return origTx(...args); };
    const pre = await preflight({ mode: 'safety', preparedCoverage: session.cloudCoverage(), entryPoint: 'replace-safety' });
    assert.equal(pre.partial, true);
    await session.downloadSafety({ extensions: pre.manifestExtension });
    db.transaction = origTx;
    assert.equal(txCalls, 0, 'replace-safety must NEVER reread IndexedDB (U6)');
    await assertCoverage(savedBytes, false, true, 'replace-safety');
    await session.cancel();
  }

  // Path 3: cloud-dialog (coordinator -> prepareWorkspaceBackup)
  {
    const pre = await preflight({ selectedIds: null, recipients: [], entryPoint: 'cloud-dialog' });
    let savedBytes = null;
    const coordinator = createCloudCoordinator({
      snapshot: async () => { await pre.verifySnapshot(snap); return snap; },
      preferences: () => ({}),
      providers: [],
    });
    const view = await coordinator.run([], { extensions: pre.manifestExtension });
    assert.ok(view.archive);
    await coordinator.save(blob => blob.arrayBuffer().then(b => { savedBytes = new Uint8Array(b); }));
    await assertCoverage(savedBytes, false, true, 'cloud-dialog');

    // Drift aborts before creating archive
    const badCoord = createCloudCoordinator({
      snapshot: async () => { throw Object.assign(Error('drift'), { code: 'backup_snapshot_drift' }); },
      preferences: () => ({}),
      providers: [],
    });
    const badView = await badCoord.run([], { extensions: pre.manifestExtension });
    assert.equal(badView.archive, null);
  }

  // Path 4: google-drive (manager.createCopies -> prepareDriveBackup)
  {
    const pre = await preflight({ selectedIds: null, recipients: ['google:acc-A'], entryPoint: 'google-drive' });
    const gStorage = makeStorage({ [CLIENT_ID_KEY]: 'cli-1.apps.googleusercontent.com' });
    let uploadedBytes = null;
    let uploadedFile = null;
    let folder = null;
    const manager = createDriveAccounts({
      storage: gStorage,
      sessionFactory: opts => createDriveSession({
        ...opts, online: () => true, supported: () => true,
        load: async () => ({ initTokenClient: cfg => ({ requestAccessToken: () => cfg.callback({ access_token: 'tok', expires_in: 3600, scope: DRIVE_SCOPE }) }) }),
        request: async (url, init) => {
          const u = new URL(url);
          if (u.pathname.endsWith('/about')) return Response.json({ user: { permissionId: 'acc-A', displayName: 'Acc A' } });
          if (u.pathname === '/drive/v3/files') {
            if (init.method === 'POST') { folder = { ...JSON.parse(init.body), id: 'folder-A' }; return Response.json(folder); }
            return Response.json({ files: folder ? [folder] : [] });
          }
          if (u.pathname === '/upload/drive/v3/files') {
            if (init.method === 'POST') {
              const meta = JSON.parse(init.body);
              manager._lastMeta = meta;
              return new Response(null, { headers: { Location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=u1' } });
            }
            uploadedBytes = init.body;
            uploadedFile = { ...manager._lastMeta, id: 'file-1', size: String(init.body.length) };
            return Response.json(uploadedFile, { status: 201 });
          }
          if (u.pathname.endsWith('/file-1')) return Response.json(uploadedFile);
          return Response.json(folder);
        },
      }),
    });
    manager.reload();
    t.after(() => manager.close());
    await manager.authorize(null); manager.authorize(null);
    await new Promise(r => setTimeout(r, 0));
    const results = await manager.createCopies(['acc-A'], {
      snapshot: async () => { await pre.verifySnapshot(snap); return snap; },
      preferences: () => ({}),
      extensions: pre.manifestExtension,
    });
    assert.deepEqual(results, [{ id: 'acc-A', saved: true }], `google-drive upload failed: ${manager.get('acc-A')?.result}`);
    await assertCoverage(uploadedBytes, false, true, 'google-drive');
  }

  // Path 5: yandex-disk (client.create)
  {
    const yPreflight = createBackupPreflight({
      getDb: () => db,
      storage,
      sync: { context: null, online: false, rows: () => [], projects: () => [], fonts: { listUnifiedFonts: () => [] } },
      host: null,
      manager: { get: () => ({ name: 'Acc A' }) },
      choose: async report => ({
        action: 'partial',
        crossAccountConsent: !!report.crossAccountTransfer.required,
        consentKey: report.crossAccountTransfer.consentKey,
      }),
    });
    const pre = await yPreflight({ selectedIds: null, recipients: ['yandex'], entryPoint: 'yandex-disk' });
    assert.equal(pre.ok, true);
    let listener, popup, authUrl, putBytes = null, putMeta = null;
    const win = {
      location: new URL('https://test.example'),
      addEventListener(_, fn) { listener = fn; },
      removeEventListener() {},
      open() { popup = { closed: false, close() { this.closed = true; }, location: { replace(v) { authUrl = new URL(v); } } }; return popup; },
    };
    const oauth = createOAuth({
      win,
      request: async (addr, init) => {
        const u = new URL(addr);
        if (u.pathname === '/token') return Response.json({ access_token: 'ytok', token_type: 'bearer', expires_in: 3600 });
        if (u.pathname === '/info') return Response.json({ id: 'y-acc-1' });
        if (u.pathname.endsWith('/upload')) {
          const name = u.searchParams.get('path').slice(5);
          putMeta = { name, path: 'app:/' + name, type: 'file', created: '2026-12-22T10:00:00Z' };
          return Response.json({ method: 'PUT', href: 'https://uploader1d.dst.yandex.net/u1' });
        }
        if (init.method === 'PUT') {
          putBytes = init.body;
          putMeta.size = init.body.byteLength;
          putMeta.sha256 = sha256Hex(init.body);
          return new Response(null, { status: 201 });
        }
        if (u.searchParams.get('path') === 'app:/') return Response.json({ type: 'dir', path: 'app:/' });
        return Response.json(putMeta);
      },
    });
    t.after(() => oauth.disconnect());
    oauth.configure('a'.repeat(32));
    oauth.connect();
    for (let i = 0; !authUrl && i < 200; i++) await new Promise(r => setTimeout(r, 5));
    listener({ origin: win.location.origin, source: popup, data: { type: 'kartochnaya-yandex-callback', state: authUrl.searchParams.get('state'), code: 'c1' } });
    for (let i = 0; !oauth.view().connected && i < 200; i++) await new Promise(r => setTimeout(r, 5));
    const yClient = createYandexClient(oauth);
    await yClient.create({
      snapshot: async () => { await pre.verifySnapshot(snap); return snap; },
      preferences: () => ({}),
      extensions: pre.manifestExtension,
    });
    await assertCoverage(putBytes, false, true, 'yandex-disk');
  }
});
