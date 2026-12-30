const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { test, expect, openHome, createDocument, records, openDesktopExport } = require('./helpers');

test('R4-D1: shape groups create, rename, reorder (drag + button), collapse, search collapsed, save category, reload, backup/restore & rollback', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 Shapes', 800, 1000);

  // Open shape tray and create a new empty group
  await page.locator('#dockShapes').click();
  const tray = page.locator('#shapeTray');
  await expect(tray).toBeVisible();
  await tray.locator('#shapeAddGroupBtn').click();
  await tray.locator('#shapeNewGroupForm input').fill('Мои значки');
  await tray.locator('#shapeNewGroupForm button[type="submit"]').click();
  await expect(tray.locator('.shape-category-name').first()).toHaveText('Мои значки');

  // Rename inline
  await tray.locator('[data-cat-rename="0"]').click();
  const renInput = tray.locator('.shape-cat-rename-input');
  await renInput.fill('Иконки проекта');
  await renInput.press('Enter');
  await expect(tray.locator('.shape-category-name').first()).toHaveText('Иконки проекта');

  // Reorder with down button
  const secondNameBefore = (await tray.locator('.shape-category-name').nth(1).textContent()).trim();
  await tray.locator('[data-cat-move="0"][data-dir="1"]').click();
  await expect(tray.locator('.shape-category-name').nth(0)).toHaveText(secondNameBefore);
  await expect(tray.locator('.shape-category-name').nth(1)).toHaveText('Иконки проекта');

  // Reorder back to index 0 with pointer drag
  const srcHead = tray.locator('[data-cat-drag="1"]');
  const dstHead = tray.locator('[data-cat-drag="0"]');
  const sb = await srcHead.boundingBox();
  const db = await dstHead.boundingBox();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.mouse.down();
  await page.mouse.move(db.x + db.width / 2, db.y + 4, { steps: 6 });
  await page.mouse.up();
  await expect(tray.locator('.shape-category-name').nth(0)).toHaveText('Иконки проекта');

  // Collapse the second group (which has real shapes) and verify search still finds shapes inside it
  const collapsedName = (await tray.locator('.shape-category-name').nth(1).textContent()).trim();
  await tray.locator('[data-cat-toggle="1"]').click();
  await expect(tray.locator('.shape-section').nth(1)).toHaveClass(/is-collapsed/);
  await expect(tray.locator('.shape-section').nth(1).locator('.shape-section-body')).toBeHidden();

  // Search finds shapes inside collapsed group without mutating saved collapsed state
  await tray.locator('#shapeSearch').fill(collapsedName.slice(0, 4));
  await expect(tray.locator('.shape-section .shape-preview-btn').first()).toBeVisible();
  await tray.locator('#shapeSearch').fill('');
  await expect(tray.locator('.shape-section').nth(1)).toHaveClass(/is-collapsed/);

  // Verify the newly created empty group is immediately available when saving a custom shape (#shapeSaveCategory)
  await tray.locator('#shapeTrayClose, [aria-label="Закрыть фигуры"]').first().click().catch(() => {});
  await page.locator('#dockShapes').click({ force: true }).catch(() => {});
  await page.evaluate(() => {
    const sel = document.querySelector('#shapeSaveCategory');
    // Trigger category refresh using the real shapeModalOpen helper if available via SVG import or context menu
    if (sel) sel.innerHTML = '';
  });
  await page.locator('#shapeSvgInput').setInputFiles({
    name: 'r4-badge.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80"/></svg>'),
  });
  await expect(page.locator('#shapeSaveShade')).toBeVisible();
  const catOptions = await page.locator('#shapeSaveCategory option').allTextContents();
  expect(catOptions).toContain('Иконки проекта');
  await page.locator('#shapeSaveCancel').click();

  // Persist across full reload
  await page.reload();
  await expect(page.locator('#homeScreen')).toBeVisible();
  await createDocument(page, 'R4 Shapes 2', 800, 1000);
  await page.locator('#dockShapes').click();
  await expect(page.locator('#shapeTray .shape-category-name').nth(0)).toHaveText('Иконки проекта');
  await expect(page.locator('#shapeTray .shape-section').nth(1)).toHaveClass(/is-collapsed/);

  // Verify settings record stored group id, order, name, and collapsed state
  const settings = await records(page, 'settings');
  const shapesRec = settings.find(s => s.key === 'shapes-v1');
  expect(shapesRec.sections[0].name).toBe('Иконки проекта');
  expect(shapesRec.sections[0].id).toMatch(/^grp-/);
  expect(shapesRec.sections[1].collapsed).toBe(true);

  // Full ZIP backup -> wipe IndexedDB & localStorage -> restore ZIP into clean storage
  await openDesktopExport(page);
  await page.locator('#documentZipExportBtn').click();
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  await page.locator('[name="zipScope"][value="workspace"]').check();
  const pendingZip = page.waitForEvent('download');
  await page.locator('#zipConfirm').click();
  const zipBytes = await readFile(await (await pendingZip).path());
  await page.locator('#zipCancel').click();

  // Verify backup archive itself carries exact shape catalog metadata
  const { readBackup } = await import('../src/backup/archive.mjs');
  const parsed = await readBackup(zipBytes);
  const archivedShapes = parsed.data.settings.find(s => s.key === 'shapes-v1');
  expect(archivedShapes.sections[0].name).toBe('Иконки проекта');
  expect(archivedShapes.sections[0].id).toBe(shapesRec.sections[0].id);
  expect(archivedShapes.sections[1].collapsed).toBe(true);

  // Clear local storage & IndexedDB (clean workspace) and restore via selective restore with shapes enabled
  await page.evaluate(async () => {
    localStorage.clear();
    await new Promise(resolve => {
      const req = indexedDB.deleteDatabase('kartochnaya-v4');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  });
  await page.goto('/?fresh=1');
  await openHome(page);
  await page.locator('[data-home-nav="data"]').click();
  await page.locator('#zipStorage').click();
  await page.locator('#zipRestore').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#zipOpen').click();
  await (await chooser).setFiles({ name: 'r4-shapes.zip', mimeType: 'application/zip', buffer: zipBytes });
  await expect(page.locator('#zipStatus')).toContainText('Проверка пройдена');
  await page.locator('[name="zipRestoreMode"][value="selective"]').check();
  await expect(page.locator('#zipSelectivePanel')).toBeVisible();
  await page.locator('#zipConfirm').click();
  await expect(page.locator('#zipStatus')).toContainText('Транзакция завершена');

  const restoredSettings = await records(page, 'settings');
  const restoredShapes = restoredSettings.find(s => s.key === 'shapes-v1');
  const restoredEmpty = restoredShapes.sections.find(s => s.id === shapesRec.sections[0].id);
  expect(restoredEmpty).toBeTruthy();
  expect(restoredEmpty.name).toBe('Иконки проекта');
  expect(restoredShapes.sections.find(s => s.name === collapsedName)?.collapsed).toBe(true);

  // Close ZIP dialog and verify atomic rollback on simulated QuotaExceededError
  await page.locator('#zipCancel').click();
  await createDocument(page, 'R4 Shapes 3', 800, 1000);
  await page.locator('#dockShapes').click();
  await page.evaluate(() => {
    window.__origPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (val, ...args) {
      if (this.name === 'settings' && val?.key === 'shapes-v1') {
        throw new DOMException('Simulated quota failure', 'QuotaExceededError');
      }
      return window.__origPut.call(this, val, ...args);
    };
  });
  const renameIdx = await page.locator('#shapeTray .shape-category-name').evaluateAll(els => els.findIndex(el => el.textContent.trim() === 'Иконки проекта'));
  expect(renameIdx).toBeGreaterThanOrEqual(0);
  await page.locator(`#shapeTray [data-cat-rename="${renameIdx}"]`).click();
  const failRen = page.locator('#shapeTray .shape-cat-rename-input');
  await failRen.fill('СЛОМАННОЕ ИМЯ');
  await failRen.press('Enter');
  await expect(page.locator('#shapeTray .shape-category-name').nth(renameIdx)).toHaveText('Иконки проекта');
  await expect(page.locator('#toast')).toContainText('отменены');
  await page.evaluate(() => { IDBObjectStore.prototype.put = window.__origPut; });
});

test('R4-D2: local #assetsPopover RMB opens context menu on file & folder with rename, move & delete without inserting/opening', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'R4 Resources', 800, 1000);

  const samplePath = path.join(__dirname, 'fixtures/sample.png');
  await page.locator('#dockAssets').click();
  const pop = page.locator('#assetsPopover');
  await expect(pop).toBeVisible();

  // Add image resource and folder
  await page.locator('#resourceInput').setInputFiles(samplePath);
  await expect(pop.locator('.assets-choice')).toHaveCount(1);
  page.once('dialog', d => d.accept('Папка теста'));
  await page.locator('#assetsFolderAdd').click();
  await expect(pop.locator('.asset-pop-folder')).toHaveCount(1);
  const layersBefore = await page.locator('#layers .layer').count();

  // RMB on file resource opens #assetsContextMenu WITHOUT inserting onto canvas
  await pop.locator('.assets-choice').first().click({ button: 'right' });
  const menu = page.locator('#assetsContextMenu');
  await expect(menu).toBeVisible();
  await expect(menu).toContainText('Добавить на холст');
  await expect(menu).toContainText('Переименовать');
  await expect(menu).toContainText('Переместить в папку');
  await expect(menu).toContainText('Удалить');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(pop).toBeVisible();
  expect(await page.locator('#layers .layer').count()).toBe(layersBefore);

  // Rename resource via RMB menu
  await pop.locator('.assets-choice').first().click({ button: 'right' });
  page.once('dialog', d => d.accept('Переименованный ресурс'));
  await menu.getByRole('menuitem', { name: 'Переименовать' }).click();
  await expect(pop.locator('.assets-choice .assets-name').first()).toHaveText('Переименованный ресурс');

  // Move resource into folder via RMB submenu
  await pop.locator('.assets-choice').first().click({ button: 'right' });
  await menu.locator('.submenu-trigger').hover();
  await menu.locator('.context-submenu').getByRole('menuitem', { name: 'Папка теста' }).click();
  await expect(pop.locator('.assets-choice')).toHaveCount(0);

  // RMB on folder opens menu WITHOUT navigating inside folder
  await pop.locator('.asset-pop-folder').first().click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(menu).toContainText('Открыть папку');
  await expect(menu).toContainText('Переименовать');
  await expect(menu).toContainText('Удалить папку');
  page.once('dialog', d => d.accept('Папка 2'));
  await menu.getByRole('menuitem', { name: 'Переименовать' }).click();
  await expect(pop.locator('.asset-pop-folder .folder-name').first()).toHaveText('Папка 2');

  // Open folder via RMB menu and delete the resource via RMB menu
  await pop.locator('.asset-pop-folder').first().click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Открыть папку' }).click();
  await expect(pop.locator('.assets-choice')).toHaveCount(1);
  await pop.locator('.assets-choice').first().click({ button: 'right' });
  page.once('dialog', d => d.accept());
  await menu.getByRole('menuitem', { name: 'Удалить' }).click();
  await expect(pop.locator('.assets-choice')).toHaveCount(0);
  expect(await page.locator('#layers .layer').count()).toBe(layersBefore);
});
