const { test, expect, openHome, createDocument, createText, addShape, exportedDocument } = require('./helpers');

async function historyCount(page) {
  return page.locator('#historyEntries [data-history-index]').count();
}

test('R2-01: desktop tab shows save-error badge without type icon, clears on retry, zero pageerror', async ({ page }) => {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  await page.addInitScript(() => {
    window.__r2FailSave = false;
    const origPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (window.__r2FailSave && this.name === 'docs') {
        const tx = this.transaction;
        const req = origPut.apply(this, args);
        queueMicrotask(() => { try { tx.abort(); } catch {} });
        return req;
      }
      return origPut.apply(this, args);
    };
  });

  await openHome(page);
  await createDocument(page, 'R2 Save Badge', 800, 1000);
  const doc = await exportedDocument(page);
  const tab = page.locator(`[data-tab-id="${doc.id}"]`);

  await expect(tab).toBeVisible();
  await expect(tab.locator('.document-tab-type')).toHaveCount(0);
  await expect(tab.locator('.document-tab-error')).toHaveCount(0);

  await page.evaluate(() => { window.__r2FailSave = true; });
  await addShape(page);

  await expect(page.locator('#saveStatus')).toContainText('Ошибка сохранения');
  await expect(tab).toHaveAttribute('data-save-error', '');
  await expect(tab.locator('.document-tab-error')).toHaveText('!');
  await expect(tab.locator('.document-tab-type')).toHaveCount(0);
  await expect(page.locator('#emergencyExportBtn')).toBeVisible();

  await page.evaluate(() => { window.__r2FailSave = false; });
  await page.locator('#retryLocalSave').click();
  await expect(page.locator('#saveStatus')).toContainText('Сохранено на этом устройстве');
  await expect(tab).not.toHaveAttribute('data-save-error');
  await expect(tab.locator('.document-tab-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('R2-02: floating Typography panel stays above bottom .stage-status at 1280x720 and 1024x768', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R2 Stage Clamp', 1080, 1350);
  await createText(page, 'Привет мир');

  for (const vp of [{ width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(vp);
    const trigger = page.locator('#inspectorContent [data-ins-command="typography"]');
    const surface = page.locator('#desktopPropertySurface');
    if (await surface.isHidden()) {
      await trigger.click();
    }
    await expect(surface).toBeVisible();
    await expect(surface).toHaveAttribute('data-mode', 'float');

    await expect.poll(async () => {
      const s = await surface.boundingBox();
      const b = await page.locator('.stage-status').boundingBox();
      return s && b ? Math.round(b.y - (s.y + s.height)) : -999;
    }).toBeGreaterThanOrEqual(4);

    // Real pointer clicks on bottom stage navigation must not be intercepted.
    await page.locator('#zoomInBtn').click();
    await page.locator('#fitBtn').click();
    await page.locator('#zoomLabel').click();
    await expect(page.locator('#zoomInput')).toBeVisible();
    await page.locator('#zoomInput').press('Escape');
  }
});

test('R2-03: Space pans after click on inspector summary, then toggles natively after Enter', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R2 Space Modality', 800, 1000);
  await addShape(page);

  const summary = page.locator('#inspector button[data-ins-section="Заливка"]');
  await expect(summary).toHaveAttribute('aria-expanded', 'true');

  // Pointer click -> Space pans canvas without toggling section or scrolling.
  await summary.click();
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.down('Space');
  await expect(page.locator('#stageScroller')).toHaveClass(/hand-mode/);
  await page.keyboard.up('Space');
  await expect(page.locator('#stageScroller')).not.toHaveClass(/hand-mode/);
  await expect(summary).toHaveAttribute('aria-expanded', 'false');

  // Keyboard Enter -> Space toggles section natively instead of starting pan.
  await summary.press('Enter');
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
  await summary.press('Space');
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#stageScroller')).not.toHaveClass(/hand-mode/);
});

test('R2-05: gradient stop color edit updates layer thumbnail; Alt+wheel previews live and Escape cancels', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R2 Thumb and Wheel', 800, 1000);
  await addShape(page);

  // Switch fill to gradient (2 stops) and capture layer thumbnail src.
  await page.locator('#inspector [data-fill-open="fill"]').click();
  await page.locator('#fillPopover [data-fill-mode="gradient"]').click();
  const firstHex = page.locator('#fillPopover [data-stop-hex]').first();
  await expect(firstHex).toBeVisible();

  const thumbImg = page.locator('#layers [data-select-layer-thumb] img').first();
  const beforeThumb = await thumbImg.getAttribute('src');

  // Change stop 0 color WITHOUT changing stop count.
  await firstHex.fill('#ff0044');
  await firstHex.press('Tab');
  await expect.poll(async () => await thumbImg.getAttribute('src')).not.toBe(beforeThumb);

  // Close fill popover before testing Alt+wheel.
  await page.keyboard.press('Escape');

  const xField = page.locator('#inspector input[data-key="x"]');
  const initialX = await xField.inputValue();
  const hBefore = await historyCount(page);
  const canvasBefore = await page.locator('#canvas').evaluate(c => c.toDataURL('image/png'));

  const box = await xField.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Alt');
  await page.mouse.wheel(-120, 0);

  // Must update rendered canvas pixels LIVE before the 260ms debounce commits!
  await page.waitForTimeout(40);
  const afterWheelVal = await xField.inputValue();
  expect(Number(afterWheelVal)).not.toBe(Number(initialX));
  const canvasLive = await page.locator('#canvas').evaluate(c => c.toDataURL('image/png'));
  expect(canvasLive).not.toBe(canvasBefore);

  // Cancel with Escape before debounce commits: restores field, canvas, and creates 0 Undo entries.
  await page.keyboard.press('Escape');
  await page.keyboard.up('Alt');
  expect(await xField.inputValue()).toBe(initialX);
  await page.waitForTimeout(320);
  expect(await xField.inputValue()).toBe(initialX);
  const canvasCancelled = await page.locator('#canvas').evaluate(c => c.toDataURL('image/png'));
  expect(canvasCancelled).toBe(canvasBefore);
  expect(await historyCount(page)).toBe(hBefore);
});
