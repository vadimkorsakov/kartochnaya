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
  if (mode === 'RADIAL' && (Math.abs(norm - other) > 2e-6 * norm ||
      Math.abs(p * r + q * s) > 2e-6 * norm ** 2)) return;
  const start = [(d * (middle - tx) - b * (.5 - ty)) / det, (a * (.5 - ty) - c * (middle - tx)) / det];
  const distance = (1 - middle) / (norm * norm);
  const end = [start[0] + distance * p / w, start[1] + distance * q / h];
  if ([...start, ...end].every(Number.isFinite)) return { start, end };
}
