import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EXCHANGE_FORMAT, decodeExchange, encodeExchange, typographyEnvelope } from '../src/exchange/index.mjs';
import { projectExchangeAffine, planKartochnayaImport, stageKartochnayaDocuments, exchangeFontKey } from '../src/exchange/adapters/kartochnaya-import.mjs';
import { resolveRichTextStyle } from '../src/render/rich-text-layout.mjs';
import { decodeRaster } from '../src/exchange/raster-pixels.mjs';
import { encodeKartochnayaSnapshot } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { remapDocumentGraph } from '../src/model/canvas-graph.mjs';

const font = { family: 'Arial', style: 'Regular' };
const faces = new Map([[exchangeFontKey(font), { family: 'Arial', style: 'normal', weight: 400 }]]);
const generation = () => { let n = 0; return () => 'new-' + ++n; };
const staged = plan => stageKartochnayaDocuments(plan, { projectId: 'target', generateId: generation(), faces, now: 123 });
const solid = (color, opacity = 1) => ({ color, opacity });
const svgLike = { id: 'rect', kind: 'rect', name: 'rect', visible: true, locked: false,
  w: 60, h: 40, opacity: .7, transform: [[0, 1, -8], [1, 0, 5]], fill: solid('#654321', .3),
  stroke: { ...solid('#083317', .25), width: 3 }, corner: 5 };
const textValue = 'А👩‍🚀е́\n\nТекст\n';
const base = { font, size: 20, fill: solid('#333333', .4), decoration: 'UNDERLINE',
  underline: { color: solid('#113355', .5), pattern: 'WAVY' }, letterSpacing: -1.5, lineHeight: 1.3 };
const text = { ...svgLike, id: 'text', kind: 'text', locked: true, fill: undefined, stroke: undefined, corner: undefined, text: {
  value: textValue, base, align: 'JUSTIFIED', vertical: 'BOTTOM', clip: true,
  runs: [{ ...base, start: 1, end: 6, size: 32, fill: solid('#000000', 1), decoration: 'UNDERLINE', underline: undefined, lineHeight: .8 },
    { ...base, start: 6, end: 8, fill: undefined, decoration: 'NONE', underline: undefined }],
  paragraphs: [{ start: 0, end: textValue.indexOf('\n'), list: 'ORDERED' }],
} };
const slide = (id, nodes) => ({ id, name: id, width: 320, height: 240, nodes });
const document = (id, kind, slides) => ({ id, kind, name: id, slides });
function packet(documents, assets = [], extra = {}) {
  return JSON.parse(JSON.stringify({
    format: EXCHANGE_FORMAT, ...typographyEnvelope(documents, assets.length ? ['raster.png'] : []),
    createdAt: '2026-12-01T00:00:00.000Z', producer: { id: 'figma', version: 'test' },
    diagnostics: [], documents, ...extra, assets: [],
  }));
}
function encoded(documents, assets = [], extra) {
  return encodeExchange({ ...packet(documents, assets, extra), assets }).bytes;
}
const errorCode = code => error => error.diagnostic?.code === code;

test('inverse affine preserves centers and corners for both reflections and refuses geometry outside the profile', () => {
  for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const theta = -2.135, a = sx * Math.cos(theta), b = -sy * Math.sin(theta), c = sx * Math.sin(theta), d = sy * Math.cos(theta);
    const x = -809, y = 81, w = 137.5, h = 41;
    const native = projectExchangeAffine([[a, b, x + (w - a*w - b*h)/2], [c, d, y + (h - c*w - d*h)/2]], w, h);
    const angle = native.rotation * Math.PI / 180;
    assert.ok(Math.abs(native.x - x) < 1e-8 && Math.abs(native.y - y) < 1e-8);
    assert.ok(Math.abs(Math.cos(angle) - a) < 1e-8);
    assert.ok(Math.abs((native.flipY ? -1 : 1) * Math.cos(angle) - d) < 1e-8);
  }
  for (const matrix of [[[2, 0, 0], [0, 1, 0]], [[1, .02, 0], [0, 1, 0]], [[0, 0, 0], [0, 1, 0]]]) {
    assert.throws(() => projectExchangeAffine(matrix, 500, 300), errorCode('import.affine'));
  }
  assert.throws(() => projectExchangeAffine([[1, 0, 1e6], [0, 1, 1e6]], 1, 1), errorCode('import.coordinates'));
});

test('stages native layers, nested groups, ordered slides, exact styles and stable independent active mirrors', async () => {
  const group = { id: 'group', name: 'group', kind: 'group', visible: false, locked: true, children: [
    svgLike, { id: 'nested', kind: 'group', name: 'nested', visible: true, locked: false, children: [text] },
  ] };
  const documents = [document('old-doc', 'card', [slide('a', [group]), slide('b', [{ ...svgLike, kind: 'ellipse', corner: undefined }])])];
  const bytes = encoded(documents);
  const bytesBefore = bytes.slice();
  const plan = await planKartochnayaImport(bytes);
  const [doc] = await staged(plan);
  assert.deepEqual(await staged(plan), [doc]);
  assert.deepEqual(bytes, bytesBefore);
  assert.equal(doc.projectId, 'target');
  assert.equal(doc.activeSlideIndex, 0);
  assert.deepEqual(doc.slides.map(s => s.label), ['a', 'b']);
  assert.deepEqual(doc.elements, doc.slides[0].elements);
  assert.notEqual(doc.elements, doc.slides[0].elements);
  assert.notEqual(doc.elements[0].id, doc.slides[1].elements[0].id);
  assert.equal(doc.slides[1].elements[0].type, 'circle');
  assert.deepEqual(doc.elements.map(e => e.name), ['rect', 'rect']);
  const [parent, nested] = doc.groups;
  assert.equal(nested.parentId, parent.id);
  assert.equal(parent.visible, false);
  assert.equal(parent.locked, true);
  assert.equal(doc.elements[1].groupId, nested.id);
  assert.equal(doc.backgroundAlpha, 0);
  assert.equal(doc.elements[0].opacity, 70);
  assert.equal(doc.elements[0].fillOpacity, 30);
  assert.equal(doc.elements[0].strokeOpacity, 25);
  const layer = doc.elements[1];
  assert.equal(layer.type, 'text');
  assert.equal(layer.locked, true);
  assert.equal(layer.text, textValue);
  assert.equal(layer.exchangeTextClip, true);
  assert.equal(layer.textRunsBaseFontSize, 20);
  assert.equal(layer.paragraphRuns[0].style.listKind, 'ordered');
  assert.deepEqual(layer.textRuns.map(({start, end}) => [start, end]), [[1, 6], [6, 8]]);
  const first = resolveRichTextStyle(layer, layer.textRuns[0].style);
  assert.equal(first.fontSize, 32);
  assert.equal(first.lineHeight * first.fontSize, 25.6);
  assert.equal(first.fillOpacity, 100);
  assert.equal(first.underlineDetails.style, 'solid');
  assert.equal(first.underlineDetails.color, 'inherit');
  assert.equal(resolveRichTextStyle(layer, layer.textRuns[1].style).underline, false);
});

test('uses current raster bytes and fit modes, deduplicates decoding, and counts active mirrors', async () => {
  const bytes = await readFile(new URL('./fixtures/sample.png', import.meta.url));
  const image = new Uint8Array(bytes);
  const { sha256Hex } = await import('../src/exchange/zip.mjs');
  const id = sha256Hex(image);
  let decodes = 0;
  const make = kind => encoded([document('d', kind, [slide('s', [
    { ...svgLike, fill: undefined, image: { id, mode: 'FIT' } },
    { ...svgLike, id: 'second', fill: undefined, image: { id, mode: 'FILL' } },
  ])])], [{ bytes: image }]);
  const options = { validatePixels(asset) { decodes++; decodeRaster(asset); } };
  const plan = await planKartochnayaImport(make('card'), options);
  assert.equal(decodes, 1);
  const [doc] = await staged(plan);
  assert.deepEqual(doc.elements.map(e => e.imageFit), ['fit', 'fill']);
  const url = 'data:image/png;base64,' + bytes.toString('base64');
  assert.ok(doc.elements.every(e => e.imageSrc === url));
  const template = await planKartochnayaImport(make('template'), options);
  assert.ok(plan.estimate.storedBytes > template.estimate.storedBytes);
  assert.equal((await staged(template))[0].type, 'template');
});

test('a Figma series becomes one template, with a matching mirror and an independent clone', async () => {
  const plan = await planKartochnayaImport(encoded([
    document('series', 'card', [slide('first', [svgLike]), {
      ...slide('second', [text]), width: 400, height: 500, background: solid('#ab1234', .75),
    }]),
    document('single', 'template', [slide('only', [svgLike])]),
  ]));
  const generateId = generation();
  const stage = destinationType => stageKartochnayaDocuments(plan, { projectId: 'target', destinationType, generateId, faces });
  const cards = await stage('card');
  assert.deepEqual(cards.map(doc => [doc.type, doc.slides.length]), [['card', 2], ['card', 1]]);
  const [template, single] = await stage('template');
  assert.equal(template.title, 'series');
  assert.equal(template.type, 'template');
  assert.equal(template.activeSlideIndex, 0);
  assert.equal(single.title, 'single');
  assert.equal(single.type, 'template');
  assert.equal(single.slides, undefined);
  assert.deepEqual(template.elements, template.slides[0].elements);
  assert.notEqual(template.elements, template.slides[0].elements);
  assert.deepEqual(template.slides.map(s => [s.label, s.width, s.height, s.backgroundAlpha]),
    [['first', 320, 240, 0], ['second', 400, 500, 75]]);
  const copy = remapDocumentGraph(template, generateId);
  copy.slides[1].elements[0].text = 'Новая карточка';
  assert.notEqual(copy.slides[1].elements[0].id, template.slides[1].elements[0].id);
  assert.equal(template.slides[1].elements[0].text, textValue);
});

test('export offers either the active template canvas or an existing wire-format series', async () => {
  const plan = await planKartochnayaImport(encoded([
    document('series', 'card', [slide('first', [svgLike]), { ...slide('second', [svgLike]), width: 500 }]),
  ]));
  const [template] = await stageKartochnayaDocuments(plan, {
    projectId: 'target', destinationType: 'template', generateId: generation(),
  });
  const { id, label, createdAt, ...root } = template.slides[1];
  Object.assign(template, root, { activeSlideIndex: 1, background: '#112233', backgroundAlpha: 60 });
  const before = structuredClone(template), options = { createdAt: '2026-12-01T00:00:00.000Z' };
  const exportDoc = allSlides => {
    const result = encodeKartochnayaSnapshot(template, { ...options, allSlides });
    assert.ok(result.ok, JSON.stringify(result.diagnostics));
    return decodeExchange(result.bytes).value.documents[0];
  };
  const single = exportDoc(false);
  assert.equal(single.kind, 'template');
  assert.deepEqual(single.slides.map(s => [s.name, s.width]), [[label, 500]]);
  const series = exportDoc(true);
  assert.equal(series.kind, 'card');
  assert.deepEqual(series.slides.map(s => [s.name, s.width]), [['first', 320], ['second', 500]]);
  assert.deepEqual(series.slides[1].background, solid('#112233', .6));
  assert.deepEqual(template, before);
});

test('exchange preserves native percentages and pixel values as separate units', async () => {
  const native = { ...text, text: { ...text.text, base: { ...base, lineHeight: { unit: 'px', value: 7.25 } },
    runs: [{ ...base, start: 1, end: 6, lineHeight: { unit: 'percent', value: 20 } }] } };
  const docs = [document('d', 'card', [slide('s', [native])])];
  const bytes = encoded(docs);
  const plan = await planKartochnayaImport(bytes);
  const layer = (await staged(plan))[0].elements[0];
  assert.deepEqual(layer.lineHeight, { unit: 'px', value: 7.25 });
  assert.deepEqual(layer.textRuns[0].style.lineHeight, { unit: 'percent', value: 20 });
  const legacyVersion = { major: 1, minor: 1 };
  assert.throws(() => encoded(docs, [], { version: legacyVersion, minReader: legacyVersion,
    requiredCapabilities: ['text.underline', 'text.lists', 'text.clip'] }), errorCode('capability.required'));
});

test('preflight rejects bad CRC, oversized input before reading, and hard canvases and keeps legacy AUTO semantics', async () => {
  const one = value => [document('d', 'card', [value])];
  const bytes = encoded(one(slide('s', [svgLike])));
  const corrupt = bytes.slice();
  const offset = new DataView(corrupt.buffer).getUint16(26, true) + 32;
  corrupt[offset] ^= 1;
  await assert.rejects(planKartochnayaImport(corrupt), errorCode('zip.crc'));
  await assert.rejects(planKartochnayaImport({ size: 25*1024**2, arrayBuffer() { assert.fail('Read past budget'); } }), errorCode('limit.exceeded'));
  await assert.rejects(planKartochnayaImport(encoded(one({ ...slide('s', []), width: 5001 }))), errorCode('import.canvas-size'));
  const auto = { ...text, text: { ...text.text, base: { ...base, lineHeight: 'auto' } } };
  const autoPlan = await planKartochnayaImport(encoded(one(slide('s', [auto]))));
  assert.ok(autoPlan.diagnostics.some(warning => warning.code === 'import.text-auto-metrics'));
  const [autoCopy] = await stageKartochnayaDocuments(autoPlan, {projectId:'target',generateId:generation(),faces});
  assert.equal(autoCopy.elements[0].lineHeight, 'auto');
  const plan = await planKartochnayaImport(encoded(one(slide('s', [text]))));
  await assert.rejects(stageKartochnayaDocuments(plan,{projectId:'target',generateId:generation()}),errorCode('import.font-missing'));
  await assert.rejects(stageKartochnayaDocuments(plan,{projectId:'target',generateId:()=> 'd',faces}),/Конфликт/);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(planKartochnayaImport(bytes,{signal:abort.signal}),errorCode('operation.cancelled'));
});

test('declines invalid SHA, capabilities, node types and asset references after ZIP verification', async () => {
  const { inspectZip, writeZip, sha256Hex } = await import('../src/exchange/zip.mjs');
  const { EXCHANGE_LIMITS } = await import('../src/exchange/data.mjs');
  function archive(change) {
    const bytes = encoded([document('d', 'card', [slide('s', [svgLike])])]);
    const entries = new Map([...inspectZip(bytes, EXCHANGE_LIMITS)].map(([key, { bytes }]) => [key, bytes]));
    const decoder = new TextDecoder(), encoder = new TextEncoder();
    const manifest = JSON.parse(decoder.decode(entries.get('manifest.json')));
    const [entry] = manifest.documents;
    const data = JSON.parse(decoder.decode(entries.get(entry.path)));
    change(manifest, data, entry);
    const payload = encoder.encode(JSON.stringify(data));
    if (entry.sha256 !== '0'.repeat(64)) entry.sha256 = sha256Hex(payload);
    entry.bytes = payload.length;
    entries.set(entry.path, payload);
    entries.set('manifest.json', encoder.encode(JSON.stringify(manifest)));
    return writeZip(entries, EXCHANGE_LIMITS);
  }
  await assert.rejects(planKartochnayaImport(archive((m,d,e) => { e.sha256 = '0'.repeat(64); })), errorCode('zip.sha256'));
  await assert.rejects(planKartochnayaImport(archive(m => { m.requiredCapabilities.push('unsupported.layout'); })), errorCode('capability.unsupported'));
  await assert.rejects(planKartochnayaImport(archive((m,d) => { d.slides[0].nodes[0].kind = 'component'; })), errorCode('node.kind-unsupported'));
  await assert.rejects(planKartochnayaImport(archive((m,d) => {
    d.slides[0].nodes[0].image = { id: '1'.repeat(64), mode: 'FIT' };
  })), errorCode('graph.asset-missing'));
  const forged = await planKartochnayaImport(archive((m,d) => {
    d.projectId = 'overwrite-this';
    d.provenance = { source: 'figma', sourceId: 'original' };
  }));
  assert.ok(forged.diagnostics.some(warning => warning.code === 'field.unknown'));
  assert.equal((await staged(forged))[0].projectId, 'target');
});
