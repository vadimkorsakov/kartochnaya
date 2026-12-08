import { printVectorPath, VECTOR_LIMITS } from '../../../src/exchange/vector-path.mjs';
import { isGradientPaint } from './gradient.ts';
import { GateError, type Shape } from './model.ts';

type Command = [string, ...number[]];
type Vector = NonNullable<Shape['vector']>;
const zero = { x: 0, y: 0 };

export function samePaints(local: readonly Paint[], global: readonly Paint[]) {
  const visible = (paints: readonly Paint[]) => paints.filter(paint => paint.visible !== false);
  const a = visible(local), b = visible(global);
  return a.length === b.length && a.every((paint, i) => {
    const whole = b[i];
    if (paint.type !== whole.type || (paint.opacity ?? 1) !== (whole.opacity ?? 1) ||
        (paint.blendMode ?? 'NORMAL') !== (whole.blendMode ?? 'NORMAL')) return false;
    if (paint.type === 'SOLID' && whole.type === 'SOLID') {
      return paint.color.r === whole.color.r && paint.color.g === whole.color.g && paint.color.b === whole.color.b;
    }
    const equalMatrix = (a: Transform | undefined, b: Transform | undefined) =>
      a ? a.every((row, i) => row.every((value, j) => value === b?.[i][j])) : !b;
    if (isGradientPaint(paint) && isGradientPaint(whole)) {
      return equalMatrix(paint.gradientTransform, whole.gradientTransform) &&
        paint.gradientStops.length === whole.gradientStops.length && paint.gradientStops.every((stop, j) => {
          const other = whole.gradientStops[j], { r, g, b, a } = stop.color;
          return stop.position === other.position && r === other.color.r && g === other.color.g &&
            b === other.color.b && a === other.color.a;
        });
    }
    if (paint.type === 'IMAGE' && whole.type === 'IMAGE') {
      return paint.imageHash === whole.imageHash && paint.scaleMode === whole.scaleMode &&
        (paint.rotation ?? 0) === (whole.rotation ?? 0) && equalMatrix(paint.imageTransform, whole.imageTransform) &&
        (paint.scalingFactor ?? 1) === (whole.scalingFactor ?? 1) &&
        [...Object.keys(paint.filters ?? {}), ...Object.keys(whole.filters ?? {})].every(key => {
          const field = key as keyof ImageFilters;
          return (paint.filters?.[field] ?? 0) === (whole.filters?.[field] ?? 0);
        });
    }
    return false;
  });
}

export function readEditableVector(node: VectorNode, hasPaint: boolean, path: string): Vector {
  const { vertices, segments, regions = [] } = node.vectorNetwork;
  const reject = (detail: string): never => { throw new GateError('export.vector', path, detail, node.name); };
  if (!segments.length || vertices.length > VECTOR_LIMITS.commands || segments.length > VECTOR_LIMITS.commands ||
      regions.length > 1 || typeof node.cornerRadius !== 'number' || node.cornerRadius !== 0 ||
      node.cornerSmoothing || vertices.some(vertex => vertex.cornerRadius ||
        (vertex.strokeJoin && vertex.strokeJoin !== node.strokeJoin) ||
        (vertex.strokeCap && vertex.strokeCap !== node.strokeCap))) reject('network complexity, local corners or stroke');
  if (hasPaint && regions.length !== 1) reject('paint without a single region');

  const adjacency: number[][] = vertices.map(() => []);
  const available = new Set<number>();
  const commands: Command[] = [];
  let contours = 0;
  for (const [i, edge] of segments.entries()) {
    if (!Number.isInteger(edge.start) || !Number.isInteger(edge.end) ||
        !vertices[edge.start] || !vertices[edge.end]) reject('segment vertex');
    adjacency[edge.start].push(i);
    adjacency[edge.end].push(i);
    available.add(i);
  }
  if (adjacency.some(edges => !edges.length)) reject('isolated vertex');
  const move = (start: number) => {
    if (++contours > VECTOR_LIMITS.contours) reject('contour budget');
    const { x, y } = vertices[start];
    commands.push(['M', x, y]);
  };
  const append = (index: number, start: number) => {
    const edge = segments[index];
    if (!edge || !available.delete(index) || (edge.start !== start && edge.end !== start)) reject('shared or disconnected edge');
    const reverse = edge.start !== start;
    const end = reverse ? edge.start : edge.end;
    const from = vertices[start], to = vertices[end];
    const a = (reverse ? edge.tangentEnd : edge.tangentStart) ?? zero;
    const b = (reverse ? edge.tangentStart : edge.tangentEnd) ?? zero;
    if (a.x || a.y || b.x || b.y) commands.push(['C', from.x + a.x, from.y + a.y, to.x + b.x, to.y + b.y, to.x, to.y]);
    else commands.push(['L', to.x, to.y]);
    return end;
  };
  const first = regions[0];
  if (first) {
    if (first.fillStyleId || first.loops.length > VECTOR_LIMITS.contours ||
        (first.fills && (typeof node.fills === 'symbol' || !samePaints(first.fills, node.fills)))) reject('region paint');
    for (const loop of first.loops) {
      if (!loop.length || loop.length > available.size) reject('loop budget');
      const edge = segments[loop[0]];
      if (!edge) reject('loop segment');
      const next = segments[loop[1]];
      const start = next && next.start !== edge.end && next.end !== edge.end ? edge.end : edge.start;
      move(start);
      let end = start;
      for (const index of loop) end = append(index, end);
      if (end !== start) reject('open region loop');
      commands.push(['Z']);
    }
  }
  if (hasPaint && available.size) reject('a filled region with additional unfilled edges');
  const remaining = adjacency.map(edges => edges.filter(index => available.has(index)));
  if (remaining.some(edges => edges.length > 2)) reject('branched stroke');
  const trace = (start: number) => {
    const edge = remaining[start].find(index => available.has(index));
    if (edge === undefined) return;
    move(start);
    let at = append(edge, start);
    while (at !== start) {
      const next = remaining[at].find(index => available.has(index));
      if (next === undefined) return;
      at = append(next, at);
    }
    commands.push(['Z']);
  };
  remaining.forEach((edges, vertex) => { if (edges.length === 1) trace(vertex); });
  remaining.forEach((_, vertex) => trace(vertex));
  if (commands.length > VECTOR_LIMITS.commands) reject('command budget');
  if (commands.some(([, ...values]) => values.some(value => !Number.isFinite(value) || Math.abs(value) > 1_000_000))) {
    reject('coordinates');
  }
  return { data: printVectorPath(commands), winding: first?.windingRule ?? 'NONZERO' };
}

export function writeEditableVector(node: VectorNode, item: Pick<Shape, 'fill' | 'gradient' | 'image'> & { vector: Vector }) {
  const hasPaint = Boolean(item.fill || item.gradient || item.image);
  node.vectorPaths = [{ windingRule: hasPaint ? item.vector.winding : 'NONE', data: item.vector.data }];
}

/** Polygon and star dimensions are the axes of the generating ellipse. */
export function readParametricVector(node: PolygonNode | StarNode, path: string) {
  const count = node.pointCount;
  const inner = node.type === 'STAR' ? node.innerRadius : 1;
  if (!Number.isInteger(count) || count < 3 || count > 128 ||
      !Number.isFinite(inner) || inner <= 0 || inner > 1 || node.cornerRadius !== 0 || node.cornerSmoothing) {
    throw new GateError('export.vector', path, 'point count, corner or inner radius', node.name);
  }
  const points = Array.from({ length: node.type === 'STAR' ? 2 * count : count }, (_, i) => {
    const theta = -Math.PI / 2 + i * Math.PI * (node.type === 'STAR' ? 1 : 2) / count;
    const r = i % 2 ? inner : 1;
    return [Math.cos(theta) * r * node.width / 2, Math.sin(theta) * r * node.height / 2];
  });
  const minX = Math.min(...points.map(([x]) => x)), minY = Math.min(...points.map(([, y]) => y));
  const w = Math.max(...points.map(([x]) => x)) - minX, h = Math.max(...points.map(([, y]) => y)) - minY;
  const commands: Command[] = points.map(([x, y], i) => [i === 0 ? 'M' : 'L', x - minX, y - minY]);
  commands.push(['Z']);
  return { w, h, vector: { data: printVectorPath(commands), winding: 'NONZERO' as const } };
}
