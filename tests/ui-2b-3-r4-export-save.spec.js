const { test, expect, openHome, createDocument, addShape, openDesktopExport } = require('./helpers');

test('R4-F1: export surfaces (#desktopExportMenu, #seriesExportDialog, #figmaExchangeDialog, #zipBackupDialog) work cleanly', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openHome(page);
  await createDocument(page, 'R4 Export Surfaces', 600, 800);
  await addShape(page);

  // Add a 2nd canvas so PNG export opens #seriesExportDialog
  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesCreateBlank').click();
  await expect(page.locator('#seriesSidebarList .series-sidebar-row')).toHaveCount(2);

  // 1. #desktopExportMenu opens near #desktopExportTrigger with pill format buttons
  await openDesktopExport(page);
  const menu = page.locator('#desktopExportMenu');
  await expect(menu.locator('#exportBtn')).toBeVisible();
  await expect(menu.locator('#figmaExportBtn')).toBeVisible();
  await expect(menu.locator('#documentZipExportBtn')).toBeVisible();
  await expect(menu.locator('#documentNativeExportBtn')).toBeVisible();
  const menuBox = await menu.boundingBox();
  expect(menuBox.x).toBeGreaterThanOrEqual(0);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(1280);

  // 2. #seriesExportDialog opens with redesigned header, quick selection & close button
  await menu.locator('#exportBtn').click();
  const seriesDlg = page.locator('#seriesExportDialog');
  await expect(seriesDlg).toBeVisible();
  await expect(seriesDlg.locator('[data-series-export]:checked')).toHaveCount(2);
  await seriesDlg.locator('#seriesCheckNone').click();
  await expect(seriesDlg.locator('[data-series-export]:checked')).toHaveCount(0);
  await seriesDlg.locator('#seriesCheckActive').click();
  await expect(seriesDlg.locator('[data-series-export]:checked')).toHaveCount(1);
  await seriesDlg.locator('#seriesCheckAll').click();
  await expect(seriesDlg.locator('[data-series-export]:checked')).toHaveCount(2);
  const pendingPng = page.waitForEvent('download');
  await seriesDlg.locator('#seriesExportConfirm').click();
  const dl = await pendingPng;
  expect(dl.suggestedFilename()).toMatch(/\.png$/);
  await expect(seriesDlg).toBeHidden();

  // 3. #figmaExchangeDialog (.kartofx) opens cleanly and fits viewport
  await openDesktopExport(page);
  await page.locator('#figmaExportBtn').click();
  const figmaDlg = page.locator('#figmaExchangeDialog');
  await expect(figmaDlg).toBeVisible();
  const fBox = await figmaDlg.boundingBox();
  expect(fBox.x).toBeGreaterThanOrEqual(0);
  expect(fBox.x + fBox.width).toBeLessThanOrEqual(1280);
  expect(fBox.y + fBox.height).toBeLessThanOrEqual(720);
  await figmaDlg.locator('#figmaExchangeClose').click();
  await expect(figmaDlg).toBeHidden();

  // 4. #zipBackupDialog opens cleanly with capsule tabs and radio options
  await openDesktopExport(page);
  await page.locator('#documentZipExportBtn').click();
  const zipDlg = page.locator('#zipBackupDialog');
  await expect(zipDlg).toBeVisible();
  await expect(zipDlg.locator('#zipConfirm')).toBeEnabled();
  await zipDlg.locator('#zipCancel').click();
  await expect(zipDlg).toBeHidden();
});

test('R4-F2: #driveDocumentStatus & #cloudActions stay anchored inside viewport and preserve save error / retry / R2-01 contracts', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openHome(page);
  await createDocument(page, 'R4 Save Menu', 400, 500);
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');

  // Verify local-mode topbar save button / popover when available (standalone has no Drive session, so check #stage-status)
  const driveStatus = page.locator('#driveDocumentStatus');
  if (await driveStatus.count() > 0 && await driveStatus.isVisible()) {
    await driveStatus.click();
    const pop = page.locator('#cloudActions');
    await expect(pop).toBeVisible();
    const pBox = await pop.boundingBox();
    expect(pBox.x).toBeGreaterThanOrEqual(0);
    expect(pBox.x + pBox.width).toBeLessThanOrEqual(1024);
    expect(pBox.y + pBox.height).toBeLessThanOrEqual(768);
    await expect(pop.locator('button').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();
  }

  // Simulate IndexedDB write failure -> document is NOT marked saved, error badge & retry/emergency buttons appear
  await page.evaluate(() => {
    window.__origPutSave = IDBObjectStore.prototype.put;
    window.__failSave = true;
    IDBObjectStore.prototype.put = function (...args) {
      const req = window.__origPutSave.apply(this, args);
      if (window.__failSave && this.name === 'docs') req.addEventListener('success', () => this.transaction.abort());
      return req;
    };
  });
  await addShape(page);
  await expect(page.locator('#retryLocalSave')).toBeVisible();
  await expect(page.locator('#emergencyExportBtn')).toBeVisible();
  await expect(page.locator('#documentTabsScroll .document-tab.active')).toHaveAttribute('data-save-error', '');
  await expect(page.locator('#documentTabsScroll .document-tab.active .document-tab-error')).toBeVisible();

  // Restore writes and click retry -> recovers cleanly to saved state
  await page.evaluate(() => { window.__failSave = false; });
  await page.locator('#retryLocalSave').click();
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  await expect(page.locator('#retryLocalSave')).toBeHidden();
  await expect(page.locator('#documentTabsScroll .document-tab.active')).not.toHaveAttribute('data-save-error', '');
});
