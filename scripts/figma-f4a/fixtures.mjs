export const createdAt = '2026-12-04T00:00:00.000Z';
export const artifact = new URL('../../dist/figma-f4a-text/', import.meta.url).pathname;

const text = (id, fields = {}) => ({
  id, name: id, type: 'text', visible: true, x: 18, y: 18, w: 276, h: 90, text: 'Простой текст / Plain',
  fontFamily: 'Arial', fontSize: 24, autoFontSize: false, textColor: '#182b42', ...fields,
});

export function snapshot(id, elements) {
  return { format: 'kartochnaya-v1', fonts: [], document: {
    id, title: 'F4a · ' + id, type: 'template', width: 420, height: 320,
    background: '#ffffff', elements, groups: [],
  } };
}

export const complex = 'Мир 👩‍💻 Cafe\u0301\n\nWrap words and letters \u{1f642} across the box\n';
const emoji = complex.indexOf('👩');
const accent = complex.indexOf('Cafe');
export const mixed = snapshot('mixed', [
  { id: 'shape', type: 'rect', name: 'Подложка', visible: true, x: 8, y: 8, w: 404, h: 304, corner: 15, fill: '#f1f5fa' },
  text('plain'),
  text('mixed', {
    x: 40, y: 74, w: 180, h: 148, text: complex, fontSize: 24, textRunsBaseFontSize: 20,
    lineHeight: 1.15, letterSpacing: 0.6, textAlign: 'justify', verticalAlign: 'middle',
    textRuns: [
      { start: 0, end: 3, style: { bold: true, fontSize: 26, fillOpacity: 55, textColor: '#3657a6', underline: true } },
      { start: emoji, end: emoji + '👩‍💻'.length, style: { fontFamily: 'Times New Roman', italic: true, lineHeight: 1.5 } },
      { start: accent, end: accent + 'Cafe\u0301'.length, style: { strikethrough: true, fontSize: 16, letterSpacing: -0.5 } },
    ],
  }),
  text('reflected', {
    x: 236.25, y: 170.5, w: 130, h: 50, text: 'Case / Мир', textCase: 'upper',
    textAlign: 'right', verticalAlign: 'bottom', rotation: -22.5, flipX: true, opacity: 73, locked: true,
  }),
  text('overflow', { x: 236, y: 240, w: 110, h: 35, text: 'One two three four five six', textAlign: 'center' }),
  text('empty', { x: 325, y: 22, text: '', visible: false }),
]);

export const missing = snapshot('missing-face', [
  text('missing', { text: 'Открытый текст', fontFamily: 'Courier New', fontWeight: '700' }),
]);
export const unsupported = snapshot('unsupported-text', [
  text('auto-fit', { autoFontSize: true }),
  text('combined-decoration', { underline: true, strikethrough: true }),
  text('sentence', { textCase: 'sentence' }),
  text('case-expansion', { text: 'Straße', textCase: 'upper' }),
  text('baseline', { baselineShift: 'sub' }),
  text('typography', { text: '3/4', typography: { enabled: true, rules: { fractions: true } } }),
  text('list', { text: 'Один\nДва', paragraphRuns: [{ start: 0, style: { listKind: 'bullet', listMarker: '★' } }] }),
]);

export const mappings = [
  { face: { family: 'Arial', style: 'Regular' }, css: '400 normal' },
  { face: { family: 'Arial', style: 'Bold' }, css: '700 normal' },
  { face: { family: 'Times New Roman', style: 'Italic' }, css: '400 italic' },
  { face: { family: 'Courier New', style: 'Bold' }, css: '700 normal', missingFixture: true },
];
