const { devices } = require('@playwright/test');
const { test, expect, openHome, createDocument, importPayload, records, openLibraryDocument, exportedDocument } = require('./helpers');

test.use({ hasTouch: true, isMobile: true, userAgent: devices['Pixel 7'].userAgent });

for (const [width, height] of [[320, 640], [360, 800], [390, 844], [393, 873], [412, 915], [430, 932]]) {
  test.describe(`${width} × ${height}`, () => {
    test.use({ viewport: { width, height } });

    test('all primary tools fit, and the magic wand keeps its controls in view', async ({ page }) => {
      await openHome(page);
      await createDocument(page);
      const positions = await page.locator('#mobilePrimary button').evaluateAll(buttons => {
        const dock = document.querySelector('#mobileToolbars').getBoundingClientRect();
        const stage = document.querySelector('#stageScroller').getBoundingClientRect();
        return {
          dock: dock.height, top: stage.top, overflow: document.documentElement.scrollWidth - innerWidth,
          targets: buttons.map(button => {
            const rect = button.getBoundingClientRect();
            const topmost = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            const text = document.createRange();
            text.selectNodeContents(button.lastElementChild);
            const label = text.getBoundingClientRect();
            return rect.width >= 32 && rect.height >= 44 && button.contains(topmost) &&
              label.left >= rect.left - .5 && label.right <= rect.right + .5;
          }),
        };
      });
      expect(positions).toEqual({ dock: 50, top: 80, overflow: 0, targets: Array(9).fill(true) });

      await page.locator('#mobilePrimary [data-mobile=marquee]').tap();
      await page.locator('#selectKindBtn').tap();
      await expect(page.locator('#selectionMenu [data-select-kind]')).toHaveCount(5);
      await page.keyboard.press('Escape');
      await expect(page.locator('#selectionMenu')).toBeHidden();
      await expect(page.locator('#selectKindBtn')).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('#selectKindBtn')).toBeFocused();
      await page.locator('#selectKindBtn').tap();
      await page.locator('#selectionMenu [data-select-kind=magic]').tap();
      for (const selector of ['#selectKindBtn', '#fxFromSelection', '#maskFromSelection', '#clearPixelSelection',
        '#closeSelectionTool', '#magicToleranceSlider', '#magicToleranceNumber']) {
        await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
      }
      const tolerance = page.locator('#magicToleranceNumber');
      await tolerance.fill('47');
      await expect(page.locator('#magicToleranceSlider')).toHaveValue('47');
      await page.locator('#closeSelectionTool').tap();
      await expect(page.locator('#selectionToolbar')).toBeHidden();
    });
  });
}

test.describe('mobile shape catalog', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test('shape preview and removal are distinct touch targets', async ({ page }) => {
    await openHome(page);
    await createDocument(page);
    const tool = page.locator('#mobilePrimary [data-mobile=shapes]');
    const tray = page.locator('#shapeTray');
    const preview = tray.locator('[data-tray-shape=basic0]');
    const remove = tray.locator('[data-shape-remove=basic0]');

    await tool.tap();
    await expect(remove).toHaveCSS('opacity', '1');
    let confirmation;
    page.once('dialog', async dialog => {
      confirmation = dialog.message();
      await dialog.dismiss();
    });
    await remove.tap();
    expect(confirmation).toMatch(/Удалить фигуру/);
    await expect(preview).toBeVisible();

    await preview.tap();
    await expect(tray).toBeHidden();
    expect((await exportedDocument(page)).elements).toHaveLength(1);
  });
});

test.describe('mobile sheets', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('deep and compact layer rows keep action columns fixed', async ({ page }) => {
    await openHome(page);
    const groups = Array.from({ length: 4 }, (_, i) => ({
      id: 'group-' + i, parentId: i ? 'group-' + (i - 1) : null,
      name: 'Уровень ' + i, visible: true, locked: false, collapsed: false,
    }));
    const elements = Array.from({ length: 105 }, (_, i) => ({
      id: 'layer-' + i, name: 'Слой ' + i, type: 'rect', x: i % 30, y: i % 20, w: 30, h: 30,
      opacity: 100, visible: true, locked: false, fillType: 'solid', fill: '#aa88ee', groupId: 'group-' + (i % 4),
    }));
    const title = 'Мобильные вложенные слои';
    await importPayload(page, {
      format: 'kartochnaya-project-v1',
      project: { id: 'mobile-layer-project', name: title, resources: [], resourceFolders: [] },
      documents: [{ id: 'mobile-layer-doc', projectId: 'mobile-layer-project', title,
        type: 'template', width: 320, height: 240, background: '#ffffff', elements, groups }],
      fonts: [],
    });
    let imported;
    await expect.poll(async () => {
      imported = (await records(page, 'docs')).find(doc => doc.title === title);
      return imported?.elements.length;
    }).toBe(105);
    await openLibraryDocument(page, imported.id);
    await page.locator('#mobilePrimary [data-mobile=layers]').tap();

    const sheet = page.locator('#mobileLayersSheet');
    const rows = page.locator('#mobileLayerList .mobile-layer');
    await expect(rows).toHaveCount(109);
    expect((await sheet.boundingBox()).height).toBe(301);
    await page.locator('#mobileLayersExpand').tap();
    expect((await sheet.boundingBox()).height).toBeGreaterThan(500);

    for (const mode of ['ordinary', 'compact']) {
      if (mode === 'compact') await page.locator('#mobileLayersDensity').tap();
      const sizes = await rows.evaluateAll(items => items.map(row => ({
        height: row.getBoundingClientRect().height,
        depth: Number(row.style.getPropertyValue('--depth')),
        columns: [...row.querySelectorAll('.layer-actions button')].map(button => button.getBoundingClientRect().left),
      })));
      expect(sizes.every(size => size.height === 38 && size.columns.length === 3)).toBe(true);
      expect(Math.max(...sizes.map(size => size.depth))).toBe(4);
      expect(new Set(sizes.map(size => size.columns.join(','))).size).toBe(1);
    }
    await page.locator('#mobileLayersSelect').tap();
    await expect(page.locator('#mobileLayerList [data-mobile-select]')).toHaveCount(109);
  });

  test('resource tile opens its menu and a single canvas protects the delete action', async ({ page }) => {
    await openHome(page);
    const archive = require('./fixtures/project-with-folders.json');
    await importPayload(page, archive);
    let imported;
    await expect.poll(async () => {
      imported = (await records(page, 'docs')).find(doc => doc.title === archive.documents[0].title);
      return imported?.id;
    }).toBeTruthy();
    await openLibraryDocument(page, imported.id);

    await page.locator('#mobilePrimary [data-mobile=assets]').tap();
    await page.locator('#assetsPopoverGrid [data-folder-open]').tap();
    await page.locator('#assetsPopoverGrid .assets-choice .asset-pop-more').tap();
    const actions = page.locator('#assetsContextMenu');
    await expect(actions).toBeVisible();
    await expect(actions.getByRole('menuitem', { name: 'Переименовать' })).toBeVisible();
    const folders = actions.locator('.assets-move-disclosure');
    await folders.locator('summary').tap();
    await expect(folders).toHaveAttribute('open', '');
    await expect.poll(async () => {
      const menu = await actions.boundingBox();
      const dock = await page.locator('#mobileToolbars').boundingBox();
      return menu.y + menu.height <= dock.y - 7;
    }).toBe(true);
    await page.keyboard.press('Escape');
    await expect(folders).not.toHaveAttribute('open', '');
    await expect(folders.locator('summary')).toBeFocused();
    await expect(actions).toBeVisible();
    await folders.locator('summary').tap();
    await page.evaluate(() => history.back());
    await expect(folders).not.toHaveAttribute('open', '');
    await expect(actions).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(actions).toBeHidden();
    await expect(page.locator('#assetsPopover')).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(page.locator('#assetsPopover')).toBeHidden();

    await page.locator('#mobileSeriesToggle').tap();
    await page.locator('#mobileSeriesSingle [data-slide-actions]').tap();
    const canvasActions = page.locator('#artboardContextMenu');
    await expect(canvasActions).toBeVisible();
    await expect(canvasActions.locator('[data-artboard-action=delete]')).toBeDisabled();
    await canvasActions.locator('[data-artboard-action=duplicate]').tap();
    await expect(page.locator('#mobileSeriesList .series-sidebar-row')).toHaveCount(2);
    await expect(page.locator('#mobileSeriesSingle')).toBeHidden();
  });

  test('closing the brush palette returns to brush settings', async ({ page }) => {
    await openHome(page);
    await createDocument(page);
    await page.locator('#mobilePrimary [data-mobile=brush]').tap();
    await page.locator('#mobileContext [data-mobile=brushSettings]').tap();
    await page.locator('#inkColorTrigger').tap();
    await expect(page.locator('#inkPopover')).toBeVisible();
    await expect(page.locator('#fillPopover')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#fillPopover')).toBeHidden();
    await expect(page.locator('#inkPopover')).toBeVisible();
    await expect(page.locator('#inkColorTrigger')).toBeFocused();
  });
});
