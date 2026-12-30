const { test, expect, openHome, createDocument, addShape, exportedDocument } = require('./helpers');

async function historyCount(page) {
  return page.locator('#historyEntries [data-history-index]').count();
}

test('A1: Space pans canvas after clicking inspector buttons, holds past repeat without scroll, restores prior tool', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Space pan test', 800, 1000);
  await addShape(page);

  // Switch to brush so we can verify Space returns to Brush tool on release.
  await page.locator('#dockBrush').click();
  await expect(page.locator('#dockBrush')).toHaveClass(/selected/);

  // Click an inspector section toggle button (classic scroll trigger on Space).
  const toggle = page.locator('#inspector button[data-ins-section="Положение"]');
  await toggle.click();
  await toggle.click();

  const stage = page.locator('#stageScroller');
  const docScrollBefore = await page.evaluate(() => [window.scrollX, window.scrollY, document.documentElement.scrollTop]);
  const insScrollBefore = await page.locator('#inspector').evaluate(el => el.scrollTop);
  const before = await exportedDocument(page);

  // Hold Space long enough to trigger OS/browser repeat events.
  await page.keyboard.down('Space');
  await expect(stage).toHaveClass(/hand-mode/);
  await expect(page.locator('#dockHand')).toHaveClass(/selected/);
  await page.waitForTimeout(550);

  // Pan canvas by dragging while Space is held.
  const box = await page.locator('#canvas').boundingBox();
  const scrollLeftBefore = await stage.evaluate(el => el.scrollLeft);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2 - 30, { steps: 4 });
  await page.mouse.up();
  expect(await stage.evaluate(el => el.scrollLeft)).toBeGreaterThan(scrollLeftBefore);

  // Release Space: must restore Brush tool and clear hand-mode.
  await page.keyboard.up('Space');
  await expect(stage).not.toHaveClass(/hand-mode/);
  await expect(page.locator('#dockBrush')).toHaveClass(/selected/);

  // Zero page or inspector scrolling occurred.
  expect(await page.evaluate(() => [window.scrollX, window.scrollY, document.documentElement.scrollTop])).toEqual(docScrollBefore);
  expect(await page.locator('#inspector').evaluate(el => el.scrollTop)).toBe(insScrollBefore);
  expect(await exportedDocument(page)).toEqual(before);

  // Normal Space typing in a text field still inserts a space.
  const nameInput = page.locator('#inspector .ins-object-name');
  await nameInput.click();
  await nameInput.fill('АБ');
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  await page.keyboard.type('В');
  await expect(nameInput).toHaveValue('АБ В');
  await nameInput.press('Enter');
});

test('A2: Alt immediately toggles ew-resize cursor without mouse move; Alt+drag and Alt+wheel scrub create one Undo step', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Alt scrub test', 800, 1000);
  await addShape(page);

  const xField = page.locator('#inspector input[data-key="x"]');
  const box = await xField.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  // Without Alt: normal text cursor.
  expect(await xField.evaluate(el => getComputedStyle(el).cursor)).toBe('text');

  // Press Alt WITHOUT moving the mouse: cursor switches to ew-resize immediately.
  await page.keyboard.down('Alt');
  expect(await xField.evaluate(el => getComputedStyle(el).cursor)).toBe('ew-resize');

  // Release Alt WITHOUT moving the mouse: cursor returns to text immediately.
  await page.keyboard.up('Alt');
  expect(await xField.evaluate(el => getComputedStyle(el).cursor)).toBe('text');

  // Alt+drag changes value and produces exactly 1 logical Undo entry.
  const startX = Number(await xField.inputValue());
  const hBefore = await historyCount(page);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Alt');

  const afterDragX = Number(await xField.inputValue());
  expect(afterDragX).toBe(startX + 10);
  expect(await historyCount(page)).toBe(hBefore + 1);

  // Undo restores original X in one step.
  await page.locator('#undoBtn').click();
  expect(Number(await xField.inputValue())).toBe(startX);

  // Alt+wheel adjusts value and commits once (truncating redo stack after undo).
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Alt');
  await page.mouse.wheel(0, -100);
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Alt');
  await expect(xField).toHaveValue(String(startX + 2));
  await page.locator('#undoBtn').click();
  await expect(xField).toHaveValue(String(startX));
  await page.locator('#redoBtn').click();
  await expect(xField).toHaveValue(String(startX + 2));

  // Works inside Brush popover too (and toggles ew-resize cursor on Alt).
  await page.locator('#dockBrush').click();
  const inkSize = page.locator('#inkSizeNum');
  await expect(inkSize).toBeVisible();
  expect(await inkSize.evaluate(el => getComputedStyle(el).cursor)).toBe('text');
  await page.keyboard.down('Alt');
  expect(await inkSize.evaluate(el => getComputedStyle(el).cursor)).toBe('ew-resize');
  await page.keyboard.up('Alt');
});
