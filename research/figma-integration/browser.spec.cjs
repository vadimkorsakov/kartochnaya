const { readFile, writeFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const {
  test, expect, openHome, importPayload, savedDocument, openLibraryDocument, exportPNG,
  createDocument, canvasPoint, exportedDocument, records,
} = require('../../tests/helpers');

const fixture = file => resolve(__dirname, 'dist/fixtures', file);
const cloned = resolve(__dirname, 'dist/decoded/document-1.json');

test('converts and opens a new document through production import, then renders the layered PNG', async ({ browser }, testInfo) => {
  const sources = await Promise.all([fixture('original-kartochnaya.json'), cloned].map(async file =>
    JSON.parse(await readFile(file, 'utf8'))));
  const images = [];
  for (const [index, payload] of sources.entries()) {
    // Use a system face for the Linux renderer. Figma font matching is tested separately.
    for (const e of payload.document.elements) if (e.type === 'text') {
      e.fontFamily = 'Arial';
      e.autoFontSize = false;
      for (const r of e.textRuns ?? []) if (r.style.fontFamily) r.style.fontFamily = 'Arial';
    }
    const context = await browser.newContext({ acceptDownloads: true });
    try {
      const page = await context.newPage();
      await openHome(page);
      await importPayload(page, payload);
      const stored = await savedDocument(page, payload.document.title + ' (импорт)', 6);
      expect(stored.elements[2].clipBaseId).toBe(stored.elements[1].id);
      expect(stored.elements[3].text).toBe(sources[0].document.elements[3].text);
      await openLibraryDocument(page, stored.id);
      const png = await exportPNG(page, 420, 300);
      images.push(png.image);
      await testInfo.attach(index ? 'after-adapters.png' : 'source.png', { body: png.bytes, contentType: 'image/png' });
    } finally { await context.close(); }
  }
  let changed = 0, absoluteError = 0;
  for (let i = 0; i < images[0].data.length; i += 4) {
    let pixelDelta = 0;
    for (let channel = 0; channel < 4; channel++) {
      pixelDelta += Math.abs(images[0].data[i + channel] - images[1].data[i + channel]);
    }
    changed += Number(pixelDelta > 0);
    absoluteError += pixelDelta;
  }
  const metrics = { changedPixels: changed, totalPixels: 420 * 300, rgbaMeanAbsoluteError: absoluteError / (420 * 300 * 4) };
  console.log('F0 Canvas comparison', metrics);
  await testInfo.attach('canvas-metrics.json', { body: JSON.stringify(metrics), contentType: 'application/json' });
});

test('opens the actual native Figma export after explicit browser font substitution', async ({ page }) => {
  const file = resolve(__dirname, 'dist/decoded-native/document-1.json');
  const payload = JSON.parse(await readFile(file, 'utf8'));
  for (const e of payload.document.elements) if (e.type === 'text') {
    e.fontFamily = 'Arial';
    for (const run of e.textRuns ?? []) if (run.style.fontFamily) run.style.fontFamily = 'Arial';
  }
  await openHome(page);
  await importPayload(page, payload);
  const stored = await savedDocument(page, payload.document.title + ' (импорт)', 5);
  const text = stored.elements.find(e => e.name === 'Дубликат для проверки metadata');
  expect(text).toMatchObject({ text: 'Правка из Figma · 👩‍💻', textColor: '#e33e47', x: 52.25 });
  await openLibraryDocument(page, stored.id);
  await exportPNG(page, 420, 240);
});

test('accepts the real Desktop round-trip through the normal editor', async ({ page }, testInfo) => {
  const file = resolve(process.env.FIGMA_F0_ACCEPTANCE_DIR ?? resolve(__dirname, 'dist/acceptance'), 'document-1.json');
  const { document: decoded } = JSON.parse(await readFile(file, 'utf8'));
  const { analyzeProject } = await import('../../src/model/project-integrity.mjs');
  const importedText = decoded.elements.find(element => element.name === 'Текст').text;
  expect(importedText).toContain('Проверка обратного импорта');

  await openHome(page);
  await createDocument(page, 'Контрольный документ F0');
  await savedDocument(page, 'Контрольный документ F0', 0);
  await page.reload();
  await expect(page.locator('#homeScreen')).toBeVisible();
  const otherDocuments = await records(page, 'docs');
  await page.locator('#jsonInput').setInputFiles(file);
  const stored = await savedDocument(page, decoded.title + ' (импорт)', 6);
  const [main, nested] = stored.groups;
  expect(nested.parentId).toBe(main.id);
  expect(stored.id).not.toBe(decoded.id);
  expect(stored.type).toBe('template');
  expect(stored.elements.map(element => element.name)).toEqual(decoded.elements.map(element => element.name));
  const [, ellipse, photo, text, second] = stored.elements;
  expect(ellipse.fill).toBe('#ff0004');
  expect(photo.clipBaseId).toBe(ellipse.id);
  expect(text).toMatchObject({ text: importedText, fontFamily: 'Inter', autoFontSize: false });
  expect(text.textRuns).toEqual(decoded.elements[3].textRuns);
  expect(second).toMatchObject({ groupId: nested.id, x: decoded.elements[4].x, y: decoded.elements[4].y });
  expect(second.rotation).toBeCloseTo(12.5, 5);
  expect(analyzeProject({ id: stored.projectId }, [stored])).toMatchObject({ errors: [], warnings: [] });

  await openLibraryDocument(page, stored.id);
  await expect(page.locator('#sizeLabel')).toHaveText('420 × 300 px');
  for (const { id } of [...stored.elements, ...stored.groups]) {
    await expect(page.locator(`[data-rename="${id}"]:visible`)).toHaveCount(1);
  }
  const png = await exportPNG(page, 420, 300);
  const screenshot = await page.screenshot({ animations: 'disabled' });

  await page.locator('#dockSelect').click();
  const point = await canvasPoint(page, 45, 37, 420, 300);
  // The first double-click selects the layer inside its group.
  await page.mouse.dblclick(point.x, point.y);
  await expect(page.getByText('Редактирование внутри группы · Esc для выхода')).toBeVisible();
  await page.mouse.dblclick(point.x, point.y);
  const editor = page.locator('#inlineWysiwyg:visible, #inlineText:visible');
  await expect(editor).toBeFocused();
  const editedText = importedText.replace('Проверка обратного импорта', 'Проверка редактирования');
  await editor.fill(editedText);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(editor).toHaveCount(0);

  const readStored = async () => (await records(page, 'docs')).find(document => document.id === stored.id);
  const readText = async () => (await readStored()).elements.find(element => element.id === text.id).text;
  const liveText = async () => (await exportedDocument(page)).elements.find(element => element.id === text.id).text;
  await expect.poll(readText).toBe(editedText);
  await page.locator('#undoBtn').click();
  await expect(page.locator('#saveStatus')).toHaveText('Исходное состояние · предпросмотр');
  expect(await liveText()).toBe(importedText);
  await page.locator('#redoBtn').click();
  expect(await liveText()).toBe(editedText);
  await expect.poll(readText).toBe(editedText);

  await page.reload();
  await openLibraryDocument(page, stored.id);
  await expect(page.locator(`[data-rename="${text.id}"]:visible`)).toBeVisible();
  expect(await liveText()).toBe(editedText);
  expect(analyzeProject({ id: stored.projectId }, [await readStored()])).toMatchObject({ errors: [], warnings: [] });
  expect((await records(page, 'docs')).filter(document => document.id !== stored.id)).toEqual(otherDocuments);
  await writeFile(testInfo.outputPath('card.png'), png.bytes);
  await writeFile(testInfo.outputPath('editor.png'), screenshot);
});
