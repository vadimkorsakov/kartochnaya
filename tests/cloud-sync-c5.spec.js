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
    if (msg.text().includes('test-memory-value')) errors.push('OAuth token logged');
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
    body: `window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(options){
      (window.oauthRequests ||= []).push({prompt:options.prompt,hint:c.login_hint,active:navigator.userActivation.isActive});
      if (window.cancelLogin) return c.error_callback({type:'popup_closed'});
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

    // Device B picks up the rename + rev2 incrementally without full scan
    drive.calls.length = 0;
    await devB.page.click('#workspaceRefresh');
    await expect(card(devB.page, 'Афиша · Финал')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });
    expect(drive.calls.filter(c => c.catalog)).toHaveLength(0);
    expect(drive.calls.filter(c => c.media && c.kind === 'doc-rev')).toHaveLength(0);

    // Device B opens, adds another shape, publishes rev3
    await card(devB.page, 'Афиша · Финал').locator('.project-thumb').click();
    await expect(status(devB.page)).toHaveText('Сохранено в облаке');
    const layersOnB = await devB.page.locator('#layers .layer').count();
    await addShape(devB.page);
    await devB.page.keyboard.press('Control+s');
    await expect(status(devB.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });

    // Device A (which has clean local original at rev2) syncs -> shows outdated -> fast-forwards on open!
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
    await require('./helpers').showProjects(devB.page);
    await devB.page.locator('#projectChooser button').filter({ hasText: 'Афиши студии' }).click();
    await expect(devB.page.locator('.ws-card')).toHaveCount(3, { timeout: 15_000 });
    await expect(devB.page.locator('[data-storage=error]')).toHaveCount(0);

    // Device A syncs incrementally and sees all 3 documents cleanly!
    await devA.page.click('#workspaceRefresh');
    await require('./helpers').showProjects(devA.page);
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
    await expect(mobileB.page.locator('#driveAccounts')).toContainText('Подключён');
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
      await require('./helpers').showProjects(devB.page);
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
        const selectMs = await dev.page.evaluate(() => {
          const start = performance.now();
          document.body.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyA',ctrlKey:true,bubbles:true}));
          return performance.now()-start;
        });
        await expect(dev.page.locator('#workspaceSelection strong')).toHaveText('Выбрано · '+(size+1));
        await dev.page.keyboard.press('Escape');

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

        console.log({ size, selectMs, bootstrapMs, bootstrapCalls, inc1Ms, inc1Calls, inc10Ms, inc10Calls, inc500Ms, inc500Calls, sourcesDownloaded: 0 });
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
    await require('./helpers').showProjects(a.page);
    await select(a.page,'Афиши студии').click();
    const cover=await card(a.page,'Фестиваль').locator('.project-thumb').screenshot();
    await a.page.setInputFiles('#projectCoverInput',{name:'cover.png',mimeType:'image/png',buffer:cover});
    await require('./helpers').showProjects(a.page);
    await expect(select(a.page,'Афиши студии').locator('img')).toBeVisible();
    await select(a.page,'Афиши студии').click();
    await card(a.page,'Фестиваль').locator('.ws-more').click();
    a.page.once('dialog',d=>d.accept());
    await action(a.page,'Сохранить в облаке');
    await expect(card(a.page,'Фестиваль')).toHaveAttribute('data-storage','both',{timeout:15000});
    const pid=revisions(drive)[0].appProperties.projId;
    const source=revisions(drive)[0].appProperties.docId;
    expect((await records(page,'projects')).some(p=>p.id===pid)).toBe(false);
    await b.connect();
    const choice=select(page,'Афиши студии');
    await require('./helpers').showProjects(page);
    await expect(choice.locator('img')).toBeVisible();
    await choice.click();
    await expect(card(page,'Фестиваль')).toHaveAttribute('data-storage','cloud');
    await expect(card(page,'Фестиваль').locator('img.ready').first()).toBeVisible();
    await snap('01-project');
    await require('./helpers').showProjects(page);
    await select(page,'Мой проект').click();
    await page.click('#projectDeleteBtn');
    await page.click('#workspaceDelete .ws-danger');
    await expect.poll(()=>records(page,'projects')).toEqual([]);
    await require('./helpers').showProjects(page);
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
    await require('./helpers').showProjects(page);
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
    await require('./helpers').showProjects(a.page);
    await expect(select(a.page,'Афиши сезона')).toHaveCount(1);
    await expect(select(a.page,'Афиши сезона').locator('img')).toBeVisible();
    await select(a.page,'Афиши сезона').click();
    await expect(a.page.locator('.ws-card')).toHaveCount(3);
    await require('./helpers').showProjects(page);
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
    await require('./helpers').showProjects(page);
    await select(page,'Афиши сезона').click();
    await page.click('#projectDeleteBtn');
    await page.click('#workspaceDelete .ws-danger');
    await expect.poll(()=>records(page,'projects')).toEqual([]);
    await page.reload();
    await require('./helpers').showProjects(page);
    await expect(page.locator('#createProjectBtn')).toBeVisible();
    await expect(page.locator('.ws-card')).toHaveCount(0);
    expect(await records(page,'docs')).toEqual([]);
    await snap('08-empty');
    await require('./helpers').createProject(page);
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
    await require('./helpers').showProjects(page);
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

async function studioLibrary(browser,{blankTemplate=false,marketTitle='Зелёный маркет'}={}) {
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const { ensureProject } = await import('../src/cloud/google-drive/catalog.mjs');
  const { saveRevision, reserveRevision } = await import('../src/cloud/google-drive/documents.mjs');
  const { packDocumentPackage } = await import('../src/cloud/package.mjs');
  const { PNG } = require('pngjs');
  const drive = mockDrive();
  const op = {request:drive.request,check(){}};
  const project = await ensureProject(op,[],{projectId:'studio',name:'Афиши студии',ids:['r','p','s','cards','templates','th']});
  const payload = posterPayload({projectId:'studio',specs:[
    {title:'Летняя школа дизайна',headline:'ШКОЛА\nДИЗАЙНА',accent:'#864bb9',badge:'#71e3d8',type:'template'},
    {title:marketTitle,headline:'ЗЕЛЁНЫЙ\nМАРКЕТ',accent:'#147b61',bg:'#152e27',badge:'#ceef61'},
    {title:'Киновечера в саду · июльская программа под открытым небом',headline:'КИНО\nВ САДУ',accent:'#a24130',bg:'#38232b',extraSlides:[{headline:'ВТОРОЙ ДЕНЬ'}]},
    {title:'Джаз на набережной',headline:'ДЖАЗ\nУ РЕКИ',accent:'#344fbc',bg:'#141c48',badge:'#e872ce'},
  ]});
  const surface = await browser.newPage();
  const posterPreview = async doc => Buffer.from(await surface.evaluate(doc => {
    const canvas = document.createElement('canvas');
    canvas.width=240; canvas.height=300;
    const c=canvas.getContext('2d');
    c.scale(.5,.5);
    for(const layer of doc.elements) {
      if(layer.type==='text'){
        c.font=layer.fontWeight+' '+layer.fontSize+'px sans-serif';
        c.fillStyle=layer.textColor;
        layer.text.split('\n').forEach((line,i)=>c.fillText(line,layer.x,layer.y+layer.fontSize+i*50,layer.w));
      }else{
        const fill = c.createLinearGradient(36,40,444,290);
        for (const stop of layer.gradientStops || []) fill.addColorStop(stop.pos,stop.color);
        c.fillStyle=layer.gradientStops ? fill : layer.fill;
        c.beginPath();c.roundRect(layer.x,layer.y,layer.w,layer.h,layer.corner);c.fill();
      }
    }
    return canvas.toDataURL().split(',')[1];
  },doc),'base64');
  for (const doc of payload.documents) {
    if (blankTemplate && doc.type==='template') doc.elements=doc.elements.filter(e=>e.type!=='text');
    // Draw the same poster copy and colours into a real thumbnail using Chromium in the calling fixture.
    const bytes = await posterPreview(doc);
    expect(PNG.sync.read(bytes).width).toBe(240);
    const packed = await packDocumentPackage({doc,preview:{bytes,ext:'png'}});
    await saveRevision(op,packed,{folderId:project.dirs[doc.type === 'card'?'cards-dir':'templates-dir'],
      thumbnailFolderId:'th',allocation:await reserveRevision(op,true)});
  }
  await surface.close();
  return drive;
}

const shoot = (page,name) => captureC5(page,process.env.C51_LIBRARY_CAPTURE,name);
const selectBar = page => page.locator('#workspaceSelection');
const batchDialog = page => page.locator('#workspaceBatchDialog');
const menuAction = (page,text) => page.locator('#workspaceMenu button').filter({hasText:text}).first().click();
const chooseAction = async (page,text)=>{
  await selectBar(page).getByLabel('Действия с выбранными').click();
  await menuAction(page,text);
};
const finalShot = (page,name) => captureC5(page,process.env.C51_FINAL_CAPTURE,name);
const approveBatch = page => batchDialog(page).locator('footer button').last().click();
const tiles = page => page.locator('.ws-card');
const waitCloud = page => expect(page.locator('.ws-card[data-storage=cloud]')).toHaveCount(4,{timeout:15000});

test('C51 UX • slow cloud rename, concurrent input, cross-device title, selection and ZIP',async ({browser})=>{
  test.setTimeout(150000);
  const drive = await studioLibrary(browser);
  const device = await createDevice(browser,drive);
  const page = device.page;
  page.setDefaultTimeout(9000);
  const { unzipSync } = require('fflate');
  const { readFile } = require('node:fs/promises');
  const { unpackDocumentPackage } = await import('../src/cloud/package.mjs');
  try {
    await device.connect({auto:false});
    await waitCloud(page);
    await page.click('.ws-shortcut');
    await page.click('#workspaceManage');
    await shoot(page,'14-drive');
    await page.click('#googleDriveDialog [data-backup-close]');
    await workspace(page);
    const calls = drive.calls;
    const raw = drive.request;
    let sent = 0, received = 0, delayed = false;
    drive.request = async (url,options)=>{
      if (url.includes('generateIds')) {
        delayed = true;
        await new Promise(resolve=>setTimeout(resolve,1500));
      }
      const result = await raw(url,options);
      sent += options.body?.length || 0;
      received += (await result.clone().arrayBuffer()).byteLength;
      return result;
    };
    await expect(page.locator('.ws-card img.ready')).toHaveCount(4);
    calls.length = 0;
    const target = card(page,'Зелёный маркет');
    const edit = page.locator('.project-title-edit');
    await page.evaluate(()=>{
      document.addEventListener('dblclick',()=>window.renameStart=performance.now(),{capture:true,once:true});
      document.addEventListener('focusin',e=>{if(e.target.matches('.project-title-edit'))window.fieldMs??=performance.now()-window.renameStart;},true);
    });
    await target.locator('.project-title').dblclick();
    await expect(edit).toHaveValue('Зелёный маркет');
    await shoot(page,'01-rename');
    await finalShot(page,'01-rename');
    await edit.press('Escape');
    await target.locator('.project-title').dblclick();
    await edit.fill('Майский маркет');
    await page.evaluate(()=>{
      document.addEventListener('keydown',()=>window.enterStart=performance.now(),{once:true,capture:true});
      const observer=new MutationObserver(()=>{
        if(document.querySelector('#projectGrid').textContent.includes('Майский маркет')){
          window.renameMs=performance.now()-window.enterStart;
          observer.disconnect();
        }
      });
      observer.observe(document.querySelector('#projectGrid'),{childList:true,subtree:true});
    });
    await edit.press('Enter');
    await expect(card(page,'Майский маркет')).toHaveAttribute('data-storage','pending');
    expect(calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(0);
    await expect.poll(()=>delayed).toBeTruthy();
    await page.fill('#cardSearch','Джаз');
    await expect(tiles(page)).toHaveCount(1);
    await page.fill('#cardSearch','');
    await expect(card(page,'Майский маркет')).toHaveAttribute('data-storage','pending');
    await waitCloud(page);
    expect(calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(0);
    const meta = [...drive.files.values()].find(f=>f.appProperties.kind==='doc-meta');
    console.log('C51 mock rename',await page.evaluate(()=>[window.fieldMs,window.renameMs]),{sent,received,body:meta.size});
    drive.request = raw;
    const second = await createDevice(browser,drive);
    try {
      await second.connect({auto:false});
      await expect(card(second.page,'Майский маркет')).toBeVisible();
    } finally { await second.close(); }
    const before = await records(page,'docs');
    await tiles(page).first().click({modifiers:['Control']});
    await tiles(page).nth(2).click({modifiers:['Shift']});
    await expect(page.locator('.ws-chosen')).toHaveCount(3);
    await page.selectOption('#cardSort','title-asc');
    await expect(page.locator('.ws-chosen')).toHaveCount(3);
    await shoot(page,'05-grid');
    await page.click('[data-library-view=list]');
    await shoot(page,'06-list');
    await page.click('[data-library-view=grid]');
    await page.keyboard.press('Escape');
    await expect(selectBar(page)).toBeHidden();
    await page.keyboard.press('Control+a');
    await shoot(page,'08-toolbar');
    await chooseAction(page,'Удалить полностью');
    await expect(batchDialog(page)).toContainText('Единственная копия');
    await shoot(page,'09-delete');
    await page.keyboard.press('Escape');
    await chooseAction(page,'Переименовать');
    await batchDialog(page).locator('select').last().selectOption('number');
    await batchDialog(page).locator('input').first().fill('Афиша ');
    await shoot(page,'11-preview');
    await page.keyboard.press('Escape');
    for (const format of ['png','json','kartodoc']) {
      if (!await selectBar(page).isVisible()) await page.keyboard.press('Control+a');
      await chooseAction(page,'Экспорт');
      await expect(batchDialog(page)).toBeHidden();
      if (format==='png') await shoot(page,'10-export');
      const download = page.waitForEvent('download',{timeout:25000});
      const start = Date.now(), heap = await page.evaluate(()=>{
        window.samplePeak=performance.memory.usedJSHeapSize;
        window.sampler=setInterval(()=>window.samplePeak=Math.max(window.samplePeak,performance.memory.usedJSHeapSize),40);
        return window.samplePeak;
      });
      await menuAction(page,{png:'PNG',json:'JSON',kartodoc:'.kartodoc'}[format]);
      const file = await download;
      const bytes = await readFile(await file.path());
      const entries = unzipSync(bytes);
      const list = Object.keys(entries);
      console.log('C51 mock export',format,Date.now()-start,bytes.length,heap,await page.evaluate(()=>{clearInterval(window.sampler);return Math.max(window.samplePeak,performance.memory.usedJSHeapSize);}));
      expect(list).toHaveLength(format==='png'?6:5);
      const named = list.find(path=>path.includes('Майский маркет'));
      expect(named).toBeTruthy();
      if (format==='png') expect(list.some(name=>name.endsWith('/002.png'))).toBeTruthy();
      if (format==='kartodoc') expect((await unpackDocumentPackage(entries[named])).doc.title).toBe('Майский маркет');
      if (format==='json') expect(JSON.parse(new TextDecoder().decode(entries[named])).document.title).toBe('Майский маркет');
    }
    expect(await records(page,'docs')).toEqual(before);
    await waitCloud(page);
    const corrupt = revisions(drive)[0];
    const good = drive.media.get(corrupt.id);
    drive.media.set(corrupt.id,Buffer.alloc(good.length));
    await page.keyboard.press('Control+a');
    await chooseAction(page,'Сохранить на устройстве');
    await approveBatch(page);
    await page.click('#workspaceTasks');
    const first = page.locator('#workspaceOperations article').first();
    await expect(first).toContainText('Готово 3 · Пропущено 1 · Ошибок 1',{timeout:20000});
    await shoot(page,'13-partial');
    drive.media.set(corrupt.id,good);
    calls.length = 0;
    await first.getByText('Повторить ошибки').click();
    await expect(page.locator('[data-storage=pinned]')).toHaveCount(4);
    expect(calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(1);
  } finally {await device.close();}
});

for (const width of [1280,360,390]) test('C51 tabs • mixed resident sessions and offline titles '+width,async ({browser})=>{
  test.setTimeout(120000);
  const mobile = width<600;
  const drive = await studioLibrary(browser);
  const device = await createDevice(browser,drive,{hasTouch:mobile,isMobile:mobile,viewport:{width,height:mobile?844:900}});
  const page = device.page;
  page.setDefaultTimeout(9000);
  const tap = locator => mobile ? locator.tap() : locator.click();
  const open = async name => {
    await tap(card(page,name).locator('.project-thumb'));
    await expect(page.locator('#app')).toBeVisible();
  };
  const labels = page.locator('#documentTabsScroll .document-tab-label');
  const menu = page.locator('#documentTabsMenuToggle');
  const tab = name => page.locator(mobile?'[data-mobile-tab-id]':'#documentTabsScroll .document-tab').filter({hasText:name});
  const go = async name => {
    if(mobile) await menu.tap();
    await tap(mobile ? tab(name).locator('[data-mobile-tab-activate]') : tab(name));
  };
  try {
    await device.connect({auto:false});
    await waitCloud(page);
    if (mobile) {
      await page.locator('.ws-select').tap();
      await tap(card(page,'Джаз').locator('.project-thumb'));
      await tap(card(page,'Киновечера').locator('.project-thumb'));
      await expect(page.locator('.ws-chosen')).toHaveCount(2);
      if (width===390) { await selectBar(page).evaluate(el=>el.scrollIntoView({block:"center"})); await shoot(page,"07-touch"); }
      await tap(selectBar(page).getByLabel('Действия с выбранными'));
      await expect(page.locator('#workspaceMenu')).toContainText('Выбрано 2 документа');
      await finalShot(page,'07-group-'+width);
      await menuAction(page,'Закрыть');
      await tap(selectBar(page).locator('button').last());
    }
    await open('Джаз');
    await addShapeOnDevice(page);
    await page.keyboard.press('Control+s');
    await expect(status(page)).toHaveText('Сохранено в облаке',{timeout:15000});
    const layers = await page.locator('#layers .layer').count();
    if (!mobile) await page.click('#zoomOutBtn');
    const zoom = await page.locator('#zoomLabel').textContent();
    await home(page);
    await expect(labels).toHaveCount(1);
    await open('Киновечера');
    await home(page);
    await expect(labels).toHaveCount(2);
    await open('Афиша · пример');
    await home(page);
    await expect(labels).toHaveCount(3);
    await device.context.setOffline(true);
    await tap(card(page,'Джаз').locator('.ws-more'));
    await action(page,'Переименовать');
    await page.fill('.project-title-edit','Вечерний джаз');
    if (width===390) { await page.locator(".ws-name-actions").scrollIntoViewIfNeeded(); await shoot(page,"02-mobile-rename"); }
    await page.locator('.project-title-edit').blur();
    await expect(card(page,'Вечерний джаз')).toHaveAttribute('data-storage','pending');
    await expect(labels.first()).toHaveText('Вечерний джаз');
    if (width===390) {
      await menu.tap();
      await shoot(page,'04-mobile-tabs');
      await page.click('#documentTabsMenuClose');
    }
    if (!mobile) await shoot(page,'03-tabs');
    await open('Вечерний джаз');
    await expect(labels).toHaveCount(3);
    await expect(page.locator('#layers .layer')).toHaveCount(layers);
    await expect(page.locator('#zoomLabel')).toHaveText(zoom);
    await expect(page.locator('#undoBtn')).toBeEnabled();
    await go('Афиша · пример');
    const start = Date.now();
    await go('Вечерний джаз');
    await expect(page.locator('#layers .layer')).toHaveCount(layers);
    console.log('C51 resident tab',width,Date.now()-start);
    if (mobile) await menu.tap();
    await tap(tab('Киновечера').locator(mobile?'[data-mobile-tab-close]':'.document-tab-close'));
    await expect(labels).toHaveCount(2);
    if(mobile && await page.locator('#documentTabsMenuClose').isVisible()) await page.click('#documentTabsMenuClose');
    await home(page);
    await page.reload();
    await expect(card(page,'Вечерний джаз')).toHaveAttribute('data-storage','pending');
    await device.context.setOffline(false);
    await device.connect({auto:false});
    await expect(card(page,'Вечерний джаз')).toHaveAttribute('data-storage','both',{timeout:18000});
    expect([...drive.files.values()].filter(f=>f.appProperties.kind==='doc-meta')).toHaveLength(1);
  } finally {await device.close();}
});

test('C51 batch • freeze selection, cancel export, offline rename, duplicate and manage each copy',async ({browser})=>{
  test.setTimeout(150000);
  const drive = await studioLibrary(browser);
  const device = await createDevice(browser,drive);
  const page = device.page;
  page.setDefaultTimeout(11000);
  const dialog = batchDialog(page);
  const current = page.locator('#workspaceOperations article').first();
  const select = async () => {await page.click('.ws-select'); await selectBar(page).getByText('Выбрать все').click();};
  const storage = async (mode,n) => {
    await select();
    await chooseAction(page,{upload:'Сохранить в облаке',device:'Удалить с устройства',pin:'Сохранить на устройстве',
      detach:'Удалить из облака',delete:'Удалить полностью'}[mode]);
    await expect(dialog).toContainText('Доступно '+n);
    await approveBatch(page);
    await page.click('#workspaceTasks');
    await expect(current).toContainText('Готово '+n+' · Пропущено 0 · Ошибок 0',{timeout:24000});
    await page.keyboard.press('Escape');
  };
  let release;
  const gate = new Promise(resolve=>release=resolve);
  try {
    await device.connect({auto:false});
    await waitCloud(page);
    await select();
    await page.fill('#cardSearch','Джаз');
    await expect(selectBar(page)).toBeHidden();
    await page.fill('#cardSearch','');
    await require('./helpers').showProjects(page);
    await page.locator('#projectChooser').getByText('Афиши студии',{exact:true}).first().click();
    await expect(tiles(page)).toHaveCount(4);
    const raw = drive.request;
    let blocked = false;
    drive.request = async(url,options)=>{
      if(url.includes('alt=media') && revisions(drive).some(f=>url.includes('/'+f.id+'?'))) {
        blocked=true;
        await gate;
      }
      return raw(url,options);
    };
    await select();
    await chooseAction(page,'Экспорт');
    const download = page.waitForEvent('download',{timeout:30000});
    await menuAction(page,'PNG');
    await expect.poll(()=>blocked).toBeTruthy();
    const search = Date.now();
    await page.fill('#cardSearch','МАРКЕТ');
    await expect(tiles(page)).toHaveCount(1);
    console.log('C51 search during export',Date.now()-search);
    await page.selectOption('#cardSort','title-asc');
    await require('./helpers').showProjects(page);
    await page.locator('#workspaceAllDocuments').click();
    await card(page,'Афиша · пример').locator('.project-thumb').click();
    await expect(page.locator('#app')).toBeVisible();
    await addShape(page);
    const edited=await page.locator('#layers .layer').count();
    await home(page);
    await page.click('#workspaceTasks');
    await shoot(page,'12-operations');
    await current.getByText('Остановить после текущего').click();
    release();
    await download;
    await expect(current).toContainText('Остановлено. Готово 1');
    await page.keyboard.press('Escape');
    await page.click('#homeEditorBtn');
    await expect(page.locator('#layers .layer')).toHaveCount(edited);
    await home(page);
    await require('./helpers').showProjects(page);
    await page.locator('#projectChooser').getByText('Афиши студии',{exact:true}).click();
    await page.fill('#cardSearch','');
    await device.context.setOffline(true);
    drive.calls.length=0;
    await select();
    await chooseAction(page,'Переименовать');
    await dialog.locator('input').first().fill('Май · ');
    await expect(dialog).toContainText('Доступно 4');
    const start=Date.now();
    await approveBatch(page);
    await expect(page.locator('.ws-card[data-storage=pending]')).toHaveCount(4);
    console.log('C51 batch local rename',Date.now()-start);
    await device.context.setOffline(false);
    await waitCloud(page);
    expect(drive.calls.filter(c=>c.kind==='doc-rev'&&c.media)).toHaveLength(0);
    expect([...drive.files.values()].filter(f=>f.appProperties.kind==='doc-meta')).toHaveLength(4);
    await card(page,'Киновечера').click({modifiers:['Control']});
    await card(page,'Джаз').click();
    await chooseAction(page,'Дублировать');
    await approveBatch(page);
    await expect(tiles(page)).toHaveCount(6);
    await page.fill('#cardSearch','копия');
    const checkCopies = async state=>expect(page.locator('.ws-card[data-storage='+state+']')).toHaveCount(2);
    await expect(tiles(page)).toHaveCount(2);
    await checkCopies('local');
    const copy=(await records(page,'docs')).find(d=>d.title.includes('копия') && d.title.includes('Киновечера'));
    expect(copy.projectId).toBe('studio');
    expect(copy.slides).toHaveLength(2);
    expect(revisions(drive).some(f=>f.appProperties.docId===copy.id)).toBe(false);
    await storage('upload',2);
    await checkCopies('both');
    await storage('device',2);
    await checkCopies('cloud');
    await storage('pin',2);
    await storage('detach',2);
    await checkCopies('local');
    await select();
    await selectBar(page).getByLabel('Действия с выбранными').click();
    await expect(page.locator('#workspaceMenu')).toBeVisible();
    await expect(page.locator('#workspaceMenu')).not.toContainText('Сохранить в облаке');
    expect((await records(page,'cloud_docs')).filter(r=>r.docId[0]==='local')).toHaveLength(2);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await storage('delete',2);
    await expect(tiles(page)).toHaveCount(0);
    await page.fill('#cardSearch','');
    await waitCloud(page);
    await expect(tiles(page).filter({hasText:'Май ·'})).toHaveCount(4);
  } finally {release();await device.close();}
});

test('C51 titles • two devices reconcile artwork, queued name changes and competing names',async ({browser})=>{
  test.setTimeout(110000);
  const drive = await studioLibrary(browser);
  const a = await createDevice(browser,drive);
  const b = await createDevice(browser,drive);
  const rename = async (page,old,title)=>{
    await card(page,old).locator('.project-title').dblclick();
    await page.fill('.project-title-edit',title);
    await page.press('.project-title-edit','Enter');
    await expect(card(page,title)).toHaveCount(1);
  };
  const names = () => [...drive.files.values()].filter(f=>f.appProperties.kind==='doc-meta');
  try {
    await a.connect({auto:false});
    await b.connect({auto:false});
    await waitCloud(a.page);
    await waitCloud(b.page);
    await a.context.setOffline(true);
    await rename(a.page,'Зелёный маркет','Пробное имя');
    await rename(a.page,'Пробное имя','Маркет выходного дня');
    await card(b.page,'Зелёный маркет').locator('.project-thumb').click();
    await expect(b.page.locator('#app')).toBeVisible();
    await addShapeOnDevice(b.page);
    const count=await b.page.locator('#layers .layer').count();
    await b.page.keyboard.press('Control+s');
    await expect(status(b.page)).toHaveText('Сохранено в облаке',{timeout:16000});
    await home(b.page);
    await a.context.setOffline(false);
    await expect(card(a.page,'Маркет выходного дня')).toHaveAttribute('data-storage','cloud',{timeout:16000});
    expect(names()).toHaveLength(1);
    await b.page.click('#workspaceRefresh');
    await expect(b.page.locator('.document-tab-label').filter({hasText:'Маркет выходного дня'})).toHaveCount(1);
    await card(b.page,'Маркет выходного дня').locator('.project-thumb').click();
    await expect(b.page.locator('#layers .layer')).toHaveCount(count);
    await b.context.setOffline(true);
    await home(b.page);
    await rename(b.page,'Маркет выходного дня','Рынок в парке');
    await rename(a.page,'Маркет выходного дня','Воскресная ярмарка');
    await waitCloud(a.page);
    await b.context.setOffline(false);
    await expect(card(b.page,'Рынок в парке')).toHaveAttribute('data-storage','error',{timeout:16000});
    let warning;
    b.page.once('dialog',async d=>{warning=d.message();await d.accept();});
    await rename(b.page,'Рынок в парке','Воскресная ярмарка в парке');
    expect(warning).toContain('Воскресная ярмарка');
    await expect(card(b.page,'Воскресная ярмарка в парке')).toHaveAttribute('data-storage','both',{timeout:16000});
    await a.page.click('#workspaceRefresh');
    await expect(card(a.page,'Воскресная ярмарка в парке')).toHaveAttribute('data-storage','cloud');
    expect(names()).toHaveLength(3);
    expect(revisions(drive)).toHaveLength(5);
  } finally {await a.close();await b.close();}
});

test('C51 retry • Drive denial leaves the full custom name editable, then a late confirmation cannot win',async ({browser})=>{
  test.setTimeout(95000);
  const drive = await studioLibrary(browser);
  const dev = await createDevice(browser,drive,{allowConsole:[/403 \(Forbidden\)/]});
  const page = dev.page;
  page.setDefaultTimeout(13000);
  let release;
  const gate = new Promise(resolve=>release=resolve);
  const rename = async (before,after)=>{
    await card(page,before).locator('.project-title').dblclick();
    await page.fill('.project-title-edit',after);
    await page.press('.project-title-edit','Enter');
    await expect(card(page,after)).toHaveCount(1);
  };
  try {
    await dev.connect({auto:false});
    await waitCloud(page);
    drive.calls.length=0;
    drive.fault=c=>c.id==='generateIds'?Response.json({error:{errors:[{reason:'insufficientPermissions'}]}},{status:403}):null;
    const long='Фестиваль · '+ 'Я'.repeat(160);
    await rename('Зелёный маркет',long);
    await expect(card(page,long)).toHaveAttribute('data-storage','error');
    expect((await records(page,'cloud_docs')).some(r=>r.value?.title===long && r.value.pending)).toBe(true);
    drive.fault=null;
    const raw=drive.request;
    let waiting=false;
    drive.request=async(url,args)=>{
      const result=await raw(url,args);
      if (args.method==='PUT' && !waiting) {waiting=true;await gate;}
      return result;
    };
    await page.click('#workspaceTasks');
    await page.locator('#workspaceOperations').getByRole('button',{name:'Повторить',exact:true}).click();
    await page.keyboard.press('Escape');
    await expect.poll(()=>waiting,{timeout:16000}).toBeTruthy();
    await rename(long,'Летний маркет');
    release();
    await expect(card(page,'Летний маркет')).toHaveAttribute('data-storage','cloud',{timeout:20000});
    expect([...drive.files.values()].filter(f=>f.appProperties.kind==='doc-meta')).toHaveLength(2);
    expect(drive.calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(0);
    await page.reload();
    await expect(card(page,'Летний маркет')).toHaveCount(1);
  } finally {release();await dev.close();}
});

test('C51 template • use the new name and edit another document before Drive confirms it',async ({browser})=>{
  test.setTimeout(80000);
  const drive = await studioLibrary(browser,{blankTemplate:true});
  const dev = await createDevice(browser,drive);
  const page = dev.page;
  page.setDefaultTimeout(13000);
  let release,waiting=false;
  const gate = new Promise(resolve=>release=resolve);
  try {
    await dev.connect({auto:false});
    await waitCloud(page);
    const raw=drive.request;
    drive.request=async(url,args)=>{
      if (url.includes('generateIds')) {waiting=true;await gate;}
      return raw(url,args);
    };
    drive.calls.length=0;
    await page.click('[data-library-view=list]');
    await card(page,'Летняя школа').locator('.project-title').dblclick();
    await page.fill('.project-title-edit','Курс коллажа');
    await page.press('.project-title-edit','Enter');
    await expect.poll(()=>waiting).toBeTruthy();
    await expect(card(page,'Курс коллажа')).toContainText('Отправляем');
    expect(drive.calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(0);
    await card(page,'Курс коллажа').locator('.ws-more').click();
    await action(page,'Создать карточку');
    const copy=card(page,'Курс коллажа · карточка');
    await expect(copy).toHaveAttribute('data-storage','local');
    await copy.locator('.project-thumb').click();
    await addShape(page);
    const layers=await page.locator('#layers .layer').count();
    release();
    await expect.poll(()=>[...drive.files.values()].filter(f=>f.appProperties.kind==='doc-meta').length).toBe(1);
    await expect(page.locator('.document-tab.active .document-tab-label')).toHaveText('Курс коллажа · карточка');
    await expect(page.locator('#layers .layer')).toHaveCount(layers);
    await home(page);
    await page.click('.project-tabs [data-filter=all]');
    await page.keyboard.press('Control+a');
    await chooseAction(page,'Сохранить в облаке');
    await expect(batchDialog(page)).toContainText('Доступно 1 · Пропущено 4');
    await approveBatch(page);
    await expect(copy).toHaveAttribute('data-storage','both',{timeout:17000});
    expect(revisions(drive)).toHaveLength(5);
  } finally {release();await dev.close();}
});

test('C51 final • selected and single menus, durable deletion before slow Drive',async ({browser})=>{
  test.setTimeout(90000);
  const drive = await studioLibrary(browser);
  const device = await createDevice(browser,drive);
  const page = device.page;
  page.setDefaultTimeout(9000);
  try {
    await device.connect({auto:false});
    await waitCloud(page);
    const jazz = card(page,'Джаз'), market = card(page,'Зелёный'), movie = card(page,'Киновечера');
    const chosen = page.locator('.ws-chosen');
    const menu = page.locator('#workspaceMenu');
    await jazz.click({modifiers:['Control']});
    await market.click();
    await jazz.click({button:'right'});
    await expect(menu).toContainText('Выбрано 2 документа');
    await expect(menu).not.toContainText('Удалить с устройства');
    await finalShot(page,'05-multiple');
    await action(page,'Закрыть');
    await market.locator('.ws-more').click();
    await expect(chosen).toHaveCount(2);
    await action(page,'Экспорт');
    await expect(menu).toContainText('ZIP');
    await finalShot(page,'06-export');
    await action(page,'Назад');
    await action(page,'Закрыть');
    await movie.click({button:'right'});
    await expect(chosen).toHaveCount(0);
    await expect(menu).toContainText('Киновечера');
    await finalShot(page,'04-single');
    const raw = drive.request;
    let delayed = false;
    drive.request = async(url,args)=>{
      if (url.includes('generateIds')) {
        delayed = true;
        await new Promise(resolve=>setTimeout(resolve,2000));
      }
      return raw(url,args);
    };
    for (const n of [1,2]) {
      if (n===2) {
        await jazz.click({modifiers:['Control']});
        await market.click();
        await chooseAction(page,'Удалить полностью');
      }
      await page.evaluate(n=>{
        const grid=document.querySelector('#projectGrid'), size=grid.childElementCount;
        const start=()=>{
          const t=performance.now();
          window.hideTime=null;
          const observer=new MutationObserver(()=>{
            if(grid.childElementCount===size-n){
              window.hideTime=performance.now()-t;
              observer.disconnect();
            }
          });
          observer.observe(grid,{childList:true});
          return true;
        };
        if (n===1) window.confirm=start;
        else document.querySelector('#workspaceBatchDialog footer button:last-child').addEventListener('click',start,{capture:true,once:true});
      },n);
      delayed=false;
      if (n===1) await action(page,'Удалить из облака');
      else await approveBatch(page);
      await page.waitForFunction(()=>window.hideTime!=null);
      const ms=await page.evaluate(()=>window.hideTime);
      console.log('C51 hide ms',n,ms);
      expect(ms).toBeLessThan(150);
      expect((await records(page,'cloud_docs')).filter(r=>r.value?.ticket)).toHaveLength(n);
      await expect.poll(()=>delayed).toBeTruthy();
      await page.click('#workspaceRefresh');
      await expect(movie).toHaveCount(0);
      if (n===1) {
        await page.fill('#cardSearch','Джаз');
        await expect(tiles(page)).toHaveCount(1);
        await page.fill('#cardSearch','');
        await finalShot(page,'02-deleting');
        expect(revisions(drive)).toHaveLength(4);
      }
      await page.click('#workspaceTasks');
      await expect(page.locator('#workspaceOperations article').first()).toContainText('Готово '+n+' · Пропущено 0 · Ошибок 0',{timeout:24000});
      await page.keyboard.press('Escape');
      expect(revisions(drive)).toHaveLength(n===1?3:1);
    }
  } finally {await device.close();}
});

test('C51 final • old Cyrillic title is verified once, late reads preserve input',async ({browser})=>{
  const marketTitle='Зелёный маркет · '+ 'Большая ярмарка в парке '.repeat(5).trim();
  const drive=await studioLibrary(browser,{marketTitle});
  const dev=await createDevice(browser,drive);
  const page=dev.page;
  page.setDefaultTimeout(10000);
  const edit=page.locator('.project-title-edit');
  const start=()=>card(page,'Зелёный').locator('.project-title').dblclick();
  let release;
  const gate=new Promise(resolve=>release=resolve);
  try {
    await dev.connect({auto:false});
    await waitCloud(page);
    const raw=drive.request;
    let reads=0;
    drive.request=async(url,args)=>{
      if(url.includes('alt=media') && revisions(drive).some(f=>url.includes('/'+f.id+'?'))) { reads++; await gate; }
      return raw(url,args);
    };
    await dev.context.setOffline(true);
    await start();
    await expect(page.locator('.project-title small')).toContainText('без сети');
    await edit.blur();
    await dev.context.setOffline(false);
    await start();
    await expect.poll(()=>reads).toBe(1);
    await edit.fill('Моя правка');
    release();
    await expect(page.locator('.project-title small')).toContainText(marketTitle);
    await expect(edit).toHaveValue('Моя правка');
    await edit.press('Escape');
    await page.reload();
    await expect(card(page,marketTitle)).toHaveCount(1);
    await start();
    await expect(edit).toHaveValue(marketTitle);
    await edit.press('Control+End');
    await edit.press('Backspace');
    await edit.pressSequentially('!');
    await edit.blur();
    await expect(card(page,marketTitle.slice(0,-1)+'!')).toHaveCount(1);
    expect(reads).toBe(1);
    expect(revisions(drive)).toHaveLength(4);
  } finally {release();await dev.close();}
});

test('C51 final • compact Drive layout through authorization, multiple accounts and offline',async ({browser})=>{
  const drive=await studioLibrary(browser);
  const dev=await createDevice(browser,drive);
  const page=dev.page;
  page.setDefaultTimeout(8000);
  await page.clock.install();
  const layout=async()=>{
    const [a,b]=await Promise.all(['#driveAdd','#driveConfigure'].map(id=>page.locator(id).boundingBox()));
    expect(a.height).toBe(b.height);
    expect(a.y).toBe(b.y);
    expect(b.x-a.x-a.width).toBeGreaterThanOrEqual(8);
    await expect(page.locator('#driveAccountsPanel svg')).toHaveCount(3);
  };
  try {
    await page.click('.ws-shortcut');
    await page.click('#workspaceManage');
    await layout();
    for(const n of [1,2]) {
      drive.identity={displayName:'Студия '+n,permissionId:'studio-'+n};
      await page.click('#driveAdd');
      if (n === 1) {
        await expect(page.locator('#driveConnect')).toHaveText('Подключить Google Drive');
        await layout();
        const bounds=await page.locator('#driveConnect').boundingBox();
        expect(bounds.width).toBe((await page.locator('#driveAccountsPanel .backup-toolbar').boundingBox()).width);
        await finalShot(page,'03-drive');
        await page.click('#driveConnect');
      }
      await expect(page.locator('#driveAccounts article')).toHaveCount(n);
      await layout();
    }
    await dev.context.setOffline(true);
    await expect(page.locator('#driveAdd')).toBeDisabled();
    await layout();
    await dev.context.setOffline(false);
    await page.clock.fastForward(3601000);
    await expect(page.locator('#driveAccounts')).toContainText('Срок доступа истёк');
    await layout();
    await page.reload();
    await page.click('.ws-shortcut');
    await page.click('#workspaceManage');
    await expect(page.locator('#driveAccounts')).toContainText('Подключить');
    await layout();
    await page.setViewportSize({width:360,height:800});
    expect(await page.locator('#googleDriveDialog').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  } finally {await dev.close();}
});

test('C51 final • failure before marker restores card, interrupted trash resumes after reload',async ({browser})=>{
  test.setTimeout(80000);
  const drive=await studioLibrary(browser);
  const dev=await createDevice(browser,drive,{allowConsole:[/403 \(Forbidden\)/]});
  const page=dev.page;
  page.setDefaultTimeout(11000);
  const target=card(page,'Джаз');
  const plans=async()=> (await records(page,'cloud_docs')).filter(r=>r.value?.ticket);
  const center=page.locator('#workspaceOperations');
  const fail=async fault=>{
    drive.fault=c=>fault(c)?Response.json({error:{errors:[{reason:'insufficientPermissions'}]}},{status:403}):null;
    await target.locator('.ws-more').click();
    page.once('dialog',d=>d.accept());
    await action(page,'Удалить из облака');
    await page.click('#workspaceTasks');
    await expect(center.locator('article').filter({hasText:'Готово'}).first()).toContainText('Ошибок 1');
    await page.keyboard.press('Escape');
    drive.fault=null;
  };
  try {
    await dev.connect({auto:false});
    await waitCloud(page);
    await fail(c=>c.id==='generateIds');
    await expect(target).toBeVisible();
    expect(await plans()).toHaveLength(0);
    expect(revisions(drive)).toHaveLength(4);
    await fail(c=>c.method==='PATCH' && c.kind==='doc-thumb');
    await expect(target).toHaveCount(0);
    expect(revisions(drive)).toHaveLength(3);
    expect((await plans())[0].value.markerId).toBeTruthy();
    await page.reload();
    await dev.connect({auto:false});
    await page.click('#workspaceRefresh');
    await expect(page.locator('#workspaceRefresh')).toBeEnabled();
    await expect(target).toHaveCount(0);
    await page.click('#workspaceTasks');
    await center.getByText('Продолжить удаление').click();
    await expect.poll(plans,{timeout:16000}).toHaveLength(0);
    await expect(center).not.toContainText('Продолжить удаление');
    expect([...drive.files.values()].filter(f=>!f.trashed && f.appProperties?.kind==='doc-thumb')).toHaveLength(3);
  } finally {await dev.close();}
});

test('C6 • offline intent, temporary packages, busy tabs, device settings and verified cleanup',async ({browser})=>{
  test.setTimeout(90000);
  const drive = await studioLibrary(browser);
  const device = await createDevice(browser,drive);
  const {page} = device;
  page.setDefaultTimeout(11000);
  const shot = name=>captureC5(page,process.env.C6_CAPTURE,name);
  const panel = page.locator('#deviceStorage');
  const media = ()=>drive.calls.filter(c=>c.media && c.kind==='doc-rev').length;
  async function batch(label) {
    await page.click('.ws-select');
    await selectBar(page).getByText('Выбрать все').click();
    await chooseAction(page,label);
    await approveBatch(page);
    await page.click('#workspaceTasks');
    await expect(page.locator('#workspaceOperations article').first()).toContainText('Готово 4 · Пропущено 1 · Ошибок 0');
    await page.keyboard.press('Escape');
  }
  let release;
  try {
    await device.connect({auto:false});
    await waitCloud(page);
    await batch('Сохранить на устройстве');
    await batch('Разрешить автоматическую очистку');
    await expect(page.locator('[data-storage=both]')).toHaveCount(4);
    await card(page,'Джаз').locator('.ws-more').click();
    await shot('07-menu');
    await action(page,'Сохранить на устройстве');
    await expect(card(page,'Джаз')).toHaveAttribute('data-storage','pinned');
    for (const title of ['Киновечера','Летняя школа']) {
      await card(page,title).locator('.project-thumb').click();
      await expect(page.locator('#app')).toBeVisible();
      await home(page);
    }
    const before = media();
    await page.click('.ws-shortcut');
    await expect(panel.locator('header strong')).toContainText('≈');
    await page.selectOption('#cacheLimit','500');
    await expect(page.locator('#cacheAuto')).not.toBeChecked();
    page.once('dialog',d=>d.accept());
    await page.check('#cacheAuto');
    await panel.evaluate(el=>el.scrollIntoView({block:'center'}));
    await shot('01-desktop');
    for (const width of [360,390]) {
      await page.setViewportSize({width,height:844});
      await panel.evaluate(el=>el.scrollIntoView({block:'center'}));
      expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      await shot('02-mobile-'+width);
    }
    await page.setViewportSize({width:1280,height:900});
    await panel.locator('summary').click();
    await panel.evaluate(el=>el.scrollIntoView({block:'center'}));
    await expect(panel).toContainText('Документ открыт или занят');
    await shot('03-details');
    await panel.locator('summary').click();
    await page.click('#clearCache');
    const dialog = page.locator('#cacheConfirm');
    await expect(dialog).toContainText('документов 1');
    await shot('04-confirm');
    expect(media()).toBe(before);
    const raw = drive.request;
    const gate = new Promise(resolve=>release=resolve);
    drive.request = async(url,opts)=>{
      if (opts.method==='GET' && /\/files\/[^/?]+\?/.test(url)) await gate;
      return raw(url,opts);
    };
    await dialog.locator('.primary').click();
    await page.click('#workspaceTasks');
    await expect(page.locator('#workspaceOperations')).toContainText('Очистка кэша');
    await shot('05-progress');
    await page.keyboard.press('Escape');
    await workspace(page);
    await page.fill('#cardSearch','Джаз');
    await expect(tiles(page)).toHaveCount(1);
    await page.fill('#cardSearch','');
    release();
    await expect(card(page,'Зелёный')).toHaveAttribute('data-storage','cloud');
    expect(media()).toBe(before);
    await page.click('.ws-shortcut');
    await expect(panel.locator('[role=status]')).toContainText('документов 1');
    await panel.evaluate(el=>el.scrollIntoView({block:'center'}));
    await shot('06-after');
    await page.click('#clearCache');
    await expect(dialog.locator('.primary')).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.selectOption('#cacheLimit','custom');
    await page.fill('#customLimit input','0.05');
    await page.locator('#customLimit input').blur();
    await expect(panel).toContainText('Лимит пока недостижим');
    await panel.evaluate(el=>el.scrollIntoView({block:'center'}));
    await shot('08-protected');
    await page.selectOption('#cacheLimit','500');
    await workspace(page);
    await card(page,'Зелёный').locator('.project-thumb').click();
    await expect(page.locator('#app')).toBeVisible();
    expect(media()).toBe(before+1);
    await page.reload();
    await page.click('.ws-shortcut');
    await expect(page.locator('#cacheLimit')).toHaveValue('500');
    await expect(page.locator('#cacheAuto')).toBeChecked();
    await page.uncheck('#cacheAuto');
  } finally { release?.(); await device.close(); }
});

test('C6 • automatic budget rechecks Drive and reports partial failure',async ({browser})=>{
  const drive = await studioLibrary(browser);
  const device = await createDevice(browser,drive);
  const {page} = device;
  try {
    await device.connect({auto:false});
    await waitCloud(page);
    for (const name of ['Джаз','Зелёный']) {
      for (const label of ['Сохранить на устройстве','Разрешить автоматическую очистку']) {
        await card(page,name).locator('.ws-more').click();
        await action(page,label);
        await expect(card(page,name)).toHaveAttribute('data-storage',label.startsWith('Сохранить')?'pinned':'both');
      }
    }
    const files = [...drive.files.values()].filter(f=>f.appProperties.kind==='doc-rev');
    const jazz = files.find(f=>f.appProperties.title.includes('Джаз'));
    const checksum = jazz.sha256Checksum;
    jazz.sha256Checksum = '0'.repeat(64);
    await page.click('.ws-shortcut');
    await page.selectOption('#cacheLimit','custom');
    await page.fill('#customLimit input','0.01');
    await page.locator('#customLimit input').blur();
    await expect(page.locator('#cacheAuto')).not.toBeChecked();
    page.once('dialog',d=>d.accept());
    await page.check('#cacheAuto');
    await expect(page.locator('#deviceStorage [role=status]')).toContainText('Не удалось проверить · 1',{timeout:15000});
    await page.click('#workspaceTasks');
    await expect(page.locator('#workspaceOperations article').first()).toContainText('Готово 1 · Пропущено 0 · Ошибок 1');
    await page.keyboard.press('Escape');
    await page.uncheck('#cacheAuto');
    jazz.sha256Checksum = checksum;
    await workspace(page);
    await expect(card(page,'Джаз')).toHaveAttribute('data-storage','both');
    await expect(card(page,'Зелёный')).toHaveAttribute('data-storage','cloud');
    await page.click('.ws-shortcut');
    page.once('dialog',d=>d.accept());
    await page.check('#cacheAuto');
    await expect(page.locator('#deviceStorage .storage-controls span')).toHaveText('Можно освободить до 0 Б',{timeout:15000});
    await workspace(page);
    await waitCloud(page);
  } finally { await device.close(); }
});

test('C6 • recovery after reload with cached documents and unchanged catalog',async ({browser})=>{
  const drive = await studioLibrary(browser);
  const dev = await createDevice(browser,drive);
  const {page} = dev;
  try {
    await dev.connect({auto:false});
    await waitCloud(page);
    for (const name of ['Джаз','Зелёный']) {
      await card(page,name).locator('.project-thumb').click();
      await expect(status(page)).toBeVisible();
      await home(page);
    }
    await page.reload();
    await expect(page.locator('.ws-notice')).toContainText('Подключи Google Drive');
    await page.click('.ws-shortcut');
    await page.click('#workspaceManage');
    await page.click('#driveAdd');
    await page.click('#driveConnect');
    await expect(page.locator('#driveAccounts')).toContainText('Подключён');
    await page.click('#googleDriveDialog [data-backup-close]');
    await workspace(page);
    await expect(page.locator('.home-sidebar-bottom')).toContainText('Drive подключён');
    await expect(page.locator('.ws-notice')).toBeHidden();
    await page.click('#workspaceRefresh');
    await expect(page.locator('#workspaceRefresh')).toBeEnabled();
    await expect(page.locator('.ws-notice')).toBeHidden();
    await page.click('.ws-shortcut');
    await expect(page.locator('#deviceStorage header strong')).toContainText('Б');
    await expect(page.locator('#deviceStorage [role=status]')).not.toContainText('подключи Google Drive');
  } finally { await dev.close(); }
});

test('C6 • mobile reconnect, cancellation, unchanged Changes, cache budget, 401 and permission recovery',async ({browser})=>{
  const drive = await studioLibrary(browser);
  const account = {permissionId:'c6',displayName:'Studio',emailAddress:'studio@example.invalid'};
  const dev = await createDevice(browser,drive,{account,viewport:{width:360,height:800},isMobile:true,hasTouch:true,
    allowConsole:[/401 \(Unauthorized\)/,/403 \(Forbidden\)/]});
  const {page} = dev, notice = page.locator('.ws-notice');
  const reconnect = notice.getByRole('button',{name:'Восстановить подключение'});
  const requests = () => page.evaluate(()=>window.oauthRequests || []);
  const connected = async () => {
    await expect(page.locator('.home-sidebar-bottom')).toContainText('Drive подключён');
    await expect(notice).toBeHidden();
  };
  try {
    await dev.connect({auto:false});
    await waitCloud(page);
    expect(await requests()).toEqual([{prompt:'select_account',active:true}]);
    for (const label of ['Сохранить на устройстве','Разрешить автоматическую очистку']) {
      await card(page,'Джаз').locator('.ws-more').click();
      await action(page,label);
      await expect(card(page,'Джаз')).toHaveAttribute('data-storage',label.startsWith('Сохранить')?'pinned':'both');
    }
    await page.reload();
    await expect(reconnect).toBeVisible();
    expect(await requests()).toEqual([]);
    expect(await notice.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await page.click('.ws-shortcut');
    await expect(page.locator('#deviceStorage [role=status]')).toContainText('подключи Google Drive');
    await page.selectOption('#cacheLimit','custom');
    await page.fill('#customLimit input','0.01');
    await page.locator('#customLimit input').blur();
    page.once('dialog',d=>d.accept());
    await page.check('#cacheAuto');
    await workspace(page);
    await page.evaluate(()=>window.cancelLogin=true);
    await reconnect.tap();
    await expect(notice).toContainText('закрыто');
    await expect(card(page,'Джаз')).toHaveAttribute('data-storage','both');
    await page.evaluate(()=>window.cancelLogin=false);
    const before = drive.calls.length;
    await reconnect.tap();
    await connected();
    expect(await requests()).toEqual(Array(2).fill({prompt:'',hint:account.emailAddress,active:true}));
    expect(drive.calls.slice(before).some(c=>c.id==='changes')).toBe(true);
    await expect(card(page,'Джаз')).toHaveAttribute('data-storage','cloud',{timeout:15000});
    for (const status of [401,403]) {
      drive.fault = c=>c.id==='changes'?Response.json({error:{errors:[{reason:'insufficientPermissions'}]}},{status}):null;
      await page.click('#workspaceRefresh');
      await expect(notice).toContainText(status===401?'Срок доступа истёк':'Недостаточно разрешений');
      drive.fault = null;
      await reconnect.tap();
      await connected();
    }
    await dev.context.setOffline(true);
    await expect(notice).toContainText('Нет сети');
    await dev.context.setOffline(false);
    await connected();
    await page.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await connected();
    expect(await requests()).toHaveLength(4);
  } finally { await dev.close(); }
});

test('C6 • foreground after expiry keeps a queued rename until explicit reconnect',async ({browser})=>{
  const drive = await studioLibrary(browser);
  const dev = await createDevice(browser,drive);
  const {page} = dev;
  try {
    await page.clock.install();
    await dev.connect({auto:false});
    await waitCloud(page);
    await dev.context.setOffline(true);
    await card(page,'Джаз').locator('.project-title').dblclick();
    await page.fill('.project-title-edit','Концерт квартета');
    await page.press('.project-title-edit','Enter');
    await expect(card(page,'Концерт квартета')).toHaveAttribute('data-storage','pending');
    // Simulate a suspended PWA whose timeout has not fired.
    await page.clock.setSystemTime(new Date(Date.now()+3700000));
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await dev.context.setOffline(false);
    await expect(page.locator('.ws-notice')).toContainText('Срок доступа истёк');
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    expect(await page.evaluate(()=>window.oauthRequests.length)).toBe(1);
    await page.getByRole('button',{name:'Восстановить подключение'}).click();
    await expect(card(page,'Концерт квартета')).toHaveAttribute('data-storage','cloud',{timeout:15000});
    expect([...drive.files.values()].filter(f=>f.appProperties.kind==='doc-meta')).toHaveLength(1);
    expect(await page.evaluate(()=>window.oauthRequests.length)).toBe(2);
  } finally { await dev.close(); }
});
