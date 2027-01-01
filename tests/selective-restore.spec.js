const { readFile } = require('node:fs/promises');
const { PNG } = require('pngjs');
const { test, expect, openHome, records, createDocument, addShape, exportPNG } = require('./helpers');

const pngRed = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mP8z8BQjwAEhgYGAJ+QBP8R10E0AAAAAElFTkSuQmCC';
const pngBlue = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mNk+M9QjwAEhgYGAAKAAv8J4mPAAAAAAElFTkSuQmCC';
const pngUnused = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mNgYGBgYAAAAAMAAQIBgB4LAAAAAElFTkSuQmCC';

async function loadArchiveApi() {
  return import('../src/backup/archive.mjs');
}

async function buildSyntheticZip() {
  const { createBackup } = await loadArchiveApi();
  const { BUILTIN_SHAPE_SECTIONS } = await import('../src/core/builtin-shapes.mjs');
  const { listMarkerLibraryKey } = await import('../src/storage/list-marker-library.mjs');
  const dejavu = await readFile(require.resolve('./fixtures/fonts/DejaVuSans.ttf'));
  const tplFontData = 'data:font/ttf;base64,' + dejavu.toString('base64');
  // Valid TTF clone with patched data payload for card-only font detection
  const cardFontData = 'data:font/ttf;base64,' + Buffer.concat([dejavu, Buffer.from('\0CARD')]).toString('base64');

  const projA = {
    id: 'c1-proj-a',
    name: 'Коллекция Осень',
    cover: '',
    resourceFolders: [
      { id: 'c1-f1', parentId: null, name: 'Фото' },
      { id: 'c1-f2', parentId: 'c1-f1', name: 'Одежда' },
      { id: 'c1-f3', parentId: 'c1-f2', name: 'Куртки' },
      { id: 'c1-f-unused', parentId: null, name: 'Архив лишний' },
    ],
    resources: [
      { id: 'c1-r-tpl', name: 'hero.png', folderId: 'c1-f3', src: pngRed },
      { id: 'c1-r-slide2', name: 'badge.png', folderId: 'c1-f2', src: pngBlue },
      { id: 'c1-r-unused', name: 'hero.png', folderId: 'c1-f-unused', src: pngUnused },
    ],
  };
  const projB = {
    id: 'c1-proj-b',
    name: 'Коллекция Зима',
    cover: '',
    resourceFolders: [],
    resources: [],
  };
  const projEmpty = {
    id: 'c1-proj-empty',
    name: 'Заготовка без макетов',
    cover: '',
    resourceFolders: [{ id: 'c1-fe1', parentId: null, name: 'Папка пустого' }],
    resources: [{ id: 'c1-re1', folderId: 'c1-fe1', name: 'ref.png', src: pngBlue }],
  };

  const tplSingle = {
    id: 'c1-tpl-1',
    projectId: 'c1-proj-a',
    type: 'template',
    title: 'Обложка осенняя',
    width: 320,
    height: 240,
    background: '#f5f2eb',
    elements: [
      {
        id: 'c1-el-rect', type: 'rect', x: 20, y: 20, w: 120, h: 80,
        fillType: 'solid', fill: '#ab92fb', opacity: 100, visible: true, locked: false,
      },
      {
        id: 'c1-el-img', type: 'image', x: 160, y: 20, w: 100, h: 100,
        imageSrc: pngRed, fillType: 'image', imageFit: 'fill', opacity: 100, visible: true, locked: false,
      },
      {
        id: 'c1-el-txt', type: 'text', x: 20, y: 120, w: 260, h: 60,
        text: 'Осенний заголовок', fontFamily: 'C1TemplateFont', fontWeight: '400', fontStyle: 'normal',
        fontSize: 24, textColor: '#17171a', fillType: 'solid', opacity: 100, visible: true, locked: false,
      },
    ],
  };

  const slide1 = {
    id: 'c1-s1', width: 320, height: 240, background: '#ffffff',
    groups: [],
    elements: [
      {
        id: 'c1-s1-t', type: 'text', x: 20, y: 20, w: 200, h: 50,
        text: 'Слайд 1', fontFamily: 'C1TemplateFont', fontWeight: '400', fontStyle: 'normal',
        fontSize: 22, textColor: '#111111', fillType: 'solid', opacity: 100, visible: true, locked: false,
      },
    ],
  };
  const slide2 = {
    id: 'c1-s2', width: 320, height: 240, background: '#eef1f7',
    groups: [],
    elements: [
      {
        id: 'c1-s2-i', type: 'image', x: 40, y: 40, w: 80, h: 80,
        imageSrc: pngBlue, fillType: 'image', imageFit: 'fill', opacity: 100, visible: true, locked: false,
      },
    ],
  };
  const tplSeries = {
    id: 'c1-tpl-series',
    projectId: 'c1-proj-a',
    type: 'template',
    title: 'Серия для маркетплейса',
    width: 320,
    height: 240,
    background: '#ffffff',
    activeSlideIndex: 0,
    elements: structuredClone(slide1.elements),
    groups: [],
    slides: [slide1, slide2],
  };

  const cardSingle = {
    id: 'c1-card-1',
    projectId: 'c1-proj-a',
    type: 'card',
    title: 'Карточка артикул 001',
    width: 320,
    height: 240,
    background: '#ffffff',
    elements: [
      {
        id: 'c1-card-txt', type: 'text', x: 20, y: 20, w: 200, h: 40,
        text: 'Только карточка', fontFamily: 'C1CardOnlyFont', fontWeight: '400', fontStyle: 'normal',
        fontSize: 20, textColor: '#111111', fillType: 'solid', opacity: 100, visible: true, locked: false,
      },
    ],
  };
  const cardB = {
    id: 'c1-card-b',
    projectId: 'c1-proj-b',
    type: 'card',
    title: 'Карточка Зима',
    width: 320,
    height: 240,
    background: '#ffffff',
    elements: [],
  };

  const shapes = structuredClone(BUILTIN_SHAPE_SECTIONS);
  shapes.push({
    name: 'Мои метки C1',
    shapes: [{ id: 'c1-badge-shape', name: 'Штамп C1', d: 'M 10 10 H 90 V 90 H 10 Z' }],
  });

  return createBackup(
    {
      projects: [projA, projB, projEmpty],
      docs: [tplSingle, tplSeries, cardSingle, cardB],
      fonts: [
        { id: 'c1-f-tpl', name: 'C1TemplateFont', family: 'C1TemplateFont', weight: 400, style: 'normal', data: tplFontData },
        { id: 'c1-f-card', name: 'C1CardOnlyFont', family: 'C1CardOnlyFont', weight: 400, style: 'normal', data: cardFontData },
      ],
      settings: [
        { key: listMarkerLibraryKey, markers: ['•', '❖', '⚑'] },
        { key: 'shapes-v1', sections: shapes },
      ],
    },
    {
      preferences: {
        'kartochnaya-layer-width': '480',
        'kartochnaya-ink-v1': '{"size":77}',
      },
    },
  );
}

async function openBackupRestoreWithZip(page, bytes) {
  if (await page.locator('#app').isVisible()) await page.locator('#documentTabsHome').click();
  await expect(page.locator('#homeScreen')).toBeVisible();
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  await page.locator('#zipRestore').click();
  await page.locator('#zipInput').setInputFiles({
    name: 'c1-synthetic.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(bytes),
  });
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  await expect(page.locator('[name=zipRestoreMode][value=copies]')).toBeChecked();
}

test('selective restore: 1 project templates-only, needed resources/fonts, safe library merge, card creation from restored series', async ({ page }) => {
  await openHome(page);
  await page.locator('#homeEditorBtn').click();
  await page.locator('#documentTabsHome').click();
  await createDocument(page, 'Локальный документ');
  await addShape(page);
  await page.locator('#documentTabsHome').click();

  const localProjectsBefore = await records(page, 'projects');
  const localDocsBefore = await records(page, 'docs');
  await page.evaluate(() => {
    localStorage.setItem('kartochnaya-layer-width', '260');
  });

  const backup = await buildSyntheticZip();
  await openBackupRestoreWithZip(page, backup.bytes);

  // Count digest calls to verify option toggling does NOT re-read or re-hash ZIP
  await page.evaluate(() => {
    window.c1Digests = 0;
    const orig = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = (...args) => { window.c1Digests++; return orig(...args); };
  });

  await page.locator('[name=zipRestoreMode][value=selective]').check();
  await expect(page.locator('#zipSelectivePanel')).toBeVisible();
  await expect(page.locator('#zipConfirm')).toHaveText('Восстановить выбранное');

  // Uncheck projects + global libraries + switch fonts to 'needed' -> truly empty selection disables confirm
  await page.locator('#zipSelectiveNone').click();
  await page.locator('[name="zipSelectiveFonts"][value="needed"]').check();
  await page.locator('[data-selective-option="includeMarkers"]').uncheck();
  await page.locator('[data-selective-option="includeShapeCatalog"]').uncheck();
  await expect(page.locator('#zipConfirm')).toBeDisabled();
  await expect(page.locator('#zipSelectiveEmpty')).toBeVisible();

  // Select only projA, templates only (default), needed resources, needed fonts, markers & shapes
  await page.locator('[data-selective-project="c1-proj-a"]').check();
  await page.locator('[name="zipSelectiveResources"][value="needed"]').check();
  await page.locator('[data-selective-option="includeMarkers"]').check();
  await page.locator('[data-selective-option="includeShapeCatalog"]').check();

  await expect(page.locator('#zipConfirm')).toBeEnabled();
  await expect(page.locator('#zipSelectiveStats')).toContainText('Выбрано проектов: 1');
  await expect(page.locator('#zipSelectiveStats')).toContainText('Шаблонов: 2 (серий: 1)');
  await expect(page.locator('#zipSelectiveStats')).toContainText('Создаваемых карточек: 0');
  await expect(page.locator('#zipSelectiveStats')).toContainText('Исключено карточек: 2');
  await expect(page.locator('#zipSelectiveStats')).toContainText('Переносимых ресурсов: 2 (папок: 3)');
  await expect(page.locator('#zipSelectiveStats')).toContainText('Переносимых шрифтов: 1');
  expect(await page.evaluate(() => window.c1Digests)).toBe(0);

  await page.locator('#zipConfirm').click();
  await expect(page.locator('#zipStatus')).toContainText('Транзакция завершена: проектов 1, документов 2, шрифтов 1, маркеров +2, фигур +1');
  await page.locator('#zipCancel').click();

  // Existing localStorage preferences untouched
  expect(await page.evaluate(() => localStorage.getItem('kartochnaya-layer-width'))).toBe('260');

  const projectsAfter = await records(page, 'projects');
  const docsAfter = await records(page, 'docs');
  const fontsAfter = await records(page, 'fonts');
  const settingsAfter = await records(page, 'settings');

  // Local project and doc preserved unchanged
  expect(projectsAfter).toEqual(expect.arrayContaining(localProjectsBefore));
  expect(docsAfter).toEqual(expect.arrayContaining(localDocsBefore));

  // Only 1 imported project added, with 3-level nested folders and 2 needed resources
  const importedProjects = projectsAfter.filter(p => !localProjectsBefore.some(b => b.id === p.id));
  expect(importedProjects).toHaveLength(1);
  const importedProj = importedProjects[0];
  expect(importedProj.name).toBe('Коллекция Осень (импорт)');
  expect(importedProj.resourceFolders.map(f => f.name)).toEqual(['Фото', 'Одежда', 'Куртки']);
  expect(importedProj.resources.map(r => r.name)).toEqual(['hero.png', 'badge.png']);
  expect(importedProj.resources[0].folderId).toBe(importedProj.resourceFolders[2].id);

  // Only 2 templates restored, 0 cards restored
  const importedDocs = docsAfter.filter(d => d.projectId === importedProj.id);
  expect(importedDocs).toHaveLength(2);
  expect(importedDocs.every(d => d.type === 'template')).toBe(true);

  // Only template font imported, card-only font excluded
  expect(fontsAfter.map(f => f.family)).toEqual(['C1TemplateFont']);

  // Personal markers merged without builtins, custom shape merged
  const markers = settingsAfter.find(s => s.key === 'list-markers-v1')?.markers;
  expect(markers).toEqual(['❖', '⚑']);
  const shapes = settingsAfter.find(s => s.key === 'shapes-v1')?.sections;
  expect(shapes.some(g => g.name === 'Мои метки C1')).toBe(true);

  // Open restored template series and create a new card series from it
  await page.locator('[data-home-nav=workspace]').click();
  const seriesCard = page.locator('[data-docid]').filter({ hasText: 'Серия для маркетплейса' });
  await expect(seriesCard).toBeVisible();
  await seriesCard.locator('.home-more').click(); await page.locator('#homeActions').getByRole('button',{name:'Создать карточку'}).click();
  await expect.poll(async () => {
    const docs = await records(page, 'docs');
    return docs.filter(d => d.projectId === importedProj.id && d.type === 'card').length;
  }).toBe(1);
  const createdCard = (await records(page, 'docs')).find(d => d.projectId === importedProj.id && d.type === 'card');
  expect(createdCard.slides).toHaveLength(2);
});

test('visual fidelity of representative template before and after selective restore', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Эталон визуальный', 320, 240);
  await addShape(page);
  const beforePng = await exportPNG(page, 320, 240);

  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  const pending = page.waitForEvent('download');
  await page.locator('#zipConfirm').click();
  const bytes = await readFile(await (await pending).path());
  await page.locator('#zipCancel').click();

  await openBackupRestoreWithZip(page, bytes);
  await page.locator('[name=zipRestoreMode][value=selective]').check();
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  await page.locator('#zipConfirm').click();
  await expect(page.locator('#zipStatus')).toContainText('Транзакция завершена');
  await page.locator('#zipCancel').click();

  await page.locator('[data-home-nav=workspace]').click();
  const importedProj = (await records(page, 'projects')).find(p => p.name.includes('(импорт)'));
  const importedTpl = (await records(page, 'docs')).find(d => d.projectId === importedProj.id && d.title === 'Эталон визуальный');
  await page.locator(`[data-docid="${importedTpl.id}"] [data-projectact="open"]`).click();
  await expect(page.locator('#app')).toBeVisible();
  const afterPng = await exportPNG(page, 320, 240);

  const img1 = PNG.sync.read(beforePng.bytes);
  const img2 = PNG.sync.read(afterPng.bytes);
  expect(img2.width).toBe(img1.width);
  expect(img2.height).toBe(img1.height);
  expect(Buffer.compare(img1.data, img2.data)).toBe(0);
});

test('selective restore preserves active unsaved editor document and rolls back atomically on transaction abort', async ({ page }) => {
  await page.addInitScript(() => {
    window.c1AbortTx = false;
    const origAdd = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const req = origAdd.apply(this, args);
      if (window.c1AbortTx && this.name === 'docs' && this.transaction.mode === 'readwrite') {
        req.addEventListener('success', () => this.transaction.abort());
      }
      return req;
    };
  });

  await openHome(page);
  await createDocument(page, 'Активный редактор', 320, 240);
  await addShape(page);

  const backup = await buildSyntheticZip();
  await openBackupRestoreWithZip(page, backup.bytes);
  const before = {};
  for (const s of ['projects', 'docs', 'fonts', 'settings']) before[s] = await records(page, s);

  // Trigger abort mid-transaction
  await page.evaluate(() => { window.c1AbortTx = true; });
  await page.locator('[name=zipRestoreMode][value=selective]').check();
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  await page.locator('#zipConfirm').click();
  await expect(page.locator('#zipStatus')).toContainText('Не удалось завершить');
  for (const s of ['projects', 'docs', 'fonts', 'settings']) expect(await records(page, s)).toEqual(before[s]);

  // Now allow commit and verify active editor tab stays intact
  await page.evaluate(() => { window.c1AbortTx = false; });
  await page.locator('#zipInput').setInputFiles({
    name: 'c1-synthetic.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(backup.bytes),
  });
  await page.locator('[name=zipRestoreMode][value=selective]').check();
  await page.locator('#zipConfirm').click();
  await expect(page.locator('#zipStatus')).toContainText('Транзакция завершена');
  await page.locator('#zipCancel').click();

  await page.locator('#homeEditorBtn').click();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#documentTabsScroll .document-tab.active .document-tab-label')).toContainText('Активный редактор');
});

test.describe('standalone selective restore', () => {
  test.use({ serviceWorkers: 'block' });
  test('tab switching preserves selective state and standalone build supports selective restore', async ({ page }) => {
    await openHome(page, '/standalone/kartochnaya.html');
    const backup = await buildSyntheticZip();
    await openBackupRestoreWithZip(page, backup.bytes);

    await page.locator('[name=zipRestoreMode][value=selective]').check();
    await page.locator('[data-selective-project="c1-proj-b"]').uncheck();
    await page.locator('[data-selective-option="includeCards"]').check();

    await page.locator('#zipCreate').click();
    await expect(page.locator('[name=zipScope]')).toHaveCount(2);
    await page.locator('#zipRestore').click();

    await expect(page.locator('[name=zipRestoreMode][value=selective]')).toBeChecked();
    await expect(page.locator('[data-selective-project="c1-proj-b"]')).not.toBeChecked();
    await expect(page.locator('[data-selective-option="includeCards"]')).toBeChecked();
    await expect(page.locator('#zipConfirm')).toHaveText('Восстановить выбранное');
    await page.locator('#zipConfirm').click();
    await expect(page.locator('#zipStatus')).toContainText('Транзакция завершена: проектов 2');
  });
});

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
  { width: 360, height: 640 },
  { width: 390, height: 844 },
]) {
  test(`responsive layout, keyboard access and zero overflow at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openHome(page);
    const backup = await buildSyntheticZip();
    await openBackupRestoreWithZip(page, backup.bytes);

    await page.locator('[name=zipRestoreMode][value=selective]').focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#zipSelectivePanel')).toBeVisible();
    await expect(page.locator('#zipConfirm')).toBeEnabled();

    const geometry = await page.locator('#zipBackupDialog').evaluate(dialog => {
      const box = dialog.getBoundingClientRect();
      const confirmBox = dialog.querySelector('#zipConfirm').getBoundingClientRect();
      const panel = dialog.querySelector('#zipSelectivePanel');
      return {
        dialogOverflow: dialog.scrollWidth > dialog.clientWidth,
        panelOverflow: panel.scrollWidth > panel.clientWidth,
        docOverflow: document.documentElement.scrollWidth > innerWidth,
        insideViewport: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
        confirmAccessible: confirmBox.bottom <= innerHeight && confirmBox.right <= innerWidth && confirmBox.height >= 40,
      };
    });

    expect(geometry.dialogOverflow).toBe(false);
    expect(geometry.panelOverflow).toBe(false);
    expect(geometry.docOverflow).toBe(false);
    expect(geometry.insideViewport).toBe(true);
    expect(geometry.confirmAccessible).toBe(true);
  });
}
