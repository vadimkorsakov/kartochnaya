import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { encodeKartochnayaSnapshotWithImages } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { inspectBatchArchive, validateBatchPackages } from '../src/editor/figma-batch-container.mjs';
import { createLocalBatchSource } from '../src/editor/figma-batch-source.mjs';
import { assembleBatchParts, prepareBatchDocuments } from '../src/editor/figma-batch-exporter.mjs';
import { getDocumentArchiveState, loadBatchHistory, markJobDownloaded, recordBuiltJob, saveBatchHistory } from '../src/editor/figma-batch-history.mjs';
import { FILTER_MODES, filterBatchDocuments } from '../src/editor/figma-batch-filter.mjs';
import { applyFigmaBatchReport, parseAndValidateFigmaReport } from '../src/editor/figma-batch-report.mjs';
import { mockHost } from '../integrations/figma/test/host.mjs';
import { applyBatchDocument, createBatchSession, inspectBatchState } from '../integrations/figma/src/batch-controller.ts';
import { resolveCalendarBucket } from '../integrations/figma/src/batch-calendar.ts';

function makeDoc(id, title, color, createdAt, slides = null, projectId = 'proj-c7b') {
  const doc = {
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
  if (slides) {
    doc.activeSlideIndex = 0;
    doc.slides = slides.map((s, idx) => (idx === 0
      ? { id: s.id, label: s.label }
      : {
          id: s.id,
          label: s.label,
          width: s.width,
          height: s.height,
          background: '#ffffff',
          backgroundAlpha: 100,
          elements: [{ id: `${s.id}-r`, type: 'rect', name: s.label, x: 20, y: 20, w: 300, h: 300, fill: color, opacity: 100 }],
          groups: [],
        }));
  }
  return doc;
}

async function createExport(signal, allSlides, source) {
  const res = await encodeKartochnayaSnapshotWithImages(
    { format: 'kartochnaya-v1', document: source, fonts: [] },
    { allSlides, createdAt: new Date().toISOString(), signal },
  );
  return { ...res, name: `${source.title}.kartofx` };
}

test('C7b -> C7a mockHost end-to-end: export, Figma mock import, JSON report confirmation, and zero-duplicate re-export', async () => {
  const project = { id: 'proj-c7b', name: 'C7b Integration Project' };
  const docs = [
    makeDoc('c1', 'Пост 1', '#3366ff', Date.parse('2026-12-08T10:00:00Z')),
    makeDoc('s1', 'Карусель 2', '#22aa66', Date.parse('2026-12-09T10:00:00Z'), [
      { id: 'sl1', label: 'Слайд 1', width: 1080, height: 1350 },
      { id: 'sl2', label: 'Слайд 2', width: 1080, height: 1080 },
    ]),
  ];

  const factory = new IDBFactory();
  const db = await new Promise((resolve, reject) => {
    const req = factory.open('kartochnaya_local_v1', 3);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('docs', { keyPath: 'id' });
      req.result.createObjectStore('projects', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const tx = req.result.transaction(['projects', 'docs'], 'readwrite');
      tx.objectStore('projects').put(project);
      for (const d of docs) tx.objectStore('docs').put(d);
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });

  const source = createLocalBatchSource({ getProjects: () => [project], getContext: () => ({ db }), getFonts: () => [] });
  const selected = await source.listDocuments('proj-c7b');
  const prep = await prepareBatchDocuments({ source, project, selectedDocs: selected, createExport, timeZone: 'Europe/Moscow' });
  const { parts } = assembleBatchParts({
    project,
    preparedReadyItems: prep.readyItems,
    groupingMode: 'week',
    timeZone: 'Europe/Moscow',
    jobIdPrefix: 'c7b-mock-job',
  });
  const part = parts[0];
  const inspected = inspectBatchArchive(part.bytes);
  await validateBatchPackages(inspected);

  const storageMap = new Map();
  const storage = { getItem: k => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, v) };
  let history = recordBuiltJob(loadBatchHistory(storage), {
    jobId: part.jobId,
    projectId: project.id,
    projectName: project.name,
    createdAt: part.manifest.createdAt,
    groupingMode: 'week',
    partIndex: 1,
    partCount: 1,
    fileName: part.fileName,
    documents: part.sourceDocs.map((d, idx) => ({
      docIndex: idx,
      documentId: d.documentId,
      title: d.title,
      kind: d.kind,
      isSeries: d.isSeries,
      slideCount: d.slideCount,
      revisionId: d.revisionId,
      contentFingerprint: d.contentFingerprint,
      updatedAt: d.updatedAt,
      partIndex: 1,
    })),
  });
  history = saveBatchHistory(markJobDownloaded(history, part.jobId), storage);

  // Import into C7a mockHost
  const host = mockHost();
  const preview1 = await inspectBatchState(host.api, {
    kind: 'batch-inspect',
    project: inspected.manifest.project,
    policy: 'keep-new-revision',
    documents: inspected.manifest.documents.map(d => ({
      documentId: d.documentId,
      revisionId: d.revisionId,
      contentFingerprint: d.contentFingerprint,
    })),
  });
  assert.equal(preview1.counts.newCount, 2);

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
    assert.equal(res.status, 'imported');
    docReports.push({
      docIndex: i,
      documentId: doc.documentId,
      title: doc.title,
      revisionId: doc.revisionId,
      outcome: res.status,
      frameCount: res.frameCount,
      diagnostics: res.diagnostics,
    });
  }

  // Feed C7a JSON report back into C7b report validator
  const reportJson = JSON.stringify({
    jobId: inspected.manifest.jobId,
    projectId: inspected.manifest.project.id,
    status: 'completed',
    documents: docReports,
  });
  const validatedReport = parseAndValidateFigmaReport(reportJson, history);
  const applied = applyFigmaBatchReport(history, validatedReport);
  history = saveBatchHistory(applied.history, storage);
  assert.equal(applied.summary.imported, 2);
  assert.equal(getDocumentArchiveState(history, 'proj-c7b', 's1', { updatedAt: selected[1].updatedAt }).state, 'confirmed-current');

  // Re-export unchanged later -> C7a classifies both as exact-duplicate (0 new imports)
  await new Promise(r => setTimeout(r, 15));
  const prep2 = await prepareBatchDocuments({ source, project, selectedDocs: selected, createExport, timeZone: 'Europe/Moscow' });
  const rebuilt = assembleBatchParts({
    project,
    preparedReadyItems: prep2.readyItems,
    groupingMode: 'week',
    timeZone: 'Europe/Moscow',
    jobIdPrefix: 'c7b-mock-job-2',
  });
  const inspected2 = inspectBatchArchive(rebuilt.parts[0].bytes);
  const preview2 = await inspectBatchState(host.api, {
    kind: 'batch-inspect',
    project: inspected2.manifest.project,
    policy: 'keep-new-revision',
    documents: inspected2.manifest.documents.map(d => ({
      documentId: d.documentId,
      revisionId: d.revisionId,
      contentFingerprint: d.contentFingerprint,
    })),
  });
  assert.equal(preview2.counts.skippedDuplicateCount, 2);
  assert.equal(preview2.counts.newCount, 0);

  db.close();
});

test('P1 end-to-end: skip-existing zero-import report keeps modified revision unconfirmed, while exact-duplicate confirms', async () => {
  const project = { id: 'proj-p1', name: 'P1 Skip Policy Project' };
  const initialCreated = Date.parse('2026-12-08T10:00:00Z');
  const docV1 = makeDoc('doc-p1', 'Карточка P1', '#2244cc', initialCreated, null, 'proj-p1');

  const factory = new IDBFactory();
  const db = await new Promise((resolve, reject) => {
    const req = factory.open('kartochnaya_local_v1', 3);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('docs', { keyPath: 'id' });
      req.result.createObjectStore('projects', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const tx = req.result.transaction(['projects', 'docs'], 'readwrite');
      tx.objectStore('projects').put(project);
      tx.objectStore('docs').put(docV1);
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });

  const source = createLocalBatchSource({ getProjects: () => [project], getContext: () => ({ db }), getFonts: () => [] });
  const storageMap = new Map();
  const storage = { getItem: k => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, v) };
  const host = mockHost();

  // 1. Export & import rev-1 into Figma
  const selectedV1 = await source.listDocuments('proj-p1');
  const prepV1 = await prepareBatchDocuments({ source, project, selectedDocs: selectedV1, createExport, timeZone: 'Europe/Moscow' });
  const packV1 = assembleBatchParts({ project, preparedReadyItems: prepV1.readyItems, groupingMode: 'week', jobIdPrefix: 'p1-job-v1' }).parts[0];
  const inspectedV1 = inspectBatchArchive(packV1.bytes);

  let history = saveBatchHistory(recordBuiltJob(loadBatchHistory(storage), {
    jobId: packV1.jobId,
    projectId: project.id,
    projectName: project.name,
    createdAt: packV1.manifest.createdAt,
    groupingMode: 'week',
    partIndex: 1,
    partCount: 1,
    fileName: packV1.fileName,
    documents: packV1.sourceDocs.map((d, idx) => ({
      docIndex: idx,
      documentId: d.documentId,
      title: d.title,
      kind: d.kind,
      isSeries: d.isSeries,
      slideCount: d.slideCount,
      revisionId: d.revisionId,
      contentFingerprint: d.contentFingerprint,
      updatedAt: d.updatedAt,
      partIndex: 1,
    })),
  }), storage);

  const session1 = await createBatchSession(host.api, {
    kind: 'batch-begin',
    jobId: inspectedV1.manifest.jobId,
    project: inspectedV1.manifest.project,
    grouping: 'week',
    policy: 'keep-new-revision',
    bindProject: true,
    stopOnError: false,
    totalDocuments: 1,
  });
  const docM1 = inspectedV1.manifest.documents[0];
  const bucket1 = resolveCalendarBucket(docM1, 'week', inspectedV1.manifest.grouping.utcOffsetMinutes);
  const pkg1 = inspectedV1.packages.get(docM1.packagePath);
  const apply1 = await applyBatchDocument(host.api, session1, {
    kind: 'batch-doc-start',
    docIndex: 0,
    documentId: docM1.documentId,
    title: docM1.title,
    docKind: docM1.kind,
    isSeries: docM1.isSeries,
    revisionId: docM1.revisionId,
    contentFingerprint: docM1.contentFingerprint,
    bucketKey: bucket1.bucketKey,
    bucketLabel: bucket1.bucketLabel,
    parentKey: bucket1.parentKey ?? undefined,
    parentLabel: bucket1.parentLabel ?? undefined,
    slideCount: docM1.slideCount,
    size: pkg1.length,
    sha: docM1.packageSha256,
    acceptWarnings: true,
  }, pkg1, { aborted: false }, () => {});
  assert.equal(apply1.status, 'imported');

  const repV1 = parseAndValidateFigmaReport(JSON.stringify({
    jobId: packV1.jobId,
    projectId: project.id,
    status: 'completed',
    documents: [{ docIndex: 0, documentId: docM1.documentId, revisionId: docM1.revisionId, outcome: 'imported' }],
  }), history);
  history = saveBatchHistory(applyFigmaBatchReport(history, repV1).history, storage);

  // 2. Separately check completely skipped exact-duplicate batch (rev-1 re-exported unchanged)
  const prepDup = await prepareBatchDocuments({ source, project, selectedDocs: selectedV1, createExport, timeZone: 'Europe/Moscow' });
  const packDup = assembleBatchParts({ project, preparedReadyItems: prepDup.readyItems, groupingMode: 'week', jobIdPrefix: 'p1-job-dup' }).parts[0];
  const inspectedDup = inspectBatchArchive(packDup.bytes);
  history = saveBatchHistory(recordBuiltJob(history, {
    jobId: packDup.jobId,
    projectId: project.id,
    projectName: project.name,
    createdAt: packDup.manifest.createdAt,
    groupingMode: 'week',
    partIndex: 1,
    partCount: 1,
    fileName: packDup.fileName,
    documents: packDup.sourceDocs.map((d, idx) => ({
      docIndex: idx,
      documentId: d.documentId,
      title: d.title,
      kind: d.kind,
      isSeries: d.isSeries,
      slideCount: d.slideCount,
      revisionId: d.revisionId,
      contentFingerprint: d.contentFingerprint,
      updatedAt: d.updatedAt,
      partIndex: 1,
    })),
  }), storage);

  const nodesBeforeDup = host.stats.creates;
  const previewDup = await inspectBatchState(host.api, {
    kind: 'batch-inspect',
    project: inspectedDup.manifest.project,
    policy: 'skip-existing',
    documents: inspectedDup.manifest.documents.map(d => ({
      documentId: d.documentId,
      revisionId: d.revisionId,
      contentFingerprint: d.contentFingerprint,
    })),
  });
  assert.equal(previewDup.counts.skippedDuplicateCount, 1);
  assert.equal(previewDup.counts.skippedExistingCount, 0);
  assert.equal(previewDup.items[0].reason, 'exact-duplicate');
  assert.equal(host.stats.creates, nodesBeforeDup);

  const repDup = parseAndValidateFigmaReport(JSON.stringify({
    jobId: packDup.jobId,
    projectId: project.id,
    status: 'completed',
    counts: { imported: 0, skipped: 1, skippedDuplicate: 1, skippedExisting: 0, failed: 0, framesCreated: 0 },
    documents: [{ docIndex: 0, documentId: docM1.documentId, revisionId: packDup.manifest.documents[0].revisionId, outcome: 'skipped', reason: 'exact-duplicate' }],
  }), history);
  const appliedDup = applyFigmaBatchReport(history, repDup);
  history = saveBatchHistory(appliedDup.history, storage);
  assert.equal(appliedDup.summary.skipped, 1);
  assert.equal(appliedDup.retryDocumentIds.length, 0);
  assert.equal(getDocumentArchiveState(history, 'proj-p1', 'doc-p1', { updatedAt: selectedV1[0].updatedAt }).state, 'confirmed-current');

  // 3. Modify document in DB -> export rev-2
  const docV2 = {
    ...makeDoc('doc-p1', 'Карточка P1', '#ee3344', initialCreated, null, 'proj-p1'),
    updatedAt: Date.parse('2026-12-12T15:00:00Z'),
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction('docs', 'readwrite');
    tx.objectStore('docs').put(docV2);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  const selectedV2 = await source.listDocuments('proj-p1');
  const prepV2 = await prepareBatchDocuments({ source, project, selectedDocs: selectedV2, createExport, timeZone: 'Europe/Moscow' });
  const packV2 = assembleBatchParts({ project, preparedReadyItems: prepV2.readyItems, groupingMode: 'week', jobIdPrefix: 'p1-job-v2' }).parts[0];
  const inspectedV2 = inspectBatchArchive(packV2.bytes);
  assert.notEqual(inspectedV2.manifest.documents[0].revisionId, docM1.revisionId);

  history = saveBatchHistory(recordBuiltJob(history, {
    jobId: packV2.jobId,
    projectId: project.id,
    projectName: project.name,
    createdAt: packV2.manifest.createdAt,
    groupingMode: 'week',
    partIndex: 1,
    partCount: 1,
    fileName: packV2.fileName,
    documents: packV2.sourceDocs.map((d, idx) => ({
      docIndex: idx,
      documentId: d.documentId,
      title: d.title,
      kind: d.kind,
      isSeries: d.isSeries,
      slideCount: d.slideCount,
      revisionId: d.revisionId,
      contentFingerprint: d.contentFingerprint,
      updatedAt: d.updatedAt,
      partIndex: 1,
    })),
  }), storage);

  // 4. Inspect rev-2 in C7a with skip-existing -> 0 to import, 1 skippedExisting, 0 nodes created
  const nodesBeforeSkip = host.stats.creates;
  const previewV2 = await inspectBatchState(host.api, {
    kind: 'batch-inspect',
    project: inspectedV2.manifest.project,
    policy: 'skip-existing',
    documents: inspectedV2.manifest.documents.map(d => ({
      documentId: d.documentId,
      revisionId: d.revisionId,
      contentFingerprint: d.contentFingerprint,
    })),
  });
  assert.equal(previewV2.counts.newCount + previewV2.counts.newRevisionCount + previewV2.counts.retryCount, 0);
  assert.equal(previewV2.counts.skippedDuplicateCount, 0);
  assert.equal(previewV2.counts.skippedExistingCount, 1);
  assert.equal(previewV2.items[0].reason, 'existing-document-skipped');
  assert.equal(host.stats.creates, nodesBeforeSkip);

  // 5-6. Zero-import report uploaded to KARTOCHNAYA
  const repV2 = parseAndValidateFigmaReport(JSON.stringify({
    jobId: packV2.jobId,
    projectId: project.id,
    status: 'completed',
    counts: { imported: 0, skipped: 1, skippedDuplicate: 0, skippedExisting: 1, failed: 0, framesCreated: 0 },
    documents: [{
      docIndex: 0,
      documentId: 'doc-p1',
      revisionId: inspectedV2.manifest.documents[0].revisionId,
      outcome: 'skipped',
      reason: 'existing-document-skipped',
    }],
  }), history);
  const appliedV2 = applyFigmaBatchReport(history, repV2);
  history = saveBatchHistory(appliedV2.history, storage);

  // 7. Modified document MUST remain unconfirmed and available in 'new-and-changed'
  assert.equal(appliedV2.summary.imported, 0);
  assert.equal(appliedV2.summary.skipped, 0);
  assert.equal(appliedV2.summary.skippedExisting, 1);
  assert.deepEqual(appliedV2.retryDocumentIds, ['doc-p1']);
  assert.equal(
    getDocumentArchiveState(history, 'proj-p1', 'doc-p1', { updatedAt: selectedV2[0].updatedAt }).state,
    'changed-since-confirmed',
  );
  const filteredAfterSkip = filterBatchDocuments(selectedV2, { mode: FILTER_MODES.NEW_AND_CHANGED }, history);
  assert.deepEqual(filteredAfterSkip.items.map(d => d.documentId), ['doc-p1']);

  db.close();
});
