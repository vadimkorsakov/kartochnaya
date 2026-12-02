const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { test, expect, openHome, importPayload, savedDocument, openLibraryDocument, exportPNG } = require('../../tests/helpers');

const fixture = file => resolve(__dirname, 'dist/fixtures', file);
const cloned = resolve(__dirname, 'dist/decoded/document-1.json');

test('converts and opens a new document through production import, then renders the layered PNG', async ({ browser }, testInfo) => {
  const sources = await Promise.all([fixture('original-kartochnaya.json'), cloned].map(async file =>
    JSON.parse(await readFile(file, 'utf8'))));
  const images = [];
  for (const [index, payload] of sources.entries()) {
    // Use a system face for the Linux renderer. Figma font matching is tested separately.
    for (const e of payload.document.elements) if (e.type === 'text') {
      e.fontFamily = 'Arial';
      e.autoFontSize = false;
      for (const r of e.textRuns ?? []) if (r.style.fontFamily) r.style.fontFamily = 'Arial';
    }
    const context = await browser.newContext({ acceptDownloads: true });
    try {
      const page = await context.newPage();
      await openHome(page);
      await importPayload(page, payload);
      const stored = await savedDocument(page, payload.document.title + ' (импорт)', 6);
      expect(stored.elements[2].clipBaseId).toBe(stored.elements[1].id);
      expect(stored.elements[3].text).toBe(sources[0].document.elements[3].text);
      await openLibraryDocument(page, stored.id);
      const png = await exportPNG(page, 420, 300);
      images.push(png.image);
      await testInfo.attach(index ? 'after-adapters.png' : 'source.png', { body: png.bytes, contentType: 'image/png' });
    } finally { await context.close(); }
  }
  let changed = 0, absoluteError = 0;
  for (let i = 0; i < images[0].data.length; i += 4) {
    let pixelDelta = 0;
    for (let channel = 0; channel < 4; channel++) {
      pixelDelta += Math.abs(images[0].data[i + channel] - images[1].data[i + channel]);
    }
    changed += Number(pixelDelta > 0);
    absoluteError += pixelDelta;
  }
  const metrics = { changedPixels: changed, totalPixels: 420 * 300, rgbaMeanAbsoluteError: absoluteError / (420 * 300 * 4) };
  console.log('F0 Canvas comparison', metrics);
  await testInfo.attach('canvas-metrics.json', { body: JSON.stringify(metrics), contentType: 'application/json' });
});

test('opens the actual native Figma export after explicit browser font substitution', async ({ page }) => {
  const file = resolve(__dirname, 'dist/decoded-native/document-1.json');
  const payload = JSON.parse(await readFile(file, 'utf8'));
  for (const e of payload.document.elements) if (e.type === 'text') {
    e.fontFamily = 'Arial';
    for (const run of e.textRuns ?? []) if (run.style.fontFamily) run.style.fontFamily = 'Arial';
  }
  await openHome(page);
  await importPayload(page, payload);
  const stored = await savedDocument(page, payload.document.title + ' (импорт)', 5);
  const text = stored.elements.find(e => e.name === 'Дубликат для проверки metadata');
  expect(text).toMatchObject({ text: 'Правка из Figma · 👩‍💻', textColor: '#e33e47', x: 52.25 });
  await openLibraryDocument(page, stored.id);
  await exportPNG(page, 420, 240);
});
