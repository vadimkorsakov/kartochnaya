import { applyBaselineShift, applyTextCase, applyTextStyle } from '../../model/rich-text.mjs';
import { resolveRichTextStyle, retainRichTextSizeBase } from '../../render/rich-text-layout.mjs';
import { mobileTextStyle, mobileWholeLayerRunKeys } from '../mobile-text-style.mjs';
import { isLineHeight, sameLineHeight } from '../../model/line-height.mjs';

const limits = { fontSize: [1, 100000], letterSpacing: [-Infinity, Infinity], lineHeight: [.05, Infinity], fillOpacity: [0, 100], strokeOpacity: [0, 100], opacity: [0, 100] };
const toggles = new Set(['bold', 'italic', 'underline', 'strikethrough']);
const alignments = new Set(['left', 'center', 'right', 'justify']);
const verticalAlignments = new Set(['top', 'middle', 'bottom']);

export function applyMobileRichFormatting(element, target, key, value, fonts) {
 const range = target.kind === 'range';
 if (key === 'baselineShift') return applyBaselineShift(element, value, range ? target : null);
 if (key === 'textCase') return applyTextCase(element, value, range ? target : null);
 if (key === 'autoFontSize') return typeof value === 'boolean' && value !== !!element.autoFontSize ? { ...element, autoFontSize: value } : element;
 if (key === 'verticalAlign') return verticalAlignments.has(value) && value !== (element.verticalAlign || 'top') ?
  { ...element, verticalAlign: value } : element;
 if ((key === 'textColor' || key === 'fillOpacity' && range) && element.fillType === 'gradient') return element;
 const current = mobileTextStyle(element, target, key);
 let patch;
 if (key === 'lineHeight' && isLineHeight(value)) {
  patch = { lineHeight: value };
 } else if (Object.hasOwn(limits, key)) {
  const [min, max] = limits[key], number = Number(value);
  if (String(value).trim() === '' || !Number.isFinite(number) || number < min || number > max) return element;
  value = number;
 } else if (toggles.has(key)) {
  value ??= current.value !== true;
  if (typeof value !== 'boolean') return element;
  if (key === 'bold') patch = { fontWeight: value ? '700' : '400', bold: null };
  if (key === 'italic') patch = { fontStyle: value ? 'italic' : 'normal', italic: null };
 } else if (key === 'fontFamily' || key === 'fontVariant') {
  const family = key === 'fontFamily' ? value : mobileTextStyle(element, target, 'fontFamily').value;
  const variants = family && fonts?.variants(family);
  if (!variants?.length || key === 'fontVariant' && !variants.includes(value)) return element;
  if (key === 'fontVariant' || !range) {
   const [fontWeight, fontStyle] = (key === 'fontVariant' ? value : fonts.regular(family)).split(':');
   patch = { fontWeight, fontStyle, bold: null, italic: null };
   if (key === 'fontFamily') patch.fontFamily = family;
  }
 } else if (key === 'textColor' || key === 'stroke') {
  if (!/^#[\da-f]{6}$/i.test(value)) return element;
  value = value.toLowerCase();
 } else if (key !== 'textAlign' || !alignments.has(value)) return element;

 // Solid alpha, stroke paint and quick decorations act across all runs at a caret.
 const wholeLayer = !range && mobileWholeLayerRunKeys.has(key) && !(key === 'fillOpacity' && element.fillType === 'gradient');
 if (sameLineHeight(current.value, value) && !(key === 'fontSize' && element.autoFontSize) &&
     (!wholeLayer || sameLineHeight(resolveRichTextStyle(element)[key], value))) return element;
 patch ??= { [key]: value };
 const base = { ...element };
 if (key === 'fontSize') {
  retainRichTextSizeBase(base);
  base.autoFontSize = false;
  if (range) {
   const size = resolveRichTextStyle(base).fontSize;
   patch.fontSize *= (base.textRunsBaseFontSize || size) / size;
  }
 }
 const options = { preserveOverrides: true };
 if (range && key !== 'textAlign' && key !== 'opacity') return applyTextStyle(base, target.start, target.end, patch, options);

 const result = wholeLayer ? applyTextStyle(base, 0, base.text.length, { [key]: null }, options) : base;
 if (key === 'underline') patch.mobileUnderline = value;
 if (key === 'strikethrough') patch.mobileStrike = value;
 if (key === 'textColor') Object.assign(patch, { fill: value, fillType: 'solid' });
 for (const [field, next] of Object.entries(patch)) {
  if (next === null) delete result[field];
  else result[field] = next;
 }
 return result;
}
