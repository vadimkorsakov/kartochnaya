import { vectorCornerRadius, vectorPathTransform } from '../../core/vector-geometry.mjs';

// Recognize the stored contours, including those from before tight viewBoxes.
// The catalogue can be customized, so an ID is insufficient evidence.
const shapes = new Map([
  ['M 7 7 H 93 V 93 H 7 Z', { type: 'rect', x: 7, y: 7, w: 86, h: 86 }],
  ['M 22 7 H 78 Q 93 7 93 22 V 78 Q 93 93 78 93 H 22 Q 7 93 7 78 V 22 Q 7 7 22 7 Z',
    { type: 'rect', x: 7, y: 7, w: 86, h: 86, radius: 15 }],
  ['M 94.000 50.000 A 44.000 44.000 0 1 1 6.000 50.000 A 44.000 44.000 0 1 1 94.000 50.000 Z',
    { type: 'circle', x: 6, y: 6, w: 88, h: 88 }],
]);

export function projectCatalogueGeometry(layer, path, report) {
  const { vectorD, vectorParts, vectorLine, vectorViewBox: box } = layer;
  const contour = typeof vectorD === 'string' && vectorD.length <= 256
    ? shapes.get(vectorD.trim().replace(/[\t\n\r ]+/g, ' ')) : undefined;
  if (!contour || vectorLine || vectorParts?.length || layer.pathNodes?.length || layer.inkTool) {
    report.error('layer.vector', path);
    return;
  }
  if (box != null && (![box.x, box.y, box.w, box.h].every(Number.isFinite) || box.w <= 0 || box.h <= 0)) {
    report.error('geometry.vector-view-box', path + '/vectorViewBox');
    return;
  }
  if (layer.corner != null && !Number.isFinite(layer.corner)) {
    report.error('geometry.corner', path + '/corner');
    return;
  }
  const rounded = contour.type === 'rect' && layer.vectorRoundable && layer.corner > 0;
  const bounds = rounded && box ? box : contour;
  const radius = rounded ? vectorCornerRadius(box, layer.w, layer.h, layer.corner) : contour.radius ?? 0;
  const fraction = radius / Math.min(bounds.w, bounds.h);
  if (fraction > .5 || (contour.type === 'circle' && layer.vectorRoundable && layer.corner > 0)) {
    report.error('geometry.vector-corners', path + '/corner');
    return;
  }
  const [sx, , , sy, tx, ty] = vectorPathTransform(box, layer.w, layer.h);
  const w = bounds.w * sx, h = bounds.h * sy;
  return {
    type: contour.type, w, h, dx: bounds.x * sx + tx, dy: bounds.y * sy + ty,
    corner: fraction * Math.min(w, h),
    ...(radius > 0 && { quadraticCorners: [Math.min(bounds.w, bounds.h) / bounds.w, Math.min(bounds.w, bounds.h) / bounds.h] }),
  };
}
