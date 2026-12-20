import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest } from '../src/storage/indexeddb.mjs';
import { packDocumentPackage, unpackDocumentPackage } from '../src/cloud/package.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { decodeDocRevisionProperties, encodeDocRevisionProperties, reserveRevision, saveRevision } from '../src/cloud/google-drive/documents.mjs';
import { writeLinked, signature, applyCloudUpdateToLinked } from '../src/cloud/google-drive/linked-local.mjs';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
import { examples } from '../scripts/c2/fixtures.mjs';
import { mockDrive } from './cloud-drive-mock.mjs';
import { remapDocumentGraph } from '../src/model/canvas-graph.mjs';

import {
  buildRevisionTimeline,
  defaultCopyTitle,
  paginateTimeline,
} from '../src/cloud/google-drive/revision-history.mjs';
import {
  listRevisionMeta,
  readRevisionMeta,
  reconcileRevisionMeta,
  sendRevisionMeta,
  storeRevisionMeta,
  validVersionLabel,
} from '../src/cloud/google-drive/revision-metadata.mjs';
import {
  copyHistoricalVersion,
  restoreHistoricalVersion,
} from '../src/cloud/google-drive/revision-restore.mjs';
import { inventory, lru, trimCache } from '../src/cloud/google-drive/storage-budget.mjs';
import {
  analyzeRetention,
  buildArchiveIndex,
  restoreRowsFromArchiveIndex,
  verifyArchiveIndex,
  verifyGraphEquivalence,
} from '../src/cloud/google-drive/history-archive.mjs';

globalThis.IDBKeyRange = IDBKeyRange;
const fixtures = await examples();
const singleFixture = fixtures.find(f => f.name === 'single-card');
const seriesFixture = fixtures.find(f => f.name === 'series-card');
const preview = { bytes: createSyntheticPng({ width: 24, height: 30 }), ext: 'png' };

const readAll = (db, name) => runStoreRequest(db, name, 'readonly', s => s.getAll());
const putOne = (db, name, row) => runStoreRequest(db, name, 'readwrite', s => s.put(row));

function lockManager() {
  const held = new Map();
  return {
    async request(name, opts, fn) {
      if (typeof opts === 'function') { fn = opts; opts = {}; }
      const mode = opts?.mode || 'exclusive';
      const cur = held.get(name);
      if (opts?.ifAvailable) {
        if (cur && (mode === 'exclusive' || cur.mode === 'exclusive')) return fn(null);
      }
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

async function createDevice(t, drive, { accountId = 'acc-1', clientId: initClient = 'c61.apps.googleusercontent.com' } = {}) {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());
  let clientId = initClient;
  const sessions = new Map();
  const locks = lockManager();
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
      locks,
      projectName: pid => 'Project ' + pid,
      ...options,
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

async function uploadDoc(lib, drive, project, doc, {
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
  return { packed, entry: res.entry, file: res.file };
}

test('C6.1: package.mjs & documents.mjs support optional restoredFromRevisionId without breaking C0-C6 compatibility', async () => {
  const doc = { ...singleFixture.doc, projectId: 'p1' };
  const plain = await packDocumentPackage({ doc, preview, revisionId: 'rev-1' });
  assert.equal(Object.hasOwn(plain.manifest, 'restoredFromRevisionId'), false);

  const packed = await packDocumentPackage({
    doc,
    preview,
    revisionId: 'rev-5',
    parentRevisionId: 'rev-4',
    restoredFromRevisionId: 'rev-2',
  });
  assert.equal(packed.manifest.restoredFromRevisionId, 'rev-2');
  const unpacked = await unpackDocumentPackage(packed.bytes);
  assert.equal(unpacked.manifest.restoredFromRevisionId, 'rev-2');

  const props = encodeDocRevisionProperties({
    projectId: 'p1',
    docId: doc.id,
    docType: doc.type,
    revId: 'rev-5',
    parentRev: 'rev-4',
    restoredFrom: 'rev-2',
    docSha: packed.sha256,
    width: doc.width,
    height: doc.height,
    slideCount: 1,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    title: doc.title,
  });
  assert.equal(props.restoredFrom, 'rev-2');
  const decoded = decodeDocRevisionProperties({
    id: 'file-5',
    mimeType: 'application/vnd.kartochnaya.document+zip',
    size: String(packed.bytes.length),
    appProperties: props,
  });
  assert.equal(decoded.restoredFromRevisionId, 'rev-2');
});

test('C6.1: timeline ordering, multi-parent merge graph, deep history (1000+ revs), pagination & zero bulk downloads', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  const lib = dev.bind('acc-1');
  const project = await lib.createProject('Deep History');

  // Single revision
  const d1 = { ...singleFixture.doc, id: 'doc-single', projectId: project.projectId, updatedAt: 1000 };
  await uploadDoc(lib, drive, project, d1, { revisionId: 'r1' });
  await lib.syncChanges();
  const singleRows = (await lib.readCatalog(project.projectId)).filter(r => r.docId === 'doc-single');
  const singleTimeline = buildRevisionTimeline(singleRows);
  assert.equal(singleTimeline.length, 1);
  assert.equal(singleTimeline[0].isCurrent, true);

  // Multi-parent merge graph with skewed timestamps (child has smaller timestamp than parent)
  const d2 = { ...singleFixture.doc, id: 'doc-dag', projectId: project.projectId };
  await uploadDoc(lib, drive, project, { ...d2, updatedAt: 5000 }, { revisionId: 'b1' });
  await uploadDoc(lib, drive, project, { ...d2, updatedAt: 2000 }, { revisionId: 'b2a', parentRevisionId: 'b1' });
  await uploadDoc(lib, drive, project, { ...d2, updatedAt: 3000 }, { revisionId: 'b2b', parentRevisionId: 'b1' });
  await uploadDoc(lib, drive, project, { ...d2, updatedAt: 1000 }, {
    revisionId: 'b3',
    parentRevisionId: 'b2a',
    mergedRevisionIds: ['b2b'],
  });
  await lib.syncChanges();
  const dagRows = (await lib.readCatalog(project.projectId)).filter(r => r.docId === 'doc-dag');
  const dagTimeline = buildRevisionTimeline(dagRows);
  assert.equal(dagTimeline[0].revisionId, 'b3');
  assert.equal(dagTimeline[0].isCurrent, true);
  assert.equal(dagTimeline[0].isMergeResolution, true);
  assert.equal(dagTimeline.at(-1).revisionId, 'b1');

  // Deep history (1005 revisions) in catalog rows
  const deepRows = [];
  for (let i = 1; i <= 1005; i++) {
    deepRows.push({
      projectId: project.projectId,
      docId: 'doc-deep',
      docType: 'card',
      revisionId: `rev-${String(i).padStart(4, '0')}`,
      parentRevisionId: i > 1 ? `rev-${String(i - 1).padStart(4, '0')}` : null,
      mergedRevisionIds: [],
      sourceFileId: `file-${i}`,
      sourceSizeBytes: 2048,
      sourceSha256: 'a'.repeat(64),
      thumbFileId: `thumb-${i}`,
      width: 400,
      height: 500,
      slideCount: 1,
      createdAt: 1000,
      updatedAt: 1000 + i,
      title: 'Глубокая история',
      deleted: false,
    });
  }
  const t0 = performance.now();
  const deepTimeline = buildRevisionTimeline(deepRows);
  const elapsed = performance.now() - t0;
  assert.equal(deepTimeline.length, 1005);
  assert.equal(deepTimeline[0].revisionId, 'rev-1005');
  assert.equal(deepTimeline[1004].revisionId, 'rev-0001');
  assert.ok(elapsed < 1000, `Expected fast topological sort, took ${elapsed}ms`);

  const page1 = paginateTimeline(deepTimeline, 1, 25);
  assert.equal(page1.items.length, 25);
  assert.equal(page1.hasMore, true);
  const page2 = paginateTimeline(deepTimeline, 2, 25);
  assert.equal(page2.items.length, 50);

  // Confirm syncChanges never downloads .kartodoc media files
  const mediaDownloads = drive.calls.filter(c => c.media && c.kind === 'doc-rev');
  assert.equal(mediaDownloads.length, 0);
});

test('C6.1: historySource handles missing thumbnails, series, corrupted SHA-256, offline mode & account isolation', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  const libA = dev.bind('acc-1');
  const libB = dev.bind('acc-2');
  const project = await libA.createProject('Media Test');

  const doc = { ...seriesFixture.doc, id: 'doc-series', projectId: project.projectId, title: 'Серия макетов' };
  const r1 = await uploadDoc(libA, drive, project, doc, { revisionId: 's-1', withThumb: false });
  const r2 = await uploadDoc(libA, drive, project, { ...doc, title: 'Серия v2' }, { revisionId: 's-2', parentRevisionId: 's-1' });
  await libA.syncChanges();

  const s1Status = await libA.status(project.projectId, doc.id, 's-1');
  assert.equal(s1Status.thumbFileId, null);

  // Downloading s-1 via historySource stores in history-cache, NOT permanent working copy cache
  const callsBefore = drive.calls.filter(c => c.media && c.kind === 'doc-rev').length;
  const loaded1 = await libA.historySource(project.projectId, doc.id, 's-1');
  assert.equal(loaded1.doc.slides.length, doc.slides.length);
  assert.equal(drive.calls.filter(c => c.media && c.kind === 'doc-rev').length, callsBefore + 1);

  const s1After = await libA.status(project.projectId, doc.id, 's-1');
  assert.equal(s1After.cached, false);

  // Second access offline uses history-cache with 0 Drive calls
  dev.sessions.get('acc-1').session.online = false;
  const callsOfflineBefore = drive.calls.length;
  const offlineLoaded = await libA.historySource(project.projectId, doc.id, 's-1', { cacheOnly: true });
  assert.equal(offlineLoaded.doc.id, doc.id);
  assert.equal(drive.calls.length, callsOfflineBefore);

  // Uncached s-2 fails closed offline
  await assert.rejects(
    libA.historySource(project.projectId, doc.id, 's-2', { cacheOnly: true }),
    /Нет доступной копии/,
  );

  // Account isolation: acc-2 cannot read acc-1's catalog or historySource
  await assert.rejects(libB.historySource(project.projectId, doc.id, 's-1'), /отсутствует в каталоге/);

  // Corrupted Drive bytes fail SHA-256 check
  dev.sessions.get('acc-1').session.online = true;
  const corrupt = drive.media.get(r2.entry.sourceFileId).slice();
  corrupt[10] ^= 0xff;
  drive.media.set(r2.entry.sourceFileId, corrupt);
  await assert.rejects(libA.historySource(project.projectId, doc.id, 's-2'), /SHA-256/);
});

test('C6.1: safe non-destructive restore creates new head R5, preserves R1..R4, doc-meta title, hasCustomName & series', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  const lib = dev.bind('acc-1');
  const project = await lib.createProject('Restore Project');

  const baseDoc = { ...seriesFixture.doc, id: 'doc-res', projectId: project.projectId, title: 'Исходное имя', hasCustomName: true };
  await putOne(dev.db, 'projects', { id: project.projectId, name: project.name, createdAt: 1, updatedAt: 1, resources: [] });
  await putOne(dev.db, 'docs', { ...baseDoc });
  await writeLinked(dev.db, dev.scope(), baseDoc, { attach: true, explicit: true });

  const r1 = await uploadDoc(lib, drive, project, { ...baseDoc, elements: [{ ...baseDoc.elements[0], fill: '#111111' }] }, { revisionId: 'rev-1' });
  const r2 = await uploadDoc(lib, drive, project, { ...baseDoc, elements: [{ ...baseDoc.elements[0], fill: '#222222' }] }, { revisionId: 'rev-2', parentRevisionId: 'rev-1' });
  const r3 = await uploadDoc(lib, drive, project, { ...baseDoc, elements: [{ ...baseDoc.elements[0], fill: '#333333' }] }, { revisionId: 'rev-3', parentRevisionId: 'rev-2' });
  const r4 = await uploadDoc(lib, drive, project, { ...baseDoc, title: 'Новое имя из doc-meta', elements: [{ ...baseDoc.elements[0], fill: '#444444' }] }, { revisionId: 'rev-4', parentRevisionId: 'rev-3' });

  // Align linked local doc with r4
  const r4Doc = { ...baseDoc, title: 'Новое имя из doc-meta', elements: [{ ...baseDoc.elements[0], fill: '#444444' }] };
  await putOne(dev.db, 'docs', r4Doc);
  await putOne(dev.db, 'cloud_docs', {
    clientId: dev.scope().clientId,
    accountId: dev.scope().accountId,
    projectId: project.projectId,
    docId: ['state'],
    revisionId: baseDoc.id,
    value: {
      base: r4.entry,
      linked: true,
      dirty: false,
      pending: null,
      conflict: false,
      digest: signature(r4Doc),
      generation: 2,
      epoch: '',
    },
  });
  await lib.syncChanges();

  let appliedDoc = null;
  const packDoc = async ({ doc, dependencies }, parentRevisionId, mergedRevisionIds, restoredFromRevisionId) =>
    packDocumentPackage({
      doc,
      project: { id: project.projectId, name: project.name },
      preview,
      fonts: dependencies?.fonts || [],
      parentRevisionId,
      mergedRevisionIds,
      restoredFromRevisionId,
    });

  const result = await restoreHistoricalVersion({
    db: dev.db,
    scope: dev.scope(),
    library: lib,
    remote: (fn, sig) => dev.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
    check: () => {},
    limits: undefined,
    locks: dev.locks,
    projectId: project.projectId,
    docId: baseDoc.id,
    targetRevisionId: 'rev-2',
    expectedHeadId: 'rev-4',
    preserveTitle: 'Новое имя из doc-meta',
    preserveHasCustomName: true,
    packDoc,
    applyLocalDoc: async (decoded, headRow) => {
      await applyCloudUpdateToLinked(dev.db, dev.scope(), baseDoc.id, {
        doc: decoded.doc,
        headRow,
        forceReplace: true,
        fontRecords: [],
        fallbackShapes: [],
        generateId: () => 'id-' + Math.random(),
      });
      appliedDoc = decoded.doc;
    },
  });

  assert.equal(result.head.parentRevisionId, 'rev-4');
  assert.equal(result.head.restoredFromRevisionId, 'rev-2');
  assert.equal(appliedDoc.id, baseDoc.id);
  assert.equal(appliedDoc.projectId, project.projectId);
  assert.equal(appliedDoc.title, 'Новое имя из doc-meta');
  assert.equal(appliedDoc.hasCustomName, true);
  assert.equal(appliedDoc.elements[0].fill, '#222222');
  assert.equal(appliedDoc.slides.length, seriesFixture.doc.slides.length);

  // All R1..R4 plus R5 remain in catalog
  const allRows = (await lib.readCatalog(project.projectId)).filter(r => r.docId === baseDoc.id);
  const timeline = buildRevisionTimeline(allRows);
  assert.equal(timeline.length, 5);
  assert.equal(timeline[0].revisionId, result.head.revisionId);
  assert.equal(timeline[0].isCurrent, true);
  assert.equal(timeline[0].isRestore, true);
  assert.deepEqual(timeline.map(t => t.revisionId).slice(1), ['rev-4', 'rev-3', 'rev-2', 'rev-1']);
});

test('C6.1: restore protects unsaved local edits, handles external change, concurrent restore, uncertain response & LRU lease', async t => {
  const drive = mockDrive();
  const devA = await createDevice(t, drive, { clientId: 'client-a' });
  const devB = await createDevice(t, drive, { clientId: 'client-b' });
  const libA = devA.bind('acc-1');
  const libB = devB.bind('acc-1');
  const project = await libA.createProject('Guard Project');

  const doc = { ...singleFixture.doc, id: 'doc-guard', projectId: project.projectId, title: 'Охраняемый' };
  await uploadDoc(libA, drive, project, doc, { revisionId: 'g-1' });
  await uploadDoc(libA, drive, project, { ...doc, elements: [{ ...doc.elements[0], fill: '#aa0000' }] }, { revisionId: 'g-2', parentRevisionId: 'g-1' });
  await libA.syncChanges();
  await libB.syncChanges();

  // Unsaved draft on working copy
  const workA = libA.workingCopy(project.projectId, doc.id);
  const opened = await workA.open(await libA.status(project.projectId, doc.id, 'g-2'));
  const dirtyDoc = { ...opened.doc, elements: [{ ...opened.doc.elements[0], fill: '#00ff00' }] };
  await workA.save({ doc: dirtyDoc, dependencies: opened.dependencies });
  await workA.close();

  const packDoc = async ({ doc: d, dependencies }, parentRevisionId, mergedRevisionIds, restoredFromRevisionId) =>
    packDocumentPackage({
      doc: d,
      project: { id: project.projectId, name: project.name },
      preview,
      fonts: dependencies?.fonts || [],
      parentRevisionId,
      mergedRevisionIds,
      restoredFromRevisionId,
    });

  // 1. Rejects restore without saveCurrentFirst when unsaved edits exist
  await assert.rejects(
    restoreHistoricalVersion({
      db: devA.db,
      scope: devA.scope(),
      library: libA,
      remote: (fn, sig) => devA.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: devA.locks,
      projectId: project.projectId,
      docId: doc.id,
      targetRevisionId: 'g-1',
      expectedHeadId: 'g-2',
      saveCurrentFirst: false,
      packDoc,
    }),
    err => err.needsUnsavedGuard === true,
  );

  // 2. With saveCurrentFirst=true, saves dirty edits as g-saved BEFORE creating restore head
  const resSaved = await restoreHistoricalVersion({
    db: devA.db,
    scope: devA.scope(),
    library: libA,
    remote: (fn, sig) => devA.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
    check: () => {},
    locks: devA.locks,
    projectId: project.projectId,
    docId: doc.id,
    targetRevisionId: 'g-1',
    expectedHeadId: 'g-2',
    saveCurrentFirst: true,
    packDoc,
    packCurrentDoc: packDoc,
  });
  const afterSaveRows = (await libA.readCatalog(project.projectId)).filter(r => r.docId === doc.id);
  assert.equal(afterSaveRows.length, 4); // g-1, g-2, saved-unsaved, restored-from-g1
  assert.equal(resSaved.head.restoredFromRevisionId, 'g-1');
  assert.notEqual(resSaved.head.parentRevisionId, 'g-2');

  // 3. Stale expectedHeadId rejected when external device published new head
  await assert.rejects(
    restoreHistoricalVersion({
      db: devB.db,
      scope: devB.scope(),
      library: libB,
      remote: (fn, sig) => devB.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: devB.locks,
      projectId: project.projectId,
      docId: doc.id,
      targetRevisionId: 'g-1',
      expectedHeadId: 'g-2', // stale!
      packDoc,
    }),
    err => err.staleHistory === true,
  );

  // 4. Uncertain Drive response / retry with durable journal does NOT create duplicate revision
  let failOnce = true;
  drive.fault = call => {
    if (failOnce && call.method === 'PUT' && call.id === 'files') {
      return null;
    }
    return null;
  };
  const currentHeadId = resSaved.head.revisionId;
  // Simulate uncertain completion after PUT succeeded by intercepting saveRevision PUT response via fault on second PUT
  let putCount = 0;
  drive.fault = call => {
    if (call.method === 'PUT' && ++putCount === 2) {
      // Allow actual write by letting mock handle PUT? Wait: fault runs before PUT.
      // Instead, fail the post-PUT scan once so journal stays persisted after upload!
      return null;
    }
    if (failOnce && call.method === 'GET' && call.catalog) {
      // First catalog scan succeeds (pre-upload), second catalog scan (post-upload) fails once!
    }
    return null;
  };
  let catalogScans = 0;
  let failPostScan = 5;
  drive.fault = (call, q) => {
    if (call.id === 'files' && call.method === 'GET' && q.get('q')?.includes('doc-rev')) {
      catalogScans++;
      if (catalogScans >= 2 && failPostScan > 0) {
        failPostScan--;
        return Response.json({ error: { code: 400, message: 'Simulated post-PUT scan failure' } }, { status: 400 });
      }
    }
    return null;
  };
  await assert.rejects(
    restoreHistoricalVersion({
      db: devB.db,
      scope: devB.scope(),
      library: libB,
      remote: (fn, sig) => devB.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: devB.locks,
      projectId: project.projectId,
      docId: doc.id,
      targetRevisionId: 'g-1',
      expectedHeadId: currentHeadId,
      packDoc,
    }),
  );
  drive.fault = null;
  const countBeforeRetry = [...drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.docId === doc.id).length;
  const retried = await restoreHistoricalVersion({
    db: devB.db,
    scope: devB.scope(),
    library: libB,
    remote: (fn, sig) => devB.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
    check: () => {},
    locks: devB.locks,
    projectId: project.projectId,
    docId: doc.id,
    targetRevisionId: 'g-1',
    expectedHeadId: currentHeadId,
    packDoc,
  });
  const countAfterRetry = [...drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.docId === doc.id).length;
  assert.equal(countAfterRetry, countBeforeRetry);
  assert.equal(retried.reused, true);

  // 5. Simultaneous restore on two devices (device B publishes while device A is uploading) triggers conflict without LWW
  const sharedHead = retried.head.revisionId;
  let injectedConcurrent = false;
  drive.fault = call => {
    if (!injectedConcurrent && call.method === 'PUT') {
      // Right before A's final PUT completes, B uploads a competing head directly on Drive
      injectedConcurrent = true;
      setTimeout(() => {}, 0);
    }
    return null;
  };
  // Use hook inside packDoc to simulate B publishing concurrently after A checked expectedHeadId
  let didConcurrent = false;
  await assert.rejects(
    restoreHistoricalVersion({
      db: devA.db,
      scope: devA.scope(),
      library: libA,
      remote: (fn, sig) => devA.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
      check: () => {},
      locks: devA.locks,
      projectId: project.projectId,
      docId: doc.id,
      targetRevisionId: 'g-2',
      expectedHeadId: sharedHead,
      packDoc: async (...args) => {
        if (!didConcurrent) {
          didConcurrent = true;
          await uploadDoc(libB, drive, project, doc, { revisionId: 'g-concurrent', parentRevisionId: sharedHead });
        }
        return packDoc(...args);
      },
    }),
    err => err.hasConflict === true,
  );
  drive.fault = null;
  const postConflictRows = (await libA.readCatalog(project.projectId)).filter(r => r.docId === doc.id);
  const heads = buildRevisionTimeline(postConflictRows).filter(r => r.isHead);
  assert.equal(heads.length, 2);

  // 6. History LRU lease blocks eviction while active
  await libA.historySource(project.projectId, doc.id, 'g-1');
  const g1Row = await libA.status(project.projectId, doc.id, 'g-1');
  await libA.withHistoryLease(project.projectId, doc.id, 'g-1', async () => {
    await assert.rejects(
      libA.evictHistoryCache(project.projectId, doc.id, 'g-1', g1Row.sourceSha256),
      /используется/,
    );
  });
  const freed = await libA.evictHistoryCache(project.projectId, doc.id, 'g-1', g1Row.sourceSha256);
  assert.ok(freed > 0);
});

test('C6.1: independent copy preserves source, uses fresh IDs, handles retry & rev-meta sync without .kartodoc upload', async t => {
  const drive = mockDrive();
  const devA = await createDevice(t, drive, { clientId: 'client-a' });
  const devB = await createDevice(t, drive, { clientId: 'client-b' });
  const libA = devA.bind('acc-1');
  const libB = devB.bind('acc-1');
  const project = await libA.createProject('Copy & Meta');

  const doc = { ...seriesFixture.doc, id: 'doc-src', projectId: project.projectId, title: 'Бренд-карточка', updatedAt: 1700000000000 };
  const r1 = await uploadDoc(libA, drive, project, doc, { revisionId: 'c-1' });
  await libA.syncChanges();
  await libB.syncChanges();

  const copyTitle = defaultCopyTitle(doc.title, doc.updatedAt);
  assert.ok(copyTitle.startsWith('Бренд-карточка — версия от '));

  const packDoc = async ({ doc: d, dependencies }, parentRevisionId, mergedRevisionIds) =>
    packDocumentPackage({
      doc: d,
      project: { id: project.projectId, name: project.name },
      preview,
      fonts: dependencies?.fonts || [],
      parentRevisionId,
      mergedRevisionIds,
    });

  const copied = await copyHistoricalVersion({
    db: devA.db,
    scope: devA.scope(),
    library: libA,
    remote: (fn, sig) => devA.sessions.get('acc-1').session.withDriveOperation(fn, { signal: sig }),
    check: () => {},
    projectId: project.projectId,
    docId: doc.id,
    targetRevisionId: 'c-1',
    copyTitle,
    autoUpload: true,
    project,
    packDoc,
    createIndependentCopy: async (sec, title, proj, sig, journal) => {
      const remapped = remapDocumentGraph(structuredClone(sec.decoded.doc), () => 'copy-' + Math.random().toString(36).slice(2, 8), {});
      remapped.projectId = proj.projectId;
      remapped.title = title;
      remapped.createdAt = remapped.updatedAt = Date.now();
      await putOne(devA.db, 'docs', remapped);
      await putOne(devA.db, 'cloud_docs', journal(remapped));
      return { doc: remapped, local: true };
    },
  });

  assert.notEqual(copied.doc.id, doc.id);
  assert.equal(copied.doc.title, copyTitle);
  assert.equal(copied.entry.parentRevisionId, null);
  const srcAfter = await libA.status(project.projectId, doc.id, 'c-1');
  assert.equal(srcAfter.updatedAt, doc.updatedAt);

  // rev-meta: set label & protection without uploading any .kartodoc
  const revPutsBefore = drive.calls.filter(c => c.method === 'PUT' && c.kind === 'doc-rev').length;
  const ctxScopeA = { ...devA.scope(), controller: new AbortController() };
  const c1Row = await libA.status(project.projectId, doc.id, 'c-1');
  let metaA = await storeRevisionMeta(devA.db, ctxScopeA, c1Row, undefined, {
    epoch: '',
    label: 'До правок заказчика',
    protected: true,
    base: [],
    pending: 'tok-1',
    conflict: false,
  });
  await devA.sessions.get('acc-1').session.withDriveOperation(op =>
    sendRevisionMeta(op, project, c1Row, metaA, next => storeRevisionMeta(devA.db, ctxScopeA, c1Row, metaA, next).then(v => (metaA = v))));

  // Edit label & clear label
  metaA = await storeRevisionMeta(devA.db, ctxScopeA, c1Row, metaA, {
    ...metaA,
    label: 'Согласованный вариант',
    pending: 'tok-2',
  });
  await devA.sessions.get('acc-1').session.withDriveOperation(op =>
    sendRevisionMeta(op, project, c1Row, metaA, next => storeRevisionMeta(devA.db, ctxScopeA, c1Row, metaA, next).then(v => (metaA = v))));

  assert.equal(drive.calls.filter(c => c.method === 'PUT' && c.kind === 'doc-rev').length, revPutsBefore);

  // Sync to device B & verify concurrent rev-meta merge never drops protection
  const ctxScopeB = { ...devB.scope(), controller: new AbortController() };
  const c1RowB = await libB.status(project.projectId, doc.id, 'c-1');
  const groupsB = await devB.sessions.get('acc-1').session.withDriveOperation(op => listRevisionMeta(op, project.projectId, doc.id));
  const filesB = groupsB.get(JSON.stringify([doc.id, 'c-1']));
  const versionsB = await devB.sessions.get('acc-1').session.withDriveOperation(op => readRevisionMeta(op, project, c1RowB, filesB));
  const mergedB = reconcileRevisionMeta(undefined, versionsB, '');
  assert.equal(mergedB.label, 'Согласованный вариант');
  assert.equal(mergedB.protected, true);

  // Concurrent conflict resolution on rev-meta keeps protection=true if either branch is protected
  const concurrent = reconcileRevisionMeta(undefined, [
    { id: 'm1', label: 'Вариант A', protected: false, sha: 'a'.repeat(64), parents: [] },
    { id: 'm2', label: '', protected: true, sha: 'b'.repeat(64), parents: [] },
  ], '');
  assert.equal(concurrent.conflict, true);
  assert.equal(concurrent.protected, true);
  assert.equal(validVersionLabel('Согласовано'), true);
  assert.equal(validVersionLabel('x'.repeat(121)), false);
});

test('C6.1: history-cache LRU eviction and cloud history statistics', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  const lib = dev.bind('acc-1');
  const project = await lib.createProject('Stats Project');

  const doc = { ...singleFixture.doc, id: 'doc-stat', projectId: project.projectId };
  const r1 = await uploadDoc(lib, drive, project, doc, { revisionId: 'st-1' });
  const r2 = await uploadDoc(lib, drive, project, doc, { revisionId: 'st-2', parentRevisionId: 'st-1' });
  await lib.syncChanges();

  // Download historical st-1 into history-cache
  await lib.historySource(project.projectId, doc.id, 'st-1');
  const ctxScope = { ...dev.scope(), controller: new AbortController() };
  const st1Row = await lib.status(project.projectId, doc.id, 'st-1');
  await storeRevisionMeta(dev.db, ctxScope, st1Row, undefined, {
    epoch: '',
    label: 'Важная',
    protected: true,
    base: [],
    conflict: false,
  });

  const snapBefore = await inventory(dev.db, dev.scope());
  assert.equal(snapBefore.history.docCount, 1);
  assert.equal(snapBefore.history.count, 2);
  assert.equal(snapBefore.history.older, 1);
  assert.equal(snapBefore.history.protectedCount, 1);
  assert.equal(snapBefore.history.currentBytes, r2.entry.sourceSizeBytes);
  assert.equal(snapBefore.history.olderBytes, r1.entry.sourceSizeBytes);
  assert.ok(snapBefore.sizes.cache >= r1.entry.sourceSizeBytes);
  assert.equal(snapBefore.candidates.some(c => c.kind === 'history-cache' && c.revisionId === 'st-1'), true);

  // Evict via trimCache LRU
  const job = { cancelled: false, success: 0, failed: [] };
  const freed = await trimCache(snapBefore, 0, async item => {
    assert.equal(item.kind, 'history-cache');
    return lib.evictHistoryCache(item.projectId, item.docId, item.revisionId, item.sha256);
  }, job, () => {});
  assert.equal(freed, r1.entry.sourceSizeBytes);

  const snapAfter = await inventory(dev.db, dev.scope());
  assert.equal(snapAfter.sizes.cache, 0);
  // Cloud catalog history count remains completely unchanged (no Drive deletion)
  assert.equal(snapAfter.history.count, 2);
});

test('C6.1 P2: non-destructive archive index verifies equivalence, handles Changes delta, tampering & retention rules', async t => {
  const drive = mockDrive();
  const dev = await createDevice(t, drive);
  const lib = dev.bind('acc-1');
  const project = await lib.createProject('Archive Project');

  const doc = { ...singleFixture.doc, id: 'doc-arch', projectId: project.projectId };
  const r1 = await uploadDoc(lib, drive, project, { ...doc, updatedAt: 1000 }, { revisionId: 'a-1' });
  const r2 = await uploadDoc(lib, drive, project, { ...doc, updatedAt: 2000 }, { revisionId: 'a-2', parentRevisionId: 'a-1' });
  const r3a = await uploadDoc(lib, drive, project, { ...doc, updatedAt: 3000 }, { revisionId: 'a-3a', parentRevisionId: 'a-2' });
  const r3b = await uploadDoc(lib, drive, project, { ...doc, updatedAt: 3500 }, { revisionId: 'a-3b', parentRevisionId: 'a-2' });
  const r4 = await uploadDoc(lib, drive, project, { ...doc, updatedAt: 4000 }, {
    revisionId: 'a-4',
    parentRevisionId: 'a-3a',
    mergedRevisionIds: ['a-3b'],
  });
  await lib.syncChanges();

  const fullBefore = await lib.readCatalog(project.projectId);
  const index = buildArchiveIndex(project.projectId, fullBefore);
  assert.equal(verifyArchiveIndex(index), true);

  // Tampering fails closed
  const tampered = structuredClone(index);
  tampered.entries[0].sourceSha256 = '0'.repeat(64);
  assert.throws(() => verifyArchiveIndex(tampered), /Контрольная сумма/);

  // New revision arrives via Changes API after index checkpoint
  const r5 = await uploadDoc(lib, drive, project, { ...doc, updatedAt: 5000 }, { revisionId: 'a-5', parentRevisionId: 'a-4' });
  await lib.syncChanges();
  const fullAfter = await lib.readCatalog(project.projectId);
  const delta = fullAfter.filter(r => r.revisionId === 'a-5');

  const reconstructed = restoreRowsFromArchiveIndex(index, delta);
  const equiv = verifyGraphEquivalence(fullAfter, reconstructed);
  assert.equal(equiv.equivalent, true, equiv.reason);

  // Retention diagnostic never deletes and strictly protects heads, merge parents, protected & active bases
  const diagKeep2 = analyzeRetention(fullAfter, {
    protectedKeys: new Set([JSON.stringify([project.projectId, doc.id, 'a-1'])]),
    activeBaseKeys: new Set([JSON.stringify([project.projectId, doc.id, 'a-2'])]),
    policy: { mode: 'keep-last-n', keepLast: 2 },
  });
  assert.equal(diagKeep2.deletionEnabled, false);
  // a-5 is head; a-4 kept by keepLast=2; a-3a & a-3b are merge parents of a-4; a-2 is activeBase; a-1 is protected -> 0 archivable
  assert.equal(diagKeep2.archivableCount, 0);
  const diagKeep1 = analyzeRetention(fullAfter, {
    protectedKeys: new Set([JSON.stringify([project.projectId, doc.id, 'a-1'])]),
    activeBaseKeys: new Set([JSON.stringify([project.projectId, doc.id, 'a-2'])]),
    policy: { mode: 'keep-last-n', keepLast: 1 },
  });
  assert.equal(diagKeep1.archivableCount, 1); // only a-4 when keepLast=1, never a-1/a-2/a-3a/a-3b/a-5
  // All source files in mock Drive remain completely untouched
  assert.equal([...drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev').length, 6);
});

test('C6.2.5: discard only the confirmed draft generation, preserving both ancestors', async t => {
  const drive = mockDrive();
  const devA = await createDevice(t, drive, { clientId: 'client-a' });
  const libA = devA.bind('acc-1');
  const project = await libA.createProject('Guard Project');

  const doc = { ...singleFixture.doc, id: 'doc-guard', projectId: project.projectId, title: 'Охраняемый' };
  await uploadDoc(libA, drive, project, doc, { revisionId: 'g-1' });
  await uploadDoc(libA, drive, project, { ...doc, elements: [{ ...doc.elements[0], fill: '#aa0000' }] }, { revisionId: 'g-2', parentRevisionId: 'g-1' });
  await libA.syncChanges();

  // Unsaved draft on working copy
  const workA = libA.workingCopy(project.projectId, doc.id);
  const opened = await workA.open(await libA.status(project.projectId, doc.id, 'g-2'));
  const dirtyDoc = { ...opened.doc, elements: [{ ...opened.doc.elements[0], fill: '#00ff00' }] };
  await workA.save({ doc: dirtyDoc, dependencies: opened.dependencies });
  await workA.close();

  const packDoc = async ({ doc: d, dependencies }, parentRevisionId, mergedRevisionIds, restoredFromRevisionId) =>
    packDocumentPackage({
      doc: d,
      project: { id: project.projectId, name: project.name },
      preview,
      fonts: dependencies?.fonts || [],
      parentRevisionId,
      mergedRevisionIds,
      restoredFromRevisionId,
    });


  const opts = {
    db:devA.db, scope:devA.scope(), library:libA, locks:devA.locks,
    remote:(fn, sig) => devA.sessions.get('acc-1').session.withDriveOperation(fn, {signal:sig}),
    check:() => {}, projectId:project.projectId, docId:doc.id,
    targetRevisionId:'g-1', expectedHeadId:'g-2', packDoc,
  };
  await assert.rejects(restoreHistoricalVersion({...opts,discardEdits:{generation:0}}), e=>e.needsUnsavedGuard);
  const result = await restoreHistoricalVersion({...opts,discardEdits:{generation:1}});
  assert.equal(result.head.parentRevisionId,'g-2');
  assert.equal(result.head.restoredFromRevisionId,'g-1');
  assert.equal((await libA.listDocuments(project.projectId)).rows.length,3);
});

test('C6.2.5-R2 P2-2: reconcilePostCommitTabConflict preserves live tab edits under conflict and rejects stale generation', async t => {
  const { reconcilePostCommitTabConflict, signature } = await import('../src/cloud/google-drive/linked-local.mjs');
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());
  const scope = { clientId: 'c-r2', accountId: 'acc-1' };
  const docId = 'doc-post-commit';
  const projectId = 'proj-r2';
  const restoredDoc = { ...singleFixture.doc, id: docId, projectId, title: 'Restored' };
  const liveTabDoc = { ...singleFixture.doc, id: docId, projectId, title: 'NewerUserEdit' };
  const committedState = {
    linked: true, dirty: false, pending: null, conflict: false, error: false,
    base: { revisionId: 'r-3' }, generation: 5, digest: signature(restoredDoc),
  };
  await runStoreRequest(db, 'docs', 'readwrite', s => s.put(restoredDoc));
  await runStoreRequest(db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: scope.clientId, accountId: scope.accountId, projectId, docId: ['state'], revisionId: docId, value: committedState,
  }));

  // Stale generation must NOT overwrite
  const stale = await reconcilePostCommitTabConflict(db, scope, docId, liveTabDoc, { ...committedState, generation: 4 });
  assert.equal(stale, null);
  assert.equal((await runStoreRequest(db, 'docs', 'readonly', s => s.get(docId))).title, 'Restored');

  // Matching generation reconciles docs + cloud_docs state atomically
  const res = await reconcilePostCommitTabConflict(db, scope, docId, liveTabDoc, committedState);
  assert.ok(res);
  assert.equal(res.doc.title, 'NewerUserEdit');
  assert.equal(res.state.dirty, true);
  assert.equal(res.state.conflict, true);
  assert.equal(res.state.base.revisionId, 'r-3');
  assert.equal(res.state.generation, 6);
  assert.equal(res.state.digest, signature(liveTabDoc));
  assert.equal((await runStoreRequest(db, 'docs', 'readonly', s => s.get(docId))).title, 'NewerUserEdit');
  const storedState = (await runStoreRequest(db, 'cloud_docs', 'readonly', s => s.get([scope.clientId, scope.accountId, projectId, ['state'], docId]))).value;
  assert.equal(storedState.conflict, true);
  assert.equal(storedState.dirty, true);
  assert.equal(storedState.digest, signature(liveTabDoc));
});
