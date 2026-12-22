const { test, expect, openHome, records } = require('./helpers');
const { readFile } = require('node:fs/promises');
const { unzipSync, strFromU8 } = require('fflate');

async function makeMockDrive() {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  return mockDrive();
}

async function setupBrowserContext(browser, drive, { account = { permissionId: 'c63-user-1', displayName: 'Студия C6.3' }, viewport = { width: 1360, height: 900 } } = {}) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    serviceWorkers: 'block',
    viewport,
    locale: 'ru-RU',
    timezoneId: 'UTC',
  });
  const errors = [];
  const trackPage = page => {
    page.setDefaultTimeout(15_000);
    page.on('pageerror', error => errors.push(`pageerror: ${error.stack || error.message}`));
    page.on('console', message => {
      const ignored = (message.location().url.endsWith('/favicon.ico') && message.text().includes('404')) ||
        message.text().includes('Failed to load resource: net::ERR_INTERNET_DISCONNECTED');
      if (message.type() === 'error' && !ignored) errors.push(`console: ${message.text()}`);
    });
  };
  await context.addInitScript(() => {
    localStorage.setItem('kartochnaya-google-drive-client-id', 'c63.apps.googleusercontent.com');
  });
  await context.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(){
      window.__gisTokSeq = (window.__gisTokSeq || 0) + 1;
      c.callback({access_token:'c63-secret-tok-' + window.__gisTokSeq,scope:c.scope,expires_in:3600});
    }}}}}}`,
  }));
  let mockPostSeq = 0;
  await context.route('https://www.googleapis.com/**', async route => {
    const req = route.request();
    if (req.url().includes('/about?')) {
      return route.fulfill({ json: { user: drive.identity || account } });
    }
    let body = req.postDataBuffer();
    if (req.method() === 'POST' && body && body.length && (req.headers()['content-type'] || '').includes('json')) {
      try {
        const parsed = JSON.parse(body.toString('utf8'));
        if (parsed && typeof parsed === 'object' && !parsed.id) {
          parsed.id = 'mock-id-' + (++mockPostSeq);
          body = Buffer.from(JSON.stringify(parsed));
        }
      } catch {}
    }
    const res = await drive.request(req.url(), { method: req.method(), body });
    const headers = { ...Object.fromEntries(res.headers), 'Access-Control-Expose-Headers': 'Location, Range' };
    await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
  });
  return { context, errors, trackPage };
}

async function seedCloudWorkspace(page, { withDraft = false, withCloudOnlyDoc = true, clientId = 'c63.apps.googleusercontent.com', accountId = 'c63-user-1' } = {}) {
  await page.evaluate(async ({ withDraft, withCloudOnlyDoc, clientId, accountId }) => {
    localStorage.setItem('kartochnaya-drive-workspace-v1', JSON.stringify({ clientId, accountId, auto: true }));
    localStorage.setItem('kartochnaya-cloud-accounts-v1', JSON.stringify([{ provider: 'google-drive', id: accountId, name: 'Студия C6.3', clientId }]));
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('kartochnaya_local_v1', 4);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['cloud_projects', 'cloud_catalog', 'cloud_docs'], 'readwrite');
      tx.objectStore('cloud_projects').put({ clientId, accountId, projectId: 'cloud-only-proj', name: 'Облачный проект' });
      if (withCloudOnlyDoc) {
        tx.objectStore('cloud_catalog').put({
          clientId, accountId, projectId: 'cloud-only-proj', docId: 'cloud-only-doc', revisionId: 'rev-1', head: true, docType: 'card', title: 'Облачная карточка', width: 320, height: 240, createdAt: 100, updatedAt: 200,
        });
      }
      if (withDraft) {
        tx.objectStore('cloud_docs').put({
          clientId, accountId, projectId: 'cloud-only-proj', docId: ['draft'], revisionId: 'cloud-draft-doc',
          value: { generation: 1, doc: { id: 'cloud-draft-doc', projectId: 'cloud-only-proj', type: 'card', title: 'Черновик без связи' } },
        });
      } else {
        tx.objectStore('cloud_docs').put({
          clientId, accountId, projectId: 'cloud-only-proj', docId: ['state'], revisionId: 'cloud-only-doc',
          value: { linked: true, dirty: false, generation: 1, base: { revisionId: 'rev-1' } },
        });
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error || Error('abort')); };
    });
  }, { withDraft, withCloudOnlyDoc, clientId, accountId });
}

for (const viewport of [{ width: 1360, height: 900 }, { width: 390, height: 844 }, { width: 360, height: 640 }]) {
  test(`C6.3-A GAP-1: preflightBackup dialog blocks silent incomplete local ZIP and fits ${viewport.width}x${viewport.height}`, async ({ browser }) => {
    const drive = await makeMockDrive();
    const { context, errors, trackPage } = await setupBrowserContext(browser, drive, { viewport });
    const page = await context.newPage();
    trackPage(page);
    await openHome(page);
    await seedCloudWorkspace(page, { withDraft: true, withCloudOnlyDoc: true });

    await page.locator('[data-home-nav=data]').click();
    await page.locator('#zipStorage').click();
    await expect(page.locator('#zipConfirm')).toBeEnabled();
    await page.locator('#zipConfirm').click();

    const preflight = page.locator('#backupPreflightDialog');
    await expect(preflight).toBeVisible();
    await expect(preflight).toContainText('ZIP v1 сохраняет актуальное состояние рабочего пространства, но не включает полную историю ревизий Google Drive');
    await expect(preflight).toContainText('Облачные проекты без локальной копии');
    await expect(preflight).toContainText('Облачные документы без локальной копии');
    await expect(preflight).toContainText('Несинхронизированные облачные черновики');

    const geometry = await preflight.evaluate(d => {
      const r = d.getBoundingClientRect();
      const partial = d.querySelector('#preflightPartial').getBoundingClientRect();
      const cancel = d.querySelector('#preflightCancel').getBoundingClientRect();
      return {
        left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        overflow: d.scrollWidth > d.clientWidth,
        partialBottom: partial.bottom, cancelBottom: cancel.bottom,
      };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.top).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(viewport.width);
    expect(geometry.bottom).toBeLessThanOrEqual(viewport.height);
    expect(geometry.overflow).toBe(false);
    expect(geometry.partialBottom).toBeLessThanOrEqual(viewport.height);
    expect(geometry.cancelBottom).toBeLessThanOrEqual(viewport.height);

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#preflightPartial').click();
    const download = await downloadPromise;
    const bytes = await readFile(await download.path());
    const { readBackup } = await import('../src/backup/archive.mjs');
    const parsed = await readBackup(bytes);
    expect(parsed.manifest.format).toBe('kartochnaya-backup-v1');
    expect(parsed.manifest.extensions.c63BackupCoverage.complete).toBe(false);
    const rawZip = Object.values(unzipSync(bytes)).map(strFromU8).join('\n');
    expect(rawZip).not.toContain('c63-secret-tok');
    expect(rawZip).not.toContain('c63.apps.googleusercontent.com');
    await expect(page.locator('#zipStatus')).toContainText('НЕПОЛНАЯ локальная копия');
    expect(errors).toEqual([]);
    await context.close();
  });
}

test('C6.3-A GAP-1: Google Drive ZIP tab also runs unified preflightBackup', async ({ browser }) => {
  const drive = await makeMockDrive();
  const { context, errors, trackPage } = await setupBrowserContext(browser, drive);
  const page = await context.newPage();
  trackPage(page);
  await openHome(page);
  await seedCloudWorkspace(page, { withDraft: false, withCloudOnlyDoc: true });
  await page.reload();
  await expect(page.locator('#homeScreen')).toBeVisible();

  await page.locator('[data-home-nav=data]').click();
  await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  await page.locator('#driveAccounts button').filter({ hasText: /^Подключить$/ }).click();
  await expect(page.locator('#driveConnect')).toBeVisible();
  await page.locator('#driveConnect').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');

  await page.locator('#driveCreateTab').click();
  await page.locator('#driveAccounts input[type=checkbox]').first().check();
  await page.locator('#driveCreateSelected').click();

  const preflight = page.locator('#backupPreflightDialog');
  await expect(preflight).toBeVisible();
  await expect(preflight).toContainText('историю ревизий Google Drive');
  await page.locator('#preflightCancel').click();
  await expect(page.locator('#driveStatus')).toContainText('отменено');
  expect(errors).toEqual([]);
  await context.close();
});

test('C6.3-A GAP-2: replaceWorkspace blocks on unsynced cloud draft and clears clean caches with 0 Drive calls', async ({ browser }) => {
  const drive = await makeMockDrive();
  const { context, errors, trackPage } = await setupBrowserContext(browser, drive);
  const page = await context.newPage();
  trackPage(page);
  await openHome(page);
  const { createBackup } = await import('../src/backup/archive.mjs');
  const incoming = await createBackup({ projects: [{ id: 'fresh-p', name: 'Fresh' }], docs: [], fonts: [], settings: [] });

  // 1. Unsynced cloud draft blocks replacement and preserves every store
  await seedCloudWorkspace(page, { withDraft: true, withCloudOnlyDoc: true });
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await page.locator('#zipInput').setInputFiles({ name: 'fresh.zip', mimeType: 'application/zip', buffer: Buffer.from(incoming.bytes) });
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  await page.locator('[name=zipRestoreMode][value=replace]').check();
  await page.locator('#zipReplacePrepare').click();
  await expect(page.locator('#zipStatus')).toContainText('Замена заблокирована');
  await expect(page.locator('#zipStatus')).toContainText('облачные черновики');
  expect((await records(page, 'cloud_docs')).length).toBe(1);
  await page.locator('#zipCancel').click();

  // 2. Replace the draft with a clean recoverable state and verify atomic replace + 0 Drive calls
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('kartochnaya_local_v1', 4);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['cloud_docs'], 'readwrite');
      tx.objectStore('cloud_docs').clear();
      tx.objectStore('cloud_docs').put({
        clientId: 'c63.apps.googleusercontent.com', accountId: 'c63-user-1',
        projectId: 'cloud-only-proj', docId: ['state'], revisionId: 'cloud-only-doc',
        value: { linked: true, dirty: false, generation: 1, base: { revisionId: 'rev-1' } },
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  });

  const driveCallsBefore = drive.calls.length;
  await page.locator('#zipStorage').click();
  await page.locator('#zipInput').setInputFiles({ name: 'fresh.zip', mimeType: 'application/zip', buffer: Buffer.from(incoming.bytes) });
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  await page.locator('[name=zipRestoreMode][value=replace]').check();
  await page.locator('#zipReplacePrepare').click();
  await expect(page.locator('#zipReplaceReady')).toBeVisible();
  await expect(page.locator('#zipReplaceCloudNotice')).toBeVisible();
  await expect(page.locator('#zipReplaceCloudNotice')).toContainText('останутся нетронутыми');
  page.once('dialog', d => d.accept());
  await Promise.all([page.waitForEvent('load'), page.locator('#zipConfirm').click()]);
  await expect(page.locator('#homeScreen')).toBeVisible();

  expect(drive.calls.length).toBe(driveCallsBefore);
  expect((await records(page, 'projects')).map(p => p.id)).toEqual(['fresh-p']);
  for (const name of ['cloud_projects', 'cloud_catalog', 'cloud_thumbs', 'cloud_docs', 'cloud_fonts']) {
    expect(await records(page, name)).toEqual([]);
  }
  expect(await page.evaluate(() => localStorage.getItem('kartochnaya-drive-workspace-v1'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('kartochnaya-cloud-accounts-v1'))).toBeTruthy();
  expect(errors).toEqual([]);
  await context.close();
});

test('C6.3-A GAP-4: #cloudResourceStats updates after permanent blob removal without file/appProperties', async ({ browser }) => {
  const drive = await makeMockDrive();
  const { context, errors, trackPage } = await setupBrowserContext(browser, drive);
  const page = await context.newPage();
  trackPage(page);
  await openHome(page);

  // Connect Google Drive account and select it as workspace storage
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveConnect')).toBeVisible();
  await page.locator('#driveConnect').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.locator('#googleDriveDialog [data-backup-close]').click();

  await page.locator('[data-home-nav=settings]').click();
  await page.locator('#workspaceAccount').selectOption('c63-user-1');

  // Wait for bootstrap sync to initialize roots/checkpoint
  const { sha256Hex } = await import('../src/exchange/sha256.mjs');
  const { CLOUD_APP } = await import('../src/cloud/google-drive/documents.mjs');
  await expect(page.locator('#cloudResourceStats')).toBeVisible();
  const refreshWorkspace = async () => {
    await page.locator('[data-home-nav=workspace]').click();
    await expect(page.locator('#workspaceRefresh')).toBeEnabled({ timeout: 10_000 });
    await page.locator('#workspaceRefresh').click();
    await expect(page.locator('#workspaceRefresh')).toBeEnabled({ timeout: 10_000 });
    await page.locator('[data-home-nav=settings]').click();
  };
  await refreshWorkspace();

  // Add a shared asset-blob on mock Drive inside assets-root
  const root = [...drive.files.values()].find(f => f.appProperties?.kind === 'cloud-root' && !f.trashed);
  if (!root) {
    drive.files.set('r-root', { id: 'r-root', mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false, appProperties: { app: CLOUD_APP, kind: 'cloud-root' } });
    drive.files.set('r-assets', { id: 'r-assets', mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false, parents: ['r-root'], appProperties: { app: CLOUD_APP, kind: 'assets-root' } });
    drive.files.set('r-thumbs', { id: 'r-thumbs', mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false, parents: ['r-assets'], appProperties: { app: CLOUD_APP, kind: 'asset-thumbs-dir' } });
    drive.files.set('r-fonts', { id: 'r-fonts', mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false, parents: ['r-root'], appProperties: { app: CLOUD_APP, kind: 'fonts-root' } });
  }
  const assetsDir = [...drive.files.values()].find(f => f.appProperties?.kind === 'assets-root' && !f.trashed);
  const sha = sha256Hex(new Uint8Array([1, 2, 3, 4]));
  drive.files.set('c63-blob-1', {
    id: 'c63-blob-1', mimeType: 'image/png', size: '4', sha256Checksum: sha, ownedByMe: true, trashed: false,
    parents: [assetsDir.id],
    appProperties: { app: CLOUD_APP, kind: 'asset-blob', schema: '1', assetSha: sha, dims: '1x1' },
  });

  await refreshWorkspace();
  await expect(page.locator('#cloudResourceStats')).toContainText('1 (ассеты: 1, шрифты: 0)', { timeout: 10_000 });

  // Permanently delete blob WITHOUT file/appProperties in Changes event -> unknownRemovedIds!
  drive.removeFile('c63-blob-1');
  await refreshWorkspace();
  await expect(page.locator('#cloudResourceStats')).toContainText('0 (ассеты: 0, шрифты: 0)', { timeout: 10_000 });

  expect(errors).toEqual([]);
  await context.close();
});

test('C6.3-A-R1 GAP-1 (P2): replace-safety, cloud-dialog, and google-drive ZIPs preserve c63BackupCoverage', async ({ browser }) => {
  const drive = await makeMockDrive();
  const { context, errors, trackPage } = await setupBrowserContext(browser, drive);
  const page = await context.newPage();
  trackPage(page);
  await openHome(page);
  const { createBackup, readBackup } = await import('../src/backup/archive.mjs');
  const incoming = await createBackup({ projects: [{ id: 'fresh-p', name: 'Fresh' }], docs: [], fonts: [], settings: [] });

  // Clean cloud cache (no blockers so replace prepare succeeds)
  await seedCloudWorkspace(page, { withDraft: false, withCloudOnlyDoc: true });
  await page.reload();
  await expect(page.locator('#homeScreen')).toBeVisible();

  // 1. replace-safety ZIP
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await page.locator('#zipInput').setInputFiles({ name: 'fresh.zip', mimeType: 'application/zip', buffer: Buffer.from(incoming.bytes) });
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  await page.locator('[name=zipRestoreMode][value=replace]').check();
  await page.locator('#zipReplacePrepare').click();
  await expect(page.locator('#zipReplaceReady')).toBeVisible();
  await page.locator('#zipSafetyDownload').click();
  const preflight = page.locator('#backupPreflightDialog');
  await expect(preflight).toBeVisible();
  await expect(preflight).toContainText('замороженный локальный снимок');
  const safetyDlPromise = page.waitForEvent('download');
  await page.locator('#preflightPartial').click();
  const safetyBytes = await readFile(await (await safetyDlPromise).path());
  const safetyParsed = await readBackup(safetyBytes);
  expect(safetyParsed.manifest.extensions?.c63BackupCoverage?.complete).toBe(false);
  expect(safetyParsed.manifest.extensions?.c63BackupCoverage?.excludesDriveHistory).toBe(true);
  const safetyRaw = Object.values(unzipSync(safetyBytes)).map(strFromU8).join('\n');
  expect(safetyRaw).not.toContain('c63-secret-tok');
  expect(safetyRaw).not.toContain('c63.apps.googleusercontent.com');
  await page.locator('#zipCancel').click();

  // 2. cloud-dialog (#createBackups) local ZIP
  await page.locator('#createBackups').click();
  await expect(page.locator('#cloudBackupDialog')).toBeVisible();
  for (const cb of await page.locator('#cloudRecipients input[type=checkbox]:checked').all()) {
    await cb.uncheck();
  }
  await page.locator('#cloudStart').click();
  await expect(preflight).toBeVisible();
  await page.locator('#preflightPartial').click();
  await expect(page.locator('#cloudSave')).toBeVisible();
  const cloudDlPromise = page.waitForEvent('download');
  await page.locator('#cloudSave').click();
  const cloudBytes = await readFile(await (await cloudDlPromise).path());
  const cloudParsed = await readBackup(cloudBytes);
  expect(cloudParsed.manifest.extensions?.c63BackupCoverage?.complete).toBe(false);
  expect(cloudParsed.manifest.extensions?.c63BackupCoverage?.excludesDriveHistory).toBe(true);
  await page.locator('#cloudFinish').click();

  // 3. google-drive (#driveCreateSelected) real uploaded ZIP in mock Drive
  await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  await page.locator('#driveAccounts button').filter({ hasText: /^Подключить$/ }).click();
  await expect(page.locator('#driveConnect')).toBeVisible();
  await page.locator('#driveConnect').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');

  await page.locator('#driveCreateTab').click();
  await page.locator('#driveAccounts input[type=checkbox]').first().check();
  await page.locator('#driveCreateSelected').click();
  await expect(preflight).toBeVisible();
  await page.locator('#preflightPartial').click();
  await expect(page.locator('#driveStatus')).toContainText('подтверждены', { timeout: 10_000 });

  const uploadedZipEntry = [...drive.files.entries()].find(([, f]) => f.mimeType === 'application/zip' && !f.trashed);
  expect(uploadedZipEntry).toBeTruthy();
  const uploadedBytes = drive.media.get(uploadedZipEntry[0]);
  expect(uploadedBytes).toBeTruthy();
  const gdriveParsed = await readBackup(new Uint8Array(uploadedBytes));
  expect(gdriveParsed.manifest.extensions?.c63BackupCoverage?.complete).toBe(false);
  expect(gdriveParsed.manifest.extensions?.c63BackupCoverage?.excludesDriveHistory).toBe(true);
  const gdriveRaw = Object.values(unzipSync(new Uint8Array(uploadedBytes))).map(strFromU8).join('\n');
  expect(gdriveRaw).not.toContain('c63-secret-tok');
  expect(gdriveRaw).not.toContain('c63.apps.googleusercontent.com');

  expect(errors).toEqual([]);
  await context.close();
});
