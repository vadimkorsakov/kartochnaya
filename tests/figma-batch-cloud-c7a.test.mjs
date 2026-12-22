import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase } from '../src/storage/indexeddb.mjs';
import { packDocumentPackage } from '../src/cloud/package.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { CLOUD_APP, encodeDocRevisionProperties } from '../src/cloud/google-drive/documents.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { inspectBatchArchive, validateBatchPackages } from '../src/editor/figma-batch-container.mjs';
import { resolveCalendarBucket } from '../src/editor/figma-batch-calendar.mjs';
import {
  buildCloudHistoryStorageKey,
  computeCloudScopeDigest,
  createCloudBatchSource,
} from '../src/editor/figma-batch-cloud-source.mjs';
import {
  BATCH_HISTORY_STORAGE_KEY,
  getDocumentArchiveState,
  loadBatchHistory,
  markJobDownloaded,
  recordBuiltJob,
  saveBatchHistory,
} from '../src/editor/figma-batch-history.mjs';
import { applyFigmaBatchReport, BatchReportError, parseAndValidateFigmaReport } from '../src/editor/figma-batch-report.mjs';
import { assembleBatchParts, prepareBatchDocuments } from '../src/editor/figma-batch-exporter.mjs';
import { createLocalBatchSource } from '../src/editor/figma-batch-source.mjs';
import { mockDrive } from './cloud-drive-mock.mjs';
import { mockHost } from '../integrations/figma/test/host.mjs';
import { applyBatchDocument, createBatchSession, inspectBatchState } from '../integrations/figma/src/batch-controller.ts';

globalThis.IDBKeyRange = IDBKeyRange;

const CLIENT_ID = 'c7c-c7a-client.apps.googleusercontent.com';

function makeDoc(id, projectId, title, color, createdAt) {
  return {
    id,
    projectId,
    title,
    type: 'card',
    width: 1080,
    height: 1350,
    background: '#ffffff',
    backgroundAlpha: 100,
    palette: [],
    rulers: [],
    elements: [{ id: `${id}-r`, type: 'rect', name: 'Фон', x: 50, y: 50, w: 980, h: 1250, fill: color, opacity: 100 }],
    groups: [],
    createdAt,
    updatedAt: createdAt,
  };
}

async function seedDriveAccount(drive, projectId, projectName, doc) {
  const mk = (id, name, kind, parent, extra = {}) => {
    const now = new Date().toISOString();
    drive.files.set(id, {
      id, name, mimeType: 'application/vnd.google-apps.folder',
      createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      ...(parent ? { parents: [parent] } : {}),
      appProperties: { app: CLOUD_APP, kind, ...extra },
    });
  };
  mk('root-cloud', 'КАРТОЧНАЯ', 'cloud-root', null);
  mk('root-projects', 'Проекты', 'projects-root', 'root-cloud');
  mk(`proj-root-${projectId}`, projectName, 'project-root', 'root-projects', { projId: projectId });
  mk(`dir-${projectId}-card`, 'Карточки', 'cards-dir', `proj-root-${projectId}`, { projId: projectId });
  mk(`dir-${projectId}-template`, 'Шаблоны', 'templates-dir', `proj-root-${projectId}`, { projId: projectId });
  mk(`dir-${projectId}-thumb`, 'Миниатюры', 'thumbs-dir', `proj-root-${projectId}`, { projId: projectId });

  const packed = await packDocumentPackage({ doc, project: { id: projectId, name: projectName }, revisionId: 'rev-1' });
  const now = new Date().toISOString();
  const fileId = `f-${projectId}-${doc.id}`;
  drive.files.set(fileId, {
    id: fileId,
    name: `${doc.id}.kartodoc`,
    mimeType: 'application/vnd.kartochnaya.document+zip',
    size: String(packed.bytes.byteLength),
    sha256Checksum: packed.sha256,
    createdTime: now,
    modifiedTime: now,
    ownedByMe: true,
    trashed: false,
    parents: [`dir-${projectId}-card`],
    appProperties: encodeDocRevisionProperties({
      projectId, docId: doc.id, docType: 'card', revId: 'rev-1', docSha: packed.sha256,
      width: doc.width, height: doc.height, slideCount: 1,
      createdAt: doc.createdAt, updatedAt: doc.updatedAt, title: doc.title,
    }),
  });
  drive.media.set(fileId, packed.bytes.slice());
}

function makeSync(db, accountId, accountName, drive) {
  const controller = new AbortController();
  const session = {
    view: () => ({ status: 'connected', accountId, clientId: CLIENT_ID, generation: 1 }),
    withDriveOperation(action, { signal } = {}) {
      return action({
        check() { signal?.throwIfAborted(); },
        request(url, opts = {}) { signal?.throwIfAborted(); return drive.request(url, opts); },
      });
    },
  };
  const account = { id: accountId, name: accountName, session };
  const manager = { get: id => (id === accountId ? account : null), view: () => ({ clientId: CLIENT_ID }) };
  const library = createCloudLibrary({ db, manager, accountId, signal: controller.signal });
  const ctx = {
    account, clientId: CLIENT_ID, accountId, library, controller,
    projects: new Map(), catalog: new Map(), states: new Map(), titles: new Map(),
    conflicts: new Set(), removals: [], foreign: new Set(), connectionEpoch: 1,
  };
  return { context: ctx, online: true, fonts: { listUnifiedFonts: () => [] } };
}

async function createExport(signal, allSlides, source) {
  const res = await encodeKartochnayaSnapshotWithImages(
    { format: 'kartochnaya-v1', document: source, fonts: [] },
    { allSlides, createdAt: new Date().toISOString(), signal },
  );
  return { ...res, name: `${source.title}.kartofx` };
}

async function importIntoHost(host, inspected) {
  const session = await createBatchSession(host.api, {
    kind: 'batch-begin',
    jobId: inspected.manifest.jobId,
    project: inspected.manifest.project,
    grouping: 'week',
    policy: 'keep-new-revision',
    bindProject: true,
    stopOnError: false,
    totalDocuments: inspected.manifest.documents.length,
  });
  const docReports = [];
  for (let i = 0; i < inspected.manifest.documents.length; i++) {
    const doc = inspected.manifest.documents[i];
    const bucket = resolveCalendarBucket(doc, 'week', inspected.manifest.grouping.utcOffsetMinutes);
    const pkgBytes = inspected.packages.get(doc.packagePath);
    const res = await applyBatchDocument(host.api, session, {
      kind: 'batch-doc-start',
      docIndex: i,
      documentId: doc.documentId,
      title: doc.title,
      docKind: doc.kind,
      isSeries: doc.isSeries,
      revisionId: doc.revisionId,
      contentFingerprint: doc.contentFingerprint,
      bucketKey: bucket.bucketKey,
      bucketLabel: bucket.bucketLabel,
      parentKey: bucket.parentKey ?? undefined,
      parentLabel: bucket.parentLabel ?? undefined,
      slideCount: doc.slideCount,
      size: pkgBytes.length,
      sha: doc.packageSha256,
      acceptWarnings: true,
    }, pkgBytes, { aborted: false }, () => {});
    docReports.push({
      docIndex: i,
      documentId: doc.documentId,
      title: doc.title,
      revisionId: doc.revisionId,
      outcome: res.status,
      ...(res.reason ? { reason: res.reason } : {}),
    });
  }
  return {
    schemaVersion: 1,
    jobId: inspected.manifest.jobId,
    projectId: inspected.manifest.project.id,
    status: 'completed',
    documents: docReports,
  };
}

test('C7c -> C7a mockHost: two cloud accounts with identical projectId/documentId never collide, reports stay isolated, local remains intact', async t => {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());

  const driveA = mockDrive();
  const driveB = mockDrive();
  await seedDriveAccount(driveA, 'proj-shared', 'Проект A', makeDoc('doc-shared', 'proj-shared', 'Карточка A', '#3366ff', Date.parse('2026-12-08T10:00:00Z')));
  await seedDriveAccount(driveB, 'proj-shared', 'Проект B', makeDoc('doc-shared', 'proj-shared', 'Карточка B', '#ee3344', Date.parse('2026-12-08T10:00:00Z')));

  const syncA = makeSync(db, 'acc-A', 'Аккаунт A', driveA);
  const syncB = makeSync(db, 'acc-B', 'Аккаунт B', driveB);
  const srcA = createCloudBatchSource({ getCloudSync: () => syncA, getLocalFonts: () => [] });
  const srcB = createCloudBatchSource({ getCloudSync: () => syncB, getLocalFonts: () => [] });

  const [projA] = await srcA.listProjects({ refresh: true });
  const [projB] = await srcB.listProjects({ refresh: true });
  assert.notEqual(projA.archiveProjectId, projB.archiveProjectId);

  const docsA = await srcA.listDocuments('proj-shared', { refresh: true });
  const docsB = await srcB.listDocuments('proj-shared', { refresh: true });
  const prepA = await prepareBatchDocuments({ source: srcA, project: projA, selectedDocs: docsA, createExport, timeZone: 'Europe/Moscow' });
  const prepB = await prepareBatchDocuments({ source: srcB, project: projB, selectedDocs: docsB, createExport, timeZone: 'Europe/Moscow' });
  const partA = assembleBatchParts({ project: projA, preparedReadyItems: prepA.readyItems, jobIdPrefix: 'job-acc-a' }).parts[0];
  const partB = assembleBatchParts({ project: projB, preparedReadyItems: prepB.readyItems, jobIdPrefix: 'job-acc-b' }).parts[0];

  const inspA = inspectBatchArchive(partA.bytes);
  const inspB = inspectBatchArchive(partB.bytes);
  await validateBatchPackages(inspA);
  await validateBatchPackages(inspB);

  const storageMap = new Map();
  const storage = { getItem: k => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, v) };
  const keyA = buildCloudHistoryStorageKey(CLIENT_ID, 'acc-A');
  const keyB = buildCloudHistoryStorageKey(CLIENT_ID, 'acc-B');

  const recordPart = (key, part, project) => {
    let h = recordBuiltJob(loadBatchHistory(storage, key), {
      jobId: part.jobId,
      projectId: project.id,
      archiveProjectId: part.archiveProjectId,
      sourceKind: 'cloud',
      projectName: project.name,
      createdAt: part.manifest.createdAt,
      documents: part.sourceDocs.map((d, idx) => ({
        docIndex: idx, documentId: d.documentId, title: d.title, kind: d.kind,
        revisionId: d.revisionId, contentFingerprint: d.contentFingerprint,
        sourceRevisionId: d.sourceRevisionId, sourceSha256: d.sourceSha256,
      })),
    });
    h = markJobDownloaded(h, part.jobId);
    return saveBatchHistory(h, storage, key);
  };

  let histA = recordPart(keyA, partA, projA);
  let histB = recordPart(keyB, partB, projB);

  // Import Account A into hostA
  const hostA = mockHost();
  const reportA = await importIntoHost(hostA, inspA);
  assert.equal(reportA.documents[0].outcome, 'imported');

  // Re-exporting Account A's unchanged doc is detected as exact-duplicate in hostA
  const previewA2 = await inspectBatchState(hostA.api, {
    kind: 'batch-inspect',
    project: inspA.manifest.project,
    policy: 'keep-new-revision',
    documents: inspA.manifest.documents.map(d => ({
      documentId: d.documentId, revisionId: d.revisionId, contentFingerprint: d.contentFingerprint,
    })),
  });
  assert.equal(previewA2.counts.skippedDuplicateCount, 1);

  // Attempting to import Account B into Account A's Figma file MUST fail with mismatch!
  const previewBinA = await inspectBatchState(hostA.api, {
    kind: 'batch-inspect',
    project: inspB.manifest.project,
    policy: 'keep-new-revision',
    documents: inspB.manifest.documents.map(d => ({
      documentId: d.documentId, revisionId: d.revisionId, contentFingerprint: d.contentFingerprint,
    })),
  });
  assert.equal(previewBinA.binding.status, 'mismatch');
  await assert.rejects(
    () => createBatchSession(hostA.api, {
      kind: 'batch-begin',
      jobId: inspB.manifest.jobId,
      project: inspB.manifest.project,
      grouping: 'week',
      policy: 'keep-new-revision',
      bindProject: true,
      stopOnError: false,
      totalDocuments: 1,
    }),
    err => err.code === 'batch.project-mismatch',
  );

  // Import Account B into its own Figma file hostB -> succeeds
  const hostB = mockHost();
  const reportB = await importIntoHost(hostB, inspB);
  assert.equal(reportB.documents[0].outcome, 'imported');

  // Apply reports strictly to matching isolated history
  const valA = parseAndValidateFigmaReport(reportA, histA, {
    expectedSourceKind: 'cloud',
    expectedProjectPrefix: `cloud:${computeCloudScopeDigest(CLIENT_ID, 'acc-A')}:`,
  });
  histA = saveBatchHistory(applyFigmaBatchReport(histA, valA).history, storage, keyA);
  assert.equal(getDocumentArchiveState(histA, 'proj-shared', 'doc-shared', { sourceRevisionId: 'rev-1' }).state, 'confirmed-current');

  // Reject Account B report in Account A history
  assert.throws(
    () => parseAndValidateFigmaReport(reportB, histA, {
      expectedSourceKind: 'cloud',
      expectedProjectPrefix: `cloud:${computeCloudScopeDigest(CLIENT_ID, 'acc-A')}:`,
    }),
    err => err instanceof BatchReportError && err.code === 'report.scope-mismatch',
  );

  const valB = parseAndValidateFigmaReport(reportB, histB, {
    expectedSourceKind: 'cloud',
    expectedProjectPrefix: `cloud:${computeCloudScopeDigest(CLIENT_ID, 'acc-B')}:`,
  });
  histB = saveBatchHistory(applyFigmaBatchReport(histB, valB).history, storage, keyB);
  assert.equal(getDocumentArchiveState(histB, 'proj-shared', 'doc-shared', { sourceRevisionId: 'rev-1' }).state, 'confirmed-current');

  // Local project with SAME projectId/documentId also remains 100% isolated from Account A
  const localDb = await new Promise((resolve, reject) => {
    const req = new IDBFactory().open('kartochnaya_local_v1', 4);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('projects', { keyPath: 'id' });
      req.result.createObjectStore('docs', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const tx = req.result.transaction(['projects', 'docs'], 'readwrite');
      tx.objectStore('projects').put({ id: 'proj-shared', name: 'Local' });
      tx.objectStore('docs').put(makeDoc('doc-shared', 'proj-shared', 'Local Card', '#00aa55', Date.parse('2026-12-08T10:00:00Z')));
      tx.oncomplete = () => resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  t.after(() => localDb.close());
  const localSource = createLocalBatchSource({ getProjects: () => [{ id: 'proj-shared', name: 'Local' }], getContext: () => ({ db: localDb }), getFonts: () => [] });
  const localDocs = await localSource.listDocuments('proj-shared');
  const localPrep = await prepareBatchDocuments({ source: localSource, project: { id: 'proj-shared', name: 'Local' }, selectedDocs: localDocs, createExport });
  const localPart = assembleBatchParts({ project: { id: 'proj-shared', name: 'Local' }, preparedReadyItems: localPrep.readyItems, jobIdPrefix: 'local-job' }).parts[0];
  const localInsp = inspectBatchArchive(localPart.bytes);
  assert.equal(localInsp.manifest.project.id, 'proj-shared');
  assert.equal(loadBatchHistory(storage, BATCH_HISTORY_STORAGE_KEY).jobs.length, 0);

  // Attempting to import local archive into Account A Figma file MUST fail with mismatch
  const previewLocalInA = await inspectBatchState(hostA.api, {
    kind: 'batch-inspect',
    project: localInsp.manifest.project,
    policy: 'keep-new-revision',
    documents: localInsp.manifest.documents.map(d => ({
      documentId: d.documentId, revisionId: d.revisionId, contentFingerprint: d.contentFingerprint,
    })),
  });
  assert.equal(previewLocalInA.binding.status, 'mismatch');
});
