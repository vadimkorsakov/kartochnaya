import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradientMatrix, gradientPoints } from '../src/exchange/gradients.mjs';
import { encodeExchange, typographyEnvelope } from '../src/exchange/index.mjs';
import { minimalFixture } from '../scripts/exchange/fixtures.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} ≈ ${b}`);

test('affine gradient matrices match Canvas sample coordinates over different aspect ratios', () => {
  for (const [w, h] of [[10, 300], [400, 40], [33.7, 37.2], [17.6, 932.7]]) {
    for (const start of [[-.17, .27], [.2, 1.7], [.8, .2]]) {
      for (const end of [[.98, 1.8], [-.23, .42], [.6, .9]]) {
        const [dx, dy] = [(end[0] - start[0]) * w, (end[1] - start[1]) * h];
        for (const mode of ['LINEAR', 'RADIAL']) {
          const matrix = gradientMatrix({ mode, start, end }, w, h);
          const readback = gradientPoints(mode, matrix, w, h);
          for (let i = 0; i < 2; i++) {
            near(readback.start[i], start[i]);
            near(readback.end[i], end[i]);
          }
          for (const [x, y] of [[.08, .94], [.43, .14], [.55, .36], [.9, .8]]) {
            const [u, v] = matrix.map(([a, b, t]) => a * x + b * y + t);
            const sx = (x - start[0]) * w, sy = (y - start[1]) * h;
            if (mode === 'LINEAR') near(u, (sx * dx + sy * dy) / (dx ** 2 + dy ** 2));
            else near(2 * Math.hypot(u - .5, v - .5), Math.hypot(sx, sy) / Math.hypot(dx, dy));
          }
        }
      }
    }
  }
  assert.equal(gradientPoints('RADIAL', [[1, 0, 0], [0, 1, 0]], 300, 200), undefined);
  assert.equal(gradientPoints('LINEAR', [[1, 0, 0], [2, 0, 0]], 300, 200), undefined);
});

test('gradientPoints tolerates float32-quantized circular RADIAL on 2000x2000 and re-anchors near-collinear LINEAR', () => {
  const w = 2000, h = 2000;
  // Circular radial gradient quantized to float32
  const rawRadial = gradientMatrix({ mode: 'RADIAL', start: [.25, .4], end: [.75, .65] }, w, h);
  const f32Radial = rawRadial.map(row => row.map(v => Math.fround(v)));
  // Perturb by typical float32 rounding on non-square aspect ratio
  const wRect = 2000, hRect = 350;
  const rawRectRadial = gradientMatrix({ mode: 'RADIAL', start: [.15, .5], end: [.4, .5] }, wRect, hRect);
  const f32RectRadial = rawRectRadial.map((row, r) => row.map((v, c) =>
    r === 1 && c === 1 ? Math.fround(v * (1 + 2e-5)) : Math.fround(v)));
  assert.ok(gradientPoints('RADIAL', f32Radial, w, h), 'circular 2000x2000 radial should succeed');
  assert.ok(gradientPoints('RADIAL', f32RectRadial, wRect, hRect), 'float32 circular radial should succeed');
  // Genuinely elliptical radial MUST still fail
  assert.equal(gradientPoints('RADIAL', [[1, 0, 0], [0, 1.05, 0]], w, h), undefined);

  // Near-collinear second row in LINEAR gradient whose raw inverse start exceeds +-1000
  const nearCollinear = [[1, 0, 0], [1, 1e-6, 0.5]];
  const pts = gradientPoints('LINEAR', nearCollinear, 2000, 2000);
  assert.ok(pts, 'near-collinear linear gradient should re-anchor cleanly');
  for (const v of [...pts.start, ...pts.end]) {
    assert.ok(Number.isFinite(v) && Math.abs(v) <= 1000, `handle out of range: ${v}`);
  }
  const re = gradientMatrix({ mode: 'LINEAR', ...pts }, 2000, 2000);
  for (const [x, y] of [[0, 0], [0.5, 0.5], [1, 0.25], [0.2, 0.9]]) {
    const tExpected = nearCollinear[0][0] * x + nearCollinear[0][1] * y + nearCollinear[0][2];
    const tActual = re[0][0] * x + re[0][1] * y + re[0][2];
    assert.ok(Math.abs(tActual - tExpected) < 1e-6, `linear field mismatch at (${x},${y}): ${tActual} ≈ ${tExpected}`);
  }
  assert.equal(gradientPoints('LINEAR', [[1, 0, 0], [2, 0, 0]], 2000, 2000), undefined);
});

test('rejects gradient paint stacks, out-of-order stops and unusable axes', () => {
  const packet = minimalFixture();
  const leaf = {
    kind: 'rect', id: 'gradient', name: 'Gradient', visible: true, locked: false, opacity: .8,
    w: 200, h: 100, transform: [[1, 0, 0], [0, 1, 0]],
    gradient: { mode: 'LINEAR', start: [0, 0], end: [1, 1], opacity: .7, stops: [
      { position: .2, color: '#334455', opacity: .68 },
      { position: .2, color: '#abcdfe', opacity: .93 },
      { position: 1, color: '#445577', opacity: .4 },
    ] },
  };
  packet.documents[0].slides[0].nodes = [leaf];
  Object.assign(packet, typographyEnvelope(packet.documents));
  assert.deepEqual(encodeExchange(packet).manifest.requiredCapabilities, ['paint.gradient']);
  leaf.gradient.stops[1].position = .1;
  assert.throws(() => encodeExchange(packet), /gradient.order/);
  leaf.gradient.stops[1].position = .2;
  leaf.gradient.end = [0, 0];
  assert.throws(() => encodeExchange(packet), /gradient.axis/);
  leaf.gradient.end = [1, 1];
  leaf.fill = { color: '#334455', opacity: 1 };
  assert.throws(() => encodeExchange(packet), /gradient.paint-stack/);
});
