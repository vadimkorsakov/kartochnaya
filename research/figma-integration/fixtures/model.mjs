import { readFileSync } from 'node:fs';

const sample = readFileSync(new URL('../../../tests/fixtures/sample.png', import.meta.url)).toString('base64');
const imageSrc = 'data:image/png;base64,' + sample;
const layer = (id, fields = {}) => ({
  id, name: id, type: 'rect', x: 12.25, y: 16.5, w: 105, h: 85, rotation: 0,
  opacity: 100, visible: true, locked: false, fillType: 'solid', fill: '#aad0fb', fillOpacity: 100,
  stroke: '#161926', strokeWidth: 0, ...fields,
});
const text = 'Я👩‍💻 Б e\u0301\n\nПункт два\n';
const body = layer('Текст', {
  type: 'text', groupId: 'group', x: 24, y: 16, w: 270, h: 150, text, fontSize: 20,
  fontFamily: 'Inter', fontWeight: '400', lineHeight: 1.15, letterSpacing: 0.3,
  textColor: '#171f39', textAlign: 'justify', verticalAlign: 'top',
  textRuns: [
    { start: 0, end: 1, style: { underline: true, underlineDetails: { style: 'wavy', color: '#93679a' } } },
    { start: 1, end: 6, style: { fontWeight: '700', fontSize: 24, textColor: '#7637a2' } },
    { start: 7, end: 8, style: { strikethrough: true, baselineShift: 'super' } },
  ],
  paragraphRuns: [
    { start: 0, style: { listKind: 'ordered', listStart: 7, listMarkerColor: '#553399', listIndent: 12 } },
  ],
  typography: { enabled: true, rules: { fractions: true } }, autoFontSize: true,
});
const canvas = {
  width: 420, height: 300, background: '#e8eefb', backgroundAlpha: 93, rulers: [], palette: [],
  groups: [
    { id: 'group', name: 'Основная группа', visible: true, locked: false },
    { id: 'nested', name: 'Вложенная группа', parentId: 'group', visible: true, locked: false },
  ],
  elements: [
    layer('Подложка', { x: -6.5, y: -3, w: 420, h: 300, corner: 16, strokeWidth: 2, strokeOpacity: 45 }),
    layer('Основа обтравки', { groupId: 'group', x: 25, y: 161, w: 110, h: 96, type: 'circle', fill: '#671b80' }),
    layer('Фото', { groupId: 'group', x: 27, y: 164, type: 'image', imageSrc, fillType: 'image',
      imageFit: 'fit', clipped: true, clipBaseId: 'Основа обтравки' }),
    body,
    layer('Второе фото', { groupId: 'nested', x: 235, y: 160, rotation: 12.5, type: 'image', fillType: 'image', imageSrc }),
    layer('Эллипс', { type: 'circle', groupId: 'nested', x: 327.5, y: 170.25, w: 77.5, h: 64.5, rotation: 17, flipX: true, opacity: 75 }),
  ],
};

export const template = { ...canvas, type: 'template', id: 'f0-template', projectId: 'f0-project', title: 'F0 · основные слои' };
export const series = {
  ...canvas, projectId: template.projectId, type: 'card', id: 'f0-series', title: 'F0 · серия', activeSlideIndex: 1,
  slides: [
    { ...canvas, id: 'first', label: 'Обложка', width: 320, height: 240 },
    { ...canvas, id: 'second', label: 'Активный холст', width: 410 },
  ],
};
export const missingFont = {
  ...template, id: 'f0-missing-font', title: 'F0 · отсутствующий шрифт',
  elements: [{ ...body, fontFamily: 'F0 Unavailable Synthetic Font 876', groupId: null }],
  groups: [],
};
export { layer };
