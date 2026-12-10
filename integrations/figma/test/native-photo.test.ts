import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { decodeExchange, EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { inspectStaticGif } from '../../../src/exchange/gif.mjs';
import { exportPackage, ExportBlocked } from '../src/export.ts';
import { mockHost } from './host.mjs';

const path = (name: string) => new URL('./photos/' + name, import.meta.url);

test('rejects missing restart MCUs, truncated progressive entropy and a structurally incomplete static GIF', async () => {
  const damaged = [
    { name: 'progressive-icc-exif.jpg', cut: 30, marker: [255, 217] },
    { name: 'baseline-restart.jpg', cut: 12, marker: [255, 217] },
  ];
  for (const { name, cut, marker } of damaged) {
    const source = await readFile(path(name));
    const { width, height } = inspectImage(source, EXCHANGE_LIMITS, name);
    const host = mockHost({ imageDimensions: () => ({ width, height }) });
    const frame = host.api.createFrame();
    const rect = host.api.createRectangle();
    frame.appendChild(rect);
    const bytes = Buffer.concat([source.subarray(0, -cut), Buffer.from(marker)]);
    rect.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: host.api.createImage(bytes).hash }];
    await assert.rejects(exportPackage(host.api, [frame], { aborted: false }), (error: unknown) =>
      error instanceof ExportBlocked && ['image.pixels', 'image.jpeg-header'].includes(error.code), name);
    assert.equal(host.stats.commits, 0);
  }
  const gif = await readFile(path('static.gif'));
  assert.throws(() => inspectStaticGif(gif.subarray(0, -1), EXCHANGE_LIMITS, ''), /image.gif-structure/);
});

test('one scan reports blockers on sibling layers, a resource and independent properties of one layer', async () => {
  const host = mockHost({ imageDimensions: () => ({ width: 20, height: 20 }) });
  const a = host.api.createRectangle(), b = host.api.createRectangle(), c = host.api.createRectangle();
  const frame = host.api.createFrame();
  for (const layer of [a, b, c]) frame.appendChild(layer);
  a.name = 'Маска';
  a.isMask = true;
  a.blendMode = 'MULTIPLY';
  b.name = 'Разные углы';
  b.cornerRadius = host.api.mixed;
  c.name = 'Повреждённое фото';
  c.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: host.api.createImage(Uint8Array.of(255, 216)).hash }];
  await assert.rejects(exportPackage(host.api, [frame], { aborted: false }), (error: unknown) => {
    assert.ok(error instanceof ExportBlocked);
    assert.deepEqual(error.diagnostics.map(({ code, layerName }) => [code, layerName]), [
      ['export.mask', a.name], ['export.blend', a.name], ['export.unsupported', b.name], ['image.jpeg-header', c.name],
    ]);
    return true;
  });
  assert.equal(host.stats.commits, 0);
  a.isMask = false;
  a.blendMode = 'NORMAL';
  b.cornerRadius = 0;
  c.remove();
  const clean = await exportPackage(host.api, [frame], { aborted: false });
  assert.equal(decodeExchange(clean.bytes).usage.nodes, 2);
});
