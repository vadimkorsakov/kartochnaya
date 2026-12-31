const { test, expect, openHome, createDocument, addShape } = require('./helpers');

async function addTextLayer(page) {
  await page.locator('#dockText').click();
  const menu = page.locator('#textModeMenu');
  if (await menu.isVisible()) await menu.locator('[data-text-mode="horizontal"]').click();
  const cbox = await page.locator('#canvas').boundingBox();
  await page.mouse.click(cbox.x + cbox.width / 2, cbox.y + cbox.height / 2);
  await page.keyboard.press('Control+Enter');
}

test('R5-01 & R5-02: canvas inspector has no series button and rounding matches all 6 owner maps', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openHome(page);
  await createDocument(page, 'R5 Rounding', 800, 1000);

  // R5-01: removed from canvas inspector
  await expect(page.locator('#inspector [data-ins-command="series"]')).toHaveCount(0);

  // Type 1 vs Type 2 on Canvas inspector (firefox_eim9CB7MBh.png)
  const canvasRadii = await page.evaluate(() => ({
    docW: getComputedStyle(document.querySelector('#inspector [data-key="_docWidth"]').closest('.ins-geometry-field')).borderRadius,
    docH: getComputedStyle(document.querySelector('#inspector [data-key="_docHeight"]').closest('.ins-geometry-field')).borderRadius,
    docBg: getComputedStyle(document.querySelector('#inspector [data-fill-open="_docBackground"]')).borderRadius,
    docTitle: getComputedStyle(document.querySelector('#inspector input[data-doc="title"]')).borderRadius,
    makeCard: getComputedStyle(document.querySelector('#inspector [data-action="makeCard"]')).borderRadius,
    exportBtn: getComputedStyle(document.querySelector('#desktopExportTrigger')).borderRadius,
  }));
  expect(canvasRadii.docW).toBe('10px');
  expect(canvasRadii.docH).toBe('10px');
  expect(canvasRadii.docBg).toBe('999px');
  expect(canvasRadii.docTitle).toBe('999px');
  expect(canvasRadii.makeCard).toBe('999px');
  expect(canvasRadii.exportBtn).toBe('999px');

  // Add shape & stroke & effect (firefox_ZqxezNYxJt.png, firefox_il2GvyZ8lS.png)
  await addShape(page);
  await page.locator('#inspector [data-stroke-add]').click();
  await page.locator('#inspector [data-fx-show]').click();
  await page.locator('#fxChooser [data-fx-add="dropShadow"]').click();
  await page.keyboard.press('Escape');

  const shapeRadii = await page.evaluate(() => ({
    x: getComputedStyle(document.querySelector('#inspector [data-key="x"]').closest('.ins-geometry-field')).borderRadius,
    opacityPaired: getComputedStyle(document.querySelector('#inspector [data-key="opacity"]').closest('.ins-geometry-field')).borderRadius,
    corner: getComputedStyle(document.querySelector('#inspector [data-key="corner"]').closest('.ins-geometry-field')).borderRadius,
    alignbar: getComputedStyle(document.querySelector('#inspector .alignbar[data-align-scope="all"]')).borderRadius,
    fillColor: getComputedStyle(document.querySelector('#inspector .desktop-fill-row .fill-row')).borderRadius,
    fillBlend: getComputedStyle(document.querySelector('#inspector .desktop-fill-row select')).borderRadius,
    strokeColor: getComputedStyle(document.querySelector('#inspector .desktop-stroke-row .fill-row')).borderRadius,
    strokeWidth: getComputedStyle(document.querySelector('#inspector .desktop-stroke-row .desktop-metric')).borderRadius,
    strokeStyle: getComputedStyle(document.querySelector('#inspector .ds-stroke-style-inline')).borderRadius,
    fxRow: getComputedStyle(document.querySelector('#inspector .fx-card')).borderRadius,
    fillSwatch: getComputedStyle(document.querySelector('#inspector .desktop-fill-row .fill-preview')).borderRadius,
  }));
  expect(shapeRadii.x).toBe('10px');
  expect(shapeRadii.opacityPaired).toBe('10px');
  expect(shapeRadii.corner).toBe('10px');
  expect(shapeRadii.fillColor).toBe('10px');
  expect(shapeRadii.fillBlend).toBe('10px');
  expect(shapeRadii.strokeColor).toBe('10px');
  expect(shapeRadii.strokeWidth).toBe('10px');
  expect(shapeRadii.alignbar).toBe('999px');
  expect(shapeRadii.strokeStyle).toBe('999px');
  expect(shapeRadii.fxRow).toBe('999px');
  expect(shapeRadii.fillSwatch).toBe('9999px');

  // R5-06: main inspector stroke style is 3-segment graphical switcher with NO visible text
  const segBtns = page.locator('#inspector .ds-stroke-style-inline [data-stroke-style-option]');
  await expect(segBtns).toHaveCount(3);
  for (let i = 0; i < 3; i++) {
    expect((await segBtns.nth(i).innerText()).trim()).toBe('');
    await expect(segBtns.nth(i).locator('svg.ds-stroke-sample')).toBeVisible();
  }
  await segBtns.nth(1).click();
  await expect(segBtns.nth(1)).toHaveAttribute('aria-pressed', 'true');
  // Syncs with extended stroke panel
  await page.locator('#inspector [data-ins-command="stroke"]').click();
  await expect(page.locator('#desktopPropertySurface .ds-stroke-style-segmented [data-stroke-style-option="dashed"]')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  // Typography rounding (firefox_ETLZHLtyoL.png)
  await addTextLayer(page);
  const typeRadii = await page.evaluate(() => ({
    search: getComputedStyle(document.querySelector('#inspector .desktop-font-search')).borderRadius,
    filter: getComputedStyle(document.querySelector('#inspector [data-ui-font-filter]')).borderRadius,
    family: getComputedStyle(document.querySelector('#inspector .font-family-trigger')).borderRadius,
    variant: getComputedStyle(document.querySelector('#inspector select[data-key="fontVariant"]')).borderRadius,
    fontSize: getComputedStyle(document.querySelector('#inspector [data-key="fontSize"]').closest('.desktop-metric')).borderRadius,
  }));
  expect(typeRadii.search).toBe('999px');
  expect(typeRadii.filter).toBe('10px');
  expect(typeRadii.family).toBe('10px');
  expect(typeRadii.variant).toBe('10px');
  expect(typeRadii.fontSize).toBe('10px');

  // Text alignment bar in extended Typography (firefox_ETLZHLtyoL.png)
  await page.locator('#inspector [data-ins-command="typography"]').click();
  const textAlignRadius = await page.evaluate(() =>
    getComputedStyle(document.querySelector('#desktopPropertySurface .alignbar[data-align-scope="text"]')).borderRadius
  );
  expect(textAlignRadius).toBe('999px');
  await page.keyboard.press('Escape');
});

test('R5-03 & R5-04: Fill Photo 3-seg control with equal-height buttons and Gradient neutral stop hover', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R5 Fill', 800, 1000);
  await addShape(page);

  // Switch to Gradient tab
  await page.locator('#inspector .desktop-fill-row .fill-row').click();
  await page.locator('#fillPopover [data-fill-mode="gradient"]').click();
  const stopRow = page.locator('#fillPopover .cp-stop-row').first();
  await expect(stopRow).toBeVisible();
  await stopRow.hover();
  const bg = await stopRow.evaluate(el => getComputedStyle(el).backgroundColor);
  expect(bg).toMatch(/rgba\(0,\s*0,\s*0,\s*0\)|transparent/);

  // Switch to Photo tab without image -> shows single primary button
  await page.locator('#fillPopover [data-fill-mode="image"]').click();
  await expect(page.locator('#fillPopover [data-fill-image]')).toBeVisible();

  // Attach image via #imageInput on active shape
  const pngBuf = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 30;
    const g = c.getContext('2d'); g.fillStyle = '#5a3ec8'; g.fillRect(0, 0, 40, 30);
    return c.toDataURL('image/png').split(',')[1];
  });
  const fc = page.waitForEvent('filechooser');
  await page.locator('#fillPopover [data-fill-image]').click();
  await (await fc).setFiles({ name: 'test.png', mimeType: 'image/png', buffer: Buffer.from(pngBuf, 'base64') });
  const fitBtns = page.locator('#fillPopover [data-image-fit]');
  await expect(fitBtns).toHaveCount(3);
  for (let i = 0; i < 3; i++) {
    const noTrunc = await fitBtns.nth(i).evaluate(el => el.scrollWidth <= el.clientWidth + 1);
    expect(noTrunc).toBe(true);
  }
  await expect(page.locator('#fillPopover [data-fill-image]')).toHaveCount(0); // no duplicate!
  const cropBtn = page.locator('#fillPopover [data-action="toggleCrop"]');
  const replBtn = page.locator('#fillPopover [data-action="image"]');
  const cb = await cropBtn.boundingBox(), rb = await replBtn.boundingBox();
  expect(Math.abs(cb.height - rb.height)).toBeLessThan(1);
  await page.locator('#fillPopover [data-image-fit="fit"]').click();
  await expect(page.locator('#fillPopover [data-image-fit="fit"]')).toHaveAttribute('aria-pressed', 'true');
});

test('R5-05: slider track height equals numeric field height and --slider-frac tracks thumb center', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R5 Sliders', 800, 1000);
  await addShape(page);
  await page.locator('#inspector [data-fx-show]').click();
  await page.locator('#fxChooser [data-fx-add="dropShadow"]').click();

  const row = page.locator('#fxPopover .ds-num-slider-row').first();
  const slider = row.locator('input[type="range"].ds-slider');
  const numField = row.locator('.ds-num-field');
  const sb = await slider.boundingBox(), nb = await numField.boundingBox();
  expect(Math.abs(sb.height - nb.height)).toBeLessThan(1);
  expect(sb.height).toBeGreaterThanOrEqual(30);
  expect(Math.abs((sb.y + sb.height / 2) - (nb.y + nb.height / 2))).toBeLessThan(1);

  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const val = await slider.evaluate((el, f) => {
      const min = Number(el.min || 0), max = Number(el.max || 100);
      el.value = String(min + (max - min) * f);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return Number(el.style.getPropertyValue('--slider-frac'));
    }, frac);
    expect(Math.abs(val - frac)).toBeLessThan(0.02);
  }
});

test('R5-07, R5-08, R5-09, R5-10, R5-11: tab picker, save icon, nested layer rows, leading menu, Symbols & autotypography', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openHome(page);
  await createDocument(page, 'R5 Suite', 800, 1000);

  // R5-08: compact icon save indicator preserves exact accessible text
  const saveEl = page.locator('#desktopSaveSlot #saveStatus');
  await expect(saveEl).toHaveText('Сохранено на этом устройстве');
  const saveGeo = await saveEl.evaluate(el => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return { w: r.width, h: r.height, fontSize: parseFloat(cs.fontSize), title: el.title, state: el.dataset.saveState };
  });
  expect(saveGeo.w).toBeLessThanOrEqual(36);
  expect(saveGeo.h).toBeLessThanOrEqual(36);
  expect(saveGeo.fontSize).toBe(0);
  expect(saveGeo.title).toBe('Сохранено на этом устройстве');
  expect(saveGeo.state).toBe('local');

  // R5-07: tab picker fits viewport without overflow and switches tabs
  await page.locator('#documentTabsPlus').click();
  const dlg = page.locator('#tabPickerDialog');
  await expect(dlg).toBeVisible();
  const dlgBox = await dlg.boundingBox();
  expect(dlgBox.x).toBeGreaterThanOrEqual(0);
  expect(dlgBox.y + dlgBox.height).toBeLessThanOrEqual(900);
  await dlg.locator('[data-tab-picker-project]').first().click();
  await expect(dlg.locator('#tabPickerSections')).toBeVisible();
  await dlg.locator('[data-tab-picker-category="card"]').click();
  await dlg.locator('[data-tab-picker-category="template"]').click();
  // Clicking already-open doc activates existing tab without duplicating
  const tabsBefore = await page.locator('#documentTabsScroll .document-tab').count();
  await dlg.locator('[data-tab-picker-doc]').first().click();
  await expect(dlg).toBeHidden();
  expect(await page.locator('#documentTabsScroll .document-tab').count()).toBe(tabsBefore);

  // R5-09: nested layers stay single-row with equal height
  await addShape(page);
  await addTextLayer(page);
  const layerNames = page.locator('#layers .layer-sort .layer-name');
  await layerNames.nth(0).click();
  await layerNames.nth(1).click({ modifiers: ['Shift'] });
  await page.keyboard.press('Control+g');
  await expect(page.locator('#layers .layer-sort.group-row')).toHaveCount(1);
  const rootHeight = await page.locator('#layers .layer-sort.group-row').first().evaluate(el => el.getBoundingClientRect().height);
  const childMetrics = await page.locator('#layers .group-children .layer-sort').first().evaluate(el => {
    const h = el.getBoundingClientRect().height;
    const btns = [...el.querySelectorAll('.layer-actions button')].map(b => b.getBoundingClientRect());
    const sameRow = btns.every(b => Math.abs(b.top - btns[0].top) <= 1.5);
    return { h, sameRow, count: btns.length };
  });
  expect(Math.abs(childMetrics.h - rootHeight)).toBeLessThanOrEqual(2);
  expect(childMetrics.sameRow).toBe(true);

  // R5-02 standalone full-width opacity (firefox_xLtPuJsNFH.png & firefox_fB6RRUnc5a.png) + extended geometry buttons
  await page.locator('#layers .layer-sort.group-row .layer-name').first().click();
  const groupRadii = await page.evaluate(() => ({
    x: getComputedStyle(document.querySelector('#inspector [data-key="x"]').closest('.ins-geometry-field')).borderRadius,
    opacityFull: getComputedStyle(document.querySelector('#inspector .ins-geometry-opacity-full')).borderRadius,
  }));
  expect(groupRadii.x).toBe('10px');
  expect(groupRadii.opacityFull).toBe('999px');
  await page.locator('#inspector [data-ins-command="geometry"]').click();
  const extGeoRadii = await page.evaluate(() => ({
    nudge: getComputedStyle(document.querySelector('#desktopPropertySurface .ins-transform-row .ins-command')).borderRadius,
    advBtn: getComputedStyle(document.querySelector('#desktopPropertySurface .desktop-geometry-advanced .linebtn')).borderRadius,
  }));
  expect(extGeoRadii.nudge).toBe('10px');
  expect(extGeoRadii.advBtn).toBe('10px');
  await page.keyboard.press('Escape');

  // R5-11 unsupported multi-select autotypography (2 text layers selected) hides .typography-body cleanly
  await addTextLayer(page);
  await page.locator('#layers .group-children [data-layer]').first().locator('.layer-name').click();
  await page.locator('#layers .layer-sort').first().locator('.layer-name').click({ modifiers: ['Control'] });
  await page.locator('#inspector [data-ins-command="typography"]').click();
  const unavail = await page.evaluate(() => {
    const panel = document.querySelector('#typographyPanel');
    const body = panel?.querySelector('.typography-body');
    const target = panel?.querySelector('#typographyTarget');
    return {
      isUnavailable: panel?.classList.contains('is-unavailable'),
      bodyDisplay: body ? getComputedStyle(body).display : null,
      targetText: target?.textContent?.trim() || '',
    };
  });
  expect(unavail.isUnavailable).toBe(true);
  expect(unavail.bodyDisplay).toBe('none');
  expect(unavail.targetText.length).toBeGreaterThan(0);
  await page.keyboard.press('Escape');

  // R5-10: #lineHeightUnitMenu fits all items with compact 13px font
  await page.locator('#layers .group-children [data-layer]').first().locator('.layer-name').click();
  await page.locator('#inspector [data-line-height-unit-trigger]').click();
  const lhMenu = page.locator('#lineHeightUnitMenu');
  await expect(lhMenu).toBeVisible();
  const lhGeo = await lhMenu.evaluate(el => {
    const box = el.getBoundingClientRect();
    const items = [...el.querySelectorAll('.context-item')].map(btn => {
      const label = btn.querySelector('.lh-opt-label');
      const lr = label.getBoundingClientRect();
      return {
        fontSize: parseFloat(getComputedStyle(label).fontSize),
        fits: lr.right <= box.right + 0.5 && lr.left >= box.left - 0.5,
      };
    });
    return { overflow: el.scrollWidth > el.clientWidth + 1, items };
  });
  expect(lhGeo.overflow).toBe(false);
  for (const it of lhGeo.items) {
    expect(it.fontSize).toBeLessThanOrEqual(13.5);
    expect(it.fits).toBe(true);
  }
  await page.keyboard.press('Escape');

  // R5-11: Symbols 6 buttons on ONE row & autotypography switches inside panel (float & panel modes)
  await page.locator('#inspector [data-ins-command="typography"]').click();
  for (const mode of ['float', 'panel']) {
    if (mode === 'panel') await page.locator('#desktopPropertySurface [data-property-mode]').click();
    const surf = page.locator('#desktopPropertySurface');
    const symRow = await surf.locator('.desktop-symbols-row button').evaluateAll(btns => ({
      count: btns.length,
      sameTop: btns.every(b => Math.abs(b.getBoundingClientRect().top - btns[0].getBoundingClientRect().top) <= 1.5),
    }));
    expect(symRow.count).toBe(6);
    expect(symRow.sameTop).toBe(true);

    const typoGeo = await surf.evaluate(el => {
      const sb = el.querySelector('.property-surface-body').getBoundingClientRect();
      const switches = [...el.querySelectorAll('#typographyPanel input.ds-switch')].filter(s => s.offsetParent !== null).map(s => s.getBoundingClientRect());
      return {
        scrollOverflow: el.querySelector('.property-surface-body').scrollWidth > el.querySelector('.property-surface-body').clientWidth + 1,
        allInside: switches.length >= 10 && switches.every(r => r.right <= sb.right + 0.5 && r.left >= sb.left),
      };
    });
    expect(typoGeo.scrollOverflow).toBe(false);
    expect(typoGeo.allInside).toBe(true);
    // Verify checked switch uses accent background (distinct from unchecked track)
    const switchColors = await surf.evaluate(() => {
      const master = document.querySelector('#typographyPanel [data-typography-master]');
      const rule = document.querySelector('#typographyPanel [data-typography-rule]');
      return {
        masterChecked: master?.checked,
        masterBg: master ? getComputedStyle(master).backgroundColor : '',
        ruleChecked: rule?.checked,
        ruleBg: rule ? getComputedStyle(rule).backgroundColor : '',
      };
    });
    if (!switchColors.masterChecked && switchColors.ruleChecked) {
      expect(switchColors.ruleBg).not.toBe(switchColors.masterBg);
    }
  }
  await page.keyboard.press('Escape');

  // R5-12: local #assetsContextMenu opens near pointer inside viewport without dimming or inserting
  const layersBefore = await page.locator('#layers .layer-sort').count();
  await page.locator('#dockAssets').click();
  await page.locator('#assetsPopoverAdd').waitFor({ state: 'visible' });
  const pngBuf = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 24; c.height = 24;
    const g = c.getContext('2d'); g.fillStyle = '#00a8a8'; g.fillRect(0, 0, 24, 24);
    return c.toDataURL('image/png').split(',')[1];
  });
  if ((await page.locator('#assetsPopoverGrid .assets-choice').count()) === 0) {
    const fc = page.waitForEvent('filechooser');
    await page.locator('#assetsPopoverAdd').click();
    await (await fc).setFiles({ name: 'ctx-test.png', mimeType: 'image/png', buffer: Buffer.from(pngBuf, 'base64') });
    await page.locator('#assetsPopoverGrid .assets-choice').first().waitFor({ state: 'visible' });
  }
  const tile = page.locator('#assetsPopoverGrid .assets-choice').first();
  const tb = await tile.boundingBox();
  const px = Math.round(tb.x + tb.width / 2);
  const py = Math.round(tb.y + tb.height / 2);
  await page.mouse.click(px, py, { button: 'right' });
  const ctxMenu = page.locator('#assetsContextMenu');
  await expect(ctxMenu).toBeVisible();
  const mb = await ctxMenu.boundingBox();
  expect(mb.x).toBeGreaterThanOrEqual(0);
  expect(mb.y).toBeGreaterThanOrEqual(0);
  expect(mb.x + mb.width).toBeLessThanOrEqual(1440);
  expect(mb.y + mb.height).toBeLessThanOrEqual(900);
  expect(Math.abs(mb.x - px)).toBeLessThan(260);
  const menuFit = await ctxMenu.evaluate(el => {
    const r = el.getBoundingClientRect();
    const items = [...el.querySelectorAll('.context-item')].map(b => {
      const br = b.getBoundingClientRect();
      const lbl = b.querySelector('span:not(.ds-symbol)');
      const lr = lbl ? lbl.getBoundingClientRect() : br;
      return br.right <= r.right + 0.5 && lr.right <= r.right + 0.5 && b.scrollWidth <= b.clientWidth + 1;
    });
    return { overflow: el.scrollWidth > el.clientWidth + 1, itemsOk: items.length > 0 && items.every(Boolean) };
  });
  expect(menuFit.overflow).toBe(false);
  expect(menuFit.itemsOk).toBe(true);
  expect(await page.locator('#layers .layer-sort').count()).toBe(layersBefore);
  await page.keyboard.press('Escape');
  await expect(ctxMenu).toBeHidden();
});
