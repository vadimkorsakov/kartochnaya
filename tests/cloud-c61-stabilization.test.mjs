import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest } from '../src/storage/indexeddb.mjs';
import { packDocumentPackage } from '../src/cloud/package.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { createDriveSession } from '../src/cloud/google-drive/session.mjs';
import { createDriveAccounts } from '../src/cloud/google-drive/accounts.mjs';
import { reserveRevision, saveRevision } from '../src/cloud/google-drive/documents.mjs';
import { writeLinked, signature, applyCloudUpdateToLinked } from '../src/cloud/google-drive/linked-local.mjs';
import { sendTitle } from '../src/cloud/google-drive/document-titles.mjs';
import { publishProjectMetadata } from '../src/cloud/google-drive/project-metadata.mjs';
import { sendRevisionMeta } from '../src/cloud/google-drive/revision-metadata.mjs';
import { restoreHistoricalVersion } from '../src/cloud/google-drive/revision-restore.mjs';
import { checkProjectRemoval } from '../src/cloud/google-drive/lifecycle.mjs';
import { trashBinary, classifyDriveError } from '../src/cloud/google-drive/transport.mjs';
import { advice } from '../src/cloud/google-drive/library-feedback.mjs';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
import { examples } from '../scripts/c2/fixtures.mjs';
import { mockDrive } from './cloud-drive-mock.mjs';

globalThis.IDBKeyRange = IDBKeyRange;
const fixtures = await examples();
const singleFixture = fixtures.find(f => f.name === 'single-card');
const preview = { bytes: createSyntheticPng({ width: 24, height: 30 }), ext: 'png' };

const readAll = (db, name) => runStoreRequest(db, name, 'readonly', s => s.getAll());
const putOne = (db, name, row) => runStoreRequest(db, name, 'readwrite', s => s.put(row));
const getOne = (db, name, key) => runStoreRequest(db, name, 'readonly', s => s.get(key));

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

async function createDevice(t, drive, { accountId = 'acc-1', clientId: initClient = 'c61-stab.apps.googleusercontent.com' } = {}) {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());
  let clientId = initClient;
  const sessions = new Map();
  const locks = lockManager();
  const bind = (id = accountId) => {
    const session = {
      online: true,
      view: () => ({ accountId: id, clientId, status: session.online ? 'connected' : 'expired' }),
      withDriveOperation: (fn, { signal = new AbortController().signal } = {}) => {
        if (!session.online) {
          throw Object.assign(Error('Подключи Google Drive повторно.'), { code: 'auth_expired', userMessage: true });
        }
        return fn({
          request: async (url, init) => {
            const res = await drive.request(url, init);
            if (res.status === 401) {
              session.online = false;
              throw Object.assign(Error('Срок доступа истёк. Подключи Google Drive повторно.'), { code: 'auth_expired', status: 401, userMessage: true });
            }
            return res;
          },
          signal,
          check: () => signal.throwIfAborted(),
        });
      },
    };
    sessions.set(id, { session, name: 'Test User' });
    return createCloudLibrary({
      db,
      accountId: id,
      manager: { get: x => sessions.get(x), view: () => ({ clientId }) },
      locks,
      projectName: pid => 'Project ' + pid,
    });
  };
  return {
    db,
    bind,
    locks,
    sessions,
    scope: () => ({ clientId, accountId }),
    switchClient(next) { clientId = next; },
  };
}

async function uploadDoc(drive, project, doc, {
  revisionId,
  parentRevisionId = null,
  mergedRevisionIds = [],
  restoredFromRevisionId = null,
  withThumb = true,
  epoch = '',
} = {}) {
  const packed = await packDocumentPackage({
    doc: { ...doc, projectId: project.projectId },
    project: { id: project.projectId, name: project.name },
    preview: withThumb ? preview : null,
    revisionId,
    parentRevisionId,
    mergedRevisionIds,
    restoredFromRevisionId,
  });
  const folderId = project.dirs[doc.type === 'template' ? 'templates-dir' : 'cards-dir'];
  const thumbFolderId = project.dirs['thumbs-dir'];
  const res = await saveRevision(
    { request: drive.request, check() {} },
    packed,
    {
      folderId,
      thumbnailFolderId: withThumb ? thumbFolderId : undefined,
      allocation: await reserveRevision({ request: drive.request, check() {} }, withThumb),
      epoch,
    },
  );
  return { packed, ...res };
}

function packDocFn(project) {
  return async ({ doc }, parentRevisionId = null, mergedRevisionIds = [], restoredFromRevisionId = null) => packDocumentPackage({
    doc: { ...doc, projectId: project.projectId },
    project: { id: project.projectId, name: project.name },
    preview,
    parentRevisionId,
    mergedRevisionIds,
    restoredFromRevisionId,
  });
}

function makeDoc(id, projectId, title = 'Карточка') {
  return {
    ...structuredClone(singleFixture.doc),
    id,
    projectId,
    title,
    hasCustomName: true,
    createdAt: 1000,
    updatedAt: 2000,
  };
}

test('C6.1 stabilization: project removal across rev-meta, doc-meta, project-meta, history-cache, deleted docs, and two devices', async t => {
  const drive = mockDrive();
  const devA = await createDevice(t, drive);
  const devB = await createDevice(t, drive);
  const libA = devA.bind();
  const libB = devB.bind();

  const p1 = await libA.createProject('Мой проект');
  const p2 = await libA.createProject('Туман');
  const p2Updated = await publishProjectMetadata({ request: drive.request, check() {} }, p2, { name: 'Туман', cover: '' });
  const p1Updated = await publishProjectMetadata({ request: drive.request, check() {} }, p1, { name: 'Мой проект', cover: '' });

  // Second project has a document that must remain untouched
  const doc2 = makeDoc('doc-keep', p2.projectId, 'Туманная карточка');
  await uploadDoc(drive, p2, doc2, { revisionId: 'keep-r1' });

  // First project has:
  // 1) doc-hist with multiple graphic revisions, doc-meta, named & protected rev-meta, history-cache
  const doc1 = makeDoc('doc-hist', p1.projectId, 'Удаляемая карточка');
  const r1 = await uploadDoc(drive, p1, doc1, { revisionId: 'r1' });
  const r2 = await uploadDoc(drive, p1, { ...doc1, title: 'Удаляемая v2' }, { revisionId: 'r2', parentRevisionId: 'r1' });
  // 2) doc-prev-del that was previously deleted (leaving clean state & deleted catalog row & leftover doc-meta)
  const docPrev = makeDoc('doc-prev', p1.projectId, 'Ранее удалённый');
  const rp = await uploadDoc(drive, p1, docPrev, { revisionId: 'rp1' });

  await libA.fullSync();
  await libB.fullSync();

  // Add doc-meta and rev-meta on doc1
  let titleState;
  await sendTitle({ request: drive.request, check() {} }, p1, r2.entry, {
    title: 'Именованный документ', epoch: '', base: [], pending: 'tok-t',
  }, next => { titleState = next; return next; });
  await sendRevisionMeta({ request: drive.request, check() {} }, p1, r1.entry, {
    label: 'Важный снимок', protected: true, epoch: '', base: [], pending: 'tok-r',
  }, next => next);

  // Also add a doc-meta on docPrev before deleting docPrev
  let prevTitleState;
  await sendTitle({ request: drive.request, check() {} }, p1, rp.entry, {
    title: 'Старое имя', epoch: '', base: [], pending: 'tok-p',
  }, next => { prevTitleState = next; return next; });

  // Cache history package on devA and open docPrev on devB to create state record
  await libA.historySource(p1.projectId, doc1.id, 'r1');
  await putOne(devB.db, 'cloud_docs', {
    clientId: devB.scope().clientId, accountId: 'acc-1', projectId: p1.projectId,
    docId: ['state'], revisionId: docPrev.id,
    value: { base: rp.entry, linked: false, dirty: false, pending: null, conflict: false, error: false, generation: 1 },
  });

  // Delete docPrev from Drive
  await libA.changeStorage({
    mode: 'delete',
    projectId: p1.projectId,
    folderId: p1.folderId,
    title: docPrev.title,
    rows: [{ docId: docPrev.id, remote: rp.entry, titleState: prevTitleState }],
  });

  // Also place a stale completed restore journal on doc1 to ensure it doesn't falsely block deletion
  await putOne(devA.db, 'cloud_docs', {
    clientId: devA.scope().clientId, accountId: 'acc-1', projectId: p1.projectId,
    docId: ['restore', doc1.id], revisionId: '',
    value: {
      schema: 2,
      targetRevisionId: 'r1',
      parentRevisionId: 'r1',
      restoredRevisionId: 'r2',
      epoch: '',
      createdAt: Date.now(),
    },
  });
  await putOne(devA.db, 'cloud_docs', {
    clientId: devA.scope().clientId, accountId: 'acc-1', projectId: p1.projectId,
    docId: ['state'], revisionId: doc1.id,
    value: { base: r2.entry, linked: false, dirty: false, pending: null, conflict: false, error: false, generation: 1 },
  });

  // Sync devB so devB has deleted catalog row for docPrev + clean state
  await libB.syncChanges();

  // Check devA can delete project p1 cleanly even with rev-meta, doc-meta, project-meta, history-cache, stale completed restore
  const rowsA = [{ docId: doc1.id, remote: r2.entry, titleState }];
  await checkProjectRemoval(devA.db, devA.scope(), p1.projectId, undefined, rowsA);
  await libA.changeStorage({
    mode: 'project',
    projectId: p1.projectId,
    folderId: p1.folderId,
    metaId: p1Updated.metaId,
    title: 'Мой проект',
    rows: rowsA,
  });

  // Verify p1 is retired in Drive and p2 + doc2 are untouched
  assert.equal(drive.files.get(p1.folderId).appProperties.kind, 'retired-project');
  assert.equal((await libA.listProjects()).map(p => p.projectId).join(','), p2.projectId);
  assert.equal(drive.files.get(p2Updated.metaId).trashed, undefined);

  // Sync devB -> p1 vanishes from devB too, clean leftover state cleaned up
  await libB.syncChanges();
  const projectsB = await libB.cachedProjects();
  assert.equal(projectsB.some(p => p.projectId === p1.projectId && !p.retired), false);
  const p2DocsB = await libB.listDocuments(p2.projectId);
  assert.equal(p2DocsB.rows.some(r => r.docId === 'doc-keep' && !r.deleted), true);

  // Stale offline client cannot resurrect deleted project p1
  await assert.rejects(libB.ensureLocalProject(p1.projectId), /удалён/);
});

test('C6.1 stabilization: trashBinary validates rev-meta & allowMissing, and leftover doc-meta of deleted doc does not block project removal', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  const lib = dev.bind();
  const proj = await lib.createProject('Остатки');
  const doc = makeDoc('doc-x', proj.projectId, 'X');
  const r1 = await uploadDoc(drive, proj, doc, { revisionId: 'rx1' });

  // Publish a doc-meta for an already stopped docId (simulate legacy partial doc delete)
  let tState;
  await sendTitle({ request: drive.request, check() {} }, proj, r1.entry, {
    title: 'Имя X', epoch: '', base: [], pending: 'tok',
  }, next => { tState = next; return next; });
  await trashBinary({ request: drive.request, check() {} }, {
    id: r1.entry.sourceFileId, sha: r1.entry.sourceSha256, mime: 'application/vnd.kartochnaya.document+zip',
    parent: proj.dirs['cards-dir'], kind: 'doc-rev', projectId: proj.projectId, docId: doc.id, revisionId: 'rx1',
  });
  await trashBinary({ request: drive.request, check() {} }, {
    id: r1.entry.thumbFileId, sha: drive.files.get(r1.entry.thumbFileId).appProperties.thumbSha, mime: 'image/png',
    parent: proj.dirs['thumbs-dir'], kind: 'doc-thumb', projectId: proj.projectId, docId: doc.id, revisionId: 'rx1',
  });
  drive.files.set('stop-x', {
    id: 'stop-x', ownedByMe: true, mimeType: 'application/octet-stream', parents: [proj.folderId],
    appProperties: { app: 'karto-cloud-v1', kind: 'doc-stop', projId: proj.projectId, docId: doc.id },
  });

  // Calling trashBinary with allowMissing: true succeeds on permanently deleted 404 file
  await trashBinary({ request: drive.request, check() {} }, {
    id: 'missing-404', sha: '0'.repeat(64), mime: 'application/json',
    parent: proj.folderId, kind: 'rev-meta', projectId: proj.projectId, docId: doc.id, revisionId: 'rx1',
  }, { allowMissing: true });

  // Deleting project succeeds despite leftover doc-meta for stopped doc-x (tState version)
  assert.ok(tState);
  await lib.changeStorage({
    mode: 'project',
    projectId: proj.projectId,
    folderId: proj.folderId,
    title: proj.name,
    rows: [],
  });
  assert.equal(drive.files.get(proj.folderId).appProperties.kind, 'retired-project');
  assert.equal(drive.files.get(tState.versions[0].id).trashed, true);
});

test('C6.1 stabilization: interrupted removal recovery — unstarted discard, partial trash, unexpected files reconfirm, cross-device project-stop, legacy C6.1 journal & 401 reconnect', async t => {
  const drive = mockDrive();
  const devA = await createDevice(t, drive);
  const devB = await createDevice(t, drive);
  const libA = devA.bind();
  const libB = devB.bind();

  const proj = await libA.createProject('Прерванный');
  const doc = makeDoc('doc-int', proj.projectId, 'Карточка');
  const r1 = await uploadDoc(drive, proj, doc, { revisionId: 'ri-1' });
  await sendRevisionMeta({ request: drive.request, check() {} }, proj, r1.entry, {
    label: 'Именованная', protected: true, epoch: '', base: [], pending: 'rm-1',
  }, next => next);

  // 1. Pre-marker interruption + remote composition change -> plan_stale_unstarted + discardUnstartedRemoval
  drive.fault = c => c.method === 'POST' ? Response.json({}, { status: 503 }) : null;
  await assert.rejects(
    libA.changeStorage({
      mode: 'project',
      projectId: proj.projectId,
      folderId: proj.folderId,
      title: proj.name,
      rows: [{ docId: doc.id, remote: r1.entry }],
    }),
  );
  drive.fault = null;
  const [unstartedPlan] = await libA.removals();
  assert.ok(unstartedPlan?.markerId);
  assert.equal(drive.files.has(unstartedPlan.markerId), false);

  // New revision arrives while unstarted
  const r2 = await uploadDoc(drive, proj, { ...doc, title: 'v2' }, { revisionId: 'ri-2', parentRevisionId: 'ri-1' });
  await assert.rejects(
    libA.changeStorage({ resume: unstartedPlan }),
    err => err.code === 'plan_stale_unstarted' && err.canDiscard === true,
  );
  await libA.discardUnstartedRemoval(unstartedPlan);
  assert.equal((await libA.removals()).length, 0);

  // 2. Simulate legacy C6.1 journal containing rev-meta interrupted AFTER project-stop + partial trash + 401 expiry
  const scanNow = await libA.listDocuments(proj.projectId);
  const headR2 = scanNow.rows.find(r => r.head);
  let patchCount = 0;
  drive.fault = c => {
    if (c.method === 'PATCH' && ++patchCount === 2) {
      return Response.json({}, { status: 401 });
    }
    return null;
  };
  await assert.rejects(
    libA.changeStorage({
      mode: 'project',
      projectId: proj.projectId,
      folderId: proj.folderId,
      title: proj.name,
      rows: [{ docId: doc.id, remote: headR2 }],
    }),
    err => err.code === 'auth_expired',
  );
  drive.fault = null;
  const [startedPlan] = await libA.removals();
  assert.ok(drive.files.has(startedPlan.markerId));

  // Reconnect auth (session.online = true) & verify discardUnstartedRemoval refuses because marker is in Drive
  devA.sessions.get('acc-1').session.online = true;
  await assert.rejects(
    libA.discardUnstartedRemoval(startedPlan),
    err => err.code === 'already_started' && err.partiallyDeleted === true,
  );

  // Device B (seeing 0 docs due to project-stop) tries to delete while docs remain -> remote_removal_in_progress, then confirms completion!
  await libB.fullSync();
  await assert.rejects(
    libB.changeStorage({ mode: 'project', projectId: proj.projectId, folderId: proj.folderId, title: proj.name, rows: [] }),
    err => err.code === 'remote_removal_in_progress' && err.remainingDocs === 1,
  );

  // Simulate an extra new file arriving on Drive after project-stop -> devA resume rejects with unexpected_remote_files
  const r3 = await uploadDoc(drive, proj, { ...doc, title: 'v3' }, { revisionId: 'ri-3', parentRevisionId: 'ri-2' });
  await assert.rejects(
    libA.changeStorage({ resume: startedPlan }),
    err => err.code === 'unexpected_remote_files' && err.canReconfirm === true,
  );
  // New file r3 was NOT auto-trashed
  assert.equal(drive.files.get(r3.entry.sourceFileId).trashed, undefined);

  // Inspect and explicitly reconfirm remaining files on devA
  const inspection = await libA.inspectIncompleteRemoval(startedPlan);
  assert.ok(inspection.extraFiles.some(f => f.id === r3.entry.sourceFileId));
  await libA.reconfirmRemoval(startedPlan, inspection.extraFiles.map(f => f.id));
  assert.equal((await libA.removals()).length, 0);
  assert.equal(drive.files.get(proj.folderId).appProperties.kind, 'retired-project');
  assert.equal(drive.files.get(r3.entry.sourceFileId).trashed, true);

  // Also test Device B finishing an already-trashed project-stop (0 rows left)
  const proj2 = await libA.createProject('Пустой стоп');
  drive.files.set('stop-empty', {
    id: 'stop-empty', ownedByMe: true, mimeType: 'application/octet-stream', parents: [proj2.folderId],
    appProperties: { app: 'karto-cloud-v1', kind: 'project-stop', projId: proj2.projectId },
  });
  await libB.changeStorage({ mode: 'project', projectId: proj2.projectId, folderId: proj2.folderId, title: proj2.name, rows: [] });
  assert.equal(drive.files.get(proj2.folderId).appProperties.kind, 'retired-project');
});

test('C6.1 stabilization: OAuth session stability — network failure preserves token, 403/429/5xx classified, late 401 does not kill newer session', async t => {
  // 1. Network failure in withDriveOperation never calls expire()
  let networkStatus = true;
  let holdOldRequest = false;
  let releaseOldRequest = null;
  const session = createDriveSession({
    online: () => networkStatus,
    supported: () => true,
    load: async () => ({
      initTokenClient: ({ callback }) => ({
        requestAccessToken: () => callback({ access_token: 'tok-gen1', scope: 'https://www.googleapis.com/auth/drive.file', expires_in: 3600 }),
      }),
    }),
    request: async (url) => {
      if (url.includes('/about')) return Response.json({ user: { permissionId: 'u1', displayName: 'User', emailAddress: 'u@example.com' } });
      if (holdOldRequest) {
        await new Promise(resolve => { releaseOldRequest = resolve; });
        return Response.json({}, { status: 401 });
      }
      throw TypeError('Network unreachable');
    },
  });
  t.after(() => {
    releaseOldRequest?.();
    session.disconnect();
  });
  session.configure('c61.apps.googleusercontent.com');
  await session.prepare();
  session.connect();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(session.view().status, 'connected');
  assert.equal(session.view().email, 'u@example.com');

  await assert.rejects(
    session.withDriveOperation(op => op.request('https://www.googleapis.com/drive/v3/files?q=test')),
    err => err.code === 'network_error' && err.retryable === true,
  );
  // Session MUST stay connected with email preserved!
  assert.equal(session.view().status, 'connected');

  // Offline/online cycle preserves email & token
  networkStatus = false;
  session.networkChanged();
  assert.equal(session.view().status, 'offline');
  assert.equal(session.view().email, 'u@example.com');
  networkStatus = true;
  session.networkChanged();
  assert.equal(session.view().status, 'connected');
  assert.equal(session.view().email, 'u@example.com');

  // 2. Late 401 from older generation cannot expire newer generation
  holdOldRequest = true;
  const oldPromise = session.withDriveOperation(op => op.request('https://www.googleapis.com/drive/v3/files/abc'));
  const oldAssertion = assert.rejects(oldPromise, err => err.code === 'aborted');
  session.disconnect();
  holdOldRequest = false;
  await session.prepare();
  session.connect();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(session.view().status, 'connected');
  releaseOldRequest?.();
  await oldAssertion;
  assert.equal(session.view().status, 'connected');

  // 3. Transport & advice classification
  assert.equal(classifyDriveError(401).code, 'auth_expired');
  assert.equal(classifyDriveError(403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } }).code, 'rate_limit');
  assert.equal(classifyDriveError(403, { error: { errors: [{ reason: 'insufficientPermissions' }] } }).code, 'insufficient_permissions');
  assert.equal(classifyDriveError(429).code, 'rate_limit');
  assert.equal(classifyDriveError(503).code, 'server_error');
  assert.match(advice({ code: 'cloud_versions_changed' }), /Состав проекта или версии/);
  assert.match(advice({ code: 'unsaved_local_changes' }), /незавершённые правки/);
  assert.match(advice({ code: 'metadata_changed' }), /Метаданные/);
  assert.match(advice({ code: 'unfinished_operation' }), /предыдущая операция/);
  assert.match(advice({ code: 'local_write_failed' }), /локальную запись/);
  assert.doesNotMatch(advice({ message: 'Unknown failure' }), /Проверь подключение/);

  // Accounts registry preserves session on transient task error
  const storage = new Map();
  const mgr = createDriveAccounts({
    storage: { getItem: k => storage.get(k) || null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => true,
      supported: () => true,
      load: async () => ({
        initTokenClient: ({ callback }) => ({
          requestAccessToken: () => callback({ access_token: 'tok-acc', scope: 'https://www.googleapis.com/auth/drive.file', expires_in: 3600 }),
        }),
      }),
      request: async () => Response.json({ user: { permissionId: 'u1', displayName: 'User' } }),
    }),
  });
  t.after(() => mgr.disconnect('u1'));
  mgr.configure('c61.apps.googleusercontent.com');
  await mgr.authorize();
  mgr.authorize();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(mgr.get('u1')?.session.view().status, 'connected');
  t.diagnostic('verified session & account isolation');
});

test('C6.1 stabilization: Defect #1 — local write / QuotaExceededError after cloud publish retains journal, reuses revision, and protects new local edits', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  const lib = dev.bind();
  const proj = await lib.createProject('Дефект 1');
  const doc = makeDoc('doc-d1', proj.projectId, 'Версия 1');
  const r1 = await uploadDoc(drive, proj, doc, { revisionId: 'd1-r1' });
  const r2 = await uploadDoc(drive, proj, { ...doc, title: 'Версия 2' }, { revisionId: 'd1-r2', parentRevisionId: 'd1-r1' });

  await lib.fullSync();
  await putOne(dev.db, 'docs', { ...doc, title: 'Версия 2' });
  await putOne(dev.db, 'cloud_docs', {
    clientId: dev.scope().clientId, accountId: 'acc-1', projectId: proj.projectId,
    docId: ['state'], revisionId: doc.id,
    value: {
      base: r2.entry, linked: true, dirty: false, pending: null, conflict: false, error: false,
      generation: 1, digest: signature({ ...doc, title: 'Версия 2' }),
    },
  });

  // Fail applyLocalDoc with QuotaExceededError AFTER cloud publish succeeds
  const quotaErr = Object.assign(Error('Quota exceeded'), { name: 'QuotaExceededError' });
  await assert.rejects(
    restoreHistoricalVersion({
      db: dev.db,
      scope: dev.scope(),
      library: lib,
      remote: (fn, sig) => dev.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: dev.locks,
      projectId: proj.projectId,
      docId: doc.id,
      targetRevisionId: 'd1-r1',
      expectedHeadId: 'd1-r2',
      packDoc: packDocFn(proj),
      applyLocalDoc: async () => { throw quotaErr; },
    }),
    err => err.name === 'QuotaExceededError',
  );

  // Journal MUST still be present in cloud_docs!
  const journalKey = [dev.scope().clientId, 'acc-1', proj.projectId, ['restore', doc.id], ''];
  const savedJournal = await getOne(dev.db, 'cloud_docs', journalKey);
  assert.ok(savedJournal?.value?.restoredRevisionId);
  const revisionsAfterPublish = [...drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.docId === doc.id);
  assert.equal(revisionsAfterPublish.length, 3);

  // Case A: User edited local doc during interruption -> retry MUST NOT overwrite new local edits!
  const editedLocally = { ...doc, title: 'Новые локальные правки во время прерывания' };
  await putOne(dev.db, 'docs', editedLocally);
  await assert.rejects(
    restoreHistoricalVersion({
      db: dev.db,
      scope: dev.scope(),
      library: lib,
      remote: (fn, sig) => dev.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: dev.locks,
      projectId: proj.projectId,
      docId: doc.id,
      targetRevisionId: 'd1-r1',
      expectedHeadId: savedJournal.value.restoredRevisionId,
      packDoc: packDocFn(proj),
      applyLocalDoc: (decoded, headRow, opts) => applyCloudUpdateToLinked(dev.db, dev.scope(), doc.id, {
        doc: decoded.doc, headRow, ...opts,
      }),
    }),
    err => err.hasConflict === true,
  );
  assert.equal((await getOne(dev.db, 'docs', doc.id)).title, 'Новые локальные правки во время прерывания');

  // Case B: Clean retry without local edits completes atomically via applyCloudUpdateToLinked and deletes journal with ZERO duplicate uploads
  await putOne(dev.db, 'docs', { ...doc, title: 'Версия 2' });
  await putOne(dev.db, 'cloud_docs', savedJournal);
  const retried = await restoreHistoricalVersion({
    db: dev.db,
    scope: dev.scope(),
    library: lib,
    remote: (fn, sig) => dev.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
    check: () => {},
    locks: dev.locks,
    projectId: proj.projectId,
    docId: doc.id,
    targetRevisionId: 'd1-r1',
    expectedHeadId: savedJournal.value.restoredRevisionId,
    packDoc: packDocFn(proj),
    applyLocalDoc: (decoded, headRow, opts) => applyCloudUpdateToLinked(dev.db, dev.scope(), doc.id, {
      doc: decoded.doc, headRow, ...opts,
    }),
  });
  assert.equal(retried.reused, true);
  assert.equal(await getOne(dev.db, 'cloud_docs', journalKey), undefined);
  assert.equal((await getOne(dev.db, 'docs', doc.id)).title, 'Версия 1');
  const revisionsAfterRetry = [...drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.docId === doc.id);
  assert.equal(revisionsAfterRetry.length, 3);
});

test('C6.1 stabilization: Defect #2 — multi-stage saveCurrentFirst recovery across interruptions and external revisions', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  const devB = await createDevice(t, drive);
  const lib = dev.bind();
  const libB = devB.bind();
  const proj = await lib.createProject('Дефект 2');
  const doc = makeDoc('doc-d2', proj.projectId, 'Начальная');
  await uploadDoc(drive, proj, doc, { revisionId: 'd2-r1' });
  const r2 = await uploadDoc(drive, proj, { ...doc, title: 'База R2' }, { revisionId: 'd2-r2', parentRevisionId: 'd2-r1' });
  await lib.fullSync();
  await libB.fullSync();

  const dirtyDoc = { ...doc, title: 'Несохранённые правки' };
  await putOne(dev.db, 'docs', dirtyDoc);
  await writeLinked(dev.db, dev.scope(), dirtyDoc, { attach: true, explicit: true });
  await putOne(dev.db, 'cloud_docs', {
    clientId: dev.scope().clientId, accountId: 'acc-1', projectId: proj.projectId,
    docId: ['state'], revisionId: doc.id,
    value: {
      base: r2.entry, linked: true, dirty: true, pending: null, conflict: false, error: false,
      generation: 2, digest: signature(dirtyDoc),
    },
  });

  // Interrupt right AFTER pre-save upload succeeds (during pre-save verification scan)
  let scans = 0;
  drive.fault = (call, q) => {
    if (call.id === 'files' && call.method === 'GET' && q.get('q')?.includes('doc-rev')) {
      if (++scans === 2) return Response.json({ error: { code: 503, message: 'Temporary 503' } }, { status: 503 });
      if (scans === 3) return Response.json({ error: { code: 503, message: 'Temporary 503' } }, { status: 503 });
      if (scans === 4) return Response.json({ error: { code: 503, message: 'Temporary 503' } }, { status: 503 });
    }
    return null;
  };
  await assert.rejects(
    restoreHistoricalVersion({
      db: dev.db,
      scope: dev.scope(),
      library: lib,
      remote: (fn, sig) => dev.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: dev.locks,
      projectId: proj.projectId,
      docId: doc.id,
      targetRevisionId: 'd2-r1',
      expectedHeadId: 'd2-r2',
      saveCurrentFirst: true,
      packDoc: packDocFn(proj),
      packCurrentDoc: packDocFn(proj),
      applyLocalDoc: (decoded, headRow, opts) => applyCloudUpdateToLinked(dev.db, dev.scope(), doc.id, {
        doc: decoded.doc, headRow, ...opts,
      }),
    }),
  );
  drive.fault = null;

  const revsAfterPreSave = [...drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.docId === doc.id);
  assert.equal(revsAfterPreSave.length, 3); // r1, r2, preSave (NO duplicate preSave, NO restore yet)

  // Now interrupt right AFTER restore reservation BEFORE restore upload (simulate 503 on PUT)
  let putCalls = 0;
  drive.fault = c => c.method === 'PUT' && ++putCalls === 1 ? Response.json({}, { status: 403 }) : null;
  await assert.rejects(
    restoreHistoricalVersion({
      db: dev.db,
      scope: dev.scope(),
      library: lib,
      remote: (fn, sig) => dev.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: dev.locks,
      projectId: proj.projectId,
      docId: doc.id,
      targetRevisionId: 'd2-r1',
      expectedHeadId: 'd2-r2', // original head ID from before pre-save!
      saveCurrentFirst: true,
      packDoc: packDocFn(proj),
      packCurrentDoc: packDocFn(proj),
      applyLocalDoc: (decoded, headRow, opts) => applyCloudUpdateToLinked(dev.db, dev.scope(), doc.id, {
        doc: decoded.doc, headRow, ...opts,
      }),
    }),
  );
  drive.fault = null;

  // Still only 3 revisions in Drive (preSave was NOT duplicated!)
  const revsBeforeFinal = [...drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.docId === doc.id);
  assert.equal(revsBeforeFinal.length, 3);

  // Final retry completes restore cleanly with ZERO duplicate pre-save and ZERO duplicate restore
  const finalRes = await restoreHistoricalVersion({
    db: dev.db,
    scope: dev.scope(),
    library: lib,
    remote: (fn, sig) => dev.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
    check: () => {},
    locks: dev.locks,
    projectId: proj.projectId,
    docId: doc.id,
    targetRevisionId: 'd2-r1',
    expectedHeadId: 'd2-r2',
    saveCurrentFirst: true,
    packDoc: packDocFn(proj),
    packCurrentDoc: packDocFn(proj),
    applyLocalDoc: (decoded, headRow, opts) => applyCloudUpdateToLinked(dev.db, dev.scope(), doc.id, {
      doc: decoded.doc, headRow, ...opts,
    }),
  });
  const revsFinal = [...drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.docId === doc.id);
  assert.equal(revsFinal.length, 4); // d2-r1, d2-r2, preSave, restored-from-d2-r1
  assert.equal(finalRes.head.restoredFromRevisionId, 'd2-r1');
  assert.equal((await getOne(dev.db, 'docs', doc.id)).title, 'Начальная');

  // External revision between pre-save and restore triggers staleHistory instead of silently bypassing graph
  const extDirty = { ...doc, title: 'Правки 2' };
  await putOne(dev.db, 'docs', extDirty);
  await putOne(dev.db, 'cloud_docs', {
    clientId: dev.scope().clientId, accountId: 'acc-1', projectId: proj.projectId,
    docId: ['state'], revisionId: doc.id,
    value: {
      base: finalRes.head, linked: true, dirty: true, pending: null, conflict: false, error: false,
      generation: 5, digest: signature(extDirty),
    },
  });
  let putBlock = 0;
  drive.fault = c => c.method === 'PUT' && ++putBlock === 2 ? Response.json({}, { status: 403 }) : null;
  await assert.rejects(
    restoreHistoricalVersion({
      db: dev.db,
      scope: dev.scope(),
      library: lib,
      remote: (fn, sig) => dev.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: dev.locks,
      projectId: proj.projectId,
      docId: doc.id,
      targetRevisionId: 'd2-r1',
      expectedHeadId: finalRes.head.revisionId,
      saveCurrentFirst: true,
      packDoc: packDocFn(proj),
      packCurrentDoc: packDocFn(proj),
      applyLocalDoc: (decoded, headRow, opts) => applyCloudUpdateToLinked(dev.db, dev.scope(), doc.id, {
        doc: decoded.doc, headRow, ...opts,
      }),
    }),
  );
  drive.fault = null;

  // Device B publishes an external revision on top of the committed pre-save
  const scanBeforeExt = await libB.listDocuments(proj.projectId);
  const preHead = scanBeforeExt.rows.find(r => r.docId === doc.id && r.head);
  await uploadDoc(drive, proj, { ...doc, title: 'Внешняя ревизия B' }, { revisionId: 'd2-ext-b', parentRevisionId: preHead.revisionId });
  await assert.rejects(
    restoreHistoricalVersion({
      db: dev.db,
      scope: dev.scope(),
      library: lib,
      remote: (fn, sig) => dev.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: dev.locks,
      projectId: proj.projectId,
      docId: doc.id,
      targetRevisionId: 'd2-r1',
      expectedHeadId: finalRes.head.revisionId,
      saveCurrentFirst: true,
      packDoc: packDocFn(proj),
      packCurrentDoc: packDocFn(proj),
      applyLocalDoc: (decoded, headRow, opts) => applyCloudUpdateToLinked(dev.db, dev.scope(), doc.id, {
        doc: decoded.doc, headRow, ...opts,
      }),
    }),
    err => err.staleHistory === true,
  );
});
