import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'esbuild';

const rootDir = resolve(import.meta.dirname, '../..');
const figmaDir = resolve(rootDir, 'integrations/figma');
const distDir = resolve(figmaDir, 'dist');
const fixtureDir = resolve(distDir, 'batch-fixtures');

const contents = new Map(await Promise.all([
  ['/bundle.js', resolve(distDir, 'main.js')],
  ['/ui.html', resolve(distDir, 'ui.html')],
  ['/sample.png', resolve(rootDir, 'tests/fixtures/sample.png')],
].map(async ([route, filePath]) => [route, await readFile(filePath)])));

const { outputFiles } = await build({
  stdin: {
    contents: "export * from './host.mjs';",
    resolveDir: resolve(figmaDir, 'test'),
  },
  bundle: true,
  write: false,
  format: 'esm',
});
contents.set('/host.mjs', Buffer.from(outputFiles[0].contents));

const pageHtml = `<!doctype html><meta charset="utf-8">
<iframe id="relay" src="/relay.html" hidden></iframe>
<iframe id="plugin" title="Plugin" width="440" height="620" style="border: 0"></iframe>
<script type="module">
import { mockHost } from '/host.mjs';
const binary = new Uint8Array(await (await fetch('/sample.png')).arrayBuffer());
const frame = document.querySelector('#plugin');
const relay = document.querySelector('#relay');
if (!relay.contentWindow.relay) await new Promise(resolve => relay.addEventListener('load', resolve, { once: true }));
const host = mockHost({
  imageBytes: binary,
  send: message => relay.contentWindow.relay(frame.contentWindow, message),
});
const settings = new Map();
host.api.clientStorage = {
  getAsync: async key => settings.get(key),
  setAsync: async (key, value) => settings.set(key, value),
};
host.api.ui.resize = (width, height) => {
  frame.width = width;
  frame.height = height;
};
window.figma = host.api;
window.__html__ = '';
window.host = host;
await new Promise(resolve => {
  const script = document.createElement('script');
  script.src = '/bundle.js';
  script.onload = resolve;
  document.head.append(script);
});
window.addEventListener('message', evt => {
  const payload = evt.data?.pluginMessage;
  if (evt.source === frame.contentWindow && payload) {
    figma.ui.onmessage(payload);
  }
});
frame.src = '/ui.html';
</script>`;

const server = createServer((req, res) => {
  if (req.url === '/') return res.setHeader('content-type', 'text/html').end(pageHtml);
  if (req.url === '/relay.html') {
    return res.setHeader('content-type', 'text/html').end(
      '<script>function relay(target, payload) { target.postMessage({ pluginMessage: payload }, "*"); }</script>',
    );
  }
  const body = contents.get(req.url);
  if (!body) return res.writeHead(404).end();
  res.setHeader(
    'content-type',
    req.url.endsWith('.html') ? 'text/html' : req.url.endsWith('.png') ? 'image/png' : 'application/javascript',
  ).end(body);
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
  browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 520, height: 700 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  await page.goto('http://127.0.0.1:' + server.address().port);
  const ui = page.frameLocator('#plugin');

  // Verify idle state preserves single-file workspace
  await ui.locator('#resize-grip:enabled').waitFor();
  assert.ok(await ui.locator('#workspace').isVisible());
  assert.ok(await ui.locator('#batch-panel').isHidden());

  // Switch to Batch route
  await ui.locator('#batch-toggle').click();
  await ui.locator('#batch-panel').waitFor({ state: 'visible' });

  // 1. Load Scenario A (6 cards same day)
  await ui.locator('#batch-file').setInputFiles(resolve(fixtureDir, 'A-6-cards-same-day.kartobatch'));
  await ui.locator('#batch-preview-box').waitFor({ state: 'visible' });
  assert.equal(await ui.locator('#batch-grouping').inputValue(), 'calendar');
  assert.match(await ui.locator('#batch-project-info').textContent(), /Новый файл/);
  assert.match(await ui.locator('#batch-plan-info').textContent(), /К импорту: 6 · новых: 6/);
  assert.ok(await ui.locator('#batch-run').isDisabled());

  // Bind and run
  await ui.locator('#batch-bind-confirm').check();
  assert.ok(await ui.locator('#batch-run').isEnabled());
  await ui.locator('#batch-run').click();

  await ui.locator('#batch-summary-box').waitFor({ state: 'visible' });
  assert.match(await ui.locator('#batch-summary-text').textContent(), /Импортировано: 6 · Пропущено: 0 · Ошибок: 0 · Фреймов: 6/);
  const calCheck = await page.evaluate(() => {
    const p = host.api.currentPage;
    const months = p.children.filter(c => c.type === 'SECTION');
    const weeks = months.flatMap(m => m.children.filter(c => c.type === 'SECTION'));
    const days = weeks.flatMap(w => w.children.filter(c => c.type === 'SECTION'));
    return {
      pageCount: host.api.root.children.length,
      monthNames: months.map(m => m.name),
      monthOrigin: months[0] ? { x: months[0].x, y: months[0].y } : null,
      weekNames: weeks.map(w => w.name),
      dayNames: days.map(d => d.name),
    };
  });
  assert.equal(calCheck.pageCount, 1);
  assert.deepEqual(calCheck.monthNames, ['Март']);
  assert.ok(calCheck.monthOrigin.x < 0 && calCheck.monthOrigin.y < 0);
  assert.ok(calCheck.weekNames.length >= 1);
  assert.ok(calCheck.dayNames.every(n => /^\d{2}\.\d{2}\.\d{2}$/.test(n)));

  // 2. Load Scenario F (re-export with newer timestamp, identical design content -> 0 duplicates, zero-import report available)
  const nodesBeforeF = await page.evaluate(() => host.stats.creates);
  await ui.locator('#batch-file').setInputFiles(resolve(fixtureDir, 'F-reimport-new-export-timestamp.kartobatch'));
  await ui.locator('#batch-plan-info').filter({ hasText: 'пропуск дубликатов: 6' }).waitFor();
  assert.ok(await ui.locator('#batch-run').isDisabled());
  await ui.locator('#batch-summary-box').waitFor({ state: 'visible' });
  await ui.locator('#batch-copy-report').click();
  await ui.locator('#batch-report-status').filter({ hasText: 'скопирован' }).waitFor();
  const zeroImportDupReport = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  assert.equal(zeroImportDupReport.counts.imported, 0);
  assert.equal(zeroImportDupReport.counts.skippedDuplicate, 6);
  assert.equal(zeroImportDupReport.counts.skippedExisting, 0);
  assert.ok(zeroImportDupReport.documents.every(d => d.outcome === 'skipped' && d.reason === 'exact-duplicate'));
  assert.equal(await page.evaluate(() => host.stats.creates), nodesBeforeF);

  // 3. Load Scenario G (2 unchanged + 2 modified + 2 new): first check skip-existing distinguishes reasons
  await ui.locator('#batch-file').setInputFiles(resolve(fixtureDir, 'G-mixed-revisions.kartobatch'));
  await ui.locator('#batch-policy').selectOption('skip-existing');
  await ui.locator('#batch-plan-info').filter({ hasText: 'пропуск существующих: 2' }).waitFor();
  await ui.locator('#batch-policy').selectOption('keep-new-revision');
  await ui.locator('#batch-plan-info').filter({ hasText: 'новых: 2 · новых ревизий: 2 · пропуск дубликатов: 2' }).waitFor();
  await ui.locator('#batch-run').click();
  await ui.locator('#batch-summary-text').filter({ hasText: 'Импортировано: 4 · Пропущено: 2 · Ошибок: 0 · Фреймов: 4' }).waitFor();

  // Verify JSON report copy and download
  await ui.locator('#batch-copy-report').click();
  await ui.locator('#batch-report-status').filter({ hasText: 'скопирован' }).waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const parsedReport = JSON.parse(copied);
  assert.equal(parsedReport.counts.imported, 4);
  assert.equal(parsedReport.counts.skipped, 2);

  const dlPromise = page.waitForEvent('download');
  await ui.locator('#batch-download-report').click();
  const dl = await dlPromise;
  assert.match(dl.suggestedFilename(), /^kartochnaya-batch-.*\.json$/);

  // 4. Load Scenario H (other project -> mismatch blocked)
  await ui.locator('#batch-file').setInputFiles(resolve(fixtureDir, 'H-other-project.kartobatch'));
  await ui.locator('#batch-binding-warning').filter({ hasText: 'Импорт заблокирован' }).waitFor();
  assert.ok(await ui.locator('#batch-run').isDisabled());

  // 5. Load Scenario I (corrupt container -> rejected cleanly)
  const nodesBeforeCorrupt = await page.evaluate(() => host.stats.creates);
  await ui.locator('#batch-file').setInputFiles(resolve(fixtureDir, 'I-corrupt-container.kartobatch'));
  await ui.locator('#status[data-error]').filter({ hasText: 'ZIP' }).waitFor();
  assert.equal(await page.evaluate(() => host.stats.creates), nodesBeforeCorrupt);

  // Return to single-file workspace
  await ui.locator('#batch-toggle').click();
  await ui.locator('#workspace').waitFor({ state: 'visible' });
  // Start with a fresh host and exercise the real UI → sandbox lookahead.
  await page.reload();
  await ui.locator('#resize-grip:enabled').waitFor();
  await ui.locator('#batch-toggle').click();
  for (const [file, count] of [['C-months-and-years', 6], ['B-12-docs-3-weeks', 12], ['A-6-cards-same-day', 6]]) {
    await ui.locator('#batch-file').setInputFiles(resolve(fixtureDir, file + '.kartobatch'));
    await ui.locator('#batch-plan-info').filter({ hasText: 'К импорту: ' + count }).waitFor();
    if (file.startsWith('C-')) await ui.locator('#batch-bind-confirm').check();
    await ui.locator('#batch-run').click();
    await ui.locator('#batch-summary-text').filter({
      hasText: 'Импортировано: ' + count + ' · Пропущено: 0 · Ошибок: 0',
    }).waitFor();
  }
  const marchDays = await page.evaluate(() => host.api.currentPage.children
    .flatMap(month => month.children)
    .flatMap(week => week.children)
    .filter(day => day.name === '10.03.26')
    .map(day => day.children.map(card => card.name)));
  assert.deepEqual(marchDays, [['Недельная B6'], Array.from({ length: 6 }, (_, i) => 'Карточка A' + (i + 1))]);
  assert.deepEqual(errors, []);
  console.log('C7a Chromium batch UI integration: all 6 end-to-end scenarios passed');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
