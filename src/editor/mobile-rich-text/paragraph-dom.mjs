import { readGradientStops } from '../../core/gradient-model.mjs';
import { hexAlpha } from '../../render/card-paint.mjs';
import { richTextFont, richTextSpans, resolveRichTextStyle } from '../../render/rich-text-layout.mjs';

function setStyle(node, style, scale, gradient, advanced) {
 const fontSize = Math.max(1, style.fontSize * scale);
 Object.assign(node.style, {
  font: richTextFont({ ...style, fontSize, baselineShift: 'normal' }),
  color: gradient ? style.textColor : advanced && style.fillOpacity < 45 ? 'var(--source-ink)' : style.fillOpacity === 100 ? style.textColor : `color-mix(in srgb, ${style.textColor} ${style.fillOpacity}%, transparent)`,
  lineHeight: String(style.lineHeight),
  letterSpacing: style.letterSpacing * scale + 'px',
  textDecorationLine: [style.underline && 'underline', style.strikethrough && 'line-through'].filter(Boolean).join(' '),
 });
 if (!advanced) return;
 if (gradient) {
  node.dataset.gradientInk = '';
  node.style.backgroundImage = gradient;
  node.style.backgroundClip = 'text';
  // Transparent stops are mixed with readable glyph ink.
  node.style.color = 'transparent';
 }
 const stroke = Math.min(style.strokeWidth * scale, fontSize * .07, 2);
 if (stroke > 0 && style.strokeOpacity > 0) {
  node.style.webkitTextStroke = `${stroke}px ${hexAlpha(style.stroke, style.strokeOpacity)}`;
 }
}

// A boundary between two direct blocks is one LF. A sole/trailing BR is a
// native caret placeholder inside its block and represents zero characters.
export function createParagraphDOM(host, initial, advanced = false) {
 const scale = Math.min(1, 17 / resolveRichTextStyle(initial).fontSize);
 const spans = new WeakSet();
 let paragraphs = [], projection;

 function render(value, formatting = false) {
  const stops = advanced && value.fillType === 'gradient' ? readGradientStops(value) : null;
  const gradient = stops && (value.gradientMode === 'radial' ? 'radial-gradient(circle,' : `linear-gradient(${180 - (value.gradientAngle ?? 90)}deg,`) +
   stops.map(stop => `color-mix(in srgb, ${stop.color} ${Math.min(54, stop.alpha * (value.fillOpacity ?? 100) / 100)}%, var(--source-ink)) ${stop.pos}%`).join(',') + ')';
  const base = resolveRichTextStyle(value);
  const styles = richTextSpans(value);
  const next = JSON.stringify([value.text, value.textAlign, base, styles, gradient]);
  if (formatting && next === projection) return false;
  projection = next;
  let start = 0, index = 0;
  paragraphs = value.text.split('\n').map(text => {
   const paragraph = document.createElement('div');
   setStyle(paragraph, base, scale, null, advanced);
   paragraph.style.textAlign = value.textAlign || 'left';
   paragraph.style.textDecorationLine = 'none';
   if (text.length) paragraph.style.lineHeight = '0';
   const end = start + text.length;
   while (text.length && index < styles.length && styles[index].start < end) {
    const run = styles[index];
    const span = document.createElement('span');
    spans.add(span);
    setStyle(span, run.style, scale, gradient, advanced);
    span.textContent = value.text.slice(Math.max(start, run.start), Math.min(end, run.end));
    paragraph.append(span);
    if (run.end > end) break;
    index++;
   }
   if (!text.length) paragraph.append(document.createElement('br'));
   start = end + 1;
   while (index < styles.length && styles[index].end <= start) index++;
   return paragraph;
  });
  const fragment = document.createDocumentFragment();
  for (const paragraph of paragraphs) fragment.append(paragraph);
  host.replaceChildren(fragment);
  return true;
 }

 function read() {
  const nodes = [...host.childNodes];
  if (nodes.length !== paragraphs.length || nodes.some((node, i) => node !== paragraphs[i])) return null;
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
 return { render, read, highlight };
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
