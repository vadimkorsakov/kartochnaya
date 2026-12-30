const { readFile } = require('node:fs/promises');
const { PNG } = require('pngjs');
const { test, expect, openHome, createDocument, addShape, exportedDocument, importPayload,
  openLibraryDocument, records, savedDocument, openDesktopExport } = require('./helpers');
const graph = require('./fixtures/canvas-graph.json');

const sidebar = '#seriesSidebarList';
const switchSlide = (page, index, list = sidebar) => page.locator(`${list} [data-side-slide="${index}"]`).click();
const action = async (page, index, value, list = sidebar) => {
  const trigger = page.locator(`${list} [data-slide-actions="${index}"]`);
  const tag = await trigger.evaluate(el => el.tagName);
  if (tag === 'SELECT') return trigger.selectOption(value);
  await trigger.click();
  await page.locator(`#artboardContextMenu [data-artboard-action="${value}"]`).click();
};
const byId = async (page, id) => (await records(page, 'docs')).find(doc => doc.id === id);
const canvasData = slides => slides.map(({ width, height, background, elements }) => [width, height, background, elements.length]);

test('a new template can add, switch, duplicate, reorder, undo, delete and reopen canvases', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'New template series');
  await addShape(page);
  const original = await exportedDocument(page);
  expect(original.slides).toBeUndefined();

  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesNewWidth').fill('410');
  await page.locator('#seriesNewHeight').fill('510');
  await page.locator('#seriesNewColor').fill('#244668');
  await page.locator('#seriesCreateBlank').click();
  await expect(page.locator('#sizeLabel')).toHaveText('410 × 510 px');
  const added = await exportedDocument(page);
  expect(canvasData(added.slides)).toEqual([[320, 240, '#ffffff', 1], [410, 510, '#244668', 0]]);

  await switchSlide(page, 0);
  await action(page, 0, 'duplicate');
  const duplicated = await exportedDocument(page);
  expect(canvasData(duplicated.slides)).toEqual([[320, 240, '#ffffff', 1], [320, 240, '#ffffff', 1], [410, 510, '#244668', 0]]);
  expect(duplicated.elements[0].id).not.toBe(original.elements[0].id);
  await action(page, 2, 'earlier');
  const moved = await exportedDocument(page);
  const ids = duplicated.slides.map(s => s.id);
  expect(moved.slides.map(s => s.id)).toEqual([ids[0], ids[2], ids[1]]);
  expect(moved.activeSlideIndex).toBe(2);
  expect(moved.elements).toEqual(duplicated.elements);

  await page.keyboard.press('Control+z');
  expect((await exportedDocument(page)).slides.map(s => s.id)).toEqual(ids);
  await page.keyboard.press('Control+Shift+z');
  expect((await exportedDocument(page)).slides.map(s => s.id)).toEqual([ids[0], ids[2], ids[1]]);

  page.once('dialog', dialog => dialog.accept());
  await action(page, 2, 'delete');
  await expect(page.locator('#sizeLabel')).toHaveText('410 × 510 px');
  await expect.poll(async () => (await byId(page, original.id))?.slides?.map(s => s.id)).toEqual([ids[0], ids[2]]);

  await openHome(page);
  const tile = page.locator(`[data-docid="${original.id}"]`);
  await expect(tile).toHaveClass(/stack-card/);
  await expect(tile.locator('.series-count')).toHaveText('▣ 2');
  await openLibraryDocument(page, original.id);
  const reopened = await exportedDocument(page);
  expect(reopened.activeSlideIndex).toBe(1);
  expect(reopened.elements).toEqual([]);
  expect(reopened.slides[0].elements).toEqual(original.elements);

  const downloads = [];
  page.on('download', download => downloads.push(download));
  await openDesktopExport(page); await page.locator('#exportBtn').click();
  await expect(page.locator('[data-series-export]:checked')).toHaveCount(2);
  await page.locator('#seriesExportConfirm').click();
  await expect.poll(() => downloads.length).toBe(2);
  const images = await Promise.all(downloads.map(async download => PNG.sync.read(await readFile(await download.path()))));
  expect(images.map(({ width, height }) => [width, height])).toEqual([[320, 240], [410, 510]]);

  await page.locator('#documentTabsHome').click();
  await importPayload(page, { format: 'kartochnaya-v1', document: reopened });
  const copied = await savedDocument(page, reopened.title + ' (импорт)', 0);
  expect(copied.type).toBe('template');
  expect(copied.activeSlideIndex).toBe(1);
  expect(canvasData(copied.slides)).toEqual(canvasData(reopened.slides));
  expect(copied.slides.map(s => s.id)).not.toEqual(reopened.slides.map(s => s.id));
});

test('release from the editor and wizard creates independent graphs for every canvas', async ({ page }) => {
  await openHome(page);
  const payload = structuredClone(graph);
  Object.assign(payload.documents[1], { type: 'template', title: 'Linked template series' });
  await importPayload(page, payload);
  const original = await savedDocument(page, 'Linked template series', payload.documents[1].elements.length);
  const before = new Set((await records(page, 'docs')).map(d => d.id));
  await openLibraryDocument(page, original.id);
  await page.locator('#inspector [data-action=makeCard]').click();
  await expect(page.locator('#documentTabsScroll .document-tab.active')).toHaveAttribute('data-doc-type', 'card');
  const first = await exportedDocument(page);
  expect(first.activeSlideIndex).toBe(0);
  await switchSlide(page, 1);
  await addShape(page);
  await expect.poll(async () => (await byId(page, first.id)).slides[1].elements.length).toBe(original.slides[1].elements.length + 1);

  await page.locator('#documentTabsPlus').click();
  await page.locator(`[data-tab-picker-project="${original.projectId}"]`).click();
  await page.locator('[data-tab-picker-category="card"]').click();
  await page.locator('[data-tab-picker-create="card"]').click();
  await page.locator(`[data-tab-picker-from-template="${original.id}"]`).click();
  await expect.poll(async () => (await records(page, 'docs')).filter(d => d.type === 'card' && !before.has(d.id)).length).toBe(2);
  const second = await exportedDocument(page);
  expect(canvasData(second.slides)).toEqual(canvasData(original.slides));
  const { canvasGraphIds } = await import('../src/model/canvas-graph.mjs');
  for (const [a, b] of [[original, first], [original, second], [first, second]]) {
    const ids = new Set(canvasGraphIds(a));
    expect(canvasGraphIds(b).filter(id => ids.has(id))).toEqual([]);
  }
  for (const slide of second.slides) {
    const text = slide.elements.find(e => e.pathBoundary);
    const shape = slide.elements.find(e => e.id === text.pathBoundary.sourceId);
    expect(shape.id).toBe(text.clipBaseId);
    expect(slide.groups.some(group => group.id === shape.groupId)).toBe(true);
  }
  await switchSlide(page, 0);
  await addShape(page);
  await expect.poll(async () => (await byId(page, second.id)).slides[0].elements.length).toBe(original.slides[0].elements.length + 1);
  expect((await byId(page, first.id)).slides[0].elements).toEqual(first.slides[0].elements);
  expect(await byId(page, original.id)).toEqual(original);
});

test('offline mobile PWA edits a legacy template, then restores its series from workspace ZIP', async ({ page, context }) => {
  await page.setViewportSize({ width: 393, height: 851 });
  await openHome(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);

  const legacy = { ...graph.documents[0], title: 'Offline template series' };
  await importPayload(page, { format: 'kartochnaya-v1', document: legacy });
  const stored = await savedDocument(page, legacy.title + ' (импорт)', legacy.elements.length);
  await openLibraryDocument(page, stored.id);
  await page.locator('#mobileSeriesToggle').click();
  await page.locator('#mobileSeriesAdd').click();
  await page.locator('#seriesDuplicateActive').click();
  await expect(page.locator('#sizeLabel')).toHaveText(`${legacy.width} × ${legacy.height} px`);
  const mobile = '#mobileSeriesList';
  await page.locator('#mobileSeriesToggle').click();
  await action(page, 1, 'earlier', mobile);
  await switchSlide(page, 1, mobile);
  const original = await exportedDocument(page);
  expect(original.slides).toHaveLength(2);
  expect(original.activeSlideIndex).toBe(1);

  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  const pending = page.waitForEvent('download');
  await page.locator('#zipConfirm').click();
  const bytes = await readFile(await (await pending).path());
  await page.locator('#zipCancel').click();
  await page.locator('#zipInput').setInputFiles({ name: 'series.zip', mimeType: 'application/zip', buffer: bytes });
  await page.locator('#zipConfirm').click();
  await expect(page.locator('#zipStatus')).toContainText('Транзакция завершена');
  const restored = (await records(page, 'docs')).find(d => d.id !== original.id && d.title === original.title);
  expect(restored).toMatchObject({ type: 'template', slides: original.slides, activeSlideIndex: 1 });
});
