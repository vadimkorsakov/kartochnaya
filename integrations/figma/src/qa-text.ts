import { textParagraphs } from '../../../src/model/text-paragraphs.mjs';
import { listIndex } from './lists.ts';
import { fontKey, GateError } from './model.ts';

export async function inspectText(api: PluginAPI) {
  const [text] = api.currentPage.selection;
  if (api.currentPage.selection.length !== 1 || text.type !== 'TEXT') throw new GateError('dev.text-selection');
  const segments = text.getStyledTextSegments(['fontName', 'fontSize', 'lineHeight', 'listOptions', 'listSpacing']);
  const paragraphs = textParagraphs(text.characters);
  const scalar = listIndex(text.characters, 'scalar');
  const fonts = new Set(segments.slice(0, 20).map(run => fontKey(run.fontName)));
  if (typeof text.fontName !== 'symbol') fonts.add(fontKey(text.fontName));
  const lineBreaks = [];
  for (const match of text.characters.matchAll(/\r\n|[\r\n\u2028\u2029]/gu)) {
    lineBreaks.push({ offset:match.index, units:Array.from(match[0], unit => unit.charCodeAt(0)) });
    if (lineBreaks.length === 40) break;
  }
  const footprint = {
    utf16Units: text.characters.length,
    lineBreaks,
    width: text.width,
    height: text.height,
    transform: text.relativeTransform,
    bounds: text.absoluteRenderBounds,
    boxAlignment: text.textAlignVertical,
    widthAlignment: text.textAlignHorizontal,
    autoResize: text.textAutoResize,
    parentClips: text.parent?.type === 'FRAME' ? text.parent.clipsContent : undefined,
    uniformFont: typeof text.fontName !== 'symbol' ? text.fontName : null,
    rangeCount: segments.length,
    ranges: segments.slice(0, 20).map(({ start, end, fontName, fontSize, lineHeight, listOptions, listSpacing }) =>
      ({ start, end, fontName, fontSize, lineHeight, listOptions, listSpacing })),
    paragraphCount: paragraphs.length,
    paragraphs: paragraphs.slice(0, 24).map(({ start, end, nextStart }) => {
      const rangeEnd = end === start ? nextStart : end;
      const inspect = (a: number, b: number) => {
        if (a === b) return null;
        const options = text.getRangeListOptions(a, b);
        return typeof options === 'symbol' ? 'MIXED' : options.type;
      };
      return { start, end, nextStart, type: inspect(start, rangeEnd), separatorType: inspect(end, nextStart),
        scalarType: inspect(scalar(start), scalar(rangeEnd)), scalarSeparatorType: inspect(scalar(end), scalar(nextStart)) };
    }),
  };
  const named = (await api.listAvailableFontsAsync()).filter(({ fontName }) => fonts.has(fontKey(fontName)))
    .slice(0, 20).map(({ fontName }) => fontName);
  return JSON.stringify({ ...footprint, named }, null, 2);
}
