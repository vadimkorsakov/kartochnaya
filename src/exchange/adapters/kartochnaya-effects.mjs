import { normalizeHex } from '../../core/colors.mjs';
import { LAYER_BLUR_RADIUS_LIMIT, SHADOW_RADIUS_LIMIT, SHADOW_SPREAD_LIMIT } from '../contract.mjs';

export function projectEffect(effects, node, path, report) {
  const active = effects.filter(effect => effect?.enabled !== false);
  if (!active.length) return;
  const [effect] = active;
  const at = path + '/effects';
  if (active.length !== 1) {
    report.error('effect.stack', at, String(active.length));
    return;
  }
  if (!effect || effect.maskSrc || !['layerBlur', 'dropShadow', 'innerShadow'].includes(effect.type)) {
    report.error('layer.effects', at);
    return;
  }
  const radius = effect.radius ?? (effect.type === 'layerBlur' ? 0 : 8);
  const radiusLimit = effect.type === 'layerBlur' ? LAYER_BLUR_RADIUS_LIMIT : SHADOW_RADIUS_LIMIT;
  if (!Number.isFinite(radius) || radius < 0 || radius > radiusLimit) {
    report.error('effect.radius', at + '/radius', radius + ' px · 0–' + radiusLimit + ' px');
    return;
  }
  if (radius > 0) report.warn('effect.soft-edge', at);
  if (effect.type === 'layerBlur') return { kind: 'LAYER_BLUR', radius };
  const x = effect.x ?? 0, y = effect.y ?? 0, opacity = (effect.opacity ?? 38) / 100;
  const spread = effect.spread ?? 0;
  const spreadLimit = effect.type === 'dropShadow' ? SHADOW_SPREAD_LIMIT : 0;
  const color = normalizeHex(effect.color ?? '#000000');
  if (!Number.isInteger(spread) || spread < 0 || spread > spreadLimit) {
    report.error('effect.spread', at + '/spread', spread + ' px · 0–' + spreadLimit + ' px');
    return;
  }
  if (![x, y, opacity].every(Number.isFinite) || Math.max(Math.abs(x), Math.abs(y)) > 500 ||
      opacity < 0 || opacity > 1 || !color) {
    report.error('effect.values', at, 'X=' + x + ', Y=' + y + ' (±500 px), alpha=' + opacity + ' (0–1)');
    return;
  }
  if (node.opacity !== 1 || node.fill?.opacity !== 1 || node.image || node.gradient ||
      (node.stroke && node.stroke.opacity !== 1)) {
    report.error('effect.shadow', at);
    return;
  }
  if (spread) report.warn('effect.spread-edge', at + '/spread');
  return { kind: effect.type === 'innerShadow' ? 'INNER_SHADOW' : 'DROP_SHADOW', radius, offset: [x, y], opacity, color,
    ...(spread && { spread }) };
}

export function nativeEffect(effect) {
  const value = { id: 'exchange-effect', enabled: true, radius: effect.radius };
  if (effect.kind === 'LAYER_BLUR') return { ...value, type: 'layerBlur' };
  const [x, y] = effect.offset;
  return { ...value, type: effect.kind === 'INNER_SHADOW' ? 'innerShadow' : 'dropShadow', x, y,
    spread: effect.spread ?? 0, color: effect.color, opacity: effect.opacity * 100 };
}
