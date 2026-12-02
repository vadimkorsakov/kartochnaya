import assert from 'node:assert/strict';
import test from 'node:test';
import { mobileTextEditorDefault, resolveMobileTextEditorMode } from '../src/editor/mobile-rich-text/preference.mjs';
import { mobileRichTextFallback } from '../src/editor/mobile-rich-text/app-view.mjs';

test('only an absent preference follows the release default', () => {
 assert.equal(resolveMobileTextEditorMode(null), mobileTextEditorDefault);
 for (const defaultMode of ['classic', 'rich']) {
  assert.equal(resolveMobileTextEditorMode(null, defaultMode), defaultMode);
  assert.equal(resolveMobileTextEditorMode('classic', defaultMode), 'classic');
  assert.equal(resolveMobileTextEditorMode('rich', defaultMode), 'rich');
  for (const invalid of ['', 'RICH', '"rich"', 'undefined', 'unknown']) {
   assert.equal(resolveMobileTextEditorMode(invalid, defaultMode), 'classic');
  }
 }
});

test('compatibility keeps the M2.4 layer admission rules', () => {
 const layer = { text: 'Текст 👩‍💻\n', textMode: 'horizontal', fillType: 'solid' };
 const fontAvailable = value => value.fontFamily !== 'Missing';
 const effectSupported = effect => effect.type === 'dropShadow';
 const fallback = fields => mobileRichTextFallback({ ...layer, ...fields }, fontAvailable, effectSupported);

 assert.equal(fallback({ rotation: 35, flipX: true, flipY: true, fillType: 'gradient' }), '');
 assert.equal(fallback({ effects: [{ type: 'dropShadow' }, { type: 'unknown', enabled: false }] }), '');
 for (const [fields, reason] of [
  [{ textMode: 'vertical' }, 'режим текста'],
  [{ textPathId: 'path' }, 'режим текста'],
  [{ mobileArcRadius: 65 }, 'режим текста'],
  [{ fillType: 'image' }, 'заливка'],
  [{ fillType: 'none' }, 'заливка'],
  [{ mask: {} }, 'маска или отсечение'],
  [{ layerMaskSrc: 'mask' }, 'маска или отсечение'],
  [{ clipped: true }, 'маска или отсечение'],
  [{ blendMode: 'multiply' }, 'режим наложения'],
  [{ effects: [{ type: 'unknown' }] }, 'эффекты слоя'],
  [{ fontFamily: 'Missing' }, 'шрифт недоступен или ещё загружается'],
  [{ text: 10 }, 'формат исходного текста'],
  [{ text: 'CR\rLF\n' }, 'формат исходного текста'],
  [{ text: '\uD800' }, 'формат исходного текста'],
 ]) assert.equal(fallback(fields), reason, JSON.stringify(fields));
});
