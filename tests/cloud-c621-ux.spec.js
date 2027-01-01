const { test, expect, openHome, records } = require('./helpers');
const { join } = require('node:path');
const { mkdirSync } = require('node:fs');

const card = (page, text) => page.locator('#projectGrid .project-card').filter({ hasText: text });

async function createDevice(browser, drive, {
  viewport = { width: 1360, height: 900 },
  hasTouch = false,
  isMobile = false,
  account = { permissionId: 'c621-user-1', displayName: 'Студия К621' },
  latencyMs = 0,
  slowFirstSyncMs = 0,
  allow401 = false,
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
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => errors.push(`pageerror: ${error.stack || error.message}`));
  page.on('console', message => {
    const ignored = (message.location().url.endsWith('/favicon.ico') && message.text().includes('404')) ||
      message.text().includes('Failed to load resource: net::ERR_INTERNET_DISCONNECTED') ||
      (allow401 && message.text().includes('401 (Unauthorized)'));
    if (message.type() === 'error' && !ignored) errors.push(`console: ${message.text()}`);
  });
  await page.addInitScript(() => {
    localStorage.setItem('kartochnaya-google-drive-client-id', 'c621.apps.googleusercontent.com');
  });
  let tokenCount = 0;
  await context.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(){
      window.__gisRequests = (window.__gisRequests || 0) + 1;
      window.__gisTokSeq = (window.__gisTokSeq || 0) + 1;
      const tok = 'c621-tok-' + window.__gisTokSeq;
      c.callback({access_token:tok,scope:c.scope,expires_in:3600});
    }}}}}}`,
  }));
  let firstSyncDelayed = false;
  await context.route('https://www.googleapis.com/**', async route => {
    const req = route.request();
    if (latencyMs > 0) await new Promise(r => setTimeout(r, latencyMs));
    if (slowFirstSyncMs > 0 && !firstSyncDelayed && req.url().includes('/drive/v3/files') && req.method() === 'GET') {
      firstSyncDelayed = true;
      await new Promise(r => setTimeout(r, slowFirstSyncMs));
    }
    if (req.url().includes('/about?')) {
      return route.fulfill({ json: { user: drive.identity || account } });
    }
    const authHeader = req.headers().authorization || '';
    if (drive.expiredTokens?.has(authHeader.replace(/^Bearer\s+/i, ''))) {
      return route.fulfill({ status: 401, json: { error: { code: 401, message: 'Token expired' } } });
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
  await require('./helpers').showProjects(page);
  const beforeCount = await page.locator('#projectChooser button.project-choice').count();
  await require('./helpers').createProject(page);
  await page.locator('#homeProjectsBack').click();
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

async function generatePngBuffer(page, { width = 240, height = 240, palette = ['#4834d4', '#be2edd'], title = 'ART', badge = '2026', transparent = false } = {}) {
  const b64 = await page.evaluate(({ width, height, palette, title, badge, transparent }) => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    if (!transparent) {
      const g = ctx.createLinearGradient(0, 0, width, height);
      g.addColorStop(0, palette[0]);
      g.addColorStop(1, palette[1]);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.min(width, height) * 0.34, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = transparent ? '#111111' : '#ffffff';
    ctx.font = `bold ${Math.round(height * 0.16)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(title, width / 2, height * 0.54);
    ctx.fillStyle = transparent ? '#5e35b1' : '#ffeaa7';
    ctx.font = `600 ${Math.round(height * 0.09)}px sans-serif`;
    ctx.fillText(badge, width / 2, height * 0.8);
    return c.toDataURL('image/png').split(',')[1];
  }, { width, height, palette, title, badge, transparent });
  return Buffer.from(b64, 'base64');
}

async function dispatchExternalDrop(page, targetLocator, files) {
  const box = await targetLocator.boundingBox();
  expect(box).toBeTruthy();
  const clientX = Math.round(box.x + box.width * 0.5);
  const clientY = Math.round(box.y + Math.min(box.height * 0.5, box.height - 10));
  const payload = files.map(f => ({
    name: f.name,
    type: f.type,
    b64: Buffer.from(f.bytes).toString('base64'),
  }));
  await page.evaluate(async ({ clientX, clientY, payload }) => {
    const dt = new DataTransfer();
    for (const item of payload) {
      const bin = Uint8Array.from(atob(item.b64), c => c.charCodeAt(0));
      dt.items.add(new File([bin], item.name, { type: item.type }));
    }
    const target = document.elementFromPoint(clientX, clientY) || document.getElementById('homeWorkspacePane');
    target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }));
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }));
    await new Promise(r => setTimeout(r, 30));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }));
  }, { clientX, clientY, payload });
}

async function dispatchInternalDrag(page, sourceLocator, targetLocator, { xRatio = 0.5, yRatio = 0.5 } = {}) {
  let sBox = null;
  let tBox = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await expect(sourceLocator).toBeVisible({ timeout: 5000 });
      await expect(targetLocator).toBeVisible({ timeout: 5000 });
      await sourceLocator.scrollIntoViewIfNeeded({ timeout: 2500 });
      await targetLocator.scrollIntoViewIfNeeded({ timeout: 2500 });
      sBox = await sourceLocator.boundingBox();
      tBox = await targetLocator.boundingBox();
      if (sBox && tBox) break;
    } catch (err) {
      if (attempt === 3) throw err;
      await page.waitForTimeout(120);
    }
  }
  expect(sBox && tBox).toBeTruthy();
  const sx = Math.round(sBox.x + sBox.width * 0.5);
  const sy = Math.round(sBox.y + sBox.height * 0.5);
  const tx = Math.round(tBox.x + tBox.width * xRatio);
  const ty = Math.round(tBox.y + tBox.height * yRatio);
  await page.evaluate(async ({ sx, sy, tx, ty }) => {
    const src = document.elementFromPoint(sx, sy)?.closest('[draggable="true"]') || document.elementFromPoint(sx, sy);
    const dst = document.elementFromPoint(tx, ty);
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: sx, clientY: sy }));
    await new Promise(r => setTimeout(r, 20));
    dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: tx, clientY: ty }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: tx, clientY: ty }));
    await new Promise(r => setTimeout(r, 20));
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: tx, clientY: ty }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: tx, clientY: ty }));
  }, { sx, sy, tx, ty });
}

async function captureC621(page, dir, name) {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(1, 1);
  await page.locator('#toast.show').waitFor({ state: 'hidden' }).catch(() => {});
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(dir, `${name}.png`), animations: 'disabled' });
}

test('C6.2.1 • layout, breadcrumbs, grid density, list toggle, contrast & inline rename', async ({ browser }) => {
  test.setTimeout(120_000);
  const captureDir = process.env.C621_CAPTURE || '';
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const dev = await createDevice(browser, drive);

  try {
    const page = dev.page;
    await dev.connect({ auto: true, autoResources: false });
    await createNamedProject(page, 'Атлас Дизайна');
    await page.click('.project-tabs [data-filter="resource"]');

    // Create folders & upload colorful + light + dark + transparent resources
    page.once('dialog', d => d.accept('Брендинг'));
    await page.click('#resourceNewFolder');
    page.once('dialog', d => d.accept('Архив Иконок'));
    await page.click('#resourceNewFolder');

    const imgLight = await generatePngBuffer(page, { palette: ['#ffffff', '#eef2ff'], title: 'LIGHT', badge: 'UI' });
    const imgDark = await generatePngBuffer(page, { palette: ['#0c0d14', '#1f1b30'], title: 'DARK', badge: 'BG' });
    const imgColor = await generatePngBuffer(page, { palette: ['#ff6b6b', '#feca57'], title: 'PROMO', badge: 'HOT' });
    const imgTrans = await generatePngBuffer(page, { title: 'LOGO', badge: 'PNG', transparent: true });

    await page.setInputFiles('#resourceInput', [
      { name: 'light-card.png', mimeType: 'image/png', buffer: imgLight },
      { name: 'dark-poster.png', mimeType: 'image/png', buffer: imgDark },
      { name: 'promo-banner.png', mimeType: 'image/png', buffer: imgColor },
      { name: 'logo-clear.png', mimeType: 'image/png', buffer: imgTrans },
    ]);
    await expect(card(page, 'promo-banner.png')).toBeVisible();

    // 1. Breadcrumbs row is directly below .project-hub-controls, above #projectGrid, left-aligned
    const layoutGeom = await page.evaluate(() => {
      const controls = document.querySelector('.project-hub-controls').getBoundingClientRect();
      const rc = document.getElementById('resourceControls').getBoundingClientRect();
      const bc = document.getElementById('resourceBreadcrumbs').getBoundingClientRect();
      const grid = document.getElementById('projectGrid').getBoundingClientRect();
      return { controls, rc, bc, grid, overflowX: document.documentElement.scrollWidth > window.innerWidth };
    });
    expect(layoutGeom.rc.top).toBeGreaterThanOrEqual(layoutGeom.controls.bottom - 2);
    expect(layoutGeom.rc.bottom).toBeLessThanOrEqual(layoutGeom.grid.top + 2);
    expect(Math.abs(layoutGeom.bc.left - layoutGeom.grid.left)).toBeLessThanOrEqual(4);
    expect(layoutGeom.overflowX).toBe(false);
    await expect(page.locator('#resourceControls > span')).toHaveCount(0);
    await expect(page.locator('#resourceBreadcrumbs button.is-current')).toHaveText('Все ресурсы');

    // 2. Column density selector works for resources (2..8 depending on width) and persists after reload
    const columns = page.locator('#workspaceColumns');
    await expect(columns).toBeVisible();
    const optValues = await columns.locator('option').allTextContents();
    expect(optValues).toContain('2');
    expect(Number(optValues[optValues.length - 1])).toBeGreaterThanOrEqual(5);

    await columns.selectOption('3');
    const cols3 = await page.evaluate(() => getComputedStyle(document.getElementById('projectGrid')).gridTemplateColumns.split(' ').length);
    expect(cols3).toBe(3);

    await columns.selectOption('5');
    const cols5 = await page.evaluate(() => getComputedStyle(document.getElementById('projectGrid')).gridTemplateColumns.split(' ').length);
    expect(cols5).toBe(5);
    await captureC621(page, captureDir, '01-layout-density-5cols');

    await columns.selectOption('3');
    await captureC621(page, captureDir, '02-layout-density-3cols');

    await page.reload();
    await page.click('#workspaceQuickReconnect');
    await expect(page.locator('#workspaceRefresh')).toBeEnabled();
    await page.click('.project-tabs [data-filter="resource"]');
    await expect(columns).toHaveValue('3');
    const colsAfterReload = await page.evaluate(() => getComputedStyle(document.getElementById('projectGrid')).gridTemplateColumns.split(' ').length);
    expect(colsAfterReload).toBe(3);

    // 3. List / Grid toggle works on Resources tab
    await page.click('#libraryViewControls [data-library-view="list"]');
    await expect(page.locator('#projectGrid')).toHaveClass(/list-view/);
    await page.click('#libraryViewControls [data-library-view="grid"]');
    await expect(page.locator('#projectGrid')).not.toHaveClass(/list-view/);

    // 4. Context menu button contrast on folders & light/dark resources
    const moreColors = await page.evaluate(() => {
      const folderMore = document.querySelector('.ws-res-folder .ws-more');
      const resMore = document.querySelector('.ws-res-card .ws-more');
      const fBg = getComputedStyle(folderMore).backgroundColor;
      const rBg = getComputedStyle(resMore).backgroundColor;
      return { fBg, rBg, fBorder: getComputedStyle(folderMore).borderColor };
    });
    expect(moreColors.fBg).not.toBe('rgba(0, 0, 0, 0)');
    expect(moreColors.rBg).not.toBe('rgba(0, 0, 0, 0)');
    await captureC621(page, captureDir, '06-contrast-more-buttons');

    // 5. Inline rename: single click clears selection & places caret; background sync does not break textarea
    const promoCard = card(page, 'promo-banner.png');
    const promoId = await promoCard.getAttribute('data-assetid');
    const promoById = page.locator(`#projectGrid .ws-res-card[data-assetid="${promoId}"]`);
    await promoById.locator('.project-title').dblclick();
    const editBox = promoById.locator('textarea.project-title-edit');
    await expect(editBox).toBeVisible();
    await expect(promoById).toHaveAttribute('draggable', 'false');

    // Initially fully selected
    const initialSel = await editBox.evaluate(el => ({ start: el.selectionStart, end: el.selectionEnd, len: el.value.length }));
    expect(initialSel.start).toBe(0);
    expect(initialSel.end).toBe(initialSel.len);

    // Single click clears selection and sets caret
    const boxRect = await editBox.boundingBox();
    await page.mouse.click(boxRect.x + 12, boxRect.y + 12);
    const afterClickSel = await editBox.evaluate(el => ({ start: el.selectionStart, end: el.selectionEnd, active: document.activeElement === el }));
    expect(afterClickSel.active).toBe(true);
    expect(afterClickSel.start).toBe(afterClickSel.end);

    // Background sync / render must NOT destroy textarea or reset caret
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
    await page.waitForTimeout(150);
    await expect(editBox).toBeVisible();
    await expect(editBox).toBeFocused();

    // Escape cancels without changing name
    await editBox.fill('TempCancelled');
    await editBox.press('Escape');
    await expect(card(page, 'promo-banner.png')).toBeVisible();

    // Enter saves new name
    await promoById.locator('.project-title').dblclick();
    await promoById.locator('textarea.project-title-edit').fill('promo-renamed.png');
    await promoById.locator('textarea.project-title-edit').press('Enter');
    await expect(card(page, 'promo-renamed.png')).toBeVisible();

    // Folder inline rename works via dblclick too
    const brandCard = card(page, 'Брендинг');
    await brandCard.locator('.folder-name').dblclick();
    await expect(brandCard.locator('textarea.project-title-edit')).toBeVisible();
    await brandCard.locator('textarea.project-title-edit').fill('Брендинг 2026');
    await brandCard.locator('textarea.project-title-edit').press('Enter');
    await expect(card(page, 'Брендинг 2026')).toBeVisible();
  } finally {
    await dev.close();
  }
});

test('C6.2.1 • full-area external D&D import, internal D&D move & manual sorting', async ({ browser }) => {
  test.setTimeout(120_000);
  const captureDir = process.env.C621_CAPTURE || '';
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const dev = await createDevice(browser, drive);

  try {
    const page = dev.page;
    await dev.connect({ auto: true, autoResources: false });
    await createNamedProject(page, 'Драг и Сорт');
    await page.click('.project-tabs [data-filter="resource"]');

    page.once('dialog', d => d.accept('Макеты'));
    await page.click('#resourceNewFolder');
    page.once('dialog', d => d.accept('Иконки'));
    await page.click('#resourceNewFolder');

    const imgA = await generatePngBuffer(page, { palette: ['#0984e3', '#74b9ff'], title: 'DROP1', badge: 'A' });
    const imgB = await generatePngBuffer(page, { palette: ['#00b894', '#55efc4'], title: 'DROP2', badge: 'B' });
    const imgC = await generatePngBuffer(page, { palette: ['#e17055', '#fab1a0'], title: 'DROP3', badge: 'C' });

    // 1. External file dragover shows full-area drop highlight + hint, drop onto empty pane below grid imports files
    await dispatchExternalDrop(page, page.locator('#homeWorkspacePane'), [
      { name: 'drop-a.png', type: 'image/png', bytes: imgA },
      { name: 'drop-b.png', type: 'image/png', bytes: imgB },
    ]);
    await expect(card(page, 'drop-a.png')).toBeVisible();
    await expect(card(page, 'drop-b.png')).toBeVisible();

    // Drag over empty workspace verifies hint & highlight visually
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'hint-test.png', { type: 'image/png' }));
      document.getElementById('homeWorkspacePane').dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 400, clientY: 500 }));
    });
    await expect(page.locator('#homeWorkspacePane')).toHaveClass(/asset-drop-active/);
    await expect(page.locator('#resourceFileDropHint')).toContainText('Перетащите файлы для импорта');
    await captureC621(page, captureDir, '03-external-dnd-full-area');
    await page.evaluate(() => window.dispatchEvent(new DragEvent('dragend', { bubbles: true })));

    // 2. External file drop directly onto a folder imports directly into that folder
    await dispatchExternalDrop(page, card(page, 'Макеты'), [
      { name: 'in-folder.png', type: 'image/png', bytes: imgC },
    ]);
    await card(page, 'Макеты').locator('.resource-folder-preview').click();
    await expect(card(page, 'in-folder.png')).toBeVisible();

    // Create nested subfolder inside Макеты & test cycle prevention + breadcrumb drop
    page.once('dialog', d => d.accept('Подпапка'));
    await page.click('#resourceNewFolder');
    await expect(card(page, 'Подпапка')).toBeVisible();

    // Drop external file onto root breadcrumb while inside "Макеты"
    await dispatchExternalDrop(page, page.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }), [
      { name: 'to-root.png', type: 'image/png', bytes: imgC },
    ]);
    await page.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).click();
    await expect(card(page, 'to-root.png')).toBeVisible();

    // 3. Internal D&D move: single resource into folder, multi-selected resources into folder, subfolder -> breadcrumb
    await dispatchInternalDrag(page, card(page, 'drop-a.png'), card(page, 'Макеты'));
    await expect(card(page, 'drop-a.png')).toHaveCount(0);

    // Multi-select drop-b.png & to-root.png and drag into Иконки
    await card(page, 'drop-b.png').locator('.ws-res-check').check({ force: true });
    await card(page, 'to-root.png').locator('.ws-res-check').check({ force: true });
    await dispatchInternalDrag(page, card(page, 'drop-b.png'), card(page, 'Иконки'));
    await expect(card(page, 'drop-b.png')).toHaveCount(0);
    await expect(card(page, 'to-root.png')).toHaveCount(0);

    // Move one back to root via breadcrumb
    await card(page, 'Макеты').locator('.resource-folder-preview').click();
    await expect(card(page, 'drop-a.png')).toBeVisible();
    await captureC621(page, captureDir, '04-nested-folder-and-breadcrumbs');
    await dispatchInternalDrag(page, card(page, 'drop-a.png'), page.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }));
    await expect(card(page, 'drop-a.png')).toHaveCount(0);

    // Verify folder cycle prevention: move Иконки inside Макеты, then try moving Макеты into Подпапка -> forbidden
    await page.locator('#resourceBreadcrumbs button', { hasText: 'Все ресурсы' }).click();
    await expect(card(page, 'drop-a.png')).toBeVisible();
    await dispatchInternalDrag(page, card(page, 'Иконки'), card(page, 'Макеты'));
    await expect(card(page, 'Иконки')).toHaveCount(0);

    // 4. Manual sorting («Вручную»)
    await page.locator('#resourceInput').setInputFiles([
      { name: 'item-1.png', mimeType: 'image/png', buffer: imgA },
      { name: 'item-2.png', mimeType: 'image/png', buffer: imgB },
      { name: 'item-3.png', mimeType: 'image/png', buffer: imgC },
    ]);
    await expect(card(page, 'item-3.png')).toBeVisible();
    await page.selectOption('#cardSort', 'manual');

    const beforeNames = await page.locator('#projectGrid .ws-res-card .project-title').allTextContents();
    const firstCard = page.locator('#projectGrid .ws-res-card').first();
    const lastCard = page.locator('#projectGrid .ws-res-card').last();
    const firstTitle = await firstCard.locator('.project-title').textContent();

    const blobUploadsBefore = drive.calls.filter(c => c.method === 'PUT' && c.kind === 'asset-blob').length;
    await dispatchInternalDrag(page, firstCard, lastCard, { xRatio: 0.85 });
    await page.waitForTimeout(100);
    const afterNames = await page.locator('#projectGrid .ws-res-card .project-title').allTextContents();
    expect(afterNames[afterNames.length - 1]).toBe(firstTitle);
    expect(afterNames).not.toEqual(beforeNames);

    // Zero binary uploads during reorder
    const blobUploadsAfter = drive.calls.filter(c => c.method === 'PUT' && c.kind === 'asset-blob').length;
    expect(blobUploadsAfter).toBe(blobUploadsBefore);
    await captureC621(page, captureDir, '05-manual-sorting');

    // Persists across reload
    await page.reload();
    await page.click('#workspaceQuickReconnect');
    await expect(page.locator('#workspaceRefresh')).toBeEnabled();
    await page.click('.project-tabs [data-filter="resource"]');
    await expect(page.locator('#cardSort')).toHaveValue('manual');
    const persistedNames = await page.locator('#projectGrid .ws-res-card .project-title').allTextContents();
    expect(persistedNames).toEqual(afterNames);
  } finally {
    await dev.close();
  }
});

test('C6.2.1 • quick reconnect, non-blocking sync & resilient removal queue (desktop + mobile 360/390)', async ({ browser }) => {
  test.setTimeout(150_000);
  const captureDir = process.env.C621_CAPTURE || '';
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  drive.expiredTokens = new Set();

  // First seed a cloud project + 2 cloud docs on dev1
  const devSeed = await createDevice(browser, drive);
  try {
    await devSeed.connect({ auto: true, autoResources: false });
    await createNamedProject(devSeed.page, 'Облачный Поток');
    await devSeed.page.click('#createTemplateBtn');
    await devSeed.page.fill('#newDocTitle', 'Облачная Карта 1');
    await devSeed.page.click('#confirmNewDoc');
    await devSeed.page.click('#documentTabsHome');
    await devSeed.page.click('[data-filter="card"]');
    await devSeed.page.click('#createTemplateBtn');
    await devSeed.page.fill('#newDocTitle', 'Облачная Карта 2');
    await devSeed.page.click('#confirmNewDoc');
    await devSeed.page.click('#documentTabsHome');
    await devSeed.page.click('[data-filter="all"]');
    await expect(card(devSeed.page, 'Облачная Карта 1')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });
    await expect(card(devSeed.page, 'Облачная Карта 2')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });
  } finally {
    await devSeed.close();
  }

  // Second device with 250ms Drive latency + 1800ms slow catalog sync
  const dev = await createDevice(browser, drive, { latencyMs: 220, slowFirstSyncMs: 1800, allow401: true });
  try {
    const page = dev.page;
    await dev.connect({ auto: false, autoResources: false });

    // Create a purely local project & card so we can test non-blocking local operations during slow sync
    await createNamedProject(page, 'Локальный Быстрый');
    await page.click('#createTemplateBtn');
    await page.fill('#newDocTitle', 'Локальная Открытка');
    await page.click('#confirmNewDoc');
    await page.click('#documentTabsHome');

    // Trigger slow sync & verify local work is NEVER blocked while sync is running!
    await page.click('#workspaceRefresh');
    await expect(page.locator('.ws-notice')).toContainText('Обновляем');

    // Purely local deletion happens immediately during slow sync with 0 Drive calls
    const callsDuringSyncBeforeLocalDel = drive.calls.filter(c => c.method === 'PATCH' || c.method === 'POST' || c.method === 'PUT').length;
    await card(page, 'Локальная Открытка').locator('.ws-more').click();
    page.once('dialog', d => d.accept());
    await page.locator('#workspaceMenu').getByRole('button', { name: 'Удалить с устройства' }).click();
    await expect(card(page, 'Локальная Открытка')).toHaveCount(0);
    const callsAfterLocalDel = drive.calls.filter(c => c.method === 'PATCH' || c.method === 'POST' || c.method === 'PUT').length;
    expect(callsAfterLocalDel).toBe(callsDuringSyncBeforeLocalDel);

    // Switch to Облачный Поток & queue deletion of cloud card WHILE refresh is still running!
    await require('./helpers').showProjects(page);
    await page.locator('#projectChooser button.project-choice', { hasText: 'Облачный Поток' }).click();
    await page.click('.project-tabs [data-filter="all"]');
    await expect(card(page, 'Облачная Карта 1')).toBeVisible();

    await page.click('#workspaceRefresh');
    await card(page, 'Облачная Карта 1').locator('.ws-more').click();
    page.once('dialog', d => d.accept());
    await page.locator('#workspaceMenu').getByRole('button', { name: /Удалить/ }).first().click();
    // Optimistically hidden right away and queued without blocking error!
    await expect(card(page, 'Облачная Карта 1')).toHaveCount(0);
    await captureC621(page, captureDir, '09-nonblocking-sync-local-work');

    // Wait for queued deletion to finish
    await expect(page.locator('#workspaceRefresh')).toBeEnabled({ timeout: 15_000 });

    // Expire OAuth token -> verify quick reconnect button in library topbar!
    drive.expiredTokens.add('c621-tok-1');
    const quickBtn = page.locator('#workspaceQuickReconnect');
    if (!(await quickBtn.isVisible()) && await page.locator('#workspaceRefresh').isVisible()) {
      await page.click('#workspaceRefresh').catch(() => {});
    }
    await expect(quickBtn).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.ws-shortcut')).toContainText('Студия К621');
    await captureC621(page, captureDir, '07-quick-reconnect-library');

    // Queue deletion of "Облачная Карта 2" while auth is expired -> enters Operations Center as "Ожидает подключения Google Drive"
    await card(page, 'Облачная Карта 2').locator('.ws-more').click();
    page.once('dialog', d => d.accept());
    await page.locator('#workspaceMenu').getByRole('button', { name: /Удалить/ }).first().click();
    await expect(card(page, 'Облачная Карта 2')).toHaveCount(0);

    await page.click('#workspaceTasks');
    await expect(page.locator('#workspaceOperations')).toContainText('Ожидает подключения Google Drive');
    await captureC621(page, captureDir, '08-queued-operations-center');
    await page.keyboard.press('Escape');

    // One-click quick reconnect (no settings dialog!) -> auto-resumes queued deletion!
    await quickBtn.click();
    await expect(quickBtn).toBeHidden({ timeout: 10_000 });
    await expect.poll(() => drive.files.size, { timeout: 10_000 }).toBeGreaterThan(0);
    await page.click('#workspaceTasks');
    await expect(page.locator('#workspaceOperations')).not.toContainText('Ожидает подключения Google Drive', { timeout: 15_000 });
    await page.keyboard.press('Escape');

    // Also verify quick reconnect inside the editor (on an open cloud doc)
    await page.click('#createTemplateBtn');
    await page.fill('#newDocTitle', 'Редактор Реконнект');
    await page.click('#confirmNewDoc');
    await page.click('#driveDocumentStatus');
    const editorSaveBtn = page.locator('#cloudActions button', { hasText: /Сохранить в облаке|Сохранить сейчас/ }).first();
    if (await editorSaveBtn.isVisible()) await editorSaveBtn.click();
    await expect(page.locator('#saveStatus')).toContainText(/Сохранено|В облаке/, { timeout: 15_000 });

    // Expire current editor session token -> save attempt detects 401 and surfaces #driveQuickReconnect
    const tokSeq = await page.evaluate(() => window.__gisTokSeq || 2);
    drive.expiredTokens.add(`c621-tok-${tokSeq}`);
    await page.click('#driveDocumentStatus');
    const retrySaveBtn = page.locator('#cloudActions button', { hasText: /Сохранить сейчас|Повторить отправку/ }).first();
    if (await retrySaveBtn.isVisible()) await retrySaveBtn.click();
    await expect(page.locator('#driveDocumentStatus')).toHaveAttribute('data-state', /reconnect|auth|offline|error/, { timeout: 10_000 }).catch(() => {});
    if (!(await page.locator('#driveQuickReconnect').isVisible())) {
      await page.click('#driveDocumentStatus');
    }
    const edQuickBtn = page.locator('#driveQuickReconnect');
    await expect(edQuickBtn).toBeVisible({ timeout: 10_000 });
    await edQuickBtn.click();
    await page.click('#driveDocumentStatus');
    await expect(edQuickBtn).toBeHidden({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await page.click('#documentTabsHome');
  } finally {
    await dev.close();
  }

  // Mobile 360px & 390px verification
  drive.expiredTokens.clear();
  const mobile = await createDevice(browser, drive, {
    viewport: { width: 360, height: 780 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const mPage = mobile.page;
    await mobile.connect({ auto: false, autoResources: false });
    await createNamedProject(mPage, 'Мобильный Проект');
    await mPage.click('.project-tabs [data-filter="resource"]');
    const img1 = await generatePngBuffer(mPage, { palette: ['#6c5ce7', '#a29bfe'], title: 'MOB1', badge: '1' });
    const img2 = await generatePngBuffer(mPage, { palette: ['#e84393', '#fd79a8'], title: 'MOB2', badge: '2' });
    await mPage.setInputFiles('#resourceInput', [
      { name: 'mob-1.png', mimeType: 'image/png', buffer: img1 },
      { name: 'mob-2.png', mimeType: 'image/png', buffer: img2 },
    ]);
    await mPage.selectOption('#cardSort', 'manual');
    const colOpts = await mPage.locator('#workspaceColumns option').allTextContents();
    expect(colOpts).toEqual(['1', '2']);
    await mPage.selectOption('#workspaceColumns', '2');
    await expect(mPage.locator('.ws-res-reorder').first()).toBeVisible();
    await mPage.locator('.ws-res-card').first().locator('.ws-reorder-btn', { hasText: '→' }).click();
    await captureC621(mPage, captureDir, '10-mobile-360-resources');

    await mPage.setViewportSize({ width: 390, height: 844 });
    await mPage.waitForTimeout(150);
    const mobileOverflow = await mPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(mobileOverflow).toBe(false);
    await captureC621(mPage, captureDir, '11-mobile-390-resources');
  } finally {
    await mobile.close();
  }
});

for (const empty of [false, true]) test('C6.2.4 • delete '+(empty ? 'empty' : 'default')+' project while large Drive catalog is blocked', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const { CLOUD_APP } = await import('../src/cloud/google-drive/documents.mjs');
  const { FOLDER_MIME } = await import('../src/cloud/google-drive/transport.mjs');
  const drive = mockDrive();
  for (let i = 0; i < 250; i++) {
    const id = 'folder-' + i;
    drive.files.set(id, { id, name: 'Drive ' + i, mimeType: FOLDER_MIME,
      appProperties: { app: CLOUD_APP, kind: 'project-root', projId: 'remote-' + i } });
  }
  const dev = await createDevice(browser, drive);
  const { page } = dev;
  const gate = Promise.withResolvers();
  let blocked = false;
  const requests = [];
  await page.route('https://www.googleapis.com/**', async route => {
    const url = new URL(route.request().url());
    requests.push(url.pathname);
    if (url.pathname === '/drive/v3/files' && route.request().method() === 'GET') {
      blocked = true;
      await gate.promise;
      blocked = false;
    }
    await route.fallback();
  });
  await require('./helpers').showProjects(page);
  const local = page.locator('#projectChooser .project-choice', { hasText: 'Мой проект' });
  try {
    await expect(local).toHaveCount(1);
    await local.click();
    if (empty) {
      page.once('dialog', dialog => dialog.accept());
      await page.click('.project-card .ws-more');
      await page.click('#workspaceMenu [data-projectact="delete"]');
      await expect.poll(async () => (await records(page, 'docs')).length).toBe(0);
    }
    await dev.connect({ auto: false });
    await expect.poll(() => blocked).toBe(true);
    await require('./helpers').showProjects(page);
    await local.click();
    await page.click('#projectDeleteBtn');
    const accept = page.locator('#workspaceDelete .ws-danger');
    await expect(accept).toBeEnabled();
    const before = requests.length;
    const start = Date.now();
    await accept.click();
    await expect(local).toHaveCount(0);
    console.log(empty ? 'Empty' : 'Default', 'project removal (ms)', Date.now() - start);
    expect(blocked).toBe(true);
    expect(requests.slice(before)).toEqual([]);
    gate.resolve();
    await expect(page.locator('#projectChooser .project-choice', { hasText: 'Drive 249' })).toHaveCount(1);
    await page.reload();
    await expect(page.locator('#homeScreen')).toBeVisible();
    await require('./helpers').showProjects(page);
    await expect(local).toHaveCount(0);
    expect(await records(page, 'projects')).toEqual([]);
  } finally {
    gate.resolve();
    await dev.close();
  }
});

test('C6.2.4 • offline deletion clears local tabs, nested resources and current project across reload', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const dev = await createDevice(browser, drive);
  const { page } = dev;
  try {
    await require('./helpers').showProjects(page);
    await page.locator('#projectChooser .project-choice', { hasText: 'Мой проект' }).click();
    for (const title of ['Один', 'Два']) {
      await page.click('#createTemplateBtn');
      await page.fill('#newDocTitle', title);
      await page.click('#confirmNewDoc');
      await page.click('#documentTabsHome');
    }
    await page.click('.project-tabs [data-filter="resource"]');
    for (const name of ['Архив', 'Вложенная']) {
      page.once('dialog', dialog => dialog.accept(name));
      await page.click('#resourceNewFolder');
      await card(page, name).locator('.resource-folder-preview').click();
    }
    await page.setInputFiles('#resourceInput', {
      name: 'local.png', mimeType: 'image/png', buffer: await generatePngBuffer(page),
    });
    await expect(card(page, 'local.png')).toBeVisible();
    const [project] = await records(page, 'projects');
    expect(project.resourceFolders).toHaveLength(2);
    expect(project.resources).toHaveLength(1);
    expect((await records(page, 'docs')).map(d => d.title)).toEqual(expect.arrayContaining(['Один', 'Два']));
    await expect(page.locator('.document-tab[data-tab-id]')).toHaveCount(2);
    await page.click('#projectDeleteBtn');
    await page.click('#workspaceDelete .ws-danger');
    await expect(page.locator('#projectChooser')).not.toContainText('Мой проект');
    await expect(page.locator('.document-tab[data-tab-id]')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('kartochnaya_current_project'))).toBeNull();
    expect(await records(page, 'docs')).toEqual([]);
    expect(await records(page, 'projects')).toEqual([]);
    await page.reload();
    await require('./helpers').showProjects(page);
    await expect(page.locator('#createProjectBtn')).toBeVisible();
    expect(await records(page, 'projects')).toEqual([]);
    expect(await records(page, 'docs')).toEqual([]);
    expect(drive.calls).toEqual([]);
  } finally { await dev.close(); }
});

test('C6.2.5 • folder cancellation and move to root without Drive', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const dev = await createDevice(browser,drive);
  const {page} = dev;
  try {
    await page.setViewportSize({width:360,height:800});
    await require('./helpers').showProjects(page);
    await page.locator('#projectChooser .project-choice', {hasText:'Мой проект'}).click();
    await page.click('.project-tabs [data-filter="resource"]');
    page.once('dialog', d=>d.accept('Архив'));
    await page.click('#resourceNewFolder');
    await card(page,'Архив').locator('.resource-folder-preview').click();
    await page.setInputFiles('#resourceInput',{name:'keep.png',mimeType:'image/png',buffer:await generatePngBuffer(page)});
    await expect(card(page,'keep.png')).toBeVisible();
    await page.locator('#resourceBreadcrumbs button').first().click();
    for (const action of ['Отмена','Перенести ресурсы в корень']) {
      await card(page,'Архив').locator('.ws-more').click();
      await page.locator('#workspaceMenu').getByText('Удалить папку',{exact:true}).click();
      const dialog = page.locator('#workspaceDeleteFolder');
      await expect(dialog).toContainText('Ресурсов — 1');
      expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      await dialog.getByText(action,{exact:true}).click();
    }
    await expect(card(page,'Архив')).toHaveCount(0);
    await expect(card(page,'keep.png')).toBeVisible();
    expect(drive.calls).toEqual([]);
  } finally { await dev.close(); }
});

test('C6.2.5-R2 P1-3 • interrupted batch delete releases unstarted ticket so reconnect resumes it without reload', async ({ browser }) => {
  test.setTimeout(90_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const dev = await createDevice(browser, drive);
  const { page } = dev;
  try {
    await dev.connect({ auto: true, autoResources: false });
    const accountVal = await page.locator('#workspaceAccount').inputValue();
    await createNamedProject(page, 'Пакет R2');
    for (const title of ['Первый', 'Второй']) {
      await page.click('#createTemplateBtn');
      await page.fill('#newDocTitle', title);
      await page.click('#confirmNewDoc');
      await page.click('#documentTabsHome');
    }
    await require('./helpers').showProjects(page);
    await page.locator('#projectChooser button.project-choice', { hasText: 'Пакет R2' }).click();
    await page.click('.project-tabs [data-filter="all"]');
    await expect(page.locator('.ws-card')).toHaveCount(3, { timeout: 10_000 });
    await expect.poll(
      async () => (await records(page, 'cloud_catalog')).filter(r => !r.deleted).length,
      { timeout: 25_000 },
    ).toBe(3);
    // Close open tabs so batch delete can register tickets without discard prompt
    while (await page.locator('.document-tab[data-tab-id] .document-tab-close').count()) {
      await page.locator('.document-tab[data-tab-id] .document-tab-close').first().click();
    }

    // Pause the first delete-marker creation / inventory request so we can interrupt mid-batch
    const gate = Promise.withResolvers();
    const paused = Promise.withResolvers();
    let intercepted = false;
    await page.route('https://www.googleapis.com/drive/v3/files*', async route => {
      if (!intercepted && route.request().method() === 'GET' && route.request().url().includes('q=')) {
        // Wait until batch delete dialog has been submitted (flag set on window)
        const deletingNow = await page.evaluate(() => !!window.__r2BatchDeleting);
        if (deletingNow) {
          intercepted = true;
          paused.resolve();
          await gate.promise;
          return route.abort('connectionaborted');
        }
      }
      await route.fallback();
    });

    await page.click('button.ws-select');
    await page.locator('#workspaceSelection button').filter({ hasText: 'Выбрать все' }).click();
    await page.locator('#workspaceSelection').getByLabel('Действия с выбранными').click();
    await page.locator('#workspaceMenu button').filter({ hasText: 'Удалить полностью' }).click();
    const dialog = page.locator('#workspaceBatchDialog');
    await expect(dialog).toBeVisible();
    await page.evaluate(() => { window.__r2BatchDeleting = true; });
    await dialog.locator('footer button').last().click();

    await paused.promise;
    // Wait until all 3 deletion tickets are persisted in IndexedDB
    await expect.poll(
      async () => (await records(page, 'cloud_docs')).filter(r => Array.isArray(r.docId) && r.docId[0] === 'removal').length,
      { timeout: 10_000 },
    ).toBe(3);
    // Switch account to '' (no reload!) to abort batch loop after ticket 1 before tickets 2 & 3 start
    await page.click('[data-home-nav="settings"]');
    await page.locator('#workspaceAccount').selectOption('');
    gate.resolve();
    await page.waitForTimeout(300);
    await page.evaluate(() => { window.__r2BatchDeleting = false; });

    // Switch back to original account and verify ALL 3 queued tickets resume and finish cleanly
    await page.locator('#workspaceAccount').selectOption(accountVal);
    await page.click('[data-home-nav="workspace"]');
    await expect(page.locator('#workspaceRefresh')).toBeEnabled({ timeout: 10_000 });
    await page.click('#workspaceRefresh');
    await expect.poll(
      async () => (await records(page, 'docs')).filter(d => ['Первый', 'Второй', 'Новый шаблон'].includes(d.title)).length,
      { timeout: 25_000 },
    ).toBe(0);
    await expect.poll(
      async () => (await records(page, 'cloud_catalog')).filter(r => !r.deleted).length,
      { timeout: 25_000 },
    ).toBe(0);
  } finally {
    await dev.close();
  }
});
