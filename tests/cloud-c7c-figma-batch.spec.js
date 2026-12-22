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
