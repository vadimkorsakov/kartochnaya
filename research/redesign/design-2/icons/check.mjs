// Run from the checkout with Playwright installed. No network or writes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const read = name => readFileSync(new URL(name, import.meta.url));
const font = read('symbols.woff2');
const codes = new Map(read('symbols.codepoints').toString().trim().split(/\r?\n/).map(s => s.split(' ')));
const map = read('../../../../docs/redesign/design-2/icon-map.md').toString();
const keys = [...map.matchAll(/^(\w+\.\d+) \|/gm)].map(m => m[1]);
assert.equal(keys.length, 550);
assert.equal(new Set(keys).size, 550);
assert.equal([...map.matchAll(/^`[^`]+` \| \[/gm)].length, 139);
assert.equal(createHash('sha256').update(font).digest('hex'),
  '3a0c75876e6e161f9afc145472130c25f5490c9434c0d5217d8745d155aa6183');

const names = new Set([...map.matchAll(/ \| `([a-z0-9_]+)`\r?$/gm)].map(m => m[1]));
assert.equal(codes.size, 4304);
assert(names.size > 0);
for (const name of process.argv.slice(2)) names.add(name);
for (const name of names) assert(codes.has(name), name);

const browser = await chromium.launch();
try {
  const page = await browser.newPage({offline: true});
  await page.setContent(`<style>@font-face{font-family:Symbols;font-weight:100 700;
    src:url(data:font/woff2;base64,${font.toString('base64')}) format('woff2')}</style>`);
  const mismatches = await page.evaluate(async pairs => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    const failed = [];
    for (const size of [16, 20, 24]) {
      canvas.width = canvas.height = size;
      ctx.font = `400 ${size}px Symbols`;
      if (!(await document.fonts.load(ctx.font)).length) throw Error('Font unavailable');
      ctx.textBaseline = 'middle';
      function raster(label) {
        ctx.clearRect(0, 0, size, size);
        ctx.fillText(label, 0, size / 2);
        return new Uint32Array(ctx.getImageData(0, 0, size, size).data.buffer);
      }
      for (const [name, hex] of pairs) {
        const glyph = raster(String.fromCodePoint(parseInt(hex, 16)));
        const result = raster(name);
        if (!glyph.some(Boolean) || ctx.measureText(name).width !== size ||
            glyph.some((pixel, index) => pixel !== result[index])) failed.push([name, size]);
      }
    }
    return failed;
  }, [...codes]);
  assert.deepEqual(mismatches, []);
  console.log(`Material Symbols Rounded · ${names.size} referenced · ${codes.size} ligatures × 3 sizes · Chromium ${browser.version()}`);
} finally {
  await browser.close();
}
