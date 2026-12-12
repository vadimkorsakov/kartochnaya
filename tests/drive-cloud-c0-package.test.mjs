import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  packDocumentPackage,
  unpackDocumentPackage,
  inspectDocumentContainer,
  DEFAULT_LIMITS,
  PACKAGE_FORMAT,
  ASSET_REF_PREFIX,
} from '../research/drive-cloud-c0/package.mjs';
import { createDocumentThumbnail, validateThumbnail } from '../research/drive-cloud-c0/thumbnail.mjs';
import { createAllFixtures, syntheticProject } from '../research/drive-cloud-c0/fixtures.mjs';

const fixedNow = new Date('2026-12-12T15:00:00.000Z');

test('all 6 synthetic fixtures round-trip identically through .kartodoc including fonts, masks, markers, and non-Figma properties', async () => {
  const project = syntheticProject();
  const fixtures = createAllFixtures(project.id);
  assert.equal(fixtures.length, 6);

  for (const fx of fixtures) {
    const thumb = await createDocumentThumbnail(fx.doc);
    await validateThumbnail(thumb.bytes, { mime: thumb.mime, expectedSha256: thumb.sha256 });

    const packed = await packDocumentPackage({
      doc: fx.doc,
      project,
      fonts: fx.fonts,
      listMarkers: fx.listMarkers,
      shapeCatalog: fx.shapeCatalog,
      preview: thumb,
      revisionId: `rev-${fx.name}`,
      packageId: `pkg-${fx.name}`,
      now: fixedNow,
    });

    assert.equal(packed.manifest.format, PACKAGE_FORMAT);
    assert.ok(packed.filename.endsWith('.kartodoc'));
    assert.ok(!new TextDecoder().decode(packed.bytes).includes(ASSET_REF_PREFIX + 'missing'));

    const restored = await unpackDocumentPackage(packed.bytes);
    assert.deepEqual(restored.doc, fx.doc, `${fx.name}: restored doc must equal source`);
    assert.deepEqual(restored.dependencies.fonts, fx.fonts, `${fx.name}: fonts must match`);
    assert.deepEqual(restored.dependencies.listMarkers, fx.listMarkers, `${fx.name}: personal listMarkers must match`);
    assert.equal(restored.dependencies.shapeCatalogEntries.length, fx.shapeCatalog.reduce((n, s) => n + s.shapes.length, 0));
    assert.deepEqual(restored.preview.bytes, thumb.bytes, `${fx.name}: preview bytes must match`);
  }
});

test('series fixture deduplicates shared binary assets across slides', async () => {
  const project = syntheticProject();
  const series = createAllFixtures(project.id).find(f => f.name === 'series-card');
  const packed = await packDocumentPackage({
    doc: series.doc,
    project,
    revisionId: 'rev-dedup',
    packageId: 'pkg-dedup',
    now: fixedNow,
  });

  assert.equal(packed.stats.rawAssetRefs, 3);
  assert.equal(packed.stats.assetCount, 1);
  assert.equal(packed.stats.deduplicatedAssets, 2);

  const entries = inspectDocumentContainer(packed.bytes);
  const assetPaths = [...entries.keys()].filter(p => p.startsWith('assets/'));
  assert.equal(assetPaths.length, 1);
});

test('repeated pack with fixed metadata is deterministic byte-for-byte', async () => {
  const project = syntheticProject();
  const fx = createAllFixtures(project.id)[0];
  const opts = {
    doc: fx.doc,
    project,
    revisionId: 'rev-det-1',
    packageId: 'pkg-det-1',
    now: fixedNow,
  };
  const a = await packDocumentPackage(opts);
  const b = await packDocumentPackage(opts);
  assert.deepEqual(a.bytes, b.bytes);
  assert.equal(a.sha256, b.sha256);
});

test('unpack with remapIds remaps document, slide, element, group, clipBaseId, and pathBoundary.sourceId without mutating source', async () => {
  const project = syntheticProject();
  const nonFigma = createAllFixtures(project.id).find(f => f.name === 'non-figma-native');
  const originalSnapshot = JSON.stringify(nonFigma.doc);
  const packed = await packDocumentPackage({
    doc: nonFigma.doc,
    project,
    fonts: nonFigma.fonts,
    listMarkers: nonFigma.listMarkers,
    shapeCatalog: nonFigma.shapeCatalog,
    revisionId: 'rev-remap',
    packageId: 'pkg-remap',
    now: fixedNow,
  });

  let seq = 1;
  const restored = await unpackDocumentPackage(packed.bytes, {
    remapIds: true,
    generateId: () => `remapped-${seq++}`,
    targetProjectId: 'other-project',
  });

  assert.equal(JSON.stringify(nonFigma.doc), originalSnapshot);
  assert.equal(restored.doc.projectId, 'other-project');
  assert.notEqual(restored.doc.id, nonFigma.doc.id);

  const base = restored.doc.elements.find(e => e.type === 'vector');
  const clipped = restored.doc.elements.find(e => e.clipped);
  const boundaryText = restored.doc.elements.find(e => e.textMode === 'boundary');
  assert.ok(base && clipped && boundaryText);
  assert.notEqual(base.id, 'nf-base-shape');
  assert.equal(clipped.clipBaseId, base.id);
  assert.equal(boundaryText.pathBoundary.sourceId, base.id);
  assert.equal(clipped.groupId, restored.doc.groups[0].id);
});

test('archive security: corrupted CRC, SHA-256, trailing bytes, deflate method, unknown path, ZIP64, and invalid integrity reject fail-closed', async () => {
  const project = syntheticProject();
  const fx = createAllFixtures(project.id)[0];
  const packed = await packDocumentPackage({
    doc: fx.doc,
    project,
    revisionId: 'rev-sec',
    packageId: 'pkg-sec',
    now: fixedNow,
  });

  // 1. Corrupted byte inside payload -> CRC / SHA mismatch
  const badCrc = packed.bytes.slice();
  badCrc[80] ^= 0xff;
  await assert.rejects(unpackDocumentPackage(badCrc), /CRC-32|SHA-256|Повреждён/);

  // 2. Trailing byte after EOCD
  const withTrailing = new Uint8Array(packed.bytes.length + 1);
  withTrailing.set(packed.bytes, 0);
  await assert.rejects(unpackDocumentPackage(withTrailing), /конца каталога|Повреждён/);

  // 3. Tight archive cap rejected before unpacking
  await assert.rejects(
    unpackDocumentPackage(packed.bytes, { limits: { ...DEFAULT_LIMITS, maxArchiveBytes: 64 } }),
    /превышен бюджет/
  );

  // 4. Compression method != 0 rejected
  const entries = inspectDocumentContainer(packed.bytes);
  assert.ok(entries.has('manifest.json'));
  const eocdOffset = packed.bytes.length - 22;
  const view = new DataView(packed.bytes.buffer, packed.bytes.byteOffset, packed.bytes.byteLength);
  const centralStart = view.getUint32(eocdOffset + 16, true);
  const badMethod = packed.bytes.slice();
  new DataView(badMethod.buffer).setUint16(centralStart + 10, 8, true);
  await assert.rejects(unpackDocumentPackage(badMethod), /Сжатие не поддерживается/);

  // 5. ZIP64 extra field length > 0 rejected
  const badExtra = packed.bytes.slice();
  new DataView(badExtra.buffer).setUint16(centralStart + 30, 4, true);
  await assert.rejects(unpackDocumentPackage(badExtra), /флаги или поля|путь/);

  // 6. Invalid document rejected on pack via analyzeProject
  const brokenDoc = JSON.parse(JSON.stringify(fx.doc));
  brokenDoc.width = 99999;
  await assert.rejects(packDocumentPackage({ doc: brokenDoc, project }), /целостности/);
});
