import { EFFECT_RADIUS_LIMIT } from '../../../src/exchange/contract.mjs';
import { colorHex } from './gradient.ts';
import { GateError, type Shape } from './model.ts';

type EffectSpec = NonNullable<Shape['effect']>;
export const supportsEffects = (scene: SceneNode): scene is RectangleNode | EllipseNode | VectorNode =>
  scene.type === 'RECTANGLE' || scene.type === 'ELLIPSE' || scene.type === 'VECTOR';

export function readEffect(effects: readonly Effect[], item: Shape, path: string, ancestorAxesMatch: boolean): EffectSpec | undefined {
  const visible = effects.filter(effect => effect.visible);
  if (!visible.length) return;
  const [effect] = visible;
  if (visible.length !== 1 || (effect.type !== 'DROP_SHADOW' && effect.type !== 'LAYER_BLUR')) {
    throw new GateError('export.effect', path, 'effect stack or type');
  }
  const radius = effect.radius / 2;
  if (!Number.isFinite(radius) || radius < 0 || radius > EFFECT_RADIUS_LIMIT) throw new GateError('export.effect', path, 'blur radius');
  if (effect.type !== 'DROP_SHADOW') {
    if (effect.blurType === 'PROGRESSIVE') throw new GateError('export.effect', path, 'progressive blur');
    return { kind: 'LAYER_BLUR', radius };
  }
  if (!ancestorAxesMatch || effect.blendMode !== 'NORMAL' || effect.spread ||
      item.opacity !== 1 || item.fill?.opacity !== 1 || (item.stroke && item.stroke.opacity !== 1) ||
      Math.max(Math.abs(effect.offset.x), Math.abs(effect.offset.y)) > 500) {
    throw new GateError('export.effect', path, 'shadow spread, paint or coordinates');
  }
  return {
    kind: 'DROP_SHADOW', radius, offset: [effect.offset.x, effect.offset.y],
    color: colorHex(effect.color), opacity: effect.color.a,
  };
}

export function writeEffect(effect: EffectSpec): Effect {
  const radius = effect.radius * 2;
  if (effect.kind === 'LAYER_BLUR') return { type: 'LAYER_BLUR', blurType: 'NORMAL', radius, visible: true };
  const [x, y] = effect.offset;
  const channel = (offset: number) => parseInt(effect.color.slice(offset, offset + 2), 16) / 255;
  return {
    type: 'DROP_SHADOW', radius, visible: true, offset: { x, y }, spread: 0, blendMode: 'NORMAL', showShadowBehindNode: true,
    color: { r: channel(1), g: channel(3), b: channel(5), a: effect.opacity },
  };
}
