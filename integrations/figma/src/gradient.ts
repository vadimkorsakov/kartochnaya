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
  let sx = (gradient.start[0] * w - dx) / newW;
  let sy = (gradient.start[1] * h - dy) / newH;
  let ex = (gradient.end[0] * w - dx) / newW;
  let ey = (gradient.end[1] * h - dy) / newH;
  if (gradient.mode === 'LINEAR') {
    const ux = ex - sx, uy = ey - sy;
    const lenSq = ux * ux + uy * uy;
    if (lenSq > 0 && Math.max(Math.abs(sx), Math.abs(sy), Math.abs(ex), Math.abs(ey)) > 1000) {
      const mx = (sx + ex) / 2, my = (sy + ey) / 2;
      const px = -uy, py = ux;
      const t = ((0.5 - mx) * px + (0.5 - my) * py) / lenSq;
      sx += t * px; sy += t * py; ex += t * px; ey += t * py;
    }
  }
  const len = Math.hypot((ex - sx) * newW, (ey - sy) * newH);
  if (
    !Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(ex) || !Number.isFinite(ey) ||
    Math.max(Math.abs(sx), Math.abs(sy), Math.abs(ex), Math.abs(ey)) > 1000 ||
    Math.hypot(ex - sx, ey - sy) < GRADIENT_MIN_LENGTH || len < GRADIENT_MIN_LENGTH
  ) {
    throw new GateError('export.gradient-transform', path || '/gradient', 'gradient out of box range');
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
