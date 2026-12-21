import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { readWorkspaceSnapshot } from '../src/backup/storage.mjs';
import { createBackup, readBackup, STORES } from '../src/backup/archive.mjs';
import { replaceWorkspace, createReplacementSession } from '../src/backup/replace.mjs';
import { CLOUD_STORES, classifyCloudDocKey, inspectCloudStores, WORKSPACE_PREF_KEY } from '../src/backup/cloud-safety.mjs';
import { createBackupPreflight, inspectBackupCompleteness } from '../src/cloud/google-drive/backup-preflight.mjs';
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
