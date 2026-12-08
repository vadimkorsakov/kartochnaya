import { BUILTIN_SHAPE_SECTIONS } from '../../core/builtin-shapes.mjs';
import { projectCatalogueGeometry } from './catalogue-geometry.mjs';

const catalogue = new Map(BUILTIN_SHAPE_SECTIONS.flatMap(section => section.shapes.map(shape => [shape.id, shape])));

export function cataloguePayload(layer) {
  const shape = catalogue.get(layer.vectorId);
  if (!shape || shape.d !== layer.vectorD || Boolean(layer.vectorLine) !== (shape.mode === 'line') ||
      JSON.stringify(layer.vectorParts ?? []) !== JSON.stringify(shape.parts ?? [])) return;
  return {
    catalogue: shape.id, w: layer.w, h: layer.h, corner: layer.corner ?? 0,
    ...(layer.vectorViewBox && { box: layer.vectorViewBox }),
    winding: layer.vectorFillRule === 'nonzero' ? 'nonzero' : 'evenodd', roundable: Boolean(layer.vectorRoundable),
  };
}

export function restoreCatalogue(item, hint) {
  const shape = catalogue.get(hint?.catalogue);
  if (!shape) return;
  const fields = {
    vectorId: shape.id, vectorD: shape.d,
    ...(shape.parts && { vectorParts: structuredClone(shape.parts) }),
    vectorLine: shape.mode === 'line', vectorRoundable: hint.roundable,
    vectorFillRule: hint.winding, vectorViewBox: hint.box ? { ...hint.box } : undefined,
    corner: hint.corner, w: hint.w, h: hint.h,
  };
  let valid = true;
  const projected = projectCatalogueGeometry(fields, '', { error() { valid = false; } });
  if (!valid || !projected) return;
  const kind = projected.type === 'circle' ? 'ellipse' : projected.type;
  const close = (a, b) => Math.abs(a - b) <= .02;
  if (kind !== item.kind || !close(projected.w, item.w) || !close(projected.h, item.h)) return;
  if (item.kind === 'rect' && !close(projected.corner ?? 0, item.corner ?? 0)) return;
  if ((item.gradient || item.image) && ![projected.dx, projected.dy, hint.w - item.w, hint.h - item.h].every(n => close(n, 0))) return;
  const transform = item.transform.map(([a, b, t]) => {
    if (projected.direction) {
      const [u, v] = projected.direction;
      [a, b] = [a * u - b * v, a * v + b * u];
    }
    return [a, b, t - a * projected.dx - b * projected.dy];
  });
  return { fields, transform };
}
