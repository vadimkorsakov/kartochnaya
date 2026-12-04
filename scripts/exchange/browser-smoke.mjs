import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, expect } from '@playwright/test';
import { encodeExchange } from '../../src/exchange/index.mjs';
import { figmaFixture, fromF0Fixture } from './fixtures.mjs';
import { writeHarness } from './harness.mjs';

const directory = await mkdtemp(join(tmpdir(), 'kartochnaya-exchange-'));
await writeHarness(directory);
const encoded = encodeExchange(fromF0Fixture(figmaFixture('desktop')));
const payload = { name: 'desktop.kartofx', mimeType: 'application/zip', buffer: Buffer.from(encoded.bytes) };
const routes = new Map([
  ['/pwa/harness.html', 'text/html; charset=utf-8'],
  ['/pwa/sw.js', 'text/javascript; charset=utf-8'],
  ['/pwa/manifest.webmanifest', 'application/manifest+json'],
]);
const server = createServer(async (request, response) => {
  const type = routes.get(request.url);
  if (!type) return response.writeHead(404).end();
  try {
    const contents = await readFile(join(directory, request.url));
    response.writeHead(200, { 'Content-Type': type }).end(contents);
  } catch {
    response.destroy();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;

async function exercise(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error));
  const file = page.locator('#package');
  const output = page.locator('#result');
  const button = page.locator('#download');
  await file.setInputFiles(payload);
  await expect(output).toContainText('f0.facets-omitted');
  const accepted = JSON.parse(await output.textContent());
  assert.equal(accepted.usage.nodes, 8);
  assert.equal(accepted.usage.imageReferences, 2);
  assert.deepEqual(accepted.manifest, encoded.manifest);
  await expect(button).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  assert.equal(download.suggestedFilename(), 'repacked.kartofx');
  assert.deepEqual(await readFile(await download.path()), payload.buffer);
  await file.setInputFiles({ ...payload, buffer: Buffer.from('not an exchange ZIP') });
  await expect(output).toContainText('zip.end');
  await expect(button).toBeDisabled();
  assert.deepEqual(errors, []);
}

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const engines = [
  ['Chromium', chromium, executablePath ? { executablePath } : {}],
  ['Firefox', firefox, {}],
];
try {
  const outcomes = await Promise.allSettled(engines.map(async ([name, engine, options]) => {
    const browser = await engine.launch(options);
    try {
      const standalone = await browser.newContext({ acceptDownloads: true });
      const local = await standalone.newPage();
      await local.goto(pathToFileURL(join(directory, 'harness.html')).href);
      await exercise(local);
      await standalone.close();

      const pwa = await browser.newContext({ acceptDownloads: true });
      const offline = await pwa.newPage();
      await offline.goto(base + '/pwa/harness.html');
      await offline.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
      await pwa.setOffline(true);
      await offline.reload();
      await exercise(offline);
      console.log(name + ' ' + browser.version() + ' · file:// and offline service worker · File, Blob, byte parity, diagnostics OK');
    } finally {
      await browser.close();
    }
  }));
  const failures = outcomes.filter(outcome => outcome.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(failure => failure.reason), 'Browser exchange smoke failed');
} finally {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await rm(directory, { recursive: true, force: true });
}
