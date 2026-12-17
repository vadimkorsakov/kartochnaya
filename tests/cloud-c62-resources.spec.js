const { test, expect, openHome, canvasPoint } = require('./helpers');
const { join } = require('node:path');
const { mkdirSync, readFileSync } = require('node:fs');

const card = (page, text) => page.locator('#projectGrid .project-card').filter({ hasText: text });
const menuAction = (page, text) => page.locator('#workspaceMenu').getByRole('button', { name: text, exact: true }).click();

async function createDevice(browser, drive, {
  viewport = { width: 1360, height: 900 },
  hasTouch = false,
  isMobile = false,
  account = { permissionId: 'c62-user-1', displayName: 'Студия К62' },
} = {}) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    serviceWorkers: 'block',
    viewport,
    hasTouch,
    isMobile,
    locale: 'ru-RU',
    timezoneId: 'UTC',
  });
  const errors = [];
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`pageerror: ${error.stack || error.message}`));
  page.on('console', message => {
    const ignored = (message.location().url.endsWith('/favicon.ico') && message.text().includes('404')) ||
      message.text().includes('Failed to load resource: net::ERR_INTERNET_DISCONNECTED');
    if (message.type() === 'error' && !ignored) errors.push(`console: ${message.text()}`);
  });
  await page.addInitScript(() => {
    localStorage.setItem('kartochnaya-google-drive-client-id', 'c62.apps.googleusercontent.com');
  });
  await context.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(){
      c.callback({access_token:'c62-token-${account.permissionId}',scope:c.scope,expires_in:3600});
    }}}}}}`,
  }));
  await context.route('https://www.googleapis.com/**', async route => {
    const req = route.request();
    if (req.url().includes('/about?')) {
      return route.fulfill({ json: { user: drive.identity || account } });
    }
    const res = await drive.request(req.url(), { method: req.method(), body: req.postDataBuffer() });
    const headers = { ...Object.fromEntries(res.headers), 'Access-Control-Expose-Headers': 'Location, Range' };
    await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
  });
  await openHome(page);
  return {
    context,
    page,
    async connect({ auto = true, autoResources = false } = {}) {
      await page.click('.ws-shortcut');
      await page.click('#workspaceManage');
      const reconnectBtn = page.locator('#driveAccounts button').filter({ hasText: /^Подключить$/ });
      if (await reconnectBtn.count()) await reconnectBtn.first().click();
      else await page.click('#driveAdd');
      await expect(page.locator('#driveConnect')).toHaveText('Подключить Google Drive');
      await page.click('#driveConnect');
      await expect(page.locator('#driveAccounts')).toContainText('Подключён');
      await page.click('#googleDriveDialog [data-backup-close]');
      await expect(page.locator('#workspaceAccount')).toHaveValue((drive.identity || account).permissionId);
      if (auto) await page.check('#workspaceAuto');
      else await page.uncheck('#workspaceAuto');
      if (autoResources) await page.check('#workspaceAutoResources');
      else await page.uncheck('#workspaceAutoResources');
      await page.click('[data-home-nav="workspace"]');
    },
    async close({ checkErrors = true } = {}) {
      await context.close();
      if (errors.length) console.log('[BROWSER ERRORS]', errors);
      if (checkErrors) expect(errors, 'No uncaught JavaScript or console errors').toEqual([]);
      return errors;
    },
  };
}

async function createNamedProject(page, name) {
  const beforeCount = await page.locator('#projectChooser button.project-choice').count();
  await page.click('#createProjectBtn');
  await expect(page.locator('#projectChooser button.project-choice')).toHaveCount(beforeCount + 1, { timeout: 10_000 });
  const newChip = page.locator('#projectChooser button.project-choice', { hasText: /^Проект \d+/ }).last();
  await newChip.click();
  await page.click('#projectRenameBtn');
  const input = page.locator('input.rename-project');
  await expect(input).toBeVisible();
  await input.fill(name);
  await input.press('Enter');
  await expect(page.locator('#activeProjectName')).toHaveText(name);
}

async function captureC62(page, dir, name, { resetScroll = false } = {}) {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  if (resetScroll) {
    await page.evaluate(() => { const m = document.getElementById('homeMain'); if (m) m.scrollTop = 0; });
  }
  await page.mouse.move(1, 1);
  await page.locator('#toast.show').waitFor({ state: 'hidden' }).catch(() => {});
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(dir, `${name}.png`), animations: 'disabled' });
}

async function generatePngBuffer(page, { width = 240, height = 240, palette = ['#4834d4', '#be2edd'], title = 'ART', badge = '2026', motif = 'poster' } = {}) {
  const b64 = await page.evaluate(({ width, height, palette, title, badge, motif }) => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, width, height);
    g.addColorStop(0, palette[0]);
    g.addColorStop(1, palette[1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    if (motif === 'logo') {
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, Math.min(width, height) * 0.34, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(4, Math.round(width * 0.03));
      ctx.stroke();
    } else if (motif === 'pattern') {
      for (let x = 16; x < width; x += 36) {
        for (let y = 16; y < height; y += 36) {
          ctx.fillRect(x, y, 18, 18);
        }
      }
    } else {
      ctx.fillRect(18, 22, width - 36, height * 0.56);
    }
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${Math.round(height * 0.16)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(title, width / 2, height * 0.54);
    ctx.fillStyle = '#ffeaa7';
    ctx.font = `600 ${Math.round(height * 0.09)}px sans-serif`;
    ctx.fillText(badge, width / 2, height * 0.8);
    return c.toDataURL('image/png').split(',')[1];
  }, { width, height, palette, title, badge, motif });
  return Buffer.from(b64, 'base64');
}

function binaryDownloadsFrom(calls, drive, kind) {
  return calls.filter(c =>
    c.method === 'GET' &&
    String(c.url).includes('alt=media') &&
    drive.files.get(c.fileId)?.appProperties?.kind === kind);
}

test('C6.2 • desktop 2-device resource sync, folders, fonts, dedup, editor lazy load, conflicts, C6 stats & screenshots', async ({ browser }) => {
  test.setTimeout(180_000);
  const captureDir = process.env.C62_CAPTURE || '';
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const dev1 = await createDevice(browser, drive, { account: { permissionId: 'c62-studio', displayName: 'Студия К62' } });
  const dev2 = await createDevice(browser, drive, { account: { permissionId: 'c62-studio', displayName: 'Студия К62' } });

  let mainError;
  try {
    const page1 = dev1.page;
    const page2 = dev2.page;

    await dev1.connect({ auto: true, autoResources: false });

    // 1. Create project "Коллекция Осень" and switch to Resources tab
    await createNamedProject(page1, 'Коллекция Осень');
    await page1.click('.project-tabs [data-filter="resource"]');

    // Create nested folder tree: "Брендинг" -> "Логотипы"
    page1.once('dialog', d => d.accept('Брендинг'));
    await page1.click('#resourceNewFolder');
    await expect(card(page1, 'Брендинг')).toBeVisible();
    await card(page1, 'Брендинг').locator('.resource-folder-preview').click();
    await expect(page1.locator('#resourceBreadcrumbs')).toContainText('Брендинг');

    page1.once('dialog', d => d.accept('Логотипы'));
    await page1.click('#resourceNewFolder');
    await expect(card(page1, 'Логотипы')).toBeVisible();

    // Generate realistic PNG assets & upload into nested folder + root
    const logoPng = await generatePngBuffer(page1, { width: 320, height: 320, palette: ['#3b1d78', '#8e44ad'], title: 'K62', badge: 'LOGO', motif: 'logo' });
    const posterPng = await generatePngBuffer(page1, { width: 360, height: 480, palette: ['#1b264f', '#ff5964'], title: 'ОСЕНЬ', badge: 'СКИДКА 25%', motif: 'poster' });
    const patternPng = await generatePngBuffer(page1, { width: 280, height: 280, palette: ['#0f4c5c', '#2ec4b6'], title: 'TEXTILE', badge: 'VECTOR', motif: 'pattern' });
    const badgePng = await generatePngBuffer(page1, { width: 240, height: 240, palette: ['#7f1d1d', '#f59e0b'], title: 'HIT', badge: 'ТОП-1', motif: 'logo' });

    await page1.locator('#resourceInput').setInputFiles([
      { name: 'Знак студии.png', mimeType: 'image/png', buffer: logoPng },
    ]);
    await expect(card(page1, 'Знак студии.png')).toBeVisible();

    // Return to root of Resources and add 3 assets
    await page1.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).click();
    await page1.locator('#resourceInput').setInputFiles([
      { name: 'Афиша главная.png', mimeType: 'image/png', buffer: posterPng },
      { name: 'Паттерн фон.png', mimeType: 'image/png', buffer: patternPng },
      { name: 'Значок акции.png', mimeType: 'image/png', buffer: badgePng },
    ]);
    await expect(card(page1, 'Афиша главная.png')).toBeVisible();

    // Batch save project resources to Google Drive from Settings (accept confirmation)
    await page1.click('[data-home-nav="settings"]');
    page1.once('dialog', d => d.accept());
    await page1.click('#workspaceBatchResources');
    await page1.click('[data-home-nav="workspace"]');
    await page1.click('.project-tabs [data-filter="resource"]');
    await expect(card(page1, 'Афиша главная.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });

    // Capture Screenshot 01 & 02: unified Resources library & nested folders
    await captureC62(page1, captureDir, '01-resource-library', { resetScroll: true });
    await card(page1, 'Брендинг').locator('.resource-folder-preview').click();
    await expect(card(page1, 'Логотипы')).toBeVisible();
    await expect(card(page1, 'Знак студии.png')).toBeVisible();
    await captureC62(page1, captureDir, '02-nested-folders', { resetScroll: true });
    await page1.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).click();

    // Import custom fonts in "Мои шрифты" and upload to cloud
    await page1.click('[data-home-nav="fonts"]');
    const fontRegular = readFileSync(join(__dirname, 'fixtures', 'fonts', 'DejaVuSans.ttf'));
    const fontBold = readFileSync(join(__dirname, 'fixtures', 'fonts', 'DejaVuSans-Bold.ttf'));
    await page1.locator('#fontInput').setInputFiles([
      { name: 'DejaVuSans.ttf', mimeType: 'font/ttf', buffer: fontRegular },
      { name: 'DejaVuSans-Bold.ttf', mimeType: 'font/ttf', buffer: fontBold },
    ]);
    await expect(page1.locator('#fontList')).toContainText('DejaVu Sans');
    page1.once('dialog', d => d.accept());
    await page1.click('#cloudFontsUploadAll');
    await expect(page1.locator('#fontList')).toContainText('На устройстве и в облаке', { timeout: 15_000 });

    // Capture Screenshot 07: "Мои шрифты" with synced custom fonts
    await page1.locator('#fontList').scrollIntoViewIfNeeded();
    await captureC62(page1, captureDir, '07-fonts-library');

    // Step 3-4: Connect Device 2 and sync WITHOUT downloading full-size binaries!
    const beforeDev2SyncCalls = drive.calls.length;
    await dev2.connect({ auto: true, autoResources: false });
    await page2.click('#workspaceRefresh');
    await page2.locator('#projectChooser button', { hasText: 'Коллекция Осень' }).click({ timeout: 15_000 });
    await page2.click('.project-tabs [data-filter="resource"]');
    await expect(card(page2, 'Афиша главная.png')).toBeVisible({ timeout: 15_000 });
    await expect(card(page2, 'Брендинг')).toBeVisible();

    const syncCallsOnDev2 = drive.calls.slice(beforeDev2SyncCalls);
    expect(binaryDownloadsFrom(syncCallsOnDev2, drive, 'asset-blob')).toHaveLength(0);
    expect(binaryDownloadsFrom(syncCallsOnDev2, drive, 'font-blob')).toHaveLength(0);

    // Pin one resource offline on Device 2 & open single context menu -> mixed storage view
    await card(page2, 'Афиша главная.png').locator('.ws-more').click();
    await expect(page2.locator('#workspaceMenu')).toBeVisible();
    await captureC62(page2, captureDir, '04-resource-context-menu');
    await menuAction(page2, 'Сохранить на устройстве');
    await expect(card(page2, 'Афиша главная.png').locator('.ws-status')).toHaveAttribute('title', /офлайн/i, { timeout: 15_000 });

    // Open fullscreen preview dialog briefly on pinned resource to verify it displays clean image
    await card(page2, 'Афиша главная.png').locator('.ws-more').click();
    await menuAction(page2, 'Просмотреть');
    await expect(page2.locator('#resourcePreviewDialog')).toBeVisible();
    await expect(page2.locator('#resourcePreviewDialog img')).toHaveAttribute('src', /^data:image\//);
    await page2.locator('#resourcePreviewDialog button', { hasText: 'Закрыть' }).first().click();
    await expect(page2.locator('#resourcePreviewDialog')).toBeHidden();

    // Capture Screenshot 03: Mixed offline & cloud-only resources
    await captureC62(page2, captureDir, '03-mixed-storage-resources');

    // Multi-select batch menu Screenshot 05 via checkbox
    await card(page2, 'Паттерн фон.png').locator('.ws-res-check').check();
    await card(page2, 'Значок акции.png').locator('.ws-res-check').check();
    await expect(page2.locator('.ws-res-selection')).toBeVisible();
    await card(page2, 'Значок акции.png').locator('.ws-more').click();
    await expect(page2.locator('#workspaceMenu')).toBeVisible();
    await captureC62(page2, captureDir, '05-group-context-menu');
    await page2.keyboard.press('Escape');
    await page2.locator('.ws-res-selection button', { hasText: 'Снять выделение' }).click();

    // Check Background Operations popup Screenshot 09 & Storage Stats Screenshot 10
    await page1.click('#workspaceTasks');
    await expect(page1.locator('#workspaceOperations')).toBeVisible();
    await captureC62(page1, captureDir, '09-background-operations');
    await page1.keyboard.press('Escape');

    await page2.click('[data-home-nav="settings"]');
    await expect(page2.locator('#cloudResourceStats')).toBeVisible();
    await expect(page2.locator('#cloudResourceStats')).toContainText('Ресурсы и шрифты в Google Drive');
    await page2.locator('#cloudResourceStats').scrollIntoViewIfNeeded();
    await captureC62(page2, captureDir, '10-storage-stats-shared-blobs');

    // Step 5: Device 2 opens editor, lazily inserts cloud resource from #assetsPopover & selects cloud font lazily!
    await page2.click('[data-home-nav="workspace"]');
    await page2.click('.project-tabs [data-filter="template"]');
    await page2.click('#createTemplateBtn');
    await page2.fill('#newDocTitle', 'Обложка с облаком');
    await page2.click('#confirmNewDoc');
    await expect(page2.locator('#app')).toBeVisible();

    await page2.click('#dockAssets');
    await expect(page2.locator('#assetsPopover')).toBeVisible();
    await expect(page2.locator('#assetsPopoverGrid')).toContainText('Паттерн фон.png');
    await captureC62(page2, captureDir, '06-editor-lazy-resource-picker');

    // Click cloud-only "Паттерн фон.png" to lazily download & insert it onto canvas
    await page2.locator('#assetsPopoverGrid .assets-choice', { hasText: 'Паттерн фон.png' }).locator('[data-insert-pop-id]').click();
    await expect(page2.locator('#saveStatus')).toContainText(/Сохранено/i, { timeout: 15_000 });
    await expect(page2.locator('#assetsPopover')).toBeHidden({ timeout: 10_000 });

    // Add text layer via T drag frame & open font menu (Screenshot 08)
    await page2.keyboard.press('t');
    const ptA = await canvasPoint(page2, 80, 90);
    const ptB = await canvasPoint(page2, 420, 220);
    await page2.mouse.move(ptA.x, ptA.y);
    await page2.mouse.down();
    await page2.mouse.move(ptB.x, ptB.y, { steps: 5 });
    await page2.mouse.up();
    const inlineEditor = page2.locator('#inlineWysiwyg:not(.hidden), #inlineText:not(.hidden)');
    await expect(inlineEditor).toBeVisible();
    await page2.keyboard.type('Типографика К62');
    await page2.keyboard.press('Escape');
    const fontOpen = page2.locator('#inspector [data-font-open="1"]');
    await expect(fontOpen).toBeVisible();

    // Capture Screenshot 08 while online ("В облаке" badge), then verify offline font error preserves formatting
    const fontBeforeOffline = await page2.locator('#inspector [data-font-current="1"]').innerText();
    await fontOpen.click();
    await page2.locator('#inspector [data-font-search="1"]').fill('DejaVu');
    await expect(page2.locator('#inspector .v41-font-list')).toContainText('DejaVu Sans');
    await captureC62(page2, captureDir, '08-editor-cloud-font-picker');

    await page2.context().setOffline(true);
    await page2.evaluate(() => { window.dispatchEvent(new Event('offline')); });
    await page2.locator('#inspector .v41-font-list [data-font-option="DejaVu Sans"], #inspector .v41-font-list button', { hasText: 'DejaVu Sans' }).first().click();
    await expect(page2.locator('#inspector [data-font-current="1"]')).toHaveText(fontBeforeOffline);

    // Go back online -> select DejaVu Sans lazily
    await page2.context().setOffline(false);
    await page2.evaluate(() => { window.dispatchEvent(new Event('online')); });
    if (!(await page2.locator('#inspector .font-family-menu').isVisible())) await fontOpen.click();
    await page2.locator('#inspector [data-font-search="1"]').fill('DejaVu');
    await page2.locator('#inspector .v41-font-list [data-font-option="DejaVu Sans"], #inspector .v41-font-list button', { hasText: 'DejaVu Sans' }).first().click();
    await expect(page2.locator('#inspector [data-font-current="1"]')).toContainText('DejaVu Sans', { timeout: 15_000 });

    // Undo / Redo check
    await page2.click('#undoBtn');
    await expect(page2.locator('#inspector [data-font-current="1"]')).not.toContainText('DejaVu Sans');
    await page2.click('#redoBtn');
    await expect(page2.locator('#inspector [data-font-current="1"]')).toContainText('DejaVu Sans');

    // Step 6 & 7: Device 1 renames "Паттерн фон.png" -> "Текстиль фон.png", while Device 2 moves it into "Брендинг"
    await page1.click('[data-home-nav="workspace"]');
    await page1.click('.project-tabs [data-filter="resource"]');
    await card(page1, 'Паттерн фон.png').locator('.ws-more').click();
    await menuAction(page1, 'Переименовать');
    await page1.locator('#projectGrid textarea').fill('Текстиль фон.png');
    await page1.keyboard.press('Enter');
    await expect(card(page1, 'Текстиль фон.png')).toBeVisible();
    await page1.waitForTimeout(300);

    await page2.click('#documentTabsHome');
    await page2.click('.project-tabs [data-filter="resource"]');
    await card(page2, 'Паттерн фон.png').locator('.ws-more').click();
    await menuAction(page2, 'Переместить…');
    await page2.locator('#resourceMoveDialog select').selectOption({ label: 'Брендинг' });
    await page2.locator('#resourceMoveDialog button', { hasText: 'Переместить' }).click();
    await page2.waitForTimeout(300);

    // Step 8: Sync both -> "Текстиль фон.png" lives inside "Брендинг"!
    await page1.click('#workspaceRefresh');
    await page2.click('#workspaceRefresh');
    await page1.click('#workspaceRefresh');
    await card(page1, 'Брендинг').locator('.resource-folder-preview').click();
    await expect(card(page1, 'Текстиль фон.png')).toBeVisible({ timeout: 15_000 });
    await page1.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).click();

    // Step 9 & 10: Offline add on Device 2 -> reconnect -> sync
    await page2.context().setOffline(true);
    await page2.evaluate(() => { window.dispatchEvent(new Event('offline')); });
    const offlinePng = await generatePngBuffer(page2, { width: 180, height: 180, palette: ['#2d3436', '#636e72'], title: 'OFFLINE', badge: 'LOCAL' });
    await page2.locator('#resourceInput').setInputFiles([{ name: 'Офлайн кадр.png', mimeType: 'image/png', buffer: offlinePng }]);
    await expect(card(page2, 'Офлайн кадр.png')).toBeVisible();
    await page2.context().setOffline(false);
    await page2.evaluate(() => { window.dispatchEvent(new Event('online')); });
    await card(page2, 'Офлайн кадр.png').locator('.ws-more').click();
    await menuAction(page2, 'Сохранить в облаке');
    await expect(card(page2, 'Офлайн кадр.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });

    // Step 11: Add duplicate blob in second project -> Drive blob count does NOT increase for same bytes
    const blobsBeforeDedup = [...drive.files.values()].filter(f => f.appProperties?.kind === 'asset-blob' && !f.trashed).length;
    await createNamedProject(page1, 'Второй каталог');
    await page1.click('.project-tabs [data-filter="resource"]');
    await page1.locator('#resourceInput').setInputFiles([{ name: 'Копия обложки.png', mimeType: 'image/png', buffer: posterPng }]);
    await expect(card(page1, 'Копия обложки.png')).toBeVisible();
    await page1.click('[data-home-nav="settings"]');
    page1.once('dialog', d => d.accept());
    await page1.click('#workspaceBatchResources');
    await page1.click('[data-home-nav="workspace"]');
    await page1.click('.project-tabs [data-filter="resource"]');
    await expect(card(page1, 'Копия обложки.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });
    const blobsAfterDedup = [...drive.files.values()].filter(f => f.appProperties?.kind === 'asset-blob' && !f.trashed).length;
    expect(blobsAfterDedup).toBe(blobsBeforeDedup);

    // Step 12-14: Delete first project "Коллекция Осень" -> second project's shared resource survives cleanly
    await page1.locator('#projectChooser button', { hasText: 'Коллекция Осень' }).click();
    await page1.click('#workspaceRefresh');
    await page1.waitForTimeout(400);
    await expect(page1.locator('#workspaceRefresh')).toBeEnabled({ timeout: 15_000 });
    await expect(page1.locator('.ws-notice')).toBeHidden({ timeout: 15_000 }).catch(() => {});
    await page1.click('#projectDeleteBtn');
    await expect(page1.locator('#workspaceDelete button', { hasText: 'Удалить проект' })).toBeEnabled({ timeout: 15_000 });
    await page1.click('#workspaceDelete button:has-text("Удалить проект")');
    await expect(page1.locator('#projectChooser')).not.toContainText('Коллекция Осень', { timeout: 20_000 });

    await page1.locator('#projectChooser button', { hasText: 'Второй каталог' }).click();
    await page1.click('.project-tabs [data-filter="resource"]');
    await expect(card(page1, 'Копия обложки.png')).toBeVisible();
  } catch (err) {
    mainError = err;
    throw err;
  } finally {
    const e1 = await dev1.close({ checkErrors: !mainError });
    const e2 = await dev2.close({ checkErrors: !mainError });
    if (mainError && (e1.length || e2.length)) console.error('Deferred page errors:', [...e1, ...e2]);
  }
});

test('C6.2 • mobile viewports 360px & 390px: zero horizontal overflow, resource library, lazy editor pickers & screenshots', async ({ browser }) => {
  test.setTimeout(120_000);
  const captureDir = process.env.C62_CAPTURE || '';
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const devDesktop = await createDevice(browser, drive, { account: { permissionId: 'c62-mob', displayName: 'Мобильный тест' } });
  const devMob360 = await createDevice(browser, drive, {
    viewport: { width: 360, height: 780 },
    hasTouch: true,
    isMobile: true,
    account: { permissionId: 'c62-mob', displayName: 'Мобильный тест' },
  });

  let mobError;
  try {
    // Seed cloud project + resources + custom font from desktop
    const pd = devDesktop.page;
    await devDesktop.connect({ auto: true, autoResources: true });
    await createNamedProject(pd, 'Мобильный каталог');
    const img1 = await generatePngBuffer(pd, { width: 300, height: 300, palette: ['#2c3e50', '#3498db'], title: 'CARD', badge: 'HD' });
    const img2 = await generatePngBuffer(pd, { width: 300, height: 300, palette: ['#6d214f', '#f8efba'], title: 'HERO', badge: 'PROMO', motif: 'logo' });
    await pd.click('.project-tabs [data-filter="resource"]');
    pd.once('dialog', d => d.accept('Серия'));
    await pd.click('#resourceNewFolder');
    await pd.locator('#resourceInput').setInputFiles([
      { name: 'Фото товара.png', mimeType: 'image/png', buffer: img1 },
      { name: 'Баннер акции.png', mimeType: 'image/png', buffer: img2 },
    ]);
    await expect(card(pd, 'Фото товара.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });
    await pd.click('[data-home-nav="fonts"]');
    const fontRegular = readFileSync(join(__dirname, 'fixtures', 'fonts', 'DejaVuSans.ttf'));
    await pd.locator('#fontInput').setInputFiles([{ name: 'DejaVuSans.ttf', mimeType: 'font/ttf', buffer: fontRegular }]);
    await expect(pd.locator('#fontList')).toContainText('DejaVu Sans');
    pd.once('dialog', d => d.accept());
    await pd.click('#cloudFontsUploadAll');
    await expect(pd.locator('#fontList')).toContainText('На устройстве и в облаке', { timeout: 15_000 });

    // Sync on 360px mobile
    const pm = devMob360.page;
    await devMob360.connect({ auto: true, autoResources: false });
    await pm.click('#workspaceRefresh');
    await pm.locator('#projectChooser button.project-choice', { hasText: 'Мобильный каталог' }).click({ timeout: 15_000 });
    await pm.click('.project-tabs [data-filter="resource"]');
    await expect(card(pm, 'Фото товара.png')).toBeVisible({ timeout: 15_000 });

    const overflow360 = await pm.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow360).toBeLessThanOrEqual(0);
    await captureC62(pm, captureDir, '11-mobile-resource-library', { resetScroll: true });

    // Resize to 390px and test editor resource picker without horizontal overflow
    await pm.setViewportSize({ width: 390, height: 844 });
    await pm.click('.project-tabs [data-filter="template"]');
    await pm.click('#createTemplateBtn');
    await pm.fill('#newDocTitle', 'Мобильная карточка');
    await pm.click('#confirmNewDoc');
    await expect(pm.locator('#app')).toBeVisible();

    await pm.locator('#mobilePrimary [data-mobile="assets"]').tap();
    await expect(pm.locator('#assetsPopover')).toBeVisible();
    await expect(pm.locator('#assetsPopoverGrid')).toContainText('Фото товара.png');
    const overflowEditor390 = await pm.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflowEditor390).toBeLessThanOrEqual(0);
    await captureC62(pm, captureDir, '12-mobile-editor-pickers');
  } catch (err) {
    mobError = err;
    throw err;
  } finally {
    const e1 = await devDesktop.close({ checkErrors: !mobError });
    const e2 = await devMob360.close({ checkErrors: !mobError });
    if (mobError && (e1.length || e2.length)) console.error('Deferred mobile page errors:', [...e1, ...e2]);
  }
});
