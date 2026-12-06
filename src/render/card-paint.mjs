import { clamp } from '../core/primitives.mjs';
import { readGradientStops, readGradientGeometry } from '../core/gradient-model.mjs';
import { paintHorizontalTextPass, hasHorizontalTextStroke } from './text-stroke.mjs';
import { quadraticRectangle } from '../core/quadratic-rectangle.mjs';

export function pathFor(c, e, begin = true) {
  const { w, h } = e;
  if (begin) c.beginPath();
  switch (e.type) {
    case 'path': {
      const nodes = e.pathNodes || [];
      if (nodes.length) {
        const xy = (n) => ({ x: n.x * w, y: n.y * h });
        const first = xy(nodes[0]);
        c.moveTo(first.x, first.y);
        for (let i = 1; i < nodes.length; i++) {
          const prev = nodes[i - 1], cur = nodes[i];
          c.bezierCurveTo((prev.outX ?? prev.x) * w, (prev.outY ?? prev.y) * h, (cur.inX ?? cur.x) * w, (cur.inY ?? cur.y) * h, cur.x * w, cur.y * h);
        }
        if (e.pathClosed && nodes.length > 2) {
          const last = nodes[nodes.length - 1], cur = nodes[0];
          c.bezierCurveTo((last.outX ?? last.x) * w, (last.outY ?? last.y) * h, (cur.inX ?? cur.x) * w, (cur.inY ?? cur.y) * h, cur.x * w, cur.y * h);
          c.closePath();
        }
      }
      break;
    }
    case 'circle':
      c.ellipse(w / 2, h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, 2 * Math.PI);
      break;
    case 'triangle':
      c.moveTo(w / 2, 0);
      c.lineTo(w, h);
      c.lineTo(0, h);
      c.closePath();
      break;
    case 'star': {
      const cx = w / 2, cy = h / 2;
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 0.4 : 1, px = cx + Math.cos(a) * w * 0.5 * r, py = cy + Math.sin(a) * h * 0.5 * r;
        if (i === 0) c.moveTo(px, py);
        else c.lineTo(px, py);
      }
      c.closePath();
      break;
    }
    case 'hexagon': {
      const pts = [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]];
      pts.forEach(([x, y], i) => i ? c.lineTo(x * w, y * h) : c.moveTo(x * w, y * h));
      c.closePath();
      break;
    }
    case 'diamond':
      c.moveTo(w / 2, 0);
      c.lineTo(w, h / 2);
      c.lineTo(w / 2, h);
      c.lineTo(0, h / 2);
      c.closePath();
      break;
    case 'pentagon':
    case 'octagon': {
      const sides = e.type === 'pentagon' ? 5 : 8;
      for (let i = 0; i < sides; i++) {
        const a = -Math.PI / 2 + i * Math.PI * 2 / sides, x = w / 2 + Math.cos(a) * w / 2, y = h / 2 + Math.sin(a) * h / 2;
        if (i) c.lineTo(x, y);
        else c.moveTo(x, y);
      }
      c.closePath();
      break;
    }
    case 'chevron':
      c.moveTo(0, 0);
      c.lineTo(w * 0.6, 0);
      c.lineTo(w, h / 2);
      c.lineTo(w * 0.6, h);
      c.lineTo(0, h);
      c.lineTo(w * 0.4, h / 2);
      c.closePath();
      break;
    case 'arrow':
      c.moveTo(0, h * 0.26);
      c.lineTo(w * 0.59, h * 0.26);
      c.lineTo(w * 0.59, 0);
      c.lineTo(w, h * 0.5);
      c.lineTo(w * 0.59, h);
      c.lineTo(w * 0.59, h * 0.74);
      c.lineTo(0, h * 0.74);
      c.closePath();
      break;
    case 'cross':
      c.moveTo(w * 0.35, 0);
      c.lineTo(w * 0.65, 0);
      c.lineTo(w * 0.65, h * 0.35);
      c.lineTo(w, h * 0.35);
      c.lineTo(w, h * 0.65);
      c.lineTo(w * 0.65, h * 0.65);
      c.lineTo(w * 0.65, h);
      c.lineTo(w * 0.35, h);
      c.lineTo(w * 0.35, h * 0.65);
      c.lineTo(0, h * 0.65);
      c.lineTo(0, h * 0.35);
      c.lineTo(w * 0.35, h * 0.35);
      c.closePath();
      break;
    case 'trapezoid':
      c.moveTo(w * 0.25, 0);
      c.lineTo(w * 0.75, 0);
      c.lineTo(w, h);
      c.lineTo(0, h);
      c.closePath();
      break;
    case 'heart':
      c.moveTo(w * 0.5, h * 0.95);
      c.bezierCurveTo(w * 0.22, h * 0.76, -w * 0.11, h * 0.38, w * 0.13, h * 0.14);
      c.bezierCurveTo(w * 0.27, -h * 0.05, w * 0.47, h * 0.06, w * 0.5, h * 0.24);
      c.bezierCurveTo(w * 0.61, -h * 0.03, w * 0.87, -h * 0.01, w * 0.96, h * 0.2);
      c.bezierCurveTo(w * 1.12, h * 0.46, w * 0.72, h * 0.82, w * 0.5, h * 0.95);
      c.closePath();
      break;
    case 'speech': {
      const r = Math.min(w, h) * 0.12;
      c.roundRect(0, 0, w, h * 0.78, r);
      c.moveTo(w * 0.23, h * 0.76);
      c.lineTo(w * 0.18, h);
      c.lineTo(w * 0.47, h * 0.76);
      c.closePath();
      break;
    }
    case 'semicircle':
      c.moveTo(0, h);
      c.ellipse(w / 2, h, w / 2, h, 0, Math.PI, 0);
      c.closePath();
      break;
    case 'parallelogram':
      c.moveTo(w * 0.22, 0);
      c.lineTo(w, 0);
      c.lineTo(w * 0.78, h);
      c.lineTo(0, h);
      c.closePath();
      break;
    default: {
      const r = clamp(e.corner || 0, 0, Math.min(w, h) / 2);
      if (e.type === 'rect' && Array.isArray(e.quadraticCorners) && r > 0) {
        const segments = quadraticRectangle(w, h, r, e.quadraticCorners);
        c.moveTo(segments[0].start.x, segments[0].start.y);
        for (const { control, end } of segments) {
          if (control) c.quadraticCurveTo(control.x, control.y, end.x, end.y);
          else c.lineTo(end.x, end.y);
        }
        c.closePath();
      } else if (typeof c.roundRect === 'function') c.roundRect(0, 0, w, h, r);
      else c.rect(0, 0, w, h);
    }
  }
}
export function hexAlpha(hex, alpha) {
  const v = String(hex || '#ffffff').replace('#', '');
  const r = parseInt(v.slice(0, 2), 16) || 0, g = parseInt(v.slice(2, 4), 16) || 0, b = parseInt(v.slice(4, 6), 16) || 0;
  return `rgba(${r},${g},${b},${clamp(Number(alpha ?? 100), 0, 100) / 100})`;
}
export function fillPaint(c, e) {
  if (e.fillType === 'gradient') {
    const g = readGradientGeometry(e), mode = e.gradientMode || 'linear';
    let gradient;
    if (mode === 'radial') {
      const r = Math.max(0.01, Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y));
      gradient = c.createRadialGradient(g.a.x, g.a.y, 0, g.a.x, g.a.y, r);
    } else gradient = c.createLinearGradient(g.a.x, g.a.y, g.b.x, g.b.y);
    for (const stop of readGradientStops(e)) gradient.addColorStop(clamp(stop.pos / 100, 0, 1), hexAlpha(stop.color, stop.alpha));
    return gradient;
  }
  return e.fill || '#eeeeee';
}

export function layoutHorizontalText(engine, element) {
 const sample = engine.displaySample(element);
 return sample.textAlign === 'justify' ? engine.layoutJustified(sample) : engine.layout(sample);
}

export function paintSolidHorizontalText(c, e, layout) {
 c.fillStyle = hexAlpha(e.textColor || e.fill || '#000000', e.fillOpacity ?? 100);
 paintHorizontalTextPass(c, e, layout, 'fill');
 if (hasHorizontalTextStroke(layout)) paintHorizontalTextPass(c, e, layout, 'stroke');
}

export function paintCardBackground(c, d) {
 c.fillStyle = hexAlpha(d.background || '#ffffff', d.backgroundAlpha ?? 100);
 c.fillRect(0, 0, d.width, d.height);
}

export function transformLayer(c, e) {
 c.globalAlpha = clamp((e.opacity ?? 100) / 100, 0, 1);
 c.translate(e.x + e.w / 2, e.y + e.h / 2);
 c.rotate((e.rotation || 0) * Math.PI / 180);
 c.scale(e.flipX ? -1 : 1, e.flipY ? -1 : 1);
 c.translate(-e.w / 2, -e.h / 2);
}

export function paintShape(c, e, imageInside) {
 pathFor(c, e);
 if (e.type !== 'path' || e.pathClosed) {
  if (e.fillType === 'image') {
   c.save();
   c.clip();
   c.globalAlpha *= clamp((e.fillOpacity ?? 100) / 100, 0, 1);
   imageInside(c, e);
   c.restore();
  } else if (e.fillType !== 'none') {
   c.fillStyle = fillPaint(c, e);
   c.globalAlpha *= clamp((e.fillOpacity ?? 100) / 100, 0, 1);
   c.fill();
   c.globalAlpha = clamp((e.opacity ?? 100) / 100, 0, 1);
  }
 }
 if (e.strokeWidth > 0) {
  pathFor(c, e);
  c.lineCap = e.inkTool ? 'round' : 'butt';
  c.lineJoin = e.inkTool || e.strokeJoin === 'round' ? 'round' : 'miter';
  c.lineWidth = e.strokeWidth;
  c.strokeStyle = hexAlpha(e.stroke, e.strokeOpacity ?? 100);
  if (e.strokeStyle === 'dashed') c.setLineDash([e.strokeWidth * 4, e.strokeWidth * 2]);
  else if (e.strokeStyle === 'dotted') {
   c.setLineDash([Math.max(1, e.strokeWidth * .1), e.strokeWidth * 2]);
   c.lineCap = 'round';
  }
  c.stroke();
 }
}
