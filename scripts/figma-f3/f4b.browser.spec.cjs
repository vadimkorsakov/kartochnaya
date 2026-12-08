const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { test, expect, openHome, importPayload, savedDocument, openLibraryDocument, exportPNG } = require('../../tests/helpers');

test.use({ serviceWorkers: 'block' });
const harnessURL = 'http://127.0.0.1:4174/figma-f4b-harness.html';

async function download(page, selector) {
  const pending = page.waitForEvent('download');
  await page.locator(selector).evaluate(button => button.click());
  const file = await pending;
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}

for (const name of ['native', 'limitations']) {
  test('F4b ' + name + ' exports editor JSON and ink and tests the standalone harness', async ({ page, context }, info) => {
    const fixtures = await import('../figma-f4b/fixtures.mjs');
    const { artifact: harness } = await import('./fixtures.mjs');
    const { decodeExchange } = await import('../../src/exchange/index.mjs');
    const { encodeKartochnayaSnapshot } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');
    const seed = fixtures[name];
    await openHome(page, '/standalone/kartochnaya.html');
    await importPayload(page, seed, name + '.json');
    const stored = await savedDocument(page, seed.document.title + ' (импорт)', seed.document.elements.length);
    await openLibraryDocument(page, stored.id);
    const json = await download(page, '#jsonExportBtn');
    const source = JSON.parse(json);
    const { bytes: png, image } = await exportPNG(page, 420, 320);
    expect(image.data.some(value => value < 90)).toBe(true);
    const bundle = await context.newPage();
    await bundle.route(harnessURL, route => route.fulfill({ path: join(harness, 'harness.html'), contentType: 'text/html' }));
    await bundle.goto(harnessURL);
    await bundle.locator('#file').setInputFiles({ name: name + '.json', mimeType: 'application/json', buffer: json });
    const good = name === 'native';
    await expect(bundle.locator('#status')).toContainText('Пакет готов');
    let bytes, decoded;
    if (good) {
      bytes = await download(bundle, '#download');
      decoded = decodeExchange(bytes);
      const [list, deco] = decoded.value.documents[0].slides[0].nodes;
      expect(list.text.value).toBe(fixtures.listSource);
      expect(list.text.paragraphs).toEqual(fixtures.expectedParagraphs);
      expect(deco.text.base.underline.pattern).toBe('WAVY');
      expect(deco.text.runs[0].underline.pattern).toBe('DOTTED');
      expect(decoded.value.version.minor).toBe(1);
    } else {
      await expect(bundle.locator('[data-code="text.paragraph-recovery"]')).toHaveCount(4);
      bytes = await download(bundle, '#download');
      decoded = decodeExchange(bytes);
      expect(decoded.manifest.requiredCapabilities).toContain('text.underline-metrics');
    }
    expect(JSON.parse(await download(page, '#jsonExportBtn')).document).toEqual(source.document);
    if (info.project.name !== 'chromium') return;
    await mkdir(fixtures.artifact, { recursive: true });
    const write = (extension, data) => writeFile(join(fixtures.artifact, name + extension), data);
    const pretty = value => JSON.stringify(value, null, 2) + '\n';
    const result = encodeKartochnayaSnapshot(source, { createdAt: '2026-12-04T00:00:00.000Z' });
    expect(result.ok).toBe(true);
    await Promise.all([write('.json', json), write('.png', png), write('.diagnostics.json', pretty(result.diagnostics)),
      ...(decoded ? [write('.kartofx', bytes), write('.manifest.json', pretty(decoded.manifest)),
        write('.expected.json', pretty(decoded.value.documents[0].slides[0].nodes))] : []),
    ]);
  });
}
