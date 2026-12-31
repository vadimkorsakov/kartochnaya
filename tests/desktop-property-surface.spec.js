const {test, expect, openHome, createDocument, addShape, importPayload, records, openLibraryDocument, exportPNG, exportedDocument} = require('./helpers');
const {writeFile}=require('node:fs/promises');
const {model} = require('./support/text-interaction');
const fixture = require('./fixtures/visual-text.json');

const surface = '#desktopPropertySurface';
const launcher = '[data-ins-command=typography]';
const editor = '#inlineWysiwyg';

async function setup(page, mode) {
  await page.addInitScript(mode => localStorage.setItem('kartochnaya-ui-fill-mode-v1', mode), mode);
  await openHome(page);
  const payload = structuredClone(fixture);
  Object.assign(payload.document.elements[0], {
    id: 'properties-text', fontFamily: 'Arial', name: 'Типографика · длинное имя текстового слоя',
    text: 'Привет 😀 мир\nВторая строка', textRuns: [{start: 0, end: 6, style: {fontWeight: '700'}}],
  });
  await importPayload(page, payload);
  const doc = (await records(page, 'docs')).find(d => d.title === 'Visual fixed font (импорт)');
  await openLibraryDocument(page, doc.id);
  await page.locator('#layers .layer-name').click();
  return doc.id;
}

async function select(page, anchor, focus) {
  await page.locator(editor).evaluate((el, {anchor, focus}) => {
    el.focus();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const point = offset => {
      for (const node of nodes) {
        if (offset <= node.length) return [node, offset];
        offset -= node.length;
      }
    };
    getSelection().setBaseAndExtent(...point(anchor), ...point(focus));
  }, {anchor, focus});
}

async function range(page) {
  return page.locator(editor).evaluate(el => {
    const selection = getSelection();
    const offset = (node, index) => {
      const range = document.createRange();
      range.setStart(el, 0);
      range.setEnd(node, index);
      return range.toString().length;
    };
    return [offset(selection.anchorNode, selection.anchorOffset), offset(selection.focusNode, selection.focusOffset)];
  });
}

for (const mode of ['float', 'panel']) {
  test('desktop properties preserve backward WYSIWYG range and history in ' + mode, async ({page},info) => {
    const id = await setup(page, mode);
    await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
    const beforeSave = (await records(page,'docs')).find(doc => doc.id === id);
    const history = () => page.locator('#historyEntries .history-entry').count();
    const beforeHistory = await history();
    const original = await model(page);
    const initialPixels = (await exportPNG(page)).bytes;
    const container = page.locator(surface);
    const opener = page.locator(launcher);
    const width = (await page.locator('#rightPanel').boundingBox()).width;
    for (const field of await page.locator('#inspector :is(.desktop-metric,.ins-geometry-field,.desktop-font-search) input').all()) {
      await field.focus();
      expect(await field.evaluate(el => [
        getComputedStyle(el).outlineStyle,
        getComputedStyle(el.closest('.desktop-metric,.ins-geometry-field,.desktop-font-search')).outlineStyle,
      ])).toEqual(['none','solid']);
    }
    await opener.click();
    await expect(container).toHaveAttribute('data-mode', mode);
    await expect(container.locator('.desktop-type-basic')).toHaveCount(mode==='panel'?1:0);
    await expect(page.locator('#inspector .desktop-type-basic')).toHaveCount(1);
    await page.keyboard.down('Space');
    await expect(page.locator('#stageScroller')).toHaveClass(/hand-mode/);
    await page.keyboard.up('Space');
    await expect(page.locator('#stageScroller')).not.toHaveClass(/hand-mode/);
    if (mode === 'float') {
      const start = await container.boundingBox();
      const head = await container.locator('header').boundingBox();
      await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
      await page.mouse.down();
      await page.mouse.move(head.x + head.width / 2 - 60, head.y + head.height / 2 + 25, {steps: 4});
      await page.mouse.up();
      await expect.poll(async () => (await container.boundingBox()).x).toBeLessThan(start.x - 50);
    } else await expect(page.locator('#inspectorContent')).toBeHidden();
    expect((await page.locator('#rightPanel').boundingBox()).width).toBe(width);
    await page.keyboard.press('Escape');
    await expect(container).toBeHidden();
    await expect(opener).toBeFocused();
    expect(await model(page)).toEqual(original);
    expect(await history()).toBe(beforeHistory);
    expect((await records(page,'docs')).find(doc => doc.id === id)).toEqual(beforeSave);
    expect((await exportPNG(page)).bytes.equals(initialPixels)).toBe(true);

    await page.locator('[data-ins-command=edit]').click();
    await expect(page.locator(editor)).toBeFocused();
    await select(page, 11, 6);
    await expect.poll(() => range(page)).toEqual([11, 6]);
    await opener.click();
    await container.locator('[data-text-decoration=underline]').click();
    await expect(page.locator(editor)).toBeVisible();
    await expect(page.locator('#underlinePanel')).toBeVisible();
    await container.locator('[data-property-back]').click();
    const edited = await model(page);
    expect(edited.text).toBe(original.text);
    expect(edited.textRuns).toEqual([...original.textRuns, {start: 6, end: 11, style: {underline: true}}]);
    await page.locator(editor).focus();
    await expect.poll(() => range(page)).toEqual([11, 6]);
    await page.keyboard.press('Control+z');
    expect(await model(page)).toEqual(original);
    await page.keyboard.press('Control+Shift+z');
    expect(await model(page)).toEqual(edited);
    await expect.poll(() => range(page)).toEqual([11, 6]);
    await page.keyboard.press('Control+z');
    await select(page, 6, 11);
    await container.locator('[data-text-decoration=underline]').click();
    expect(await model(page)).toEqual(edited);
    await page.locator(editor).focus();
    await expect.poll(() => range(page)).toEqual([6, 11]);
    await page.keyboard.press('Control+Enter');
    await expect(page.locator(editor)).toBeHidden();
    await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
    expect(await history()).toBe(beforeHistory+1);
    expect((await records(page,'docs')).find(doc => doc.id === id).elements[0]).toEqual(edited);
    const png=info.outputPath('formatted-'+mode+'.png');
    await writeFile(png,(await exportPNG(page)).bytes);
    await info.attach('formatted PNG',{path:png,contentType:'image/png'});
    await page.reload();
    await openLibraryDocument(page,id);
    expect(await model(page)).toEqual(edited);
  });
}

test('late underline input after switching documents cannot change either document', async ({page}) => {
  const id = await setup(page, 'float');
  const before = await model(page);
  await page.locator('#documentTabsHome').click();
  await createDocument(page, 'Второй документ');
  await addShape(page);
  const second = await exportedDocument(page);
  await page.locator('#documentTabsScroll .document-tab').filter({hasText:'Visual fixed font'}).click();
  await page.locator(launcher).click();
  await page.locator(surface+' [data-text-decoration=underline]').press('ArrowDown');
  const input = page.locator('#underlinePanel [data-underline-range=thickness]');
  await expect(input).toBeVisible();
  await input.evaluate(field=>{
    window.staleThickness=field;
    field.value='10';
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await page.locator('#documentTabsScroll .document-tab').filter({hasText:'Второй документ'}).click();
  await expect(page.locator(surface)).toBeHidden();
  await page.evaluate(()=>window.staleThickness.dispatchEvent(new Event('change',{bubbles:true})));
  expect((await exportedDocument(page)).elements).toEqual(second.elements);
  await page.locator('#documentTabsScroll .document-tab').filter({hasText:'Visual fixed font'}).click();
  expect(await model(page)).toEqual(before);
  expect((await records(page,'docs')).find(doc=>doc.id===id).elements[0]).toEqual(before);
});

test('blend applies to the object while a text range is active and leaves its runs intact', async ({page}) => {
  await setup(page, 'float');
  const original = await model(page);
  const initialPixels = (await exportPNG(page)).bytes;
  await page.locator('[data-ins-command=edit]').click();
  await select(page, 11, 6);
  await page.getByRole('combobox',{name:'Режим наложения объекта'}).selectOption('multiply');
  const changed=await model(page);
  expect(changed).toEqual({...original,blendMode:'multiply'});
  await page.locator('#inlineText').focus();
  expect(await page.locator('#inlineText').evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection])).toEqual([6,11,'backward']);
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('#inlineText')).toBeHidden();
  expect((await exportPNG(page)).bytes.equals(initialPixels)).toBe(false);
  await page.locator('#undoBtn').click();
  expect(await model(page)).toEqual(original);
  expect((await exportPNG(page)).bytes.equals(initialPixels)).toBe(true);
});

test('layer row menu can duplicate and delete without inspector controls', async ({page}) => {
  await setup(page, 'float');
  const original = await model(page);
  const row=page.locator(`#layers [data-layer="${original.id}"]`);
  await row.locator('[data-layer-menu]').press('Enter');
  await page.getByRole('menuitem',{name:/Дублировать/}).click();
  const items=(await exportedDocument(page)).elements;
  expect(items).toHaveLength(2);
  const copy=items.find(item=>item.id!==original.id);
  expect(copy.textRuns).toEqual(original.textRuns);
  await page.locator(`#layers [data-layer="${copy.id}"] [data-layer-menu]`).click();
  await page.getByRole('menuitem',{name:/Удалить/}).click();
  expect((await exportedDocument(page)).elements).toEqual([original]);
});

test('panel shares live font controls across placement changes and keeps the selected range', async ({page}) => {
  await setup(page, 'panel');
  await page.locator('[data-ins-command=edit]').click();
  await select(page, 11, 6);
  await page.locator(launcher).click();
  const container=page.locator(surface);
  const search=container.locator('[data-ui-font-search]');
  await search.fill('Georgia');
  await search.press('Space');
  await expect(search).toHaveValue('Georgia ');
  await expect(page.locator('#stageScroller')).not.toHaveClass(/hand-mode/);
  await search.press('Backspace');
  await container.locator('[data-font-option="Georgia"]').click();
  await expect.poll(()=>range(page)).toEqual([11,6]);
  const size=container.locator('[data-key=fontSize]');
  await size.fill('32');
  await size.press('Enter');
  await page.locator(editor).focus();
  await expect.poll(()=>range(page)).toEqual([11,6]);
  expect((await model(page)).textRuns).toContainEqual({start:6,end:11,style:{fontFamily:'Georgia',fontSize:32}});
  await container.locator('[data-property-mode]').click();
  await expect(container.locator('.desktop-type-basic')).toHaveCount(0);
  await expect(page.locator('#inspectorContent [data-ui-font-search]')).toHaveValue('Georgia');
  await container.locator('[data-property-mode]').click();
  await expect(container.locator('[data-key=fontSize]')).toHaveValue('32');
  await page.locator(editor).focus();
  await page.keyboard.press('Control+z');
  expect((await model(page)).textRuns).toContainEqual({start:6,end:11,style:{fontFamily:'Georgia'}});
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(()=>range(page)).toEqual([11,6]);
});

test('compact leading units, reset and precise values use the same document properties', async ({page}) => {
  await setup(page, 'float');
  const metrics=page.locator('.desktop-font-metrics');
  const field=key=>metrics.locator('[data-key='+key+']');
  const trigger=metrics.locator('[data-line-height-unit-trigger]');
  const menu=page.locator('#lineHeightUnitMenu');
  const chooseUnit=async(key,viaKeyboard=false)=>{
    if(viaKeyboard){await trigger.focus();await page.keyboard.press('Enter');}
    else await trigger.click();
    await expect(menu).toBeVisible();
    await menu.locator(`[data-lh-option="${key}"]`).click();
    await expect(menu).toBeHidden();
  };
  const initial=await model(page);
  await field('fontSize').fill('1000');
  await field('fontSize').press('Enter');
  await field('letterSpacing').fill('-2.5');
  await field('letterSpacing').press('Enter');
  expect(await model(page)).toMatchObject({fontSize:1000,letterSpacing:-2.5});
  await chooseUnit('px');
  expect((await model(page)).lineHeight.unit).toBe('px');
  await chooseUnit('auto',true);
  await expect(field('lineHeight')).toBeDisabled();
  await expect(field('lineHeight')).toHaveAttribute('placeholder','Авто');
  // Verify keyboard navigation + Escape inside menu
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await chooseUnit('legacy');
  await expect(field('lineHeight')).toBeEnabled();
  expect(typeof (await model(page)).lineHeight).toBe('number');
  await chooseUnit('reset');
  await expect(metrics.locator('[data-leading-unit-label]')).toHaveText('×');
  expect((await model(page)).lineHeight).toBeGreaterThan(0);
  expect((await model(page)).textRuns).toEqual(initial.textRuns);
});

test('Escape dismisses the active export menu before the typography surface', async ({page}) => {
  await setup(page, 'float');
  await page.locator(launcher).click();
  await page.locator('#desktopExportTrigger').click();
  await expect(page.locator('#desktopExportMenu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#desktopExportMenu')).toBeHidden();
  await expect(page.locator(surface)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator(surface)).toBeHidden();
  await expect(page.locator(launcher)).toBeFocused();
});
