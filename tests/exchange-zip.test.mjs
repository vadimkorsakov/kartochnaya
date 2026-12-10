import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { figmaFixture, fromF0Fixture, minimalFixture } from '../scripts/exchange/fixtures.mjs';
import { ExchangeError, decodeExchange, encodeExchange } from '../src/exchange/index.mjs';

const manifestPath = 'manifest.json';
const documentPath = 'documents/d0001.json';
const array = value => new TextEncoder().encode(value);
const json = value => array(JSON.stringify(value));
const parse = bytes => JSON.parse(new TextDecoder().decode(bytes));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const minimal = encodeExchange(minimalFixture()).bytes;
const store = entries => zipSync(entries, { level: 0 });
const filesOf = bytes => unzipSync(bytes);
const rejected = (callback, code, detail) => assert.throws(callback, error => {
  assert.ok(error instanceof ExchangeError, error.stack);
  assert.equal(error.diagnostic.code, code);
  if (detail) assert.equal(error.diagnostic.detail, detail);
  return true;
});

function offsets(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  const first = view.getUint32(end + 16, true);
  const second = first + 46 + view.getUint16(first + 28, true);
  return { view, end, first, second, secondLocal: view.getUint32(second + 42, true) };
}

function mutate(edit, input = minimal) {
  const output = input.slice();
  edit(offsets(output), output);
  return output;
}

function editFiles(edit, input = minimal) {
  const entries = filesOf(input);
  const manifest = parse(entries[manifestPath]);
  edit(entries, manifest);
  entries[manifestPath] = json(manifest);
  return store(entries);
}

function replaceDocument(bytes) {
  return editFiles((entries, manifest) => {
    entries[documentPath] = bytes;
    manifest.documents[0].bytes = bytes.length;
    manifest.documents[0].sha256 = sha(bytes);
  });
}

function repackage(entries, order) {
  return store(Object.fromEntries(order.map(name => [name, entries[name] ?? array('x')])));
}

test('STORE interoperates with an independent ZIP writer and rejects physical layout anomalies', () => {
  assert.deepEqual(decodeExchange(store(filesOf(minimal))).value, minimalFixture());
  for (const [label, edit, code] of [
    ['wrong EOCD', ({ view, end }) => view.setUint32(end, 0, true), 'zip.end'],
    ['comment', ({ view, end }) => view.setUint16(end + 20, 1, true), 'zip.end'],
    ['multi-disk', ({ view, end }) => view.setUint16(end + 6, 1, true), 'zip.disk-or-count'],
    ['split count', ({ view, end }) => view.setUint16(end + 8, 1, true), 'zip.disk-or-count'],
    ['ZIP64 count', ({ view, end }) => { view.setUint16(end + 8, 0xffff, true); view.setUint16(end + 10, 0xffff, true); }, 'zip.disk-or-count'],
    ['central offset', ({ view, end }) => view.setUint32(end + 16, 0xffffffff, true), 'zip.directory'],
    ['central extent', ({ view, end }) => view.setUint32(end + 12, 15, true), 'zip.directory'],
    ['central signature', ({ view, second }) => view.setUint32(second, 0, true), 'zip.central-header'],
    ['central truncated path', ({ view, second }) => view.setUint16(second + 28, 0xffff, true), 'zip.central-header'],
    ['local signature', ({ view, secondLocal }) => view.setUint32(secondLocal, 0, true), 'zip.local-header'],
    ['overlap', ({ view, second, secondLocal }) => view.setUint32(second + 42, secondLocal - 1, true), 'zip.layout'],
    ['alias offset', ({ view, second }) => view.setUint32(second + 42, 0, true), 'zip.layout'],
    ['gap', ({ view, second, secondLocal }) => view.setUint32(second + 42, secondLocal + 1, true), 'zip.layout'],
    ['local name mismatch', ({ secondLocal }, bytes) => { bytes[secondLocal + 30] ^= 1; }, 'zip.local-path'],
    ['local time mismatch', ({ view, secondLocal }) => view.setUint16(secondLocal + 10, 1, true), 'zip.local-header'],
    ['local CRC mismatch', ({ view, secondLocal }) => view.setUint32(secondLocal + 14, 0, true), 'zip.header-mismatch'],
    ['local packed size mismatch', ({ view, secondLocal }) => view.setUint32(secondLocal + 18, 1, true), 'zip.header-mismatch'],
    ['local unpacked size mismatch', ({ view, secondLocal }) => view.setUint32(secondLocal + 22, 1, true), 'zip.header-mismatch'],
    ['central count smaller', ({ view, end }) => { view.setUint16(end + 8, 1, true); view.setUint16(end + 10, 1, true); }, 'zip.layout'],
  ]) assert.doesNotThrow(() => rejected(() => decodeExchange(mutate(edit)), code), label);
  rejected(() => decodeExchange(minimal.slice(0, -1)), 'zip.end');
  rejected(() => decodeExchange(Uint8Array.from([...minimal, 0])), 'zip.end');
  rejected(() => decodeExchange(Uint8Array.from([0, ...minimal])), 'zip.directory');
});

test('rejects duplicate paths, traversal, aliases, unknown entries and manifest order', () => {
  const entries = filesOf(minimal);
  const alternatives = [
    '../manifest.json', '/manifest.json', 'documents/../manifest.json', 'documents/./d0001.json',
    'documents\\d0001.json', 'documents/d0001\0.json', 'Documents/d0001.json', 'documents/D0001.json',
    'documents/ﬀ.json', 'documents/d0001.json/', 'archive.zip', 'documents/../assets/a.png',
  ];
  for (const path of alternatives) rejected(() => decodeExchange(repackage(entries, [manifestPath, path])), 'zip.path');
  rejected(() => decodeExchange(repackage(entries, [documentPath, manifestPath])), 'zip.manifest-first');
  rejected(() => decodeExchange(repackage(entries, [manifestPath, documentPath, 'documents/unknown.json'])), 'zip.entry-set');
  rejected(() => decodeExchange(repackage(entries, [manifestPath])), 'zip.entry-set');
  const triple = repackage(entries, [manifestPath, documentPath, 'documents/d0002.json']);
  const duplicate = mutate(({ view, second }, bytes) => {
    const next = second + 46 + documentPath.length;
    const local = view.getUint32(next + 42, true);
    bytes.set(array(documentPath), next + 46);
    bytes.set(array(documentPath), local + 30);
  }, triple);
  rejected(() => decodeExchange(duplicate), 'zip.duplicate-path');
  const wireId = minimalFixture();
  wireId.documents[0].id = '../arbitrary/файл.zip';
  assert.equal(encodeExchange(wireId).manifest.documents[0].path, documentPath);
});

test('rejects unsupported versions, flags, metadata fields and file attributes in both headers', () => {
  for (const flags of [1, 2, 8, 0x40, 0x8000]) {
    rejected(() => decodeExchange(mutate(({ view, second, secondLocal }) => {
      view.setUint16(second + 8, flags, true);
      view.setUint16(secondLocal + 6, flags, true);
    })), 'zip.flags');
  }
  for (const field of [30, 32, 34, 36]) {
    rejected(() => decodeExchange(mutate(({ view, second }) => view.setUint16(second + field, 2, true))), 'zip.flags');
  }
  rejected(() => decodeExchange(mutate(({ view, secondLocal }) => view.setUint16(secondLocal + 28, 1, true))), 'zip.local-header');
  rejected(() => decodeExchange(mutate(({ view, secondLocal }) => view.setUint16(secondLocal + 6, 8, true))), 'zip.local-header');
  rejected(() => decodeExchange(mutate(({ view, secondLocal }) => view.setUint16(secondLocal + 8, 8, true))), 'zip.local-header');
  rejected(() => decodeExchange(mutate(({ view, second }) => view.setUint16(second + 6, 45, true))), 'zip.flags');
  for (const attributes of [0xa1ff0000, 0x41ff0010, 0x1000, 8]) {
    rejected(() => decodeExchange(mutate(({ view, second }) => {
      view.setUint16(second + 4, 0x0314, true);
      view.setUint32(second + 38, attributes, true);
    })), 'zip.attributes');
  }
});

test('STORE bounds actual intervals and cannot inflate a compressed stream with truthful or false sizes', () => {
  const entries = filesOf(minimal);
  // A small synthetic compressed entry exercises rejection independently of the size threshold.
  const source = array(' '.repeat(32_768));
  const compressed = zipSync({
    [manifestPath]: [entries[manifestPath], { level: 0 }],
    [documentPath]: [source, { level: 6 }],
  });
  const lying = mutate(({ view, second, secondLocal }) => {
    assert.equal(view.getUint16(second + 10, true), 8);
    assert.ok(view.getUint32(second + 20, true) < 128);
    view.setUint32(second + 24, 128, true);
    view.setUint32(secondLocal + 22, 128, true);
  }, compressed);
  for (const bytes of [compressed, lying]) rejected(() => decodeExchange(bytes), 'zip.method');
  const forgedStore = mutate(({ view, second, secondLocal }) => {
    const packed = view.getUint32(second + 20, true);
    view.setUint16(second + 10, 0, true);
    view.setUint16(secondLocal + 8, 0, true);
    view.setUint32(second + 24, packed, true);
    view.setUint32(secondLocal + 22, packed, true);
  }, compressed);
  rejected(() => decodeExchange(forgedStore), 'zip.manifest-size');
  for (const changedSize of [1, 10_000]) {
    rejected(() => decodeExchange(mutate(({ view, second, secondLocal }) => {
      for (const field of [20, 24]) view.setUint32(second + field, changedSize, true);
      for (const field of [18, 22]) view.setUint32(secondLocal + field, changedSize, true);
    })), 'zip.layout');
  }
  rejected(() => decodeExchange(mutate(({ view, second }) => view.setUint32(second + 24, 0x7fffffff, true))), 'zip.size');
  rejected(() => decodeExchange(minimal, { limits: { archiveBytes: minimal.length - 1 } }), 'limit.exceeded', 'archiveBytes');
  const actual = entries[manifestPath].length + entries[documentPath].length;
  rejected(() => decodeExchange(minimal, { limits: { payloadBytes: actual - 1 } }), 'limit.exceeded', 'payloadBytes');
  assert.equal(decodeExchange(minimal, { limits: { payloadBytes: actual } }).usage.documents, 1);
});

test('CRC and SHA apply to physical payloads and to all listed documents and assets', () => {
  const desktop = encodeExchange(fromF0Fixture(figmaFixture('desktop')));
  const assetPath = desktop.manifest.assets[0].path;
  const brokenManifest = mutate((_, bytes) => { bytes[30 + manifestPath.length] ^= 1; });
  rejected(() => decodeExchange(brokenManifest), 'zip.crc');
  rejected(() => decodeExchange(mutate(({ view, second, secondLocal }) => {
    view.setUint32(second + 16, 0, true);
    view.setUint32(secondLocal + 14, 0, true);
  })), 'zip.crc');
  for (const path of [documentPath, assetPath]) {
    const entries = filesOf(desktop.bytes);
    const raw = entries[path];
    const location = Buffer.from(desktop.bytes).indexOf(raw);
    assert.ok(location > 0);
    const broken = desktop.bytes.slice();
    broken[location] ^= 1;
    rejected(() => decodeExchange(broken), 'zip.crc');
    raw[0] ^= 1;
    rejected(() => decodeExchange(store(entries)), 'zip.sha256');
  }
  rejected(() => decodeExchange(editFiles((entries, manifest) => { manifest.documents[0].bytes--; })), 'zip.manifest-size');
  rejected(() => decodeExchange(editFiles((entries, manifest) => {
    manifest.assets[0].sha256 = '0'.repeat(64);
  }, desktop.bytes)), 'image.asset-path');
  rejected(() => decodeExchange(editFiles((entries, manifest) => {
    manifest.assets[0].width++;
  }, desktop.bytes)), 'image.declaration-mismatch');
  const withoutImageNodes = json(minimalFixture().documents[0]);
  rejected(() => decodeExchange(editFiles((entries, manifest) => {
    entries[documentPath] = withoutImageNodes;
    manifest.documents[0].bytes = withoutImageNodes.length;
    manifest.documents[0].sha256 = sha(withoutImageNodes);
  }, desktop.bytes)), 'graph.asset-unused');
});

test('manifest compatibility and exact membership are checked before reading document payloads', () => {
  const future = editFiles((_, m) => { m.version.minor = 4; m.optionalField = true; });
  const decoded = decodeExchange(future);
  assert.deepEqual(decoded.warnings.map(x => x.code), ['field.unknown', 'version.minor-forward']);
  assert.equal(decoded.value.version.minor, 4);
  assert.equal(decodeExchange(encodeExchange(decoded.value).bytes).value.version.minor, 0);
  for (const [edit, code] of [
    [m => { m.version.major = 2; }, 'version.unsupported'],
    [m => { m.version.minor = 2; m.minReader.minor = 1; }, 'version.unsupported'],
    [m => { m.minReader.major = 0; }, 'version.unsupported'],
    [m => { m.requiredCapabilities = ['future.capability']; }, 'capability.unsupported'],
    [m => { m.requiredCapabilities = ['raster.jpeg', 'raster.jpeg']; }, 'capability.duplicate'],
    [m => { m.createdAt = '2026-02-31T00:00:00.000Z'; }, 'value.timestamp'],
    [m => { m.format = 'kartochnaya-figma-f0'; }, 'version.format'],
    [m => { m.documents[0].path = 'documents/d9999.json'; }, 'zip.entry-set'],
  ]) rejected(() => decodeExchange(editFiles((entries, manifest) => {
    entries[documentPath][0] ^= 1;
    edit(manifest);
  })), code);
  const known = editFiles((_, m) => { m.requiredCapabilities = ['raster.jpeg', 'raster.png']; });
  assert.deepEqual(decodeExchange(known).value.requiredCapabilities, ['raster.jpeg', 'raster.png']);
});

test('JSON rejects duplicate keys, invalid UTF-8/Unicode, dangerous keys, deep unknowns and non-JSON data', () => {
  const cases = [
    [array('{"name":0,"\\u006eame":1}'), 'json.duplicate-key'],
    [array('{"outer":{"__proto__":{}}}'), 'value.key'],
    [array('{"outer":{"constructor":{}}}'), 'value.key'],
    [array('{"value":"\\udc00"}'), 'text.invalid-unicode'],
    [array('{"value":1e500}'), 'value.json'],
    [array('{"value":0,}'), 'json.syntax'],
    [array('[1,]'), 'json.syntax'],
    [array('"raw\ntext"'), 'json.syntax'],
    [array('"bad \\q"'), 'json.syntax'],
    [array('true null'), 'json.syntax'],
    [array('['.repeat(65) + '0' + ']'.repeat(65)), 'limit.exceeded'],
    [Uint8Array.of(0x22, 0xc0, 0xaf, 0x22), 'json.utf8'],
    [Uint8Array.of(0x22, 0xed, 0xa0, 0x80, 0x22), 'json.utf8'],
    [Uint8Array.of(0xef, 0xbb, 0xbf, 0x7b, 0x7d), 'json.syntax'],
  ];
  for (const [bytes, code] of cases) rejected(() => decodeExchange(replaceDocument(bytes)), code);
  const document = minimalFixture().documents[0];
  document.name = '" \\ \u0000 👩‍💻';
  assert.equal(decodeExchange(replaceDocument(json(document))).value.documents[0].name, document.name);
});

test('JPEG and PNG sniffing, declared dimensions, malformed headers, CRC, and aggregate asset caps', () => {
  const png = readFileSync(new URL('./fixtures/sample.png', import.meta.url));
  // 3 × 2 RGB test image encoded as baseline and progressive JPEG.
  const jpegFixtures = [
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJEAkH3/2Q==',
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUAQEAAAAAAAAAAAAAAAAAAAAF/9oADAMBAAIQAxAAAAGQEj//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAn//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/AX//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/AX//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/An//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/IX//2gAMAwEAAgADAAAAEAP/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EH//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q==',
  ].map(data => Buffer.from(data, 'base64'));
  const all = [png, ...jpegFixtures];
  function withAssets(items) {
    const input = minimalFixture();
    input.assets = items;
    input.documents[0].slides[0].nodes = items.map(({ bytes }, i) => ({
      id: 'n' + i, name: '', kind: 'rect', visible: true, locked: false, w: 4, h: 4,
      transform: [[1, 0, 0], [0, 1, 0]], opacity: 1, image: { mode: 'FIT', id: sha(bytes) },
    }));
    return input;
  }
  const input = withAssets(all.map(bytes => ({ bytes })));
  const bytes = encodeExchange(input).bytes;
  for (const image of decodeExchange(bytes).value.assets) {
    assert.equal(sha(image.bytes), image.id);
    if (image.mime === 'image/jpeg') assert.deepEqual([image.width, image.height], [3, 2]);
  }
  for (const [limit, number] of [
    ['assetBytes', 140], ['assets', 2], ['totalAssetBytes', 500], ['totalImagePixels', 773], ['imageDimension', 16],
    ['imagePixels', 600], ['imageSections', 1],
  ]) {
    const options = { limits: { [limit]: number } };
    rejected(() => encodeExchange(input, options), 'limit.exceeded', limit);
    rejected(() => decodeExchange(bytes, options), 'limit.exceeded', limit);
  }
  for (const [asset, code] of [
    [{ bytes: png, mime: 'image/jpeg' }, 'image.declaration-mismatch'],
    [{ bytes: png, id: '0'.repeat(64) }, 'image.declaration-mismatch'],
    [{ bytes: array('<svg/>') }, 'image.codec-unsupported'],
    [{ bytes: minimal }, 'image.codec-unsupported'],
    [{ bytes: png.subarray(0, 26) }, 'image.png-header'],
    [{ bytes: png.subarray(0, -1) }, 'image.png-header'],
    [{ bytes: jpegFixtures[0].subarray(0, -2) }, 'image.jpeg-header'],
    [{ bytes: jpegFixtures[0].subarray(0, 12) }, 'image.jpeg-header'],
    [{ bytes: Uint8Array.from([...jpegFixtures[0], 0]) }, 'image.jpeg-header'],
  ]) rejected(() => encodeExchange(withAssets([asset])), code);
  const corrupted = Buffer.from(png);
  corrupted[23] ^= 1;
  rejected(() => encodeExchange(withAssets([{ bytes: corrupted }])), 'image.png-crc');
  const swappedMime = editFiles((_, m) => { m.assets.find(a => a.codec === 'jpeg').mime = 'image/png'; }, bytes);
  rejected(() => decodeExchange(swappedMime), 'image.declaration-mismatch');
});
