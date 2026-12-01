import { createInlineHistory } from '../../model/inline-text-history.mjs';
import { applyTextStyle } from '../../model/rich-text.mjs';
import { applyParagraphListStyle } from '../../model/paragraph-style.mjs';
import { createRichTextLayoutEngine } from '../../render/rich-text-layout.mjs';
import { layoutHorizontalText, paintCardBackground, paintShape, paintSolidHorizontalText, transformLayer } from '../../render/card-paint.mjs';

const element = (id, type, x, y, w, h, style) => ({ id, type, x, y, w, h, visible: true, opacity: 100, fillType: 'solid', ...style });
const shape = (id, type, x, y, w, h, fill, style) => element(id, type, x, y, w, h, { fill, ...style });
const text = (id, name, value, x, y, w, h, fontSize, style) => element(id, 'text', x, y, w, h, {
 name, text: value, fontSize, fontFamily: 'Arial', fontWeight: '400', lineHeight: 1.15,
 textColor: '#1b1624', textAlign: 'left', ...style,
});

export function createCard() {
 const bodyText = 'Музыка после заката\n\nЖивой сет и винил до полуночи. Приходите послушать, потанцевать и остаться на второй сет.\n\nВход свободный · 19:30\nДвор на Набережной\n';
 let body = text('body', 'Основной текст', bodyText, 31, 317, 478, 270, 27);
 for (const [sample, style] of [
  ['Музыка после заката', { fontSize: 35, fontFamily: 'Georgia', fontStyle: 'italic', fontWeight: '700', textColor: '#5233a8' }],
  ['Живой сет', { bold: true, textColor: '#5233a8' }],
  ['винил', { underline: true }],
  ['второй сет', { strikethrough: true }],
  ['Вход свободный', { bold: true, textColor: '#34584a' }],
 ]) {
  const start = bodyText.indexOf(sample);
  body = applyTextStyle(body, start, start + sample.length, style);
 }
 const address = bodyText.indexOf('Двор');
 body = applyParagraphListStyle(body, { listKind: 'bullet' }, { start: address, end: address + 1 });
 const title = text('title', 'Заголовок', 'ЛЕТНИЙ\nКОНЦЕРТ', 31, 103, 440, 150, 67, { textColor: '#ffffff', fontWeight: '900' });
 const sample = text('sample', 'Пустые абзацы', 'А\n\nБ\n', 432, 596, 60, 65, 12, { textColor: '#564879' });
 const readonly = value => ({ value });
 const editable = value => ({ value, history: createInlineHistory(value) });
 const layers = [
  readonly(shape('hero', 'rect', 0, 0, 540, 277, '#211b32', { fillType: 'gradient', fill2: '#43316e', gradientAngle: 104 })),
  readonly(shape('lime', 'star', 388, 69, 178, 178, '#d4fc15', { rotation: 20 })),
  readonly(shape('lilac', 'star', 427, 188, 118, 118, '#b897ff', { rotation: -12 })),
  readonly(shape('tag', 'rect', 31, 33, 180, 36, '#d4fc15', { corner: 6 })),
  readonly(text('brand', 'Рубрика', 'АФИША   /   ИЮНЬ', 43, 42, 171, 27, 17, { fontWeight: '700' })),
  editable(title),
  editable(body),
  readonly(shape('rule', 'rect', 31, 591, 478, 2, '#c7bfd4')),
  readonly(text('date', 'Дата', '26 ИЮНЯ  /  19:30', 31, 613, 350, 29, 21, { fontWeight: '700' })),
  editable(sample),
 ];
 return { width: 540, height: 675, background: '#f5f0e9', layers };
}

export function createPreview(canvas, card) {
 const context = canvas.getContext('2d');
 const engine = createRichTextLayoutEngine(document.createElement('canvas').getContext('2d'), document.fonts);
 canvas.width = card.width;
 canvas.height = card.height;
 return () => {
  paintCardBackground(context, card);
  for (const { value } of card.layers) {
   context.save();
   transformLayer(context, value);
   if (value.type === 'text') paintSolidHorizontalText(context, value, layoutHorizontalText(engine, value));
   else paintShape(context, value);
   context.restore();
  }
 };
}
