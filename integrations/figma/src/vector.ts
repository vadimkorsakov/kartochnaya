import { parseVectorPath, printVectorPath, vectorBounds, VECTOR_LIMITS } from '../../../src/exchange/vector-path.mjs';
import { isGradientPaint } from './gradient.ts';
import { GateError, type Matrix, type Shape } from './model.ts';

type Command = [string, ...number[]];
type Vector = NonNullable<Shape['vector']>;
export type VectorBox = { x: number; y: number; w: number; h: number };
export type VectorPart = {
  vector: Vector;
  box: VectorBox;
  fills?: readonly Paint[];
  regionSources?: { regionIndex: number; fills?: readonly Paint[] }[];
  hasFill: boolean;
  hasStroke: boolean;
  closed: boolean;
};
export type VectorGeometrySource =
  | 'regions'
  | 'regions-multi-paint'
  | 'regions-split-fill-stroke'
  | 'fillGeometry'
  | 'fillGeometry-split-fill-stroke'
  | 'vectorPaths'
  | 'vectorPaths-split-fill-stroke'
  | 'stroke-only'
  | 'line';

export type VectorReadResult =
  | { kind: 'vector'; vector: Vector; box: VectorBox; closed: boolean; dropFill?: boolean; source?: VectorGeometrySource }
  | { kind: 'line'; w: number; transform: Matrix; dropFill?: boolean; source?: VectorGeometrySource }
  | { kind: 'group'; parts: VectorPart[]; source?: VectorGeometrySource };

const zero = { x: 0, y: 0 };
const CIRCLE_K = 4 * (Math.SQRT2 - 1) / 3;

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

function paintSignature(paints: readonly Paint[]): string {
  const visible = paints.filter(paint => paint.visible !== false);
  return JSON.stringify(visible.map(paint => {
    if (paint.type === 'SOLID') {
      return ['SOLID', paint.color.r, paint.color.g, paint.color.b, paint.opacity ?? 1, paint.blendMode ?? 'NORMAL'];
    }
    if (isGradientPaint(paint)) {
      return [paint.type, paint.opacity ?? 1, paint.blendMode ?? 'NORMAL', paint.gradientTransform, paint.gradientStops];
    }
    if (paint.type === 'IMAGE') {
      return ['IMAGE', paint.imageHash, paint.scaleMode, paint.rotation ?? 0, paint.opacity ?? 1, paint.imageTransform, paint.filters];
    }
    return [paint.type, paint.opacity ?? 1];
  }));
}

function normalizeVectorCommands(commands: Command[], path: string, layerName?: string): { data: string; box: VectorBox } {
  const reject = (detail: string): never => { throw new GateError('export.vector', path, detail, layerName); };
  if (!commands.length || commands.length > VECTOR_LIMITS.commands) reject('command budget');
  const contours = commands.filter(([kind]) => kind === 'M').length;
  if (contours > VECTOR_LIMITS.contours) reject('contour budget');
  if (commands.some(([, ...values]) => values.some(value => !Number.isFinite(value) || Math.abs(value) > 1_000_000))) {
    reject('coordinates');
  }
  const box = vectorBounds(commands);
  if (!Number.isFinite(box.w) || !Number.isFinite(box.h) || box.w < 0.01 || box.h < 0.01) {
    reject('degenerate vector bounds');
  }
  const data = printVectorPath(commands, box.x, box.y);
  if (data.length > VECTOR_LIMITS.bytes) reject('path bytes budget');
  return { data, box };
}

function hasClosedContours(commands: Command[]): boolean {
  if (!commands.length) return false;
  for (let i = 1; i <= commands.length; i++) {
    if ((i === commands.length || commands[i][0] === 'M') && commands[i - 1][0] !== 'Z') return false;
  }
  return true;
}

type InspectedFilledPaths =
  | { status: 'absent' }
  | { status: 'empty' }
  | { status: 'unfilled'; noneCount: number }
  | { status: 'invalid'; detail: string }
  | { status: 'valid'; vector: Vector; box: VectorBox; contourCount: number; subpathBoxes: VectorBox[]; hasNoneEntries: boolean };

function safeReadVectorPaths(node: SceneNode): VectorPaths | undefined {
  if (!('vectorPaths' in node)) return undefined;
  try {
    const vp = (node as { vectorPaths?: VectorPaths }).vectorPaths;
    return Array.isArray(vp) ? vp : undefined;
  } catch {
    return undefined;
  }
}

function safeReadFillGeometry(node: SceneNode): VectorPaths | undefined {
  if (!('fillGeometry' in node)) return undefined;
  try {
    const fg = (node as { fillGeometry?: VectorPaths }).fillGeometry;
    return Array.isArray(fg) ? fg : undefined;
  } catch {
    return undefined;
  }
}

function splitSubpathBoxes(commands: Command[]): VectorBox[] {
  const boxes: VectorBox[] = [];
  let current: Command[] = [];
  for (const cmd of commands) {
    if (cmd[0] === 'M' && current.length) {
      boxes.push(vectorBounds(current));
      current = [];
    }
    current.push(cmd);
  }
  if (current.length) boxes.push(vectorBounds(current));
  return boxes;
}

function sortBoxes(boxes: readonly VectorBox[]): VectorBox[] {
  return [...boxes].sort((a, b) => a.x - b.x || a.y - b.y || a.w - b.w || a.h - b.h);
}

function inspectFilledPathList(
  paths: VectorPaths | undefined,
  path: string,
  layerName: string | undefined,
  label: 'fillGeometry' | 'vectorPaths',
  allowNoneEntries: boolean,
): InspectedFilledPaths {
  if (!Array.isArray(paths)) return { status: 'absent' };
  if (paths.length === 0) return { status: 'empty' };
  let winding: WindingRule | undefined;
  let noneCount = 0;
  let contourCount = 0;
  const allCommands: Command[] = [];
  const subpathBoxes: VectorBox[] = [];
  for (const entry of paths) {
    if (!entry || typeof entry !== 'object') return { status: 'invalid', detail: `invalid ${label} entry` };
    if (entry.windingRule === 'NONE') {
      if (!allowNoneEntries) return { status: 'invalid', detail: `NONE windingRule in ${label}` };
      noneCount++;
      continue;
    }
    if (entry.windingRule !== 'NONZERO' && entry.windingRule !== 'EVENODD') {
      return { status: 'invalid', detail: `invalid ${label} windingRule` };
    }
    if (typeof entry.data !== 'string' || !entry.data.trim()) {
      return { status: 'invalid', detail: `empty ${label} path` };
    }
    let parsed: Command[];
    try {
      parsed = parseVectorPath(entry.data, path) as Command[];
    } catch (error) {
      const code = (error as { diagnostic?: { code?: string } })?.diagnostic?.code;
      if (code === 'vector.path-size' || code === 'vector.complexity' || code === 'vector.coordinate') {
        throw new GateError('export.vector', path, code, layerName);
      }
      return { status: 'invalid', detail: `malformed ${label} path` };
    }
    if (!hasClosedContours(parsed)) {
      return { status: 'invalid', detail: `open contour in ${label}` };
    }
    if (!winding) winding = entry.windingRule;
    else if (winding !== entry.windingRule) {
      return { status: 'invalid', detail: `mixed winding rules in ${label}` };
    }
    const boxes = splitSubpathBoxes(parsed);
    contourCount += boxes.length;
    subpathBoxes.push(...boxes);
    allCommands.push(...parsed);
  }
  if (!allCommands.length || !winding) {
    return noneCount > 0 ? { status: 'unfilled', noneCount } : { status: 'empty' };
  }
  const { data, box } = normalizeVectorCommands(allCommands, path, layerName);
  return { status: 'valid', vector: { data, winding }, box, contourCount, subpathBoxes, hasNoneEntries: noneCount > 0 };
}

type NetworkTopology = {
  hasCycle: boolean;
  allSegmentsClosedSimpleLoops: boolean;
  loopCount: number;
  loopBoxes: VectorBox[];
  cycleSegmentCount: number;
  netBox?: VectorBox;
  cycleBox?: VectorBox;
};

function segmentsBox(
  vertices: readonly VectorVertex[],
  segments: readonly VectorSegment[],
  indices: Iterable<number>,
): VectorBox | undefined {
  const cmds: Command[] = [];
  for (const idx of indices) {
    const edge = segments[idx];
    const from = vertices[edge.start], to = vertices[edge.end];
    const a = edge.tangentStart ?? zero;
    const b = edge.tangentEnd ?? zero;
    cmds.push(['M', from.x, from.y]);
    if (a.x || a.y || b.x || b.y) {
      cmds.push(['C', from.x + a.x, from.y + a.y, to.x + b.x, to.y + b.y, to.x, to.y]);
    } else {
      cmds.push(['L', to.x, to.y]);
    }
  }
  if (!cmds.length) return undefined;
  const box = vectorBounds(cmds);
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return undefined;
  return box;
}

function analyzeNetworkTopology(
  vertices: readonly VectorVertex[],
  segments: readonly VectorSegment[],
  adjacency: readonly (readonly number[])[],
): NetworkTopology {
  const deg = new Int32Array(vertices.length);
  const peeled = new Uint8Array(segments.length);
  const queue: number[] = [];
  let activeVertices = 0;
  let allDegTwo = true;
  for (let v = 0; v < vertices.length; v++) {
    const d = adjacency[v].length;
    deg[v] = d;
    if (d === 0) continue;
    activeVertices++;
    if (d !== 2) allDegTwo = false;
    if (d === 1) queue.push(v);
  }
  // Iteratively prune degree-1 leaves to obtain the 2-core (cycle edges)
  let head = 0;
  while (head < queue.length) {
    const v = queue[head++];
    if (deg[v] !== 1) continue;
    for (const segIdx of adjacency[v]) {
      if (peeled[segIdx]) continue;
      peeled[segIdx] = 1;
      const edge = segments[segIdx];
      const other = edge.start === v ? edge.end : edge.start;
      deg[v]--;
      deg[other]--;
      if (deg[other] === 1) queue.push(other);
    }
  }
  const cycleIndices: number[] = [];
  const allIndices: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    allIndices.push(i);
    if (!peeled[i]) cycleIndices.push(i);
  }
  let loopCount = 0;
  const loopBoxes: VectorBox[] = [];
  if (allDegTwo && activeVertices > 0) {
    const seen = new Uint8Array(vertices.length);
    for (let v = 0; v < vertices.length; v++) {
      if (seen[v] || adjacency[v].length === 0) continue;
      loopCount++;
      const compSegs = new Set<number>();
      const stack = [v];
      seen[v] = 1;
      while (stack.length) {
        const cur = stack.pop()!;
        for (const segIdx of adjacency[cur]) {
          compSegs.add(segIdx);
          const edge = segments[segIdx];
          const next = edge.start === cur ? edge.end : edge.start;
          if (!seen[next]) {
            seen[next] = 1;
            stack.push(next);
          }
        }
      }
      const b = segmentsBox(vertices, segments, compSegs);
      if (b) loopBoxes.push(b);
    }
  }
  const netBox = segmentsBox(vertices, segments, allIndices);
  const cycleBox = cycleIndices.length === segments.length
    ? netBox
    : cycleIndices.length > 0
      ? segmentsBox(vertices, segments, cycleIndices)
      : undefined;
  return {
    hasCycle: cycleIndices.length > 0,
    allSegmentsClosedSimpleLoops: allDegTwo && activeVertices > 0 && cycleIndices.length === segments.length,
    loopCount,
    loopBoxes,
    cycleSegmentCount: cycleIndices.length,
    netBox,
    cycleBox,
  };
}

function boxWithin(inner: VectorBox, outer: VectorBox): boolean {
  const tol = Math.max(0.5, 0.002 * Math.max(outer.w, outer.h));
  return inner.x >= outer.x - tol &&
    inner.y >= outer.y - tol &&
    inner.x + inner.w <= outer.x + outer.w + tol &&
    inner.y + inner.h <= outer.y + outer.h + tol;
}

function boxesMatch(a: VectorBox, b: VectorBox): boolean {
  const tol = Math.max(0.5, 0.002 * Math.max(a.w, a.h, b.w, b.h));
  return Math.abs(a.x - b.x) <= tol &&
    Math.abs(a.y - b.y) <= tol &&
    Math.abs(a.w - b.w) <= tol &&
    Math.abs(a.h - b.h) <= tol;
}

function loopBoxesMatch(
  fillBoxes: readonly VectorBox[],
  netBoxes: readonly VectorBox[],
  rounded: boolean,
): boolean {
  if (fillBoxes.length !== netBoxes.length) return false;
  const a = sortBoxes(fillBoxes);
  const b = sortBoxes(netBoxes);
  return a.every((fb, i) => rounded ? boxWithin(fb, b[i]) : boxesMatch(fb, b[i]));
}

export function hasFillableVectorGeometry(node: VectorNode): boolean {
  if ((node.vectorNetwork.regions?.length ?? 0) > 0) return true;
  const fg = safeReadFillGeometry(node);
  if (fg && fg.length > 0) return true;
  const vp = safeReadVectorPaths(node);
  if (vp && vp.some(entry => entry && (entry.windingRule === 'NONZERO' || entry.windingRule === 'EVENODD'))) return true;
  return false;
}

export function readFillGeometryPaths(node: SceneNode & { fillGeometry?: VectorPaths }, path: string): { vector: Vector; box: VectorBox } | undefined {
  const geometry = safeReadFillGeometry(node);
  if (!geometry || !geometry.length) return undefined;
  let winding: WindingRule | undefined;
  const allCommands: Command[] = [];
  for (const entry of geometry) {
    if (!entry || (entry.windingRule !== 'NONZERO' && entry.windingRule !== 'EVENODD') || !entry.data) return undefined;
    let parsed: Command[];
    try {
      parsed = parseVectorPath(entry.data, path) as Command[];
    } catch {
      return undefined;
    }
    if (!hasClosedContours(parsed)) return undefined;
    if (!winding) winding = entry.windingRule;
    else if (winding !== entry.windingRule) return undefined;
    allCommands.push(...parsed);
  }
  if (!allCommands.length || !winding) return undefined;
  const { data, box } = normalizeVectorCommands(allCommands, path, node.name);
  return { vector: { data, winding }, box };
}

export function readEditableVector(node: VectorNode, hasPaint: boolean, path: string): Vector {
  const { vertices, segments, regions = [] } = node.vectorNetwork;
  const reject = (detail: string): never => { throw new GateError('export.vector', path, detail, node.name); };
  if (!segments.length || vertices.length > VECTOR_LIMITS.commands || segments.length > VECTOR_LIMITS.commands ||
      typeof node.cornerRadius !== 'number' || node.cornerRadius !== 0 ||
      node.cornerSmoothing || vertices.some(vertex => vertex.cornerRadius ||
        (vertex.strokeJoin && vertex.strokeJoin !== node.strokeJoin) ||
        (vertex.strokeCap && vertex.strokeCap !== node.strokeCap))) reject('network complexity, local corners or stroke');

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

  if (hasPaint && regions.length === 0) {
    const topo = analyzeNetworkTopology(vertices, segments, adjacency);
    const fgState = inspectFilledPathList(safeReadFillGeometry(node), path, node.name, 'fillGeometry', false);
    const vpState = inspectFilledPathList(safeReadVectorPaths(node), path, node.name, 'vectorPaths', true);
    if (fgState.status === 'invalid') reject(fgState.detail);
    if (vpState.status === 'invalid') reject(vpState.detail);
    if (fgState.status === 'empty' && vpState.status === 'valid') reject('contradictory fillGeometry and vectorPaths');
    if (fgState.status === 'valid' && vpState.status === 'valid') {
      if (fgState.vector.winding !== vpState.vector.winding) reject('contradictory winding rules between fillGeometry and vectorPaths');
      if (!boxesMatch(fgState.box, vpState.box)) reject('contradictory bounds between fillGeometry and vectorPaths');
    }
    const resolved = fgState.status === 'valid'
      ? fgState
      : fgState.status === 'absent' && vpState.status === 'valid'
        ? vpState
        : undefined;
    if (!resolved || !topo.hasCycle || topo.cycleSegmentCount !== segments.length || !topo.cycleBox || !boxWithin(resolved.box, topo.cycleBox)) {
      reject('paint without a single region');
    }
    return resolved!.vector;
  }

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
  let regionWinding: WindingRule = 'NONZERO';
  if (regions.length > 0) {
    regionWinding = regions[0].windingRule ?? 'NONZERO';
    for (const region of regions) {
      if ((region.windingRule ?? 'NONZERO') !== regionWinding) reject('mixed winding rules across regions');
      if (region.fillStyleId || region.loops.length > VECTOR_LIMITS.contours ||
          (region.fills && (typeof node.fills === 'symbol' || !samePaints(region.fills, node.fills)))) reject('region paint');
      for (const loop of region.loops) {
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
  return { data: printVectorPath(commands), winding: regionWinding };
}

function traceRegionLoops(
  vertices: readonly VectorVertex[],
  segments: readonly VectorSegment[],
  loops: ReadonlyArray<ReadonlyArray<number>>,
  available: Set<number>,
  path: string,
  layerName: string,
): Command[] | undefined {
  const commands: Command[] = [];
  let contours = 0;
  for (const loop of loops) {
    if (!loop.length || ++contours > VECTOR_LIMITS.contours) return undefined;
    const edge = segments[loop[0]];
    if (!edge) throw new GateError('export.vector', path, 'loop segment', layerName);
    const next = segments[loop[1]];
    const start = next && next.start !== edge.end && next.end !== edge.end ? edge.end : edge.start;
    commands.push(['M', vertices[start].x, vertices[start].y]);
    let at = start;
    for (const index of loop) {
      const seg = segments[index];
      if (!seg || !available.delete(index) || (seg.start !== at && seg.end !== at)) return undefined;
      const reverse = seg.start !== at;
      const end = reverse ? seg.start : seg.end;
      const from = vertices[at], to = vertices[end];
      const a = (reverse ? seg.tangentEnd : seg.tangentStart) ?? zero;
      const b = (reverse ? seg.tangentStart : seg.tangentEnd) ?? zero;
      if (a.x || a.y || b.x || b.y) commands.push(['C', from.x + a.x, from.y + a.y, to.x + b.x, to.y + b.y, to.x, to.y]);
      else commands.push(['L', to.x, to.y]);
      at = end;
    }
    if (at !== start) throw new GateError('export.vector', path, 'open region loop', layerName);
    commands.push(['Z']);
  }
  return commands;
}

function traceEdgesToCommands(
  vertices: readonly VectorVertex[],
  segments: readonly VectorSegment[],
  edgeIndices: Iterable<number>,
  allowBranches: boolean,
  path: string,
  layerName: string,
): Command[] {
  const reject = (detail: string): never => { throw new GateError('export.vector', path, detail, layerName); };
  const adjacency: number[][] = vertices.map(() => []);
  const available = new Set<number>();
  for (const index of edgeIndices) {
    const edge = segments[index];
    if (!edge || !Number.isInteger(edge.start) || !Number.isInteger(edge.end) ||
        !vertices[edge.start] || !vertices[edge.end]) reject('segment vertex');
    adjacency[edge.start].push(index);
    adjacency[edge.end].push(index);
    available.add(index);
  }
  if (!allowBranches && adjacency.some(edges => edges.length > 2)) reject('branched stroke');

  const commands: Command[] = [];
  let contours = 0;
  const append = (index: number, start: number) => {
    const edge = segments[index];
    available.delete(index);
    const reverse = edge.start !== start;
    const end = reverse ? edge.start : edge.end;
    const from = vertices[start], to = vertices[end];
    const a = (reverse ? edge.tangentEnd : edge.tangentStart) ?? zero;
    const b = (reverse ? edge.tangentStart : edge.tangentEnd) ?? zero;
    if (a.x || a.y || b.x || b.y) commands.push(['C', from.x + a.x, from.y + a.y, to.x + b.x, to.y + b.y, to.x, to.y]);
    else commands.push(['L', to.x, to.y]);
    return end;
  };
  const trace = (start: number) => {
    let first = adjacency[start].find(index => available.has(index));
    if (first === undefined) return;
    while (first !== undefined) {
      if (++contours > VECTOR_LIMITS.contours) reject('contour budget');
      commands.push(['M', vertices[start].x, vertices[start].y]);
      let at = append(first, start);
      while (at !== start) {
        const next = adjacency[at].find(index => available.has(index));
        if (next === undefined) break;
        at = append(next, at);
      }
      if (at === start) commands.push(['Z']);
      first = adjacency[start].find(index => available.has(index));
    }
  };
  // Start from odd-degree vertices first so open trails consume cleanly
  adjacency.forEach((edges, vertex) => { if (edges.length % 2 === 1) trace(vertex); });
  adjacency.forEach((_, vertex) => trace(vertex));
  return commands;
}

function regionMatchesNodeFill(region: VectorRegion, node: VectorNode): boolean {
  if (typeof node.fills === 'symbol') return false;
  if (region.fills) return samePaints(region.fills, node.fills);
  if (region.fillStyleId && region.fillStyleId !== node.fillStyleId) return false;
  return true;
}

export function readVectorShape(
  node: VectorNode,
  hasPaint: boolean,
  hasStroke: boolean,
  strokeCap: unknown,
  strokeJoin: unknown,
  canSplit: boolean,
  path: string,
  allowLine = true,
  hasDashPattern = false,
): VectorReadResult {
  const { vertices, segments, regions = [] } = node.vectorNetwork;
  const reject = (detail: string): never => { throw new GateError('export.vector', path, detail, node.name); };
  if (!segments.length || vertices.length > VECTOR_LIMITS.commands || segments.length > VECTOR_LIMITS.commands) {
    reject('network complexity');
  }

  // Validate segment endpoints and build adjacency (isolated vertices are ignored)
  const adjacency: number[][] = vertices.map(() => []);
  for (const [i, edge] of segments.entries()) {
    if (!Number.isInteger(edge.start) || !Number.isInteger(edge.end) ||
        !vertices[edge.start] || !vertices[edge.end]) reject('segment vertex');
    adjacency[edge.start].push(i);
    adjacency[edge.end].push(i);
  }

  // Check vertex stroke overrides BEFORE any line or fillGeometry shortcuts
  if (hasStroke) {
    for (let v = 0; v < vertices.length; v++) {
      const deg = adjacency[v].length;
      if (deg === 0) continue;
      const vertex = vertices[v];
      if (deg === 1 && vertex.strokeCap) {
        if (vertex.strokeCap !== 'NONE' && vertex.strokeCap !== 'ROUND' && vertex.strokeCap !== 'SQUARE') {
          reject('vertex strokeCap');
        }
        if (vertex.strokeCap !== strokeCap) reject('vertex strokeCap');
      }
      if (deg >= 2 && vertex.strokeJoin && vertex.strokeJoin !== strokeJoin) reject('vertex strokeJoin');
    }
  }

  const hasRoundedCorners = typeof node.cornerRadius !== 'number' || node.cornerRadius !== 0 ||
    Boolean(node.cornerSmoothing) || vertices.some(v => Boolean(v.cornerRadius));
  const branchAllowed = !hasDashPattern && strokeJoin === 'ROUND' && (strokeCap === 'NONE' || strokeCap === 'ROUND');

  // Resolve filled vectors whose vectorNetwork.regions is empty using authoritative fillGeometry / vectorPaths
  let dropFill = false;
  if (hasPaint && regions.length === 0) {
    const topo = analyzeNetworkTopology(vertices, segments, adjacency);
    const fgState = inspectFilledPathList(safeReadFillGeometry(node), path, node.name, 'fillGeometry', false);
    const vpState = inspectFilledPathList(safeReadVectorPaths(node), path, node.name, 'vectorPaths', true);

    if (fgState.status === 'invalid') reject(fgState.detail);
    if (vpState.status === 'invalid') reject(vpState.detail);
    if (fgState.status === 'empty' && vpState.status === 'valid') {
      reject('contradictory fillGeometry and vectorPaths');
    }
    if (fgState.status === 'valid' && vpState.status === 'valid') {
      if (fgState.vector.winding !== vpState.vector.winding) {
        reject('contradictory winding rules between fillGeometry and vectorPaths');
      }
      if (!hasRoundedCorners && !boxesMatch(fgState.box, vpState.box)) {
        reject('contradictory bounds between fillGeometry and vectorPaths');
      }
    }
    if (fgState.status === 'valid') {
      if (!topo.hasCycle) reject('fillGeometry on open vector network');
      if (!topo.cycleBox || !boxWithin(fgState.box, topo.cycleBox)) {
        reject('fillGeometry contradicts vectorNetwork bounds');
      }
    }
    if (vpState.status === 'valid') {
      if (!topo.hasCycle) reject('vectorPaths on open vector network');
      if (!topo.cycleBox || !boxWithin(vpState.box, topo.cycleBox)) {
        reject('vectorPaths contradicts vectorNetwork bounds');
      }
    }

    let resolvedFill: { vector: Vector; box: VectorBox; contourCount: number; subpathBoxes: VectorBox[]; source: 'fillGeometry' | 'vectorPaths' } | undefined;
    if (fgState.status === 'valid') {
      resolvedFill = { vector: fgState.vector, box: fgState.box, contourCount: fgState.contourCount, subpathBoxes: fgState.subpathBoxes, source: 'fillGeometry' };
    } else if (fgState.status === 'absent' && vpState.status === 'valid') {
      if (hasRoundedCorners) reject('local corners or corner smoothing');
      resolvedFill = { vector: vpState.vector, box: vpState.box, contourCount: vpState.contourCount, subpathBoxes: vpState.subpathBoxes, source: 'vectorPaths' };
    }

    if (resolvedFill) {
      if (!hasStroke) {
        return { kind: 'vector', vector: resolvedFill.vector, box: resolvedFill.box, closed: true, source: resolvedFill.source };
      }
      const strokeMatchesFill = topo.allSegmentsClosedSimpleLoops &&
        resolvedFill.contourCount === topo.loopCount &&
        Boolean(topo.netBox) &&
        (hasRoundedCorners ? boxWithin(resolvedFill.box, topo.netBox!) : boxesMatch(resolvedFill.box, topo.netBox!)) &&
        loopBoxesMatch(resolvedFill.subpathBoxes, topo.loopBoxes, hasRoundedCorners);
      if (strokeMatchesFill) {
        return { kind: 'vector', vector: resolvedFill.vector, box: resolvedFill.box, closed: true, source: resolvedFill.source };
      }
      if (!hasRoundedCorners && canSplit) {
        if (adjacency.some(edges => edges.length > 2) && !branchAllowed) reject('branched stroke');
        const strokeCommands = traceEdgesToCommands(
          vertices, segments, segments.map((_, i) => i), branchAllowed, path, node.name,
        );
        const strokeNorm = normalizeVectorCommands(strokeCommands, path, node.name);
        return {
          kind: 'group',
          source: resolvedFill.source === 'fillGeometry' ? 'fillGeometry-split-fill-stroke' : 'vectorPaths-split-fill-stroke',
          parts: [
            { vector: resolvedFill.vector, box: resolvedFill.box, hasFill: true, hasStroke: false, closed: true },
            { vector: { data: strokeNorm.data, winding: 'NONZERO' }, box: strokeNorm.box, hasFill: false, hasStroke: true, closed: false },
          ],
        };
      }
      reject(hasRoundedCorners ? 'rounded vector with mismatched stroke edges' : 'a filled region with additional unfilled edges');
    }

    // No filled geometry exists: only drop unused node.fills when genuinely open or fillGeometry is explicitly empty
    if (hasStroke && (!topo.hasCycle || fgState.status === 'empty')) {
      hasPaint = false;
      dropFill = true;
    } else if (hasStroke) {
      reject('closed vector with paint and stroke lacks regions or fillGeometry');
    } else {
      reject(!topo.hasCycle ? 'open vector without fill region' : 'paint without a single region');
    }
  }

  // 1-segment straight line without fill or effects -> native line (handles exact h=0 or w=0 pen lines)
  if (allowLine && !hasPaint && hasStroke && segments.length === 1 && !hasRoundedCorners) {
    const seg = segments[0];
    const tStart = seg.tangentStart ?? zero;
    const tEnd = seg.tangentEnd ?? zero;
    if (!tStart.x && !tStart.y && !tEnd.x && !tEnd.y) {
      const from = vertices[seg.start], to = vertices[seg.end];
      const dx = to.x - from.x, dy = to.y - from.y;
      const len = Math.hypot(dx, dy);
      if (len >= 0.01 && (Math.abs(dy) < 0.01 || Math.abs(dx) < 0.01 || node.width < 0.01 || node.height < 0.01)) {
        return {
          kind: 'line',
          w: len,
          transform: [[dx / len, -dy / len, from.x], [dy / len, dx / len, from.y]],
          ...(dropFill && { dropFill: true }),
          source: 'line',
        };
      }
    }
  }

  // Rounded vector / cornerSmoothing -> try fillGeometry ONLY when lossless
  if (hasRoundedCorners) {
    let safeFillGeom = regions.length >= 1 && regions.every(r => regionMatchesNodeFill(r, node));
    if (safeFillGeom && hasStroke) {
      if (!hasPaint) {
        safeFillGeom = false;
      } else {
        const counts = new Int32Array(segments.length);
        for (const region of regions) {
          for (const loop of region.loops) {
            for (const segIdx of loop) {
              if (segIdx < 0 || segIdx >= segments.length) { safeFillGeom = false; break; }
              counts[segIdx]++;
            }
            if (!safeFillGeom) break;
          }
          if (!safeFillGeom) break;
        }
        if (safeFillGeom) {
          for (let i = 0; i < counts.length; i++) {
            if (counts[i] !== 1) { safeFillGeom = false; break; }
          }
        }
      }
    }
    const fg = safeFillGeom ? readFillGeometryPaths(node, path) : undefined;
    if (fg) return { kind: 'vector', vector: fg.vector, box: fg.box, closed: true, dropFill, source: 'fillGeometry' };
    reject('local corners or corner smoothing');
  }

  if (regions.length >= 1 && hasPaint) {
    const allMatchNodeFill = regions.every(r => regionMatchesNodeFill(r, node));
    const winding = regions[0].windingRule ?? 'NONZERO';
    const sameWinding = regions.every(r => (r.windingRule ?? 'NONZERO') === winding);

    // Distinct fills across regions -> split into native group of vectors (if eligible)
    if (!allMatchNodeFill) {
      if (!canSplit || hasStroke) reject('multi-paint vector regions');
      const groups = new Map<string, { fills: readonly Paint[]; regionSources: { regionIndex: number; fills?: readonly Paint[] }[]; winding: WindingRule; loops: ReadonlyArray<ReadonlyArray<number>>[] }>();
      for (let ri = 0; ri < regions.length; ri++) {
        const region = regions[ri];
        const fills = region.fills ?? (typeof node.fills !== 'symbol' ? node.fills : undefined);
        if (!fills || !fills.length) continue;
        if (region.fillStyleId && !region.fills && region.fillStyleId !== node.fillStyleId) reject('region fillStyleId');
        const wRule = region.windingRule ?? 'NONZERO';
        const key = paintSignature(fills) + '|' + wRule;
        const entry = groups.get(key) ?? { fills, regionSources: [], winding: wRule, loops: [] };
        entry.regionSources.push({ regionIndex: ri, ...(region.fills && { fills: region.fills }) });
        entry.loops.push(region.loops);
        groups.set(key, entry);
      }
      if (!groups.size) reject('region paint');
      const parts: VectorPart[] = [];
      for (const { fills, regionSources, winding: wRule, loops } of groups.values()) {
        const edgeAvail = new Set(segments.map((_, i) => i));
        const cmds: Command[] = [];
        for (const regionLoops of loops) {
          const traced = traceRegionLoops(vertices, segments, regionLoops, edgeAvail, path, node.name);
          if (!traced) reject('shared edges in multi-paint vector');
          cmds.push(...traced!);
        }
        const { data, box } = normalizeVectorCommands(cmds, path, node.name);
        parts.push({
          vector: { data, winding: wRule }, box, fills,
          ...(regionSources.length > 0 && { regionSources }),
          hasFill: true, hasStroke: false, closed: true,
        });
      }
      return { kind: 'group', parts, source: 'regions-multi-paint' };
    }

    if (!sameWinding) {
      reject('mixed winding rules across regions');
    }

    // Try tracing all region loops together
    const available = new Set(segments.map((_, i) => i));
    const fillCommands: Command[] = [];
    let sharedEdge = false;
    for (const region of regions) {
      const traced = traceRegionLoops(vertices, segments, region.loops, available, path, node.name);
      if (!traced) {
        sharedEdge = true;
        break;
      }
      fillCommands.push(...traced);
    }

    if (sharedEdge) {
      if (!hasStroke) {
        const fg = readFillGeometryPaths(node, path);
        if (fg) return { kind: 'vector', vector: fg.vector, box: fg.box, closed: true, dropFill, source: 'fillGeometry' };
      }
      reject('shared region edges');
    }

    if (available.size > 0) {
      // Filled region(s) + additional unfilled edges
      if (canSplit && hasStroke) {
        const fillNorm = normalizeVectorCommands(fillCommands, path, node.name);
        const strokeCommands = traceEdgesToCommands(
          vertices, segments, segments.map((_, i) => i), branchAllowed, path, node.name,
        );
        const strokeNorm = normalizeVectorCommands(strokeCommands, path, node.name);
        return {
          kind: 'group',
          source: 'regions-split-fill-stroke',
          parts: [
            { vector: { data: fillNorm.data, winding }, box: fillNorm.box, hasFill: true, hasStroke: false, closed: true },
            { vector: { data: strokeNorm.data, winding: 'NONZERO' }, box: strokeNorm.box, hasFill: false, hasStroke: true, closed: false },
          ],
        };
      }
      reject('a filled region with additional unfilled edges');
    }

    const { data, box } = normalizeVectorCommands(fillCommands, path, node.name);
    return { kind: 'vector', vector: { data, winding }, box, closed: true, dropFill, source: 'regions' };
  }

  // Stroke-only vector (no paint or regions already empty)
  if (adjacency.some(edges => edges.length > 2) && !branchAllowed) reject('branched stroke');
  const commands = traceEdgesToCommands(
    vertices, segments, segments.map((_, i) => i), branchAllowed, path, node.name,
  );
  const { data, box } = normalizeVectorCommands(commands, path, node.name);
  const closed = hasClosedContours(commands);
  return { kind: 'vector', vector: { data, winding: 'NONZERO' }, box, closed, dropFill, source: 'stroke-only' };
}

export function readMixedCornersRect(
  w: number,
  h: number,
  radii: [number, number, number, number],
  node: (SceneNode & { cornerSmoothing?: number; fillGeometry?: VectorPaths }) | undefined,
  path: string,
): { vector: Vector; box: VectorBox } {
  if (node?.cornerSmoothing && node.cornerSmoothing > 0) {
    const fg = readFillGeometryPaths(node, path);
    if (fg) return fg;
    throw new GateError('export.vector', path, 'corner smoothing without fillGeometry', node.name);
  }
  if (!radii.every(r => typeof r === 'number' && Number.isFinite(r) && r >= 0)) {
    throw new GateError('export.unsupported', path, 'invalid corner radii', node?.name);
  }
  let [tl, tr, br, bl] = radii;
  const f = Math.min(
    1,
    tl + tr > 0 ? w / (tl + tr) : 1,
    bl + br > 0 ? w / (bl + br) : 1,
    tl + bl > 0 ? h / (tl + bl) : 1,
    tr + br > 0 ? h / (tr + br) : 1,
  );
  tl *= f; tr *= f; br *= f; bl *= f;

  const commands: Command[] = [['M', tl, 0]];
  commands.push(['L', w - tr, 0]);
  if (tr > 0) commands.push(['C', w - tr + tr * CIRCLE_K, 0, w, tr - tr * CIRCLE_K, w, tr]);
  commands.push(['L', w, h - br]);
  if (br > 0) commands.push(['C', w, h - br + br * CIRCLE_K, w - br + br * CIRCLE_K, h, w - br, h]);
  commands.push(['L', bl, h]);
  if (bl > 0) commands.push(['C', bl - bl * CIRCLE_K, h, 0, h - bl + bl * CIRCLE_K, 0, h - bl]);
  commands.push(['L', 0, tl]);
  if (tl > 0) commands.push(['C', 0, tl - tl * CIRCLE_K, tl - tl * CIRCLE_K, 0, tl, 0]);
  commands.push(['Z']);

  const { data, box } = normalizeVectorCommands(commands, path, node?.name);
  return { vector: { data, winding: 'NONZERO' }, box };
}

export function readTinyEllipse(w: number, h: number, path: string, layerName?: string): { vector: Vector; box: VectorBox } {
  const rx = w / 2, ry = h / 2;
  const kx = rx * CIRCLE_K, ky = ry * CIRCLE_K;
  const commands: Command[] = [
    ['M', rx, 0],
    ['C', rx + kx, 0, w, ry - ky, w, ry],
    ['C', w, ry + ky, rx + kx, h, rx, h],
    ['C', rx - kx, h, 0, ry + ky, 0, ry],
    ['C', 0, ry - ky, rx - kx, 0, rx, 0],
    ['Z'],
  ];
  const { data, box } = normalizeVectorCommands(commands, path, layerName);
  return { vector: { data, winding: 'NONZERO' }, box };
}

export function readArcEllipse(node: EllipseNode, path: string): { vector: Vector; box: VectorBox } {
  const fg = readFillGeometryPaths(node, path);
  if (fg) return fg;
  const { width: w, height: h, arcData: { startingAngle, endingAngle, innerRadius } } = node;
  if (![w, h, startingAngle, endingAngle, innerRadius].every(Number.isFinite) ||
      w < 0.01 || h < 0.01 || innerRadius < 0 || innerRadius >= 1) {
    throw new GateError('export.vector', path, 'invalid ellipse arcData', node.name);
  }
  const cx = w / 2, cy = h / 2;
  const rx = w / 2, ry = h / 2;
  const sweep = endingAngle - startingAngle;
  if (Math.abs(sweep) < 1e-5) {
    throw new GateError('export.vector', path, 'degenerate arc sweep', node.name);
  }
  const full = Math.abs(sweep) >= 2 * Math.PI - 1e-5;
  const commands: Command[] = [];
  if (full && innerRadius > 0) {
    // Donut: outer CW + inner CCW (evenodd or opposite winding)
    const irx = rx * innerRadius, iry = ry * innerRadius;
    const outerSvg = `M ${cx + rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx - rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx + rx} ${cy} Z`;
    const innerSvg = `M ${cx + irx} ${cy} A ${irx} ${iry} 0 1 0 ${cx - irx} ${cy} A ${irx} ${iry} 0 1 0 ${cx + irx} ${cy} Z`;
    commands.push(...(parseVectorPath(outerSvg + ' ' + innerSvg, path) as Command[]));
    const { data, box } = normalizeVectorCommands(commands, path, node.name);
    return { vector: { data, winding: 'EVENODD' }, box };
  }
  const large = Math.abs(sweep) > Math.PI ? 1 : 0;
  const dir = sweep >= 0 ? 1 : 0;
  const x0 = cx + rx * Math.cos(startingAngle), y0 = cy + ry * Math.sin(startingAngle);
  const x1 = cx + rx * Math.cos(endingAngle), y1 = cy + ry * Math.sin(endingAngle);
  let svg = `M ${x0} ${y0} A ${rx} ${ry} 0 ${large} ${dir} ${x1} ${y1}`;
  if (innerRadius > 0) {
    const irx = rx * innerRadius, iry = ry * innerRadius;
    const ix1 = cx + irx * Math.cos(endingAngle), iy1 = cy + iry * Math.sin(endingAngle);
    const ix0 = cx + irx * Math.cos(startingAngle), iy0 = cy + iry * Math.sin(startingAngle);
    svg += ` L ${ix1} ${iy1} A ${irx} ${iry} 0 ${large} ${dir ? 0 : 1} ${ix0} ${iy0} Z`;
  } else {
    svg += ` L ${cx} ${cy} Z`;
  }
  commands.push(...(parseVectorPath(svg, path) as Command[]));
  const { data, box } = normalizeVectorCommands(commands, path, node.name);
  return { vector: { data, winding: 'NONZERO' }, box };
}

export function readBooleanOperation(node: BooleanOperationNode, path: string): { vector: Vector; box: VectorBox } {
  const fg = readFillGeometryPaths(node, path);
  if (fg) return fg;
  throw new GateError('export.vector', path, 'boolean operation without readable fillGeometry', node.name);
}

export function writeEditableVector(node: VectorNode, item: Pick<Shape, 'fill' | 'gradient' | 'image'> & { vector: Vector }) {
  const hasPaint = Boolean(item.fill || item.gradient || item.image);
  node.vectorPaths = [{ windingRule: hasPaint ? item.vector.winding : 'NONE', data: item.vector.data }];
}

function roundedPolygonCommands(points: [number, number][], radius: number): Command[] {
  const n = points.length;
  const commands: Command[] = [];
  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];
    const v1x = prev[0] - curr[0], v1y = prev[1] - curr[1];
    const v2x = next[0] - curr[0], v2y = next[1] - curr[1];
    const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    const u1x = v1x / l1, u1y = v1y / l1;
    const u2x = v2x / l2, u2y = v2y / l2;
    const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const angle = Math.acos(dot);
    if (angle < 1e-4 || Math.abs(Math.PI - angle) < 1e-4) {
      commands.push([commands.length === 0 ? 'M' : 'L', curr[0], curr[1]]);
      continue;
    }
    const maxDist = Math.min(l1, l2) / 2;
    const dist = Math.min(radius / Math.tan(angle / 2), maxDist);
    const p1x = curr[0] + u1x * dist, p1y = curr[1] + u1y * dist;
    const p2x = curr[0] + u2x * dist, p2y = curr[1] + u2y * dist;
    const effR = dist * Math.tan(angle / 2);
    const cHandle = (4 / 3) * effR * Math.tan((Math.PI - angle) / 4);
    const k = Math.min(dist, Math.max(0, cHandle));
    commands.push([commands.length === 0 ? 'M' : 'L', p1x, p1y]);
    commands.push(['C', p1x - u1x * k, p1y - u1y * k, p2x - u2x * k, p2y - u2y * k, p2x, p2y]);
  }
  if (commands.length < 3) return [];
  commands.push(['Z']);
  return commands;
}

/** Polygon and star dimensions are the axes of the generating ellipse. */
export function readParametricVector(node: PolygonNode | StarNode, path: string) {
  const count = node.pointCount;
  const inner = node.type === 'STAR' ? node.innerRadius : 1;
  const cornerRadius = typeof node.cornerRadius === 'number' ? node.cornerRadius : 0;
  if (!Number.isInteger(count) || count < 3 || count > 128 ||
      !Number.isFinite(inner) || inner <= 0 || inner > 1 ||
      typeof node.cornerRadius !== 'number' || cornerRadius < 0) {
    throw new GateError('export.vector', path, 'point count, corner or inner radius', node.name);
  }
  if (cornerRadius > 0 || node.cornerSmoothing) {
    const fg = readFillGeometryPaths(node, path);
    if (fg) return { w: fg.box.w, h: fg.box.h, dx: fg.box.x, dy: fg.box.y, vector: fg.vector };
    if (node.cornerSmoothing) {
      throw new GateError('export.vector', path, 'corner smoothing without fillGeometry', node.name);
    }
  }
  const points: [number, number][] = Array.from({ length: node.type === 'STAR' ? 2 * count : count }, (_, i) => {
    const theta = -Math.PI / 2 + i * Math.PI * (node.type === 'STAR' ? 1 : 2) / count;
    const r = i % 2 ? inner : 1;
    return [Math.cos(theta) * r * node.width / 2, Math.sin(theta) * r * node.height / 2];
  });
  const shifted: [number, number][] = points.map(([x, y]) => [x + node.width / 2, y + node.height / 2]);
  const commands: Command[] = cornerRadius > 0
    ? roundedPolygonCommands(shifted, cornerRadius)
    : [...shifted.map(([x, y], i): Command => [i === 0 ? 'M' : 'L', x, y]), ['Z']];
  const { data, box } = normalizeVectorCommands(commands, path, node.name);
  return { w: box.w, h: box.h, dx: box.x, dy: box.y, vector: { data, winding: 'NONZERO' as const } };
}
