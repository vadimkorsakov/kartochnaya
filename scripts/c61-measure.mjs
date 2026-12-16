import { performance } from 'node:perf_hooks';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { packDocumentPackage } from '../src/cloud/package.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { reserveRevision, saveRevision } from '../src/cloud/google-drive/documents.mjs';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
import { examples } from '../scripts/c2/fixtures.mjs';
import { mockDrive } from '../tests/cloud-drive-mock.mjs';
import { buildRevisionTimeline, paginateTimeline } from '../src/cloud/google-drive/revision-history.mjs';
import { copyHistoricalVersion, restoreHistoricalVersion } from '../src/cloud/google-drive/revision-restore.mjs';
import { remapDocumentGraph } from '../src/model/canvas-graph.mjs';

globalThis.IDBKeyRange = IDBKeyRange;

const fixtures = await examples();
const single = fixtures.find(f => f.name === 'single-card');
const preview = { bytes: createSyntheticPng({ width: 24, height: 30 }), ext: 'png' };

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

async function measureCount(count) {
  const drive = mockDrive();
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  const clientId = 'c61-bench.apps.googleusercontent.com';
  const accountId = 'bench-user';
  const session = {
    view: () => ({ accountId, clientId, status: 'connected' }),
    withDriveOperation: (fn, { signal = new AbortController().signal } = {}) =>
      fn({ request: drive.request, signal, check: () => signal.throwIfAborted() }),
  };
  const accountObj = { session, name: 'Bench' };
  const lib = createCloudLibrary({
    db,
    accountId,
    manager: { get: x => (x === accountId ? accountObj : null), view: () => ({ clientId }) },
    locks: lockManager(),
    projectName: () => 'Bench Project',
  });

  const project = await lib.createProject('Bench Project');
  const doc = { ...single.doc, id: `doc-bench-${count}`, projectId: project.projectId, title: `Макет ${count}` };
  const folderId = project.dirs['cards-dir'];
  const thumbFolderId = project.dirs['thumbs-dir'];

  // Seed 2 real packages (oldest and newest) + synthetic catalog entries for the rest so 1000 revs benchmark runs fast
  const packedOld = await packDocumentPackage({ doc, project: { id: project.projectId, name: project.name }, preview, revisionId: 'rev-0001' });
  const savedOld = await saveRevision({ request: drive.request, check() {} }, packedOld, {
    folderId, thumbnailFolderId: thumbFolderId, allocation: await reserveRevision({ request: drive.request, check() {} }, true),
  });

  const packedHead = await packDocumentPackage({
    doc: { ...doc, updatedAt: Date.now() + count },
    project: { id: project.projectId, name: project.name },
    preview,
    revisionId: `rev-${String(count).padStart(4, '0')}`,
    parentRevisionId: count > 2 ? `rev-${String(count - 1).padStart(4, '0')}` : 'rev-0001',
  });
  const savedHead = await saveRevision({ request: drive.request, check() {} }, packedHead, {
    folderId, thumbnailFolderId: thumbFolderId, allocation: await reserveRevision({ request: drive.request, check() {} }, true),
  });

  const seedRows = [
    { ...savedOld.entry, clientId, accountId, scannedAt: Date.now() },
    { ...savedHead.entry, clientId, accountId, scannedAt: Date.now() },
  ];
  for (let i = 2; i < count; i++) {
    const revId = `rev-${String(i).padStart(4, '0')}`;
    const prevId = `rev-${String(i - 1).padStart(4, '0')}`;
    const tId = `synth-thumb-${i}`;
    if (i > count - 10) {
      drive.files.set(tId, {
        ...savedOld.thumbnailFile,
        id: tId,
        size: String(savedOld.thumbnailFile.size),
        appProperties: { ...savedOld.thumbnailFile.appProperties, revId },
      });
      drive.media.set(tId, drive.media.get(savedOld.entry.thumbFileId));
    }
    seedRows.push({
      clientId,
      accountId,
      projectId: project.projectId,
      docId: doc.id,
      docType: 'card',
      revisionId: revId,
      parentRevisionId: prevId,
      mergedRevisionIds: [],
      sourceFileId: `synth-file-${i}`,
      sourceSizeBytes: savedOld.entry.sourceSizeBytes,
      sourceSha256: savedOld.entry.sourceSha256,
      thumbFileId: i > count - 10 ? tId : null,
      extraThumbs: [],
      width: doc.width,
      height: doc.height,
      slideCount: 1,
      createdAt: doc.createdAt,
      updatedAt: doc.createdAt + i * 1000,
      title: doc.title,
      titleTruncated: false,
      deleted: false,
      epoch: '',
      scannedAt: Date.now(),
    });
  }

  await runStoreTransaction(db, ['cloud_catalog'], 'readwrite', access => {
    const t = access('cloud_catalog');
    for (const r of seedRows) t.put(r);
  });

  drive.calls.length = 0;
  const heapStart = process.memoryUsage().heapUsed;

  // 1. Open history list & first page (0 full .kartodoc downloads!)
  const tOpen0 = performance.now();
  const catalogRows = (await lib.readCatalog(project.projectId)).filter(r => r.docId === doc.id);
  const timeline = buildRevisionTimeline(catalogRows);
  const page1 = paginateTimeline(timeline, 1, 25);
  const openMs = performance.now() - tOpen0;

  // 2. Switch across 5 versions (fetching only thumbnails)
  const tSwitch0 = performance.now();
  for (const item of page1.items.slice(0, 5)) {
    await lib.thumbnail(item);
  }
  const switchMs = (performance.now() - tSwitch0) / 5;
  const openDriveRequests = drive.calls.length;
  const openPackageDownloads = drive.calls.filter(c => c.media && c.kind === 'doc-rev').length;

  // Seed mockDrive files for full restore/copy on rev-0001
  // Replace catalog in IDB with only real mockDrive files for end-to-end restore/copy call timing if needed,
  // or measure restore/copy directly against real mockDrive files!
  // Let's seed synthetic files into mockDrive.files for scanCatalog during restore:
  for (const r of seedRows) {
    if (!drive.files.has(r.sourceFileId)) {
      drive.files.set(r.sourceFileId, {
        ...savedOld.file,
        id: r.sourceFileId,
        appProperties: {
          ...savedOld.file.appProperties,
          revId: r.revisionId,
          parentRev: r.parentRevisionId || '',
          uAt: String(r.updatedAt),
        },
      });
    }
  }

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

  // Measure UI responsiveness under artificial 120ms Drive delay during copy
  let maxTimerGapMs = 0;
  let lastTick = performance.now();
  const ticker = setInterval(() => {
    const now = performance.now();
    maxTimerGapMs = Math.max(maxTimerGapMs, now - lastTick);
    lastTick = now;
  }, 16);

  const origRequest = drive.request;
  drive.request = async (url, init) => {
    await new Promise(r => setTimeout(r, 15));
    return origRequest(url, init);
  };

  const tCopy0 = performance.now();
  await copyHistoricalVersion({
    db,
    scope: { clientId, accountId },
    library: lib,
    remote: (fn, sig) => session.withDriveOperation(fn, { signal: sig }),
    check: () => {},
    projectId: project.projectId,
    docId: doc.id,
    targetRevisionId: 'rev-0001',
    copyTitle: `Копия ${count}`,
    autoUpload: true,
    project,
    packDoc,
    createIndependentCopy: async (sec, title, proj) => {
      const remapped = remapDocumentGraph(structuredClone(sec.decoded.doc), () => 'copy-' + Math.random().toString(36).slice(2, 8), {});
      remapped.projectId = proj.projectId;
      remapped.title = title;
      return { doc: remapped, local: false };
    },
  });
  const copyMs = performance.now() - tCopy0;

  drive.request = origRequest;
  const tRestore0 = performance.now();
  await restoreHistoricalVersion({
    db,
    scope: { clientId, accountId },
    library: lib,
    remote: (fn, sig) => session.withDriveOperation(fn, { signal: sig }),
    check: () => {},
    locks: lockManager(),
    projectId: project.projectId,
    docId: doc.id,
    targetRevisionId: 'rev-0001',
    expectedHeadId: `rev-${String(count).padStart(4, '0')}`,
    preserveTitle: doc.title,
    packDoc,
    applyLocalDoc: async () => {},
  });
  const restoreMs = performance.now() - tRestore0;

  clearInterval(ticker);
  const heapDeltaMb = (process.memoryUsage().heapUsed - heapStart) / (1024 * 1024);
  await db.close();

  return {
    revisions: count,
    openListMs: Number(openMs.toFixed(1)),
    firstPageCount: page1.items.length,
    switchAvgMs: Number(switchMs.toFixed(2)),
    openDriveRequests,
    openPackageDownloads,
    copyMs: Number(copyMs.toFixed(1)),
    restoreMs: Number(restoreMs.toFixed(1)),
    heapDeltaMb: Number(Math.max(0, heapDeltaMb).toFixed(2)),
    maxTimerGapMs: Number(maxTimerGapMs.toFixed(1)),
  };
}

const results = [];
for (const n of [10, 100, 1000]) {
  results.push(await measureCount(n));
}
console.log(JSON.stringify({ environment: 'Synthetic mockDrive + fake-indexeddb (Node 26, Windows)', results }, null, 2));
