const { test, expect, openHome, createDocument, addShape, canvasPoint, records } = require('./helpers');

async function addTextLayer(page) {
  await page.locator('#dockText').click();
  const menu = page.locator('#textModeMenu');
  if (await menu.isVisible()) await menu.locator('[data-text-mode="horizontal"]').click();
  const cbox = await page.locator('#canvas').boundingBox();
  await page.mouse.click(cbox.x + cbox.width / 2, cbox.y + cbox.height / 2);
  await page.keyboard.press('Control+Enter');
}

async function attachTinyPng(page, triggerLocator) {
  const pngBuf = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 30;
    const g = c.getContext('2d'); g.fillStyle = '#3b82f6'; g.fillRect(0, 0, 40, 30);
    return c.toDataURL('image/png').split(',')[1];
  });
  const fc = page.waitForEvent('filechooser');
  await triggerLocator.click();
  await (await fc).setFiles({ name: 'r51-photo.png', mimeType: 'image/png', buffer: Buffer.from(pngBuf, 'base64') });
}

test('R5.1-02: shape catalog handles delayed IDB writes, moves, deletes, rollback, and concurrent SVG save', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R51 Catalog Races', 800, 1000);
  await page.locator('#dockShapes').click();
  const tray = page.locator('#shapeTray');
  await expect(tray).toBeVisible();

  // Create 3 distinct custom groups so they sit at indices 0, 1, 2: C, B, A (unshift order)
  for (const name of ['Группа C', 'Группа B', 'Группа A']) {
    await tray.locator('#shapeAddGroupBtn').click();
    await tray.locator('#shapeNewGroupForm input').fill(name);
    await tray.locator('#shapeNewGroupForm button[type="submit"]').click();
    await expect(tray.locator('.shape-category-name').first()).toHaveText(name);
  }

  // Install a controllable gate on IDBObjectStore.prototype.put for shapes-v1
  await page.evaluate(() => {
    window.__shapePutOrig = IDBObjectStore.prototype.put;
    window.__shapePutMode = 'hold';
    window.__shapePending = [];
    window.__shapePutCount = 0;
    window.__shapeWaiters = [];
    IDBObjectStore.prototype.put = function (val, ...args) {
      if (this.name === 'settings' && val?.key === 'shapes-v1' && window.__shapePutMode !== 'pass') {
        const idx = ++window.__shapePutCount;
        const mode = window.__shapePutMode;
        if (mode === 'fail-once') {
          window.__shapePutMode = 'hold';
          throw new DOMException('Simulated quota failure', 'QuotaExceededError');
        }
        const store = this;
        const entry = { idx, firstSection: val.sections[0]?.name, names: val.sections.slice(0, 3).map(s => s.name) };
        if (mode === 'hold') {
          // Hold the transaction open? Instead delay the next queue tick by wrapping request resolution?
          // Wait: IDB transactions auto-commit when idle, so execute the real put only when gate releases:
          // Actually wrap dbOp by delaying via a real async hold on the request's onsuccess dispatch?
          // Even simpler: return a proxy request or perform real put on a fresh transaction when released!
          // For mutateShapeCatalog, it awaits runStoreRequest which resolves on tx.oncomplete.
          // Overriding addEventListener on the returned IDBRequest/transaction lets us hold completion cleanly!
          const req = window.__shapePutOrig.call(store, val, ...args);
          const tx = req.transaction;
          const origAdd = tx.addEventListener.bind(tx);
          let completeHandler = null;
          let released = false;
          let txCompleted = false;
          const trigger = () => {
            if (released && txCompleted && completeHandler) {
              const fn = completeHandler;
              completeHandler = null;
              fn(new Event('complete'));
            }
          };
          tx.addEventListener = (type, fn, opts) => {
            if (type === 'complete') {
              completeHandler = fn;
              origAdd('complete', () => { txCompleted = true; trigger(); }, opts);
              return;
            }
            return origAdd(type, fn, opts);
          };
          // Also catch property setter tx.oncomplete
          let onCompleteProp = null;
          Object.defineProperty(tx, 'oncomplete', {
            configurable: true,
            get: () => onCompleteProp,
            set: fn => {
              onCompleteProp = fn;
              completeHandler = ev => onCompleteProp?.call(tx, ev);
            },
          });
          entry.release = () => { released = true; trigger(); };
          window.__shapePending.push(entry);
          return req;
        }
      }
      return window.__shapePutOrig.call(this, val, ...args);
    };
  });

  // Scenario 1: Two fast sequential down-moves of "Группа A" while first IDB write is held
  const topThreeNames = () => tray.locator('.shape-category-name').evaluateAll(els => els.slice(0, 3).map(e => e.textContent.trim()));
  const groupRowByName = name => tray.locator('.shape-section').filter({ has: page.locator('.shape-category-name', { hasText: name }) });

  await groupRowByName('Группа A').locator('[data-cat-move]').nth(1).click();
  await expect.poll(() => page.evaluate(() => window.__shapePending.length)).toBe(1);
  // DOM still shows pre-commit order [A, B, C]; clicking move-down on "Группа A" again must move A to index 2!
  await groupRowByName('Группа A').locator('[data-cat-move]').nth(1).click();
  // Release first, then second
  await page.evaluate(() => window.__shapePending.shift().release());
  await expect.poll(() => page.evaluate(() => window.__shapePending.length)).toBe(1);
  await page.evaluate(() => window.__shapePending.shift().release());
  await expect.poll(topThreeNames).toEqual(['Группа B', 'Группа C', 'Группа A']);

  // Scenario 2: Move "Группа B" down while IDB is delayed, then immediately confirm delete of "Группа C"
  // At click time DOM still shows [B, C, A], so deleting C uses C's stable id, NOT index 1 (which becomes B)!
  await groupRowByName('Группа B').locator('[data-cat-move]').nth(1).click();
  await expect.poll(() => page.evaluate(() => window.__shapePending.length)).toBe(1);
  page.once('dialog', d => d.accept());
  await groupRowByName('Группа C').locator('[data-cat-remove]').click();
  await page.evaluate(() => window.__shapePending.shift().release());
  await expect.poll(() => page.evaluate(() => window.__shapePending.length)).toBe(1);
  await page.evaluate(() => window.__shapePending.shift().release());
  await expect.poll(() => tray.locator('.shape-category-name').evaluateAll(els => els.slice(0, 2).map(e => e.textContent.trim())))
    .toEqual(['Группа B', 'Группа A']);
  await expect(tray.locator('.shape-category-name', { hasText: 'Группа C' })).toHaveCount(0);

  // Scenario 3: First op fails (rollback replaces SHAPE_SECTIONS objects), second op (rename) still applies to live restored group
  await page.evaluate(() => { window.__shapePutMode = 'fail-once'; });
  await groupRowByName('Группа B').locator('[data-cat-move]').nth(1).click();
  await expect(page.locator('#toast')).toContainText('отменены');
  await expect.poll(() => tray.locator('.shape-category-name').evaluateAll(els => els.slice(0, 2).map(e => e.textContent.trim())))
    .toEqual(['Группа B', 'Группа A']);
  // Queue a rename behind a held collapse so rename resolves live group after rollback
  await page.evaluate(() => { window.__shapePutMode = 'hold'; });
  await groupRowByName('Группа B').locator('[data-cat-toggle]').click();
  await expect.poll(() => page.evaluate(() => window.__shapePending.length)).toBe(1);
  await groupRowByName('Группа A').locator('[data-cat-rename]').click();
  const renInput = tray.locator('.shape-cat-rename-input');
  await renInput.fill('Группа A переим');
  await renInput.press('Enter');
  await page.evaluate(() => window.__shapePending.shift().release());
  await expect.poll(() => page.evaluate(() => window.__shapePending.length)).toBe(1);
  await page.evaluate(() => window.__shapePending.shift().release());
  await expect.poll(() => tray.locator('.shape-category-name').evaluateAll(els => els.slice(0, 2).map(e => e.textContent.trim())))
    .toEqual(['Группа B', 'Группа A переим']);

  // Scenario 4: Save imported SVG via #shapeSaveConfirm while a move is still in flight
  await groupRowByName('Группа A переим').locator('[data-cat-move]').nth(0).click();
  await expect.poll(() => page.evaluate(() => window.__shapePending.length)).toBe(1);
  // While move is pending in queue, open SVG save modal targeting "Группа A переим" (its index is changing!)
  await page.locator('#shapeSvgInput').setInputFiles({
    name: 'r51-race-badge.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>'),
  });
  await expect(page.locator('#shapeSaveShade')).toBeVisible();
  const targetVal = await page.locator('#shapeSaveCategory option').evaluateAll(opts =>
    opts.find(o => o.textContent.trim() === 'Группа A переим')?.value || ''
  );
  expect(targetVal).toBeTruthy();
  await page.locator('#shapeSaveCategory').selectOption(targetVal);
  await page.locator('#shapeSaveName').fill('Гонка-значок');
  await page.locator('#shapeSaveConfirm').click();
  // Release in-flight move, then release SVG save
  await page.evaluate(() => window.__shapePending.shift().release());
  await expect.poll(() => page.evaluate(() => window.__shapePending.length)).toBe(1);
  await page.evaluate(() => window.__shapePending.shift().release());
  await expect(page.locator('#shapeSaveShade')).toBeHidden();

  // Restore real put and verify persisted IndexedDB state matches exact expected groups & shape
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = window.__shapePutOrig;
    window.__shapePutMode = 'pass';
  });
  const stored = (await records(page, 'settings')).find(s => s.key === 'shapes-v1');
  expect(stored.sections[0].name).toBe('Группа A переим');
  expect(stored.sections[0].shapes.map(s => s.name)).toContain('Гонка-значок');
  expect(stored.sections[1].name).toBe('Группа B');
  expect(stored.sections.some(s => s.name === 'Группа C')).toBe(false);
});

for (const mode of ['float', 'panel']) {
  test(`R5.1-03: Photo Fill layout is aligned, equal-width, borderless and Russian in ${mode} mode`, async ({ page }) => {
    await page.addInitScript(m => localStorage.setItem('kartochnaya-ui-fill-mode-v1', m), mode);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openHome(page);
    await createDocument(page, 'R51 Photo Fill', 800, 1000);
    await addShape(page);

    await page.locator('#inspector .desktop-fill-row .fill-row').click();
    await page.locator('#fillPopover [data-fill-mode="image"]').click();

    const checkLayout = async (rootSel, hasImage) => {
      const m = await page.evaluate(({ sel, hasImg }) => {
        const root = document.querySelector(sel);
        const box = root.querySelector('.picker-box');
        const label = root.querySelector('.image-fit-label');
        const seg = root.querySelector('.image-fit-segmented');
        const btns = [...seg.querySelectorAll('button')].map(b => {
          const r = b.getBoundingClientRect();
          return { text: b.textContent.trim(), w: r.width, h: r.height, overflow: b.scrollWidth > b.clientWidth + 1, title: b.title };
        });
        const sr = seg.getBoundingClientRect(), lr = label.getBoundingClientRect();
        const help = root.querySelector('.cp-picker-help')?.textContent || '';
        const boxBorder = box ? parseFloat(getComputedStyle(box).borderTopWidth) : 0;
        const primary = root.querySelector('[data-fill-image]');
        const primaryRect = primary?.getBoundingClientRect() || null;
        const actions = [...root.querySelectorAll('.image-fit-actions .linebtn')].map(b => {
          const r = b.getBoundingClientRect();
          return { text: b.textContent.trim(), w: r.width, h: r.height, y: r.top, border: parseFloat(getComputedStyle(b).borderTopWidth) };
        });
        return {
          boxBorder, labelX: lr.left, segX: sr.left, segW: sr.width,
          btns, help, hasPrimary: !!primary,
          primaryW: primaryRect?.width || 0,
          actions,
          hasImg,
        };
      }, { sel: rootSel, hasImg: hasImage });

      if (rootSel === '#fillPopover') {
        expect(m.boxBorder).toBe(0);
        expect(m.help).not.toMatch(/\b(Fit|Fill|Crop)\b/);
      }
      expect(Math.abs(m.labelX - m.segX)).toBeLessThanOrEqual(2);
      const widths = m.btns.map(b => b.w), heights = m.btns.map(b => b.h);
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
      expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
      for (const b of m.btns) {
        expect(b.overflow, `Button "${b.text}" truncated`).toBe(false);
        expect(b.title).not.toMatch(/\b(Fit|Fill|Crop)\b/);
      }
      if (!hasImage) {
        expect(m.hasPrimary).toBe(true);
        expect(Math.abs(m.primaryW - m.segW)).toBeLessThanOrEqual(2);
        expect(m.actions).toHaveLength(0);
      } else {
        expect(m.hasPrimary).toBe(false);
        expect(m.actions).toHaveLength(2);
        expect(Math.abs(m.actions[0].w - m.actions[1].w)).toBeLessThanOrEqual(2);
        expect(Math.abs(m.actions[0].h - m.actions[1].h)).toBeLessThanOrEqual(1);
        expect(Math.abs(m.actions[0].y - m.actions[1].y)).toBeLessThanOrEqual(1);
        expect(m.actions[0].border).toBe(0);
        expect(m.actions[1].border).toBe(0);
      }
    };

    await checkLayout('#fillPopover', false);
    await attachTinyPng(page, page.locator('#fillPopover [data-fill-image]'));
    await checkLayout('#fillPopover', true);
    await checkLayout('#inspector', true);
  });
}

for (const mode of ['float', 'panel']) {
  test(`R5.1-04: Underline panel uses full-height R5 sliders, stroke-family switcher, and opacity slider in ${mode}`, async ({ page }) => {
    await page.addInitScript(m => localStorage.setItem('kartochnaya-ui-fill-mode-v1', m), mode);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openHome(page);
    await createDocument(page, 'R51 Underline', 800, 1000);
    await addTextLayer(page);
    await page.locator('#inspector [data-ins-command="typography"]').click();
    await page.locator('#desktopPropertySurface [data-text-decoration="underline"]').click();
    const panel = page.locator('#underlinePanel');
    await expect(panel).toBeVisible();

    const geo = await panel.evaluate(p => {
      const styleBtns = [...p.querySelectorAll('.underline-options .underline-style-btn')].map(b => {
        const r = b.getBoundingClientRect();
        return { w: r.width, h: r.height, border: parseFloat(getComputedStyle(b).borderTopWidth) };
      });
      const rows = ['thickness', 'offset', 'opacity'].map(k => {
        const s = p.querySelector(`[data-underline-range="${k}"]`);
        const f = p.querySelector(`[data-underline-number="${k}"]`).closest('.ds-num-field');
        const sr = s.getBoundingClientRect(), fr = f.getBoundingClientRect();
        return { k, sh: sr.height, fh: fr.height, sy: sr.top + sr.height / 2, fy: fr.top + fr.height / 2, frac: s.style.getPropertyValue('--slider-frac') };
      });
      const swatch = p.querySelector('[data-underline-color] > span:first-child');
      const colorBorder = parseFloat(getComputedStyle(p.querySelector('[data-underline-color]')).borderTopWidth);
      const toggleBorder = parseFloat(getComputedStyle(p.querySelector('[data-underline-toggle]')).borderTopWidth);
      return { styleBtns, rows, swatchRadius: getComputedStyle(swatch).borderRadius, colorBorder, toggleBorder };
    });

    expect(geo.styleBtns).toHaveLength(3);
    expect(Math.max(...geo.styleBtns.map(b => b.w)) - Math.min(...geo.styleBtns.map(b => b.w))).toBeLessThanOrEqual(2);
    expect(Math.max(...geo.styleBtns.map(b => b.h)) - Math.min(...geo.styleBtns.map(b => b.h))).toBeLessThanOrEqual(1);
    for (const b of geo.styleBtns) expect(b.border).toBe(0);
    for (const r of geo.rows) {
      expect(r.sh, `${r.k} slider height`).toBeGreaterThanOrEqual(30);
      expect(Math.abs(r.sh - r.fh), `${r.k} slider vs field height`).toBeLessThanOrEqual(1);
      expect(Math.abs(r.sy - r.fy), `${r.k} vertical center`).toBeLessThanOrEqual(1);
      expect(r.frac).not.toBe('');
    }
    expect(geo.swatchRadius).toBe('9999px');
    expect(geo.colorBorder).toBe(0);
    expect(geo.toggleBorder).toBe(0);

    // Drag opacity slider and verify live + commit + inherit reset
    const opNum = panel.locator('[data-underline-number="opacity"]');
    const opSlider = panel.locator('[data-underline-range="opacity"]');
    await opSlider.fill('45');
    await opSlider.dispatchEvent('input');
    await opSlider.dispatchEvent('change');
    await expect(opNum).toHaveValue('45');
    await expect(panel.locator('[data-underline-inherit="opacity"]')).toHaveAttribute('aria-pressed', 'false');
    await panel.locator('[data-underline-inherit="opacity"]').click();
    await expect(panel.locator('[data-underline-inherit="opacity"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(opNum).toHaveValue('');
  });
}

for (const mode of ['float', 'panel']) {
  test(`R5.1-05: Brush color picker opens beside inkPopover without closing brush or replacing inspector (${mode})`, async ({ page }) => {
    await page.addInitScript(m => localStorage.setItem('kartochnaya-ui-fill-mode-v1', m), mode);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openHome(page);
    await createDocument(page, 'R51 Brush', 800, 1000);
    await addShape(page);
    const historyBefore = await page.locator('#historyEntries .history-entry').count();
    const shapeFillBefore = await page.locator('#inspector .desktop-fill-row .fill-value').textContent();

    await page.locator('#dockBrush').click();
    const ink = page.locator('#inkPopover');
    const picker = page.locator('#fillPopover');
    await expect(ink).toBeVisible();

    // Open brush color picker
    await page.locator('#inkColorTrigger').click();
    await expect(picker).toBeVisible();
    await expect(ink).toBeVisible();
    await expect(picker).not.toHaveClass(/fill-in-panel/);
    await expect(page.locator('#rightPanel > #fillPopover')).toHaveCount(0);
    await expect(page.locator('#inspectorContent')).toBeVisible();
    // Preferred placement: right of #inkPopover without overlap on 1280x720
    const inkBox = await ink.boundingBox();
    const pickBox = await picker.boundingBox();
    expect(pickBox.x).toBeGreaterThanOrEqual(inkBox.x + inkBox.width - 1);
    expect(pickBox.x + pickBox.width).toBeLessThanOrEqual(1280);
    expect(pickBox.y + pickBox.height).toBeLessThanOrEqual(720);

    // Real pointer drag inside #cpSquare must keep #inkPopover and #fillPopover open
    const sqBox = await page.locator('#cpSquare').boundingBox();
    await page.mouse.move(sqBox.x + sqBox.width * 0.2, sqBox.y + sqBox.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(sqBox.x + sqBox.width * 0.85, sqBox.y + sqBox.height * 0.3, { steps: 8 });
    await page.mouse.up();
    await expect(ink).toBeVisible();
    await expect(picker).toBeVisible();

    // Change Hue & Alpha & HEX channel
    await page.locator('#cpHue').fill('140');
    await page.locator('#cpHue').dispatchEvent('input');
    await page.locator('#cpHue').dispatchEvent('change');
    await page.locator('#cpAlpha').fill('75');
    await page.locator('#cpAlpha').dispatchEvent('input');
    await page.locator('#cpAlpha').dispatchEvent('change');
    const hexInput = page.locator('#fillPopover [data-cp-part="0"]');
    await hexInput.fill('#12AB56');
    await hexInput.press('Enter');
    await expect(ink).toBeVisible();
    await expect(picker).toBeVisible();
    await expect(page.locator('#inkColorHex')).toHaveText('#12AB56');
    await expect(page.locator('#inkAlphaNum')).toHaveValue('75');

    // Click saved/project color swatch keeps both open
    const swatch = page.locator('#fillPopover [data-fill-palette]').first();
    if (await swatch.count()) {
      await swatch.click();
      await expect(ink).toBeVisible();
      await expect(picker).toBeVisible();
    }

    // Object fill and Undo history MUST remain untouched
    expect(await page.locator('#inspector .desktop-fill-row .fill-value').textContent()).toBe(shapeFillBefore);
    expect(await page.locator('#historyEntries .history-entry').count()).toBe(historyBefore);

    // Set final known color via HEX and test Escape closes ONLY child picker
    await hexInput.fill('#E04F26');
    await hexInput.press('Enter');
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(ink).toBeVisible();
    await expect(page.locator('#inkColorTrigger')).toBeFocused();
    await expect(page.locator('#inkColorHex')).toHaveText('#E04F26');

    // Re-open picker and verify closing #inkPopover also closes child picker
    await page.locator('#inkColorTrigger').click();
    await expect(picker).toBeVisible();
    await page.locator('#inkClose').click();
    await expect(ink).toBeHidden();
    await expect(picker).toBeHidden();

    // Re-open brush & color picker, switch tool -> no orphan
    await page.locator('#dockBrush').click();
    await page.locator('#inkColorTrigger').click();
    await expect(picker).toBeVisible();
    await page.locator('#dockSelect').click();
    await expect(ink).toBeHidden();
    await expect(picker).toBeHidden();

    // Verify brush still draws cleanly on canvas after closing picker
    await page.locator('#dockBrush').click();
    await page.locator('#inkClose').click();
    const p1 = await canvasPoint(page, 180, 220, 800, 1000);
    const p2 = await canvasPoint(page, 340, 260, 800, 1000);
    await page.mouse.move(p1.x, p1.y);
    await page.mouse.down();
    await page.mouse.move(p2.x, p2.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => page.locator('#historyEntries .history-entry').count()).toBeGreaterThan(historyBefore);
  });
}

test('R5.1-05: Brush color picker works in series document and closes on document switch without overflow at 1024x768', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openHome(page);
  await createDocument(page, 'R51 Series', 800, 1000);
  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesCreateBlank').click();

  await page.locator('#dockBrush').click();
  await page.locator('#inkColorTrigger').click();
  const ink = page.locator('#inkPopover');
  const picker = page.locator('#fillPopover');
  await expect(ink).toBeVisible();
  await expect(picker).toBeVisible();
  const pb = await picker.boundingBox();
  expect(pb.x).toBeGreaterThanOrEqual(0);
  expect(pb.x + pb.width).toBeLessThanOrEqual(1024);
  expect(pb.y + pb.height).toBeLessThanOrEqual(768);

  // Switch document via tab home -> no orphan picker
  await page.locator('#documentTabsHome').click();
  await expect(ink).toBeHidden();
  await expect(picker).toBeHidden();
});

test('R5.2: adjacent no-op group drag-and-drop preserves groups/shapes across IDB write & reload, and unchanged/canceled rename closes input', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R52 Catalog', 800, 1000);
  await page.locator('#dockShapes').click();
  const tray = page.locator('#shapeTray');
  await expect(tray).toBeVisible();

  const snapshotDom = () => tray.locator('.shape-section').evaluateAll(secs => secs.map(s => ({
    name: s.querySelector('.shape-category-name')?.textContent.trim() || '',
    count: Number(s.querySelector('.shape-cat-count')?.textContent.trim() || '0'),
    shapeIds: [...s.querySelectorAll('[data-tray-shape]')].map(b => b.dataset.trayShape),
  })));

  const initial = await snapshotDom();
  expect(initial.length).toBeGreaterThanOrEqual(3);
  expect(initial[0].shapeIds.length).toBeGreaterThan(0);
  expect(initial[1].shapeIds.length).toBeGreaterThan(0);

  // Collapse the first two sections so both sections fit comfortably inside the tray viewport.
  await tray.locator('[data-cat-toggle="0"]').click();
  await tray.locator('[data-cat-toggle="1"]').click();
  await expect(tray.locator('.shape-section').nth(0)).toHaveClass(/is-collapsed/);
  await expect(tray.locator('.shape-section').nth(1)).toHaveClass(/is-collapsed/);

  const dragSectionToEdge = async (fromIdx, targetIdx, edge) => {
    const srcHead = tray.locator(`.shape-section`).nth(fromIdx).locator('[data-cat-drag]');
    const dstSec = tray.locator(`.shape-section`).nth(targetIdx);
    const sb = await srcHead.boundingBox();
    const db = await dstSec.boundingBox();
    const targetY = edge === 'before' ? db.y + 4 : db.y + db.height - 4;
    await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
    await page.mouse.down();
    await page.mouse.move(db.x + db.width / 2, targetY, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);
  };

  // Scenario A: drag group 0 before group 1 (no-op)
  await dragSectionToEdge(0, 1, 'before');
  // Trigger a real catalog persistence write on group 2 (toggle collapse) so any silent array splice hits IndexedDB.
  await tray.locator('[data-cat-toggle="2"]').click();
  await page.waitForTimeout(150);

  const afterA = await snapshotDom();
  expect(afterA.length).toBe(initial.length);
  expect(afterA[0].name).toBe(initial[0].name);
  expect(afterA[0].count).toBe(initial[0].count);
  expect(afterA[1].name).toBe(initial[1].name);
  expect(afterA[1].count).toBe(initial[1].count);

  // Scenario B: drag group 1 after group 0 (no-op)
  await dragSectionToEdge(1, 0, 'after');
  // Persist again via toggling group 2 back open
  await tray.locator('[data-cat-toggle="2"]').click();
  await page.waitForTimeout(150);

  const afterB = await snapshotDom();
  expect(afterB.length).toBe(initial.length);
  expect(afterB[0].name).toBe(initial[0].name);
  expect(afterB[0].count).toBe(initial[0].count);
  expect(afterB[1].name).toBe(initial[1].name);
  expect(afterB[1].count).toBe(initial[1].count);

  // Check IndexedDB persisted state matches initial group count, order, and shapes
  const stored = (await records(page, 'settings')).find(s => s.key === 'shapes-v1');
  expect(stored.sections.length).toBe(initial.length);
  expect(stored.sections.map(s => s.name)).toEqual(initial.map(s => s.name));
  expect(stored.sections[0].shapes.map(s => s.id)).toEqual(initial[0].shapeIds);
  expect(stored.sections[1].shapes.map(s => s.id)).toEqual(initial[1].shapeIds);

  // Verify full reload preserves groups, order, and shapes
  await page.reload();
  await expect(page.locator('#homeScreen')).toBeVisible();
  await createDocument(page, 'R52 Reload', 800, 1000);
  await page.locator('#dockShapes').click();
  await expect(tray).toBeVisible();
  await tray.locator('[data-cat-toggle="0"]').click();
  await tray.locator('[data-cat-toggle="1"]').click();
  const afterReload = await snapshotDom();
  expect(afterReload.length).toBe(initial.length);
  expect(afterReload.map(s => s.name)).toEqual(initial.map(s => s.name));
  expect(afterReload[0].shapeIds).toEqual(initial[0].shapeIds);
  expect(afterReload[1].shapeIds).toEqual(initial[1].shapeIds);

  // Rename cleanup: Escape, Enter unchanged, and blur unchanged must all close input and restore label
  const firstName = initial[0].name;
  await tray.locator('[data-cat-rename="0"]').click();
  const renEsc = tray.locator('.shape-cat-rename-input');
  await expect(renEsc).toBeVisible();
  await renEsc.press('Escape');
  await expect(tray.locator('.shape-cat-rename-input')).toHaveCount(0);
  await expect(tray.locator('.shape-category-name').first()).toHaveText(firstName);

  await tray.locator('[data-cat-rename="0"]').click();
  const renEnter = tray.locator('.shape-cat-rename-input');
  await expect(renEnter).toBeVisible();
  await renEnter.press('Enter');
  await expect(tray.locator('.shape-cat-rename-input')).toHaveCount(0);
  await expect(tray.locator('.shape-category-name').first()).toHaveText(firstName);

  await tray.locator('[data-cat-rename="0"]').click();
  const renBlur = tray.locator('.shape-cat-rename-input');
  await expect(renBlur).toBeVisible();
  await tray.locator('#shapeSearch').click();
  await expect(tray.locator('.shape-cat-rename-input')).toHaveCount(0);
  await expect(tray.locator('.shape-category-name').first()).toHaveText(firstName);
});
