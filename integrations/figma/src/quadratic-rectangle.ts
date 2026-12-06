import { quadraticRectangle } from '../../../src/core/quadratic-rectangle.mjs';
import type { Shape } from './model.ts';

type Point = { x: number; y: number };
type Corners = { corner: number; quadraticCorners: [number, number] };
const zero = { x: 0, y: 0 };

export function writeQuadraticRectangle(node: VectorNode, item: Shape & Corners) {
  const segments = quadraticRectangle(item.w, item.h, item.corner, item.quadraticCorners);
  const { x, y } = segments[0].start;
  const path = segments.map(({ control, end }) => control
    ? `Q ${control.x} ${control.y} ${end.x} ${end.y}`
    : `L ${end.x} ${end.y}`);
  node.vectorPaths = [{ windingRule: 'NONZERO', data: `M ${x} ${y} ${path.join(' ')} Z` }];
}

export function readQuadraticRectangle(node: VectorNode, hasPaint: boolean): Corners | undefined {
  const { width: w, height: h, vectorNetwork: { vertices, segments, regions = [] } } = node;
  if (segments.length < 4 || segments.length > 8 || vertices.length !== segments.length ||
      typeof node.cornerRadius !== 'number' || node.cornerRadius !== 0 ||
      vertices.some(vertex => vertex.cornerRadius || (vertex.strokeJoin && vertex.strokeJoin !== node.strokeJoin))) return;
  // Figma includes the effective node fill on its region. Refuse a distinct
  // region paint, extra loops or regions, and allow outlines without a region.
  if ((hasPaint && regions.length !== 1) || regions.length > 1) return;
  const visible = (paints: ReadonlyArray<Paint>) => paints.filter(paint => paint.visible !== false);
  const samePaint = (left: Paint, right: Paint) => left.type === 'SOLID' && right.type === 'SOLID' &&
    (left.blendMode ?? 'NORMAL') === (right.blendMode ?? 'NORMAL') && (left.opacity ?? 1) === (right.opacity ?? 1) &&
    left.color.r === right.color.r && left.color.g === right.color.g && left.color.b === right.color.b;
  for (const { loops, fills, fillStyleId } of regions) {
    if (fillStyleId || loops.length !== 1 ||
        loops[0].length !== segments.length || new Set(loops[0]).size !== segments.length ||
        loops[0].some(index => !segments[index])) return;
    if (fills) {
      if (typeof node.fills === 'symbol') return;
      const local = visible(fills), global = visible(node.fills);
      if (local.length !== global.length || local.some((paint, i) => !samePaint(paint, global[i]))) return;
    }
  }
  const epsilon = Math.min(.001, Math.min(w, h) * .0001);
  const same = (left: Point, right: Point) => Math.abs(left.x - right.x) <= epsilon && Math.abs(left.y - right.y) <= epsilon;
  const radius = (axis: keyof Point, side: keyof Point, size: number) => {
    const edge = vertices.filter(point => Math.abs(point[side]) <= epsilon);
    return Math.min(.5, Math.min(...edge.map(point => point[axis])) / size);
  };
  const fx = radius('x', 'y', w), fy = radius('y', 'x', h), fraction = Math.max(fx, fy);
  if (!(fx > 0 && fy > 0 && fx <= .5 && fy <= .5) ||
      !vertices.some(point => Math.abs(point.y) <= epsilon) ||
      !vertices.some(point => Math.abs(point.x) <= epsilon)) return;
  const corner = fraction * Math.min(w, h);
  const quadraticCorners: [number, number] = [fx / fraction, fy / fraction];
  const expected = quadraticRectangle(w, h, corner, quadraticCorners);
  if (expected.length !== segments.length) return;
  const remaining = new Set(segments);
  for (const { start, end, control } of expected) {
    const tangent = (point: Point) => control ? { x: (control.x - point.x) * 2 / 3, y: (control.y - point.y) * 2 / 3 } : zero;
    const matches = (edge: VectorSegment, reverse: boolean) => {
      const a = vertices[reverse ? edge.end : edge.start], b = vertices[reverse ? edge.start : edge.end];
      return a && b && same(a, start) && same(b, end) &&
        same((reverse ? edge.tangentEnd : edge.tangentStart) ?? zero, tangent(start)) &&
        same((reverse ? edge.tangentStart : edge.tangentEnd) ?? zero, tangent(end));
    };
    const match = [...remaining].find(edge => matches(edge, false) || matches(edge, true));
    if (!match) return;
    remaining.delete(match);
  }
  return { corner, quadraticCorners };
}
