const {
  test, expect, openHome, importPayload, exportedDocument, canvasPoint, records, openLibraryDocument,
} = require('./helpers');

const fillButton = '#inspector [data-fill-open="fill"]';
const palette = '#fillPopover';
const title = 'Legacy gradient selection';
const first = {
  id: 'modern', type: 'rect', name: 'Modern', x: 25, y: 30, w: 85, h: 60,
  visible: true, fillType: 'gradient', fill: '#ff0000', fill2: '#ff0000',
  gradientStart: { x: 0, y: 0.5 }, gradientEnd: { x: 1, y: 0.5 },
  gradientStops: [
    { id: 'first', pos: 0, color: '#ff0000', alpha: 100 },
    { id: 'last', pos: 100, color: '#ff0000', alpha: 100 },
  ],
};
const legacy = {
  ...first, id: 'legacy', name: 'Legacy', x: 165, y: 125,
  gradientStart: undefined, gradientEnd: undefined, gradientAngle: 80,
  gradientStops: undefined, fill: '#248061', fill2: '#6139ce', fillAlpha1: 64, fillAlpha2: 90,
};

async function openGradients(page, elements = [first, legacy]) {
  await page.addInitScript(() => {
    window.gradientDocumentWrites = 0;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'docs') window.gradientDocumentWrites++;
      return put.apply(this, args);
    };
  });
  await openHome(page);
  await importPayload(page, {
    format: 'kartochnaya-project-v1',
    project: { id: 'legacy-gradients', name: title, resources: [], resourceFolders: [] },
    documents: [{ id: 'legacy-doc', projectId: 'legacy-gradients', title, type: 'template',
      width: 320, height: 240, background: '#ffffff', elements, groups: [] }],
  });
  let doc;
  await expect.poll(async () => {
    doc = (await records(page, 'docs')).find(record => record.title === title);
    return doc?.elements.length;
  }).toBe(elements.length);
  await openLibraryDocument(page, doc.id);
  return doc.id;
}

async function persisted(page, id) {
  return (await records(page, 'docs')).find(record => record.id === id);
}

const layer = (page, id) => page.locator(`#layers [data-layer="${id}"] .layer-name`);
const current = async page => (await exportedDocument(page)).elements;
const status = page => page.locator('#saveStatus');
const saved = 'Сохранено на этом устройстве';

test('switching to a legacy gradient on canvas preserves its model through a neighboring edit and reload', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const id = await openGradients(page);
  const initial = await current(page);
  const before = await persisted(page, id);
  const untouched = initial.find(element => element.id === legacy.id);
  expect(untouched.gradientStops).toBeUndefined();
  expect(untouched.gradientStart).toBeUndefined();
  await layer(page, first.id).click();
  await page.locator(fillButton).click();
  await expect(page.locator(palette)).toBeVisible();
  const writes = await page.evaluate(() => window.gradientDocumentWrites);

  const point = await canvasPoint(page, legacy.x + legacy.w / 2, legacy.y + legacy.h / 2);
  await page.mouse.click(point.x, point.y);
  await expect(page.locator(`#layers [data-layer="${legacy.id}"]`)).toHaveClass(/selected/);
  expect.soft(await current(page), 'only the selection changed').toEqual(initial);
  await expect.soft(page.locator('#undoBtn')).toBeDisabled();
  await expect.soft(status(page)).toHaveText(saved);
  // Let any queued autosave reach IndexedDB before making the neighboring edit.
  await page.waitForTimeout(500);
  expect.soft(await persisted(page, id)).toEqual(before);
  expect.soft(await page.evaluate(() => window.gradientDocumentWrites)).toBe(writes);

  await layer(page, first.id).click();
  const x = page.locator('#inspector [data-key="x"]');
  await x.fill('40');
  await x.press('Tab');
  const expected = initial.map(element => element.id === first.id ? { ...element, x: 40 } : element);
  await expect.poll(async () => (await persisted(page, id)).elements.find(element => element.id === first.id)?.x).toBe(40);
  expect.soft((await persisted(page, id)).elements, 'only the neighboring edit reached IndexedDB').toEqual(expected);
  await page.reload();
  await openLibraryDocument(page, id);
  expect(await current(page), 'reload preserves the legacy gradient').toEqual(expected);
});

test('opening a legacy palette and clicking a handle does not materialize gradient data', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const id = await openGradients(page, [legacy]);
  const initial = await current(page);
  const before = await persisted(page, id);
  const writes = await page.evaluate(() => window.gradientDocumentWrites);
  await layer(page, legacy.id).click();
  await page.locator(fillButton).click();
  await expect(page.locator(`${palette} [data-stop-row]`)).toHaveCount(2);
  await page.locator(`${palette} [data-fill-mode="gradient"]`).click();
  await page.locator(`${palette} [data-gstop]`).last().click();

  // The legacy angle puts the start left of the layer and above its midpoint.
  const length = Math.hypot(legacy.w, legacy.h) / 2;
  const angle = legacy.gradientAngle * Math.PI / 180;
  const start = await canvasPoint(page,
    legacy.x + legacy.w / 2 - Math.sin(angle) * length,
    legacy.y + legacy.h / 2 - Math.cos(angle) * length);
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, start)).toBe('canvas');
  await page.mouse.click(start.x, start.y);
  expect(await current(page)).toEqual(initial);
  await expect(page.locator('#undoBtn')).toBeDisabled();
  await expect(status(page)).toHaveText(saved);
  expect(await persisted(page, id)).toEqual(before);
  expect(await page.evaluate(() => window.gradientDocumentWrites)).toBe(writes);

  // A genuine change to a displayed legacy stop persists and can be undone.
  const hex = page.locator(`${palette} [data-stop-hex]`).nth(1);
  await hex.fill('#112233');
  await hex.press('Tab');
  const changed = await current(page);
  expect(changed[0].gradientStops.map(stop => stop.color)).toEqual([legacy.fill, '#112233']);
  await expect.poll(async () => (await persisted(page, id)).elements).toEqual(changed);
  await page.locator('#undoBtn').click();
  expect(await current(page)).toEqual(initial);
  await page.locator('#redoBtn').click();
  expect(await current(page)).toEqual(changed);
});
