const { test, expect, openHome, records, addShape, createText, importPayload } = require('./helpers');
const { join } = require('node:path');
const { mkdirSync } = require('node:fs');

const status = page => page.locator('#driveDocumentStatus');
const workspace = page => page.click('[data-home-nav=workspace]');
const home = page => page.click('#documentTabsHome');
const card = (page, text) => page.locator('#projectGrid .ws-card').filter({ hasText: text });
const action = (page, text) => page.locator('#workspaceMenu').getByRole('button', { name: text, exact: true }).click();
const revisions = drive => [...drive.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev');

function posterPayload({
  projectId = 'proj-c5',
  projectName = 'Афиши студии',
  specs = null,
  docId = 'doc-c5-1',
  title = 'Летний концерт',
  type = 'card',
  bg = '#1b1d36',
  accent = '#ff6b4a',
  badge = '#ffd166',
  headline = 'ЛЕТНИЙ ДЖАЗ',
  subline = '18 июля · Парк Горького',
  extraSlides = [],
  now = Date.now(),
}) {
  const makeElements = (bgColor, accColor, bdgColor, headText, subText, suffix, subColor = '#f3f1ff') => [
    { id: `bg-${suffix}`, type: 'rect', name: 'Фон', x: 0, y: 0, w: 480, h: 600, rotation: 0, opacity: 100, visible: true, locked: false, fillType: 'solid', fill: bgColor, fillOpacity: 100, stroke: '#000000', strokeWidth: 0, strokeOpacity: 100, corner: 0 },
    { id: `card-${suffix}`, type: 'rect', name: 'Плашка', x: 36, y: 40, w: 408, h: 250, rotation: 0, opacity: 100, visible: true, locked: false, fillType: 'gradient', gradientMode: 'linear', gradientStart: [0, 0], gradientEnd: [1, 1], gradientStops: [{ pos: 0, color: accColor, alpha: 100 }, { pos: 1, color: bgColor, alpha: 100 }], fill: accColor, fill2: bgColor, fillOpacity: 100, stroke: '#ffffff', strokeWidth: 2, strokeOpacity: 60, corner: 28 },
    { id: `pill-${suffix}`, type: 'rect', name: 'Бейдж', x: 56, y: 324, w: 200, h: 48, rotation: 0, opacity: 100, visible: true, locked: false, fillType: 'solid', fill: bdgColor, fillOpacity: 100, stroke: '#000000', strokeWidth: 0, strokeOpacity: 100, corner: 24 },
    { id: `h1-${suffix}`, type: 'text', name: 'Заголовок', isTitleLayer: true, x: 56, y: 80, w: 368, h: 140, rotation: 0, opacity: 100, visible: true, locked: false, text: headText, fontFamily: 'Roboto', fontWeight: '700', fontStyle: 'normal', fontSize: 44, textColor: '#ffffff', textAlign: 'left', verticalAlign: 'top', lineHeight: 1.08, letterSpacing: 0 },
    { id: `sub-${suffix}`, type: 'text', name: 'Подзаголовок', x: 56, y: 408, w: 368, h: 90, rotation: 0, opacity: 100, visible: true, locked: false, text: subText, fontFamily: 'Roboto', fontWeight: '500', fontStyle: 'normal', fontSize: 22, textColor: subColor, textAlign: 'left', verticalAlign: 'top', lineHeight: 1.25, letterSpacing: 0 },
  ];
  const list = specs || [{ docId, title, type, bg, accent, badge, headline, subline, extraSlides }];
  const documents = list.map((s, idx) => {
    const id = s.docId || `doc-c5-${idx + 1}`;
    const sBg = s.bg || bg, sAcc = s.accent || accent, sBdg = s.badge || badge;
    const sHead = s.headline || headline, sSub = s.subline || subline;
    const rootElements = makeElements(sBg, sAcc, sBdg, sHead, sSub, `${id}-0`, s.subColor);
    const sExtra = s.extraSlides || [];
    const slides = sExtra.length
      ? [
          { id: `slide-0-${id}`, name: 'Слайд 1', width: 480, height: 600, background: sBg, backgroundAlpha: 100, elements: rootElements },
          ...sExtra.map((sl, slIdx) => ({
            id: `slide-${slIdx + 1}-${id}`,
            name: `Слайд ${slIdx + 2}`,
            width: 480,
            height: 600,
            background: sl.bg || sBg,
            backgroundAlpha: 100,
            elements: makeElements(sl.bg || sBg, sl.accent || sAcc, sl.badge || sBdg, sl.headline || sHead, sl.subline || sSub, `${id}-${slIdx + 1}`),
          })),
        ]
      : undefined;
    return {
      id,
      projectId,
      type: s.type || type,
      title: s.title || title,
      hasCustomName: true,
      width: 480,
      height: 600,
      background: sBg,
      backgroundAlpha: 100,
      palette: [sBg, sAcc, sBdg, '#ffffff'],
      rulers: [],
      groups: [],
      elements: rootElements,
      ...(slides && { slides, activeSlideIndex: 0 }),
      createdAt: now,
      updatedAt: now + idx,
    };
  });
  return {
    format: 'kartochnaya-project-v1',
    version: '0.19',
    project: { id: projectId, name: projectName, createdAt: now, updatedAt: now, resources: [], resourceFolders: [], cover: '', exportCounters: {} },
    documents,
    fonts: [],
  };
}

async function createDevice(browser, drive, {
  viewport = { width: 1280, height: 900 },
  hasTouch = false,
  isMobile = false,
  pollMs = 0,
  account = { permissionId: 'c5-user', displayName: 'Студия' },
  allowConsole = [],
} = {}) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport,
    hasTouch,
    isMobile,
    locale: 'ru-RU',
    timezoneId: 'UTC',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
  page.on('console', msg => {
    const optionalFavicon = msg.location().url.endsWith('/favicon.ico') && msg.text().includes('404');
    const allowed = allowConsole.some(pattern => pattern instanceof RegExp ? pattern.test(msg.text()) : msg.text().includes(pattern));
    if (msg.type() === 'error' && !optionalFavicon && !allowed) errors.push(`console: ${msg.text()}`);
  });
  await page.addInitScript(ms => {
    localStorage.setItem('kartochnaya-google-drive-client-id', 'c5.apps.googleusercontent.com');
    if (ms > 0) globalThis.__KARTO_C5_POLL_MS = ms;
  }, pollMs);
  await context.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(){
      c.callback({access_token:'test-memory-value',scope:c.scope,expires_in:3600})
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
    async connect({ auto = true } = {}) {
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
      await workspace(page);
    },
    async close() {
      await context.close();
      expect(errors, 'No uncaught JavaScript or console errors').toEqual([]);
    },
  };
}

async function captureC5(page, dir, name) {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(1, 1);
  await page.locator('#toast.show').waitFor({ state: 'hidden' }).catch(() => {});
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(dir, `${name}.png`), animations: 'disabled' });
}

async function importPosters(page, payload, filename) {
  await importPayload(page, payload, filename);
  await page.click('.project-tabs [data-filter="all"]');
}

async function addShapeOnDevice(page) {
  const dock = page.locator('#dockShapes');
  if (await dock.isVisible()) await dock.click();
  else await page.locator('#mobilePrimary [data-mobile="shapes"]').tap();
  await page.locator('[data-tray-shape="basic0"]').click();
  await expect(page.locator('#shapeTray')).toBeHidden();
}

test('C5: two independent browser profiles sync incrementally without scanning full catalog or downloading sources', async ({ browser }) => {
  test.setTimeout(90_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const devA = await createDevice(browser, drive);
  const devB = await createDevice(browser, drive);
  try {
    await devA.connect({ auto: true });
    await devB.connect({ auto: false });

    // Device A imports a colorful poster and saves it to Drive
    await importPosters(devA.page, posterPayload({ title: 'Афиша концерта', headline: 'ДЖАЗ В САДУ' }), 'concert.json');
    await card(devA.page, 'Афиша концерта').locator('.ws-more').click();
    devA.page.once('dialog', d => d.accept());
    await action(devA.page, 'Сохранить в облаке');
    await expect(card(devA.page, 'Афиша концерта')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    // Device B syncs incrementally and sees the new document without downloading .kartodoc body
    drive.calls.length = 0;
    await devB.page.click('#workspaceRefresh');
    await expect(card(devB.page, 'Афиша концерта')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });
    expect(drive.calls.some(c => c.id === 'changes')).toBe(true);
    expect(drive.calls.filter(c => c.catalog)).toHaveLength(0);
    expect(drive.calls.filter(c => c.media && c.kind === 'doc-rev')).toHaveLength(0);
    await expect(card(devB.page, 'Афиша концерта').locator('img.ready')).toBeVisible();

    // Device A opens, edits, renames, and publishes revision 2
    await card(devA.page, 'Афиша концерта').locator('.project-thumb').click();
    await addShape(devA.page);
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });
    await home(devA.page);
    await card(devA.page, 'Афиша концерта').locator('.ws-more').click();
    await action(devA.page, 'Переименовать');
    await devA.page.fill('.project-title-edit', 'Афиша · Финал');
    await devA.page.press('.project-title-edit', 'Enter');
    await expect(card(devA.page, 'Афиша · Финал')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    // Device B picks up the rename + rev3 incrementally without full scan
    drive.calls.length = 0;
    await devB.page.click('#workspaceRefresh');
    await expect(card(devB.page, 'Афиша · Финал')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });
    expect(drive.calls.filter(c => c.catalog)).toHaveLength(0);
    expect(drive.calls.filter(c => c.media && c.kind === 'doc-rev')).toHaveLength(0);

    // Device B opens, adds another shape, publishes rev4
    await card(devB.page, 'Афиша · Финал').locator('.project-thumb').click();
    await expect(status(devB.page)).toHaveText('Сохранено в облаке');
    const layersOnB = await devB.page.locator('#layers .layer').count();
    await addShape(devB.page);
    await devB.page.keyboard.press('Control+s');
    await expect(status(devB.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });

    // Device A (which has clean local original at rev3) syncs -> shows outdated -> fast-forwards on open!
    await devA.page.click('#workspaceRefresh');
    await expect(card(devA.page, 'Афиша · Финал')).toHaveAttribute('data-storage', 'outdated', { timeout: 15_000 });
    await card(devA.page, 'Афиша · Финал').locator('.project-thumb').click();
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await expect(devA.page.locator('#layers .layer')).toHaveCount(layersOnB + 1);
    await home(devA.page);
    await expect(card(devA.page, 'Афиша · Финал')).toHaveAttribute('data-storage', 'both');
    await expect(devA.page.locator('#projectGrid .ws-card')).toHaveCount(1);
  } finally {
    await devA.close();
    await devB.close();
  }
});

test('C5: open editor sync preserves clean view, respects Undo/Redo via banner, and protects dirty edits', async ({ browser }) => {
  test.setTimeout(90_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const devA = await createDevice(browser, drive);
  const devB = await createDevice(browser, drive, { pollMs: 1200 });
  try {
    await devA.connect({ auto: true });
    await devB.connect({ auto: false });

    const seriesPayload = posterPayload({
      docId: 'series-sync-1',
      title: 'Серия афиш',
      headline: 'ВЫСТАВКА 1',
      extraSlides: [{ bg: '#133a35', accent: '#2ec4b6', headline: 'ВЫСТАВКА 2' }],
    });
    await importPosters(devA.page, seriesPayload, 'series.json');
    await card(devA.page, 'Серия афиш').locator('.ws-more').click();
    devA.page.once('dialog', d => d.accept());
    await action(devA.page, 'Сохранить в облаке');
    await expect(card(devA.page, 'Серия афиш')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    // Device B opens the series in the editor, switches to slide 2, adjusts zoom
    await devB.page.click('#workspaceRefresh');
    await expect(card(devB.page, 'Серия афиш')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });
    await card(devB.page, 'Серия афиш').locator('.project-thumb').click();
    await expect(status(devB.page)).toHaveText('Сохранено в облаке');
    await devB.page.locator('#seriesSidebarList .series-sidebar-row .series-switch').nth(1).click();
    await expect(devB.page.locator('#seriesSidebarList .series-sidebar-row').nth(1)).toHaveClass(/active/);
    await devB.page.click('#zoomOutBtn');
    const zoomBefore = await devB.page.locator('#zoomLabel').textContent();
    const layersBefore = await devB.page.locator('#layers .layer').count();

    // Device A edits slide 2 and publishes rev2
    await card(devA.page, 'Серия афиш').locator('.project-thumb').click();
    await devA.page.locator('#seriesSidebarList .series-sidebar-row .series-switch').nth(1).click();
    await addShape(devA.page);
    await devA.page.keyboard.press('Control+s');
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });

    // Device B auto-updates in place via periodic poll, preserving slide 2 and zoom!
    await expect(devB.page.locator('#layers .layer')).toHaveCount(layersBefore + 1, { timeout: 15_000 });
    await expect(devB.page.locator('#zoomLabel')).toHaveText(zoomBefore);
    await expect(devB.page.locator('#seriesSidebarList .series-sidebar-row').nth(1)).toHaveClass(/active/);

    // Now Device B makes an edit and saves -> Undo history exists (tab is clean vs cloud, but hasUndoHistory is true)
    await addShape(devB.page);
    await devB.page.keyboard.press('Control+s');
    await expect(status(devB.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await expect(devB.page.locator('#undoBtn')).toBeEnabled();

    // Device A updates again -> Device B must NOT wipe Undo/Redo; must show #cloudUpdateBanner!
    await devA.page.click('#documentTabsHome');
    await devA.page.click('#workspaceRefresh');
    await expect(card(devA.page, 'Серия афиш')).toHaveAttribute('data-storage', 'outdated', { timeout: 15_000 });
    await card(devA.page, 'Серия афиш').locator('.project-thumb').click();
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await addShape(devA.page);
    await devA.page.keyboard.press('Control+s');
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });

    await expect(devB.page.locator('#cloudUpdateBanner')).toBeVisible({ timeout: 15_000 });
    await expect(devB.page.locator('#undoBtn')).toBeEnabled();
    await devB.page.click('#cloudUpdateBanner .ws-update-apply');
    await expect(devB.page.locator('#cloudUpdateBanner')).toBeHidden({ timeout: 15_000 });
    await expect(status(devB.page)).toHaveText('Сохранено в облаке');

    // Now Device B goes offline and makes a dirty edit while Device A publishes another revision
    await devB.context.setOffline(true);
    await addShape(devB.page);
    await expect(status(devB.page)).toHaveText('Нет интернета');
    await addShape(devA.page);
    await devA.page.keyboard.press('Control+s');
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });

    // Device B reconnects -> dirty edits are NEVER overwritten, conflict status appears!
    await devB.context.setOffline(false);
    await devB.page.click('#documentTabsHome');
    await devB.page.click('#workspaceRefresh');
    await expect(card(devB.page, 'Серия афиш')).toHaveAttribute('data-storage', 'error', { timeout: 15_000 });
    await expect(card(devB.page, 'Серия афиш')).toContainText('Конфликт');
  } finally {
    await devA.close();
    await devB.close();
  }
});

test('C5: two-device conflict UI — defer, stale conflict refresh, keep-both, keep-local, keep-cloud & reload persistence', async ({ browser }) => {
  test.setTimeout(120_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const devA = await createDevice(browser, drive);
  const devB = await createDevice(browser, drive);
  try {
    await devA.connect({ auto: true });
    await devB.connect({ auto: false });

    // Create 2 shared documents from Device A in one project
    await importPosters(devA.page, posterPayload({
      projectId: 'proj-collab',
      specs: [
        { docId: 'doc-both', title: 'Фестиваль', bg: '#1c2541', accent: '#3a506b', headline: 'ФЕСТИВАЛЬ' },
        { docId: 'doc-keep', title: 'Ярмарка', bg: '#2b193d', accent: '#8338ec', headline: 'ЯРМАРКА' },
      ],
    }), 'collab.json');
    for (const title of ['Фестиваль', 'Ярмарка']) {
      await card(devA.page, title).locator('.ws-more').click();
      devA.page.once('dialog', d => d.accept());
      await action(devA.page, 'Сохранить в облаке');
      await expect(card(devA.page, title)).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });
    }

    await devB.page.click('#workspaceRefresh');
    await expect(card(devB.page, 'Фестиваль')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });
    await expect(card(devB.page, 'Ярмарка')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });

    // Open both on Device B while online so they are cached at base rev1, then go offline on B
    for (const title of ['Фестиваль', 'Ярмарка']) {
      await card(devB.page, title).locator('.project-thumb').click();
      await expect(status(devB.page)).toHaveText('Сохранено в облаке');
      await home(devB.page);
    }

    // Diverge "Фестиваль": A edits & uploads rev2a, B edits offline (rev2b)
    await card(devA.page, 'Фестиваль').locator('.project-thumb').click();
    await addShape(devA.page);
    await devA.page.keyboard.press('Control+s');
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await home(devA.page);
    await card(devA.page, 'Фестиваль').locator('.ws-more').click();
    await action(devA.page, 'Переименовать');
    await devA.page.fill('.project-title-edit', 'Фестиваль · Облако');
    await devA.page.press('.project-title-edit', 'Enter');
    await expect(card(devA.page, 'Фестиваль · Облако')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    await devB.context.setOffline(true);
    await card(devB.page, 'Фестиваль').locator('.project-thumb').click();
    await addShape(devB.page);
    await expect(status(devB.page)).toHaveText('Нет интернета');
    await home(devB.page);

    // Reconnect Device B -> conflict detected
    await devB.context.setOffline(false);
    await devB.page.click('#workspaceRefresh');
    await expect(card(devB.page, 'Фестиваль')).toHaveAttribute('data-storage', 'error', { timeout: 15_000 });
    await expect(card(devB.page, 'Фестиваль')).toContainText('Конфликт');

    // Filter "Требуют внимания" shows only the conflicting doc
    await devB.page.selectOption('#storageFilter', 'attention');
    await expect(devB.page.locator('.ws-card')).toHaveCount(1);
    await devB.page.selectOption('#storageFilter', 'all');

    // Open conflict dialog -> check zero technical jargon + defer
    await card(devB.page, 'Фестиваль').locator('.ws-more').click();
    await action(devB.page, 'Разрешить конфликт');
    const dialog = devB.page.locator('#workspaceConflict');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.ws-conflict-option')).toHaveCount(2);
    const dialogText = await dialog.innerText();
    expect(dialogText).not.toMatch(/\b(DAG|parentRev|mergedRev|SHA-256|change token|revId)\b/i);

    // Defer without losing data
    await dialog.locator('.ws-conflict-defer').click();
    await expect(dialog).toBeHidden();
    await expect(card(devB.page, 'Фестиваль')).toContainText('Конфликт');

    // Reopen dialog -> simulate stale conflict by pushing another rev from Device A while dialog is open!
    await card(devB.page, 'Фестиваль').locator('.ws-more').click();
    await action(devB.page, 'Разрешить конфликт');
    await expect(dialog.locator('.ws-conflict-option')).toHaveCount(2);

    await card(devA.page, 'Фестиваль · Облако').locator('.project-thumb').click();
    await addShape(devA.page);
    await devA.page.keyboard.press('Control+s');
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await home(devA.page);

    await dialog.locator('.ws-conflict-primary').click();
    await expect(dialog.locator('.ws-conflict-alert')).toContainText('появилась новая версия', { timeout: 15_000 });

    // Choose "Сохранить обе версии" in the shared project view (excluding unrelated local starter template)
    await dialog.locator('.ws-conflict-both').click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });
    await devB.page.locator('#projectChooser button').filter({ hasText: 'Афиши студии' }).click();
    await expect(devB.page.locator('.ws-card')).toHaveCount(3, { timeout: 15_000 });
    await expect(devB.page.locator('[data-storage=error]')).toHaveCount(0);

    // Device A syncs incrementally and sees all 3 documents cleanly!
    await devA.page.click('#workspaceRefresh');
    await devA.page.locator('#projectChooser button').filter({ hasText: 'Афиши студии' }).click();
    await expect(devA.page.locator('.ws-card')).toHaveCount(3, { timeout: 15_000 });
    await expect(devA.page.locator('[data-storage=error]')).toHaveCount(0);

    // Diverge "Ярмарка" and resolve via keep-cloud
    await card(devA.page, 'Ярмарка').locator('.project-thumb').click();
    await addShape(devA.page);
    await devA.page.keyboard.press('Control+s');
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await home(devA.page);

    await devB.context.setOffline(true);
    await card(devB.page, 'Ярмарка').locator('.project-thumb').click();
    await addShape(devB.page);
    await expect(status(devB.page)).toHaveText('Нет интернета');
    await home(devB.page);
    await devB.context.setOffline(false);
    await devB.page.click('#workspaceRefresh');
    await expect(card(devB.page, 'Ярмарка')).toHaveAttribute('data-storage', 'error', { timeout: 15_000 });

    await card(devB.page, 'Ярмарка').locator('.ws-more').click();
    await action(devB.page, 'Разрешить конфликт');
    await expect(dialog.locator('.ws-conflict-option')).toHaveCount(2);
    await dialog.locator('.ws-conflict-option').nth(1).click();
    await expect(dialog.locator('.ws-conflict-primary')).toHaveText('Выбрать версию из облака');
    await dialog.locator('.ws-conflict-primary').click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });
    await expect(card(devB.page, 'Ярмарка')).not.toHaveAttribute('data-storage', 'error');

    // Reload Device B and reconnect -> conflict never reappears!
    await devB.page.reload();
    await devB.connect({ auto: false });
    await expect(devB.page.locator('[data-storage=error]')).toHaveCount(0);
  } finally {
    await devA.close();
    await devB.close();
  }
});

test('C5: 3-way conflict, mobile conflict UI (390x844), offline reload and C4.1 delete vs stale offline queue', async ({ browser }) => {
  test.setTimeout(120_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const desktopA = await createDevice(browser, drive);
  const mobileB = await createDevice(browser, drive, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await desktopA.connect({ auto: true });
    await mobileB.connect({ auto: false });

    // Create 3-way conflict doc and a doc to delete while mobileB is offline
    await importPosters(desktopA.page, posterPayload({
      projectId: 'proj-3way-del',
      specs: [
        { docId: 'doc-3way', title: 'Три ветви', headline: 'ОСНОВА' },
        { docId: 'doc-del', title: 'Удаляемая акция', headline: 'АКЦИЯ' },
      ],
    }), '3way-del.json');
    for (const title of ['Три ветви', 'Удаляемая акция']) {
      await card(desktopA.page, title).locator('.ws-more').click();
      desktopA.page.once('dialog', d => d.accept());
      await action(desktopA.page, 'Сохранить в облаке');
      await expect(card(desktopA.page, title)).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });
    }

    await mobileB.page.click('#workspaceRefresh');
    await expect(card(mobileB.page, 'Три ветви')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });
    await expect(card(mobileB.page, 'Удаляемая акция')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });

    // Cache both on mobileB
    for (const title of ['Три ветви', 'Удаляемая акция']) {
      await card(mobileB.page, title).locator('.project-thumb').tap();
      await expect(status(mobileB.page)).toHaveText('Сохранено в облаке');
      await home(mobileB.page);
    }

    // Create 2 competing cloud branches from base r1 for doc-3way
    const base3 = revisions(drive).find(f => f.appProperties.title === 'Три ветви');
    const baseDel = revisions(drive).find(f => f.appProperties.title === 'Удаляемая акция');
    const delDocId = baseDel.appProperties.docId;
    const threeWayDocId = base3.appProperties.docId;
    const { packDocumentPackage } = await import('../src/cloud/package.mjs');
    const { reserveRevision, saveRevision } = await import('../src/cloud/google-drive/documents.mjs');
    const { createSyntheticPng } = await import('../research/drive-cloud-c0/thumbnail.mjs');
    const synthPreview = { bytes: createSyntheticPng({ width: 48, height: 60 }), ext: 'png' };
    const projId = base3.appProperties.projId;
    const cardsDir = base3.parents[0];
    const thumbsDir = [...drive.files.values()].find(f => f.appProperties?.kind === 'thumbs-dir' && f.appProperties?.projId === projId).id;

    for (const [revId, label, bg] of [['rev-branch-a', 'Ветвь 1', '#223355'], ['rev-branch-c', 'Ветвь 2', '#442244']]) {
      const p = posterPayload({ projectId: projId, docId: threeWayDocId, title: 'Три ветви · ' + label, bg, headline: label }).documents[0];
      const packed = await packDocumentPackage({ doc: p, project: { id: projId, name: 'Афиши студии' }, preview: synthPreview, revisionId: revId, parentRevisionId: base3.appProperties.revId });
      await saveRevision({ request: drive.request, check() {} }, packed, {
        folderId: cardsDir, thumbnailFolderId: thumbsDir,
        allocation: await reserveRevision({ request: drive.request, check() {} }, true),
      });
    }

    // Mobile B ensures offline SW shell is ready, goes offline, edits BOTH docs, reloads while offline!
    await expect(mobileB.page.locator('#pwaStatus')).toHaveAttribute('data-offline-ready', 'true', { timeout: 15_000 });
    await mobileB.context.setOffline(true);
    await card(mobileB.page, 'Три ветви').locator('.project-thumb').tap();
    await addShapeOnDevice(mobileB.page);
    await expect(status(mobileB.page)).toHaveText('Нет интернета');
    await home(mobileB.page);

    await card(mobileB.page, 'Удаляемая акция').locator('.project-thumb').tap();
    await addShapeOnDevice(mobileB.page);
    await expect(status(mobileB.page)).toHaveText('Нет интернета');

    await mobileB.page.reload();
    await mobileB.page.click('.ws-shortcut');
    await workspace(mobileB.page);
    await expect(card(mobileB.page, 'Удаляемая акция')).toHaveAttribute('data-storage', 'pending');

    // Desktop A detaches (deletes from cloud) "Удаляемая акция" while Mobile B is offline
    await card(desktopA.page, 'Удаляемая акция').locator('.ws-more').click();
    desktopA.page.once('dialog', d => d.accept());
    await action(desktopA.page, 'Удалить из облака');
    await expect(card(desktopA.page, 'Удаляемая акция')).toHaveAttribute('data-storage', 'local', { timeout: 15_000 });

    // Mobile B reconnects
    await mobileB.context.setOffline(false);
    await mobileB.page.click('.ws-shortcut');
    await mobileB.page.click('#workspaceManage');
    await mobileB.page.locator('#driveAccounts button').filter({ hasText: /^Подключить$/ }).click();
    await mobileB.page.click('#driveConnect');
    await mobileB.page.click('#googleDriveDialog [data-backup-close]');
    await workspace(mobileB.page);

    // Wait for sync: doc-del MUST NOT be resurrected in Drive!
    await expect(card(mobileB.page, 'Удаляемая акция')).toHaveAttribute('data-storage', 'error', { timeout: 15_000 });
    expect(revisions(drive).filter(f => f.appProperties.docId === delDocId)).toHaveLength(0);

    // Resolve doc-del on mobile by keeping on device
    await card(mobileB.page, 'Удаляемая акция').locator('.ws-more').tap();
    await action(mobileB.page, 'Разрешить конфликт');
    const conflictDlg = mobileB.page.locator('#workspaceConflict');
    await expect(conflictDlg).toBeVisible();
    expect(await conflictDlg.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await conflictDlg.locator('.ws-conflict-primary').click();
    await expect(conflictDlg).toBeHidden({ timeout: 15_000 });
    await expect(card(mobileB.page, 'Удаляемая акция')).toHaveAttribute('data-storage', 'local');
    expect(revisions(drive).filter(f => f.appProperties.docId === delDocId)).toHaveLength(0);

    // Open 3-way conflict on mobile (390x844), check mobile tabs + zero horizontal overflow, resolve!
    await expect(card(mobileB.page, 'Три ветви')).toHaveAttribute('data-storage', 'error');
    await card(mobileB.page, 'Три ветви').locator('.ws-more').tap();
    await action(mobileB.page, 'Разрешить конфликт');
    await expect(conflictDlg).toBeVisible();
    await expect(conflictDlg.locator('.ws-conflict-option')).toHaveCount(3);
    await expect(conflictDlg.locator('.ws-conflict-tab')).toHaveCount(3);
    expect(await conflictDlg.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await conflictDlg.locator('.ws-conflict-tab').nth(1).click();
    await conflictDlg.locator('.ws-conflict-mode-btn').click();
    await expect(conflictDlg.locator('.ws-conflict-option.is-mobile-hidden')).toHaveCount(0);
    await conflictDlg.locator('.ws-conflict-primary').click();
    await expect(conflictDlg).toBeHidden({ timeout: 20_000 });
    await expect(card(mobileB.page, 'Три ветви')).not.toHaveAttribute('data-storage', 'error');
  } finally {
    await desktopA.close();
    await mobileB.close();
  }
});

test('C5: OAuth 401 expiry during sync and mid-sync account switch preserve local data and isolate accounts', async ({ browser }) => {
  test.setTimeout(90_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const driveA = mockDrive();
  const driveB = mockDrive();
  const dev = await createDevice(browser, driveA, {
    account: { permissionId: 'acc-1', displayName: 'Аккаунт А' },
    allowConsole: [/401 \(Unauthorized\)/],
  });
  try {
    await dev.connect({ auto: true });
    await importPosters(dev.page, posterPayload({ docId: 'doc-auth', title: 'Афиша 1', headline: 'АФИША 1' }), 'auth.json');
    await card(dev.page, 'Афиша 1').locator('.ws-more').click();
    dev.page.once('dialog', d => d.accept());
    await action(dev.page, 'Сохранить в облаке');
    await expect(card(dev.page, 'Афиша 1')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    // Trigger 401 on changes.list -> session expires cleanly, local document remains editable
    driveA.fault = c => c.id === 'changes' ? Response.json({ error: { message: 'Invalid Credentials' } }, { status: 401 }) : null;
    await dev.page.click('#workspaceRefresh');
    await expect(dev.page.locator('.ws-notice')).toContainText('Подключи Google Drive', { timeout: 15_000 });
    await expect(card(dev.page, 'Афиша 1')).toHaveAttribute('data-storage', 'both');
    driveA.fault = null;

    // Add second account B and switch to it -> Account A's cloud state is isolated, local doc becomes local-only for B
    driveA.identity = { permissionId: 'acc-2', displayName: 'Аккаунт Б' };
    const origReq = driveA.request;
    driveA.request = driveB.request;
    await dev.page.click('.ws-shortcut');
    await dev.page.click('#workspaceManage');
    await dev.page.click('#driveAdd');
    await dev.page.click('#driveConnect');
    await expect(dev.page.locator('#driveAccounts')).toContainText('Аккаунт Б');
    await dev.page.click('#googleDriveDialog [data-backup-close]');
    await dev.page.selectOption('#workspaceAccount', 'acc-2');
    await workspace(dev.page);
    await expect(card(dev.page, 'Афиша 1')).toHaveAttribute('data-storage', 'local');
    expect(revisions(driveB)).toHaveLength(0);
    driveA.request = origReq;
  } finally {
    await dev.close();
  }
});

if (process.env.C5_CAPTURE) {
  test('C5_CAPTURE: visual acceptance screenshots', async ({ browser }) => {
    test.setTimeout(180_000);
    const dir = process.env.C5_CAPTURE;
    const { mockDrive } = await import('./cloud-drive-mock.mjs');
    const drive = mockDrive();
    const devA = await createDevice(browser, drive);
    const devB = await createDevice(browser, drive, { pollMs: 1200 });
    const mobile = await createDevice(browser, drive, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      await devA.connect({ auto: true });
      await devB.connect({ auto: false });
      await mobile.connect({ auto: false });

      const posters = [
        { docId: 'p-1', title: 'Летний джаз в парке', bg: '#181c3a', accent: '#ff5e5b', badge: '#ffd166', headline: 'ДЖАЗ В ПАРКЕ', subline: '18 июля · 19:30' },
        { docId: 'p-2', title: 'Выставка керамики', bg: '#f2eadf', accent: '#1b4d44', badge: '#e07a5f', subColor: '#1f2a27', headline: 'КЕРАМИКА', subline: 'Галерея Арка · Вход свободный' },
        { docId: 'p-3', title: 'Серия · Осенний маркет', bg: '#301a3a', accent: '#9d4edd', badge: '#ff9f1c', headline: 'МАРКЕТ · ДЕНЬ 1', subline: 'Дизайн-завод · Суббота', extraSlides: [{ bg: '#222b45', accent: '#3a86ff', headline: 'МАРКЕТ · ДЕНЬ 2', subline: 'Воскресенье · Мастер-классы' }] },
        { docId: 'p-4', title: 'Ночной кинопоказ', bg: '#1f2937', accent: '#e63946', badge: '#a8dadc', headline: 'КИНО ПОД НЕБОМ', subline: '24 июля · Крыша лофта' },
      ];
      await importPosters(devA.page, posterPayload({ projectId: 'proj-capture', projectName: 'Афиши студии', specs: posters }), 'capture.json');
      for (const spec of posters) {
        await card(devA.page, spec.title).locator('.ws-more').click();
        devA.page.once('dialog', d => d.accept());
        await action(devA.page, 'Сохранить в облаке');
        await expect(card(devA.page, spec.title)).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });
      }
      await captureC5(devA.page, dir, '01-synced');

      // Device B receives external changes incrementally
      await devB.page.click('#workspaceRefresh');
      await devB.page.locator('#projectChooser button').filter({ hasText: 'Афиши студии' }).click();
      await expect(devB.page.locator('.ws-card img.ready').first()).toBeVisible({ timeout: 15_000 });
      await expect(devB.page.locator('.ws-card')).toHaveCount(4);
      await captureC5(devB.page, dir, '02-external-changes');

      // Device B opens p-1 with Undo history -> Device A updates p-1 -> B sees update banner
      await card(devB.page, 'Летний джаз в парке').locator('.project-thumb').click();
      await addShape(devB.page);
      await devB.page.keyboard.press('Control+s');
      await expect(status(devB.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
      await devA.page.click('#workspaceRefresh');
      await expect(card(devA.page, 'Летний джаз в парке')).toHaveAttribute('data-storage', 'outdated', { timeout: 15_000 });
      await card(devA.page, 'Летний джаз в парке').locator('.project-thumb').click();
      await addShape(devA.page);
      await devA.page.keyboard.press('Control+s');
      await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
      await home(devA.page);
      await expect(devB.page.locator('#cloudUpdateBanner')).toBeVisible({ timeout: 15_000 });
      await captureC5(devB.page, dir, '03-outdated-and-editor');
      await devB.page.click('#cloudUpdateBanner .ws-update-apply');
      await expect(devB.page.locator('#cloudUpdateBanner')).toBeHidden({ timeout: 15_000 });
      await home(devB.page);

      // Cache p-2 on devB while online, then go offline on devB before devA edits & renames it
      await card(devB.page, 'Выставка керамики').locator('.project-thumb').click();
      await expect(status(devB.page)).toHaveText('Сохранено в облаке');
      await home(devB.page);
      await devB.context.setOffline(true);

      // Create colorful conflict on p-2 ("Выставка керамики") with distinct text/shapes
      await card(devA.page, 'Выставка керамики').locator('.project-thumb').click();
      await addShape(devA.page);
      await createText(devA.page, '25 ИЮЛЯ · ВХОД 500 ₽');
      await devA.page.keyboard.press('Control+s');
      await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
      await home(devA.page);
      await card(devA.page, 'Выставка керамики').locator('.ws-more').click();
      await action(devA.page, 'Переименовать');
      await devA.page.fill('.project-title-edit', 'Керамика · Новая афиша');
      await devA.page.press('.project-title-edit', 'Enter');
      await expect(card(devA.page, 'Керамика · Новая афиша')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

      await card(devB.page, 'Выставка керамики').locator('.project-thumb').click();
      await addShape(devB.page);
      await createText(devB.page, 'ЧЕРНОВИК · 18:00');
      await home(devB.page);
      await devB.context.setOffline(false);
      await devB.page.click('#workspaceRefresh');
      await expect(card(devB.page, 'Выставка керамики')).toHaveAttribute('data-storage', 'error', { timeout: 15_000 });
      await captureC5(devB.page, dir, '04-conflict-library');

      // Open visual comparison dialog on desktop
      await card(devB.page, 'Выставка керамики').locator('.ws-more').click();
      await action(devB.page, 'Разрешить конфликт');
      await expect(devB.page.locator('#workspaceConflict .ws-conflict-preview canvas')).toHaveCount(2, { timeout: 15_000 });
      await captureC5(devB.page, dir, '05-conflict-compare');

      // Mobile conflict UI on Ночной кинопоказ
      await mobile.page.click('#workspaceRefresh');
      await expect(card(mobile.page, 'Ночной кинопоказ')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });
      await card(mobile.page, 'Ночной кинопоказ').locator('.project-thumb').tap();
      await expect(status(mobile.page)).toHaveText('Сохранено в облаке');
      await home(mobile.page);
      await mobile.context.setOffline(true);
      await card(mobile.page, 'Ночной кинопоказ').locator('.project-thumb').tap();
      await addShapeOnDevice(mobile.page);
      await home(mobile.page);
      await card(devA.page, 'Ночной кинопоказ').locator('.project-thumb').click();
      await addShape(devA.page);
      await devA.page.keyboard.press('Control+s');
      await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
      await home(devA.page);
      await mobile.context.setOffline(false);
      await mobile.page.click('#workspaceRefresh');
      await expect(card(mobile.page, 'Ночной кинопоказ')).toHaveAttribute('data-storage', 'error', { timeout: 15_000 });
      await card(mobile.page, 'Ночной кинопоказ').locator('.ws-more').tap();
      await action(mobile.page, 'Разрешить конфликт');
      await expect(mobile.page.locator('#workspaceConflict .ws-conflict-preview canvas').first()).toBeVisible({ timeout: 15_000 });
      await captureC5(mobile.page, dir, '08-conflict-mobile');
      await mobile.page.click('#workspaceConflict .ws-conflict-defer');

      // Keep both on desktop B -> show resulting library with both copies
      await devB.page.click('#workspaceConflict .ws-conflict-both');
      await expect(devB.page.locator('#workspaceConflict')).toBeHidden({ timeout: 20_000 });
      await captureC5(devB.page, dir, '06-keep-both');

      // Offline error state screenshot
      await devB.context.setOffline(true);
      await expect(devB.page.locator('.ws-notice')).toContainText('Нет сети', { timeout: 10_000 });
      await devB.page.waitForTimeout(250);
      await captureC5(devB.page, dir, '07-offline-error');
    } finally {
      await devA.close();
      await devB.close();
      await mobile.close();
    }
  });
}

if (process.env.C5_MEASURE) {
  for (const size of [100, 1000, 10000]) {
    test(`C5_MEASURE: incremental sync benchmark on ${size} documents`, async ({ browser }) => {
      test.setTimeout(180_000);
      const { mockDrive } = await import('./cloud-drive-mock.mjs');
      const { singleCardFixture } = await import('../research/drive-cloud-c0/fixtures.mjs');
      const { createSyntheticPng } = await import('../research/drive-cloud-c0/thumbnail.mjs');
      const { packDocumentPackage } = await import('../src/cloud/package.mjs');
      const { reserveRevision, saveRevision } = await import('../src/cloud/google-drive/documents.mjs');
      const { ensureProject } = await import('../src/cloud/google-drive/catalog.mjs');

      const drive = mockDrive();
      const proj = await ensureProject({ request: drive.request, check() {} }, [], {
        projectId: 'bench-proj', name: 'Бенчмарк', ids: ['r1', 'r2', 'r3', 'c1', 't1', 'th1'],
      });
      const { doc } = singleCardFixture(proj.projectId);
      const packed = await packDocumentPackage({ doc, revisionId: 'rev-seed', preview: { bytes: createSyntheticPng({ width: 48, height: 60 }), ext: 'png' } });
      const { file, thumbnailFile } = await saveRevision({ request: drive.request, check() {} }, packed, {
        folderId: proj.dirs['cards-dir'], thumbnailFolderId: proj.dirs['thumbs-dir'],
        allocation: await reserveRevision({ request: drive.request, check() {} }, true),
      });
      for (let i = 1; i < size; i++) {
        const docId = `bench-${i}`, thumbId = `bench-thumb-${i}`;
        drive.files.set(docId, { ...file, id: docId, appProperties: { ...file.appProperties, docId, thumbId, title: `Карточка ${i}`, uAt: String(doc.updatedAt - i) } });
        drive.files.set(thumbId, { ...thumbnailFile, id: thumbId, appProperties: { ...thumbnailFile.appProperties, docId } });
        drive.media.set(thumbId, drive.media.get(thumbnailFile.id));
      }

      const dev = await createDevice(browser, drive);
      try {
        drive.calls.length = 0;
        const bootStart = Date.now();
        await dev.connect({ auto: false });
        await expect(dev.page.locator('.ws-pages')).toContainText(`${size + 1} документ`, { timeout: 60_000 });
        const bootstrapMs = Date.now() - bootStart;
        const bootstrapCalls = drive.calls.length;

        // 1 external change
        const f1 = drive.files.get('bench-1');
        drive.files.set('bench-1-v2', {
          ...f1, id: 'bench-1-v2',
          appProperties: { ...f1.appProperties, revId: 'rev-1-v2', parentRev: f1.appProperties.revId, title: 'Обновлено 1', uAt: String(Date.now()) },
        });
        drive.calls.length = 0;
        const t1 = Date.now();
        await dev.page.click('#workspaceRefresh');
        await expect(card(dev.page, 'Обновлено 1')).toHaveCount(1);
        const inc1Ms = Date.now() - t1;
        const inc1Calls = drive.calls.length;
        expect(drive.calls.filter(c => c.media && c.kind === 'doc-rev')).toHaveLength(0);

        // 10 external changes
        for (let k = 2; k <= 11; k++) {
          const fk = drive.files.get(`bench-${k}`);
          drive.files.set(`bench-${k}-v2`, {
            ...fk, id: `bench-${k}-v2`,
            appProperties: { ...fk.appProperties, revId: `rev-${k}-v2`, parentRev: fk.appProperties.revId, title: `Пакет 10 · ${k}`, uAt: String(Date.now() + k) },
          });
        }
        drive.calls.length = 0;
        const t10 = Date.now();
        await dev.page.click('#workspaceRefresh');
        await expect(card(dev.page, 'Пакет 10 · 11')).toHaveCount(1);
        const inc10Ms = Date.now() - t10;
        const inc10Calls = drive.calls.length;
        expect(drive.calls.filter(c => c.media && c.kind === 'doc-rev')).toHaveLength(0);

        let inc500Ms = null, inc500Calls = null;
        if (size >= 1000) {
          for (let k = 12; k <= 511; k++) {
            const fk = drive.files.get(`bench-${k}`);
            drive.files.set(`bench-${k}-v2`, {
              ...fk, id: `bench-${k}-v2`,
              appProperties: { ...fk.appProperties, revId: `rev-${k}-v2`, parentRev: fk.appProperties.revId, title: `Пакет 500 · ${k}`, uAt: String(Date.now() + k) },
            });
          }
          drive.calls.length = 0;
          const t500 = Date.now();
          await dev.page.click('#workspaceRefresh');
          await expect(card(dev.page, 'Пакет 500 · 511')).toHaveCount(1);
          inc500Ms = Date.now() - t500;
          inc500Calls = drive.calls.length;
          expect(drive.calls.filter(c => c.media && c.kind === 'doc-rev')).toHaveLength(0);
        }

        console.log({ size, bootstrapMs, bootstrapCalls, inc1Ms, inc1Calls, inc10Ms, inc10Calls, inc500Ms, inc500Calls, sourcesDownloaded: 0 });
      } finally {
        await dev.close();
      }
    });
  }
}

for (const mobile of [false,true]) test('C5.1: original project on a fresh '+(mobile?'mobile':'desktop')+' device',async ({browser})=>{
  test.setTimeout(120000);
  const {mockDrive}=await import('./cloud-drive-mock.mjs');
  const drive=mockDrive();
  const a=await createDevice(browser,drive);
  const b=await createDevice(browser,drive,mobile?{isMobile:true,hasTouch:true,viewport:{width:390,height:844}}:{});
  a.page.setDefaultTimeout(10000);b.page.setDefaultTimeout(10000);
  const page=b.page, select=(p,name)=>p.locator('#projectChooser button').filter({hasText:name});
  const snap=name=>captureC5(page,process.env.C51_CAPTURE,(mobile?'mobile-':'desktop-')+name);
  try {
    await a.connect();
    await importPosters(a.page,posterPayload({type:'template',title:'Фестиваль',extraSlides:[{headline:'ВТОРОЙ ДЕНЬ',accent:'#3976ea'}]}),'festival.json');
    await select(a.page,'Афиши студии').click();
    const cover=await card(a.page,'Фестиваль').locator('.project-thumb').screenshot();
    await a.page.setInputFiles('#projectCoverInput',{name:'cover.png',mimeType:'image/png',buffer:cover});
    await expect(select(a.page,'Афиши студии').locator('img')).toBeVisible();
    await card(a.page,'Фестиваль').locator('.ws-more').click();
    a.page.once('dialog',d=>d.accept());
    await action(a.page,'Сохранить в облаке');
    await expect(card(a.page,'Фестиваль')).toHaveAttribute('data-storage','both',{timeout:15000});
    const pid=revisions(drive)[0].appProperties.projId;
    const source=revisions(drive)[0].appProperties.docId;
    expect((await records(page,'projects')).some(p=>p.id===pid)).toBe(false);
    await b.connect();
    const choice=select(page,'Афиши студии');
    await choice.click();
    await expect(choice.locator('img')).toBeVisible();
    await expect(card(page,'Фестиваль')).toHaveAttribute('data-storage','cloud');
    await expect(card(page,'Фестиваль').locator('img.ready').first()).toBeVisible();
    await snap('01-project');
    await select(page,'Мой проект').click();
    await page.click('#projectDeleteBtn');
    await page.click('#workspaceDelete .ws-danger');
    await expect.poll(()=>records(page,'projects')).toEqual([]);
    await choice.click();
    await snap('02-cloud-only');
    expect(drive.calls.filter(c=>c.kind==='doc-rev'&&c.media)).toHaveLength(0);
    await page.click('#createTemplateBtn');
    await expect(page.locator('#workspaceDestination')).toHaveValue(pid);
    await page.fill('#newDocTitle','Осенняя сцена');
    await snap('03-create');
    await page.click('#confirmNewDoc');
    await expect(status(page)).toHaveText('Сохранено в облаке',{timeout:15000});
    await home(page);
    await choice.click();
    await card(page,'Фестиваль').locator('.ws-more').click();
    await snap('04-template');
    await action(page,'Создать карточку');
    await expect(page.locator('.ws-card[data-storage=both]')).toHaveCount(1,{timeout:15000});
    await expect.poll(()=>revisions(drive).length,{timeout:15000}).toBe(3);
    await snap('05-series');
    const docs=await records(page,'docs');
    expect(docs.map(d=>d.projectId)).toEqual([pid,pid]);
    const created=docs.find(d=>d.type==='card');
    expect(created.slides).toHaveLength(2);
    expect(created.id).not.toBe(source);
    expect(revisions(drive).filter(f=>f.appProperties.docId===source)).toHaveLength(1);
    expect(revisions(drive).map(f=>f.appProperties.projId)).toEqual([pid,pid,pid]);
    await page.click('#projectRenameBtn');
    await page.fill('.rename-project','Афиши сезона');
    await page.press('.rename-project','Enter');
    await expect.poll(()=>[...drive.files.values()].filter(f=>f.appProperties?.kind==='project-meta').length).toBe(2);
    await a.page.click('#workspaceRefresh');
    await select(a.page,'Афиши сезона').click();
    await expect(a.page.locator('.ws-card')).toHaveCount(3);
    await expect(select(a.page,'Афиши сезона')).toHaveCount(1);
    await expect(select(a.page,'Афиши сезона').locator('img')).toBeVisible();
    await select(page,'Афиши сезона').click();
    await b.context.setOffline(true);
    await expect(page.locator('.ws-notice')).toBeVisible();
    await snap('06-offline');
    await b.context.setOffline(false);
    await page.click('#workspaceRefresh');
    await expect(page.locator('.ws-notice')).toBeHidden();
    await snap('07-online');
    await page.click('.ws-shortcut');
    await page.uncheck('#workspaceAuto');
    await workspace(page);
    await page.click('#createTemplateBtn');
    await page.selectOption('#workspaceKind','card');
    await page.fill('#newDocTitle','Только здесь');
    await page.click('#confirmNewDoc');
    await expect(status(page)).toHaveText('На устройстве');
    await home(page);
    expect((await records(page,'docs')).find(d=>d.title==='Только здесь').projectId).toBe(pid);
    expect(revisions(drive)).toHaveLength(3);
    await select(page,'Афиши сезона').click();
    await page.click('#projectDeleteBtn');
    await page.click('#workspaceDelete .ws-danger');
    await expect.poll(()=>records(page,'projects')).toEqual([]);
    await page.reload();
    await expect(page.locator('#createProjectBtn')).toBeVisible();
    await expect(page.locator('.ws-card')).toHaveCount(0);
    expect(await records(page,'docs')).toEqual([]);
    await snap('08-empty');
    await page.click('#createProjectBtn');
    await expect.poll(async()=>(await records(page,'projects')).length).toBe(1);
    expect((await records(page,'projects'))[0].id).not.toBe(pid);
  } finally {await b.close();await a.close();}
});

test('C5.1: quiet recovery with no changes, Refresh, integrity, access and a stale network failure',async ({browser})=>{
  const {mockDrive}=await import('./cloud-drive-mock.mjs');
  const drive=mockDrive();
  const dev=await createDevice(browser,drive,{allowConsole:[/net::ERR_FAILED/,/403 \(Forbidden\)/]});
  const {page}=dev,notice=page.locator('.ws-notice');
  const refresh=()=>page.click('#workspaceRefresh');
  try {
    await dev.connect();
    await expect(notice).toBeHidden();
    let fail=true;
    await page.route('**/drive/v3/changes?*',route=>fail?route.abort('failed'):route.fallback());
    await refresh();
    await expect(notice).toContainText('Нет связи');
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await expect(notice).toContainText('Нет связи');
    fail=false;
    const count=drive.calls.length;
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await expect(notice).toBeHidden();
    expect(drive.calls.slice(count).some(c=>c.id==='changes')).toBe(true);
    fail=true;
    await refresh();
    await expect(notice).toContainText('Нет связи');
    fail=false;
    await refresh();
    await expect(notice).toBeHidden();
    drive.fault=c=>c.id==='changes'?Response.json({error:{errors:[{reason:'insufficientPermissions'}]}},{status:403}):null;
    await refresh();
    await expect(notice).toContainText('разрешений');
    drive.fault=null;
    await refresh();
    await expect(notice).toBeHidden();
    let release,started;
    const held=new Promise(resolve=>{release=resolve});
    const pending=new Promise(resolve=>{started=resolve});
    await page.route('**/drive/v3/changes?*',async route=>{
      started();await held;await route.abort('failed');
    },{times:1});
    const priorCalls=drive.calls.filter(c=>c.id==='changes').length;
    await refresh();await pending;
    await dev.context.setOffline(true);
    await dev.context.setOffline(false);
    await expect.poll(()=>drive.calls.filter(c=>c.id==='changes').length).toBeGreaterThan(priorCalls);
    release();
    await expect(notice).toBeHidden();
    drive.files.set('bad',{id:'bad',appProperties:{app:'karto-cloud-v1',projId:'bad-project',kind:'doc-rev',docId:'x'}});
    await refresh();
    await expect(notice).toContainText('повреждена');
    const before=drive.calls.length;
    await expect.poll(async()=>{
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      return drive.calls.slice(before).some(c=>c.id==='changes');
    },{timeout:10000}).toBe(true);
    await expect(notice).toContainText('повреждена');
  } finally {await dev.close();}
});

test('C5.1: lazy complex template via editor picker, assets and local-only duplication',async ({browser})=>{
  const {mockDrive}=await import('./cloud-drive-mock.mjs');
  const {examples}=await import('../scripts/c2/fixtures.mjs');
  const {ensureProject}=await import('../src/cloud/google-drive/catalog.mjs');
  const {packDocumentPackage}=await import('../src/cloud/package.mjs');
  const {saveRevision}=await import('../src/cloud/google-drive/documents.mjs');
  const drive=mockDrive(),op={request:drive.request,check(){}};
  const projectId='c51-studio',name='Студия';
  const root=await ensureProject(op,[],{projectId,name,ids:['root','projects','main','cards','templates','thumbs']});
  const fixtures=await examples();
  const graph=fixtures.find(f=>f.name==='non-figma-native');
  const rich=fixtures.find(f=>f.name==='complex-rich-text');
  const photo=fixtures.find(f=>f.name==='raster-and-masks');
  const doc={...graph.doc,projectId,title:'Сложный шаблон',type:'template',
    elements:[...graph.doc.elements,...rich.doc.elements,...photo.doc.elements]};
  const packed=await packDocumentPackage({...graph,doc,fonts:rich.fonts});
  await saveRevision(op,packed,{folderId:root.dirs['templates-dir'],allocation:{fileId:'original'}});
  const dev=await createDevice(browser,drive),{page}=dev;
  page.setDefaultTimeout(10000);
  try {
    await dev.connect({auto:false});
    await expect(card(page,doc.title)).toBeVisible();
    await page.click('#createTemplateBtn');
    await expect(page.locator('#workspaceDestination option')).toHaveCount(2);
    await page.click('#confirmNewDoc');
    await page.click('#documentTabsPlus');
    await page.click('[data-tab-picker-project="c51-studio"]');
    await page.click('[data-tab-picker-category=card]');
    await page.click('[data-tab-picker-create=card]');
    expect(drive.calls.filter(c=>c.kind==='doc-rev'&&c.media)).toHaveLength(0);
    await page.click('[data-tab-picker-from-template]');
    await expect.poll(async()=>(await records(page,'docs')).filter(d=>d.projectId===projectId).length).toBe(1);
    const copy=(await records(page,'docs')).find(d=>d.projectId===projectId);
    expect(copy.type).toBe('card');
    expect(copy.elements).toHaveLength(doc.elements.length);
    expect(copy.elements.some(e=>e.imageSrc)).toBe(true);
    expect(copy.elements.some(e=>e.type==='vector')).toBe(true);
    expect(copy.groups.length).toBeGreaterThanOrEqual(2);
    expect(copy.groups[0].id).not.toBe(doc.groups[0].id);
    expect((await records(page,'fonts')).some(f=>f.family==='C2 Demo')).toBe(true);
    await home(page);
    await page.locator('#projectChooser button').filter({hasText:name}).click();
    await page.click('[data-home-nav=export]');
    await expect(page.locator('#homeExportProject')).toHaveValue(projectId);
    await page.selectOption('#homeExportDocument',doc.id);
    const [download]=await Promise.all([page.waitForEvent('download'),page.click('#homeJsonExportBtn')]);
    const snapshot=JSON.parse(await require('node:fs/promises').readFile(await download.path(),'utf8'));
    expect(snapshot.document.id).toBe(doc.id);
    expect(snapshot.document.projectId).toBe(projectId);
    await workspace(page);
    await page.click('.project-tabs [data-filter=resource]');
    page.once('dialog',d=>d.accept('Съёмка'));
    await page.click('#resourceNewFolder');
    await expect.poll(async()=>(await records(page,'projects')).find(p=>p.id===projectId).resourceFolders[0]?.name).toBe('Съёмка');
    await page.click('.project-tabs [data-filter=card]');
    await page.click('.ws-card .ws-more');
    await action(page,'Дублировать');
    await expect(page.locator('.ws-card')).toHaveCount(2);
    expect((await records(page,'docs')).filter(d=>d.projectId===projectId)).toHaveLength(2);
    expect(revisions(drive)).toHaveLength(1);
  } finally {await dev.close();}
});
