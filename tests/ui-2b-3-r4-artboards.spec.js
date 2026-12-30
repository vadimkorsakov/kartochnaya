const { test, expect, openHome, createDocument, addShape, exportedDocument, records } = require('./helpers');

test('R4-E1: Холсты серии button works on single-canvas & series docs and respects unfinished locks', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 Single Canvas', 800, 1000);

  // Single-canvas doc: clicking Холсты серии opens #seriesCreateDialog and highlights #seriesSidebar
  const btn = page.locator('#inspector [data-ins-command="series"]');
  await expect(btn).toBeVisible();
  await btn.click();
  await expect(page.locator('#seriesCreateDialog')).toBeVisible();
  await page.locator('#seriesCreateClose').click();
  await expect(page.locator('#seriesCreateDialog')).toBeHidden();

  // Add a second canvas to make it a series
  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesCreateBlank').click();
  await expect(page.locator('#seriesSidebarList .series-sidebar-row')).toHaveCount(2);

  // Unselect layer so canvas inspector is shown again
  await page.keyboard.press('Escape');
  await expect(btn).toBeVisible();

  // Click Холсты серии on series doc -> highlights #seriesSidebar and focuses active artboard
  await btn.click();
  await expect(page.locator('#seriesSidebar')).toHaveClass(/ds-series-highlight/);
  await expect(page.locator('#seriesCreateDialog')).toBeHidden();
  const activeFocused = await page.evaluate(() => {
    const el = document.activeElement;
    return !!el?.closest('#seriesSidebarList');
  });
  expect(activeFocused).toBe(true);
});

test('R4-E2: redesigned #seriesCreateDialog mode switch, presets, validation, color swatch, empty/long templates, 1024x768 fit', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openHome(page);
  await createDocument(page, 'R4 Add Canvas', 1080, 1350);

  await page.locator('#seriesSidebarAdd').click();
  const dlg = page.locator('#seriesCreateDialog');
  await expect(dlg).toBeVisible();

  // Blank mode is active by default, template panel hidden, only one primary CTA visible
  await expect(dlg.locator('[data-series-mode="blank"]')).toHaveAttribute('aria-selected', 'true');
  await expect(dlg.locator('#seriesPanelBlank')).toBeVisible();
  await expect(dlg.locator('#seriesPanelTemplate')).toBeHidden();
  await expect(dlg.locator('#seriesCreateBlank')).toBeVisible();
  await expect(dlg.locator('#seriesCreateTemplateConfirm')).toBeHidden();

  // Graphical presets update dimensions atomically
  await dlg.locator('[data-preset-size="1920x1080"]').click();
  await expect(dlg.locator('#seriesNewWidth')).toHaveValue('1920');
  await expect(dlg.locator('#seriesNewHeight')).toHaveValue('1080');
  await expect(dlg.locator('[data-preset-size="1920x1080"]')).toHaveClass(/selected/);

  // Circular color swatch syncs with #seriesNewColor
  await dlg.locator('#seriesNewColor').fill('#244668');
  await dlg.locator('#seriesNewColor').dispatchEvent('input');
  await expect(dlg.locator('#seriesNewColorHex')).toHaveText('#244668');

  // Invalid dimension shows inline error and prevents creation
  await dlg.locator('#seriesNewWidth').fill('50');
  await dlg.locator('#seriesCreateBlank').click();
  await expect(dlg.locator('#seriesNewWidthError')).toBeVisible();
  await dlg.locator('#seriesNewWidth').fill('1080');

  // Dialog fits comfortably inside 1024x768 viewport
  const box = await dlg.locator('.series-create-modal').boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(768);

  // Switch to Template tab -> sees current template with badge
  await dlg.locator('[data-series-mode="template"]').click();
  await expect(dlg.locator('#seriesPanelTemplate')).toBeVisible();
  await expect(dlg.locator('#seriesPanelBlank')).toBeHidden();
  await expect(dlg.locator('#seriesCreateBlank')).toBeHidden();
  await expect(dlg.locator('#seriesCreateTemplateConfirm')).toBeVisible();
  await expect(dlg.locator('[data-series-template]')).toHaveCount(1);
  await dlg.locator('#seriesCreateTemplateConfirm').click();
  await expect(dlg).toBeHidden();
  await expect(page.locator('#seriesSidebarList .series-sidebar-row')).toHaveCount(2);

  // Verify Undo reverts template addition back to single-canvas doc (#seriesSidebarCount === '1')
  // and enters history preview (which guards Холсты серии button)
  await page.keyboard.press('Control+z');
  await expect(page.locator('#seriesSidebarCount')).toHaveText('1');
  await expect(page.locator('#seriesSinglePreview')).toBeVisible();
  await page.locator('#inspector [data-ins-command="series"]').click();
  await expect(page.locator('#toast')).toContainText('предпросмотра истории');
  await expect(page.locator('#seriesCreateDialog')).toBeHidden();

  // Redo to exit history preview before renaming template
  await page.keyboard.press('Control+y');
  await expect(page.locator('#seriesSidebarCount')).toHaveText('2');
  await expect(page.locator('#seriesSidebarList .series-sidebar-row')).toHaveCount(2);

  // Also test #seriesCreateDialog template mode & #seriesDuplicateActive
  await page.locator('#seriesSidebarAdd').click();
  await dlg.locator('[data-series-mode="template"]').click();
  await expect(dlg.locator('#seriesCreateTemplateConfirm')).toBeEnabled();
  await dlg.locator('#seriesCreateClose').click();

  // Verify long template title truncation & empty template state on a fresh card
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav="workspace"]').click();
  const docCard = page.locator('[data-docid]').first();
  const tplId = await docCard.getAttribute('data-docid');
  const titleEl = docCard.locator('.project-title');
  await titleEl.dblclick();
  const ta = docCard.locator('textarea.project-title-edit');
  await ta.fill('Очень длинное название шаблона для проверки корректного усечения в сетке карточек');
  await ta.press('Enter');
  await expect(docCard.locator('.project-title')).toContainText('Очень длинное название');
  await docCard.locator('[data-projectact="card"]').click();
  await page.locator('[data-filter="card"]').click();
  const createdCard = page.locator('[data-docid]').first();
  await expect(createdCard).toBeVisible();
  await createdCard.locator('[data-projectact="open"]').click();
  await expect(page.locator('#documentTabsScroll .document-tab.active')).toHaveAttribute('data-doc-type', 'card');
  await page.locator('#seriesSidebarAdd').click();
  await dlg.locator('[data-series-mode="template"]').click();
  const tplCard = dlg.locator(`[data-series-template="${tplId}"]`);
  await expect(tplCard).toBeVisible();
  await expect(tplCard.locator('strong')).toHaveAttribute('title', /Очень длинное название/);
  const truncated = await tplCard.locator('strong').evaluate(el => ({
    overflow: getComputedStyle(el).textOverflow,
    whiteSpace: getComputedStyle(el).whiteSpace,
  }));
  expect(truncated.overflow).toBe('ellipsis');
  expect(truncated.whiteSpace).toBe('nowrap');
  await page.locator('#seriesCreateClose').click();

  // Delete all templates and verify clean empty state on card
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav="workspace"]').click();
  await page.locator('[data-filter="template"]').click();
  while (await page.locator('[data-docid]').count() > 0) {
    const first = page.locator('[data-docid]').first();
    const id = await first.getAttribute('data-docid');
    page.once('dialog', d => d.accept());
    await first.locator('[data-projectact="delete"]').click();
    await expect(page.locator(`[data-docid="${id}"]`)).toHaveCount(0);
  }
  await page.locator('#homeEditorBtn').click();
  await page.locator('#seriesSidebarAdd').click();
  await dlg.locator('[data-series-mode="template"]').click();
  await expect(dlg.locator('.series-template-empty')).toBeVisible();
  await expect(dlg.locator('#seriesCreateTemplateConfirm')).toBeDisabled();
  await page.locator('#seriesCreateClose').click();
});

test('R4-E3: RMB on artboard thumbnails opens #artboardContextMenu for inactive artboard & protects last artboard', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 Artboard RMB', 400, 500);
  await addShape(page);

  // Single-canvas RMB on #seriesSinglePreview allows duplicate, disables move/delete
  await page.locator('#seriesSinglePreview').click({ button: 'right' });
  const menu = page.locator('#artboardContextMenu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-artboard-action="duplicate"]')).toBeEnabled();
  await expect(menu.locator('[data-artboard-action="earlier"]')).toBeDisabled();
  await expect(menu.locator('[data-artboard-action="later"]')).toBeDisabled();
  await expect(menu.locator('[data-artboard-action="delete"]')).toBeDisabled();
  await menu.locator('[data-artboard-action="duplicate"]').click();
  await expect(page.locator('#seriesSidebarList .series-sidebar-row')).toHaveCount(2);

  // Add a 3rd blank canvas (now active index = 2, 1080x1350)
  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesNewWidth').fill('600');
  await page.locator('#seriesNewHeight').fill('700');
  await page.locator('#seriesCreateBlank').click();
  const before = await exportedDocument(page);
  expect(before.activeSlideIndex).toBe(2);
  expect(before.slides.map(s => s.width)).toEqual([400, 400, 600]);

  // RMB on INACTIVE artboard 0 -> delete artboard 0 without switching to it first
  await page.locator('#seriesSidebarList .series-sidebar-row').nth(0).click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-artboard-action="earlier"]')).toBeDisabled();
  await expect(menu.locator('[data-artboard-action="later"]')).toBeEnabled();
  await expect(menu.locator('[data-artboard-action="delete"]')).toBeEnabled();
  page.once('dialog', d => d.accept());
  await menu.locator('[data-artboard-action="delete"]').click();
  const afterDelete = await exportedDocument(page);
  expect(afterDelete.slides).toHaveLength(2);
  expect(afterDelete.slides.map(s => s.width)).toEqual([400, 600]);
  expect(afterDelete.activeSlideIndex).toBe(1);

  // RMB on inactive artboard 0 -> duplicate it
  await page.locator('#seriesSidebarList .series-sidebar-row').nth(0).click({ button: 'right' });
  await menu.locator('[data-artboard-action="duplicate"]').click();
  const afterDup = await exportedDocument(page);
  expect(afterDup.slides).toHaveLength(3);
  expect(afterDup.slides.map(s => s.width)).toEqual([400, 400, 600]);
});
