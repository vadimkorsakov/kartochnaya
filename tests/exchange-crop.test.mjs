import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cropFields, cropTransform } from '../src/exchange/image-crop.mjs';
import { decodeExchange } from '../src/exchange/index.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { planKartochnayaImport, stageKartochnayaDocuments } from '../src/exchange/adapters/kartochnaya-import.mjs';
import { decodeRaster } from '../src/exchange/raster-pixels.mjs';
import { bytes } from '../scripts/figma-f5a/fixtures.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} ≈ ${b}`);

test('crop transforms preserve visual coordinates over unequal boxes, rotations and reflections', () => {
  const asset = { width: 213, height: 110 };
  for (const [w, h] of [[911, 127], [100.8, 765.4], [322, 158]]) {
    for (const zoom of [.02, .92, 1.3, 20]) {
      for (const angle of [-170, -30, 0, 61, 180]) {
        for (const flipX of [true, false]) {
          const source = { w, h, x: -55.32, y: 33.71, zoom, rotation: angle, flipX, flipY: true, mode: 'crop' };
          const matrix = cropTransform(source, source, asset);
          const props = cropFields(matrix, w, h, asset);
          assert.ok(props);
          const restored = cropTransform({
            w, h, mode: 'crop', x: props.cropX, y: props.cropY, zoom: props.cropZoom,
            rotation: props.cropRotation, flipY: props.cropFlipY,
          }, source, asset);
          for (let row = 0; row < 2; row++) for (let col = 0; col < 3; col++) near(restored[row][col], matrix[row][col]);
        }
      }
    }
  }
  assert.equal(cropFields([[1, 0.7, 0], [0, 1, 0]], 213, 110, asset), undefined);
  assert.equal(cropFields([[1, 0, 0], [0, 1.02, 0]], 213, 110, asset), undefined);
});

test('one image can use crop and FIT in separate editable contours without duplicating source bytes', async () => {
  const data = bytes('alpha.png');
  const src = { id: 'card', title: 'Card', type: 'card', width: 300, height: 220, elements: [] };
  const shared = {
    visible: true, w: 200, h: 120, x: 6, y: -3, fillType: 'image', imageSrc: 'data:image/png;base64,' + data.toString('base64'),
    strokeWidth: 3, stroke: '#660055', fillOpacity: 58, opacity: 85,
  };
  src.elements = [{
    ...shared, id: 'vector', name: 'Compound photo', type: 'vector', imageFit: 'crop', cropX: -11, cropY: 28,
    cropZoom: 1.2, cropRotation: -24, cropFlipY: true,
    vectorD: 'M 10 5 L 90 5 L 90 95 L 10 95 Z M 35 35 L 65 35 L 65 65 L 35 65 Z',
    vectorViewBox: { x: 10, y: 5, w: 80, h: 90 },
  }, { ...shared, id: 'photo', name: 'Fit photo', type: 'image', imageFit: 'fit' }];
  const encoded = await encodeKartochnayaSnapshotWithImages(src, {
    createdAt: '2026-12-01T00:00:00.000Z', validatePixels: decodeRaster,
  });
  assert.ok(encoded.ok, JSON.stringify(encoded.diagnostics));
  const packet = decodeExchange(encoded.bytes).value;
  assert.equal(packet.assets.length, 1);
  assert.deepEqual(packet.assets[0].bytes, new Uint8Array(data));
  const [vector, photo] = packet.documents[0].slides[0].nodes;
  assert.equal(vector.image.id, photo.image.id);
  assert.equal(vector.image.mode, 'CROP');
  assert.equal(photo.image.mode, 'FIT');
  assert.equal(vector.image.opacity, .58);
  assert.equal(vector.opacity, .85);
  const plan = await planKartochnayaImport(encoded.bytes, { validatePixels: decodeRaster });
  let id = 0;
  const [card] = await stageKartochnayaDocuments(plan, { projectId: 'target', generateId: () => 'new-' + ++id });
  assert.deepEqual(card.elements, card.slides[card.activeSlideIndex].elements);
  assert.equal(card.elements[0].type, 'vector');
  assert.equal(card.elements[0].imageSrc, src.elements[0].imageSrc);
  for (const key of ['cropX', 'cropY', 'cropZoom', 'cropRotation', 'fillOpacity']) near(card.elements[0][key], src.elements[0][key]);
  assert.equal(card.elements[0].cropFlipY, true);
});
