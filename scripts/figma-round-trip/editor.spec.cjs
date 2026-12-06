const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { test, expect, openHome, records, openLibraryDocument, canvasPoint, exportPNG } = require('../../tests/helpers');

const root = path.resolve(__dirname, '../..');
const incoming = 'Правки из Figma';
const change = 'Edited in Kartochnaya';
const ready = page => expect(page.locator('#figmaExchangeConfirm')).toBeEnabled();

async function fixture(kind = 'card', title = incoming, family = 'Nimbus Sans') {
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
  return Buffer.from(encodeExchange({ format: EXCHANGE_FORMAT, ...typographyEnvelope(documents, ['raster.png']),
    producer: { id: 'figma', version: 'test' }, createdAt: '2026-12-01T00:00:00.000Z', diagnostics: [], documents,
    assets: [{ bytes: image }] }).bytes);
}

async function chooseFile(page, buffer) {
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
  await expect(page.locator('#projectTitle')).toContainText(incoming);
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
  await page.locator('#libraryBtn').click();
  await page.getByRole('button', { name: 'Экспорт в Figma' }).click();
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
  await expect(page.locator('#figmaExchangeFonts')).toContainText('Missing Face Fixture');
  await expect(page.locator('#figmaExchangeConfirm')).toBeDisabled();
  await page.locator('#figmaExchangeCancel').click();
  expect((await records(page, 'docs')).length).toBe(count);
  for (let i = 0; i < 2; i++) {
    await chooseFile(page, source);
    await page.locator('#figmaExchangeFonts select').selectOption({ label: 'Nimbus Sans / Regular' });
    await save(page);
    if (i === 0) await page.locator('#figmaExchangeCancel').click();
  }
  const copies = (await records(page, 'docs')).filter(doc => doc.title === 'Шаблон из Figma');
  expect(copies).toHaveLength(2);
  expect(new Set(copies.map(doc => doc.id)).size).toBe(2);
  expect(new Set(copies.map(doc => doc.elements[1].id)).size).toBe(2);
  expect(copies.every(doc => doc.type === 'template' && doc.elements[1].fontFamily === 'Nimbus Sans')).toBe(true);
  await page.getByRole('button', { name: 'Открыть документ' }).click();
  await page.locator('#documentTabsMenuToggle').click();
  await page.getByRole('button', { name: 'Экспорт в Figma' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать .kartofx' }).click()]);
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { value } = decodeExchange(new Uint8Array(await readFile(await download.path())));
  expect(value.documents[0].kind).toBe('template');
});
