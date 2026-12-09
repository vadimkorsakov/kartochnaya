import assert from 'node:assert/strict';
import test from 'node:test';
import { bytes, combined, dataUrl, jpegWithExif, photo, snapshot } from '../../../scripts/figma-f5a/fixtures.mjs';
import { encodeKartochnayaSnapshotWithImages as encode } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { EXCHANGE_LIMITS, fail } from '../../../src/exchange/data.mjs';
import { createExchangeEncoder, decodeExchange, encodeExchange, normalizeExchange } from '../../../src/exchange/index.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { minimalFixture } from '../../../scripts/exchange/fixtures.mjs';
import { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { inspectZip, sha256Hex, writeZip } from '../../../src/exchange/zip.mjs';
import { exportPackage } from '../src/export.ts';
import { applyImport } from '../src/import.ts';
import { planImport } from '../src/preflight.ts';
import { decodeRaster } from '../src/raster.ts';
import { mockHost } from './host.mjs';

const options = { createdAt: '2026-12-04T00:00:00.000Z',
  validatePixels(asset, { path }) {
    try { decodeRaster(asset); } catch (error) { fail(error.code, path); }
  },
};
const signal = { aborted: false };

test('F5a preserves photos through native paints and reads the current replacement and placement', async () => {
  const host = mockHost({ imageDimensions: bytes => inspectImage(bytes, EXCHANGE_LIMITS, '/test'),
    fontNames: [
    { family: 'Arial', style: 'Regular' }, { family: 'Arial', style: 'Bold' },
    { family: 'Times New Roman', style: 'Italic' },
  ] });
  const result = await encode(combined, { ...options, transcodeWebP: asset =>
    Promise.resolve(bytes(asset.id === sha256Hex(bytes('opaque.webp')) ? 'opaque.png' : 'alpha.png')) });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const plan = await planImport(host.api, result.bytes, signal, () => {});
  assert.equal(host.stats.creates, 0);
  assert.equal(host.stats.imageCalls, 3);
  assert.equal((await plan.fonts.check([], signal)).missing.length, 0);
  assert.equal(applyImport(host.api, plan, '', () => true, []).count, 1);
  const [frame] = host.api.currentPage.children;
  const [, , , fit, fill, jpeg, ellipse] = frame.children;
  assert.equal(fit.fills[0].scaleMode, 'FIT');
  assert.equal(fill.fills[0].scaleMode, 'FILL');
  assert.equal(fit.fills[0].imageHash, fill.fills[0].imageHash);
  assert.equal(ellipse.type, 'ELLIPSE');
  assert.equal(fit.cornerRadius, 9);
  assert.equal(jpeg.fills[0].type, 'IMAGE');

  const replacement = host.api.createImage(bytes('opaque.png'));
  fit.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: replacement.hash }];
  const output = await exportPackage(host.api, [frame], signal);
  const updated = decodeExchange(output.bytes).value;
  assert.equal(updated.documents[0].slides[0].nodes[3].image.id, sha256Hex(bytes('opaque.png')));
  assert.equal(updated.documents[0].slides[0].nodes[3].image.mode, 'FILL');
  assert.equal(updated.documents[0].slides[0].nodes[4].image.id, sha256Hex(bytes('alpha.png')));
  assert.equal(host.stats.commits, 1);
});

test('F5a accepts progressive JPEG and neutral EXIF, rejects unprojected orientation and truncated entropy', async () => {
  const jpeg = bytes('baseline.jpg');
  const scan = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  const start = scan + 2 + jpeg.readUInt16BE(scan + 2);
  const truncated = Buffer.concat([jpeg.subarray(0, start + 1), Buffer.from([0xff, 0xd9])]);
  const invalid = [...[6, 8].map(n => [jpegWithExif(n), 'image.exif']), [truncated, 'image.pixels']];
  for (const [source, code] of invalid) {
    const result = await encode(snapshot([photo('rejected', dataUrl(source, 'image/jpeg'))]), options);
    assert.equal(result.ok, false);
    assert.ok(!('bytes' in result));
    assert.equal(result.diagnostics.at(-1).code, code);
  }
  for (const source of [jpeg, bytes('progressive.jpg'), jpegWithExif(1)]) {
    const result = await encode(snapshot([photo('valid', dataUrl(source, 'image/jpeg'))]), options);
    assert.equal(result.ok, true);
    assert.deepEqual(Buffer.from(decodeExchange(result.bytes).value.assets[0].bytes), source);
  }
});

test('identical live bytes under different Figma image keys are deduplicated and the next export reads new bytes', async () => {
  const host = mockHost();
  const first = bytes('alpha.png');
  const second = bytes('opaque.png');
  const frame = host.api.createFrame();
  const shapes = Array.from({ length: 3 }, () => host.api.createRectangle());
  for (const [index, layer] of shapes.entries()) {
    frame.appendChild(layer);
    const imageHash = index === 1 ? shapes[0].fills[0].imageHash : host.api.createImage(first).hash;
    layer.fills = [{ type: 'IMAGE', scaleMode: 'FIT', imageHash }];
  }
  const stats = new Sha256Stats();
  const initial = decodeExchange((await exportPackage(host.api, [frame], signal, stats)).bytes);
  const readIds = result => result.value.documents[0].slides[0].nodes.map(node => node.image.id);
  const firstId = sha256Hex(first), secondId = sha256Hex(second);
  assert.deepEqual(readIds(initial), [firstId, firstId, firstId]);
  assert.equal(initial.value.assets.length, 1);
  assert.deepEqual(stats.snapshot().filter(sample => sample.purpose === 'asset-identity').map(({ calls, repeats }) => [calls, repeats]), [[2, 1]]);
  shapes[0].fills = [{ type: 'IMAGE', scaleMode: 'FIT', imageHash: host.api.createImage(second).hash }];
  const otherFrame = host.api.createFrame();
  otherFrame.appendChild(shapes[1]);
  const next = decodeExchange((await exportPackage(host.api, [frame, otherFrame], signal)).bytes);
  assert.deepEqual(next.value.documents.map(doc => doc.slides[0].nodes.map(node => node.image.id)), [[secondId, firstId], [firstId]]);
  assert.equal(next.value.assets.length, 2);
});

test('staged exchange owns exact bytes, public encoding still rejects forged assets, and ZIP readback checks payload SHA', () => {
  const original = Uint8Array.from(bytes('alpha.png'));
  const storage = Uint8Array.from([0, ...original, 0]);
  const view = storage.subarray(1, -1);
  const encoder = createExchangeEncoder();
  const asset = encoder.addAsset(view);
  const input = {
    ...minimalFixture(), requiredCapabilities: ['raster.png'],
  };
  delete input.assets;
  const node = {
    id: 'raster', name: 'Raster', kind: 'rect', w: 12, h: 12, transform: [[1, 0, 0], [0, 1, 0]],
    visible: true, locked: false, opacity: 1, image: { id: asset.id, mode: 'FIT' },
  };
  input.documents[0].slides[0].nodes = [node];
  view[0] ^= 1;
  assert.throws(() => encoder.addAsset(view));
  const result = encoder.encode(input);
  const full = { ...input, assets: [{ id: asset.id, bytes: original }] };
  assert.deepEqual(result.bytes, encodeExchange(full).bytes);
  assert.deepEqual(decodeExchange(result.bytes).value.assets[0].bytes, original);
  assert.throws(() => encoder.encode(full), error => error.diagnostic?.code === 'value.unexpected-assets');
  const forged = { ...input, assets: [{ id: '0'.repeat(64), bytes: original }] };
  for (const validate of [normalizeExchange, encodeExchange]) {
    assert.throws(() => validate(forged), error => error.diagnostic?.code === 'image.declaration-mismatch');
  }
  node.image.id = '0'.repeat(64);
  assert.throws(() => encoder.encode(input), error => error.diagnostic?.code === 'graph.asset-missing');

  const entries = new Map([...inspectZip(result.bytes, EXCHANGE_LIMITS)].map(([path, entry]) => [path, entry.bytes]));
  const assetPath = result.manifest.assets[0].path;
  entries.get(assetPath)[20] ^= 1;
  const altered = writeZip(entries, EXCHANGE_LIMITS);
  assert.throws(() => decodeExchange(altered), error => error.diagnostic?.code === 'zip.sha256');
});
