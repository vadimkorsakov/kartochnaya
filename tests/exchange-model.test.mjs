import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { f0Samples, fromF0Fixture, minimalFixture, repeatedPngFixture } from '../scripts/exchange/fixtures.mjs';
import {
  EXCHANGE_FORMAT, EXCHANGE_VERSION, ExchangeError, decodeExchange, encodeExchange, exchangeSchema,
  normalizeExchange, validateExchange,
} from '../src/exchange/index.mjs';
import { writeZip } from '../src/exchange/zip.mjs';
import { EXCHANGE_LIMITS } from '../src/exchange/data.mjs';

const png = readFileSync(new URL('./fixtures/sample.png', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const assetId = sha(png);
const slide = packet => packet.documents[0].slides[0];
const rect = (id, fields = {}) => ({
  id, name: id, kind: 'rect', visible: true, locked: false, w: 42, h: 21,
  transform: [[0, 1, -8], [1, 0, 14]], opacity: 1, ...fields,
});
const textStyle = {
  font: { family: 'Inter', style: 'Regular' }, size: 20, fill: { color: '#AABBCC', opacity: 0.6 },
  letterSpacing: 0.25, lineHeight: 1.15, decoration: 'NONE',
};
const texter = (value = 'Я👩‍💻e\u0301\n\n', runs = []) => rect('text', {
  kind: 'text', text: { value, base: textStyle, runs, align: 'JUSTIFIED', vertical: 'CENTER' },
});
const run = (start, end) => ({ start, end, ...textStyle, size: 21 });
const changed = (edit, input = minimalFixture()) => {
  edit(input);
  return input;
};
const rejects = (action, code, detail) => assert.throws(action, error => {
  assert.ok(error instanceof ExchangeError, error.stack);
  assert.equal(error.diagnostic.severity, 'error');
  assert.equal(error.diagnostic.code, code);
  assert.equal(typeof error.diagnostic.path, 'string');
  if (detail) assert.equal(error.diagnostic.detail, detail);
  return true;
});

test('minimal template, empty node list, formal schema, and exact STORE/JSON round trip', () => {
  const input = minimalFixture();
  const encoded = encodeExchange(input);
  const decoded = decodeExchange(encoded.bytes);
  const files = unzipSync(encoded.bytes);
  assert.deepEqual(Object.keys(files), ['manifest.json', 'documents/d0001.json']);
  assert.deepEqual(decoded.value, input);
  assert.deepEqual(decoded.manifest, encoded.manifest);
  assert.deepEqual(encodeExchange(decoded.value).bytes, encoded.bytes);
  const doc = encoded.manifest.documents[0];
  assert.equal(sha(files[doc.path]), doc.sha256);
  const schema = exchangeSchema();
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.deepEqual(schema.anyOf, [{ $ref: '#/$defs/manifest' }, { $ref: '#/$defs/document' }]);
  assert.equal(schema.$defs.manifest.properties.format.const, EXCHANGE_FORMAT);
  for (const key of schema.$defs.manifest.required) {
    const broken = structuredClone(input);
    delete broken[key];
    rejects(() => encodeExchange(broken), key === 'format' ? 'version.format' :
      key === 'documents' || key === 'assets' ? 'value.array' : 'value.required');
  }
  schema.$defs.document.required.length = 0;
  assert.ok(exchangeSchema().$defs.document.required.length > 0);
});

test('explicit font axes are rejected before a missing face can be substituted', () => {
  const packet = changed(value => { slide(value).nodes = [texter()]; });
  const encoded = encodeExchange(packet);
  const files = new Map(Object.entries(unzipSync(encoded.bytes)));
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const [entry] = encoded.manifest.documents;
  const document = JSON.parse(decoder.decode(files.get(entry.path)));
  const font = document.slides[0].nodes[0].text.base.font;
  font.family = 'Unavailable Font';
  font.variationSettings = { wght: 725 };
  const data = encoder.encode(JSON.stringify(document));
  files.set(entry.path, data);
  const manifest = JSON.parse(decoder.decode(files.get('manifest.json')));
  manifest.documents[0].bytes = data.byteLength;
  manifest.documents[0].sha256 = sha(data);
  files.set('manifest.json', encoder.encode(JSON.stringify(manifest)));
  const archive = writeZip(files, EXCHANGE_LIMITS);
  assert.throws(() => decodeExchange(archive), error =>
    error.diagnostic?.code === 'value.unexpected-field' &&
    error.diagnostic.path.endsWith('/text/base/font/variationSettings'));
});

test('fixture parity includes accepted Figma Desktop edits, native contents, series and F0 template', () => {
  const sources = f0Samples();
  for (const source of Object.values(sources)) {
    const input = fromF0Fixture(source);
    const expected = normalizeExchange(input);
    const encoded = encodeExchange(input);
    const decoded = decodeExchange(encoded.bytes);
    assert.deepEqual(decoded.value, expected.value);
    assert.deepEqual(decoded.warnings, []);
    assert.deepEqual(decoded.usage, encoded.usage);
    assert.deepEqual(encodeExchange(decoded.value).bytes, encoded.bytes);
    for (const asset of decoded.value.assets) assert.equal(sha(asset.bytes), asset.id);
  }
  const desktop = decodeExchange(encodeExchange(fromF0Fixture(sources.desktop)).bytes).value;
  const canvas = slide(desktop);
  assert.deepEqual([canvas.width, canvas.height], [420, 300]);
  assert.deepEqual(canvas.nodes.map(n => n.kind), ['rect', 'group']);
  const [base, photo, text, nested] = canvas.nodes[1].children;
  assert.equal(base.fill.color, '#ff0004');
  assert.equal(photo.image.id, assetId);
  assert.equal(photo.extensions.kartochnaya.clipBaseHint, base.provenance.sourceId);
  assert.deepEqual(nested.children[0].transform, sources.desktop.documents[0].slides[0].nodes[1].children[3].children[0].transform);
  assert.equal(nested.children[0].transform[1][2], 111.03985595703125);
  const [[a, b], [c, d]] = nested.children[1].transform;
  assert.ok(a * d - b * c < 0);
  assert.deepEqual(text.text.runs.map(r => [r.start, r.end]), [[0, 1], [1, 6], [6, 7], [7, 8], [8, 40]]);
  assert.ok(text.text.value.includes('👩‍💻'));
  assert.ok(text.text.value.includes('e\u0301\n\nПроверка обратного импорта\n'));
  assert.notEqual(text.extensions.kartochnaya.textSha256, sha(text.text.value));
  assert.deepEqual(Buffer.from(desktop.assets[0].bytes), png);
  assert.deepEqual(desktop.diagnostics.map(d => d.code), [
    ...sources.desktop.diagnostics.map(d => d.code), 'f0.facets-omitted',
  ]);
  assert.equal(desktop.diagnostics[0].path, '/documents/0/slides/0/nodes/1/children/2');
  const series = decodeExchange(encodeExchange(fromF0Fixture(sources.series)).bytes).value;
  assert.deepEqual(series.documents.map(d => d.kind), ['card', 'template']);
  assert.deepEqual(series.documents[0].slides.map(s => [s.id, s.width, s.height]), [['first', 320, 240], ['second', 420, 300]]);
});

test('IR copies plain input and assets, normalizes styles, and ignores optional fields with addresses', () => {
  const input = changed(packet => {
    packet.sourceDetail = { nested: true };
    slide(packet).nodes = [
      rect('graphic', { image: { mode: 'FIT', id: assetId }, fill: { color: '#AABBCC', opacity: 0.7 },
        stroke: { color: '#AABBCC', opacity: 0.25, width: 3 } }),
      texter(undefined, [run(1, 6), run(7, 8)]),
    ];
    packet.assets = [{ bytes: Buffer.from(png) }, { bytes: Buffer.from(png) }];
    packet.extensions = { uno: { optional: 2 }, figma: { origin: '2:15', version: 1 } };
  });
  const result = normalizeExchange(input);
  assert.equal(result.usage.imageReferences, 1);
  assert.equal(result.value.assets.length, 1);
  assert.deepEqual(result.value.extensions, { figma: { version: 1, origin: '2:15' } });
  assert.deepEqual(result.warnings.map(x => [x.code, x.path]), [
    ['extension.unknown', '/extensions/uno'], ['field.unknown', '/sourceDetail'],
  ]);
  const [graphic, label] = slide(result.value).nodes;
  assert.deepEqual(graphic.fill, { color: '#aabbcc', opacity: 0.7 });
  assert.deepEqual(graphic.stroke, { color: '#aabbcc', opacity: 0.25, width: 3 });
  assert.equal(label.text.value, 'Я👩‍💻e\u0301\n\n');
  assert.ok(label.text.runs.every(r => r.textCase === 'ORIGINAL'));
  assert.equal(input.documents[0].slides[0].nodes[1].text.base.fill.color, '#AABBCC');
  assert.equal(input.documents[0].slides[0].nodes[1].text.runs[0].textCase, undefined);
  const original = input.assets[0].bytes[0];
  result.value.assets[0].bytes[0] ^= 0xff;
  assert.equal(input.assets[0].bytes[0], original);
  input.assets[1].bytes[0] ^= 0xff;
  assert.ok(result.value.assets[0].bytes.buffer !== input.assets[1].bytes.buffer);
  const encoded = encodeExchange(changed(p => { p.assets = []; slide(p).nodes = []; }, input));
  const snapshot = encoded.bytes.slice();
  const decoded = decodeExchange(encoded.bytes);
  assert.deepEqual(encoded.bytes, snapshot);
  decoded.value.documents[0].name = 'outside';
  assert.equal(decodeExchange(encoded.bytes).value.documents[0].name, 'Пустой шаблон');
});

test('unreferenced assets are omitted with a diagnostic and reference amplification has sink budgets', () => {
  const result = encodeExchange(changed(p => { p.assets = [{ bytes: png }]; }));
  assert.deepEqual(result.manifest.assets, []);
  assert.equal(result.warnings[0].code, 'graph.asset-dropped');
  const input = changed(p => {
    p.assets = [{ bytes: png }];
    slide(p).nodes = [rect('one', { image: { id: assetId, mode: 'FIT' } }), rect('two', { image: { id: assetId, mode: 'FILL' } })];
  });
  for (const [budget, limit] of [['imageReferences', 1], ['referencedAssetBytes', png.length], ['referencedImagePixels', 768]]) {
    rejects(() => validateExchange(input, { limits: { [budget]: limit } }), 'limit.exceeded', budget);
    const bytes = encodeExchange(input).bytes;
    rejects(() => decodeExchange(bytes, { limits: { [budget]: limit } }), 'limit.exceeded', budget);
  }
  const f0 = fromF0Fixture(repeatedPngFixture(960, 100));
  rejects(() => encodeExchange(f0), 'limit.exceeded', 'referencedAssetBytes');
  slide(f0).nodes.length = 20;
  assert.equal(validateExchange(f0).usage.imageReferences, 20);
});

test('graph rejects ambiguous IDs, missing assets and shapes with incompatible fields', () => {
  const cases = [
    [p => { p.documents.push(structuredClone(p.documents[0])); }, 'graph.duplicate-id'],
    [p => { p.documents[0].kind = 'card'; p.documents[0].slides.push(structuredClone(slide(p))); }, 'graph.duplicate-id'],
    [p => { p.documents[0].slides.push({ ...slide(p), id: 'later' }); }, 'graph.template-slide-count'],
    [p => { slide(p).nodes = [rect('a'), { id: 'g', kind: 'group', name: '', visible: true, locked: false, children: [rect('a')] }]; }, 'graph.duplicate-id'],
    [p => { slide(p).nodes = [rect('a', { image: { id: assetId, mode: 'CROP' } })]; }, 'graph.asset-missing'],
    [p => { slide(p).nodes = [rect('a', { kind: 'arbitrary' })]; }, 'node.kind-unsupported'],
    [p => { slide(p).nodes = [rect('a', { children: [] })]; }, 'value.unexpected-field'],
    [p => { slide(p).nodes = [rect('a', { transform: [[1, 0, 2], [1, 0, 2]] })]; }, 'geometry.singular'],
    [p => { slide(p).nodes = [rect('a', { corner: 15 })]; }, 'geometry.corner'],
    [p => { slide(p).nodes = [rect('a', { opacity: -1 })]; }, 'value.number'],
    [p => { slide(p).nodes = [rect('a', { w: Infinity })]; }, 'value.json'],
  ];
  for (const [edit, code] of cases) rejects(() => encodeExchange(changed(edit)), code);
  const cropped = changed(p => {
    p.assets = [{ bytes: png }];
    slide(p).nodes = [rect('a', { image: { id: assetId, mode: 'CROP' } })];
  });
  rejects(() => encodeExchange(cropped), 'image.crop-transform');
  slide(cropped).nodes[0].image.transform = [[0.5, 0, 0.2], [0, 0.5, 0.1]];
  assert.deepEqual(slide(decodeExchange(encodeExchange(cropped).bytes).value).nodes, slide(cropped).nodes);
});

test('UTF-16 permits grapheme and base-style gap boundaries but rejects overlaps and split surrogate pairs', () => {
  for (const [runs, code] of [
    [[run(1, 2)], 'text.surrogate-boundary'],
    [[run(2, 6)], 'text.surrogate-boundary'],
    [[run(0, 6), run(1, 6)], 'text.range'],
    [[run(0, 1), run(0, 0)], 'value.number'],
    [[run(0.5, 1)], 'value.number'],
    [[run(0, 100)], 'text.range'],
  ]) rejects(() => encodeExchange(changed(p => { slide(p).nodes = [texter(undefined, runs)]; })), code);
  const good = changed(p => { slide(p).nodes = [texter(undefined, [run(1, 3), run(7, 8)])]; });
  assert.equal(slide(decodeExchange(encodeExchange(good).bytes).value).nodes[0].text.value, 'Я👩‍💻e\u0301\n\n');
  for (const value of ['\ud800', '\ud800A', '\udc00']) {
    rejects(() => encodeExchange(changed(p => { slide(p).nodes = [texter(value)]; })), 'text.invalid-unicode');
  }
});

test('metadata, unknowns, cycles, accessors and prototype pollution are bounded before publication', () => {
  const input = changed(p => {
    p.extensions = { figma: { version: 2, origin: 'future' }, unknown: { a: 1 } };
    p.provenance = { source: 'figma', sourceId: '4:19' };
  });
  const normalized = normalizeExchange(input);
  assert.deepEqual(normalized.value.extensions, {});
  assert.deepEqual(normalized.value.provenance, input.provenance);
  assert.deepEqual(normalized.warnings.map(d => d.code), ['extension.version-unknown', 'extension.unknown']);
  rejects(() => encodeExchange(input, { limits: { metadataBytesPerObject: 30 } }), 'limit.exceeded', 'metadataBytesPerObject');
  rejects(() => encodeExchange(input, { limits: { metadataBytes: 30 } }), 'limit.exceeded', 'metadataBytes');
  rejects(() => encodeExchange(input, { limits: { metadataDepth: 1 } }), 'limit.exceeded', 'metadataDepth');
  rejects(() => encodeExchange(input, { limits: { metadataKeys: 3 } }), 'limit.exceeded', 'metadataKeys');

  const getter = () => assert.fail('accessor executed');
  rejects(() => encodeExchange(changed(p => Object.defineProperty(p, 'ignored', { enumerable: true, get: getter }))), 'value.property');
  rejects(() => encodeExchange(changed(p => Object.defineProperty(slide(p).nodes, '0', { enumerable: true, get: getter }))), 'value.property');
  rejects(() => encodeExchange(changed(p => { slide(p).nodes = new Array(1); })), 'value.array');
  rejects(() => encodeExchange(changed(p => { p.extensions = {}; p.extensions.unknown = p.extensions; })), 'graph.cycle');
  rejects(() => encodeExchange(changed(p => { p.extensions = JSON.parse('{"unknown":{"__proto__":{"polluted":true}}}'); })), 'value.key');
  rejects(() => encodeExchange(changed(p => { p.extensions = Object.create({ inherited: true }); })), 'value.object');
  rejects(() => encodeExchange(changed(p => { p.provenance = { source: 'figma', sourceId: 'https://example.invalid' }; })), 'value.pattern');
  rejects(() => encodeExchange(changed(p => { p.provenance = { source: 'figma', sourceId: 'data:text' }; })), 'value.pattern');
  assert.equal({}.polluted, undefined);
});

test('limits cover aggregate JSON, object count, layer depth, and text across documents', () => {
  const input = changed(p => {
    const first = rect('one');
    slide(p).nodes = [
      { id: 'group', name: '', kind: 'group', visible: true, locked: false, children: [first] },
      texter(undefined, [run(0, 1), run(1, 6)]),
    ];
    p.documents.push({ ...p.documents[0], id: 'second', slides: [{ ...slide(p) }] });
  });
  const bytes = encodeExchange(input).bytes;
  for (const [limit, number] of [
    ['documents', 1], ['slides', 1], ['nodes', 4], ['groupDepth', 0], ['textUnits', 12],
    ['runs', 3], ['runsPerLayer', 1], ['textUnitsPerLayer', 4], ['jsonDepth', 3], ['jsonValues', 20],
    ['objectKeys', 8], ['jsonBytes', 250], ['documentBytes', 250], ['manifestBytes', 250], ['payloadBytes', 1000],
  ]) {
    const options = { limits: { [limit]: number } };
    rejects(() => encodeExchange(input, options), 'limit.exceeded', limit);
    rejects(() => decodeExchange(bytes, options), 'limit.exceeded', limit);
  }
  rejects(() => encodeExchange(input, { limits: { jsonDepth: 1000 } }), 'limit.invalid');
  rejects(() => encodeExchange(changed(p => { p.version = { major: EXCHANGE_VERSION.major + 1, minor: 0 }; })), 'version.unsupported');
});
