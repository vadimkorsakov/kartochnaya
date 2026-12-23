import { normalizeRuns } from '../model/rich-text.mjs';
import { resolveRichTextStyle } from '../render/rich-text-layout.mjs';

const FONT_MAGIC_SIGNATURES = new Set([
  0x00010000, // TrueType
  0x4f54544f, // OTTO (OpenType CFF)
  0x74727565, // true (Apple TrueType)
  0x774f4646, // wOFF
  0x774f4632, // wOF2
]);

export function normalizeFontSlotWeight(weight) {
  if (weight === 'bold') return '700';
  if (weight === 'normal' || weight === undefined || weight === null || weight === '') return '400';
  const n = Number(weight);
  return Number.isFinite(n) && n > 0 ? String(Math.round(n)) : '400';
}

export function normalizeFontSlotStyle(style) {
  if (style === 'italic' || style === 'oblique') return style;
  return 'normal';
}

export function fontFaceSlotKey(family, weight, style) {
  const fam = String(family || '').replaceAll('"', '').trim().toLowerCase();
  return `${fam}\u0000${normalizeFontSlotWeight(weight)}\u0000${normalizeFontSlotStyle(style)}`;
}

export function hasValidFontMagic(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 12) return false;
  const view = new DataView(buffer);
  return FONT_MAGIC_SIGNATURES.has(view.getUint32(0));
}

/**
 * Remaps a text element's base and rich-text run `fontFamily` values onto per-slot aliases
 * strictly for `richTextEngine.displaySample` measurement during transient font overrides.
 * Never mutates `element`; returns `null` when no slot on the element collides with an alias.
 */
export function remapElementForAutoFitAliases(element, autoFitSlotAliases) {
  if (!element || !autoFitSlotAliases || autoFitSlotAliases.size === 0) return null;
  const baseStyle = resolveRichTextStyle(element);
  const baseSlot = fontFaceSlotKey(baseStyle.fontFamily, baseStyle.fontWeight, baseStyle.fontStyle);
  const baseAlias = autoFitSlotAliases.get(baseSlot) || null;
  const nextBaseFamily = baseAlias || baseStyle.fontFamily;
  const rawRuns = normalizeRuns(String(element.text ?? ''), element.textRuns);

  let changed = Boolean(baseAlias);
  let nextRuns;
  if (rawRuns.length) {
    nextRuns = rawRuns.map(run => {
      const rs = resolveRichTextStyle(element, run.style);
      const runSlot = fontFaceSlotKey(rs.fontFamily, rs.fontWeight, rs.fontStyle);
      const runAlias = autoFitSlotAliases.get(runSlot) || null;
      const targetFamily = runAlias || rs.fontFamily;
      const needsExplicitFamily =
        Boolean(runAlias) ||
        targetFamily !== nextBaseFamily ||
        (run.style?.fontFamily !== undefined && targetFamily !== run.style.fontFamily);
      if (runAlias || (needsExplicitFamily && run.style?.fontFamily !== targetFamily)) {
        changed = true;
      }
      if (!needsExplicitFamily) {
        return { ...run, style: { ...run.style } };
      }
      return { ...run, style: { ...run.style, fontFamily: targetFamily } };
    });
  }

  if (!changed) return null;
  return {
    ...element,
    fontFamily: nextBaseFamily,
    ...(nextRuns ? { textRuns: nextRuns } : {}),
  };
}
