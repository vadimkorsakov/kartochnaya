import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { encodeKartochnayaSnapshotWithImages } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeExchange } from '../src/exchange/index.mjs';
import {
  BATCH_LIMITS,
  BatchError,
  inspectBatchArchive,
  validateBatchPackages,
} from '../src/editor/figma-batch-container.mjs';
import {
  computeCalendarKeys,
  computePeriodRange,
  isoWeekFromCivil,
  resolveCalendarBucket,
  resolveCivilDateInTimeZone,
} from '../src/editor/figma-batch-calendar.mjs';
import {
  BatchSourceError,
  createLocalBatchSource,
} from '../src/editor/figma-batch-source.mjs';
import {
  BATCH_DOC_STATUS,
  BATCH_HISTORY_MAX_JOBS,
  createEmptyBatchHistory,
  getDocumentArchiveState,
  getUnconfirmedDocumentIds,
  loadBatchHistory,
  markJobDownloaded,
  recordBuiltJob,
  saveBatchHistory,
} from '../src/editor/figma-batch-history.mjs';
import {
  applyFigmaBatchReport,
  BatchReportError,
  parseAndValidateFigmaReport,
} from '../src/editor/figma-batch-report.mjs';
import {
  FILTER_MODES,
  PERIOD_PRESETS,
  filterBatchDocuments,
  summarizeSelection,
} from '../src/editor/figma-batch-filter.mjs';
import {
  DOC_PREP_STATUS,
  assembleBatchParts,
  deriveRevisionId,
  planBatchParts,
  prepareBatchDocuments,
  releaseAssembledParts,
  sanitizeArchiveFileName,
} from '../src/editor/figma-batch-exporter.mjs';

function makeDoc({
  id,
  projectId = 'proj-1',
  title = 'Карточка',
  type = 'card',
  createdAt = Date.parse('2026-12-10T10:00:00.000Z'),
  updatedAt = Date.parse('2026-12-11T10:00:00.000Z'),
  width = 1080,
  height = 1350,
  color = '#4466ff',
  slides = null,
} = {}) {
  const base = {
    id,
    projectId,
    title,
    type,
    width,
    height,
    background: '#ffffff',
    backgroundAlpha: 100,
    palette: [],
    rulers: [],
    elements: [
      {
        id: `${id}-rect`,
        type: 'rect',
        name: 'Фон',
        x: 40,
        y: 40,
        w: Math.max(20, width - 80),
        h: Math.max(20, height - 80),
        fill: color,
        opacity: 100,
      },
    ],
    groups: [],
    createdAt,
    updatedAt,
  };
  if (slides) {
    base.activeSlideIndex = 0;
    base.slides = slides.map((s, idx) => (idx === 0
      ? { id: s.id, label: s.label || `Слайд ${idx + 1}` }
      : {
          id: s.id,
          label: s.label || `Слайд ${idx + 1}`,
          width: s.width ?? width,
          height: s.height ?? height,
          background: '#ffffff',
          backgroundAlpha: 100,
          elements: [
            {
              id: `${s.id}-rect`,
              type: 'rect',
              name: `Фигура ${idx + 1}`,
              x: 20,
              y: 20,
              w: 200,
              h: 200,
              fill: s.color || color,
              opacity: 100,
            },
          ],
          groups: [],
        }));
  }
  return base;
}

function openFakeDb(version, setup, seedProjects = [], seedDocs = []) {
  const factory = new IDBFactory();
  return new Promise((resolve, reject) => {
    const req = factory.open('kartochnaya_local_v1', version);
    req.onupgradeneeded = () => setup(req.result);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const stores = ['projects', 'docs'];
      const tx = db.transaction(stores, 'readwrite');
      for (const p of seedProjects) tx.objectStore('projects').put(p);
      for (const d of seedDocs) tx.objectStore('docs').put(d);
      tx.oncomplete = () => resolve({ db, factory });
      tx.onerror = () => reject(tx.error);
    };
  });
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => map.set(key, String(val)),
    removeItem: key => map.delete(key),
  };
}

async function testCreateExport(signal, allSlides, source) {
  if (signal?.aborted) {
    const err = new Error('Cancelled');
    err.diagnostic = { severity: 'info', code: 'operation.cancelled', path: '' };
    throw err;
  }
  const res = await encodeKartochnayaSnapshotWithImages(
    { format: 'kartochnaya-v1', document: source, fonts: [] },
    { allSlides, createdAt: new Date().toISOString(), signal },
  );
  return { ...res, name: `${source.title || 'doc'}.kartofx` };
}

test('local read-only source supports both IndexedDB v3 and v4 without opening DB or mutating source records', async () => {
  const projects = [
    { id: 'p1', name: 'Первый проект', createdAt: 1700000000000, updatedAt: 1700000000000 },
    { id: 'p2', name: 'Второй проект', createdAt: 1700000000000, updatedAt: 1700000000000 },
  ];
  const docs = [
    makeDoc({ id: 'd1', projectId: 'p1', title: 'Карточка 1' }),
    makeDoc({
      id: 'd2',
      projectId: 'p1',
      title: 'Серия 1',
      slides: [{ id: 's1' }, { id: 's2', width: 1080, height: 1080 }],
    }),
    makeDoc({ id: 'd3', projectId: 'p2', title: 'Чужая карточка' }),
  ];

  // v3 schema
  const v3 = await openFakeDb(3, db => {
    db.createObjectStore('docs', { keyPath: 'id' });
    db.createObjectStore('fonts', { keyPath: 'id' });
    db.createObjectStore('projects', { keyPath: 'id' });
    db.createObjectStore('settings', { keyPath: 'key' });
  }, projects, docs);

  // v4 schema with extra cloud stores and extra fields on docs/projects
  const v4Docs = docs.map(d => ({ ...d, cloudSyncState: 'synced', driveFileId: 'drv-1' }));
  const v4 = await openFakeDb(4, db => {
    db.createObjectStore('docs', { keyPath: 'id' });
    db.createObjectStore('fonts', { keyPath: 'id' });
    db.createObjectStore('projects', { keyPath: 'id' });
    db.createObjectStore('settings', { keyPath: 'key' });
    db.createObjectStore('cloud_sync', { keyPath: 'id' });
  }, projects.map(p => ({ ...p, cloudRootId: 'folder-1' })), v4Docs);

  for (const { db } of [v3, v4]) {
    const src = createLocalBatchSource({
      getProjects: () => projects,
      getContext: () => ({ db }),
      getFonts: () => [],
    });

    const listedProjects = await src.listProjects();
    assert.deepEqual(listedProjects.map(p => p.id), ['p1', 'p2']);

    const p1Docs = await src.listDocuments('p1');
    assert.deepEqual(p1Docs.map(d => d.documentId).sort(), ['d1', 'd2']);
    assert.equal(p1Docs.find(d => d.documentId === 'd2').slideCount, 2);
    assert.equal(p1Docs.find(d => d.documentId === 'd2').isSeries, true);

    const { snapshot, meta } = await src.getDocumentSnapshot('p1', 'd1');
    assert.equal(meta.documentId, 'd1');
    snapshot.title = 'MUTATED IN CALLER';

    // Saved snapshot in DB must remain untouched
    const reread = await src.getDocumentSnapshot('p1', 'd1');
    assert.equal(reread.snapshot.title, 'Карточка 1');

    // Cross-project lookup must fail with source.project-mismatch
    await assert.rejects(
      () => src.getDocumentSnapshot('p1', 'd3'),
      err => err instanceof BatchSourceError && err.code === 'source.project-mismatch',
    );
    db.close();
  }
});

test('selection, card/template filter, search, period presets, createdAt vs updatedAt, and undated docs', () => {
  const docs = [
    { documentId: 'c1', projectId: 'p1', title: 'Акция сегодня', kind: 'card', isSeries: false, slideCount: 1, createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T11:00:00.000Z' },
    { documentId: 'c2', projectId: 'p1', title: 'Старая карточка, обновлена сегодня', kind: 'card', isSeries: true, slideCount: 3, createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-12-13T09:00:00.000Z' },
    { documentId: 'c3', projectId: 'p1', title: 'Прошлая неделя', kind: 'card', isSeries: false, slideCount: 1, createdAt: '2026-12-03T12:00:00.000Z', updatedAt: '2026-12-03T12:00:00.000Z' },
    { documentId: 't1', projectId: 'p1', title: 'Базовый шаблон', kind: 'template', isSeries: false, slideCount: 1, createdAt: '2026-12-12T10:00:00.000Z', updatedAt: '2026-12-12T10:00:00.000Z' },
    { documentId: 'u1', projectId: 'p1', title: 'Без даты карточка', kind: 'card', isSeries: false, slideCount: 1, createdAt: null, updatedAt: null },
  ];

  const now = Date.parse('2026-12-13T15:00:00Z');
  const tz = 'Europe/Moscow';

  // Default: cards ON, templates OFF
  const manualCardsOnly = filterBatchDocuments(docs, { mode: FILTER_MODES.MANUAL }, null, { now, timeZone: tz });
  assert.equal(manualCardsOnly.items.some(d => d.documentId === 't1'), false);
  assert.equal(manualCardsOnly.items.some(d => d.documentId === 'u1'), true);

  // Templates enabled + search
  const searchTemplates = filterBatchDocuments(docs, {
    mode: FILTER_MODES.MANUAL,
    includeCards: true,
    includeTemplates: true,
    search: 'шаблон',
  }, null, { now, timeZone: tz });
  assert.deepEqual(searchTemplates.items.map(d => d.documentId), ['t1']);

  // Period presets: today by createdAt vs updatedAt
  const todayCreated = filterBatchDocuments(docs, {
    mode: FILTER_MODES.PERIOD,
    dateField: 'createdAt',
    preset: PERIOD_PRESETS.TODAY,
    includeUndated: false,
  }, null, { now, timeZone: tz });
  assert.deepEqual(todayCreated.items.map(d => d.documentId), ['c1']);

  const todayUpdated = filterBatchDocuments(docs, {
    mode: FILTER_MODES.PERIOD,
    dateField: 'updatedAt',
    preset: PERIOD_PRESETS.TODAY,
    includeUndated: false,
  }, null, { now, timeZone: tz });
  assert.deepEqual(todayUpdated.items.map(d => d.documentId).sort(), ['c1', 'c2']);

  // Previous ISO week (2026-12-13 is Sunday of 2026-W50 -> prev week is 2026-11-30..2026-12-06)
  assert.deepEqual(computePeriodRange(PERIOD_PRESETS.PREVIOUS_WEEK, now, tz), {
    fromDate: '2026-11-30',
    toDate: '2026-12-06',
  });
  const prevWeek = filterBatchDocuments(docs, {
    mode: FILTER_MODES.PERIOD,
    preset: PERIOD_PRESETS.PREVIOUS_WEEK,
  }, null, { now, timeZone: tz });
  assert.deepEqual(prevWeek.items.map(d => d.documentId), ['c3']);

  // Current week, last 7 days, current month, custom range with undated included
  assert.deepEqual(computePeriodRange(PERIOD_PRESETS.CURRENT_WEEK, now, tz), {
    fromDate: '2026-12-07',
    toDate: '2026-12-13',
  });
  assert.deepEqual(computePeriodRange(PERIOD_PRESETS.LAST_7_DAYS, now, tz), {
    fromDate: '2026-12-07',
    toDate: '2026-12-13',
  });
  assert.deepEqual(computePeriodRange(PERIOD_PRESETS.CURRENT_MONTH, now, tz), {
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
  });
  const customWithUndated = filterBatchDocuments(docs, {
    mode: FILTER_MODES.PERIOD,
    preset: PERIOD_PRESETS.CUSTOM,
    fromDate: '2026-12-10',
    toDate: '2026-12-13',
    includeUndated: true,
    includeTemplates: true,
  }, null, { now, timeZone: tz });
  assert.deepEqual(customWithUndated.items.map(d => d.documentId).sort(), ['c1', 't1', 'u1']);

  // Selection summary
  const summary = summarizeSelection(docs, ['c1', 'c2']);
  assert.deepEqual(summary, {
    documentCount: 2,
    slideCount: 4,
    seriesCount: 1,
    cardCount: 2,
    templateCount: 0,
    undatedCount: 0,
  });
});

test('ISO year-boundary weeks and historical DST timezone dates are resolved per instant', () => {
  // 2025-12-29 belongs to ISO week 2026-W01
  assert.equal(isoWeekFromCivil(2025, 12, 29).weekKey, '2026-W01');
  assert.equal(isoWeekFromCivil(2021, 1, 1).weekKey, '2020-W53');

  // America/New_York: 2026-07-15T04:30:00Z is EDT (-04:00) -> 2026-07-15 00:30
  // America/New_York: 2026-01-15T04:30:00Z is EST (-05:00) -> 2026-01-14 23:30
  const summer = resolveCivilDateInTimeZone('2026-07-15T04:30:00.000Z', 'America/New_York');
  const winter = resolveCivilDateInTimeZone('2026-01-15T04:30:00.000Z', 'America/New_York');
  assert.equal(summer?.dateKey, '2026-07-15');
  assert.equal(winter?.dateKey, '2026-01-14');

  const keys = computeCalendarKeys('2025-12-29T23:00:00.000Z', 'Europe/Moscow');
  assert.deepEqual(keys, { date: '2025-12-30', week: '2026-W01', month: '2025-12' });
  const bucket = resolveCalendarBucket({ createdAt: '2025-12-29T23:00:00.000Z', calendar: keys }, 'week');
  assert.equal(bucket.bucketKey, 'week:2026-W01');
  assert.equal(bucket.parentKey, 'year:2026');
});

test('full batch prepare + assemble exports series, template series, detects fingerprints/revisions, and passes C7a validation', async () => {
  const project = { id: 'proj-a', name: 'Рабочий: проект/2026' };
  const docs = [
    makeDoc({ id: 'card-1', projectId: 'proj-a', title: 'Одиночная', type: 'card', createdAt: Date.parse('2026-12-08T10:00:00Z') }),
    makeDoc({
      id: 'series-1',
      projectId: 'proj-a',
      title: 'Серия 3 слайда',
      type: 'card',
      createdAt: Date.parse('2026-12-09T10:00:00Z'),
      slides: [{ id: 's1' }, { id: 's2', width: 1080, height: 1080 }, { id: 's3', width: 1920, height: 1080 }],
    }),
    makeDoc({
      id: 'tpl-series',
      projectId: 'proj-a',
      title: 'Шаблон серия',
      type: 'template',
      createdAt: Date.parse('2026-12-10T10:00:00Z'),
      slides: [{ id: 'ts1' }, { id: 'ts2' }],
    }),
    makeDoc({ id: 'undated-1', projectId: 'proj-a', title: 'Без даты', type: 'card', createdAt: null, updatedAt: null }),
  ];

  const { db } = await openFakeDb(3, dbInst => {
    dbInst.createObjectStore('docs', { keyPath: 'id' });
    dbInst.createObjectStore('projects', { keyPath: 'id' });
  }, [project], docs);

  const source = createLocalBatchSource({
    getProjects: () => [project],
    getContext: () => ({ db }),
    getFonts: () => [],
  });
  const selectedDocs = await source.listDocuments('proj-a');
  const prep1 = await prepareBatchDocuments({
    source,
    project,
    selectedDocs,
    createExport: testCreateExport,
    timeZone: 'Europe/Moscow',
  });
  assert.equal(prep1.cancelled, false);
  assert.equal(prep1.failedItems.length, 0);
  assert.equal(prep1.readyItems.length, 4);

  const built1 = assembleBatchParts({
    project,
    preparedReadyItems: prep1.readyItems,
    groupingMode: 'week',
    timeZone: 'Europe/Moscow',
    jobIdPrefix: 'job-batch-1',
  });
  assert.equal(built1.parts.length, 1);
  assert.equal(built1.parts[0].fileName, 'Рабочий проект 2026 — 2026-12-08 – 2026-12-10.kartobatch');
  assert.equal(sanitizeArchiveFileName('A/B:C*?', '2026-12-10', 2, 3), 'A B C — 2026-12-10 — 02.kartobatch');

  const inspected = inspectBatchArchive(built1.parts[0].bytes);
  await validateBatchPackages(inspected);
  const seriesManifest = inspected.manifest.documents.find(d => d.documentId === 'series-1');
  assert.equal(seriesManifest.slideCount, 3);
  assert.equal(seriesManifest.isSeries, true);
  assert.deepEqual(seriesManifest.slides.map(s => s.slideId), ['s1', 's2', 's3']);
  assert.equal(inspected.manifest.documents.find(d => d.documentId === 'undated-1').createdAt, null);

  // Re-export unchanged document with new timestamp -> identical contentFingerprint & revisionId
  await new Promise(r => setTimeout(r, 15));
  const prep2 = await prepareBatchDocuments({
    source,
    project,
    selectedDocs,
    createExport: testCreateExport,
    timeZone: 'Europe/Moscow',
  });
  for (let i = 0; i < prep1.readyItems.length; i++) {
    assert.equal(prep2.readyItems[i].contentFingerprint, prep1.readyItems[i].contentFingerprint);
    assert.equal(prep2.readyItems[i].revisionId, prep1.readyItems[i].revisionId);
  }

  // Modify card-1 in DB -> contentFingerprint & revisionId must change
  await new Promise((resolve, reject) => {
    const tx = db.transaction('docs', 'readwrite');
    tx.objectStore('docs').put(makeDoc({
      id: 'card-1',
      projectId: 'proj-a',
      title: 'Одиночная',
      type: 'card',
      color: '#ff2200',
      createdAt: Date.parse('2026-12-08T10:00:00Z'),
    }));
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  const updatedSelected = await source.listDocuments('proj-a');
  const prep3 = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: updatedSelected.filter(d => d.documentId === 'card-1'),
    createExport: testCreateExport,
    timeZone: 'Europe/Moscow',
  });
  const oldFp = prep1.readyItems.find(d => d.documentId === 'card-1').contentFingerprint;
  assert.notEqual(prep3.readyItems[0].contentFingerprint, oldFp);
  assert.equal(prep3.readyItems[0].revisionId, deriveRevisionId(prep3.readyItems[0].contentFingerprint));
  assert.notEqual(prep3.readyItems[0].revisionId, deriveRevisionId(oldFp));

  db.close();
});

test('splitting by document count, slide count, byte size without splitting series, and single oversized doc rejection', () => {
  const mkPrepared = (id, slideCount, byteLength) => ({
    documentId: id,
    title: id,
    kind: 'card',
    isSeries: slideCount > 1,
    slideCount,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    revisionId: `rev-${id}`,
    kartofxBytes: new Uint8Array(byteLength),
  });

  // 1) Split by 200 doc limit (BATCH_LIMITS.documents)
  const manyDocs = Array.from({ length: 205 }, (_, i) => mkPrepared(`d-${i}`, 1, 512));
  const docSplit = planBatchParts(manyDocs);
  assert.equal(docSplit.length, 2);
  assert.equal(docSplit[0].docs.length, BATCH_LIMITS.documents);
  assert.equal(docSplit[1].docs.length, 5);

  // 2) Split by 500 slide limit without splitting a series
  const seriesDocs = [
    mkPrepared('s-1', 40, 1024),
    mkPrepared('s-2', 40, 1024),
    mkPrepared('s-3', 40, 1024),
  ];
  const slideSplit = planBatchParts(seriesDocs, { ...BATCH_LIMITS, totalSlides: 90 });
  assert.equal(slideSplit.length, 2);
  assert.deepEqual(slideSplit[0].docs.map(d => d.documentId), ['s-1', 's-2']);
  assert.deepEqual(slideSplit[1].docs.map(d => d.documentId), ['s-3']);

  // 3) Split by byte limit
  const bigDocs = [
    mkPrepared('b-1', 1, 20_000),
    mkPrepared('b-2', 1, 20_000),
    mkPrepared('b-3', 1, 20_000),
  ];
  const sizeSplit = planBatchParts(bigDocs, {
    ...BATCH_LIMITS,
    payloadBytes: 45_000,
    archiveBytes: 48_000,
  });
  assert.equal(sizeSplit.length, 2);
  assert.equal(sizeSplit[0].docs.length, 2);
  assert.equal(sizeSplit[1].docs.length, 1);

  // 4) Single doc exceeding package limit throws
  assert.throws(
    () => planBatchParts([mkPrepared('huge', 1, BATCH_LIMITS.packageBytes + 1)]),
    err => err instanceof BatchError && err.code === 'batch.package-limit',
  );
});

test('partial errors, oversized doc prep, cancellation, and live DB change/delete detection', async () => {
  const project = { id: 'proj-err', name: 'Ошибки' };
  const docs = [
    makeDoc({ id: 'ok-1', projectId: 'proj-err', title: 'Хорошая' }),
    makeDoc({ id: 'bad-1', projectId: 'proj-err', title: 'Сломанная' }),
    makeDoc({ id: 'big-1', projectId: 'proj-err', title: 'Слишком большая' }),
    makeDoc({ id: 'changed-1', projectId: 'proj-err', title: 'Изменилась' }),
    makeDoc({ id: 'deleted-1', projectId: 'proj-err', title: 'Удалена' }),
  ];

  const { db } = await openFakeDb(3, dbInst => {
    dbInst.createObjectStore('docs', { keyPath: 'id' });
    dbInst.createObjectStore('projects', { keyPath: 'id' });
  }, [project], docs);

  const source = createLocalBatchSource({
    getProjects: () => [project],
    getContext: () => ({ db }),
    getFonts: () => [],
  });
  const selected = await source.listDocuments('proj-err');

  // Modify changed-1 and delete deleted-1 between selection and export
  await new Promise((resolve, reject) => {
    const tx = db.transaction('docs', 'readwrite');
    tx.objectStore('docs').put(makeDoc({
      id: 'changed-1',
      projectId: 'proj-err',
      title: 'Изменилась после выбора',
      updatedAt: Date.parse('2026-12-13T18:00:00Z'),
    }));
    tx.objectStore('docs').delete('deleted-1');
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  const prep = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: selected,
    packageBytesLimit: 8000,
    async createExport(signal, allSlides, snapshot) {
      if (snapshot.id === 'bad-1') {
        return { ok: false, diagnostics: [{ severity: 'error', code: 'export.mask', path: '/document/elements/0' }] };
      }
      const res = await testCreateExport(signal, allSlides, snapshot);
      if (snapshot.id === 'big-1') {
        return { ...res, bytes: new Uint8Array(9000) };
      }
      return res;
    },
  });

  assert.equal(prep.cancelled, false);
  assert.equal(prep.readyItems.length, 2);
  assert.equal(prep.failedItems.length, 3);
  assert.equal(prep.failedItems.find(d => d.documentId === 'bad-1').status, DOC_PREP_STATUS.ERROR);
  assert.equal(prep.failedItems.find(d => d.documentId === 'big-1').status, DOC_PREP_STATUS.OVERSIZED);
  assert.equal(prep.failedItems.find(d => d.documentId === 'deleted-1').status, DOC_PREP_STATUS.ERROR);
  const changedReady = prep.readyItems.find(d => d.documentId === 'changed-1');
  assert.equal(changedReady.changedSinceSelection, true);
  assert.equal(changedReady.diagnostics[0].code, 'batch-export.doc-changed-since-selection');

  // AbortSignal cancellation stops further exports
  const ac = new AbortController();
  let exportCalls = 0;
  const cancelledPrep = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: selected.filter(d => d.documentId === 'ok-1' || d.documentId === 'changed-1'),
    signal: ac.signal,
    async createExport(signal, allSlides, snapshot) {
      exportCalls++;
      ac.abort();
      return testCreateExport(signal, allSlides, snapshot);
    },
  });
  assert.equal(cancelledPrep.cancelled, true);
  assert.equal(exportCalls, 1);

  db.close();
});

test('export history journal, download vs confirmed import separation, and strict C7a report validation', () => {
  const storage = makeMemoryStorage();
  let history = loadBatchHistory(storage);
  assert.deepEqual(history, createEmptyBatchHistory());

  history = recordBuiltJob(history, {
    jobId: 'job-101',
    projectId: 'p1',
    projectName: 'Проект 1',
    createdAt: '2026-12-13T12:00:00.000Z',
    groupingMode: 'week',
    partIndex: 1,
    partCount: 1,
    fileName: 'Проект 1 — 2026-12-13.kartobatch',
    documents: [
      {
        docIndex: 0,
        documentId: 'd1',
        title: 'Карточка 1',
        kind: 'card',
        isSeries: false,
        slideCount: 1,
        revisionId: 'rev-aaa',
        contentFingerprint: 'a'.repeat(64),
        updatedAt: '2026-12-13T11:00:00.000Z',
        partIndex: 1,
      },
      {
        docIndex: 1,
        documentId: 'd2',
        title: 'Карточка 2',
        kind: 'card',
        isSeries: false,
        slideCount: 1,
        revisionId: 'rev-bbb',
        contentFingerprint: 'b'.repeat(64),
        updatedAt: '2026-12-13T11:00:00.000Z',
        partIndex: 1,
      },
    ],
  });
  history = saveBatchHistory(history, storage);

  // Built or downloaded MUST NOT count as confirmed imported!
  assert.equal(
    getDocumentArchiveState(history, 'p1', 'd1', { updatedAt: '2026-12-13T11:00:00.000Z' }).state,
    'pending-confirmation',
  );
  history = saveBatchHistory(markJobDownloaded(history, 'job-101'), storage);
  assert.equal(history.jobs[0].documents[0].status, BATCH_DOC_STATUS.DOWNLOADED);
  assert.equal(
    getDocumentArchiveState(history, 'p1', 'd1', { updatedAt: '2026-12-13T11:00:00.000Z' }).state,
    'pending-confirmation',
  );

  // Reject unknown jobId, project mismatch, revision mismatch, duplicate index, corrupt JSON
  assert.throws(
    () => parseAndValidateFigmaReport(JSON.stringify({
      jobId: 'unknown-job',
      projectId: 'p1',
      status: 'completed',
      documents: [{ docIndex: 0, documentId: 'd1', revisionId: 'rev-aaa', outcome: 'imported' }],
    }), history),
    err => err instanceof BatchReportError && err.code === 'report.job-unknown',
  );
  assert.throws(
    () => parseAndValidateFigmaReport(JSON.stringify({
      jobId: 'job-101',
      projectId: 'other-project',
      status: 'completed',
      documents: [{ docIndex: 0, documentId: 'd1', revisionId: 'rev-aaa', outcome: 'imported' }],
    }), history),
    err => err instanceof BatchReportError && err.code === 'report.project-mismatch',
  );
  assert.throws(
    () => parseAndValidateFigmaReport(JSON.stringify({
      jobId: 'job-101',
      projectId: 'p1',
      status: 'completed',
      documents: [{ docIndex: 0, documentId: 'd1', revisionId: 'rev-WRONG', outcome: 'imported' }],
    }), history),
    err => err instanceof BatchReportError && err.code === 'report.revision-mismatch',
  );
  assert.throws(
    () => parseAndValidateFigmaReport('{broken json', history),
    err => err instanceof BatchReportError && err.code === 'report.json',
  );

  // Apply valid partial report: d1 imported, d2 failed
  const validReport = parseAndValidateFigmaReport(JSON.stringify({
    jobId: 'job-101',
    projectId: 'p1',
    status: 'partial',
    documents: [
      { docIndex: 0, documentId: 'd1', revisionId: 'rev-aaa', outcome: 'imported' },
      { docIndex: 1, documentId: 'd2', revisionId: 'rev-bbb', outcome: 'failed', diagnostics: [{ code: 'batch.font-missing' }] },
    ],
  }), history);

  const applied1 = applyFigmaBatchReport(history, validReport, '2026-12-13T12:10:00.000Z');
  history = saveBatchHistory(applied1.history, storage);
  assert.equal(applied1.appliedCount, 2);
  assert.deepEqual(applied1.summary, { imported: 1, skipped: 0, skippedExisting: 0, failed: 1, unknown: 0 });
  assert.deepEqual(applied1.retryDocumentIds, ['d2']);
  assert.equal(
    getDocumentArchiveState(history, 'p1', 'd1', { updatedAt: '2026-12-13T11:00:00.000Z' }).state,
    'confirmed-current',
  );
  assert.equal(
    getDocumentArchiveState(history, 'p1', 'd2', { updatedAt: '2026-12-13T11:00:00.000Z' }).state,
    'failed-last',
  );
  assert.deepEqual(getUnconfirmedDocumentIds(history, 'p1'), ['d2']);

  // Idempotent re-apply
  const applied2 = applyFigmaBatchReport(history, validReport, '2026-12-13T12:15:00.000Z');
  assert.equal(applied2.alreadyApplied, true);
  assert.equal(applied2.appliedCount, 0);

  // When d1 is edited later, new-and-changed picks it up again
  assert.equal(
    getDocumentArchiveState(history, 'p1', 'd1', { updatedAt: '2026-12-13T14:00:00.000Z' }).state,
    'changed-since-confirmed',
  );
});

test('P1 strict skip reason: exact-duplicate confirms, existing-document-skipped and missing reason stay unconfirmed', () => {
  const storage = makeMemoryStorage();
  let history = recordBuiltJob(createEmptyBatchHistory(), {
    jobId: 'job-skip-check',
    projectId: 'p1',
    projectName: 'Проект 1',
    createdAt: '2026-12-13T12:00:00.000Z',
    groupingMode: 'week',
    partIndex: 1,
    partCount: 1,
    fileName: 'p1.kartobatch',
    documents: [
      { docIndex: 0, documentId: 'd-exact', title: 'Точный дубликат', kind: 'card', isSeries: false, slideCount: 1, revisionId: 'rev-1', contentFingerprint: '1'.repeat(64), updatedAt: '2026-12-13T10:00:00.000Z', partIndex: 1 },
      { docIndex: 1, documentId: 'd-existing', title: 'Новая ревизия пропущена', kind: 'card', isSeries: false, slideCount: 1, revisionId: 'rev-2', contentFingerprint: '2'.repeat(64), updatedAt: '2026-12-13T11:00:00.000Z', partIndex: 1 },
      { docIndex: 2, documentId: 'd-noreason', title: 'Без причины пропуска', kind: 'card', isSeries: false, slideCount: 1, revisionId: 'rev-3', contentFingerprint: '3'.repeat(64), updatedAt: '2026-12-13T11:30:00.000Z', partIndex: 1 },
    ],
  });

  const validated = parseAndValidateFigmaReport(JSON.stringify({
    jobId: 'job-skip-check',
    projectId: 'p1',
    status: 'completed',
    documents: [
      { docIndex: 0, documentId: 'd-exact', revisionId: 'rev-1', outcome: 'skipped', reason: 'exact-duplicate' },
      { docIndex: 1, documentId: 'd-existing', revisionId: 'rev-2', outcome: 'skipped', reason: 'existing-document-skipped' },
      { docIndex: 2, documentId: 'd-noreason', revisionId: 'rev-3', outcome: 'skipped' },
    ],
  }), history);

  const applied = applyFigmaBatchReport(history, validated, '2026-12-13T12:05:00.000Z');
  history = saveBatchHistory(applied.history, storage);
  assert.deepEqual(applied.summary, { imported: 0, skipped: 1, skippedExisting: 1, failed: 0, unknown: 1 });
  assert.deepEqual(applied.retryDocumentIds.sort(), ['d-existing', 'd-noreason']);

  assert.equal(getDocumentArchiveState(history, 'p1', 'd-exact', { updatedAt: '2026-12-13T10:00:00.000Z' }).state, 'confirmed-current');
  assert.equal(getDocumentArchiveState(history, 'p1', 'd-existing', { updatedAt: '2026-12-13T11:00:00.000Z' }).state, 'pending-confirmation');
  assert.equal(getDocumentArchiveState(history, 'p1', 'd-noreason', { updatedAt: '2026-12-13T11:30:00.000Z' }).state, 'pending-confirmation');

  const docsForFilter = [
    { documentId: 'd-exact', projectId: 'p1', title: 'Точный дубликат', kind: 'card', isSeries: false, slideCount: 1, createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:00:00.000Z' },
    { documentId: 'd-existing', projectId: 'p1', title: 'Новая ревизия пропущена', kind: 'card', isSeries: false, slideCount: 1, createdAt: '2026-12-13T11:00:00.000Z', updatedAt: '2026-12-13T11:00:00.000Z' },
    { documentId: 'd-noreason', projectId: 'p1', title: 'Без причины пропуска', kind: 'card', isSeries: false, slideCount: 1, createdAt: '2026-12-13T11:30:00.000Z', updatedAt: '2026-12-13T11:30:00.000Z' },
  ];
  const remaining = filterBatchDocuments(docsForFilter, { mode: FILTER_MODES.NEW_AND_CHANGED }, history);
  assert.deepEqual(remaining.items.map(d => d.documentId).sort(), ['d-existing', 'd-noreason']);
});

test('P2 memory budget defers overflow documents and releases buffers on assemble, download/release, and cancel', async () => {
  const project = { id: 'proj-mem', name: 'Память' };
  const docs = [
    makeDoc({ id: 'm1', projectId: 'proj-mem', title: 'Карточка 1' }),
    makeDoc({ id: 'm2', projectId: 'proj-mem', title: 'Карточка 2' }),
    makeDoc({ id: 'm3', projectId: 'proj-mem', title: 'Карточка 3' }),
  ];
  const { db } = await openFakeDb(3, dbInst => {
    dbInst.createObjectStore('docs', { keyPath: 'id' });
    dbInst.createObjectStore('projects', { keyPath: 'id' });
  }, [project], docs);

  const source = createLocalBatchSource({ getProjects: () => [project], getContext: () => ({ db }), getFonts: () => [] });
  const selected = await source.listDocuments('proj-mem');

  // Measure single doc size, set memory budget to hold 1 doc and defer 2 docs
  const probe = await testCreateExport(undefined, true, docs[0]);
  const budget = Math.floor(probe.bytes.byteLength * 1.5);
  const prep = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: selected,
    createExport: testCreateExport,
    memoryBudgetBytes: budget,
  });
  assert.equal(prep.memoryLimitReached, true);
  assert.equal(prep.readyItems.length, 1);
  assert.equal(prep.deferredItems.length, 2);
  assert.equal(prep.deferredItems[0].status, DOC_PREP_STATUS.DEFERRED);

  // Assembling with releaseInputs: true clears kartofxBytes on readyItems and omits them from sourceDocs
  const { parts } = assembleBatchParts({
    project,
    preparedReadyItems: prep.readyItems,
    releaseInputs: true,
    jobIdPrefix: 'mem-job',
  });
  assert.equal(prep.readyItems[0].kartofxBytes, null);
  assert.equal('kartofxBytes' in parts[0].sourceDocs[0], false);
  assert.ok(parts[0].bytes instanceof Uint8Array);

  // Releasing assembled parts clears part.bytes
  releaseAssembledParts(parts);
  assert.equal(parts[0].bytes, null);

  // Cancellation releases already-prepared readyItems
  const ac = new AbortController();
  const cancelled = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: selected,
    signal: ac.signal,
    async createExport(signal, allSlides, snapshot) {
      const res = await testCreateExport(signal, allSlides, snapshot);
      if (snapshot.id === 'm1') ac.abort();
      return res;
    },
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.readyItems.length, 0);
  assert.equal(cancelled.accumulatedBytes, 0);

  db.close();
});

test('history eviction never treats evicted or cleared records as confirmed', () => {
  const storage = makeMemoryStorage();
  let history = createEmptyBatchHistory();
  for (let i = 0; i < BATCH_HISTORY_MAX_JOBS + 5; i++) {
    const jobId = `evict-job-${i}`;
    history = recordBuiltJob(history, {
      jobId,
      projectId: 'p-evict',
      projectName: 'Проект',
      createdAt: `2026-12-13T12:${String(i % 60).padStart(2, '0')}:00.000Z`,
      groupingMode: 'week',
      partIndex: 1,
      partCount: 1,
      fileName: `p-${i}.kartobatch`,
      documents: [{
        docIndex: 0,
        documentId: `doc-${i}`,
        title: `Док ${i}`,
        kind: 'card',
        isSeries: false,
        slideCount: 1,
        revisionId: `rev-${i}`,
        contentFingerprint: String(i).padStart(64, '0'),
        updatedAt: '2026-12-13T10:00:00.000Z',
        partIndex: 1,
      }],
    });
    const rep = parseAndValidateFigmaReport(JSON.stringify({
      jobId,
      projectId: 'p-evict',
      status: 'completed',
      documents: [{ docIndex: 0, documentId: `doc-${i}`, revisionId: `rev-${i}`, outcome: 'imported' }],
    }), history);
    history = saveBatchHistory(applyFigmaBatchReport(history, rep).history, storage);
  }

  assert.equal(history.jobs.length, BATCH_HISTORY_MAX_JOBS);
  // Earliest doc-0 was evicted -> must return 'never', never 'confirmed-current'
  assert.equal(getDocumentArchiveState(history, 'p-evict', 'doc-0', { updatedAt: '2026-12-13T10:00:00.000Z' }).state, 'never');
  // Latest doc is still confirmed
  const lastIdx = BATCH_HISTORY_MAX_JOBS + 4;
  assert.equal(getDocumentArchiveState(history, 'p-evict', `doc-${lastIdx}`, { updatedAt: '2026-12-13T10:00:00.000Z' }).state, 'confirmed-current');
});
