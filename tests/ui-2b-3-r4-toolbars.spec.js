const { test, expect, openHome, createDocument, addShape } = require('./helpers');

test('R4-C1: #historyPopover opens directly near #historyToggle', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 History', 800, 1000);
  await addShape(page);
  const toggle = page.locator('#historyToggle');
  await toggle.click();
  const pop = page.locator('#historyPopover');
  await expect(pop).toBeVisible();
  const tb = await toggle.boundingBox();
  const pb = await pop.boundingBox();
  // Anchored near #historyToggle horizontally (right edge within 20px) and directly below it.
  expect(Math.abs((pb.x + pb.width) - (tb.x + tb.width))).toBeLessThan(24);
  expect(pb.y).toBeGreaterThanOrEqual(tb.y + tb.height);
  expect(pb.y - (tb.y + tb.height)).toBeLessThan(24);
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
});

test('R4-C2: brush profiles render as 4-column grid with Russian labels and active state', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 Brush', 800, 1000);
  await page.locator('#dockBrush').click();
  const btns = page.locator('#inkProfiles [data-ink-profile]');
  await expect(btns).toHaveCount(8);
  const labels = await btns.allInnerTexts();
  expect(labels.map(s => s.trim())).toEqual([
    'Гладкая', 'Сужение', 'Каллиграфия', 'Маркер',
    'Мел', 'Аэрограф', 'Пунктир', 'Точки',
  ]);
  const cols = await page.locator('#inkProfiles').evaluate(el => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
  expect(cols).toBe(4);
  await btns.nth(2).click();
  await expect(btns.nth(2)).toHaveClass(/selected/);
  await page.locator('#dockSelect').click();
});

test('R4-C3: #selectionMenu anchors to actual initiator, magic wand fits 1280x720 & 1024x768, close button exits to Move', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openHome(page);
  await createDocument(page, 'R4 Selection', 800, 1000);
  await page.locator('#dockMarquee').click();

  // No permanent Shift + / Alt - hint
  await expect(page.locator('#selectionHint')).toHaveCount(0);

  // Open from bottom toolbar -> anchored near #selectKindBtn (NOT near #dockMarquee)
  const kindBtn = page.locator('#selectKindBtn');
  await kindBtn.click();
  const menu = page.locator('#selectionMenu');
  await expect(menu).toBeVisible();
  const kb = await kindBtn.boundingBox();
  const mbToolbar = await menu.boundingBox();
  expect(Math.abs(mbToolbar.x - kb.x)).toBeLessThan(80);

  // Switch to Magic Wand -> selection tool stays active
  await menu.locator('[data-select-kind="magic"]').click();
  await expect(page.locator('#dockMarquee')).toHaveClass(/selected/);
  await expect(page.locator('#magicToleranceControls')).toBeVisible();

  // Magic wand numeric field must NOT overflow under #inspector at 1280x720
  for (const vp of [{ width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(vp);
    const tol = page.locator('#magicToleranceNumber');
    const tb = await tol.boundingBox();
    const ib = await page.locator('#rightPanel').boundingBox();
    expect(tb.x + tb.width, `tolerance fits inside stage at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(ib.x);
  }

  // Open from rail RMB -> anchored beside #dockMarquee
  await page.setViewportSize({ width: 1280, height: 720 });
  const railBtn = page.locator('#dockMarquee');
  await railBtn.click({ button: 'right' });
  await expect(menu).toBeVisible();
  const rb = await railBtn.boundingBox();
  const mbRail = await menu.boundingBox();
  expect(mbRail.x).toBeGreaterThanOrEqual(rb.x + rb.width - 2);
  expect(mbRail.x - (rb.x + rb.width)).toBeLessThan(28);
  await page.keyboard.press('Escape');

  // Close selection tool returns to Move tool
  await page.locator('#closeSelectionTool').click();
  await expect(page.locator('#dockSelect')).toHaveClass(/selected/);
  await expect(page.locator('#dockMarquee')).not.toHaveClass(/selected/);
});

test('R4-C4: #dockText LMB activates horizontal text without menu; RMB and ArrowRight open #textModeMenu', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 Text Tool', 800, 1000);
  const dockText = page.locator('#dockText');
  const menu = page.locator('#textModeMenu');

  // LMB activates tool WITHOUT opening menu
  await dockText.click();
  await expect(dockText).toHaveClass(/selected/);
  await expect(menu).toBeHidden();

  // RMB opens menu
  await dockText.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // Keyboard ArrowRight opens menu
  await dockText.focus();
  await page.keyboard.press('ArrowRight');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
});
