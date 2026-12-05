import { snapshot } from '../figma-f4a/fixtures.mjs';

export const artifact = new URL('../../dist/figma-f6-targeted/', import.meta.url).pathname;
const text = (name, x, y, w, h, value, options = {}) => ({
  id: name, name, type: 'text', visible: true, x, y, w, h, text: value, fontFamily: 'Arial',
  fontSize: 24, textColor: '#182b42', autoFontSize: false, ...options,
});
const outline = (name, x, y, w, h) => ({
  id: name, name, type: 'rect', visible: true, x, y, w, h, fillType: 'none',
  strokeWidth: 1, stroke: '#5d9bb5',
});
const list = (name, y, value, items, options = {}) => {
  let start = 0;
  const paragraphRuns = value.split('\n').flatMap((line, index) => {
    const item = items[index];
    const range = item ? [{ start, style: { listKind: item } }] : [];
    start += line.length + 1;
    return range;
  });
  return text(name, 19, y, 365, 142, value, { paragraphRuns, ...options });
};

const fixtures = {
  'variable-font': snapshot('variable-font', [
    text('Статический Arial', 20, 32, 370, 45, 'Arial Regular · Контроль'),
    text('Inter Regular и Bold', 20, 100, 370, 52, 'Inter Regular / Bold', {
      fontFamily: 'Inter', textRuns: [{ start: 16, end: 20, style: { bold: true } }],
    }),
    text('Inter Medium и Arial', 20, 184, 370, 85, 'Inter Medium\nArial Regular', {
      fontFamily: 'Inter', fontWeight: '500', textRuns: [{ start: 13, end: 26, style: {
        fontFamily: 'Arial', fontWeight: '400', italic: false,
      } }],
    }),
  ]),
  'text-position': snapshot('text-position', [
    outline('Контур верхнего блока', 18, 19, 170, 105),
    outline('Контур нижнего блока', 225, 175, 168, 92),
    text('TOP', 18, 19, 170, 105, 'Мир 👩‍💻\n\nDescenders', { lineHeight: 1.2 }),
    text('CENTER', 218, 19, 175, 132, 'Мир / World\ngypq  Café\n', {
      fontSize: 26, verticalAlign: 'middle', textAlign: 'center',
      textRuns: [{ start: 0, end: 3, style: { fontSize: 34, bold: true } }],
    }),
    text('BOTTOM', 225, 175, 168, 92, 'Baseline\nМир gypq', {
      fontFamily: 'Times New Roman', fontSize: 31, lineHeight: 1.5, verticalAlign: 'bottom',
    }),
  ]),
  clipping: snapshot('clipping', [
    outline('Граница верхнего блока', 18, 24, 114, 43),
    outline('Граница центрального блока', 160, 24, 117, 44),
    text('TOP · две частичные строки', 18, 24, 114, 43, 'One two\nthree four\nfive six', { lineHeight: 1.15 }),
    text('CENTER · первые строки', 160, 24, 117, 44, 'Вертикаль\nвторая строка\nтретья', { verticalAlign: 'middle' }),
    text('Поворот и отражение', 106, 170, 115, 48, 'Сверхдлинноеслово\nSecond line\nThird line', {
      rotation: -22, flipX: true, opacity: 73, verticalAlign: 'bottom',
    }),
  ]),
  'empty-paragraph': snapshot('empty-paragraph', [
    list('Пустые строки и пробелы', 18, '\nМаркер 👩‍💻\n\n   \nМаркер е́\n\n', {
      1: 'bullet', 4: 'bullet',
    }, { h: 270 }),
  ]),
  'list-boundaries': snapshot('list-boundaries', [
    list('Две независимые серии', 13, 'Вступление\nНомер A\nНомер é\nХвост\nНовый счёт\nНовый пункт\nМаркер 👩‍💻\nФинал', {
      1: 'ordered', 2: 'ordered', 4: 'ordered', 5: 'ordered', 6: 'bullet',
    }, { h: 287, lineHeight: 1.15, textRuns: [{ start: 11, end: 16, style: { bold: true } }] }),
  ]),
  'marker-style': snapshot('marker-style', [
    list('Штатный маркер', 15, 'Обычный маркер\nСмешанный цвет в начале длинной строки с переносом', {
      0: 'bullet', 1: 'bullet',
    }, { textColor: '#225a91', fillOpacity: 70, w: 240,
      textRuns: [{ start: 15, end: 24, style: { textColor: '#be4d44', fillOpacity: 50, bold: true } }] }),
    list('Выравнивание счёта', 180, 'Номер A\nНомер B\nСледующая строка', {
      0: 'ordered', 1: 'ordered', 2: 'ordered',
    }, { h: 126, fontSize: 30, textColor: '#65529a' }),
  ]),
};
export { fixtures };

export function resolveFontFace({ family, weight, style }) {
  if (family !== 'Inter' || style !== 'normal') return undefined;
  return { 400: 'Regular', 500: 'Medium', 700: 'Bold' }[weight];
}
