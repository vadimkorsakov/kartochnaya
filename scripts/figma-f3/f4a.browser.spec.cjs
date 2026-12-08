const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { build } = require('esbuild');
const { test, expect, openHome, importPayload, savedDocument, openLibraryDocument, exportPNG } = require('../../tests/helpers');

test.use({ serviceWorkers: 'block' });
const harnessURL = 'http://127.0.0.1:4174/figma-f4a-harness.html';
const payload = (name, buffer) => ({ name: name + '.json', mimeType: 'application/json', buffer });

async function download(page, selector) {
  const pending = page.waitForEvent('download');
  await page.locator(selector).evaluate(button => button.click());
  const file = await pending;
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}

async function measurements(page, elements) {
  const compiled = await build({
    stdin: {
      contents: "export { createRichTextLayoutEngine } from './src/render/rich-text-layout.mjs';",
      resolveDir: resolve(__dirname, '../..'),
    },
    bundle: true, globalName: 'layoutFixture', format: 'iife', write: false,
  });
  await page.addScriptTag({ content: compiled.outputFiles[0].text });
  return page.evaluate(layers => {
    const engine = layoutFixture.createRichTextLayoutEngine(document.createElement('canvas').getContext('2d'), document.fonts);
    return layers.filter(layer => layer.type === 'text').map(layer => {
      const layout = layer.textAlign === 'justify' ? engine.layoutJustified(layer) : engine.layout(layer);
      return {
        name: layer.name, fixedBox: [layer.w, layer.h], layoutWidth: layout.width,
        layoutHeight: layout.height, inkOverflow: layout.inkOverflow,
        rows: layout.rows.map(({ x, y, width, height, fragments }) => ({
          x, y, width, height, advances: fragments.map(({ text, width: advance }) => ({ text, advance })),
        })),
      };
    });
  }, elements);
}

for (const name of ['mixed', 'missing', 'unsupported']) {
  test('F4a ' + name + ' exports the real editor snapshot and PNG through the standalone harness', async ({ page, context }, info) => {
    const fixtures = await import('../figma-f4a/fixtures.mjs');
    const { writeFixture, artifact: harness } = await import('./fixtures.mjs');
    const { decodeExchange } = await import('../../src/exchange/index.mjs');
    const seed = fixtures[name];
    const { artifact, mappings } = fixtures;
    await openHome(page, '/standalone/kartochnaya.html');
    await importPayload(page, seed, name + '.json');
    const stored = await savedDocument(page, seed.document.title + ' (импорт)', seed.document.elements.length);
    await openLibraryDocument(page, stored.id);
    const json = await download(page, '#jsonExportBtn');
    const source = JSON.parse(json);
    const { bytes: png, image } = await exportPNG(page, 420, 320);
    if (name === 'mixed') {
      let ink = 0;
      for (let y = 18; y < 72; y++) for (let x = 18; x < 298; x++) {
        const at = (y * image.width + x) * 4;
        if (image.data[at] < 100 && image.data[at + 1] < 100 && image.data[at + 2] < 125) ink++;
      }
      expect(ink).toBeGreaterThan(100);
    }

    const bundle = await context.newPage();
    await bundle.route(harnessURL, route => route.fulfill({ path: join(harness, 'harness.html'), contentType: 'text/html' }));
    await bundle.goto(harnessURL);
    await bundle.locator('#file').setInputFiles(payload(name, json));
    const valid = name !== 'unsupported';
    await expect(bundle.locator('#status')).toContainText(valid ? 'Пакет готов' : 'Холст отклонён');
    let ready;
    if (valid) {
      ready = decodeExchange(await download(bundle, '#download')).value.documents;
      expect(ready[0].slides[0].nodes.filter(node => node.kind === 'text').map(node => node.text.value))
        .toEqual(source.document.elements.filter(layer => layer.type === 'text').map(layer => layer.text));
    } else {
      await expect(bundle.locator('#download')).toBeDisabled();
      await expect(bundle.locator('[data-code="text.paragraph-recovery"]')).toHaveCount(1);
    }
    const metric = await measurements(bundle, source.document.elements);
    if (name === 'mixed') {
      expect(metric.find(item => item.name === 'mixed').rows.length).toBeGreaterThan(3);
      expect(metric.find(item => item.name === 'overflow').layoutHeight).toBeGreaterThan(35);
    }
    expect(JSON.parse(await download(page, '#jsonExportBtn')).document).toEqual(source.document);
    await mkdir(artifact, { recursive: true });
    const write = (extension, data) => writeFile(join(artifact, name + extension), data);
    await write('.canvas-' + info.project.name + '.json', JSON.stringify(metric, null, 2) + '\n');
    if (info.project.name === 'chromium') {
      const result = await writeFixture(artifact, name, source, { png });
      expect(result.ok).toBe(valid);
      await write('.json', json);
      await write('.png', png);
      if (ready) {
        expect(decodeExchange(result.bytes).value.documents).toEqual(ready);
        await write('.runs.json', JSON.stringify(ready[0].slides[0].nodes.filter(node => node.kind === 'text'), null, 2) + '\n');
      }
      if (name === 'mixed') await writeFile(join(artifact, 'font-mappings.json'), JSON.stringify(mappings, null, 2) + '\n');
    }
  });
}
