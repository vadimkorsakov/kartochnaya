import { recoveryFingerprint } from '../../../src/exchange/recovery.mjs';
import { strokeDashPattern } from '../../../src/core/stroke-pattern.mjs';
import { inverse, multiply, type LineMarker, type LineMarkers, type Matrix, type Shape } from './model.ts';
import { writeEditableVector } from './vector.ts';

const MARKED_LINE = 'kartofx-marked-line-v1';
type Part = LineNode | VectorNode | RectangleNode | EllipseNode;

function readParts(group: GroupNode) {
  if (group.children.length < 2 || group.children.length > 3 || group.children[0].type !== 'LINE') return;
  const toShaft = inverse(group.children[0].absoluteTransform);
  return group.children.map(node => {
    if (node.type !== 'LINE' && node.type !== 'RECTANGLE' && node.type !== 'ELLIPSE' && node.type !== 'VECTOR') return null;
    const transform = multiply(toShaft, node.absoluteTransform).map(row => row.map(n => Math.round(n * 1000) / 1000));
    return [
      node.type, transform, node.width, node.height, node.visible, node.opacity, node.blendMode,
      node.isMask, node.effects, node.fills, node.strokes, node.strokeAlign, node.strokeJoin, node.strokeCap,
      node.strokeWeight, node.dashPattern,
      ...(node.type === 'VECTOR' ? [node.vectorNetwork] : node.type === 'RECTANGLE'
        ? [node.cornerRadius, node.cornerSmoothing] : node.type === 'ELLIPSE' ? [node.arcData] : []),
    ];
  });
}

export function markerHint(group: GroupNode): LineMarkers | undefined {
  try {
    const data = group.getPluginData(MARKED_LINE);
    if (!data || data.length > 300) return;
    const { hash, markers } = JSON.parse(data);
    const allowed = ['none', 'arrow', 'bar', 'circle', 'diamond', 'square'];
    if (!markers || !allowed.includes(markers.start) || !allowed.includes(markers.end) ||
        typeof markers.outline !== 'boolean' || !Number.isFinite(markers.height) || markers.height < .01 || markers.height > 50_000 ||
        group.children.length !== 1 + Number(markers.start !== 'none') + Number(markers.end !== 'none')) return;
    const parts = readParts(group);
    if (parts?.every(Boolean) && hash === recoveryFingerprint([parts, { start: markers.start, end: markers.end, outline: markers.outline, height: markers.height }])) {
      const { start, end, outline, height } = markers;
      return { start, end, outline, height };
    }
  } catch { /* Missing or ignored by this plugin ID. */ }
}

export function writeMarkedLine(api: PluginAPI, frame: FrameNode, item: Shape, markers: LineMarkers, stroke: NonNullable<Shape['stroke']>,
  own: <T extends SceneNode>(node: T) => T, color: SolidPaint) {
  const shaft = own(api.createLine());
  frame.appendChild(shaft);
  shaft.relativeTransform = [[1, 0, 0], [0, 1, 0]];
  shaft.resize(item.w, 0);
  shaft.name = 'Линия';
  shaft.strokes = [color];
  shaft.strokeWeight = stroke.width;
  shaft.strokeAlign = 'CENTER';
  shaft.strokeJoin = stroke.join ?? 'MITER';
  shaft.strokeCap = stroke.cap ?? 'NONE';
  shaft.dashPattern = strokeDashPattern(stroke.dash?.toLowerCase(), stroke.width, stroke.dashProfile?.toLowerCase());

  const radius = Math.max(stroke.width * 1.45, Math.min(item.w / .86, markers.height) * .12);
  const marker = (kind: Exclude<LineMarker, 'none'>, axis: number, direction: number): Part => {
    const filled = markers.outline ? { type: 'SOLID' as const, color: { r: 1, g: 1, b: 1 } } : color;
    let node: Part, x: number, y: number;
    if (kind === 'arrow' || kind === 'diamond') {
      const arrow = kind === 'arrow';
      const w = radius * (arrow ? 1.35 : 2), h = radius * (arrow ? 1.7 : 2);
      const data = arrow
        ? `M 0 0 L ${w} ${h / 2} L 0 ${h} Z`
        : `M ${w / 2} 0 L ${w} ${h / 2} L ${w / 2} ${h} L 0 ${h / 2} Z`;
      const vector = own(api.createVector());
      frame.appendChild(vector);
      writeEditableVector(vector, { fill: { color: '#000000', opacity: 1 }, vector: { data, winding: 'NONZERO' } });
      node = vector;
      x = arrow ? axis + direction * radius * .15 : axis - radius;
      y = -h / 2;
    } else {
      node = own(kind === 'circle' ? api.createEllipse() : api.createRectangle());
      frame.appendChild(node);
      const w = kind === 'bar' ? stroke.width * .7 : radius * (kind === 'circle' ? 1.6 : 1.4);
      const h = kind === 'bar' ? radius * 2 : w;
      node.resize(w, h);
      x = axis - w / 2;
      y = -h / 2;
    }
    node.relativeTransform = [[kind === 'arrow' ? direction : 1, 0, x], [0, 1, y]];
    node.name = direction === -1 ? 'Начало' : 'Конец';
    node.fills = [filled];
    node.strokes = markers.outline ? [color] : [];
    if (markers.outline) {
      node.strokeAlign = 'CENTER';
      node.strokeJoin = 'MITER';
      node.strokeWeight = Math.max(1, stroke.width * .36);
    }
    return node;
  };
  const parts: Part[] = [shaft];
  if (markers.start !== 'none') parts.push(marker(markers.start, 0, -1));
  if (markers.end !== 'none') parts.push(marker(markers.end, item.w, 1));
  const group = own(api.group(parts, frame));
  const toFrame = inverse(frame.absoluteTransform);
  const shaftMatrix = multiply(toFrame, shaft.absoluteTransform);
  const groupMatrix = multiply(toFrame, group.absoluteTransform);
  group.relativeTransform = multiply(multiply(item.transform, inverse(shaftMatrix)), groupMatrix) as Matrix;
  try {
    const hash = recoveryFingerprint([readParts(group), markers]);
    if (hash) group.setPluginData(MARKED_LINE, JSON.stringify({ hash, markers }));
  } catch { /* The parts still form an editable native group. */ }
  return { group, shaft };
}
