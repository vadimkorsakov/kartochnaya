import { translucentShadowSource, LAYER_BLUR_RADIUS_LIMIT, SHADOW_RADIUS_LIMIT, SHADOW_SPREAD_LIMIT } from '../../../src/exchange/contract.mjs';
import { colorHex } from './gradient.ts';
import { GateError, type Shape } from './model.ts';

type EffectSpec = NonNullable<Shape['effect']>;
export const supportsEffects = (scene: SceneNode): scene is RectangleNode | EllipseNode | VectorNode | PolygonNode | StarNode | BooleanOperationNode =>
  scene.type === 'RECTANGLE' || scene.type === 'ELLIPSE' || scene.type === 'VECTOR' ||
  scene.type === 'POLYGON' || scene.type === 'STAR' || scene.type === 'BOOLEAN_OPERATION';

export function activeEffects(effects: readonly Effect[]): Effect[] {
  return effects.filter(effect => {
    if (!effect.visible) return false;
    if (effect.type === 'LAYER_BLUR' && effect.radius === 0) return false;
    if ((effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') && effect.color.a === 0) return false;
    return true;
  });
}

export function hasVisibleEffects(node: SceneNode): boolean {
  return 'effects' in node && activeEffects(node.effects).length > 0;
}

export function readEffects(effects: readonly Effect[], item: Shape, path: string, ancestorAxesMatch: boolean): EffectSpec[] {
  const visible = activeEffects(effects);
  if (visible.length > 4 || visible.filter(effect => effect.type === 'LAYER_BLUR').length > 1) {
    throw new GateError('export.effect-stack', path, 'active = ' + visible.length + ' · max 4, max one layer blur');
  }
  return visible.map((effect, index) => readEffect(effect, item, visible.length === 1 ? path : path + '/' + index, ancestorAxesMatch));
}

function readEffect(effect: Effect, item: Shape, path: string, ancestorAxesMatch: boolean): EffectSpec {
  const reject = (reason: string, field: string, detail: string): never => {
    throw new GateError('export.effect-' + reason, field ? path + '/' + field : path, detail);
  };
  if (effect.type !== 'DROP_SHADOW' && effect.type !== 'INNER_SHADOW' && effect.type !== 'LAYER_BLUR')
    return reject('type', 'type', effect.type);
  const radius = effect.radius / 2;
  const limit = effect.type === 'LAYER_BLUR' ? LAYER_BLUR_RADIUS_LIMIT : SHADOW_RADIUS_LIMIT;
  if (!Number.isFinite(radius) || radius < 0 || radius > limit)
    reject('radius', 'radius', effect.radius + ' px · Figma 0–' + limit * 2 + ' px');
  if (effect.type !== 'DROP_SHADOW' && effect.type !== 'INNER_SHADOW') {
    if (effect.blurType === 'PROGRESSIVE') reject('blur', 'blurType', effect.blurType);
    return { kind: 'LAYER_BLUR', radius };
  }
  const spread = effect.spread ?? 0;
  const spreadLimit = effect.type === 'DROP_SHADOW' ? SHADOW_SPREAD_LIMIT : 0;
  if (!Number.isInteger(spread) || spread < 0 || spread > spreadLimit)
    reject('spread', 'spread', spread + ' px · 0–' + spreadLimit + ' px (целые)');
  if (effect.blendMode !== 'NORMAL') reject('blend', 'blendMode', effect.blendMode);
  if (!ancestorAxesMatch) reject('transform', '', 'parent axes ≠ canvas axes');
  if (!item.fill || translucentShadowSource(item) &&
      (effect.type !== 'DROP_SHADOW' || spread !== 0 || !effect.showShadowBehindNode)) {
    reject('silhouette', '', 'solid fill; translucent drop shadow requires zero spread and shadow behind layer');
  }
  const { x, y } = effect.offset;
  if (![x, y].every(Number.isFinite) || Math.max(Math.abs(x), Math.abs(y)) > 500)
    reject('offset', 'offset', 'X=' + x + ', Y=' + y + ' px · ±500 px');
  if (!Number.isFinite(effect.color.a) || effect.color.a < 0 || effect.color.a > 1)
    reject('alpha', 'color/a', effect.color.a + ' · 0–1');
  // Canvas subtracts the source translated against the inner offset.
  // Figma translates it in the opposite direction before subtraction.
  const sign = effect.type === 'INNER_SHADOW' ? -1 : 1;
  return {
    kind: effect.type, radius, offset: [sign * effect.offset.x, sign * effect.offset.y],
    color: colorHex(effect.color), opacity: effect.color.a, ...(spread && { spread }),
  };
}

export function writeEffect(effect: EffectSpec): Effect {
  const radius = effect.radius * 2;
  if (effect.kind === 'LAYER_BLUR') return { type: 'LAYER_BLUR', blurType: 'NORMAL', radius, visible: true };
  const [x, y] = effect.offset;
  const sign = effect.kind === 'INNER_SHADOW' ? -1 : 1;
  const channel = (offset: number) => parseInt(effect.color.slice(offset, offset + 2), 16) / 255;
  return {
    type: effect.kind, radius, visible: true, offset: { x: sign * x, y: sign * y }, spread: effect.spread ?? 0, blendMode: 'NORMAL',
    ...(effect.kind === 'DROP_SHADOW' && { showShadowBehindNode: true }),
    color: { r: channel(1), g: channel(3), b: channel(5), a: effect.opacity },
  };
}
