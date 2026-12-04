import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { bytes, combined, dataUrl, photo, snapshot } from '../scripts/figma-f5a/fixtures.mjs';
import { encodeKartochnayaSnapshotWithImages as encode } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeExchange } from '../src/exchange/index.mjs';
import { sha256Hex } from '../src/exchange/zip.mjs';

const validatePixels = () => {};
const options = { createdAt: '2026-12-04T00:00:00.000Z', validatePixels };
const read = result => {
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return decodeExchange(result.bytes);
};

test('F5a stages original bytes and deduplicates selected images before pixel decoding', async () => {
  const source = structuredClone(combined);
  for (const layer of source.document.elements) {
    if (layer.name.startsWith('webp')) layer.imageSrc = dataUrl(bytes('alpha.png'), 'image/png');
  }
  source.resourceLibrary = [{ source: 'ignored' }];
  const untouched = structuredClone(source);
  const hits = [];
  const first = await encode(source, { ...options, validatePixels: image => hits.push(image.id) });
  const result = read(first);
  assert.equal(result.usage.assets, 3);
  assert.equal(hits.length, 3);
  assert.equal(result.usage.imageReferences, 6);
  assert.deepEqual(result.value.assets.map(item => item.id).sort(), ['alpha.png', 'opaque.png', 'baseline.jpg']
    .map(name => sha256Hex(bytes(name))).sort());
  const [, , , fit, fill, jpeg, ellipse, , raster] = result.value.documents[0].slides[0].nodes;
  assert.equal(fit.image.mode, 'FIT');
  assert.equal(fill.image.mode, 'FILL');
  assert.equal(fit.image.id, fill.image.id);
  assert.equal(fit.corner, 9);
  assert.equal(fill.opacity, .85);
  assert.ok(fill.transform[0][0] < 0);
  assert.equal(jpeg.kind, 'rect');
  assert.equal(ellipse.kind, 'ellipse');
  assert.equal(raster.opacity, 1);
  assert.deepEqual(source, untouched);
  assert.deepEqual(first.bytes, (await encode(source, options)).bytes);
});

test('F5a validates MIME, canonical Base64 and bounded containers before requesting decoders', async () => {
  const urls = [
    ['https://localhost/photo.png', 'image.data-url'],
    ['data:image/svg+xml;base64,AAAA', 'image.data-url'],
    ['data:image/png;base64,A===', 'image.base64'],
    ['data:image/png;base64,AB==', 'image.base64'],
    ['data:image/png;base64,éAAA', 'image.base64'],
    [dataUrl(bytes('alpha.png'), 'image/jpeg'), 'image.mime'],
    [dataUrl(bytes('alpha.png').subarray(0, -4), 'image/png'), 'image.png-header'],
    [dataUrl(bytes('opaque.webp').subarray(0, -3), 'image/webp'), 'image.webp-structure'],
    [dataUrl(bytes('animated.webp'), 'image/webp'), 'image.webp-animation'],
    ['data:image/png;base64,' + 'AAAA'.repeat(2_796_203), 'limit.exceeded'],
    [dataUrl(PNG.sync.write(new PNG({ width: 4097, height: 1 })), 'image/png'), 'limit.exceeded'],
    [dataUrl(PNG.sync.write(new PNG({ width: 4096, height: 2049 })), 'image/png'), 'limit.exceeded'],
  ];
  for (const [url, code] of urls) {
    const result = await encode(snapshot([photo('first-good'), photo('bad', url)]), {
      ...options, validatePixels() { assert.fail('decode before structural budget'); },
      transcodeWebP() { assert.fail('transcode before structural budget'); },
    });
    assert.equal(result.ok, false, url.slice(0, 60));
    assert.equal(result.diagnostics.at(-1).code, code);
    assert.ok(!('bytes' in result));
  }
});

test('F5a charges repeated pixels before decode, and keeps work bounded to the chosen canvas', async () => {
  const repeated = dataUrl(PNG.sync.write(new PNG({ width: 960, height: 960 })), 'image/png');
  let decodes = 0;
  const twenty = snapshot(Array.from({ length: 20 }, (_, i) => photo('img' + i, repeated)));
  assert.equal(read(await encode(twenty, { ...options, validatePixels: () => decodes++ })).usage.imageReferences, 20);
  assert.equal(decodes, 1);
  const hundred = snapshot(Array.from({ length: 100 }, (_, i) => photo('img' + i, repeated)));
  const rejected = await encode(hundred, { ...options, validatePixels: () => decodes++ });
  assert.equal(rejected.diagnostics.at(-1).detail, 'referencedImagePixels');
  assert.equal(decodes, 1);
  twenty.document.type = 'card';
  twenty.document.activeSlideIndex = 0;
  twenty.document.slides = [{ id: 'active' }, { id: 'inactive', elements: [photo('bad', 'blob:invalid')] }];
  assert.equal(read(await encode(twenty, options)).usage.imageReferences, 20);
  assert.equal((await encode(twenty, { ...options, slideIndex: 1 })).diagnostics.at(-1).code, 'image.data-url');
});

test('F5a validates WebP transcode output and never publishes bytes after cancellation', async () => {
  const src = dataUrl(bytes('alpha.webp'), 'image/webp');
  const input = snapshot([photo('webp', src), photo('copy', src)]);
  let conversions = 0;
  const unique = await encode(input, { ...options, transcodeWebP: async () => {
    conversions++;
    return bytes('alpha.png');
  } });
  assert.equal(read(unique).usage.imageReferences, 2);
  assert.equal(conversions, 1);
  assert.equal(unique.diagnostics[0].code, 'image.transcoded');
  const controller = new AbortController();
  const stopped = await encode(input, { ...options, signal: controller.signal, transcodeWebP: async () => {
    controller.abort();
    return bytes('alpha.png');
  } });
  assert.equal(stopped.diagnostics.at(-1).code, 'image.aborted');
  assert.ok(!('bytes' in stopped));
  const incompatible = await encode(input, { ...options, transcodeWebP: async () => bytes('baseline.jpg') });
  assert.equal(incompatible.diagnostics.at(-1).code, 'image.transcode-result');
  assert.ok(!('bytes' in incompatible));
  assert.equal(read(await encode(input, { ...options, transcodeWebP: async () => bytes('alpha.png') })).usage.assets, 1);
});
