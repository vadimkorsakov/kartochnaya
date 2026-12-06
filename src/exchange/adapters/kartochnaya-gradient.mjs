import { readGradientGeometry, readGradientStops } from '../../core/gradient-model.mjs';
import { GRADIENT_MIN_LENGTH, GRADIENT_STOP_LIMIT } from '../gradients.mjs';

export function projectGradient(layer, geometry, opacity, path, report) {
  const mode = layer.gradientMode ?? 'linear';
  if (!['linear', 'radial'].includes(mode)) {
    report.error('gradient.mode', path + '/gradientMode');
    return;
  }
  if (layer.gradientStops?.length > GRADIENT_STOP_LIMIT) {
    report.error('gradient.stops', path + '/gradientStops');
    return;
  }
  const { a, b } = readGradientGeometry(layer);
  if (Math.hypot(b.x - a.x, b.y - a.y) < GRADIENT_MIN_LENGTH) {
    report.error('gradient.axis', path + '/gradientStart');
    return;
  }
  const { w, h, dx = 0, dy = 0 } = geometry;
  return {
    mode: mode.toUpperCase(), opacity, start: [(a.x - dx) / w, (a.y - dy) / h], end: [(b.x - dx) / w, (b.y - dy) / h],
    stops: readGradientStops(layer).map(({ pos, color, alpha }) => ({ position: pos / 100, color, opacity: alpha / 100 })),
  };
}

export function nativeGradient(gradient) {
  const point = ([x, y]) => ({ x, y });
  return {
    fillType: 'gradient', fillOpacity: gradient.opacity * 100,
    gradientMode: gradient.mode.toLowerCase(), gradientStart: point(gradient.start), gradientEnd: point(gradient.end),
    gradientRadialInitialized: gradient.mode === 'RADIAL',
    gradientStops: gradient.stops.map(({ position, color, opacity }, i) => ({
      id: 'gradient-stop-' + (i + 1), pos: position * 100, color, alpha: opacity * 100,
    })),
  };
}
