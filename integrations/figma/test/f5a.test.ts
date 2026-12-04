import assert from 'node:assert/strict';
import test from 'node:test';
import { bytes, combined, dataUrl, jpegWithExif, photo, snapshot } from '../../../scripts/figma-f5a/fixtures.mjs';
import { encodeKartochnayaSnapshotWithImages as encode } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { EXCHANGE_LIMITS, fail } from '../../../src/exchange/data.mjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { sha256Hex } from '../../../src/exchange/zip.mjs';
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

test('F5a rejects progressive JPEG, EXIF 1/6/8 and baseline with truncated entropy', async () => {
  const jpeg = bytes('baseline.jpg');
  const scan = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  const start = scan + 2 + jpeg.readUInt16BE(scan + 2);
  const truncated = Buffer.concat([jpeg.subarray(0, start + 1), Buffer.from([0xff, 0xd9])]);
  const invalid = [[bytes('progressive.jpg'), 'image.jpeg-profile'],
    ...[1, 6, 8].map(n => [jpegWithExif(n), 'image.exif']), [truncated, 'image.pixels']];
  for (const [source, code] of invalid) {
    const result = await encode(snapshot([photo('rejected', dataUrl(source, 'image/jpeg'))]), options);
    assert.equal(result.ok, false);
    assert.ok(!('bytes' in result));
    assert.equal(result.diagnostics.at(-1).code, code);
  }
  assert.equal((await encode(snapshot([photo('valid', dataUrl(jpeg, 'image/jpeg'))]), options)).ok, true);
});
