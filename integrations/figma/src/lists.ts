import { textParagraphs } from '../../../src/model/paragraph-style.mjs';
import { GateError, type Text } from './model.ts';

export function writeLists(node: TextNode, text: Text) {
  if (!text.paragraphs) return;
  const types = new Map(text.paragraphs.map(({ start, list }) => [start, list]));
  const paragraphs = textParagraphs(text.value);
  const ranges = paragraphs.flatMap(({ start, end, nextStart }) => {
    const rangeEnd = end === start ? nextStart : end;
    return start < rangeEnd ? [{ start, end: rangeEnd, type: types.get(start) ?? ('NONE' as const) }] : [];
  });
  node.hangingList = false;
  for (const { start, end, type } of ranges) {
    if (type !== 'NONE') {
      node.setRangeListOptions(start, end, { type });
      node.setRangeListSpacing(start, end, 0);
    }
  }
  for (const { start, end, type } of ranges) {
    if (type === 'NONE' && listType(node, start, end) !== 'NONE') {
      node.setRangeListOptions(start, end, { type: 'NONE' });
    }
  }
  for (const { start, end, type } of ranges) {
    const actual = listType(node, start, end);
    if (actual !== type) throw new GateError('projection.list', '', start + '–' + end + ': ' + type + ' → ' + actual);
  }
}

function listType(node: TextNode, start: number, end: number) {
  const applied = node.getRangeListOptions(start, end);
  return typeof applied === 'symbol' ? 'MIXED' : applied.type;
}

export function readLists(value: string, segments: Pick<StyledTextSegment, 'start' | 'end' | 'listOptions'>[], path: string) {
  const paragraphs: NonNullable<Text['paragraphs']> = [];
  if (!segments.some(segment => segment.listOptions.type !== 'NONE')) return paragraphs;
  if (value.includes('\r')) throw new GateError('export.unsupported', path, 'list line endings');
  let index = 0;
  for (const { start, end, nextStart } of textParagraphs(value)) {
    if (start === nextStart) continue;
    while (segments[index]?.end <= start) index++;
    const list = segments[index]?.listOptions.type;
    if (!list) throw new GateError('export.unsupported', path, 'incomplete paragraph styles');
    for (let following = index + 1; segments[following]?.start < end; following++) {
      if (segments[following].listOptions.type !== list) {
        throw new GateError('export.unsupported', path, 'mixed list options within a paragraph');
      }
    }
    if (list !== 'NONE') {
      if (start === end) throw new GateError('export.unsupported', path, 'empty list item');
      paragraphs.push({ start, end, list });
    }
  }
  return paragraphs;
}
