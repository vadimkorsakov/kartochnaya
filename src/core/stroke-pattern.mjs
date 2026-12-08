export function strokeDashPattern(style, width, profile) {
  const vector = profile === 'vector';
  if (style === 'dashed') return vector ? [width * 5, width * 2.5] : [width * 4, width * 2];
  if (style === 'dotted') return [vector ? width * .12 : Math.max(1, width * .1), width * 2];
  return [];
}
