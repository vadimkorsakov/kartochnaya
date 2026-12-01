const { test, expect, openHome, importPayload, records, openLibraryDocument, exportedDocument, exportPNG, canvasPoint } = require('./helpers');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { PNG } = require('pngjs');
const graph = require('./fixtures/canvas-graph.json');
const visual = require('./fixtures/visual-text.json');

const android = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';
const initial = 'АБВГ\n\nТекст 👩‍💻\n';
const templateTitle = 'Цветочная мастерская';
const cardTitle = 'Открытка · серия';
const rich = page => page.locator('#mobileRichText');
const source = page => rich(page).locator('#source');
const control = (page, id) => rich(page).locator('#' + id);
const preview = page => control(page, 'card').evaluate(canvas => canvas.toDataURL());
const value = page => source(page).evaluate(host => [...host.children].map(node => node.textContent).join('\n'));
const stageView = page => page.locator('#stageScroller').evaluate(node => [
 document.querySelector('#zoomLabel').textContent, node.scrollLeft, node.scrollTop,
]);
const findLayer = (doc, name = 'Заголовок') => doc.elements.find(layer => layer.name === name);
const tab = (page, doc) => page.locator(`[data-mobile-tab-id="${doc.id}"]`);
const memory = (page, doc) => records(page, 'docs').then(items => items.find(d => d.id === doc.id));

async function setup(page, open = 'template', extra = '') {
 const title = templateTitle + (extra ? ' · длинный текст' : '');
 await openHome(page);
 const payload = structuredClone(graph);
 const raster = 'data:image/png;base64,' + (await readFile(join(__dirname, 'fixtures/sample.png'))).toString('base64');
 const mask = new PNG({ width: 320, height: 240 });
 for (let i = 0; i < mask.data.length; i += 4) {
  mask.data[i + 3] = i / 4 % mask.width >= 90 ? 255 : 0;
 }
 const maskSrc = 'data:image/png;base64,' + PNG.sync.write(mask).toString('base64');
 const text = {
  ...visual.document.elements[0], id: 'm221-text', name: 'Заголовок', text: initial + extra,
  x: 30, y: 33, w: 230, h: 125, fontSize: 24, fontWeight: '400', fontFamily: 'M221 Test Sans',
  autoFontSize: false, textColor: '#272044', fill: '#272044', strokeWidth: 0,
  textRuns: [{ start: 0, end: 2, style: { textColor: '#5233a8' } }, { start: 6, end: 10, style: { fontStyle: 'italic' } }],
  paragraphRuns: [{ start: 0, style: { listKind: 'bullet' } }],
 };
 const shape = { id: 'shape', name: 'Фон', type: 'rect', x: 5, y: 10, w: 310, h: 170, fillType: 'solid', fill: '#d8d1ef', opacity: 85 };
 const image = {
  id: 'image', name: 'Фото', type: 'image', x: 170, y: 105, w: 145, h: 105, imageSrc: raster,
  layerMaskSrc: maskSrc, imageFit: 'cover', effects: [{ id: 'blur', type: 'gaussianBlur', radius: 2, enabled: true }],
 };
 const vector = {
  id: 'vector', name: 'Вектор', type: 'path', x: 260, y: 15, w: 46, h: 46, fill: '#9e533d', fillType: 'solid',
  pathNodes: [{ x: 0, y: 0 }, { x: 46, y: 0 }, { x: 26, y: 46 }], pathClosed: true, opacity: 60,
 };
 const groups = [{ id: 'text-lock', name: 'Блокировка', locked: true, visible: true }];
 const elements = [shape, image, vector, text,
  { ...text, id: 'second', name: 'Подпись', text: 'Мастерская', textRuns: [], paragraphRuns: [], x: 25, y: 180, h: 36, autoFontSize: true },
  { ...text, id: 'rotated', name: 'Поворот', text: 'Поворот', textRuns: [], paragraphRuns: [], x: 240, y: 166, w: 70, h: 26, rotation: 12 },
  { ...text, id: 'locked', name: 'Закрытый текст', text: 'Замок', textRuns: [], paragraphRuns: [], visible: true,
   groupId: 'text-lock', x: 210, y: 200, h: 22, w: 85 },
  { ...text, id: 'hidden', name: 'Скрытый текст', visible: false },
 ];
 const shared = { width: 320, height: 240, background: '#fffbf0', backgroundAlpha: 100, groups, elements };
 const [template, card] = payload.documents;
 Object.assign(template, shared, { title });
 Object.assign(card, shared, { title: cardTitle, hasCustomName: true, activeSlideIndex: 0 });
 card.slides = [
  { id: 'm221-first', ...shared },
  { id: 'm221-second', ...shared, elements: [{ ...text, name: 'Другой холст', text: 'Второй холст', textRuns: [], paragraphRuns: [] }], groups: [] },
 ];
 payload.fonts = await Promise.all([['DejaVuSans.ttf', 400], ['DejaVuSans-Bold.ttf', 700]].map(async ([file, weight]) => ({
  id: 'm221-test-' + weight, name: 'M221 Test Sans', family: 'M221 Test Sans', weight, style: 'normal',
  data: 'data:font/ttf;base64,' + (await readFile(join(__dirname, 'fixtures/fonts', file))).toString('base64'),
 })));
 await importPayload(page, payload);
 await expect(page.locator('#toast')).toContainText('Импортировано проектов');
 const saved = await records(page, 'docs');
 const docs = { template: saved.find(d => d.title === title), card: saved.find(d => d.title === cardTitle) };
 if (open === 'card') await page.locator('[data-filter=card]').tap();
 await openLibraryDocument(page, docs[open].id);
 return docs;
}
async function preference(page, mode) {
 await page.locator('#documentTabsMenuToggle').tap();
 await page.locator('#documentTabsMenuSettings').tap();
 const option = page.locator(`[name=mobile-text-editor][value=${mode}]`);
 if (!await option.isChecked()) await option.check();
 await expect(option).toBeChecked();
 await page.locator('#compactMenuClose').tap();
}
async function selectLayer(page, name) {
 await page.locator('#mobileToolbars [data-mobile=layers]:visible').tap();
 await page.locator('#mobileLayerList .layer-name').getByText(name, { exact: true }).tap();
 await page.locator('#mobileLayersClose').tap();
}
async function edit(page, name = 'Заголовок') {
 await selectLayer(page, name);
 await page.locator('#mobileContext [data-mobile=edit]').tap();
}
async function select(page, anchor, focus = anchor) {
 await source(page).evaluate((host, offsets) => {
  function locate(offset) {
   for (const paragraph of host.children) {
    if (offset > paragraph.textContent.length) {
     offset -= paragraph.textContent.length + 1;
     continue;
    }
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
     const node = walker.currentNode;
     if (offset <= node.length) return [node, offset];
     offset -= node.length;
    }
    return [paragraph, 0];
   }
   throw Error('Invalid test offset');
  }
  getSelection().setBaseAndExtent(...locate(offsets[0]), ...locate(offsets[1]));
 }, [anchor, focus]);
}
function selection(page) {
 return source(page).evaluate(host => {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection();
  const offset = (node, index) => {
   let start = 0;
   for (const paragraph of host.children) {
    if (paragraph.contains(node)) {
     const range = document.createRange();
     range.setStart(paragraph, 0);
     range.setEnd(node, index);
     return start + range.toString().length;
    }
    start += paragraph.textContent.length + 1;
   }
   return null;
  };
  return [offset(anchorNode, anchorOffset), offset(focusNode, focusOffset)];
 });
}
const phase = (page, state) => expect(rich(page)).toHaveAttribute('data-phase', state);
const mode = (page, state) => expect(rich(page)).toHaveAttribute('data-mode', state);

async function clipboard(page, action) {
 await control(page, 'clipboard-button').tap();
 await rich(page).locator(`[data-clipboard=${action}]`).tap();
}
async function trace(page) {
 await control(page, 'more-button').tap();
 await control(page, 'trace-button').tap();
 const data = (await control(page, 'trace-data').inputValue()).split('\n').map(line => JSON.parse(line));
 await control(page, 'trace').getByRole('button', { name: 'Закрыть' }).tap();
 return data;
}
async function attach(page, info, name) {
 const path = info.outputPath(name + '.png');
 await page.screenshot({ path });
 await info.attach(name, { path, contentType: 'image/png' });
}

for (const viewport of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
 test.describe('Android ' + viewport.width, () => {
  test.use({ viewport, hasTouch: true, isMobile: true, userAgent: android });
  test.setTimeout(60_000);

  test('default, preference persistence, inherited lock and classic fallback', async ({ page }) => {
   const { template } = await setup(page);
   await edit(page);
   await expect(page.locator('#inlineText')).toBeFocused();
   await expect(rich(page)).toHaveCount(0);
   await page.locator('#mobileConfirm').tap();
   await preference(page, 'rich');

   await openHome(page);
   await openLibraryDocument(page, template.id);
   await edit(page);
   await expect(source(page)).toBeFocused();
   await expect(page.locator('#inlineText, #inlineWysiwyg').filter({ visible: true })).toHaveCount(0);
   await control(page, 'layer-button').tap();
   await expect(rich(page).getByRole('button', { name: 'Закрытый текст' })).toBeDisabled();
   await rich(page).getByRole('button', { name: 'Поворот · классический' }).tap();
   await expect(page.locator('#inlineText')).toBeFocused();
   await expect(page.locator('#toast')).toContainText('Классический редактор: поворот');
   await page.locator('#mobileConfirm').tap();
   await preference(page, 'classic');
   await edit(page);
   await expect(page.locator('#inlineText')).toBeFocused();
   await page.locator('#mobileConfirm').tap();
   expect((await exportedDocument(page)).elements).toEqual(template.elements);
  });

  test('confirmed formatting, PNG parity, viewport and document history', async ({ page, context }, info) => {
   const { template } = await setup(page);
   await preference(page, 'rich');
   const original = await exportedDocument(page);
   const png = (await exportPNG(page)).image;
   await selectLayer(page, 'Заголовок');
   const viewBefore = await stageView(page);
   await page.locator('#mobileContext [data-mobile=edit]').tap();
   await expect(source(page)).toBeFocused();
   await expect.poll(async () => PNG.sync.read(Buffer.from((await preview(page)).split(',')[1], 'base64')).data.equals(png.data)).toBe(true);
   await attach(page, info, 'combined');
   await select(page, 4, 0);
   await control(page, 'bold').tap();
   expect(await selection(page)).toEqual([4, 0]);
   await control(page, 'color-button').tap();
   await rich(page).locator('[data-color="#a52842"]').tap();
   expect(await selection(page)).toEqual([4, 0]);
   await control(page, 'undo').tap();
   await control(page, 'redo').tap();
   const artboard = control(page, 'artboard');
   await control(page, 'zoom-in').tap();
   const manual = await artboard.evaluate(node => node.style.transform);
   await control(page, 'toggle').tap();
   await mode(page, 'text');
   await expect(control(page, 'card')).toBeHidden();
   await attach(page, info, 'text-only');
   await control(page, 'restore-preview').tap();
   expect(await artboard.evaluate(node => node.style.transform)).toBe(manual);

   const touch = await context.newCDPSession(page);
   const viewportBox = await control(page, 'preview-viewport').boundingBox();
   const center = { x: viewportBox.x + viewportBox.width / 2, y: viewportBox.y + viewportBox.height / 2 };
   await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: center.x - 20, y: center.y, id: 1 }, { x: center.x + 20, y: center.y, id: 2 }] });
   await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: center.x - 58, y: center.y + 14, id: 1 }, { x: center.x + 48, y: center.y + 14, id: 2 }] });
   await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
   const pinched = await artboard.evaluate(node => node.style.transform);
   expect(pinched).not.toBe(manual);
   await control(page, 'full').tap();
   await mode(page, 'full');
   await attach(page, info, 'full-card');
   await page.evaluate(() => history.back());
   await mode(page, 'combined');
   await expect(source(page)).toBeFocused();
   expect(await selection(page)).toEqual([4, 0]);
   expect(await artboard.evaluate(node => node.style.transform)).toBe(pinched);

   await select(page, 5);
   await page.keyboard.insertText('ё');
   await page.keyboard.press('Enter');
   await page.keyboard.press('Backspace');
   expect(await value(page)).toBe('АБВГ\nё\nТекст 👩‍💻\n');
   expect(await artboard.evaluate(node => node.style.transform)).toBe(pinched);
   await expect.poll(() => preview(page)).not.toBe('data:image/png;base64,' + PNG.sync.write(png).toString('base64'));
   await page.setViewportSize({ width: viewport.width, height: Math.round(viewport.height * .61) });
   await expect(source(page)).toBeFocused();
   if (viewport.height * .61 < 460) await expect(rich(page)).toHaveAttribute('data-short', '');
   expect((await source(page).boundingBox()).height).toBeGreaterThan(110);
   await attach(page, info, 'keyboard-viewport');
   const updatedPreview = PNG.sync.read(Buffer.from((await preview(page)).split(',')[1], 'base64'));
   const traceData = await trace(page);
   expect(traceData.some(event => event.event === 'preview' && event.paintMs >= 0)).toBe(true);
   expect(JSON.stringify(traceData)).not.toContain('Текст');
   await page.setViewportSize(viewport);
   expect((await memory(page, template)).elements).toEqual(original.elements);

   await page.locator('#inlineText').evaluate(node => {
    node.value = 'Устаревшее значение';
    node.dispatchEvent(new Event('blur'));
   });
   await expect(rich(page)).toBeVisible();
   await control(page, 'done').tap();
   await expect(rich(page)).toHaveCount(0);
   await expect.poll(() => stageView(page)).toEqual(viewBefore);
   const changed = await exportedDocument(page);
   expect(findLayer(changed).text).toBe('АБВГ\nё\nТекст 👩‍💻\n');
   expect(findLayer(changed).textRuns.map(run => run.style)).toEqual(expect.arrayContaining([
    expect.objectContaining({ fontWeight: '700', textColor: '#a52842' }), { fontStyle: 'italic' },
   ]));
   expect(findLayer(changed).paragraphRuns).toEqual(findLayer(original).paragraphRuns);
   expect(changed.elements.filter(layer => layer.name !== 'Заголовок')).toEqual(original.elements.filter(layer => layer.name !== 'Заголовок'));
   expect(updatedPreview.data.equals((await exportPNG(page)).image.data)).toBe(true);
   await page.locator('#undoBtn').tap();
   expect(findLayer(await exportedDocument(page)).text).toBe(initial);
   await page.locator('#undoBtn').tap();
   expect(findLayer(await exportedDocument(page)).textRuns.map(run => run.style.textColor)).toContain('#5233a8');
   await page.locator('#redoBtn').tap();
   await page.locator('#redoBtn').tap();
   await expect.poll(async () => findLayer(await memory(page, template)).text).toBe(findLayer(changed).text);
   await openHome(page);
   await openLibraryDocument(page, template.id);
   expect((await exportedDocument(page)).elements).toEqual(changed.elements);
  });
 });
}

test.describe('Android session ownership', () => {
 test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: android });
 test.setTimeout(60_000);

 test('IME recovery blocks Done, copy and restore retain confirmed text across documents and slides', async ({ page, context }, info) => {
  const { template, card } = await setup(page);
  await preference(page, 'rich');
  await page.locator('#documentTabsHome').tap();
  await page.locator('[data-filter=card]').tap();
  await openLibraryDocument(page, card.id);
  await edit(page);
  await expect(source(page)).toBeFocused();
  await expect.poll(async () => (await preview(page)).length).toBeGreaterThan(5000);
  await attach(page, info, 'card-series');
  const cdp = await context.newCDPSession(page);
  await select(page, 5);
  await cdp.send('Input.imeSetComposition', { text: 'ё', selectionStart: 1, selectionEnd: 1 });
  await phase(page, 'composing');
  await control(page, 'done').tap();
  await phase(page, 'composing');
  expect(findLayer(await memory(page, card)).text).toBe(initial);
  await cdp.send('Input.insertText', { text: 'ё' });
  await phase(page, 'confirmed');
  expect(await value(page)).toBe('АБВГ\nё\nТекст 👩‍💻\n');

  const confirmedPreview = await preview(page);
  await source(page).evaluate(host => {
   host.dispatchEvent(new CompositionEvent('compositionstart'));
   host.replaceChildren(document.createTextNode('Неоднозначная замена'));
   host.dispatchEvent(new CompositionEvent('compositionend', { data: 'Неоднозначная замена' }));
   window.recoveryClipboard = '';
   Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async text => { window.recoveryClipboard = text; },
   } });
  });
  await phase(page, 'recovery');
  expect(await preview(page)).toBe(confirmedPreview);
  await control(page, 'done').tap();
  await expect(rich(page)).toBeVisible();
  await page.locator('#documentTabsHome').dispatchEvent('click');
  await page.keyboard.press('Control+w');
  await expect(rich(page)).toBeVisible();
  await expect(tab(page, card)).toHaveCount(1);
  await rich(page).getByRole('button', { name: 'Копировать неподтверждённый текст' }).tap();
  expect(await page.evaluate(() => window.recoveryClipboard)).toBe('Неоднозначная замена');
  await rich(page).getByRole('button', { name: 'Восстановить подтверждённое' }).tap();
  await expect(source(page)).toBeFocused();
  expect(await value(page)).toBe('АБВГ\nё\nТекст 👩‍💻\n');
  await control(page, 'done').tap();
  await expect(rich(page)).toHaveCount(0);
  await page.locator('#mobileSeriesToggle').tap();
  await page.locator('#mobileSeriesList [data-side-slide="1"]').tap();
  await edit(page, 'Другой холст');
  await expect(source(page)).toBeFocused();
  expect(await value(page)).toBe('Второй холст');
  await select(page, 0);
  await page.keyboard.insertText('Отменить ');
  await control(page, 'more-button').tap();
  await rich(page).getByRole('button', { name: 'Отменить правку' }).tap();

  await page.locator('#documentTabsMenuToggle').tap();
  await tab(page, template).locator('[data-mobile-tab-activate]').tap();
  expect(findLayer(await exportedDocument(page)).text).toBe(initial);
  await page.locator('#documentTabsMenuToggle').tap();
  await tab(page, card).locator('[data-mobile-tab-activate]').tap();
  const saved = await exportedDocument(page);
  expect(findLayer(saved, 'Другой холст').text).toBe('Второй холст');
  expect(findLayer(saved.slides[0]).text).toBe('АБВГ\nё\nТекст 👩‍💻\n');
 });

 test('clipboard scope, stale reads, Back and first touch after viewport shrink', async ({ page, context }) => {
  await setup(page);
  await preference(page, 'rich');
  await edit(page);
  await expect(source(page)).toBeFocused();
  await page.evaluate(() => {
   const result = 'первая\n👩‍💻';
   window.clipboardMock = { writes: [], defer: false };
   Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    readText: () => clipboardMock.defer ? new Promise(resolve => { clipboardMock.release = resolve; }) : Promise.resolve(result),
    writeText: async text => { clipboardMock.writes.push(text); },
   } });
  });
  await select(page, 4, 0);
  await clipboard(page, 'copy');
  expect(await value(page)).toBe(initial);
  await clipboard(page, 'cut');
  expect(await value(page)).toBe(initial.slice(4));
  await clipboard(page, 'paste');
  expect(await value(page)).toBe('первая\n👩‍💻' + initial.slice(4));
  expect(await page.evaluate(() => clipboardMock.writes)).toEqual(['АБВГ', 'АБВГ']);
  await control(page, 'undo').tap();
  await control(page, 'undo').tap();
  expect(await value(page)).toBe(initial);
  await clipboard(page, 'select-all');
  expect(await selection(page)).toEqual([0, initial.length]);

  await page.evaluate(() => { clipboardMock.defer = true; });
  await clipboard(page, 'paste');
  await control(page, 'layer-button').tap();
  await rich(page).getByRole('button', { name: 'Подпись', exact: true }).tap();
  await expect(source(page)).toBeFocused();
  await page.evaluate(() => clipboardMock.release('УСТАРЕЛО'));
  expect(await value(page)).toBe('Мастерская');
  await page.setViewportSize({ width: 844, height: 280 });
  await expect(source(page)).toBeFocused();
  expect((await source(page).boundingBox()).height).toBeGreaterThan(60);
  await page.setViewportSize({ width: 390, height: 844 });

  await page.evaluate(() => {
   const viewport = window.visualViewport, height = viewport.height;
   let currentHeight = height * .61;
   Object.defineProperty(viewport, 'height', { configurable: true, get: () => currentHeight });
   viewport.dispatchEvent(new Event('resize'));
   document.querySelector('#mobileRichText #source').addEventListener('blur', () => {
    currentHeight = height;
    viewport.dispatchEvent(new Event('resize'));
   }, { once: true });
  });
  const button = control(page, 'full');
  const box = await button.boundingBox();
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await expect(source(page)).toBeFocused();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await mode(page, 'full');
  await page.evaluate(() => history.back());
  await mode(page, 'combined');
  await control(page, 'more-button').tap();
  await page.evaluate(() => history.back());
  await expect(control(page, 'more')).toBeHidden();
  await expect(rich(page)).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(rich(page)).toHaveCount(0);
 });

 test('measures confirmed preview frames with short and long mixed-layer documents', async ({ page }) => {
  for (const extra of ['', 'Лепестки, стебли и листья 👩‍💻. '.repeat(200)]) {
   await setup(page, 'template', extra);
   await preference(page, 'rich');
   await edit(page);
   await expect(source(page)).toBeFocused();
   const length = initial.length + extra.length;
   await select(page, length);
   const idle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
   await idle();
   const initialFrames = (await trace(page)).filter(event => event.event === 'preview').length;
   for (let i = 0; i < 12; i++) {
    await page.keyboard.insertText('я');
    await idle();
   }
   await control(page, 'zoom-in').tap();
   await select(page, 4, 0);
   await control(page, 'more-button').tap();
   await rich(page).locator('[data-source-background=dark]').tap();
   await idle();
   const events = await trace(page);
   const frames = events.filter(event => event.event === 'preview').slice(initialFrames);
   expect(frames).toHaveLength(12);
   const percentile = (values, p) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1];
   const stats = key => [percentile(frames.map(frame => frame[key]), .5), percentile(frames.map(frame => frame[key]), .95)];
   console.log('M2.2.1', JSON.stringify({ length, paintMs: stats('paintMs'), queuedToPaintMs: stats('queuedToPaintMs') }));
   await control(page, 'more-button').tap();
   await rich(page).getByRole('button', { name: 'Отменить правку' }).tap();
  }
 });
});

test('desktop WYSIWYG stays active with a stored Android preference', async ({ page }) => {
 await page.addInitScript(() => localStorage.setItem('kartochnaya-mobile-text-editor', 'rich'));
 await setup(page);
 const { x, y } = await canvasPoint(page, 85, 67);
 await page.mouse.dblclick(x, y);
 await expect(page.locator('#inlineWysiwyg')).toBeVisible();
 await expect(rich(page)).toHaveCount(0);
});

test.describe('iOS touch', () => {
 test.use({
  viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
 });
 test('the Android preference does not enable the rich editor on iOS', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('kartochnaya-mobile-text-editor', 'rich'));
  await setup(page);
  await page.locator('#documentTabsMenuToggle').tap();
  await page.locator('#documentTabsMenuSettings').tap();
  await expect(page.locator('[name=mobile-text-editor][value=rich]')).toBeDisabled();
  await page.locator('#compactMenuClose').tap();
  await edit(page);
  await expect(page.locator('#inlineText')).toBeFocused();
  await expect(rich(page)).toHaveCount(0);
 });
});
