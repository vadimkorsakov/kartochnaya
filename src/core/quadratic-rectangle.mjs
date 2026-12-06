// The catalogue corners are quadratic Béziers with their controls at the
// rectangle's vertices. The optional ratios allow unequal source viewBox axes.
export function quadraticRectangle(w, h, corner, [scaleX, scaleY]) {
  const fraction = corner / Math.min(w, h);
  const rx = w * fraction * scaleX, ry = h * fraction * scaleY;
  const points = [
    { x: rx, y: 0 }, { x: w - rx, y: 0 }, { x: w, y: ry }, { x: w, y: h - ry },
    { x: w - rx, y: h }, { x: rx, y: h }, { x: 0, y: h - ry }, { x: 0, y: ry },
  ];
  const controls = [null, { x: w, y: 0 }, null, { x: w, y: h },
    null, { x: 0, y: h }, null, { x: 0, y: 0 }];
  const segments = points.flatMap((start, i) => {
    const end = points[(i + 1) % points.length], control = controls[i];
    return control || start.x !== end.x || start.y !== end.y ? [{ start, end, control }] : [];
  });
  return segments;
}
