import { snapshot } from '../figma-f4a/fixtures.mjs';

export const artifact = new URL('../../dist/figma-f4b-typography/', import.meta.url).pathname;
const text = (id, fields = {}) => ({
  id, name: id, type: 'text', visible: true, x: 16, y: 12, w: 382, h: 205,
  fontFamily: 'Arial', fontSize: 22, textColor: '#182b42', autoFontSize: false,
  ...fields,
});

export const listSource = 'Вступление\nМаркер 👩‍💻\n\nНомер A\nНомер e\u0301\nХвост\n';
const bullet = listSource.indexOf('Маркер'), first = listSource.indexOf('Номер A'), second = listSource.indexOf('Номер e');
const line = (start, list) => ({ start, end: listSource.indexOf('\n', start), list });
export const expectedParagraphs = [line(bullet, 'UNORDERED'), line(first, 'ORDERED'), line(second, 'ORDERED')];
export const native = snapshot('typography', [
  text('lists', {
    text: listSource, paragraphRuns: [
      { start: bullet, style: { listKind: 'bullet', listMarkerScale: 'auto' } },
      { start: first, style: { listKind: 'ordered', listStart: 1 } },
      { start: second, style: { listKind: 'ordered' } },
    ],
    textRuns: [{ start: bullet, end: bullet + 6, style: { bold: true, fillOpacity: 70 } }],
  }),
  text('decorations', {
    y: 224, h: 82, text: 'Wavy Dotted Solid Strike',
    underline: true, underlineDetails: { style: 'wavy', color: '#304bc2', opacity: 65 },
    textRuns: [
      { start: 5, end: 11, style: { underlineDetails: { style: 'dotted', color: '#a22d36' } } },
      { start: 12, end: 17, style: { underlineDetails: { style: 'solid', color: 'inherit', opacity: 'inherit' } } },
      { start: 18, end: 24, style: { underline: false, strikethrough: true } },
    ],
  }),
]);

export const limitations = snapshot('typography-limits', [
  text('non-one', { y: 8, h: 35, text: 'Начало с 4', paragraphRuns: [{ start: 0, style: { listKind: 'ordered', listStart: 4 } }] }),
  text('custom', { y: 48, h: 35, text: 'Свой маркер', paragraphRuns: [{ start: 0, style: { listKind: 'bullet', listMarker: '🔹' } }] }),
  text('indent', { y: 88, h: 35, text: 'Отступ 21 px', paragraphRuns: [{ start: 0, style: { listKind: 'bullet', listIndent: 21 } }] }),
  text('empty-item', { y: 128, h: 35, text: '\nПосле пустого', paragraphRuns: [{ start: 0, style: { listKind: 'bullet' } }] }),
  text('underline-metrics', { y: 168, h: 35, text: 'Смещение и толщина', underline: true, underlineDetails: { offset: 4, thickness: 2 } }),
  text('sub', { y: 208, h: 35, text: 'Индекс', baselineShift: 'sub' }),
]);
