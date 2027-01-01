const { test, expect, openHome, addShape, importPayload, records } = require('./helpers');
const { join } = require('node:path');
const { mkdirSync } = require('node:fs');

const status = page => page.locator('#driveDocumentStatus');
const workspace = page => page.click('[data-home-nav=workspace]');
const home = page => page.click('#documentTabsHome');
const card = (page, text) => page.locator('#projectGrid .ws-card').filter({ hasText: text });
const action = (page, text) => page.locator('#workspaceMenu').getByRole('button', { name: text, exact: true }).click();
const docRevisions = (drive, docId) => [...drive.files.values()].filter(
  f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.docId === docId,
);

function posterPayload({
  projectId = 'proj-c61',
  projectName = 'Дизайн-студия',
  specs = null,
  docId = 'doc-c61-1',
  title = 'Летний джаз',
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
    { id: `pill-${suffix}`, type: 'rect', name: 'Бейдж', x: 56, y: 324, w: 220, h: 48, rotation: 0, opacity: 100, visible: true, locked: false, fillType: 'solid', fill: bdgColor, fillOpacity: 100, stroke: '#000000', strokeWidth: 0, strokeOpacity: 100, corner: 24 },
    { id: `h1-${suffix}`, type: 'text', name: 'Заголовок', isTitleLayer: true, x: 56, y: 80, w: 368, h: 140, rotation: 0, opacity: 100, visible: true, locked: false, text: headText, fontFamily: 'Roboto', fontWeight: '700', fontStyle: 'normal', fontSize: 44, textColor: '#ffffff', textAlign: 'left', verticalAlign: 'top', lineHeight: 1.08, letterSpacing: 0 },
    { id: `sub-${suffix}`, type: 'text', name: 'Подзаголовок', x: 56, y: 408, w: 368, h: 90, rotation: 0, opacity: 100, visible: true, locked: false, text: subText, fontFamily: 'Roboto', fontWeight: '500', fontStyle: 'normal', fontSize: 22, textColor: subColor, textAlign: 'left', verticalAlign: 'top', lineHeight: 1.25, letterSpacing: 0 },
  ];
  const list = specs || [{ docId, title, type, bg, accent, badge, headline, subline, extraSlides }];
  const documents = list.map((s, idx) => {
    const id = s.docId || `doc-c61-${idx + 1}`;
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
  account = { permissionId: 'c61-user', displayName: 'Студия' },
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
    const allowed = allowConsole.some(re => re.test(msg.text()));
    if (msg.type() === 'error' && !optionalFavicon && !allowed) errors.push(`console: ${msg.text()}`);
  });
  await page.addInitScript(() => {
    localStorage.setItem('kartochnaya-google-drive-client-id', 'c61.apps.googleusercontent.com');
  });
  await context.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(options){
      (window.oauthRequests ||= []).push({prompt:options.prompt,hint:c.login_hint,active:navigator.userActivation.isActive});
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

async function captureC61(page, dir, name) {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(1, 1);
  await page.locator('#toast.show').waitFor({ state: 'hidden' }).catch(() => {});
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(dir, `${name}.png`), animations: 'disabled' });
}

async function addShapeOnDevice(page, shape = 'basic0') {
  const dock = page.locator('#dockShapes');
  if (await dock.isVisible()) await dock.click();
  else await page.locator('#mobilePrimary [data-mobile="shapes"]').tap();
  await page.locator(`[data-tray-shape="${shape}"]`).click();
  await expect(page.locator('#shapeTray')).toBeHidden();
}

test('C6.1 • desktop history, compare, named/protected versions, copy, safe restore, cloud stats & screenshots', async ({ browser }) => {
  test.setTimeout(120_000);
  const captureDir = process.env.C61_CAPTURE || '';
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const dev = await createDevice(browser, drive);

  try {
    await dev.connect({ auto: false });
    const page = dev.page;

    const payload = posterPayload({
      specs: [
        {
          docId: 'doc-jazz',
          title: 'Летний джаз',
          bg: '#1c1836',
          accent: '#ff6b4a',
          badge: '#ffd166',
          headline: 'ЛЕТНИЙ ДЖАЗ',
          subline: '18 июля · Парк Горького',
        },
        {
          docId: 'doc-series',
          title: 'Серия баннеров',
          bg: '#1b264f',
          accent: '#ff5964',
          badge: '#ffe74c',
          headline: 'СЛАЙД 1 · АНОНС',
          subline: 'Коллекция осень',
          extraSlides: [
            { bg: '#103b35', accent: '#2ec4b6', badge: '#ff9f1c', headline: 'СЛАЙД 2 · ПРОГРАММА', subline: 'Скидка 25%' },
            { bg: '#3b152a', accent: '#e056fd', badge: '#00d2d3', headline: 'СЛАЙД 3 · ФИНАЛ', subline: 'Билеты онлайн' },
          ],
        },
        {
          docId: 'doc-local-only',
          title: 'Локальный черновик',
          bg: '#233142',
          accent: '#4f9da6',
          badge: '#ffad5a',
          headline: 'ТОЛЬКО ЛОКАЛЬНО',
          subline: 'Без облачной истории',
        },
      ],
    });
    await importPayload(page, payload, 'c61-studio.json');
    await page.click('.project-tabs [data-filter="all"]');

    // Local-only document must NOT show "История версий"
    await card(page, 'Локальный черновик').locator('.ws-more').click();
    await expect(page.locator('#workspaceMenu')).toBeVisible();
    await expect(page.locator('#workspaceMenu').getByRole('button', { name: 'История версий', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Save Летний джаз and Серия баннеров to Google Drive
    for (const name of ['Летний джаз', 'Серия баннеров']) {
      await card(page, name).locator('.ws-more').click();
      page.once('dialog', d => d.accept());
      await action(page, 'Сохранить в облаке');
      await expect(card(page, name)).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });
    }

    // Create visually distinct R2 and R3 for Летний джаз and rename via doc-meta
    await card(page, 'Летний джаз').locator('.project-thumb').click();
    await expect(status(page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await addShapeOnDevice(page, 'basic1');
    await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('40');
    await page.getByRole('spinbutton', { name: 'X', exact: true }).press('Enter');
    await page.keyboard.press('Control+s');
    await expect(status(page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });

    await addShapeOnDevice(page, 'basic2');
    await page.getByRole('spinbutton', { name: 'Y', exact: true }).fill('360');
    await page.getByRole('spinbutton', { name: 'Y', exact: true }).press('Enter');
    await page.keyboard.press('Control+s');
    await expect(status(page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });
    await home(page);

    // Rename document independently via doc-meta
    await card(page, 'Летний джаз').locator('.ws-more').click();
    await action(page, 'Переименовать');
    await page.fill('.project-title-edit', 'Летний джаз · Финал');
    await page.press('.project-title-edit', 'Enter');
    await expect(card(page, 'Летний джаз · Финал')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    // 1. Context menu with "История версий"
    await card(page, 'Летний джаз · Финал').locator('.ws-more').click();
    await expect(page.locator('#workspaceMenu').getByRole('button', { name: 'История версий', exact: true })).toBeVisible();
    await captureC61(page, captureDir, '01-context-menu');

    // Reset Drive download count to verify 0 bulk .kartodoc downloads on list open
    drive.calls.length = 0;
    await action(page, 'История версий');
    await expect(page.locator('#workspaceHistory')).toBeVisible();
    await expect(page.locator('.ws-history-item')).toHaveCount(3, { timeout: 15_000 });
    await expect(page.locator('.ws-history-preview :is(img,canvas)')).toBeVisible({ timeout: 15_000 });
    expect(drive.calls.filter(c => c.media && c.kind === 'doc-rev')).toHaveLength(0);
    await captureC61(page, captureDir, '02-desktop-history');

    // Select R1 (oldest) -> name & protect it (0 .kartodoc uploads!)
    const putRevBefore = drive.calls.filter(c => c.method === 'PUT' && c.kind === 'doc-rev').length;
    await page.locator('.ws-history-item').last().click();
    await page.click('.ws-history-actions button:has-text("Назвать версию")');
    await page.fill('.ws-history-label-form input', 'До правок заказчика');
    await page.click('.ws-history-label-form button[type="submit"]');
    await expect(page.locator('.ws-history-version-name')).toHaveText('До правок заказчика');
    await page.click('.ws-history-actions button:has-text("Защитить версию")');
    await expect(page.locator('.ws-history-badge.is-protected')).toHaveText('Важная');
    await expect(page.locator('.ws-history-filter-btn').nth(1)).toContainText('Важные (1)');
    expect(drive.calls.filter(c => c.method === 'PUT' && c.kind === 'doc-rev').length).toBe(putRevBefore);
    await captureC61(page, captureDir, '05-named-protected');

    // 3. Visual comparison of R1 vs current R3
    await page.click('.ws-history-compare-btn');
    await expect(page.locator('.ws-history-compare-grid')).toBeVisible();
    await expect(page.locator('.ws-history-compare-pane canvas').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.ws-history-compare-pane canvas').nth(1)).toBeVisible({ timeout: 15_000 });
    await captureC61(page, captureDir, '03-compare');

    // Switch back to normal view and open restore confirmation
    await page.click('.ws-history-compare-btn');
    await page.click('.ws-history-actions button:has-text("Восстановить версию")');
    await expect(page.locator('#workspaceHistoryConfirm')).toBeVisible();
    await expect(page.locator('#workspaceHistoryConfirm')).toContainText('Летний джаз · Финал');
    await captureC61(page, captureDir, '06-restore-confirm');

    const jazzRevsBefore = [...drive.files.values()].filter(
      f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.title?.includes('Летний джаз'),
    );
    expect(jazzRevsBefore).toHaveLength(3);
    const jazzDocId = jazzRevsBefore[0].appProperties.docId;
    const revIdsBefore = new Set(jazzRevsBefore.map(f => f.appProperties.revId));
    const r1Rev = jazzRevsBefore.find(f => !f.appProperties.parentRev);
    const parentSetBefore = new Set(jazzRevsBefore.map(f => f.appProperties.parentRev).filter(Boolean));
    const r3Rev = jazzRevsBefore.find(f => !parentSetBefore.has(f.appProperties.revId));
    expect(r1Rev).toBeTruthy();
    expect(r3Rev).toBeTruthy();

    await page.click('#workspaceHistoryConfirm button:has-text("Восстановить версию")');
    await expect(page.locator('#workspaceHistory')).toBeHidden({ timeout: 20_000 });

    // Wait for the background restore to durably commit R4 in Drive and clear busy state locally.
    let r4Rev = null;
    await expect.poll(() => {
      const revs = docRevisions(drive, jazzDocId);
      const created = revs.filter(f => !revIdsBefore.has(f.appProperties.revId));
      r4Rev = created.length === 1 ? created[0] : null;
      return {
        total: revs.length,
        created: created.length,
        parentRev: r4Rev?.appProperties?.parentRev || null,
        restoredFrom: r4Rev?.appProperties?.restoredFrom || null,
      };
    }, { timeout: 20_000 }).toEqual({
      total: 4,
      created: 1,
      parentRev: r3Rev.appProperties.revId,
      restoredFrom: r1Rev.appProperties.revId,
    });
    const r4RevId = r4Rev.appProperties.revId;
    await expect(card(page, 'Летний джаз · Финал').locator('.ws-busy')).toHaveCount(0, { timeout: 20_000 });
    await expect(card(page, 'Летний джаз · Финал')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    // Confirm durable local IndexedDB commit (R1 elements, preserved title, updated base, no leftover restore journal).
    const localDocAfter = (await records(page, 'docs')).find(d => d.id === jazzDocId);
    expect(localDocAfter).toBeTruthy();
    expect(localDocAfter.title).toBe('Летний джаз · Финал');
    expect(localDocAfter.elements).toHaveLength(5);
    const cloudRecordsAfter = await records(page, 'cloud_docs');
    const stateAfter = cloudRecordsAfter.find(r => Array.isArray(r.docId) && r.docId[0] === 'state' && r.revisionId === jazzDocId);
    expect(stateAfter?.value?.base?.revisionId).toBe(r4RevId);
    expect(cloudRecordsAfter.filter(r => Array.isArray(r.docId) && r.docId[0] === 'restore' && r.docId[1] === jazzDocId)).toHaveLength(0);

    // Reopen history twice: verify 4 unique versions (R4 restore created, R1..R3 preserved, title/label preserved!)
    const expectedRevIds = [...revIdsBefore, r4RevId].sort();
    for (let reopen = 0; reopen < 2; reopen++) {
      await card(page, 'Летний джаз · Финал').locator('.ws-more').click();
      await action(page, 'История версий');
      await expect(page.locator('#workspaceHistory')).toBeVisible();
      await expect(page.locator('.ws-history-item')).toHaveCount(4, { timeout: 15_000 });
      const actualRevIds = (await page.locator('.ws-history-item').evaluateAll(els => els.map(el => el.dataset.revisionId))).sort();
      expect(actualRevIds).toEqual(expectedRevIds);
      await expect(page.locator('.ws-history-item').first()).toHaveAttribute('data-revision-id', r4RevId);
      await expect(page.locator('.ws-history-item').first()).toContainText('Текущая');
      await expect(page.locator('.ws-history-badge.is-restore')).toHaveText('Восстановление');
      await expect(page.locator('.ws-history-item').last()).toHaveAttribute('data-revision-id', r1Rev.appProperties.revId);
      await expect(page.locator('.ws-history-item').last()).toContainText('До правок заказчика');
      await expect(page.locator('.ws-history-item').last()).toContainText('Важная');
      await page.click('.ws-history-close');
      await expect(page.locator('#workspaceHistory')).toBeHidden();
    }

    // 4. Series history + slide navigation + independent copy
    await card(page, 'Серия баннеров').locator('.project-thumb').click();
    await expect(status(page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await addShapeOnDevice(page);
    await page.keyboard.press('Control+s');
    await expect(status(page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });
    await home(page);

    await card(page, 'Серия баннеров').locator('.ws-more').click();
    await action(page, 'История версий');
    await expect(page.locator('.ws-history-item')).toHaveCount(2, { timeout: 15_000 });
    await page.locator('.ws-history-item').last().click();
    await expect(page.locator('.ws-history-slides')).toBeVisible();
    await page.click('.ws-history-slides button[aria-label="Следующий холст"]');
    await expect(page.locator('.ws-history-slides span')).toHaveText('Холст 2 из 3');
    await expect(page.locator('.ws-history-preview :is(img,canvas)')).toBeVisible({ timeout: 15_000 });
    await captureC61(page, captureDir, '04-series');

    // Independent copy from historical series revision
    await page.click('.ws-history-actions button:has-text("Создать копию")');
    await expect(page.locator('#workspaceHistoryConfirm')).toBeVisible();
    await page.click('#workspaceHistoryConfirm button:has-text("Создать копию")');
    await expect(page.locator('#workspaceHistory')).toBeHidden({ timeout: 20_000 });
    await expect(page.locator('#projectGrid .ws-card')).toHaveCount(4, { timeout: 15_000 });
    await expect(card(page, 'Серия баннеров — версия от')).toBeVisible();
    await captureC61(page, captureDir, '07-copy-created');

    // 8. Cloud history stats in Settings
    await page.click('[data-home-nav=settings]');
    await expect(page.locator('#cloudHistoryStats')).toBeVisible();
    await expect(page.locator('#cloudHistoryStats')).toContainText('История в Google Drive');
    await expect(page.locator('#cloudHistoryStats')).toContainText('Важных защищённых версий');
    await expect(page.locator('#cloudHistoryStats')).toContainText('Политика хранения: хранится вся история версий');
    await page.locator('#cloudHistoryStats').scrollIntoViewIfNeeded();
    await captureC61(page, captureDir, '08-cloud-stats');
  } finally {
    await dev.close();
  }
});

test('C6.1 • editor entry, unsaved-edits guard, slow-network background ops & multi-device rev-meta sync', async ({ browser }) => {
  test.setTimeout(120_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const devA = await createDevice(browser, drive);
  const devB = await createDevice(browser, drive);

  try {
    await devA.connect({ auto: true });
    await devB.connect({ auto: false });

    const payload = posterPayload({
      docId: 'doc-ed',
      title: 'Макет из редактора',
      bg: '#1c2541',
      accent: '#5bc0be',
      badge: '#f4a261',
      headline: 'РЕДАКТОР C6.1',
    });
    await importPayload(devA.page, payload, 'editor-c61.json');
    await devA.page.click('.project-tabs [data-filter="all"]');
    await card(devA.page, 'Макет из редактора').locator('.ws-more').click();
    devA.page.once('dialog', d => d.accept());
    await action(devA.page, 'Сохранить в облаке');
    await expect(card(devA.page, 'Макет из редактора')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    // Open in editor, create R2, then create unsaved edit
    await card(devA.page, 'Макет из редактора').locator('.project-thumb').click();
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await addShapeOnDevice(devA.page);
    await devA.page.keyboard.press('Control+s');
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });

    // Unsaved edit
    await addShapeOnDevice(devA.page);
    await expect(status(devA.page)).not.toHaveText('Сохранено в облаке');

    // Open History directly from editor status menu
    await status(devA.page).click();
    await expect(devA.page.locator('#cloudActions')).toBeVisible();
    await devA.page.click('#cloudActions button:has-text("История версий")');
    await expect(devA.page.locator('#workspaceHistory')).toBeVisible();
    await expect(devA.page.locator('.ws-history-item')).toHaveCount(2, { timeout: 15_000 });

    // Name & protect R1
    await devA.page.locator('.ws-history-item').last().click();
    await devA.page.click('.ws-history-actions button:has-text("Назвать версию")');
    await devA.page.fill('.ws-history-label-form input', 'База для синхронизации');
    await devA.page.click('.ws-history-label-form button[type="submit"]');
    await devA.page.click('.ws-history-actions button:has-text("Защитить версию")');
    await expect(devA.page.locator('.ws-history-badge.is-protected')).toHaveText('Важная');

    // Compare mode distinguishes confirmed cloud head vs unsaved editor edits
    await devA.page.click('.ws-history-compare-btn');
    await expect(devA.page.locator('.ws-history-unsaved-toggle')).toBeVisible();
    await devA.page.click('.ws-history-unsaved-toggle button:has-text("Правки в редакторе")');
    await expect(devA.page.locator('.ws-history-compare-pane').nth(1)).toContainText('Несохранённые правки на устройстве');

    // Restore triggers unsaved-edits guard
    await devA.page.click('.ws-history-actions button:has-text("Восстановить версию")');
    await expect(devA.page.locator('#workspaceHistoryConfirm')).toContainText('Есть несохранённые изменения');
    await devA.page.click('#workspaceHistoryConfirm button:has-text("Сохранить текущие и восстановить")');
    await expect(devA.page.locator('#workspaceHistory')).toBeHidden({ timeout: 25_000 });
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 25_000 });

    // Background operations dialog recorded the restore job
    await home(devA.page);
    await devA.page.click('#workspaceTasks');
    await expect(devA.page.locator('#workspaceOperations')).toContainText('Восстановление');
    await devA.page.click('#workspaceOperations button:has-text("Свернуть")');

    // Device B syncs incrementally and sees the named+protected R1 and restored R4!
    await devB.page.click('#workspaceRefresh');
    await expect(card(devB.page, 'Макет из редактора')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });
    await card(devB.page, 'Макет из редактора').locator('.ws-more').click();
    await action(devB.page, 'История версий');
    await expect(devB.page.locator('.ws-history-item')).toHaveCount(4, { timeout: 15_000 });
    await expect(devB.page.locator('.ws-history-item').last()).toContainText('База для синхронизации');
    await expect(devB.page.locator('.ws-history-item').last()).toContainText('Важная');
    await devB.page.click('.ws-history-close');
  } finally {
    await devA.close();
    await devB.close();
  }
});

test('C6.1 • mobile 360 and 390 CSS px responsive layout, zero horizontal overflow & long titles', async ({ browser }) => {
  test.setTimeout(120_000);
  const captureDir = process.env.C61_CAPTURE || '';
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();

  const desktopSetup = await createDevice(browser, drive);
  try {
    await desktopSetup.connect({ auto: true });
    const payload = posterPayload({
      docId: 'doc-mob',
      title: 'Длинное название карточки для проверки мобильного экрана без переполнения',
      bg: '#1c1836',
      accent: '#ff6b4a',
      badge: '#ffd166',
      headline: 'МОБИЛЬНЫЙ МАКЕТ',
      extraSlides: [
        { bg: '#133a35', accent: '#2ec4b6', badge: '#ffd166', headline: 'ВТОРОЙ ХОЛСТ', subline: '360 / 390 px' },
      ],
    });
    await importPayload(desktopSetup.page, payload, 'mobile-c61.json');
    await desktopSetup.page.click('.project-tabs [data-filter="all"]');
    await card(desktopSetup.page, 'Длинное название').locator('.ws-more').click();
    desktopSetup.page.once('dialog', d => d.accept());
    await action(desktopSetup.page, 'Сохранить в облаке');
    await expect(card(desktopSetup.page, 'Длинное название')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });
    await card(desktopSetup.page, 'Длинное название').locator('.project-thumb').click();
    await expect(status(desktopSetup.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await addShapeOnDevice(desktopSetup.page);
    await desktopSetup.page.keyboard.press('Control+s');
    await expect(status(desktopSetup.page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });
  } finally {
    await desktopSetup.close();
  }

  for (const width of [360, 390]) {
    const mob = await createDevice(browser, drive, {
      viewport: { width, height: width === 360 ? 800 : 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      await mob.connect({ auto: false });
      const page = mob.page;
      await expect(card(page, 'Длинное название')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });
      await card(page, 'Длинное название').locator('.ws-more').click();
      await action(page, 'История версий');
      await expect(page.locator('#workspaceHistory')).toBeVisible();
      await expect(page.locator('.ws-history-mobile-nav')).toBeVisible();
      await expect(page.locator('.ws-history-preview :is(img,canvas)')).toBeVisible({ timeout: 15_000 });

      const overflowPreview = await page.evaluate(() => {
        const d = document.querySelector('#workspaceHistory');
        return d.scrollWidth - d.clientWidth;
      });
      expect(overflowPreview).toBeLessThanOrEqual(0);
      await captureC61(page, captureDir, width === 360 ? '09-mobile-360' : '10-mobile-390');

      // Switch to List and Compare tabs on mobile and confirm zero horizontal overflow
      await page.click('.ws-history-mobile-tab:has-text("Список")');
      await expect(page.locator('.ws-history-item')).toHaveCount(2);
      const overflowList = await page.evaluate(() => {
        const d = document.querySelector('#workspaceHistory');
        return d.scrollWidth - d.clientWidth;
      });
      expect(overflowList).toBeLessThanOrEqual(0);

      await page.click('.ws-history-mobile-tab:has-text("Сравнить")');
      await expect(page.locator('.ws-history-compare-mobile-switch')).toBeVisible();
      const overflowCompare = await page.evaluate(() => {
        const d = document.querySelector('#workspaceHistory');
        return d.scrollWidth - d.clientWidth;
      });
      expect(overflowCompare).toBeLessThanOrEqual(0);
      await page.click('.ws-history-close');
    } finally {
      await mob.close();
    }
  }
});

test('C6.1 stabilization • multi-profile project removal with rev-meta, 401 interruption, reconnect, resume, mobile 360/390 & sync', async ({ browser }) => {
  test.setTimeout(120_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const devA = await createDevice(browser, drive, {
    allowConsole: [/401 \(Unauthorized\)/, /503 \(Service Unavailable\)/],
  });
  const devB = await createDevice(browser, drive, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    allowConsole: [/401 \(Unauthorized\)/, /503 \(Service Unavailable\)/],
  });

  try {
    await devA.connect({ auto: true });
    await devB.connect({ auto: false });

    // 1. Create two projects with cards & multiple graphic revisions
    await importPayload(devA.page, posterPayload({
      projectId: 'proj-del',
      projectName: 'Мой проект для удаления',
      specs: [
        { docId: 'doc-p1-keep', title: 'Карточка с историей', bg: '#1b1d36', accent: '#ff6b4a', badge: '#ffd166', headline: 'ИСТОРИЯ' },
        { docId: 'doc-p1-drop', title: 'Удаляемая заранее', bg: '#222831', accent: '#00adb5', badge: '#eeeeee', headline: 'УДАЛИТЬ' },
      ],
    }), 'proj-del.json');
    await importPayload(devA.page, posterPayload({
      projectId: 'proj-fog',
      projectName: 'Туман',
      docId: 'doc-fog-1',
      title: 'Туманная афиша',
      bg: '#233142',
      accent: '#4f9da6',
      badge: '#ff5959',
      headline: 'ТУМАН',
    }), 'proj-fog.json');

    await require('./helpers').showProjects(devA.page);
    await devA.page.locator('#workspaceAllDocuments').click();
    await devA.page.click('.project-tabs [data-filter="all"]');

    for (const title of ['Карточка с историей', 'Удаляемая заранее', 'Туманная афиша']) {
      await card(devA.page, title).locator('.ws-more').click();
      devA.page.once('dialog', d => d.accept());
      await action(devA.page, 'Сохранить в облаке');
      await expect(card(devA.page, title)).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });
    }

    // Create second graphic revision on Карточка с историей and name+protect R1 (rev-meta)
    await card(devA.page, 'Карточка с историей').locator('.project-thumb').click();
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await addShapeOnDevice(devA.page);
    await devA.page.keyboard.press('Control+s');
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });
    await devA.page.click('.document-tab.active .document-tab-close');
    await expect(devA.page.locator('#libraryDialog')).toBeVisible();

    await card(devA.page, 'Карточка с историей').locator('.ws-more').click();
    await action(devA.page, 'История версий');
    await expect(devA.page.locator('.ws-history-item')).toHaveCount(2, { timeout: 15_000 });
    await devA.page.locator('.ws-history-item').last().click();
    await devA.page.click('.ws-history-actions button:has-text("Назвать версию")');
    await devA.page.fill('.ws-history-label-form input', 'Защищённая версия');
    await devA.page.click('.ws-history-label-form button[type="submit"]');
    await devA.page.click('.ws-history-actions button:has-text("Защитить версию")');
    await expect(devA.page.locator('.ws-history-badge.is-protected')).toHaveText('Важная');
    await devA.page.click('.ws-history-close');

    // 4. Sync second profile (mobile 390px) and verify both projects appear without spurious auth drop
    await devB.page.click('#workspaceRefresh');
    await require('./helpers').showProjects(devB.page);
    await expect(devB.page.locator('#projectChooser')).toContainText('Мой проект для удаления', { timeout: 15_000 });
    await expect(devB.page.locator('#projectChooser')).toContainText('Туман', { timeout: 15_000 });
    await devB.page.click('#workspaceAllDocuments');
    await expect(card(devB.page, 'Карточка с историей')).toHaveAttribute('data-storage', 'cloud', { timeout: 15_000 });

    // Transient 503 during refresh does NOT drop Google auth on devB
    let injected503 = false;
    drive.fault = () => {
      if (!injected503) {
        injected503 = true;
        return Response.json({ error: { message: 'Backend Error' } }, { status: 503 });
      }
      return null;
    };
    await devB.page.click('#workspaceRefresh');
    await expect(devB.page.locator('#workspaceRefresh')).toBeVisible({ timeout: 10_000 });
    drive.fault = null;

    // 5. Delete one document from first project before removing the project
    await card(devA.page, 'Удаляемая заранее').locator('.ws-more').click();
    devA.page.once('dialog', d => d.accept());
    await action(devA.page, 'Удалить везде');
    await expect(card(devA.page, 'Удаляемая заранее')).toHaveCount(0, { timeout: 15_000 });
    await expect(devA.page.locator('#workspaceTasks')).toContainText('✓', { timeout: 15_000 });
    await expect(devA.page.locator('#workspaceRefresh')).toBeEnabled({ timeout: 15_000 });

    // 6. Interrupt project removal mid-way (after project-stop + first PATCH) with HTTP 401
    await require('./helpers').showProjects(devA.page);
    await devA.page.locator('#projectChooser button:has-text("Мой проект для удаления")').click();
    await devA.page.click('#projectDeleteBtn');
    await expect(devA.page.locator('#workspaceDelete button:has-text("Удалить проект")')).toBeEnabled({ timeout: 15_000 });
    let patchCount = 0;
    drive.fault = c => {
      if (c.method === 'PATCH' && ++patchCount === 2) {
        return Response.json({ error: { message: 'Invalid Credentials' } }, { status: 401 });
      }
      return null;
    };
    await devA.page.click('#workspaceDelete button:has-text("Удалить проект")');

    // Unfinished removal banner + Reconnect button shown on devA
    const noticeA = devA.page.locator('.ws-notice');
    await expect(noticeA).toContainText('Удаление «Мой проект для удаления', { timeout: 15_000 });
    await expect(noticeA).toContainText('не завершено');
    await expect(noticeA.getByRole('button', { name: 'Восстановить подключение' })).toBeVisible();
    drive.fault = null;

    // Mobile layout check at 390px and 360px: no horizontal overflow on home screen
    const overflow390 = await devB.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow390).toBeLessThanOrEqual(0);
    await devB.page.setViewportSize({ width: 360, height: 740 });
    const overflow360 = await devB.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow360).toBeLessThanOrEqual(0);

    // 7–8. Reconnect auth on devA and click Продолжить удаление
    await noticeA.getByRole('button', { name: 'Восстановить подключение' }).click();
    await expect(noticeA.getByRole('button', { name: 'Продолжить удаление' })).toBeVisible({ timeout: 15_000 });
    await noticeA.getByRole('button', { name: 'Продолжить удаление' }).click();
    await expect(devA.page.locator('#projectChooser')).not.toContainText('Мой проект для удаления', { timeout: 20_000 });
    await expect(noticeA).toBeHidden({ timeout: 15_000 });

    // 9–12. Refresh profile B -> deleted project disappears, stays gone after reload, Туман stays intact, auth stays connected
    await devB.page.click('#workspaceRefresh');
    await require('./helpers').showProjects(devB.page);
    await expect(devB.page.locator('#projectChooser')).not.toContainText('Мой проект для удаления', { timeout: 15_000 });
    await expect(devB.page.locator('#projectChooser')).toContainText('Туман');
    await devB.page.click('#workspaceAllDocuments');
    await expect(card(devB.page, 'Туманная афиша')).toHaveAttribute('data-storage', 'cloud');

    // Reload devB and reconnect -> deleted project does NOT reappear
    await devB.page.reload();
    await openHome(devB.page);
    await devB.connect({ auto: false });
    await require('./helpers').showProjects(devB.page);
    await expect(devB.page.locator('#projectChooser')).not.toContainText('Мой проект для удаления', { timeout: 15_000 });
    await expect(devB.page.locator('#projectChooser')).toContainText('Туман');
    await devB.page.click('#workspaceAllDocuments');
    await expect(card(devB.page, 'Туманная афиша')).toHaveAttribute('data-storage', 'cloud');
    await expect(devB.page.locator('#workspaceRefresh')).toBeVisible();
  } finally {
    await devA.close();
    await devB.close();
  }
});

test('C6.2.5 • cancel then discard unpublished edits without a pre-save revision', async ({ browser }) => {
  test.setTimeout(120_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const devA = await createDevice(browser, drive);

  try {
    await devA.connect({ auto: true });

    const payload = posterPayload({
      docId: 'doc-ed',
      title: 'Макет из редактора',
      bg: '#1c2541',
      accent: '#5bc0be',
      badge: '#f4a261',
      headline: 'РЕДАКТОР C6.1',
    });
    await importPayload(devA.page, payload, 'editor-c61.json');
    await devA.page.click('.project-tabs [data-filter="all"]');
    await card(devA.page, 'Макет из редактора').locator('.ws-more').click();
    devA.page.once('dialog', d => d.accept());
    await action(devA.page, 'Сохранить в облаке');
    await expect(card(devA.page, 'Макет из редактора')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    // Open in editor, create R2, then create unsaved edit
    await card(devA.page, 'Макет из редактора').locator('.project-thumb').click();
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await addShapeOnDevice(devA.page);
    await devA.page.keyboard.press('Control+s');
    await expect(status(devA.page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });

    // Unsaved edit
    await addShapeOnDevice(devA.page);
    await expect(status(devA.page)).not.toHaveText('Сохранено в облаке');

    // Open History directly from editor status menu
    await status(devA.page).click();
    await expect(devA.page.locator('#cloudActions')).toBeVisible();
    await devA.page.click('#cloudActions button:has-text("История версий")');
    await expect(devA.page.locator('#workspaceHistory')).toBeVisible();
    await expect(devA.page.locator('.ws-history-item')).toHaveCount(2, { timeout: 15_000 });


    const page = devA.page;
    await page.locator('.ws-history-item').last().click();
    const restore = page.locator('.ws-history-actions button:has-text("Восстановить версию")');
    await restore.click();
    const confirm = page.locator('#workspaceHistoryConfirm');
    await confirm.getByText('Отмена',{exact:true}).click();
    await expect(page.locator('.ws-history-item')).toHaveCount(2);
    await restore.click();
    await confirm.getByText('Восстановить без сохранения',{exact:true}).click();
    await expect(status(page)).toHaveText('Сохранено в облаке', {timeout:25000});
    await status(page).click();
    await page.click('#cloudActions button:has-text("История версий")');
    await expect(page.locator('.ws-history-item')).toHaveCount(3);
    await page.locator('.ws-history-item').last().click();
    await page.click('.ws-history-actions button:has-text("Создать копию")');
    await confirm.locator('input').fill('Локальная история');
    await confirm.getByText('Только на устройстве',{exact:true}).click();
    await home(page);
    await expect(card(page,'Локальная история')).toHaveAttribute('data-storage','local');
  } finally { await devA.close(); }
});

test('C6.1 • desktop restore under delayed Drive upload commits R4, updates lineage/content, and survives reopen', async ({ browser }) => {
  test.setTimeout(120_000);
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const dev = await createDevice(browser, drive);

  try {
    await dev.connect({ auto: false });
    const page = dev.page;
    const payload = posterPayload({
      docId: 'doc-restore-delay',
      title: 'Афиша · Задержка',
      bg: '#1c1836',
      accent: '#ff6b4a',
      badge: '#ffd166',
      headline: 'АФИША R1',
      subline: 'Проверка задержки PUT',
    });
    await importPayload(page, payload, 'c61-restore-delay.json');
    await page.click('.project-tabs [data-filter="all"]');
    await card(page, 'Афиша · Задержка').locator('.ws-more').click();
    page.once('dialog', d => d.accept());
    await action(page, 'Сохранить в облаке');
    await expect(card(page, 'Афиша · Задержка')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    await card(page, 'Афиша · Задержка').locator('.project-thumb').click();
    await expect(status(page)).toHaveText('Сохранено в облаке', { timeout: 15_000 });
    await addShapeOnDevice(page, 'basic1');
    await page.keyboard.press('Control+s');
    await expect(status(page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });
    await addShapeOnDevice(page, 'basic2');
    await page.keyboard.press('Control+s');
    await expect(status(page)).toHaveText('Сохранено в облаке', { timeout: 20_000 });
    await home(page);

    await card(page, 'Афиша · Задержка').locator('.ws-more').click();
    await action(page, 'Переименовать');
    await page.fill('.project-title-edit', 'Афиша · Финал');
    await page.press('.project-title-edit', 'Enter');
    await expect(card(page, 'Афиша · Финал')).toHaveAttribute('data-storage', 'both', { timeout: 15_000 });

    const revsBefore = [...drive.files.values()].filter(
      f => !f.trashed && f.appProperties?.kind === 'doc-rev' && f.appProperties?.title?.includes('Афиша'),
    );
    expect(revsBefore).toHaveLength(3);
    const targetDocId = revsBefore[0].appProperties.docId;
    const revIdsBefore = new Set(revsBefore.map(f => f.appProperties.revId));
    const r1Rev = revsBefore.find(f => !f.appProperties.parentRev);
    const parentSetBefore = new Set(revsBefore.map(f => f.appProperties.parentRev).filter(Boolean));
    const r3Rev = revsBefore.find(f => !parentSetBefore.has(f.appProperties.revId));
    expect(r1Rev).toBeTruthy();
    expect(r3Rev).toBeTruthy();

    await card(page, 'Афиша · Финал').locator('.ws-more').click();
    await action(page, 'История версий');
    await expect(page.locator('.ws-history-item')).toHaveCount(3, { timeout: 15_000 });
    await page.locator('.ws-history-item').last().click();
    await page.click('.ws-history-actions button:has-text("Восстановить версию")');
    await expect(page.locator('#workspaceHistoryConfirm')).toBeVisible();

    let releaseRestorePut, markRestoreReached;
    const restorePutReached = new Promise(resolve => { markRestoreReached = resolve; });
    const restorePutGate = new Promise(resolve => { releaseRestorePut = resolve; });
    const origRequest = drive.request.bind(drive);
    let gated = false;
    drive.request = async (address, opts) => {
      if (opts?.method === 'PUT' && String(address).includes('/upload/drive/v3/files') && !gated &&
          docRevisions(drive, targetDocId).length === 3) {
        gated = true;
        markRestoreReached();
        await restorePutGate;
      }
      return origRequest(address, opts);
    };

    try {
      await page.click('#workspaceHistoryConfirm button:has-text("Восстановить версию")');
      await expect(page.locator('#workspaceHistory')).toBeHidden({ timeout: 20_000 });
      await restorePutReached;
      // Dialog closes while restore upload is still in flight; card remains busy and Drive still has 3 revisions.
      await expect(card(page, 'Афиша · Финал').locator('.project-thumb .ws-busy')).toContainText('Восстанавливаем версию…');
      expect(docRevisions(drive, targetDocId)).toHaveLength(3);

      releaseRestorePut();
      let r4Rev = null;
      await expect.poll(() => {
        const revs = docRevisions(drive, targetDocId);
        const created = revs.filter(f => !revIdsBefore.has(f.appProperties.revId));
        r4Rev = created.length === 1 ? created[0] : null;
        return {
          total: revs.length,
          created: created.length,
          parentRev: r4Rev?.appProperties?.parentRev || null,
          restoredFrom: r4Rev?.appProperties?.restoredFrom || null,
        };
      }, { timeout: 20_000 }).toEqual({
        total: 4,
        created: 1,
        parentRev: r3Rev.appProperties.revId,
        restoredFrom: r1Rev.appProperties.revId,
      });
      const r4RevId = r4Rev.appProperties.revId;
      await expect(card(page, 'Афиша · Финал').locator('.ws-busy')).toHaveCount(0, { timeout: 20_000 });

      const localDocAfter = (await records(page, 'docs')).find(d => d.id === targetDocId);
      expect(localDocAfter?.title).toBe('Афиша · Финал');
      expect(localDocAfter?.elements).toHaveLength(5);
      const cloudRecordsAfter = await records(page, 'cloud_docs');
      const stateAfter = cloudRecordsAfter.find(r => Array.isArray(r.docId) && r.docId[0] === 'state' && r.revisionId === targetDocId);
      expect(stateAfter?.value?.base?.revisionId).toBe(r4RevId);
      expect(cloudRecordsAfter.filter(r => Array.isArray(r.docId) && r.docId[0] === 'restore' && r.docId[1] === targetDocId)).toHaveLength(0);

      const expectedRevIds = [...revIdsBefore, r4RevId].sort();
      for (let reopen = 0; reopen < 2; reopen++) {
        await card(page, 'Афиша · Финал').locator('.ws-more').click();
        await action(page, 'История версий');
        await expect(page.locator('#workspaceHistory')).toBeVisible();
        await expect(page.locator('.ws-history-item')).toHaveCount(4, { timeout: 15_000 });
        const actualRevIds = (await page.locator('.ws-history-item').evaluateAll(els => els.map(el => el.dataset.revisionId))).sort();
        expect(actualRevIds).toEqual(expectedRevIds);
        await expect(page.locator('.ws-history-item').first()).toHaveAttribute('data-revision-id', r4RevId);
        await expect(page.locator('.ws-history-item').first()).toContainText('Текущая');
        await expect(page.locator('.ws-history-badge.is-restore')).toHaveText('Восстановление');
        await expect(page.locator('.ws-history-item').last()).toHaveAttribute('data-revision-id', r1Rev.appProperties.revId);
        await page.click('.ws-history-close');
        await expect(page.locator('#workspaceHistory')).toBeHidden();
      }
    } finally {
      releaseRestorePut();
      drive.request = origRequest;
    }
  } finally {
    await dev.close();
  }
});
