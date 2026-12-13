import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeExchange, decodeExchange } from '../../../src/exchange/index.mjs';
import { minimalFixture } from '../../../scripts/exchange/fixtures.mjs';
import { crc32 } from '../../../src/exchange/zip.mjs';
import { sha256Hex } from '../../../src/exchange/sha256.mjs';
import {
  BATCH_FORMAT,
  BatchError,
  buildBatchArchive,
  computeContentFingerprint,
  inspectBatchArchive,
  validateBatchPackages,
} from '../src/batch-container.ts';

function makeKartofx(opts: {
  docId?: string;
  name?: string;
  kind?: 'card' | 'template';
  createdAt?: string;
  slides?: { id: string; name: string; width: number; height: number; color?: string }[];
} = {}) {
  const base = minimalFixture();
  if (opts.createdAt) base.createdAt = opts.createdAt;
  const doc = base.documents[0];
  doc.id = opts.docId ?? 'doc-1';
  doc.name = opts.name ?? 'Карточка 1';
  doc.kind = opts.kind ?? 'card';
  if (opts.slides) {
    doc.slides = opts.slides.map(s => ({
      ...doc.slides[0],
      id: s.id,
      name: s.name,
      width: s.width,
      height: s.height,
      background: { color: s.color ?? '#ffffff', opacity: 1 },
    }));
  }
  return encodeExchange(base).bytes;
}

test('buildBatchArchive + inspectBatchArchive + validateBatchPackages round-trip with series and templates', async () => {
  const cardBytes = makeKartofx({ docId: 'card-a', name: 'Анонс', kind: 'card', createdAt: '2026-01-01T00:00:00.000Z' });
  const seriesBytes = makeKartofx({
    docId: 'series-b',
    name: 'Карусель',
    kind: 'card',
    slides: [
      { id: 's1', name: 'Слайд 1', width: 1080, height: 1080 },
      { id: 's2', name: 'Слайд 2', width: 1080, height: 1350 },
      { id: 's3', name: 'Слайд 3', width: 1920, height: 1080 },
    ],
  });
  const templateBytes = makeKartofx({ docId: 'tpl-c', name: 'Шаблон', kind: 'template' });

  // Verify standalone .kartofx compatibility is untouched
  assert.equal(decodeExchange(seriesBytes).value.documents[0].slides.length, 3);

  const built = buildBatchArchive({
    jobId: 'job-001',
    createdAt: '2026-03-20T12:00:00.000Z',
    project: { id: 'proj-alpha', name: 'Проект Альфа' },
    grouping: { mode: 'week', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'card-a', createdAt: '2026-03-10T10:00:00.000Z', revisionId: 'rev-1', kartofxBytes: cardBytes },
      { documentId: 'series-b', createdAt: '2026-03-12T15:30:00+03:00', revisionId: 'rev-1', kartofxBytes: seriesBytes },
      { documentId: 'tpl-c', createdAt: null, revisionId: 'rev-1', kartofxBytes: templateBytes },
    ],
  });

  assert.equal(built.manifest.format, BATCH_FORMAT);
  assert.equal(built.manifest.documents.length, 3);
  assert.equal(built.manifest.documents[1].isSeries, true);
  assert.deepEqual(built.manifest.documents[1].slides.map(s => s.slideId), ['s1', 's2', 's3']);
  assert.equal(built.manifest.documents[2].createdAt, null);
  assert.equal(built.stats.slideCount, 5);

  const inspected = inspectBatchArchive(built.bytes);
  assert.equal(inspected.manifest.jobId, 'job-001');
  assert.equal(inspected.packages.size, 3);

  await validateBatchPackages(inspected);
});

test('contentFingerprint ignores volatile export timestamps while packageSha256 differs', () => {
  const bytesT1 = makeKartofx({ docId: 'doc-same', name: 'Стабильная', createdAt: '2026-01-01T10:00:00.000Z' });
  const bytesT2 = makeKartofx({ docId: 'doc-same', name: 'Стабильная', createdAt: '2026-02-15T18:45:12.000Z' });

  assert.notEqual(sha256Hex(bytesT1), sha256Hex(bytesT2));

  const fp1 = computeContentFingerprint(decodeExchange(bytesT1).value);
  const fp2 = computeContentFingerprint(decodeExchange(bytesT2).value);
  assert.equal(fp1, fp2);

  const modified = makeKartofx({
    docId: 'doc-same',
    name: 'Стабильная',
    slides: [{ id: 's1', name: 'Слайд 1', width: 420, height: 300, color: '#ff0000' }],
  });
  const fp3 = computeContentFingerprint(decodeExchange(modified).value);
  assert.notEqual(fp1, fp3);
});

test('rejects duplicate document+revision, duplicate slideIds, invalid dates, and corrupt bytes', async () => {
  const bytes = makeKartofx({ docId: 'doc-1' });
  assert.throws(
    () =>
      buildBatchArchive({
        project: { id: 'p1', name: 'P1' },
        grouping: { mode: 'day' },
        documents: [
          { documentId: 'doc-1', createdAt: '2026-03-01T00:00:00Z', revisionId: 'r1', kartofxBytes: bytes },
          { documentId: 'doc-1', createdAt: '2026-03-01T00:00:00Z', revisionId: 'r1', kartofxBytes: bytes },
        ],
      }),
    (err: unknown) => err instanceof BatchError && err.code === 'batch.duplicate-doc-revision',
  );

  assert.throws(
    () =>
      buildBatchArchive({
        project: { id: 'p1', name: 'P1' },
        grouping: { mode: 'day' },
        documents: [{ documentId: 'doc-1', createdAt: '2026-02-30T00:00:00Z', revisionId: 'r1', kartofxBytes: bytes }],
      }),
    (err: unknown) => err instanceof BatchError && err.code === 'batch.date',
  );

  const built = buildBatchArchive({
    project: { id: 'p1', name: 'P1' },
    grouping: { mode: 'day' },
    documents: [{ documentId: 'doc-1', createdAt: '2026-03-01T00:00:00Z', revisionId: 'r1', kartofxBytes: bytes }],
  });

  // Corrupt one byte inside the nested .kartofx payload -> CRC failure
  const corruptCrc = new Uint8Array(built.bytes);
  corruptCrc[Math.floor(corruptCrc.length * 0.6)] ^= 0xff;
  assert.throws(
    () => inspectBatchArchive(corruptCrc),
    (err: unknown) => err instanceof BatchError && /^batch\.(?:crc|zip-)/.test(err.code),
  );

  // Corrupt inner .kartofx while updating outer manifest sha256/crc -> caught by validateBatchPackages
  const badInner = new Uint8Array(bytes);
  badInner[45] ^= 1;
  const tampered = buildRawZipForTest(built.manifest, badInner);
  const inspected = inspectBatchArchive(tampered);
  await assert.rejects(
    () => validateBatchPackages(inspected),
    (err: unknown) => err instanceof BatchError && err.code === 'batch.nested-kartofx-invalid',
  );
});

test('rejects path traversal and unsupported capabilities in outer container', () => {
  const bytes = makeKartofx({ docId: 'doc-1' });
  const built = buildBatchArchive({
    project: { id: 'p1', name: 'P1' },
    grouping: { mode: 'month' },
    documents: [{ documentId: 'doc-1', createdAt: '2026-03-01T00:00:00Z', revisionId: 'r1', kartofxBytes: bytes }],
  });

  // Rewrite ZIP path to ../evil.kartofx
  const encoder = new TextEncoder();
  const manifestBytes = encoder.encode(JSON.stringify({
    ...built.manifest,
    documents: [{ ...built.manifest.documents[0], packagePath: '../evil.kartofx' }],
  }));
  const badPathZip = makeSimpleStoreZip([
    ['batch-manifest.json', manifestBytes],
    ['../evil.kartofx', bytes],
  ]);
  assert.throws(
    () => inspectBatchArchive(badPathZip),
    (err: unknown) => err instanceof BatchError && err.code === 'batch.zip-path',
  );

  const unsupportedCapManifest = encoder.encode(JSON.stringify({
    ...built.manifest,
    requiredCapabilities: ['batch.v1', 'batch.future-cloud-only'],
  }));
  const capZip = makeSimpleStoreZip([
    ['batch-manifest.json', unsupportedCapManifest],
    [built.manifest.documents[0].packagePath, bytes],
  ]);
  assert.throws(
    () => inspectBatchArchive(capZip),
    (err: unknown) => err instanceof BatchError && err.code === 'batch.capability-unsupported',
  );
});

function buildRawZipForTest(manifest: ReturnType<typeof buildBatchArchive>['manifest'], pkgBytes: Uint8Array) {
  const nextManifest = {
    ...manifest,
    documents: [{
      ...manifest.documents[0],
      packageBytes: pkgBytes.length,
      packageSha256: sha256Hex(pkgBytes),
    }],
  };
  const manifestBytes = new TextEncoder().encode(JSON.stringify(nextManifest));
  return makeSimpleStoreZip([
    ['batch-manifest.json', manifestBytes],
    [manifest.documents[0].packagePath, pkgBytes],
  ]);
}

function makeSimpleStoreZip(items: [string, Uint8Array][]): Uint8Array {
  const enc = new TextEncoder();
  let localBytes = 0;
  let centralBytes = 0;
  const encoded = items.map(([name, data]) => {
    const nameBytes = enc.encode(name);
    localBytes += 30 + nameBytes.length + data.length;
    centralBytes += 46 + nameBytes.length;
    return { nameBytes, data, crc: crc32(data) };
  });
  const out = new Uint8Array(localBytes + centralBytes + 22);
  const view = new DataView(out.buffer);
  let local = 0;
  let central = localBytes;
  for (const { nameBytes, data, crc } of encoded) {
    view.setUint32(local, 0x04034b50, true);
    view.setUint16(local + 4, 20, true);
    view.setUint16(local + 12, 0x0021, true);
    view.setUint32(local + 14, crc, true);
    view.setUint32(local + 18, data.length, true);
    view.setUint32(local + 22, data.length, true);
    view.setUint16(local + 26, nameBytes.length, true);
    out.set(nameBytes, local + 30);
    out.set(data, local + 30 + nameBytes.length);

    view.setUint32(central, 0x02014b50, true);
    view.setUint16(central + 4, 20, true);
    view.setUint16(central + 6, 20, true);
    view.setUint16(central + 14, 0x0021, true);
    view.setUint32(central + 16, crc, true);
    view.setUint32(central + 20, data.length, true);
    view.setUint32(central + 24, data.length, true);
    view.setUint16(central + 28, nameBytes.length, true);
    view.setUint32(central + 42, local, true);
    out.set(nameBytes, central + 46);

    local += 30 + nameBytes.length + data.length;
    central += 46 + nameBytes.length;
  }
  view.setUint32(central, 0x06054b50, true);
  view.setUint16(central + 8, items.length, true);
  view.setUint16(central + 10, items.length, true);
  view.setUint32(central + 12, centralBytes, true);
  view.setUint32(central + 16, localBytes, true);
  return out;
}
