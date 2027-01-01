const { readFile } = require('node:fs/promises');
const { devices } = require('@playwright/test');
const { test, expect, openHome, createDocument, records, downloadBytes, addShape, openDesktopExport } = require('./helpers');
const { PNG } = require('pngjs');

const section = (page, name) => page.locator(`[data-home-nav="${name}"]`);
const exportProject = page => page.getByLabel('Проект', { exact: true });
const exportDocument = page => page.getByLabel('Документ', { exact: true });
const canvasFormats = [['exportBtn', 'PNG'], ['figmaExportBtn', '.kartofx']];
const sourceFormats = [['documentNativeExportBtn', '.kartodoc'], ['documentJsonExportBtn', 'JSON'], ['documentZipExportBtn', 'ZIP']];
const allFormats = [...canvasFormats, ...sourceFormats];

async function chooseFile(page, button, name, buffer, mimeType) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator(button).click()]);
  await chooser.setFiles({ name, buffer, mimeType });
}

async function makeSeries(page) {
  await createDocument(page, 'Серия W6', 320, 240);
  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesNewWidth').fill('410');
  await page.locator('#seriesNewHeight').fill('510');
  await page.locator('#seriesCreateBlank').click();
  await expect(page.locator('#sizeLabel')).toHaveText('410 × 510 px');
}

function checkLayout(page) {
  return page.evaluate(() => {
    const row = document.querySelector('#documentTabs').getBoundingClientRect();
    const workspace = document.querySelector('#app > .app-body').getBoundingClientRect();
    return workspace.top - row.bottom;
  });
}

test('editor exports the active canvas, complete JSON document and scoped ZIP using the existing formats', async ({ page }) => {
  await openHome(page);
  await makeSeries(page);
  expect(await checkLayout(page)).toBeCloseTo(0);
  await expect(page.locator('#app .topbar')).toHaveCount(0);
  await expect(page.locator('#inspector #documentExport')).toBeHidden();
  await expect(page.locator('#mobileExportGroups')).toBeHidden();
  for (const [id] of allFormats) {
    await expect(page.locator('#' + id)).toHaveCount(1);
    await expect(page.locator('#desktopExportMenu #' + id)).toHaveCount(1);
    await expect(page.locator('#' + id)).toBeHidden();
  }
  await expect(page.locator('#exportBtn')).toBeHidden();
  await expect(page.locator('#saveStatus')).toBeVisible();
  await expect(page.locator('#inspector [data-ins-section="Вид"]')).toHaveCount(0);
  await expect(page.locator('#toggleRulersBtn')).toBeVisible();
  const rulers = page.locator('#rulerTop');
  const wereVisible = await rulers.isVisible();
  await page.locator('#canvas').focus();
  await page.keyboard.press('Control+h');
  expect(await rulers.isVisible()).toBe(!wereVisible);
  await page.locator('#toggleRulersBtn').click();
  expect(await rulers.isVisible()).toBe(wereVisible);
  const fit = await page.locator('#zoomLabel').textContent();
  await page.locator('#zoomLabel').click();
  await page.locator('#zoomInput').fill('50');
  await page.locator('#zoomInput').press('Enter');
  await expect(page.locator('#zoomLabel')).toHaveText('50%');
  await page.getByRole('button', { name: 'Вписать холст', exact: true }).click();
  await expect(page.locator('#zoomLabel')).toHaveText(fit);

  await openDesktopExport(page);
  await expect(page.getByRole('dialog',{name:'Экспорт'})).toHaveAccessibleDescription('Холст 2 / 2 · 410 × 510 px');
  await page.locator('#exportBtn').click();
  await expect(page.locator('[data-series-export]:checked')).toHaveCount(2);
  await page.locator('#seriesCheckActive').click();
  await expect(page.locator('[data-series-export]:checked')).toHaveAttribute('data-series-export', '1');
  const png = PNG.sync.read((await downloadBytes(page, '#seriesExportConfirm')).bytes);
  expect([png.width, png.height]).toEqual([410, 510]);

  await openDesktopExport(page);
  await page.locator('#figmaExportBtn').click();
  await expect(page.locator('#figmaExchangeItems li')).toHaveCount(1);
  await expect(page.locator('#figmaExchangeItems')).toContainText('410 × 510');
  const { decodeExchange } = await import('../src/exchange/index.mjs');
  const exchange = (await downloadBytes(page, '#figmaExchangeConfirm')).bytes;
  expect(decodeExchange(exchange).value.documents[0].slides.map(s => [s.width,s.height])).toEqual([[410,510]]);

  const json = JSON.parse((await downloadBytes(page, '#documentJsonExportBtn')).bytes);
  expect(json.format).toBe('kartochnaya-v1');
  expect(json.document.activeSlideIndex).toBe(1);
  expect(json.document.slides.map(slide => slide.width)).toEqual([320, 410]);

  const { bytes: nativeBytes, name } = await downloadBytes(page, '#documentNativeExportBtn');
  expect(name).toMatch(/\.kartodoc$/);
  const { unpackDocumentPackage } = await import('../src/cloud/package.mjs');
  const native = await unpackDocumentPackage(nativeBytes);
  expect(native.doc.slides.map(slide => slide.width)).toEqual([320, 410]);

  await openDesktopExport(page);
  await page.locator('#documentZipExportBtn').click();
  await expect(page.locator('[name=zipScope][value=selected]')).toBeChecked();
  await expect(page.locator('[data-zip-project]:checked')).toHaveAttribute('data-zip-project', json.document.projectId);
  const { readBackup } = await import('../src/backup/archive.mjs');
  const archive = await readBackup((await downloadBytes(page, '#zipConfirm')).bytes);
  expect(archive.manifest.scope).toBe('selected-projects');
  expect(archive.data.projects.map(project => project.id)).toEqual([json.document.projectId]);
  expect(archive.data.docs.find(doc => doc.id === json.document.id).slides).toHaveLength(2);
});

test('home uses the chosen project and document for file exchange without switching tabs', async ({ page }) => {
  const { decodeExchange } = await import('../src/exchange/index.mjs');
  await openHome(page);
  await makeSeries(page);
  await page.locator('#documentTabsHome').click();
  await require('./helpers').createProject(page);
  await expect(page.locator('#activeProjectName')).toHaveText('Проект 1');
  await createDocument(page, 'Второй проект');
  await page.locator('#documentTabsHome').click();
  await expect(page.locator('.home-nav-item span:not(.ds-symbol)')).toHaveText(['Проекты', 'Шрифты', 'Экспорт', 'Бэкапы', 'Настройки']);
  await require('./helpers').showProjects(page);
  await expect(page.locator('#createProjectBtn')).toHaveAccessibleName(/Проект/);
  await section(page, 'export').click();
  await expect(section(page, 'export')).toHaveAttribute('aria-current', 'page');
  const projects = await records(page, 'projects');
  const first = projects.find(project => project.name === 'Мой проект');
  const second = projects.find(project => project.name === 'Проект 1');
  await exportProject(page).selectOption(first.id);
  await expect(page.locator('#homeFigmaExportBtn')).toBeDisabled();
  await exportDocument(page).selectOption({ label: 'Серия W6 · Шаблон' });
  await page.locator('#homeFigmaExportBtn').click();
  await expect(page.locator('#figmaExchangeItems li')).toHaveCount(1);
  await expect(page.locator('#figmaExchangeItems')).toContainText('410 × 510');
  await page.locator('#figmaExchangeScopeSelect').selectOption('series');
  await expect(page.locator('#figmaExchangeItems li')).toHaveCount(2);
  const figma = (await downloadBytes(page, '#figmaExchangeConfirm')).bytes;
  expect(decodeExchange(figma).value.documents[0].slides.map(slide => slide.width)).toEqual([320, 410]);
  const json = (await downloadBytes(page, '#homeJsonExportBtn')).bytes;
  expect(JSON.parse(json).document.title).toBe('Серия W6');
  const projectJson = JSON.parse((await downloadBytes(page, '#homeProjectJsonExportBtn')).bytes);
  expect(projectJson.format).toBe('kartochnaya-project-v1');
  expect(projectJson.project.id).toBe(first.id);
  expect(projectJson.documents.some(doc => doc.title === 'Второй проект')).toBe(false);

  await exportProject(page).selectOption(second.id);
  await chooseFile(page, '#projectFigmaImportBtn', 'series.kartofx', figma, 'application/zip');
  await expect(page.locator('#figmaExchangeProject')).toHaveValue(second.id);
  await page.locator('#figmaExchangeConfirm').click();
  await expect(page.locator('#figmaExchangeStatus')).toContainText('Создано документов — 1.');
  await page.locator('#figmaExchangeCancel').click();

  await page.locator('#homeZipExportBtn').click();
  await expect(page.locator('[name=zipScope][value=workspace]')).toBeChecked();
  const zip = (await downloadBytes(page, '#zipConfirm')).bytes;
  await page.locator('#zipCancel').click();
  await page.locator('#homeZipImportBtn').click();
  await chooseFile(page, '#zipOpen', 'workspace.zip', zip, 'application/zip');
  await expect(page.locator('#zipStatus')).toContainText('Проверка пройдена');
  await page.locator('#zipConfirm').click();
  await expect(page.locator('#zipStatus')).toContainText('копии проектов добавлены');
  await page.locator('#zipCancel').click();

  await section(page, 'export').click();
  await exportProject(page).selectOption(second.id);
  await chooseFile(page, '#projectJsonImportBtn', 'series.json', json, 'application/json');
  await expect(page.locator('#homeWorkspacePane')).toBeVisible();
  expect((await records(page, 'docs')).find(doc => doc.title === 'Серия W6 (импорт)' && doc.projectId === second.id).slides).toHaveLength(2);
  await expect(page.locator('#documentTabsScroll [role=tab]')).toHaveCount(2);
  await page.locator('#homeEditorBtn').click();
  await expect(page.locator('#documentTabsScroll [aria-selected=true]')).toContainText('Второй проект');
});

test('file drop still imports JSON at home and in the editor and routes ZIP to checked restore', async ({ page }) => {
  const { createBackup } = await import('../src/backup/archive.mjs');
  await openHome(page);
  const json = await readFile(require.resolve('./fixtures/linked-document.json'), 'utf8');
  const drop = async (target, name, mimeType, bytes) => {
    const transfer = await page.evaluateHandle(({name,mimeType,bytes}) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type:mimeType }));
      return transfer;
    }, {name,mimeType,bytes:[...bytes]});
    await page.locator(target).dispatchEvent('drop', { dataTransfer: transfer });
  };
  await drop('#homeWorkspacePane', 'drop.json', 'application/json', Buffer.from(json));
  await expect(page.locator('#toast')).toContainText('Документ импортирован');
  await createDocument(page, 'Проверка перетаскивания');
  await drop('#stageScroller', 'drop.json', 'application/json', Buffer.from(json));
  await expect(page.locator('#documentTabsScroll [role=tab]')).toHaveCount(2);

  const data = Object.fromEntries(await Promise.all(['projects','docs','fonts','settings'].map(async name => [name,await records(page,name)])));
  const archive = await createBackup(data);
  await drop('#stageScroller', 'drop.zip', 'application/zip', archive.bytes);
  await expect(page.locator('#zipStatus')).toContainText('Проверка пройдена');
  await page.locator('#zipCancel').click();
  await expect(page.locator('#app')).toBeVisible();
});

test.describe('mobile navigation', () => {
  test.use({ viewport:{width:360,height:640}, isMobile:true, hasTouch:true });

  test('document properties and all home tools remain available', async ({ page }) => {
    await openHome(page);
    await createDocument(page, 'Мобильный макет');
    expect(await checkLayout(page)).toBeCloseTo(0);
    await expect(page.locator('#historyToggle')).toBeVisible();
    await page.locator('#documentTabsMenuToggle').tap();
    await page.locator('#documentTabsMenuExport').tap();
    for (const id of ['exportBtn','figmaExportBtn','documentJsonExportBtn','documentZipExportBtn'])
      await expect(page.locator('#'+id)).toBeVisible();
    await expect(page.locator('#inspector [data-action=makeCard]')).toBeVisible();
    const png = PNG.sync.read((await downloadBytes(page, '#exportBtn')).bytes);
    expect([png.width, png.height]).toEqual([320, 240]);
    await page.locator('#closePanelBtn').tap();
    await page.locator('#documentTabsHome').tap();
    for (const name of ['workspace','fonts','export','data','settings']) {
      const button = section(page,name);
      await button.tap();
      await expect(button).toHaveAttribute('aria-current','page');
    }
    await expect(page.getByRole('group',{name:'Мобильный редактор текста'})).toBeVisible();
    await expect(page.locator('#editorBuildInfo')).toContainText('КАРТОЧНАЯ');
    await page.locator('#homeEditorBtn').tap();
    await expect(page.locator('#documentTabsMenuLabel')).toHaveText('Мобильный макет');
  });
});

async function checkCompactExport(page, mobile) {
  const block = page.locator(mobile ? '#documentExport' : '#desktopExportMenu');
  const actions = block.locator('.document-export-actions').getByRole('button');
  const formats = (mobile ? allFormats : [...canvasFormats, ...sourceFormats.slice(1)]).map(([,label]) => label);
  await expect(actions.locator('span:not(.ds-symbol)')).toHaveText(formats);
  for (const [i,name] of formats.entries()) {
    await expect(actions.nth(i)).toHaveAccessibleName(name);
    const icon = actions.nth(i).locator('.ds-symbol[aria-hidden=true]');
    await expect(icon).toBeVisible();
    expect(await icon.textContent()).toMatch(/^[\uE000-\uF8FF]$/u);
  }
  for (const row of await block.locator('.document-export-actions:visible').all()) {
    await expect(row).not.toContainText(/активный холст|документ со всеми|резервная копия/i);
  }
  const boxes = await actions.evaluateAll((buttons, isMobile) => buttons.map(button => {
    const rect = button.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(button.lastChild);
    const label = range.getBoundingClientRect(), icon = button.querySelector('.ds-symbol').getBoundingClientRect();
    const parent = button.parentElement.getBoundingClientRect();
    const fits = isMobile
      ? label.left>=rect.left && label.right<=rect.right+.1 && label.top>=icon.bottom &&
          label.bottom<=rect.bottom && rect.left>=parent.left && rect.right<=parent.right+.1 &&
          rect.left>=0 && rect.right<=innerWidth+.1
      : label.left>=icon.right-.5 && label.right<=rect.right+.1 && icon.left>=rect.left &&
          label.top>=rect.top && label.bottom<=rect.bottom && rect.left>=parent.left && rect.right<=parent.right+.1;
    return {width:rect.width,height:rect.height,y:rect.y,x:rect.x,icon:icon.width,fits};
  }), mobile);
  if (!mobile) {
    for (const b of boxes) {
      expect(b.fits).toBe(true);
      expect(Math.abs(b.width-boxes[0].width)).toBeLessThan(.5);
      expect(Math.abs(b.height-boxes[0].height)).toBeLessThan(.5);
      expect(b.height).toBeGreaterThanOrEqual(36);
      expect(b.icon).toBe(18);
    }
    // 2x2 pill grid on desktop
    expect(Math.abs(boxes[0].y-boxes[1].y)).toBeLessThan(.5);
    expect(Math.abs(boxes[2].y-boxes[3].y)).toBeLessThan(.5);
    expect(boxes[2].y).toBeGreaterThan(boxes[0].y);
    expect(Math.abs(boxes[0].x-boxes[2].x)).toBeLessThan(.5);
    expect(Math.abs(boxes[1].x-boxes[3].x)).toBeLessThan(.5);
    expect((await block.boundingBox()).height).toBeLessThanOrEqual(260);
    await expect(actions.first()).toBeFocused();
    return;
  }
  const canvas = block.getByRole('region', {name:'Холст или серия'});
  const sources = block.getByRole('region', {name:'Исходники и архив'});
  await expect(canvas.locator('button span:not(.ds-symbol)')).toHaveText(canvasFormats.map(([,label]) => label));
  await expect(sources.locator('button span:not(.ds-symbol)')).toHaveText(sourceFormats.map(([,label]) => label));
  expect(boxes[2].y).toBeGreaterThan(boxes[0].y + boxes[0].height);
  for (const row of [boxes.slice(0, 2), boxes.slice(2)]) {
    for (const [i, b] of row.entries()) {
      expect(b.fits).toBe(true);
      expect(b.y).toBe(row[0].y);
      expect(Math.abs(b.width-row[0].width)).toBeLessThan(.1);
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.height).toBe(boxes[0].height);
      expect(b.icon).toBe(18);
      if (i) expect(b.x).toBeGreaterThan(row[i-1].x + row[i-1].width);
    }
  }
  // Two 44px rows, their group labels, the disclosure header and vertical gaps.
  expect((await block.boundingBox()).height).toBeLessThanOrEqual(192);
  await block.locator('summary').click();
  await expect(page.locator('#exportBtn')).toBeHidden();
  await block.locator('summary').press('Enter');
  await expect(actions.first()).toBeVisible();
  for (const [i, [id]] of allFormats.entries()) {
    await page.keyboard.press('Tab');
    await expect(actions.nth(i)).toBeFocused();
    await expect(page.locator('#' + id)).toHaveCount(1);
  }
}

async function checkMobileDownloads(page) {
  const png = PNG.sync.read((await downloadBytes(page, '#exportBtn')).bytes);
  expect([png.width, png.height]).toEqual([320, 240]);
  await page.locator('#figmaExportBtn').tap();
  const { decodeExchange } = await import('../src/exchange/index.mjs');
  const exchange = decodeExchange((await downloadBytes(page, '#figmaExchangeConfirm')).bytes).value;
  expect(exchange.documents[0].slides.map(slide => [slide.width, slide.height])).toEqual([[320, 240]]);
  const { unpackDocumentPackage } = await import('../src/cloud/package.mjs');
  const native = await unpackDocumentPackage((await downloadBytes(page, '#documentNativeExportBtn')).bytes);
  expect(native.doc.title).toBe('Export');
  const json = JSON.parse((await downloadBytes(page, '#documentJsonExportBtn')).bytes);
  expect(json.format).toBe('kartochnaya-v1');
  expect(json.document.id).toBe(native.doc.id);
  await page.locator('#documentZipExportBtn').tap();
  await expect(page.locator('[name=zipScope][value=selected]')).toBeChecked();
  const { readBackup } = await import('../src/backup/archive.mjs');
  const zip = await readBackup((await downloadBytes(page, '#zipConfirm')).bytes);
  expect(zip.manifest.scope).toBe('selected-projects');
  expect(zip.data.docs.find(doc => doc.id === json.document.id)?.title).toBe('Export');
}

test('one set of export controls follows the breakpoint in both directions', async ({page}) => {
  const desktop = page.viewportSize();
  const mobile = {width:390,height:844};
  await openHome(page);
  await createDocument(page);
  for (const viewport of [mobile, desktop, mobile, desktop]) {
    await page.setViewportSize(viewport);
    const isMobile = viewport === mobile;
    if (isMobile) {
      await expect(page.locator('#desktopExportMenu')).toBeHidden();
      await page.locator('#documentTabsMenuToggle').click();
      await page.locator('#documentTabsMenuExport').click();
    } else {
      await expect(page.locator('#mobileExportGroups')).toBeHidden();
      await expect(page.locator('#rightPanel')).not.toHaveClass(/\bopen\b/);
      await openDesktopExport(page);
    }
    for (const [id] of allFormats) {
      const owner = !isMobile ? '#desktopExportMenu' :
        canvasFormats.some(([canvasId]) => canvasId === id) ? '#mobileCanvasExportActions' : '#mobileDocumentExportActions';
      await expect(page.locator('#' + id)).toHaveCount(1);
      await expect(page.locator(owner + ' #' + id)).toBeVisible();
    }
  }
});

for (const viewport of [{width:1366,height:768},{width:1024,height:768},{width:360,height:800},{width:390,height:844}]) {
  test.describe('compact export '+viewport.width, () => {
    const mobile = viewport.width<500;
    test.use({viewport, ...(mobile ? {hasTouch:true,isMobile:true,userAgent:devices['Pixel 7'].userAgent} : {})});
    test('export formats have visible labels, icons and keyboard access', async ({page}) => {
      await openHome(page);
      await createDocument(page,'Export');
      if (mobile) {
        await page.locator('#documentTabsMenuToggle').tap();
        await page.locator('#documentTabsMenuExport').tap();
        await expect(page.locator('#exportBtn')).toBeVisible();
      } else {
        await page.locator('#desktopExportTrigger').press('Enter');
      }
      await checkCompactExport(page, mobile);
      if (mobile) await checkMobileDownloads(page);
    });
  });
}

test('desktop export returns focus and discards the menu when leaving a document', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Первый');
  await page.locator('#documentTabsHome').click();
  await createDocument(page, 'Второй');
  await addShape(page);
  await expect(page.locator('#inspector [data-key=x]')).toBeVisible();

  const trigger = page.locator('#desktopExportTrigger');
  const menu = page.locator('#desktopExportMenu');
  await openDesktopExport(page);
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#exportBtn')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.locator('#inspector [data-key=x]')).toBeVisible();

  await trigger.press('Space');
  await menu.getByRole('button', { name: 'Закрыть экспорт' }).click();
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();

  await openDesktopExport(page);
  const first = page.getByRole('tab', { name: /Первый/ });
  await first.click();
  await expect(menu).toBeHidden();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(first).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  const { name } = await downloadBytes(page, '#exportBtn');
  expect(name).toMatch(/^Первый.*\.png$/);
});
