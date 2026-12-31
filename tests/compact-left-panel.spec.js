const { test, expect, openHome, createDocument, addShape, exportedDocument, importPayload,
  openLibraryDocument, records } = require('./helpers');

async function addBlankCanvas(page, width, height, color = '#ffffff') {
  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesNewWidth').fill(String(width));
  await page.locator('#seriesNewHeight').fill(String(height));
  await page.locator('#seriesNewColor').fill(color);
  await page.locator('#seriesCreateBlank').click();
}

test('left panel removes redundant header and shortcuts while preserving Home routes', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Чистая левая панель', 400, 400);

  const leftPanel = page.locator('.left-panel');
  await expect(leftPanel).toBeVisible();
  await expect(leftPanel.locator('.layer-panel-head')).toHaveCount(0);
  await expect(leftPanel).not.toContainText('Слои активного');
  await expect(leftPanel).not.toContainText('СТРУКТУРА');
  await expect(leftPanel).not.toContainText('Мои шрифты');
  await expect(leftPanel).not.toContainText('Резервные копии');

  await expect(page.locator('#seriesSidebar')).toBeVisible();
  await expect(page.locator('#seriesSidebarCount')).toHaveText('1');
  await expect(page.locator('#seriesSidebarList')).toBeHidden();
  await expect(page.locator('#layers')).toBeVisible();

  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav="fonts"]').click();
  await expect(page.locator('#fontDialog')).toBeVisible();
  await page.locator('[data-home-nav="data"]').click();
  await expect(page.locator('#homeDataPane')).toBeVisible();
});

test('desktop canvas grid shows 3 equal columns, aspect-preserved thumbnails, single-line sizes, and 10+ badges', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openHome(page);
  await createDocument(page, 'Сетка холстов', 1920, 1080);

  await addBlankCanvas(page, 1080, 1920, '#224466');
  await addBlankCanvas(page, 2000, 2000, '#446622');

  const list = page.locator('#seriesSidebarList');
  await expect(list).toBeVisible();
  await expect(list.locator('.series-sidebar-row')).toHaveCount(3);
  await expect.poll(() => list.locator('.series-mini canvas').count()).toBe(3);

  const metrics = await page.evaluate(() => {
    const leftPanel = document.querySelector('.left-panel');
    const sidebar = document.querySelector('#seriesSidebar');
    const layers = document.querySelector('#layers');
    const grid = document.querySelector('#seriesSidebarList');
    const rows = [...grid.querySelectorAll('.series-sidebar-row')];
    const rects = rows.map(row => row.getBoundingClientRect());
    const sizes = rows.map(row => {
      const el = row.querySelector('.series-slide-size');
      const r = el.getBoundingClientRect();
      return {
        text: el.textContent,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        height: r.height,
      };
    });
    const thumbs = rows.map(row => {
      const mini = row.querySelector('.series-mini').getBoundingClientRect();
      const canvas = row.querySelector('canvas').getBoundingClientRect();
      return { mini, canvas };
    });
    const nums = rows.map(row => row.querySelector('.series-slide-num').textContent);
    const boardLabels = [...document.querySelectorAll('.series-active-label, .series-board-label')].map(el => el.textContent);
    return {
      panelRight: leftPanel.getBoundingClientRect().right,
      sidebarOverflow: sidebar.scrollWidth - sidebar.clientWidth,
      layersOverflow: layers.scrollWidth - layers.clientWidth,
      gridOverflow: grid.scrollWidth - grid.clientWidth,
      rects,
      sizes,
      thumbs,
      nums,
      boardLabels,
    };
  });

  expect(metrics.sidebarOverflow).toBeLessThanOrEqual(0);
  expect(metrics.layersOverflow).toBeLessThanOrEqual(0);
  expect(metrics.gridOverflow).toBeLessThanOrEqual(0);
  expect(metrics.rects[2].right).toBeLessThanOrEqual(metrics.panelRight);
  expect(metrics.nums).toEqual(['1', '2', '3']);
  expect(metrics.rects[0].y).toBeCloseTo(metrics.rects[1].y, 1);
  expect(metrics.rects[1].y).toBeCloseTo(metrics.rects[2].y, 1);
  expect(Math.abs(metrics.rects[0].width - metrics.rects[1].width)).toBeLessThanOrEqual(1);
  expect(Math.abs(metrics.rects[1].width - metrics.rects[2].width)).toBeLessThanOrEqual(1);

  expect(metrics.sizes.map(s => s.text)).toEqual(['1920×1080', '1080×1920', '2000×2000']);
  for (const s of metrics.sizes) {
    expect(s.scrollWidth).toBeLessThanOrEqual(s.clientWidth);
    expect(s.height).toBeLessThanOrEqual(18);
  }

  const expectedRatios = [1920 / 1080, 1080 / 1920, 1];
  metrics.thumbs.forEach(({ mini, canvas }, idx) => {
    const ratio = canvas.width / canvas.height;
    expect(Math.abs(ratio - expectedRatios[idx])).toBeLessThan(0.06);
    expect(canvas.left).toBeGreaterThanOrEqual(mini.left - 1);
    expect(canvas.right).toBeLessThanOrEqual(mini.right + 1);
    expect(canvas.top).toBeGreaterThanOrEqual(mini.top - 1);
    expect(canvas.bottom).toBeLessThanOrEqual(mini.bottom + 1);
  });

  for (const label of metrics.boardLabels) {
    expect(label).not.toContain('×');
  }

  for (let i = 4; i <= 12; i++) {
    await addBlankCanvas(page, 1080, 1350, '#333344');
  }
  await expect(page.locator('#seriesSidebarCount')).toHaveText('12');
  await expect(list.locator('.series-sidebar-row')).toHaveCount(12);
  await expect(list.locator('.series-slide-num')).toHaveText(
    Array.from({ length: 12 }, (_, i) => String(i + 1)),
  );
  await expect(list.locator('.series-sidebar-row').nth(11)).toHaveClass(/active/);

  const row4Top = await list.locator('.series-sidebar-row').nth(3).evaluate(el => el.getBoundingClientRect().top);
  expect(row4Top).toBeGreaterThan(metrics.rects[0].bottom - 1);

  const scrollAndLayers = await page.evaluate(() => {
    const grid = document.querySelector('#seriesSidebarList');
    const layers = document.querySelector('#layers');
    const newLayerBtn = document.querySelector('#newPaintLayerBtn');
    return {
      gridScrollable: grid.scrollHeight > grid.clientHeight,
      gridOverflowX: grid.scrollWidth - grid.clientWidth,
      layersHeight: layers.getBoundingClientRect().height,
      newLayerTop: newLayerBtn.getBoundingClientRect().top,
      viewportHeight: window.innerHeight,
    };
  });
  expect(scrollAndLayers.gridScrollable).toBe(true);
  expect(scrollAndLayers.gridOverflowX).toBeLessThanOrEqual(0);
  expect(scrollAndLayers.layersHeight).toBeGreaterThan(120);
  expect(scrollAndLayers.newLayerTop).toBeLessThan(scrollAndLayers.viewportHeight);

  for (const height of [440, 380]) {
    await page.setViewportSize({ width: 1280, height });
    const shortMetrics = await page.evaluate(() => {
      const layers = document.querySelector('#layers').getBoundingClientRect();
      const btn = document.querySelector('#newPaintLayerBtn').getBoundingClientRect();
      return { layersHeight: layers.height, btnBottom: btn.bottom, vh: window.innerHeight };
    });
    expect(shortMetrics.layersHeight).toBeGreaterThan(60);
    expect(shortMetrics.btnBottom).toBeLessThan(shortMetrics.vh);
  }
});

test('thumbnails update on content edit and do not re-render when selecting layers', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Обновление эскизов', 320, 240);
  await addShape(page);
  await addShape(page);
  await addBlankCanvas(page, 320, 240, '#ffffff');
  await page.locator('#seriesSidebarList [data-side-slide="0"]').click();

  await expect.poll(() => page.locator('#seriesSidebarList .series-mini canvas').count()).toBe(2);

  await page.evaluate(() => {
    const canvases = [...document.querySelectorAll('#seriesSidebarList .series-mini canvas')];
    window.__thumbRefs = canvases;
  });

  const layerItems = page.locator('#layers [data-layer]');
  await expect(layerItems).toHaveCount(2);
  await layerItems.nth(0).locator('.layer-name').click();
  await layerItems.nth(1).locator('.layer-name').click();
  await layerItems.nth(0).locator('.layer-name').click();

  const sameAfterLayerSelection = await page.evaluate(() => {
    const current = [...document.querySelectorAll('#seriesSidebarList .series-mini canvas')];
    return current.length === 2 && current[0] === window.__thumbRefs[0] && current[1] === window.__thumbRefs[1];
  });
  expect(sameAfterLayerSelection).toBe(true);

  const sampleThumb0 = () => page.locator('#seriesSidebarList [data-side-slide="0"] canvas').evaluate(canvas => {
    const ctx = canvas.getContext('2d');
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
    return sum;
  });
  const beforeSum = await sampleThumb0();

  const xInput = page.locator('#inspector [data-key=x]');
  await xInput.fill('160');
  await xInput.press('Tab');

  await expect.poll(async () => {
    const count = await page.locator('#seriesSidebarList [data-side-slide="0"] canvas').count();
    return count === 1 ? await sampleThumb0() : beforeSum;
  }).not.toBe(beforeSum);

  const secondUnchanged = await page.evaluate(() => {
    const current1 = document.querySelector('#seriesSidebarList [data-side-slide="1"] canvas');
    return current1 === window.__thumbRefs[1];
  });
  expect(secondUnchanged).toBe(true);
});

test('canvas management, save/reopen, and W5 template series work in the new grid', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Шаблон W7', 320, 240);
  await addShape(page);
  await addBlankCanvas(page, 400, 300, '#123456');

  const list = page.locator('#seriesSidebarList');
  await list.locator('[data-side-slide="0"]').click();
  await expect(list.locator('.series-sidebar-row').nth(0)).toHaveClass(/active/);
  await list.locator('[data-slide-actions="0"]').click();
  await page.locator('#artboardContextMenu [data-artboard-action="duplicate"]').click();
  await expect(list.locator('.series-sidebar-row')).toHaveCount(3);
  await list.locator('[data-slide-actions="2"]').click();
  await page.locator('#artboardContextMenu [data-artboard-action="earlier"]').click();
  await expect(list.locator('.series-slide-size')).toHaveText(['320×240', '400×300', '320×240']);

  page.once('dialog', dialog => dialog.accept());
  await list.locator('[data-slide-actions="2"]').click();
  await page.locator('#artboardContextMenu [data-artboard-action="delete"]').click();
  await expect(list.locator('.series-sidebar-row')).toHaveCount(2);

  const doc = await exportedDocument(page);
  await page.locator('#documentTabsHome').click();
  await openLibraryDocument(page, doc.id);
  await expect(list.locator('.series-sidebar-row')).toHaveCount(2);
  await expect(list.locator('.series-slide-num')).toHaveText(['1', '2']);

  await page.locator('#inspector [data-action=makeCard]').click();
  await expect(page.locator('#documentTabsScroll .document-tab.active')).toHaveAttribute('data-doc-type', 'card');
  await expect(list.locator('.series-sidebar-row')).toHaveCount(2);
  await expect(list.locator('.series-slide-size')).toHaveText(['320×240', '400×300']);
});

test.describe('mobile series sheet regression check', () => {
  test.use({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });

  test('mobile preserves vertical series list without horizontal overflow', async ({ page }) => {
    await openHome(page);
    await createDocument(page, 'Мобильная серия', 320, 240);
    await expect(page.locator('.left-panel')).toBeHidden();

    await page.locator('#mobileSeriesToggle').tap();
    await expect(page.locator('#mobileSeriesSheet')).toBeVisible();
    await page.locator('#mobileSeriesAdd').tap();
    await page.locator('#seriesNewWidth').fill('480');
    await page.locator('#seriesNewHeight').fill('640');
    await page.locator('#seriesCreateBlank').tap();

    await page.locator('#mobileSeriesToggle').tap();
    const mobileList = page.locator('#mobileSeriesList');
    await expect(mobileList.locator('.series-sidebar-row')).toHaveCount(2);
    await expect(mobileList.locator('.series-sidebar-info strong')).toHaveText(['Холст 1', 'Холст 2']);
    await expect(mobileList.locator('.series-sidebar-info small')).toHaveText(['320 × 240', '480 × 640']);
    await mobileList.locator('[data-side-slide="0"]').tap();
    await expect(page.locator('#sizeLabel')).toHaveText('320 × 240 px');

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
