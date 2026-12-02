import { clamp } from '../../core/primitives.mjs';
import { boundsOf } from '../../core/geometry.mjs';

export function createPreviewCamera({ viewport, artboard, card, zoomIn, zoomOut, mode, signal }) {
 const { width, height } = card;
 let bounds, manual;
 const pointers = new Map();
 const center = { x: width / 2, y: height / 2 };
 const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
 const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
 function geometry() {
  const box = viewport.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const min = Math.min(Math.max(1, box.width - 12) / width, Math.max(1, box.height - 12) / height);
  return { box, min, max: Math.max(2.5, min * 8) };
 }
 function constrain(camera, { box, min, max }) {
  const scale = clamp(camera.scale, min, max);
  const x = Math.min(width / 2, box.width / (2 * scale));
  const y = Math.min(height / 2, box.height / (2 * scale));
  return { scale, x: clamp(camera.x, x, width - x), y: clamp(camera.y, y, height - y) };
 }
 function current(g) {
  if (mode() !== 'combined' || !bounds) return { ...center, scale: g.min };
  const { x, y, w, h } = bounds;
  const auto = {
   x: x + w / 2, y: y + h / 2,
   scale: Math.min((g.box.width - 20) / w, (g.box.height - 20) / h),
  };
  return constrain(manual ?? auto, g);
 }
 function render() {
  const g = geometry();
  if (!g) return;
  const { scale, x, y } = current(g);
  artboard.style.transform = `translate(${g.box.width / 2 - x * scale}px, ${g.box.height / 2 - y * scale}px) scale(${scale})`;
  zoomIn.disabled = scale >= g.max;
  zoomOut.disabled = scale <= g.min;
 }
 function move(g, from, to, factor) {
  const old = current(g), scale = clamp(old.scale * factor, g.min, g.max);
  const middle = { x: g.box.left + g.box.width / 2, y: g.box.top + g.box.height / 2 };
  manual = constrain({
   scale,
   x: old.x + (from.x - middle.x) / old.scale - (to.x - middle.x) / scale,
   y: old.y + (from.y - middle.y) / old.scale - (to.y - middle.y) / scale,
  }, g);
  render();
 }
 for (const [button, factor] of [[zoomIn, 1.25], [zoomOut, 1 / 1.25]]) {
  button.addEventListener('click', () => {
   const g = geometry();
   if (!g || mode() !== 'combined') return;
   const point = { x: g.box.left + g.box.width / 2, y: g.box.top + g.box.height / 2 };
   move(g, point, point, factor);
  }, { signal });
 }
 // As on the main Canvas, track pointer positions and anchor relative zoom to
 // the current two-finger midpoint. Capture belongs only to the preview.
 const position = event => ({ x: event.clientX, y: event.clientY });
 viewport.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  if (mode() !== 'combined' || pointers.size === 2) return;
  pointers.set(event.pointerId, position(event));
  viewport.setPointerCapture(event.pointerId);
 }, { signal });
 viewport.addEventListener('pointermove', event => {
  if (!pointers.has(event.pointerId) || mode() !== 'combined') return;
  const g = geometry();
  if (!g) return;
  const before = [...pointers.values()];
  pointers.set(event.pointerId, position(event));
  const after = [...pointers.values()];
  if (before.length === 2) {
   const spread = distance(...before);
   if (spread > 0) move(g, midpoint(...before), midpoint(...after), distance(...after) / spread);
  } else move(g, before[0], after[0], 1);
 }, { signal });
 for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  viewport.addEventListener(type, event => pointers.delete(event.pointerId), { signal });
 }
 const observer = new ResizeObserver(render);
 observer.observe(viewport);
 signal?.addEventListener('abort', () => observer.disconnect(), { once: true });
 return {
  focus(value) {
   const { x, y, right, bottom } = boundsOf(value);
   bounds = { x, y, w: right - x, h: bottom - y };
   manual = null;
   render();
  },
  update() {
   pointers.clear();
   render();
  },
 };
}
