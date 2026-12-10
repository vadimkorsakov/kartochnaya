import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeExchange } from '../src/exchange/index.mjs';
import { encodeKartochnayaSnapshot, projectKartochnayaSnapshot } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { canonicalPoint, createdAt, fixtures, referenceGeometry } from '../scripts/figma-f3/fixtures.mjs';

const options = { createdAt };
const canvas = value => value.documents[0].slides[0];
const leaves = nodes => nodes.flatMap(node => node.kind === 'group' ? leaves(node.children) : [node]);
const approximate = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' != ' + b);
const refs = diagnostics => diagnostics.map(({ code, path }) => [code, path]);
function freeze(value) {
  if (!value || typeof value !== 'object') return value;
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
}
function packed(input, opts = options) {
  const result = encodeKartochnayaSnapshot(input, opts);
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  return result;
}

test('current template exports real paint and dimensions, including three independent alpha values', () => {
  const input = freeze(structuredClone(fixtures.basic));
  const result = packed(input);
  const decoded = decodeExchange(result.bytes);
  const projected = projectKartochnayaSnapshot(input, options);
  assert.ok(projected.ok);
  assert.deepEqual(decoded.value, projected.value);
  const slide = canvas(decoded.value);
  assert.equal(decoded.value.documents[0].kind, 'template');
  assert.match(slide.name, /Фигуры/);
  assert.deepEqual([slide.width, slide.height], [256, 192]);
  assert.deepEqual(slide.background, { color: '#f5eddc', opacity: .8 });
  assert.equal(slide.nodes[0].name, slide.nodes[1].name);
  assert.equal(slide.nodes[0].corner, 19);
  assert.equal(slide.nodes[0].opacity, .8);
  assert.deepEqual(slide.nodes[0].fill, { color: '#eb5550', opacity: .65 });
  assert.deepEqual(slide.nodes[0].stroke, { color: '#22336c', opacity: .32, width: 6 });
  assert.equal(slide.nodes[1].kind, 'ellipse');
  assert.ok(!('fill' in slide.nodes[2]));
  assert.deepEqual(refs(decoded.value.diagnostics), [['paint.opacity-overlap', '/document/elements/0']]);
});

test('stored catalogue contours retain their bounds even without a tight viewBox', () => {
  const source = structuredClone(fixtures.empty.document);
  const saved = {
    id: 'legacy-square', type: 'vector', vectorId: 'basic0', vectorD: 'M 7 7 H 93 V 93 H 7 Z',
    visible: true, x: 10, y: 30, w: 200, h: 100, rotation: 90, flipX: true,
    fillType: 'none', stroke: '#22336c', strokeWidth: 6, strokeOpacity: 32, opacity: 60,
  };
  source.elements = [saved, { ...saved, id: 'offset-view-box', vectorViewBox: { x: 0, y: 2, w: 100, h: 50 } }];
  const before = structuredClone(source);
  const [legacy, offset] = canvas(decodeExchange(packed(freeze(source)).bytes).value).nodes;
  assert.deepEqual(source, before);
  assert.deepEqual([legacy.w, legacy.h, offset.w, offset.h], [172, 86, 172, 172]);
  for (const [node, x, y] of [[legacy, 153, 166], [offset, 150, 166]]) {
    approximate(node.transform[0][2], x);
    approximate(node.transform[1][2], y);
    approximate(node.transform[0][1], -1);
    approximate(node.transform[1][0], -1);
    assert.equal(node.kind, 'rect');
    assert.equal(node.fill, undefined);
    assert.equal(node.opacity, .6);
    assert.deepEqual(node.stroke, { color: '#22336c', width: 6, opacity: .32, join: 'ROUND' });
  }
});

test('catalogue IDs preserve actual modified or multipart geometry and reject over-rounded legacy paths', () => {
  const source = structuredClone(fixtures.empty.document);
  const square = { type: 'vector', vectorId: 'basic0', vectorD: 'M 7 7 H 93 V 93 H 7 Z',
    w: 120, h: 120, x: 0, y: 0, vectorRoundable: true, corner: 0, visible: true };
  source.elements = [
    { ...square, id: 'changed-path', vectorD: 'M 7 7 H 93 V 93 H 7 Z M 30 30 H 70 V 70 H 30 Z' },
    { ...square, id: 'changed-parts', vectorParts: [{ d: 'M 1 1 L 20 20 L 30 1 Z' }] },
    { ...square, id: 'legacy-over-round', corner: 58 },
  ];
  assert.deepEqual(refs(encodeKartochnayaSnapshot(source, options).diagnostics), [
    ['geometry.vector-corners', '/document/elements/2/corner'],
  ]);
  source.elements.pop();
  const result = decodeExchange(packed(source).bytes).value;
  const [changed, multipart] = canvas(result).nodes;
  assert.equal(changed.kind, 'vector');
  assert.match(changed.vector.data, /Z M /);
  assert.equal(multipart.kind, 'vector');
  assert.equal(multipart.w, 34.8);
});

test('mirrors, active root authority, explicit inactive canvas, and no model writes or extra fields', () => {
  const source = structuredClone(fixtures.geometry);
  source.document.slides[1].width = 13;
  source.document.slides[1].elements = [{ type: 'text', id: 'stale' }];
  source.document.slides[0].height = 135;
  source.document.secret = 'f3-empty-secret';
  source.document.palette = ['f3-private-color'];
  source.fonts.push({ name: 'f3-private-font', data: 'f3-private-binary' });
  source.shapeCatalog.push({ id: 'f3-private-library', sections: [{ name: 'other project' }] });
  const before = JSON.stringify(source);
  freeze(source);
  const active = packed(source);
  const inactive = packed(source, { ...options, slideIndex: 0 });
  assert.deepEqual(active.bytes, packed(source).bytes);
  assert.equal(JSON.stringify(source), before);
  const activeSlide = canvas(decodeExchange(active.bytes).value);
  const inactiveSlide = canvas(decodeExchange(inactive.bytes).value);
  assert.deepEqual([activeSlide.id, activeSlide.width, activeSlide.height, activeSlide.name], ['geometry-active', 256, 192, 'Дробные точки']);
  assert.deepEqual([inactiveSlide.id, inactiveSlide.width, inactiveSlide.height, inactiveSlide.name], ['geometry-first', 189, 135, 'Первый холст']);
  assert.deepEqual(inactiveSlide.nodes.map(node => node.id), ['first-only']);
  const wire = Buffer.from(active.bytes).toString('utf8');
  assert.doesNotMatch(wire, /stale|f3-private|f3-empty-secret|fixture-only/);
  assert.equal(decodeExchange(active.bytes).value.assets.length, 0);
});

test('groups stay in bottom-to-top order and affine matches the current Canvas painter for all fixtures', () => {
  const slide = canvas(decodeExchange(packed(fixtures.geometry).bytes).value);
  const source = fixtures.geometry.document.elements;
  assert.deepEqual(slide.nodes.map(node => node.id), ['bottom', 'outer', 'hidden-leaf', 'hidden-group', 'outside']);
  const group = slide.nodes[1];
  assert.deepEqual(group.children.map(node => node.id), ['flip-x', 'inner', 'locked-leaf']);
  assert.deepEqual(group.children[1].children.map(node => node.id), ['flip-y', 'both-flips']);
  assert.deepEqual(leaves(slide.nodes).map(node => node.id), source.map(layer => layer.id));
  assert.equal(group.children[1].locked, true);
  assert.equal(group.children[1].children[0].locked, false);
  assert.equal(group.children[2].locked, true);
  assert.equal(slide.nodes[2].visible, false);
  assert.equal(slide.nodes[3].visible, false);
  assert.equal(slide.nodes[3].children[0].visible, true);
  assert.equal(slide.background.opacity, 0);
  for (const [i, node] of leaves(slide.nodes).entries()) {
    const layer = source[i];
    for (const [x, y] of [[0, 0], [node.w, 0], [node.w, node.h], [0, node.h], [.32 * node.w, .19 * node.h]]) {
      const expected = canonicalPoint(layer, x, y);
      const actual = node.transform.map(([a, b, t]) => a * x + b * y + t);
      approximate(actual[0], expected[0]);
      approximate(actual[1], expected[1]);
    }
  }
  const geometry = referenceGeometry(source);
  const rectangle = geometry.find(item => item.id === 'flip-x');
  assert.ok(rectangle.geometryBounds.x < 0);
  assert.notDeepEqual(rectangle.geometryBounds, rectangle.inkBoundsBeforeClip);
  assert.ok(geometry.find(item => item.id === 'outside').inkBoundsBeforeClip.right > slide.width);
});

test('legacy defaults match actual painter, including root-only cards and reconstructed named groups', () => {
  const input = freeze(structuredClone(fixtures.legacy));
  const result = packed(input);
  const { value } = decodeExchange(result.bytes);
  const slide = canvas(value);
  assert.equal(value.documents[0].kind, 'card');
  assert.deepEqual(slide.background, { color: '#ffffff', opacity: 1 });
  assert.equal(slide.nodes[0].opacity, 1);
  assert.equal(slide.nodes[0].visible, true);
  assert.equal(slide.nodes[0].locked, false);
  assert.deepEqual(slide.nodes[0].transform, [[1, 0, 13], [0, 1, 14]]);
  assert.deepEqual(slide.nodes[0].fill, { color: '#eeeeee', opacity: 1 });
  assert.equal(slide.nodes[1].kind, 'group');
  assert.equal(slide.nodes[1].name, 'Имя из слоя');
  assert.deepEqual(slide.nodes[1].children[0].stroke, { width: 3, color: '#1f285c', opacity: 1 });
  assert.ok(result.diagnostics.some(item => item.code === 'group.legacy-label'));
  assert.ok(!Object.hasOwn(input.document, 'groups'));

  const empty = decodeExchange(packed(fixtures.empty).bytes);
  assert.equal(empty.usage.nodes, 0);
  assert.equal(canvas(empty.value).background.opacity, 0);
  const opaque = structuredClone(fixtures.empty.document);
  opaque.background = '#aabbcc';
  delete opaque.backgroundAlpha;
  assert.deepEqual(canvas(decodeExchange(packed(opaque).bytes).value).background, { color: '#aabbcc', opacity: 1 });
});

test('mixed unsupported input never produces partial bytes and reports object addresses', () => {
  const source = freeze(structuredClone(fixtures.unsupported));
  const first = encodeKartochnayaSnapshot(source, options);
  assert.equal(first.ok, false);
  assert.ok(!('bytes' in first));
  const issues = refs(first.diagnostics);
  for (const diagnostic of [
    ['text.auto-fit', '/document/elements/1/autoFontSize'],
    ['paint.unsupported', '/document/elements/2/fillType'],
    ['vector.path', '/document/elements/3/vectorD'],
    ['layer.mask-or-link', '/document/elements/5'],
    ['layer.effects', '/document/elements/6/effects'],
    ['layer.blend', '/document/elements/6/blendMode'],
  ]) assert.ok(issues.some(i => i.every((value, j) => value === diagnostic[j])), diagnostic.join(' '));
});

test('rejects invalid graphs, missing parents, unsupported ellipse alias, empty groups and overlarge canvas', () => {
  for (const [code, change] of [
    ['group.interleaved', doc => doc.elements.splice(2, 0, doc.elements.pop())],
    ['group.cycle', doc => { doc.groups[2].parentId = 'inner'; }],
    ['group.missing-parent', doc => { doc.groups[2].parentId = 'missing'; }],
    ['group.missing', doc => { doc.elements[0].groupId = 'missing'; }],
    ['graph.duplicate-id', doc => { doc.groups[0].id = doc.elements[0].id; }],
    ['group.empty', doc => { doc.groups.push({ id: 'empty' }); }],
    ['layer.legacy-ellipse', doc => { doc.elements[0].type = 'ellipse'; }],
    ['geometry.minimum-ellipse', doc => { doc.elements[2].w = 1; }],
    ['snapshot.invalid-canvas', doc => { doc.width = 5001; }],
    ['layer.mask-or-link', doc => { doc.elements[0].pathBoundary = { sourceId: 'private' }; }],
    ['paint.stroke-style', doc => { doc.elements[1].strokeStyle = 'custom'; }],
  ]) {
    const source = structuredClone(fixtures.geometry);
    change(source.document);
    const result = projectKartochnayaSnapshot(source, options);
    assert.equal(result.ok, false, code);
    assert.ok(result.diagnostics.some(issue => issue.code === code), JSON.stringify(result.diagnostics));
  }
  assert.equal(encodeKartochnayaSnapshot(fixtures.geometry, { ...options, slideIndex: 2 }).diagnostics[0].code, 'snapshot.slide-index');
  assert.equal(encodeKartochnayaSnapshot({ format: 'kartochnaya-project-v1', document: fixtures.basic.document }, options)
    .diagnostics[0].code, 'snapshot.document');
});

test('F4a keeps the source, effective font faces, inherited style, units and transforms', async () => {
  const { mixed, complex } = await import('../scripts/figma-f4a/fixtures.mjs');
  const source = freeze(structuredClone(mixed));
  const result = encodeKartochnayaSnapshot(source, options);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.deepEqual(result.bytes, encodeKartochnayaSnapshot(source, options).bytes);
  const [, plain, formatted, reflected, overflow, empty] = decodeExchange(result.bytes).value.documents[0].slides[0].nodes;
  assert.equal(plain.text.value, 'Простой текст / Plain');
  assert.equal(formatted.text.value, complex);
  assert.equal(formatted.text.base.size, 24);
  assert.equal(formatted.text.base.lineHeight, 1.15);
  assert.equal(formatted.text.align, 'JUSTIFIED');
  assert.equal(formatted.text.vertical, 'CENTER');
  const [bold, emoji, strike] = formatted.text.runs;
  assert.deepEqual(bold.font, { family: 'Arial', style: 'Bold' });
  assert.equal(bold.size, 31.2);
  assert.deepEqual(bold.fill, { color: '#3657a6', opacity: .55 });
  assert.equal(bold.decoration, 'UNDERLINE');
  assert.equal(complex.slice(emoji.start, emoji.end), '👩‍💻');
  assert.deepEqual(emoji.font, { family: 'Times New Roman', style: 'Italic' });
  assert.equal(emoji.lineHeight, 1.5);
  assert.equal(emoji.letterSpacing, .6);
  assert.equal(complex.slice(strike.start, strike.end), 'Cafe\u0301');
  assert.equal(strike.decoration, 'STRIKETHROUGH');
  assert.equal(strike.letterSpacing, -.5);
  assert.deepEqual(strike.fill, formatted.text.base.fill);
  assert.equal(reflected.text.base.textCase, 'UPPER');
  assert.equal(reflected.text.value, 'Case / Мир');
  assert.equal(reflected.text.vertical, 'BOTTOM');
  assert.equal(reflected.text.align, 'RIGHT');
  assert.equal(reflected.opacity, .73);
  assert.equal(reflected.locked, true);
  assert.ok(reflected.transform[0][0] < 0);
  assert.equal(overflow.h, 35);
  assert.deepEqual(empty.text.runs, []);
  assert.equal(empty.visible, false);
  assert.deepEqual(source, mixed);
});

test('F4a matches renderer precedence, legacy defaults and whole-grapheme style ownership', async () => {
  const { snapshot } = await import('../scripts/figma-f4a/fixtures.mjs');
  const text = 'a👩‍💻e\u0301b';
  const layer = { id: 'legacy-text', type: 'text', x: 0, y: 0, w: 130, h: 55, text, mobileUnderline: true,
    textRuns: [
      { start: 2, end: 8, style: { bold: true, fillOpacity: 30 } },
      { start: 3, end: 5, style: { bold: false, italic: true, fillOpacity: null } },
      { start: 7, end: 8, style: { underline: false } },
    ] };
  const result = encodeKartochnayaSnapshot(snapshot('legacy', [layer]), options);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.diagnostics[0].code, 'text.grapheme-ownership');
  const node = decodeExchange(result.bytes).value.documents[0].slides[0].nodes[0];
  assert.equal(node.visible, false);
  const { base, runs, value } = node.text;
  assert.equal(value, text);
  assert.equal(base.size, 24);
  assert.equal(base.decoration, 'UNDERLINE');
  assert.equal(runs.length, 1);
  assert.equal(value.slice(runs[0].start, runs[0].end), '👩‍💻e\u0301');
  assert.equal(runs[0].font.style, 'Bold');
  assert.equal(runs[0].fill.opacity, .3);
});

test('F4a refuses significant facets and only accepts a named custom face from an explicit resolver', async () => {
  const { unsupported, missing } = await import('../scripts/figma-f4a/fixtures.mjs');
  const result = encodeKartochnayaSnapshot(unsupported, options);
  assert.equal(result.ok, false);
  assert.ok(!('bytes' in result));
  assert.deepEqual([...new Set(result.diagnostics.map(item => item.code))],
    ['text.auto-fit', 'text.decoration', 'text.case-recovery', 'text.baseline-recovery', 'text.typography-recovery', 'text.paragraph-recovery']);
  const custom = structuredClone(missing);
  custom.fonts = [{ family: 'Courier New', data: 'data:opaque' }];
  assert.equal(encodeKartochnayaSnapshot(custom, options).diagnostics[0].code, 'text.face-unresolved');
  const resolved = projectKartochnayaSnapshot(custom, { ...options, resolveFontFace(descriptor) {
    assert.deepEqual(descriptor, { family: 'Courier New', weight: '700', style: 'normal', custom: true });
    return 'Bold Custom';
  } });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.value.documents[0].slides[0].nodes[0].text.base.font.style, 'Bold Custom');
});
