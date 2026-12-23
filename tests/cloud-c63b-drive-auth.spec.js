const { test, expect } = require('@playwright/test');
const { unzipSync, strFromU8 } = require('fflate');
const { openHome, createDocument, addShape, savedDocument } = require('./helpers');

const CLIENT_ID = 'c63b-browser.apps.googleusercontent.com';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const PREWARM_KEY = 'kartochnaya-google-drive-gis-prewarm-v1';

async function loadMockDrive() {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  return mockDrive();
}

async function openDriveDialog(page) {
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#googleDriveCard').click();
}

async function configureClientId(page, value = CLIENT_ID) {
  if (!(await page.locator('#googleDriveDialog').isVisible())) await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  await page.locator('#driveConfigure').click();
  await page.locator('#driveClientId').fill(value);
  await page.locator('#driveSave').click();
}

async function setupGisAndDriveMock(page, {
  holdGis = false,
  gisError = false,
  useWorkspaceDrive = false,
} = {}) {
  const drive = useWorkspaceDrive ? await loadMockDrive() : null;
  const state = {
    drive,
    gisRequests: 0,
    aboutRequests: 0,
    uploads: 0,
    folder: null,
    files: [],
    bytes: new Map(),
    releaseGis: null,
    expiredTokens: new Set(),
  };

  await page.addInitScript(() => {
    window.__gisCalls = 0;
    window.__gisTokSeq = 0;
    window.__gisLastActive = null;
    window.__gisPendingCallback = null;
    window.__gisPendingError = null;
    window.__gisMode = 'auto';
    window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 3600, popupError: null, tokenError: null };
  });

  await page.route('https://accounts.google.com/gsi/client', async route => {
    state.gisRequests++;
    if (gisError) {
      await route.abort('failed');
      return;
    }
    if (holdGis) {
      await new Promise(resolve => { state.releaseGis = resolve; });
    }
    await route.fulfill({
      contentType: 'text/javascript',
      body: `window.google={accounts:{oauth2:{initTokenClient(config){return {requestAccessToken(){window.__gisCalls=(window.__gisCalls||0)+1;window.__gisLastActive=navigator.userActivation.isActive;window.__gisPendingCallback=config.callback;window.__gisPendingError=config.error_callback;const p=window.__gisPick;if(window.__gisMode==='hold')return;if(p.popupError){config.error_callback({type:p.popupError});return;}window.__gisTokSeq=(window.__gisTokSeq||0)+1;const tok='mem-tok-'+p.id+'-'+window.__gisTokSeq;config.callback({scope:${JSON.stringify(SCOPE)},access_token:tok,expires_in:p.expires,...(p.tokenError?{error:p.tokenError}:{})});}};}}}};`,
    });
  });

  await page.route('https://www.googleapis.com/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const auth = req.headers().authorization || '';
    const token = auth.replace(/^Bearer\s+/i, '');
    if (state.expiredTokens.has(token)) {
      await route.fulfill({ status: 401, json: { error: { code: 401, message: 'Token expired' } } });
      return;
    }
    const id = token.startsWith('mem-tok-acc-B') ? 'acc-B' : 'acc-A';
    const name = id === 'acc-B' ? 'Google B' : 'Google A';
    const email = id === 'acc-B' ? 'b@example.invalid' : 'a@example.invalid';
    if (url.pathname.endsWith('/about')) {
      state.aboutRequests++;
      await route.fulfill({ json: { user: { permissionId: id, displayName: name, emailAddress: email } } });
      return;
    }
    if (drive) {
      const res = await drive.request(req.url(), { method: req.method(), body: req.postDataBuffer() });
      const headers = { ...Object.fromEntries(res.headers), 'Access-Control-Expose-Headers': 'Location, Range' };
      await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
      return;
    }
    if (url.pathname === '/drive/v3/files' && req.method() === 'GET') {
      if (url.searchParams.get('q')?.includes('backup-folder')) {
        await route.fulfill({ json: { files: state.folder ? [state.folder] : [] } });
      } else {
        await route.fulfill({ json: { files: state.files.filter(f => f.owner === id) } });
      }
      return;
    }
    if (url.pathname === '/drive/v3/files' && req.method() === 'POST') {
      state.folder = { ...req.postDataJSON(), id: 'folder-' + id };
      await route.fulfill({ json: state.folder });
      return;
    }
    if (url.pathname === '/upload/drive/v3/files' && req.method() === 'POST') {
      state.uploads++;
      state.lastMeta = req.postDataJSON();
      await route.fulfill({
        status: 200,
        headers: {
          Location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=u-' + state.uploads,
          'Access-Control-Expose-Headers': 'Location, Range',
        },
      });
      return;
    }
    if (url.pathname === '/upload/drive/v3/files' && req.method() === 'PUT') {
      const buf = req.postDataBuffer();
      const fid = 'file-' + state.uploads;
      const meta = { ...state.lastMeta, id: fid, size: String(buf.length), owner: id, createdTime: '2026-12-23T12:00:00Z' };
      state.files.push(meta);
      state.bytes.set(fid, buf);
      await route.fulfill({ status: 201, json: { id: fid } });
      return;
    }
    if (url.pathname.startsWith('/drive/v3/files/folder-')) {
      await route.fulfill({ json: state.folder });
      return;
    }
    const fid = url.pathname.split('/').pop();
    const f = state.files.find(x => x.id === fid);
    if (f) {
      if (url.searchParams.get('alt') === 'media') {
        await route.fulfill({ status: 200, contentType: 'application/zip', body: state.bytes.get(fid), headers: { 'Content-Length': String(state.bytes.get(fid).length) } });
      } else {
        await route.fulfill({ json: f });
      }
      return;
    }
    await route.fulfill({ status: 200, json: { files: [] } });
  });

  return state;
}

test('C6.3-B: default opt-out sends zero GIS; opt-in prewarm loads without popup and connects in 1 click', async ({ page }) => {
  const state = await setupGisAndDriveMock(page);
  await openHome(page);
  await openDriveDialog(page);
  await configureClientId(page);

  expect(state.gisRequests).toBe(0);
  await expect(page.locator('#drivePrewarmGis')).not.toBeChecked();

  await page.locator('#drivePrewarmGis').check();
  await expect(page.locator('#driveGisState')).toContainText('Вход Google готов');
  expect(state.gisRequests).toBe(1);
  expect(await page.evaluate(() => window.__gisCalls)).toBe(0);
  expect(state.aboutRequests).toBe(0);

  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  expect(await page.evaluate(() => ({ calls: window.__gisCalls, active: window.__gisLastActive }))).toEqual({
    calls: 1,
    active: true,
  });

  await page.reload();
  await openDriveDialog(page);
  await expect(page.locator('#drivePrewarmGis')).toBeChecked();
  await expect(page.locator('#driveGisState')).toContainText('Вход Google готов');
  expect(await page.evaluate(() => window.__gisCalls)).toBe(0);
  expect(await page.evaluate(k => localStorage.getItem(k), PREWARM_KEY)).toBe('1');
});

test('C6.3-B: opt-in GIS failure shows retry button and recovers cleanly without popup', async ({ page }) => {
  let failNext = true;
  let gisRequests = 0;
  await page.route('https://accounts.google.com/gsi/client', async route => {
    gisRequests++;
    if (failNext) {
      await route.abort('failed');
      return;
    }
    await route.fulfill({
      contentType: 'text/javascript',
      body: 'window.google={accounts:{oauth2:{initTokenClient(){throw new Error("unexpected init");}}}};',
    });
  });

  await openHome(page);
  await openDriveDialog(page);
  await configureClientId(page);
  await page.locator('#drivePrewarmGis').check();
  await expect(page.locator('#driveGisState')).toContainText('Не удалось подготовить');
  await expect(page.locator('#driveGisRetry')).toBeVisible();
  expect(gisRequests).toBe(1);

  failNext = false;
  await page.locator('#driveGisRetry').click();
  await expect(page.locator('#driveGisState')).toContainText('Вход Google готов');
  await expect(page.locator('#driveGisRetry')).toBeHidden();
  expect(gisRequests).toBe(2);
});

test('C6.3-B: slow GIS load with lost user activation never opens popup; honest second-click prompt completes synchronously', async ({ page }) => {
  const state = await setupGisAndDriveMock(page, { holdGis: true });
  await openHome(page);
  await page.evaluate(clientId => {
    localStorage.setItem('kartochnaya-google-drive-client-id', clientId);
    localStorage.setItem('kartochnaya-cloud-accounts-v1', JSON.stringify([
      { provider: 'google-drive', id: 'acc-A', name: 'Google A', clientId },
    ]));
    localStorage.setItem('kartochnaya-drive-workspace-v1', JSON.stringify({
      clientId, accountId: 'acc-A', auto: false,
    }));
  }, CLIENT_ID);
  await page.reload();
  await expect(page.locator('#workspaceQuickReconnect')).toBeVisible();

  // Trigger reconnect while GIS script is held and simulate lost user activation
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      get: () => ({ isActive: false, hasBeenActive: true }),
    });
  });
  await page.locator('#workspaceQuickReconnect').click();
  await expect.poll(() => state.gisRequests).toBe(1);
  expect(await page.evaluate(() => window.__gisCalls)).toBe(0);

  // Release GIS after activation was lost -> NO background popup, honest second-click prompt
  state.releaseGis();
  await expect(page.locator('.ws-notice')).toContainText('Нажми кнопку ещё раз');
  await expect(page.locator('#workspaceQuickReconnect')).toContainText('Открыть Google');
  expect(await page.evaluate(() => window.__gisCalls)).toBe(0);

  // Restore active user gesture and click explicitly -> opens synchronously and connects
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      get: () => ({ isActive: true, hasBeenActive: true }),
    });
  });
  await page.locator('#workspaceQuickReconnect').click();
  await expect(page.locator('#workspaceQuickReconnect')).toBeHidden();
  expect(await page.evaluate(() => ({ calls: window.__gisCalls, active: window.__gisLastActive }))).toEqual({
    calls: 1,
    active: true,
  });
});

test('C6.3-B: pre-expiry 5-min warning, cancel/wrong-account preserve session, reconnect refreshes access, and background expiry updates on return', async ({ page }) => {
  await page.clock.install();
  const state = await setupGisAndDriveMock(page, { useWorkspaceDrive: true });
  await openHome(page);
  await openDriveDialog(page);
  await configureClientId(page);
  await page.locator('#drivePrewarmGis').check();
  await expect(page.locator('#driveGisState')).toContainText('Вход Google готов');

  await page.evaluate(() => { window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 600 }; });
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');

  await page.clock.fastForward(301_000);
  await expect(page.locator('#driveAccounts')).toContainText('доступ истечёт через 5 мин');
  await expect(page.locator('[data-preexpiry-reconnect]')).toBeVisible();

  await page.locator('#googleDriveDialog [data-backup-close]').click();
  await page.locator('[data-home-nav=workspace]').click();
  await page.locator('.ws-shortcut').click();
  await page.locator('#workspaceAccount').selectOption('acc-A');
  await page.locator('[data-home-nav=workspace]').click();
  await expect(page.locator('#workspaceQuickReconnect')).toBeVisible();
  await expect(page.locator('#workspaceQuickReconnect')).toContainText('Обновить доступ');
  await expect(page.locator('.ws-notice')).toContainText('истечёт через 5 мин');

  // Cancel popup during pre-expiry reconnect preserves active session
  await page.evaluate(() => { window.__gisPick = { ...window.__gisPick, popupError: 'popup_closed' }; });
  await page.locator('#workspaceQuickReconnect').click();
  await expect(page.locator('#workspaceQuickReconnect')).toBeVisible();
  await expect(page.locator('.home-sidebar-bottom')).not.toContainText('Срок доступа истёк');

  // Wrong account (B instead of A) during pre-expiry reconnect preserves active session A
  await page.evaluate(() => { window.__gisPick = { id: 'acc-B', name: 'Google B', email: 'b@example.invalid', expires: 3600, popupError: null }; });
  await page.locator('#workspaceQuickReconnect').click();
  await expect(page.locator('.home-sidebar-bottom')).toContainText('Google A');
  await expect(page.locator('.home-sidebar-bottom')).not.toContainText('Срок доступа истёк');

  // Valid pre-expiry reconnect refreshes token and clears warning
  await page.evaluate(() => { window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 3600, popupError: null }; });
  await page.locator('#workspaceQuickReconnect').click();
  await expect(page.locator('#workspaceQuickReconnect')).toBeHidden();
  await expect(page.locator('.home-sidebar-bottom')).toContainText('Drive подключён');

  // Fast-forward past expiry -> status immediately updates to expired and reconnect button appears
  await page.clock.fastForward(3_601_000);
  await expect(page.locator('.home-sidebar-bottom')).toContainText('Срок доступа истёк');
  await expect(page.locator('#workspaceQuickReconnect')).toBeVisible();
  await expect(page.locator('#workspaceQuickReconnect')).toContainText('Переподключить');
  expect(state.aboutRequests).toBeGreaterThanOrEqual(2);
});

test('C6.3-B: editor pre-expiry warning, 401 expiry and reconnect resume without duplicate revisions', async ({ page }) => {
  await page.clock.install();
  const state = await setupGisAndDriveMock(page, { useWorkspaceDrive: true });
  await openHome(page);
  await openDriveDialog(page);
  await configureClientId(page);
  await page.locator('#drivePrewarmGis').check();
  await expect(page.locator('#driveGisState')).toContainText('Вход Google готов');

  await page.evaluate(() => { window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 400 }; });
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.locator('#googleDriveDialog [data-backup-close]').click();

  await page.locator('[data-home-nav=workspace]').click();
  await page.locator('.ws-shortcut').click();
  await page.locator('#workspaceAccount').selectOption('acc-A');
  await page.locator('#workspaceAuto').check();
  await page.locator('[data-home-nav=workspace]').click();

  await createDocument(page, 'Editor Reconnect Card');
  await addShape(page);
  await page.locator('#driveDocumentStatus').click();
  const saveCloudBtn = page.locator('#cloudActions button', { hasText: /Сохранить в облаке|Сохранить сейчас/ }).first();
  if (await saveCloudBtn.isVisible()) await saveCloudBtn.click();
  await expect(page.locator('#saveStatus')).toContainText(/Сохранено|В облаке/, { timeout: 15_000 });
  const revsBefore = [...state.drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev').length;
  expect(revsBefore).toBe(1);

  // Move into pre-expiry window (<5 min) -> editor surfaces pre-expiry warning and button
  await page.clock.fastForward(120_000);
  await page.locator('#driveDocumentStatus').click();
  await expect(page.locator('#driveQuickReconnect')).toBeVisible();
  await expect(page.locator('#driveQuickReconnect')).toContainText('Обновить доступ');
  await page.keyboard.press('Escape');

  // Expire current token -> trigger edit + 401 -> reconnect resumes cleanly with exactly one new revision
  const tokSeq = await page.evaluate(() => window.__gisTokSeq);
  state.expiredTokens.add(`mem-tok-acc-A-${tokSeq}`);
  await addShape(page);
  await page.evaluate(() => { window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 3600 }; });
  await page.locator('#driveDocumentStatus').click();
  const retrySaveBtn = page.locator('#cloudActions button', { hasText: /Сохранить сейчас|Повторить отправку/ }).first();
  if (await retrySaveBtn.isVisible()) await retrySaveBtn.click();
  await expect(page.locator('#driveDocumentStatus')).toContainText(/Переподключить Drive|Войдите в Google|Не удалось отправить/, { timeout: 15_000 });
  if (!(await page.locator('#driveQuickReconnect').isVisible())) {
    await page.locator('#driveDocumentStatus').click();
  }
  await expect(page.locator('#driveQuickReconnect')).toBeVisible({ timeout: 15_000 });
  await page.locator('#driveQuickReconnect').click();

  await expect.poll(
    () => [...state.drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev').length,
    { timeout: 15_000 },
  ).toBe(2);
  // Ensure no duplicate extra revision was uploaded on reconnect
  const revsAfter = [...state.drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev').length;
  expect(revsAfter).toBe(2);
});

test('C6.3-B: pre-expiry reconnect during active archive lease preserves lease & session; mobile 360/390 overflow check; zero tokens in storage/ZIP', async ({ page }) => {
  await page.clock.install();
  const state = await setupGisAndDriveMock(page);
  await openHome(page);
  await createDocument(page, 'C63B Test Card');
  await addShape(page);
  await savedDocument(page, 'C63B Test Card', 1);
  await page.locator('#documentTabsHome').click();

  await openDriveDialog(page);
  await configureClientId(page);
  await page.locator('#drivePrewarmGis').check();
  await expect(page.locator('#driveGisState')).toContainText('Вход Google готов');

  await page.evaluate(() => { window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 400 }; });
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveAccounts article')).toHaveCount(1);

  await page.evaluate(() => { window.__gisPick = { id: 'acc-B', name: 'Google B', email: 'b@example.invalid', expires: 3600 }; });
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveAccounts article')).toHaveCount(2);

  await page.locator('#driveCopiesTab').click();
  await page.locator('#driveActiveAccount').selectOption('acc-A');
  await page.locator('#driveCreate').click();
  await expect(page.locator('#driveProgress')).toContainText('Резервная копия сохранена');
  await page.locator('#driveRefresh').click();
  await page.locator('#driveList button').first().click();
  await expect(page.locator('#driveRestore')).toBeEnabled();

  await page.clock.fastForward(120_000);
  await page.locator('#driveAccountsTab').click();
  const rowA = page.locator('#driveAccounts article[data-account-id="acc-A"]');
  const refreshA = rowA.locator('[data-preexpiry-reconnect]');
  await expect(refreshA).toBeVisible();
  await expect(refreshA).toBeDisabled();

  for (const vp of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(vp);
    const fits = await page.locator('#googleDriveDialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1);
    expect(fits, `dialog must fit without horizontal overflow at ${vp.width}px`).toBe(true);
  }

  const durable = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const q = indexedDB.open('kartochnaya_local_v1');
      q.onsuccess = () => resolve(q.result);
      q.onerror = reject;
    });
    const all = await Promise.all([...db.objectStoreNames].map(name => new Promise(resolve => {
      const q = db.transaction(name).objectStore(name).getAll();
      q.onsuccess = () => resolve(q.result);
    })));
    db.close();
    return JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, all });
  });
  expect(durable).not.toContain('mem-tok-');
  const uploadedZip = state.bytes.get('file-1');
  expect(uploadedZip).toBeTruthy();
  const files = unzipSync(new Uint8Array(uploadedZip));
  const content = Object.values(files).map(strFromU8).join('\n');
  expect(content).not.toContain('mem-tok-');
  expect(content).not.toContain(CLIENT_ID);
  expect(content).not.toContain(PREWARM_KEY);

  const cachedUrls = await page.evaluate(async () => {
    const out = [];
    for (const name of await caches.keys()) {
      for (const req of await (await caches.open(name)).keys()) out.push(req.url);
    }
    return out;
  });
  expect(cachedUrls.some(u => /accounts\.google\.com|googleapis\.com/.test(u))).toBe(false);
});

test('C6.3-B-R1 (P1-R1-1): account A catalog editor transfer blocks A handover while workspace is B and after tab close; B stays unblocked', async ({ page }) => {
  await page.clock.install();
  const driveA = await loadMockDrive();
  const driveB = await loadMockDrive();
  let uploadBarrier = null;
  let uploadHit = null;
  let revCounter = 0;

  await page.addInitScript(() => {
    window.__gisCalls = 0;
    window.__gisTokSeq = 0;
    window.__gisLastActive = null;
    window.__gisPendingCallback = null;
    window.__gisMode = 'auto';
    window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 3600 };
  });
  await page.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{oauth2:{initTokenClient(config){return {requestAccessToken(){window.__gisCalls=(window.__gisCalls||0)+1;window.__gisLastActive=navigator.userActivation.isActive;window.__gisPendingCallback=config.callback;if(window.__gisMode==='hold')return;window.__gisTokSeq=(window.__gisTokSeq||0)+1;const p=window.__gisPick;config.callback({scope:${JSON.stringify(SCOPE)},access_token:'mem-tok-'+p.id+'-'+window.__gisTokSeq,expires_in:p.expires});}};}}}};`,
  }));
  await page.route('https://www.googleapis.com/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const auth = req.headers().authorization || '';
    const isB = auth.includes('mem-tok-acc-B');
    const id = isB ? 'acc-B' : 'acc-A';
    if (url.pathname.endsWith('/about')) {
      await route.fulfill({ json: { user: { permissionId: id, displayName: isB ? 'Google B' : 'Google A', emailAddress: isB ? 'b@example.invalid' : 'a@example.invalid' } } });
      return;
    }
    if (!isB && req.method() === 'PUT' && url.pathname === '/upload/drive/v3/files' && uploadBarrier) {
      const gate = uploadBarrier;
      uploadBarrier = null;
      uploadHit?.();
      await gate.promise;
    }
    const drive = isB ? driveB : driveA;
    const res = await drive.request(req.url(), { method: req.method(), body: req.postDataBuffer() });
    const headers = { ...Object.fromEntries(res.headers), 'Access-Control-Expose-Headers': 'Location, Range' };
    await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
  });

  await openHome(page);
  await openDriveDialog(page);
  await configureClientId(page);
  await page.locator('#drivePrewarmGis').check();
  await expect(page.locator('#driveGisState')).toContainText('Вход Google готов');

  // Connect A (short TTL 400s -> pre-expiry warning after 120s) and B (short TTL 400s)
  await page.evaluate(() => { window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 400 }; });
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveAccounts article[data-account-id="acc-A"]')).toContainText('Подключён');

  await page.evaluate(() => { window.__gisPick = { id: 'acc-B', name: 'Google B', email: 'b@example.invalid', expires: 400 }; });
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveAccounts article[data-account-id="acc-B"]')).toContainText('Подключён');
  await page.locator('#googleDriveDialog [data-backup-close]').click();

  // Select workspace A, create a cloud document in A
  await page.locator('[data-home-nav=workspace]').click();
  await page.locator('.ws-shortcut').click();
  await page.locator('#workspaceAccount').selectOption('acc-A');
  await page.locator('#workspaceAuto').check();
  await page.locator('[data-home-nav=workspace]').click();
  await createDocument(page, 'Isolated A Doc');
  await addShape(page);
  await expect(page.locator('#saveStatus')).toContainText(/Сохранено|В облаке/, { timeout: 15_000 });
  revCounter = [...driveA.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev').length;
  expect(revCounter).toBe(1);
  await page.locator('#documentTabsHome').click();

  // Switch workspace to account B (or independent workspace)
  await page.locator('.ws-shortcut').click();
  await page.locator('#workspaceAccount').selectOption('acc-B');
  await page.locator('[data-home-nav=workspace]').click();

  // Create an independent local-to-A cloud doc opened via catalog (#cloudLibraryOpen) while workspace is B
  await page.locator('.ws-shortcut').click();
  await page.locator('#cloudLibraryOpen').click();
  await page.locator('#cloudAccount').click();
  await page.locator('#cloudAccounts button.cl-choice', { hasText: 'Google A' }).click();
  await expect(page.locator('#cloudProjects button.cl-choice')).toHaveCount(1, { timeout: 10_000 });
  await page.locator('#cloudProjects button.cl-choice').first().click();
  await page.locator('#cloudCreate').waitFor();
  // Create a fresh unlinked cloud project + copy a local doc OR open existing doc in editor via catalog
  await page.locator('#cloudBack').click();
  await page.locator('#cloudCreate').click();
  await page.locator('#cloudName').fill('Catalog A Only');
  await page.locator('#cloudNew button.cl-primary').click();
  await expect(page.locator('#cloudProject')).toContainText('Catalog A Only');

  // Switch to home and create a purely local card to upload into Catalog A Only
  await page.locator('#cloudLibrary [data-backup-close]').click();
  await page.locator('[data-home-nav=workspace]').click();
  await createDocument(page, 'Catalog Source');
  await addShape(page);
  await savedDocument(page, 'Catalog Source', 1);
  await page.locator('#documentTabsHome').click();

  await page.locator('.ws-shortcut').click();
  await page.locator('#cloudLibraryOpen').click();
  await page.locator('#cloudAccount').click();
  await page.locator('#cloudAccounts button.cl-choice', { hasText: 'Google A' }).click();
  await page.locator('#cloudProjects button.cl-choice', { hasText: 'Catalog A Only' }).click();
  await page.locator('#cloudUpload').click();
  await page.locator('#cloudRows button', { hasText: 'Catalog Source' }).click();
  await page.locator('#cloudSend').click();
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 1', { timeout: 15_000 });
  await page.locator('#cloudBrowse').click();
  await page.locator('#cloudRows button', { hasText: 'Catalog Source' }).click();
  await page.getByRole('button', { name: 'Открыть в редакторе' }).click();
  await expect(page.locator('#driveDocumentStatus')).toBeVisible({ timeout: 15_000 });

  const revsBeforeEdit = [...driveA.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev').length;

  // Move into pre-expiry window (<5 min) for both A and B
  await page.clock.fastForward(120_000);

  // Edit doc in A and hold its upload at a controlled network barrier
  let resolveUpload;
  let resolveHit;
  const hitPromise = new Promise(r => { resolveHit = r; });
  uploadHit = resolveHit;
  uploadBarrier = { promise: new Promise(r => { resolveUpload = r; }) };

  await addShape(page);
  await page.locator('#driveDocumentStatus').click();
  await page.locator('#cloudActions button', { hasText: 'Сохранить сейчас' }).click();
  await hitPromise;

  // While A upload is paused: close the A editor tab!
  await page.locator('.document-tab.active .document-tab-close').click();
  // Catalog-bound tabs return to #cloudLibrary on close; close it to reach account management.
  await expect(page.locator('#cloudLibrary')).toBeVisible();
  await page.locator('#cloudLibrary [data-backup-close]').click();

  // Open Google Drive accounts dialog: A's reconnect MUST remain disabled/blocked while B is enabled!
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  const refreshA = page.locator('#driveAccounts article[data-account-id="acc-A"] [data-preexpiry-reconnect]');
  const refreshB = page.locator('#driveAccounts article[data-account-id="acc-B"] [data-preexpiry-reconnect]');
  await expect(refreshA).toBeVisible();
  await expect(refreshA).toBeDisabled();
  await expect(refreshB).toBeVisible();
  await expect(refreshB).toBeEnabled();

  // Release upload barrier -> A settles with exactly 1 new revision and A's reconnect becomes enabled
  resolveUpload();
  await expect.poll(
    () => [...driveA.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev').length,
    { timeout: 15_000 },
  ).toBe(revsBeforeEdit + 1);
  await expect(refreshA).toBeEnabled({ timeout: 10_000 });
});

test('C6.3-B-R1 (P1-R1-2): continuing a reconnect candidate via #driveConnect preserves reconnect mode and archive lease', async ({ page }) => {
  await page.clock.install();
  await setupGisAndDriveMock(page);
  await openHome(page);
  await createDocument(page, 'Archive Mode Card');
  await addShape(page);
  await savedDocument(page, 'Archive Mode Card', 1);
  await page.locator('#documentTabsHome').click();

  await openDriveDialog(page);
  await configureClientId(page);
  await page.locator('#drivePrewarmGis').check();
  await expect(page.locator('#driveGisState')).toContainText('Вход Google готов');

  await page.evaluate(() => { window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 400 }; });
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveAccounts article[data-account-id="acc-A"]')).toContainText('Подключён');

  // Move into pre-expiry window and trigger reconnect that gets cancelled (popup_closed)
  await page.clock.fastForward(120_000);
  await page.evaluate(() => { window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 3600, popupError: 'popup_closed' }; });
  const rowA = page.locator('#driveAccounts article[data-account-id="acc-A"]');
  await rowA.locator('[data-preexpiry-reconnect]').click();
  await expect(page.locator('#driveConnect')).toBeVisible();

  // Create and download a verified ZIP backup (creates active archive lease for acc-A)
  await page.locator('#driveCopiesTab').click();
  await page.locator('#driveCreate').click();
  await expect(page.locator('#driveProgress')).toContainText('Резервная копия сохранена');
  await page.locator('#driveRefresh').click();
  await page.locator('#driveList button').first().click();
  await expect(page.locator('#driveRestore')).toBeEnabled();

  // Return to Accounts tab: #driveConnect MUST be disabled and must NOT clear the archive lease!
  await page.locator('#driveAccountsTab').click();
  await expect(page.locator('#driveConnect')).toBeDisabled();
  await expect(rowA.locator('[data-preexpiry-reconnect]')).toBeDisabled();

  // Verify the archive lease is still intact in Copies tab
  await page.locator('#driveCopiesTab').click();
  await expect(page.locator('#driveRestore')).toBeEnabled();
});

test('C6.3-B-R1 (P2-R1-3): opt-out keeps cold zero GIS and slow activationLost, but reuses already-loaded GIS synchronously on first click', async ({ page }) => {
  const state = await setupGisAndDriveMock(page, { holdGis: true });
  await openHome(page);
  await openDriveDialog(page);
  await configureClientId(page);

  // Cold opt-out: zero GIS requests before user action
  expect(state.gisRequests).toBe(0);
  await expect(page.locator('#drivePrewarmGis')).not.toBeChecked();

  // Slow cold GIS load with lost activation: never opens background popup
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      get: () => ({ isActive: false, hasBeenActive: true }),
    });
  });
  await page.locator('#driveAdd').click();
  await expect.poll(() => state.gisRequests).toBe(1);
  state.releaseGis();
  await expect(page.locator('#driveStatus')).toContainText('Нажми кнопку ещё раз');
  await expect(page.locator('#driveConnect')).toContainText('Открыть окно Google');
  expect(await page.evaluate(() => window.__gisCalls)).toBe(0);

  // Restore active gesture and connect account A (GIS is now genuinely loaded in page, opt-in still OFF!)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      get: () => ({ isActive: true, hasBeenActive: true }),
    });
  });
  await page.locator('#driveConnect').click();
  await expect(page.locator('#driveAccounts article[data-account-id="acc-A"]')).toContainText('Подключён');
  expect(await page.evaluate(() => window.__gisCalls)).toBe(1);

  // 1) Adding a NEW account B under opt-out with GIS already loaded opens OAuth synchronously on FIRST click!
  await page.evaluate(() => { window.__gisPick = { id: 'acc-B', name: 'Google B', email: 'b@example.invalid', expires: 3600 }; });
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveAccounts article[data-account-id="acc-B"]')).toContainText('Подключён');
  expect(await page.evaluate(() => ({ calls: window.__gisCalls, active: window.__gisLastActive }))).toEqual({ calls: 2, active: true });

  // 2) Targeted authorize on disconnected account A under opt-out also opens synchronously on FIRST click!
  await page.locator('#driveAccounts article[data-account-id="acc-A"] button', { hasText: 'Отключить' }).click();
  await expect(page.locator('#driveAccounts article[data-account-id="acc-A"]')).toContainText('Требуется подключение');
  await page.evaluate(() => { window.__gisPick = { id: 'acc-A', name: 'Google A', email: 'a@example.invalid', expires: 3600 }; });
  await page.locator('#driveAccounts article[data-account-id="acc-A"] button', { hasText: /^Подключить$/ }).click();
  await expect(page.locator('#driveAccounts article[data-account-id="acc-A"]')).toContainText('Подключён');
  expect(await page.evaluate(() => ({ calls: window.__gisCalls, active: window.__gisLastActive }))).toEqual({ calls: 3, active: true });
  expect(state.gisRequests).toBe(1);
});
