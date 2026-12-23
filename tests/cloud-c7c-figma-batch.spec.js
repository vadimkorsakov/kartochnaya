const { test, expect, openHome } = require('./helpers');

async function setupCloudMocks(browser, drive, {
  account = { permissionId: 'c7c-user-1', displayName: 'Студия C7c', emailAddress: 'secret-c7c@example.test' },
  viewport = { width: 1280, height: 820 },
  clientId = 'c7c.apps.googleusercontent.com',
} = {}) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    serviceWorkers: 'block',
    viewport,
    locale: 'ru-RU',
    timezoneId: 'UTC',
    acceptDownloads: true,
  });
  const errors = [];
  const trackPage = page => {
    page.setDefaultTimeout(20_000);
    page.on('pageerror', err => errors.push(`pageerror: ${err.stack || err.message}`));
    page.on('console', msg => {
      const ignored = (msg.location().url.endsWith('/favicon.ico') && msg.text().includes('404')) ||
        msg.text().includes('Failed to load resource: net::ERR_INTERNET_DISCONNECTED');
      if (msg.type() === 'error' && !ignored) errors.push(`console: ${msg.text()}`);
    });
  };
  await context.addInitScript(({ cid, acc }) => {
    localStorage.setItem('kartochnaya-google-drive-client-id', cid);
    localStorage.setItem('kartochnaya-drive-workspace-v1', JSON.stringify({ clientId: cid, accountId: acc.permissionId, auto: true }));
    localStorage.setItem('kartochnaya-cloud-accounts-v1', JSON.stringify([{ provider: 'google-drive', id: acc.permissionId, name: acc.displayName, clientId: cid }]));
  }, { cid: clientId, acc: account });

  await context.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(){
      window.__c7cTokSeq = (window.__c7cTokSeq || 0) + 1;
      c.callback({access_token:'c7c-secret-oauth-tok-' + window.__c7cTokSeq,scope:c.scope,expires_in:3600});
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

async function seedDriveCloudData(drive, projectId = 'c7c-proj', projectName = 'Облако C7c') {
  const { packDocumentPackage } = await import('../src/cloud/package.mjs');
  const { CLOUD_APP, encodeDocRevisionProperties } = await import('../src/cloud/google-drive/documents.mjs');

  const now = new Date().toISOString();
  const mk = (id, name, kind, parent, extra = {}) => {
    drive.files.set(id, {
      id, name, mimeType: 'application/vnd.google-apps.folder',
      createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      ...(parent ? { parents: [parent] } : {}),
      appProperties: { app: CLOUD_APP, kind, ...extra },
    });
  };
  mk('root-cloud', 'КАРТОЧНАЯ', 'cloud-root', null);
  mk('root-projects', 'Проекты', 'projects-root', 'root-cloud');
  mk(`proj-root-${projectId}`, projectName, 'project-root', 'root-projects', { projId: projectId });
  mk(`dir-${projectId}-card`, 'Карточки', 'cards-dir', `proj-root-${projectId}`, { projId: projectId });
  mk(`dir-${projectId}-template`, 'Шаблоны', 'templates-dir', `proj-root-${projectId}`, { projId: projectId });
  mk(`dir-${projectId}-thumb`, 'Миниатюры', 'thumbs-dir', `proj-root-${projectId}`, { projId: projectId });

  const addDoc = async (doc, revId = 'rev-1', parentRev = null) => {
    const packed = await packDocumentPackage({ doc, project: { id: projectId, name: projectName }, revisionId: revId, parentRevisionId: parentRev });
    const fileId = `f-${projectId}-${doc.id}-${revId}`;
    drive.files.set(fileId, {
      id: fileId,
      name: `${doc.id}.kartodoc`,
      mimeType: 'application/vnd.kartochnaya.document+zip',
      size: String(packed.bytes.byteLength),
      sha256Checksum: packed.sha256,
      createdTime: now,
      modifiedTime: now,
      ownedByMe: true,
      trashed: false,
      parents: [`dir-${projectId}-${doc.type}`],
      appProperties: encodeDocRevisionProperties({
        projectId, docId: doc.id, docType: doc.type, revId, parentRev,
        docSha: packed.sha256, width: doc.width, height: doc.height,
        slideCount: doc.slides?.length || 1,
        createdAt: doc.createdAt || 0, updatedAt: doc.updatedAt || 0, title: doc.title,
      }),
    });
    drive.media.set(fileId, packed.bytes.slice());
    return packed;
  };

  await addDoc({
    id: 'cloud-card-1', projectId, title: 'Облачная карточка', type: 'card',
    width: 1080, height: 1350, background: '#ffffff', backgroundAlpha: 100,
    palette: [], rulers: [],
    elements: [{ id: 'r1', type: 'rect', name: 'Фон', x: 20, y: 20, w: 1040, h: 1310, fill: '#4466ff', opacity: 100 }],
    groups: [], createdAt: Date.parse('2026-12-08T10:00:00Z'), updatedAt: Date.parse('2026-12-09T10:00:00Z'),
  });
  await addDoc({
    id: 'cloud-series-1', projectId, title: 'Облачная серия', type: 'card',
    width: 1080, height: 1350, background: '#ffffff', backgroundAlpha: 100,
    palette: [], rulers: [], activeSlideIndex: 0,
    elements: [{ id: 'sr1', type: 'rect', name: 'С1', x: 20, y: 20, w: 500, h: 500, fill: '#22aa66', opacity: 100 }],
    groups: [],
    slides: [
      { id: 'sl1', label: 'Слайд 1', width: 1080, height: 1350, background: '#ffffff', backgroundAlpha: 100, elements: [{ id: 'sr1', type: 'rect', name: 'С1', x: 20, y: 20, w: 500, h: 500, fill: '#22aa66', opacity: 100 }], groups: [] },
      { id: 'sl2', label: 'Слайд 2', width: 1080, height: 1920, background: '#ffffff', backgroundAlpha: 100, elements: [{ id: 'sr2', type: 'rect', name: 'С2', x: 20, y: 20, w: 500, h: 500, fill: '#aa44cc', opacity: 100 }], groups: [] },
    ],
    createdAt: Date.parse('2026-12-10T10:00:00Z'), updatedAt: Date.parse('2026-12-10T10:00:00Z'),
  });
  await addDoc({
    id: 'cloud-tpl-undated', projectId, title: 'Облачный шаблон без даты', type: 'template',
    width: 1080, height: 1080, background: '#ffffff', backgroundAlpha: 100,
    palette: [], rulers: [],
    elements: [{ id: 'tr1', type: 'rect', name: 'Фон', x: 10, y: 10, w: 1060, h: 1060, fill: '#ff8833', opacity: 100 }],
    groups: [], createdAt: 0, updatedAt: 0,
  });
}

async function seedBrowserCloudCache(page, { clientId = 'c7c.apps.googleusercontent.com', accountId = 'c7c-user-1', projectId = 'c7c-proj', projectName = 'Облако C7c', docId = 'cloud-card-1', revId = 'rev-1', cachedPacked = null, withConflict = false } = {}) {
  const packedBytes = cachedPacked ? Array.from(cachedPacked.bytes) : null;
  const packedSha = cachedPacked ? cachedPacked.sha256 : '1'.repeat(64);
  const packedSize = cachedPacked ? cachedPacked.bytes.byteLength : 1024;
  await page.evaluate(async ({ cid, accId, pid, pName, did, rid, bytesArr, sha, size, conflict }) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('kartochnaya_local_v1', 4);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['cloud_projects', 'cloud_catalog', 'cloud_docs'], 'readwrite');
      tx.objectStore('cloud_projects').put({
        clientId: cid, accountId: accId, projectId: pid, name: pName,
        folderId: `proj-root-${pid}`, dirs: {},
      });
      tx.objectStore('cloud_catalog').put({
        clientId: cid, accountId: accId, projectId: pid, docId: did, revisionId: rid,
        parentRevisionId: null, mergedRevisionIds: [], head: true, docType: 'card',
        title: 'Кэшированная карточка', titleTruncated: false, deleted: false,
        width: 1080, height: 1350, slideCount: 1,
        createdAt: Date.parse('2026-12-08T10:00:00Z'), updatedAt: Date.parse('2026-12-09T10:00:00Z'),
        sourceFileId: `f-${pid}-${did}-${rid}`, sourceSizeBytes: size, sourceSha256: sha,
        epoch: '', conflict,
      });
      tx.objectStore('cloud_catalog').put({
        clientId: cid, accountId: accId, projectId: pid, docId: 'cloud-uncached-doc', revisionId: 'rev-1',
        parentRevisionId: null, mergedRevisionIds: [], head: true, docType: 'card',
        title: 'Нескачанная карточка', titleTruncated: false, deleted: false,
        width: 1080, height: 1080, slideCount: 1,
        createdAt: Date.parse('2026-12-08T10:00:00Z'), updatedAt: Date.parse('2026-12-09T10:00:00Z'),
        sourceFileId: `f-${pid}-cloud-uncached-doc-rev-1`, sourceSizeBytes: 512, sourceSha256: '2'.repeat(64),
        epoch: '', conflict: false,
      });
      if (bytesArr) {
        tx.objectStore('cloud_docs').put({
          clientId: cid, accountId: accId, projectId: pid, docId: did, revisionId: rid,
          sha256: sha, bytes: new Uint8Array(bytesArr), byteLength: bytesArr.length,
          verified: true, lastAccessedAt: Date.now(),
        });
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }, { cid: clientId, accId: accountId, pid: projectId, pName: projectName, did: docId, rid: revId, bytesArr: packedBytes, sha: packedSha, size: packedSize, conflict: withConflict });
}

test('C7c browser: local C7b works offline without OAuth, cloud mode exports real .kartobatch with zero secret leaks', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const { inspectBatchArchive, validateBatchPackages } = await import('../src/editor/figma-batch-container.mjs');
  const drive = mockDrive();
  await seedDriveCloudData(drive);

  const { context, errors, trackPage } = await setupCloudMocks(browser, drive);
  const page = await context.newPage();
  trackPage(page);

  await openHome(page);

  // Connect Google Drive account deterministically via existing UI
  await page.locator('[data-home-nav="data"]').click();
  await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveConnect')).toBeVisible();
  await page.locator('#driveConnect').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.locator('#googleDriveDialog [data-backup-close]').click();

  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });

  // Local mode notice stays exact for C7b compatibility
  await expect(page.locator('#figmaBatchNotice')).toContainText('Экспортируются сохранённые версии документов');
  await expect(page.locator('#figmaBatchSourceWrap')).toBeVisible();

  // Switch to cloud mode (zero media downloads during list/refresh)
  const mediaBeforeList = drive.calls.filter(c => c.media).length;
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchNotice')).toContainText('Экспортируются сохранённые облачные ревизии Google Drive');
  await expect(page.locator('#figmaBatchCloudBar')).toBeVisible();
  await expect(page.locator('#figmaBatchCloudStatus')).toContainText('Google Drive · Студия C7c');
  await expect(page.locator('#figmaBatchCloudStatus')).toContainText('онлайн');
  await expect(page.locator('#figmaBatchRefreshCloudBtn')).toBeEnabled();

  await page.locator('#figmaBatchIncludeTemplates').check();
  await page.locator('#figmaBatchRefreshCloudBtn').click();
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(3);
  const mediaAfterList = drive.calls.filter(c => c.media).length;
  expect(mediaAfterList - mediaBeforeList).toBe(0);

  await page.locator('#figmaBatchSelectVisible').click();
  await expect(page.locator('#figmaBatchCounter')).toContainText('Выбрано: 3 док. · 4 холстов');
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });
  await expect(page.locator('#figmaBatchResultsSummary')).toContainText('Сформировано архивов: 1 · Документов: 3 · Холстов: 4');

  const dlPromise = page.waitForEvent('download');
  await page.locator('#figmaBatchPartsList button').first().click();
  const download = await dlPromise;
  expect(download.suggestedFilename()).toMatch(/\.kartobatch$/);
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const batchBytes = new Uint8Array(Buffer.concat(chunks));
  const inspected = inspectBatchArchive(batchBytes);
  await validateBatchPackages(inspected);
  expect(inspected.manifest.project.id).toMatch(/^cloud:[a-f0-9]{16}:c7c-proj$/);
  const manifestJson = JSON.stringify(inspected.manifest);
  for (const secret of ['c7c-secret-oauth-tok', 'secret-c7c@example.test', 'c7c-user-1', 'c7c.apps.googleusercontent.com', 'googleapis.com']) {
    expect(manifestJson.includes(secret)).toBe(false);
  }

  // Return to selection, verify valid report applies and foreign-scope report is rejected
  await page.locator('#figmaBatchNewRunBtn').click();
  const foreignReport = {
    schemaVersion: 1,
    jobId: inspected.manifest.jobId,
    projectId: 'cloud:0000000000000000:c7c-proj',
    status: 'completed',
    documents: inspected.manifest.documents.map((d, i) => ({ docIndex: i, documentId: d.documentId, revisionId: d.revisionId, outcome: 'imported' })),
  };
  await page.locator('#figmaBatchReportInput').setInputFiles({
    name: 'foreign-report.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(foreignReport)),
  });
  await expect(page.locator('#figmaBatchReportStatus')).toContainText('другому облачному аккаунту');

  const validReport = {
    ...foreignReport,
    projectId: inspected.manifest.project.id,
  };
  await page.locator('#figmaBatchReportInput').setInputFiles({
    name: 'valid-report.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(validReport)),
  });
  await expect(page.locator('#figmaBatchReportStatus')).toContainText('применён: импортировано 3');

  // Verify isolated cloud history key (local history key untouched)
  const historyKeys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kartochnaya-figma-batch-history-v1')));
  expect(historyKeys.some(k => k.startsWith('kartochnaya-figma-batch-history-v1:cloud:'))).toBe(true);
  expect(historyKeys.includes('kartochnaya-figma-batch-history-v1')).toBe(false);

  expect(errors).toEqual([]);
  await context.close();
});

test('C7c browser: offline cached export succeeds, uncached disabled, mobile 390x844 layout has zero overflow', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const { packDocumentPackage } = await import('../src/cloud/package.mjs');
  const { inspectBatchArchive, validateBatchPackages } = await import('../src/editor/figma-batch-container.mjs');
  const drive = mockDrive();
  const cachedPacked = await packDocumentPackage({
    doc: {
      id: 'cloud-card-1', projectId: 'c7c-proj', title: 'Кэшированная карточка', type: 'card',
      width: 1080, height: 1350, background: '#ffffff', backgroundAlpha: 100,
      palette: [], rulers: [],
      elements: [{ id: 'r1', type: 'rect', name: 'Фон', x: 20, y: 20, w: 1040, h: 1310, fill: '#3366ff', opacity: 100 }],
      groups: [], createdAt: Date.parse('2026-12-08T10:00:00Z'), updatedAt: Date.parse('2026-12-09T10:00:00Z'),
    },
    project: { id: 'c7c-proj', name: 'Облако C7c' },
    revisionId: 'rev-1',
  });

  const { context, errors, trackPage } = await setupCloudMocks(browser, drive, {
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  trackPage(page);

  await openHome(page);
  await seedBrowserCloudCache(page, { cachedPacked });
  await context.setOffline(true);

  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });

  await page.locator('#figmaBatchSource').selectOption('cloud');
  await page.locator('#figmaBatchCloudStatus').waitFor({ state: 'visible' });
  await expect(page.locator('#figmaBatchCloudStatus')).toContainText('офлайн');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(2);

  // Cached item is enabled and labeled; uncached item is disabled and labeled
  const cachedRow = page.locator('#figmaBatchList .fb-item[data-doc-id="cloud-card-1"]');
  const uncachedRow = page.locator('#figmaBatchList .fb-item[data-doc-id="cloud-uncached-doc"]');
  await expect(cachedRow).toContainText('Кэш на устройстве');
  await expect(cachedRow.locator('input[type="checkbox"]')).toBeEnabled();
  await expect(uncachedRow).toContainText('Недоступен офлайн');
  await expect(uncachedRow.locator('input[type="checkbox"]')).toBeDisabled();

  // Check mobile viewport has zero horizontal overflow
  const metrics = await page.locator('#figmaBatchExportDialog').evaluate(dialog => {
    const content = dialog.querySelector('.backup-content');
    const dialogStyle = getComputedStyle(dialog);
    const contentStyle = getComputedStyle(content);
    return {
      dialogOverflow: dialogStyle.overflow,
      contentOverflowY: contentStyle.overflowY,
      horizontalOverflow: content.scrollWidth - content.clientWidth,
    };
  });
  expect(metrics.dialogOverflow).toBe('hidden');
  expect(metrics.contentOverflowY).toBe('auto');
  expect(metrics.horizontalOverflow).toBeLessThanOrEqual(1);

  // Export cached doc offline and decode real .kartobatch
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });
  await expect(page.locator('#figmaBatchResultsSummary')).toContainText('Документов: 1');

  const dlPromise = page.waitForEvent('download');
  await page.locator('#figmaBatchPartsList button').first().click();
  const download = await dlPromise;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const inspected = inspectBatchArchive(new Uint8Array(Buffer.concat(chunks)));
  await validateBatchPackages(inspected);
  expect(inspected.manifest.documents.length).toBe(1);
  expect(inspected.manifest.documents[0].documentId).toBe('cloud-card-1');

  // Verify isolated history key (not local history key)
  const historyKeys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kartochnaya-figma-batch-history-v1')));
  expect(historyKeys.some(k => k.startsWith('kartochnaya-figma-batch-history-v1:cloud:'))).toBe(true);
  expect(historyKeys.includes('kartochnaya-figma-batch-history-v1')).toBe(false);

  expect(errors).toEqual([]);
  await context.close();
});

test('C7c-R1 P1-1 & P2-1 browser: delayed report import ignores source/project/dialog switch and Cancel aborts pending listProjects', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await seedDriveCloudData(drive);

  let holdProjects = false;
  let releaseProjects;
  let heldProjectHits = 0;

  const { context, errors, trackPage } = await setupCloudMocks(browser, drive);
  const page = await context.newPage();
  trackPage(page);

  await context.route('https://www.googleapis.com/drive/v3/files*', async route => {
    const req = route.request();
    const url = req.url();
    if (holdProjects && url.includes('folder')) {
      heldProjectHits++;
      await new Promise(resolve => {
        releaseProjects = resolve;
        setTimeout(resolve, 4000);
      });
    }
    const res = await drive.request(url, { method: req.method(), body: req.postDataBuffer() });
    const headers = { ...Object.fromEntries(res.headers), 'Access-Control-Expose-Headers': 'Location, Range' };
    try {
      await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
    } catch {
      // Aborted by cancel.
    }
  });

  await openHome(page);

  // Connect Google Drive account
  await page.locator('[data-home-nav="data"]').click();
  await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveConnect')).toBeVisible();
  await page.locator('#driveConnect').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.locator('#googleDriveDialog [data-backup-close]').click();

  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });

  // Switch to cloud first so report import starts from cloud context
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchCloudStatus')).toContainText('онлайн');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(2);

  // P1-1: Hold File.prototype.text(), start report import in cloud, switch to local, then resolve
  await page.evaluate(() => {
    window.__reportResolvers = [];
    window.__origFileText = File.prototype.text;
    File.prototype.text = function () {
      return new Promise(resolve => {
        window.__reportResolvers.push(() => resolve(JSON.stringify({
          schemaVersion: 1,
          jobId: 'stale-cloud-job',
          projectId: 'cloud:0000000000000000:c7c-proj',
          status: 'completed',
          documents: [{ docIndex: 0, documentId: 'cloud-card-1', revisionId: 'rev-1', outcome: 'imported' }],
        })));
      });
    };
  });

  await page.locator('#figmaBatchReportInput').setInputFiles({
    name: 'stale-report.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  });
  await expect.poll(() => page.evaluate(() => window.__reportResolvers.length)).toBe(1);

  // Switch cloud -> local while file.text() is still pending (same account, still connected!)
  await page.locator('#figmaBatchSource').selectOption('local');
  await expect(page.locator('#figmaBatchNotice')).toContainText('Экспортируются сохранённые версии документов');
  const statusBeforeResolve = await page.locator('#figmaBatchStatus').textContent();

  // Resolve the stale cloud report AFTER switching to local
  await page.evaluate(() => {
    window.__reportResolvers[0]();
  });
  await page.waitForTimeout(150);
  await expect(page.locator('#figmaBatchReportStatus')).toHaveText('');
  await expect(page.locator('#figmaBatchStatus')).toHaveText(statusBeforeResolve);

  // Close & reopen dialog while another report read is pending
  await page.locator('#figmaBatchReportInput').setInputFiles({
    name: 'stale-local-report.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  });
  await expect.poll(() => page.evaluate(() => window.__reportResolvers.length)).toBe(2);
  await page.locator('#figmaBatchClose').click();
  await expect(page.locator('#figmaBatchExportDialog')).toBeHidden();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  await expect(page.locator('#figmaBatchNotice')).toContainText('Экспортируются сохранённые версии документов');
  const statusAfterReopen = await page.locator('#figmaBatchStatus').textContent();
  await page.evaluate(() => {
    window.__reportResolvers[1]();
    File.prototype.text = window.__origFileText;
  });
  await page.waitForTimeout(150);
  await expect(page.locator('#figmaBatchReportStatus')).toHaveText('');
  await expect(page.locator('#figmaBatchStatus')).toHaveText(statusAfterReopen);

  // P2-1: Cancel during pending listProjects (refresh=true when no project is selected)
  holdProjects = true;
  heldProjectHits = 0;
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchProject option')).toHaveCount(1);
  await page.evaluate(() => { document.getElementById('figmaBatchProject').value = ''; });
  await page.locator('#figmaBatchRefreshCloudBtn').click();
  await expect.poll(() => heldProjectHits).toBeGreaterThanOrEqual(1);
  await expect(page.locator('#figmaBatchCancelBtn')).toHaveText('Отмена');
  await page.locator('#figmaBatchCancelBtn').click();
  await expect(page.locator('#figmaBatchExportDialog')).toBeVisible();
  await expect(page.locator('#figmaBatchStatus')).toContainText('отменена');
  if (releaseProjects) releaseProjects();
  holdProjects = false;
  await page.waitForTimeout(150);
  const optCountAfterCancel = await page.locator('#figmaBatchProject option').count();
  expect(optCountAfterCancel).toBe(0);

  // P2-1: Competing cloud(refresh) -> local switch during slow listProjects must not clobber local
  holdProjects = true;
  const hitsBeforeRace = heldProjectHits;
  await page.locator('#figmaBatchRefreshCloudBtn').click();
  await expect.poll(() => heldProjectHits).toBeGreaterThan(hitsBeforeRace);
  await expect(page.locator('#figmaBatchCancelBtn')).toHaveText('Отмена');
  await page.locator('#figmaBatchSource').selectOption('local');
  await expect(page.locator('#figmaBatchNotice')).toContainText('Экспортируются сохранённые версии документов');
  if (releaseProjects) releaseProjects();
  holdProjects = false;
  await page.waitForTimeout(150);
  await expect(page.locator('#figmaBatchSource')).toHaveValue('local');
  await expect(page.locator('#figmaBatchCloudBar')).toBeHidden();

  expect(errors).toEqual([]);
  await context.close();
});

test('C7c-R1 P1-3 & P1-2 browser: per-slot auto-fit isolates colliding 400 from non-colliding 700 with zero FontFace leak', async ({ browser }) => {
  const { readFile } = await import('node:fs/promises');
  const { resolve } = await import('node:path');
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const { packDocumentPackage } = await import('../src/cloud/package.mjs');
  const { CLOUD_APP, encodeDocRevisionProperties } = await import('../src/cloud/google-drive/documents.mjs');
  const { sha256Hex } = await import('../src/exchange/sha256.mjs');
  const { inspectBatchArchive, validateBatchPackages } = await import('../src/editor/figma-batch-container.mjs');
  const { decodeExchange } = await import('../src/exchange/index.mjs');
  const { FIGMA_EXCHANGE_LIMITS } = await import('../src/exchange/adapters/figma-profile.mjs');

  const fontDir = resolve(__dirname, 'fixtures/fonts');
  const sansBytes = new Uint8Array(await readFile(resolve(fontDir, 'DejaVuSans.ttf')));
  const boldBytes = new Uint8Array(await readFile(resolve(fontDir, 'DejaVuSans-Bold.ttf')));
  const nimbusBytes = new Uint8Array(await readFile(resolve(fontDir, 'NimbusSans-Regular.otf')));
  const serifBytes = new Uint8Array(await readFile(resolve(fontDir, 'DejaVuSerif.ttf')));
  const sansDataUrl = `data:font/ttf;base64,${Buffer.from(sansBytes).toString('base64')}`;
  const boldDataUrl = `data:font/ttf;base64,${Buffer.from(boldBytes).toString('base64')}`;
  const nimbusDataUrl = `data:font/otf;base64,${Buffer.from(nimbusBytes).toString('base64')}`;
  const serifDataUrl = `data:font/ttf;base64,${Buffer.from(serifBytes).toString('base64')}`;
  const sansSha = sha256Hex(sansBytes);
  const boldSha = sha256Hex(boldBytes);
  const nimbusSha = sha256Hex(nimbusBytes);
  const serifSha = sha256Hex(serifBytes);

  const drive = mockDrive();
  const now = new Date().toISOString();
  const mk = (id, name, kind, parent, extra = {}) => {
    drive.files.set(id, {
      id, name, mimeType: 'application/vnd.google-apps.folder',
      createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      ...(parent ? { parents: [parent] } : {}),
      appProperties: { app: CLOUD_APP, kind, ...extra },
    });
  };
  mk('root-cloud', 'КАРТОЧНАЯ', 'cloud-root', null);
  mk('root-projects', 'Проекты', 'projects-root', 'root-cloud');
  mk('proj-root-pfont', 'Шрифты C7c-R1', 'project-root', 'root-projects', { projId: 'pfont' });
  mk('dir-pfont-card', 'Карточки', 'cards-dir', 'proj-root-pfont', { projId: 'pfont' });
  mk('dir-pfont-template', 'Шаблоны', 'templates-dir', 'proj-root-pfont', { projId: 'pfont' });
  mk('dir-pfont-thumb', 'Миниатюры', 'thumbs-dir', 'proj-root-pfont', { projId: 'pfont' });

  const doc = {
    id: 'font-slot-doc',
    projectId: 'pfont',
    title: 'Коллизия слотов',
    type: 'card',
    width: 1080,
    height: 1350,
    background: '#ffffff',
    backgroundAlpha: 100,
    palette: [],
    rulers: [],
    elements: [{
      id: 'txt-1',
      type: 'text',
      name: 'Заголовок',
      text: 'WWWMMM WWWMMM',
      x: 40, y: 40, w: 320, h: 120,
      fontFamily: 'BrandSlot',
      fontSize: 64,
      fontWeight: '400',
      fontStyle: 'normal',
      textColor: '#111111',
      fillOpacity: 100,
      autoFontSize: true,
      lineHeight: 1.15,
      letterSpacing: 0,
      textRuns: [{ start: 7, end: 13, style: { fontWeight: '700' } }],
    }],
    groups: [],
    createdAt: Date.parse('2026-12-10T10:00:00Z'),
    updatedAt: Date.parse('2026-12-10T10:00:00Z'),
  };

  // Embed Nimbus (Regular, 400) AND Serif (Book, 700) — BOTH collide with local BrandSlot 400 (Book) and 700 (Bold)!
  const packed = await packDocumentPackage({
    doc,
    project: { id: 'pfont', name: 'Шрифты C7c-R1' },
    fonts: [
      { id: 'emb-400', name: 'BrandSlot', family: 'BrandSlot', weight: 400, style: 'normal', exchangeStyle: 'Regular', signature: nimbusSha, data: nimbusDataUrl },
      { id: 'emb-700', name: 'BrandSlot', family: 'BrandSlot', weight: 700, style: 'normal', exchangeStyle: 'Book', signature: serifSha, data: serifDataUrl },
    ],
    revisionId: 'rev-1',
  });
  drive.files.set('f-font-slot-doc', {
    id: 'f-font-slot-doc',
    name: 'font-slot-doc.kartodoc',
    mimeType: 'application/vnd.kartochnaya.document+zip',
    size: String(packed.bytes.byteLength),
    sha256Checksum: packed.sha256,
    createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
    parents: ['dir-pfont-card'],
    appProperties: encodeDocRevisionProperties({
      projectId: 'pfont', docId: doc.id, docType: 'card', revId: 'rev-1', docSha: packed.sha256,
      width: doc.width, height: doc.height, slideCount: 1,
      createdAt: doc.createdAt, updatedAt: doc.updatedAt, title: doc.title,
    }),
  });
  drive.media.set('f-font-slot-doc', packed.bytes.slice());

  const { context, errors, trackPage } = await setupCloudMocks(browser, drive);
  const page = await context.newPage();
  trackPage(page);

  await openHome(page);
  // Seed colliding local BrandSlot 400 (DejaVuSans -> 'Book') and matching local BrandSlot 700 (DejaVuSans-Bold -> 'Bold')
  await page.evaluate(async ({ sData, bData, sSha, bSha }) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('kartochnaya_local_v1', 4);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('fonts', 'readwrite');
      tx.objectStore('fonts').put({
        id: 'local-brand-400', name: 'BrandSlot', family: 'BrandSlot',
        weight: '400', style: 'normal', exchangeStyle: 'Book', signature: sSha, data: sData,
      });
      tx.objectStore('fonts').put({
        id: 'local-brand-700', name: 'BrandSlot', family: 'BrandSlot',
        weight: '700', style: 'normal', exchangeStyle: 'Bold', signature: bSha, data: bData,
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }, { sData: sansDataUrl, bData: boldDataUrl, sSha: sansSha, bSha: boldSha });

  await page.reload();
  await openHome(page);

  // Connect Google Drive account
  await page.locator('[data-home-nav="data"]').click();
  await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveConnect')).toBeVisible();
  await page.locator('#driveConnect').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.locator('#googleDriveDialog [data-backup-close]').click();

  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(1);

  const fontCountBefore = await page.evaluate(() => document.fonts.size);
  await page.locator('#figmaBatchSelectVisible').click();
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });
  const fontCountAfter = await page.evaluate(() => document.fonts.size);
  expect(fontCountAfter).toBe(fontCountBefore);

  const dlPromise = page.waitForEvent('download');
  await page.locator('#figmaBatchPartsList button').first().click();
  const download = await dlPromise;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const inspected = inspectBatchArchive(new Uint8Array(Buffer.concat(chunks)));
  await validateBatchPackages(inspected);

  const docEntry = inspected.manifest.documents[0];
  const decoded = decodeExchange(inspected.packages.get(docEntry.packagePath), { limits: FIGMA_EXCHANGE_LIMITS });
  const textNode = decoded.value.documents[0].slides[0].nodes[0];
  expect(textNode.text.base.font.family).toBe('BrandSlot');
  expect(textNode.text.base.font.style).toBe('Regular');
  expect(textNode.text.runs.length).toBe(1);
  expect(textNode.text.runs[0].font.family).toBe('BrandSlot');
  expect(textNode.text.runs[0].font.style).toBe('Book');
  // Auto-fit must have run and computed a reduced size without leaking C7c alias
  expect(textNode.text.base.size).toBeLessThan(64);
  expect(JSON.stringify(decoded.value).includes('C7c')).toBe(false);

  expect(errors).toEqual([]);
  await context.close();
});

test('C7c-R1 P1-4 browser: delayed partial-confirm blocks archive when ready doc updated remotely', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const { packDocumentPackage } = await import('../src/cloud/package.mjs');
  const { CLOUD_APP, encodeDocRevisionProperties } = await import('../src/cloud/google-drive/documents.mjs');
  const drive = mockDrive();
  const now = new Date().toISOString();
  const mk = (id, name, kind, parent, extra = {}) => {
    drive.files.set(id, {
      id, name, mimeType: 'application/vnd.google-apps.folder',
      createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      ...(parent ? { parents: [parent] } : {}),
      appProperties: { app: CLOUD_APP, kind, ...extra },
    });
  };
  mk('root-cloud', 'КАРТОЧНАЯ', 'cloud-root', null);
  mk('root-projects', 'Проекты', 'projects-root', 'root-cloud');
  mk('proj-root-ppart', 'Частичный', 'project-root', 'root-projects', { projId: 'ppart' });
  mk('dir-ppart-card', 'Карточки', 'cards-dir', 'proj-root-ppart', { projId: 'ppart' });
  mk('dir-ppart-template', 'Шаблоны', 'templates-dir', 'proj-root-ppart', { projId: 'ppart' });
  mk('dir-ppart-thumb', 'Миниатюры', 'thumbs-dir', 'proj-root-ppart', { projId: 'ppart' });

  const addDoc = async (doc, revId = 'rev-1', parentRev = null) => {
    const packed = await packDocumentPackage({ doc, project: { id: 'ppart', name: 'Частичный' }, revisionId: revId, parentRevisionId: parentRev });
    const fileId = `f-${doc.id}-${revId}`;
    drive.files.set(fileId, {
      id: fileId, name: `${doc.id}.kartodoc`, mimeType: 'application/vnd.kartochnaya.document+zip',
      size: String(packed.bytes.byteLength), sha256Checksum: packed.sha256,
      createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      parents: ['dir-ppart-card'],
      appProperties: encodeDocRevisionProperties({
        projectId: 'ppart', docId: doc.id, docType: 'card', revId, parentRev,
        docSha: packed.sha256, width: doc.width, height: doc.height, slideCount: 1,
        createdAt: doc.createdAt, updatedAt: doc.updatedAt, title: doc.title,
      }),
    });
    drive.media.set(fileId, packed.bytes.slice());
  };

  const goodDoc = {
    id: 'good-1', projectId: 'ppart', title: 'Готовая карточка', type: 'card',
    width: 1080, height: 1080, background: '#ffffff', backgroundAlpha: 100,
    palette: [], rulers: [],
    elements: [{ id: 'r1', type: 'rect', name: 'Фон', x: 10, y: 10, w: 1000, h: 1000, fill: '#3366ff', opacity: 100 }],
    groups: [], createdAt: Date.parse('2026-12-10T10:00:00Z'), updatedAt: Date.parse('2026-12-10T10:00:00Z'),
  };
  const badDoc = {
    id: 'bad-1', projectId: 'ppart', title: 'Карточка с ошибкой', type: 'card',
    width: 1080, height: 1080, background: '#ffffff', backgroundAlpha: 100,
    palette: [], rulers: [],
    elements: [{
      id: 't1', type: 'text', name: 'Шрифт', text: 'Нет шрифта', x: 10, y: 10, w: 400, h: 100,
      fontFamily: 'DefinitelyMissingC7cR1Font', fontSize: 32, fontWeight: '400', fontStyle: 'normal',
      textColor: '#000000', fillOpacity: 100,
    }],
    groups: [], createdAt: Date.parse('2026-12-10T10:00:00Z'), updatedAt: Date.parse('2026-12-10T10:00:00Z'),
  };
  await addDoc(goodDoc, 'rev-1', null);
  await addDoc(badDoc, 'rev-1', null);

  const { context, errors, trackPage } = await setupCloudMocks(browser, drive);
  const page = await context.newPage();
  trackPage(page);

  await openHome(page);
  await page.locator('[data-home-nav="data"]').click();
  await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveConnect')).toBeVisible();
  await page.locator('#driveConnect').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.locator('#googleDriveDialog [data-backup-close]').click();

  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(2);

  await page.locator('#figmaBatchSelectVisible').click();
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchPartialSection').waitFor({ state: 'visible' });

  // Update goodDoc remotely while user pauses on partial-confirm
  await addDoc({ ...goodDoc, title: 'Готовая карточка V2' }, 'rev-2', 'rev-1');

  await page.locator('#figmaBatchContinueReadyBtn').click();
  await expect(page.locator('#figmaBatchSelectSection')).toBeVisible();
  await expect(page.locator('#figmaBatchResultsSection')).toBeHidden();
  await expect(page.locator('#figmaBatchStatus')).toContainText('обновился');

  // Verify NO archive/history was recorded for the drifted run
  const historyKeys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kartochnaya-figma-batch-history-v1')));
  expect(historyKeys.length).toBe(0);

  expect(errors).toEqual([]);
  await context.close();
});

function createBarrier() {
  let arrivedResolve;
  let releaseResolve;
  let settledResolve;
  const arrived = new Promise(resolve => { arrivedResolve = resolve; });
  const gate = new Promise(resolve => { releaseResolve = resolve; });
  const settled = new Promise(resolve => { settledResolve = resolve; });
  let mode = 'fulfill';
  let armed = false;
  let hitCount = 0;
  return {
    arrived,
    gate,
    settled,
    arm() { armed = true; },
    disarm() { armed = false; },
    isArmed() { return armed; },
    hits() { return hitCount; },
    arrive() { hitCount++; arrivedResolve(); },
    release(nextMode = 'fulfill') { mode = nextMode; releaseResolve(nextMode); },
    getMode() { return mode; },
    markSettled() { settledResolve(); },
  };
}

async function flushUi(page) {
  await page.evaluate(() => new Promise(resolve => {
    Promise.resolve()
      .then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      .then(resolve);
  }));
}

async function connectMockDrive(page) {
  await page.locator('[data-home-nav="data"]').click();
  await page.locator('#googleDriveCard').click();
  await page.locator('#driveAccountsTab').click();
  await page.locator('#driveAdd').click();
  await expect(page.locator('#driveConnect')).toBeVisible();
  await page.locator('#driveConnect').click();
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.locator('#googleDriveDialog [data-backup-close]').click();
}

async function seedProjectDocs(drive, projectId, projectName, docs) {
  const { packDocumentPackage } = await import('../src/cloud/package.mjs');
  const { CLOUD_APP, encodeDocRevisionProperties } = await import('../src/cloud/google-drive/documents.mjs');
  const now = new Date().toISOString();
  const mk = (id, name, kind, parent, extra = {}) => {
    drive.files.set(id, {
      id, name, mimeType: 'application/vnd.google-apps.folder',
      createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      ...(parent ? { parents: [parent] } : {}),
      appProperties: { app: CLOUD_APP, kind, ...extra },
    });
  };
  if (!drive.files.has('root-cloud')) mk('root-cloud', 'КАРТОЧНАЯ', 'cloud-root', null);
  if (!drive.files.has('root-projects')) mk('root-projects', 'Проекты', 'projects-root', 'root-cloud');
  mk(`proj-root-${projectId}`, projectName, 'project-root', 'root-projects', { projId: projectId });
  mk(`dir-${projectId}-card`, 'Карточки', 'cards-dir', `proj-root-${projectId}`, { projId: projectId });
  mk(`dir-${projectId}-template`, 'Шаблоны', 'templates-dir', `proj-root-${projectId}`, { projId: projectId });
  mk(`dir-${projectId}-thumb`, 'Миниатюры', 'thumbs-dir', `proj-root-${projectId}`, { projId: projectId });

  for (const doc of docs) {
    const revId = doc._revId || 'rev-1';
    const packed = await packDocumentPackage({
      doc,
      project: { id: projectId, name: projectName },
      revisionId: revId,
      parentRevisionId: null,
    });
    const fileId = `f-${projectId}-${doc.id}-${revId}`;
    drive.files.set(fileId, {
      id: fileId,
      name: `${doc.id}.kartodoc`,
      mimeType: 'application/vnd.kartochnaya.document+zip',
      size: String(packed.bytes.byteLength),
      sha256Checksum: packed.sha256,
      createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      parents: [`dir-${projectId}-${doc.type}`],
      appProperties: encodeDocRevisionProperties({
        projectId, docId: doc.id, docType: doc.type, revId,
        docSha: packed.sha256, width: doc.width, height: doc.height,
        slideCount: doc.slides?.length || 1,
        createdAt: doc.createdAt || 0, updatedAt: doc.updatedAt || 0, title: doc.title,
      }),
    });
    drive.media.set(fileId, packed.bytes.slice());
  }
}

async function installDriveBarrierRoute(context, drive, getBarrier) {
  await context.route('https://www.googleapis.com/drive/v3/files*', async route => {
    const req = route.request();
    const url = req.url();
    const parsedUrl = new URL(url);
    const query = parsedUrl.searchParams.get('q') || '';
    const isMedia = parsedUrl.searchParams.get('alt') === 'media';
    const barrier = getBarrier(query, isMedia, req.method(), url);
    if (barrier) {
      barrier.disarm();
      barrier.arrive();
      const mode = await barrier.gate;
      if (mode === 'reject') {
        try {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 500, message: 'Injected barrier error' } }),
          });
        } catch {
          // Request already aborted by client.
        }
        barrier.markSettled();
        return;
      }
    }
    const res = await drive.request(url, { method: req.method(), body: req.postDataBuffer() });
    const headers = { ...Object.fromEntries(res.headers), 'Access-Control-Expose-Headers': 'Location, Range' };
    try {
      await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
    } catch {
      // Request already aborted by client.
    }
    if (barrier) barrier.markSettled();
  });
}

function makeSimpleRectDoc(projectId, id, title, color = '#3366ff') {
  return {
    id, projectId, title, type: 'card',
    width: 1080, height: 1080, background: '#ffffff', backgroundAlpha: 100,
    palette: [], rulers: [],
    elements: [{ id: `r-${id}`, type: 'rect', name: 'Фон', x: 10, y: 10, w: 1000, h: 1000, fill: color, opacity: 100 }],
    groups: [], createdAt: Date.parse('2026-12-10T10:00:00Z'), updatedAt: Date.parse('2026-12-10T10:00:00Z'),
  };
}

function makeMissingFontDoc(projectId, id, title) {
  return {
    id, projectId, title, type: 'card',
    width: 1080, height: 1080, background: '#ffffff', backgroundAlpha: 100,
    palette: [], rulers: [],
    elements: [{
      id: `t-${id}`, type: 'text', name: 'Шрифт', text: 'Нет шрифта', x: 10, y: 10, w: 400, h: 100,
      fontFamily: 'DefinitelyMissingC7cR2Font', fontSize: 32, fontWeight: '400', fontStyle: 'normal',
      textColor: '#000000', fillOpacity: 100,
    }],
    groups: [], createdAt: Date.parse('2026-12-10T10:00:00Z'), updatedAt: Date.parse('2026-12-10T10:00:00Z'),
  };
}

test('C7c-R2 P1-R2-1 browser: Cancel and Escape during blocked final scanDocument abort finalization without history or archives (success & reject)', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await seedProjectDocs(drive, 'pfin', 'Финализация', [
    makeSimpleRectDoc('pfin', 'doc-1', 'Карточка 1', '#3366ff'),
    makeSimpleRectDoc('pfin', 'doc-2', 'Карточка 2', '#22aa66'),
  ]);

  let activeBarrier = null;
  const { context, errors, trackPage } = await setupCloudMocks(browser, drive);
  const page = await context.newPage();
  trackPage(page);

  await installDriveBarrierRoute(context, drive, (query, isMedia, method) => {
    if (
      activeBarrier?.isArmed() &&
      method === 'GET' &&
      !isMedia &&
      query.includes("'doc-rev'") &&
      query.includes("key='projId' and value='pfin'") &&
      !query.includes("key='docId'")
    ) {
      return activeBarrier;
    }
    return null;
  });

  await openHome(page);
  await connectMockDrive(page);

  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(2);

  // Trigger run #1 with barrier armed right before clicking run:
  // prepareBatchDocuments uses single-doc scans (key='docId'), so the first
  // multi-doc scan is finalizeParts' verifyDocumentsUnchanged.
  const barrier1 = createBarrier();
  activeBarrier = barrier1;
  barrier1.arm();
  await page.locator('#figmaBatchSelectVisible').click();
  await page.locator('#figmaBatchRunBtn').click();

  await barrier1.arrived;
  await expect(page.locator('#figmaBatchCancelBtn')).toHaveText('Отмена');
  await page.locator('#figmaBatchCancelBtn').click();
  await expect(page.locator('#figmaBatchSelectSection')).toBeVisible();
  await expect(page.locator('#figmaBatchResultsSection')).toBeHidden();

  barrier1.release('fulfill');
  await barrier1.settled;
  await flushUi(page);

  await expect(page.locator('#figmaBatchResultsSection')).toBeHidden();
  await expect(page.locator('#figmaBatchPartsList li')).toHaveCount(0);
  await expect(page.locator('#figmaBatchSelectSection')).toBeVisible();
  const histAfterCancel = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kartochnaya-figma-batch-history-v1')));
  expect(histAfterCancel.length).toBe(0);

  // Run #2: hold final multi-doc scanDocument -> press Escape -> release REJECT
  const barrier2 = createBarrier();
  activeBarrier = barrier2;
  barrier2.arm();
  await page.locator('#figmaBatchRunBtn').click();
  await barrier2.arrived;
  await expect(page.locator('#figmaBatchCancelBtn')).toHaveText('Отмена');
  await page.keyboard.press('Escape');
  await expect(page.locator('#figmaBatchExportDialog')).toBeVisible();
  await expect(page.locator('#figmaBatchSelectSection')).toBeVisible();

  barrier2.release('reject');
  await barrier2.settled;
  await flushUi(page);

  await expect(page.locator('#figmaBatchExportDialog')).toBeVisible();
  await expect(page.locator('#figmaBatchResultsSection')).toBeHidden();
  await expect(page.locator('#figmaBatchPartsList li')).toHaveCount(0);
  const histAfterEsc = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kartochnaya-figma-batch-history-v1')));
  expect(histAfterEsc.length).toBe(0);

  expect(errors).toEqual([]);
  await context.close();
});

test('C7c-R2 P1-R2-1 & P1-R2-2 browser: partial-confirm finalization Cancel + same-project rerun and stale reject isolation', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const { inspectBatchArchive, validateBatchPackages } = await import('../src/editor/figma-batch-container.mjs');
  const drive = mockDrive();
  await seedProjectDocs(drive, 'ppart2', 'Частичный R2', [
    makeSimpleRectDoc('ppart2', 'good-1', 'Готовая карточка', '#3366ff'),
    makeMissingFontDoc('ppart2', 'bad-1', 'Битая карточка'),
  ]);

  let activeBarrier = null;
  const { context, errors, trackPage } = await setupCloudMocks(browser, drive);
  const page = await context.newPage();
  trackPage(page);

  await installDriveBarrierRoute(context, drive, (query, isMedia, method) => {
    if (
      activeBarrier?.isArmed() &&
      method === 'GET' &&
      !isMedia &&
      query.includes("'doc-rev'") &&
      query.includes("key='docId' and value='good-1'")
    ) {
      return activeBarrier;
    }
    return null;
  });

  await openHome(page);
  await connectMockDrive(page);

  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(2);

  // Pass 1: stale SUCCESS from Run #1 must not overwrite Run #2 results or history
  await page.locator('#figmaBatchSelectVisible').click();
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchPartialSection').waitFor({ state: 'visible' });

  const barrier1 = createBarrier();
  activeBarrier = barrier1;
  barrier1.arm();
  await page.locator('#figmaBatchContinueReadyBtn').click();
  await barrier1.arrived;
  await expect(page.locator('#figmaBatchPartialSection')).toBeHidden();
  await expect(page.locator('#figmaBatchCancelBtn')).toHaveText('Отмена');
  await page.locator('#figmaBatchCancelBtn').click();
  await expect(page.locator('#figmaBatchSelectSection')).toBeVisible();

  // Start Run #2 in the SAME project for good-1 only (no barrier)
  await page.locator('#figmaBatchClearSelection').click();
  await page.locator('#figmaBatchList .fb-item[data-doc-id="good-1"] input[type="checkbox"]').check();
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });
  const run2Summary = await page.locator('#figmaBatchResultsSummary').textContent();
  expect(run2Summary).toContain('Документов: 1');
  expect(run2Summary).not.toContain('Исключено с ошибками');

  const historyJobCountBefore = await page.evaluate(() => {
    const k = Object.keys(localStorage).find(x => x.startsWith('kartochnaya-figma-batch-history-v1:cloud:'));
    return k ? JSON.parse(localStorage.getItem(k)).jobs.length : 0;
  });
  expect(historyJobCountBefore).toBe(1);

  // Release stale Run #1 SUCCESS after Run #2 finished
  barrier1.release('fulfill');
  await barrier1.settled;
  await flushUi(page);

  await expect(page.locator('#figmaBatchResultsSection')).toBeVisible();
  await expect(page.locator('#figmaBatchResultsSummary')).toHaveText(run2Summary);
  const historyJobCountAfter = await page.evaluate(() => {
    const k = Object.keys(localStorage).find(x => x.startsWith('kartochnaya-figma-batch-history-v1:cloud:'));
    return k ? JSON.parse(localStorage.getItem(k)).jobs.length : 0;
  });
  expect(historyJobCountAfter).toBe(1);

  // Run #2 archive MUST still be downloadable and valid
  const dl1Promise = page.waitForEvent('download');
  await page.locator('#figmaBatchPartsList button').first().click();
  const dl1 = await dl1Promise;
  const s1 = await dl1.createReadStream();
  const c1 = [];
  for await (const chunk of s1) c1.push(chunk);
  const ins1 = inspectBatchArchive(new Uint8Array(Buffer.concat(c1)));
  await validateBatchPackages(ins1);
  expect(ins1.manifest.documents.map(d => d.documentId)).toEqual(['good-1']);

  // Pass 2: stale REJECT from Run A must not clobber Run B's partial-confirm or Run B's continueReadyBtn
  await page.locator('#figmaBatchNewRunBtn').click();
  await page.locator('#figmaBatchSelectVisible').click();
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchPartialSection').waitFor({ state: 'visible' });

  const barrier2 = createBarrier();
  activeBarrier = barrier2;
  barrier2.arm();
  await page.locator('#figmaBatchContinueReadyBtn').click();
  await barrier2.arrived;
  await page.locator('#figmaBatchCancelBtn').click();
  await expect(page.locator('#figmaBatchSelectSection')).toBeVisible();

  // Start Run B -> lands in partial-confirm
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchPartialSection').waitFor({ state: 'visible' });
  await expect(page.locator('#figmaBatchContinueReadyBtn')).toBeEnabled();

  // Release Run A with HTTP 500 reject while Run B is in partial-confirm
  barrier2.release('reject');
  await barrier2.settled;
  await flushUi(page);

  await expect(page.locator('#figmaBatchPartialSection')).toBeVisible();
  await expect(page.locator('#figmaBatchContinueReadyBtn')).toBeEnabled();

  // Run B continues and produces a valid downloadable archive
  await page.locator('#figmaBatchContinueReadyBtn').click();
  await page.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });
  const dl2Promise = page.waitForEvent('download');
  await page.locator('#figmaBatchPartsList button').first().click();
  const dl2 = await dl2Promise;
  const s2 = await dl2.createReadStream();
  const c2 = [];
  for await (const chunk of s2) c2.push(chunk);
  const ins2 = inspectBatchArchive(new Uint8Array(Buffer.concat(c2)));
  await validateBatchPackages(ins2);
  expect(ins2.manifest.documents.map(d => d.documentId)).toEqual(['good-1']);

  // Pass 3: close & reopen dialog while Run X finalization is blocked, build Run Y to done,
  // then release Run X with HTTP 500 reject -> Run Y archive stays intact and downloadable.
  await page.locator('#figmaBatchNewRunBtn').click();
  await page.locator('#figmaBatchSelectVisible').click();
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchPartialSection').waitFor({ state: 'visible' });

  const barrier3 = createBarrier();
  activeBarrier = barrier3;
  barrier3.arm();
  await page.locator('#figmaBatchContinueReadyBtn').click();
  await barrier3.arrived;
  await page.locator('#figmaBatchClose').click();
  await expect(page.locator('#figmaBatchExportDialog')).toBeHidden();

  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(2);
  await page.locator('#figmaBatchClearSelection').click();
  await page.locator('#figmaBatchList .fb-item[data-doc-id="good-1"] input[type="checkbox"]').check();
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });

  barrier3.release('reject');
  await barrier3.settled;
  await flushUi(page);

  await expect(page.locator('#figmaBatchResultsSection')).toBeVisible();
  const dl3Promise = page.waitForEvent('download');
  await page.locator('#figmaBatchPartsList button').first().click();
  const dl3 = await dl3Promise;
  const s3 = await dl3.createReadStream();
  const c3 = [];
  for await (const chunk of s3) c3.push(chunk);
  const ins3 = inspectBatchArchive(new Uint8Array(Buffer.concat(c3)));
  await validateBatchPackages(ins3);
  expect(ins3.manifest.documents.map(d => d.documentId)).toEqual(['good-1']);

  expect(errors).toEqual([]);
  await context.close();
});

test('C7c-R2 P2-R2-3 browser: project switch + Cancel clears stale catalog in both cloud and local modes (success & reject)', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await seedProjectDocs(drive, 'proj-a', 'Проект A', [makeSimpleRectDoc('proj-a', 'doc-a1', 'Документ A1', '#3366ff')]);
  // Seed proj-b folders empty during initial connect so ctx.catalog for proj-b is empty
  // (hasCachedCatalog === false), ensuring A -> B hits real Drive HTTP scanCatalog!
  await seedProjectDocs(drive, 'proj-b', 'Проект B', []);

  let activeBarrier = null;
  const { context, errors, trackPage } = await setupCloudMocks(browser, drive);
  const page = await context.newPage();
  trackPage(page);

  await installDriveBarrierRoute(context, drive, (query, isMedia, method) => {
    if (
      activeBarrier?.isArmed() &&
      method === 'GET' &&
      !isMedia &&
      query.includes("'doc-rev'") &&
      query.includes("key='projId' and value='proj-b'")
    ) {
      return activeBarrier;
    }
    return null;
  });

  await openHome(page);
  // Seed two local projects for the local-mode P2-R2-3 check
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('kartochnaya_local_v1', 4);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['projects', 'docs'], 'readwrite');
      tx.objectStore('projects').put({ id: 'local-a', name: 'Локальный A', createdAt: 1000, updatedAt: 2000 });
      tx.objectStore('projects').put({ id: 'local-b', name: 'Локальный B', createdAt: 1000, updatedAt: 2000 });
      tx.objectStore('docs').put({
        id: 'doc-la', projectId: 'local-a', title: 'Локальный док A', type: 'card',
        width: 1080, height: 1080, background: '#ffffff', backgroundAlpha: 100,
        elements: [{ id: 'la-r', type: 'rect', name: 'R', x: 10, y: 10, w: 100, h: 100, fill: '#3366ff', opacity: 100 }],
        groups: [], createdAt: Date.parse('2026-12-10T10:00:00Z'), updatedAt: Date.parse('2026-12-10T10:00:00Z'),
      });
      tx.objectStore('docs').put({
        id: 'doc-lb', projectId: 'local-b', title: 'Локальный док B', type: 'card',
        width: 1080, height: 1080, background: '#ffffff', backgroundAlpha: 100,
        elements: [{ id: 'lb-r', type: 'rect', name: 'R', x: 10, y: 10, w: 100, h: 100, fill: '#22aa66', opacity: 100 }],
        groups: [], createdAt: Date.parse('2026-12-10T10:00:00Z'), updatedAt: Date.parse('2026-12-10T10:00:00Z'),
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  });

  await page.reload();
  await openHome(page);
  const initialProjBScan = page.waitForResponse(res => {
    if (!res.url().includes('/drive/v3/files')) return false;
    const u = new URL(res.url());
    return u.searchParams.get('alt') !== 'media' &&
      (u.searchParams.get('q') || '').includes("'doc-rev'") &&
      (u.searchParams.get('q') || '').includes("key='projId' and value='proj-b'");
  });
  await connectMockDrive(page);
  await initialProjBScan;
  await flushUi(page);
  await seedProjectDocs(drive, 'proj-b', 'Проект B', [makeSimpleRectDoc('proj-b', 'doc-b1', 'Документ B1', '#22aa66')]);

  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });

  // --- Cloud path ---
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await page.locator('#figmaBatchProject').selectOption('proj-a');
  await expect(page.locator('#figmaBatchList .fb-item[data-doc-id="doc-a1"]')).toHaveCount(1);

  // Switch A -> B (held), verify A cleared during loading, Cancel, release SUCCESS
  const cloudBarrier1 = createBarrier();
  activeBarrier = cloudBarrier1;
  cloudBarrier1.arm();
  await page.locator('#figmaBatchProject').selectOption('proj-b');
  await cloudBarrier1.arrived;

  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(0);
  await expect(page.locator('#figmaBatchSelectAllProject')).toBeDisabled();
  await expect(page.locator('#figmaBatchRunBtn')).toBeDisabled();
  await page.locator('#figmaBatchSearch').fill('A1');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(0);
  await page.locator('#figmaBatchSearch').fill('');

  await page.locator('#figmaBatchCancelBtn').click();
  await expect(page.locator('#figmaBatchStatus')).toContainText('отменена');
  await expect(page.locator('#figmaBatchProject')).toHaveValue('proj-b');
  cloudBarrier1.release('fulfill');
  await cloudBarrier1.settled;
  await flushUi(page);

  await page.locator('#figmaBatchMode').selectOption('manual');
  await page.locator('#figmaBatchSearch').fill('');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(0);
  await expect(page.locator('#figmaBatchSelectAllProject')).toBeDisabled();
  await expect(page.locator('#figmaBatchSelectVisible')).toBeDisabled();
  await expect(page.locator('#figmaBatchCounter')).toContainText('Выбрано: 0 док. · 0 холстов');
  await expect(page.locator('#figmaBatchRunBtn')).toBeDisabled();

  // Repeat A -> B -> Cancel -> release REJECT
  await page.locator('#figmaBatchProject').selectOption('proj-a');
  await expect(page.locator('#figmaBatchList .fb-item[data-doc-id="doc-a1"]')).toHaveCount(1);
  const cloudBarrier2 = createBarrier();
  activeBarrier = cloudBarrier2;
  cloudBarrier2.arm();
  await page.locator('#figmaBatchProject').selectOption('proj-b');
  await cloudBarrier2.arrived;
  await page.locator('#figmaBatchCancelBtn').click();
  await expect(page.locator('#figmaBatchStatus')).toContainText('отменена');
  cloudBarrier2.release('reject');
  await cloudBarrier2.settled;
  await flushUi(page);

  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(0);
  await expect(page.locator('#figmaBatchRunBtn')).toBeDisabled();
  await expect(page.locator('#figmaBatchStatus')).toContainText('отменена');

  // Unblocked refresh loads proj-b cleanly
  await page.locator('#figmaBatchRefreshCloudBtn').click();
  await expect(page.locator('#figmaBatchList .fb-item[data-doc-id="doc-b1"]')).toHaveCount(1);
  await expect(page.locator('#figmaBatchSelectAllProject')).toBeEnabled();

  // --- Local path ---
  await page.locator('#figmaBatchSource').selectOption('local');
  await page.locator('#figmaBatchProject').selectOption('local-a');
  await expect(page.locator('#figmaBatchList .fb-item[data-doc-id="doc-la"]')).toHaveCount(1);

  await page.evaluate(() => {
    window.__origIdbTx = IDBDatabase.prototype.transaction;
    window.__idbGate = null;
    window.__holdNextDocsTx = false;
    IDBDatabase.prototype.transaction = function (storeNames, mode, ...rest) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      if (window.__holdNextDocsTx && mode === 'readonly' && names.length === 1 && names[0] === 'docs') {
        window.__holdNextDocsTx = false;
        let arrived;
        let release;
        const gate = {
          arrived: new Promise(r => { arrived = r; }),
          release: (shouldError = false) => release(shouldError),
          aborted: false,
        };
        window.__idbGate = gate;
        const fakeTx = {
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          abort() {
            gate.aborted = true;
            if (typeof fakeTx.onabort === 'function') fakeTx.onabort();
          },
          objectStore() {
            return {
              openCursor() {
                const req = { result: null, onsuccess: null, onerror: null };
                arrived();
                new Promise(r => { release = r; }).then(shouldError => {
                  if (gate.aborted) return;
                  if (shouldError) {
                    fakeTx.error = new Error('Injected local IDB error');
                    if (typeof fakeTx.onerror === 'function') fakeTx.onerror();
                    return;
                  }
                  if (typeof req.onsuccess === 'function') req.onsuccess();
                  if (typeof fakeTx.oncomplete === 'function') fakeTx.oncomplete();
                });
                return req;
              },
            };
          },
        };
        return fakeTx;
      }
      return window.__origIdbTx.call(this, storeNames, mode, ...rest);
    };
  });

  await page.evaluate(() => { window.__holdNextDocsTx = true; });
  await page.locator('#figmaBatchProject').selectOption('local-b');
  await expect.poll(() => page.evaluate(() => Boolean(window.__idbGate))).toBe(true);
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(0);
  await expect(page.locator('#figmaBatchRunBtn')).toBeDisabled();

  await page.locator('#figmaBatchCancelBtn').click();
  await expect(page.locator('#figmaBatchStatus')).toContainText('отменена');
  await page.evaluate(() => window.__idbGate.release(false));
  await flushUi(page);

  await page.locator('#figmaBatchSearch').fill('A');
  await page.locator('#figmaBatchSearch').fill('');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(0);
  await expect(page.locator('#figmaBatchSelectAllProject')).toBeDisabled();
  await expect(page.locator('#figmaBatchRunBtn')).toBeDisabled();

  // Restore IDB prototype and verify local-b loads cleanly
  await page.evaluate(() => {
    IDBDatabase.prototype.transaction = window.__origIdbTx;
  });
  await page.locator('#figmaBatchProject').selectOption('local-a');
  await expect(page.locator('#figmaBatchList .fb-item[data-doc-id="doc-la"]')).toHaveCount(1);
  await page.locator('#figmaBatchProject').selectOption('local-b');
  await expect(page.locator('#figmaBatchList .fb-item[data-doc-id="doc-lb"]')).toHaveCount(1);

  expect(errors).toEqual([]);
  await context.close();
});

test('C7c-R2 P3-R2-5 browser: metadata badge distinguishes broken metadata vs truncated title, and delayed handleReportFile is invalidated by batch start', async ({ browser }) => {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await seedProjectDocs(drive, 'proj-rep', 'Отчёты R2', [
    makeSimpleRectDoc('proj-rep', 'rep-doc-1', 'Карточка для отчёта', '#3366ff'),
  ]);

  const { context, errors, trackPage } = await setupCloudMocks(browser, drive);
  const page = await context.newPage();
  trackPage(page);

  await openHome(page);
  // Seed offline cloud cache rows: one truncated title only, one structurally broken metadata
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('kartochnaya_local_v1', 4);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['cloud_projects', 'cloud_catalog'], 'readwrite');
      tx.objectStore('cloud_projects').put({
        clientId: 'c7c.apps.googleusercontent.com', accountId: 'c7c-user-1',
        projectId: 'proj-meta-ui', name: 'Метаданные UI', folderId: 'proj-root-meta', dirs: {},
      });
      tx.objectStore('cloud_catalog').put({
        clientId: 'c7c.apps.googleusercontent.com', accountId: 'c7c-user-1', projectId: 'proj-meta-ui',
        docId: 'doc-trunc-only', revisionId: 'rev-1', parentRevisionId: null, mergedRevisionIds: [],
        head: true, docType: 'card', title: 'Длинное название', titleTruncated: true, deleted: false,
        width: 1080, height: 1350, slideCount: 1, createdAt: 1000, updatedAt: 2000,
        sourceFileId: 'f-trunc', sourceSizeBytes: 100, sourceSha256: '1'.repeat(64), epoch: '', conflict: false,
      });
      tx.objectStore('cloud_catalog').put({
        clientId: 'c7c.apps.googleusercontent.com', accountId: 'c7c-user-1', projectId: 'proj-meta-ui',
        docId: 'doc-broken-meta', revisionId: '', parentRevisionId: null, mergedRevisionIds: [],
        head: true, docType: 'mystery', title: 'Битая запись', titleTruncated: false, deleted: false,
        width: null, height: null, slideCount: 0, createdAt: 0, updatedAt: 0,
        sourceFileId: 'f-broken', sourceSizeBytes: 100, sourceSha256: '2'.repeat(64), epoch: '', conflict: false,
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  });

  // Check metadata badges in offline cache view (zero Drive overwrite)
  await context.setOffline(true);
  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(2);

  const truncRow = page.locator('#figmaBatchList .fb-item[data-doc-id="doc-trunc-only"]');
  const brokenRow = page.locator('#figmaBatchList .fb-item[data-doc-id="doc-broken-meta"]');
  await expect(truncRow).toContainText('Название уточнится при загрузке');
  await expect(brokenRow).toContainText('Неполные метаданные');
  await expect(brokenRow).not.toContainText('Название уточнится при загрузке');

  // Close offline metadata context cleanly so synthetic docType='mystery' never touches online Home view
  expect(errors).toEqual([]);
  await context.close();

  // Separate clean online context for delayed handleReportFile invalidated by startBatchExport in SAME project
  const onlineCtx = await setupCloudMocks(browser, drive);
  const onlinePage = await onlineCtx.context.newPage();
  onlineCtx.trackPage(onlinePage);
  await openHome(onlinePage);
  await connectMockDrive(onlinePage);
  await onlinePage.locator('[data-home-nav="export"]').click();
  await onlinePage.locator('#homeFigmaBatchExportBtn').click();
  await onlinePage.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  await onlinePage.locator('#figmaBatchSource').selectOption('cloud');
  await onlinePage.locator('#figmaBatchProject').selectOption('proj-rep');
  await expect(onlinePage.locator('#figmaBatchList .fb-item[data-doc-id="rep-doc-1"]')).toHaveCount(1);

  await onlinePage.evaluate(() => {
    window.__repGates = [];
    window.__origFileText = File.prototype.text;
    File.prototype.text = function () {
      return new Promise((resolve, reject) => {
        window.__repGates.push({
          resolve: () => resolve(JSON.stringify({
            schemaVersion: 1,
            jobId: 'stale-same-proj-job',
            projectId: 'cloud:0000000000000000:proj-rep',
            status: 'completed',
            documents: [{ docIndex: 0, documentId: 'rep-doc-1', revisionId: 'rev-1', outcome: 'imported' }],
          })),
          reject: () => reject(new Error('stale report read failure')),
        });
      });
    };
  });

  await onlinePage.locator('#figmaBatchReportInput').setInputFiles({
    name: 'stale-same-proj.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  });
  await expect.poll(() => onlinePage.evaluate(() => window.__repGates.length)).toBe(1);

  // Start batch export in the SAME project BEFORE the report finishes reading
  await onlinePage.locator('#figmaBatchSelectVisible').click();
  await onlinePage.locator('#figmaBatchRunBtn').click();
  await onlinePage.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });
  const doneStatus = await onlinePage.locator('#figmaBatchStatus').textContent();

  // Resolve delayed report (must be ignored!)
  await onlinePage.evaluate(() => window.__repGates[0].resolve());
  await flushUi(onlinePage);

  await expect(onlinePage.locator('#figmaBatchReportStatus')).toHaveText('');
  await expect(onlinePage.locator('#figmaBatchStatus')).toHaveText(doneStatus);

  // Return to select and verify rejected delayed report is also ignored on new run
  await onlinePage.locator('#figmaBatchNewRunBtn').click();
  await onlinePage.locator('#figmaBatchReportInput').setInputFiles({
    name: 'stale-reject.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  });
  await expect.poll(() => onlinePage.evaluate(() => window.__repGates.length)).toBe(2);
  await onlinePage.locator('#figmaBatchRunBtn').click();
  await onlinePage.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });
  const doneStatus2 = await onlinePage.locator('#figmaBatchStatus').textContent();

  await onlinePage.evaluate(() => {
    window.__repGates[1].reject();
    File.prototype.text = window.__origFileText;
  });
  await flushUi(onlinePage);

  await expect(onlinePage.locator('#figmaBatchReportStatus')).toHaveText('');
  await expect(onlinePage.locator('#figmaBatchStatus')).toHaveText(doneStatus2);

  expect(onlineCtx.errors).toEqual([]);
  await onlineCtx.context.close();
});

test('C7c-R3 browser: real workspace-sync resolves different-ID same-SHA without download and uses cloud/byte exchangeStyle on same-ID mismatch', async ({ browser }) => {
  const { readFile } = await import('node:fs/promises');
  const { resolve } = await import('node:path');
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const { packDocumentPackage } = await import('../src/cloud/package.mjs');
  const { CLOUD_APP, encodeDocRevisionProperties } = await import('../src/cloud/google-drive/documents.mjs');
  const { FONT_META_KIND, META_MIME } = await import('../src/cloud/google-drive/resource-metadata.mjs');
  const { sha256Hex } = await import('../src/exchange/sha256.mjs');
  const { inspectBatchArchive, validateBatchPackages } = await import('../src/editor/figma-batch-container.mjs');
  const { decodeExchange } = await import('../src/exchange/index.mjs');
  const { FIGMA_EXCHANGE_LIMITS } = await import('../src/exchange/adapters/figma-profile.mjs');

  const fontDir = resolve(__dirname, 'fixtures/fonts');
  const sansBytes = new Uint8Array(await readFile(resolve(fontDir, 'DejaVuSans.ttf'))); // subfamily: 'Book'
  const nimbusBytes = new Uint8Array(await readFile(resolve(fontDir, 'NimbusSans-Regular.otf'))); // subfamily: 'Regular'
  const sansDataUrl = `data:font/ttf;base64,${Buffer.from(sansBytes).toString('base64')}`;
  const sansSha = sha256Hex(sansBytes);
  const nimbusSha = sha256Hex(nimbusBytes);

  const drive = mockDrive();
  const now = new Date().toISOString();
  const mk = (id, name, kind, parent, extra = {}) => {
    drive.files.set(id, {
      id, name, mimeType: 'application/vnd.google-apps.folder',
      createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      ...(parent ? { parents: [parent] } : {}),
      appProperties: { app: CLOUD_APP, kind, ...extra },
    });
  };
  mk('root-cloud', 'КАРТОЧНАЯ', 'cloud-root', null);
  mk('root-projects', 'Проекты', 'projects-root', 'root-cloud');
  mk('root-fonts', 'Шрифты', 'fonts-root', 'root-cloud');
  mk('proj-root-r3', 'C7c-R3 Шрифты', 'project-root', 'root-projects', { projId: 'proj-r3' });
  mk('dir-proj-r3-card', 'Карточки', 'cards-dir', 'proj-root-r3', { projId: 'proj-r3' });
  mk('dir-proj-r3-template', 'Шаблоны', 'templates-dir', 'proj-root-r3', { projId: 'proj-r3' });
  mk('dir-proj-r3-thumb', 'Миниатюры', 'thumbs-dir', 'proj-root-r3', { projId: 'proj-r3' });

  const seedFontBlob = (id, bytes, sha, mime, ext) => {
    drive.files.set(id, {
      id, name: `${sha}.${ext}`, mimeType: mime, size: String(bytes.byteLength),
      sha256Checksum: sha, createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      parents: ['root-fonts'],
      appProperties: { app: CLOUD_APP, kind: 'font-blob', schema: '1', fontSha: sha },
    });
    drive.media.set(id, bytes.slice());
  };
  const seedFontMeta = (metaId, fontId, family, sha, blobFileId, mime, size, exchangeStyle) => {
    const payload = {
      schema: 1,
      fontId,
      parents: [],
      name: family,
      family,
      weight: 400,
      style: 'normal',
      exchangeStyle,
      fontSha: sha,
      blobFileId,
      mime,
      size,
      deleted: false,
      createdAt: Date.parse('2026-12-10T10:00:00Z'),
      updatedAt: Date.parse('2026-12-10T10:00:00Z'),
    };
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    const metaSha = sha256Hex(bytes);
    drive.files.set(metaId, {
      id: metaId, name: `font-meta__${fontId}__${metaId}.json`, mimeType: META_MIME,
      size: String(bytes.byteLength), sha256Checksum: metaSha, createdTime: now, modifiedTime: now,
      ownedByMe: true, trashed: false, parents: ['root-fonts'],
      appProperties: { app: CLOUD_APP, kind: FONT_META_KIND, schema: '1', fontId, metaSha },
    });
    drive.media.set(metaId, bytes);
  };

  seedFontBlob('blob-r3-sans', sansBytes, sansSha, 'font/ttf', 'ttf');
  seedFontBlob('blob-r3-nimbus', nimbusBytes, nimbusSha, 'font/otf', 'otf');
  // P2-R3-2: same fontId 'f-r3-same', local DejaVuSans (Book) vs cloud NimbusSans (Regular)
  seedFontMeta('meta-r3-same', 'f-r3-same', 'MismatchFace', nimbusSha, 'blob-r3-nimbus', 'font/otf', nimbusBytes.byteLength, 'Regular');
  // P1-R3-1: different fontId ('local-r3-diff' vs 'cloud-r3-diff'), identical SHA A (DejaVuSans, Book)
  seedFontMeta('meta-r3-diff', 'cloud-r3-diff', 'SameShaFace', sansSha, 'blob-r3-sans', 'font/ttf', sansBytes.byteLength, 'Book');

  const seedDoc = async (docId, title, fontFamily) => {
    const doc = {
      id: docId, projectId: 'proj-r3', title, type: 'card',
      width: 1080, height: 1350, background: '#ffffff', backgroundAlpha: 100,
      palette: [], rulers: [],
      elements: [{
        id: `t-${docId}`, type: 'text', name: 'Текст', text: 'Проверка C7c-R3',
        x: 40, y: 40, w: 600, h: 120,
        fontFamily, fontSize: 36, fontWeight: '400', fontStyle: 'normal',
        textColor: '#111111', fillOpacity: 100, lineHeight: 1.15, letterSpacing: 0,
      }],
      groups: [],
      createdAt: Date.parse('2026-12-10T10:00:00Z'),
      updatedAt: Date.parse('2026-12-10T10:00:00Z'),
    };
    const packed = await packDocumentPackage({ doc, project: { id: 'proj-r3', name: 'C7c-R3 Шрифты' }, revisionId: 'rev-1' });
    const fileId = `f-proj-r3-${docId}-rev-1`;
    drive.files.set(fileId, {
      id: fileId, name: `${docId}.kartodoc`, mimeType: 'application/vnd.kartochnaya.document+zip',
      size: String(packed.bytes.byteLength), sha256Checksum: packed.sha256,
      createdTime: now, modifiedTime: now, ownedByMe: true, trashed: false,
      parents: ['dir-proj-r3-card'],
      appProperties: encodeDocRevisionProperties({
        projectId: 'proj-r3', docId, docType: 'card', revId: 'rev-1', docSha: packed.sha256,
        width: doc.width, height: doc.height, slideCount: 1,
        createdAt: doc.createdAt, updatedAt: doc.updatedAt, title: doc.title,
      }),
    });
    drive.media.set(fileId, packed.bytes.slice());
  };

  await seedDoc('doc-r3-mismatch', 'Расхождение exchangeStyle', 'MismatchFace');
  await seedDoc('doc-r3-samesha', 'Разные ID одинаковый SHA', 'SameShaFace');

  const { context, errors, trackPage } = await setupCloudMocks(browser, drive);
  const page = await context.newPage();
  trackPage(page);

  await openHome(page);
  await page.evaluate(async ({ sData, sSha }) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('kartochnaya_local_v1', 4);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('fonts', 'readwrite');
      tx.objectStore('fonts').put({
        id: 'f-r3-same', name: 'MismatchFace', family: 'MismatchFace',
        weight: '400', style: 'normal', exchangeStyle: 'Book', signature: sSha, data: sData,
      });
      tx.objectStore('fonts').put({
        id: 'local-r3-diff', name: 'SameShaFace', family: 'SameShaFace',
        weight: '400', style: 'normal', exchangeStyle: 'Book', signature: sSha, data: sData,
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }, { sData: sansDataUrl, sSha: sansSha });

  await page.reload();
  await openHome(page);
  await connectMockDrive(page);

  // Deterministically wait until workspace-sync/fontSync.pull persisted both font-state records in IDB
  await expect.poll(async () => page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('kartochnaya_local_v1', 4);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const keys = await new Promise((resolve, reject) => {
      const tx = db.transaction('cloud_docs', 'readonly');
      const req = tx.objectStore('cloud_docs').getAllKeys();
      req.onsuccess = () => { db.close(); resolve(req.result || []); };
      req.onerror = () => { db.close(); reject(req.error); };
    });
    const hasSame = keys.some(k => Array.isArray(k) && Array.isArray(k[3]) && k[3][0] === 'font-state' && k[3][1] === 'f-r3-same');
    const hasDiff = keys.some(k => Array.isArray(k) && Array.isArray(k[3]) && k[3][0] === 'font-state' && k[3][1] === 'cloud-r3-diff');
    return hasSame && hasDiff;
  }), { timeout: 20_000 }).toBe(true);

  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  await page.locator('#figmaBatchSource').selectOption('cloud');
  await expect(page.locator('#figmaBatchList .fb-item')).toHaveCount(2);

  const sansBlobDownloadsBefore = drive.calls.filter(c => c.media && c.id === 'blob-r3-sans').length;
  const fontCountBefore = await page.evaluate(() => document.fonts.size);

  await page.locator('#figmaBatchSelectVisible').click();
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });
  await expect(page.locator('#figmaBatchResultsSummary')).toContainText('Документов: 2');

  const sansBlobDownloadsAfter = drive.calls.filter(c => c.media && c.id === 'blob-r3-sans').length;
  expect(sansBlobDownloadsAfter - sansBlobDownloadsBefore).toBe(0);

  const fontCountAfter = await page.evaluate(() => document.fonts.size);
  expect(fontCountAfter).toBe(fontCountBefore);

  const dlPromise = page.waitForEvent('download');
  await page.locator('#figmaBatchPartsList button').first().click();
  const download = await dlPromise;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const inspected = inspectBatchArchive(new Uint8Array(Buffer.concat(chunks)));
  await validateBatchPackages(inspected);

  const mismatchEntry = inspected.manifest.documents.find(d => d.documentId === 'doc-r3-mismatch');
  const sameShaEntry = inspected.manifest.documents.find(d => d.documentId === 'doc-r3-samesha');
  expect(mismatchEntry).toBeTruthy();
  expect(sameShaEntry).toBeTruthy();

  const decodedMismatch = decodeExchange(inspected.packages.get(mismatchEntry.packagePath), { limits: FIGMA_EXCHANGE_LIMITS });
  const mismatchNode = decodedMismatch.value.documents[0].slides[0].nodes[0];
  expect(mismatchNode.text.base.font.family).toBe('MismatchFace');
  expect(mismatchNode.text.base.font.style).toBe('Regular');

  const decodedSameSha = decodeExchange(inspected.packages.get(sameShaEntry.packagePath), { limits: FIGMA_EXCHANGE_LIMITS });
  const sameShaNode = decodedSameSha.value.documents[0].slides[0].nodes[0];
  expect(sameShaNode.text.base.font.family).toBe('SameShaFace');
  expect(sameShaNode.text.base.font.style).toBe('Book');

  expect(errors).toEqual([]);
  await context.close();
});
