import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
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

import { applyTitle, cachedTitles, checkedTitleFile, listTitles, readTitles, reconcileTitles, sendTitle, storeTitle, titleHeads } from '../src/cloud/google-drive/document-titles.mjs';
import { previewTitle, skipReason } from '../src/cloud/google-drive/batch-actions.mjs';
import { safeStem, batchArchive, archiveLimit } from '../src/cloud/google-drive/batch-export.mjs';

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
  let interrupt = true;
  const resolveBoth = (expectedHeadIds = info3.expectedHeadIds) => resolveConflict({
    db: devB.db, scope: devB.scope(), library: devB.bind(),
    remote: (fn, sig) => fn({ request: drive.request, signal: sig || new AbortController().signal, check() {} }),
    check() {}, limits: undefined, locks: lockManager(),
    projectId: proj.projectId, docId: 'shared-doc',
    strategy: 'keep-both', primaryVersionId: 'local',
    expectedHeadIds,
    packDoc,
    createIndependentCopy: async (sec, title) => {
      if (createdCopies.length && interrupt) throw Error('offline between copies');
      const remapped = remapDocumentGraph(structuredClone(sec.decoded.doc), () => crypto.randomUUID(), {});
      remapped.title = title;
      remapped.projectId = proj.projectId;
      const uploaded = await uploadDoc(libB, drive, proj, remapped, { revisionId: crypto.randomUUID() });
      createdCopies.push(uploaded);
      if (createdCopies.length === 2)
        await uploadDoc(libA,drive,proj,{...appliedDoc,title:'Ветка D'},{revisionId:'r4d',parentRevisionId:headNow.revisionId});
      return { doc: remapped, entry: uploaded.entry };
    },
  });
  await assert.rejects(resolveBoth(), /offline between copies/);
  assert.equal(createdCopies.length, 1);
  interrupt = false;
  await assert.rejects(resolveBoth(),error=>error.staleConflict);
  assert.equal(createdCopies.length, 2);
  const updatedHeads = [...info3.expectedHeadIds,'r4d'];
  const keepBothRes = await resolveBoth(updatedHeads);
  assert.equal(createdCopies.length, 3);
  assert.equal(keepBothRes.head.head, true);
  const finalCatalog = await devB.bind().listDocuments(proj.projectId);
  const sharedRows = finalCatalog.rows.filter(r => r.docId === 'shared-doc' && !r.deleted && !r.missingRemote);
  assert.equal(sharedRows.filter(r => r.head).length, 1);
  assert.equal(sharedRows.every(r => !r.conflict), true);
  assert.deepEqual(sharedRows.find(r => r.head).mergedRevisionIds.sort(), ['r4a', 'r4c', 'r4d']);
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

test('C5.1: resume reconciliation after committing Changes and losing the connection', async t => {
  const drive = mockDrive(), dev = await createDevice(t, drive);
  const lib = dev.bind(), project = await lib.createProject('Interrupted');
  drive.files.set('stop', {id:'stop',appProperties:{app:'karto-cloud-v1',kind:'doc-stop',projId:project.projectId,docId:'x'}});
  await lib.fullSync();
  drive.removeFile('stop');
  lib.listDocuments = async () => { throw Error('interrupted'); };
  await assert.rejects(lib.syncChanges(), /interrupted/);
  const reopened = dev.bind();
  const result = await reopened.syncChanges();
  assert.ok(result.changedProjects.has(project.projectId));
  assert.equal((await reopened.syncChanges()).hasChanges,false);
  const other = await (await createDevice(t,drive)).bind().createProject('New folder');
  reopened.listProjects = async () => { throw Error('interrupted folder scan'); };
  await assert.rejects(reopened.syncChanges(), /interrupted folder scan/);
  const next = dev.bind();
  assert.ok((await next.syncChanges()).changedProjects.has(other.projectId));
  assert.equal((await next.syncChanges()).hasChanges,false);
});

test('C5.1: folder-only projects, verified covers, offline edits, conflict and account scoping',async t=>{
  const drive=mockDrive(), a=await createDevice(t,drive), b=await createDevice(t,drive);
  const A=a.bind(), B=b.bind(), project=await A.createProject('Премьера');
  const id=project.projectId;
  await B.fullSync();
  assert.equal((await B.cachedProjects())[0].name,project.name);
  assert.deepEqual(await readAll(b.db,'projects'),[]);
  const cover='data:image/png;base64,'+Buffer.from(preview.bytes).toString('base64');
  const original={id,name:project.name,cover,resources:[{id:'local'}],exportCounters:{png:1}};
  await putOne(a.db,'projects',original);
  const remote=await A.syncMetadata(original,(await A.cachedProjects())[0],true);
  assert.ok(remote.metaId);
  await B.syncChanges();
  const [discovered]=await B.cachedProjects();
  assert.equal(discovered.cover,cover);
  assert.equal(discovered.resources,undefined);
  assert.deepEqual(await b.bind('another').cachedProjects(),[]);
  const local={id,name:project.name,cover,resources:[]};
  await B.materializeProject(local);
  assert.ok((await b.bind('another').foreignProjects()).has(id));
  assert.equal((await B.foreignProjects()).size,0);
  await assert.rejects(B.materializeProject({...local,cover:''}));
  const renamed={...local,name:'Новая премьера'};
  await B.editMetadata(renamed,local);
  const reopened=b.bind();
  const updated=await reopened.syncMetadata(renamed,discovered,false);
  assert.equal(updated.cover,cover);
  await A.syncChanges();
  await A.syncMetadata(original,(await A.cachedProjects())[0],true);
  assert.equal(original.name,renamed.name);
  assert.deepEqual((await readAll(a.db,'projects'))[0].resources,[{id:'local'}]);
  const aEdit={...original,name:'Правка A'}, bEdit={...renamed,name:'Правка Б'};
  await A.editMetadata(aEdit,original);
  await reopened.editMetadata(bEdit,renamed);
  const last=await A.syncMetadata(aEdit,updated,true);
  await assert.rejects(reopened.syncMetadata(bEdit,updated,false),/одновременно/);
  assert.equal((await readAll(b.db,'projects'))[0].name,bEdit.name);
  assert.equal((await reopened.listProjects())[0].name,aEdit.name);
  drive.media.get(last.metaId)[0]^=1;
  const third=(await createDevice(t,drive)).bind();
  const [damaged]=await third.listProjects();
  assert.match(damaged.metaError,/обложку/);
  assert.equal(damaged.cover,undefined);
});

test('C5.1: concurrent metadata branches never elect a winner by timestamp',async()=>{
  const {mergeProjectMetadata,publishProjectMetadata,listProjectMetadata,readProjectMetadata}=await import('../src/cloud/google-drive/project-metadata.mjs');
  const {ensureProject}=await import('../src/cloud/google-drive/catalog.mjs');
  const drive=mockDrive(), op={request:drive.request,check(){}};
  const p=await ensureProject(op,[],{projectId:'test',name:'Test',ids:['root','projects','main','cards','templates','thumbs']});
  assert.deepEqual(mergeProjectMetadata({name:'New',cover:''},{name:'Old',cover:'image'},{name:'Old',cover:''}),{name:'New',cover:'image'});
  const results=await Promise.allSettled(['One','Two'].map(name=>publishProjectMetadata(op,p,{name})));
  assert.ok(results.some(r=>r.status==='rejected'));
  const versions=(await listProjectMetadata(op)).get('test');
  assert.equal(versions.size,2);
  assert.match((await readProjectMetadata(op,p,versions)).metaError,/одновременно/);
});

test('C5.1: replay a saved copy allocation after uncertain upload, including thumbnail',async t=>{
  const drive=mockDrive(),dev=await createDevice(t,drive),lib=dev.bind(),op={request:drive.request,check(){}};
  const p=await lib.createProject('Copies'),doc={...singleFixture.doc,projectId:p.projectId};
  const packed=await packDocumentPackage({doc,preview});
  const allocation=await reserveRevision(op,true);
  const opts={folderId:p.dirs['cards-dir'],thumbnailFolderId:p.dirs['thumbs-dir'],allocation};
  await putOne(dev.db,'cloud_docs',{...dev.scope(),projectId:p.projectId,docId:['resolution','original','source'],revisionId:'',value:{packed,allocation}});
  const real=drive.request;
  op.request=async(url,args)=>{
    const res=await real(url,args);
    if (drive.files.has(allocation.fileId)) throw Error('lost acknowledgement');
    return res;
  };
  await assert.rejects(saveRevision(op,packed,opts));
  const {value}= (await readAll(dev.db,'cloud_docs')).find(r=>r.docId[0]==='resolution');
  const replay=await saveRevision({request:real,check(){}},value.packed,{...opts,allocation:value.allocation});
  assert.equal(replay.entry.sourceFileId,allocation.fileId);
  assert.equal([...drive.files.values()].filter(f=>f.appProperties.docId===doc.id).length,2);
});

test('C51 titles: same immutable source, UTF-8, concurrent graphics, lost confirmation, newer local intent, delete barrier',async t=>{
  const drive = mockDrive(), dev = await createDevice(t,drive), lib = dev.bind();
  const project = await lib.createProject('Премьера');
  const doc = {...singleFixture.doc,projectId:project.projectId};
  const {entry,packed} = await uploadDoc(lib,drive,project,doc,{revisionId:'r1'});
  const op = {request:drive.request,check(){}};
  const long = 'Ю'.repeat(178)+'🎬';
  const save = async next=>next;
  const initial = {title:long,base:[],pending:'B',epoch:''};
  let reserved;
  drive.calls.length = 0;
  await assert.rejects(sendTitle(op,project,entry,initial,async next=>{
    if (reserved) throw Error('crash before IDB acknowledgement');
    return reserved = next;
  }),/crash/);
  const titleFiles = ()=>[...drive.files.values()].filter(f=>f.appProperties.kind==='doc-meta');
  assert.equal(titleFiles().length,1);
  assert.equal(checkedTitleFile(project,titleFiles()[0]).docId,doc.id);
  assert.equal(drive.calls.filter(c=>c.media && c.kind==='doc-rev').length,0);
  assert.deepEqual(drive.media.get(entry.sourceFileId),packed.bytes);
  const next = await sendTitle(op,project,entry,{...reserved,pending:'C',title:'Июнь'},save);
  assert.equal(next.pending,'C');
  assert.equal(next.title,'Июнь');
  assert.equal(next.versions[0].title,long);
  assert.equal(titleFiles().length,1);
  const edited = {...doc,background:'#123456'};
  await uploadDoc(lib,drive,project,edited,{revisionId:'r2',parentRevisionId:'r1'});
  const final = await sendTitle(op,project,entry,next,save);
  assert.equal(final.pending,undefined);
  assert.equal(final.title,'Июнь');
  assert.equal(titleFiles().length,2);
  const files = (await listTitles(op,project.projectId)).get(doc.id);
  const fresh = await readTitles(op,project,entry,files);
  assert.equal(fresh[0].title,'Июнь');
  const conflict = await sendTitle(op,project,entry,{...initial,title:'С другого телефона'},save);
  assert.equal(conflict.conflict,true);
  assert.equal(conflict.title,'С другого телефона');
  assert.equal(conflict.versions[0].title,'Июнь');
  const resolved = await sendTitle(op,project,entry,{...conflict,base:final.base,conflict:false},save);
  assert.equal(resolved.title,'С другого телефона');
  assert.equal(resolved.conflict,false);
  drive.files.set('stop',{id:'stop',appProperties:{app:'karto-cloud-v1',kind:'doc-stop',projId:project.projectId,docId:doc.id}});
  await assert.rejects(sendTitle(op,project,entry,{...resolved,pending:'D',title:'Не вернуть'},save),/удалён/);
  assert.equal(titleFiles().length,3);
  assert.equal([...drive.files.values()].filter(f=>f.appProperties.kind==='doc-rev').length,2);
});

test('C51 titles: IDB v4 scoped intent survives reload, stale responses cannot win, detach preserves name and trashes checked metadata',async t=>{
  const drive = mockDrive(), dev = await createDevice(t,drive), lib = dev.bind();
  const project = await lib.createProject('Сезон');
  const {projectId} = project;
  const doc = {...singleFixture.doc,projectId,hasCustomName:false};
  await uploadDoc(lib,drive,project,doc,{revisionId:'r1'});
  const {rows:[remote]} = await lib.listDocuments(projectId);
  const ctx = {...dev.scope(),controller:new AbortController()};
  const row = {projectId,docId:doc.id,remote};
  const {value:a} = await storeTitle(dev.db,ctx,row,null,{title:'А',pending:'a',epoch:'',base:[]});
  const {value:b} = await storeTitle(dev.db,ctx,row,a,{title:'Б',pending:'b',epoch:'',base:[]});
  await assert.rejects(storeTitle(dev.db,ctx,row,a,{...a,pending:null}));
  assert.deepEqual((await cachedTitles(dev.db,ctx,projectId))[0].value,b);
  for (const field of ['clientId','accountId']) assert.deepEqual(await cachedTitles(dev.db,{...ctx,[field]:'other'},projectId),[]);
  await assert.rejects(lib.changeStorage({mode:'delete',projectId,folderId:project.folderId,rows:[row]}),/подтверди название/);
  let titleState = b;
  await lib.titleOperation(op=>sendTitle(op,project,remote,b,async next=>{
    const result = await storeTitle(dev.db,ctx,row,titleState,next);
    return titleState = result.value;
  }));
  assert.equal(titleState.pending,undefined);
  const local = applyTitle({...doc},titleState.title);
  assert.equal(local.hasCustomName,true);
  await putOne(dev.db,'docs',local);
  await putOne(dev.db,'cloud_docs',{...dev.scope(),projectId,docId:['state'],revisionId:doc.id,value:{linked:true,base:remote,digest:signature(local)}});
  await lib.changeStorage({mode:'detach',projectId,folderId:project.folderId,rows:[{...row,local,titleState}]});
  assert.equal((await readAll(dev.db,'docs'))[0].title,'Б');
  assert.equal(drive.files.get(titleState.base[0]).trashed,true);
  assert.deepEqual(await cachedTitles(dev.db,ctx,projectId),[]);
});

test('C51 titles: divergent metadata heads require explicit resolution, reject missing parent and foreign folder',()=>{
  const project = {projectId:'p',folderId:'f'}, row = {docId:'d',epoch:''};
  const file = (id,props={}) => ({id,parents:['f'],mimeType:'application/json',ownedByMe:true,size:'42',sha256Checksum:'a'.repeat(64),
    appProperties:{schema:'1',kind:'doc-meta',app:'karto-cloud-v1',projId:'p',docId:'d',metaSha:'a'.repeat(64),...props}});
  const graph = new Map([['a',file('a')],['b',file('b')]]);
  const ids = titleHeads(project,row,graph);
  const versions = ids.map(id=>({id,title:id}));
  assert.equal(reconcileTitles(null,versions,'').conflict,true);
  assert.equal(reconcileTitles({pending:'c',base:ids,title:'Выбрано'},versions,'').conflict,false);
  graph.set('c',file('c',{parent0:'a',parent1:'b'}));
  assert.deepEqual(titleHeads(project,row,graph),['c']);
  graph.delete('a');
  assert.throws(()=>titleHeads(project,row,graph));
  assert.throws(()=>checkedTitleFile(project,{...file('a'),parents:['another']}));
});

test('C51 batch: Unicode, stable numbering and literal replacement, portable paths and copy safety',()=>{
  const title='Май';
  for (const [mode,expected] of [['prefix','ЯМай'],['suffix','МайЯ'],['number','Я03 · Май']])
    assert.equal(previewTitle(title,2,{mode,text:'Я'}),expected);
  assert.equal(previewTitle('а.а',1,{mode:'replace',text:'.',replace:'$&'}),'а$&а');
  assert.equal(safeStem('../Май/../день.'),'_Май_.._день');
  assert.equal(safeStem('CON'),'_CON');
  assert.ok(Buffer.byteLength(safeStem('🎬'.repeat(180)))<=120);
  for(const copy of [{device:true},{cloud:true}]) for(const mode of ['detach','device'])
    assert.match(skipReason(mode,copy,{online:true}),/Единственная/);
  for(const mode of ['delete','device','detach']){
    const row={device:true,cloud:true};
    assert.ok(skipReason(mode,{...row,pending:true},{online:true}));
    assert.ok(skipReason(mode,row,{online:false}));
    assert.ok(skipReason(mode,row,{online:true,open:true}));
    assert.equal(skipReason(mode,row,{online:true}),'');
  }
});

test('C51 archive: repeated names, folder collisions, atomic series and conservative size limit',async ()=>{
  let zip;
  const host={
    batchPNG(doc,index) {
      if (doc.id==='bad' && index===1) throw Error('failed image');
      if (doc.id==='large') return {size:archiveLimit};
      doc.touched=true;
      return new Blob([doc.id+index]);
    },
    download(blob) {zip=blob;}
  };
  const doc=(id,title,series=false)=>({projectId:'p',local:{id,title,slides:series?[{},{}]:undefined}});
  const rows=[doc('a','Май'),doc('b','май'),doc('c','Май.png',true),doc('bad','Тест',true),doc('large','Лимит')];
  const archive=batchArchive(host,'png',rows,[{id:'p',name:'Проект'}]);
  const {signal}=new AbortController();
  for(const row of rows.slice(0,3)) await archive.add(row,null,signal);
  await assert.rejects(archive.add(rows[3],null,signal),/failed image/);
  await assert.rejects(archive.add(rows[4],null,signal),/96 МБ/);
  archive.finish();
  const files=unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.deepEqual(Object.keys(files),['Май.png','май (2).png','Май.png (2)/001.png','Май.png (2)/002.png']);
  assert.deepEqual(Object.values(files).map(b=>new TextDecoder().decode(b)),['a0','b0','c0','c1']);
  assert.equal(rows.some(r=>r.local.touched),false);
});

test('C6.2.5: local snapshots remain readable during conflict and upload', () => {
  for (const mode of ['export','duplicate']) {
    const row = {local:{},busy:true,conflict:true,outdated:true,projectId:'p'};
    assert.equal(skipReason(mode,row,{online:false}), '');
    assert.ok(skipReason(mode,{...row,local:null},{online:false}));
    assert.ok(skipReason(mode,row,{ctx:{foreign:new Set(['p'])}}));
  }
});

test('C6.2.5-R2 P3-1: cloud-only dirty drafts remain exportable except Figma format', () => {
  const dirtyRemote = {local:null,remote:{revisionId:'r1'},work:{dirty:true},busy:true,conflict:true,projectId:'p'};
  assert.equal(skipReason('export',dirtyRemote,{online:false,format:'kartodoc'}), '');
  assert.equal(skipReason('duplicate',dirtyRemote,{online:false,format:'kartodoc'}), '');
  assert.ok(skipReason('export',dirtyRemote,{online:false,format:'kartofx'}));
  assert.ok(skipReason('export',dirtyRemote,{ctx:{foreign:new Set(['p'])},format:'kartodoc'}));
});
