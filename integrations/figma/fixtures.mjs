import { mkdir, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { fixtureEnvelope, f0Samples, fromF0Fixture, minimalFixture, repeatedPngFixture } from '../../scripts/exchange/fixtures.mjs';
import { EXCHANGE_LIMITS, decodeExchange, encodeExchange } from '../../src/exchange/index.mjs';
import { crc32, inspectZip, sha256Hex, writeZip } from '../../src/exchange/zip.mjs';

const output = new URL('dist/fixtures/', import.meta.url);
const shape = (id, x = 0, y = 0) => ({
  kind: 'rect', id: String(id), name: 'Фигура ' + id, w: 12, h: 12,
  transform: [[1, 0, x], [0, 1, y]], visible: true, locked: false, opacity: .8,
  fill: { color: '#ec5743', opacity: .7 },
});
function packet(nodes) {
  const result = minimalFixture();
  result.documents[0].slides[0].nodes = nodes;
  return result;
}
const grid = count => Array.from({ length: count }, (_, i) => shape(i, i % 25 * 15, Math.floor(i / 25) * 15));
const font = (family, style) => ({ font: { family, style }, size: 18, fill: { color: '#0d0e0e', opacity: 1 },
  lineHeight: 'auto', letterSpacing: 0, decoration: 'NONE' });
function textPacket(missing) {
  const value = missing ? 'Обычный, жирный и курсив.' : 'Текст 🐾\n'.repeat(1000);
  const base = font('Inter', 'Regular');
  const runs = missing ? [
    { start: 9, end: 15, ...font('F2 Acceptance Missing Face', 'Bold') },
    { start: 18, end: 24, ...font('F2 Acceptance Missing Face', 'Italic') },
  ] : Array.from({ length: 1000 }, (_, i) => ({ start: i * 9, end: i * 9 + 1, ...base }));
  const { fill, ...node } = shape('text', 8, 8);
  return packet([{ ...node, w: 360, h: 256, kind: 'text', text: { value, base, runs, align: 'LEFT', vertical: 'TOP' } }]);
}
function rasterPacket(images) {
  const result = packet(images.map((bytes, i) => {
    const { fill, ...node } = shape(i, i * 26, 0);
    return { ...node, w: 25, h: 32, image: { mode: 'FIT', id: sha256Hex(bytes) } };
  }));
  result.assets = images.map(bytes => ({ bytes }));
  result.requiredCapabilities = [...new Set(images.map(bytes => bytes[0] === 255 ? 'raster.jpeg' : 'raster.png'))];
  return result;
}
function png(size, seed = 0) {
  const img = new PNG({ width: size, height: size });
  for (let i = 0; i < img.data.length; i += 4) {
    for (let j = 0; j < 3; j++) {
      seed = Math.imul(seed, 1664525) + 1013904223 | 0;
      img.data[i + j] = seed >>> 24;
    }
    img.data[i + 3] = 255;
  }
  return PNG.sync.write(img, { colorType: 2 });
}
function badPng() {
  const bytes = png(12);
  for (let offset = 8; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
      // Preserve the zlib header, PNG framing and CRC, then force a reserved DEFLATE block type.
      bytes[offset + 10] = 7;
      bytes.writeUInt32BE(crc32(bytes.subarray(offset + 4, offset + 8 + size)), offset + 8 + size);
      return bytes;
    }
    offset += size + 12;
  }
  throw new Error('fixture IDAT');
}
function jpegFixture() {
  const data = Buffer.alloc(17 * 13 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([i % 251, 191, 71, 255], i);
  return Buffer.from(jpeg.encode({ data, width: 17, height: 13 }, 80).data);
}
function exif(bytes) {
  const orientation6 = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  return Buffer.concat([bytes.subarray(0, 2), orientation6, bytes.subarray(2)]);
}
function brokenEntropy(bytes) {
  const scan = bytes.indexOf(Buffer.from([0xff, 0xda]));
  const start = scan + 2 + bytes.readUInt16BE(scan + 2);
  return Buffer.concat([bytes.subarray(0, start + 1), Buffer.from([0xff, 0xd9])]);
}

const tenCanvases = {
  ...fixtureEnvelope(),
  documents: [{ id: 'series', name: 'Нагрузка 10 × 30', kind: 'card', slides:
    Array.from({ length: 10 }, (_, i) => ({ id: 'slide-' + i, name: 'Холст ' + (i + 1), width: 490, height: 380, nodes: grid(30) })),
  }], assets: [],
};
const deep = Array.from({ length: 24 }, (_, i) => i).reduce((children, i) =>
  [{ id: 'group-' + i, name: 'Группа ' + i, kind: 'group', visible: true, locked: false, children }], grid(2));
const repeat = fromF0Fixture(repeatedPngFixture(960, 20));
const goodJpeg = jpegFixture();
const raw = {
  minimal: minimalFixture(), ...Object.fromEntries(Object.entries(f0Samples()).map(([name, value]) => [name, fromF0Fixture(value)])),
  'missing-font': textPacket(true), 'long-text': textPacket(false),
  '10-layers': packet(grid(10)), '100-layers': packet(grid(100)), '1000-layers': packet(grid(1000)),
  '10-canvases-300-layers': tenCanvases, 'deep-groups': packet(deep),
  'png-jpeg': rasterPacket([png(31), goodJpeg]), 'bad-idat': rasterPacket([badPng()]),
  'bad-entropy': rasterPacket([brokenEntropy(goodJpeg)]), 'exif-orientation-6': rasterPacket([exif(goodJpeg)]),
  'repeat-png-20': repeat,
  'assets-8mib': rasterPacket(Array.from({ length: 3 }, (_, i) => png(960, i + 1))),
  'assets-18mib': rasterPacket(Array.from({ length: 6 }, (_, i) => png(1024, i + 1))),
};
const expected = {
  'bad-idat': 'image.pixels', 'bad-entropy': 'image.pixels', 'exif-orientation-6': 'image.exif',
  'missing-font': 'two per-face substitutions', 'repeat-png-100': 'limit.exceeded at a referenced image',
  'invalid-crc': 'zip.crc',
};

await mkdir(output, { recursive: true });
const measurements = [];
const write = (name, bytes) => writeFile(new URL(name, output), bytes);
for (const [name, value] of Object.entries(raw)) {
  const now = performance.now();
  const encoded = encodeExchange(value);
  const encodedAt = performance.now();
  const decoded = decodeExchange(encoded.bytes);
  const finished = performance.now();
  await write(name + '.kartofx', encoded.bytes);
  await write(name + '.manifest.json', JSON.stringify(encoded.manifest, null, 2) + '\n');
  measurements.push({ name, bytes: encoded.bytes.length, sha256: sha256Hex(encoded.bytes),
    encodeMs: +(encodedAt - now).toFixed(2), decodeMs: +(finished - encodedAt).toFixed(2), ...decoded.usage,
    expected: expected[name] ?? 'review; no SceneNodes before confirmation' });
}
const { bytes: good, manifest } = encodeExchange(repeat);
const entries = new Map([...inspectZip(good, EXCHANGE_LIMITS)].map(([path, entry]) => [path, entry.bytes]));
const copied = repeat.documents[0];
copied.slides[0].nodes = Array.from({ length: 100 }, (_, i) => ({ ...copied.slides[0].nodes[0], id: 'repeated-' + i }));
const docBytes = Buffer.from(JSON.stringify(copied));
const entry = manifest.documents[0];
entries.set(entry.path, docBytes);
Object.assign(entry, { bytes: docBytes.length, sha256: sha256Hex(docBytes) });
entries.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
const over = writeZip(entries, EXCHANGE_LIMITS);
await write('repeat-png-100.kartofx', over);
const corrupt = encodeExchange(minimalFixture()).bytes;
corrupt[45] ^= 1;
await write('invalid-crc.kartofx', corrupt);
const geometry = [];
function points(nodes, prefix) {
  for (const [index, node] of nodes.entries()) {
    const path = prefix + '/' + index;
    if (node.kind === 'group') points(node.children, path + '/children');
    else {
      const corners = [[0, 0], [node.w, 0], [node.w, node.h], [0, node.h]];
      const transformed = corners.map(([x, y]) => node.transform.map(([a, b, t]) => +(a * x + b * y + t).toFixed(5)));
      geometry.push({ path, name: node.name, transformed });
    }
  }
}
points(raw.desktop.documents[0].slides[0].nodes, '/documents/0/slides/0/nodes');
await write('desktop.geometry.json', JSON.stringify(geometry, null, 2) + '\n');
await write('expected.json', JSON.stringify(expected, null, 2) + '\n');
await write('measurements.json', JSON.stringify({
  environment: { runtime: process.version, os: process.platform, architecture: process.arch, timings: 'single sequential Node sample; no Figma host' },
  scenarios: measurements,
}, null, 2) + '\n');
