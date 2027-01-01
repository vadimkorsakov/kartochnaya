const { test, expect, openHome, records, canvasPoint } = require('./helpers');
const { join } = require('node:path');
const { mkdirSync, readFileSync } = require('node:fs');

const card = (page, text) => page.locator('#projectGrid .project-card').filter({ hasText: text });
const menuAction = (page, text) => page.locator('#workspaceMenu').getByRole('button', { name: text, exact: true }).click();

async function createDevice(browser, drive, {
  viewport = { width: 1360, height: 900 },
  hasTouch = false,
  isMobile = false,
  ignoreStatuses = [],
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
      message.text().includes('Failed to load resource: net::ERR_INTERNET_DISCONNECTED') ||
      ignoreStatuses.some(code => message.text().includes(`status of ${code}`));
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

async function createDefaultProject(page) {
  await require('./helpers').showProjects(page);
  const beforeCount = await page.locator('#projectChooser button.project-choice').count();
  await require('./helpers').createProject(page);
  await page.locator('#homeProjectsBack').click();
  await expect(page.locator('#projectChooser button.project-choice')).toHaveCount(beforeCount + 1, { timeout: 10_000 });
  await page.locator('#projectChooser button.project-choice', { hasText: /^Проект \d+/ }).click();
}

async function renameActiveProject(page, name) {
  await page.click('#projectRenameBtn');
  const input = page.locator('input.rename-project');
  await expect(input).toBeVisible();
  await input.fill(name);
  await input.press('Enter');
  await expect(page.locator('#activeProjectName')).toHaveText(name);
}

function driveProjectName(drive, projectId) {
  const files = [...drive.files.values()].filter(f => !f.trashed && f.appProperties?.projId === projectId);
  const revisions = files.filter(f => f.appProperties.kind === 'project-meta');
  const parents = new Set(revisions.map(f => f.appProperties.parent));
  const head = revisions.find(f => !parents.has(f.id));
  if (head) return JSON.parse(Buffer.from(drive.media.get(head.id)).toString()).name;
  return files.find(f => f.appProperties.kind === 'project-root')?.name;
}

async function createNamedProject(page, drive, name) {
  await createDefaultProject(page);
  await renameActiveProject(page, name);
  const project = (await records(page, 'projects')).find(p => p.name === name);
  // A fast rename can already be in the root. Otherwise wait for the metadata revision.
  await expect.poll(() => driveProjectName(drive, project.id), { timeout: 15_000 }).toBe(name);
}

test('C6.2 • rename during first project upload publishes the new name', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const device = await createDevice(browser, drive);
  const { page } = device;
  const release = Promise.withResolvers();
  const request = drive.request.bind(drive);
  drive.request = async (url, options) => {
    const response = await request(url, options);
    if (options.method === 'POST' && JSON.parse(options.body).appProperties?.kind === 'project-root')
      await release.promise;
    return response;
  };
  try {
    await device.connect();
    await createDefaultProject(page);
    const root = () => [...drive.files.values()].find(f => f.appProperties?.kind === 'project-root');
    await expect.poll(() => root()?.name).toBe('Проект 1');
    await renameActiveProject(page, 'Новое имя');
    release.resolve();
    await expect.poll(() => driveProjectName(drive, root().appProperties.projId)).toBe('Новое имя');
  } finally {
    release.resolve();
    await device.close();
  }
});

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
    await createNamedProject(page1, drive, 'Коллекция Осень');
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
    await require('./helpers').showProjects(page2);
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
    await page2.locator('#inspector [data-ui-font-search]').fill('DejaVu');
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
    await page2.locator('#inspector [data-ui-font-search]').fill('DejaVu');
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
    await createNamedProject(page1, drive, 'Второй каталог');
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
    await require('./helpers').showProjects(page1);
    await page1.locator('#projectChooser button', { hasText: 'Коллекция Осень' }).click();
    await page1.click('#workspaceRefresh');
    await page1.waitForTimeout(400);
    await expect(page1.locator('#workspaceRefresh')).toBeEnabled({ timeout: 15_000 });
    await expect(page1.locator('.ws-notice')).toBeHidden({ timeout: 15_000 }).catch(() => {});
    await page1.click('#projectDeleteBtn');
    await expect(page1.locator('#workspaceDelete button', { hasText: 'Удалить проект' })).toBeEnabled({ timeout: 15_000 });
    await page1.click('#workspaceDelete button:has-text("Удалить проект")');
    await expect(page1.locator('#projectChooser')).not.toContainText('Коллекция Осень', { timeout: 20_000 });

    await require('./helpers').showProjects(page1);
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
    await createNamedProject(pd, drive, 'Мобильный каталог');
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
    await require('./helpers').showProjects(pm);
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
    await expect.poll(async () => pm.evaluate(() => {
      const imgs = [...document.querySelectorAll('#assetsPopoverGrid .assets-preview img')];
      return imgs.length >= 2 && imgs.every(im => im.complete && im.naturalWidth > 0 && im.naturalHeight > 0);
    })).toBe(true);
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

test('C6.2.2 • mobile touch (isMobile+hasTouch 360/390): folder tap, decoded cloud thumbs, late connect & retry, picker full-res insert, manual folder sort', async ({ browser }) => {
  test.setTimeout(180_000);
  const captureDir = process.env.C622_CAPTURE || '';
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const devDesktop = await createDevice(browser, drive, { account: { permissionId: 'c622-mob', displayName: 'Синхронизация К622' } });
  const devMobile = await createDevice(browser, drive, {
    viewport: { width: 360, height: 800 },
    hasTouch: true,
    isMobile: true,
    ignoreStatuses: ['503'],
    account: { permissionId: 'c622-mob', displayName: 'Синхронизация К622' },
  });

  let mobErr;
  try {
    const pd = devDesktop.page;
    await devDesktop.connect({ auto: true, autoResources: true });
    await createNamedProject(pd, drive, 'Каталог Смартфон');
    await pd.click('.project-tabs [data-filter="resource"]');

    // Create folder "Коллекция" -> nested "Иконки"
    pd.once('dialog', d => d.accept('Коллекция'));
    await pd.click('#resourceNewFolder');
    await expect(card(pd, 'Коллекция')).toBeVisible();
    await card(pd, 'Коллекция').locator('.resource-folder-preview').click();
    await expect(pd.locator('#resourceBreadcrumbs')).toContainText('Коллекция');

    pd.once('dialog', d => d.accept('Иконки'));
    await pd.click('#resourceNewFolder');
    await expect(card(pd, 'Иконки')).toBeVisible();

    // Generate transparent PNG (360x480), JPEG (400x300), SVG inside "Коллекция" + PNG inside "Иконки"
    const alphaPng = await pd.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 360; c.height = 480;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, 360, 480);
      ctx.fillStyle = '#ff5252';
      ctx.beginPath();
      ctx.arc(180, 240, 140, 0, Math.PI * 2);
      ctx.fill();
      return c.toDataURL('image/png').split(',')[1];
    });
    const jpegBuf = await pd.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 400; c.height = 300;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#2980b9';
      ctx.fillRect(0, 0, 400, 300);
      ctx.fillStyle = '#f1c40f';
      ctx.fillRect(60, 60, 280, 180);
      return c.toDataURL('image/jpeg', 0.92).split(',')[1];
    });
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="50" fill="#2ecc71"/></svg>', 'utf8');
    const nestedPng = await generatePngBuffer(pd, { width: 280, height: 280, palette: ['#8e44ad', '#f39c12'], title: 'NESTED', badge: 'SUB', motif: 'logo' });

    await pd.locator('#resourceInput').setInputFiles([
      { name: 'Прозрачный.png', mimeType: 'image/png', buffer: Buffer.from(alphaPng, 'base64') },
      { name: 'Баннер.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpegBuf, 'base64') },
      { name: 'Значок.svg', mimeType: 'image/svg+xml', buffer: svgBuf },
    ]);
    await expect(card(pd, 'Значок.svg').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });

    await card(pd, 'Иконки').locator('.resource-folder-preview').click();
    await pd.locator('#resourceInput').setInputFiles([
      { name: 'Вложенный.png', mimeType: 'image/png', buffer: nestedPng },
    ]);
    await expect(card(pd, 'Вложенный.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });

    // Simulate transient 503 on first thumbnail media download on mobile
    const origRequest = drive.request;
    let failedFirstThumb = false;
    drive.request = async (url, init) => {
      const urlStr = String(url);
      if (!failedFirstThumb && (!init?.method || init.method === 'GET') && urlStr.includes('alt=media')) {
        const m = urlStr.match(/\/files\/([^?]+)/);
        const file = m && drive.files.get(m[1]);
        if (file?.appProperties?.kind === 'asset-thumb') {
          failedFirstThumb = true;
          return new Response(JSON.stringify({ error: { code: 503, message: 'Temporary Drive outage' } }), { status: 503 });
        }
      }
      return origRequest(url, init);
    };

    // Mobile Profile 2 (clean, no local originals): visit home BEFORE connecting (grid built pre-auth), then connect
    const pm = devMobile.page;
    await pm.click('.project-tabs [data-filter="all"]');
    await devMobile.connect({ auto: true, autoResources: false });
    await pm.click('#workspaceRefresh');
    await require('./helpers').showProjects(pm);
    await pm.locator('#projectChooser button.project-choice', { hasText: 'Каталог Смартфон' }).tap({ timeout: 15_000 });
    await pm.click('.project-tabs [data-filter="resource"]');
    await expect(card(pm, 'Коллекция')).toBeVisible({ timeout: 15_000 });

    // Verify folder preview thumbnails decode (including transient 503 auto-retry!)
    await expect.poll(async () => pm.evaluate(() => {
      const imgs = [...document.querySelectorAll('#projectGrid .ws-res-folder .folder-preview-cell img')];
      return imgs.length > 0 && imgs.every(im => im.complete && im.naturalWidth > 0 && im.naturalHeight > 0);
    }), { timeout: 15_000 }).toBe(true);
    expect(failedFirstThumb).toBe(true);

    // Tapping .ws-more opens ONLY context menu (does not navigate into folder)
    await card(pm, 'Коллекция').locator('.ws-more').tap();
    await expect(pm.locator('#workspaceMenu')).toBeVisible();
    await pm.locator('#workspaceMenu').getByRole('button', { name: 'Закрыть', exact: true }).tap();
    await expect(pm.locator('#resourceBreadcrumbs')).not.toContainText('Коллекция');

    // Vertical scroll drag gesture over folder tile must NOT accidentally open folder
    const folderBox = await card(pm, 'Коллекция').boundingBox();
    expect(folderBox).toBeTruthy();
    await pm.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y }));
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y + 40 }));
      el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y + 40 }));
      el.click();
    }, { x: folderBox.x + folderBox.width / 2, y: folderBox.y + folderBox.height / 2 });
    await expect(pm.locator('#resourceBreadcrumbs')).not.toContainText('Коллекция');

    // Single tap on folder NAME opens folder (grid mode)
    await card(pm, 'Коллекция').locator('.folder-name').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Коллекция');
    await expect(card(pm, 'Прозрачный.png')).toBeVisible();

    // Verify all 3 cloud thumbnails inside folder actually decoded (naturalWidth > 0)
    await expect.poll(async () => pm.evaluate(() => {
      const imgs = [...document.querySelectorAll('#projectGrid .ws-res-card .project-thumb img')];
      return imgs.length === 3 && imgs.every(im => im.complete && im.naturalWidth > 0 && im.naturalHeight > 0);
    }), { timeout: 15_000 }).toBe(true);
    await pm.locator('#resourceBreadcrumbs').scrollIntoViewIfNeeded();
    await captureC62(pm, captureDir, 'c622-mobile-library-folder');

    // Switch to list mode, go back to root via breadcrumbs, and open via single tap on folder preview
    await pm.locator('#libraryViewControls [data-library-view="list"]').tap();
    await pm.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).tap();
    await expect(card(pm, 'Коллекция')).toBeVisible();
    await card(pm, 'Коллекция').locator('.resource-folder-preview').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Коллекция');

    // Open nested folder "Иконки" via single tap on tile, verify nested decoded thumbnail, then go up via breadcrumb
    await card(pm, 'Иконки').locator('.folder-name').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Иконки');
    await expect.poll(async () => pm.evaluate(() => {
      const imgs = [...document.querySelectorAll('#projectGrid .ws-res-card .project-thumb img')];
      return imgs.length === 1 && imgs[0].complete && imgs[0].naturalWidth > 0;
    }), { timeout: 15_000 }).toBe(true);
    await pm.locator('#resourceBreadcrumbs .resource-bc-up').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).not.toContainText('Иконки');

    // Manual sorting inside folder on mobile (legacy resources without initial sortOrder)
    await pm.locator('#libraryViewControls [data-library-view="grid"]').tap();
    await pm.locator('#cardSort').selectOption('manual');
    const orderBefore = await pm.locator('#projectGrid .ws-res-card .project-title').allTextContents();
    expect(orderBefore.length).toBe(3);
    // Move first resource right twice -> moves to last position immediately without F5
    const movedName = orderBefore[0];
    await card(pm, movedName).locator('.ws-reorder-btn').nth(1).tap();
    await expect.poll(() => pm.locator('#projectGrid .ws-res-card .project-title').allTextContents()).toEqual([
      orderBefore[1], orderBefore[0], orderBefore[2],
    ]);
    await card(pm, movedName).locator('.ws-reorder-btn').nth(1).tap();
    const expectedOrder = [orderBefore[1], orderBefore[2], orderBefore[0]];
    await expect.poll(() => pm.locator('#projectGrid .ws-res-card .project-title').allTextContents()).toEqual(expectedOrder);

    // Reload mobile page -> manual order & folder navigation persist offline
    await pm.reload();
    await expect(pm.locator('#homeScreen')).toBeVisible();
    await require('./helpers').showProjects(pm);
    await pm.locator('#projectChooser button.project-choice', { hasText: 'Каталог Смартфон' }).tap();
    await pm.click('.project-tabs [data-filter="resource"]');
    await card(pm, 'Коллекция').locator('.folder-name').tap();
    await expect.poll(() => pm.locator('#projectGrid .ws-res-card .project-title').allTextContents()).toEqual(expectedOrder);

    // Reconnect Google Drive after reload (tokens are never persisted in storage), then open mobile editor picker
    await devMobile.connect({ auto: true, autoResources: false });
    await pm.setViewportSize({ width: 390, height: 844 });
    await pm.click('.project-tabs [data-filter="template"]');
    await pm.click('#createTemplateBtn');
    await pm.fill('#newDocTitle', 'Мобильный редактор К622');
    await pm.click('#confirmNewDoc');
    await expect(pm.locator('#app')).toBeVisible();

    await pm.locator('#mobilePrimary [data-mobile="assets"]').tap();
    await expect(pm.locator('#assetsPopover')).toBeVisible();
    // Tap "Коллекция" inside editor picker -> reflects manual sort order + decoded cloud thumbnails!
    await pm.locator('#assetsPopoverGrid .asset-pop-folder .folder-name', { hasText: 'Коллекция' }).tap();
    await expect(pm.locator('#assetsPopoverBreadcrumbs')).toContainText('Коллекция');
    await expect.poll(async () => pm.evaluate(() => {
      const imgs = [...document.querySelectorAll('#assetsPopoverGrid .assets-preview img')];
      return imgs.length === 3 && imgs.every(im => im.complete && im.naturalWidth > 0 && im.naturalHeight > 0);
    }), { timeout: 15_000 }).toBe(true);
    const pickerOrder = await pm.locator('#assetsPopoverGrid .assets-choice .assets-name').allTextContents();
    expect(pickerOrder).toEqual(expectedOrder);
    await captureC62(pm, captureDir, 'c622-mobile-editor-picker');

    // Tap nested folder inside picker
    await pm.locator('#assetsPopoverGrid .asset-pop-folder .folder-name', { hasText: 'Иконки' }).tap();
    await expect(pm.locator('#assetsPopoverBreadcrumbs')).toContainText('Иконки');
    await expect.poll(async () => pm.evaluate(() => {
      const imgs = [...document.querySelectorAll('#assetsPopoverGrid .assets-preview img')];
      return imgs.length === 1 && imgs[0].complete && imgs[0].naturalWidth > 0;
    }), { timeout: 15_000 }).toBe(true);

    // Go up to "Коллекция" via picker breadcrumb and tap "Прозрачный.png" -> inserts FULL 360x480 original (not 256px thumb)
    await pm.locator('#assetsPopoverBreadcrumbs button', { hasText: 'Коллекция' }).tap();
    await pm.locator('#assetsPopoverGrid .assets-choice', { hasText: 'Прозрачный.png' }).tap();
    await expect(pm.locator('#assetsPopover')).toBeHidden({ timeout: 15_000 });
    await expect.poll(async () => pm.evaluate(async () => {
      const req = indexedDB.open('kartochnaya_local_v1', 4);
      const db = await new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
      try {
        const docs = await new Promise((res, rej) => {
          const tx = db.transaction('docs', 'readonly');
          const r = tx.objectStore('docs').getAll();
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        const d = docs.find(x => x.title === 'Мобильный редактор К622');
        const el = d?.elements?.find(e => e.name === 'Прозрачный.png');
        if (!el?.imageSrc) return null;
        const im = new Image();
        im.src = el.imageSrc;
        await im.decode();
        return { w: im.naturalWidth, h: im.naturalHeight };
      } finally {
        db.close();
      }
    }), { timeout: 15_000 }).toEqual({ w: 360, h: 480 });

    // Sync manual sort back to Desktop Profile 1 and verify identical folder order
    await pd.locator('#resourceBreadcrumbs button', { hasText: 'Коллекция' }).click();
    await pd.locator('#cardSort').selectOption('manual');
    await expect.poll(async () => {
      await pd.click('#workspaceRefresh');
      return pd.locator('#projectGrid .ws-res-card .project-title').allTextContents();
    }, { timeout: 20_000, intervals: [600, 1000, 1500] }).toEqual(expectedOrder);
  } catch (err) {
    mobErr = err;
    throw err;
  } finally {
    const e1 = await devDesktop.close({ checkErrors: !mobErr });
    const e2 = await devMobile.close({ checkErrors: !mobErr });
    if (mobErr && (e1.length || e2.length)) console.error('Deferred C6.2.2 mobile errors:', [...e1, ...e2]);
  }
});

test('C6.2.3 • mobile All Projects mode (isMobile+hasTouch): folder tap, context menu, list mode, background refresh, explicit project', async ({ browser }) => {
  test.setTimeout(180_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const devDesktop = await createDevice(browser, drive, { account: { permissionId: 'c623-mob', displayName: 'Синхронизация К623' } });
  const devMobile = await createDevice(browser, drive, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    account: { permissionId: 'c623-mob', displayName: 'Синхронизация К623' },
  });

  let mobErr;
  try {
    const pd = devDesktop.page;
    await devDesktop.connect({ auto: true, autoResources: true });
    await createNamedProject(pd, drive, 'Туман');
    await pd.click('.project-tabs [data-filter="resource"]');

    // Folder "Логотипы" -> nested "Монограммы" + resources
    pd.once('dialog', d => d.accept('Логотипы'));
    await pd.click('#resourceNewFolder');
    await expect(card(pd, 'Логотипы')).toBeVisible();
    await card(pd, 'Логотипы').locator('.resource-folder-preview').click();
    await expect(pd.locator('#resourceBreadcrumbs')).toContainText('Логотипы');

    pd.once('dialog', d => d.accept('Монограммы'));
    await pd.click('#resourceNewFolder');
    await expect(card(pd, 'Монограммы')).toBeVisible();

    const logoPng = await generatePngBuffer(pd, { width: 280, height: 280, palette: ['#1d3557', '#457b9d'], title: 'LOGO', badge: '1', motif: 'logo' });
    const markPng = await generatePngBuffer(pd, { width: 260, height: 260, palette: ['#6a040f', '#dc2f02'], title: 'MARK', badge: '2', motif: 'logo' });
    const monoPng = await generatePngBuffer(pd, { width: 240, height: 240, palette: ['#2b2d42', '#8d99ae'], title: 'MONO', badge: 'SUB', motif: 'logo' });
    const shapePng = await generatePngBuffer(pd, { width: 300, height: 300, palette: ['#1b4332', '#52b788'], title: 'SHAPE', badge: 'SVG', motif: 'pattern' });

    await pd.locator('#resourceInput').setInputFiles([
      { name: 'Эмблема.png', mimeType: 'image/png', buffer: logoPng },
      { name: 'Знак.png', mimeType: 'image/png', buffer: markPng },
    ]);
    await expect(card(pd, 'Знак.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });

    await card(pd, 'Монограммы').locator('.resource-folder-preview').click();
    await expect(pd.locator('#resourceBreadcrumbs')).toContainText('Монограммы');
    await pd.locator('#resourceInput').setInputFiles([
      { name: 'Монограмма.png', mimeType: 'image/png', buffer: monoPng },
    ]);
    await expect(card(pd, 'Монограмма.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });

    // Root -> folder "Шейпы" + resource
    await pd.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).click();
    pd.once('dialog', d => d.accept('Шейпы'));
    await pd.click('#resourceNewFolder');
    await expect(card(pd, 'Шейпы')).toBeVisible();
    await card(pd, 'Шейпы').locator('.resource-folder-preview').click();
    await expect(pd.locator('#resourceBreadcrumbs')).toContainText('Шейпы');
    await pd.locator('#resourceInput').setInputFiles([
      { name: 'Шейп-круг.png', mimeType: 'image/png', buffer: shapePng },
    ]);
    await expect(card(pd, 'Шейп-круг.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });

    // Mobile Profile 2: remove default local "Мой проект" so no local project exists -> "Все проекты" active
    const pm = devMobile.page;
    await require('./helpers').showProjects(pm);
    await pm.locator('#projectChooser button.project-choice', { hasText: 'Мой проект' }).tap();
    await pm.locator('#projectDeleteBtn').tap();
    await expect(pm.locator('#workspaceDelete button', { hasText: 'Удалить проект' })).toBeEnabled({ timeout: 15_000 });
    await pm.locator('#workspaceDelete button', { hasText: 'Удалить проект' }).tap();
    await expect(pm.locator('#projectChooser button.project-choice', { hasText: 'Мой проект' })).toHaveCount(0, { timeout: 15_000 });

    await devMobile.connect({ auto: true, autoResources: false });
    await pm.click('#workspaceRefresh');
    await expect(pm.locator('#projectChooser button.project-choice', { hasText: 'Туман' })).toBeVisible({ timeout: 15_000 });
    await pm.click('#workspaceAllDocuments');
    await expect(pm.locator('#activeProjectName')).toHaveText('Все документы');

    // Open Resources tab while "Все проекты" is selected
    await pm.locator('.project-tabs [data-filter="resource"]').tap();
    await expect(pm.locator('#activeProjectName')).toHaveText('Все документы');
    await expect(card(pm, 'Логотипы')).toBeVisible({ timeout: 15_000 });
    await expect(card(pm, 'Шейпы')).toBeVisible();
    await expect(card(pm, 'Логотипы')).toContainText('3 шт.');
    await expect(card(pm, 'Шейпы')).toContainText('1 шт.');

    // Wait for folder preview thumbnails to decode
    await expect.poll(async () => pm.evaluate(() => {
      const imgs = [...document.querySelectorAll('#projectGrid .ws-res-folder .folder-preview-cell img')];
      return imgs.length >= 4 && imgs.every(im => im.complete && im.naturalWidth > 0 && im.naturalHeight > 0);
    }), { timeout: 15_000 }).toBe(true);

    // Tap "Логотипы" in grid mode -> breadcrumbs & folder contents update
    await card(pm, 'Логотипы').locator('.folder-name').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Логотипы');
    await expect(card(pm, 'Эмблема.png')).toBeVisible();
    await expect(card(pm, 'Знак.png')).toBeVisible();
    await expect(card(pm, 'Монограммы')).toBeVisible();

    // Open nested "Монограммы" -> navigate up
    await card(pm, 'Монограммы').locator('.folder-name').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Логотипы');
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Монограммы');
    await expect(card(pm, 'Монограмма.png')).toBeVisible();
    await pm.locator('#resourceBreadcrumbs .resource-bc-up').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Логотипы');
    await expect(pm.locator('#resourceBreadcrumbs')).not.toContainText('Монограммы');

    // Trigger repeated renderLibrary & background catalog refresh -> open folder must NOT reset
    await pm.evaluate(() => {
      window.dispatchEvent(new Event('resize'));
    });
    await pm.click('#workspaceRefresh');
    await expect(pm.locator('#workspaceRefresh')).toBeEnabled({ timeout: 15_000 });
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Логотипы');
    await expect(card(pm, 'Эмблема.png')).toBeVisible();

    // Return to root via breadcrumbs
    await pm.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).tap();
    await expect(pm.locator('#resourceBreadcrumbs')).not.toContainText('Логотипы');
    await expect(card(pm, 'Логотипы')).toBeVisible();
    await expect(card(pm, 'Шейпы')).toBeVisible();

    // Open "Шейпы" via context menu -> "Открыть"
    await card(pm, 'Шейпы').locator('.ws-more').tap();
    await expect(pm.locator('#workspaceMenu')).toBeVisible();
    await pm.locator('#workspaceMenu').getByRole('button', { name: 'Открыть', exact: true }).tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Шейпы');
    await expect(card(pm, 'Шейп-круг.png')).toBeVisible();

    // Return to root, switch to list mode, repeat tap + context menu navigation
    await pm.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).tap();
    await pm.locator('#libraryViewControls [data-library-view="list"]').tap();
    await expect(card(pm, 'Логотипы')).toBeVisible();

    await card(pm, 'Логотипы').locator('.resource-folder-preview').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Логотипы');
    await expect(card(pm, 'Эмблема.png')).toBeVisible();

    await pm.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).tap();
    await card(pm, 'Шейпы').locator('.ws-more').tap();
    await expect(pm.locator('#workspaceMenu')).toBeVisible();
    await pm.locator('#workspaceMenu').getByRole('button', { name: 'Открыть', exact: true }).tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Шейпы');
    await expect(card(pm, 'Шейп-круг.png')).toBeVisible();

    // Repeat after explicitly selecting project "Туман"
    await require('./helpers').showProjects(pm);
    await pm.locator('#projectChooser button.project-choice', { hasText: 'Туман' }).tap();
    await pm.locator('.project-tabs [data-filter="resource"]').tap();
    await expect(pm.locator('#activeProjectName')).toHaveText('Туман');
    await pm.locator('#libraryViewControls [data-library-view="grid"]').tap();
    await card(pm, 'Логотипы').locator('.folder-name').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Логотипы');
    await card(pm, 'Монограммы').locator('.folder-name').tap();
    await expect(pm.locator('#resourceBreadcrumbs')).toContainText('Монограммы');
    await expect(card(pm, 'Монограмма.png')).toBeVisible();
  } catch (err) {
    mobErr = err;
    throw err;
  } finally {
    const e1 = await devDesktop.close({ checkErrors: !mobErr });
    const e2 = await devMobile.close({ checkErrors: !mobErr });
    if (mobErr && (e1.length || e2.length)) console.error('Deferred C6.2.3 mobile errors:', [...e1, ...e2]);
  }
});

test('C6.2.3 • desktop & multi-project All Projects safety: navigation, project switching, no accidental cross-project mutation', async ({ browser }) => {
  test.setTimeout(180_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const dev1 = await createDevice(browser, drive, { account: { permissionId: 'c623-multi', displayName: 'Студия К623' } });
  const dev2 = await createDevice(browser, drive, { account: { permissionId: 'c623-multi', displayName: 'Студия К623' } });

  let err;
  try {
    const p1 = dev1.page;
    await dev1.connect({ auto: true, autoResources: true });

    const alphaPng = await generatePngBuffer(p1, { width: 220, height: 220, palette: ['#264653', '#2a9d8f'], title: 'ALPHA', badge: 'A' });
    const betaPng = await generatePngBuffer(p1, { width: 220, height: 220, palette: ['#7f4f24', '#b08968'], title: 'BETA', badge: 'B' });
    const extraPng = await generatePngBuffer(p1, { width: 200, height: 200, palette: ['#3a0ca3', '#7209b7'], title: 'EXTRA', badge: 'X' });

    await createNamedProject(p1, drive, 'Проект Альфа');
    await p1.click('.project-tabs [data-filter="resource"]');
    p1.once('dialog', d => d.accept('Альфа-папка'));
    await p1.click('#resourceNewFolder');
    await expect(card(p1, 'Альфа-папка')).toBeVisible();
    await card(p1, 'Альфа-папка').locator('.resource-folder-preview').click();
    await p1.locator('#resourceInput').setInputFiles([{ name: 'alpha.png', mimeType: 'image/png', buffer: alphaPng }]);
    await expect(card(p1, 'alpha.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });

    await createNamedProject(p1, drive, 'Проект Бета');
    await p1.click('.project-tabs [data-filter="resource"]');
    p1.once('dialog', d => d.accept('Бета-папка'));
    await p1.click('#resourceNewFolder');
    await expect(card(p1, 'Бета-папка')).toBeVisible();
    await card(p1, 'Бета-папка').locator('.resource-folder-preview').click();
    await p1.locator('#resourceInput').setInputFiles([{ name: 'beta.png', mimeType: 'image/png', buffer: betaPng }]);
    await expect(card(p1, 'beta.png').locator('.ws-status')).toHaveAttribute('title', /устройстве и в облаке/i, { timeout: 15_000 });

    // Profile 2 (desktop): remove default local "Мой проект", connect Drive, stay in "Все проекты"
    const p2 = dev2.page;
    await require('./helpers').showProjects(p2);
    await p2.locator('#projectChooser button.project-choice', { hasText: 'Мой проект' }).click();
    await p2.click('#projectDeleteBtn');
    await expect(p2.locator('#workspaceDelete button', { hasText: 'Удалить проект' })).toBeEnabled({ timeout: 15_000 });
    await p2.locator('#workspaceDelete button', { hasText: 'Удалить проект' }).click();
    await expect(p2.locator('#projectChooser button.project-choice', { hasText: 'Мой проект' })).toHaveCount(0, { timeout: 15_000 });

    await dev2.connect({ auto: true, autoResources: false });
    await p2.click('#workspaceRefresh');
    await expect(p2.locator('#projectChooser button.project-choice', { hasText: 'Проект Альфа' })).toBeVisible({ timeout: 15_000 });
    await expect(p2.locator('#projectChooser button.project-choice', { hasText: 'Проект Бета' })).toBeVisible();
    await expect(p2.locator('#workspaceAllDocuments')).toBeVisible();

    // Open Resources in "Все проекты" mode: resolve whichever cloud project is first (UUID-ordered)
    const firstChipName = (await p2.locator('#projectChooser button.project-choice .project-choice-name').first().innerText()).trim();
    const firstIsAlpha = firstChipName === 'Проект Альфа';
    expect(firstIsAlpha || firstChipName === 'Проект Бета').toBe(true);
    const firstProj = firstIsAlpha
      ? { name: 'Проект Альфа', folder: 'Альфа-папка', asset: 'alpha.png' }
      : { name: 'Проект Бета', folder: 'Бета-папка', asset: 'beta.png' };
    const otherProj = firstIsAlpha
      ? { name: 'Проект Бета', folder: 'Бета-папка', asset: 'beta.png' }
      : { name: 'Проект Альфа', folder: 'Альфа-папка', asset: 'alpha.png' };

    await p2.click('#workspaceAllDocuments');
    await p2.click('.project-tabs [data-filter="resource"]');
    await expect(card(p2, firstProj.folder)).toBeVisible({ timeout: 15_000 });
    await card(p2, firstProj.folder).locator('.resource-folder-preview').click();
    await expect(p2.locator('#resourceBreadcrumbs')).toContainText(firstProj.folder);
    await expect(card(p2, firstProj.asset)).toBeVisible();
    await p2.click('#workspaceRefresh');
    await expect(p2.locator('#workspaceRefresh')).toBeEnabled({ timeout: 15_000 });
    await expect(p2.locator('#resourceBreadcrumbs')).toContainText(firstProj.folder);

    // Multi-project All Projects safety: createFolder & upload must NOT mutate any project when no single project is selected
    let promptSeen = false;
    const onDialog = d => { promptSeen = true; d.dismiss(); };
    p2.on('dialog', onDialog);
    await p2.click('#resourceNewFolder');
    p2.off('dialog', onDialog);
    expect(promptSeen).toBe(false);
    await expect(p2.locator('#toast')).toContainText(/выбери проект/i);

    await p2.locator('#resourceInput').setInputFiles([{ name: 'extra.png', mimeType: 'image/png', buffer: extraPng }]);
    await expect(card(p2, 'extra.png')).toHaveCount(0);

    // Switch explicitly to the other project -> folder resets to root & navigates cleanly, then switch back to the first project
    await require('./helpers').showProjects(p2);
    await p2.locator('#projectChooser button.project-choice', { hasText: otherProj.name }).click();
    await p2.click('.project-tabs [data-filter="resource"]');
    await expect(p2.locator('#resourceBreadcrumbs')).not.toContainText(firstProj.folder);
    await expect(card(p2, otherProj.folder)).toBeVisible();
    await expect(card(p2, 'extra.png')).toHaveCount(0);
    await card(p2, otherProj.folder).locator('.resource-folder-preview').click();
    await expect(p2.locator('#resourceBreadcrumbs')).toContainText(otherProj.folder);
    await expect(card(p2, otherProj.asset)).toBeVisible();

    await require('./helpers').showProjects(p2);
    await p2.locator('#projectChooser button.project-choice', { hasText: firstProj.name }).click();
    await p2.click('.project-tabs [data-filter="resource"]');
    await expect(p2.locator('#resourceBreadcrumbs')).not.toContainText(otherProj.folder);
    await expect(card(p2, firstProj.folder)).toBeVisible();
    await expect(card(p2, 'extra.png')).toHaveCount(0);
  } catch (e) {
    err = e;
    throw e;
  } finally {
    const e1 = await dev1.close({ checkErrors: !err });
    const e2 = await dev2.close({ checkErrors: !err });
    if (err && (e1.length || e2.length)) console.error('Deferred C6.2.3 multi-project errors:', [...e1, ...e2]);
  }
});
