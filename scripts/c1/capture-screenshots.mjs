import { createRequire } from 'node:module';
import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, extname } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test');

const outDir = resolve('docs/drive-cloud-storage/c1-screenshots');
await mkdir(outDir, { recursive: true });
const zipBytes = await readFile(resolve('dist/c1-acceptance-sample.zip'));

const distDir = resolve('dist');
const mimeTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const clean = (req.url || '/').split('?')[0];
  const file = resolve(distDir, clean === '/' ? 'kartochnaya.html' : clean.replace(/^\/+/, ''));
  if (!file.startsWith(distDir)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': mimeTypes[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});

await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}/`;

const launchOptions = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
  : {};
const browser = await chromium.launch(launchOptions);

try {
  // Desktop 1280x720 screenshots
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'ru-RU', serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.locator('#homeScreen').waitFor({ state: 'visible' });
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await page.locator('#zipRestore').click();
  await page.locator('#zipInput').setInputFiles({ name: 'c1-acceptance-sample.zip', mimeType: 'application/zip', buffer: zipBytes });
  await page.locator('#zipConfirm').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('#zipConfirm')?.disabled);

  await page.screenshot({ path: resolve(outDir, '01-desktop-restore-dialog.png') });

  await page.locator('[name=zipRestoreMode][value=selective]').check();
  await page.locator('#zipSelectivePanel').waitFor({ state: 'visible' });
  await page.locator('[data-selective-project="acc-proj-b"]').uncheck();
  await page.locator('[data-selective-project="acc-proj-empty"]').uncheck();
  await page.locator('[name="zipSelectiveResources"][value="needed"]').check();
  await page.locator('[name="zipSelectiveFonts"][value="needed"]').check();
  await page.locator('#zipSelectivePreview').scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(outDir, '02-desktop-selective-options.png') });

  await page.locator('#zipConfirm').click();
  await page.waitForFunction(() => (document.querySelector('#zipStatus')?.textContent || '').includes('Транзакция завершена'));
  await page.locator('#zipCancel').click();
  await page.locator('[data-home-nav=workspace]').click();
  await page.locator('[data-docid]').first().waitFor({ state: 'visible' });
  await page.screenshot({ path: resolve(outDir, '03-desktop-restored-library.png') });
  await context.close();

  // Mobile 390x844 screenshot
  const mobCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ru-RU', serviceWorkers: 'block' });
  const mobPage = await mobCtx.newPage();
  await mobPage.goto(baseUrl);
  await mobPage.locator('#homeScreen').waitFor({ state: 'visible' });
  await mobPage.locator('[data-home-nav=data]').click();
  await mobPage.locator('#zipStorage').click();
  await mobPage.locator('#zipRestore').click();
  await mobPage.locator('#zipInput').setInputFiles({ name: 'c1-acceptance-sample.zip', mimeType: 'application/zip', buffer: zipBytes });
  await mobPage.waitForFunction(() => !document.querySelector('#zipConfirm')?.disabled);
  await mobPage.locator('[name=zipRestoreMode][value=selective]').check();
  await mobPage.locator('#zipSelectivePanel').waitFor({ state: 'visible' });
  await mobPage.screenshot({ path: resolve(outDir, '04-mobile-selective-dialog.png') });
  await mobCtx.close();

  console.log('Saved 4 screenshots in', outDir);
} finally {
  await browser.close();
  server.close();
}
