const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { test, expect, openHome, importPayload, savedDocument, openLibraryDocument, exportPNG } = require('../../tests/helpers');

test.use({ serviceWorkers: 'block' });

for (const name of ['variable-font', 'text-position', 'clipping', 'empty-paragraph', 'list-boundaries', 'marker-style']) {
  test('F6 ' + name + ' exports a production PNG and a validated QA package', async ({ page }, info) => {
    const { artifact, fixtures, resolveFontFace } = await import('../figma-f6/fixtures.mjs');
    const { encodeKartochnayaSnapshot } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');
    const { decodeExchange } = await import('../../src/exchange/index.mjs');
    const source = fixtures[name];
    await openHome(page, '/standalone/kartochnaya.html');
    await importPayload(page, source, name + '.json');
    const stored = await savedDocument(page, source.document.title + ' (импорт)', source.document.elements.length);
    await openLibraryDocument(page, stored.id);
    const pending = page.waitForEvent('download');
    await page.locator('#jsonExportBtn').evaluate(button => button.click());
    const snapshot = await readFile(await (await pending).path());
    const { bytes: png, image } = await exportPNG(page, 420, 320);
    expect(image.data.some(value => value < 90)).toBe(true);
    const result = encodeKartochnayaSnapshot(JSON.parse(snapshot), {
      createdAt: '2026-12-05T00:00:00.000Z', resolveFontFace,
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const decoded = decodeExchange(result.bytes);
    const text = decoded.value.documents[0].slides[0].nodes.filter(node => node.kind === 'text');
    expect(text.map(node => node.text.value)).toEqual(source.document.elements.filter(node => node.type === 'text').map(node => node.text));
    if (name === 'variable-font') {
      expect(text[1].text.base.font).toEqual({ family: 'Inter', style: 'Regular' });
      expect(text[1].text.runs[0].font).toEqual({ family: 'Inter', style: 'Bold' });
      expect(text[2].text.base.font).toEqual({ family: 'Inter', style: 'Medium' });
      expect(text[2].text.runs[0].font).toEqual({ family: 'Arial', style: 'Regular' });
    }
    if (name === 'empty-paragraph') expect(text[0].text.paragraphs).toHaveLength(2);
    if (name === 'list-boundaries') expect(text[0].text.paragraphs).toHaveLength(5);
    if (info.project.name !== 'chromium') return;
    await mkdir(artifact, { recursive: true });
    const write = (extension, bytes) => writeFile(join(artifact, name + extension), bytes);
    await Promise.all([
      write('.kartofx', result.bytes), write('.png', png), write('.json', snapshot),
      write('.expected.json', JSON.stringify(text, null, 2) + '\n'),
    ]);
  });
}
