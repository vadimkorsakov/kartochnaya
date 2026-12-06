import { fail } from './data.mjs';

export const VECTOR_LIMITS = Object.freeze({ bytes: 160_000, commands: 2048, parts: 64, contours: 256, totalCommands: 48_000 });
const identity = [1, 0, 0, 1, 0, 0];
const coordinateLimit = 1_000_000;
const arcTolerance = .002; // Maximum error in each destination coordinate, in px.
const arity = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const equal = (a, b) => a[0] === b[0] && a[1] === b[1];
const reflected = (point, control) => point.map((n, i) => 2 * n - control[i]);
const cubicControl = (endpoint, quadratic) => endpoint.map((n, i) => n + (quadratic[i] - n) * 2 / 3);
const TAU = 2 * Math.PI;

function arcControls(start, end, values, matrix, path) {
  let [rx, ry, angle, large, sweep] = values;
  if (equal(start, end)) return [];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (!rx || !ry) return [['L', ...end]];
  const cosine = Math.cos(angle % 360 * Math.PI / 180);
  const sine = Math.sin(angle % 360 * Math.PI / 180);
  const dx = (start[0] - end[0]) / 2, dy = (start[1] - end[1]) / 2;
  const x = cosine * dx + sine * dy, y = -sine * dx + cosine * dy;
  const scale = Math.max(1, Math.hypot(x / rx, y / ry));
  rx *= scale;
  ry *= scale;
  const ux = x / rx, uy = y / ry, length = Math.hypot(ux, uy);
  if (!Number.isFinite(length) || length === 0 || !Number.isFinite(rx + ry)) fail('vector.arc', path);
  const offset = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 - length ** 2));
  const cx = offset * uy / length, cy = -offset * ux / length;
  const theta = Math.atan2(uy - cy, ux - cx);
  let delta = Math.atan2(-uy - cy, -ux - cx) - theta;
  if (sweep && delta < 0) delta += TAU;
  if (!sweep && delta > 0) delta -= TAU;
  const u = [rx * cosine, rx * sine], v = [-ry * sine, ry * cosine];
  const center = u.map((value, i) => (start[i] + end[i]) / 2 + value * cx + v[i] * cy);
  const amplitude = Math.max(...[[matrix[0], matrix[2]], [matrix[1], matrix[3]]].map(([a, b]) =>
    Math.hypot(a * u[0] + b * u[1], a * v[0] + b * v[1])));
  // Cubic Hermite interpolation with endpoint derivatives. The fourth
  // derivative of a transformed ellipse is bounded by its axis amplitude.
  const step = Math.min(Math.PI / 4, (384 * arcTolerance / amplitude) ** .25);
  const count = Math.max(1, Math.ceil(Math.abs(delta) / step));
  if (!Number.isFinite(count) || count > VECTOR_LIMITS.commands) fail('vector.complexity', path);
  const advance = delta / count;
  const point = t => center.map((value, i) => value + u[i] * Math.cos(t) + v[i] * Math.sin(t));
  const tangent = t => u.map((value, i) => -value * Math.sin(t) + v[i] * Math.cos(t));
  const curves = [];
  let from = start;
  for (let i = 0; i < count; i++) {
    const a = theta + i * advance, b = a + advance;
    const to = i === count - 1 ? end : point(b);
    const first = tangent(a).map((value, axis) => from[axis] + value * advance / 3);
    const second = tangent(b).map((value, axis) => to[axis] - value * advance / 3);
    curves.push(['C', ...first, ...second, ...to]);
    from = to;
  }
  return curves;
}

/** Parse path data only. Coordinates are transformed before entering the exchange model. */
export function parseVectorPath(source, path = '', matrix = identity, canonicalOnly = false) {
  if (typeof source !== 'string' || source.length > VECTOR_LIMITS.bytes) fail('vector.path-size', path);
  const number = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
  const space = /[\t\n\r ]*/y;
  const separator = /[\t\n\r ]*(?:,[\t\n\r ]*)?/y;
  let index = 0, command, previous, current = [0, 0], start = current, control = current;
  let contours = 0, edges = 0, hasEdge = false;
  const commands = [];
  const skip = pattern => { pattern.lastIndex = index; pattern.exec(source); index = pattern.lastIndex; };
  const emit = ([kind, ...values]) => {
    if (commands.length >= VECTOR_LIMITS.commands) fail('vector.complexity', path);
    const out = [kind];
    for (let i = 0; i < values.length; i += 2) {
      const x = values[i], y = values[i + 1];
      out.push(matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]);
    }
    if (out.slice(1).some(value => !Number.isFinite(value) || Math.abs(value) > coordinateLimit)) fail('vector.coordinate', path);
    commands.push(out);
    if (kind === 'C' || kind === 'L') { edges++; hasEdge = true; }
  };
  while (index < source.length) {
    skip(space);
    if (index === source.length) break;
    const char = source[index];
    const explicit = /[A-Za-z]/.test(char);
    if (explicit) { command = char; index++; }
    const kind = command?.toUpperCase();
    if (!Object.hasOwn(arity, kind) || (!contours && kind !== 'M') ||
        (canonicalOnly && (!explicit || !['M', 'L', 'C', 'Z'].includes(command)))) fail('vector.path', path);
    if (previous === 'Z' && kind !== 'M') {
      if (canonicalOnly || kind === 'Z' || ++contours > VECTOR_LIMITS.contours) fail('vector.path', path);
      start = current;
      hasEdge = false;
      emit(['M', ...start]);
    }
    const relative = kind !== command;
    const values = [];
    for (let i = 0; i < arity[kind]; i++) {
      skip(i === 0 && explicit ? space : separator);
      const flag = kind === 'A' && (i === 3 || i === 4);
      number.lastIndex = index;
      const token = flag ? source[index] : number.exec(source)?.[0];
      if (!token || (flag && token !== '0' && token !== '1')) fail('vector.path', path);
      index += token.length;
      const value = Number(token);
      if (!Number.isFinite(value) || Math.abs(value) > coordinateLimit) fail('vector.coordinate', path);
      values.push(value);
    }
    const point = (at = 0) => [values[at] + (relative ? current[0] : 0), values[at + 1] + (relative ? current[1] : 0)];
    let endpoint = current;
    switch (kind) {
      case 'M':
        if (++contours > VECTOR_LIMITS.contours) fail('vector.complexity', path);
        if (contours > 1 && !hasEdge) fail('vector.empty-contour', path);
        hasEdge = false;
        start = endpoint = point();
        emit(['M', ...start]);
        command = relative ? 'l' : 'L';
        break;
      case 'Z':
        if (!hasEdge || previous === 'Z') fail('vector.empty-contour', path);
        emit(['Z']);
        endpoint = start;
        command = undefined;
        break;
      case 'H':
      case 'V':
      case 'L':
        endpoint = kind === 'L' ? point() : current.map((value, i) => (kind === 'H') === (i === 0)
          ? values[0] + (relative ? value : 0) : value);
        emit(['L', ...endpoint]);
        break;
      case 'C':
      case 'S': {
        const first = kind === 'C' ? point() : ['C', 'S'].includes(previous) ? reflected(current, control) : current;
        control = point(kind === 'C' ? 2 : 0);
        endpoint = point(kind === 'C' ? 4 : 2);
        emit(['C', ...first, ...control, ...endpoint]);
        break;
      }
      case 'Q':
      case 'T':
        control = kind === 'Q' ? point() : ['Q', 'T'].includes(previous) ? reflected(current, control) : current;
        endpoint = point(kind === 'Q' ? 2 : 0);
        emit(['C', ...cubicControl(current, control), ...cubicControl(endpoint, control), ...endpoint]);
        break;
      case 'A':
        endpoint = point(5);
        for (const curve of arcControls(current, endpoint, values, matrix, path)) emit(curve);
        break;
    }
    current = endpoint;
    previous = kind;
  }
  if (!edges || !hasEdge) fail('vector.empty-contour', path);
  return commands;
}

export function printVectorPath(commands, x = 0, y = 0) {
  return commands.map(([command, ...values]) => [command, ...values.map((value, index) =>
    Math.round((value - (index % 2 ? y : x)) * 1e8) / 1e8)].join(' ')).join(' ');
}

function extrema(a, b, c, d) {
  const u = d - a + 3 * (b - c), v = 2 * (a - 2 * b + c), w = b - a;
  const discriminant = v * v - 4 * u * w;
  const roots = Math.abs(u) < 1e-12 ? [-w / v] : discriminant < 0 ? [] :
    [(-v - Math.sqrt(discriminant)) / (2 * u), (-v + Math.sqrt(discriminant)) / (2 * u)];
  return roots.filter(t => t > 0 && t < 1).map(t => {
    const s = 1 - t;
    return s ** 3 * a + 3 * s ** 2 * t * b + 3 * s * t ** 2 * c + t ** 3 * d;
  });
}

export function vectorBounds(commands) {
  const low = [Infinity, Infinity], high = [-Infinity, -Infinity];
  let current = [0, 0], start = current;
  for (const [command, ...values] of commands) {
    if (command === 'Z') { current = start; continue; }
    const end = values.slice(-2);
    for (let i = 0; i < 2; i++) {
      const points = command === 'C' ? [end[i], ...extrema(current[i], values[i], values[i + 2], end[i])] : [end[i]];
      low[i] = Math.min(low[i], ...points);
      high[i] = Math.max(high[i], ...points);
    }
    current = end;
    if (command === 'M') start = end;
  }
  return { x: low[0], y: low[1], w: high[0] - low[0], h: high[1] - low[1] };
}
