export const lineStartFraction = .07;
export const lineLengthFraction = .86;

export function lineMarkerGeometry(shaftLength, height, stroke, start, end) {
  const r = Math.max(stroke * 1.45, Math.min(shaftLength / lineLengthFraction, height) * .12);
  return [start, end].flatMap((kind, index) => {
    if (!kind || kind === 'none') return [];
    const x = index ? shaftLength : 0;
    const side = index ? 'end' : 'start';
    if (kind === 'arrow') {
      const w = r * 1.35, h = r * 1.7;
      const back = index ? 0 : w, tip = w - back;
      return [{ kind, side, x: x + (index ? .15 : -1.5) * r, y: -h / 2, w, h,
        d: 'M ' + back + ' 0 L ' + tip + ' ' + h/2 + ' L ' + back + ' ' + h + ' Z' }];
    }
    if (kind === 'diamond') {
      return [{ kind, side, x:x-r, y:-r, w:2*r, h:2*r,
        d: 'M 0 ' + r + ' L ' + r + ' 0 L ' + 2*r + ' ' + r + ' L ' + r + ' ' + 2*r + ' Z' }];
    }
    const w = kind === 'bar' ? stroke * .7 : r * (kind === 'circle' ? 1.6 : 1.4);
    const h = kind === 'bar' ? r * 2 : w;
    return [{ kind, side, x:x-w/2, y:-h/2, w, h }];
  });
}

export const lineMarkerOutlineWidth = stroke => Math.max(1, stroke * .36);
