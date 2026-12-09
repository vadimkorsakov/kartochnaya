import { svgRoundRectD, vectorCornerRadius, vectorPathTransform } from '../../core/vector-geometry.mjs';

import { lineStartFraction, lineLengthFraction } from '../../core/marked-line-geometry.mjs';
import { ExchangeError } from '../data.mjs';
import { parseVectorPath, printVectorPath, vectorBounds, VECTOR_LIMITS } from '../vector-path.mjs';

// Recognize the stored contours, including those from before tight viewBoxes.
// The catalogue can be customized, so an ID is insufficient evidence.
const shapes = new Map([
  ['M 7 7 H 93 V 93 H 7 Z', { type: 'rect', x: 7, y: 7, w: 86, h: 86 }],
  ['M 22 7 H 78 Q 93 7 93 22 V 78 Q 93 93 78 93 H 22 Q 7 93 7 78 V 22 Q 7 7 22 7 Z',
    { type: 'rect', x: 7, y: 7, w: 86, h: 86, radius: 15 }],
  ['M 94.000 50.000 A 44.000 44.000 0 1 1 6.000 50.000 A 44.000 44.000 0 1 1 94.000 50.000 Z',
    { type: 'circle', x: 6, y: 6, w: 88, h: 88 }],
]);

export function projectCatalogueGeometry(layer, path, report, usage = { vectorCommands: 0 }) {
  const { vectorD, vectorParts, vectorLine, vectorViewBox: box } = layer;
  const contour = typeof vectorD === 'string' && vectorD.length <= 256
    ? shapes.get(vectorD.trim().replace(/[\t\n\r ]+/g, ' ')) : undefined;
  if (layer.pathNodes?.length || layer.inkTool) {
    report.error('layer.vector', path);
    return;
  }
  if (box != null && (![box.x, box.y, box.w, box.h].every(Number.isFinite) || box.w <= 0 || box.h <= 0)) {
    report.error('geometry.vector-view-box', path + '/vectorViewBox');
    return;
  }
  if (layer.corner != null && !Number.isFinite(layer.corner)) {
    report.error('geometry.corner', path + '/corner');
    return;
  }
  if (vectorLine || !contour || vectorParts?.length) return projectPath(layer, path, report, usage);
  const rounded = contour.type === 'rect' && layer.vectorRoundable && layer.corner > 0;
  const bounds = rounded && box ? box : contour;
  const radius = rounded ? vectorCornerRadius(box, layer.w, layer.h, layer.corner) : contour.radius ?? 0;
  const fraction = radius / Math.min(bounds.w, bounds.h);
  if (fraction > .5 || (contour.type === 'circle' && layer.vectorRoundable && layer.corner > 0)) {
    report.error('geometry.vector-corners', path + '/corner');
    return;
  }
  const [sx, , , sy, tx, ty] = vectorPathTransform(box, layer.w, layer.h);
  const w = bounds.w * sx, h = bounds.h * sy;
  return {
    type: contour.type, w, h, dx: bounds.x * sx + tx, dy: bounds.y * sy + ty,
    corner: fraction * Math.min(w, h),
    ...(radius > 0 && { quadraticCorners: [Math.min(bounds.w, bounds.h) / bounds.w, Math.min(bounds.w, bounds.h) / bounds.h] }),
  };
}

function projectPath(layer, path, report, usage) {
  const box = layer.vectorViewBox;
  const [sx, , , sy, tx, ty] = vectorPathTransform(box, layer.w, layer.h);
  const d = layer.vectorRoundable && layer.corner > 0
    ? svgRoundRectD(vectorCornerRadius(box, layer.w, layer.h, layer.corner), box) : layer.vectorD;
  const parts = layer.vectorParts?.length ? layer.vectorParts : [{ d }];
  const at = path + '/vectorD';
  if (!Array.isArray(parts) || parts.length > VECTOR_LIMITS.parts) {
    report.error('vector.complexity', at);
    return;
  }
  if (usage.vectorCommands >= VECTOR_LIMITS.totalCommands) {
    report.error('vector.complexity', at);
    return;
  }
  const commands = [];
  let size = 0;
  try {
    for (const part of parts) {
      const matrix = part?.matrix ?? [1, 0, 0, 1, 0, 0];
      if (!Array.isArray(matrix) || matrix.length !== 6 || matrix.some(n => !Number.isFinite(n) || Math.abs(n) > 1e7)) {
        report.error('geometry.vector-matrix', path + '/vectorParts');
        return;
      }
      const [a, b, c, d, x, y] = matrix;
      size += part?.d?.length ?? 0;
      if (size > VECTOR_LIMITS.bytes) {
        report.error('vector.path-size', at);
        return;
      }
      commands.push(...parseVectorPath(part?.d, at, [sx * a, sy * b, sx * c, sy * d, sx * x + tx, sy * y + ty]));
      if (commands.length > VECTOR_LIMITS.commands || usage.vectorCommands + commands.length > VECTOR_LIMITS.totalCommands) {
        report.error('vector.complexity', at);
        return;
      }
    }
  } catch (error) {
    if (!(error instanceof ExchangeError)) throw error;
    report.error(error.diagnostic.code, at);
    return;
  }
  usage.vectorCommands += commands.length;
  const caps = [layer.vectorCapStart || 'none', layer.vectorCapEnd || 'none'];
  const straight = commands.length === 2 && commands[0][0] === 'M' && commands[1][0] === 'L';
  if (layer.vectorLine && !straight && caps.some(cap => cap !== 'none')) {
    report.error('geometry.line-path', at);
    return;
  }
  if (layer.vectorLine && straight) {
    const [start, end] = commands;
    const [dx, dy] = start.slice(1);
    const x = end[1] - dx, y = end[2] - dy, w = Math.hypot(x, y);
    if (w < .01) {
      report.error('geometry.line-path', at);
      return;
    }
    const [capStart,capEnd] = caps;
    let markers;
    if (capStart !== 'none' || capEnd !== 'none') {
      // The editor paints caps at 7% and 93% of its box on the horizontal axis.
      if (![capStart, capEnd].every(cap => ['none', 'arrow', 'bar', 'circle', 'diamond', 'square'].includes(cap)) ||
          Math.abs(dx - lineStartFraction * layer.w) > .01 || Math.abs(dy - .5 * layer.h) > .01 ||
          Math.abs(w - lineLengthFraction * layer.w) > .01 || Math.abs(y) > .01 || x <= 0) {
        report.error('geometry.line-head', path + '/vectorCapStart');
        return;
      }
      markers = { start: capStart, end: capEnd, outline: Boolean(layer.vectorOutlineCaps), height: layer.h };
    }
    return { type: 'line', w, h: 0, dx, dy, direction: [x / w, y / w], markers };
  }
  const { x, y, w, h } = vectorBounds(commands);
  if (w < .01 || h < .01) {
    report.error('vector.bounds', at);
    return;
  }
  return {
    type: 'vector', w, h, dx: x, dy: y,
    vector: { data: printVectorPath(commands, x, y), winding: layer.vectorFillRule === 'nonzero' ? 'NONZERO' : 'EVENODD' },
  };
}
