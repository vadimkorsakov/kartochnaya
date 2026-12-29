const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { test: browserTest } = require('@playwright/test');
const { test, expect, openHome, records, openLibraryDocument, importPayload, canvasPoint, exportPNG, addShape, openDesktopExport } = require('../../tests/helpers');

const root = path.resolve(__dirname, '../..');
const incoming = 'Правки из Figma';
const change = 'Edited in Kartochnaya';
const ready = page => expect(page.locator('#figmaExchangeConfirm')).toBeEnabled();

async function fixture(kind = 'card', title = incoming, family = 'Nimbus Sans', { series = false } = {}) {
  const { encodeExchange, EXCHANGE_FORMAT, typographyEnvelope } = await import('../../src/exchange/index.mjs');
  const transform = (x, y) => [[1, 0, x], [0, 1, y]];
  const base = { font: { family, style: 'Regular' }, size: 23, letterSpacing: .5, lineHeight: 1.2,
    fill: { color: '#202020', opacity: 1 }, decoration: 'NONE' };
  const rect = { kind: 'rect', id: 'bg', name: 'Rectangle', visible: true, locked: false, opacity: 1,
    w: 70, h: 60, transform: transform(225, 125), fill: { color: '#145fe5', opacity: 1 }};
  const layer = { kind: 'text', id: 'headline', name: 'Editable text', visible: true, locked: false, opacity: 1,
    w: 260, h: 36, transform: transform(24, 24), text: { value: 'Список 👩‍🚀\nСкрытая строка\n', base, runs: [
      { ...base, start: 0, end: 6, size: 27, fill: { color: '#b02027', opacity: 1 }, decoration: 'UNDERLINE',
        underline: { pattern: 'DOTTED' } },
    ], paragraphs: [{ start: 0, end: 12, list: 'UNORDERED' }], clip: true, vertical: 'TOP', align: 'LEFT' }};
  const image = await readFile(path.join(root, 'tests/fixtures/sample.png'));
  const { sha256Hex } = await import('../../src/exchange/zip.mjs');
  const { fill, ...shape } = rect;
  const photo = { ...shape, id: 'photo', name: 'Current Figma photo', transform: transform(145, 130),
    image: { id: sha256Hex(image), mode: 'FIT' } };
  const documents = [{ id: 'incoming', name: title, kind, slides: [{ id: 'frame', name: title, width: 320, height: 240,
    background: { color: '#ffffff', opacity: 1 }, nodes: [rect, layer, photo] }] }];
  if (series) documents[0].slides.push({
    id: 'detail', name: 'Второй холст', width: 420, height: 300, background: { color: '#adcbaa', opacity: .8 },
    nodes: [{ id: 'group', name: 'Фото и текст', kind: 'group', visible: true, locked: false, children: [photo, layer] }],
  });
  return Buffer.from(encodeExchange({ format: EXCHANGE_FORMAT, ...typographyEnvelope(documents, ['raster.png']),
    producer: { id: 'figma', version: 'test' }, createdAt: '2026-12-01T00:00:00.000Z', diagnostics: [], documents,
    assets: [{ bytes: image }] }).bytes);
}

async function chooseFile(page, buffer) {
  await page.locator('[data-home-nav=export]').click();
  const [dialog] = await Promise.all([
    page.waitForEvent('filechooser'), page.locator('#projectFigmaImportBtn').click(),
  ]);
  await dialog.setFiles({ name: 'changed.kartofx', mimeType: 'application/zip', buffer });
}
async function save(page) {
  await ready(page);
  await page.locator('#figmaExchangeConfirm').click();
  await expect(page.locator('#figmaExchangeStatus')).toContainText('Создано документов');
}

function droppedFile(name, bytes, type = '') {
  return { name, bytes: [...Buffer.from(bytes)], type };
}

async function dropFiles(target, files, repeat = false) {
  expect(await target.evaluate((node, { files, repeat }) => {
    const dataTransfer = new DataTransfer();
    for (const { name, bytes, type } of files)
      dataTransfer.items.add(new File([Uint8Array.from(bytes)], name, { type }));
    const dispatch = type => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    const prevented = [!dispatch('dragover'), !dispatch('drop')];
    if (repeat) prevented.push(!dispatch('drop'));
    return prevented;
  }, { files, repeat })).toEqual(repeat ? [true, true, true] : [true, true]);
}

for (const location of ['library', 'editor']) {
  test(`drops JSON projects and Figma packages once from the ${location}, preserving open documents`, async ({ page }) => {
    await openHome(page);
    const baseline = await records(page, 'docs');
    const [original] = baseline;
    await openLibraryDocument(page, original.id);
    await addShape(page);
    const originalTab = page.locator(`[data-tab-id="${original.id}"]`);
    if (location === 'library') await page.locator('#documentTabsHome').click();
    const target = page.locator(location === 'library' ? '#projectGrid' : '#stageScroller');
    const project = { id: 'json-project', name: 'Проект из JSON' };
    const document = { id: 'json-doc', projectId: project.id, title: 'Документ из JSON', type: 'template',
      width: 320, height: 240, background: '#ffffff', elements: [], groups: [] };
    const json = droppedFile('project.JSON', JSON.stringify({
      format: 'kartochnaya-project-v1', project, documents: [document],
    }), 'application/octet-stream');
    const pack = droppedFile('figma.KARTOFX', await fixture('template', incoming, 'Roboto'));
    const url = page.url();

    await dropFiles(target, [json], true);
    await expect(page.locator('#toast')).toContainText('Импортировано проектов: 1');
    const projects = (await records(page, 'projects')).filter(item => item.name === project.name + ' (импорт)');
    expect(projects).toHaveLength(1);
    let docs = await records(page, 'docs');
    expect(docs.filter(item => item.projectId === projects[0].id).map(item => item.title)).toEqual([document.title]);
    const saved = docs.find(item => item.id === original.id);
    expect(saved.elements).toHaveLength(original.elements.length + 1);
    await expect(originalTab).toBeVisible();
    if (location === 'editor') await originalTab.click();

    await dropFiles(target, [pack], true);
    await expect(page.locator('#figmaExchangeItems')).toContainText(incoming);
    await save(page);
    await page.locator('#figmaExchangeCancel').click();
    docs = await records(page, 'docs');
    expect(docs.filter(item => item.title === incoming)).toHaveLength(1);
    expect(docs).toHaveLength(baseline.length + 2);
    expect(docs.find(item => item.id === original.id)).toEqual(saved);
    await expect(originalTab).toBeVisible();
    await expect(page.locator('#projectFileDropZone')).toBeHidden();
    expect(page.url()).toBe(url);
  });
}

browserTest('bad file drops preserve data and the active tab and report how to correct the input', async ({ page }) => {
  await openHome(page);
  const docs = await records(page, 'docs'), projects = await records(page, 'projects');
  await openLibraryDocument(page, docs[0].id);
  const target = page.locator('#stageScroller'), toast = page.locator('#toast');
  const url = page.url();
  for (const [file, message] of [
    [droppedFile('notes.txt', 'text', 'text/plain'), 'Формат файла не поддерживается'],
    [droppedFile('broken.json', '{"format":'), 'Файл JSON повреждён'],
    [droppedFile('wrong.json', '{"data":[]}'), 'Неверный формат JSON КАРТОЧНОЙ'],
  ]) {
    await dropFiles(target, [file]);
    await expect(toast).toContainText(message);
  }
  await dropFiles(target, [droppedFile('broken.kartofx', 'broken archive')]);
  await expect(page.locator('#figmaExchangeStatus')).toContainText('повреждён');
  await page.locator('#figmaExchangeClose').click();
  expect(await records(page, 'docs')).toEqual(docs);
  expect(await records(page, 'projects')).toEqual(projects);
  await expect(page.locator(`[data-tab-id="${docs[0].id}"]`)).toHaveAttribute('aria-selected', 'true');
  expect(page.url()).toBe(url);
});

test('image, SVG and internal resource drops still reach their editing tools', async ({ page }) => {
  await openHome(page);
  const [doc] = await records(page, 'docs');
  await openLibraryDocument(page, doc.id);
  const png = droppedFile('drop.png', await readFile(path.join(root, 'tests/fixtures/sample.png')), 'image/png');
  await dropFiles(page.locator('#stageScroller'), [png]);
  await expect(page.locator('#toast')).toContainText('Изображение добавлено на холст');
  await expect.poll(async () => (await records(page, 'docs')).find(item => item.id === doc.id)
    .elements.filter(item => item.name === 'Фото · drop.png').length).toBe(1);
  await page.locator('#dockShapes').click();
  const svg = droppedFile('drop-shape.svg',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30"><rect width="30" height="30"/></svg>', 'image/svg+xml');
  await dropFiles(page.locator('#shapeTray'), [svg]);
  await expect(page.locator('#shapeSaveName')).toHaveValue('drop-shape');
  await page.locator('#shapeSaveConfirm').click();
  await expect(page.locator('#toast')).toContainText('Фигура добавлена');
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-filter=resource]').click();
  await dropFiles(page.locator('#projectGrid'), [png]);
  await expect(page.locator('#toast')).toContainText('Добавлено ресурсов: 1');
  page.once('dialog', dialog => dialog.accept('Проверка перемещения'));
  await page.locator('#resourceNewFolder').click();
  const folder = page.locator('#projectGrid [data-drop-folder]').filter({ hasText: 'Проверка перемещения' });
  const asset = page.locator('#projectGrid [data-assetid]').filter({ hasText: 'drop.png' });
  const folderId = await folder.getAttribute('data-drop-folder');
  const assetId = await asset.getAttribute('data-assetid');
  await asset.dragTo(folder);
  await expect.poll(async () => (await records(page, 'projects')).flatMap(project => project.resources)
    .find(item => item.id === assetId)?.folderId).toBe(folderId);
  await expect(page.locator('#projectFileDropZone')).toBeHidden();
});

test('mixed resource drops install font faces, persist image batches once and report corrupt files', async ({ page }) => {
  await openHome(page);
  await page.locator('[data-filter=resource]').click();
  const grid = page.locator('#projectGrid');
  const files = [
    droppedFile('badge.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="blue"/></svg>', 'image/svg+xml'),
    droppedFile('photo.png', await readFile(path.join(root, 'tests/fixtures/sample.png')), 'image/png'),
    droppedFile('broken.png', 'invalid PNG', 'image/png'),
  ];
  for (const file of ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf'])
    files.push(droppedFile(file, await readFile(path.join(root, 'tests/fixtures/fonts', file)), 'font/ttf'));
  await dropFiles(grid, files, true);
  await expect(page.locator('#toast')).toContainText('Не удалось открыть: broken.png');
  expect((await records(page, 'fonts')).map(font => font.weight).sort()).toEqual([400, 700]);
  const names = async () => (await records(page, 'projects')).flatMap(project => project.resources.map(asset => asset.name));
  expect(await names()).toEqual(['badge.svg', 'photo.png']);
  await dropFiles(grid, files.slice(0, 2));
  await expect(page.locator('#toast')).toContainText('Дубли: 2');
  await page.reload();
  await expect.poll(names).toEqual(['badge.svg', 'photo.png']);
});

test('one Figma package imports as a card and as a reusable independent template', async ({ page }) => {
  await openHome(page);
  const buffer = await fixture('card', 'Заготовка из Figma', 'Roboto');
  await chooseFile(page, buffer);
  await ready(page);
  const type = page.locator('#figmaExchangeDocumentType');
  await expect(type).toHaveValue('card');
  await save(page);
  await page.locator('#figmaExchangeCancel').click();
  await chooseFile(page, buffer);
  await ready(page);
  await type.selectOption('template');
  await save(page);
  await page.locator('#figmaExchangeCancel').click();
  const matching = (await records(page, 'docs')).filter(doc => doc.title === 'Заготовка из Figma');
  expect(matching.map(doc => doc.type).sort()).toEqual(['card', 'template']);
  const template = matching.find(doc => doc.type === 'template');
  await page.locator('[data-home-nav=workspace]').click();
  await page.locator('[data-filter=template]').click();
  await page.locator(`[data-docid="${template.id}"] [data-projectact=card]`).click();
  await expect.poll(async () => (await records(page, 'docs')).filter(doc => doc.type === 'card' && /Заготовка/.test(doc.title)).length).toBe(2);
  const saved = await records(page, 'docs');
  expect(saved.find(doc => doc.id === template.id)).toEqual(template);
  expect(saved.filter(doc => doc.type === 'card' && /Заготовка/.test(doc.title)).every(doc =>
    doc.elements.every(element => !template.elements.some(source => source.id === element.id)))).toBe(true);
});

test('a Figma series imports as one template and exports all canvases for a second import', async ({ page }) => {
  await openHome(page);
  const title = 'Серия из Figma';
  const imported = async () => (await records(page, 'docs')).filter(doc => doc.title === title);
  const importTemplate = async buffer => {
    await chooseFile(page, buffer);
    await ready(page);
    await page.locator('#figmaExchangeDocumentType').selectOption('template');
    await expect(page.locator('#figmaExchangeItems li')).toHaveCount(1);
    await expect(page.locator('#figmaExchangeItems')).toContainText('Второй холст · 420 × 300');
    await save(page);
    await expect(page.locator('#figmaExchangeStatus')).toContainText('Создано документов — 1.');
    await page.locator('#figmaExchangeCancel').click();
  };
  await importTemplate(await fixture('card', title, 'Roboto', { series: true }));
  const [template] = await imported();
  expect(template.type).toBe('template');
  expect(template.slides.map(s => s.label)).toEqual([title, 'Второй холст']);
  await page.locator('[data-home-nav=workspace]').click();
  await openLibraryDocument(page, template.id);
  await page.locator('#seriesSidebarList [data-side-slide="1"]').click();
  await expect(page.locator('#sizeLabel')).toHaveText('420 × 300 px');

  await openDesktopExport(page);
  await page.locator('#figmaExportBtn').click();
  const scope = page.locator('#figmaExchangeScopeSelect');
  await expect(scope).toBeEnabled();
  await scope.selectOption('series');
  await expect(page.locator('#figmaExchangeItems li')).toHaveCount(2);
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#figmaExchangeConfirm').click()]);
  const bytes = await readFile(await download.path());
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { documents: [doc], assets } = decodeExchange(bytes).value;
  expect(doc.kind).toBe('card');
  expect(doc.slides.map(s => [s.name, s.width, s.height])).toEqual([[title, 320, 240], ['Второй холст', 420, 300]]);
  expect(doc.slides[1].background).toEqual({ color: '#adcbaa', opacity: .8 });
  expect(doc.slides[1].nodes[0].children.map(n => n.kind)).toEqual(['rect', 'text']);
  expect(assets).toHaveLength(1);

  await page.locator('#documentTabsHome').click();
  await importTemplate(bytes);
  const copies = await imported();
  expect(copies).toHaveLength(2);
  const other = copies.find(d => d.id !== template.id);
  expect(other.type).toBe('template');
  expect(other.slides.map(s => s.label)).toEqual(template.slides.map(s => s.label));
  expect(other.slides[1].elements[0].imageSrc).toBe(template.slides[1].elements[0].imageSrc);
  expect(other.slides[1].elements[1].text).toBe(template.slides[1].elements[1].text);
  expect(other.slides[1].groups[0].name).toBe('Фото и текст');
});

test('system font catalog is lazy, persists exact font references and transfers without system access', async ({ page, browser }) => {
  const font = await readFile(path.join(root, 'tests/fixtures/fonts/DejaVuSans.ttf'));
  await page.addInitScript(base64 => {
    window.fontTestEvents = { queries: 0, bytes: 0 };
    window.queryLocalFonts = async () => {
      window.fontTestEvents.queries++;
      if (window.denyFontTest) throw new DOMException('Denied', 'NotAllowedError');
      return [{ family: 'QA Installed Sans', style: 'Regular', postscriptName: 'QAInstalledSans', fullName: 'QA Installed Sans',
        blob: async () => { window.fontTestEvents.bytes++; return new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]); } }];
    };
  }, font.toString('base64'));
  await openHome(page);
  await page.locator('[data-home-nav=fonts]').click();
  const catalog = page.locator('#systemFontCatalog');
  expect(await page.evaluate(() => window.fontTestEvents)).toEqual({ queries: 0, bytes: 0 });
  await page.evaluate(() => { window.denyFontTest = true; });
  await catalog.click();
  await expect(page.locator('#systemFontStatus')).toContainText('не разрешил');
  await page.evaluate(() => { window.denyFontTest = false; });
  await catalog.click();
  await expect(catalog).toContainText('Обновить');
  await expect(page.locator('#fontList')).toContainText('QA Installed Sans');
  expect(await page.evaluate(() => window.fontTestEvents.bytes)).toBe(0);
  await page.locator('[data-home-nav=workspace]').click();
  await importPayload(page, require('../../tests/fixtures/visual-text.json'));
  await expect.poll(async () => (await records(page,'docs')).some(doc => doc.title === 'Visual fixed font (импорт)')).toBe(true);
  const doc = (await records(page, 'docs')).find(doc => doc.title === 'Visual fixed font (импорт)');
  await openLibraryDocument(page, doc.id);
  const layer = doc.elements.find(element => element.type === 'text');
  await page.locator(`#layers [data-layer="${layer.id}"]`).click();
  await page.locator('[data-font-open]').click();
  await page.locator('[data-font-search]').fill('QA Installed Sans');
  await page.getByRole('option', { name: /QA Installed Sans/ }).click();
  await expect(page.locator('[data-font-current]')).toHaveText('QA Installed Sans');
  expect(await page.evaluate(() => window.fontTestEvents.bytes)).toBe(1);
  expect(await records(page, 'fonts')).toEqual([]);
  await expect.poll(async () => (await records(page,'docs')).find(record=>record.id===doc.id).elements.find(element=>element.id===layer.id).fontFamily).toMatch(/^@system:/);
  page.once('dialog', dialog => dialog.accept());
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#jsonExportBtn').evaluate(button => button.click())]);
  const bytes = await readFile(await download.path());
  const payload = JSON.parse(bytes.toString());
  expect(payload.fonts).toHaveLength(1);
  expect(payload.fonts[0].source).toBe('project-local');
  page.once('dialog', dialog => dialog.dismiss());
  const [unpacked] = await Promise.all([page.waitForEvent('download'), page.locator('#jsonExportBtn').evaluate(button => button.click())]);
  const referenceOnly = await readFile(await unpacked.path());
  expect(JSON.parse(referenceOnly.toString()).fonts).toEqual([]);
  const target = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' });
  try {
    await target.addInitScript(() => { window.queryLocalFonts = undefined; });
    const receiving = await target.newPage();
    await openHome(receiving, page.url());
    await receiving.locator('#jsonInput').setInputFiles({ name: 'references.json', mimeType: 'application/json', buffer: referenceOnly });
    await expect.poll(async () => (await records(receiving,'docs')).some(record => record.title.endsWith('(импорт)'))).toBe(true);
    const referenceDoc = (await records(receiving,'docs')).find(record => record.title.endsWith('(импорт)'));
    await openLibraryDocument(receiving,referenceDoc.id);
    await expect(receiving.locator('#toast')).toContainText('Используется Roboto');
    await receiving.locator('#documentTabsHome').click();
    await receiving.locator('#jsonInput').setInputFiles({ name: 'portable.json', mimeType: 'application/json', buffer: bytes });
    await expect.poll(async () => (await records(receiving,'fonts')).map(record => record.source)).toEqual(['project-local']);
    const newImport = record => record.id !== referenceDoc.id && record.title.endsWith('(импорт)');
    await expect.poll(async () => (await records(receiving,'docs')).some(newImport)).toBe(true);
    const imported = (await records(receiving,'docs')).find(newImport);
    expect(imported.elements.find(element => element.name === layer.name).fontFamily).toBe(payload.fonts[0].family);
  } finally { await target.close(); }
});

test('library imports into another project, persists and edits a clipped native text layer, then exports it', async ({ page }) => {
  await openHome(page);
  await page.locator('#fontInput').setInputFiles(path.join(root, 'tests/fixtures/fonts/NimbusSans-Regular.otf'));
  await expect.poll(async () => (await records(page, 'fonts')).length).toBe(1);
  const old = await records(page, 'docs');
  await page.locator('#createProjectBtn').click();
  await expect(page.locator('#activeProjectName')).toHaveText('Проект 1');
  const target = (await records(page, 'projects')).find(project => project.name === 'Проект 1');
  await page.locator('#projectChooser .project-choice').first().click();
  await chooseFile(page, await fixture());
  await expect(page.locator('#figmaExchangeItems')).toContainText(incoming);
  await page.locator('#figmaExchangeProject').selectOption(target.id);
  await save(page);
  let [copy] = (await records(page, 'docs')).filter(doc => doc.title === incoming);
  expect(copy.projectId).toBe(target.id);
  expect(copy.elements[1].type).toBe('text');
  expect(copy.elements[1].text).toContain('Скрытая строка');
  expect(copy.elements[1].textRuns[0].style.fontSize).toBe(27);
  expect(copy.elements[1].exchangeTextClip).toBe(true);
  expect(copy.elements[2].imageFit).toBe('fit');
  expect(copy.elements[2].imageSrc).toBe('data:image/png;base64,' +
    (await readFile(path.join(root, 'tests/fixtures/sample.png'))).toString('base64'));
  expect((await records(page, 'docs')).find(doc => doc.id === old[0].id)).toEqual(old[0]);
  await page.locator('#figmaExchangeConfirm').click();
  await expect(page.locator('#documentTabsScroll .document-tab.active .document-tab-label')).toContainText(incoming);
  await page.reload();
  await expect(page.locator('#activeProjectName')).toHaveText('Проект 1');
  await page.locator('[data-filter=card]').click();
  await openLibraryDocument(page, copy.id);
  const png = await exportPNG(page);
  function darkPixels(image, top, bottom) {
    let count = 0;
    for (let y = top; y < bottom; y++) for (let x = 25; x < 280; x++) {
      if (image.data[(y * image.width + x) * 4] < 180) count++;
    }
    return count;
  }
  expect(darkPixels(png.image, 24, 60)).toBeGreaterThan(10);
  expect(darkPixels(png.image, 61, 110)).toBe(0);
  const point = await canvasPoint(page, 100, 40);
  await page.mouse.dblclick(point.x, point.y);
  const editor = page.locator('#inlineWysiwyg:visible,#inlineText:visible');
  await expect(editor).toBeFocused();
  await editor.press('Home');
  await editor.pressSequentially(change + ' ');
  await page.keyboard.press('Control+Enter');
  await expect(editor).toHaveCount(0);
  await expect.poll(async () => (await records(page, 'docs')).find(doc => doc.id === copy.id).elements[1].text).toContain(change);
  const edited = await exportPNG(page);
  expect(darkPixels(edited.image, 61, 110)).toBe(0);
  await openDesktopExport(page);
  await page.locator('#figmaExportBtn').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#figmaExchangeConfirm').click()]);
  expect(download.suggestedFilename()).toMatch(/\.kartofx$/);
  expect(await download.failure()).toBeNull();
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { documents: [doc], assets } = decodeExchange(new Uint8Array(await readFile(await download.path()))).value;
  expect(doc.slides[0].nodes[2].image.mode).toBe('FIT');
  expect(Buffer.from(assets[0].bytes)).toEqual(await readFile(path.join(root, 'tests/fixtures/sample.png')));
  expect(doc.kind).toBe('card');
  expect(doc.slides[0].nodes[1].text.value).toContain(change);
  expect(doc.slides[0].nodes[1].text.value).toContain('Скрытая строка');
  expect(doc.slides[0].nodes[1].text.clip).toBe(true);
});

test('mobile file chooser handles bad packages, cancellation, repeat template import and font review', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHome(page);
  await page.locator('#fontInput').setInputFiles(path.join(root, 'tests/fixtures/fonts/NimbusSans-Regular.otf'));
  await expect.poll(async () => (await records(page, 'fonts')).length).toBe(1);
  const count = (await records(page, 'docs')).length;
  await chooseFile(page, Buffer.from('broken archive'));
  await expect(page.locator('#figmaExchangeStatus')).toContainText('повреждён');
  await page.locator('#figmaExchangeClose').click();
  const source = await fixture('template', 'Шаблон из Figma', 'Missing Face Fixture');
  await chooseFile(page, source);
  await expect(page.locator('#figmaExchangeIssues')).toContainText('Missing Face Fixture / Regular → Roboto / Regular');
  await ready(page);
  await page.locator('#figmaExchangeCancel').click();
  expect((await records(page, 'docs')).length).toBe(count);
  for (let i = 0; i < 2; i++) {
    await chooseFile(page, source);
    await ready(page);
    if (i === 0) {
      await page.locator('#figmaExchangeFonts summary').click();
      await page.getByRole('searchbox', { name: 'Поиск шрифта для замены' }).fill('Nimbus');
      await page.locator('#figmaExchangeFonts select').selectOption({ label: 'Nimbus Sans / Regular' });
    }
    await save(page);
    if (i === 0) await page.locator('#figmaExchangeCancel').click();
  }
  const copies = (await records(page, 'docs')).filter(doc => doc.title === 'Шаблон из Figma');
  expect(copies).toHaveLength(2);
  expect(new Set(copies.map(doc => doc.id)).size).toBe(2);
  expect(new Set(copies.map(doc => doc.elements[1].id)).size).toBe(2);
  expect(copies.every(doc => doc.type === 'template')).toBe(true);
  expect(copies.map(doc => doc.elements[1].fontFamily).sort()).toEqual(['Nimbus Sans', 'Roboto']);
  await page.getByRole('button', { name: 'Открыть документ' }).click();
  await page.locator('#documentTabsMenuToggle').click();
  await page.locator('#documentTabsMenuExport').click();
  await openDesktopExport(page);
  await page.locator('#figmaExportBtn').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать .kartofx' }).click()]);
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { value } = decodeExchange(new Uint8Array(await readFile(await download.path())));
  expect(value.documents[0].kind).toBe('template');
  expect(value.documents[0].slides[0].nodes[1].text.base.font).toEqual({ family: 'Roboto', style: 'Regular' });
});

test('mobile import and re-export use bundled Roboto offline', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHome(page);
  if (info.project.name !== 'standalone') {
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    await page.reload();
  } else {
    await context.setOffline(true);
  }
  const { encodeExchange, decodeExchange } = await import('../../src/exchange/index.mjs');
  const source = decodeExchange(await fixture('template', 'Шрифты без сети', 'Nimbus offline')).value;
  const { text } = source.documents[0].slides[0].nodes[1];
  text.runs[0].font = { family: 'Other missing', style: 'Bold Italic' };
  text.runs.push({ ...text.base, start: 6, end: 7, font: { family: 'Other missing', style: 'Medium' } });
  const original = encodeExchange(source).bytes;
  await chooseFile(page, Buffer.from(original));
  await expect(page.locator('#figmaExchangeIssues')).toContainText('Other missing / Bold Italic → Roboto / Bold Italic');
  await expect(page.locator('#figmaExchangeIssues')).toContainText('Other missing / Medium → Roboto / Medium');
  await save(page);
  await page.getByRole('button', { name: 'Открыть документ' }).click();
  await page.locator('#documentTabsMenuToggle').click();
  await page.locator('#documentTabsMenuExport').click();
  await openDesktopExport(page);
  await page.locator('#figmaExportBtn').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать .kartofx' }).click()]);
  const output = decodeExchange(await readFile(await download.path())).value;
  const updated = output.documents[0].slides[0].nodes[1].text;
  expect(updated.runs.slice(0, 2).map(run => run.font)).toEqual([
    { family: 'Roboto', style: 'Bold Italic' }, { family: 'Roboto', style: 'Medium' },
  ]);
  expect(updated.value).toBe(text.value);
  expect(updated.paragraphs).toEqual(text.paragraphs);
  expect(decodeExchange(original).value.documents[0].slides[0].nodes[1].text.base.font.family).toBe('Nimbus offline');
});

test('image copies survive repeated import from open document tabs without reload', async ({ page }) => {
  const { extendedFixtures } = await import('./extended-fixtures.mjs');
  let images;
  await extendedFixtures((name, bytes) => {
    if (name === 'fixtures/C-images.kartofx') images = Buffer.from(bytes);
  });
  await openHome(page);
  const baseline = await records(page, 'docs');
  await openLibraryDocument(page, baseline[0].id);
  await page.locator('#documentTabsHome').click();
  await chooseFile(page, images);
  await save(page);
  await page.getByRole('button', { name: 'Открыть документ' }).click();
  const first = (await records(page, 'docs')).find(doc => doc.title === 'FIT, FILL и Crop');
  await page.locator(`#layers [data-sort="${first.elements[2].id}"] .layer-name`).click();
  const x = page.locator('#inspector input[data-key="x"]');
  await x.fill('285');
  await x.press('Enter');
  await page.locator('#documentTabsHome').click();
  await chooseFile(page, images);
  await ready(page);
  await page.locator('#figmaExchangeCancel').click();
  expect((await records(page, 'docs')).length).toBe(baseline.length + 1);
  for (let i = 0; i < 2; i++) {
    await chooseFile(page, images);
    await save(page);
    await page.locator('#figmaExchangeCancel').click();
  }
  const docs = await records(page, 'docs');
  const copies = docs.filter(doc => doc.title === first.title);
  expect(copies).toHaveLength(3);
  expect(new Set(copies.map(doc => doc.id)).size).toBe(3);
  expect(copies.find(doc => doc.id === first.id).elements[2].x).toBe(285);
  expect(copies.every(doc => doc.elements[2].imageSrc === first.elements[2].imageSrc)).toBe(true);
  for (const original of baseline) expect(docs.find(doc => doc.id === original.id).elements).toEqual(original.elements);
});

test('gradient PNG preserves native emoji paint and UTF-16 ranges after import', async ({ page }) => {
  await openHome(page);
  const colorGlyphs = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = '56px Roboto';
    ctx.fillText('👩‍🚀 ✈️', 0, 64);
    const { data } = ctx.getImageData(0, 0, 160, 80);
    return data.some((value, i) => i % 4 === 0 && data[i + 3] > 128 &&
      Math.max(value, data[i + 1], data[i + 2]) - Math.min(value, data[i + 1], data[i + 2]) > 18);
  });
  const { encodeKartochnayaSnapshotWithImages } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');
  const value = 'A 👩‍🚀 ✈️\nGradient';
  const local = { id: 'gradient', title: 'Emoji', type: 'template', width: 320, height: 230, background: '#ffffff',
    elements: [{ id: 'emoji', name: 'Emoji', type: 'text', visible: true, x: 16, y: 16, w: 285, h: 180,
      text: value, fontFamily: 'Roboto', fontSize: 56, lineHeight: 1.2,
      textRuns: [{ start: 2, end: 7, style: { fontWeight: '700' } }],
      fillType: 'gradient', fillOpacity: 83, gradientMode: 'linear',
      gradientStart: { x: 0, y: 0 }, gradientEnd: { x: 1, y: 0 },
      gradientStops: [{ pos: 0, color: '#202020', alpha: 50 }, { pos: 100, color: '#6f6f6f', alpha: 80 }],
    }] };
  const original = await encodeKartochnayaSnapshotWithImages(local, { createdAt: '2026-12-01T00:00:00.000Z' });
  expect(original.ok, JSON.stringify(original.diagnostics)).toBe(true);
  await chooseFile(page, Buffer.from(original.bytes));
  await save(page);
  await page.getByRole('button', { name: 'Открыть документ' }).click();
  const { image } = await exportPNG(page, local.width, local.height);
  let chroma = 0, gray = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    const [r, g, b] = image.data.subarray(i, i + 3);
    if (Math.max(r, g, b) - Math.min(r, g, b) > 18) chroma++;
    if (r === g && r === b && r < 215) gray++;
  }
  expect(gray).toBeGreaterThan(50);
  if (colorGlyphs) expect(chroma).toBeGreaterThan(50);
  const [copy] = (await records(page, 'docs')).filter(doc => doc.title === 'Emoji');
  expect(copy.elements[0].text).toBe(value);
  expect(copy.elements[0].textRuns.some(run => run.start === 2 && run.end === 7)).toBe(true);
});

test('drop packages from Projects and the editor then close inactive history and the last imported tab', async ({page}) => {
  const { autoLeadingPackage } = await import('./extended-fixtures.mjs');
  const pack = droppedFile('auto.kartofx', autoLeadingPackage());
  const home = page.locator('#homeScreen');
  await openHome(page);
  await dropFiles(home, [pack, pack]);
  await save(page);
  await page.getByRole('button',{name:'Открыть документ'}).click();
  await expect(page.locator('#figmaExchangeDialog')).not.toBeVisible();
  const [first] = (await records(page,'docs')).filter(doc=>doc.title==='AUTO · нативные метрики');
  await dropFiles(page.locator('#stageScroller'), [pack]);
  await save(page);
  await page.getByRole('button',{name:'Открыть документ'}).click();
  const copies = (await records(page,'docs')).filter(doc=>doc.title===first.title);
  expect(copies).toHaveLength(2);
  const second=copies.find(doc=>doc.id!==first.id);
  const tab=id=>page.locator('[data-tab-id="'+id+'"]');
  await tab(first.id).click();
  await page.locator('#dockShapes').click();
  await page.locator('[data-tray-shape="basic0"]').click();
  await page.locator('#historyToggle').click();
  await page.locator('#historyEntries [data-history-index="0"]').click();
  await expect(page.locator('#saveStatus')).toContainText('предпросмотр');
  await tab(second.id).click();
  await tab(first.id).locator('.document-tab-close').click();
  await expect(tab(first.id)).toHaveCount(0);
  await tab(second.id).locator('.document-tab-close').click();
  await expect(page.locator('#homeScreen')).toBeVisible();
  const saved = await records(page,'docs');
  expect(saved.find(doc=>doc.id===first.id).elements.map(element=>element.type)).toEqual(['text','vector']);
  expect(saved.find(doc=>doc.id===second.id).elements[0].text).toBe('Inter 20\nInter 32');
});

test('C8.2 synthetic 2000x2000 concert poster imports native and explicit fallback layers, renders pixels, and round-trips', async ({ page }) => {
  const { PNG } = require('pngjs');
  const { encodeExchange, decodeExchange, EXCHANGE_FORMAT, typographyEnvelope } = await import('../../src/exchange/index.mjs');
  const { sha256Hex } = await import('../../src/exchange/zip.mjs');
  const { cropTransform } = await import('../../src/exchange/image-crop.mjs');
  const { encodeKartochnayaSnapshotWithImages } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');

  const makeSolidPng = (w, h, r, g, b, a = 255) => {
    const png = new PNG({ width: w, height: h });
    for (let i = 0; i < png.data.length; i += 4) {
      png.data[i] = r; png.data[i + 1] = g; png.data[i + 2] = b; png.data[i + 3] = a;
    }
    return new Uint8Array(PNG.sync.write(png));
  };

  const photoBytes = makeSolidPng(400, 300, 20, 120, 240);
  const fallbackBytes = makeSolidPng(240, 240, 235, 90, 45);
  const photoId = sha256Hex(photoBytes);
  const fallbackId = sha256Hex(fallbackBytes);

  const cropMat = cropTransform(
    { mode: 'crop', w: 1800, h: 900, x: 0, y: 0, zoom: 1.15, rotation: 0, flipX: false, flipY: false },
    { w: 1800, h: 900 },
    { width: 400, height: 300 },
  );
  const baseText = {
    font: { family: 'Roboto', style: 'Regular' }, size: 88, letterSpacing: 1, lineHeight: 1.1,
    fill: { color: '#ffffff', opacity: 1 }, decoration: 'NONE',
  };
  const nodes = [
    // Native photo «Пикча» with CROP
    {
      kind: 'rect', id: 'photo-main', name: 'Пикча', visible: true, locked: false, opacity: 1,
      w: 1800, h: 900, transform: [[1, 0, 100], [0, 1, 100]],
      image: { id: photoId, mode: 'CROP', transform: cropMat },
    },
    // Multi-region vector decoration
    {
      kind: 'vector', id: 'deco-vec', name: 'Вектор декор', visible: true, locked: false, opacity: 1,
      w: 400, h: 200, transform: [[1, 0, 100], [0, 1, 1100]],
      fill: { color: '#33cc66', opacity: 1 },
      vector: {
        winding: 'NONZERO',
        data: 'M 0 0 L 180 0 L 180 200 L 0 200 Z M 220 0 L 400 0 L 400 200 L 220 200 Z',
      },
    },
    // Explicit local raster fallback layer
    {
      kind: 'rect', id: 'fallback-layer', name: 'Angular gradient', visible: true, locked: false, opacity: 1,
      w: 240, h: 240, transform: [[1, 0, 1500], [0, 1, 1100]],
      image: { id: fallbackId, mode: 'FILL' },
    },
    // Editable mixed-style text
    {
      kind: 'text', id: 'headline', name: 'Заголовок', visible: true, locked: false, opacity: 1,
      w: 1600, h: 260, transform: [[1, 0, 100], [0, 1, 1500]],
      text: {
        value: 'CONCERT 2026', base: baseText, align: 'LEFT', vertical: 'TOP',
        runs: [{ ...baseText, start: 0, end: 7, font: { family: 'Roboto', style: 'Bold' }, fill: { color: '#ffdd00', opacity: 1 } }],
      },
    },
  ];
  const documents = [{
    id: 'c82-poster', name: 'Концерт 2000 (синтетика)', kind: 'card',
    slides: [{
      id: 'c82-slide', name: 'Концерт 2000 (синтетика)', width: 2000, height: 2000,
      background: { color: '#111118', opacity: 1 }, nodes,
    }],
  }];
  const encoded = encodeExchange({
    format: EXCHANGE_FORMAT,
    ...typographyEnvelope(documents, ['raster.png']),
    producer: { id: 'figma', version: 'f2.1' },
    createdAt: '2026-12-25T10:00:00.000Z',
    diagnostics: [{ severity: 'warning', code: 'export.raster-fallback', path: '/frames/0/nodes/2', detail: 'export.gradient-mode' }],
    documents,
    assets: [{ bytes: photoBytes }, { bytes: fallbackBytes }],
  });

  await openHome(page);
  await chooseFile(page, Buffer.from(encoded.bytes));
  await expect(page.locator('#figmaExchangeIssues')).toContainText('локальный растр');
  await save(page);
  await page.getByRole('button', { name: 'Открыть документ' }).click();

  const [imported] = (await records(page, 'docs')).filter(doc => doc.title === 'Концерт 2000 (синтетика)');
  expect(imported).toBeTruthy();
  expect(imported.width).toBe(2000);
  expect(imported.height).toBe(2000);
  expect(imported.elements).toHaveLength(4);
  expect(imported.elements.map(e => e.name)).toEqual(['Пикча', 'Вектор декор', 'Angular gradient', 'Заголовок']);
  expect(imported.elements[3].type).toBe('text');
  expect(imported.elements[3].text).toBe('CONCERT 2026');
  expect(imported.elements[3].textRuns.some(r => r.start === 0 && r.end === 7)).toBe(true);

  // Verify real rendered pixels on canvas at deterministic layer coordinates
  const { image } = await exportPNG(page, 2000, 2000);
  const pixelAt = (x, y) => {
    const i = (y * image.width + x) * 4;
    return [image.data[i], image.data[i + 1], image.data[i + 2], image.data[i + 3]];
  };
  const bg = pixelAt(20, 20);
  const photo = pixelAt(500, 500);
  const vec = pixelAt(150, 1200);
  const fallback = pixelAt(1600, 1200);
  expect(bg[0]).toBeLessThan(30);
  expect(photo[2]).toBeGreaterThan(200); // blue photo «Пикча»
  expect(vec[1]).toBeGreaterThan(180);   // green multi-region vector
  expect(fallback[0]).toBeGreaterThan(200); // orange fallback PNG

  // Reverse export КАРТОЧНАЯ -> .kartofx round-trip
  const back = await encodeKartochnayaSnapshotWithImages(imported, {
    createdAt: '2026-12-25T10:05:00.000Z',
    validatePixels: () => {},
  });
  expect(back.ok, JSON.stringify(back.diagnostics)).toBe(true);
  const roundTripped = decodeExchange(back.bytes).value;
  expect(roundTripped.documents[0].slides[0].nodes).toHaveLength(4);
  expect(roundTripped.documents[0].slides[0].nodes[3].text.value).toBe('CONCERT 2026');
});

test('C8.2-R1 production exportPackage -> editor -> asymmetric 4-quadrant pixel checks -> round-trip', async ({ page }) => {
  const { execFileSync } = require('node:child_process');
  const { pathToFileURL } = require('node:url');
  const bytes = execFileSync(process.execPath, [
    '--import', pathToFileURL(path.join(root, 'scripts/figma-batch/register-ts-loader.mjs')).href,
    path.join(root, 'scripts/figma-round-trip/export-c82-fixture.mjs'),
  ], { maxBuffer: 32 * 1024 * 1024 });

  await openHome(page);
  await chooseFile(page, bytes);
  await expect(page.locator('#figmaExchangeIssues')).toContainText('локальный растр');
  await save(page);
  await page.getByRole('button', { name: 'Открыть документ' }).click();

  const [imported] = (await records(page, 'docs')).filter(doc => doc.title === 'C8.2-R1 E2E');
  expect(imported).toBeTruthy();
  expect(imported.width).toBe(2000);
  expect(imported.height).toBe(2000);

  const { image } = await exportPNG(page, 2000, 2000);
  const px = (x, y) => {
    const i = (y * image.width + x) * 4;
    return [image.data[i], image.data[i + 1], image.data[i + 2], image.data[i + 3]];
  };

  // 1) Rotated 90 (-90 deg CCW) asymmetric 1000x500 PNG in 500x1000 rect at (50,50) at exact 1x scale:
  // Original TL (red) -> BL, TR (green) -> TL, BL (blue) -> BR, BR (yellow) -> TR
  const tl = px(150, 250); // green
  const tr = px(450, 250); // yellow
  const bl = px(150, 850); // red
  const br = px(450, 850); // blue
  expect(tl[1]).toBeGreaterThan(200); expect(tl[0]).toBeLessThan(60);
  expect(tr[0]).toBeGreaterThan(200); expect(tr[1]).toBeGreaterThan(200); expect(tr[2]).toBeLessThan(60);
  expect(bl[0]).toBeGreaterThan(200); expect(bl[1]).toBeLessThan(60);
  expect(br[2]).toBeGreaterThan(200); expect(br[0]).toBeLessThan(60);

  // 2) Off-center gradient vector (x=750..850, y=100..300): gradient 0->1 was over full [0..200],
  // so x=750 (100px = 50% of original node) MUST be mid purple (~128, 0, 128), NOT pure red!
  const midGrad = px(755, 200);
  expect(midGrad[0]).toBeGreaterThan(70);
  expect(midGrad[2]).toBeGreaterThan(70);
  // Right edge x=845 must be strongly blue
  const endGrad = px(845, 200);
  expect(endGrad[2]).toBeGreaterThan(180);
  expect(endGrad[0]).toBeLessThan(80);

  // 3) Sharp rect OUTSIDE stroke (rect 1000..1200, 100..300; stroke extends to 980..1220, 80..320)
  // Outer sharp corner pixel (984, 84) MUST be yellow stroke (corner stayed 0, not rounded!)
  const sharpCorner = px(984, 84);
  expect(sharpCorner[0]).toBeGreaterThan(200);
  expect(sharpCorner[1]).toBeGreaterThan(180);
  expect(sharpCorner[2]).toBeLessThan(60);

  // 4) Explicit fallback layer pixel (orange 240,100,40 at 1000..1240, 450..690)
  const fbPx = px(1120, 570);
  expect(fbPx[0]).toBeGreaterThan(200);
  expect(fbPx[1]).toBeLessThan(140);

  // 5) Reverse round-trip preserves editable headline text & layer count
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { encodeKartochnayaSnapshotWithImages } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');
  const back = await encodeKartochnayaSnapshotWithImages(imported, {
    createdAt: '2026-12-25T10:10:00.000Z',
    validatePixels: () => {},
  });
  expect(back.ok, JSON.stringify(back.diagnostics)).toBe(true);
  const rtNodes = decodeExchange(back.bytes).value.documents[0].slides[0].nodes;
  expect(rtNodes.some(n => n.kind === 'text' && n.text.value === 'CONCERT 2026')).toBe(true);
});

test('C8.2-R3 nested frames + normalized asset dedup import into editor -> pixel checks on BOTH cards -> round-trip', async ({ page }) => {
  const { execFileSync } = require('node:child_process');
  const { pathToFileURL } = require('node:url');
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { encodeKartochnayaSnapshotWithImages } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');

  const bytes = execFileSync(process.execPath, [
    '--import', pathToFileURL(path.join(root, 'scripts/figma-batch/register-ts-loader.mjs')).href,
    path.join(root, 'scripts/figma-round-trip/export-c82-fixture.mjs'),
    '--nested-r3',
  ], { maxBuffer: 32 * 1024 * 1024 });

  // Verify source .kartofx packet structure before importing
  const sourceDecoded = decodeExchange(new Uint8Array(bytes)).value;
  expect(sourceDecoded.documents).toHaveLength(2);
  expect(sourceDecoded.assets).toHaveLength(2);
  expect(sourceDecoded.diagnostics.filter(d => d.code === 'export.raster-fallback')).toHaveLength(2);

  await openHome(page);
  await chooseFile(page, bytes);
  await expect(page.locator('#figmaExchangeIssues')).toContainText('локальный растр');
  await save(page);
  await page.locator('#figmaExchangeCancel').click();

  const allDocs = await records(page, 'docs');
  const outerDoc = allDocs.find(doc => doc.title === 'Outer R3 E2E');
  const innerDoc = allDocs.find(doc => doc.title === 'Inner R3 E2E');
  expect(outerDoc).toBeTruthy();
  expect(innerDoc).toBeTruthy();
  expect(outerDoc.width).toBe(1000);
  expect(outerDoc.height).toBe(800);
  expect(innerDoc.width).toBe(600);
  expect(innerDoc.height).toBe(500);

  // Render Canvas PNG for BOTH cards and verify normalized blue pixels + fallback orange pixels
  await page.locator('[data-home-nav=workspace]').click();
  await page.locator('[data-filter=card]').click();

  // 1) Outer card (innerFrame positioned at x=200, y=150)
  await openLibraryDocument(page, outerDoc.id);
  const outerPng = await exportPNG(page, 1000, 800);
  const pxOf = (img, x, y) => {
    const i = (y * img.width + x) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
  };
  const outerBlue = pxOf(outerPng.image, 300, 250); // inner (100,100) shifted by (200,150)
  const outerOrange = pxOf(outerPng.image, 500, 570); // inner (300,420) shifted by (200,150)
  expect(outerBlue[2]).toBeGreaterThan(200);
  expect(outerBlue[0]).toBeLessThan(70);
  expect(outerOrange[0]).toBeGreaterThan(210);
  expect(outerOrange[1]).toBeGreaterThan(80);
  expect(outerOrange[1]).toBeLessThan(150);
  expect(outerOrange[2]).toBeLessThan(70);

  // 2) Inner card (direct coordinates)
  await page.locator('#documentTabsHome').click();
  await openLibraryDocument(page, innerDoc.id);
  const innerPng = await exportPNG(page, 600, 500);
  const innerBlue = pxOf(innerPng.image, 100, 100);
  const innerOrange = pxOf(innerPng.image, 300, 420);
  expect(innerBlue[2]).toBeGreaterThan(200);
  expect(innerBlue[0]).toBeLessThan(70);
  expect(innerOrange[0]).toBeGreaterThan(210);
  expect(innerOrange[1]).toBeGreaterThan(80);
  expect(innerOrange[1]).toBeLessThan(150);
  expect(innerOrange[2]).toBeLessThan(70);

  // 3) Reverse round-trip on BOTH cards verifies layer counts and deduplicated 2 assets survive
  for (const [label, doc, expectedElements] of [
    ['Outer R3 E2E', outerDoc, 6], // inner fill + 4 gifs + 1 angular fallback
    ['Inner R3 E2E', innerDoc, 5], // 4 gifs + 1 angular fallback
  ]) {
    expect(doc.elements).toHaveLength(expectedElements);
    const back = await encodeKartochnayaSnapshotWithImages(doc, {
      createdAt: '2026-12-26T00:00:00.000Z',
      validatePixels: () => {},
    });
    expect(back.ok, `${label}: ${JSON.stringify(back.diagnostics)}`).toBe(true);
    const rt = decodeExchange(back.bytes).value;
    expect(rt.assets).toHaveLength(2);
    const countLeafNodes = list => list.reduce((sum, n) => sum + (n.kind === 'group' ? countLeafNodes(n.children) : 1), 0);
    expect(countLeafNodes(rt.documents[0].slides[0].nodes)).toBe(expectedElements);
  }
});

test('C8.2-LIVE-1 full browser E2E: native vector+photo import -> select -> replace photo (different aspect) -> crop -> Undo/Redo -> save/reopen -> export back to Figma', async ({ page }) => {
  const { execFileSync } = require('node:child_process');
  const { pathToFileURL } = require('node:url');
  const { PNG } = require('pngjs');
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { encodeKartochnayaSnapshotWithImages } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');

  const bytes = execFileSync(process.execPath, [
    '--import', pathToFileURL(path.join(root, 'scripts/figma-batch/register-ts-loader.mjs')).href,
    path.join(root, 'scripts/figma-round-trip/export-c82-fixture.mjs'),
    '--live-vector-image',
  ], { maxBuffer: 32 * 1024 * 1024 });

  const sourceDecoded = decodeExchange(new Uint8Array(bytes)).value;
  expect(sourceDecoded.diagnostics.some(d => d.code === 'export.raster-fallback')).toBe(false);
  expect(sourceDecoded.documents[0].slides[0].nodes[0].kind).toBe('vector');

  await openHome(page);
  await chooseFile(page, bytes);
  await save(page);
  await page.locator('#figmaExchangeConfirm').click();
  await expect(page.locator('#app')).toBeVisible();

  const pxOf = (img, x, y) => {
    const i = (y * img.width + x) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
  };

  // Verify initial imported vector+photo rendering: blue inside polygon, dark outside diagonal cutoff
  const beforePng = await exportPNG(page, 2000, 2000);
  const insideBefore = pxOf(beforePng.image, 300, 400); // inside (100+200, 200+200)
  const outsideCutoff = pxOf(beforePng.image, 860, 1660); // inside bbox (900,1700), outside diagonal edge (800,1200)-(0,1500)
  expect(insideBefore[2]).toBeGreaterThan(190);
  expect(insideBefore[0]).toBeLessThan(70);
  expect(outsideCutoff[2]).toBeLessThan(60);

  // Select the imported vector layer «Фото» via layers panel
  await page.locator('#layers [data-layer]').filter({ hasText: 'Фото' }).first().click();
  await expect(page.locator('#inspector [data-action="image"]')).toBeVisible();
  await expect(page.locator('#inspector [data-action="toggleCrop"]')).toBeVisible();

  // Create a replacement portrait PNG (600x1200, different aspect ratio, bright red)
  const newPng = new PNG({ width: 600, height: 1200 });
  for (let i = 0; i < newPng.data.length; i += 4) {
    newPng.data[i] = 230;
    newPng.data[i + 1] = 45;
    newPng.data[i + 2] = 40;
    newPng.data[i + 3] = 255;
  }
  const newPhotoBuf = PNG.sync.write(newPng);

  // Replace photo through the real editor UI
  const chooserPromise = page.waitForEvent('filechooser');
  await page.locator('#inspector [data-action="image"]').click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'replacement-portrait.png', mimeType: 'image/png', buffer: newPhotoBuf });
  await expect.poll(async () => (await records(page, 'docs')).find(d => d.title === 'Кв. Белый 12 Туман')?.elements[0]?.vectorD)
    .toBe('M 0 0 L 800 0 L 800 1200 L 0 1500 Z');

  // Adjust crop zoom & offsets in inspector, plus enter/exit interactive crop preview
  const zoomInput = page.locator('#inspector [data-key="cropZoom"]');
  await zoomInput.fill('1.4');
  await zoomInput.press('Enter');
  const cropXInput = page.locator('#inspector [data-key="cropX"]');
  await cropXInput.fill('-10');
  await cropXInput.press('Enter');
  const cropYInput = page.locator('#inspector [data-key="cropY"]');
  await cropYInput.fill('15');
  await cropYInput.press('Enter');

  await page.locator('#inspector [data-action="toggleCrop"]').click();
  await expect(page.locator('#cropPreview')).toBeVisible();
  await page.locator('#cropDoneBtn').click();
  await expect(page.locator('#cropPreview')).toBeHidden();

  // Verify visual rendering after replacement: red inside polygon, STILL dark outside diagonal cutoff
  const afterPng = await exportPNG(page, 2000, 2000);
  const insideAfter = pxOf(afterPng.image, 300, 400);
  const outsideCutoffAfter = pxOf(afterPng.image, 860, 1660);
  expect(insideAfter[0]).toBeGreaterThan(190);
  expect(insideAfter[2]).toBeLessThan(70);
  expect(outsideCutoffAfter[0]).toBeLessThan(60);

  // Test Undo/Redo preserving vector contour
  await page.locator('#undoBtn').click(); // undo cropDone commit or cropY
  await page.locator('#undoBtn').click();
  await page.locator('#redoBtn').click();
  await page.locator('#redoBtn').click();

  // Wait for save, return to home, and reopen document from IndexedDB
  await expect.poll(async () => {
    const doc = (await records(page, 'docs')).find(d => d.title === 'Кв. Белый 12 Туман');
    return doc?.elements?.[0]?.cropY;
  }).toBe(15);

  const savedDocId = (await records(page, 'docs')).find(d => d.title === 'Кв. Белый 12 Туман').id;
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=workspace]').click();
  await page.locator('[data-filter=card]').click();
  await openLibraryDocument(page, savedDocId);

  // Verify reopened document preserved contour, new photo, and crop
  const reopenedDoc = (await records(page, 'docs')).find(d => d.id === savedDocId);
  const vecEl = reopenedDoc.elements[0];
  expect(vecEl.type).toBe('vector');
  expect(vecEl.fillType).toBe('image');
  expect(vecEl.vectorD).toBe('M 0 0 L 800 0 L 800 1200 L 0 1500 Z');
  expect(vecEl.vectorFillRule).toBe('nonzero');
  expect(vecEl.cropZoom).toBe(1.4);
  expect(vecEl.cropX).toBe(-10);
  expect(vecEl.cropY).toBe(15);

  // Export back to .kartofx and verify vector contour & crop survive round-trip
  const back = await encodeKartochnayaSnapshotWithImages(reopenedDoc, {
    createdAt: '2026-12-27T12:00:00.000Z',
    validatePixels: () => {},
    transcodeWebP: async () => newPhotoBuf,
  });
  expect(back.ok, JSON.stringify(back.diagnostics)).toBe(true);
  const rt = decodeExchange(back.bytes).value;
  expect(rt.assets).toHaveLength(2);
  const rtNode = rt.documents[0].slides[0].nodes[0];
  expect(rtNode.kind).toBe('vector');
  expect(rtNode.vector.data).toBe('M 0 0 L 800 0 L 800 1200 L 0 1500 Z');
  expect(rtNode.vector.winding).toBe('NONZERO');
  expect(rtNode.image.mode).toBe('CROP');

  // Verify replacing a cropped photo resets crop state cleanly (cropZoom=1, cropX=0, cropY=0, imageFit='fill') while preserving contour
  await page.locator('#layers [data-layer]').filter({ hasText: 'Фото' }).first().click();
  const chooser2Promise = page.waitForEvent('filechooser');
  await page.locator('#inspector [data-action="image"]').click();
  const chooser2 = await chooser2Promise;
  await chooser2.setFiles({ name: 'replacement-second.png', mimeType: 'image/png', buffer: newPhotoBuf });
  await expect.poll(async () => {
    const doc = (await records(page, 'docs')).find(d => d.id === savedDocId);
    const el = doc?.elements?.[0];
    return el ? [el.type, el.vectorD, el.cropX, el.cropY, el.cropZoom, el.imageFit] : null;
  }).toEqual(['vector', 'M 0 0 L 800 0 L 800 1200 L 0 1500 Z', 0, 0, 1, 'fill']);

  // Verify reflected vector (flipY: true) interactive crop drag moves in visual screen direction (P1 fix)
  await page.locator('#layers [data-layer]').filter({ hasText: 'Отражённый контур' }).first().click();
  const refBefore = (await records(page, 'docs')).find(d => d.id === savedDocId).elements[1];
  expect(refBefore.type).toBe('vector');
  expect(refBefore.flipY).toBe(true);
  await page.locator('#inspector [data-action="toggleCrop"]').click();
  const cropPreview = page.locator('#cropPreview');
  await expect(cropPreview).toBeVisible();
  const box = await cropPreview.boundingBox();
  expect(box).toBeTruthy();
  // Drag mouse downward by +60 CSS px inside cropPreview -> with flipY:true, sy=-1 so cropY decreases (visually moves DOWN)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 60, { steps: 5 });
  await page.mouse.up();
  await page.locator('#cropDoneBtn').click();
  await expect(cropPreview).toBeHidden();
  await expect.poll(async () => (await records(page, 'docs')).find(d => d.id === savedDocId)?.elements?.[1]?.cropY)
    .toBeLessThan(0);
});
