export const GRADIENT_STOP_LIMIT = 64;
export const GRADIENT_MIN_LENGTH = .01;

export function gradientLength({ start, end }, w, h) {
  return Math.hypot((end[0] - start[0]) * w, (end[1] - start[1]) * h);
}

/** Figma's paint matrix maps normalized layer coordinates into gradient coordinates. */
export function gradientMatrix({ mode, start, end }, w, h) {
  const x = start[0] * w, y = start[1] * h;
  const dx = end[0] * w - x, dy = end[1] * h - y;
  const factor = (mode === 'RADIAL' ? .5 : 1) / (dx * dx + dy * dy);
  const a = dx * factor, b = dy * factor;
  const middle = mode === 'RADIAL' ? .5 : 0;
  return [[a * w, b * h, middle - a * x - b * y], [-b * w, a * h, .5 + b * x - a * y]];
}

/** Recover Canvas handles that give the same paint at the current object size. */
export function gradientPoints(mode, matrix, w, h) {
  const [[a, b, tx], [c, d, ty]] = matrix;
  const p = a / w, q = b / h, r = c / w, s = d / h;
  const norm = Math.hypot(p, q), other = Math.hypot(r, s);
  const det = a * d - b * c;
  const middle = mode === 'RADIAL' ? .5 : 0;
  if (![a, b, tx, c, d, ty, det, norm].every(Number.isFinite) || !det || !norm) return;
  if (mode === 'RADIAL' && (Math.abs(norm - other) > 1e-3 * norm ||
      Math.abs(p * r + q * s) > 1e-3 * norm ** 2)) return;
  let start = [(d * (middle - tx) - b * (.5 - ty)) / det, (a * (.5 - ty) - c * (middle - tx)) / det];
  const distance = (1 - middle) / (norm * norm);
  let end = [start[0] + distance * p / w, start[1] + distance * q / h];
  if (mode === 'LINEAR' && [...start, ...end].some(v => !Number.isFinite(v) || Math.abs(v) > 1000)) {
    const tCenter = a * .5 + b * .5 + tx;
    const invNormSq = 1 / (norm * norm);
    const sx = .5 - tCenter * p * invNormSq / w;
    const sy = .5 - tCenter * q * invNormSq / h;
    start = [sx, sy];
    end = [sx + p * invNormSq / w, sy + q * invNormSq / h];
  }
  if ([...start, ...end].every(v => Number.isFinite(v) && Math.abs(v) <= 1000)) return { start, end };
}
