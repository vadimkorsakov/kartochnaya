import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { encodeKartochnayaSnapshotWithImages } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { inspectBatchArchive, validateBatchPackages } from '../src/editor/figma-batch-container.mjs';
import { createLocalBatchSource } from '../src/editor/figma-batch-source.mjs';
import { assembleBatchParts, prepareBatchDocuments } from '../src/editor/figma-batch-exporter.mjs';
import { getDocumentArchiveState, loadBatchHistory, markJobDownloaded, recordBuiltJob, saveBatchHistory } from '../src/editor/figma-batch-history.mjs';
import { applyFigmaBatchReport, parseAndValidateFigmaReport } from '../src/editor/figma-batch-report.mjs';
import { mockHost } from '../integrations/figma/test/host.mjs';
import { applyBatchDocument, createBatchSession, inspectBatchState } from '../integrations/figma/src/batch-controller.ts';
import { resolveCalendarBucket } from '../integrations/figma/src/batch-calendar.ts';

function makeDoc(id, title, color, createdAt, slides = null) {
  const doc = {
    id,
    projectId: 'proj-c7b',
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
