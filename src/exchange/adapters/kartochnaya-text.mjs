import { normalizeParagraphRuns, textParagraphs } from '../../model/paragraph-style.mjs';
import { underlineDefaults } from '../../model/rich-text.mjs';
import { resolveTextCase, textGraphemes } from '../../model/text-case.mjs';
import { normalizeTypography } from '../../model/text-typography.mjs';
import { resolveRichTextStyle, richTextSpans, supportsHorizontalTextLayout } from '../../render/rich-text-layout.mjs';
import { EXCHANGE_LIMITS } from '../data.mjs';
import { robotoFaceName } from '../font-fallback.mjs';
import { systemFamilyName } from '../../render/system-fonts.mjs';

const coreFaces = Object.freeze({
  '400:normal': 'Regular', '400:italic': 'Italic',
  '700:normal': 'Bold', '700:italic': 'Bold Italic',
});
const builtinFaces = new Map([
  ...['Arial', 'Georgia', 'Verdana', 'Trebuchet MS', 'Times New Roman', 'Courier New'].map(family => [family, coreFaces]),
  ['Tahoma', { '400:normal': 'Regular', '700:normal': 'Bold' }],
  ['Impact', { '400:normal': 'Regular' }],
]);

function getFace(style, fonts, path, report) {
  const { fontFamily: family, fontWeight, fontStyle } = style;
  const weight = fontWeight === 'normal' ? '400' : fontWeight === 'bold' ? '700' : fontWeight;
  const key = weight + ':' + fontStyle;
  const custom = fonts.custom.has(family.toLowerCase());
  const builtin = family === 'Roboto' ? robotoFaceName(weight, fontStyle) : builtinFaces.get(family)?.[key];
  const face = fonts.resolve?.({ family, weight, style: fontStyle, custom }) ??
    (!custom && !fonts.strict ? builtin : undefined);
  const nativeFamily = systemFamilyName(family);
  if (typeof face !== 'string' || !face.trim() || face.length > 200 || nativeFamily.length > 200) {
    report.error('text.face-unresolved', path, (nativeFamily + ' / ' + key).slice(0, 200));
    return { family: nativeFamily, style: '' };
  }
  return { family: nativeFamily, style: face };
}

function caseStyle(mode, source, path, report) {
  if (mode === 'original') return 'ORIGINAL';
  // This subset has locale-independent, length-preserving upper/lower mappings.
  if ((mode === 'upper' || mode === 'lower') &&
      !/[^\x00-\x7f\u0400-\u045f]/u.test(source.replace(/[^\p{Cased}]/gu, ''))) {
    return mode === 'upper' ? 'UPPER' : 'LOWER';
  }
  report.warn('text.case-recovery', path, mode);
  return 'ORIGINAL';
}

export function projectTextLayer(layer, path, report, fonts, textUsage, makeFill, recovery) {
  const value = layer.text ?? '';
  const rawRuns = layer.textRuns;
  if (typeof value !== 'string' || value.length > EXCHANGE_LIMITS.textUnitsPerLayer ||
      (textUsage.units += value.length) > EXCHANGE_LIMITS.textUnits ||
      (rawRuns != null && (!Array.isArray(rawRuns) || rawRuns.length > EXCHANGE_LIMITS.runsPerLayer)) ||
      (Array.isArray(rawRuns) && (textUsage.sourceRuns += rawRuns.length) > EXCHANGE_LIMITS.runs)) {
    report.error('text.source-budget', path);
    return;
  }
  if (!supportsHorizontalTextLayout(layer) || layer.textPathId) report.error('text.mode', path + '/textMode');
  if (layer.autoFontSize) report.error('text.auto-fit', path + '/autoFontSize');
  const typography = normalizeTypography(layer.typography);
  if (typography?.enabled) {
    recovery.typography = typography;
    report.warn('text.typography-recovery', path + '/typography');
  }
  if (layer.fontVariationSettings || layer.fontAxes) report.error('text.variable-font', path + '/fontFamily');
  const paragraphs = projectLists(layer, value, path, report, recovery);
  const spans = richTextSpans(layer);
  const solid = (layer.fillType ?? 'solid') === 'solid';
  const baseCase = resolveTextCase(layer.textCase);
  const styleOf = (style, mode, text, at) => {
    if (style.strokeWidth > 0) report.error('text.stroke', at);
    if (layer.fillType === 'gradient' && (style.underline || style.strikethrough)) report.error('text.gradient-decoration', at);

    let underline;
    if (solid && style.underline) {
      const details = { ...underlineDefaults, ...style.underlineDetails };
      if (style.strikethrough) {
        report.error('text.decoration', at);
      }
      const pattern = details.style === 'solid' ? undefined : details.style.toUpperCase();
      const color = details.color !== 'inherit' || details.opacity !== 'inherit' ? makeFill({
        textColor: details.color === 'inherit' ? style.textColor : details.color,
        fillOpacity: details.opacity === 'inherit' ? style.fillOpacity : details.opacity,
      }, at + '/underlineDetails') : undefined;
      const metrics = {
        ...(typeof details.thickness === 'number' && { thickness: details.thickness }),
        ...(typeof details.offset === 'number' && { offset: details.offset }),
      };
      if (pattern || color || Object.keys(metrics).length) underline = { ...(pattern && { pattern }), ...(color && { color }), ...metrics };
    }
    const fill = solid ? makeFill(style, at) : undefined;
    return {
      font: getFace(style, fonts, at, report),
      size: style.fontSize, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
      ...(fill && { fill }),
      decoration: solid && style.underline ? 'UNDERLINE' : solid && style.strikethrough ? 'STRIKETHROUGH' : 'NONE',
      textCase: caseStyle(mode, text, at, report),
      ...(underline && { underline }),
    };
  };

  const base = styleOf(resolveRichTextStyle(layer), baseCase, '', path);
  const baseSignature = JSON.stringify(base);
  const graphemes = textGraphemes.segment(value);
  let widened = false;
  function paintedBoundary(offset) {
    if (offset === 0 || offset === value.length) return offset;
    const owner = graphemes.containing(offset);
    if (owner.index === offset) return offset;
    widened = true;
    return owner.index + owner.segment.length;
  }
  const runs = [], baseline = [], textCase = [];
  let previousSignature;
  for (const span of spans) {
    // The painter gives the entire grapheme to the style at its first unit.
    const start = paintedBoundary(span.start), end = paintedBoundary(span.end);
    if (start === end) continue;
    const at = path + '/textRuns';
    const style = styleOf(span.style, span.textCase, value.slice(start, end), at);
    if (span.style.baselineShift !== 'normal') baseline.push([start, end, span.style.baselineShift]);
    if (span.textCase !== 'original' && style.textCase === 'ORIGINAL') textCase.push([start, end, span.textCase]);
    const signature = JSON.stringify(style);
    if (signature === baseSignature) continue;
    const previous = runs.at(-1);
    if (previous?.end === start && previousSignature === signature) previous.end = end;
    else {
      runs.push({ start, end, ...style });
      previousSignature = signature;
    }
  }
  if (baseline.length) {
    recovery.baseline = baseline;
    report.warn('text.baseline-recovery', path + '/textRuns');
  }
  if (textCase.length) recovery.textCase = textCase;
  if (widened) report.warn('text.grapheme-ownership', path + '/textRuns');
  const combinedRuns = runs.length + paragraphs.length;
  if (combinedRuns > EXCHANGE_LIMITS.runsPerLayer || (textUsage.runs += combinedRuns) > EXCHANGE_LIMITS.runs) {
    report.error('text.run-budget', path + '/textRuns');
  }
  const align = ({ __proto__: null, center: 'CENTER', right: 'RIGHT', justify: 'JUSTIFIED' })[layer.textAlign] ?? 'LEFT';
  const vertical = ({ __proto__: null, middle: 'CENTER', bottom: 'BOTTOM' })[layer.verticalAlign] ?? 'TOP';
  return { value, base, runs, align, vertical, ...(layer.exchangeTextClip === true && { clip: true }),
    ...(paragraphs.length && { paragraphs }) };
}

function projectLists(layer, value, path, report, recovery) {
  const at = path + '/paragraphRuns';
  if (Array.isArray(layer.paragraphRuns) && layer.paragraphRuns.length > EXCHANGE_LIMITS.runsPerLayer) {
    report.error('text.paragraph-budget', at);
    return [];
  }
  const normalized = normalizeParagraphRuns(value, layer.paragraphRuns);
  const styles = new Map(normalized.map(({ start, style }) => [start, style]));
  const lists = [];
  let extended = false, previousList;
  for (const { start, end } of textParagraphs(value)) {
    const style = styles.get(start);
    const kind = style?.listKind;
    if (kind) {
      const startAtOne = style.listStart === undefined || style.listStart === 1 && previousList !== 'ordered';
      const supported = start < end && startAtOne && Object.keys(style).every(key =>
        key === 'listKind' || key === 'listStart' ||
        key === 'listMarkerScale' && ['auto', 100].includes(style.listMarkerScale));
      extended ||= !supported;
      if (start < end) lists.push({ start, end, list: kind === 'bullet' ? 'UNORDERED' : 'ORDERED' });
    } else extended ||= Boolean(style && Object.keys(style).length);
    previousList = kind;
  }
  if (extended) {
    recovery.paragraphs = normalized;
    report.warn('text.paragraph-recovery', at);
  }
  return lists;
}
