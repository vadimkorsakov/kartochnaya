import { hexRgb, normalizeHex } from '../../core/colors.mjs';
import { richTextSpans, resolveRichTextStyle } from '../../render/rich-text-layout.mjs';

export const sourceBackgrounds = { light: '#faf7f0', dark: '#201d26' };

function luminance(hex) {
 const [r, g, b] = hexRgb(hex).map(channel => {
  const s = channel / 255;
  return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
 });
 return .2126 * r + .7152 * g + .0722 * b;
}
const backgrounds = Object.entries(sourceBackgrounds).map(([name, color]) => [name, luminance(color)]);

export function chooseSourceBackground(layer, previous) {
 const base = normalizeHex(resolveRichTextStyle(layer).textColor) ?? '#000000';
 const weights = new Map();
 for (const { text, style } of richTextSpans(layer)) {
  const count = text.replace(/\s/gu, '').length;
  if (!count) continue;
  const color = normalizeHex(style.textColor) ?? base;
  weights.set(color, (weights.get(color) ?? 0) + count);
 }
 if (!weights.size) weights.set(base, 1);
 const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
 const scores = Object.fromEntries(backgrounds.map(([name, background]) => {
  let score = 0;
  for (const [color, weight] of weights) {
   const ink = luminance(color);
   const ratio = (Math.max(ink, background) + .05) / (Math.min(ink, background) + .05);
   // Prefer coverage at 4.5:1. Partial contrast distinguishes cases where
   // neither background can meet the target across the visible fragments.
   score += weight * ((ratio >= 4.5 ? 1 : 0) + Math.min(ratio / 4.5, 1) * .25);
  }
  return [name, score / total];
 }));
 if (previous && Math.abs(scores.light - scores.dark) < .08) return previous;
 return scores.dark > scores.light ? 'dark' : 'light';
}
