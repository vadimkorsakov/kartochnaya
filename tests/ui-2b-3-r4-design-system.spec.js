const { test, expect, openHome, createDocument, addShape } = require('./helpers');

test('R4-B: sliders, capsule rounding, text layer icon, font filter no-auto-open, autotypography switches, line-height menu', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 Block B', 800, 1000);
  await addShape(page);

  // B3: unified capsule rounding
  const radii = await page.evaluate(() => ({
    tab: getComputedStyle(document.querySelector('.document-tab')).borderRadius,
    exp: getComputedStyle(document.querySelector('#desktopExportTrigger')).borderRadius,
    layer: getComputedStyle(document.querySelector('#layers .layer-sort')).borderRadius,
  }));
  expect(radii.tab).toBe('999px');
  expect(radii.exp).toBe('999px');
  expect(radii.layer).toBe('999px');

  // B1: thick pill slider
  await page.locator('#inspector [data-fx-show]').click();
  await page.locator('#fxChooser [data-fx-add="texture"]').click();
  const sliderH = await page.locator('#fxPopover input[type="range"].ds-slider').first().evaluate(el => parseFloat(getComputedStyle(el).height));
  expect(sliderH).toBeGreaterThanOrEqual(14);
  await page.keyboard.press('Escape');

  // Add text layer to test B4, B5, B6, B2
  await page.locator('#dockText').click();
  const menu = page.locator('#textModeMenu');
  if (await menu.isVisible()) await menu.locator('[data-text-mode="horizontal"]').click();
  const cbox = await page.locator('#canvas').boundingBox();
  await page.mouse.click(cbox.x + cbox.width / 2, cbox.y + cbox.height / 2);
  await page.keyboard.press('Control+Enter');

  // B4: standard Material Symbols text layer icon, no raster thumbnail
  const textThumb = page.locator('#layers .text-layer-thumb').first();
  await expect(textThumb.locator('.ds-symbol.text-layer-glyph')).toBeVisible();
  await expect(textThumb.locator('img')).toHaveCount(0);

  // B5: changing font category filter must NOT auto-open closed family menu
  const familyMenu = page.locator('#inspector .font-family-menu');
  await expect(familyMenu).toBeHidden();
  await page.locator('#inspector [data-ui-font-filter], #inspector [data-font-filter]').first().selectOption({ index: 1 });
  await expect(familyMenu).toBeHidden();

  // B6: line height custom context menu
  await page.locator('#inspector [data-line-height-unit-trigger]').click();
  const lhMenu = page.locator('#lineHeightUnitMenu');
  await expect(lhMenu).toBeVisible();
  await expect(lhMenu.locator('[data-lh-option]')).toHaveCount(5);
  await lhMenu.locator('[data-lh-option="px"]').click();
  await expect(lhMenu).toBeHidden();
  await expect(page.locator('#inspector [data-leading-unit-label]')).toHaveText('px');

  // B2: autotypography compact switches
  await page.locator('#inspector [data-ins-command="typography"]').click();
  await expect(page.locator('#typographyPanel')).toBeVisible();
  const master = page.locator('#typographyPanel [data-typography-master]');
  await expect(master).toHaveClass(/ds-switch/);
  await expect(page.locator('#typographyPanel [data-typography-rule].ds-switch')).toHaveCount(9);
  const firstTitle = await page.locator('#typographyPanel .typography-switch-row').nth(1).getAttribute('title');
  expect(firstTitle).toContain('«текст»');
});
