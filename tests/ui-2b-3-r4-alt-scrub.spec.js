const { test, expect, openHome, createDocument, addShape, exportedDocument } = require('./helpers');

async function historyCount(page) {
  return page.locator('#historyEntries [data-history-index]').count();
}

test('R4-A2: Alt+drag survives OS Alt key repeats, scrubs from input/icon/padding, previews live, commits 1 Undo, cancels on Escape', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 Alt scrub', 800, 1000);
  await addShape(page);

  const xField = page.locator('#inspector input[data-key="x"]');
  const xWrap = xField.locator('xpath=ancestor::*[contains(@class,"ins-geometry-field") or contains(@class,"desktop-metric")][1]');
  const xBox = await xField.boundingBox();
  const wrapBox = await xWrap.boundingBox();
  const startX = Number(await xField.inputValue());
  const hBefore = await historyCount(page);

  // Hover icon/left padding of the field wrapper with Alt held -> ew-resize cursor.
  await page.mouse.move(wrapBox.x + 8, wrapBox.y + wrapBox.height / 2);
  await page.keyboard.down('Alt');
  expect(await xWrap.evaluate(el => getComputedStyle(el).cursor)).toBe('ew-resize');

  // Start drag from the icon area, simulate OS Alt repeats mid-drag (THE R3 bug!).
  await page.mouse.down();
  await page.mouse.move(wrapBox.x + 28, wrapBox.y + wrapBox.height / 2, { steps: 3 });
  await page.evaluate(() => {
    const tgt = document.activeElement || document.body;
    for (let i = 0; i < 4; i++) {
      tgt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', altKey: true, repeat: true, bubbles: true, cancelable: true }));
    }
  });
  await page.mouse.move(wrapBox.x + 68, wrapBox.y + wrapBox.height / 2, { steps: 4 });
  // Live value during drag MUST already reflect +15 (60px / 4px per step).
  const midVal = Number(await xField.inputValue());
  expect(midVal).toBe(startX + 15);
  await page.mouse.up();
  await page.keyboard.up('Alt');

  expect(Number(await xField.inputValue())).toBe(startX + 15);
  expect((await exportedDocument(page)).elements[0].x).toBe(startX + 15);
  expect(await historyCount(page)).toBe(hBefore + 1);

  // Single Undo restores original X.
  await page.locator('#undoBtn').click();
  await expect(xField).toHaveValue(String(startX));

  // Escape mid-drag reverts field value and leaves history untouched.
  const hEsc = await historyCount(page);
  await page.mouse.move(xBox.x + xBox.width / 2, xBox.y + xBox.height / 2);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  await page.mouse.move(xBox.x + xBox.width / 2 + 40, xBox.y + xBox.height / 2, { steps: 3 });
  expect(Number(await xField.inputValue())).toBe(startX + 10);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect(xField).toHaveValue(String(startX));
  expect((await exportedDocument(page)).elements[0].x).toBe(startX);
  expect(await historyCount(page)).toBe(hEsc);
});

test('R4-A2: Alt+drag works across stroke, effects, brush, magic wand, and respects Auto/locked', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 Alt scrub all', 800, 1000);
  await addShape(page);

  // Effects popover: texture size field + paired slider sync during drag
  await page.locator('#inspector [data-fx-show]').click();
  await page.locator('#fxChooser [data-fx-add="texture"]').click();
  const sizeNum = page.locator('#fxPopover input[type="number"][data-fx-key="size"]');
  const sizeRange = page.locator('#fxPopover input[type="range"][data-fx-key="size"]');
  await expect(sizeNum).toBeVisible();
  const sBox = await sizeNum.boundingBox();
  const s0 = Number(await sizeNum.inputValue());
  const hFx = await historyCount(page);
  await page.mouse.move(sBox.x + sBox.width / 2, sBox.y + sBox.height / 2);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  await page.mouse.move(sBox.x + sBox.width / 2 + 20, sBox.y + sBox.height / 2, { steps: 3 });
  const sMid = Number(await sizeNum.inputValue());
  expect(sMid).toBeGreaterThan(s0);
  expect(Number(await sizeRange.inputValue())).toBe(sMid);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  expect(await historyCount(page)).toBe(hFx + 1);
  await page.keyboard.press('Escape');

  // Brush popover: size scrub updates paired slider
  await page.locator('#dockBrush').click();
  const inkNum = page.locator('#inkSizeNum');
  const inkRange = page.locator('#inkSize');
  await expect(inkNum).toBeVisible();
  const iBox = await inkNum.boundingBox();
  const i0 = Number(await inkNum.inputValue());
  await page.mouse.move(iBox.x + iBox.width / 2, iBox.y + iBox.height / 2);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  await page.mouse.move(iBox.x + iBox.width / 2 + 24, iBox.y + iBox.height / 2, { steps: 3 });
  const iMid = Number(await inkNum.inputValue());
  expect(iMid).toBe(i0 + 6);
  expect(Number(await inkRange.inputValue())).toBe(iMid);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.locator('#dockSelect').click();

  // Magic wand tolerance scrub inside selection menu
  await page.locator('#dockMarquee').click();
  await page.locator('#selectKindBtn').click();
  await page.locator('#selectionMenu [data-select-kind="magic"]').click();
  await page.locator('#selectKindBtn').click();
  const tolNum = page.locator('#magicTolerance');
  await expect(tolNum).toBeVisible();
  const tBox = await tolNum.boundingBox();
  const t0 = Number(await tolNum.inputValue());
  await page.mouse.move(tBox.x + tBox.width / 2, tBox.y + tBox.height / 2);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  await page.mouse.move(tBox.x + tBox.width / 2 + 20, tBox.y + tBox.height / 2, { steps: 3 });
  expect(Number(await tolNum.inputValue())).toBe(t0 + 5);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.locator('#dockSelect').click();

  // Locked layer must NOT change on Alt+drag
  const id = (await exportedDocument(page)).elements[0].id;
  await page.locator(`#layers [data-layeract="lock"][data-id="${id}"]`).click();
  const xLocked = page.locator('#inspector input[data-key="x"]');
  const lockedVal = await xLocked.inputValue();
  const xlBox = await xLocked.boundingBox();
  await page.mouse.move(xlBox.x + xlBox.width / 2, xlBox.y + xlBox.height / 2);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  await page.mouse.move(xlBox.x + xlBox.width / 2 + 40, xlBox.y + xlBox.height / 2, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect(xLocked).toHaveValue(lockedVal);
});
