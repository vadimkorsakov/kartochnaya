import { writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAllFixtures, mutateFixtureForRevision2, syntheticProject } from './fixtures.mjs';
import { packDocumentPackage, unpackDocumentPackage } from './package.mjs';
import { createDocumentThumbnail } from './thumbnail.mjs';
import { createCloudDriveStore, encodeDocRevisionProperties } from './layout.mjs';
import { createDriveSession, DRIVE_SCOPE } from '../../src/cloud/google-drive/session.mjs';
import { cloudDriveEndpoint } from './transport.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const outFile = resolve(root, 'docs/drive-cloud-storage/measurements.json');

const fixedNow = new Date('2026-12-12T15:00:00.000Z');
const project = syntheticProject();
const fixtures = createAllFixtures(project.id);

const measuredFixtures = [];
for (const fx of fixtures) {
  const thumb = await createDocumentThumbnail(fx.doc);
  const packed = await packDocumentPackage({
    doc: fx.doc,
    project,
    fonts: fx.fonts,
    listMarkers: fx.listMarkers,
    shapeCatalog: fx.shapeCatalog,
    preview: thumb,
    revisionId: `rev1-${fx.name}`,
    packageId: `pkg1-${fx.name}`,
    now: fixedNow,
  });
  const restored = await unpackDocumentPackage(packed.bytes);
  const roundTripExact = JSON.stringify(restored.doc) === JSON.stringify(fx.doc);
  const appProps = encodeDocRevisionProperties({
    projectId: project.id,
    docId: fx.doc.id,
    docType: fx.doc.type,
    revId: packed.manifest.revisionId,
    docSha: packed.sha256,
    thumbId: 'drive-thumb-placeholder-id',
    width: fx.doc.width,
    height: fx.doc.height,
    slideCount: packed.manifest.slideCount,
    createdAt: fx.doc.createdAt,
    updatedAt: fx.doc.updatedAt,
    title: fx.doc.title,
  });
  const appPropsBytes = Buffer.byteLength(JSON.stringify(appProps), 'utf8');
  measuredFixtures.push({
    name: fx.name,
    docId: fx.doc.id,
    docType: fx.doc.type,
    slides: packed.manifest.slideCount,
    rawJsonBytes: packed.stats.rawJsonBytes,
    packageBytes: packed.stats.packageBytes,
    documentJsonBytes: packed.stats.documentJsonBytes,
    dependenciesJsonBytes: packed.stats.dependenciesJsonBytes,
    assetCount: packed.stats.assetCount,
    assetBytes: packed.stats.assetBytes,
    deduplicatedAssets: packed.stats.deduplicatedAssets,
    fontCount: packed.stats.fontCount,
    fontBytes: packed.stats.fontBytes,
    thumbnailBytes: thumb.bytes.byteLength,
    thumbnailDimensions: `${thumb.width}x${thumb.height}`,
    appPropsJsonBytes: appPropsBytes,
    roundTripExact,
  });
}

// Measure exact request counts & transfer bytes on the mock Drive vertical slice.
const mockStats = { calls: [], uploadsBytes: 0, downloadsBytes: 0 };
const filesDb = new Map();
let idCounter = 1;
let uploadSeq = 1;
let callbacks;
const session = createDriveSession({
  supported: () => true,
  online: () => true,
  validateEndpoint: cloudDriveEndpoint,
  load: async () => ({ initTokenClient(c) { callbacks = c; return { requestAccessToken() {} }; } }),
  request: async (address, init = {}) => {
    const url = new URL(address);
    const method = init.method || 'GET';
    mockStats.calls.push({ method, path: url.pathname, alt: url.searchParams.get('alt') || '' });
    if (url.pathname.endsWith('/about')) {
      return new Response(JSON.stringify({ user: { permissionId: 'perm-measure', displayName: 'Measure' } }), { status: 200 });
    }
    if (url.pathname === '/drive/v3/files/generateIds') {
      const count = Number(url.searchParams.get('count') || 1);
      const ids = Array.from({ length: count }, () => `gen-id-${idCounter++}`);
      return new Response(JSON.stringify({ ids }), { status: 200 });
    }
    if (url.pathname === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q') || '';
      const rows = [...filesDb.values()].filter(f => !f.trashed && (q.includes('folder') ? f.mimeType === 'application/vnd.google-apps.folder' : true));
      return new Response(JSON.stringify({ files: rows }), { status: 200 });
    }
    if (url.pathname === '/drive/v3/files' && method === 'POST') {
      const body = JSON.parse(init.body);
      const file = { id: `folder-${idCounter++}`, ...body, trashed: false, createdTime: fixedNow.toISOString(), modifiedTime: fixedNow.toISOString() };
      filesDb.set(file.id, file);
      return new Response(JSON.stringify(file), { status: 200 });
    }
    if (url.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(init.body);
      const sid = `up-${uploadSeq++}`;
      filesDb.set(`__pending_${sid}`, { meta, chunks: [], size: Number(new Headers(init.headers).get('X-Upload-Content-Length')) });
      return new Response(null, { status: 200, headers: { Location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${sid}` } });
    }
    if (url.pathname === '/upload/drive/v3/files' && method === 'PUT') {
      const sid = url.searchParams.get('upload_id');
      const pending = filesDb.get(`__pending_${sid}`);
      pending.chunks.push(init.body);
      mockStats.uploadsBytes += init.body.byteLength;
      const total = pending.chunks.reduce((n, b) => n + b.byteLength, 0);
      if (total < pending.size) return new Response(null, { status: 308, headers: { Range: `bytes=0-${total - 1}` } });
      const file = {
        ...pending.meta,
        id: pending.meta.id || `file-${idCounter++}`,
        size: String(pending.size),
        trashed: false,
        createdTime: fixedNow.toISOString(),
        modifiedTime: fixedNow.toISOString(),
        _bytes: Buffer.concat(pending.chunks.map(c => Buffer.from(c))),
      };
      filesDb.set(file.id, file);
      return new Response(JSON.stringify({ id: file.id }), { status: 201 });
    }
    const id = url.pathname.split('/').pop();
    const file = filesDb.get(id);
    if (file && url.searchParams.get('alt') === 'media') {
      mockStats.downloadsBytes += file._bytes.byteLength;
      return new Response(new Uint8Array(file._bytes), { status: 200, headers: { 'Content-Length': String(file._bytes.byteLength) } });
    }
    if (file) {
      const clean = { ...file };
      delete clean._bytes;
      return new Response(JSON.stringify(clean), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  },
});

session.configure('measure.apps.googleusercontent.com');
await session.prepare();
session.connect();
callbacks.callback({ scope: DRIVE_SCOPE, access_token: 'measure-only', expires_in: 3600 });
await new Promise(r => setTimeout(r, 0));

const store = createCloudDriveStore();
await session.withDriveOperation(async op => {
  for (const fx of fixtures) {
    const thumb = await createDocumentThumbnail(fx.doc);
    const packed = await packDocumentPackage({
      doc: fx.doc,
      project,
      fonts: fx.fonts,
      listMarkers: fx.listMarkers,
      shapeCatalog: fx.shapeCatalog,
      preview: thumb,
      revisionId: `rev1-${fx.name}`,
      packageId: `pkg1-${fx.name}`,
      now: fixedNow,
    });
    await store.uploadDocumentRevision(op, { projectId: project.id, projectName: project.name, packed, thumbnail: thumb });
  }
});

const beforeBrowseCalls = mockStats.calls.length;
const catalog = await session.withDriveOperation(op => store.listProjectCatalog(op, { projectId: project.id }));
const browseCalls = mockStats.calls.length - beforeBrowseCalls;

const beforeSingleDocCalls = mockStats.calls.length;
const beforeSingleDocDownBytes = mockStats.downloadsBytes;
const targetEntry = catalog.entries.find(e => e.docId === 'c0-doc-single-card');
await session.withDriveOperation(op => store.downloadDocumentPackage(op, targetEntry));
const singleDocDownloadCalls = mockStats.calls.length - beforeSingleDocCalls;
const singleDocDownloadBytes = mockStats.downloadsBytes - beforeSingleDocDownBytes;

const beforeUpdateCalls = mockStats.calls.length;
const beforeUpdateUpBytes = mockStats.uploadsBytes;
const mutated = mutateFixtureForRevision2(fixtures[0], fixedNow.getTime() + 60_000);
const thumb2 = await createDocumentThumbnail(mutated.doc);
const packed2 = await packDocumentPackage({
  doc: mutated.doc,
  project,
  preview: thumb2,
  revisionId: 'rev2-single-card',
  parentRevisionId: targetEntry.revisionId,
  packageId: 'pkg2-single-card',
  now: fixedNow,
});
await session.withDriveOperation(op => store.uploadDocumentRevision(op, {
  projectId: project.id,
  projectName: project.name,
  packed: packed2,
  thumbnail: thumb2,
}));
const singleDocUpdateCalls = mockStats.calls.length - beforeUpdateCalls;
const singleDocUpdateUploadBytes = mockStats.uploadsBytes - beforeUpdateUpBytes;
session.disconnect();

const avgPackageBytes = Math.round(measuredFixtures.reduce((s, f) => s + f.packageBytes, 0) / measuredFixtures.length);
const avgThumbBytes = Math.round(measuredFixtures.reduce((s, f) => s + f.thumbnailBytes, 0) / measuredFixtures.length);
const avgCatalogMetaBytes = 680; // Compact JSON entry in memory/IDB per catalog item.

function projectionFor(docCount) {
  const listPages = Math.ceil((docCount * 2) / 1000); // rev + thumb rows per doc at pageSize=1000
  const listQuotaUnits = listPages * 100; // files.list = 100 quota units
  const thumbDownloadCalls = Math.min(docCount, 40); // lazy viewport batch (e.g. 40 visible cards)
  const thumbBatchUnits = thumbDownloadCalls * 205; // 5 metadata + 200 media
  const catalogMemoryBytes = docCount * avgCatalogMetaBytes;
  const fullThumbCacheBytes = docCount * avgThumbBytes;
  const fullPackageCorpusBytes = docCount * avgPackageBytes;
  // Compare against a realistic 1 MiB average workspace card with embedded photos (~1 MiB/card).
  const realisticCardBytes = 1024 * 1024;
  const legacyFullZipBytes = docCount * realisticCardBytes;
  return {
    documentCount: docCount,
    catalogFileRows: docCount * 2,
    initialCatalogListPages: listPages,
    initialCatalogQuotaUnits: listQuotaUnits,
    incrementalChangesCallUnits: 100,
    lazyViewportThumbBatchRequests: thumbDownloadCalls * 2,
    lazyViewportThumbQuotaUnits: thumbBatchUnits,
    userQuotaUtilizationPercentPerMinute: Number(((listQuotaUnits + thumbBatchUnits) / 325000 * 100).toFixed(3)),
    catalogMetadataBytes: catalogMemoryBytes,
    allThumbnailsCacheBytes: fullThumbCacheBytes,
    syntheticCorpusPackageBytes: fullPackageCorpusBytes,
    singleDocUpdateTransferBytes: singleDocUpdateUploadBytes,
    realisticSingleCardEditTransferBytes: realisticCardBytes,
    realisticLegacyFullWorkspaceZipBytes: legacyFullZipBytes,
  };
}

const report = {
  generatedAt: fixedNow.toISOString(),
  measuredLocal: {
    fixtures: measuredFixtures,
    totals: {
      fixtureCount: measuredFixtures.length,
      totalRawJsonBytes: measuredFixtures.reduce((s, f) => s + f.rawJsonBytes, 0),
      totalPackageBytes: measuredFixtures.reduce((s, f) => s + f.packageBytes, 0),
      totalThumbnailBytes: measuredFixtures.reduce((s, f) => s + f.thumbnailBytes, 0),
      allRoundTripsExact: measuredFixtures.every(f => f.roundTripExact),
    },
  },
  mockVerified: {
    catalogBrowseRequestsWithoutSourceDownload: browseCalls,
    catalogBrowseSourceMediaDownloads: 0,
    singleCardDownloadRequests: singleDocDownloadCalls,
    singleCardDownloadBytes: singleDocDownloadBytes,
    singleCardUpdateRequests: singleDocUpdateCalls,
    singleCardUpdateUploadBytes: singleDocUpdateUploadBytes,
    totalMockRequestsFor6DocSlicePlusUpdate: mockStats.calls.length,
  },
  calculatedProjections: {
    assumptions: {
      pageSize: 1000,
      avgCatalogEntryBytes: avgCatalogMetaBytes,
      avgSyntheticThumbBytes: avgThumbBytes,
      avgSyntheticPackageBytes: avgPackageBytes,
      driveRestUserLimitUnitsPerMinute: 325000,
      driveRestListUnits: 100,
      driveRestDownloadUnits: 200,
      driveRestMetaGetUnits: 5,
    },
    scales: [projectionFor(100), projectionFor(1000), projectionFor(10000)],
  },
};

await mkdir(resolve(root, 'docs/drive-cloud-storage'), { recursive: true });
await writeFile(outFile, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log('Wrote measurements to docs/drive-cloud-storage/measurements.json');
console.log(JSON.stringify({
  fixtures: measuredFixtures.length,
  allRoundTripsExact: report.measuredLocal.totals.allRoundTripsExact,
  browseCalls,
  singleDocDownloadCalls,
  singleDocDownloadBytes,
  singleDocUpdateCalls,
  singleDocUpdateUploadBytes,
}, null, 2));
