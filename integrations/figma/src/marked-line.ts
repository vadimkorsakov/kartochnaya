import { lineMarkerGeometry, lineMarkerOutlineWidth } from '../../../src/core/marked-line-geometry.mjs';
import { recoveryFingerprint } from '../../../src/exchange/recovery.mjs';
import { strokeDashPattern } from '../../../src/core/stroke-pattern.mjs';
import { inverse, multiply, type LineMarkers, type Matrix, type Shape } from './model.ts';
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

export function markerHint(group: GroupNode) {
  try {
    const data = group.getPluginData(MARKED_LINE);
    if (!data || data.length > 300) return;
    const { hash, markers, opacity, strokeOpacity } = JSON.parse(data);
    const allowed = ['none', 'arrow', 'bar', 'circle', 'diamond', 'square'];
    if (!markers || !allowed.includes(markers.start) || !allowed.includes(markers.end) ||
        typeof markers.outline !== 'boolean' || !Number.isFinite(markers.height) || markers.height < .01 || markers.height > 50_000 ||
        group.children.length !== 1 + Number(markers.start !== 'none') + Number(markers.end !== 'none')) return;
    const parts = readParts(group);
    const logical = Number.isFinite(opacity) && opacity >= 0 && opacity <= 1 &&
      Number.isFinite(strokeOpacity) && strokeOpacity >= 0 && strokeOpacity <= 1 ? { opacity, strokeOpacity } : undefined;
    if (parts?.every(Boolean) && hash === recoveryFingerprint([parts, { start: markers.start, end: markers.end, outline: markers.outline, height: markers.height }, ...(logical ? [logical] : [])])) {
      const { start, end, outline, height } = markers;
      return { markers:{ start, end, outline, height } as LineMarkers, ...logical };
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

  const parts: Part[] = [shaft];
  const filled = markers.outline ? { type: 'SOLID' as const, color: { r: 1, g: 1, b: 1 } } : color;
  for (const {kind,side,x,y,w,h,d} of lineMarkerGeometry(item.w,markers.height,stroke.width,markers.start,markers.end)) {
    const node = own(d ? api.createVector() : kind === 'circle' ? api.createEllipse() : api.createRectangle());
    frame.appendChild(node);
    if (node.type === 'VECTOR' && d)
      writeEditableVector(node, { fill: { color: '#000000', opacity: 1 }, vector: { data:d, winding:'NONZERO' } });
    else node.resize(w,h);
    node.relativeTransform = [[1,0,x],[0,1,y]];
    node.name = side === 'start' ? 'Начало' : 'Конец';
    node.fills = [filled];
    node.strokes = markers.outline ? [color] : [];
    if (markers.outline) {
      node.strokeAlign = 'CENTER';
      node.strokeJoin = 'MITER';
      node.strokeWeight = lineMarkerOutlineWidth(stroke.width);
    }
    parts.push(node);
  }
  // Canvas applies layer opacity to each draw. Keep the same overlap at
  // the shaft, marker fill and marker outline while retaining native parts.
  for (const part of parts) {
    part.fills = (typeof part.fills === 'symbol' ? [] : part.fills).map(paint => ({ ...paint, opacity: (paint.opacity ?? 1) * item.opacity }));
    part.strokes = part.strokes.map(paint => ({ ...paint, opacity: (paint.opacity ?? 1) * item.opacity }));
  }
  const group = own(api.group(parts, frame));
  const toFrame = inverse(frame.absoluteTransform);
  const shaftMatrix = multiply(toFrame, shaft.absoluteTransform);
  const groupMatrix = multiply(toFrame, group.absoluteTransform);
  group.relativeTransform = multiply(multiply(item.transform, inverse(shaftMatrix)), groupMatrix) as Matrix;
  try {
    const logical = { opacity:item.opacity, strokeOpacity:stroke.opacity };
    const hash = recoveryFingerprint([readParts(group), markers, logical]);
    if (hash) group.setPluginData(MARKED_LINE, JSON.stringify({ hash, markers, ...logical }));
  } catch { /* The parts still form an editable native group. */ }
  return { group, shaft };
}
