import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gradientDocPoint, boundsOf } from '../../src/core/geometry.mjs';
import { transformLayer } from '../../src/render/card-paint.mjs';
import { decodeExchange } from '../../src/exchange/index.mjs';
import { encodeKartochnayaSnapshot } from '../../src/exchange/adapters/kartochnaya-export.mjs';

export const createdAt = '2026-12-04T00:00:00.000Z';
export const artifact = new URL('../../dist/figma-f3-basic-export/', import.meta.url).pathname;

const layer = (id, fields = {}) => ({
  id, name: id, type: 'rect', x: 14, y: 19, w: 72, h: 48, rotation: 0, visible: true, locked: false,
  opacity: 100, fillType: 'solid', fill: '#aac6f1', fillOpacity: 100, stroke: '#161926', strokeWidth: 0, corner: 0,
  ...fields,
});
const shape = (id, fields) => layer(id, { type: 'circle', ...fields });
const canvas = (id, fields) => ({
  id, label: '', width: 256, height: 192, background: '#ffffff', backgroundAlpha: 100, elements: [], groups: [],
  rulers: [], palette: [], ...fields,
});
const doc = (id, title, source, additional) => ({
  ...source, id, type: 'template', title, projectId: 'fixture-only', createdAt: 1764806400000, updatedAt: 1764806400000,
  ...additional,
});
const snapshot = document => ({ format: 'kartochnaya-v1', document, shapeCatalog: [], fonts: [], exportedAt: createdAt });

const basic = doc('basic', 'F3 · Фигуры', canvas('basic', {
  background: '#f5eddc', backgroundAlpha: 80,
  elements: [
    layer('rounded', { name: 'Фигура', x: 15.5, y: 22.25, w: 122, h: 74, corner: 19, fill: '#eb5550',
      fillOpacity: 65, stroke: '#22336c', strokeWidth: 6, strokeOpacity: 32, opacity: 80 }),
    shape('oval', { name: 'Фигура', x: 91, y: 67, w: 122, h: 69, fill: '#317d9d', fillOpacity: 72,
      stroke: '#832933', strokeWidth: 3, strokeOpacity: 70 }),
    layer('outline', { name: 'Пустая заливка', fillType: 'none', x: 172, y: 139, w: 58, h: 34, strokeWidth: 2 }),
  ],
}));

const active = canvas('geometry-active', {
  label: 'Дробные точки', background: '#d9e3f0', backgroundAlpha: 0,
  groups: [
    { id: 'hidden-group', name: 'Скрытая группа', visible: false, locked: false },
    { id: 'inner', name: 'Вложенная', parentId: 'outer', visible: true, locked: true },
    { id: 'outer', name: 'Внешняя', visible: true, locked: false },
  ],
  elements: [
    layer('bottom', { name: 'Нижний', x: -18.25, y: 38.125, fill: '#c34975' }),
    layer('flip-x', { name: 'R × Flip X', groupId: 'outer', x: -13.5, y: -7.25, rotation: 27.5, flipX: true,
      w: 84.5, h: 51.25, corner: 10, strokeWidth: 5, strokeOpacity: 80 }),
    shape('flip-y', { name: 'R × Flip Y', groupId: 'inner', x: 74.125, y: 29.5, rotation: -42, flipY: true,
      w: 104.25, h: 42, fill: '#337a72', locked: false }),
    layer('both-flips', { groupId: 'inner', name: 'Два отражения', x: 156.5, y: 123.25, rotation: 63.375,
      flipX: true, flipY: true, strokeWidth: 4, fill: '#e49e41' }),
    layer('locked-leaf', { name: 'Заблокирован', groupId: 'outer', locked: true, x: 80, y: 148, rotation: 90,
      w: 40, h: 22, fillType: 'none', strokeWidth: 2.5 }),
    shape('hidden-leaf', { name: 'Скрытый лист', visible: false, x: 74, y: 58, w: 63, h: 22 }),
    layer('hidden-ancestor', { name: 'Лист скрытой группы', groupId: 'hidden-group', x: 114, y: 70, fill: '#e20082' }),
    shape('outside', { name: 'Частично за пределами', x: 228, y: 173.5, w: 60, h: 40, fill: '#513c8a' }),
  ],
});
const inactive = canvas('geometry-first', {
  label: 'Первый холст', width: 189, height: 134, background: '#fff1cb',
  elements: [shape('first-only', { name: 'Только первый', fill: '#b7589f', x: 86, y: 29, w: 46, h: 58, rotation: 11,
    flipY: true })],
});
const geometry = doc('geometry', 'F3 · Геометрия и группы', active, {
  type: 'card', hasCustomName: true, activeSlideIndex: 1, slides: [inactive, active],
});

const legacy = {
  id: 'legacy', title: 'F3 · Старые поля', type: 'card', width: 224, height: 167,
  elements: [
    { id: 'old-rect', type: 'rect', name: 'Без явных цветов', x: 13, y: 14, w: 112, h: 64 },
    { id: 'old-oval', type: 'circle', name: 'Старая папка', groupId: 'legacy-group', groupLabel: 'Имя из слоя',
      x: 76, y: 62, w: 107, h: 57, strokeWidth: 3, stroke: '#1f285c' },
  ],
};
const empty = doc('empty', 'F3 · Пустой холст', canvas('empty', { width: 108, height: 94, backgroundAlpha: 0 }));
const unsupported = doc('unsupported', 'F3 · Ограничения', canvas('unsupported', { elements: [
  layer('supported'),
  layer('text', { type: 'text', text: 'Тестовый текст', fontFamily: 'Arial', fontSize: 22, autoFontSize: true }),
  layer('image', { type: 'image', imageSrc: 'data:image/png;base64,', fillType: 'image' }),
  layer('vector', { type: 'vector', vectorD: 'M 0 0 L 10 0 L NaN 10 Z' }),
  layer('gradient', { fillType: 'gradient', fill2: '#da4326' }),
  layer('mask', { x: 119, clipped: true, clipBaseId: 'supported' }),
  layer('fx', { y: 112, effects: [{ type: 'shadow', enabled: true, radius: 5 }], blendMode: 'multiply' }),
] }));

export const fixtures = { basic: snapshot(basic), geometry: snapshot(geometry), legacy: snapshot(legacy),
  empty: snapshot(empty), unsupported: snapshot(unsupported) };

export function canonicalPoint(layer, x, y) {
  const transforms = [];
  transformLayer({
    translate(dx, dy) { transforms.push(([px, py]) => [px + dx, py + dy]); },
    rotate(angle) {
      transforms.push(([px, py]) => [px * Math.cos(angle) - py * Math.sin(angle), px * Math.sin(angle) + py * Math.cos(angle)]);
    },
    scale(sx, sy) { transforms.push(([px, py]) => [px * sx, py * sy]); },
  }, layer);
  return transforms.reverse().reduce((point, apply) => apply(point), [x, y]);
}

export function referenceGeometry(layers) {
  return layers.map(layer => {
    const { id, name, w, h } = layer;
    const points = [[0, 0], [w, 0], [w, h], [0, h], [w / 2, h / 2]].map(local => ({
      local, canvas: canonicalPoint(layer, ...local),
    }));
    const [cx, cy] = points[4].canvas;
    // The asymmetric control points above capture flips. Axis bounds are
    // reflection-invariant for these symmetric unmasked contours.
    const { x: unitX, y: unitY } = gradientDocPoint({ ...layer, x: 0, y: 0, w: 0, h: 0 }, { x: 1, y: 0 });
    const across = Math.abs(unitX), down = Math.abs(unitY);
    const ellipse = layer.type === 'circle';
    const radius = ellipse ? 0 : Math.min(Math.max(0, layer.corner ?? 0), w / 2, h / 2);
    const stroke = (layer.strokeWidth ?? 0) / 2;
    const half = (a, b) => ellipse ? Math.hypot(w / 2 * a, h / 2 * b) + stroke :
      radius ? (w / 2 - radius) * a + (h / 2 - radius) * b + radius + stroke :
        (w / 2 + stroke) * a + (h / 2 + stroke) * b;
    const hx = half(across, down), hy = half(down, across);
    return {
      id, name, points, geometryBounds: boundsOf(layer),
      inkBoundsBeforeClip: { x: cx - hx, y: cy - hy, right: cx + hx, bottom: cy + hy },
    };
  });
}
const pretty = value => JSON.stringify(value, null, 2) + '\n';

export async function writeFixture(directory, name, source, options = {}) {
  await mkdir(directory, { recursive: true });
  const put = (extension, bytes) => writeFile(join(directory, name + extension), bytes);
  await put('.json', pretty(source));
  const result = encodeKartochnayaSnapshot(source, { createdAt, slideIndex: options.slideIndex });
  await put('.diagnostics.json', pretty(result.diagnostics));
  if (!result.ok) return result;
  const decoded = decodeExchange(result.bytes);
  const doc = decoded.value.documents[0];
  const canvas = doc.slides[0];
  const index = options.slideIndex ?? source.document.activeSlideIndex ?? 0;
  const from = index === (source.document.activeSlideIndex ?? 0) ? source.document : source.document.slides[index];
  await Promise.all([
    put('.kartofx', result.bytes), put('.manifest.json', pretty(result.manifest)),
    put('.geometry.json', pretty({ width: canvas.width, height: canvas.height, boxAndInkBoundsBeforeCanvasClip: referenceGeometry(from.elements) })),
    ...(options.png ? [put('.png', options.png)] : []),
  ]);
  return result;
}
