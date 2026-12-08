import { BUILTIN_SHAPE_SECTIONS } from '../src/core/builtin-shapes.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decodeExchange, encodeExchange, typographyEnvelope } from '../src/exchange/index.mjs';
import { encodeKartochnayaSnapshot } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { parseVectorPath, printVectorPath, vectorBounds, VECTOR_LIMITS } from '../src/exchange/vector-path.mjs';
import { minimalFixture } from '../scripts/exchange/fixtures.mjs';

const options = { createdAt: '2026-12-01T00:00:00.000Z' };
const close = (actual, expected, tolerance = 1e-8) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≈ ${expected}`);

test('normalizes implicit, relative and smooth path commands with affine transforms', () => {
  const commands = parseVectorPath('m-1 0 2 0 h4 v3 q3 3 6 0 t6 0 S25 0 28 3 z m2 2 l2 1z', '', [-2, 0, 0, 3, 10, -5]);
  assert.deepEqual(commands.slice(0, 4), [['M', 12, -5], ['L', 8, -5], ['L', 0, -5], ['L', 0, 4]]);
  assert.deepEqual(commands[4], ['C', -4, 10, -8, 10, -12, 4]);
  assert.deepEqual(commands[5], ['C', -16, -2, -20, -2, -24, 4]);
  assert.deepEqual(commands[6], ['C', -24, 4, -40, -5, -46, 4]);
  assert.deepEqual(commands.slice(-3), [['M', 8, 1], ['L', 4, 4], ['Z']]);
  assert.deepEqual(parseVectorPath(printVectorPath(commands), '', undefined, true), commands);
  assert.deepEqual(vectorBounds(parseVectorPath('M0 0 C0 80 40 80 40 0')), { x: 0, y: 0, w: 40, h: 60 });
});

test('arc subdivision stays within .002 px of an affine-transformed arc at sampled parameters', () => {
  const commands = parseVectorPath('M120 0 A120 30 0 0 1 0 30', '', [7, 2, -1, 4, -3, 2]);
  const count = commands.length - 1;
  let [x, y] = commands[0].slice(1);
  for (const [i, [, a, b, c, d, u, v]] of commands.slice(1).entries()) {
    for (let j = 0; j <= 10; j++) {
      const t = j / 10, s = 1 - t, theta = Math.PI / 2 * (i + t) / count;
      const X = 120 * Math.cos(theta), Y = 30 * Math.sin(theta);
      close(s ** 3 * x + 3 * s ** 2 * t * a + 3 * s * t ** 2 * c + t ** 3 * u, 7 * X - Y - 3, .002);
      close(s ** 3 * y + 3 * s ** 2 * t * b + 3 * s * t ** 2 * d + t ** 3 * v, 2 * X + 4 * Y + 2, .002);
    }
    x = u;
    y = v;
  }
  assert.deepEqual(parseVectorPath('M 0 0 A0 3 0 0 0 10 5'), [['M', 0, 0], ['L', 10, 5]]);
  assert.deepEqual(parseVectorPath('M 0 0 A5 3 0 0110 5').at(-1).slice(-2), [10, 5]);
});

test('rejects external content, invalid numbers, missing contours and overlarge paths', () => {
  for (const path of ['<svg/>', 'M0 0 LNaN 2', 'M0 0 L1e309 2', 'M0 0 L1 2,<svg/>', 'M0 0 L1 2,', 'M0 0 Z', 'M 0 0 A 3 3 0 2 1 5 5']) {
    assert.throws(() => parseVectorPath(path), /vector\./, path);
  }
  assert.throws(() => parseVectorPath('M 0 0 ' + 'L 1 1 '.repeat(VECTOR_LIMITS.commands)), /vector.complexity/);
  assert.throws(() => parseVectorPath(' '.repeat(VECTOR_LIMITS.bytes + 1)), /vector.path-size/);
});

test('requires a declared matching vector capability and rejects malformed geometry', () => {
  const input = minimalFixture();
  const leaf = {
    id: 'compound', name: 'Compound', kind: 'vector', visible: true, locked: false, opacity: 1, w: 80, h: 40,
    transform: [[1, 0, 0], [0, 1, 0]], fill: { color: '#334455', opacity: .8 },
    vector: { winding: 'NONZERO', data: 'M 0 0 L 80 0 L 80 40 L 0 40 Z M 20 10 L 20 30 L 60 30 L 60 10 Z' },
  };
  input.documents[0].slides[0].nodes = [leaf];
  assert.throws(() => encodeExchange(input), /capability.required/);
  Object.assign(input, typographyEnvelope(input.documents));
  const packet = decodeExchange(encodeExchange(input).bytes);
  assert.equal(packet.manifest.minReader.minor, 2);
  assert.deepEqual(packet.value.documents[0].slides[0].nodes[0], leaf);
  leaf.w = 81;
  assert.throws(() => encodeExchange(input), /vector.bounds/);
  leaf.w = 80;
  leaf.vector.data = leaf.vector.data.slice(0, -1);
  assert.throws(() => encodeExchange(input), /vector.open-fill/);
  input.documents[0].slides[0].nodes = [];
  assert.throws(() => encodeExchange(input), /capability.unused/);
});

test('projects every built-in filled contour from the editor catalogue and projects each line preset', () => {
  const catalogue = BUILTIN_SHAPE_SECTIONS;
  const document = { id: 'catalogue', type: 'card', title: 'Каталог', width: 440, height: 360, elements: [] };
  const supported = [];
  const marked = [];
  for (const section of catalogue) for (const shape of section.shapes) {
    const element = {
      id: shape.id, name: shape.name, type: 'vector', x: -7.3, y: 2.4, w: 185.25, h: 95.75,
      rotation: 23, flipX: true, flipY: true, visible: true, locked: true,
      vectorCapStart: shape.capStart, vectorCapEnd: shape.capEnd, vectorOutlineCaps: shape.outlineCaps,
      strokeWidth: shape.mode === 'line' ? 3 : 0, strokeStyle: shape.lineStyle,
      vectorId: shape.id, vectorD: shape.d, vectorParts: shape.parts, vectorLine: shape.mode === 'line',
      fillType: shape.mode === 'line' ? 'none' : 'solid', fill: '#ad5cf9',
    };
    document.elements = [element];
    const result = encodeKartochnayaSnapshot(document, options);
    assert.ok(result.ok, shape.id + ' ' + JSON.stringify(result.diagnostics));
    supported.push(element);
    if (shape.mode === 'line' && [shape.capStart, shape.capEnd].some(cap => cap !== 'none')) marked.push(shape.id);
  }
  document.elements = supported;
  const result = encodeKartochnayaSnapshot(document, options);
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  const nodes = decodeExchange(result.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 130);
  assert.equal(marked.length, 12);
  assert.deepEqual(nodes.filter(node => node.markers).map(node => node.id), marked);
  assert.ok(nodes.some(node => node.vector?.data.includes('Z M ')));
  assert.ok(nodes.some(node => node.vector?.data.includes('C ')));
});

test('vertical and reversed line endpoints survive non-square legacy frames and reflections', () => {
  const elements = [{
    id: 'vertical', name: 'Vertical', type: 'vector', x: -3.1, y: 1.94, w: 200, h: 40,
    rotation: 90, flipY: true, visible: true, vectorLine: true, vectorD: 'M 50 90 L 50 10',
    fillType: 'none', strokeWidth: 3, strokeStyle: 'dotted', strokeOpacity: 33,
  }];
  const encoded = encodeKartochnayaSnapshot({ id: 'doc', type: 'card', title: 'Line', width: 300, height: 300, elements }, options);
  assert.ok(encoded.ok);
  const [line] = decodeExchange(encoded.bytes).value.documents[0].slides[0].nodes;
  assert.equal(line.kind, 'line');
  assert.equal(line.h, 0);
  close(line.w, 32);
  close(line.transform[0][2], 112.9);
  close(line.transform[1][2], 21.94);
  close(line.transform[0][0], -1);
  close(line.transform[1][0], 0);
  assert.deepEqual(line.stroke, {
    color: '#111111', opacity: .33, width: 3, join: 'ROUND', cap: 'ROUND', dash: 'DOTTED', dashProfile: 'VECTOR',
  });
});
