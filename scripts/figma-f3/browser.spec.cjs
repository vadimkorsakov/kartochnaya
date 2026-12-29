const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { PNG } = require('pngjs');
const {
  test, expect, openHome, importPayload, savedDocument, openLibraryDocument, exportedDocument, openDesktopExport,
} = require('../../tests/helpers');

const harnessURL = 'http://127.0.0.1:4174/figma-f3-harness.html';
const payload = (name, value) => ({ name: name + '.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });
const rgba = (image, x, y) => [...image.data.subarray(4 * (y * image.width + x), 4 * (y * image.width + x + 1))];

async function openHarness(page, artifact) {
  await page.route(harnessURL, route => route.fulfill({ path: join(artifact, 'harness.html'), contentType: 'text/html' }));
  await page.goto(harnessURL);
  await expect(page.getByRole('heading', { name: 'Экспорт .kartofx из КАРТОЧНОЙ' })).toBeVisible();
}

async function editorPng(page, document, index) {
  const multiple = (document.slides?.length ?? 0) > 1;
  let pending;
  if (multiple) {
    await openDesktopExport(page);
    await page.locator('#exportBtn').click();
    await expect(page.locator('#seriesExportDialog')).toBeVisible();
    await page.locator('#seriesCheckNone').click();
    await page.locator('[data-series-export="' + index + '"]').check();
    pending = page.waitForEvent('download');
    await page.locator('#seriesExportConfirm').click();
  } else {
    pending = page.waitForEvent('download');
    await openDesktopExport(page);
    await page.locator('#exportBtn').click();
  }
  const download = await pending;
  expect(await download.failure()).toBeNull();
  expect(download.suggestedFilename()).toMatch(/\.png$/);
  const bytes = await readFile(await download.path());
  return { bytes, image: PNG.sync.read(bytes, { checkCRC: true }) };
}

async function exchangeDownload(page) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Скачать .kartofx' }).click();
  const result = await pending;
  expect(await result.failure()).toBeNull();
  return new Uint8Array(await readFile(await result.path()));
}

for (const name of ['basic', 'geometry', 'legacy', 'empty']) {
  test(name + ' uses the production snapshot, production PNG, isolated harness and v1 reader', async ({ page, context }, testInfo) => {
    const { artifact, fixtures, writeFixture, createdAt } = await import('./fixtures.mjs');
    const { decodeExchange } = await import('../../src/exchange/index.mjs');
    const { encodeKartochnayaSnapshot } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');
    const seed = fixtures[name];

    await openHome(page);
    await expect(page.getByRole('heading', { name: 'Экспорт .kartofx из КАРТОЧНОЙ' })).toHaveCount(0);
    await importPayload(page, seed, name + '.json');
    const stored = await savedDocument(page, seed.document.title + ' (импорт)', seed.document.elements.length);
    await openLibraryDocument(page, stored.id);
    let live = await exportedDocument(page);
    if (name === 'geometry' && live.activeSlideIndex !== 1) {
      await page.locator('#seriesSidebarList [data-side-slide="1"]').click();
      live = await exportedDocument(page);
    }
    const source = { format: 'kartochnaya-v1', document: live };
    expect(live.elements.map(layer => layer.name)).toEqual(seed.document.elements.map(layer => layer.name));
    const first = encodeKartochnayaSnapshot(source, { createdAt });
    expect(first.diagnostics.filter(i => i.severity === 'error')).toEqual([]);
    expect(first.ok).toBe(true);
    expect(encodeKartochnayaSnapshot(source, { createdAt }).bytes).toEqual(first.bytes);
    const decoded = decodeExchange(first.bytes).value;

    const { bytes, image } = await editorPng(page, live, live.activeSlideIndex ?? 0);
    expect([image.width, image.height]).toEqual([live.width, live.height]);
    if (name === 'basic') {
      expect(rgba(image, 0, 0)[3]).toBe(204);
      expect(rgba(image, 0, 0).slice(0, 3)).toEqual(expect.arrayContaining([245]));
      expect(rgba(image, 35, 40)[3]).toBeGreaterThan(204);
    }
    if (name === 'empty') {
      expect(decoded.documents[0].slides[0].nodes).toHaveLength(0);
      expect(image.data.some(value => value > 0)).toBe(false);
    }
    if (name === 'geometry') {
      expect(live.activeSlideIndex).toBe(1);
      expect(rgba(image, 0, image.height - 1)[3]).toBe(0);
      expect(rgba(image, image.width - 1, image.height - 1)[3]).toBeGreaterThan(0);
    }
    if (name === 'legacy') {
      expect(decoded.documents[0].slides[0].nodes[0].fill.color).toBe('#eeeeee');
      expect(decoded.documents[0].slides[0].nodes[1].name).toBe('Имя из слоя');
    }
    const bundle = await context.newPage();
    await openHarness(bundle, artifact);
    await bundle.locator('#file').setInputFiles(payload(name, source));
    await expect(bundle.locator('#status')).toContainText('Пакет готов');
    const fromBrowser = decodeExchange(await exchangeDownload(bundle)).value;
    expect(fromBrowser.documents).toEqual(decoded.documents);
    expect(fromBrowser.diagnostics).toEqual(decoded.diagnostics);
    expect(await exportedDocument(page)).toEqual(live);
    if (testInfo.project.name === 'chromium') await writeFixture(artifact, name, source, { png: bytes });
    if (name === 'geometry') {
      const firstSlide = live.slides[0];
      const index = 0;
      const inactive = await editorPng(page, live, index);
      expect([inactive.image.width, inactive.image.height]).toEqual([firstSlide.width, firstSlide.height]);
      expect(rgba(inactive.image, 1, 1)).toEqual([255, 241, 203, 255]);
      await bundle.locator('#canvas').selectOption(String(index));
      const browserInactive = decodeExchange(await exchangeDownload(bundle)).value.documents[0].slides[0];
      expect(browserInactive.name).toBe(firstSlide.label);
      expect(browserInactive.nodes.map(layer => layer.name)).toEqual(['Только первый']);
      if (testInfo.project.name === 'chromium') await writeFixture(artifact, 'geometry-first', source, { slideIndex: index, png: inactive.bytes });
    }
  });
}

test('standalone harness reports mixed losses and guards a stale download', async ({ page }, testInfo) => {
  const { artifact, fixtures, writeFixture, createdAt } = await import('./fixtures.mjs');
  const { encodeKartochnayaSnapshot } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');
  await openHarness(page, artifact);
  const download = page.getByRole('button', { name: 'Скачать .kartofx' });
  await page.locator('#file').setInputFiles(payload('basic', fixtures.basic));
  await expect(download).toBeEnabled();
  await page.locator('#file').setInputFiles(payload('unsupported', fixtures.unsupported));
  await expect(page.locator('#status')).toContainText('Холст отклонён');
  await expect(page.locator('[data-code="layer.mask-or-link"]')).toHaveCount(1);
  await expect(page.locator('[data-code="vector.path"]')).toHaveCount(1);
  await expect(download).toBeDisabled();
  await page.locator('#file').setInputFiles({
    name: 'duplicate.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"id":"one","id":"two"}'),
  });
  await expect(page.locator('[data-code="json.duplicate-key"]')).toHaveCount(1);
  await expect(download).toBeDisabled();
  await page.locator('#file').evaluate(input => {
    const file = new File(['x'], 'large.json');
    Object.defineProperty(file, 'size', { value: 8 * 1024 ** 2 + 1 });
    file.arrayBuffer = () => { throw new Error('size guard did not run first'); };
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  });
  await expect(page.locator('#status')).toContainText('8 МиБ');
  await expect(download).toBeDisabled();
  if (testInfo.project.name === 'chromium') {
    await writeFixture(artifact, 'unsupported', fixtures.unsupported);
    const legacy = encodeKartochnayaSnapshot(fixtures.legacy, { createdAt });
    expect(legacy.ok).toBe(true);
    await mkdir(artifact, { recursive: true });
    await writeFile(join(artifact, 'legacy-source.json'), JSON.stringify(fixtures.legacy, null, 2) + '\n');
    await writeFile(join(artifact, 'legacy-source.diagnostics.json'), JSON.stringify(legacy.diagnostics, null, 2) + '\n');
  }
});
