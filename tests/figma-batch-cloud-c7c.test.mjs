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
      { id: 'f-used', family: 'CloudBrandFont', originalFamily: 'CloudBrandFont', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: fontSha, cloud: { fontSha, deleted: false }, status: 'cloud' },
      { id: 'f-unused-1', family: 'UnusedOne', originalFamily: 'UnusedOne', weight: 400, style: 'normal', signature: 'a'.repeat(64), cloud: { fontSha: 'a'.repeat(64), deleted: false }, status: 'cloud' },
      { id: 'f-unused-2', family: 'UnusedTwo', originalFamily: 'UnusedTwo', weight: 700, style: 'normal', signature: 'b'.repeat(64), cloud: { fontSha: 'b'.repeat(64), deleted: false }, status: 'cloud' },
    ],
    readFontForTransientUse: async fontId => {
      loadedFontIds.push(fontId);
      assert.equal(fontId, 'f-used', 'only referenced font may be downloaded');
      return {
        record: {
          id: 'f-used',
          family: 'CloudBrandFont',
          originalFamily: 'CloudBrandFont',
          weight: 400,
          style: 'normal',
          exchangeStyle: 'Book',
          signature: fontSha,
          data: fontDataUrl,
        },
      };
    },
    ensureFontLoaded: async () => {
      throw new Error('batch export must never call resident ensureFontLoaded');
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
      { id: 'f-bad', family: 'CorruptCloudFont', originalFamily: 'CorruptCloudFont', weight: 400, style: 'normal', signature: 'c'.repeat(64), cloud: { fontSha: 'c'.repeat(64), deleted: false }, status: 'cloud' },
    ],
    readFontForTransientUse: async () => ({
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

test('C7c-R1 P1-2: real fontSync transient reads do not leak into ctx.loadedCloudFonts or call host.prepareCloudFont', async t => {
  const { fontSync } = await import('../src/cloud/google-drive/font-sync.mjs');
  const { ensureResourceRoots } = await import('../src/cloud/google-drive/asset-blobs.mjs');
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-fmem', 'Память шрифтов');

  const fontFiles = [
    { id: 'f-sans', family: 'TransientSans', weight: 400, style: 'normal', file: './fixtures/fonts/DejaVuSans.ttf', mime: 'font/ttf' },
    { id: 'f-serif', family: 'TransientSerif', weight: 400, style: 'normal', file: './fixtures/fonts/DejaVuSerif.ttf', mime: 'font/ttf' },
    { id: 'f-nimbus', family: 'TransientNimbus', weight: 400, style: 'normal', file: './fixtures/fonts/NimbusSans-Regular.otf', mime: 'font/otf' },
  ];

  const acc = createMockAccountHarness({ accountId: 'acc-fmem', drive, online: true });
  const { sync, ctx } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-fmem', online: true });
  const scope = { clientId: CLIENT_ID, accountId: 'acc-fmem' };
  const roots = await ctx.library.titleOperation(op => ensureResourceRoots(op, db, scope));

  ctx.fontMeta = new Map();
  ctx.fontOptOut = new Set();
  ctx.cachedFontShas = new Set();
  ctx.pinnedFontShas = new Set();
  ctx.loadedCloudFonts = new Map([['live-editor-font', { id: 'live-editor-font', family: 'LiveEditorFont', data: 'data:font/ttf;base64,AAAA' }]]);
  ctx.fontSending = new Set();
  ctx.fontFlight = new Map();
  ctx.fontErrors = new Map();

  for (const ff of fontFiles) {
    const bytes = await readFile(new URL(ff.file, import.meta.url));
    const sha = sha256Hex(bytes);
    const blobId = `blob-${ff.id}`;
    drive.files.set(blobId, {
      id: blobId,
      name: `${sha}.${ff.mime === 'font/otf' ? 'otf' : 'ttf'}`,
      mimeType: ff.mime,
      size: String(bytes.byteLength),
      sha256Checksum: sha,
      ownedByMe: true,
      trashed: false,
      parents: [roots.fontsDirId],
      appProperties: { app: CLOUD_APP, kind: 'font-blob', schema: '1', fontSha: sha },
    });
    drive.media.set(blobId, new Uint8Array(bytes));
    ctx.fontMeta.set(ff.id, {
      meta: {
        fontId: ff.id,
        name: ff.family,
        family: ff.family,
        weight: ff.weight,
        style: ff.style,
        exchangeStyle: 'Regular',
        fontSha: sha,
        blobFileId: blobId,
        mime: ff.mime,
        size: bytes.byteLength,
        deleted: false,
      },
      conflict: null,
    });
    await seedCloudRevision(drive, {
      projectId: 'proj-fmem',
      doc: makeDoc({
        id: `d-${ff.id}`,
        projectId: 'proj-fmem',
        title: `Doc ${ff.family}`,
        elements: [{
          id: `t-${ff.id}`,
          type: 'text',
          text: 'Тест',
          x: 20, y: 20, w: 300, h: 80,
          fontFamily: ff.family,
          fontSize: 28,
          fontWeight: String(ff.weight),
          fontStyle: ff.style,
          textColor: '#111111',
          fillOpacity: 100,
        }],
      }),
    });
  }

  let prepareCloudFontCalls = 0;
  let updateCalls = 0;
  const realFonts = fontSync({
    host: {
      db: () => db,
      fonts: () => [],
      canWrite: () => true,
      async prepareCloudFont() { prepareCloudFontCalls++; },
    },
    connected: c => Boolean(c && sync.online),
    update: () => { updateCalls++; },
    current: () => ctx,
    locks: null,
  });
  sync.fonts = realFonts;

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });
  const [project] = await source.listProjects({ refresh: true });
  const docs = await source.listDocuments('proj-fmem', { refresh: true });
  assert.equal(docs.length, 3);

  const prep = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: docs,
    createExport: testCreateExport,
  });
  assert.equal(prep.failedItems.length, 0, JSON.stringify(prep.failedItems));
  assert.equal(prep.readyItems.length, 3);
  assert.equal(prepareCloudFontCalls, 0, 'batch export must not register transient fonts into the editor');
  assert.equal(ctx.loadedCloudFonts.size, 1, 'resident loadedCloudFonts must not grow during batch export');
  assert.equal(ctx.loadedCloudFonts.has('live-editor-font'), true, 'existing live editor font must remain untouched');
  assert.equal(updateCalls, 0, 'transient font reads must not trigger editor UI updates');

  // Verify disk cache was populated and reused without extra Drive media downloads
  const fontMediaBefore = drive.calls.filter(c => c.media && c.id?.startsWith('blob-f-')).length;
  const snap2 = await source.getDocumentSnapshot('proj-fmem', 'd-f-sans', { expectedMeta: docs.find(d => d.documentId === 'd-f-sans') });
  const fontMediaAfter = drive.calls.filter(c => c.media && c.id?.startsWith('blob-f-')).length;
  assert.equal(fontMediaAfter - fontMediaBefore, 0, 'second read must hit verified cloud_fonts disk cache');
  assert.equal(snap2.dependencies.fonts.length, 1);
  assert.ok(snap2.dependencies.fonts[0].data.startsWith('data:'));
  const keptFontRef = snap2.dependencies.fonts[0];
  snap2.dispose();
  assert.equal(keptFontRef.data, '', 'dispose must clear transient base64 font data');
  assert.equal(snap2.dependencies.fonts.length, 0);

  // Verify real .kartobatch archive decodes cleanly
  const { parts } = assembleBatchParts({ project, preparedReadyItems: prep.readyItems, jobIdPrefix: 'c7c-r1-mem' });
  const inspected = inspectBatchArchive(parts[0].bytes);
  await validateBatchPackages(inspected);
  assert.equal(inspected.manifest.documents.length, 3);
});

test('C7c-R1 P1-3: font identity rejects wrong local substitution, missing signatures, and ambiguous cloud SHA', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-fid', 'Идентичность шрифтов');

  const sansBytes = await readFile(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url));
  const serifBytes = await readFile(new URL('./fixtures/fonts/DejaVuSerif.ttf', import.meta.url));
  const sansSha = sha256Hex(sansBytes);
  const serifSha = sha256Hex(serifBytes);
  const sansData = `data:font/ttf;base64,${sansBytes.toString('base64')}`;
  const serifData = `data:font/ttf;base64,${serifBytes.toString('base64')}`;

  for (const id of ['d-collide', 'd-nosig', 'd-localonly', 'd-ambig', 'd-both']) {
    await seedCloudRevision(drive, {
      projectId: 'proj-fid',
      doc: makeDoc({
        id,
        projectId: 'proj-fid',
        title: id,
        elements: [{
          id: `t-${id}`,
          type: 'text',
          text: 'Привет',
          x: 20, y: 20, w: 300, h: 80,
          fontFamily: id === 'd-localonly' ? 'LocalOnlyBrand' : 'BrandFont',
          fontSize: 28, fontWeight: '400', fontStyle: 'normal',
          textColor: '#000000', fillOpacity: 100,
        }],
      }),
    });
  }

  let localFonts = [
    { id: 'local-brand', name: 'BrandFont', family: 'BrandFont', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData },
    { id: 'local-only', name: 'LocalOnlyBrand', family: 'LocalOnlyBrand', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData },
  ];
  let unified = [
    {
      id: 'cloud-brand',
      family: `BrandFont · ${serifSha.slice(0, 8)}`,
      originalFamily: 'BrandFont',
      weight: 400,
      style: 'normal',
      exchangeStyle: 'Regular',
      signature: serifSha,
      cloud: { fontSha: serifSha, deleted: false },
      status: 'cloud',
    },
  ];
  let cloudReadFn = async () => ({
    record: {
      id: 'cloud-brand',
      family: 'BrandFont',
      originalFamily: 'BrandFont',
      weight: 400,
      style: 'normal',
      exchangeStyle: 'Regular',
      signature: serifSha,
      data: serifData,
    },
  });

  const acc = createMockAccountHarness({ accountId: 'acc-fid', drive, online: true });
  const { sync } = createSyncHarness({
    db,
    manager: acc.manager,
    accountId: 'acc-fid',
    online: true,
    fonts: {
      listUnifiedFonts: () => unified,
      readFontForTransientUse: (...args) => cloudReadFn(...args),
      ensureFontLoaded: async () => { throw new Error('must not call resident ensureFontLoaded'); },
    },
  });

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => localFonts });
  await source.listProjects({ refresh: true });
  const docs = await source.listDocuments('proj-fid', { refresh: true });

  // 1. Local BrandFont (sansSha) must NOT silently substitute cloud BrandFont (serifSha)
  const collideSnap = await source.getDocumentSnapshot('proj-fid', 'd-collide', { expectedMeta: docs.find(d => d.documentId === 'd-collide') });
  assert.equal(collideSnap.dependencies.fonts.length, 1, 'cloud font must be returned instead of silently using local font');
  assert.equal(collideSnap.dependencies.fonts[0].signature, serifSha);
  collideSnap.dispose();

  // 2. Unsynchronized local-only font must fail closed for cloud doc
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-fid', 'd-localonly', { expectedMeta: docs.find(d => d.documentId === 'd-localonly') }),
    err => err.code === 'source.font-missing',
  );

  // 3. Missing signature on loaded cloud record must fail closed
  cloudReadFn = async () => ({
    record: { id: 'cloud-brand', family: 'BrandFont', weight: 400, style: 'normal', exchangeStyle: 'Regular', data: serifData },
  });
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-fid', 'd-nosig', { expectedMeta: docs.find(d => d.documentId === 'd-nosig') }),
    err => err.code === 'source.font-load-failed',
  );

  // 4. Ambiguous cloud candidates with different SHAs must fail closed
  unified = [
    { id: 'c1', family: 'BrandFont', originalFamily: 'BrandFont', weight: 400, style: 'normal', signature: sansSha, cloud: { fontSha: sansSha, deleted: false }, status: 'cloud' },
    { id: 'c2', family: `BrandFont · ${serifSha.slice(0, 8)}`, originalFamily: 'BrandFont', weight: 400, style: 'normal', signature: serifSha, cloud: { fontSha: serifSha, deleted: false }, status: 'cloud' },
  ];
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-fid', 'd-ambig', { expectedMeta: docs.find(d => d.documentId === 'd-ambig') }),
    err => err.code === 'source.font-load-failed',
  );

  // 5. Synced local font with matching actual SHA succeeds without network read
  let transientCalls = 0;
  unified = [
    { id: 'local-brand', family: 'BrandFont', originalFamily: 'BrandFont', weight: 400, style: 'normal', signature: sansSha, local: localFonts[0], cloud: { fontSha: sansSha, deleted: false }, status: 'both' },
  ];
  cloudReadFn = async () => { transientCalls++; throw new Error('should not download'); };
  const bothSnap = await source.getDocumentSnapshot('proj-fid', 'd-both', { expectedMeta: docs.find(d => d.documentId === 'd-both') });
  assert.equal(transientCalls, 0);
  assert.equal(bothSnap.dependencies.fonts.length, 0);
  bothSnap.dispose();
});

test('C7c-R1 P1-4: detects drift during source read, font load, createExport, and offline eviction/removal', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-drift', 'Дрифт');

  const fontBytes = await readFile(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url));
  const fontSha = sha256Hex(fontBytes);
  const fontData = `data:font/ttf;base64,${fontBytes.toString('base64')}`;

  await seedCloudRevision(drive, {
    projectId: 'proj-drift',
    doc: makeDoc({ id: 'd-src-drift', projectId: 'proj-drift', title: 'Source V1' }),
    revisionId: 'rev-1',
  });
  await seedCloudRevision(drive, {
    projectId: 'proj-drift',
    doc: makeDoc({
      id: 'd-font-drift',
      projectId: 'proj-drift',
      title: 'Font V1',
      elements: [{
        id: 't1', type: 'text', text: 'Текст', x: 10, y: 10, w: 300, h: 80,
        fontFamily: 'DriftFont', fontSize: 28, fontWeight: '400', fontStyle: 'normal',
        textColor: '#000000', fillOpacity: 100,
      }],
    }),
    revisionId: 'rev-1',
  });
  await seedCloudRevision(drive, {
    projectId: 'proj-drift',
    doc: makeDoc({ id: 'd-exp-drift', projectId: 'proj-drift', title: 'Export V1' }),
    revisionId: 'rev-1',
  });
  await seedCloudRevision(drive, {
    projectId: 'proj-drift',
    doc: makeDoc({ id: 'd-fin-drift', projectId: 'proj-drift', title: 'Finalize V1' }),
    revisionId: 'rev-1',
  });

  let onFontLoad = null;
  const acc = createMockAccountHarness({ accountId: 'acc-drift', drive, online: true });
  const { sync, ctx, library } = createSyncHarness({
    db,
    manager: acc.manager,
    accountId: 'acc-drift',
    online: true,
    fonts: {
      listUnifiedFonts: () => [{
        id: 'f-drift', family: 'DriftFont', originalFamily: 'DriftFont',
        weight: 400, style: 'normal', exchangeStyle: 'Regular',
        signature: fontSha, cloud: { fontSha, deleted: false }, status: 'cloud',
      }],
      readFontForTransientUse: async () => {
        if (onFontLoad) await onFontLoad();
        return {
          record: {
            id: 'f-drift', family: 'DriftFont', originalFamily: 'DriftFont',
            weight: 400, style: 'normal', exchangeStyle: 'Regular',
            signature: fontSha, data: fontData,
          },
        };
      },
    },
  });

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });
  const [project] = await source.listProjects({ refresh: true });
  const docs = await source.listDocuments('proj-drift', { refresh: true });

  // 1. Drift while reading library.source
  const origSource = library.source;
  let bumpedSrc = false;
  library.source = async (...args) => {
    const res = await origSource(...args);
    if (!bumpedSrc && args[1] === 'd-src-drift') {
      bumpedSrc = true;
      await seedCloudRevision(drive, {
        projectId: 'proj-drift',
        doc: makeDoc({ id: 'd-src-drift', projectId: 'proj-drift', title: 'Source V2' }),
        revisionId: 'rev-2',
        parentRevisionId: 'rev-1',
      });
    }
    return res;
  };
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-drift', 'd-src-drift', { expectedMeta: docs.find(d => d.documentId === 'd-src-drift') }),
    err => err.code === 'source.revision-changed',
  );
  library.source = origSource;

  // 2. Drift while loading font
  onFontLoad = async () => {
    onFontLoad = null;
    await seedCloudRevision(drive, {
      projectId: 'proj-drift',
      doc: makeDoc({ id: 'd-font-drift', projectId: 'proj-drift', title: 'Font V2' }),
      revisionId: 'rev-2',
      parentRevisionId: 'rev-1',
    });
  };
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-drift', 'd-font-drift', { expectedMeta: docs.find(d => d.documentId === 'd-font-drift') }),
    err => err.code === 'source.revision-changed',
  );

  // 3. Drift while running createExport
  const prep = await prepareBatchDocuments({
    source,
    project,
    selectedDocs: [docs.find(d => d.documentId === 'd-exp-drift')],
    createExport: async (signal, allSlides, snapshot, opts) => {
      const res = await testCreateExport(signal, allSlides, snapshot, opts);
      await seedCloudRevision(drive, {
        projectId: 'proj-drift',
        doc: makeDoc({ id: 'd-exp-drift', projectId: 'proj-drift', title: 'Export V2' }),
        revisionId: 'rev-2',
        parentRevisionId: 'rev-1',
      });
      return res;
    },
  });
  assert.equal(prep.readyItems.length, 0, 'drifted export must not produce readyItems');
  assert.equal(prep.failedItems.length, 1);
  assert.equal(prep.failedItems[0].diagnostics[0].code, 'source.revision-changed');

  // 4. Finalize-time drift check (verifyDocumentsUnchanged)
  const finMeta = docs.find(d => d.documentId === 'd-fin-drift');
  await source.verifyDocumentsUnchanged('proj-drift', [finMeta]);
  await seedCloudRevision(drive, {
    projectId: 'proj-drift',
    doc: makeDoc({ id: 'd-fin-drift', projectId: 'proj-drift', title: 'Finalize V2' }),
    revisionId: 'rev-2',
    parentRevisionId: 'rev-1',
  });
  await assert.rejects(
    () => source.verifyDocumentsUnchanged('proj-drift', [finMeta]),
    err => err.code === 'source.revision-changed',
  );

  // 5. Offline removal marker detection
  acc.setOnline(false);
  sync.setOnline(false);
  ctx.removals.push({ projectId: 'proj-drift', ids: ['d-fin-drift'] });
  await assert.rejects(
    () => source.verifyDocumentUnchanged('proj-drift', 'd-fin-drift', finMeta, { checkRemote: false }),
    err => err.code === 'source.doc-missing',
  );
});

test('C7c-R1 P2-1: incomplete/invalid catalog metadata is shown honestly without fabricating type, size, or slides', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-badmeta', 'Неполные метаданные');
  const acc = createMockAccountHarness({ accountId: 'acc-badmeta', drive, online: true });
  const { sync, ctx, library } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-badmeta', online: true });

  ctx.projects.set('proj-badmeta', { projectId: 'proj-badmeta', name: 'Неполные метаданные', clientId: CLIENT_ID, accountId: 'acc-badmeta' });
  ctx.catalog.set('proj-badmeta', [{ docId: 'd-incomplete' }]);
  library.readCatalog = async () => [{
    clientId: CLIENT_ID,
    accountId: 'acc-badmeta',
    projectId: 'proj-badmeta',
    docId: 'd-incomplete',
    revisionId: '',
    head: true,
    docType: 'mystery',
    title: '',
    width: undefined,
    height: null,
    slideCount: 0,
    createdAt: 0,
    updatedAt: 0,
    cached: true,
    deleted: false,
    missingRemote: false,
  }];

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });
  const docs = await source.listDocuments('proj-badmeta');
  assert.equal(docs.length, 1);
  assert.equal(docs[0].kind, 'unknown');
  assert.equal(docs[0].width, null);
  assert.equal(docs[0].height, null);
  assert.equal(docs[0].slideCount, null);
  assert.equal(docs[0].createdAt, null);
  assert.equal(docs[0].validStructure, false);
  assert.equal(docs[0].metadataIncomplete, true);

  // Filter must not hide unknown-type incomplete metadata when cards are enabled
  const filtered = filterBatchDocuments(docs, { mode: FILTER_MODES.MANUAL, includeCards: true, includeTemplates: false });
  assert.equal(filtered.items.length, 1);
});

test('C7c-R1 P1-3 unit: remapElementForAutoFitAliases isolates per-slot aliases across multiple weights and inherited rich-text runs', async () => {
  const { fontFaceSlotKey, hasValidFontMagic, remapElementForAutoFitAliases } = await import('../src/editor/figma-batch-font-alias.mjs');

  // Magic header check
  const goodMagic = new Uint8Array(12);
  goodMagic.set([0x4f, 0x54, 0x54, 0x4f], 0); // OTTO
  assert.equal(hasValidFontMagic(goodMagic.buffer), true);
  assert.equal(hasValidFontMagic(new Uint8Array(12).buffer), false);
  assert.equal(hasValidFontMagic(new Uint8Array(4).buffer), false);

  const slot400 = fontFaceSlotKey('Brand', '400', 'normal');
  const slot700 = fontFaceSlotKey('Brand', 'bold', 'normal');
  assert.equal(slot700, fontFaceSlotKey('brand', 700, 'normal'));

  const el = {
    id: 't1',
    type: 'text',
    text: 'Hello World!',
    fontFamily: 'Brand',
    fontWeight: '400',
    fontStyle: 'normal',
    fontSize: 40,
    textRuns: [{ start: 6, end: 11, style: { fontWeight: '700' } }],
  };
  const origJson = JSON.stringify(el);

  // Case 1: Only 400 collides -> 700 MUST stay 'Brand' (not inherit 400 alias)
  const aliasesOnly400 = new Map([[slot400, 'Brand · alias-400']]);
  const res1 = remapElementForAutoFitAliases(el, aliasesOnly400);
  assert.equal(res1.fontFamily, 'Brand · alias-400');
  assert.equal(res1.textRuns.length, 1);
  assert.equal(res1.textRuns[0].style.fontFamily, 'Brand');
  assert.equal(res1.textRuns[0].style.fontWeight, '700');

  // Case 2: Both 400 and 700 collide -> each gets its own distinct alias
  const aliasesBoth = new Map([
    [slot400, 'Brand · alias-400'],
    [slot700, 'Brand · alias-700'],
  ]);
  const res2 = remapElementForAutoFitAliases(el, aliasesBoth);
  assert.equal(res2.fontFamily, 'Brand · alias-400');
  assert.equal(res2.textRuns[0].style.fontFamily, 'Brand · alias-700');

  // Case 3: Only 700 collides -> base stays 'Brand', run gets 700 alias
  const aliasesOnly700 = new Map([[slot700, 'Brand · alias-700']]);
  const res3 = remapElementForAutoFitAliases(el, aliasesOnly700);
  assert.equal(res3.fontFamily, 'Brand');
  assert.equal(res3.textRuns[0].style.fontFamily, 'Brand · alias-700');

  // Case 4: Unrelated alias returns null
  const aliasesOther = new Map([[fontFaceSlotKey('Other', 400, 'normal'), 'Other · alias']]);
  assert.equal(remapElementForAutoFitAliases(el, aliasesOther), null);

  // Original element never mutated
  assert.equal(JSON.stringify(el), origJson);
});

test('C7c-R1 P1-2 & P1-4: offline cache eviction fails closed and font load errors clear prior transient buffers', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-evict', 'Эвикт');

  const sansBytes = await readFile(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url));
  const sansSha = sha256Hex(sansBytes);
  const sansData = `data:font/ttf;base64,${sansBytes.toString('base64')}`;

  await seedCloudRevision(drive, {
    projectId: 'proj-evict',
    doc: makeDoc({
      id: 'd-evict',
      projectId: 'proj-evict',
      title: 'Cached then evicted',
      elements: [
        { id: 't1', type: 'text', text: 'One', x: 10, y: 10, w: 200, h: 40, fontFamily: 'FirstFont', fontSize: 20, fontWeight: '400', fontStyle: 'normal', textColor: '#000', fillOpacity: 100 },
        { id: 't2', type: 'text', text: 'Two', x: 10, y: 60, w: 200, h: 40, fontFamily: 'SecondFont', fontSize: 20, fontWeight: '400', fontStyle: 'normal', textColor: '#000', fillOpacity: 100 },
      ],
    }),
    revisionId: 'rev-1',
  });

  let firstRecordRef = null;
  const acc = createMockAccountHarness({ accountId: 'acc-evict', drive, online: true });
  const { sync, library } = createSyncHarness({
    db,
    manager: acc.manager,
    accountId: 'acc-evict',
    online: true,
    fonts: {
      listUnifiedFonts: () => [
        { id: 'f1', family: 'FirstFont', originalFamily: 'FirstFont', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, cloud: { fontSha: sansSha, deleted: false }, status: 'cloud' },
        { id: 'f2', family: 'SecondFont', originalFamily: 'SecondFont', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, cloud: { fontSha: sansSha, deleted: false }, status: 'cloud' },
      ],
      readFontForTransientUse: async id => {
        if (id === 'f1') {
          firstRecordRef = { id: 'f1', family: 'FirstFont', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData };
          return { record: firstRecordRef };
        }
        throw new Error('network dropped mid-font');
      },
    },
  });

  await library.listProjects();
  await library.listDocuments('proj-evict');
  await library.source('proj-evict', 'd-evict', 'rev-1');

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });
  const docs = await source.listDocuments('proj-evict');
  const meta = docs[0];

  // Error on second font must fail closed (and must not leak resident state)
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-evict', 'd-evict', { expectedMeta: meta }),
    err => err.code === 'source.font-load-failed',
  );
  assert.ok(firstRecordRef, 'first font should have been loaded before second failed');

  // Offline cache eviction: delete cached .kartodoc blob from cloud_docs while offline
  acc.setOnline(false);
  sync.setOnline(false);
  await runStoreTransaction(db, ['cloud_docs'], 'readwrite', access => {
    access('cloud_docs').delete([CLIENT_ID, 'acc-evict', 'proj-evict', 'd-evict', 'rev-1']);
  });
  await assert.rejects(
    () => source.verifyDocumentUnchanged('proj-evict', 'd-evict', meta, { checkRemote: false }),
    err => err.code === 'source.network-unavailable',
  );
});

test('C7c-R2 P2-R2-4: real fontSync exposes ctx.fontErrors and st.conflict; cloud-source uses authoritative cloud.fontSha and blocks conflict/error/pending/deleted before local reuse', async t => {
  const { fontSync } = await import('../src/cloud/google-drive/font-sync.mjs');
  const { ensureResourceRoots } = await import('../src/cloud/google-drive/asset-blobs.mjs');
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-r2-font', 'C7c-R2 Шрифты');

  const sansBytes = await readFile(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url));
  const serifBytes = await readFile(new URL('./fixtures/fonts/DejaVuSerif.ttf', import.meta.url));
  const sansSha = sha256Hex(sansBytes);
  const serifSha = sha256Hex(serifBytes);
  const sansData = `data:font/ttf;base64,${sansBytes.toString('base64')}`;

  const acc = createMockAccountHarness({ accountId: 'acc-r2-font', drive, online: true });
  const { sync, ctx } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-r2-font', online: true });
  const scope = { clientId: CLIENT_ID, accountId: 'acc-r2-font' };
  const roots = await ctx.library.titleOperation(op => ensureResourceRoots(op, db, scope));

  ctx.fontMeta = new Map();
  ctx.fontOptOut = new Set();
  ctx.cachedFontShas = new Set();
  ctx.pinnedFontShas = new Set();
  ctx.loadedCloudFonts = new Map([['editor-keep', { id: 'editor-keep', family: 'EditorKeep', data: 'data:font/ttf;base64,AAAA' }]]);
  ctx.fontSending = new Set();
  ctx.fontFlight = new Map();
  ctx.fontErrors = new Map();

  const seedFontBlob = (id, bytes, sha, mime = 'font/ttf') => {
    const blobId = `blob-${id}`;
    drive.files.set(blobId, {
      id: blobId,
      name: `${sha}.ttf`,
      mimeType: mime,
      size: String(bytes.byteLength),
      sha256Checksum: sha,
      ownedByMe: true,
      trashed: false,
      parents: [roots.fontsDirId],
      appProperties: { app: CLOUD_APP, kind: 'font-blob', schema: '1', fontSha: sha },
    });
    drive.media.set(blobId, new Uint8Array(bytes));
    return blobId;
  };

  const sansBlobId = seedFontBlob('sans', sansBytes, sansSha);
  const serifBlobId = seedFontBlob('serif', serifBytes, serifSha);

  const localFonts = [
    {
      id: 'f-both-conflict', name: 'ConflictFont', family: 'ConflictFont',
      weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData,
    },
    {
      id: 'f-both-error', name: 'ErrorFont', family: 'ErrorFont',
      weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData,
    },
    {
      id: 'f-both-pending', name: 'PendingFont', family: 'PendingFont',
      weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData,
    },
    {
      id: 'f-both-deleted', name: 'DeletedFont', family: 'DeletedFont',
      weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData,
    },
    {
      id: 'f-both-mismatch', name: 'MismatchFont', family: 'MismatchFont',
      weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData,
    },
    {
      id: 'f-both-valid', name: 'ValidBothFont', family: 'ValidBothFont',
      weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData,
    },
  ];

  const makeMeta = (fontId, family, sha, blobFileId, extra = {}) => ({
    fontId,
    name: family,
    family,
    weight: 400,
    style: 'normal',
    exchangeStyle: 'Book',
    fontSha: sha,
    blobFileId,
    mime: 'font/ttf',
    size: sha === sansSha ? sansBytes.byteLength : serifBytes.byteLength,
    deleted: false,
    ...extra,
  });

  // 1. both with concurrent-content conflict (even when local SHA === meta.fontSha)
  ctx.fontMeta.set('f-both-conflict', {
    meta: makeMeta('f-both-conflict', 'ConflictFont', sansSha, sansBlobId),
    conflict: {
      kind: 'concurrent-content',
      headIds: ['h1', 'h2'],
      versions: [
        makeMeta('f-both-conflict', 'ConflictFont', sansSha, sansBlobId),
        makeMeta('f-both-conflict', 'ConflictFont', serifSha, serifBlobId),
      ],
      fields: ['fontSha'],
    },
  });

  // 2. both with ctx.fontErrors entry (st.error is absent!)
  ctx.fontMeta.set('f-both-error', {
    meta: makeMeta('f-both-error', 'ErrorFont', sansSha, sansBlobId),
    conflict: null,
  });
  ctx.fontErrors.set('f-both-error', 'Ошибка синхронизации Drive');

  // 3. both with pending upload
  ctx.fontMeta.set('f-both-pending', {
    meta: makeMeta('f-both-pending', 'PendingFont', sansSha, sansBlobId),
    pending: 'pending-op-1',
    conflict: null,
  });

  // 4. both with deleted cloud meta
  ctx.fontMeta.set('f-both-deleted', {
    meta: makeMeta('f-both-deleted', 'DeletedFont', sansSha, sansBlobId, { deleted: true }),
    conflict: null,
  });

  // 5. both with local SHA (sansSha) !== authoritative cloud SHA (serifSha)
  ctx.fontMeta.set('f-both-mismatch', {
    meta: makeMeta('f-both-mismatch', 'MismatchFont', serifSha, serifBlobId),
    conflict: null,
  });

  // 6. valid both with matching SHA
  ctx.fontMeta.set('f-both-valid', {
    meta: makeMeta('f-both-valid', 'ValidBothFont', sansSha, sansBlobId),
    conflict: null,
  });

  for (const lf of localFonts) {
    await seedCloudRevision(drive, {
      projectId: 'proj-r2-font',
      doc: makeDoc({
        id: `d-${lf.id}`,
        projectId: 'proj-r2-font',
        title: `Doc ${lf.family}`,
        elements: [{
          id: `t-${lf.id}`,
          type: 'text',
          text: 'Проверка шрифта',
          x: 20, y: 20, w: 320, h: 80,
          fontFamily: lf.family,
          fontSize: 28, fontWeight: '400', fontStyle: 'normal',
          textColor: '#111111', fillOpacity: 100,
        }],
      }),
    });
  }

  let prepareCloudFontCalls = 0;
  let updateCalls = 0;
  sync.fonts = fontSync({
    host: {
      db: () => db,
      fonts: () => localFonts,
      canWrite: () => true,
      async prepareCloudFont() { prepareCloudFontCalls++; },
    },
    connected: c => Boolean(c && sync.online),
    update: () => { updateCalls++; },
    current: () => ctx,
    locks: null,
  });

  const unified = sync.fonts.listUnifiedFonts();
  const byId = id => unified.find(f => f.id === id);

  assert.equal(byId('f-both-conflict').status, 'conflict', 'listUnifiedFonts must expose st.conflict');
  assert.ok(byId('f-both-conflict').conflict, 'listUnifiedFonts must pass through conflict object');
  assert.equal(byId('f-both-error').status, 'error', 'listUnifiedFonts must expose ctx.fontErrors');
  assert.equal(byId('f-both-error').error, 'Ошибка синхронизации Drive');
  assert.equal(byId('f-both-pending').status, 'pending');
  assert.equal(byId('f-both-deleted').cloudDeleted, true);
  assert.equal(byId('f-both-mismatch').cloudSignature, serifSha);

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => localFonts });
  await source.listProjects({ refresh: true });
  const docs = await source.listDocuments('proj-r2-font', { refresh: true });
  const metaFor = id => docs.find(d => d.documentId === `d-${id}`);

  // diagnoseFonts must detect conflict AND ctx.fontErrors
  const diag = await source.diagnoseFonts('proj-r2-font', docs.map(d => d.documentId));
  assert.equal(diag.ready, false);
  assert.ok(diag.missingFamilies.includes('ConflictFont'), 'diagnoseFonts must report ConflictFont');
  assert.ok(diag.missingFamilies.includes('ErrorFont'), 'diagnoseFonts must report ErrorFont');

  // 1. Conflict fails closed even though local SHA === meta.fontSha
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-r2-font', 'd-f-both-conflict', { expectedMeta: metaFor('f-both-conflict') }),
    err => err.code === 'source.font-load-failed',
  );
  await assert.rejects(
    () => sync.fonts.readFontForTransientUse('f-both-conflict', { expectedSignature: sansSha }),
    err => err.conflict === true || err.code === 'resource_conflict',
  );

  // 2. ctx.fontErrors fails closed even though local SHA === meta.fontSha
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-r2-font', 'd-f-both-error', { expectedMeta: metaFor('f-both-error') }),
    err => err.code === 'source.font-load-failed',
  );
  await assert.rejects(
    () => sync.fonts.readFontForTransientUse('f-both-error', { expectedSignature: sansSha }),
    /Ошибка синхронизации Drive/,
  );

  // 3. pending fails closed
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-r2-font', 'd-f-both-pending', { expectedMeta: metaFor('f-both-pending') }),
    err => err.code === 'source.font-load-failed',
  );
  await assert.rejects(
    () => sync.fonts.readFontForTransientUse('f-both-pending', { expectedSignature: sansSha }),
    /не завершена|синхронизац/i,
  );

  // 4. deleted cloud meta must not silently substitute local copy
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-r2-font', 'd-f-both-deleted', { expectedMeta: metaFor('f-both-deleted') }),
    err => err.code === 'source.font-missing',
  );

  // 5. local SHA (sansSha) !== authoritative cloud SHA (serifSha) -> must fetch cloud serifSha transiently
  const mismatchSnap = await source.getDocumentSnapshot('proj-r2-font', 'd-f-both-mismatch', { expectedMeta: metaFor('f-both-mismatch') });
  assert.equal(mismatchSnap.dependencies.fonts.length, 1, 'must return authoritative cloud font instead of local mismatch');
  assert.equal(mismatchSnap.dependencies.fonts[0].signature, serifSha);
  const mismatchRef = mismatchSnap.dependencies.fonts[0];
  mismatchSnap.dispose();
  assert.equal(mismatchRef.data, '', 'dispose must clear transient font data');
  assert.equal(prepareCloudFontCalls, 0);
  assert.equal(ctx.loadedCloudFonts.size, 1);
  assert.equal(ctx.loadedCloudFonts.has('editor-keep'), true);
  assert.equal(updateCalls, 0);

  // 6. valid both with matching SHA succeeds with ZERO Drive font media downloads
  const fontMediaBefore = drive.calls.filter(c => c.media && c.id?.startsWith('blob-')).length;
  const validSnap = await source.getDocumentSnapshot('proj-r2-font', 'd-f-both-valid', { expectedMeta: metaFor('f-both-valid') });
  const fontMediaAfter = drive.calls.filter(c => c.media && c.id?.startsWith('blob-')).length;
  assert.equal(fontMediaAfter - fontMediaBefore, 0, 'matching valid both font must not download from Drive');
  assert.equal(validSnap.dependencies.fonts.length, 0);
  assert.equal(prepareCloudFontCalls, 0);
  assert.equal(ctx.loadedCloudFonts.size, 1);
  validSnap.dispose();
});

test('C7c-R2 P3-R2-5: listDocuments distinguishes truncated title from structurally incomplete metadata', async t => {
  const db = await freshDb(t);
  const drive = mockDrive();
  const acc = createMockAccountHarness({ accountId: 'acc-meta-r2', drive, online: true });
  const { sync, ctx, library } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-meta-r2', online: true });

  ctx.projects.set('proj-meta-r2', { projectId: 'proj-meta-r2', name: 'Метаданные R2', clientId: CLIENT_ID, accountId: 'acc-meta-r2' });
  ctx.catalog.set('proj-meta-r2', [{ docId: 'd-trunc' }, { docId: 'd-broken' }, { docId: 'd-both' }]);
  library.readCatalog = async () => [
    {
      clientId: CLIENT_ID, accountId: 'acc-meta-r2', projectId: 'proj-meta-r2',
      docId: 'd-trunc', revisionId: 'rev-1', head: true, docType: 'card',
      title: 'Длинное сокращённое название', titleTruncated: true,
      width: 1080, height: 1350, slideCount: 1, createdAt: 1000, updatedAt: 2000,
      cached: true, deleted: false, missingRemote: false,
    },
    {
      clientId: CLIENT_ID, accountId: 'acc-meta-r2', projectId: 'proj-meta-r2',
      docId: 'd-broken', revisionId: '', head: true, docType: 'mystery',
      title: 'Без ревизии', titleTruncated: false,
      width: null, height: null, slideCount: 0, createdAt: 0, updatedAt: 0,
      cached: true, deleted: false, missingRemote: false,
    },
    {
      clientId: CLIENT_ID, accountId: 'acc-meta-r2', projectId: 'proj-meta-r2',
      docId: 'd-both', revisionId: 'rev-1', head: true, docType: 'card',
      title: 'И усечено, и битое', titleTruncated: true,
      width: 0, height: 0, slideCount: 1, createdAt: 0, updatedAt: 0,
      cached: true, deleted: false, missingRemote: false,
    },
  ];

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => [] });
  const docs = await source.listDocuments('proj-meta-r2');
  const trunc = docs.find(d => d.documentId === 'd-trunc');
  const broken = docs.find(d => d.documentId === 'd-broken');
  const both = docs.find(d => d.documentId === 'd-both');

  assert.equal(trunc.titleTruncated, true);
  assert.equal(trunc.metadataStructurallyIncomplete, false);
  assert.equal(trunc.metadataIncomplete, true);
  assert.match(trunc.metadataHint, /сокращено/i);

  assert.equal(broken.titleTruncated, false);
  assert.equal(broken.metadataStructurallyIncomplete, true);
  assert.equal(broken.metadataIncomplete, true);
  assert.match(broken.metadataHint, /отсутствует или повреждена/i);

  assert.equal(both.titleTruncated, true);
  assert.equal(both.metadataStructurallyIncomplete, true);
  assert.equal(both.metadataIncomplete, true);
  assert.notEqual(both.metadataHint, trunc.metadataHint);
  assert.match(both.metadataHint, /сокращено/i);
  assert.match(both.metadataHint, /отсутствует или повреждена/i);
});

test('C7c-R3 P1-R3-1: real fontSync resolves authoritative cloud candidates independent of UI deduplication', async t => {
  const { fontSync } = await import('../src/cloud/google-drive/font-sync.mjs');
  const { ensureResourceRoots } = await import('../src/cloud/google-drive/asset-blobs.mjs');
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-r3-dedup', 'C7c-R3 Dedup');

  const sansBytes = await readFile(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url));
  const serifBytes = await readFile(new URL('./fixtures/fonts/DejaVuSerif.ttf', import.meta.url));
  const sansSha = sha256Hex(sansBytes);
  const serifSha = sha256Hex(serifBytes);
  const sansData = `data:font/ttf;base64,${sansBytes.toString('base64')}`;
  const serifData = `data:font/ttf;base64,${serifBytes.toString('base64')}`;

  const acc = createMockAccountHarness({ accountId: 'acc-r3-dedup', drive, online: true });
  const { sync, ctx } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-r3-dedup', online: true });
  const scope = { clientId: CLIENT_ID, accountId: 'acc-r3-dedup' };
  const roots = await ctx.library.titleOperation(op => ensureResourceRoots(op, db, scope));

  ctx.fontMeta = new Map();
  ctx.fontOptOut = new Set();
  ctx.cachedFontShas = new Set();
  ctx.pinnedFontShas = new Set();
  ctx.loadedCloudFonts = new Map([['editor-keep', { id: 'editor-keep', family: 'EditorKeep', data: 'data:font/ttf;base64,AAAA' }]]);
  ctx.fontSending = new Set();
  ctx.fontFlight = new Map();
  ctx.fontErrors = new Map();

  const seedFontBlob = (id, bytes, sha, mime = 'font/ttf') => {
    const blobId = `blob-${id}`;
    drive.files.set(blobId, {
      id: blobId,
      name: `${sha}.ttf`,
      mimeType: mime,
      size: String(bytes.byteLength),
      sha256Checksum: sha,
      ownedByMe: true,
      trashed: false,
      parents: [roots.fontsDirId],
      appProperties: { app: CLOUD_APP, kind: 'font-blob', schema: '1', fontSha: sha },
    });
    drive.media.set(blobId, new Uint8Array(bytes));
    return blobId;
  };
  const sansBlobId = seedFontBlob('r3-sans', sansBytes, sansSha);
  const serifBlobId = seedFontBlob('r3-serif', serifBytes, serifSha);

  const makeMeta = (fontId, family, sha, blobFileId, size, exchangeStyle = 'Book') => ({
    fontId,
    name: family,
    family,
    weight: 400,
    style: 'normal',
    exchangeStyle,
    fontSha: sha,
    blobFileId,
    mime: 'font/ttf',
    size,
    deleted: false,
  });

  // Local fonts have independently generated IDs (local-* !== cloud-*)
  const localFonts = [
    { id: 'local-solo', name: 'BrandSolo', family: 'BrandSolo', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData },
    { id: 'local-ambig', name: 'BrandAmbig', family: 'BrandAmbig', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData },
    { id: 'local-corrupt', name: 'BrandHidden', family: 'BrandHidden', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: serifData },
  ];

  // (a) Different ID, identical SHA A (BrandSolo)
  ctx.fontMeta.set('cloud-solo', { meta: makeMeta('cloud-solo', 'BrandSolo', sansSha, sansBlobId, sansBytes.byteLength), conflict: null });
  // (b) Ambiguous A+B (local SHA A, cloud-ambig-1 SHA A, cloud-ambig-2 SHA B)
  ctx.fontMeta.set('cloud-ambig-1', { meta: makeMeta('cloud-ambig-1', 'BrandAmbig', sansSha, sansBlobId, sansBytes.byteLength), conflict: null });
  ctx.fontMeta.set('cloud-ambig-2', { meta: makeMeta('cloud-ambig-2', 'BrandAmbig', serifSha, serifBlobId, serifBytes.byteLength), conflict: null });
  // (c) Duplicate identical SHA A across two cloud records (no local font)
  ctx.fontMeta.set('cloud-dup-1', { meta: makeMeta('cloud-dup-1', 'BrandDup', sansSha, sansBlobId, sansBytes.byteLength), conflict: null });
  ctx.fontMeta.set('cloud-dup-2', { meta: makeMeta('cloud-dup-2', 'BrandDup', sansSha, sansBlobId, sansBytes.byteLength), conflict: null });
  // (d) Hidden cloud record (cloud-hidden SHA A) where local claims signature A but bytes are actually B
  ctx.fontMeta.set('cloud-hidden', { meta: makeMeta('cloud-hidden', 'BrandHidden', sansSha, sansBlobId, sansBytes.byteLength), conflict: null });

  const docsSpec = [
    { id: 'd-solo', family: 'BrandSolo' },
    { id: 'd-ambig-unqual', family: 'BrandAmbig' },
    { id: 'd-ambig-b', family: `BrandAmbig · ${serifSha.slice(0, 8)}` },
    { id: 'd-ambig-a', family: `BrandAmbig · ${sansSha.slice(0, 8)}` },
    { id: 'd-dup', family: 'BrandDup' },
    { id: 'd-hidden', family: 'BrandHidden' },
  ];
  for (const ds of docsSpec) {
    await seedCloudRevision(drive, {
      projectId: 'proj-r3-dedup',
      doc: makeDoc({
        id: ds.id,
        projectId: 'proj-r3-dedup',
        title: ds.id,
        elements: [{
          id: `t-${ds.id}`, type: 'text', text: 'Текст R3', x: 20, y: 20, w: 320, h: 80,
          fontFamily: ds.family, fontSize: 28, fontWeight: '400', fontStyle: 'normal',
          textColor: '#111111', fillOpacity: 100,
        }],
      }),
    });
  }

  let prepareCloudFontCalls = 0;
  let updateCalls = 0;
  let activeLocalFonts = localFonts;
  sync.fonts = fontSync({
    host: {
      db: () => db,
      fonts: () => activeLocalFonts,
      canWrite: () => true,
      async prepareCloudFont() { prepareCloudFontCalls++; },
    },
    connected: c => Boolean(c && sync.online),
    update: () => { updateCalls++; },
    current: () => ctx,
    locks: null,
  });

  // UI list UX MUST remain deduplicated as before
  const unified = sync.fonts.listUnifiedFonts();
  assert.equal(unified.find(f => f.id === 'cloud-solo'), undefined, 'UI list should still hide same-SHA cloud-solo');
  assert.equal(unified.find(f => f.id === 'local-solo')?.status, 'local', 'UI list keeps local-solo status local');
  assert.equal(unified.find(f => f.id === 'cloud-ambig-1'), undefined, 'UI list should still hide same-SHA cloud-ambig-1');
  assert.equal(unified.find(f => f.id === 'cloud-ambig-2')?.family, `BrandAmbig · ${serifSha.slice(0, 8)}`);
  assert.equal(unified.find(f => f.id === 'cloud-hidden'), undefined, 'UI list should still hide cloud-hidden');

  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => activeLocalFonts });
  await source.listProjects({ refresh: true });
  const docs = await source.listDocuments('proj-r3-dedup', { refresh: true });
  const metaFor = id => docs.find(d => d.documentId === id);

  // (a) Different-ID identical SHA A -> reuse local without Drive download
  const mediaBeforeSolo = drive.calls.filter(c => c.media && c.id?.startsWith('blob-')).length;
  const soloSnap = await source.getDocumentSnapshot('proj-r3-dedup', 'd-solo', { expectedMeta: metaFor('d-solo') });
  const mediaAfterSolo = drive.calls.filter(c => c.media && c.id?.startsWith('blob-')).length;
  assert.equal(mediaAfterSolo - mediaBeforeSolo, 0, 'different-ID identical SHA must not download from Drive');
  assert.equal(soloSnap.dependencies.fonts.length, 0);
  soloSnap.dispose();

  // (b1) Unqualified BrandAmbig with A+B -> MUST fail closed (never silently pick B)
  await assert.rejects(
    () => source.getDocumentSnapshot('proj-r3-dedup', 'd-ambig-unqual', { expectedMeta: metaFor('d-ambig-unqual') }),
    err => err.code === 'source.font-load-failed' && /несколько разных/i.test(err.message),
  );

  // (b2) Exact disambiguated BrandAmbig · <shaB[:8]> -> resolves strictly SHA B
  const ambigBSnap = await source.getDocumentSnapshot('proj-r3-dedup', 'd-ambig-b', { expectedMeta: metaFor('d-ambig-b') });
  assert.equal(ambigBSnap.dependencies.fonts.length, 1);
  assert.equal(ambigBSnap.dependencies.fonts[0].signature, serifSha);
  assert.equal(ambigBSnap.dependencies.fonts[0].family, `BrandAmbig · ${serifSha.slice(0, 8)}`);
  ambigBSnap.dispose();

  // (b3) Exact disambiguated BrandAmbig · <shaA[:8]> -> resolves strictly SHA A with ZERO Drive downloads
  const mediaBeforeAmbigA = drive.calls.filter(c => c.media && c.id?.startsWith('blob-')).length;
  const ambigASnap = await source.getDocumentSnapshot('proj-r3-dedup', 'd-ambig-a', { expectedMeta: metaFor('d-ambig-a') });
  const mediaAfterAmbigA = drive.calls.filter(c => c.media && c.id?.startsWith('blob-')).length;
  assert.equal(mediaAfterAmbigA - mediaBeforeAmbigA, 0, 'disambiguated SHA A must reuse verified local bytes');
  assert.equal(ambigASnap.dependencies.fonts.length, 1);
  assert.equal(ambigASnap.dependencies.fonts[0].signature, sansSha);
  assert.equal(ambigASnap.dependencies.fonts[0].family, `BrandAmbig · ${sansSha.slice(0, 8)}`);
  ambigASnap.dispose();

  // (c1) Same SHA across two cloud records (no local) -> NOT ambiguous, single instance
  const dupSnap = await source.getDocumentSnapshot('proj-r3-dedup', 'd-dup', { expectedMeta: metaFor('d-dup') });
  assert.equal(dupSnap.dependencies.fonts.length, 1, 'duplicate cloud records with same SHA must not double instances');
  assert.equal(dupSnap.dependencies.fonts[0].signature, sansSha);
  dupSnap.dispose();

  // (c2) Same SHA across two cloud records WITH verified local copy -> zero downloads
  activeLocalFonts = [...localFonts, { id: 'local-dup', name: 'BrandDup', family: 'BrandDup', weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData }];
  const mediaBeforeDupLocal = drive.calls.filter(c => c.media && c.id?.startsWith('blob-')).length;
  const dupLocalSnap = await source.getDocumentSnapshot('proj-r3-dedup', 'd-dup', { expectedMeta: metaFor('d-dup') });
  const mediaAfterDupLocal = drive.calls.filter(c => c.media && c.id?.startsWith('blob-')).length;
  assert.equal(mediaAfterDupLocal - mediaBeforeDupLocal, 0);
  assert.equal(dupLocalSnap.dependencies.fonts.length, 0);
  dupLocalSnap.dispose();
  activeLocalFonts = localFonts;

  // (d) Hidden cloud record (local claims SHA A but actual bytes are B; no other local copy has SHA A) -> must fetch verified cloud blob SHA A transiently
  activeLocalFonts = [localFonts.find(f => f.id === 'local-corrupt')];
  assert.equal(sync.fonts.listUnifiedFonts().find(f => f.id === 'cloud-hidden'), undefined, 'UI list must still hide cloud-hidden when local claims signature A');
  const directHidden = await sync.fonts.readFontForTransientUse('cloud-hidden', { expectedSignature: sansSha });
  assert.equal(directHidden.fromLocal, false);
  assert.equal(directHidden.record.fromCloud, true);
  assert.equal(directHidden.transient, true);
  assert.equal(directHidden.record.signature, sansSha);

  const hiddenSnap = await source.getDocumentSnapshot('proj-r3-dedup', 'd-hidden', { expectedMeta: metaFor('d-hidden') });
  assert.equal(hiddenSnap.dependencies.fonts.length, 1);
  assert.equal(hiddenSnap.dependencies.fonts[0].signature, sansSha);
  const hiddenRef = hiddenSnap.dependencies.fonts[0];
  hiddenSnap.dispose();
  assert.equal(hiddenRef.data, '');
  activeLocalFonts = localFonts;

  // Verify transient isolation guarantees
  assert.equal(prepareCloudFontCalls, 0);
  assert.equal(ctx.loadedCloudFonts.size, 1);
  assert.equal(ctx.loadedCloudFonts.has('editor-keep'), true);
  assert.equal(updateCalls, 0);
});

test('C7c-R3 P2-R3-2: same-ID mismatch cloud blob uses authoritative cloud/byte exchangeStyle and produces matching nativeFace in .kartofx', async t => {
  const { fontSync } = await import('../src/cloud/google-drive/font-sync.mjs');
  const { ensureResourceRoots } = await import('../src/cloud/google-drive/asset-blobs.mjs');
  const { createBrowserExchangeFonts } = await import('../src/exchange/adapters/browser-fonts.mjs');
  const { decodeExchange } = await import('../src/exchange/index.mjs');
  const { FIGMA_EXCHANGE_LIMITS } = await import('../src/editor/figma-exchange.mjs');
  const db = await freshDb(t);
  const drive = mockDrive();
  seedDriveProjectFolders(drive, 'proj-r3-style', 'C7c-R3 Style');

  const sansBytes = await readFile(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url)); // SFNT subfamily: 'Book'
  const nimbusBytes = await readFile(new URL('./fixtures/fonts/NimbusSans-Regular.otf', import.meta.url)); // SFNT subfamily: 'Regular'
  const sansSha = sha256Hex(sansBytes);
  const nimbusSha = sha256Hex(nimbusBytes);
  const sansData = `data:font/ttf;base64,${sansBytes.toString('base64')}`;

  const acc = createMockAccountHarness({ accountId: 'acc-r3-style', drive, online: true });
  const { sync, ctx } = createSyncHarness({ db, manager: acc.manager, accountId: 'acc-r3-style', online: true });
  const scope = { clientId: CLIENT_ID, accountId: 'acc-r3-style' };
  const roots = await ctx.library.titleOperation(op => ensureResourceRoots(op, db, scope));

  ctx.fontMeta = new Map();
  ctx.fontOptOut = new Set();
  ctx.cachedFontShas = new Set();
  ctx.pinnedFontShas = new Set();
  ctx.loadedCloudFonts = new Map();
  ctx.fontSending = new Set();
  ctx.fontFlight = new Map();
  ctx.fontErrors = new Map();

  const nimbusBlobId = 'blob-r3-nimbus';
  drive.files.set(nimbusBlobId, {
    id: nimbusBlobId,
    name: `${nimbusSha}.otf`,
    mimeType: 'font/otf',
    size: String(nimbusBytes.byteLength),
    sha256Checksum: nimbusSha,
    ownedByMe: true,
    trashed: false,
    parents: [roots.fontsDirId],
    appProperties: { app: CLOUD_APP, kind: 'font-blob', schema: '1', fontSha: nimbusSha },
  });
  drive.media.set(nimbusBlobId, new Uint8Array(nimbusBytes));

  const localFonts = [
    {
      id: 'f-same-style', name: 'BrandFace', family: 'BrandFace',
      weight: 400, style: 'normal', exchangeStyle: 'Book', signature: sansSha, data: sansData,
    },
  ];

  // Case 1: authoritative cloud metadata has 'Regular', local has 'Book'
  ctx.fontMeta.set('f-same-style', {
    meta: {
      fontId: 'f-same-style', name: 'BrandFace', family: 'BrandFace',
      weight: 400, style: 'normal', exchangeStyle: 'Regular',
      fontSha: nimbusSha, blobFileId: nimbusBlobId, mime: 'font/otf',
      size: nimbusBytes.byteLength, deleted: false,
    },
    conflict: null,
  });

  await seedCloudRevision(drive, {
    projectId: 'proj-r3-style',
    doc: makeDoc({
      id: 'd-style',
      projectId: 'proj-r3-style',
      title: 'Style Mismatch',
      elements: [{
        id: 't-style', type: 'text', text: 'Style check', x: 20, y: 20, w: 300, h: 80,
        fontFamily: 'BrandFace', fontSize: 32, fontWeight: '400', fontStyle: 'normal',
        textColor: '#111111', fillOpacity: 100,
      }],
    }),
  });

  sync.fonts = fontSync({
    host: {
      db: () => db,
      fonts: () => localFonts,
      canWrite: () => true,
      async prepareCloudFont() {},
    },
    connected: c => Boolean(c && sync.online),
    update: () => {},
    current: () => ctx,
    locks: null,
  });

  const direct = await sync.fonts.readFontForTransientUse('f-same-style', { expectedSignature: nimbusSha });
  assert.equal(direct.fromLocal, false);
  assert.equal(direct.record.fromCloud, true);
  assert.equal(direct.transient, true);
  assert.equal(direct.record.signature, nimbusSha);
  assert.equal(direct.record.exchangeStyle, 'Regular', 'cloud blob must not inherit local Book exchangeStyle');

  // Case 2: even stale cloud meta exchangeStyle ('Book') must defer to verified cloud bytes ('Regular')
  ctx.fontMeta.set('f-same-style', {
    meta: {
      ...ctx.fontMeta.get('f-same-style').meta,
      exchangeStyle: 'Book',
    },
    conflict: null,
  });
  const directStaleMeta = await sync.fonts.readFontForTransientUse('f-same-style', { expectedSignature: nimbusSha });
  assert.equal(directStaleMeta.record.exchangeStyle, 'Regular', 'verified cloud bytes must override stale exchangeStyle');

  // Full cloud-source -> createBrowserExchangeFonts -> encodeKartochnayaSnapshotWithImages -> decodeExchange
  const source = createCloudBatchSource({ getCloudSync: () => sync, getLocalFonts: () => localFonts });
  await source.listProjects({ refresh: true });
  const docs = await source.listDocuments('proj-r3-style', { refresh: true });
  const snap = await source.getDocumentSnapshot('proj-r3-style', 'd-style', { expectedMeta: docs[0] });
  assert.equal(snap.dependencies.fonts.length, 1);
  assert.equal(snap.dependencies.fonts[0].signature, nimbusSha);
  assert.equal(snap.dependencies.fonts[0].exchangeStyle, 'Regular');

  const fakeFontSet = [{ status: 'loaded', family: 'BrandFace', weight: '400', style: 'normal' }];
  const catalog = createBrowserExchangeFonts(snap.dependencies.fonts, fakeFontSet);
  const nativeFace = await catalog.nativeFace({ family: 'BrandFace', weight: 400, style: 'normal' });
  assert.equal(nativeFace, 'Regular');

  const encoded = await encodeKartochnayaSnapshotWithImages(
    { format: 'kartochnaya-v1', document: snap.snapshot, fonts: snap.dependencies.fonts },
    {
      allSlides: true,
      createdAt: new Date().toISOString(),
      strictFontFaces: true,
      resolveFontFace: face => face.family === 'BrandFace' ? nativeFace : undefined,
    },
  );
  const decoded = decodeExchange(encoded.bytes, { limits: FIGMA_EXCHANGE_LIMITS });
  const textNode = decoded.value.documents[0].slides[0].nodes[0];
  assert.equal(textNode.text.base.font.family, 'BrandFace');
  assert.equal(textNode.text.base.font.style, 'Regular');
  snap.dispose();
});
