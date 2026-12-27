import { gradientLength, gradientMatrix, gradientPoints, GRADIENT_MIN_LENGTH, GRADIENT_STOP_LIMIT } from '../../../src/exchange/gradients.mjs';
import { GateError, type Gradient, type Matrix } from './model.ts';

export const colorHex = ({ r, g, b }: RGB) => '#' + [r, g, b].map(n => Math.round(n * 255).toString(16).padStart(2, '0')).join('');

export function isGradientPaint(paint: Paint | undefined): paint is GradientPaint {
  return paint?.type === 'GRADIENT_LINEAR' || paint?.type === 'GRADIENT_RADIAL' ||
    paint?.type === 'GRADIENT_ANGULAR' || paint?.type === 'GRADIENT_DIAMOND';
}

export function gradientInBox(
  gradient: Gradient, w: number, h: number, newW: number, newH: number,
  dx = 0, dy = 0, path = '',
): Gradient {
  const reject = (detail = 'gradient out of box range'): never => {
    throw new GateError('export.gradient-transform', path || '/gradient', detail);
  };
  if (
    !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0 ||
    !Number.isFinite(newW) || !Number.isFinite(newH) || newW <= 0 || newH <= 0 ||
    !Number.isFinite(dx) || !Number.isFinite(dy)
  ) {
    reject();
  }
  const origSx = gradient.start[0] * w - dx;
  const origSy = gradient.start[1] * h - dy;
  const origEx = gradient.end[0] * w - dx;
  const origEy = gradient.end[1] * h - dy;
  const ux = origEx - origSx, uy = origEy - origSy;
  const lenSq = ux * ux + uy * uy;
  if (!Number.isFinite(origSx) || !Number.isFinite(origSy) || !Number.isFinite(origEx) || !Number.isFinite(origEy) ||
      !Number.isFinite(lenSq) || lenSq <= 0) {
    reject();
  }
  let sx = origSx / newW;
  let sy = origSy / newH;
  let ex = origEx / newW;
  let ey = origEy / newH;
  if (gradient.mode === 'LINEAR' && Math.max(Math.abs(sx), Math.abs(sy), Math.abs(ex), Math.abs(ey)) > 1000) {
    // Re-anchor in physical pixel coordinates around the target box center so non-square aspect ratios preserve the scalar field.
    const cx = newW / 2, cy = newH / 2;
    const tCenter = ((cx - origSx) * ux + (cy - origSy) * uy) / lenSq;
    const newSxPx = cx - tCenter * ux;
    const newSyPx = cy - tCenter * uy;
    const newExPx = newSxPx + ux;
    const newEyPx = newSyPx + uy;
    sx = newSxPx / newW;
    sy = newSyPx / newH;
    ex = newExPx / newW;
    ey = newEyPx / newH;
  }
  const len = Math.hypot((ex - sx) * newW, (ey - sy) * newH);
  if (
    !Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(ex) || !Number.isFinite(ey) ||
    Math.max(Math.abs(sx), Math.abs(sy), Math.abs(ex), Math.abs(ey)) > 1000 ||
    len < GRADIENT_MIN_LENGTH || Math.hypot(ex - sx, ey - sy) <= 1e-9
  ) {
    reject();
  }
  if (gradient.mode === 'LINEAR') {
    const nSx = sx * newW, nSy = sy * newH;
    const nUx = (ex - sx) * newW, nUy = (ey - sy) * newH;
    const nLenSq = nUx * nUx + nUy * nUy;
    if (!Number.isFinite(nLenSq) || nLenSq <= 0) reject('gradient precision out of range');
    for (const [px, py] of [[0, 0], [newW, 0], [0, newH], [newW, newH], [newW / 2, newH / 2]]) {
      const tOrig = ((px - origSx) * ux + (py - origSy) * uy) / lenSq;
      const tNew = ((px - nSx) * nUx + (py - nSy) * nUy) / nLenSq;
      if (!Number.isFinite(tOrig) || !Number.isFinite(tNew) ||
          Math.abs(tNew - tOrig) > 1e-4 * Math.max(1, Math.abs(tOrig))) {
        reject('gradient precision out of range');
      }
    }
  } else {
    const nSx = sx * newW, nSy = sy * newH;
    const origR = Math.hypot(ux, uy);
    if (!Number.isFinite(origR) || !Number.isFinite(len) ||
        Math.abs(nSx - origSx) > 1e-4 * Math.max(1, Math.abs(origSx)) ||
        Math.abs(nSy - origSy) > 1e-4 * Math.max(1, Math.abs(origSy)) ||
        Math.abs(len - origR) > 1e-4 * Math.max(1, origR)) {
      reject('gradient precision out of range');
    }
  }
  return { ...gradient, start: [sx, sy], end: [ex, ey] };
}

export function writeGradient(gradient: Gradient, w: number, h: number): GradientPaint {
  const channel = (color: string, offset: number) => parseInt(color.slice(offset, offset + 2), 16) / 255;
  return {
    type: gradient.mode === 'LINEAR' ? 'GRADIENT_LINEAR' : 'GRADIENT_RADIAL',
    opacity: gradient.opacity,
    gradientTransform: gradientMatrix(gradient, w, h) as Matrix,
    gradientStops: gradient.stops.map(({ position, color, opacity }) => ({
      position, color: { r: channel(color, 1), g: channel(color, 3), b: channel(color, 5), a: opacity },
    })),
  };
}

export function readGradient(paint: GradientPaint, w: number, h: number, path: string): Gradient {
  const mode = paint.type === 'GRADIENT_LINEAR' ? 'LINEAR' : paint.type === 'GRADIENT_RADIAL' ? 'RADIAL' : undefined;
  if (!mode) throw new GateError('export.gradient-mode', path, paint.type);
  if (paint.gradientStops.length < 2 || paint.gradientStops.length > GRADIENT_STOP_LIMIT) {
    throw new GateError('export.gradient-stops', path);
  }
  const points = gradientPoints(mode, paint.gradientTransform, w, h) as Pick<Gradient, 'start' | 'end'> | undefined;
  if (!points || gradientLength(points, w, h) < GRADIENT_MIN_LENGTH) {
    throw new GateError('export.gradient-transform', path, mode === 'RADIAL' ? 'requires a circular gradient in layer pixels' : 'degenerate matrix');
  }
  return {
    mode, ...points, opacity: paint.opacity ?? 1,
    stops: paint.gradientStops.map(({ position, color }) => ({ position, color: colorHex(color), opacity: color.a })),
  };
}
