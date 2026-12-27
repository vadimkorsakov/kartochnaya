import { strokeDashPattern } from '../../../src/core/stroke-pattern.mjs';
import { GateError, type Shape, type Solid } from './model.ts';

export type ShapeNode = RectangleNode | EllipseNode | VectorNode | LineNode;

export function readStroke(node: GeometryMixin, outline: Solid, path: string, offsetContainer = false, closedShape = false): NonNullable<Shape['stroke']> {
  const { strokeAlign, strokeWeight, strokeJoin, strokeCap = 'NONE', dashPattern } = node;
  const reject = (part: string): never => { throw new GateError('export.stroke', path, part); };
  if ((!offsetContainer && strokeAlign !== 'CENTER') || typeof strokeWeight !== 'number') return reject('placement or nonuniform width');
  if (strokeJoin !== 'MITER' && strokeJoin !== 'ROUND' && strokeJoin !== 'BEVEL') return reject('join');
  const cap = (closedShape && !dashPattern.length && (typeof strokeCap === 'symbol' || (strokeCap !== 'NONE' && strokeCap !== 'ROUND' && strokeCap !== 'SQUARE')))
    ? 'NONE' : strokeCap;
  if (cap !== 'NONE' && cap !== 'ROUND' && cap !== 'SQUARE') return reject('cap or arrowhead');
  const spec = {
    ...outline, width: strokeWeight,
    ...(strokeJoin !== 'MITER' && { join: strokeJoin }),
    ...(cap !== 'NONE' && { cap }),
  };
  if (!dashPattern.length) return spec;
  if (dashPattern.length !== 2 || !strokeWeight) return reject('dash pattern');
  for (const profile of ['SHAPE', 'VECTOR'] as const) {
    for (const dash of ['DASHED', 'DOTTED'] as const) {
      if (dash === 'DOTTED' && cap !== 'ROUND') continue;
      const expected = strokeDashPattern(dash.toLowerCase(), strokeWeight, profile.toLowerCase());
      if (expected.every((value, i) => Math.abs(dashPattern[i] - value) < 1e-4)) {
        return { ...spec, dash, dashProfile: profile };
      }
    }
  }
  return reject('dash pattern');
}
