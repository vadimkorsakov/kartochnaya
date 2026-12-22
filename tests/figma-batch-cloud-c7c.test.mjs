import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { packDocumentPackage } from '../src/cloud/package.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { CLOUD_APP, encodeDocRevisionProperties } from '../src/cloud/google-drive/documents.mjs';
import { sha256Hex } from '../src/exchange/sha256.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { inspectBatchArchive, validateBatchPackages } from '../src/editor/figma-batch-container.mjs';
import { resolveCalendarBucket } from '../src/editor/figma-batch-calendar.mjs';
import {
  buildCloudArchiveProjectId,
  buildCloudHistoryStorageKey,
  captureCloudBinding,
  computeCloudScopeDigest,
  createCloudBatchSource,
} from '../src/editor/figma-batch-cloud-source.mjs';
import {
  BATCH_DOC_STATUS,
  BATCH_HISTORY_STORAGE_KEY,
  getDocumentArchiveState,
  getUnconfirmedDocumentIds,
  loadBatchHistory,
  markJobDownloaded,
  recordBuiltJob,
  saveBatchHistory,
} from '../src/editor/figma-batch-history.mjs';
import { FILTER_MODES, filterBatchDocuments } from '../src/editor/figma-batch-filter.mjs';
import { applyFigmaBatchReport, BatchReportError, parseAndValidateFigmaReport } from '../src/editor/figma-batch-report.mjs';
import { assembleBatchParts, DOC_PREP_STATUS, prepareBatchDocuments } from '../src/editor/figma-batch-exporter.mjs';
import { mockDrive } from './cloud-drive-mock.mjs';

globalThis.IDBKeyRange = IDBKeyRange;

const ALL_STORES = [
  'projects', 'docs', 'fonts', 'settings',
  'cloud_projects', 'cloud_catalog', 'cloud_docs', 'cloud_thumbs', 'cloud_fonts',
];

const CLIENT_ID = 'c7c-test-client.apps.googleusercontent.com';
const SECRET_TOKEN = 'ya29.c7c-TOP-SECRET-OAUTH-TOKEN';
const USER_EMAIL = 'private-owner@example.test';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    _map: map,
  };
}

function makeDoc({
  id,
  projectId = 'proj-shared',
  title = 'Карточка',
  type = 'card',
  width = 1080,
  height = 1350,
  color = '#3366ff',
  createdAt = Date.parse('2026-12-10T10:00:00.000Z'),
  updatedAt = Date.parse('2026-12-11T10:00:00.000Z'),
  slides = null,
  elements = null,
} = {}) {
  const doc = {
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
    elements: elements ?? [{
      id: `${id}-rect`,
      type: 'rect',
      name: 'Фон',
      x: 40,
      y: 40,
      w: Math.max(20, width - 80),
      h: Math.max(20, height - 80),
      fill: color,
      opacity: 100,
    }],
    groups: [],
    createdAt,
    updatedAt,
  };
  if (slides) {
    doc.activeSlideIndex = 0;
    doc.slides = slides.map((s, idx) => ({
      id: s.id,
      label: s.label || `Слайд ${idx + 1}`,
      width: s.width ?? width,
      height: s.height ?? height,
      background: '#ffffff',
      backgroundAlpha: 100,
      elements: idx === 0
        ? doc.elements.map(e => ({ ...e }))
        : [{
            id: `${s.id}-rect`,
            type: 'rect',
            name: `Слайд ${idx + 1}`,
            x: 20,
            y: 20,
            w: 200,
            h: 200,
            fill: s.color || color,
            opacity: 100,
          }],
      groups: [],
    }));
  }
  return doc;
}

async function seedCloudRevision(drive, {
  projectId = 'proj-shared',
  projectName = 'Облачный проект',
  doc,
  revisionId = 'rev-1',
  parentRevisionId = null,
  fonts = [],
  shapeCatalog = [],
  fileId = `file-${projectId}-${doc.id}-${revisionId}`,
  epoch = '',
}) {
  const packed = await packDocumentPackage({
    doc,
    project: { id: projectId, name: projectName },
    fonts,
    shapeCatalog,
    revisionId,
    parentRevisionId,
  });
  const appProperties = encodeDocRevisionProperties({
    projectId,
    docId: doc.id,
    docType: doc.type,
    revId: revisionId,
    parentRev: parentRevisionId,
    docSha: packed.sha256,
    width: doc.width,
    height: doc.height,
    slideCount: doc.slides?.length || 1,
    createdAt: Number(doc.createdAt || 0),
    updatedAt: Number(doc.updatedAt || 0),
    title: doc.title || '',
  });
  if (epoch) appProperties.epoch = epoch;
  const now = new Date().toISOString();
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
    parents: [`dir-${projectId}-${doc.type}`],
    appProperties,
  });
  drive.media.set(fileId, packed.bytes.slice());
  return { packed, fileId, appProperties };
}

function seedDriveProjectFolders(drive, projectId = 'proj-shared', projectName = 'Облачный проект') {
  const mk = (id, name, kind, parent, extra = {}) => {
    const now = new Date().toISOString();
    drive.files.set(id, {
      id,
      name,
      mimeType: 'application/vnd.google-apps.folder',
      createdTime: now,
      modifiedTime: now,
      ownedByMe: true,
      trashed: false,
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
}

function createMockAccountHarness({ clientId = CLIENT_ID, accountId, accountName = 'Студия', drive, online = true }) {
  let currentStatus = online ? 'connected' : 'disconnected';
  let generation = 1;
  const session = {
    view: () => ({
      status: currentStatus,
      accountId,
      clientId,
      email: USER_EMAIL,
      generation,
    }),
    withDriveOperation(action, { signal } = {}) {
      const op = {
        check() {
          signal?.throwIfAborted();
        },
        request(url, opts = {}) {
          signal?.throwIfAborted();
          const headers = { ...(opts.headers || {}), Authorization: `Bearer ${SECRET_TOKEN}` };
          void headers;
          return drive.request(url, opts);
        },
      };
      return action(op);
    },
  };
  const account = { id: accountId, name: accountName, email: USER_EMAIL, session };
  const accountsMap = new Map([[accountId, account]]);
  const manager = {
    get: id => accountsMap.get(id) || null,
    view: () => ({ clientId }),
  };
  return {
    account,
    manager,
    setOnline(nextOnline) {
      currentStatus = nextOnline ? 'connected' : 'disconnected';
    },
    bumpGeneration() {
      generation++;
    },
  };
}

function createSyncHarness({ db, manager, accountId, accountName, online = true, fonts = null }) {
  const controller = new AbortController();
  const library = createCloudLibrary({
    db,
    manager,
    accountId,
    signal: controller.signal,
  });
  const ctx = {
    account: manager.get(accountId),
    clientId: manager.view().clientId,
    accountId,
    library,
    controller,
    projects: new Map(),
    catalog: new Map(),
    states: new Map(),
    titles: new Map(),
    conflicts: new Set(),
    removals: [],
    foreign: new Set(),
    connectionEpoch: 1,
  };
  let isOnline = online;
  const sync = {
    get context() { return ctx; },
    get online() { return isOnline && Boolean(ctx) && ctx.library.connected(); },
    setOnline(v) { isOnline = v; },
    fonts: fonts || {
      listUnifiedFonts: () => [],
      ensureFontLoaded: async () => { throw new Error('Should not be called'); },
    },
    disconnect() {
      controller.abort();
      sync._cleared = true;
    },
  };
  Object.defineProperty(sync, 'context', {
    get: () => (sync._cleared ? null : ctx),
    configurable: true,
  });
  return { sync, ctx, library, controller };
}

async function snapshotAllStores(db) {
  const out = {};
  await runStoreTransaction(db, ALL_STORES, 'readonly', store => {
    for (const name of ALL_STORES) {
      const req = store(name).getAll();
      req.onsuccess = () => { out[name] = req.result; };
    }
  });
  return out;
}

async function testCreateExport(signal, allSlides, source, options = {}) {
  if (signal?.aborted) {
    const err = new Error('Cancelled');
    err.diagnostic = { severity: 'info', code: 'operation.cancelled', path: '' };
    throw err;
  }
  const extraFonts = options?.extraFonts || [];
  const docFonts = extraFonts.map(f => ({
    ...f,
    exchangeStyle: f.exchangeStyle || 'Regular',
  }));
  const res = await encodeKartochnayaSnapshotWithImages(
    { format: 'kartochnaya-v1', document: source, fonts: docFonts },
    {
      allSlides,
      createdAt: new Date().toISOString(),
      signal,
      strictFontFaces: extraFonts.length > 0,
      resolveFontFace: face => {
        const custom = docFonts.find(f => f.family.toLowerCase() === face.family.toLowerCase());
        if (custom) return custom.exchangeStyle;
        if (face.family === 'Arial') return 'Regular';
        return undefined;
      },
    },
  );
  return { ...res, name: `${source.title || 'doc'}.kartofx` };
}

async function freshDb(t) {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());
  return db;
}

test('C7c: listProjects/listDocuments use scoped metadata only, zero media downloads, preserve undated and truncated titles', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-meta', 'Мета Проект');

  const longTitle = 'Очень длинное название облачной карточки '.repeat(6).trim();
  await seedCloudRevision(drive, {
    projectId: 'proj-meta',
    doc: makeDoc({ id: 'card-1', projectId: 'proj-meta', title: longTitle, type: 'card' }),
  });
  await seedCloudRevision(drive, {
    projectId: 'proj-meta',
    doc: makeDoc({
      id: 'tpl-1',
      projectId: 'proj-meta',
      title: 'Шаблон без даты',
      type: 'template',
      createdAt: 0,
      updatedAt: 0,
      slides: [{ id: 's1', label: 'Один' }, { id: 's2', label: 'Два', width: 1080, height: 1920 }],
    }),
  });

  const acc = createMockAccountHarness({ accountId: 'acc-1', accountName: 'Аккаунт 1', drive, online: true });
  const { sync } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-1', accountName: 'Аккаунт 1', online: true });
  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });

  const mediaBefore = drive.calls.filter(c => c.media).length;
  const projects = await source.listProjects({ refresh: true });
  assert.equal(projects.length, 1);
  assert.equal(projects[0].id, 'proj-meta');
  assert.equal(projects[0].createdAt, null, 'must never invent project createdAt');
  assert.equal(projects[0].updatedAt, null, 'must never invent project updatedAt');
  assert.match(projects[0].archiveProjectId, /^cloud:[a-f0-9]{16}:proj-meta$/);

  const docs = await source.listDocuments('proj-meta', { refresh: true });
  const mediaAfter = drive.calls.filter(c => c.media).length;
  assert.equal(mediaAfter - mediaBefore, 0, 'listProjects/listDocuments must perform ZERO media downloads');
  assert.equal(docs.length, 2);

  const cardMeta = docs.find(d => d.documentId === 'card-1');
  assert.equal(cardMeta.kind, 'card');
  assert.equal(cardMeta.metadataIncomplete, true);
  assert.ok(cardMeta.title.endsWith('…'));
  assert.equal(cardMeta.validStructure, true);

  const tplMeta = docs.find(d => d.documentId === 'tpl-1');
  assert.equal(tplMeta.kind, 'template');
  assert.equal(tplMeta.isSeries, true);
  assert.equal(tplMeta.slideCount, 2);
  assert.equal(tplMeta.createdAt, null, 'createdAt=0 must map to null, never 1970-01-01');
  assert.equal(tplMeta.updatedAt, null, 'updatedAt=0 must map to null, never 1970-01-01');
  assert.equal(tplMeta.hasDate, false);
});

test('C7c: sequential reading, lazy per-document fonts, embedded shapes, bounded memory, and clean archive (zero secrets)', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-seq', 'Последовательный проект');

  const fontBytes = await readFile(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url));
  const fontSha = sha256Hex(fontBytes);
  const fontDataUrl = `data:font/ttf;base64,${fontBytes.toString('base64')}`;

  await seedCloudRevision(drive, {
    projectId: 'proj-seq',
    doc: makeDoc({
      id: 'd-font',
      projectId: 'proj-seq',
      title: 'Текст с облачным шрифтом',
      elements: [{
        id: 't1',
        type: 'text',
        name: 'Заголовок',
        text: 'Привет мир',
        x: 40,
        y: 40,
        w: 400,
        h: 80,
        fontFamily: 'CloudBrandFont',
        fontSize: 32,
        fontWeight: '400',
        fontStyle: 'normal',
        textColor: '#111111',
        fillOpacity: 100,
      }],
    }),
  });
  await seedCloudRevision(drive, {
    projectId: 'proj-seq',
    doc: makeDoc({
      id: 'd-vec',
      projectId: 'proj-seq',
      title: 'Фигура со встроенным контуром',
      createdAt: 0,
      updatedAt: 0,
      elements: [{
        id: 'v1',
        type: 'vector',
        name: 'Иконка',
        vectorId: 'custom-star-1',
        x: 50,
        y: 50,
        w: 120,
        h: 120,
        fill: '#ff6600',
        opacity: 100,
      }],
    }),
    shapeCatalog: [{
      name: 'Custom',
      shapes: [{ id: 'custom-star-1', name: 'Star', d: 'M 0 0 L 100 0 L 50 100 Z', vb: '0 0 100 100' }],
    }],
  });
  await seedCloudRevision(drive, {
    projectId: 'proj-seq',
    doc: makeDoc({ id: 'd-plain', projectId: 'proj-seq', title: 'Простая карточка' }),
  });

  const loadedFontIds = [];
  const cloudFonts = {
    listUnifiedFonts: () => [
      { id: 'f-used', family: 'CloudBrandFont', originalFamily: 'CloudBrandFont', weight: 400, style: 'normal', signature: fontSha, status: 'cloud' },
      { id: 'f-unused-1', family: 'UnusedOne', originalFamily: 'UnusedOne', weight: 400, style: 'normal', signature: 'a'.repeat(64), status: 'cloud' },
      { id: 'f-unused-2', family: 'UnusedTwo', originalFamily: 'UnusedTwo', weight: 700, style: 'normal', signature: 'b'.repeat(64), status: 'cloud' },
    ],
    ensureFontLoaded: async fontId => {
      loadedFontIds.push(fontId);
      assert.equal(fontId, 'f-used', 'only referenced font may be downloaded');
      return {
        record: {
          id: 'f-used',
          family: 'CloudBrandFont · ' + fontSha.slice(0, 8),
          weight: 400,
          style: 'normal',
          signature: fontSha,
          data: fontDataUrl,
        },
      };
    },
  };

  const acc = createMockAccountHarness({ accountId: 'acc-raw-secret-id', accountName: 'Студия', drive, online: true });
  const { sync, library } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-raw-secret-id', accountName: 'Студия', online: true, fonts: cloudFonts });

  // Spy on library.source concurrency
  let inFlight = 0;
  let maxInFlight = 0;
  const origSource = library.source;
  library.source = async (...args) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise(r => setTimeout(r, 5));
      return await origSource(...args);
    } finally {
      inFlight--;
    }
  };

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });
  const [project] = await source.listProjects({ refresh: true });
  const docs = await source.listDocuments('proj-seq', { refresh: true });
  assert.equal(docs.length, 3);

  // Run with tiny memory budget to confirm deferral after first document
  const deferredRun = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: docs,
    createExport: testCreateExport,
    timeZone: 'Europe/Moscow',
    memoryBudgetBytes: 1,
  });
  assert.equal(deferredRun.readyItems.length, 1);
  assert.equal(deferredRun.deferredItems.length, 2);
  assert.equal(maxInFlight, 1, 'cloud reads must be strictly sequential');

  // Run full batch without deferral
  loadedFontIds.length = 0;
  const fullRun = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: docs,
    createExport: testCreateExport,
    timeZone: 'Europe/Moscow',
  });
  assert.equal(fullRun.failedItems.length, 0, JSON.stringify(fullRun.failedItems));
  assert.equal(fullRun.readyItems.length, 3);
  assert.deepEqual(loadedFontIds, ['f-used'], 'unused cloud fonts must never be downloaded');
  assert.equal(maxInFlight, 1);

  const { parts } = assembleBatchParts({
    project,
    preparedReadyItems: fullRun.readyItems,
    groupingMode: 'week',
    timeZone: 'Europe/Moscow',
    jobIdPrefix: 'c7c-seq-job',
  });
  assert.equal(parts.length, 1);

  const inspected = inspectBatchArchive(parts[0].bytes);
  await validateBatchPackages(inspected);
  assert.equal(inspected.manifest.documents.length, 3);

  const undatedManifestDoc = inspected.manifest.documents.find(d => d.documentId === 'd-vec');
  assert.equal(undatedManifestDoc.createdAt, null);
  assert.equal(resolveCalendarBucket(undatedManifestDoc, 'week', inspected.manifest.grouping.utcOffsetMinutes).bucketLabel, 'Без даты');

  // Ensure archive, manifest, and history contain ZERO tokens, emails, raw accountId/clientId, or Drive URLs
  const manifestText = JSON.stringify(inspected.manifest);
  const archiveText = new TextDecoder('latin1').decode(parts[0].bytes);
  for (const forbidden of [SECRET_TOKEN, USER_EMAIL, 'acc-raw-secret-id', CLIENT_ID, 'googleapis.com', 'Bearer ']) {
    assert.equal(manifestText.includes(forbidden), false, `manifest leaked ${forbidden}`);
    assert.equal(archiveText.includes(forbidden), false, `archive leaked ${forbidden}`);
  }
});

test('C7c: missing or corrupt cloud font fails closed without silent substitution', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-font-err', 'Проект шрифтов');

  await seedCloudRevision(drive, {
    projectId: 'proj-font-err',
    doc: makeDoc({
      id: 'd-missing-font',
      projectId: 'proj-font-err',
      title: 'Отсутствующий шрифт',
      elements: [{
        id: 't1',
        type: 'text',
        text: 'Hello',
        x: 10, y: 10, w: 200, h: 50,
        fontFamily: 'DefinitelyMissingBrandFont',
        fontSize: 24, fontWeight: '400', fontStyle: 'normal',
        textColor: '#000000', fillOpacity: 100,
      }],
    }),
  });
  await seedCloudRevision(drive, {
    projectId: 'proj-font-err',
    doc: makeDoc({
      id: 'd-bad-sig-font',
      projectId: 'proj-font-err',
      title: 'Битый шрифт',
      elements: [{
        id: 't2',
        type: 'text',
        text: 'Hello',
        x: 10, y: 10, w: 200, h: 50,
        fontFamily: 'CorruptCloudFont',
        fontSize: 24, fontWeight: '400', fontStyle: 'normal',
        textColor: '#000000', fillOpacity: 100,
      }],
    }),
  });

  const cloudFonts = {
    listUnifiedFonts: () => [
      { id: 'f-bad', family: 'CorruptCloudFont', originalFamily: 'CorruptCloudFont', weight: 400, style: 'normal', signature: 'c'.repeat(64), status: 'cloud' },
    ],
    ensureFontLoaded: async () => ({
      record: {
        id: 'f-bad',
        family: 'CorruptCloudFont',
        weight: 400,
        style: 'normal',
        signature: 'd'.repeat(64),
        data: 'data:font/ttf;base64,AAAA',
      },
    }),
  };

  const acc = createMockAccountHarness({ accountId: 'acc-f', drive, online: true });
  const { sync } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-f', online: true, fonts: cloudFonts });
  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });
  const [project] = await source.listProjects({ refresh: true });
  const docs = await source.listDocuments('proj-font-err', { refresh: true });

  const prep = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: docs,
    createExport: testCreateExport,
  });
  assert.equal(prep.readyItems.length, 0);
  assert.equal(prep.failedItems.length, 2);
  assert.equal(prep.failedItems.find(i => i.documentId === 'd-missing-font').diagnostics[0].code, 'source.font-missing');
  assert.equal(prep.failedItems.find(i => i.documentId === 'd-bad-sig-font').diagnostics[0].code, 'source.font-load-failed');
});

test('C7c: two mock accounts with identical projectId/documentId isolate history, archiveProjectId, and reject cross-account reports', async t => {
  const storage = makeMemoryStorage();
  const keyLocal = BATCH_HISTORY_STORAGE_KEY;
  const keyA = buildCloudHistoryStorageKey(CLIENT_ID, 'account-A');
  const keyB = buildCloudHistoryStorageKey(CLIENT_ID, 'account-B');
  assert.notEqual(keyA, keyB);
  assert.notEqual(keyA, keyLocal);
  assert.notEqual(keyB, keyLocal);
  assert.equal(keyA.includes('account-A'), false);
  assert.equal(keyB.includes('account-B'), false);

  const archiveProjA = buildCloudArchiveProjectId(CLIENT_ID, 'account-A', 'proj-shared');
  const archiveProjB = buildCloudArchiveProjectId(CLIENT_ID, 'account-B', 'proj-shared');
  assert.notEqual(archiveProjA, archiveProjB);

  const fp = '1'.repeat(64);
  const localHist = saveBatchHistory(recordBuiltJob(loadBatchHistory(storage, keyLocal), {
    jobId: 'local-job-1',
    projectId: 'proj-shared',
    sourceKind: 'local',
    projectName: 'Локальный',
    createdAt: '2026-12-10T10:00:00.000Z',
    documents: [{ docIndex: 0, documentId: 'doc-shared', title: 'Local', kind: 'card', revisionId: 'rev-local', contentFingerprint: fp }],
  }), storage, keyLocal);

  let histA = saveBatchHistory(recordBuiltJob(loadBatchHistory(storage, keyA), {
    jobId: 'cloud-a-job-1',
    projectId: 'proj-shared',
    archiveProjectId: archiveProjA,
    sourceKind: 'cloud',
    projectName: 'Cloud A',
    createdAt: '2026-12-10T10:00:00.000Z',
    documents: [{
      docIndex: 0, documentId: 'doc-shared', title: 'Doc A', kind: 'card',
      revisionId: 'rev-1', contentFingerprint: fp, sourceRevisionId: 'cloud-rev-1', sourceSha256: '2'.repeat(64),
    }],
  }), storage, keyA);
  histA = saveBatchHistory(markJobDownloaded(histA, 'cloud-a-job-1'), storage, keyA);

  const reportA = JSON.stringify({
    schemaVersion: 1,
    jobId: 'cloud-a-job-1',
    projectId: archiveProjA,
    status: 'completed',
    documents: [{ docIndex: 0, documentId: 'doc-shared', revisionId: 'rev-1', outcome: 'imported' }],
  });

  // Account B history must reject Account A report
  const histB = loadBatchHistory(storage, keyB);
  assert.throws(
    () => parseAndValidateFigmaReport(reportA, histB, { expectedSourceKind: 'cloud', expectedProjectPrefix: `cloud:${computeCloudScopeDigest(CLIENT_ID, 'account-B')}:` }),
    err => err instanceof BatchReportError && err.code === 'report.scope-mismatch',
  );
  // Local history must reject Account A cloud report
  assert.throws(
    () => parseAndValidateFigmaReport(reportA, localHist, { expectedSourceKind: 'local' }),
    err => err instanceof BatchReportError && err.code === 'report.job-unknown',
  );
  // Account A accepts its own report and confirms cloud revision state
  const validatedA = parseAndValidateFigmaReport(reportA, histA, { expectedSourceKind: 'cloud', expectedProjectPrefix: `cloud:${computeCloudScopeDigest(CLIENT_ID, 'account-A')}:` });
  const appliedA = applyFigmaBatchReport(histA, validatedA);
  histA = saveBatchHistory(appliedA.history, storage, keyA);

  const stateSame = getDocumentArchiveState(histA, 'proj-shared', 'doc-shared', { sourceRevisionId: 'cloud-rev-1', sourceSha256: '2'.repeat(64) });
  assert.equal(stateSame.state, 'confirmed-current');
  assert.equal(stateSame.matchBasis, 'cloud-revision');

  const stateChanged = getDocumentArchiveState(histA, 'proj-shared', 'doc-shared', { sourceRevisionId: 'cloud-rev-2', sourceSha256: '3'.repeat(64) });
  assert.equal(stateChanged.state, 'changed-since-confirmed');

  // Account B sees doc as 'never'
  const stateB = getDocumentArchiveState(histB, 'proj-shared', 'doc-shared', { sourceRevisionId: 'cloud-rev-1', sourceSha256: '2'.repeat(64) });
  assert.equal(stateB.state, 'never');

  // Filter new-and-changed uses cloud revision confirmation
  const filtered = filterBatchDocuments([
    { projectId: 'proj-shared', documentId: 'doc-shared', kind: 'card', title: 'Doc A', cloudRevisionId: 'cloud-rev-1', sourceSha256: '2'.repeat(64), createdAt: '2026-12-10T10:00:00.000Z', updatedAt: '2026-12-10T10:00:00.000Z' },
  ], { mode: FILTER_MODES.NEW_AND_CHANGED }, histA);
  assert.equal(filtered.items.length, 0);

  // Retry unconfirmed after skipped-existing
  const histRetry = applyFigmaBatchReport(
    recordBuiltJob(loadBatchHistory(storage, keyA), {
      jobId: 'cloud-a-job-2',
      projectId: 'proj-shared',
      archiveProjectId: archiveProjA,
      sourceKind: 'cloud',
      projectName: 'Cloud A',
      documents: [{ docIndex: 0, documentId: 'doc-shared', title: 'Doc A', kind: 'card', revisionId: 'rev-2', contentFingerprint: '4'.repeat(64) }],
    }),
    parseAndValidateFigmaReport({
      schemaVersion: 1,
      jobId: 'cloud-a-job-2',
      projectId: archiveProjA,
      status: 'completed',
      documents: [{ docIndex: 0, documentId: 'doc-shared', revisionId: 'rev-2', outcome: 'skipped', reason: 'existing-document-skipped' }],
    }, recordBuiltJob(loadBatchHistory(storage, keyA), {
      jobId: 'cloud-a-job-2',
      projectId: 'proj-shared',
      archiveProjectId: archiveProjA,
      sourceKind: 'cloud',
      projectName: 'Cloud A',
      documents: [{ docIndex: 0, documentId: 'doc-shared', title: 'Doc A', kind: 'card', revisionId: 'rev-2', contentFingerprint: '4'.repeat(64) }],
    })),
  );
  assert.deepEqual(histRetry.retryDocumentIds, ['doc-shared']);
  assert.deepEqual(getUnconfirmedDocumentIds(histRetry.history, 'proj-shared', 'cloud-a-job-2'), ['doc-shared']);
});

test('C7c: offline cached vs uncached, unsaved local draft never replaces saved cloud revision, and full source immutability', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-off', 'Офлайн проект');

  const cachedDoc = makeDoc({ id: 'd-cached', projectId: 'proj-off', title: 'Сохранённая облачная версия' });
  const uncachedDoc = makeDoc({ id: 'd-uncached', projectId: 'proj-off', title: 'Только в облаке' });
  await seedCloudRevision(drive, { projectId: 'proj-off', doc: cachedDoc, revisionId: 'rev-1' });
  await seedCloudRevision(drive, { projectId: 'proj-off', doc: uncachedDoc, revisionId: 'rev-1' });

  const acc = createMockAccountHarness({ accountId: 'acc-off', drive, online: true });
  const { sync, library } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-off', online: true });
  await library.listProjects();
  await library.listDocuments('proj-off');
  // Cache ONLY d-cached
  await library.source('proj-off', 'd-cached', 'rev-1');

  // Seed an unsaved local draft & dirty state for d-cached (must NEVER be exported!)
  await runStoreTransaction(db, ['cloud_docs'], 'readwrite', access => {
    access('cloud_docs').put({
      clientId: CLIENT_ID,
      accountId: 'acc-off',
      projectId: 'proj-off',
      docId: ['draft'],
      revisionId: 'd-cached',
      value: {
        generation: 1,
        doc: makeDoc({ id: 'd-cached', projectId: 'proj-off', title: 'НЕСОХРАНЁННЫЙ ЧЕРНОВИК' }),
      },
    });
    access('cloud_docs').put({
      clientId: CLIENT_ID,
      accountId: 'acc-off',
      projectId: 'proj-off',
      docId: ['state'],
      revisionId: 'd-cached',
      value: { linked: true, dirty: true, generation: 1, base: { revisionId: 'rev-1' } },
    });
    access('cloud_docs').put({
      clientId: CLIENT_ID,
      accountId: 'acc-off',
      projectId: 'proj-off',
      docId: ['outbox'],
      revisionId: 'd-cached',
      value: { pending: true, marker: 'preserve-me' },
    });
  });
  sync.context.states.set(JSON.stringify(['proj-off', 'd-cached']), { linked: true, dirty: true, generation: 1, base: { revisionId: 'rev-1' } });

  const beforeIdb = await snapshotAllStores(db);
  const beforeDriveCount = drive.files.size;

  // Go offline
  acc.setOnline(false);
  sync.setOnline(false);

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });
  const [project] = await source.listProjects();
  const docs = await source.listDocuments('proj-off');

  const cachedMeta = docs.find(d => d.documentId === 'd-cached');
  const uncachedMeta = docs.find(d => d.documentId === 'd-uncached');
  assert.equal(cachedMeta.isCachedLocally, true);
  assert.equal(cachedMeta.validStructure, true);
  assert.equal(cachedMeta.hasUnsavedLocalDraft, true);
  assert.equal(uncachedMeta.isCachedLocally, false);
  assert.equal(uncachedMeta.offlineUnavailable, true);
  assert.equal(uncachedMeta.validStructure, false);

  // Attempting to read uncached doc offline fails closed
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-off', 'd-uncached', { expectedMeta: uncachedMeta }),
    err => err.code === 'source.network-unavailable',
  );

  // Cached doc exports SAVED cloud revision, NEVER the unsaved draft
  const snap = await source.getDocumentSnapshot('proj-off', 'd-cached', { expectedMeta: cachedMeta });
  assert.equal(snap.snapshot.title, 'Сохранённая облачная версия');
  assert.notEqual(snap.snapshot.title, 'НЕСОХРАНЁННЫЙ ЧЕРНОВИК');
  snap.dispose?.();

  // Verify immutability: draft, state, outbox, projects, docs, Drive files untouched
  const afterIdb = await snapshotAllStores(db);
  assert.deepEqual(afterIdb.projects, beforeIdb.projects);
  assert.deepEqual(afterIdb.docs, beforeIdb.docs);
  assert.deepEqual(afterIdb.fonts, beforeIdb.fonts);
  assert.deepEqual(afterIdb.cloud_docs, beforeIdb.cloud_docs);
  assert.equal(drive.files.size, beforeDriveCount);
});

test('C7c: detects post-selection revision change, deletion, conflict, lost Drive response, cancel, and account-switch race', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-race', 'Гонки');

  const rev1 = await seedCloudRevision(drive, {
    projectId: 'proj-race',
    doc: makeDoc({ id: 'd-upd', projectId: 'proj-race', title: 'Версия 1' }),
    revisionId: 'rev-1',
  });
  const delDoc = await seedCloudRevision(drive, {
    projectId: 'proj-race',
    doc: makeDoc({ id: 'd-del', projectId: 'proj-race', title: 'Удалят' }),
    revisionId: 'rev-1',
  });
  await seedCloudRevision(drive, {
    projectId: 'proj-race',
    doc: makeDoc({ id: 'd-err', projectId: 'proj-race', title: 'Потерянный ответ' }),
    revisionId: 'rev-1',
  });
  await seedCloudRevision(drive, {
    projectId: 'proj-race',
    doc: makeDoc({ id: 'd-conf', projectId: 'proj-race', title: 'Конфликт' }),
    revisionId: 'rev-1',
  });

  const acc = createMockAccountHarness({ accountId: 'acc-r', drive, online: true });
  const { sync } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-r', online: true });
  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });
  const [project] = await source.listProjects({ refresh: true });
  const docs = await source.listDocuments('proj-race', { refresh: true });

  // 1. Revision changed after selection -> source.revision-changed (no silent substitution)
  await seedCloudRevision(drive, {
    projectId: 'proj-race',
    doc: makeDoc({ id: 'd-upd', projectId: 'proj-race', title: 'Версия 2' }),
    revisionId: 'rev-2',
    parentRevisionId: 'rev-1',
  });
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-race', 'd-upd', { expectedMeta: docs.find(d => d.documentId === 'd-upd') }),
    err => err.code === 'source.revision-changed',
  );

  // 2. Deleted after selection -> source.doc-missing
  drive.trashFile(delDoc.fileId);
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-race', 'd-del', { expectedMeta: docs.find(d => d.documentId === 'd-del') }),
    err => err.code === 'source.doc-missing',
  );

  // 3. Conflict (two independent heads) -> source.doc-conflict
  await seedCloudRevision(drive, {
    projectId: 'proj-race',
    doc: makeDoc({ id: 'd-conf', projectId: 'proj-race', title: 'Ветка B' }),
    revisionId: 'rev-b',
    parentRevisionId: null,
  });
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-race', 'd-conf', { expectedMeta: docs.find(d => d.documentId === 'd-conf') }),
    err => err.code === 'source.doc-conflict',
  );

  // 4. Lost Drive response (HTTP 500) -> explicit error
  drive.fault = () => new Response(JSON.stringify({ error: { message: 'Backend Error' } }), { status: 500 });
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-race', 'd-err', { expectedMeta: docs.find(d => d.documentId === 'd-err') }),
    err => err.code === 'source.network-unavailable' || err.code === 'source.read-failed',
  );
  drive.fault = null;

  // 5. Cancel via AbortSignal
  const cancelController = new AbortController();
  cancelController.abort();
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-race', 'd-err', { signal: cancelController.signal, expectedMeta: docs.find(d => d.documentId === 'd-err') }),
    err => err.code === 'operation.cancelled',
  );

  // 6. Account switch race mid-prepare -> abortedBySessionChange, zero readyItems
  const boundSource = createCloudBatchSource({
    getCloudSync: () => sync,
    getLocalFonts: () => [],
    binding: captureCloudBinding(sync),
  });
  let switched = false;
  const racePrep = await prepareBatchDocuments({
    source: boundSource,
    project,
    selectedDocs: [docs.find(d => d.documentId === 'd-err'), docs.find(d => d.documentId === 'd-upd')],
    assertSession: () => boundSource.assertActive({ allowOfflineTransition: false }),
    createExport: async (signal, allSlides, snapshot) => {
      const res = await testCreateExport(signal, allSlides, snapshot);
      if (!switched) {
        switched = true;
        sync.disconnect();
      }
      return res;
    },
  });
  assert.equal(racePrep.abortedBySessionChange, true);
  assert.equal(racePrep.readyItems.length, 0);
  assert.equal(racePrep.cancelled, true);

  // Ensure rev1 wasn't mutated
  assert.ok(drive.files.has(rev1.fileId));
});
