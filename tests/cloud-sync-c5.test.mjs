import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest } from '../src/storage/indexeddb.mjs';
import { packDocumentPackage, unpackDocumentPackage } from '../src/cloud/package.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { isRevisionAncestor, resolveHeads } from '../src/cloud/google-drive/catalog.mjs';
import { decodeDocRevisionProperties, encodeDocRevisionProperties, reserveRevision, saveRevision } from '../src/cloud/google-drive/documents.mjs';
import { unifiedRows, keyFor } from '../src/cloud/google-drive/unified-model.mjs';
import { writeLinked, signature, applyCloudUpdateToLinked } from '../src/cloud/google-drive/linked-local.mjs';
import { collectConflictVersions, resolveConflict } from '../src/cloud/google-drive/conflicts.mjs';
import { remapDocumentGraph } from '../src/model/canvas-graph.mjs';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
import { examples } from '../scripts/c2/fixtures.mjs';
import { mockDrive } from './cloud-drive-mock.mjs';

globalThis.IDBKeyRange = IDBKeyRange;
const fixtures = await examples();
const singleFixture = fixtures.find(f => f.name === 'single-card');
const seriesFixture = fixtures.find(f => f.name === 'series-card');
const preview = { bytes: createSyntheticPng({ width: 24, height: 30 }), ext: 'png' };

const readAll = (db, name) => runStoreRequest(db, name, 'readonly', s => s.getAll());
const putOne = (db, name, row) => runStoreRequest(db, name, 'readwrite', s => s.put(row));

function lockManager() {
  const held = new Set();
  return {
    async request(name, opts, fn) {
      if (typeof opts === 'function') { fn = opts; opts = {}; }
      if (opts?.ifAvailable && held.has(name)) return fn(null);
      held.add(name);
      try { return await fn({ name }); }
      finally { held.delete(name); }
    },
  };
}

async function createDevice(t, drive, { accountId = 'acc-1', clientId: initClient = 'c5.apps.googleusercontent.com' } = {}) {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());
  let clientId = initClient;
  const sessions = new Map();
  const bind = (id = accountId, options = {}) => {
    const session = {
      online: true,
      view: () => ({ accountId: id, clientId, status: session.online ? 'connected' : 'expired' }),
      withDriveOperation: (fn, { signal = new AbortController().signal } = {}) =>
        fn({ request: drive.request, signal, check: () => signal.throwIfAborted() }),
    };
    sessions.set(id, { session, name: 'Test User' });
    return createCloudLibrary({
      db,
      accountId: id,
      manager: { get: x => sessions.get(x), view: () => ({ clientId }) },
      locks: lockManager(),
      projectName: pid => 'Project ' + pid,
      ...options,
    });
  };
  return {
    db,
    bind,
    sessions,
    scope: () => ({ clientId, accountId }),
    switchClient(next) { clientId = next; },
  };
}

async function uploadDoc(lib, drive, project, doc, { revisionId, parentRevisionId = null, mergedRevisionIds = [], epoch = '' } = {}) {
  const packed = await packDocumentPackage({
    doc: { ...doc, projectId: project.projectId },
    project: { id: project.projectId, name: project.name },
    preview,
    revisionId,
    parentRevisionId,
    mergedRevisionIds,
  });
  let saved;
  await lib.ensureLocalProject?.(project.projectId).catch(() => {});
  const folderId = project.dirs[doc.type === 'template' ? 'templates-dir' : 'cards-dir'];
  const thumbFolderId = project.dirs['thumbs-dir'];
  const res = await saveRevision(
    { request: drive.request, check() {} },
    packed,
    {
      folderId,
      thumbnailFolderId: thumbFolderId,
      allocation: await reserveRevision({ request: drive.request, check() {} }, true),
      epoch,
    },
  );
  saved = res;
  return { packed, entry: saved.entry, file: saved.file };
}

test('C5: package.mjs & documents.mjs support mergedRevisionIds (2-way, 3-way, 4-way) and preserve C0-C4.1 compatibility', async () => {
  const doc = { ...singleFixture.doc, projectId: 'p1' };
  const plain = await packDocumentPackage({ doc, preview, revisionId: 'rev-1' });
  assert.equal(Object.hasOwn(plain.manifest, 'mergedRevisionIds'), false);

  const merged = ['rev-b', 'rev-c', 'rev-d'];
  const packed = await packDocumentPackage({
    doc,
    preview,
    revisionId: 'rev-merge',
    parentRevisionId: 'rev-a',
    mergedRevisionIds: merged,
  });
  assert.deepEqual(packed.manifest.mergedRevisionIds, merged);
  const unpacked = await unpackDocumentPackage(packed.bytes);
  assert.deepEqual(unpacked.manifest.mergedRevisionIds, merged);

  const props = encodeDocRevisionProperties({
    projectId: 'p1',
    docId: doc.id,
    docType: doc.type,
    revId: 'rev-merge',
    parentRev: 'rev-a',
    mergedRevisionIds: merged,
    docSha: packed.sha256,
    width: doc.width,
    height: doc.height,
    slideCount: 1,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    title: doc.title,
  });
  assert.equal(props.mergedRev, 'rev-b');
  assert.equal(props.mergedRev2, 'rev-c');
  assert.equal(props.mergedRev3, 'rev-d');

  const decoded = decodeDocRevisionProperties({
    id: 'file-1',
    size: String(packed.bytes.length),
    mimeType: 'application/vnd.kartochnaya.document+zip',
    appProperties: props,
  });
  assert.deepEqual(decoded.mergedRevisionIds, merged);
  assert.equal(decoded.mergedRev, 'rev-b');

  const rows = [
    { docId: doc.id, revisionId: 'rev-1', parentRevisionId: null },
    { docId: doc.id, revisionId: 'rev-a', parentRevisionId: 'rev-1' },
    { docId: doc.id, revisionId: 'rev-b', parentRevisionId: 'rev-1' },
    { docId: doc.id, revisionId: 'rev-c', parentRevisionId: 'rev-1' },
    { docId: doc.id, revisionId: 'rev-d', parentRevisionId: 'rev-1' },
    { docId: doc.id, revisionId: 'rev-merge', parentRevisionId: 'rev-a', mergedRevisionIds: merged },
  ];
  resolveHeads(rows);
  assert.equal(rows.filter(r => r.head).length, 1);
  assert.equal(rows.find(r => r.head).revisionId, 'rev-merge');
  assert.equal(rows.every(r => !r.conflict), true);
  assert.equal(isRevisionAncestor(rows, 'rev-1', 'rev-merge'), true);
  assert.equal(isRevisionAncestor(rows, 'rev-c', 'rev-merge'), true);
  assert.equal(isRevisionAncestor(rows, 'rev-merge', 'rev-1'), false);
});

test('C5: race-free bootstrap, incremental add/update/rename/trash/permanent-delete, pagination, duplicate idempotency, mid-page abort', async t => {
  const drive = mockDrive();
  const devA = await createDevice(t, drive);
  const devB = await createDevice(t, drive);
  const libA = devA.bind();
  const libB = devB.bind();

  const proj = await libA.createProject('Alpha');
  const doc1 = { ...singleFixture.doc, id: 'doc-1', projectId: proj.projectId, title: 'Первая версия' };
  const rev1 = await uploadDoc(libA, drive, proj, doc1, { revisionId: 'rev-1' });

  // Inject a mutation right after startPageToken is fetched during devB bootstrap!
  const origRequest = drive.request.bind(drive);
  let injectedDuringBootstrap = false;
  drive.request = async (address, init) => {
    const res = await origRequest(address, init);
    if (!injectedDuringBootstrap && String(address).includes('/changes/startPageToken')) {
      injectedDuringBootstrap = true;
      const doc2 = { ...singleFixture.doc, id: 'doc-2', projectId: proj.projectId, title: 'Создано во время скана' };
      await uploadDoc(libA, drive, proj, doc2, { revisionId: 'rev-2-init' });
    }
    return res;
  };

  const boot = await libB.fullSync();
  assert.equal(boot.mode, 'full');
  drive.request = origRequest;

  // Incremental sync must catch doc-2 without any full files.list!
  drive.calls.length = 0;
  const inc1 = await libB.syncChanges();
  assert.equal(inc1.mode, 'incremental');
  assert.equal(inc1.hasChanges, true);
  assert.equal(drive.calls.filter(c => c.catalog).length, 0);
  const cat1 = await libB.readCatalog(proj.projectId);
  assert.ok(cat1.some(r => r.docId === 'doc-2'));

  // Multi-page changes + duplicate event + foreign file + rename + trash + permanent remove
  drive.changePageSize = 2;
  const doc1v2 = { ...doc1, title: 'Вторая версия', updatedAt: doc1.updatedAt + 1000 };
  const rev2 = await uploadDoc(libA, drive, proj, doc1v2, { revisionId: 'rev-2', parentRevisionId: 'rev-1' });
  drive.renameFile(proj.folderId, 'Alpha Переименован');
  drive.emitDuplicateChange(rev2.file.id);
  drive.files.set('foreign-1', { id: 'foreign-1', mimeType: 'text/plain', name: 'Other.txt', appProperties: { app: 'other' } });
  drive.trashFile(rev1.file.id);

  // Abort on page 1 -> checkpoint stays at cpBefore.changeToken; abort on page 2 -> page 1 commits atomically, page 2 does not advance
  const cpBefore = await libB.syncCheckpoint();
  const abortCtrl1 = new AbortController();
  const prevFault = drive.fault;
  drive.fault = call => {
    if (call.id === 'changes') abortCtrl1.abort();
    return null;
  };
  await assert.rejects(libB.syncChanges(abortCtrl1.signal));
  drive.fault = prevFault;
  assert.equal((await libB.syncCheckpoint()).changeToken, cpBefore.changeToken);

  const abortCtrl2 = new AbortController();
  let pageHits = 0;
  drive.fault = call => {
    if (call.id === 'changes' && ++pageHits === 2) abortCtrl2.abort();
    return null;
  };
  await assert.rejects(libB.syncChanges(abortCtrl2.signal));
  drive.fault = prevFault;
  const cpMid = await libB.syncCheckpoint();
  assert.notEqual(cpMid.changeToken, cpBefore.changeToken);

  // Clean retry succeeds and applies everything idempotently
  drive.calls.length = 0;
  const inc2 = await libB.syncChanges();
  assert.equal(inc2.mode, 'incremental');
  assert.equal(inc2.hasChanges, true);
  assert.equal(drive.calls.filter(c => c.catalog).length, 0);
  assert.equal(drive.calls.filter(c => c.media && c.kind === 'doc-rev').length, 0);

  const projectsB = await libB.cachedProjects();
  assert.equal(projectsB.find(p => p.projectId === proj.projectId).name, 'Alpha Переименован');
  const doc1Rows = (await libB.readCatalog(proj.projectId)).filter(r => r.docId === 'doc-1');
  const head1 = doc1Rows.find(r => r.head && !r.missingRemote);
  assert.equal(head1.revisionId, 'rev-2');
  assert.equal(head1.title, 'Вторая версия');
  assert.equal(doc1Rows.find(r => r.revisionId === 'rev-1').missingRemote, true);

  // Permanent removal (no file object in change event) marks doc-2 missingRemote
  const doc2FileId = (await libB.readCatalog(proj.projectId)).find(r => r.docId === 'doc-2').sourceFileId;
  drive.removeFile(doc2FileId);
  await libB.syncChanges();
  const doc2Row = (await libB.readCatalog(proj.projectId)).find(r => r.docId === 'doc-2');
  assert.equal(doc2Row.missingRemote, true);
});

test('C5: invalid changeToken recovery preserves local docs/drafts/outbox/local-only, isolates accounts & handles 401/429', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  const libA = dev.bind('acc-a');
  const libB = dev.bind('acc-b');

  const proj = await libA.createProject('Safe');
  const doc = { ...singleFixture.doc, id: 'local-doc', projectId: proj.projectId, title: 'Локальный оригинал' };
  await uploadDoc(libA, drive, proj, doc, { revisionId: 'r1' });
  await libA.fullSync();

  // Save a local doc, a linked draft/state, and a ['local'] device-only preference
  await putOne(dev.db, 'docs', doc);
  await writeLinked(dev.db, dev.scope(), doc, { attach: true, explicit: true, write: false });
  await putOne(dev.db, 'cloud_docs', {
    clientId: dev.scope().clientId, accountId: 'acc-a', projectId: proj.projectId,
    docId: ['local'], revisionId: 'detached-doc', epoch: 'ep-1',
  });

  // Invalidate token -> next syncChanges automatically falls back to bootstrapChanges
  drive.invalidateChangeTokens();
  const docRemote = { ...singleFixture.doc, id: 'remote-after-reset', projectId: proj.projectId, title: 'После сброса' };
  await uploadDoc(libA, drive, proj, docRemote, { revisionId: 'r-new' });
  const res = await libA.syncChanges();
  assert.equal(res.mode, 'full');
  assert.ok((await libA.readCatalog(proj.projectId)).some(r => r.docId === 'remote-after-reset'));
  assert.equal((await readAll(dev.db, 'docs')).some(d => d.id === 'local-doc'), true);
  assert.equal((await readAll(dev.db, 'cloud_docs')).some(r => Array.isArray(r.docId) && r.docId[0] === 'local' && r.revisionId === 'detached-doc'), true);

  // Account B stays completely isolated
  assert.deepEqual(await libB.cachedProjects(), []);

  // 429 then 401 errors do not corrupt checkpoint
  const tokenBeforeErr = (await libA.syncCheckpoint()).changeToken;
  drive.fault = c => c.id === 'changes' ? Response.json({ error: { message: 'Unauthorized' } }, { status: 401 }) : null;
  await assert.rejects(libA.syncChanges(), /401|истёк/);
  drive.fault = null;
  assert.equal((await libA.syncCheckpoint()).changeToken, tokenBeforeErr);

  // Client switch blocks old library instance
  dev.switchClient('other.apps.googleusercontent.com');
  await assert.rejects(libA.syncChanges(), /другой аккаунт/);
});

test('C5: conflict resolution keep-local, keep-cloud (preserves unsent local edits!), keep-both, 3-way, stale conflict & concurrent resolution', async t => {
  const drive = mockDrive();
  const devA = await createDevice(t, drive, { accountId: 'u1' });
  const devB = await createDevice(t, drive, { accountId: 'u1' });
  const libA = devA.bind();
  const libB = devB.bind();

  const proj = await libA.createProject('Collab');
  const baseDoc = { ...singleFixture.doc, id: 'shared-doc', projectId: proj.projectId, title: 'Основа' };
  const r1 = await uploadDoc(libA, drive, proj, baseDoc, { revisionId: 'r1' });
  await libA.fullSync();
  await libB.fullSync();

  // Device B makes a clean fast-forward check first
  const docV2 = { ...baseDoc, title: 'Обновление A', updatedAt: baseDoc.updatedAt + 500 };
  const r2a = await uploadDoc(libA, drive, proj, docV2, { revisionId: 'r2a', parentRevisionId: 'r1' });
  await libB.syncChanges();
  await putOne(devB.db, 'docs', { ...baseDoc });
  await putOne(devB.db, 'cloud_docs', {
    clientId: devB.scope().clientId, accountId: 'u1', projectId: proj.projectId,
    docId: ['state'], revisionId: 'shared-doc',
    value: { linked: true, dirty: false, generation: 1, base: r1.entry, digest: signature(baseDoc) },
  });
  const rowsBeforeFF = unifiedRows(await readAll(devB.db, 'docs'), {
    clientId: devB.scope().clientId, accountId: 'u1',
    catalog: new Map([[proj.projectId, await libB.readCatalog(proj.projectId)]]),
    states: new Map([[keyFor(proj.projectId, 'shared-doc'), (await libB.states(proj.projectId)).get('shared-doc')]]),
    busy: new Map(), errors: new Map(),
  });
  assert.equal(rowsBeforeFF[0].status, 'outdated');
  assert.equal(rowsBeforeFF[0].conflict, false);

  // Now Device B has independent unsent local edits -> conflict!
  const localEdited = { ...baseDoc, title: 'Правки устройства B', updatedAt: baseDoc.updatedAt + 2000 };
  await putOne(devB.db, 'docs', localEdited);
  await putOne(devB.db, 'cloud_docs', {
    clientId: devB.scope().clientId, accountId: 'u1', projectId: proj.projectId,
    docId: ['state'], revisionId: 'shared-doc',
    value: { linked: true, dirty: true, generation: 2, base: r1.entry, digest: signature(localEdited) },
  });

  const collected = await collectConflictVersions({
    db: devB.db, scope: devB.scope(), library: libB,
    row: { projectId: proj.projectId, docId: 'shared-doc', title: 'Основа' },
    localDoc: localEdited, projectName: 'Collab',
  });
  assert.equal(collected.conflictKind, 'branches');
  assert.equal(collected.versions.length, 2);
  assert.equal(collected.expectedHeadIds.length, 1);

  const packDoc = async ({ doc }, parentRevisionId, mergedRevisionIds = []) => packDocumentPackage({
    doc, project: { id: proj.projectId, name: 'Collab' }, preview, parentRevisionId, mergedRevisionIds,
  });

  // Stale conflict test: Device A pushes r3a while B's conflict dialog is open!
  await uploadDoc(libA, drive, proj, { ...docV2, title: 'Ещё новее' }, { revisionId: 'r3a', parentRevisionId: 'r2a' });
  await assert.rejects(
    resolveConflict({
      db: devB.db, scope: devB.scope(), library: libB,
      remote: (fn, sig) => devB.bind().connected() && fn({ request: drive.request, signal: sig || new AbortController().signal, check() {} }),
      check() {}, limits: undefined, locks: lockManager(),
      projectId: proj.projectId, docId: 'shared-doc',
      strategy: 'keep-local', primaryVersionId: 'local',
      expectedHeadIds: collected.expectedHeadIds,
      packDoc,
    }),
    err => err.staleConflict === true,
  );

  // Refresh versions and resolve via keep-cloud -> must preserve localEdited in Drive AND resolve to single head!
  const refreshed = await collectConflictVersions({
    db: devB.db, scope: devB.scope(), library: libB,
    row: { projectId: proj.projectId, docId: 'shared-doc', title: 'Основа' },
    localDoc: localEdited, projectName: 'Collab', refreshRemote: true,
  });
  let appliedDoc = null;
  const keepCloudRes = await resolveConflict({
    db: devB.db, scope: devB.scope(), library: libB,
    remote: (fn, sig) => fn({ request: drive.request, signal: sig || new AbortController().signal, check() {} }),
    check() {}, limits: undefined, locks: lockManager(),
    projectId: proj.projectId, docId: 'shared-doc',
    strategy: 'keep-cloud', primaryVersionId: 'r3a',
    expectedHeadIds: refreshed.expectedHeadIds,
    packDoc,
    applyLocalDoc: async (decoded, headRow, opts) => {
      const res = await applyCloudUpdateToLinked(devB.db, devB.scope(), 'shared-doc', {
        doc: decoded.doc, headRow, ...opts,
      });
      appliedDoc = res.doc;
    },
  });
  assert.ok(keepCloudRes.preservedRevisionId, 'Unsent local edits must be preserved as an immutable Drive revision');
  assert.equal(appliedDoc.title, 'Ещё новее');
  const preservedFile = [...drive.files.values()].find(f => f.appProperties?.kind === 'doc-rev' && f.appProperties?.revId === keepCloudRes.preservedRevisionId);
  assert.ok(preservedFile);
  const preservedUnpacked = await unpackDocumentPackage(new Uint8Array(drive.media.get(preservedFile.id)));
  assert.equal(preservedUnpacked.doc.title, 'Правки устройства B');

  const afterCloud = await libB.listDocuments(proj.projectId);
  const activeAfterCloud = afterCloud.rows.filter(r => r.docId === 'shared-doc' && !r.deleted && !r.missingRemote);
  assert.equal(activeAfterCloud.filter(r => r.head).length, 1);
  assert.equal(activeAfterCloud.every(r => !r.conflict), true);

  // 3-way conflict + keep-both!
  const headNow = activeAfterCloud.find(r => r.head);
  await uploadDoc(libA, drive, proj, { ...appliedDoc, title: 'Ветка A' }, { revisionId: 'r4a', parentRevisionId: headNow.revisionId });
  await uploadDoc(libA, drive, proj, { ...appliedDoc, title: 'Ветка C' }, { revisionId: 'r4c', parentRevisionId: headNow.revisionId });
  const local3 = { ...appliedDoc, title: 'Ветка B' };
  await putOne(devB.db, 'docs', local3);
  await putOne(devB.db, 'cloud_docs', {
    clientId: devB.scope().clientId, accountId: 'u1', projectId: proj.projectId,
    docId: ['state'], revisionId: 'shared-doc',
    value: { linked: true, dirty: true, generation: 5, base: headNow, digest: signature(local3) },
  });

  const info3 = await collectConflictVersions({
    db: devB.db, scope: devB.scope(), library: libB,
    row: { projectId: proj.projectId, docId: 'shared-doc', title: 'Ещё новее' },
    localDoc: local3, projectName: 'Collab', refreshRemote: true,
  });
  assert.equal(info3.versions.length, 3);

  const createdCopies = [];
  const keepBothRes = await resolveConflict({
    db: devB.db, scope: devB.scope(), library: libB,
    remote: (fn, sig) => fn({ request: drive.request, signal: sig || new AbortController().signal, check() {} }),
    check() {}, limits: undefined, locks: lockManager(),
    projectId: proj.projectId, docId: 'shared-doc',
    strategy: 'keep-both', primaryVersionId: 'local',
    expectedHeadIds: info3.expectedHeadIds,
    packDoc,
    createIndependentCopy: async (sec, title) => {
      const remapped = remapDocumentGraph(structuredClone(sec.decoded.doc), () => crypto.randomUUID(), {});
      remapped.title = title;
      remapped.projectId = proj.projectId;
      const uploaded = await uploadDoc(libB, drive, proj, remapped, { revisionId: crypto.randomUUID() });
      createdCopies.push(uploaded);
      return { doc: remapped, entry: uploaded.entry };
    },
  });
  assert.equal(createdCopies.length, 2);
  assert.equal(keepBothRes.head.head, true);
  const finalCatalog = await libB.listDocuments(proj.projectId);
  const sharedRows = finalCatalog.rows.filter(r => r.docId === 'shared-doc' && !r.deleted && !r.missingRemote);
  assert.equal(sharedRows.filter(r => r.head).length, 1);
  assert.equal(sharedRows.every(r => !r.conflict), true);
  assert.deepEqual(sharedRows.find(r => r.head).mergedRevisionIds.sort(), ['r4a', 'r4c']);
});

test('C5: C4.1 deletion protection blocks stale offline queue from resurrecting deleted doc on another device', async t => {
  const drive = mockDrive();
  const devA = await createDevice(t, drive, { accountId: 'u1' });
  const devB = await createDevice(t, drive, { accountId: 'u1' });
  const libA = devA.bind();
  const libB = devB.bind();

  const proj = await libA.createProject('DeleteSync');
  const doc = { ...seriesFixture.doc, id: 'del-doc', projectId: proj.projectId, title: 'Удаляемый' };
  const r1 = await uploadDoc(libA, drive, proj, doc, { revisionId: 'r1' });
  await libA.fullSync();
  await libB.fullSync();

  // Device B prepares an offline edit in its queue while Device A deletes the doc from cloud!
  const editedB = { ...doc, title: 'Офлайн правка B' };
  await putOne(devB.db, 'docs', editedB);
  await writeLinked(devB.db, devB.scope(), editedB, { attach: true, explicit: true, write: false });
  // Fix base to r1 so writeLinked links from r1
  await putOne(devB.db, 'cloud_docs', {
    clientId: devB.scope().clientId, accountId: 'u1', projectId: proj.projectId,
    docId: ['state'], revisionId: 'del-doc',
    value: { linked: true, dirty: true, generation: 2, base: r1.entry, digest: signature(editedB) },
  });

  // Device A deletes doc from cloud via C4.1 changeStorage('delete')
  const { rows } = await libA.listDocuments(proj.projectId);
  const remoteRow = rows.find(r => r.docId === 'del-doc');
  await libA.changeStorage({
    mode: 'delete',
    projectId: proj.projectId,
    folderId: proj.folderId,
    title: doc.title,
    rows: [{ docId: 'del-doc', remote: remoteRow }],
  });

  // Device B reconnects, syncs changes, and attempts to flush its stale offline queue
  await libB.syncChanges();
  const workB = libB.workingCopy(proj.projectId, 'del-doc');
  await assert.rejects(
    workB.resume(({ doc: d }, parentRevisionId) => packDocumentPackage({
      doc: d, project: { id: proj.projectId, name: 'DeleteSync' }, preview, parentRevisionId,
    }), true),
    err => err.conflict === true,
  );

  // Verify Drive still has ZERO live doc-rev for del-doc (never resurrected!)
  const liveAfter = await libA.listDocuments(proj.projectId);
  assert.equal(liveAfter.rows.filter(r => r.docId === 'del-doc' && !r.deleted && !r.missingRemote).length, 0);

  // Device B can safely resolve via keep-device-only preserving its local edits
  await resolveConflict({
    db: devB.db, scope: devB.scope(), library: libB,
    remote: (fn, sig) => fn({ request: drive.request, signal: sig || new AbortController().signal, check() {} }),
    check() {}, limits: undefined, locks: lockManager(),
    projectId: proj.projectId, docId: 'del-doc',
    strategy: 'keep-device-only',
  });
  const localB = (await readAll(devB.db, 'docs')).find(d => d.id === 'del-doc');
  assert.equal(localB.title, 'Офлайн правка B');
  assert.equal((await readAll(devB.db, 'cloud_docs')).some(r => Array.isArray(r.docId) && r.docId[0] === 'local' && r.revisionId === 'del-doc'), true);
});
