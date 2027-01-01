const { test, expect, openHome, records } = require('./helpers');

async function makeMockDrive() {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  return mockDrive();
}

async function setupBrowserContext(browser, drive, { account = { permissionId: 'r4-user-1', displayName: 'Студия R4' } } = {}) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    serviceWorkers: 'block',
    viewport: { width: 1360, height: 900 },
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
    localStorage.setItem('kartochnaya-google-drive-client-id', 'r4.apps.googleusercontent.com');
  });
  await context.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(){
      window.__gisTokSeq = (window.__gisTokSeq || 0) + 1;
      c.callback({access_token:'r4-tok-' + window.__gisTokSeq,scope:c.scope,expires_in:3600});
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
  return { context, errors, trackPage };
}

async function generatePngBuffer(page, title = 'R4') {
  const b64 = await page.evaluate(label => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#4834d4';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText(label, 12, 38);
    return c.toDataURL('image/png').split(',')[1];
  }, title);
  return Buffer.from(b64, 'base64');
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

test('C6.2.5-R4 P0-1 & P2-1 • concurrent resource addition after delete dialog confirmation aborts cleanly without DOMException.code error', async ({ browser }) => {
  const drive = await makeMockDrive();
  const { context, errors, trackPage } = await setupBrowserContext(browser, drive);
  const page = await context.newPage();
  trackPage(page);
  await openHome(page);

  await createNamedProject(page, 'R4-P01');
  await page.click('.project-tabs [data-filter="resource"]');
  const img1 = await generatePngBuffer(page, 'A');
  await page.locator('#resourceInput').setInputFiles({ name: 'orig.png', mimeType: 'image/png', buffer: img1 });
  await expect.poll(async () => {
    const p = (await records(page, 'projects')).find(x => x.name === 'R4-P01');
    return p?.resources?.length || 0;
  }).toBe(1);

  // Open delete confirmation dialog and wait until confirm button is enabled
  await page.click('#projectDeleteBtn');
  const dialog = page.locator('#workspaceDelete');
  await expect(dialog).toBeVisible();
  const confirmBtn = dialog.locator('.ws-danger');
  await expect(confirmBtn).toBeEnabled();

  // Mutate the project directly in real browser IndexedDB (simulating concurrent write between checkDeletion and remove)
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('kartochnaya_local_v1');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['projects'], 'readwrite');
      const store = tx.objectStore('projects');
      const all = store.getAll();
      all.onsuccess = () => {
        const proj = all.result.find(p => p.name === 'R4-P01');
        proj.resources.push({ ...proj.resources[0], id: 'concurrent-res-2', name: 'new.png', createdAt: Date.now() });
        store.put(proj);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || Error('aborted'));
    });
    db.close();
  });

  // Confirm deletion -> MUST be rejected cleanly with exact Russian message, preserving project and BOTH resources
  await confirmBtn.click();
  await expect(page.locator('#toast')).toContainText(/изменились/i, { timeout: 10_000 });

  const targetAfter = (await records(page, 'projects')).find(x => x.name === 'R4-P01');
  expect(targetAfter, 'project must still exist in IndexedDB').toBeTruthy();
  expect(targetAfter.resources.length, 'both resources must survive').toBe(2);

  await context.close();
  expect(errors, 'Zero pageerror / DOMException.code errors').toEqual([]);
});

test('C6.2.5-R4 P0-1 • two real tabs refuse deleting a project while another tab is open without losing data', async ({ browser }) => {
  const drive = await makeMockDrive();
  const { context, errors, trackPage } = await setupBrowserContext(browser, drive);
  const tab1 = await context.newPage();
  trackPage(tab1);
  await openHome(tab1);

  await createNamedProject(tab1, 'R4-TwoTab');
  await tab1.click('.project-tabs [data-filter="resource"]');
  const img1 = await generatePngBuffer(tab1, 'A');
  await tab1.locator('#resourceInput').setInputFiles({ name: 'orig.png', mimeType: 'image/png', buffer: img1 });
  await expect.poll(async () => {
    const p = (await records(tab1, 'projects')).find(x => x.name === 'R4-TwoTab');
    return p?.resources?.length || 0;
  }).toBe(1);

  await tab1.click('#projectDeleteBtn');
  await expect(tab1.locator('#workspaceDelete .ws-danger')).toBeEnabled();

  const tab2 = await context.newPage();
  trackPage(tab2);
  await openHome(tab2);
  await require('./helpers').showProjects(tab2);
  await tab2.locator('#projectChooser button.project-choice', { hasText: 'R4-TwoTab' }).click();
  await tab2.click('.project-tabs [data-filter="resource"]');
  const img2 = await generatePngBuffer(tab2, 'B');
  await tab2.locator('#resourceInput').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: img2 });
  await expect.poll(async () => {
    const p = (await records(tab2, 'projects')).find(x => x.name === 'R4-TwoTab');
    return p?.resources?.length || 0;
  }).toBe(2);

  await tab1.click('#workspaceDelete .ws-danger');
  await expect(tab1.locator('#toast')).toContainText(/остальные окна|изменились/i, { timeout: 10_000 });

  const targetAfter = (await records(tab1, 'projects')).find(x => x.name === 'R4-TwoTab');
  expect(targetAfter).toBeTruthy();
  expect(targetAfter.resources.length).toBe(2);

  await context.close();
  expect(errors, 'Zero pageerror / console errors').toEqual([]);
});

test('C6.2.5-R4 P2-1 • real browser rejects Object.assign on DOMException.code and CloudVersionsChangedError works cleanly', async ({ page }) => {
  await openHome(page);
  const res = await page.evaluate(() => {
    let domAssignError = '';
    try {
      Object.assign(new DOMException('msg', 'AbortError'), { code: 'cloud_versions_changed' });
    } catch (e) {
      domAssignError = e.name + ': ' + e.message;
    }
    class CloudVersionsChangedError extends Error {
      constructor(message) {
        super(message);
        this.name = 'AbortError';
        this.code = 'cloud_versions_changed';
        this.userMessage = true;
      }
    }
    const custom = new CloudVersionsChangedError('Данные проекта на устройстве изменились.');
    return {
      domAssignError,
      name: custom.name,
      code: custom.code,
      userMessage: custom.userMessage,
      message: custom.message,
      isError: custom instanceof Error,
    };
  });
  expect(res.domAssignError).toMatch(/TypeError/i);
  expect(res.name).toBe('AbortError');
  expect(res.code).toBe('cloud_versions_changed');
  expect(res.userMessage).toBe(true);
  expect(res.isError).toBe(true);
});

test('C6.2.5-R4 P0-2 • two real tabs adding and renaming resources keep both resources in IndexedDB', async ({ browser }) => {
  const drive = await makeMockDrive();
  const { context, errors, trackPage } = await setupBrowserContext(browser, drive);
  const tab1 = await context.newPage();
  trackPage(tab1);
  await openHome(tab1);
  await createNamedProject(tab1, 'R4-P02');
  await tab1.click('.project-tabs [data-filter="resource"]');
  const imgA = await generatePngBuffer(tab1, 'A');
  await tab1.locator('#resourceInput').setInputFiles({ name: 'alpha.png', mimeType: 'image/png', buffer: imgA });
  await expect.poll(async () => {
    const p = (await records(tab1, 'projects')).find(x => x.name === 'R4-P02');
    return p?.resources?.length || 0;
  }).toBe(1);

  const tab2 = await context.newPage();
  trackPage(tab2);
  await openHome(tab2);
  await require('./helpers').showProjects(tab2);
  await tab2.locator('#projectChooser button.project-choice', { hasText: 'R4-P02' }).click();
  await tab2.click('.project-tabs [data-filter="resource"]');

  // Rename alpha in Tab 1 AND add beta in Tab 2 concurrently via real app state / IndexedDB
  const imgB = await generatePngBuffer(tab2, 'B');
  await Promise.all([
    (async () => {
      const card1 = tab1.locator('#projectGrid .ws-res-card').first();
      await expect(card1).toBeVisible();
      await card1.locator('.ws-more').click();
      await tab1.locator('#workspaceMenu button', { hasText: 'Переименовать' }).click();
      const input = tab1.locator('.project-title-edit');
      await expect(input).toBeVisible();
      await input.fill('alpha-renamed');
      await input.press('Enter');
    })(),
    tab2.locator('#resourceInput').setInputFiles({ name: 'beta.png', mimeType: 'image/png', buffer: imgB }),
  ]);

  await expect.poll(async () => {
    const p = (await records(tab1, 'projects')).find(x => x.name === 'R4-P02');
    return (p?.resources || []).map(r => r.name).sort();
  }, { timeout: 10_000 }).toContain('alpha-renamed');

  const finalProj = (await records(tab1, 'projects')).find(x => x.name === 'R4-P02');
  expect(finalProj.resources.length, 'neither renamed nor newly added resource may be lost').toBe(2);
  expect(finalProj.resources.map(r => r.name).sort()).toEqual(['alpha-renamed', 'beta.png']);

  await context.close();
  expect(errors).toEqual([]);
});
