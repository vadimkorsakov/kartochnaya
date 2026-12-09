const { test, expect, openHome, createDocument, importPayload, records, openLibraryDocument, exportedDocument, exportPNG, canvasPoint, emulateAndroidBrowserBrand } = require('./helpers');
const { readFile, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { PNG } = require('pngjs');
const graph = require('./fixtures/canvas-graph.json');
const visual = require('./fixtures/visual-text.json');

const android = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';
const preferenceKey = 'kartochnaya-mobile-text-editor';
const expectedDefault = async () => process.env.KARTOCHNAYA_M3_TEST_DEFAULT ??
 (await import('../src/editor/mobile-rich-text/preference.mjs')).mobileTextEditorDefault;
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

test.beforeEach(async ({ page, userAgent }) => {
 if (userAgent === android) await emulateAndroidBrowserBrand(page, userAgent);
});

async function setup(page, open = 'template', extra = '', formatting = false, appearance = {}) {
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
 if (formatting) {
  text.textRuns = [
   { start: 0, end: 2, style: { fontFamily: 'Arial', fontSize: 13, fontWeight: '700', fontStyle: 'italic',
    textColor: '#5233a8', fillOpacity: 70, lineHeight: 1.7, letterSpacing: 4, underline: true, strikethrough: true } },
   { start: 6, end: 10, style: { fontStyle: 'italic', baselineShift: 'super', textCase: 'upper',
    underlineDetails: { style: 'wavy' } } },
  ];
  text.typography = { enabled: true };
  payload.documents[0].palette = ['#e9b045'];
 }
 if (appearance.palette) payload.documents[0].palette = appearance.palette;
 Object.assign(text, appearance.layer);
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
 elements.push(...(appearance.fallbacks || []).map(([name, fields], i) => ({...text,id:'m223-fallback-'+i,name,text:name,textRuns:[],paragraphRuns:[],...fields,
  ...(fields.layerMaskSrc ? { layerMaskSrc:maskSrc } : {}),...(fields.fillType==='image' ? { imageSrc:raster } : {})})));
 elements.push(...(appearance.projectColors || []).map((fill, index) => ({
  ...shape, id: 'm2231-color-' + index, name: 'Образец ' + index, fill, visible: false,
 })));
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
async function openEditorSettings(page) {
 await page.locator('#documentTabsMenuToggle').tap();
 await page.locator('#documentTabsMenuSettings').tap();
 return page.getByRole('group', { name: 'Мобильный редактор текста' });
}
async function preference(page, mode) {
 const settings = await openEditorSettings(page);
 const option = settings.locator(`[name=mobile-text-editor][value=${mode}]`);
 await expect(option).toBeEnabled();
 await option.tap();
 await expect(option).toBeChecked();
 await page.locator('#compactMenuClose').tap();
}
const storedPreference = page => page.evaluate(key => localStorage.getItem(key), preferenceKey);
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
const highlighted = page => expect.poll(() => page.evaluate(() =>
 [...(CSS.highlights.get('mobile-rich-text-range') ?? [])].map(range => range.toString())));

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
 return path;
}

// Use the control boxes to verify clearances on each side of the dividers.
async function checkRowSpacing(sheet, selector) {
 await expect.poll(()=>sheet.evaluate((node,selector)=>{
   const visible=el=>el.getClientRects().length>0;
   const rect=el=>el.getBoundingClientRect();
   const rows=[...node.querySelectorAll(selector)].filter(visible);
   if(!rows.length)return false;
   return rows.every(row=>{
    const bounds=rect(row);
    const controls=[...row.querySelectorAll(':scope > input, :scope > button, :scope > .mp-paint-segments > button')].filter(visible).map(rect);
    return controls.length>0 && controls.every(box=>
     box.top-bounds.top>=4.5 && bounds.bottom-box.bottom>=4.5 &&
     box.left>=bounds.left-.5 && box.right<=bounds.right+.5) &&
     controls.every((box,i)=>controls.slice(i+1).every(other=>
      other.left-box.right>=4 || box.left-other.right>=4 ||
      other.top-box.bottom>=4 || box.top-other.bottom>=4));
   });
 },selector)).toBe(true);
}

for (const viewport of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
 test.describe('Android ' + viewport.width, () => {
  test.use({ viewport, hasTouch: true, isMobile: true, userAgent: android });
  test.setTimeout(60_000);

  test('M3 default, explicit preference persistence, inherited lock and classic fallback', async ({ page }) => {
   const releaseDefault = await expectedDefault();
   if (viewport.width === 390) await emulateAndroidBrowserBrand(page, android, 'Brave');
   const { template } = await setup(page, 'template', '', false, { fallbacks: [['Вертикальный', { textMode:'vertical' }]] });
   const settings = await openEditorSettings(page);
   const label = releaseDefault === 'classic' ? 'Форматированный (экспериментальный)' : 'Форматированный';
   await expect(settings.getByRole('radio', { name: label, exact: true })).toBeVisible();
   await expect(settings.locator(`[value=${releaseDefault}]`)).toBeChecked();
   await page.locator('#compactMenuClose').tap();
   await edit(page);
   if (releaseDefault === 'rich') {
    await expect(source(page)).toBeFocused();
    await control(page, 'done').tap();
   } else {
    await expect(page.locator('#inlineText')).toBeFocused();
    await expect(rich(page)).toHaveCount(0);
    await page.locator('#mobileConfirm').tap();
   }
   expect(await storedPreference(page)).toBeNull();
   await preference(page, 'classic');
   expect(await storedPreference(page)).toBe('classic');
   await openHome(page);
   await openLibraryDocument(page, template.id);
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
   await expect(rich(page).getByRole('button', { name: 'Скрытый текст' })).toHaveCount(0);
   await rich(page).getByRole('button', { name: 'Вертикальный · классический' }).tap();
   await expect(page.locator('#inlineText')).toBeFocused();
   await expect(page.locator('#toast')).toContainText('Классический редактор: режим текста');
   await page.locator('#mobileConfirm').tap();
   expect(await storedPreference(page)).toBe('rich');
   await edit(page, 'Подпись');
   await expect(source(page)).toBeFocused();
   await control(page, 'done').tap();
   await preference(page, 'classic');
   await edit(page);
   await expect(page.locator('#inlineText')).toBeFocused();
   await page.locator('#mobileConfirm').tap();
   expect((await exportedDocument(page)).elements).toEqual(template.elements);
  });

  test('M1.6 panels keep a directed range, Mixed, exact inputs and one Undo per gesture', async ({ page, context }, info) => {
   const { template } = await setup(page, 'template', '', true);
   const original = findLayer(await exportedDocument(page));
   await preference(page, 'rich');
   await edit(page);
   const panel = rich(page).locator('#mobilePropertyUI');
   const toolbar = name => rich(page).locator(`[data-rich-tool=${name}]`);
   const action = name => panel.locator(`[data-mp-action=${name}]`);
   const button = name => panel.locator(`[data-mp-format=${name}]`);
   const field = key => panel.locator(`input[type=number][data-mp-key=${key}]`);
   const reset = key => panel.locator(`[data-mp-spacing-reset=${key}]`);
   const undo = control(page, 'undo'), redo = control(page, 'redo');
   async function exact(input, entry) {
    await input.tap();
    await expect(input).toBeFocused();
    await input.fill(entry);
    await input.press('Enter');
    await expect(source(page)).not.toBeFocused();
   }

   const tools = rich(page).locator('#tools :is([data-rich-tool],#done)');
   await expect(tools).toHaveCount(9);
   const geometry = await tools.evaluateAll(buttons => buttons.map(button => {
    const box = button.getBoundingClientRect();
    return { top: box.top, width: box.width, height: box.height,
     label: button.getAttribute('aria-label'), title: button.title, icon: button.querySelector('svg')?.innerHTML };
   }));
   for (const button of geometry) {
    expect(button).toMatchObject({ top: geometry[0].top, width: 44, height: 44, title: button.label });
    expect(button.label).toBeTruthy();
    expect(button.icon).toBeTruthy();
   }
   expect(new Set(geometry.map(button => button.icon)).size).toBe(9);
   await attach(page, info, 'toolbar');
   await select(page, 0, 4);
   await page.setViewportSize({ width: viewport.width, height: viewport.width === 360 ? 382 : 445 });
   await toolbar('format').tap();
   await expect(panel).toBeVisible();
   await expect(toolbar('format')).toHaveAttribute('aria-expanded', 'true');
   await expect(source(page)).not.toBeFocused();
   await highlighted(page).toEqual(['АБВГ']);
   expect((await source(page).boundingBox()).height).toBeGreaterThan(48);
   await expect(undo).toBeDisabled();
   await button('bold').tap();
   await undo.tap();
   await highlighted(page).toEqual(['АБВГ']);
   await expect(source(page)).not.toBeFocused();
   await source(page).tap();
   await source(page).evaluate(host => {
    window.sourceFocusCount = 0;
    host.addEventListener('focusin', () => window.sourceFocusCount++);
   });
   await select(page, 13, 17);
   await expect(button('bold')).toBeDisabled();
   await expect(undo).toBeDisabled();
   await select(page, 4, 0);
   for (const key of ['bold', 'italic', 'underline', 'strike']) {
    await expect(button(key)).toHaveAttribute('aria-pressed', 'mixed');
    await button(key).tap();
    await expect(button(key)).toHaveAttribute('aria-pressed', 'true');
    await expect(source(page)).not.toBeFocused();
    await highlighted(page).toEqual(['АБВГ']);
   }
   for (const key of ['center', 'right', 'justify', 'left', 'justify']) {
    await button(key).tap();
    await expect(button(key)).toHaveAttribute('aria-pressed', 'true');
   }
   await attach(page, info, 'format-keyboard');

   await toolbar('font').tap();
   await action('expand').tap();
   await expect(panel.locator('[data-mp-font-state]')).toHaveText('Разные');
   await action('fontSearch').tap();
   const search = panel.getByRole('searchbox');
   await expect(search).toBeFocused();
   await expect(source(page)).not.toBeFocused();
   await search.fill('M221 Test Sans');
   const customFont = panel.locator('[data-mp-font="M221 Test Sans"]');
   if (viewport.width === 360) {
    await page.setViewportSize({ width: 360, height: 320 });
    await expect(search).toBeFocused();
    await expect(customFont).toBeInViewport();
    await page.setViewportSize({ width: 360, height: 382 });
   }
   await customFont.tap();
   await expect(search).not.toBeFocused();
   await expect(source(page)).not.toBeFocused();
   await expect(panel.locator('[data-mp-variant]')).toHaveCount(2);
   await expect(panel.locator('[data-mp-variant="400:normal"]')).toBeEnabled();
   await panel.locator('[data-mp-variant="400:normal"]').tap();
   await undo.tap();
   await expect(panel.locator('[data-mp-variant="700:normal"]')).toBeEnabled();
   await redo.tap();
   await expect(panel.locator('[data-mp-variant="400:normal"]')).toHaveAttribute('aria-pressed', 'true');
   await page.setViewportSize(viewport);
   await attach(page, info, 'fonts');

   await toolbar('size').tap();
   await expect(field('fontSize')).toHaveAttribute('placeholder', 'Разные');
   await field('fontSize').tap();
   await expect(field('fontSize')).toBeFocused();
   await highlighted(page).toEqual(['АБВГ']);
   await field('fontSize').fill('540.5');
   await toolbar('spacing').tap();
   await expect(field('letterSpacing')).toHaveAttribute('placeholder', 'Разные');
   await expect(field('lineHeight')).toHaveAttribute('placeholder', 'Разные');
   await exact(field('letterSpacing'), '112.25');
   await exact(field('lineHeight'), '6.25');
   await expect(field('letterSpacing')).toHaveValue('112.25');
   await expect(field('lineHeight')).toHaveValue('6.25');
   await reset('letterSpacing').tap();
   await reset('lineHeight').tap();
   await expect(field('letterSpacing')).toHaveValue('0');
   await expect(field('lineHeight')).toHaveValue('1.15');
   await undo.tap();
   await expect(field('lineHeight')).toHaveValue('6.25');
   await redo.tap();
   await expect(field('lineHeight')).toHaveValue('1.15');

   const slider = panel.locator('input[type=range][data-mp-key=letterSpacing]');
   const client = await context.newCDPSession(page);
   const box = await slider.boundingBox();
   const touch = (type, fraction) => client.send('Input.dispatchTouchEvent', {
    type, touchPoints: fraction === undefined ? [] : [{ x: Math.round(box.x + box.width * fraction), y: Math.round(box.y + box.height / 2) }],
   });
   await touch('touchStart', .50);
   await touch('touchMove', .72);
   await expect(field('letterSpacing')).not.toHaveValue('0');
   await touch('touchCancel');
   await expect(field('letterSpacing')).toHaveValue('0');
   await touch('touchStart', .48);
   await touch('touchMove', .63);
   await touch('touchMove', .77);
   await touch('touchEnd');
   await expect(field('letterSpacing')).not.toHaveValue('0');
   await undo.tap();
   await expect(field('letterSpacing')).toHaveValue('0');
   await expect(field('lineHeight')).toHaveValue('1.15');

   await toolbar('size').tap();
   await expect(field('fontSize')).toHaveValue('540.5');
   await exact(field('fontSize'), '36.5');
   await toolbar('spacing').tap();
   await attach(page, info, 'spacing');
   await toolbar('color').tap();
   await action('expand').tap();
   await expect(panel.getByRole('group', { name: 'Сохранённые цвета' }).locator('[data-mp-swatch="#e9b045"]')).toBeVisible();
   await action('colorEdit').tap();
   const hex = panel.locator('[data-mp-hex]');
   await expect(hex).toHaveAttribute('placeholder', 'Разные');
   await expect(field('fillOpacity')).toHaveAttribute('placeholder', 'Разные');
   await exact(hex, '#3964ac');
   await exact(field('fillOpacity'), '42');
   await expect(hex).toHaveValue('#3964ac');
   await expect(field('fillOpacity')).toHaveValue('42');
   const geometryColor = await panel.locator('.mp-rich-color-editor').evaluate(sheet => {
    const body = sheet.querySelector('.mp-body'), fields = body.querySelector('.mp-rich-color-fields');
    const box = selector => fields.querySelector(selector).getBoundingClientRect();
    const plane = box('.mp-color-plane'), hue = box('.mp-hue'), hex = box('[data-mp-hex]');
    const opacity = body.querySelector('.mp-text-number').getBoundingClientRect();
    const root = sheet.closest('#mobileRichText');
    return {
     colorShare: plane.width / (plane.width + box('.mp-color-hue-row').width), planeHeight: plane.height,
     hueHit: hue.height, hexHeight: hex.height, hexWidth: hex.width, pipetteHit: box('.mp-eyedropper').height,
     opacityBelow: opacity.top >= plane.bottom && opacity.top >= hex.bottom,
     horizontalOverflow: [root, root.querySelector('#tools'), sheet, body, fields]
      .filter(node => node.scrollWidth > node.clientWidth)
      .map(node => [node.id || node.className, node.scrollWidth, node.clientWidth]),
     projectDotsInViewport: [...body.querySelectorAll('[aria-label="Цвета проекта"] .mp-color-glyph')]
      .every(dot => dot.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom),
     textHeight: root.querySelector('#source').getBoundingClientRect().height,
     previewHeight: root.querySelector('#preview').getBoundingClientRect().height,
    };
   });
   expect(geometryColor).toMatchObject({
    planeHeight: 112, hueHit: 44, hexHeight: 36, pipetteHit: 44,
    opacityBelow: true, horizontalOverflow: [], projectDotsInViewport: true,
   });
   expect(geometryColor.colorShare).toBeCloseTo(.53);
   expect(geometryColor.hexWidth).toBeGreaterThan(82);
   expect(geometryColor.textHeight).toBeGreaterThan(48);
   expect(geometryColor.previewHeight).toBeGreaterThan(100);
   await attach(page, info, 'color-picker');
   await page.setViewportSize({ width: viewport.width, height: viewport.width === 360 ? 382 : 445 });
   await hex.tap();
   await expect(hex).toBeFocused();
   await expect(hex).toBeInViewport();
   expect((await source(page).boundingBox()).height).toBeGreaterThan(34);
   await attach(page, info, 'color-keyboard');
   await page.setViewportSize({ width: viewport.width, height: 320 });
   await expect(hex).toBeFocused();
   await expect(hex).toBeInViewport();
   await expect(control(page, 'preview')).toBeHidden();
   await page.setViewportSize({ width: viewport.width, height: viewport.width === 360 ? 382 : 445 });
   await action('done').tap();
   await expect(source(page)).not.toBeFocused();
   await highlighted(page).toEqual(['АБВГ']);
   const commits = (await trace(page)).filter(event => event.event === 'commit');
   expect(commits[0]).toMatchObject({ anchor: 0, focus: 4, direction: 'forward' });
   expect(commits.at(-1)).toMatchObject({ anchor: 4, focus: 0, direction: 'backward' });
   expect(await page.evaluate(() => window.sourceFocusCount)).toBe(0);
   const sizes = await source(page).evaluate(host => [...host.querySelectorAll('span')].map(span => parseFloat(getComputedStyle(span).fontSize)));
   expect(sizes[0]).toBeGreaterThan(sizes.at(-1));

   await page.setViewportSize(viewport);
   await expect.poll(() => preview(page)).not.toBe('');
   const confirmedPreview = await preview(page);
   expect(findLayer(await memory(page, template))).toEqual(original);
   await control(page, 'done').tap();
   const updated = findLayer(await exportedDocument(page));
   const { image: png } = await exportPNG(page);
   expect(updated.textAlign).toBe('justify');
   expect(updated).toMatchObject({ fontSize: original.fontSize, textColor: original.textColor });
   expect(updated.paragraphRuns).toEqual(original.paragraphRuns);
   expect(updated.typography).toEqual(original.typography);
   expect(updated.textRuns).toEqual([
    { start: 0, end: 4, style: expect.objectContaining({ fontFamily: 'M221 Test Sans', fontSize: 36.5, fontWeight: '400',
     fontStyle: 'normal', textColor: '#3964ac', fillOpacity: 42, underline: true, strikethrough: true, letterSpacing: 0, lineHeight: 1.15 }) },
    original.textRuns.at(-1),
   ]);
   expect(PNG.sync.read(Buffer.from(confirmedPreview.split(',')[1], 'base64')).data.equals(png.data)).toBe(true);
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
   await rich(page).locator('[data-rich-tool=format]').tap();
   await rich(page).locator('[data-mp-format=bold]').tap();
   await highlighted(page).toEqual(['АБВГ']);
   await rich(page).locator('[data-rich-tool=color]').tap();
   await rich(page).locator('[data-mp-action=colorEdit]').tap();
   const hex = rich(page).locator('[data-mp-hex]');
   await hex.fill('#a52842');
   await hex.press('Enter');
   await rich(page).locator('[data-rich-tool=color]').tap();
   await highlighted(page).toEqual(['АБВГ']);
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
   await expect(source(page)).not.toBeFocused();
   await highlighted(page).toEqual(['АБВГ']);
   expect(await artboard.evaluate(node => node.style.transform)).toBe(pinched);

   await source(page).tap();
   await expect(source(page)).toBeFocused();
   await highlighted(page).toEqual([]);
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
  await expect(rich(page).locator('[data-rich-tool=format]')).toBeDisabled();
  await control(page, 'done').tap();
  await phase(page, 'composing');
  await expect(source(page)).toBeFocused();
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
  const closeDialog = page.locator('#documentCloseDialog');
  await expect(closeDialog).toContainText('Не удалось завершить ввод');
  await closeDialog.getByRole('button', { name: 'Отмена' }).tap();
  await expect(closeDialog).toBeHidden();
  await expect(rich(page)).toBeVisible();
  await expect(tab(page, card)).toHaveCount(1);
  await rich(page).getByRole('button', { name: 'Копировать неподтверждённый текст' }).tap();
  expect(await page.evaluate(() => window.recoveryClipboard)).toBe('Неоднозначная замена');
  await rich(page).getByRole('button', { name: 'Восстановить подтверждённое' }).tap();
  await expect(source(page)).not.toBeFocused();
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

 test('caret formatting keeps base/run scope, supports the eyedropper and publishes only through Done', async ({ page, context }) => {
  const { template } = await setup(page, 'template', '', true);
  await preference(page, 'rich');
  const before = await exportedDocument(page);
  await edit(page);
  const panel = rich(page).locator('#mobilePropertyUI');
  const tool = key => rich(page).locator(`[data-rich-tool=${key}]`);
  const action = key => panel.locator(`[data-mp-action=${key}]`);
  const field = key => panel.locator(`input[type=number][data-mp-key=${key}]`);
  async function number(key, entry) {
   await field(key).fill(entry);
   await field(key).press('Enter');
  }

  await select(page, 2);
  await tool('color').tap();
  await action('expand').tap();
  await panel.locator('[data-mp-swatch="#e9b045"]').tap();
  await action('colorEdit').tap();
  const hex = panel.locator('[data-mp-hex]');
  await expect(hex).toHaveValue('#e9b045');
  await expect(field('fillOpacity')).toHaveAttribute('placeholder', 'Разные');
  const plane = panel.locator('[data-mp-plane]');
  const rect = await plane.boundingBox();
  await page.mouse.move(rect.x + rect.width * .2, rect.y + rect.height * .25);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * .7, rect.y + rect.height * .7, { steps: 4 });
  await page.mouse.up();
  await expect(hex).not.toHaveValue('#e9b045');
  await control(page, 'undo').tap();
  await expect(hex).toHaveValue('#e9b045');
  await hex.tap();
  await expect(hex).toBeFocused();
  await page.evaluate(() => {
   const viewport = window.visualViewport, height = viewport.height;
   let currentHeight = 382;
   Object.defineProperty(viewport, 'height', { configurable: true, get: () => currentHeight });
   viewport.dispatchEvent(new Event('resize'));
   document.querySelector('#mobileRichText [data-mp-hex]').addEventListener('blur', () => {
    currentHeight = height;
    viewport.dispatchEvent(new Event('resize'));
   }, { once: true });
   // Chromium can deliver the whole touch to Undo without synthesizing a click.
   document.querySelector('#mobileRichText #undo').addEventListener('click', event => {
    if (event.isTrusted && event.pointerType === 'touch') event.stopImmediatePropagation();
   }, { capture: true, once: true });
  });
  const compactPlane = await plane.boundingBox();
  const client = await context.newCDPSession(page);
  const touch = (type, fraction) => client.send('Input.dispatchTouchEvent', {
   type, touchPoints: fraction === undefined ? [] : [
    { x: Math.round(compactPlane.x + compactPlane.width * fraction), y: Math.round(compactPlane.y + compactPlane.height * .45) },
   ],
  });
  await touch('touchStart', .25);
  await expect(hex).not.toBeFocused();
  expect((await rich(page).boundingBox()).height).toBe(382);
  await touch('touchMove', .6);
  await touch('touchEnd');
  expect((await rich(page).boundingBox()).height).toBe(844);
  await expect(hex).not.toHaveValue('#e9b045');
  await control(page, 'undo').tap();
  await expect(hex).toHaveValue('#e9b045');
  await expect(source(page).locator(':scope > div').first()).toHaveCSS('color', 'rgb(233, 176, 69)');
  await expect(control(page, 'redo')).toBeEnabled();
  await expect(hex).not.toBeFocused();
  await expect(source(page)).not.toBeFocused();
  await panel.getByRole('button', { name: 'Пипетка' }).tap();
  await expect(rich(page)).toHaveAttribute('data-picking', '');
  const viewport = await control(page, 'preview-viewport').boundingBox();
  const point = [Math.round(viewport.x + viewport.width * .52), Math.round(viewport.y + viewport.height * .48)];
  const sampled = await control(page, 'card').evaluate((canvas, [px, py]) => {
   const box = canvas.getBoundingClientRect();
   const x = Math.floor((px - box.left) * canvas.width / box.width);
   const y = Math.floor((py - box.top) * canvas.height / box.height);
   const rgb = canvas.getContext('2d').getImageData(x, y, 1, 1).data;
   return '#' + [...rgb.slice(0, 3)].map(n => n.toString(16).padStart(2, '0')).join('');
  }, point);
  await page.touchscreen.tap(...point);
  await expect(hex).toHaveValue(sampled);
  await number('fillOpacity', '64');
  const stale = await field('fillOpacity').elementHandle();
  await tool('format').tap();
  await panel.locator('[data-mp-format=bold]').tap();
  await panel.locator('[data-mp-format=center]').tap();
  expect(findLayer(await memory(page, template))).toEqual(findLayer(before));
  const history = (await trace(page)).filter(entry => ['commit', 'undo', 'redo'].includes(entry.event));
  expect(history.slice(0, 6).map(entry => [entry.event, entry.history])).toEqual([
   ['commit', 1], ['commit', 2], ['undo', 1], ['commit', 2], ['undo', 1], ['commit', 2],
  ]);
  await control(page, 'layer-button').tap();
  await control(page, 'text-layers').getByRole('button', { name: 'Подпись', exact: true }).tap();
  await expect(source(page)).toBeFocused();
  await expect.poll(() => value(page)).toBe('Мастерская');
  await tool('size').tap();
  await number('fontSize', '31.25');

  // Events from a first layer's discarded controls cannot update the second.
  await stale.evaluate(input => {
   input.value = 80;
   input.dispatchEvent(new Event('input', { bubbles: true }));
   input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await control(page, 'done').tap();
  const result = await exportedDocument(page);
  const first = findLayer(result), second = findLayer(result, 'Подпись');
  expect(first).toMatchObject({ textAlign: 'center', textColor: sampled, fillOpacity: 64, fontWeight: '700' });
  const expectedRuns = structuredClone(findLayer(before).textRuns);
  delete expectedRuns[0].style.fillOpacity;
  expect(first.textRuns).toEqual(expectedRuns);
  expect(second).toMatchObject({ fontSize: 31.25, autoFontSize: false });
  await page.locator('#undoBtn').tap();
  expect(findLayer(await exportedDocument(page), 'Подпись').autoFontSize).toBe(true);
  await page.locator('#redoBtn').tap();
  expect(findLayer(await exportedDocument(page), 'Подпись').fontSize).toBe(31.25);
  await edit(page);
  await tool('size').tap();
  await number('fontSize', '72');
  await control(page, 'more-button').tap();
  await rich(page).getByRole('button', { name: 'Отменить правку', exact: true }).tap();
  expect(findLayer(await exportedDocument(page))).toEqual(first);
 });

 test('clipboard scope, stale reads, Back and first touch after viewport shrink', async ({ page, context }) => {
  await setup(page);
  await preference(page, 'rich');
  await edit(page);
  await expect(source(page)).toBeFocused();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => {
   window.readClipboard = navigator.clipboard.readText.bind(navigator.clipboard);
   Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  });
  await select(page, 4, 0);
  await clipboard(page, 'copy');
  await expect(control(page, 'clipboard-feedback')).toHaveText('Скопировано');
  expect(await page.evaluate(() => window.readClipboard())).toBe('АБВГ');
  await expect(source(page)).not.toBeFocused();
  await highlighted(page).toEqual(['АБВГ']);
  await page.evaluate(() => {
   const result = 'первая\n👩‍💻';
   window.clipboardMock = { writes: [], defer: false };
   Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    readText: () => clipboardMock.defer ? new Promise(resolve => { clipboardMock.release = resolve; }) : Promise.resolve(result),
    writeText: async text => { clipboardMock.writes.push(text); },
   } });
  });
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
  await highlighted(page).toEqual([initial.replaceAll('\n', '')]);
  await expect(source(page)).not.toBeFocused();

  await page.evaluate(() => {
   const clipboard = navigator.clipboard;
   window.workingClipboard = clipboard;
   Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    ...clipboard,
    writeText: async () => { throw new DOMException('Denied', 'NotAllowedError'); },
   } });
  });
  await clipboard(page, 'cut');
  await expect(control(page, 'clipboard-feedback')).toContainText('Буфер недоступен');
  expect(await value(page)).toBe(initial);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: window.workingClipboard }));

  await page.evaluate(() => { clipboardMock.defer = true; });
  await clipboard(page, 'paste');
  await source(page).tap();
  await select(page, 1);
  await page.evaluate(() => clipboardMock.release('ЧУЖАЯ ПОЗИЦИЯ'));
  await expect(control(page, 'clipboard-feedback')).toContainText('Позиция ввода изменилась');
  expect(await value(page)).toBe(initial);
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
  await select(page, 6, 0);
  const button = rich(page).locator('[data-rich-tool=format]');
  const box = await button.boundingBox();
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await expect(source(page)).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(source(page)).not.toBeFocused();
  expect((await rich(page).boundingBox()).height).toBe(844);
  await highlighted(page).toEqual(['Мастер']);
  await rich(page).locator('[data-mp-format=bold]').tap();
  await control(page, 'undo').tap();
  await control(page, 'redo').tap();
  await page.evaluate(() => history.back());
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(source(page)).not.toBeFocused();

  await control(page, 'full').tap();
  await mode(page, 'full');
  await page.evaluate(() => history.back());
  await mode(page, 'combined');
  await expect(source(page)).not.toBeFocused();
  await highlighted(page).toEqual(['Мастер']);
  await control(page, 'more-button').tap();
  await rich(page).locator('[data-source-background=dark]').tap();
  await expect(source(page)).not.toBeFocused();
  await highlighted(page).toEqual(['Мастер']);
  await source(page).tap();
  await expect(source(page)).toBeFocused();
  expect(await selection(page)).toEqual([10, 10]);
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
   await source(page).tap();
   await select(page, length);
   for (let i = 0; i < 12; i++) {
    await page.keyboard.insertText('я');
    await idle();
   }
   await select(page, 4, 0);
   await control(page, 'zoom-in').tap();
   await control(page, 'more-button').tap();
   await rich(page).locator('[data-source-background=dark]').tap();
   await idle();
   const events = await trace(page);
   const frames = events.filter(event => event.event === 'preview').slice(initialFrames);
   expect(frames).toHaveLength(12);
   if (extra) {
    const scroll = await source(page).evaluate(host => { host.scrollTop = 500; return host.scrollTop; });
    expect(scroll).toBe(500);
    await rich(page).locator('[data-rich-tool=format]').tap();
    await rich(page).locator('[data-mp-format=bold]').tap();
    await control(page, 'undo').tap();
    await control(page, 'redo').tap();
    expect(await source(page).evaluate(host => host.scrollTop)).toBe(scroll);
    await highlighted(page).toEqual(['АБВГ']);
   }
   const percentile = (values, p) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1];
   const stats = key => [percentile(frames.map(frame => frame[key]), .5), percentile(frames.map(frame => frame[key]), .95)];
   console.log('M2.2.1', JSON.stringify({ length, paintMs: stats('paintMs'), queuedToPaintMs: stats('queuedToPaintMs') }));
   await control(page, 'more-button').tap();
   await rich(page).getByRole('button', { name: 'Отменить правку' }).tap();
  }
 });
});

test.describe('M3 editor switching', () => {
 test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: android });

 test('keeps drafts with their owners until Done or explicit cancel', async ({ page }) => {
  const { template } = await setup(page);
  await preference(page, 'classic');
  await edit(page);
  const classic = page.locator('#inlineText');
  const confirmed = initial + 'Классический';
  await classic.fill(confirmed);
  const settings = await openEditorSettings(page);
  await expect(settings.getByRole('radio')).toHaveCount(2);
  await expect(settings.locator('[value=rich]')).toBeDisabled();
  await expect(settings.getByRole('status')).toContainText('Завершите текущую правку');
  await page.locator('#compactMenuClose').tap();
  await expect(classic).toBeVisible();
  await expect(classic).toHaveValue(confirmed);
  expect(await storedPreference(page)).toBe('classic');
  await page.locator('#mobileConfirm').tap();
  const saved = await exportedDocument(page);
  expect(findLayer(saved).text).toBe(confirmed);

  await preference(page, 'rich');
  await edit(page);
  expect(await value(page)).toBe(confirmed);
  await select(page, confirmed.length);
  await page.keyboard.insertText(' Черновик');
  await page.locator('#documentTabsMenuSettings').dispatchEvent('click');
  await expect(settings).toBeHidden();
  expect(await storedPreference(page)).toBe('rich');
  expect(await value(page)).toBe(confirmed + ' Черновик');
  await expect.poll(async () => (await memory(page, template)).elements).toEqual(saved.elements);
  await control(page, 'more-button').tap();
  await rich(page).getByRole('button', { name: 'Отменить правку' }).tap();
  await preference(page, 'classic');
  await edit(page);
  await expect(classic).toHaveValue(confirmed);
  await page.locator('#mobileConfirm').tap();
  expect((await exportedDocument(page)).elements).toEqual(saved.elements);
 });

 test('uses classic for unknown preference or failed storage reads and reports failed writes', async ({ page }) => {
  const releaseDefault = await expectedDefault();
  const { template } = await setup(page);
  await page.evaluate(key => localStorage.setItem(key, 'unrecognized'), preferenceKey);
  await edit(page);
  await expect(page.locator('#inlineText')).toBeFocused();
  await page.locator('#mobileConfirm').tap();
  expect(await storedPreference(page)).toBe('unrecognized');
  await page.evaluate(key => {
   const { getItem, setItem } = Storage.prototype;
   localStorage.removeItem(key);
   Storage.prototype.getItem = function (name) {
    if (name === key && window.denyEditorPreferenceRead) throw new DOMException('Denied', 'SecurityError');
    return getItem.call(this, name);
   };
   Storage.prototype.setItem = function (name, value) {
    if (name === key) throw new DOMException('Denied', 'QuotaExceededError');
    return setItem.call(this, name, value);
   };
   window.denyEditorPreferenceRead = true;
  }, preferenceKey);
  await edit(page);
  await expect(page.locator('#inlineText')).toBeFocused();
  await page.locator('#mobileConfirm').tap();
  await page.evaluate(() => { window.denyEditorPreferenceRead = false; });
  const settings = await openEditorSettings(page);
  await settings.locator(`[value=${releaseDefault === 'classic' ? 'rich' : 'classic'}]`).tap();
  await expect(settings.getByRole('status')).toHaveText('Не удалось сохранить настройку в браузере.');
  await expect(settings.locator(`[value=${releaseDefault}]`)).toBeChecked();
  expect(await storedPreference(page)).toBeNull();
  await page.locator('#compactMenuClose').tap();
  expect((await exportedDocument(page)).elements).toEqual(template.elements);
 });

 test('opens the selected editor for a newly created text layer', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'M3 new layer');
  await preference(page, 'rich');
  await page.locator('#mobilePrimary [data-mobile=text]').tap();
  await page.locator('#mobileContext [data-mobile=edit]').tap();
  await expect(source(page)).toBeFocused();
  const text = 'Новая строка 👩‍💻';
  await select(page, (await value(page)).length, 0);
  await page.keyboard.insertText(text);
  await control(page, 'done').tap();
  const saved = await exportedDocument(page);
  expect(saved.elements).toHaveLength(1);
  expect(saved.elements[0].text).toBe(text);
  await preference(page, 'classic');
  await page.locator('#mobileContext [data-mobile=edit]').tap();
  await expect(page.locator('#inlineText')).toHaveValue(text);
 });
});

const androidFirefox = 'Mozilla/5.0 (Android 14; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0';
test.describe('M3 Android Firefox admission (UA emulation)', () => {
 test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: androidFirefox });

 test('admitted Firefox profile follows the default and preserves explicit classic', async ({ page }) => {
  const releaseDefault = await expectedDefault();
  const { template } = await setup(page);
  const settings = await openEditorSettings(page);
  await expect(settings.locator('[value=rich]')).toBeEnabled();
  await expect(settings.locator(`[value=${releaseDefault}]`)).toBeChecked();
  await page.locator('#compactMenuClose').tap();
  await edit(page);
  if (releaseDefault === 'rich') {
   await expect(source(page)).toBeFocused();
   await control(page, 'done').tap();
  } else {
   await expect(page.locator('#inlineText')).toBeFocused();
   await page.locator('#mobileConfirm').tap();
  }
  expect(await storedPreference(page)).toBeNull();
  await preference(page, 'classic');
  await openHome(page);
  await openLibraryDocument(page, template.id);
  await edit(page);
  await expect(page.locator('#inlineText')).toBeFocused();
  await expect(rich(page)).toHaveCount(0);
  await page.locator('#mobileConfirm').tap();
  await preference(page, 'rich');
  await edit(page);
  await expect(source(page)).toBeFocused();
  await control(page, 'done').tap();
  expect((await exportedDocument(page)).elements).toEqual(template.elements);
 });

 test('Firefox profile without required input API stays on classic', async ({ page }) => {
  await page.addInitScript(() => { delete InputEvent.prototype.getTargetRanges; });
  await setup(page);
  const settings = await openEditorSettings(page);
  await expect(settings.locator('[value=rich]')).toBeDisabled();
  await page.locator('#compactMenuClose').tap();
  await page.evaluate(key => localStorage.setItem(key, 'rich'), preferenceKey);
  await edit(page);
  await expect(page.locator('#inlineText')).toBeFocused();
  await expect(rich(page)).toHaveCount(0);
 });
});

for (const [family, options] of [
 ['Edge', { userAgent: android + ' EdgA/141.0.0.0' }],
 ['Android WebView', { userAgent: android.replace('Pixel 7)', 'Pixel 7; wv)').replace('Chrome/', 'Version/4.0 Chrome/') }],
 ['missing input API', {}],
 ['unverified Chromium brand', {}],
]) test.describe('M3 ineligible ' + family, () => {
 test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: android, ...options });

 test('uses the existing mobile editor with no preference and with explicit rich', async ({ page }) => {
  if (family === 'missing input API') await page.addInitScript(() => { delete InputEvent.prototype.getTargetRanges; });
  if (family === 'unverified Chromium brand') await emulateAndroidBrowserBrand(page, android, 'Chromium');
  await setup(page);
  const settings = await openEditorSettings(page);
  await expect(settings.locator('[value=rich]')).toBeDisabled();
  await page.locator('#compactMenuClose').tap();
  await edit(page);
  await expect(page.locator('#inlineText')).toBeFocused();
  await page.locator('#mobileConfirm').tap();
  await page.evaluate(key => localStorage.setItem(key, 'rich'), preferenceKey);
  await edit(page);
  await expect(page.locator('#inlineText')).toBeFocused();
  await expect(rich(page)).toHaveCount(0);
  expect(await storedPreference(page)).toBe('rich');
 });
});

test('M3 desktop WYSIWYG stays active with a stored Android preference', async ({ page }) => {
 await page.addInitScript(key => localStorage.setItem(key, 'rich'), preferenceKey);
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
 test('M3 the Android preference does not enable the rich editor on iOS', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, 'rich'), preferenceKey);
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

const appearanceTools = page => {
 const panel = rich(page).locator('#mobilePropertyUI');
 const toolbar = name => rich(page).locator(`[data-rich-tool=${name}]`);
 const action = name => panel.locator(`[data-mp-action=${name}]`);
 const undo = control(page, 'undo'), redo = control(page, 'redo');
 const exact = async (input, entry) => {
  await input.tap();
  await expect(input).toBeFocused();
  await input.fill(entry);
  await input.press('Enter');
  await expect(source(page)).not.toBeFocused();
 };
 const field = (attribute, key) => panel.locator(`input[type=number][${attribute}="${key}"]`);
 const choose = (key, value) => panel.locator(`[data-mp-paint-key="${key}"][data-mp-paint-value="${value}"]`);
 const reopen = async (anchor, focus = anchor) => { await source(page).tap(); await select(page, anchor, focus); };
 return { panel, toolbar, action, undo, redo, exact, field, choose, reopen };
};

async function dragControl(context, page, locator, move, cancel = false) {
 const client = await context.newCDPSession(page);
 const box = await locator.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
 const send = (type, fraction) => client.send('Input.dispatchTouchEvent', {
  type, touchPoints: fraction === undefined ? [] : [{ x: Math.round(x + move * fraction), y: Math.round(y) }],
 });
 try {
  await send('touchStart', 0);
  await send('touchMove', .6);
  await send('touchMove', 1);
  await send(cancel ? 'touchCancel' : 'touchEnd');
 } finally { await client.detach(); }
}

for (const viewport of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
 test.describe('M2.2.3 Android ' + viewport.width, () => {
  test.use({ viewport, hasTouch: true, isMobile: true, userAgent: android });
  test.setTimeout(75_000);

  test('horizontal toolbar and compact palettes route colors on the first tap', async ({page,context},info)=>{
   const colors=['#ffffff','#000000','#25252a',...Array.from({length:15},(_,i)=>
    '#'+(0x346080+i*0x070405).toString(16).padStart(6,'0'))];
   const lastColor=colors.at(-1),selectedColor='#25252a';
   const {template}=await setup(page,'template','',true,{
    projectColors:colors,palette:['#ffffff','#000000','#122348','#ffe012'],
    layer:{effects:[{id:'m2231-shadow',type:'dropShadow',color:'#122348',opacity:55},
     {id:'m2231-glitch',type:'textGlitch',color:'#ff0000',color2:'#0000ff',opacity:75}]},
   });
   const original=findLayer(await exportedDocument(page));
   await preference(page,'rich');
   await edit(page);
   const {panel,toolbar,action,undo,redo,exact,field,reopen}=appearanceTools(page);
   const strip=control(page,'tools').locator('.rich-tool-strip'),done=control(page,'done');
   const doneAt=await done.boundingBox();
   const scroll=()=>strip.evaluate(node=>node.scrollLeft);
   expect(await strip.locator('button').evaluateAll(nodes=>nodes.map(node=>[
    node.dataset.richTool,node.offsetWidth,node.offsetHeight,node.offsetTop,
   ]))).toEqual(['font','size','color','format','spacing','stroke','opacity','effects']
    .map(name=>[name,44,44,Math.round(doneAt.y)]));
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(viewport.width);
   await select(page,4,0);
   await expect(source(page)).toBeFocused();
   await attach(page,info,'toolbar-start');
   await dragControl(context,page,strip,-130);
   await expect.poll(scroll).toBeGreaterThan(35);
   await expect(panel).not.toHaveClass(/mp-open/);
   await expect(source(page)).toBeFocused();
   expect(await done.boundingBox()).toEqual(doneAt);
   await toolbar('opacity').tap();
   await expect(panel.getByRole('dialog',{name:'Прозрачность'})).toBeVisible();
   await expect(source(page)).not.toBeFocused();
   await expect(toolbar('opacity')).toHaveAttribute('aria-expanded','true');
   const alpha=field('data-mp-key','fillOpacity');
   await expect(alpha).toHaveAttribute('placeholder','Разные');
   await expect(panel.locator('[data-mp-fill-alpha-scope]')).toHaveText('Выделение · Разные');
   await attach(page,info,'toolbar-end-opacity');
   const activeScroll=await scroll();
   await exact(alpha,'64');
   await undo.tap();
   await expect(alpha).toHaveAttribute('placeholder','Разные');
   await redo.tap();
   await expect(alpha).toHaveValue('64');
   expect(await scroll()).toBe(activeScroll);
   expect((await done.boundingBox()).x).toBe(doneAt.x);
   await expect(undo).toBeEnabled();

   const hex=panel.locator('[data-mp-hex]'), project=panel.getByRole('group',{name:'Цвета проекта'});
   const saved=panel.getByRole('group',{name:'Сохранённые цвета'});
   const swatch=(group,color)=>group.locator(`[data-mp-swatch="${color}"]`);
   let geometry;
   async function capturePicker(name){
    await expect(source(page)).not.toBeFocused();
    const actual=await panel.locator('.mp-rich-color-fields').evaluate(el=>{
     const size=selector=>{
      const {width,height}=el.querySelector(selector).getBoundingClientRect();
      return [width,height];
     };
     return {fields:size('.mp-color-plane'),hue:size('.mp-hue'),cursor:size('.mp-color-cursor'),
      hex:size('[data-mp-hex]'),sample:size('.mp-color-preview'),pipette:size('.mp-eyedropper')};
    });
    if(!geometry)geometry=actual;
    else expect(actual).toEqual(geometry);
    expect(actual.fields[1]).toBe(112);
    expect(actual.hue[1]).toBe(44);
    expect(actual.hue[0]).toBeGreaterThan(80);
    expect(actual.cursor).toEqual([17,17]);
    await expect(project).toBeVisible();
    await expect(saved).toBeVisible();
    expect(await project.evaluate(el=>{
     const dots=[...el.querySelectorAll('.mp-color-glyph')].map(dot=>[
      dot.offsetWidth,dot.offsetHeight,getComputedStyle(dot).borderRadius,getComputedStyle(dot).borderTopWidth,
     ]);
     return {allRound:dots.every(dot=>dot.join() === '28,28,50%,1px'),overflow:el.scrollWidth>el.clientWidth,
      full:el.clientWidth>el.closest('.mp-body').clientWidth-30};
    })).toEqual({allRound:true,overflow:true,full:true});
    const shot=PNG.sync.read(await readFile(await attach(page,info,name)));
    const hue=await panel.locator('.mp-hue').boundingBox();
    const y=Math.round(hue.y+hue.height/2);
    let coloredPixels=0;
    for(let x=Math.ceil(hue.x);x<Math.floor(hue.x+hue.width);x++){
     const [r,g,b]=shot.data.subarray(4*(y*shot.width+x),4*(y*shot.width+x)+3);
     if(Math.max(r,g,b)-Math.min(r,g,b)>130)coloredPixels++;
    }
    expect(coloredPixels).toBeGreaterThan(hue.width/2);
   }

   await toolbar('color').tap();
   await action('colorEdit').tap();
   await capturePicker('solid-color');
   const hexBefore=await hex.inputValue();
   await dragControl(context,page,project,-135);
   await expect.poll(()=>project.evaluate(el=>el.scrollLeft)).toBeGreaterThan(25);
   expect(await hex.inputValue()).toBe(hexBefore);
   const last=swatch(project,lastColor);
   await last.scrollIntoViewIfNeeded();
   await last.tap();
   await expect(last).toHaveAttribute('aria-pressed','true');
   await expect(hex).toHaveValue(lastColor);
   await attach(page,info,'project-colors-scrolled');
   await undo.tap();
   await expect(hex).toHaveValue(hexBefore);
   await redo.tap();
   await expect(hex).toHaveValue(lastColor);
   await highlighted(page).toEqual(['АБВГ']);

   await toolbar('stroke').tap();
   await panel.locator('[data-mp-paint-color]').tap();
   await capturePicker('stroke-color');
   await swatch(project,selectedColor).tap();
   await expect(hex).toHaveValue(selectedColor.toUpperCase());
   await expect(swatch(project,selectedColor)).toHaveAttribute('aria-pressed','true');
   await action('back').tap();
   await expect(panel.locator('[data-mp-paint-color] .mp-list-swatch')).toHaveCSS('background-color','rgb(37, 37, 42)');

   await toolbar('effects').tap();
   await panel.locator('[data-mp-effect-instance=m2231-shadow]').tap();
   await panel.locator('[data-mp-fx-pick]').tap();
   await capturePicker('effect-primary-color');
   await swatch(project,'#ffffff').tap();
   await expect(hex).toHaveValue('#FFFFFF');
   await action('back').tap();
   await action('back').tap();
   await panel.locator('[data-mp-effect-instance=m2231-glitch]').tap();
   await panel.locator('[data-mp-fx-pick][data-mp-color-key=color2]').tap();
   await capturePicker('effect-secondary-color');
   await swatch(project,'#000000').tap();
   await expect(hex).toHaveValue('#000000');

   await reopen(4);
   await toolbar('color').tap();
   await action('expand').tap();
   await action('gradientSettings').tap();
   await panel.locator('[data-mp-fill-mode=gradient]').tap();
   await action('stopColor').tap();
   await capturePicker('gradient-point-color');
   await swatch(saved,'#ffe012').tap();
   await expect(hex).toHaveValue('#FFE012');
   await reopen(4,0);
   await toolbar('opacity').tap();
   await expect(alpha).toBeDisabled();
   await expect(panel.locator('[data-mp-fill-alpha-scope]')).toContainText('Снимите выделение');
   await expect(field('data-mp-key','opacity')).toBeEnabled();
   expect(findLayer(await memory(page,template))).toEqual(original);
   await done.tap();
   const actual=findLayer(await exportedDocument(page));
   expect(actual.effects.find(effect=>effect.id==='m2231-shadow').color).toBe('#ffffff');
   expect(actual.effects.find(effect=>effect.id==='m2231-glitch')).toMatchObject({color:'#ff0000',color2:'#000000'});
   expect(actual.gradientStops[0].color.toLowerCase()).toBe('#ffe012');
   expect(actual.textRuns.filter(run=>run.end<=4)).toEqual(expect.arrayContaining([
    expect.objectContaining({style:expect.objectContaining({fillOpacity:64,stroke:'#25252a'})}),
   ]));
  });

  test('mixed autofit, stroke, separate alpha, gradient editing, one-step gestures and PNG parity', async ({ page, context }, info) => {
   const { template } = await setup(page, 'template', '', true);
   const original = findLayer(await exportedDocument(page));
   await preference(page, 'rich');
   await edit(page);
   const { panel, toolbar, action, undo, redo, exact, field, choose, reopen } = appearanceTools(page);
   const auto = panel.locator('[data-text-auto-font]'), size = field('data-mp-key','fontSize');
   const fontSizes = () => source(page).evaluate(host =>
    [...host.querySelector('div').children].map(span => parseFloat(span.style.fontSize)));
   await select(page, 4, 0);
   const [small, large] = await fontSizes();
   await toolbar('size').tap();
   await auto.tap();
   await expect(auto).toBeChecked();
   const [fittedSmall, fittedLarge] = await fontSizes();
   expect(fittedLarge).not.toBe(large);
   expect(fittedSmall / fittedLarge).toBeCloseTo(small / large, 1);
   await highlighted(page).toEqual(['АБВГ']);
   await attach(page, info, 'autofit');
   await reopen(4);
   await page.keyboard.insertText(' расширение строки'.repeat(12));
   expect((await fontSizes()).at(-1)).toBeLessThan(fittedLarge);
   await undo.tap();
   expect(await fontSizes()).toEqual([fittedSmall,fittedLarge]);
   await reopen(4,0);
   await exact(size, '28.5');
   await expect(auto).not.toBeChecked();
   await undo.tap();
   await expect(auto).toBeChecked();
   await redo.tap();
   await expect(auto).not.toBeChecked();

   await reopen(2, 0);
   await toolbar('stroke').tap();
   await choose('strokeEnabled','true').tap();
   const width = field('data-mp-paint-field','strokeWidth');
   await exact(width,'4.5');
   await choose('strokeStyle','dashed').tap();
   await exact(field('data-mp-paint-field','strokeOpacity'),'63');
   await panel.locator('[data-mp-paint-color]').tap();
   await exact(panel.locator('[data-mp-hex]'),'#e53951');
   await action('back').tap();
   const ink = () => source(page).evaluate(host => [...host.firstElementChild.children].map(node => node.style.webkitTextStroke));
   expect((await ink())[0]).toContain('229, 57, 81');
   expect((await ink()).at(-1)).toBe('');
   await reopen(4, 0);
   await expect(width).toHaveAttribute('placeholder','—');
   await expect(panel.locator('[data-mp-paint-row=strokeWidth] small')).toHaveText('Разные');
   await highlighted(page).toEqual([]);
   await attach(page, info, 'stroke');
   await toolbar('opacity').tap();
   await exact(field('data-mp-key','fillOpacity'),'48');
   await exact(field('data-mp-key','opacity'),'0');
   await expect(source(page)).toContainText('АБВГ');
   await expect(source(page)).not.toHaveCSS('opacity','0');
   await undo.tap();
   await expect(field('data-mp-key','opacity')).toHaveValue('100');
   await exact(field('data-mp-key','opacity'),'74');
   await attach(page, info, 'opacity');

   await toolbar('color').tap();
   await action('expand').tap();
   await action('gradientSettings').tap();
   await expect(panel.locator('[data-mp-gradient-scope]')).toContainText('Снимите выделение');
   await expect(panel.locator('[data-mp-fill-mode=gradient]')).toBeDisabled();
   await reopen(4);
   await panel.locator('[data-mp-fill-mode=gradient]').tap();
   await expect(panel.locator('[data-mp-fill-mode=gradient]')).toHaveAttribute('aria-pressed','true');
   for (const direction of ['0','45','135','90','radial']) {
    await panel.locator(`[data-mp-gradient-style="${direction}"]`).tap();
    await expect(panel.locator(`[data-mp-gradient-style="${direction}"]`)).toHaveAttribute('aria-pressed','true');
   }
   await action('addStop').tap();
   await expect(panel.locator('[data-mp-gradient-stop]')).toHaveCount(3);
   await action('addStop').tap();
   await action('removeStop').tap();
   await expect(panel.locator('[data-mp-gradient-stop]')).toHaveCount(3);
   const stop = panel.locator('[data-mp-gradient-stop]').nth(1);
   const stopId = await stop.getAttribute('data-mp-gradient-stop');
   await panel.locator('[data-mp-gradient-select]').selectOption(stopId);
   const point = panel.locator(`[data-mp-gradient-stop="${stopId}"]`);
   const position = field('data-mp-gradient-field','pos');
   await expect(position).toHaveValue('50');
   await dragControl(context,page,point,70,true);
   await expect(position).toHaveValue('50');
   await dragControl(context,page,point,62);
   const moved = Number(await position.inputValue());
   expect(moved).toBeGreaterThan(55);
   await undo.tap();
   await expect(position).toHaveValue('50');
   await redo.tap();
   await expect(position).toHaveValue(String(moved));
   await exact(position,'61.5');
   await exact(field('data-mp-gradient-field','alpha'),'36');
   await exact(field('data-mp-key','fillOpacity'),'82');
   await panel.locator('summary').tap();
   await exact(field('data-mp-gradient-field','startX'),'44');
   await panel.locator('summary').tap();
   await panel.locator('.mp-body').evaluate(node => { node.scrollTop = 0; });
   await attach(page, info, 'gradient');
   await action('stopColor').tap();
   const hex = panel.locator('[data-mp-hex]');
   await panel.getByRole('group',{name:'Сохранённые цвета'}).locator('[data-mp-swatch="#e9b045"]').tap();
   await expect(hex).toHaveValue('#E9B045');
   await action('eyedropper').tap();
   const previewBounds = await control(page,'card').boundingBox();
   await page.touchscreen.tap(Math.round(previewBounds.x + previewBounds.width / 2), Math.round(previewBounds.y + previewBounds.height / 2));
   await expect(rich(page)).not.toHaveAttribute('data-picking','');
   await exact(hex,'#265db4');
   await expect(hex).toHaveValue('#265DB4');
   await page.setViewportSize({ width: viewport.width, height: viewport.width === 360 ? 382 : 445 });
   await hex.tap();
   await expect(hex).toBeFocused();
   await expect(hex).toBeInViewport();
   expect((await panel.locator('.mp-color-plane').boundingBox()).height).toBe(112);
   expect((await source(page).boundingBox()).height).toBeGreaterThan(32);
   await attach(page, info, 'gradient-color-keyboard');
   await hex.fill('#719bc3');
   await undo.tap();
   await expect(hex).toHaveValue('#265DB4');
   await expect(hex).not.toBeFocused();
   await page.setViewportSize(viewport);
   await action('back').tap();
   await panel.locator('[data-mp-fill-mode=solid]').tap();
   await expect(panel.locator('[data-mp-fill-mode=solid]')).toHaveAttribute('aria-pressed','true');
   await undo.tap();
   await expect(panel.locator('[data-mp-fill-mode=gradient]')).toHaveAttribute('aria-pressed','true');
   await toolbar('effects').tap();
   await attach(page, info, 'effects');
   await panel.locator('[data-mp-effect=dropShadow]').tap();
   await exact(field('data-mp-effect-key','x'),'12.5');
   await attach(page, info, 'effect-settings');
   await panel.locator('[data-mp-fx-pick]').tap();
   await exact(panel.locator('[data-mp-hex]'),'#972962');
   await exact(panel.locator('input[type=number][data-mp-effect-alpha]'),'51');
   await attach(page, info, 'effect-color');

   const confirmedPreview = await preview(page);
   expect(findLayer(await memory(page,template))).toEqual(original);
   await control(page,'done').tap();
   const updated = findLayer(await exportedDocument(page));
   expect(updated).toMatchObject({
    autoFontSize:false, textRunsBaseFontSize:original.fontSize, fillType:'gradient', gradientMode:'radial',
    opacity:74, fillOpacity:82, gradientStart:{x:.44},
   });
   expect(updated.gradientStops.find(entry=>entry.id===stopId)).toMatchObject({pos:61.5,alpha:36,color:'#265db4'});
   expect(updated.effects).toEqual([expect.objectContaining({type:'dropShadow',x:12.5,color:'#972962',opacity:51})]);
   expect(updated.textRuns).toEqual(expect.arrayContaining([expect.objectContaining({start:0,end:2,
    style:expect.objectContaining({stroke:'#e53951',strokeWidth:4.5,strokeOpacity:63,strokeStyle:'dashed',fillOpacity:48})})]));
   expect(updated.paragraphRuns).toEqual(original.paragraphRuns);
   const { image } = await exportPNG(page);
   expect(PNG.sync.read(Buffer.from(confirmedPreview.split(',')[1],'base64')).data.equals(image.data)).toBe(true);
   await page.reload();
   await openLibraryDocument(page,template.id);
   await edit(page);
   await expect(source(page)).toContainText('АБВГ');
   await expect.poll(() => preview(page)).toBe(confirmedPreview);
   await reopen(4);
   await toolbar('stroke').tap();
   await exact(width,'8');
   await control(page,'done').tap();
   const layerStroke=findLayer(await exportedDocument(page));
   expect(layerStroke.strokeWidth).toBe(8);
   expect(layerStroke.textRuns.every(run=>run.style.strokeWidth===undefined)).toBe(true);
   expect(layerStroke.textRuns[0].style.stroke).toBe('#e53951');
  });
 });
}

test.describe('M2.2.3 existing combinations and supported effects', () => {
 test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: android });
 test.setTimeout(75_000);

 test('instance identity, legacy stops, cancellation, fallback and render cost', async ({ page, context }, info) => {
  const fallbacks = [
   ['Вертикальный',{textMode:'vertical'}], ['Дуга',{mobileArcRadius:65}], ['Кривая',{textMode:'path'}],
   ['Маска',{layerMaskSrc:'data:image/png;base64,AA=='}], ['Наложение',{blendMode:'multiply'}],
   ['Нет заливки',{fillType:'none'}], ['Растровая заливка',{fillType:'image'}], ['Шрифт отсутствует',{fontFamily:'M223 Missing Font'}],
   ['Другой эффект',{effects:[{id:'m223-unknown',type:'unknown'}]}],
  ];
  const layer = {
   fillType:'gradient', fill:'#3f6185', fill2:'#d98155', fillAlpha1:20, fillAlpha2:80, opacity:67,
   strokeWidth:3, strokeStyle:'dotted', strokeOpacity:65, stroke:'#201537',
   effects:[{id:'m223-shadow-a',type:'dropShadow',x:3,y:4,opacity:70,radius:8,color:'#050505'},
    {id:'m223-shadow-b',type:'dropShadow',x:7,y:8,opacity:55,radius:11,color:'#583c8f'},
    {id:'m223-noise',type:'noise',size:2,density:64,amount:30,seed:42,opacity:47}],
  };
  const {template} = await setup(page,'template',' Длинная строка для предпросмотра.'.repeat(190),false,{layer,fallbacks});
  const original = findLayer(await exportedDocument(page));
  await preference(page,'rich');
  await edit(page);
  const {panel,toolbar,action,undo,redo,exact,field,reopen}=appearanceTools(page);
  await control(page,'layer-button').tap();
  for(const [name] of fallbacks)await expect(control(page,'text-layers').getByRole('button',{name:name+' · классический'})).toBeVisible();
  await control(page,'text-layers').locator('[aria-current=true]').tap();
  await select(page,4,0);
  await toolbar('effects').tap();
  await expect(panel.locator('[data-mp-effect]')).toHaveCount(17);
  await attach(page,info,'effects-stack');
  await panel.locator('[data-mp-effect-instance=m223-shadow-b]').tap();
  const x = field('data-mp-effect-key','x');
  await expect(x).toHaveValue('7');
  const range = panel.locator('input[type=range][data-mp-effect-key=x]');
  await dragControl(context,page,range,65,true);
  await expect(x).toHaveValue('7');
  await expect(undo).toBeDisabled();
  await dragControl(context,page,range,45);
  const moved = await x.inputValue();
  expect(moved).not.toBe('7');
  await undo.tap();
  await expect(x).toHaveValue('7');
  await redo.tap();
  await expect(x).toHaveValue(moved);
  await exact(x,'55.5');
  await panel.locator('[data-mp-fx-command=toggle]').tap();
  await expect(panel.getByRole('button',{name:'Включить эффект'})).toBeVisible();
  await undo.tap();
  await expect(panel.getByRole('button',{name:'Отключить эффект'})).toBeVisible();
  await panel.locator('[data-mp-fx-command=reset]').tap();
  await expect(x).toHaveValue('5');
  await undo.tap();
  await expect(x).toHaveValue('55.5');
  await action('back').tap();
  await panel.locator('[data-mp-effect-instance=m223-shadow-a]').tap();
  await expect(x).toHaveValue('3');
  await panel.locator('[data-mp-fx-command=remove]').tap();
  await expect(panel.locator('[data-mp-effect-instance=m223-shadow-a]')).toHaveCount(0);
  await undo.tap();
  await expect(panel.locator('[data-mp-effect-instance=m223-shadow-a]')).toHaveCount(1);

  const iterations = 10;
  await panel.locator('[data-mp-effect-instance=m223-shadow-b]').tap();
  const measured = await trace(page);
  // Reopen the parameter panel after trace. Each confirmed action gets a new paint.
  await toolbar('effects').tap();
  await panel.locator('[data-mp-effect-instance=m223-shadow-b]').tap();
  const settled = async () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  for(let i=0;i<iterations;i++){await exact(x,String(i+22));await settled();}
  const effectTrace = (await trace(page)).filter(e=>e.event==='preview'&&e.ms>measured.at(-1).ms).slice(-iterations);
  await toolbar('effects').tap();
  await panel.locator('[data-mp-effect-instance=m223-shadow-b]').tap();
  const dragStart = await page.evaluate(() => performance.now());
  for(let i=0;i<6;i++){await dragControl(context,page,range,i%2?55:-55);await settled();}
  const sliderTrace = (await trace(page)).filter(e=>e.event==='preview'&&e.ms>dragStart);
  expect(sliderTrace.length).toBeGreaterThanOrEqual(6);
  await reopen(4);
  await toolbar('color').tap();
  await action('colorEdit').tap();
  const gradientPosition=field('data-mp-gradient-field','pos');
  for(let i=0;i<iterations;i++){await exact(gradientPosition,String(i+1));await settled();}
  const gradientTrace=(await trace(page)).filter(e=>e.event==='preview').slice(-iterations);
  await source(page).tap();
  await select(page,4);
  for(let i=0;i<iterations;i++){await page.keyboard.insertText('я');await settled();}
  const inputTrace=(await trace(page)).filter(e=>e.event==='preview').slice(-iterations);
  const idleStart=await page.evaluate(() => performance.now());
  await reopen(4,0);
  await control(page,'more-button').tap();
  await rich(page).locator('[data-source-background=dark]').tap();
  await settled();
  const idleTrace=(await trace(page)).filter(e=>e.event==='preview'&&e.ms>idleStart);
  expect(idleTrace).toHaveLength(0);
  const stats = rows => Object.fromEntries(['paintMs','queuedToPaintMs'].map(key=>{
   const values=rows.map(e=>e[key]).sort((a,b)=>a-b);
   return [key,[values[Math.ceil(values.length*.5)-1],values[Math.ceil(values.length*.95)-1]]];
  }));
  expect(effectTrace).toHaveLength(iterations);
  expect(gradientTrace).toHaveLength(iterations);
  expect(inputTrace).toHaveLength(iterations);
  const result={length:original.text.length,effects:stats(effectTrace),slider:{frames:sliderTrace.length,...stats(sliderTrace)},gradient:stats(gradientTrace),input:stats(inputTrace)};
  console.log('M2.2.3',JSON.stringify(result));
  await info.attach('appearance-performance',{body:JSON.stringify(result,null,2),contentType:'application/json'});

  expect(findLayer(await memory(page,template))).toEqual(original);
  await control(page,'more-button').tap();
  await control(page,'more').getByRole('button',{name:'Отменить правку'}).tap();
  expect(findLayer(await exportedDocument(page))).toEqual(original);
  await edit(page);
  await toolbar('effects').tap();
  await panel.locator('[data-mp-effect-instance=m223-shadow-b]').tap();
  await panel.locator('[data-mp-fx-pick]').tap();
  const oldHex = await panel.locator('[data-mp-hex]').elementHandle();
  await control(page,'layer-button').tap();
  await control(page,'text-layers').getByRole('button',{name:'Подпись'}).tap();
  await oldHex.dispatchEvent('change');
  await expect(source(page)).toContainText('Мастерская');
  await control(page,'done').tap();
  expect(findLayer(await exportedDocument(page))).toEqual(original);
 });
});

test.describe('M2.2.3 effect parameter matrix', () => {
 test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: android });
 test.setTimeout(75_000);

 test('all horizontal effect panels apply through the temporary layer', async ({page}) => {
  const {template}=await setup(page);
  const original=findLayer(await exportedDocument(page));
  await preference(page,'rich');
  await edit(page);
  await select(page,4,0);
  const {panel,toolbar,action,exact,field,undo,redo}=appearanceTools(page);
  await toolbar('effects').tap();
  const specs=[
   ['dropShadow','spread','12'],['innerShadow','y','-16'],['glow','mobileGlow','29'],['background','mobileBackgroundPadding','17'],
   ['gaussianBlur','radius','5.5'],['pixelate','blockSize','8'],['noise','size','3'],['layerBlur','radius','9.5'],
   ['backgroundBlur','surfaceOpacity','62'],['texture','amount','21'],['glass','dispersion','31'],
   ['textGlow','intensity','65'],['textEcho','direction','-35'],['textBackdrop','spread','32'],
   ['textCombine','thickness','16'],['textGlitch','distance','21'],
  ];
  for(const [type,key,value] of specs){
   await panel.locator(`[data-mp-effect="${type}"]`).tap();
   await expect(panel.locator('.mp-effect-settings')).toBeVisible();
   await exact(field('data-mp-effect-key',key),value);
   await expect(field('data-mp-effect-key',key)).toHaveValue(value);
   await action('back').tap();
  }
  await panel.locator('[data-mp-effect=textGlitch]').tap();
  await panel.locator('[data-mp-fx-pick][data-mp-color-key=color2]').tap();
  await exact(panel.locator('[data-mp-hex]'),'#adde52');
  await action('back').tap();
  await action('back').tap();
  await expect(panel.locator('[data-mp-effect-instance][data-mp-effect-type=textGlitch]')).toHaveCount(1);
  await expect(panel.locator('[data-mp-effect-instance][data-mp-effect-type=textCombine]')).toHaveCount(0);
  await panel.locator('[data-mp-effect=none]').tap();
  await expect(panel.locator('[data-mp-effect-instance]')).toHaveCount(0);
  await undo.tap();
  await expect(panel.locator('[data-mp-effect-instance][data-mp-effect-type=textGlitch]')).toHaveCount(1);
  await redo.tap();
  await expect(panel.locator('[data-mp-effect-instance]')).toHaveCount(0);
  await undo.tap();
  await highlighted(page).toEqual(['АБВГ']);
  expect(findLayer(await memory(page,template))).toEqual(original);
  await control(page,'done').tap();
  const layer=findLayer(await exportedDocument(page));
  expect(layer).toMatchObject({mobileGlow:29,mobileBackground:true,mobileBackgroundPadding:17});
  for(const [type,key,value] of specs.slice(0,11).filter(([type])=>!['glow','background'].includes(type)))
   expect(layer.effects.find(effect=>effect.type===type)?.[key]).toBe(Number(value));
  expect(layer.effects.at(-1)).toMatchObject({type:'textGlitch',distance:21,color2:'#adde52'});
 });
});

const listMarkers = page => source(page).locator(':scope > div').evaluateAll(nodes =>
 nodes.map(node => node.dataset.listMarker ?? ''));
const listPanel = page => rich(page).locator('.mp-list-settings');

for (const viewport of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
 test.describe('M2.3.1 Android ' + viewport.width, () => {
  test.use({ viewport, hasTouch: true, isMobile: true, userAgent: android });
  test.setTimeout(75_000);

  test('live markers, compact galleries, mixed scope, gesture history and saved PNG', async ({page,context}, info) => {
   const long = 'Строка, которая переносится по ширине поля. '.repeat(2).trimEnd();
   const lines = [long, 'строчная строка', '9-й пункт', '10-й пункт', '', 'Обычный текст'];
   const text = lines.join('\n'), offsets = lines.map((_, i) => lines.slice(0,i).reduce((sum, line) => sum + line.length + 1, 0));
   const lastColor = '#507fb3';
   const {template} = await setup(page,'template','',false,{
    palette:['#ffffff','#000000',...Array.from({length:12},(_,i) => '#'+(0x456080+i*127).toString(16)),lastColor],
    layer:{text,fontFamily:'Arial',w:280,h:190,fontSize:19,autoFontSize:true,textRuns:[
     {start:0,end:7,style:{fontWeight:'700',fontSize:21}},
     {start:offsets[3],end:offsets[3]+3,style:{strokeWidth:.8,stroke:'#323c69'}},
    ],paragraphRuns:[
     {start:0,style:{listKind:'bullet',listMarker:'◆',listItemSpacing:8}},
     {start:offsets[1],style:{listKind:'bullet',listMarker:'◆',listGap:15}},
     {start:offsets[2],style:{listKind:'ordered',listStart:9}},
     {start:offsets[3],style:{listKind:'ordered'}},
     {start:offsets[4],style:{listKind:'ordered'}},
    ]},
   });
   const original = findLayer(await exportedDocument(page));
   await preference(page,'rich');
   await edit(page);
   const panel=listPanel(page),format=rich(page).locator('[data-rich-tool=format]');
   const actions=key=>panel.locator('[data-mp-action='+key+']');
   const field=(key,type='number')=>panel.locator('input[type='+type+'][data-mp-list-field='+key+']');
   const choose=(key,entry)=>panel.locator('[data-mp-list-key='+key+'][data-mp-list-value="'+entry+'"]');
   const tabTo=key=>panel.locator('[data-mp-list-tab='+key+']');
   const markerAt=index=>source(page).locator(':scope > div').nth(index);
   await expect.poll(()=>listMarkers(page)).toEqual(['◆','◆','9.','10.','11.','']);
   expect(await value(page)).toBe(text);
   expect(await source(page).evaluate(host=>{
    const [bullet,,nine,ten,empty]=host.children;
    const rects = new Range();
    rects.selectNodeContents(bullet.querySelector('span:last-child').firstChild);
    const rows=[...rects.getClientRects()].filter(rect=>rect.width>0);
    const lastRow=rows.filter(rect=>rect.top===rows.at(-1)?.top);
    return {hanging:rows.at(-1)?.top>rows[0]?.top&&Math.abs(Math.min(...lastRow.map(rect=>rect.left))-
     (bullet.getBoundingClientRect().left+parseFloat(getComputedStyle(bullet).paddingLeft)))<1,
     sameColumn:getComputedStyle(nine).paddingLeft===getComputedStyle(ten).paddingLeft&&getComputedStyle(ten).paddingLeft===getComputedStyle(empty).paddingLeft,
     pseudo:getComputedStyle(bullet,'::before').content,empty:empty.innerHTML,markerNodes:host.querySelectorAll('li,[contenteditable=false]').length};
   })).toEqual({hanging:true,sameColumn:true,pseudo:'"◆" / ""',empty:'<br>',markerNodes:0});
   await attach(page,info,'live-bullets-and-numbers');

   await select(page,offsets[5],0);
   await page.evaluate(height=>{
    const viewport=window.visualViewport;
    let current=height;
    Object.defineProperty(viewport,'height',{configurable:true,get:()=>current});
    viewport.dispatchEvent(new Event('resize'));
    document.querySelector('#mobileRichText #source').addEventListener('blur',()=>{
     delete viewport.height;
     viewport.dispatchEvent(new Event('resize'));
    },{once:true});
   }, viewport.width===360?382:445);
   await format.tap();
   await expect(source(page)).not.toBeFocused();
   await expect(rich(page).locator('.mp-format-lists button svg')).toHaveCount(3);
   await expect(rich(page).locator('[data-mp-format=bullet]')).toHaveAttribute('aria-pressed','mixed');
   await rich(page).locator('[data-mp-format=listSettings]').tap();
   await expect(panel.locator('[data-mp-list-target]')).toContainText('Разные');
   await expect(panel.locator('[data-mp-list-mode]:visible')).toHaveCount(2);
   await expect(control(page,'undo')).toBeDisabled();
   await attach(page,info,'list-appearance');
   await panel.locator('[data-mp-list-open=gallery]').tap();
   await expect(panel.locator('[data-mp-list-tabpanel=presets] button')).toHaveCount(33);
   await expect(source(page)).not.toBeFocused();
   await attach(page,info,'standard-markers');
   await choose('listMarker','★').tap();
   await expect.poll(()=>listMarkers(page)).toEqual(['★','★','9.','10.','11.','']);
   await control(page,'undo').tap();
   await expect(markerAt(0)).toHaveAttribute('data-list-marker','◆');
   await control(page,'redo').tap();
   await expect(markerAt(1)).toHaveAttribute('data-list-marker','★');

   await tabTo('custom').tap();
   const custom=panel.locator('[data-mp-list-custom]');
   await custom.fill('ab');
   await expect(panel.locator('[data-mp-list-apply]')).toBeDisabled();
   await custom.fill('👩‍💻');
   await expect(custom).toBeFocused();
   await custom.press('Enter');
   await panel.locator('[data-mp-list-library=add]').tap();
   await expect(panel.locator('[data-mp-list-gallery]')).toContainText('👩‍💻');
   await attach(page,info,'custom-markers');
   await panel.getByRole('button',{name:'Применить маркер 👩‍💻'}).tap();
   await expect(markerAt(1)).toHaveAttribute('data-list-marker','👩‍💻');
   await panel.getByRole('button',{name:'Удалить маркер 👩‍💻'}).tap();
   await expect(panel.locator('[data-mp-list-gallery]')).not.toContainText('👩‍💻');
   await expect(markerAt(0)).toHaveAttribute('data-list-marker','👩‍💻');
   await actions('back').tap();
   await expect(panel.locator('[data-mp-list-open=color]')).toBeDisabled();
   await control(page,'undo').tap();
   await expect(markerAt(0)).toHaveAttribute('data-list-marker','★');

   await tabTo('spacing').tap();
   await expect(field('listGap')).toHaveAttribute('placeholder','—');
   await attach(page,info,'list-spacing');
   const spacing=field('listItemSpacing','range');
   await spacing.scrollIntoViewIfNeeded();
   await dragControl(context,page,spacing,32,true);
   await expect(field('listItemSpacing')).toHaveAttribute('placeholder','—');
   await dragControl(context,page,spacing,32);
   const spaced=await field('listItemSpacing').inputValue();
   expect(Number(spaced)).toBeGreaterThan(0);
   await expect.poll(()=>markerAt(1).evaluate(node=>parseFloat(node.style.marginTop))).toBeGreaterThan(0);
   await control(page,'undo').tap();
   await expect(field('listItemSpacing')).toHaveAttribute('placeholder','—');
   await control(page,'redo').tap();
   await expect(field('listItemSpacing')).toHaveValue(spaced);
   await field('listIndent').fill('24.5');
   await field('listIndent').press('Enter');
   await expect(field('listIndent')).toHaveValue('24.5');
   await tabTo('appearance').tap();
   const oldSize=await markerAt(0).evaluate(node=>parseFloat(getComputedStyle(node,'::before').fontSize));
   await field('listMarkerScale').fill('200');
   await field('listMarkerScale').press('Enter');
   await expect.poll(()=>markerAt(0).evaluate(node=>parseFloat(getComputedStyle(node,'::before').fontSize))).toBeGreaterThan(oldSize);
   await choose('listMarkerScale','auto').tap();

   await panel.locator('[data-mp-list-open=color]').tap();
   await expect(panel.locator('.mp-rich-color-fields')).toBeVisible();
   expect((await panel.locator('.mp-color-plane').boundingBox()).height).toBe(112);
   await attach(page,info,'marker-color-picker');
   const saved=panel.getByRole('group',{name:'Сохранённые цвета'});
   const black=saved.locator('[data-mp-list-value="#000000"]');
   const white=saved.locator('[data-mp-list-value="#ffffff"]');
   const measureSwatch=button=>button.evaluate(node=>{
    const dot=node.firstElementChild,css=getComputedStyle(dot);
    return {width:dot.offsetWidth,height:dot.offsetHeight,radius:css.borderRadius,shadow:css.boxShadow,outline:getComputedStyle(node).outlineStyle};
   });
   const before=await measureSwatch(black);
   await black.tap();
   await expect(black).toHaveAttribute('aria-pressed','true');
   const blackSelected=await measureSwatch(black);
   expect(blackSelected).toMatchObject({width:before.width,height:before.height,radius:'50%',outline:'none'});
   expect(blackSelected.shadow).toBe('rgb(255, 255, 255) 0px 0px 0px 1px inset');
   await white.tap();
   expect(await measureSwatch(white)).toEqual({...blackSelected,shadow:'rgb(0, 0, 0) 0px 0px 0px 1px inset'});
   await attach(page,info,'marker-color-ring');
   await white.focus();
   await page.keyboard.press('Tab');
   await expect(black).toBeFocused();
   await expect(black).toHaveCSS('outline-style','dashed');
   await expect(white).toHaveAttribute('aria-pressed','true');
   const last=saved.locator('[data-mp-list-value="'+lastColor+'"]');
   await last.scrollIntoViewIfNeeded();
   await last.tap();
   await expect(last).toHaveAttribute('aria-pressed','true');
   expect(await saved.evaluate(el=>{
    const last=el.lastElementChild.getBoundingClientRect();
    return last.right<=el.getBoundingClientRect().right && el.scrollLeft>0;
   })).toBe(true);
   const hex=panel.locator('#mp-list-hex');
   await panel.locator('[data-mp-list-eyedropper]').tap();
   await expect(rich(page)).toHaveAttribute('data-picking','');
   const sample=await control(page,'card').evaluate(canvas=>{
    const box=canvas.getBoundingClientRect(),clip=canvas.closest('#preview-viewport').getBoundingClientRect();
    const x=Math.floor((Math.max(box.left,clip.left)+Math.min(box.right,clip.right))/2);
    const y=Math.floor((Math.max(box.top,clip.top)+Math.min(box.bottom,clip.bottom))/2);
    const pixel=canvas.getContext('2d').getImageData(Math.floor((x-box.left)*canvas.width/box.width),
     Math.floor((y-box.top)*canvas.height/box.height),1,1).data;
    return {x,y,color:'#'+Array.from(pixel.slice(0,3),channel=>channel.toString(16).padStart(2,'0')).join('')};
   });
   await page.touchscreen.tap(sample.x,sample.y);
   await expect(hex).toHaveValue(sample.color);
   await expect(rich(page)).not.toHaveAttribute('data-picking','');
   await hex.fill('#bb2030');
   await hex.press('Enter');
   await expect(markerAt(1)).toHaveCSS('--marker-color','#bb2030');
   const plane=panel.locator('.mp-color-plane');
   await plane.scrollIntoViewIfNeeded();
   await dragControl(context,page,plane,28,true);
   await expect(hex).toHaveValue('#bb2030');
   await dragControl(context,page,plane,28);
   await expect(hex).not.toHaveValue('#bb2030');
   await control(page,'undo').tap();
   await expect(hex).toHaveValue('#bb2030');
   await field('listMarkerOpacity').fill('71');
   await field('listMarkerOpacity').press('Enter');
   await expect(markerAt(1)).toHaveCSS('--marker-opacity','0.71');
   await choose('listMarkerOpacity','inherit').tap();
   await expect(markerAt(1)).toHaveCSS('--marker-opacity','1');
   await page.setViewportSize({width:viewport.width,height:viewport.width===360?382:445});
   await hex.scrollIntoViewIfNeeded();
   await hex.tap();
   await expect(hex).toBeFocused();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(viewport.width);
   await attach(page,info,'marker-color-short');
   await page.setViewportSize(viewport);
   await actions('back').tap();

   await panel.locator('[data-mp-list-mode=ordered]').tap();
   await expect(field('listStart')).toHaveAttribute('placeholder','—');
   await attach(page,info,'number-appearance');
   await field('listStart').fill('99');
   await field('listStart').press('Enter');
   await expect.poll(()=>listMarkers(page)).toEqual(['★','★','99.','100.','101.','']);
   await control(page,'undo').tap();
   await expect(markerAt(3)).toHaveAttribute('data-list-marker','10.');
   await control(page,'redo').tap();
   await expect(markerAt(3)).toHaveAttribute('data-list-marker','100.');
   await choose('listStart','auto').tap();
   await expect(markerAt(3)).toHaveAttribute('data-list-marker','2.');
   await control(page,'undo').tap();
   await expect(markerAt(3)).toHaveAttribute('data-list-marker','100.');
   await panel.locator('[data-mp-list-open=gallery]').tap();
   await expect(panel.locator('.mp-list-counters button')).toHaveCount(7);
   await attach(page,info,'numbering-formats');
   await choose('listCounterStyle','decimal-paren').tap();
   await expect(markerAt(3)).toHaveAttribute('data-list-marker','100)');
   await actions('done').tap();
   await expect(source(page)).not.toBeFocused();
   await highlighted(page).not.toEqual([]);
   await expect.poll(()=>preview(page)).not.toBe('');
   const confirmedPreview = await preview(page);
   expect(findLayer(await memory(page,template))).toEqual(original);

   await control(page,'done').tap();
   const savedLayer=findLayer(await exportedDocument(page));
   expect(savedLayer.text).toBe(text);
   expect(savedLayer.textRuns).toEqual(original.textRuns);
   expect(savedLayer.paragraphRuns.slice(0,2).map(run=>run.style.listMarker)).toEqual(['★','★']);
   expect(savedLayer.paragraphRuns[2].style).toMatchObject({listStart:99,listCounterStyle:'decimal-paren'});
   expect(savedLayer.paragraphRuns.at(-1).start).toBe(offsets[4]);
   expect(PNG.sync.read(Buffer.from(confirmedPreview.split(',')[1],'base64')).data.equals((await exportPNG(page)).image.data)).toBe(true);
   await page.locator('#undoBtn').tap();
   expect(findLayer(await exportedDocument(page)).paragraphRuns[2].style.listCounterStyle).toBeUndefined();
   await page.locator('#redoBtn').tap();
   await expect.poll(async()=>findLayer(await memory(page,template))).toEqual(savedLayer);
   await page.reload();
   await openLibraryDocument(page,template.id);
   await edit(page);
   await expect.poll(()=>listMarkers(page)).toEqual(['★','★','99)','100)','101)','']);
   const colorTool=rich(page).locator('[data-rich-tool=color]');
   await colorTool.tap();
   await rich(page).locator('[data-mp-action=expand]').tap();
   await rich(page).locator('[data-mp-action=gradientSettings]').tap();
   await rich(page).locator('[data-mp-fill-mode=gradient]').tap();
   await format.tap();
   await rich(page).locator('[data-mp-format=listSettings]').tap();
   await expect(panel.locator('[data-mp-list-open=color]')).toBeDisabled();
   await expect(field('listMarkerOpacity')).toBeDisabled();
   await expect(markerAt(0)).toHaveAttribute('data-list-marker','★');
   await control(page,'more-button').tap();
   await rich(page).getByRole('button',{name:'Отменить правку',exact:true}).tap();
   expect(findLayer(await exportedDocument(page))).toEqual(savedLayer);
  });
 });
}

test.describe('M2.3.1 list input and ownership', () => {
 test.use({ viewport:{width:390,height:844}, hasTouch:true, isMobile:true, userAgent:android });
 test.setTimeout(75_000);

 test('source offsets, Enter, clipboard, IME and recovery keep decorations outside the text', async ({page,context},info)=>{
  const text='lower word\nВЕРХ\n\nе́ 👩‍💻 🇳🇱\n';
  const empty=text.indexOf('\n\n')+1, end=text.length;
  const {template}=await setup(page,'template','',false,{layer:{
   text,textRuns:[],fontFamily:'Arial',fontSize:24,h:210,
   paragraphRuns:[
    {start:0,style:{listKind:'bullet',listMarker:'◆'}},
    {start:text.indexOf('ВЕРХ'),style:{listKind:'bullet',listMarker:'◆'}},
    {start:empty,style:{listKind:'ordered',listStart:99}},
    {start:empty+1,style:{listKind:'ordered'}},
    {start:end,style:{listKind:'ordered'}},
   ],
  }});
  await preference(page,'rich');
  await edit(page);
  const markerY=i=>source(page).locator(':scope > div').nth(i).evaluate(node=>parseFloat(node.style.getPropertyValue('--marker-y')));
  await expect.poll(()=>markerY(1)).toBeLessThan(await markerY(0));
  const idle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await idle();
  const geometry=await source(page).evaluate(host=>{
   const context=document.createElement('canvas').getContext('2d');
   return [0,1,3].map(index=>{
    const node=host.children[index],leaf=node.firstChild.firstChild,pseudo=getComputedStyle(node,'::before');
    const range=document.createRange();
    range.selectNodeContents(leaf);
    context.font=leaf.parentElement.style.font;
    const baseline=range.getBoundingClientRect().top-node.getBoundingClientRect().top+context.measureText('H').fontBoundingBoxAscent;
    const probe=context.measureText(index===0?'x':'H');
    context.font=node.style.getPropertyValue('--marker-font');
    const glyph=context.measureText(node.dataset.listMarker);
    const markerBaseline=parseFloat(pseudo.top)+(glyph.fontBoundingBoxAscent-glyph.fontBoundingBoxDescent)/2;
    return index===3?Math.abs(markerBaseline-baseline):
     Math.abs(markerBaseline+(glyph.actualBoundingBoxDescent-glyph.actualBoundingBoxAscent)/2-
      (baseline+(probe.actualBoundingBoxDescent-probe.actualBoundingBoxAscent)/2));
   });
  });
  expect(geometry.every(distance=>distance<1)).toBe(true);
  await attach(page,info,'optical-centering-and-empty-items');
  for(const [a,f] of [[0,0],[empty,empty],[empty+1,empty-1],[end,0],[0,end],[end,end],[empty+3,empty+9]]){
   await select(page,a,f);
   expect(await selection(page)).toEqual([a,f]);
  }

  await context.grantPermissions(['clipboard-read','clipboard-write']);
  await select(page,end,0);
  await source(page).press('Control+c');
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(text);
  await clipboard(page,'copy');
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(text);
  await source(page).tap();
  await select(page,empty);
  await page.keyboard.press('Enter');
  expect(await value(page)).toBe(text.slice(0,empty)+'\n'+text.slice(empty));
  expect(await listMarkers(page)).toEqual(['◆','◆','99.','100.','101.','102.']);
  expect(await selection(page)).toEqual([empty+1,empty+1]);
  await page.keyboard.press('Backspace');
  expect(await value(page)).toBe(text);
  expect(await listMarkers(page)).toEqual(['◆','◆','1.','2.','3.']);
  await control(page,'undo').tap();
  await control(page,'undo').tap();
  await source(page).tap();
  expect(await listMarkers(page)).toEqual(['◆','◆','99.','100.','101.']);
  await select(page,end);
  await page.keyboard.press('Backspace');
  expect(await listMarkers(page)).toEqual(['◆','◆','99.','100.']);
  await page.keyboard.press('Enter');
  expect(await value(page)).toBe(text);
  expect(await listMarkers(page)).toEqual(['◆','◆','99.','100.','101.']);
  await select(page,empty-1);
  await page.keyboard.press('Delete');
  expect(await value(page)).toBe(text.slice(0,empty-1)+text.slice(empty));
  await control(page,'undo').tap();
  await source(page).tap();
  await select(page,empty);
  await page.evaluate(()=>navigator.clipboard.writeText('кириллица\r\n👩‍💻\n'));
  await source(page).press('Control+v');
  expect(await value(page)).toBe(text.slice(0,empty)+'кириллица\n👩‍💻\n'+text.slice(empty));
  expect(await listMarkers(page)).toEqual(['◆','◆','99.','100.','101.','102.','103.']);
  await control(page,'undo').tap();
  await source(page).tap();
  await select(page,end-1,empty+1);
  await page.keyboard.insertText('я');
  expect(await value(page)).toBe(text.slice(0,empty+1)+'я\n');
  await control(page,'undo').tap();
  await source(page).tap();
  await select(page,empty+1);
  const cdp=await context.newCDPSession(page);
  await idle();
  const confirmedPreview=await preview(page);
  await source(page).evaluate(host=>{ window.composingBlock=host.children[3]; });
  await cdp.send('Input.imeSetComposition',{text:'ё',selectionStart:1,selectionEnd:1});
  await phase(page,'composing');
  expect(await source(page).evaluate(host=>host.children[3]===window.composingBlock)).toBe(true);
  expect(await listMarkers(page)).toEqual(['◆','◆','99.','100.','101.']);
  await control(page,'done').tap();
  expect(await preview(page)).toBe(confirmedPreview);
  expect(findLayer(await memory(page,template)).text).toBe(text);
  await cdp.send('Input.insertText',{text:'ё'});
  await phase(page,'confirmed');
  expect(await value(page)).toBe(text.slice(0,empty+1)+'ё'+text.slice(empty+1));

  await source(page).evaluate(host=>{
   host.dispatchEvent(new CompositionEvent('compositionstart'));
   host.replaceChildren(document.createTextNode('Неоднозначный ввод через несколько пунктов'));
   host.dispatchEvent(new CompositionEvent('compositionend',{data:'Неоднозначный ввод через несколько пунктов'}));
  });
  await phase(page,'recovery');
  await expect(control(page,'undo')).toBeDisabled();
  await rich(page).getByRole('button',{name:'Восстановить подтверждённое'}).tap();
  await expect.poll(()=>listMarkers(page)).toEqual(['◆','◆','99.','100.','101.']);
  await control(page,'more-button').tap();
  await rich(page).getByRole('button',{name:'Отменить правку',exact:true}).tap();
  expect(findLayer(await exportedDocument(page)).text).toBe(text);
 });

 test('caret and whole range apply and remove lists with canonical autofit and stale library isolation',async ({page})=>{
  const text='Широкая строка переносится как единый исходный пункт\nкороткий\nЛатиница';
  const next=text.indexOf('\n')+1;
  const {template}=await setup(page,'template','',false,{layer:{
   text,paragraphRuns:[],fontFamily:'Arial',w:185,h:82,fontSize:23,autoFontSize:true,
   textRunsBaseFontSize:23,textRuns:[{start:0,end:7,style:{fontSize:30}}],
  }});
  const original=findLayer(await exportedDocument(page));
  await preference(page,'rich');
  await edit(page);
  const format=rich(page).locator('[data-rich-tool=format]');
  const command=key=>rich(page).locator('[data-mp-format='+key+']');
  const panel=listPanel(page);
  await select(page, next+1);
  await format.tap();
  await expect(command('listSettings')).toBeDisabled();
  await command('bullet').tap();
  await expect.poll(()=>listMarkers(page)).toEqual(['','•','']);
  await command('bullet').tap();
  await expect.poll(()=>listMarkers(page)).toEqual(['','','']);
  await control(page,'undo').tap();
  await expect.poll(()=>listMarkers(page)).toEqual(['','•','']);
  await control(page,'redo').tap();
  await source(page).tap();
  await select(page,text.length,0);
  await format.tap(); // Close the existing sheet, then open it for the new selection.
  await format.tap();
  await command('number').tap();
  await expect.poll(()=>listMarkers(page)).toEqual(['1.','2.','3.']);
  const contentOrigins=()=>source(page).locator(':scope > div').evaluateAll(nodes=>nodes.map(node=>{
   const range=document.createRange();
   range.selectNodeContents(node);
   return Math.min(...[...range.getClientRects()].filter(rect=>rect.width>0).map(rect=>rect.left));
  }));
  const left=await contentOrigins();
  await command('center').tap();
  await expect.poll(async()=>(await contentOrigins())[0]).toBeGreaterThan(left[0]);
  const centered=await contentOrigins();
  expect(centered.every(x=>Math.abs(x-centered[0])<1)).toBe(true);
  await command('right').tap();
  await expect.poll(async()=>(await contentOrigins())[0]).toBeGreaterThan(centered[0]);
  const right=await contentOrigins();
  expect(right.every(x=>Math.abs(x-right[0])<1)).toBe(true);
  await source(page).tap();
  await select(page,0,next);
  await format.tap();
  await format.tap();
  await command('bullet').tap();
  await expect.poll(()=>listMarkers(page)).toEqual(['•','1.','2.']);
  await command('listSettings').tap();
  await panel.locator('[data-mp-list-open=gallery]').tap();
  await panel.locator('[data-mp-list-tab=custom]').tap();
  await panel.locator('[data-mp-list-custom]').fill('🇩🇪');
  await panel.locator('[data-mp-list-custom]').press('Enter');
  await page.evaluate(()=>{
   const original=IDBDatabase.prototype.transaction;
   IDBDatabase.prototype.transaction=function(stores,mode,...args){
    const tx=original.call(this,stores,mode,...args);
    if(mode==='readwrite'&&Array.isArray(stores)&&stores.join()==='settings'){
     IDBDatabase.prototype.transaction=original;
     let complete;
     Object.defineProperty(tx,'oncomplete',{get:()=>complete,set:callback=>{complete=callback;}});
     tx.addEventListener('complete',event=>{window.finishMarkerWrite=()=>complete.call(tx,event);});
    }
    return tx;
   };
  });
  await panel.locator('[data-mp-list-library=add]').tap();
  await expect.poll(()=>page.evaluate(()=>!!window.finishMarkerWrite)).toBe(true);
  await control(page,'layer-button').tap();
  await rich(page).getByRole('button',{name:'Подпись',exact:true}).tap();
  await expect(source(page)).toBeFocused();
  await page.evaluate(()=>window.finishMarkerWrite());
  expect(await listMarkers(page)).toEqual(['']);
  await control(page,'done').tap();
  await expect.poll(async()=>findLayer(await memory(page,template)).paragraphRuns?.length).toBe(3);
  const edited=findLayer(await exportedDocument(page));
  expect(edited.textRunsBaseFontSize).toBe(original.textRunsBaseFontSize);
  expect(edited.fontSize).toBeLessThan(original.fontSize);
  expect(edited.paragraphRuns.map(run=>run.style.listKind)).toEqual(['bullet','ordered','ordered']);
  expect(edited.paragraphRuns[0].style.listMarker).toBeUndefined();

 });

 for(const size of [100,400]){
  test('measures confirmed typing and Canvas paint for '+size+' ordered items', async ({page})=>{
   const lines=Array.from({length:size},(_,i)=>'Пункт '+(i+1)+' · запись 👩‍💻');
   const text=lines.join('\n');
   let start=0;
   const paragraphRuns=lines.map((line,i)=>{
    const run={start,style:{listKind:'ordered',...(i===0?{listStart:90}:{})}};
    start+=line.length+1;
    return run;
   });
   await setup(page,'template',String(size),false,{layer:{text,paragraphRuns,fontFamily:'Arial',textRuns:[]}});
   await preference(page,'rich');
   await edit(page);
   await expect.poll(async()=>(await listMarkers(page)).at(-1)).toBe(size+89+'.');
   await source(page).evaluate(host=>{
    window.listInputFrames=[];
    host.addEventListener('beforeinput',()=>{
     const start=performance.now();
     requestAnimationFrame(()=>requestAnimationFrame(()=>{
      window.listInputFrames.push(performance.now()-start);
     }));
    },true);
   });
   await select(page,text.length);
   for(let i=0;i<12;i++){
    await page.keyboard.insertText('я');
    await expect.poll(()=>page.evaluate(()=>window.listInputFrames.length)).toBe(i+1);
   }
   expect(await value(page)).toBe(text+'я'.repeat(12));
   const input=await page.evaluate(()=>window.listInputFrames);
   const canvas=(await trace(page)).filter(event=>event.event==='preview').slice(-input.length);
   const stats=values=>[.5,.95].map(p=>Math.round(values.toSorted((a,b)=>a-b)[Math.ceil(values.length*p)-1]*10)/10);
   expect(canvas).toHaveLength(input.length);
   console.log('M2.3.1', JSON.stringify({items:size,units:text.length,inputToSecondFrameMs:stats(input),
    paintMs:stats(canvas.map(event=>event.paintMs)),queuedToPaintMs:stats(canvas.map(event=>event.queuedToPaintMs))}));
   await control(page,'more-button').tap();
   await rich(page).getByRole('button',{name:'Отменить правку',exact:true}).tap();
  });
 }
});

for (const viewport of [{width:360,height:640},{width:390,height:844}]) {
 test.describe('M2.3.2 Android '+viewport.width, () => {
  test.use({viewport,hasTouch:true,isMobile:true,userAgent:android});
  test.setTimeout(120_000);

  test('indices and source-only case, typography, clipboard and IME', async ({page,context},info)=>{
   const text='straße X2, 1/2; 2/3; 3/4; 13/27; 19.30\n"Он сказал “да”" -- -25 °C; 5 x 10; (tm); в доме\n2026/11/24; https://a.test/7/12; /tmp/1/2; ID: 9.30 👩‍💻\n';
   const index=text.indexOf('2'), next=text.indexOf('\n')+1;
   const {template}=await setup(page,'template','',false,{layer:{
    text,fontFamily:'Arial',fontSize:22,w:289,h:184,autoFontSize:true,textRunsBaseFontSize:22,
    textRuns:[{start:index,end:index+1,style:{fontSize:30,letterSpacing:2,lineHeight:1.6}}],
    paragraphRuns:[{start:0,style:{listKind:'bullet',listMarker:'◆'}},{start:next,style:{listKind:'ordered',listStart:9}}],
   }});
   const original=findLayer(await exportedDocument(page));
   await preference(page,'rich');
   await edit(page);
   const {panel,toolbar,action,undo,redo,reopen}=appearanceTools(page);
   const command=key=>panel.locator('[data-mp-format='+key+']');
   const position=key=>panel.locator('[data-mp-baseline-shift='+key+']');
   const casing=key=>panel.locator('[data-mp-text-case='+key+']');
   const note=control(page,'source-projection-note');
   const glyph=()=>source(page).locator('span').filter({hasText:/^2$/}).evaluate(el=>{
    const css=getComputedStyle(el);
    return {size:parseFloat(css.fontSize),shift:parseFloat(css.verticalAlign)||0,leading:parseFloat(css.lineHeight)};
   });
   await select(page,index+1,index);
   // A blur-triggered viewport change must not consume the first Format tap.
   await page.evaluate(height=>{
    const viewport=window.visualViewport;
    Object.defineProperty(viewport,'height',{configurable:true,value:height});
    viewport.dispatchEvent(new Event('resize'));
    document.querySelector('#mobileRichText #source').addEventListener('blur',()=>{
     delete viewport.height;
     viewport.dispatchEvent(new Event('resize'));
    },{once:true});
   },viewport.width===360?382:445);
   await toolbar('format').tap();
   await expect(panel).toBeVisible();
   await expect(source(page)).not.toBeFocused();
   await expect(undo).toBeDisabled();
   await expect(position('normal')).toHaveAttribute('aria-pressed','true');
   const nominal=await glyph();
   await position('sub').tap();
   await expect(position('sub')).toHaveAttribute('aria-pressed','true');
   const sub=await glyph();
   expect(sub.shift).toBeLessThan(0);
   expect(sub.size).toBeLessThan(nominal.size);
   await position('super').tap();
   const sup=await glyph();
   expect(sup.shift).toBeCloseTo(sup.size*.35/.65,2);
   expect(sub.shift).toBeCloseTo(-sub.size*.18/.65,2);
   expect(sup.leading).toBeCloseTo(sup.size*1.6/.65,2);
   await highlighted(page).toEqual(['2']);
   await attach(page,info,'format-indices');
   await position('normal').tap();
   await undo.tap();
   await expect(position('super')).toHaveAttribute('aria-pressed','true');
   await redo.tap();
   await expect(position('normal')).toHaveAttribute('aria-pressed','true');
   await position('sub').tap();
   await reopen(index+1);
   await page.keyboard.insertText('3');
   expect(await value(page)).toBe(text.slice(0,index+1)+'3'+text.slice(index+1));
   await expect(source(page).locator('span').filter({hasText:/^23$/})).toHaveCSS('vertical-align',/^-\d/);
   await undo.tap();
   expect(await value(page)).toBe(text);
   await reopen(0);
   await expect(panel.locator('[data-mp-baseline-mixed]')).toHaveText('Индексы · Разные');
   await position('super').tap();
   await expect(position('super')).toHaveAttribute('aria-pressed','true');
   await undo.tap();
   await expect(panel.locator('[data-mp-baseline-mixed]')).toHaveText('Индексы · Разные');

   await reopen('straße'.length,0);
   await command('case').tap();
   await expect(panel.locator('[data-mp-format-target]')).toContainText('straße');
   const previews=new Set();
   for(const name of ['original','upper','lower','title','sentence']){
    await casing(name).tap();
    await expect(casing(name)).toHaveAttribute('aria-pressed','true');
    await expect(source(page)).not.toBeFocused();
    expect(await value(page)).toBe(text);
    await highlighted(page).toEqual(['straße']);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
    previews.add(await preview(page));
   }
   expect(previews.size).toBe(3);
   await casing('upper').tap();
   await expect(note).toBeVisible();
   await attach(page,info,'case');
   await reopen(text.length,0);
   await expect(panel.locator('[data-mp-case-mixed]')).toHaveText('Разные');
   await reopen(0);
   await casing('lower').tap();
   await expect(casing('lower')).toHaveAttribute('aria-pressed','true');
   await undo.tap();
   await expect(panel.locator('[data-mp-case-mixed]')).toHaveText('Разные');
   await action('back').tap();
   await reopen(text.length,0);
   await command('typography').tap();
   const master=panel.locator('[data-typography-master]');
   const count=panel.locator('[data-mp-typography-count]');
   const rules=panel.locator('[data-typography-rule]');
   const groups=panel.locator('[data-typography-nbsp]');
   await expect(panel.locator('.mp-text-selection')).toHaveText('Весь слой');
   await expect(rules).toHaveCount(9);
   await expect(groups).toHaveCount(7);
   // Checkboxes and disclosure work while the source owns a selection.
   await reopen(text.length,0);
   await master.tap();
   await expect(master).toBeChecked();
   await expect(count).toHaveText('Активных правил: 5');
   await expect(source(page)).not.toBeFocused();
   await attach(page,info,'typography');
   for(const input of await rules.all()) await input.tap();
   await expect(count).toHaveText('Активных правил: 4');
   await panel.locator('summary').tap();
   for(const input of await groups.all()){
    await input.tap();
    await expect(input).not.toBeChecked();
   }
   await groups.first().scrollIntoViewIfNeeded();
   await attach(page,info,'typography-groups');
   await panel.locator('[data-typography-reset]').tap();
   await expect(count).toHaveText('Активных правил: 5');
   await expect(groups.first()).toBeChecked();
   for(const rule of ['multiply','marks','fractions','timeColon'])
    await panel.locator('[data-typography-rule='+rule+']').tap();
   await expect(count).toHaveText('Активных правил: 9');
   await master.tap();
   await expect(count).toHaveText('Активных правил: 0');
   await undo.tap();
   await expect(count).toHaveText('Активных правил: 9');
   await highlighted(page).toEqual([text.replaceAll('\n','')]);
   await action('done').tap();

   await context.grantPermissions(['clipboard-read','clipboard-write']);
   for (const [anchor,focus] of [[0,text.length],[text.length,0],[index,index+1],[next,0]]){
    await reopen(anchor,focus);
    expect(await selection(page)).toEqual([anchor,focus]);
   }
   await reopen(text.length,0);
   await source(page).press('Control+c');
   expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(text);
   await clipboard(page,'copy');
   expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(text);
   await reopen(6,0);
   await source(page).press('Control+x');
   expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('straße');
   await source(page).press('Control+v');
   expect(await value(page)).toBe(text);
   await undo.tap();
   await undo.tap();
   await reopen(index+1);
   const cdp=await context.newCDPSession(page);
   await source(page).evaluate(host=>{ window.typingParagraph=host.firstElementChild; });
   await cdp.send('Input.imeSetComposition',{text:'ё',selectionStart:1,selectionEnd:1});
   await phase(page,'composing');
   await expect(toolbar('format')).toBeDisabled();
   expect(await source(page).evaluate(host=>host.firstElementChild===window.typingParagraph)).toBe(true);
   await cdp.send('Input.insertText',{text:'ё'});
   await cdp.detach();
   await phase(page,'confirmed');
   expect(await value(page)).toBe(text.slice(0,index+1)+'ё'+text.slice(index+1));
   await undo.tap();
   await source(page).evaluate(host=>{
    host.dispatchEvent(new CompositionEvent('compositionstart'));
    host.replaceChildren(document.createTextNode('Неподтверждённое'));
    host.dispatchEvent(new CompositionEvent('compositionend',{data:'Неподтверждённое'}));
   });
   await phase(page,'recovery');
   await expect(toolbar('format')).toBeDisabled();
   await rich(page).getByRole('button',{name:'Восстановить подтверждённое'}).tap();
   expect(await value(page)).toBe(text);
   await expect(note).toBeVisible();
   await attach(page,info,'source-and-projection');
   expect(findLayer(await memory(page,template))).toEqual(original);
   const rendered=await preview(page);
   await control(page,'done').tap();
   const committed=findLayer(await exportedDocument(page));
   expect(committed.text).toBe(text);
   expect(committed.textRunsBaseFontSize).toBe(original.textRunsBaseFontSize);
   expect(committed.paragraphRuns).toEqual(original.paragraphRuns);
   expect(committed.textRuns).toContainEqual({start:0,end:6,style:{textCase:'upper'}});
   expect(Object.values(committed.typography.rules)).toEqual(Array(9).fill(true));
   expect(PNG.sync.read(Buffer.from(rendered.split(',')[1],'base64')).data.equals((await exportPNG(page)).image.data)).toBe(true);
   await page.reload();
   await openLibraryDocument(page,template.id);
   await edit(page);
   await expect(note).toBeVisible();
   expect(await value(page)).toBe(text);
   await expect.poll(()=>preview(page)).toBe(rendered);
  });
 });
}

for (const viewport of [{width:360,height:640},{width:390,height:844}]) {
 test.describe('M2.3.2 decorations '+viewport.width, () => {
  test.use({viewport,hasTouch:true,isMobile:true,userAgent:android});
  test.setTimeout(120_000);

  test('advanced underline, shared picker, compact lists and layer ownership',async ({page,context},info)=>{
   const text='H2O x2 · пример\nстрочный пункт\n9-й пункт\n10-й пункт';
   const offsets=[0,...[...text.matchAll(/\n/g)].map(match=>match.index+1)];
   const {template}=await setup(page,'template','',false,{
    palette:['#e9b045','#000000','#ff00ff'],
    layer:{
     text,fontFamily:'Arial',fontSize:24,w:280,h:171,
     strikethrough:true,stroke:'#262180',strokeWidth:1,
     effects:[{id:'m232-shadow',type:'dropShadow',color:'#122348',opacity:55}],
     textRuns:[
      {start:1,end:2,style:{baselineShift:'sub',fontSize:30,underline:true,underlineDetails:{style:'dotted',color:'#000000'}}},
      {start:5,end:6,style:{baselineShift:'super',fontSize:20}},
     ],
     paragraphRuns:offsets.map((start,i)=>({start,style:i<2?{listKind:'bullet',listMarker:'◆'}:{listKind:'ordered',...(i===2?{listStart:9}:{})}})),
    },
   });
   const original=findLayer(await exportedDocument(page));
   await preference(page,'rich');
   await edit(page);
   const {panel,toolbar,action,undo,redo,exact,field,choose,reopen}=appearanceTools(page);
   const command=key=>panel.locator('[data-mp-format='+key+']');
   const number=key=>field('data-mp-paint-field',key);
   const range=key=>panel.locator('input[type=range][data-mp-paint-field='+key+']');
   const note=key=>panel.locator('[data-mp-paint-note='+key+']');
   await select(page,3,0);
   await toolbar('format').tap();
   await expect(command('underline')).toHaveAttribute('aria-pressed','mixed');
   await command('underlineSettings').tap();
   await expect(choose('underline','true')).toHaveAttribute('aria-pressed','mixed');
   await expect(note('underlineStyle')).toHaveText('Разные');
   await expect(undo).toBeDisabled();
   const underlineSheet=panel.locator('.mp-paint-settings');
   const underlineRows='[data-mp-paint-row^=underline]';
   await checkRowSpacing(underlineSheet,underlineRows);
   await page.setViewportSize({width:viewport.width,height:viewport.width===360?382:445});
   await checkRowSpacing(underlineSheet,underlineRows);
   await page.setViewportSize(viewport);
   const decorations=()=>source(page).locator('span').evaluateAll(nodes=>nodes.flatMap(node=>{
    const decor=getComputedStyle(node), strike=getComputedStyle(node.parentElement);
    if(!decor.textDecorationLine.includes('underline'))return [];
    return [{decor:[decor.textDecorationLine,decor.textDecorationStyle,decor.textDecorationColor],
     strike:[strike.textDecorationLine,strike.textDecorationStyle,strike.textDecorationColor]}];
   }));
   for(const style of ['solid','dotted','wavy']){
    await choose('underlineStyle',style).tap();
    await expect(choose('underlineStyle',style)).toHaveAttribute('aria-pressed','true');
    const ink=await decorations();
    expect(ink.length).toBeGreaterThan(0);
    expect(ink.every(({decor})=>decor[1]===style)).toBe(true);
   }
   await choose('underline','false').tap();
   expect(await decorations()).toEqual([]);
   await choose('underline','true').tap();
   await expect(choose('underlineStyle','wavy')).toHaveAttribute('aria-pressed','true');
   await exact(number('underlineThickness'),'3');
   await exact(number('underlineOffset'),'5');
   await expect(number('underlineThickness')).toHaveValue('3');
   await expect(number('underlineOffset')).toHaveValue('5');
   await choose('underlineOffset','auto').tap();
   await expect(number('underlineOffset')).toHaveValue('');
   await undo.tap();
   await expect(number('underlineOffset')).toHaveValue('5');
   await choose('underlineThickness','auto').tap();
   await expect(number('underlineThickness')).toHaveValue('');
   await undo.tap();
   await expect(number('underlineThickness')).toHaveValue('3');
   const thickness=range('underlineThickness');
   await thickness.scrollIntoViewIfNeeded();
   await dragControl(context,page,thickness,20,true);
   await expect(number('underlineThickness')).toHaveValue('3');
   await dragControl(context,page,thickness,20);
   await expect(number('underlineThickness')).not.toHaveValue('3');
   const dragged=await number('underlineThickness').inputValue();
   await undo.tap();
   await expect(number('underlineThickness')).toHaveValue('3');
   await redo.tap();
   await expect(number('underlineThickness')).toHaveValue(dragged);
   await undo.tap();
   await choose('underlineColor','inherit').tap();
   await expect(note('underlineColor')).toHaveText('Как у текста');
   await expect(source(page)).not.toBeFocused();
   await attach(page,info,'underline-settings');

   await panel.locator('[data-mp-paint-color]').tap();
   const picker=panel.getByRole('dialog',{name:'Цвет подчёркивания'});
   const hex=picker.locator('[data-mp-hex]');
   await expect(picker.locator('.mp-color-plane')).toHaveCSS('height','112px');
   await expect(picker.locator('.mp-hue')).toHaveCSS('height','44px');
   await attach(page,info,'underline-color');
   const saved=picker.getByRole('group',{name:'Сохранённые цвета'});
   const project=picker.getByRole('group',{name:'Цвета проекта'});
   await expect(project.locator('[data-mp-swatch]').first()).toBeVisible();
   const swatch=saved.locator('[data-mp-swatch="#ff00ff"]');
   await swatch.tap();
   await expect(swatch).toHaveAttribute('aria-pressed','true');
   await expect(swatch.locator('.mp-color-glyph')).toHaveCSS('border-radius','50%');
   await expect(hex).toHaveValue('#FF00FF');
   const plane=picker.locator('.mp-color-plane');
   await plane.scrollIntoViewIfNeeded();
   await dragControl(context,page,plane,22);
   await expect(hex).not.toHaveValue('#FF00FF');
   await undo.tap();
   await expect(hex).toHaveValue('#FF00FF');
   const hue=picker.locator('.mp-hue');
   await hue.scrollIntoViewIfNeeded();
   await dragControl(context,page,hue,18,true);
   await expect(hex).toHaveValue('#FF00FF');
   await exact(number('underlineOpacity'),'53');
   await swatch.scrollIntoViewIfNeeded();
   await attach(page,info,'underline-palette');
   await expect(picker.locator('[data-mp-preview]')).toHaveCSS('opacity','0.53');
   await choose('underlineOpacity','inherit').tap();
   await expect(number('underlineOpacity')).toHaveValue('');
   await undo.tap();
   await expect(number('underlineOpacity')).toHaveValue('53');
   await page.setViewportSize({width:viewport.width,height:viewport.width===360?382:445});
   await hex.tap();
   await expect(hex).toBeFocused();
   await hex.fill('#168ac8');
   await attach(page,info,'underline-color-short');
   await hex.press('Enter');
   await expect(hex).toHaveValue('#168AC8');
   await expect(source(page)).not.toBeFocused();
   await page.setViewportSize(viewport);
   await picker.locator('[data-mp-action=eyedropper]').tap();
   await expect(rich(page)).toHaveAttribute('data-picking','');
   const canvas=await control(page,'card').boundingBox();
   const view=await rich(page).locator('#preview-viewport').boundingBox();
   await page.touchscreen.tap(Math.max(canvas.x,view.x)+3,Math.max(canvas.y,view.y)+3);
   await expect(rich(page)).not.toHaveAttribute('data-picking','');
   await expect(hex).not.toHaveValue('#168AC8');
   await undo.tap();
   await expect(hex).toHaveValue('#168AC8');
   await picker.locator('[data-mp-action=eyedropper]').tap();
   await source(page).focus();
   await select(page,0,3);
   await page.touchscreen.tap(Math.max(canvas.x,view.x)+3,Math.max(canvas.y,view.y)+3);
   await expect(rich(page).locator('.rich-message')).toContainText('Выделение изменилось');
   await expect(hex).toHaveValue('#168AC8');
   await picker.locator('[data-mp-action=eyedropper]').tap();
   await toolbar('format').tap();
   await context.grantPermissions(['clipboard-read','clipboard-write']);
   await reopen(3,0);
   await clipboard(page,'copy');
   expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('H2O');
   // The clipboard closes formatting. Reopen to keep the direction and check U.
   await toolbar('format').tap();
   await command('underlineSettings').tap();

   await action('back').tap();
   await command('underline').tap();
   await command('underline').tap();
   await command('underlineSettings').tap();
   await expect(choose('underlineStyle','wavy')).toHaveAttribute('aria-pressed','true');
   await expect(number('underlineThickness')).toHaveValue('3');
   await expect(number('underlineOffset')).toHaveValue('5');
   const [styled]=await decorations();
   expect(styled.decor.slice(0,2)).toEqual(['underline','wavy']);
   expect(styled.decor[2]).toMatch(/22, 138, 200/);
   expect(styled.strike.slice(0,2)).toEqual(['line-through','solid']);
   expect(styled.strike[2]).not.toBe(styled.decor[2]);
   await highlighted(page).toEqual(['H2O']);
   await action('done').tap();
   await attach(page,info,'underline-and-strike');

   await reopen(text.length,0);
   await toolbar('format').tap();
   await command('listSettings').tap();
   const list=listPanel(page);
   const checkSpacing=async()=>{
    await checkRowSpacing(list,'[data-mp-list-tabpanel=appearance] .mp-list-row');
    expect(await list.evaluate(node=>{
     const shown=selector=>[...node.querySelectorAll(selector)].filter(el=>el.getClientRects().length);
     const rect=el=>el.getBoundingClientRect();
     const tabs=shown('[data-mp-list-view=settings] [role=tab]');
     const body=rect(node.querySelector('.mp-body'));
     return tabs.length===2 && tabs.every(tab=>rect(tab).left>=body.left&&rect(tab).right<=body.right) &&
      rect(tabs[1]).left-rect(tabs[0]).right>=4;
    })).toBe(true);
   };
   await checkSpacing();
   await attach(page,info,'list-bullet');
   await list.locator('[data-mp-list-mode=ordered]').tap();
   await checkSpacing();
   await attach(page,info,'list-ordered');
   await list.locator('input[type=number][data-mp-list-field=listStart]').scrollIntoViewIfNeeded();
   await attach(page,info,'list-ordered-controls');
   await page.setViewportSize({width:viewport.width,height:viewport.width===360?382:445});
   for(const kind of ['bullet','ordered']){
    await list.locator('[data-mp-list-mode='+kind+']').tap();
    await checkSpacing();
    await attach(page,info,'list-'+kind+'-short');
    await list.locator('[data-mp-list-tab=spacing]').tap();
    await checkRowSpacing(list,'[data-mp-list-tabpanel=spacing] .mp-list-row');
    const last=list.locator('input[type=number][data-mp-list-field=listItemSpacing]');
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await list.locator('[data-mp-list-tab=appearance]').tap();
   }
   await page.setViewportSize(viewport);
   await action('done').tap();
   await expect.poll(()=>listMarkers(page)).toEqual(['◆','◆','9.','10.']);
   expect(findLayer(await memory(page,template))).toEqual(original);
   const rendered=await preview(page);
   await control(page,'done').tap();
   const committed=findLayer(await exportedDocument(page));
   expect(committed.text).toBe(text);
   expect(committed.fill).toBe(original.fill);
   expect(committed.stroke).toBe(original.stroke);
   expect(committed.effects).toEqual(original.effects);
   expect(committed.paragraphRuns).toEqual(original.paragraphRuns);
   expect(committed.textRuns[1].style).toMatchObject({fontSize:30,baselineShift:'sub',underline:true,
    underlineDetails:{style:'wavy',color:'#168ac8',opacity:53,thickness:3,offset:5}});
   expect(PNG.sync.read(Buffer.from(rendered.split(',')[1],'base64')).data.equals((await exportPNG(page)).image.data)).toBe(true);
   await page.locator('#undoBtn').tap();
   expect(findLayer(await exportedDocument(page)).textRuns).not.toEqual(committed.textRuns);
   await page.locator('#redoBtn').tap();
   await expect.poll(async()=>findLayer(await memory(page,template))).toEqual(committed);

   await edit(page);
   await toolbar('format').tap();
   await command('underlineSettings').tap();
   await choose('underlineStyle','dotted').tap();
   await expect(choose('underlineStyle','dotted')).toHaveAttribute('aria-pressed','true');
   await control(page,'more-button').tap();
   await rich(page).getByRole('button',{name:'Отменить правку',exact:true}).tap();
   expect(findLayer(await exportedDocument(page))).toEqual(committed);

   await edit(page);
   await toolbar('color').tap();
   await action('expand').tap();
   await action('gradientSettings').tap();
   await panel.locator('[data-mp-fill-mode=gradient]').tap();
   await toolbar('format').tap();
   await expect(command('underlineSettings')).toBeDisabled();
   await expect(command('underline')).toBeEnabled();
   await panel.locator('[data-mp-baseline-shift=super]').tap();
   await command('case').tap();
   await panel.locator('[data-mp-text-case=upper]').tap();
   await expect(control(page,'source-projection-note')).toBeVisible();
   await action('back').tap();
   await command('typography').tap();
   await panel.locator('[data-typography-master]').tap();
   await expect(panel.locator('[data-mp-typography-count]')).toHaveText('Активных правил: 5');
   await control(page,'more-button').tap();
   await rich(page).getByRole('button',{name:'Отменить правку',exact:true}).tap();
   expect(findLayer(await exportedDocument(page))).toEqual(committed);
  });
 });
}

for (const viewport of [{width:360,height:640},{width:390,height:844}]) {
 test.describe('M2.4 Android ' + viewport.width, () => {
  test.use({ viewport, hasTouch:true, isMobile:true, userAgent:android, actionTimeout:7000 });
  test.setTimeout(120_000);

  test('stroke controls and panel geometry after viewport resize', async ({page},info) => {
   await setup(page, 'template', '', true, { layer:{ effects:[{id:'m24-shadow',type:'dropShadow',color:'#122348'}] } });
   await preference(page, 'rich');
   await edit(page);
   const {panel,toolbar,action,exact,choose,field,reopen} = appearanceTools(page);
   const short = {width:viewport.width,height:viewport.width===360?382:445};
   async function resize(size) {
    await page.setViewportSize(size);
    await expect.poll(() => rich(page).evaluate(node => ({
     height:node.getBoundingClientRect().height, visual:visualViewport.height, short:node.hasAttribute('data-short'),
    }))).toEqual({height:size.height,visual:size.height,short:size.height<460});
   }
   const number = key => field('data-mp-paint-field',key);
   const command = key => panel.locator('[data-mp-format='+key+']');
   const strokeRows = panel.locator('.mp-paint-settings');
   const strokeSelector = '[data-mp-paint-row^=stroke]';
   const lastStroke = number('strokeOpacity');
   async function reachable(locator) {
    await expect(locator).toBeVisible();
    await locator.scrollIntoViewIfNeeded({timeout:4000});
    await expect(locator).toBeInViewport({ratio:.95});
    expect(await locator.evaluate(el => {
     const box=el.getBoundingClientRect();
     const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
     return hit===el || el.contains(hit);
    })).toBe(true);
   }
   async function fits(selector = '.mp-body') {
    await expect.poll(() => panel.locator(selector).evaluate(node => ({
     widthOverflow:node.scrollWidth-node.clientWidth,
     clippedTabs:[...node.querySelectorAll('.mp-tabs button,[role=tab]')].filter(tab => {
      const box=tab.getBoundingClientRect();
      return box.width && (box.left<node.getBoundingClientRect().left-.5 || box.right>node.getBoundingClientRect().right+.5);
     }).length,
    }))).toMatchObject({widthOverflow:0,clippedTabs:0});
    await expect(control(page,'done')).toBeInViewport();
   }

   await select(page,4,0);
   await toolbar('stroke').tap();
   await expect(strokeRows.locator(strokeSelector)).toHaveCount(5);
   await choose('strokeEnabled','true').tap();
   await choose('strokeStyle','dashed').tap();
   await expect(choose('strokeStyle','dashed')).toHaveAttribute('aria-pressed','true');
   await checkRowSpacing(strokeRows,strokeSelector);
   expect(await strokeRows.locator(strokeSelector).evaluateAll(rows => rows.map(row => {
    const styles = getComputedStyle(row);
    return [styles.columnGap, styles.paddingTop, styles.paddingBottom, styles.boxShadow !== 'none'];
   }))).toEqual(Array.from({length:5},(_,i)=>['5px','5px','5px',i<4]));
   await expect(choose('strokeStyle','dashed')).toHaveCSS('min-width','44px');
   await fits();
   await attach(page,info,'stroke');
   await resize(short);
   await checkRowSpacing(strokeRows,strokeSelector);
   await reachable(lastStroke);
   await exact(lastStroke,'63');
   await exact(number('strokeWidth'),'4.5');
   await expect(number('strokeWidth')).toHaveValue('4.5');
   await reachable(lastStroke);
   await attach(page,info,'stroke-short');
   await strokeRows.locator('[data-mp-paint-color]').tap();
   await expect(panel.locator('.mp-rich-color-editor')).toBeVisible();
   await fits();
   await reachable(panel.locator('[data-mp-hex]'));
   await attach(page,info,'stroke-picker-short');

   for (const size of [short,viewport]) {
    await resize(size);
    await toolbar('font').tap();
    await action('expand').tap();
    await fits();
    await reachable(panel.locator('.mp-font-scroll button').last());
    if(size===short)await attach(page,info,'font-short');
    await toolbar('size').tap();
    await fits('.mp-pill');
    await reachable(panel.locator('.mp-auto-font input'));
    await toolbar('color').tap();
    await action('expand').tap();
    await fits();
    await reopen(0);
    await action('gradientSettings').tap();
    await panel.locator('[data-mp-fill-mode=gradient]').tap();
    await fits();
    await reachable(panel.locator('summary'));
    await panel.locator('[data-mp-fill-mode=solid]').tap();
    await reopen(4,0);
    await toolbar('format').tap();
    await fits();
    await command('underlineSettings').tap();
    await checkRowSpacing(strokeRows,'[data-mp-paint-row^=underline]');
    await reachable(panel.locator('[data-mp-paint-key=underlineOpacity]'));
    await action('back').tap();
    await command('listSettings').tap();
    await fits();
    await action('back').tap();
    await command('case').tap();
    await fits();
    await reachable(panel.locator('[data-mp-text-case]').last());
    await action('back').tap();
    await command('typography').tap();
    await fits();
    await reachable(panel.locator('[data-typography-reset]'));
    await toolbar('spacing').tap();
    await fits();
    await reachable(panel.locator('[data-mp-valign=bottom]'));
    await attach(page,info,size===short?'spacing-short':'spacing');
    await toolbar('opacity').tap();
    await fits();
    await reachable(field('data-mp-key','opacity'));
    await toolbar('effects').tap();
    await fits();
    await reachable(panel.locator('[data-mp-effect]').last());
    await panel.locator('[data-mp-effect-instance=m24-shadow]').tap();
    await fits();
    await reachable(panel.locator('[data-mp-fx-pick]').last());
   }
   await resize({ width: viewport.height, height: viewport.width });
   await fits();
   await toolbar('font').tap();
   await action('expand').tap();
   await fits();
   await reachable(panel.locator('.mp-font-scroll button').last());
   await resize(viewport);
   await fits();
   await control(page, 'done').tap();
   await expect(rich(page)).toHaveCount(0);
  });
 });
}

test.describe('M2.4 source and document integrity', () => {
 test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true,userAgent:android,actionTimeout:7000});
 test.setTimeout(120_000);

 test('confirmed input keeps unaffected paragraphs and list measurements',async ({page,context})=>{
  const lines=Array.from({length:12},(_,i)=>'Текст 👩‍💻 номер '+(i+1)+' и продолжение строки');
  lines.splice(3,0,'');
  const text=lines.join('\n');
  const offsets=[0,...[...text.matchAll(/\n/g)].map(match=>match.index+1)];
  await setup(page,'template','',false,{layer:{
   text,textAlign:'left',
   paragraphRuns: offsets.map((start,i)=>({start,style:i===4?{listKind:'bullet',listMarker:'◆'}:{
    listKind:'ordered',...(i===0?{listStart:90}:{}),listMarkerSize:i%2?100:115,
   }})),
   textRuns:[{start:offsets[7],end:offsets[7]+4,style:{fontFamily:'Arial',fontSize:19,underline:true}}],
  }});
  await preference(page,'rich');
  await edit(page);
  await expect(source(page).locator('[data-list-marker]').last()).toHaveCSS('--marker-y',/px/);
  const markerLayout=()=>source(page).evaluate(host=>[...host.children].map(node=>[
   node.dataset.listMarker,node.style.getPropertyValue('--list-indent'),
   node.style.getPropertyValue('--marker-x'),node.style.getPropertyValue('--marker-y'),
  ]));
  await source(page).evaluate(host=>{
   const rects=Range.prototype.getClientRects;
   window.m24Nodes=[...host.children];
   window.m24Measured=[];
   Range.prototype.getClientRects=function(){
    const paragraph=this.startContainer.parentElement?.closest('#source > [data-list-marker]');
    if(paragraph)window.m24Measured.push([...host.children].indexOf(paragraph));
    return rects.call(this);
   };
  });
  const point=offsets[4]+lines[4].length;
  await select(page,point);
  await page.keyboard.insertText('я');
  const edited=text.slice(0,point)+'я'+text.slice(point);
  expect(await value(page)).toBe(edited);
  expect(await selection(page)).toEqual([point+1,point+1]);
  await expect.poll(()=>page.evaluate(()=>[...new Set(window.m24Measured)])).toEqual([4]);
  expect(await source(page).evaluate(host=>[...host.children].flatMap((node,i)=>node===window.m24Nodes[i]?[]:[i]))).toEqual([4]);
  const incremental=await markerLayout();
  await control(page,'undo').tap();
  expect(await value(page)).toBe(text);
  await control(page,'redo').tap();
  expect(await value(page)).toBe(edited);
  await expect.poll(markerLayout).toEqual(incremental);

  await page.evaluate(()=>{window.m24Measured.length=0;});
  await page.setViewportSize({width:360,height:382});
  await expect(rich(page)).toHaveAttribute('data-short','');
  await expect.poll(()=>page.evaluate(()=>new Set(window.m24Measured).size)).toBe(lines.filter(Boolean).length);
  const resized=await markerLayout();
  await control(page,'undo').tap();
  await control(page,'redo').tap();
  await expect.poll(markerLayout).toEqual(resized);
  await source(page).focus();
  await select(page,offsets[6]+1,offsets[3]);
  const cdp=await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:'ё',selectionStart:1,selectionEnd:1});
  await phase(page,'composing');
  await cdp.send('Input.insertText',{text:'ё'});
  await phase(page,'recovery');
  await rich(page).getByRole('button',{name:'Восстановить подтверждённое'}).tap();
  expect(await value(page)).toBe(edited);
 });

 test('transformed layer retains compound styling, history and offline PNG',async ({page,context})=>{
  const text='H2O x2 "тест"\nstraße -- пункт\n\nещё один 👩‍💻';
  const next=text.indexOf('\n')+1;
  const {template}=await setup(page,'template','',false,{layer:{
   text,w:250,h:145,rotation:12,flipX:true,autoFontSize:true,
   stroke:'#241536',strokeWidth:1,
   textRuns:[
    {start:0,end:1,style:{fontFamily:'Arial',fontSize:13,textColor:'#963052',strikethrough:true}},
    {start:1,end:2,style:{baselineShift:'sub',fontSize:20,underline:true,underlineDetails:{style:'dotted',color:'#3851a5'}}},
   ],
   paragraphRuns:[{start:0,style:{listKind:'bullet',listMarker:'◆'}},{start:next,style:{listKind:'ordered',listStart:9}}],
   effects:[{id:'m24-shadow-a',type:'dropShadow',x:3,y:4,opacity:70,radius:8,color:'#050505'},
    {id:'m24-shadow-b',type:'dropShadow',x:7,y:8,opacity:55,radius:11,color:'#583c8f'},
    {id:'m24-noise',type:'noise',size:2,density:64,amount:30,seed:42,opacity:47}],
  },fallbacks:[
   ['Маска и поворот',{rotation:13,layerMaskSrc:'data:image/png;base64,AA=='}],
   ['Отражение Y',{flipY:true}],
  ]});
  const original=findLayer(await exportedDocument(page));
  const baselinePNG=(await exportPNG(page)).image.data;
  await preference(page,'rich');
  await edit(page);
  await expect.poll(async()=>PNG.sync.read(Buffer.from((await preview(page)).split(',')[1],'base64')).data.equals(baselinePNG)).toBe(true);
  expect(await control(page,'outline').evaluate(node=>node.style.transform)).toBe('rotate(12deg)');
  const previewGeometry=await control(page,'preview-viewport').evaluate(node=>{
   const viewport=node.getBoundingClientRect(), outline=node.querySelector('#outline').getBoundingClientRect();
   return {viewport:[viewport.width,viewport.height],outline:[outline.width,outline.height]};
  });
  expect(previewGeometry.outline.every((dimension,i)=>dimension<=previewGeometry.viewport[i])).toBe(true);
  await control(page,'layer-button').tap();
  await expect(control(page,'text-layers').getByRole('button',{name:'Маска и поворот · классический'})).toBeVisible();
  await control(page,'text-layers').getByRole('button',{name:'Отражение Y',exact:true}).tap();
  await expect(source(page)).toBeFocused();
  expect(await value(page)).toBe('Отражение Y');
  await control(page,'layer-button').tap();
  await control(page,'text-layers').getByRole('button',{name:'Заголовок',exact:true}).tap();
  const {panel,toolbar,action,exact,field,undo,redo,reopen}=appearanceTools(page);
  await reopen(2,1);
  await toolbar('spacing').tap();
  const bottom=panel.locator('[data-mp-valign=bottom]');
  await bottom.tap();
  await expect(bottom).toHaveAttribute('aria-pressed','true');
  await highlighted(page).toEqual(['2']);
  await undo.tap();
  await expect(bottom).toHaveAttribute('aria-pressed','false');
  await redo.tap();
  await expect(bottom).toHaveAttribute('aria-pressed','true');
  await toolbar('format').tap();
  await panel.locator('[data-mp-format=underlineSettings]').tap();
  await exact(field('data-mp-paint-field','underlineThickness'),'3');
  await action('back').tap();
  await reopen(next+6,next);
  await panel.locator('[data-mp-format=case]').tap();
  await panel.locator('[data-mp-text-case=upper]').tap();
  await action('back').tap();
  await panel.locator('[data-mp-format=typography]').tap();
  await panel.locator('[data-typography-master]').tap();
  await reopen(text.length);
  await toolbar('color').tap();
  await action('expand').tap();
  await action('gradientSettings').tap();
  await panel.locator('[data-mp-fill-mode=gradient]').tap();
  await panel.locator('[data-mp-gradient-style="45"]').tap();
  await toolbar('effects').tap();
  await panel.locator('[data-mp-effect-instance=m24-shadow-b]').tap();
  await exact(field('data-mp-effect-key','x'),'21.5');
  const rendered=await preview(page);
  expect(await value(page)).toBe(text);
  expect(findLayer(await memory(page,template))).toEqual(original);
  await control(page,'done').tap();
  const updated=findLayer(await exportedDocument(page));
  expect(updated).toMatchObject({
   text, x:original.x,y:original.y,w:original.w,h:original.h,rotation:12,flipX:true,
   verticalAlign:'bottom',autoFontSize:true,fillType:'gradient',gradientAngle:45,typography:{enabled:true},
   stroke:original.stroke,strokeWidth:original.strokeWidth,paragraphRuns:original.paragraphRuns,
   effects:original.effects.map(fx=>fx.id==='m24-shadow-b'?{...fx,x:21.5}:fx),
  });
  expect(updated.textRuns).toEqual([
   original.textRuns[0],
   {start:1,end:2,style:{...original.textRuns[1].style,underlineDetails:{...original.textRuns[1].style.underlineDetails,thickness:3}}},
   {start:next,end:next+6,style:{textCase:'upper'}},
  ]);
  const expectedPNG=PNG.sync.read(Buffer.from(rendered.split(',')[1],'base64')).data;
  expect((await exportPNG(page)).image.data.equals(expectedPNG)).toBe(true);
  await page.locator('#undoBtn').tap();
  expect(findLayer(await exportedDocument(page)).effects).toEqual(original.effects);
  await page.locator('#redoBtn').tap();
  await expect.poll(async()=>findLayer(await memory(page,template))).toEqual(updated);

  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>undefined));
  await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await openLibraryDocument(page,template.id);
  await preference(page,'classic');
  await edit(page);
  await expect(page.locator('#inlineText')).toHaveValue(text);
  await page.locator('#mobileConfirm').tap();
  await preference(page,'rich');
  await edit(page);
  await expect.poll(()=>preview(page)).toBe(rendered);
  await reopen(text.length);
  await page.keyboard.insertText('я');
  await control(page,'more-button').tap();
  await control(page,'more').getByRole('button',{name:'Отменить правку'}).tap();
  expect(findLayer(await exportedDocument(page))).toEqual(updated);
  expect((await exportPNG(page)).image.data.equals(expectedPNG)).toBe(true);
 });
});

// Opt-in profiling on a built distribution. Keep timed operations serial and
// leave CPU sampling off for latency runs.
if (process.env.KARTOCHNAYA_M24_PROFILE) test.describe('M2.4 profile', () => {
 test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: android });
 test.setTimeout(180_000);

 for (const [label, count] of [['ordinary', 5], ['long', 64], ['list100', 100], ['list400', 400], ['complex', 6]]) {
  test(label, async ({ page, context }, info) => {
   const lines = Array.from({ length: count }, (_, i) =>
    ('Пункт ' + (i + 1) + ' · запись 👩‍💻 "образец" ').repeat(label === 'long' ? 4 : i % 4 === 0 ? 2 : 1).trimEnd()
      .slice(0, label === 'long' ? 99 : undefined));
   const text = lines.join('\n');
   let start = 0;
   const paragraphRuns = [], textRuns = [];
   for (const [i, line] of lines.entries()) {
    if (label !== 'long') paragraphRuns.push({ start, style: i % 10 === 9 ?
     { listKind:'bullet', listMarker: i % 20 === 9 ? '◆' : '🌿', listMarkerSize: 85 } :
     { listKind:'ordered', ...(i % 10 === 0 ? { listStart: 90 } : {}), listMarkerSize: i % 4 ? 100 : 115 } });
    if (i % 3 === 0) textRuns.push({ start, end:start + 5, style:{ fontFamily:'Arial', fontSize:18, textColor:'#5233a8', underline:true } });
    start += line.length + 1;
   }
   const layer = { text, textRuns, paragraphRuns, textAlign: 'left' };
   if (label === 'complex') Object.assign(layer, {
    fillType:'gradient', fill:'#3f6185', fill2:'#d98155', fillAlpha1:20, fillAlpha2:80, autoFontSize:true,
    strokeWidth:3, strokeStyle:'dotted', strokeOpacity:65, stroke:'#201537',
    effects:[{id:'m24-shadow-a',type:'dropShadow',x:3,y:4,opacity:70,radius:8,color:'#050505'},
     {id:'m24-shadow-b',type:'dropShadow',x:7,y:8,opacity:55,radius:11,color:'#583c8f'},
     {id:'m24-noise',type:'noise',size:2,density:64,amount:30,seed:42,opacity:47}],
   });
   await setup(page,'template','',false,{layer});
   await preference(page,'rich');
   await edit(page);
   const cdp = await context.newCDPSession(page);
   const settled = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
   const summarize = values => {
    const sorted = values.toSorted((a,b) => a-b);
    return [.5,.95,1].map(p => Math.round(sorted[Math.ceil(sorted.length*p)-1]*10)/10);
   };
   await page.evaluate(() => document.fonts.ready.then(() => undefined));
   await settled();
   await source(page).evaluate(host => {
    const stats = window.m24Timing = { latency:[], tasks:[] };
    new PerformanceObserver(entries => stats.tasks.push(...entries.getEntries().map(entry => entry.duration)))
     .observe({type:'longtask'});
    host.addEventListener('beforeinput', event => {
     if (!event.isComposing && event.inputType === 'insertText') record();
    }, true);
    host.addEventListener('compositionend', record, true);
    for (const id of ['undo','redo']) document.querySelector('#mobileRichText #' + id).addEventListener('click', record, true);
    function record() {
     const start = performance.now();
     requestAnimationFrame(() => requestAnimationFrame(() => stats.latency.push(performance.now()-start)));
    }
   });
   await cdp.send('Performance.enable');
   const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({name,value}) => [name,value]));
   const {panel,toolbar,undo,redo,exact,field,reopen} = appearanceTools(page);
   const result = {};
   async function measure(name, operation, nextFrame = true, count = 24) {
    for(let i=0;i<5;i++){await operation(i);await settled();}
    const since = await page.evaluate(() => {
     window.m24Timing.latency.length = window.m24Timing.tasks.length = 0;
     return performance.now();
    });
    const before = await metrics();
    const sampleCPU = process.env.KARTOCHNAYA_M24_PROFILE === 'cpu';
    if(sampleCPU){await cdp.send('Profiler.enable');await cdp.send('Profiler.start');}
    for(let i=0;i<count;i++){await operation(i+5);await settled();}
    if(sampleCPU){
     const {profile} = await cdp.send('Profiler.stop');
     await writeFile(info.outputPath(label+'-'+name+'.cpuprofile'),JSON.stringify(profile));
    }
    const after = await metrics();
    const {latency,tasks} = await page.evaluate(() => window.m24Timing);
    const frames = (await trace(page)).filter(e=>e.event==='preview'&&e.ms>=since);
    expect(frames.length).toBeGreaterThanOrEqual(count);
    if(nextFrame)expect(latency).toHaveLength(count);
    result[name] = { samples:count, frames:frames.length, inputToSecondFrameMs:summarize(latency),
     queuedToPaintMs:summarize(frames.map(e=>e.queuedToPaintMs)), paintMs:summarize(frames.map(e=>e.paintMs)),
     layouts:after.LayoutCount-before.LayoutCount, layoutMs:Math.round((after.LayoutDuration-before.LayoutDuration)*1000),
     longTasks:tasks.length, longestTaskMs:Math.max(0,...tasks) };
   }
   await select(page,text.length);
   await measure('input', () => page.keyboard.insertText('я'));
   expect(await value(page)).toBe(text+'я'.repeat(29));
   if (label === 'ordinary') {
    await reopen(text.length + 29);
    await measure('ime', async () => {
     await cdp.send('Input.imeSetComposition',{text:'ё',selectionStart:1,selectionEnd:1});
     await cdp.send('Input.insertText',{text:'ё'});
     await phase(page,'confirmed');
    });
    expect(await value(page)).toBe(text+'я'.repeat(29)+'ё'.repeat(29));
    await measure('undoRedo', i => (i % 2 ? redo : undo).tap());
   }
   if (label === 'complex') {
    const settings = async () => {
     await toolbar('effects').tap();
     await panel.locator('[data-mp-effect-instance=m24-shadow-b]').tap();
    };
    await settings();
    await measure('exact', i => exact(field('data-mp-effect-key','x'),String(i+20)),false);
    await settings();
    const range = panel.locator('input[type=range][data-mp-effect-key=x]');
    await measure('gesture', i => dragControl(context,page,range,(i%2?1:-1)*60),false,12);
   }
   console.log('M2.4', JSON.stringify({label,units:text.length,...result}));
  });
 }
});
