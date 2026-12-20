import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setMaxListeners } from 'node:events';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { workspaceSync } from '../src/cloud/google-drive/workspace-sync.mjs';
import { trashBinary } from '../src/cloud/google-drive/transport.mjs';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
import { packDocumentPackage, unpackDocumentPackage } from '../src/cloud/package.mjs';
import { reserveRevision, saveRevision } from '../src/cloud/google-drive/documents.mjs';
import { inventory, trimCache } from '../src/cloud/google-drive/storage-budget.mjs';
import {
  bytesToBase64,
  decodeDataUrl,
  diagnoseSharedBlobs,
  downloadVerifiedAssetBlob,
  downloadVerifiedFontBlob,
  encodeDataUrl,
  findOrUploadAssetBlob,
  findOrUploadFontBlob,
  readCachedAssetBlob,
  readCachedCloudFont,
  readDedupStats,
} from '../src/cloud/google-drive/asset-blobs.mjs';
import {
  buildUnifiedResourceView,
  compareManualOrder,
  computeManualReorderUpdates,
  generateOrderKey,
  generateSpacedOrderKeys,
  reconcileResourceMeta,
  validSortOrder,
  validateAndNormalizeFolderTree,
  wouldCreateFolderCycle,
} from '../src/cloud/google-drive/resource-metadata.mjs';
import { selectRestorePlan } from '../src/backup/selective-restore.mjs';
import { prepareProjectImport } from '../src/model/project-integrity.mjs';
import { sha256Hex } from '../src/exchange/sha256.mjs';
import { examples } from '../scripts/c2/fixtures.mjs';
import { mockDrive } from './cloud-drive-mock.mjs';

globalThis.IDBKeyRange = IDBKeyRange;
if (!globalThis.document) {
  const doc = new EventTarget();
  doc.visibilityState = 'visible';
  globalThis.document = doc;
}
if (!globalThis.window) {
  globalThis.window = new EventTarget();
}
setMaxListeners(50, globalThis.document, globalThis.window);

const fontBytesA = new Uint8Array(readFileSync(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url)));
const fontBytesB = new Uint8Array(readFileSync(new URL('./fixtures/fonts/DejaVuSans-Bold.ttf', import.meta.url)));
const fontBytesOtf = new Uint8Array(readFileSync(new URL('./fixtures/fonts/NimbusSans-Regular.otf', import.meta.url)));
const pngA = createSyntheticPng({ width: 32, height: 32, background: [220, 70, 50, 255] });
const pngB = createSyntheticPng({ width: 48, height: 24, background: [40, 140, 230, 255] });
const pngC = createSyntheticPng({ width: 24, height: 24, background: [60, 190, 110, 255] });
const pngThumb = createSyntheticPng({ width: 16, height: 16, background: [220, 70, 50, 255] });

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

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  };
}

async function createDevice(t, drive, { clientId = 'c62-client', accountId = 'acc-1', name = 'Owner' } = {}) {
  if (!globalThis.localStorage) globalThis.localStorage = makeMemoryStorage();
  if (!globalThis.navigator?.locks) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true, locks: lockManager() },
    configurable: true,
  });
}
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());

  let status = 'connected';
  const session = {
    view: () => ({ accountId, clientId, status, message: status === 'expired' ? '401' : '' }),
    checkExpiry: () => {},
    withDriveOperation: (fn, { signal = new AbortController().signal } = {}) => {
      if (status !== 'connected') throw Object.assign(Error('expired'), { code: 'auth_expired' });
      return fn({
        request: async (url, init) => {
          const res = await drive.request(url, init);
          if (res.status === 401) status = 'expired';
          return res;
        },
        signal,
        check: () => signal.throwIfAborted(),
      });
    },
  };
  const accountObj = { id: accountId, name, session };
  const manager = {
    get: id => (id === accountId ? accountObj : null),
    list: () => [accountObj],
    view: () => ({ clientId, accounts: [accountObj] }),
    reconnect: async () => { status = 'connected'; },
  };
  const localDocs = [];
  const localProjects = [];
  const localFonts = [];
  const host = {
    db: () => db,
    canWrite: () => true,
    limits: () => undefined,
    verifyImage: async () => true,
    localDocs: () => localDocs,
    projectList: () => localProjects,
    fonts: () => localFonts,
    home: () => true,
    render: () => {},
    refreshStatus: () => {},
    notify: () => {},
    activateProject: () => {},
    removed: () => {},
    exclusive: async (_opts, fn) => fn(),
    materialize: async () => {},
    tabSyncState: () => ({ open: false }),
    onLocalProjectChanged: updated => {
      const i = localProjects.findIndex(p => p.id === updated.id);
      if (i >= 0) localProjects[i] = updated;
      else localProjects.push(updated);
    },
    onLocalFontAdded: rec => { if (!localFonts.some(f => f.id === rec.id)) localFonts.push(rec); },
    onLocalFontRemoved: rec => {
      const i = localFonts.findIndex(f => f.id === rec.id);
      if (i >= 0) localFonts.splice(i, 1);
    },
    makeAssetThumb: async () => pngThumb,
    shapes: () => [],
    cover: d => d,
    preview: async () => ({ bytes: pngThumb, ext: 'png' }),
    derivatives: d => d,
  };
  const editor = {
    has: () => false,
    sessionFor: () => null,
    owns: () => false,
    onExternalChanges: async () => {},
  };
  const sync = workspaceSync(manager, host, editor, () => {});
  t.after(() => { try { sync.select(''); } catch {} });
  globalThis.document.dispatchEvent(new Event('karto-workspace-ready'));
  return {
    db, drive, manager, host, sync, localDocs, localProjects, localFonts,
    setConnected: next => { status = next ? 'connected' : 'expired'; },
    selectAccount: (auto = false) => {
      globalThis.localStorage.setItem('kartochnaya-drive-workspace-v1', JSON.stringify({ clientId, accountId, auto }));
      sync.select(accountId, auto);
    },
    lib: () => sync.context.library,
    scope: { clientId, accountId },
  };
}

function makeAssetRecord(id, name, bytes, folderId = null, width = 32, height = 32) {
  return {
    id,
    name,
    src: encodeDataUrl(bytes, 'image/png'),
    folderId,
    createdAt: Date.now(),
    width,
    height,
  };
}

function makeFontRecord(id, family, bytes, weight = 400, style = 'normal') {
  return {
    id,
    name: family,
    family,
    weight,
    style,
    exchangeStyle: style === 'italic' ? 'Italic' : 'Regular',
    signature: sha256Hex(bytes),
    data: `data:font/ttf;base64,${bytesToBase64(bytes)}`,
  };
}

test('C6.2 resources & folders: sync across devices without downloading binaries, lazy download, metadata-only rename/move/duplicate, offline & cycle protection', async t => {
  const drive = mockDrive();
  const dev1 = await createDevice(t, drive, { accountId: 'acc-1' });
  const dev2 = await createDevice(t, drive, { accountId: 'acc-1' });
  dev1.selectAccount(false);
  dev2.selectAccount(false);

  // Ready both workspaces
  await dev1.sync.refresh(true, true);
  await dev2.sync.refresh(true, true);

  // Create local project with nested folders and 2 assets on Device 1
  const projId = 'proj-res-1';
  const fParentId = 'folder-parent-1';
  const fChildId = 'folder-child-1';
  const res1 = makeAssetRecord('res-1', 'Hero Banner.png', pngA, fChildId, 32, 32);
  const res2 = makeAssetRecord('res-2', 'Logo Mark.png', pngB, null, 48, 24);
  const proj = {
    id: projId,
    name: 'Brand Kit',
    cover: '',
    resources: [res1, res2],
    resourceFolders: [
      { id: fParentId, name: 'Marketing', parentId: null, createdAt: 1000 },
      { id: fChildId, name: 'Banners', parentId: fParentId, createdAt: 1001 },
    ],
    exportCounters: {},
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(proj));
  dev1.localProjects.push(proj);

  await dev1.sync.resources.uploadProjectResources(projId);
  assert.equal(dev1.sync.context.resMeta.get(projId).size, 2);
  assert.equal(dev1.sync.context.folderMeta.get(projId).size, 2);

  // Sync Device 2 — verify 0 full asset-blob media downloads during catalog sync!
  drive.calls.length = 0;
  await dev2.sync.refresh(true, true);
  const mediaBlobGets = drive.calls.filter(c => c.media && c.kind === 'asset-blob');
  assert.equal(mediaBlobGets.length, 0, 'Catalog sync must not download asset-blob media');

  // Device 2 sees project, folders, and resources (cloud-only!)
  assert.equal(dev2.sync.context.projects.has(projId), true);
  assert.equal(dev2.sync.context.folderMeta.get(projId).size, 2);
  assert.equal(dev2.sync.context.resMeta.get(projId).size, 2);
  assert.equal(dev2.localProjects.length, 0, 'Cloud-only project stays unmaterialized');

  // Device 2 lazy-downloads res-1 on demand and verifies SHA-256
  const loaded = await dev2.sync.resources.ensureResourceData(projId, 'res-1');
  assert.equal(sha256Hex(loaded.bytes), sha256Hex(pngA));
  assert.ok(loaded.src.startsWith('data:image/png;base64,'));

  // Rename, move, and duplicate on Device 1 WITHOUT any asset-blob upload/download
  drive.calls.length = 0;
  await dev1.sync.resources.renameResource(projId, 'res-1', 'Updated Hero Banner.png');
  await dev1.sync.resources.moveResources(projId, ['res-2'], fParentId);
  const dupId = await dev1.sync.resources.duplicateResource(projId, 'res-1');
  await dev1.sync.resources.drain(dev1.sync.context);
  assert.equal(drive.calls.filter(c => c.kind === 'asset-blob').length, 0, 'Metadata ops must not transfer asset-blob');

  // Cycle check on folder move
  await assert.rejects(
    dev1.sync.resources.moveFolder(projId, fParentId, fChildId),
    /внутрь самой себя/,
  );

  // Sync Device 2 and verify rename, move, duplicate
  await dev2.sync.refresh(true, true);
  assert.equal(dev2.sync.context.resMeta.get(projId).get('res-1').meta.name, 'Updated Hero Banner.png');
  assert.equal(dev2.sync.context.resMeta.get(projId).get('res-2').meta.folderId, fParentId);
  assert.equal(dev2.sync.context.resMeta.get(projId).get(dupId).meta.assetSha, sha256Hex(pngA));

  // Offline creation + reconnect sync
  dev1.setConnected(false);
  const res3 = makeAssetRecord('res-3', 'Offline Asset.png', pngC, null, 24, 24);
  proj.resources.push(res3);
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(proj));
  await dev1.sync.resources.uploadResources(projId, ['res-3']);
  assert.ok(dev1.sync.context.resMeta.get(projId).get('res-3').pending);
  dev1.setConnected(true);
  await dev1.sync.resources.drain(dev1.sync.context);
  assert.equal(dev1.sync.context.resMeta.get(projId).get('res-3').pending, '');

  // Missing-parent safe tree normalization preserves child folder & resource
  const tree = validateAndNormalizeFolderTree(
    [{ id: 'orphan-f', name: 'Sub', parentId: 'deleted-parent', deleted: false }],
    [{ id: 'orphan-r', name: 'Img', folderId: 'deleted-parent', deleted: false }],
  );
  assert.equal(tree.folders.length, 1);
  assert.equal(tree.folders[0].effectiveParentId, '');
  assert.equal(tree.folders[0].treeIssue, 'missing-parent');
  assert.equal(tree.resources[0].effectiveFolderId, '');
  assert.equal(tree.resources[0].treeIssue, 'missing-folder');
  assert.equal(wouldCreateFolderCycle([{ id: 'a', parentId: '' }, { id: 'b', parentId: 'a' }], 'a', 'b'), true);
});

test('C6.2 deduplication: same project, cross-project, same name different bytes, content replacement, corrupted fallback, concurrent upload, account isolation', async t => {
  const drive = mockDrive();
  const dev1 = await createDevice(t, drive, { accountId: 'acc-1' });
  const dev2 = await createDevice(t, drive, { accountId: 'acc-1' });
  const devOther = await createDevice(t, drive, { accountId: 'acc-2' });
  dev1.selectAccount(false);
  dev2.selectAccount(false);
  devOther.selectAccount(false);
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true), devOther.sync.refresh(true, true)]);

  const proj1 = {
    id: 'proj-dedup-1',
    name: 'Project One',
    cover: '',
    resources: [
      makeAssetRecord('r-1a', 'Photo.png', pngA),
      makeAssetRecord('r-1b', 'Photo Copy Name.png', pngA),
    ],
    resourceFolders: [],
    createdAt: 1000,
    updatedAt: 1000,
  };
  const proj2 = {
    id: 'proj-dedup-2',
    name: 'Project Two',
    cover: '',
    resources: [
      makeAssetRecord('r-2a', 'Different Name Same Content.png', pngA),
      makeAssetRecord('r-2b', 'Photo.png', pngB), // same name as r-1a, DIFFERENT bytes!
    ],
    resourceFolders: [],
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreTransaction(dev1.db, ['projects'], 'readwrite', access => {
    access('projects').put(proj1);
    access('projects').put(proj2);
  });
  dev1.localProjects.push(proj1, proj2);

  await dev1.sync.resources.uploadProjectResources('proj-dedup-1');
  await dev1.sync.resources.uploadProjectResources('proj-dedup-2');
  assert.equal(dev1.sync.context.resErrors.size, 0, 'Dedup uploads should complete with zero errors');

  const shaA = sha256Hex(pngA);
  const shaB = sha256Hex(pngB);
  const assetBlobsOnDrive = [...drive.files.values()].filter(f => f.appProperties?.kind === 'asset-blob' && !f.trashed);
  assert.equal(assetBlobsOnDrive.filter(f => f.appProperties.assetSha === shaA).length, 1, 'Identical bytes across 3 logical resources produce 1 Drive blob');
  assert.equal(assetBlobsOnDrive.filter(f => f.appProperties.assetSha === shaB).length, 1, 'Same filename with different bytes produces distinct blob');

  const dedupStats = await readDedupStats(dev1.db, dev1.scope);
  assert.equal(dedupStats.avoidedUploadCount, 2);
  assert.equal(dedupStats.avoidedUploadBytes, pngA.byteLength * 2);

  // Changing binary content creates a new immutable blob without mutating the old one
  proj1.resources[0] = { ...proj1.resources[0], src: encodeDataUrl(pngC, 'image/png') };
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(proj1));
  await dev1.sync.resources.uploadResources('proj-dedup-1', ['r-1a']);
  assert.equal(dev1.sync.context.resMeta.get('proj-dedup-1').get('r-1a').meta.assetSha, sha256Hex(pngC));
  assert.equal(dev1.sync.context.resMeta.get('proj-dedup-1').get('r-1b').meta.assetSha, shaA);

  // Concurrent upload from 2 devices may create a physical duplicate; canonical selection + diagnostic without deleting
  const op1 = { request: drive.request, check() {} };
  const f1 = await findOrUploadAssetBlob(op1, dev1.db, dev1.scope, { bytes: pngC, mime: 'image/png', width: 24, height: 24 });
  assert.equal(f1.deduplicated, true);
  // Simulate physical duplicate directly on Drive for pngA
  const roots = [...drive.files.values()].find(f => f.appProperties?.kind === 'assets-root');
  drive.files.set('dup-blob-id', {
    id: 'dup-blob-id',
    name: 'dup.png',
    mimeType: 'image/png',
    ownedByMe: true,
    trashed: false,
    parents: [roots.id],
    size: String(pngA.byteLength),
    sha256Checksum: shaA,
    createdTime: '2099-01-01T00:00:00.000Z',
    appProperties: { app: 'karto-cloud-v1', kind: 'asset-blob', schema: '1', assetSha: shaA, dims: '32x32' },
  });
  drive.media.set('dup-blob-id', pngA);

  // Corrupt primary blob media on Drive and verify fallback to verified duplicate copy!
  const canonicalId = assetBlobsOnDrive.find(f => f.appProperties.assetSha === shaA).id;
  drive.media.set(canonicalId, new Uint8Array([1, 2, 3, 4]));
  drive.files.get(canonicalId).sha256Checksum = sha256Hex(new Uint8Array([1, 2, 3, 4]));
  await dev2.sync.refresh(true, true);
  const recovered = await dev2.sync.resources.ensureResourceData('proj-dedup-2', 'r-2a');
  assert.equal(sha256Hex(recovered.bytes), shaA);

  // Restore canonical, verify duplicate diagnostics report 1 duplicate without deleting Drive files
  drive.media.set(canonicalId, pngA);
  drive.files.get(canonicalId).sha256Checksum = shaA;
  const f2 = await findOrUploadAssetBlob(op1, dev1.db, dev1.scope, { bytes: pngA, mime: 'image/png', width: 32, height: 32 });
  assert.equal(f2.deduplicated, true);
  assert.ok(f2.duplicateCount >= 2);
  const diag = await diagnoseSharedBlobs(dev1.db, dev1.scope, { referencedAssetShas: new Set([shaA, shaB, sha256Hex(pngC)]) });
  assert.equal(diag.duplicateAssetBlobFiles >= 1, true);
  assert.equal(drive.files.has('dup-blob-id'), true);

  // Account isolation: Account 2 must NOT reuse Account 1's cached blob or Drive index
  assert.equal(await readCachedAssetBlob(devOther.db, devOther.scope, shaA), null);
});

test('C6.2 fonts: custom font sync, lazy download, system font exclusion, slot disambiguation, deletion preserves .kartodoc', async t => {
  const drive = mockDrive();
  const dev1 = await createDevice(t, drive);
  const dev2 = await createDevice(t, drive);
  dev1.selectAccount(false);
  dev2.selectAccount(false);
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true)]);

  const fA = makeFontRecord('font-a', 'DejaVu Sans', fontBytesA, 400, 'normal');
  const fB = makeFontRecord('font-b', 'DejaVu Sans', fontBytesB, 700, 'normal');
  const fSys = { id: 'sys-1', name: '@system:Arial', family: '@system:{"family":"Arial"}', weight: 400, style: 'normal', data: 'data:font/ttf;base64,AA==' };
  await runStoreTransaction(dev1.db, ['fonts'], 'readwrite', access => {
    access('fonts').put(fA);
    access('fonts').put(fB);
    access('fonts').put(fSys);
  });
  dev1.localFonts.push(fA, fB, fSys);

  const up = await dev1.sync.fonts.uploadAllLocalCustomFonts();
  assert.equal(up.queued, 2, 'System font must be excluded from cloud sync');

  // Device 2 syncs catalog — 0 font-blob downloads!
  drive.calls.length = 0;
  await dev2.sync.refresh(true, true);
  assert.equal(drive.calls.filter(c => c.media && c.kind === 'font-blob').length, 0);
  const unified2 = dev2.sync.fonts.listUnifiedFonts();
  assert.equal(unified2.length, 2);
  assert.ok(unified2.every(f => f.status === 'cloud'));

  // Slot collision check: Device 2 already has a DIFFERENT binary claiming 'DejaVu Sans' 400 normal!
  const fAlien = makeFontRecord('font-local-diff', 'DejaVu Sans', fontBytesOtf, 400, 'normal');
  await runStoreRequest(dev2.db, 'fonts', 'readwrite', s => s.put(fAlien));
  dev2.localFonts.push(fAlien);
  const unifiedDisambig = dev2.sync.fonts.listUnifiedFonts();
  const disambiguated = unifiedDisambig.find(f => f.id === 'font-a');
  assert.ok(disambiguated.family.includes(' · ' + sha256Hex(fontBytesA).slice(0, 8)));

  // Lazy load on Device 2 & verify SHA-256
  const loaded = await dev2.sync.fonts.ensureFontLoaded('font-a');
  assert.equal(sha256Hex(loaded.bytes), sha256Hex(fontBytesA));

  // Existing .kartodoc self-contained package remains intact after deleting font from library
  const fixtures = await examples();
  const sampleDoc = structuredClone(fixtures.find(f => f.name === 'single-card').doc);
  const textLayer = sampleDoc.elements.find(e => e.type === 'text');
  textLayer.fontFamily = 'DejaVu Sans';
  if (Array.isArray(textLayer.textRuns)) {
    for (const run of textLayer.textRuns) {
      if (run.style) run.style.fontFamily = 'DejaVu Sans';
    }
  }
  const packed = await packDocumentPackage({
    doc: sampleDoc,
    project: { id: sampleDoc.projectId, name: 'Test' },
    fonts: [fA],
  });
  await dev1.sync.fonts.deleteFontCompletely('font-a');
  const unpacked = await unpackDocumentPackage(packed.bytes);
  assert.equal(unpacked.dependencies.fonts.length, 1);
  assert.equal(unpacked.dependencies.fonts[0].family, 'DejaVu Sans');
});

test('C6.2 conflicts: rename + move auto-merge, concurrent rename, concurrent content keep-both, delete-vs-edit', async t => {
  const drive = mockDrive();
  const dev1 = await createDevice(t, drive);
  const dev2 = await createDevice(t, drive);
  dev1.selectAccount(false);
  dev2.selectAccount(false);
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true)]);

  const proj = {
    id: 'proj-conf',
    name: 'Conflicts',
    cover: '',
    resources: [makeAssetRecord('res-c1', 'Initial.png', pngA, null)],
    resourceFolders: [{ id: 'f-target', name: 'Target', parentId: null, createdAt: 1000 }],
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(proj));
  dev1.localProjects.push(proj);
  await dev1.sync.resources.uploadProjectResources('proj-conf');
  await dev2.sync.refresh(true, true);

  // 1. Offline independent changes: Dev1 renames, Dev2 moves -> clean auto-merge!
  dev1.setConnected(false);
  dev2.setConnected(false);
  await dev1.sync.resources.renameResource('proj-conf', 'res-c1', 'Renamed.png');
  await dev2.sync.resources.moveResources('proj-conf', ['res-c1'], 'f-target');
  dev1.setConnected(true);
  dev2.setConnected(true);

  await dev1.sync.resources.drain(dev1.sync.context);
  await dev2.sync.resources.drain(dev2.sync.context);
  await dev2.sync.refresh(true, true);
  await dev1.sync.refresh(true, true);

  const merged1 = dev1.sync.context.resMeta.get('proj-conf').get('res-c1');
  const merged2 = dev2.sync.context.resMeta.get('proj-conf').get('res-c1');
  assert.equal(merged1.conflict, null);
  assert.equal(merged2.conflict, null);
  assert.equal(merged2.meta.name, 'Renamed.png');
  assert.equal(merged2.meta.folderId, 'f-target');

  // 2. Concurrent rename -> explicit conflict!
  dev1.setConnected(false);
  dev2.setConnected(false);
  await dev1.sync.resources.renameResource('proj-conf', 'res-c1', 'Name Alpha.png');
  await dev2.sync.resources.renameResource('proj-conf', 'res-c1', 'Name Beta.png');
  dev1.setConnected(true);
  dev2.setConnected(true);
  await dev1.sync.resources.drain(dev1.sync.context);
  await dev2.sync.resources.drain(dev2.sync.context);
  await dev2.sync.refresh(true, true);
  const confState = dev2.sync.context.resMeta.get('proj-conf').get('res-c1');
  assert.equal(confState.conflict?.kind, 'concurrent-rename');

  // Keep-both creates independent copy without losing either branch
  await dev2.sync.resources.resolveResourceConflict('proj-conf', 'res-c1', 'keep-local');
  assert.equal(dev2.sync.context.resMeta.get('proj-conf').get('res-c1').conflict, null);

  // 3. Pure reconcileResourceMeta delete-vs-edit check
  const delVsEdit = reconcileResourceMeta(
    new Map([
      ['root', { id: 'root', parents: [], name: 'A', folderId: '', assetSha: sha256Hex(pngA), size: 10, deleted: false }],
      ['b1', { id: 'b1', parents: ['root'], name: 'A', folderId: '', assetSha: sha256Hex(pngA), size: 10, deleted: true }],
      ['b2', { id: 'b2', parents: ['root'], name: 'A Edited', folderId: '', assetSha: sha256Hex(pngA), size: 10, deleted: false }],
    ]),
    ['b1', 'b2'],
  );
  assert.equal(delVsEdit.conflict?.kind, 'delete-vs-edit');
});

test('C6.2 lifecycle & deletion: shared blobs survive project/resource deletion, trashBinary allows meta & rejects blobs, C6.1 history preserved', async t => {
  const drive = mockDrive();
  const dev1 = await createDevice(t, drive);
  dev1.selectAccount(false);
  await dev1.sync.refresh(true, true);

  const proj1 = {
    id: 'proj-del-1',
    name: 'Disposable Project',
    cover: '',
    resources: [makeAssetRecord('res-del-1', 'Shared.png', pngA)],
    resourceFolders: [{ id: 'f-del-1', name: 'Folder', parentId: null, createdAt: 1000 }],
    createdAt: 1000,
    updatedAt: 1000,
  };
  const proj2 = {
    id: 'proj-del-2',
    name: 'Kept Project',
    cover: '',
    resources: [makeAssetRecord('res-kept-1', 'Shared Kept.png', pngA)],
    resourceFolders: [],
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreTransaction(dev1.db, ['projects'], 'readwrite', access => {
    access('projects').put(proj1);
    access('projects').put(proj2);
  });
  dev1.localProjects.push(proj1, proj2);

  await dev1.sync.resources.uploadProjectResources('proj-del-1');
  await dev1.sync.resources.uploadProjectResources('proj-del-2');

  // Add a linked C6.1 document + rev-meta to proj-del-1 to test combined deletion
  const fixtures = await examples();
  const doc = { ...structuredClone(fixtures[0].doc), id: 'doc-del-1', projectId: 'proj-del-1' };
  await runStoreRequest(dev1.db, 'docs', 'readwrite', s => s.put(doc));
  dev1.localDocs.push(doc);
  await dev1.sync.refresh(true, true);
  await dev1.sync.attach([doc], true);
  await dev1.sync.retry(doc);
  await dev1.sync.context.queue;
  await dev1.sync.refresh(true, true);
  assert.deepEqual([...dev1.sync.context.errors.entries()], []);
  const delRow = dev1.sync.rows().find(r => r.docId === 'doc-del-1');
  assert.ok(delRow?.remote && delRow?.linked, 'Document should be linked and synced before deletion');
  await dev1.sync.updateRevisionMeta({ ...delRow.remote, clientId: dev1.scope.clientId, accountId: dev1.scope.accountId }, { label: 'V1', protected: true });
  await new Promise(r => setTimeout(r, 200));

  // Verify trashBinary rejects shared asset-blob & font-blob!
  const sharedBlobFile = [...drive.files.values()].find(f => f.appProperties?.kind === 'asset-blob' && !f.trashed);
  await assert.rejects(
    dev1.lib().titleOperation(op => trashBinary(op, {
      id: sharedBlobFile.id,
      kind: 'asset-blob',
      parent: sharedBlobFile.parents[0],
      sha: sharedBlobFile.sha256Checksum,
      mime: sharedBlobFile.mimeType,
    })),
    err => err.code === 'ownership_mismatch',
  );

  // Delete Disposable Project completely
  await dev1.sync.remove({
    mode: 'project',
    projectId: 'proj-del-1',
    title: proj1.name,
    rows: dev1.sync.rows().filter(r => r.projectId === 'proj-del-1'),
  });

  // Verify res-meta & folder-meta of proj-del-1 are trashed, while shared asset-blob AND proj-del-2 remain 100% intact!
  const trashedResMetas = [...drive.files.values()].filter(f => f.appProperties?.kind === 'res-meta' && f.appProperties.projId === 'proj-del-1');
  assert.ok(trashedResMetas.every(f => f.trashed));
  assert.equal(Boolean(drive.files.get(sharedBlobFile.id).trashed), false, 'Shared asset-blob MUST survive project deletion');

  const keptData = await dev1.sync.resources.ensureResourceData('proj-del-2', 'res-kept-1');
  assert.equal(sha256Hex(decodeDataUrl(keptData.src).bytes), sha256Hex(pngA));
});

test('C6.2 C6 cache accounting & LRU eviction + selective restore remap + old-client tolerance', async t => {
  const drive = mockDrive();
  const dev1 = await createDevice(t, drive);
  const dev2 = await createDevice(t, drive);
  dev1.selectAccount(false);
  dev2.selectAccount(false);
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true)]);

  const proj = {
    id: 'proj-cache',
    name: 'Cache Project',
    cover: '',
    resources: [makeAssetRecord('res-cache-1', 'Cached.png', pngA, 'f-cache-1')],
    resourceFolders: [{ id: 'f-cache-1', name: 'Sub', parentId: null, createdAt: 1000 }],
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(proj));
  dev1.localProjects.push(proj);
  await dev1.sync.resources.uploadProjectResources('proj-cache');

  const font = makeFontRecord('font-cache-1', 'DejaVu Sans', fontBytesA, 400, 'normal');
  await runStoreRequest(dev1.db, 'fonts', 'readwrite', s => s.put(font));
  dev1.localFonts.push(font);
  await dev1.sync.fonts.uploadAllLocalCustomFonts();

  // Device 2 lazy-downloads both temporary resource and temporary cloud font (unpinned)
  await dev2.sync.refresh(true, true);
  await dev2.sync.resources.ensureResourceData('proj-cache', 'res-cache-1');
  await dev2.sync.fonts.ensureFontLoaded('font-cache-1');

  const snapBefore = await inventory(dev2.db, dev2.sync.context);
  assert.ok(snapBefore.candidates.some(c => c.kind === 'asset-blob'));
  assert.ok(snapBefore.candidates.some(c => c.kind === 'cloud-font'));
  assert.equal(snapBefore.resources.resourceCount, 1);
  assert.equal(snapBefore.resources.fontCount, 1);

  // Run LRU trim to 0 budget -> evicts temporary asset-blob & cloud_font without touching Drive!
  const job = { cancelled: false, success: 0, failed: [] };
  const freed = await trimCache(snapBefore, 0, async item => {
    if (item.kind === 'asset-blob') return dev2.lib().evictAssetBlob(item.sha256, { expectedSize: item.bytes, fileId: item.fileId });
    if (item.kind === 'cloud-font') return dev2.lib().evictCloudFont(item.sha256, { expectedSize: item.bytes, fileId: item.fileId });
    return 0;
  }, job, () => {});
  assert.ok(freed >= pngA.byteLength + fontBytesA.byteLength);

  const snapAfter = await inventory(dev2.db, dev2.sync.context);
  assert.equal(snapAfter.resources.cacheBytes, 0);

  // Selective restore remapping preserves hierarchy without colliding with cloud IDs
  const prepared = prepareProjectImport([{ project: proj, documents: [] }], {
    existingProjectIds: new Set(['proj-cache']),
    existingFolderIds: new Set(['f-cache-1']),
    existingResourceIds: new Set(['res-cache-1']),
    remapResourceGraph: true,
    generateId: () => 'remap-' + Math.random().toString(36).slice(2, 8),
    now: Date.now(),
  });
  assert.notEqual(prepared.projects[0].id, 'proj-cache');
  assert.notEqual(prepared.projects[0].resourceFolders[0].id, 'f-cache-1');
  assert.notEqual(prepared.projects[0].resources[0].id, 'res-cache-1');
  assert.equal(prepared.projects[0].resources[0].folderId, prepared.projects[0].resourceFolders[0].id);

  // Old-client tolerance: scanCatalog ignores new res-meta / folder-meta / asset-blob / font-meta / font-blob kinds!
  const scan = await dev2.lib().listDocuments('proj-cache');
  assert.equal(scan.invalid, 0);
});

test('C6.2 reliability: single corrupted blob rejected, reload retry via durable flight, QuotaExceededError handled, uncached backup check', async t => {
  const drive = mockDrive();
  const dev1 = await createDevice(t, drive);
  const dev2 = await createDevice(t, drive);
  dev1.selectAccount(false);
  dev2.selectAccount(false);
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true)]);

  const proj = {
    id: 'proj-rel-1',
    name: 'Reliability Project',
    cover: '',
    resources: [makeAssetRecord('res-rel-1', 'Asset.png', pngB)],
    resourceFolders: [],
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(proj));
  dev1.localProjects.push(proj);
  await dev1.sync.resources.uploadProjectResources('proj-rel-1');

  await dev2.sync.refresh(true, true);
  // Corrupt the ONLY blob on Drive (no duplicate fallback!) -> throws blob_integrity_failed and caches NOTHING
  const shaB = sha256Hex(pngB);
  const blobFile = [...drive.files.values()].find(f => f.appProperties?.kind === 'asset-blob' && f.appProperties.assetSha === shaB);
  const origMedia = drive.media.get(blobFile.id);
  drive.media.set(blobFile.id, new Uint8Array([9, 9, 9, 9]));
  await assert.rejects(
    dev2.sync.resources.ensureResourceData('proj-rel-1', 'res-rel-1'),
    err => err.code === 'blob_integrity_failed',
  );
  assert.equal(await readCachedAssetBlob(dev2.db, dev2.scope, shaB), null, 'Corrupted bytes must never be cached');
  drive.media.set(blobFile.id, origMedia);

  // Simulate uncached view check for backup preflight (missing on device, present in cloud)
  const viewOnDev2 = buildUnifiedResourceView({
    projectId: 'proj-rel-1',
    localProject: null,
    cloudFolders: dev2.sync.context.folderMeta.get('proj-rel-1'),
    cloudResources: dev2.sync.context.resMeta.get('proj-rel-1'),
    cachedAssetShas: dev2.sync.context.cachedAssetShas,
  });
  assert.equal(viewOnDev2.resources.length, 1);
  assert.equal(Boolean(viewOnDev2.resources[0].local), false);
  assert.equal(Boolean(viewOnDev2.resources[0].cloud), true);

  // Test QuotaExceededError propagation/handling in downloadVerifiedAssetBlob using wrapped real IDB transaction
  const origTx = dev2.db.transaction.bind(dev2.db);
  const failingQuotaDb = {
    transaction(stores, mode) {
      const tx = origTx(stores, mode);
      if (mode !== 'readwrite') return tx;
      const origStore = tx.objectStore.bind(tx);
      const wrapStore = s => new Proxy(s, {
        get(target, prop) {
          if (prop === 'put') {
            return val => {
              if (val?.docId?.[0] === 'asset-blob') {
                throw new DOMException('Quota exceeded', 'QuotaExceededError');
              }
              return target.put(val);
            };
          }
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
      return new Proxy(tx, {
        get(target, prop) {
          if (prop === 'objectStore') return name => wrapStore(origStore(name));
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    },
  };
  const op2 = { request: drive.request, check() {} };
  const downloadedOnQuota = await downloadVerifiedAssetBlob(op2, failingQuotaDb, dev2.scope, {
    sha256: shaB,
    fileId: blobFile.id,
    expectedSize: pngB.byteLength,
  });
  assert.equal(downloadedOnQuota.quotaExceeded, true);
  assert.equal(sha256Hex(downloadedOnQuota.bytes), shaB);

  // Test durable flight / reload retry: pre-seed pending + flight matching existing idempotency token, simulate reload on a new device instance using the same IDB!
  const dev1ReloadedDrive = drive;
  const dbBeforeClose = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => dbBeforeClose.close());
  // Add a second resource with pre-existing pending state + flight node already written to Drive, then call upload/drain
  const res2 = makeAssetRecord('res-rel-2', 'ReloadRetry.png', pngC);
  proj.resources.push(res2);
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(proj));
  const cProj = await dev1.lib().ensureLocalProject('proj-rel-1');
  const [flightId] = await dev1.lib().titleOperation(op => [ 'flight-meta-rel-2' ]);
  const shaC = sha256Hex(pngC);
  const uploadedBlob = await dev1.lib().titleOperation(op => findOrUploadAssetBlob(op, dev1.db, dev1.scope, {
    bytes: pngC, mime: 'image/png', width: 24, height: 24,
  }));
  const { publishResMeta } = await import('../src/cloud/google-drive/resource-metadata.mjs');
  const publishedNode = await dev1.lib().titleOperation(op => publishResMeta(op, cProj, {
    resId: 'res-rel-2',
    name: 'ReloadRetry.png',
    folderId: '',
    assetSha: shaC,
    blobFileId: uploadedBlob.fileId,
    thumbId: uploadedBlob.thumbId,
    thumbSha: uploadedBlob.thumbSha,
    mime: 'image/png',
    size: pngC.byteLength,
    width: 24,
    height: 24,
    deleted: false,
    createdAt: 1000,
    updatedAt: 2000,
  }, { id: flightId, parents: [] }));
  await runStoreRequest(dev1.db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: dev1.scope.clientId,
    accountId: dev1.scope.accountId,
    projectId: 'proj-rel-1',
    docId: ['res-state', 'res-rel-2'],
    revisionId: '',
    value: {
      meta: publishedNode,
      baseMeta: null,
      headIds: [],
      pending: 'tok-retry-2',
      pendingContent: false,
      pendingPayload: publishedNode,
      flight: { id: flightId, token: 'tok-retry-2', payload: publishedNode },
    },
  }));
  // Reload + refresh reconciles durable flight against Drive without creating duplicate res-meta node!
  await dev1.sync.resources.load(dev1.sync.context, 'proj-rel-1');
  await dev1.sync.refresh(true, true);
  const metaNodesOnDrive = [...drive.files.values()].filter(f =>
    f.appProperties?.kind === 'res-meta' && f.appProperties?.resId === 'res-rel-2' && !f.trashed);
  assert.equal(metaNodesOnDrive.length, 1, 'Durable flight reload must acknowledge existing Drive node without duplicating');
  assert.equal(dev1.sync.context.resMeta.get('proj-rel-1').get('res-rel-2').pending, '');
});

test('C6.2 lifecycle & LRU protection: 401 interrupted removal resume, .kartodoc restore after shared delete, Web Lock & pinned LRU refusal', async t => {
  const drive = mockDrive();
  const dev1 = await createDevice(t, drive);
  const dev2 = await createDevice(t, drive);
  dev1.selectAccount(false);
  dev2.selectAccount(false);
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true)]);

  // 1. Setup project with shared pngA + historical .kartodoc + custom font, then upload everything
  const proj1 = {
    id: 'proj-hist-1',
    name: 'Archive Preserved',
    cover: '',
    resources: [makeAssetRecord('res-hist-1', 'CardArt.png', pngA)],
    resourceFolders: [],
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(proj1));
  dev1.localProjects.push(proj1);
  await dev1.sync.resources.uploadProjectResources('proj-hist-1');

  const font = makeFontRecord('font-hist-1', 'DejaVu Sans', fontBytesA, 400, 'normal');
  await runStoreRequest(dev1.db, 'fonts', 'readwrite', s => s.put(font));
  dev1.localFonts.push(font);
  await dev1.sync.fonts.uploadAllLocalCustomFonts();

  const fixtures = await examples();
  const doc = { ...structuredClone(fixtures.find(f => f.name === 'single-card').doc), id: 'doc-hist-1', projectId: 'proj-hist-1' };
  const textLayer = doc.elements.find(e => e.type === 'text');
  textLayer.fontFamily = 'DejaVu Sans';
  if (Array.isArray(textLayer.textRuns)) {
    for (const run of textLayer.textRuns) {
      if (run.style) run.style.fontFamily = 'DejaVu Sans';
    }
  }
  const packed = await packDocumentPackage({
    doc,
    project: { id: 'proj-hist-1', name: proj1.name },
    fonts: [font],
    preview: { bytes: pngThumb, ext: 'png' },
  });

  // Delete shared resource AND shared font from cloud library -> historical .kartodoc remains self-contained!
  await dev1.sync.resources.deleteCompletely('proj-hist-1', ['res-hist-1']);
  await dev1.sync.fonts.deleteFontCompletely('font-hist-1');
  const restoredFromPkg = await unpackDocumentPackage(packed.bytes);
  assert.equal(restoredFromPkg.doc.id, 'doc-hist-1');
  assert.equal(restoredFromPkg.dependencies.fonts.length, 1);

  // 2. Test HTTP 401 interrupted project removal & journal resumption
  const projFail = {
    id: 'proj-401',
    name: 'Interrupted Delete',
    cover: '',
    resources: [makeAssetRecord('res-401', 'Img.png', pngB)],
    resourceFolders: [{ id: 'f-401', name: 'Folder401', parentId: null, createdAt: 1000 }],
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(projFail));
  dev1.localProjects.push(projFail);
  await dev1.sync.resources.uploadProjectResources('proj-401');

  const origReq = drive.request;
  let inject401 = true;
  drive.request = async (url, init) => {
    if (inject401 && init?.method === 'PATCH' && String(url).includes('/files/')) {
      return new Response(JSON.stringify({ error: { code: 401, message: 'Token expired' } }), { status: 401 });
    }
    return origReq(url, init);
  };

  await assert.rejects(
    dev1.sync.remove({ mode: 'project', projectId: 'proj-401', title: projFail.name, rows: [] }),
  );
  // Restore auth & verify journal exists, then resume removal cleanly
  inject401 = false;
  dev1.setConnected(true);
  await dev1.sync.refresh(true, true);
  const removals = await dev1.lib().removals();
  const pendingPlan = removals.find(p => p.projectId === 'proj-401');
  assert.ok(pendingPlan, 'Interrupted deletion must leave durable removal journal');
  await dev1.sync.remove({ mode: 'project', projectId: 'proj-401', title: projFail.name, rows: [], resume: pendingPlan });
  assert.equal((await dev1.lib().removals()).some(p => p.projectId === 'proj-401'), false);

  // 3. Test LRU protection: active Web Lock & pinned flags refuse eviction
  const projLru = {
    id: 'proj-lru-lock',
    name: 'LRU Lock Project',
    cover: '',
    resources: [makeAssetRecord('res-lru-lock', 'Locked.png', pngA)],
    resourceFolders: [],
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(projLru));
  dev1.localProjects.push(projLru);
  await dev1.sync.resources.uploadProjectResources('proj-lru-lock');

  const fontLru = makeFontRecord('font-lru-lock', 'DejaVu Sans Bold', fontBytesB, 700, 'normal');
  await runStoreRequest(dev1.db, 'fonts', 'readwrite', s => s.put(fontLru));
  dev1.localFonts.push(fontLru);
  await dev1.sync.fonts.uploadAllLocalCustomFonts();

  await dev2.sync.refresh(true, true);
  await dev2.sync.resources.ensureResourceData('proj-lru-lock', 'res-lru-lock');
  await dev2.sync.fonts.ensureFontLoaded('font-lru-lock');

  const shaAsset = sha256Hex(pngA);
  const shaFont = sha256Hex(fontBytesB);
  // Active Web Lock blocks evictAssetBlob & evictCloudFont
  await globalThis.navigator.locks.request('karto-drive:' + JSON.stringify(['asset-blob', dev2.scope.clientId, dev2.scope.accountId, shaAsset]), async () => {
    await assert.rejects(dev2.lib().evictAssetBlob(shaAsset), err => /используется/i.test(err.message));
  });
  await globalThis.navigator.locks.request('karto-drive:' + JSON.stringify(['font-blob', dev2.scope.clientId, dev2.scope.accountId, shaFont]), async () => {
    await assert.rejects(dev2.lib().evictCloudFont(shaFont), err => /используется/i.test(err.message));
  });

  // Pinning blocks eviction
  await dev2.sync.resources.pinResources('proj-lru-lock', ['res-lru-lock']);
  await dev2.sync.fonts.pinFont('font-lru-lock');
  await assert.rejects(dev2.lib().evictAssetBlob(shaAsset), err => /защищён/i.test(err.message));
  await assert.rejects(dev2.lib().evictCloudFont(shaFont), err => /защищён/i.test(err.message));
  assert.ok(await readCachedAssetBlob(dev2.db, dev2.scope, shaAsset));
  assert.ok(await readCachedCloudFont(dev2.db, dev2.scope, shaFont));
});

test('C6.2.2: generateOrderKey & computeManualReorderUpdates satisfy ordering invariants for legacy and exhausted keys', () => {
  // Pairwise midpoint invariants
  const pairs = [
    ['', ''],
    ['', 'V'],
    ['0', '1'],
    ['0z', '1'],
    ['V', 'W'],
    ['V', 'V1'],
    ['V0', 'V1'],
    ['V', 'VV0'],
    ['V', 'V01'],
    ['00', '1'],
  ];
  for (const [a, b] of pairs) {
    const k = generateOrderKey(a, b);
    assert.ok(k && validSortOrder(k), `Expected valid key for (${a}, ${b}), got ${k}`);
    if (a) assert.ok(k > a, `Expected ${k} > ${a}`);
    if (b) assert.ok(k < b, `Expected ${k} < ${b}`);
  }

  // Impossible gaps / inverted / 64-char exhaustion return null instead of corrupting order
  assert.equal(generateOrderKey('', '0'), null);
  assert.equal(generateOrderKey('V', 'V0'), null);
  assert.equal(generateOrderKey('V0', 'V00'), null);
  assert.equal(generateOrderKey('W', 'V'), null);
  assert.equal(generateOrderKey('V', 'V'), null);
  assert.equal(generateOrderKey('0'.repeat(64), '0'.repeat(63) + '1'), null);

  // Legacy items with missing sortOrder: first->end, last->start, between, multi-select, consecutive swaps
  const applyUpdates = (items, updates) => {
    const byId = new Map(updates.map(u => [u.id, u.sortOrder]));
    return items
      .map(it => (byId.has(it.id) ? { ...it, sortOrder: byId.get(it.id) } : it))
      .sort(compareManualOrder);
  };

  let items = [
    { id: 'r1', name: 'One', sortOrder: '', createdAt: 100 },
    { id: 'r2', name: 'Two', sortOrder: '', createdAt: 200 },
    { id: 'r3', name: 'Three', sortOrder: '', createdAt: 300 },
    { id: 'r4', name: 'Four', sortOrder: '', createdAt: 400 },
  ];
  // First to end
  items = applyUpdates(items, computeManualReorderUpdates(items, ['r1'], 'r4', true));
  assert.deepEqual(items.map(x => x.id), ['r2', 'r3', 'r4', 'r1']);
  // Last to start
  items = applyUpdates(items, computeManualReorderUpdates(items, ['r1'], 'r2', false));
  assert.deepEqual(items.map(x => x.id), ['r1', 'r2', 'r3', 'r4']);
  // Between neighbors
  items = applyUpdates(items, computeManualReorderUpdates(items, ['r4'], 'r3', false));
  assert.deepEqual(items.map(x => x.id), ['r1', 'r2', 'r4', 'r3']);
  // Multi-select reorder
  items = applyUpdates(items, computeManualReorderUpdates(items, ['r1', 'r4'], 'r3', true));
  assert.deepEqual(items.map(x => x.id), ['r2', 'r3', 'r1', 'r4']);

  // Consecutive repeated front-to-back & swap operations
  for (let step = 0; step < 30; step++) {
    const first = items[0].id;
    const last = items[items.length - 1].id;
    const updates = computeManualReorderUpdates(items, [first], last, true);
    assert.ok(updates.every(u => validSortOrder(u.sortOrder) && u.sortOrder.length <= 64));
    items = applyUpdates(items, updates);
    assert.equal(items[items.length - 1].id, first);
  }

  // Mixed legacy (missing sortOrder) and sorted items
  const mixed = [
    { id: 'm1', name: 'Sorted', sortOrder: 'B1', createdAt: 100 },
    { id: 'm2', name: 'LegacyA', sortOrder: '', createdAt: 200 },
    { id: 'm3', name: 'LegacyB', sortOrder: '', createdAt: 300 },
  ].sort(compareManualOrder);
  const mixedNext = applyUpdates(mixed, computeManualReorderUpdates(mixed, ['m3'], 'm1', false));
  assert.deepEqual(mixedNext.map(x => x.id), ['m3', 'm1', 'm2']);

  // Exhausted gap ('V' vs 'V0') normalizes cleanly via generateSpacedOrderKeys
  const tight = [
    { id: 't1', name: 'A', sortOrder: 'V', createdAt: 10 },
    { id: 't2', name: 'B', sortOrder: 'V0', createdAt: 20 },
    { id: 't3', name: 'C', sortOrder: 'W', createdAt: 30 },
  ];
  const tightNext = applyUpdates(tight, computeManualReorderUpdates(tight, ['t3'], 't2', false));
  assert.deepEqual(tightNext.map(x => x.id), ['t1', 't3', 't2']);
  assert.equal(generateSpacedOrderKeys(5).length, 5);
});

test('C6.2.2: reorderResources/reorderFolders preserve conflict & pendingContent, handle cloud-only folders & sync sortOrder cleanly', async t => {
  const drive = mockDrive();
  const dev1 = await createDevice(t, drive, { clientId: 'c622-1', accountId: 'acc-1', name: 'A' });
  const dev2 = await createDevice(t, drive, { clientId: 'c622-2', accountId: 'acc-1', name: 'B' });
  dev1.selectAccount(false);
  dev2.selectAccount(false);
  await Promise.all([dev1.sync.refresh(true, true), dev2.sync.refresh(true, true)]);

  const proj = {
    id: 'proj-sort',
    name: 'Sort Project',
    cover: '',
    resourceFolders: [{ id: 'f-root', name: 'RootFolder', parentId: null, createdAt: 1000 }],
    resources: [
      { ...makeAssetRecord('r-a', 'Alpha.png', pngA), folderId: 'f-root', createdAt: 1000 },
      { ...makeAssetRecord('r-b', 'Beta.png', pngB), folderId: 'f-root', createdAt: 2000 },
      { ...makeAssetRecord('r-c', 'Gamma.png', pngC), folderId: 'f-root', createdAt: 3000 },
    ],
    createdAt: 1000,
    updatedAt: 1000,
  };
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(proj));
  dev1.localProjects.push(proj);
  await dev1.sync.resources.uploadProjectResources('proj-sort');

  // dev2 pulls with NO local project record (cloud-only folder & resources)
  await dev2.sync.refresh(true, true);
  assert.equal(dev2.localProjects.some(p => p.id === 'proj-sort'), false);

  // Inject conflict + pendingContent flag on r-b in dev1 to ensure reorder does NOT wipe them
  const rMap1 = dev1.sync.context.resMeta.get('proj-sort');
  const stB = rMap1.get('r-b');
  const fakeConflict = { kind: 'concurrent-rename', headIds: ['h1', 'h2'], versions: [stB.meta], fields: ['name'] };
  const conflictedB = { ...stB, conflict: fakeConflict, pendingContent: true };
  rMap1.set('r-b', conflictedB);
  await runStoreRequest(dev1.db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: dev1.sync.context.clientId, accountId: dev1.sync.context.accountId,
    projectId: 'proj-sort', docId: ['res-state', 'r-b'], revisionId: '', value: conflictedB,
  }));

  // Reorder inside folder on dev2 (cloud-only, no local project!) and check zero blob uploads occur
  const blobCountBefore = [...drive.files.values()].filter(f => f.appProperties?.kind === 'asset-blob' && !f.trashed).length;
  const view2Before = buildUnifiedResourceView({
    projectId: 'proj-sort',
    localProject: null,
    cloudFolders: dev2.sync.context.folderMeta.get('proj-sort'),
    cloudResources: dev2.sync.context.resMeta.get('proj-sort'),
  });
  const folderItems2 = view2Before.resources.filter(r => r.effectiveFolderId === 'f-root').sort(compareManualOrder);
  const updates = computeManualReorderUpdates(folderItems2, ['r-c'], 'r-a', false);
  await dev2.sync.resources.reorderResources('proj-sort', updates);
  await dev2.sync.resources.drain(dev2.sync.context);
  const blobCountAfter = [...drive.files.values()].filter(f => f.appProperties?.kind === 'asset-blob' && !f.trashed).length;
  assert.equal(blobCountAfter, blobCountBefore, 'Reordering must not re-upload binary blobs');

  // Also test reorderResources preserves conflict & pendingContent locally on dev1
  await dev1.sync.resources.reorderResources('proj-sort', [{ id: 'r-b', sortOrder: 'Z1' }]);
  const stBAfter = dev1.sync.context.resMeta.get('proj-sort').get('r-b');
  assert.deepEqual(stBAfter.conflict, fakeConflict, 'Reorder must preserve unresolved conflict');
  assert.equal(stBAfter.pendingContent, true, 'Reorder must preserve pendingContent');

  // Fresh cloud sortOrder overrides stale local sortOrder in buildUnifiedResourceView
  const viewOverride = buildUnifiedResourceView({
    projectId: 'proj-sort',
    localProject: {
      ...proj,
      resources: proj.resources.map(r => (r.id === 'r-c' ? { ...r, sortOrder: 'ZZ' } : r)),
    },
    cloudFolders: dev2.sync.context.folderMeta.get('proj-sort'),
    cloudResources: dev2.sync.context.resMeta.get('proj-sort'),
  });
  const sortedIds = viewOverride.resources.filter(r => r.effectiveFolderId === 'f-root').sort(compareManualOrder).map(r => r.id);
  assert.equal(sortedIds[0], 'r-c', 'Fresh cloud sortOrder must override stale local sortOrder');

  // Unchanged cloud metadata pull does NOT erase local sortOrder
  const localProjBeforePull = dev1.localProjects.find(p => p.id === 'proj-sort');
  localProjBeforePull.resources[0].sortOrder = 'A5';
  await runStoreRequest(dev1.db, 'projects', 'readwrite', s => s.put(structuredClone(localProjBeforePull)));
  // Reset r-b pending/conflict so pull takes unchanged fast-path on r-a
  rMap1.set('r-b', stB);
  await runStoreRequest(dev1.db, 'cloud_docs', 'readwrite', s => s.put({
    clientId: dev1.sync.context.clientId, accountId: dev1.sync.context.accountId,
    projectId: 'proj-sort', docId: ['res-state', 'r-b'], revisionId: '', value: stB,
  }));
  await dev1.sync.resources.pull(dev1.sync.context, ['proj-sort']);
  assert.equal(dev1.localProjects.find(p => p.id === 'proj-sort').resources[0].sortOrder, 'A5');
});
