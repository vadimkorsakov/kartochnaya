const { readFile } = require('node:fs/promises');
const { PNG } = require('pngjs');
const { test, expect, openHome, importPayload, records, openLibraryDocument, openDesktopExport } = require('./helpers');

async function exportActiveBoard(page) {
  await openDesktopExport(page); await page.locator('#exportBtn').click();
  await page.locator('#seriesCheckNone').click();
  await page.locator('[data-series-export="0"]').check();
  const download = page.waitForEvent('download');
  await page.locator('#seriesExportConfirm').click();
  return PNG.sync.read(await readFile(await (await download).path()));
}

test('independent blur survives navigation and unrelated edits, including in a 20-board series', async ({ page }) => {
  await page.addInitScript(() => {
    window.blurPasses = 0;
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (this.filter.startsWith('blur(')) window.blurPasses++;
      return draw.apply(this, args);
    };
  });
  const base = { type: 'circle', visible: true, rotation: 0, opacity: 85, fillType: 'solid', fillOpacity: 100,
    strokeWidth: 0, fill: '#683fd5' };
  const makeSlide = index => ({
    id: 'blur-canvas-' + index, width: 320, height: 240, background: '#ffffff', groups: [],
    elements: [
      { ...base, id: 'blur-' + index, name: 'Blur', x: 45, y: 30, w: 165, h: 140,
        effects: [{ id: 'effect-' + index, type: 'layerBlur', radius: 55, enabled: true }] },
      { ...base, id: 'title-' + index, name: 'Title', type: 'text', x: 112, y: 25, w: 184, h: 60,
        text: 'Title', textColor: '#222222', fontFamily: 'Arial', fontSize: 24 },
    ],
  });
  const slides = Array.from({ length: 20 }, (_, i) => makeSlide(i));
  const doc = { ...slides[0], id: 'blur-series', projectId: 'blur-project', type: 'card',
    title: 'Blur performance', hasCustomName: true, slides, activeSlideIndex: 0, createdAt: 1, updatedAt: 1 };
  await openHome(page);
  await importPayload(page, { format: 'kartochnaya-project-v1', project: { id: 'blur-project', name: 'Blur',
    resources: [], resourceFolders: [] }, documents: [doc], fonts: [] });
  let saved;
  await expect.poll(async () => {
    saved = (await records(page, 'docs')).find(record => record.title === doc.title);
    return saved?.slides.length;
  }).toBe(20);
  await page.locator('[data-filter=card]').click();
  await openLibraryDocument(page, saved.id);
  await expect(page.locator('.series-board')).toHaveCount(19);
  await expect(page.locator('#saveStatus')).toContainText('Сохранено');
  await page.waitForFunction(() => document.querySelectorAll('#seriesSidebarList canvas').length > 1);
  await page.evaluate(() => { window.blurPasses = 0; });
  await page.locator('#zoomInBtn').click();
  await page.locator('#zoomOutBtn').click();
  await page.locator(`#layers [data-layer="${saved.elements[1].id}"] .layer-name`).click();
  const field = page.locator('#inspector [data-key=x]');
  await field.fill('145'); await field.press('Tab');
  await expect.poll(async () => (await records(page, 'docs')).find(record => record.id === saved.id)?.elements[1].x).toBe(145);
  // Zooming may reveal a new neighbor. Editing the unrelated title cannot run a
  // fresh blur for the 20 boards or invalidate the active board's effect.
  expect(await page.evaluate(() => window.blurPasses)).toBeLessThan(8);
  const sample = () => page.locator('#canvas').evaluate(canvas => {
    const x = Math.floor(canvas.width * 72 / 320), y = Math.floor(canvas.height * 105 / 240);
    return [...canvas.getContext('2d').getImageData(x, y, 1, 1).data];
  });
  const uneditedPixel = await sample();
  const before = await exportActiveBoard(page);
  await page.locator(`#layers [data-layer="${saved.elements[0].id}"] .layer-name`).click();
  const x = page.locator('#inspector [data-key=x]');
  await x.fill('90'); await x.press('Tab');
  await expect.poll(sample).not.toEqual(uneditedPixel);
  const edited = await exportActiveBoard(page);
  expect(edited.data.equals(before.data)).toBe(false);
  await page.locator('#undoBtn').click();
  await expect.poll(sample).toEqual(uneditedPixel);
  const undone = await exportActiveBoard(page);
  expect(undone.data.equals(before.data)).toBe(true);
  await page.locator('#redoBtn').click();
  expect((await exportActiveBoard(page)).data.equals(edited.data)).toBe(true);
});
