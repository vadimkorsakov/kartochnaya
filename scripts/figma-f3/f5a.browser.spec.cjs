const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { PNG } = require('pngjs');
const { test, expect, openHome, importPayload, savedDocument, openLibraryDocument, exportPNG } = require('../../tests/helpers');

test.use({ serviceWorkers: 'block' });
const harnessURL = 'http://127.0.0.1:4174/figma-f5a-harness.html';
const payload = (name, buffer) => ({ name: name + '.json', mimeType: 'application/json', buffer });
const pixel = (png, x, y) => [...png.data.subarray(4 * (y * png.width + x), 4 * (y * png.width + x + 1))];

async function download(page, selector) {
  const pending = page.waitForEvent('download');
  await page.locator(selector).evaluate(button => button.click());
  const file = await pending;
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}

async function openHarness(page) {
  const { artifact } = await import('./fixtures.mjs');
  await page.route(harnessURL, route => route.fulfill({ path: join(artifact, 'harness.html'), contentType: 'text/html' }));
  await page.goto(harnessURL);
}

test('F5a exports a real editor snapshot with mixed text, shapes and raster layers', async ({ page, context }, info) => {
  const { artifact, bytes, combined } = await import('../figma-f5a/fixtures.mjs');
  const { canonicalPoint } = await import('./fixtures.mjs');
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { sha256Hex } = await import('../../src/exchange/zip.mjs');
  await openHome(page, '/standalone/kartochnaya.html');
  await importPayload(page, combined);
  const stored = await savedDocument(page, combined.document.title + ' (импорт)', combined.document.elements.length);
  await openLibraryDocument(page, stored.id);
  const json = await download(page, '#jsonExportBtn');
  const source = JSON.parse(json);
  const png = await exportPNG(page, 420, 320);
  expect(pixel(png.image, 276, 20)).toEqual([255, 255, 255, 255]); // FIT top band
  expect(pixel(png.image, 296, 52)).not.toEqual([255, 255, 255, 255]);
  const bundle = await context.newPage();
  await openHarness(bundle);
  await bundle.locator('#file').setInputFiles(payload('combined', json));
  const status = bundle.locator('#status');
  await expect(status).toContainText('Пакет готов');
  await expect(bundle.locator('[data-code="image.transcoded"]')).toHaveCount(2);
  const milliseconds = Number(await status.getAttribute('data-processing-ms'));
  const exchange = await download(bundle, '#download');
  const { value, manifest, usage } = decodeExchange(exchange);
  expect(usage.assets).toBe(5);
  expect(usage.imageReferences).toBe(6);
  const alphaPngId = sha256Hex(bytes('alpha.png'));
  const jpgId = sha256Hex(bytes('baseline.jpg'));
  expect(Buffer.from(value.assets.find(asset => asset.id === alphaPngId).bytes)).toEqual(bytes('alpha.png'));
  expect(Buffer.from(value.assets.find(asset => asset.id === jpgId).bytes)).toEqual(bytes('baseline.jpg'));
  const nodes = value.documents[0].slides[0].nodes;
  const fit = nodes.find(node => node.name === 'fit');
  const fill = nodes.find(node => node.name === 'fill');
  expect(fit.image).toEqual({ id: alphaPngId, mode: 'FIT' });
  expect(fill.image).toEqual({ id: alphaPngId, mode: 'FILL' });
  expect(nodes.filter(node => node.kind === 'text').map(node => node.text.value))
    .toEqual(source.document.elements.filter(node => node.type === 'text').map(node => node.text));
  const webP = nodes.find(node => node.name === 'webp-alpha');
  const transcoded = PNG.sync.read(Buffer.from(value.assets.find(asset => asset.id === webP.image.id).bytes));
  expect(pixel(transcoded, 0, 10)[3]).toBe(0);
  expect(pixel(transcoded, 8, 10)[3]).toBe(110);
  expect(pixel(transcoded, 20, 10)[3]).toBe(255);
  expect(JSON.parse(await download(page, '#jsonExportBtn')).document).toEqual(source.document);
  await mkdir(artifact, { recursive: true });
  const write = (extension, data) => writeFile(join(artifact, 'combined' + extension), data);
  const pretty = value => JSON.stringify(value, null, 2) + '\n';
  await write('.' + info.project.name + '.metrics.json', pretty({
    milliseconds, jsonBytes: json.length, archiveBytes: exchange.length, usage,
    decodedImageBytes: value.assets.map(asset => ({
      id: asset.id, bytes: asset.bytes.length, rgbaBytesPerBuffer: asset.width * asset.height * 4,
    })),
  }));
  if (info.project.name === 'chromium') {
    await Promise.all([
      write('.json', json), write('.png', png.bytes), write('.kartofx', exchange),
      write('.manifest.json', pretty(manifest)), write('.diagnostics.json', pretty(value.diagnostics)),
      write('.geometry.json', pretty(source.document.elements.filter(layer => layer.imageSrc || layer.rasterSrc)
        .map(layer => ({ name: layer.name, points: [[0, 0], [layer.w, 0], [0, layer.h], [layer.w, layer.h]]
          .map(([x, y]) => canonicalPoint(layer, x, y)) })))),
    ]);
  }
});

test('F5a handles cancel, stale downloads, animation and a later valid request', async ({ page }, info) => {
  const { artifact, bytes, dataUrl, photo, snapshot } = await import('../figma-f5a/fixtures.mjs');
  await openHarness(page);
  await page.evaluate(() => {
    const create = window.createImageBitmap.bind(window);
    window.createImageBitmap = (...args) => new Promise(resolve => setTimeout(resolve, 600)).then(() => create(...args));
  });
  const submit = (name, uri) => {
    const data = Buffer.from(JSON.stringify(snapshot([photo(name, uri)])));
    return page.locator('#file').setInputFiles(payload(name, data)).then(() => data);
  };
  const button = page.locator('#download');
  const status = page.locator('#status');
  await submit('ready', dataUrl(bytes('opaque.png'), 'image/png'));
  await expect(button).toBeEnabled();
  await submit('slow', dataUrl(bytes('opaque.webp'), 'image/webp'));
  await expect(button).toBeDisabled();
  await page.locator('#cancel').click();
  await expect(status).toContainText('отменена');
  const animated = await submit('animation', dataUrl(bytes('animated.webp'), 'image/webp'));
  await expect(page.locator('[data-code="image.webp-animation"]')).toBeVisible();
  await expect(button).toBeDisabled();
  await submit('later', dataUrl(bytes('alpha.webp'), 'image/webp'));
  await expect(button).toBeEnabled();
  await expect(page.locator('[data-code="image.transcoded"]')).toHaveCount(1);
  if (info.project.name === 'chromium') {
    await mkdir(artifact, { recursive: true });
    await writeFile(join(artifact, 'unsupported-animation.json'), animated);
  }
});
