import { textParagraphs } from '../../../src/model/text-paragraphs.mjs';
import { GateError, type Text } from './model.ts';

type Indexing = 'utf16' | 'scalar';
const hostIndexing = new WeakMap<PluginAPI, Indexing>();
const hasSupplementary = (value: string) => /[\u{10000}-\u{10ffff}]/u.test(value);

export function listIndex(value: string, mode: Indexing) {
  if (mode === 'utf16') return (offset: number) => offset;
  const offsets = new Uint32Array(value.length + 1);
  let offset = 0, scalar = 0;
  for (const point of value) {
    offset += point.length;
    offsets[offset] = ++scalar;
  }
  return (offset: number) => offsets[offset];
}

export function assignListText(api: PluginAPI, node: TextNode, text: Text) {
  if (!text.paragraphs || !hasSupplementary(text.value) || hostIndexing.has(api)) {
    node.characters = text.value;
    return;
  }
  // Figma's list APIs can count scalar values while its styled segments and
  // character format setters use UTF-16. Calibrate on this newly owned node.
  node.characters = '😀😀😀😀\nA\nB tail\nC tail';
  node.setRangeListOptions(9, 10, { type: 'ORDERED' });
  const firstBoundary = node.getStyledTextSegments(['listOptions'])[0]?.end;
  if (firstBoundary !== 9 && firstBoundary !== 11) throw new GateError('projection.list-indexing');
  const mode = firstBoundary === 9 ? 'utf16' : 'scalar';
  node.characters = text.value;
  node.setRangeListOptions(0, listIndex(text.value, mode)(text.value.length), { type: 'NONE' });
  hostIndexing.set(api, mode);
}

export function writeLists(api: PluginAPI, node: TextNode, text: Text) {
  if (!text.paragraphs) return;
  const index = listIndex(text.value, hostIndexing.get(api) ?? 'utf16');
  const types = new Map(text.paragraphs.map(({ start, list }) => [start, list]));
  const ranges = textParagraphs(text.value).flatMap(({ start, end, nextStart }) => {
    const rangeEnd = end === start ? nextStart : end;
    return start < rangeEnd ? [{ start, end: rangeEnd, type: types.get(start) ?? ('NONE' as const) }] : [];
  });
  node.hangingList = false;
  for (const { start, end, type } of ranges) {
    if (type !== 'NONE') {
      node.setRangeListOptions(index(start), index(end), { type });
      node.setRangeListSpacing(index(start), index(end), 0);
    }
  }
  for (const { start, end, type } of ranges) {
    const a = index(start), b = index(end);
    if (type === 'NONE' && listType(node, a, b) !== 'NONE') node.setRangeListOptions(a, b, { type });
  }
  for (const { start, end, type } of ranges) {
    const actual = listType(node, index(start), index(end));
    if (actual !== type) throw new GateError('projection.list', '', start + '–' + end + ': ' + type + ' → ' + actual);
  }
}

function listType(node: TextNode, start: number, end: number): TextListOptions['type'] | 'MIXED' | 'UNKNOWN' {
  const applied = node.getRangeListOptions(start, end);
  return typeof applied === 'symbol' ? 'MIXED' : applied?.type ?? 'UNKNOWN';
}

type Listing = { paragraphs: NonNullable<Text['paragraphs']>; boundaries: number[]; issue?: GateError };

function readWithIndex(node: TextNode, mode: Indexing, path: string): Listing {
  const value = node.characters;
  const index = listIndex(value, mode);
  const paragraphs: Listing['paragraphs'] = [];
  const boundaries: number[] = [];
  let previous: TextListOptions['type'] = 'NONE';
  if (!value.length) return { paragraphs, boundaries };
  const endIndex = index(value.length);
  const hasList = listType(node, 0, endIndex) !== 'NONE';
  if (!hasList && node.getRangeIndentation(0, endIndex) === 0) return { paragraphs, boundaries };
  if (hasList && value.includes('\r')) throw new GateError('export.unsupported', path, 'list line endings');
  let issue: GateError | undefined;
  for (const { start, end, nextStart } of textParagraphs(value)) {
    if (start === nextStart) continue;
    const a = index(start), b = index(start === end ? nextStart : end);
    const list = listType(node, a, b);
    if (list === 'MIXED' || list === 'UNKNOWN') throw new GateError('export.list-ranges', path, String(start));
    // Both native paragraph getters can use scalar indices. StyledTextSegment
    // may report indentation -1 (mixed) for the corresponding UTF-16 range.
    const indentation = node.getRangeIndentation(a, b);
    if (indentation !== (list === 'NONE' ? 0 : 1)) {
      issue ??= new GateError('export.unsupported', path + '/paragraphs/' + start + '/indentation',
        'indentation = ' + (typeof indentation === 'symbol' ? 'mixed' : indentation) +
        ' · UTF-16 [' + start + ', ' + (start === end ? nextStart : end) + ')');
    }
    if (list !== previous && start) boundaries.push(start);
    if (list !== 'NONE') {
      if (start === end || node.getRangeListSpacing(a, b) !== 0) {
        const detail = start === end ? 'empty list item' : 'listSpacing = ' + String(node.getRangeListSpacing(a, b));
        issue ??= new GateError('export.unsupported', path + '/paragraphs/' + start, detail + ' · UTF-16 [' + start + ', ' + end + ')');
      }
      paragraphs.push({ start, end, list });
    }
    previous = list;
  }
  return { paragraphs, boundaries, issue };
}

export function readLists(api: PluginAPI, node: TextNode, path: string) {
  const checked = ({ paragraphs, issue }: Listing) => {
    if (issue) throw issue;
    return paragraphs;
  };
  const calibrated = hostIndexing.get(api);
  if (!hasSupplementary(node.characters) || calibrated) return checked(readWithIndex(node, calibrated ?? 'utf16', path));

  // A read-only export can run in a fresh session. The styled segment boundaries
  // are always UTF-16 even on the host that uses scalar indexes for list calls.
  const segments = node.getStyledTextSegments(['listOptions']);
  const nativeBoundaries = new Set(segments.slice(1).map(segment => segment.start));
  const options: Listing[] = [];
  for (const mode of ['utf16', 'scalar'] as const) {
    try {
      const reading = readWithIndex(node, mode, path);
      if ((!nativeBoundaries.size || reading.paragraphs.length) &&
          reading.boundaries.every(boundary => nativeBoundaries.has(boundary) ||
            node.characters[boundary - 1] === '\n' && nativeBoundaries.has(boundary - 1))) {
        options.push(reading);
      }
    } catch (error) {
      if (!(error instanceof GateError) || error.code !== 'export.list-ranges' && error.code !== 'export.unsupported') throw error;
    }
  }
  if (options.length === 1 ||
      (options.length === 2 && options[0].issue?.detail === options[1].issue?.detail &&
        JSON.stringify(options[0].paragraphs) === JSON.stringify(options[1].paragraphs))) {
    return checked(options[0]);
  }
  throw new GateError('export.list-ranges', path, 'native Unicode paragraph boundaries are ambiguous');
}
