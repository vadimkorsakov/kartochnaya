import { readGradientStops } from '../../core/gradient-model.mjs';
import { baselineOffset, glyphFontSize } from '../../render/text-baseline-shift.mjs';
import { hexAlpha } from '../../render/card-paint.mjs';
import { richTextFont, richTextSpans, resolveRichTextStyle } from '../../render/rich-text-layout.mjs';
import { projectParagraphLists } from '../../model/paragraph-style.mjs';
import { isEmojiListMarker, listMarkerPercent } from '../../model/list-presets.mjs';
import { cssLineHeight, isExplicitLineHeight, lineHeightDistance } from '../../model/line-height.mjs';

function setStyle(node, style, scale, gradient, advanced) {
 const nominal = Math.max(1, style.fontSize * scale);
 const glyph = { ...style, fontSize: nominal, baselineShift: advanced ? style.baselineShift : 'normal' };
 const fontSize = glyphFontSize(glyph);
 const offset = baselineOffset(glyph);
 Object.assign(node.style, {
  font: richTextFont({ ...style, fontSize, baselineShift: 'normal' }),
  color: gradient ? style.textColor : advanced && style.fillOpacity < 45 ? 'var(--source-ink)' : style.fillOpacity === 100 ? style.textColor : `color-mix(in srgb, ${style.textColor} ${style.fillOpacity}%, transparent)`,
  lineHeight: isExplicitLineHeight(style.lineHeight) ? lineHeightDistance(style.lineHeight, style.fontSize) * scale + 'px' :
   offset && style.lineHeight !== 'auto' ? nominal * style.lineHeight + 'px' : cssLineHeight(style.lineHeight, nominal),
  letterSpacing: style.letterSpacing * scale + 'px',
  textDecorationLine: [style.underline && 'underline', style.strikethrough && 'line-through'].filter(Boolean).join(' '),
 });
 if (!advanced) return;
 if (offset) node.style.verticalAlign = -offset + 'px';
 if (gradient) {
  node.dataset.gradientInk = '';
  node.style.backgroundImage = gradient;
  node.style.backgroundClip = 'text';
  // Transparent stops are mixed with readable glyph ink.
  node.style.color = 'transparent';
  node.style.textDecorationColor = 'var(--source-ink)';
 }
 const stroke = Math.min(style.strokeWidth * scale, fontSize * .07, 2);
 if (stroke > 0 && style.strokeOpacity > 0) {
  node.style.webkitTextStroke = `${stroke}px ${hexAlpha(style.stroke, style.strokeOpacity)}`;
 }
}

function underlineNode(span, spans, style, scale, gradient, advanced) {
 const detail = style.underlineDetails;
 if (!advanced || gradient || !style.underline || !detail) return span;
 let line = span;
 if (style.strikethrough) {
  // CSS paints each decoration with its originating element's paint.
  span.style.textDecorationLine = 'line-through';
  line = document.createElement('span');
  spans.add(line);
  span.append(line);
 }
 Object.assign(line.style, {
  textDecorationLine: 'underline',
  textDecorationStyle: detail.style ?? 'solid',
  textDecorationThickness: typeof detail.thickness === 'number' ? detail.thickness * scale + 'px' : 'auto',
  textUnderlineOffset: typeof detail.offset === 'number' ? detail.offset * scale + 'px' : 'auto',
  textDecorationColor: detail.color === 'inherit' || !detail.color
   ? typeof detail.opacity === 'number' ? hexAlpha(style.textColor, detail.opacity) : 'currentColor'
   : hexAlpha(detail.color, typeof detail.opacity === 'number' ? detail.opacity : style.fillOpacity),
 });
 return line;
}

// The CSS marker is outside the editable line box. Measure after wrapping so
// the first DOM row supplies its baseline and optical letter height.
function createListMarkers(host, canMeasure) {
 const context = document.createElement('canvas').getContext('2d');
 const range = document.createRange(), cache = new Map();
 let items = [], frame = 0, width, measureAll = true;

 function measure(font, sample, spacing = 0) {
  const key = font + '\n' + spacing + '\n' + sample;
  if (!cache.has(key)) {
   if (cache.size >= 2048) cache.clear();
   context.font = font;
   context.letterSpacing = spacing + 'px';
   cache.set(key, context.measureText(sample));
  }
  return cache.get(key);
 }
 function firstRow({ node, font, lineHeight, kind, align }) {
  // Canvas font bounds and DOM inline rectangles share the alphabetic baseline.
  const box = node.getBoundingClientRect();
  const styles = new Map(), shiftedStyles = new Map();
  let baseline, left = Infinity, caps = false;
  for (const span of node.children) {
   const leaf = span.firstChild?.nodeType === Node.ELEMENT_NODE ? span.firstChild.firstChild : span.firstChild;
   if (leaf?.nodeType !== Node.TEXT_NODE || !leaf.length) continue;
   const spanFont = span.style.font;
   const metrics = measure(spanFont, 'H');
   range.selectNodeContents(leaf);
   const rects = range.getClientRects();
   if (!rects.length) continue;
   const offset = -Number.parseFloat(span.style.verticalAlign) || 0;
   const y = rects[0].top + metrics.fontBoundingBoxAscent - offset;
   if (baseline !== undefined && y > baseline + 2) break;
   baseline ??= y;
   left = Math.min(left, rects[0].left);
   if (kind === 'ordered') break;
   let text = leaf.data;
   if (rects.length > 1) {
    // Detect letters before the first wrap, including uppercase letters
    // farther along the same run. A single bidi row can have several rects.
    let start = 1, end = leaf.length;
    while (start < end) {
     const middle = Math.ceil((start + end) / 2);
     range.setEnd(leaf, middle);
     if ([...range.getClientRects()].some(rect => rect.top > rects[0].top + 2)) end = middle - 1;
     else start = middle;
    }
    text = text.slice(0, start);
   }
   if (/\p{L}/u.test(text)) {
    const band = offset ? shiftedStyles : styles;
    band.set(offset + ' ' + spanFont, { font: spanFont, offset });
   }
   caps ||= /[\p{Lu}\p{Lt}]/u.test(text);
   if (text.length < leaf.length) break;
  }
  const inset = Math.min(box.width * .75, Number.parseFloat(node.style.getPropertyValue('--list-indent')));
  if (baseline === undefined) {
   const metrics = measure(font, 'H');
   baseline = box.top + (lineHeight + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
   left = box.left + inset;
  }
  let extent = inset;
  if (align) {
   range.selectNodeContents(node);
   for (const rect of range.getClientRects()) extent = Math.max(extent, rect.right - box.left);
  }
  return { box, baseline: baseline - box.top, left: left - box.left, styles: styles.size ? styles : shiftedStyles, caps, extent };
 }
 function position() {
  frame = 0;
  if (!host.isConnected || !canMeasure()) return;
  const pending = measureAll ? items : items.filter(item => item.dirty);
  measureAll = false;
  // Measure the natural wrapping, then move centered/right-aligned lists as
  // blocks so every continuation and every item in a sequence shares an origin.
  const extents = new Map();
  for (const {node, align} of pending) if (align) node.style.removeProperty('--list-align');
  const positions = pending.map(item => {
   const {box, baseline, left, styles, caps, extent} = firstRow(item);
   const { metrics: ink, kind, font, gap, sequenceStart, node, align } = item;
   const sequence = sequenceStart ?? node;
   if (align) extents.set(sequence, Math.max(extent, extents.get(sequence) ?? 0));
   let shift = 0;
   if (kind === 'bullet') {
    const body = styles.size ? styles.values() : [{font, offset: 0}];
    let top = Infinity, bottom = -Infinity;
    for (const {font, offset} of body) {
     const metrics = measure(font, caps ? 'H' : 'x');
     top = Math.min(top, offset - metrics.actualBoundingBoxAscent);
     bottom = Math.max(bottom, offset + metrics.actualBoundingBoxDescent);
    }
    shift = (top + bottom - ink.actualBoundingBoxDescent + ink.actualBoundingBoxAscent) / 2;
   }
   const y = baseline + shift - item.top;
   const top = Math.max(0, ink.actualBoundingBoxAscent - y);
   const bottom = Math.max(0, y + ink.actualBoundingBoxDescent - (box.height - item.top - item.bottom));
   return {top, bottom, available: box.width, sequence,
    x: Math.max(-ink.actualBoundingBoxLeft, left - gap - Math.max(ink.width, ink.actualBoundingBoxRight)),
    y: y + top - (ink.fontBoundingBoxAscent - ink.fontBoundingBoxDescent) / 2};
  });
  pending.forEach((item, index) => {
   const {top, bottom, x, y, available, sequence} = positions[index];
   const offset = item.align ? Math.floor(Math.max(0, available - extents.get(sequence)) / (item.align === 'center' ? 2 : 1)) : 0;
   if (offset) item.node.style.setProperty('--list-align', offset + 'px');
   Object.assign(item.node.style, {paddingTop: top + 'px', paddingBottom: bottom + 'px'});
   item.top = top;
   item.bottom = bottom;
   item.dirty = false;
   item.node.style.setProperty('--marker-x', x + offset + 'px');
   item.node.style.setProperty('--marker-y', y + 'px');
  });
 }
 function schedule() {
  if (items.length && !frame) frame = requestAnimationFrame(position);
 }
 const observer = new ResizeObserver(([entry]) => {
  if (entry.contentRect.width === width) return;
  width = entry.contentRect.width;
  measureAll = true;
  schedule();
 });
 observer.observe(host);
 function fontsChanged() { cache.clear(); measureAll = true; schedule(); }
 document.fonts.addEventListener('loadingdone', fontsChanged);
 return {
  measure,
  update(next) { items = next; schedule(); },
  dispose() {
   observer.disconnect();
   cancelAnimationFrame(frame);
   document.fonts.removeEventListener('loadingdone', fontsChanged);
  },
 };
}

// A boundary between two direct blocks is one LF. A sole/trailing BR is a
// native caret placeholder inside its block and represents zero characters.
export function createParagraphDOM(host, initial, advanced = false, canMeasure = () => true) {
 const scale = Math.min(1, 17 / resolveRichTextStyle(initial).fontSize);
 const spans = new WeakSet();
 const markers = advanced ? createListMarkers(host, canMeasure) : null;
 let paragraphs = [], projection, appearance;

 function render(value, formatting = false, incremental = false) {
  const stops = advanced && value.fillType === 'gradient' ? readGradientStops(value) : null;
  const gradient = stops && (value.gradientMode === 'radial' ? 'radial-gradient(circle,' : `linear-gradient(${180 - (value.gradientAngle ?? 90)}deg,`) +
   stops.map(stop => `color-mix(in srgb, ${stop.color} ${Math.min(54, stop.alpha * (value.fillOpacity ?? 100) / 100)}%, var(--source-ink)) ${stop.pos}%`).join(',') + ')';
  const base = resolveRichTextStyle(value);
  const styles = richTextSpans(value);
  const next = JSON.stringify([value.text, value.textAlign, base, styles, gradient, markers && value.paragraphRuns]);
  if (formatting && next === projection) return false;
  projection = next;
  const lines = value.text.split('\n');
  const nextAppearance = JSON.stringify([value.textAlign, base, gradient]);
  const align = ['center', 'right'].includes(value.textAlign) ? value.textAlign : null;
  // Centered/right list geometry depends on the widest wrapped sibling in
  // the sequence. Keep measuring those sequences as a group.
  const reuse = advanced && incremental && !align && lines.length === paragraphs.length && appearance === nextAppearance;
  appearance = nextAppearance;
  const listItems = [], columns = new Map();
  if (markers && value.paragraphRuns?.length) {
   const font = richTextFont({...base, baselineShift: 'normal', fontSize: Math.max(1, base.fontSize * scale)});
   const solid = !gradient;
   for (const [index, list] of projectParagraphLists(value.text, value.paragraphRuns).entries()) {
    if (!list.marker) continue;
    const {style, marker, sequenceStart} = list;
    const markerFont = richTextFont({...base, baselineShift: 'normal',
     fontSize: Math.max(1, base.fontSize * scale * listMarkerPercent(style) / 100)});
    const metrics = markers.measure(markerFont, marker, base.letterSpacing * scale);
    const width = Math.max(metrics.width, metrics.actualBoundingBoxRight) + Math.max(0, metrics.actualBoundingBoxLeft);
    if (sequenceStart !== undefined) columns.set(sequenceStart, Math.max(width, columns.get(sequenceStart) ?? 0));
    const color = solid && !isEmojiListMarker(marker) && style.listMarkerColor !== 'inherit' ? style.listMarkerColor :
     solid && base.fillOpacity >= 45 ? base.textColor : 'var(--source-ink)';
    const opacity = (solid && style.listMarkerOpacity !== 'inherit' ? style.listMarkerOpacity : base.fillOpacity) / 100;
    const baseMetrics = base.lineHeight === 'auto' ? markers.measure(font, 'Mg', base.letterSpacing * scale) : null;
    const lineHeight = baseMetrics ? baseMetrics.fontBoundingBoxAscent + baseMetrics.fontBoundingBoxDescent
      : lineHeightDistance(base.lineHeight, base.fontSize) * scale;
    listItems[index] = {font, align, lineHeight, metrics, width,
     kind: style.listKind, sequenceStart, indent: style.listIndent * scale, gap: style.listGap * scale,
     marker, markerFont, color, opacity, margin: (list.spacingBefore ?? 0) * scale, top: 0, bottom: 0, dirty: true};
   }
  }
  let start = 0, index = 0;
  const styleKeys = styles.map(run => JSON.stringify(run.style));
  const previous = paragraphs;
  paragraphs = lines.map((text, line) => {
   const end = start + text.length, runs = [];
   while (text.length && index < styles.length && styles[index].start < end) {
    const run = styles[index];
    runs.push({from: Math.max(0, run.start - start), to: Math.min(text.length, run.end - start), index});
    if (run.end > end) break;
    index++;
   }
   start = end + 1;
   while (index < styles.length && styles[index].end <= start) index++;
   const item = listItems[line];
   const inset = item && item.indent + item.gap + (columns.get(item.sequenceStart) ?? item.width);
   const key = JSON.stringify([text, runs.map(({from, to, index}) => [from, to, styleKeys[index]]),
    item && [item.kind, item.marker, item.markerFont, item.gap, inset, item.color, item.opacity, item.margin]]);
   const old = reuse && previous[line];
   if (old && old.key === key && old.item?.metrics === item?.metrics) return old;

   const node = document.createElement('div');
   setStyle(node, { ...base, baselineShift: 'normal' }, scale, null, advanced);
   node.style.textAlign = item?.align ? 'left' : value.textAlign || 'left';
   node.style.textDecorationLine = 'none';
   if (text.length) node.style.lineHeight = '0';
   else node.append(document.createElement('br'));
   for (const {from, to, index} of runs) {
    const {style} = styles[index];
    const span = document.createElement('span');
    spans.add(span);
    setStyle(span, style, scale, gradient, advanced);
    const ink = underlineNode(span, spans, style, scale, gradient, advanced);
    ink.textContent = text.slice(from, to);
    node.append(span);
   }
   if (item) {
    item.node = node;
    node.dataset.listMarker = item.marker;
    node.style.marginTop = item.margin + 'px';
    node.style.setProperty('--marker-color', item.color);
    node.style.setProperty('--marker-opacity', item.opacity);
    node.style.setProperty('--marker-font', item.markerFont);
    node.style.setProperty('--marker-letter-spacing', base.letterSpacing * scale + 'px');
    node.style.setProperty('--list-indent', inset + 'px');
   }
   if (old) old.node.replaceWith(node);
   return {node, key, item};
  });
  if (!reuse) {
   const fragment = document.createDocumentFragment();
   for (const {node} of paragraphs) fragment.append(node);
   host.replaceChildren(fragment);
  }
  const items = paragraphs.flatMap(({item}) => item ? [item] : []);
  markers?.update(items);
  return true;
 }

 function read() {
  const nodes = [...host.childNodes];
  if (nodes.length !== paragraphs.length || nodes.some((node, i) => node !== paragraphs[i].node)) return null;
  let text = '';
  const offsets = new WeakMap(), blocks = [];
  function scan(node, block, allowBreak = false) {
   const start = text.length;
   if (node.nodeType === Node.TEXT_NODE) {
    if (/[\r\n]/u.test(node.data)) return false;
    text += node.data;
    offsets.set(node, { start, length: node.length });
    if (node.length) block.leaves.push({ node, start, end: text.length });
    return true;
   }
   if (node.nodeName === 'BR' && allowBreak && !node.attributes.length) {
    offsets.set(node, { positions: [start] });
    return true;
   }
   if (node !== block.node && !spans.has(node)) return false;
   const positions = [start];
   for (const child of node.childNodes) {
    // A native insert into an empty block may leave its placeholder after the
    // inserted text. Any internal or repeated BR is an ambiguous mutation.
    if (!scan(child, block, allowBreak && !child.nextSibling)) return false;
    positions.push(text.length);
   }
   offsets.set(node, { positions });
   return true;
  }
  for (const node of nodes) {
   if (blocks.length) text += '\n';
   const block = { node, start: text.length, leaves: [] };
   if (!scan(node, block, true)) return null;
   block.end = text.length;
   blocks.push(block);
  }
  offsets.set(host, { positions: [...blocks.map(block => block.start), text.length] });

  function offset(node, index) {
   const entry = offsets.get(node);
   if (!entry || !Number.isInteger(index) || index < 0) return null;
   if (entry.positions) return entry.positions[index] ?? null;
   return index <= entry.length ? entry.start + index : null;
  }

  function point(index) {
   const block = blocks.find(block => index <= block.end);
   if (!block || index < block.start) return null;
   const leaf = block.leaves.find(leaf => index <= leaf.end);
   return leaf ? [leaf.node, index - leaf.start] : [block.node, 0];
  }

  return { text, offset, point };
 }

 function highlight(selection) {
  if (!globalThis.CSS?.highlights) return;
  const name = 'mobile-rich-text-range';
  if (!selection || selection.anchor === selection.focus) {
   CSS.highlights.delete(name);
   return;
  }
  const map = read();
  const start = map?.point(Math.min(selection.anchor, selection.focus));
  const end = map?.point(Math.max(selection.anchor, selection.focus));
  if (!start || !end) return;
  const range = new Range();
  range.setStart(...start);
  range.setEnd(...end);
  CSS.highlights.set(name, new Highlight(range));
 }
 return { render, read, highlight, dispose: () => markers?.dispose() };
}

export function readSelection(map) {
 const native = document.getSelection();
 const anchor = map?.offset(native.anchorNode, native.anchorOffset);
 const focus = map?.offset(native.focusNode, native.focusOffset);
 return Number.isInteger(anchor) && Number.isInteger(focus) ? { anchor, focus } : null;
}

export function setSelection(map, selection) {
 const anchor = map?.point(selection.anchor), focus = map?.point(selection.focus);
 if (anchor && focus) document.getSelection().setBaseAndExtent(...anchor, ...focus);
}
