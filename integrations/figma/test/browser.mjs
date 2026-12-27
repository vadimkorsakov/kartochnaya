import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { photos } from './photo-layouts.mjs';
import { sha256Hex } from '../../../src/exchange/sha256.mjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';

const file = name => fileURLToPath(new URL('../dist/fixtures/' + name + '.kartofx', import.meta.url));
const productionPreview = process.argv.includes('--preview-production');
const bundleDir = productionPreview ? '../dist-no-qa/' : '../dist/';
const contents = new Map(await Promise.all([
  ['/bundle.js', new URL(bundleDir + 'main.js', import.meta.url)],
  ['/ui.html', new URL(bundleDir + 'ui.html', import.meta.url)],
  ['/sample.png', new URL('../../../tests/fixtures/sample.png', import.meta.url)],
  ...photos.map(name => ['/photos/' + name, new URL('photos/' + name, import.meta.url)]),
].map(async ([route, path]) => [route, await readFile(path)])));
const { outputFiles } = await build({
  stdin: { contents: "export * from './host.mjs'; export * from './photo-layouts.mjs';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)) }, bundle: true, write: false, format: 'esm',
});
contents.set('/host.mjs', Buffer.from(outputFiles[0].contents));
const pageHtml = `<!doctype html><meta charset=utf-8>
<iframe id="relay" src="/relay.html" hidden></iframe>
<iframe id="plugin" title="Plugin" width="390" height="520" style="border: 0"></iframe>
<script type="module">
import { mockHost, makePhotoLayouts, photos } from '/host.mjs';
const binary = new Uint8Array(await (await fetch('/sample.png')).arrayBuffer());
const frame = document.querySelector('#plugin');
const relay = document.querySelector('#relay');
if (!relay.contentWindow.relay) await new Promise(resolve => relay.addEventListener('load', resolve, {once:true}));
const events = [], sent = [], sizes = new WeakMap(), resizeCalls = [];
window.resizeCalls = resizeCalls;
window.makeNativePhotos = () => makePhotoLayouts(host.api, async name => {
  const dimensions = [[448,384],[512,342],[499,332],[441,377],[512,342],[512,342],[384,256],[384,329],[384,329],[512,342],[240,160]];
  const [width,height] = dimensions[photos.indexOf(name)];
  const bytes = new Uint8Array(await (await fetch('/photos/' + name)).arrayBuffer());
  sizes.set(bytes, { width, height });
  return bytes;
});
const host = mockHost({ imageBytes: binary, imageDimensions: bytes => sizes.get(bytes), send: message => {
  events.push({ ...message, bytes: message.bytes?.length });
  if (window.holdBenchmark && message.kind === 'sha-benchmark-result') { window.heldBenchmark = message; return; }
  if (window.pauseRaster && message.kind === 'raster-offer') return;
  if (window.dropAck && message.kind === 'ack') { window.dropAck = false; return; }
  relay.contentWindow.relay(frame.contentWindow, message);
}});
const settings = new Map();
host.api.clientStorage = { getAsync: async key => settings.get(key), setAsync: async (key, value) => settings.set(key, value) };
host.api.ui.resize = (width, height) => {
  resizeCalls.push([width, height]);
  frame.width = width;
  frame.height = height;
};
window.qaSettings = settings;
window.figma = host.api;
const available = host.api.listAvailableFontsAsync;
host.api.listAvailableFontsAsync = async () => [
  ...await available(),
  ...(window.offerRoboto ? ['Regular', 'Bold', 'Italic'].map(style => ({ fontName: { family: 'Roboto', style } })) : []),
];
window.__html__ = '';
window.host = host;
window.events = events;
window.sent = sent;
await new Promise(resolve => {
  const script = document.createElement('script');
  script.src = '/bundle.js';
  script.onload = resolve;
  document.head.append(script);
});
window.addEventListener('message', evt => {
  const payload = evt.data?.pluginMessage;
  if (evt.source === frame.contentWindow && payload) {
    sent.push({ ...payload, bytes: payload.bytes?.length });
    figma.ui.onmessage(payload);
    if (payload.kind === 'cancel' && window.heldBenchmark) {
      relay.contentWindow.relay(frame.contentWindow, window.heldBenchmark);
      window.heldBenchmark = undefined;
    }
  }
});
frame.src = '/ui.html';
</script>`;
const server = createServer((req, res) => {
  if (req.url === '/') return res.setHeader('content-type', 'text/html').end(pageHtml);
  if (req.url === '/relay.html') return res.setHeader('content-type', 'text/html').end(
    '<script>function relay(target, payload) { target.postMessage({pluginMessage: payload}, "*"); }</script>');
  const body = contents.get(req.url);
  if (!body) return res.writeHead(404).end();
  res.setHeader('content-type', req.url.endsWith('.html') ? 'text/html' :
    req.url.endsWith('.png') ? 'image/png' : 'application/javascript').end(body);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
  browser = await chromium.launch({ executablePath });
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 430, height: 660 } });
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + server.address().port);
  if (productionPreview) await captureProduction(page, errors);
  else await verifyExchange(page, errors);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}

async function captureProduction(page, errors) {
  const ui = page.frameLocator('#plugin');
  const output = new URL('../../../test-results/figma-round-trip-evidence/renders/', import.meta.url);
  await mkdir(output, { recursive: true });
  const capture = name => page.locator('#plugin').screenshot({ path: fileURLToPath(new URL(name + '.png', output)) });
  await ui.locator('#resize-grip:enabled').waitFor();
  assert.match(await ui.locator('#build-info').textContent(), /Production$/);
  assert.equal(await ui.locator('#dev').count(), 0);
  await page.setViewportSize({ width: 820, height: 660 });
  for (const [preset, width, height] of [['compact', 360, 440], ['wide', 780, 620], ['standard', 420, 570]]) {
    await ui.locator('#window-preset').selectOption(preset);
    await page.waitForFunction(([w, h]) => {
      const { width, height } = document.querySelector('#plugin');
      return Number(width) === w && Number(height) === h;
    }, [width, height]);
    await assertIdleLayout(ui);
    await capture('F7-F9-window-' + preset);
  }
  const data = await readFile(file('minimal'));
  await ui.locator('#file').evaluate((input, bytes) => {
    const file = new File([Uint8Array.from(bytes)], 'minimal.kartofx');
    const read = file.arrayBuffer.bind(file);
    const wait = new Promise(resolve => { input.releaseRead = resolve; });
    file.arrayBuffer = async () => { await wait; return read(); };
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  }, [...data]);
  await ui.locator('#status:visible').filter({ hasText: 'Чтение пакета' }).waitFor();
  assert.ok(await ui.locator('#progress').isVisible());
  await ui.locator('#file').evaluate(input => input.releaseRead());
  await ui.locator('#status').filter({ hasText: 'Подтвердите импорт' }).waitFor();
  await capture('F9-preview-import');
  await ui.locator('#cancel').click();
  await ui.locator('#status').filter({ hasText: 'Операция отменена' }).waitFor();
  await page.evaluate(() => {
    const frames = ['Обложка', 'Материалы', 'Контакты'].map((name, index) => {
      const frame = host.api.createFrame();
      frame.name = name;
      frame.resize(420 + 40 * index, 320 + 20 * index);
      return frame;
    });
    host.select(frames);
  });
  await ui.locator('#exportMode').selectOption('series');
  await ui.locator('#exportSeriesName').fill('Карточки');
  await capture('F9-preview-export');
  await ui.locator('#tools-toggle').click();
  await capture('QA-12-production-diagnostics');
  assert.deepEqual(errors, []);
}

async function assertIdleLayout(ui) {
  const workspace = ui.locator('#workspace');
  assert.equal(await ui.locator('#status').textContent(), '');
  assert.ok(await ui.locator('footer').isHidden());
  assert.equal(await workspace.evaluate(el => el.getBoundingClientRect().bottom), await workspace.evaluate(() => innerHeight));
  assert.deepEqual(await ui.locator('#resize-grip').evaluate(el => {
    const { bottom, right, left } = el.getBoundingClientRect();
    const { cursor, backgroundColor, borderRightWidth } = getComputedStyle(el);
    return [bottom === innerHeight, right === innerWidth, left >= document.querySelector('#workspace').getBoundingClientRect().right,
      cursor, backgroundColor, borderRightWidth];
  }), [true, true, true, 'nwse-resize', 'rgba(0, 0, 0, 0)', '0px']);
}

async function verifyExchange(page, errors) {
  const ui = page.frameLocator('#plugin');
  const wait = text => ui.locator('#status').filter({ hasText: text }).waitFor();
  const showImport = async () => {
    if (await ui.locator('#workspace').isHidden()) await ui.locator('#tools-toggle').click();
    await ui.locator('#import-panel').waitFor();
  };
  const showExport = async () => {
    await showImport();
    await ui.locator('#export-panel').waitFor();
  };
  const choose = async name => { await showImport(); await ui.locator('#file').setInputFiles(file(name)); };
  const apply = ui.getByRole('button', { name: 'Импортировать', exact: true });
  const metrics = [], scenarios = [];
  await ui.locator('#resize-grip:enabled').waitFor();
  await assertIdleLayout(ui);
  assert.match(await ui.locator('#build-info').textContent(), /v1\.0\.0 · (?:[a-f0-9]{40}|local\/unknown) · QA/);
  await page.setViewportSize({ width: 315, height: 390 });
  await page.locator('#plugin').evaluate(iframe => { iframe.width = '295'; iframe.height = '365'; });
  assert.equal(await ui.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.ok(await apply.isVisible());
  await page.setViewportSize({ width: 430, height: 660 });
  await page.locator('#plugin').evaluate(iframe => { iframe.width = '390'; iframe.height = '520'; });
  await ui.locator('#file').focus();
  assert.ok(await ui.locator('#file').evaluate(el => el === document.activeElement));
  await ui.locator('#file').evaluate(input => {
    const file = new File(['x'], 'large.kartofx');
    Object.defineProperty(file, 'size', { value: 24 * 1024 ** 2 + 1 });
    file.arrayBuffer = () => { throw new Error('size guard did not run first'); };
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  });
  await wait('лимит 24 МиБ');
  assert.ok(await ui.locator('#status[data-error]').isVisible());
  assert.ok(await ui.locator('#progress').isHidden());
  assert.equal(await page.evaluate(() => host.stats.creates), 0);
  scenarios.push('File.size checked before read');
  await ui.locator('#window-preset').selectOption('wide');
  await page.waitForFunction(() => window.qaSettings.get('kartochnaya-window-size-v1')?.width === 780);
  await ui.locator('#window-preset').selectOption('wide');
  assert.deepEqual(await page.evaluate(() => resizeCalls), [[780, 620]]);
  await ui.locator('#tools-toggle').click();
  await ui.locator('#copy-sha').waitFor();
  await ui.locator('#tools-toggle').click();
  const data = await readFile(file('minimal'));
  await ui.locator('#export-panel').evaluate((target, bytes) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([Uint8Array.from(bytes)],'drop.kartofx'));
    target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}));
  }, [...data]);
  await wait('Подтвердите импорт');
  await ui.locator('#window-preset').selectOption('compact');
  await page.waitForFunction(() => window.qaSettings.get('kartochnaya-window-size-v1')?.height === 440);
  assert.deepEqual(await page.evaluate(() => resizeCalls), [[780, 620], [360, 440]]);
  await ui.locator('#tools-toggle').click();
  await ui.locator('#tools-toggle').click();
  assert.ok(await apply.isEnabled());
  await ui.locator('#cancel').click();
  await wait('Операция отменена');
  scenarios.push('workspace-wide drop and review preserved across resize and diagnostics');
  await page.setViewportSize({ width: 1000, height: 850 });
  const grip = ui.locator('#resize-grip');
  const corner = await grip.boundingBox();
  assert.ok(corner);
  const x = corner.x + corner.width / 2, y = corner.y + corner.height / 2;
  const beforeDrag = await page.evaluate(() => resizeCalls.length);
  await grip.evaluate(el => {
    el.addEventListener('pointerdown', event => { el.dataset.testPointer = String(event.pointerId); }, { once: true });
  });
  await page.mouse.move(x, y); await page.mouse.down();
  for (const [dx, dy] of [[15, 13], [49, 37], [87, 73], [129, 106]]) {
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.waitForFunction(([w,h]) => resizeCalls.some(([x,y]) => x === w && y === h), [360 + dx, 440 + dy]);
    if (dx === 15) await grip.evaluate(el => el.releasePointerCapture(Number(el.dataset.testPointer)));
  }
  await page.mouse.up();
  await page.waitForFunction(() => window.qaSettings.get('kartochnaya-window-size-v1')?.width === 489);
  assert.deepEqual(await page.evaluate(() => resizeCalls.at(-1)), [489, 546]);
  assert.ok(await page.evaluate(n => resizeCalls.length > n + 2, beforeDrag));
  assert.equal(await grip.getAttribute('data-resizing'), null);
  await grip.focus(); await grip.press('Shift+ArrowLeft');
  await page.waitForFunction(() => window.qaSettings.get('kartochnaya-window-size-v1')?.width === 457);
  scenarios.push('continuous two-axis iframe resize and keyboard resize with arbitrary size persisted');

  await choose('invalid-crc');
  await wait('Пакет повреждён');
  await choose('bad-idat');
  await wait('декодировать пиксели');
  assert.equal(await page.evaluate(() => host.stats.creates), 0);
  scenarios.push('CRC and real Chromium image decoding');

  await choose('png-jpeg');
  await wait('Подтвердите импорт');
  assert.equal(await page.evaluate(() => host.stats.creates), 0);
  await apply.click();
  await wait('Создано фреймов: 1');
  assert.equal(await page.evaluate(() => host.stats.imageCalls), 2);
  scenarios.push('valid PNG and JPEG, progress, explicit confirmation');

  await choose('missing-font');
  await wait('Укажите замену');
  assert.ok(await apply.isDisabled());
  for (const style of ['Bold', 'Italic']) {
    const from = 'F2 Acceptance Missing Face / ' + style;
    await ui.getByRole('searchbox', { name: 'Поиск замены для ' + from, exact: true }).fill('Inter ' + style);
    await ui.getByRole('combobox', { name: from, exact: true }).selectOption({ label: 'Inter / ' + style });
  }
  await wait('Подтвердите импорт');
  await assert.doesNotReject(() => ui.locator('#accept:checked').waitFor());
  assert.equal(await apply.isEnabled(), true);
  await ui.locator('#accept').uncheck();
  assert.ok(await apply.isDisabled());
  await ui.locator('#accept').check();
  await apply.click();
  await wait('Создано фреймов: 1');
  scenarios.push('per-face mapping, warning acknowledgement');

  await page.evaluate(() => { window.offerRoboto = true; });
  await choose('missing-font');
  await wait('Подтвердите импорт');
  assert.match(await ui.locator('#diagnostics').textContent(), /Roboto \/ Bold/);
  assert.match(await ui.locator('#diagnostics').textContent(), /Roboto \/ Italic/);
  await ui.getByRole('checkbox').check();
  assert.equal(await apply.isEnabled(), true);
  await apply.click();
  await wait('Создано фреймов: 1');
  assert.equal(await page.evaluate(() => host.api.currentPage.children.at(-1).children[0].getRangeFontName(9, 15).family), 'Roboto');
  scenarios.push('automatic verified fallback without a second check');

  await choose('minimal');
  await wait('Подтвердите импорт');
  await choose('10-layers');
  await wait('Подтвердите импорт');
  assert.match(await ui.locator('#inventory').textContent(), /Слои: 10/);
  await ui.getByRole('button', { name: 'Отменить' }).click();
  await wait('Операция отменена');
  await page.evaluate(() => { window.dropAck = true; });
  await choose('minimal');
  await wait('Передача пакета');
  await ui.getByRole('button', { name: 'Отменить' }).click();
  await wait('Операция отменена');
  scenarios.push('switch package and cancel after a lost ACK');

  await ui.locator('#tools-toggle').click();
  await ui.getByText('Проверки разработчика', { exact: true }).click();
  await ui.locator('#fault').selectOption('first');
  await choose('10-layers');
  await wait('Подтвердите импорт');
  const count = await page.evaluate(() => host.api.currentPage.children.length);
  await apply.evaluate(el => { el.click(); el.click(); });
  await wait('тестовый сбой');
  assert.equal(await page.evaluate(() => host.api.currentPage.children.length), count);
  await ui.locator('#tools-toggle').click();
  await ui.locator('#fault').selectOption('');
  await choose('10-layers');
  await wait('Подтвердите импорт');
  await apply.click();
  await wait('Создано фреймов: 1');
  assert.equal(await page.evaluate(() => host.api.currentPage.children.length), count + 1);
  scenarios.push('rollback, duplicate click and retry');

  await page.evaluate(() => host.select([host.api.currentPage.children.at(-1)]));
  await showExport();
  await ui.getByRole('button', { name: 'Подготовить .kartofx' }).click();
  await wait('Файл готов');
  const packagePromise = page.waitForEvent('download');
  await ui.getByRole('button', { name: 'Скачать .kartofx', exact: true }).click();
  const packageDownload = await packagePromise;
  assert.equal(packageDownload.suggestedFilename(), 'Холст.kartofx');
  const payload = await readFile(await packageDownload.path());
  assert.equal(decodeExchange(new Uint8Array(payload)).usage.nodes, 10);
  await ui.getByRole('button', { name: 'Подготовить PNG' }).click();
  await wait('Файл готов');
  const pngPromise = page.waitForEvent('download');
  await ui.getByRole('button', { name: 'Скачать PNG', exact: true }).click();
  assert.deepEqual(await readFile(await (await pngPromise).path()), contents.get('/sample.png'));
  await page.evaluate(() => {
    const first = host.api.createFrame(), second = host.api.createFrame();
    first.name = 'Первый';
    second.name = 'Второй';
    second.resize(140, 180);
    host.select([second, first]);
  });
  await ui.locator('#exportMode').selectOption('series');
  assert.match(await ui.locator('#exportFrames li').first().textContent(), /^Первый/);
  await ui.getByRole('button', { name: 'Второй выше' }).click();
  await ui.locator('#exportSeriesName').fill('Серия из выбранных фреймов');
  await ui.locator('#export').click();
  await wait('Файл готов');
  const seriesPromise = page.waitForEvent('download');
  await ui.getByRole('button', { name: 'Скачать .kartofx', exact: true }).click();
  const seriesFile = await seriesPromise;
  assert.equal(seriesFile.suggestedFilename(), 'Серия из выбранных фреймов.kartofx');
  const seriesPayload = await readFile(await seriesFile.path());
  const [series] = decodeExchange(new Uint8Array(seriesPayload)).value.documents;
  assert.equal(series.name, 'Серия из выбранных фреймов');
  assert.deepEqual(series.slides.map(slide => slide.name), ['Второй', 'Первый']);
  await page.evaluate(() => host.select([]));
  await ui.locator('#exportSelectionHelp').waitFor({ state: 'visible' });
  assert.ok(await ui.locator('#export').isDisabled());
  assert.ok(await ui.locator('#download').isHidden());
  scenarios.push('real downloads, explicit frame order and no stale download on context');

  await page.evaluate(() => {
    const frame = host.api.createFrame(), inner = host.api.createFrame(), rect = host.api.createRectangle();
    frame.name = 'Кадр ' + '🎨'.repeat(250);
    inner.name = 'Вложение ' + '🎨'.repeat(250);
    frame.appendChild(inner);
    inner.appendChild(rect);
    rect.x = inner.width - 4;
    host.select([frame]);
  });
  await ui.locator('#export').click();
  await wait('Файл готов');
  assert.ok(await ui.locator('#download').isDisabled());
  await ui.locator('#export-consent input').check();
  assert.ok(await ui.locator('#download').isEnabled());
  const confirmed = page.waitForEvent('download');
  await ui.locator('#download').click();
  const confirmedDownload = await confirmed;
  assert.ok(confirmedDownload.suggestedFilename().length <= 108);
  assert.ok(confirmedDownload.suggestedFilename().isWellFormed());
  const confirmedPayload = await readFile(await confirmedDownload.path());
  const { nodes } = decodeExchange(confirmedPayload).value.documents[0].slides[0];
  assert.ok(nodes[0].children[0].transform[0][2] > 90);
  scenarios.push('addressable simplification confirmed before downloading editable data');

  await verifyNativePhotos(page, ui, wait);
  scenarios.push('native photo posters preserve original codecs, normalize independent resources and preserve editable hierarchy');

  await verifyRasterFallbackConsent(page, ui, wait);
  scenarios.push('explicit local raster fallback consent: offer, decline, confirm, warning in archive, and hard blocker refusal');

  await page.evaluate(() => {
    const text = host.nodes.find(node => node.type === 'TEXT' && !node.removed);
    text.characters += '\nЛиния\u2028👩‍🚀';
    host.select([text]);
  });
  await ui.locator('#tools-toggle').click();
  await ui.locator('#inspect').click();
  await wait('Диагностика текстового слоя готова');
  const inspection = JSON.parse(await ui.locator('#report').textContent());
  assert.equal(inspection.uniformFont.family, 'Inter');
  assert.ok(inspection.utf16Units > 0);
  assert.deepEqual(inspection.lineBreaks.slice(-2).map(breakpoint => breakpoint.units), [[10], [8232]]);
  assert.ok(inspection.ranges.every(item => !Object.hasOwn(item, 'characters')));
  scenarios.push('read-only diagnostics for selected text');

  const beforeBenchmark = await page.evaluate(() => host.stats.creates);
  await ui.locator('#performance-mode').selectOption('short');
  const run = ui.getByRole('button', { name: 'Запустить benchmark' });
  await page.evaluate(() => { window.holdBenchmark = true; });
  await run.click();
  await page.waitForFunction(() => Boolean(window.heldBenchmark));
  await ui.getByRole('button', { name: 'Отменить' }).click();
  await wait('Операция отменена');
  assert.match(await ui.locator('#sha-report').inputValue(), /Операция отменена/);
  await page.evaluate(() => { window.holdBenchmark = false; });
  const sentBeforeBenchmark = await page.evaluate(() => sent.length);
  await ui.locator('#performance-mode').selectOption('full');
  await run.click();
  await wait('Benchmark завершён');
  const shaReport = await ui.getByRole('textbox', { name: 'Отчёт производительности' }).inputValue();
  assert.match(shaReport, /SHA-256 66d1eaa2ad16db81f230a6bdb3eb2e11743254d61354fe2648412d77bf51b7e0/);
  assert.match(shaReport, /Web Crypto=present/);
  assert.equal(shaReport.split('\n').filter(line => line.includes('медиана') && line.includes('min/max')).length, 6);
  assert.equal(shaReport.split('Целостность · SHA-256 совпал в обоих направлениях').length - 1, 3);
  assert.match(shaReport, /F6.1 Desktop · 25343 мс/);
  const pipeline = await page.evaluate(at => sent.slice(at)
    .filter(({ kind }) => kind === 'sha-benchmark' || kind === 'start')
    .map(({ kind, size, action, probeChunk, bytes }) => [kind, size, action ?? null, probeChunk ?? null, bytes ?? null]), sentBeforeBenchmark);
  const expectedSizes = [1, 8, 24].map(mib => mib * 1024 ** 2);
  assert.deepEqual(pipeline, [
    ...expectedSizes.map(size => ['sha-benchmark', size, null, null, null]),
    ...expectedSizes.map(size => ['start', size, 'probe', null, null]),
  ]);
  assert.equal(await page.evaluate(() => host.stats.creates), beforeBenchmark);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await ui.getByRole('button', { name: 'Скопировать отчёт' }).click();
  await ui.getByRole('button', { name: 'Скопировано', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), shaReport);
  scenarios.push('full host SHA and three default-profile echo runs with copy, cancel and retry');

  const fixtureMetrics = [];
  for (const [fixture, assets, total] of [['png-jpeg', 2, 3803], ['assets-8mib', 3, 8300004], ['assets-18mib', 6, 18886680]]) {
    await choose(fixture);
    await wait('Подтвердите импорт');
    await apply.click();
    await wait('Создано фреймов: 1');
    const importing = await ui.locator('#report').textContent();
    assert.match(importing, new RegExp('Host SHA-256 \\| вызовов ' + (assets + 2)));
    assert.ok(importing.includes('zip-asset | ' + assets + ' выз. | ' + total + ' Б'));
    await page.evaluate(() => host.select([host.api.currentPage.children.at(-1)]));
    await showExport();
    await ui.getByRole('button', { name: 'Подготовить .kartofx' }).click();
    await wait('Файл готов');
    const exporting = await ui.locator('#report').textContent();
    assert.match(exporting, new RegExp('Host SHA-256 \\| вызовов ' + (2 * assets + 3)));
    for (const purpose of ['asset-identity', 'zip-asset']) {
      assert.ok(exporting.includes(purpose + ' | ' + assets + ' выз. | ' + total + ' Б'));
    }
    const match = exporting.split('\n').find(line => line.startsWith('Host SHA-256'));
    assert.ok(match.endsWith('повторов по digest ' + (assets + 1)));
    const copy = await ui.locator('#sha-report').inputValue();
    assert.ok(copy.includes(importing) && copy.includes(exporting));
    fixtureMetrics.push(fixture + '\nИмпорт\n' + importing + '\nЭкспорт\n' + exporting);
  }
  const environment = 'Chromium ' + browser.version() + ', bundled iframe UI and sandbox with mock Figma host';
  await writeFile(new URL('../dist/sha-benchmark-chromium.txt', import.meta.url),
    environment + '\n' + shaReport + '\n\n' + fixtureMetrics.join('\n\n') + '\n');
  scenarios.push('small and large real import/export commands with SHA purpose and byte measurements on mock API');

  await ui.locator('#tools-toggle').click();
  const benchmark = process.env.FIGMA_TRANSPORT_BENCHMARK === '1';
  const sizes = benchmark ? [0.0625, 0.25, 1, 5, 10, 24] : [1, 4, 8, 16, 24];
  async function probeOnce(mib, chunkKiB) {
    await ui.locator('#size').selectOption(String(mib));
    await ui.locator('#chunk').selectOption(String(chunkKiB));
    await ui.getByRole('button', { name: 'Проверить', exact: true }).click();
    await wait('Передача проверена');
    const report = await ui.locator('#report').textContent();
    assert.match(report, new RegExp('Байты в каждом направлении ' + mib * 1024 ** 2));
    assert.match(report, /SHA-256 [a-f0-9]{64}/);
    assert.ok(report.includes('Порции всего ' + 2 * Math.ceil(mib * 1024 / chunkKiB) + '\n'));
    return report;
  }
  for (const mib of sizes) {
    const chunks = benchmark ? [128, 256, 512, 1024] : [mib === 8 ? 512 : 128];
    const repetitions = benchmark ? 7 : 1;
    if (benchmark) for (const chunk of chunks) await probeOnce(mib, chunk);
    for (let run = 0; run < repetitions; run++) {
      for (let at = 0; at < chunks.length; at++) {
        const chunkKiB = chunks[(run + at) % chunks.length];
        metrics.push({ mib, chunkKiB, run: run + 1, report: await probeOnce(mib, chunkKiB) });
      }
    }
  }
  assert.deepEqual(errors, []);
  await writeFile(new URL('../dist/browser-measurements.json', import.meta.url), JSON.stringify({
    environment,
    scenarios,
    metrics,
  }, null, 2) + '\n');
  console.log('F2 Chromium integration: ' + scenarios.length + ' scenarios, ' + metrics.length + ' transport samples');
}

async function verifyNativePhotos(page, ui, wait) {
  await page.evaluate(async () => host.select(await makeNativePhotos()));
  await ui.locator('#exportMode').selectOption('documents');
  await page.evaluate(() => { window.pauseRaster = true; });
  await ui.locator('#export').click();
  await page.waitForFunction(() => events.some(event => event.kind === 'raster-offer'));
  await ui.locator('#cancel').click();
  await wait('Операция отменена');
  await page.evaluate(() => { window.pauseRaster = false; });
  await ui.locator('#export').click();
  await wait('Файл готов');
  const pending = page.waitForEvent('download');
  await ui.locator('#download').click();
  const packet = await readFile(await (await pending).path());
  const { value, usage } = decodeExchange(packet);
  assert.equal(value.documents.length, 2);
  assert.equal(usage.assets, photos.length);
  assert.equal(usage.imageReferences, photos.length + 1);
  const assets = new Map(value.assets.map(asset => [asset.id, asset]));
  const walk = list => list.flatMap(node => [node, ...(node.children ? walk(node.children) : [])]);
  const nodes = value.documents.flatMap(doc => walk(doc.slides[0].nodes));
  assert.equal(nodes.filter(node => node.kind === 'text').length, 10);
  assert.equal(nodes.filter(node => node.kind === 'group').length, 4);
  assert.equal(nodes.filter(node => node.gradient).length, 2);
  const copies = nodes.filter(node => node.name === 'baseline.jpg');
  assert.equal(new Set(copies.map(node => node.image.id)).size, 1);
  assert.equal(copies[1].image.mode, 'CROP');
  assert.deepEqual(copies[1].transform.map(row => row.slice(0, 2)), [[0,-1],[1,0]]);
  for (const name of photos.filter(name => !/orientation|webp|gif/.test(name))) {
    const { image } = nodes.find(node => node.name === name);
    assert.equal(image.id, sha256Hex(contents.get('/photos/' + name)), name);
  }
  const normalized = name => PNG.sync.read(Buffer.from(assets.get(nodes.find(node => node.name === name).image.id).bytes));
  const alpha = normalized('alpha.webp');
  const rotated = normalized('orientation-6.jpg');
  assert.equal(alpha.data[3], 0);
  assert.equal(alpha.data[(100 * alpha.width + 100) * 4 + 3], 255);
  assert.deepEqual([rotated.width, rotated.height], [512,342]);
  assert.ok(rotated.data.some((value, i) => i % 4 !== 3 && value > 150));
  assert.equal(value.diagnostics.filter(d => d.code === 'export.image-normalized').length, 4);
  // The RIFF and VP8 sizes agree, but some compressed pixels are missing.
  const source = contents.get('/photos/opaque.webp');
  const corrupt = Buffer.from(source.subarray(0, -512));
  const vp8 = corrupt.indexOf('VP8 ', 12);
  assert.ok(vp8 >= 12);
  corrupt.writeUInt32LE(corrupt.length - 8, 4);
  corrupt.writeUInt32LE(source.readUInt32LE(vp8 + 4) - 512, vp8 + 4);
  await page.evaluate(raw => {
    const layer = host.nodes.find(node => node.name === 'opaque.webp');
    const invalid = Uint8Array.from(raw);
    const original = figma.getImageByHash(layer.fills[0].imageHash);
    original.getBytesAsync = async () => invalid;
  }, [...corrupt]);
  await ui.locator('#export').click();
  await wait('декодировать пиксели');
  assert.ok(await ui.locator('#download').isHidden());
  const output = new URL('../../../test-results/figma-round-trip-evidence/', import.meta.url);
  await mkdir(output, { recursive: true });
  await writeFile(new URL('native-photo-posters.kartofx', output), packet);
}

async function verifyRasterFallbackConsent(page, ui, wait) {
  const samplePng = [...contents.get('/sample.png')];
  await page.evaluate(pngBytes => {
    const frame = host.api.createFrame();
    frame.name = 'Концерт C8.2';
    frame.resize(400, 300);
    frame.fills = [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.15 }, opacity: 1 }];
    const text = host.api.createText();
    text.name = 'Заголовок';
    text.fontName = { family: 'Inter', style: 'Regular' };
    text.characters = 'LIVE 2026';
    text.textAutoResize = 'NONE';
    text.resize(260, 48);
    text.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 }, opacity: 1 }];
    frame.appendChild(text);

    const angular = host.api.createRectangle();
    angular.name = 'Пикча';
    angular.resize(160, 120);
    angular.x = 20;
    angular.y = 80;
    angular.fills = [{
      type: 'GRADIENT_ANGULAR', opacity: 1,
      gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [
        { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
        { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
      ],
    }];
    window.fallbackExportCalls = 0;
    angular.exportAsync = async () => { window.fallbackExportCalls++; return Uint8Array.from(pngBytes); };
    frame.appendChild(angular);
    host.select([frame]);
  }, samplePng);

  // 1) Initial export MUST offer fallback without rasterizing
  await ui.locator('#exportFrames').filter({ hasText: 'Концерт C8.2' }).waitFor();
  await ui.locator('#export').click();
  await wait('Требуется подтверждение локальной растеризации');
  assert.ok(await ui.locator('#export-fallback').isVisible());
  assert.match(await ui.locator('#export-fallback-list').textContent(), /Пикча/);
  assert.ok(await ui.locator('#download').isHidden());
  assert.equal(await page.evaluate(() => window.fallbackExportCalls), 0);

  // 2) Switching selection clears stale fallback prompt
  await page.evaluate(() => {
    window.savedC82Frame = host.api.currentPage.selection[0];
    host.select([]);
  });
  await ui.locator('#exportSelectionHelp').waitFor({ state: 'visible' });
  assert.ok(await ui.locator('#export-fallback').isHidden());
  await page.evaluate(() => host.select([window.savedC82Frame]));
  await ui.locator('#exportFrames').filter({ hasText: 'Концерт C8.2' }).waitFor();

  // 3) Declining cancels cleanly with zero rasterization
  await ui.locator('#export').click();
  await wait('Требуется подтверждение локальной растеризации');
  await ui.locator('#export-fallback-decline').click();
  await wait('Экспорт отменён');
  assert.ok(await ui.locator('#export-fallback').isHidden());
  assert.ok(await ui.locator('#download').isHidden());
  assert.equal(await page.evaluate(() => window.fallbackExportCalls), 0);

  // 4) Stale-edit consent check: mutate text layer in same frame after offer -> old consent rejected, 0 PNG exports, updated list shows text-loss warning
  await ui.locator('#export').click();
  await wait('Требуется подтверждение локальной растеризации');
  assert.equal(await page.evaluate(() => window.fallbackExportCalls), 0);
  await page.evaluate(pngBytes => {
    const text = host.api.currentPage.selection[0].children.find(n => n.name === 'Заголовок');
    if (!text) throw new Error('missing Заголовок in selected frame');
    text.strokes = [{ type: 'SOLID', color: { r: 1, g: 1, b: 0 }, opacity: 1 }];
    text.strokeWeight = 2;
    text.exportAsync = async () => { window.fallbackExportCalls++; return Uint8Array.from(pngBytes); };
  }, samplePng);
  await ui.locator('#export-fallback-confirm').click();
  await ui.locator('#export-fallback-list').filter({ hasText: 'Заголовок' }).waitFor();
  await wait('Требуется подтверждение локальной растеризации');
  assert.equal(await page.evaluate(() => window.fallbackExportCalls), 0, 'stale consent must not call exportAsync');
  const updatedList = await ui.locator('#export-fallback-list').textContent();
  assert.match(updatedList, /Пикча/);
  assert.match(updatedList, /Заголовок/);
  assert.match(updatedList, /утратит редактируемость текста/);

  // 5) Confirm updated full offer -> downloads .kartofx with both fallback layers and export.raster-fallback warnings
  await ui.locator('#export-fallback-confirm').click();
  await wait('Файл готов');
  assert.equal(await page.evaluate(() => window.fallbackExportCalls), 2);
  assert.ok(await ui.locator('#export-fallback').isHidden());
  const dlPromise = page.waitForEvent('download');
  await ui.locator('#download').click();
  const dlBytes = await readFile(await (await dlPromise).path());
  const decoded = decodeExchange(new Uint8Array(dlBytes)).value;
  assert.equal(decoded.documents[0].slides[0].nodes.length, 2);
  assert.equal(decoded.documents[0].slides[0].nodes[0].name, 'Заголовок');
  assert.equal(decoded.documents[0].slides[0].nodes[1].name, 'Пикча');
  assert.equal(decoded.diagnostics.filter(d => d.code === 'export.raster-fallback').length, 2);

  // 6) Subtree mutation inside candidate group already containing text (P1-1) -> old consent rejected, 0 PNG exports, fresh offer
  await page.evaluate(pngBytes => {
    const frame = host.api.createFrame();
    frame.name = 'Группа C8.2-R2';
    frame.resize(400, 300);
    frame.fills = [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.15 }, opacity: 1 }];
    const bg = host.api.createRectangle();
    bg.name = 'Фон';
    bg.resize(200, 120);
    bg.x = 20; bg.y = 20;
    bg.fills = [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.9 }, opacity: 1 }];
    const t1 = host.api.createText();
    t1.name = 'Текст 1';
    t1.fontName = { family: 'Inter', style: 'Regular' };
    t1.characters = 'Первый';
    t1.textAutoResize = 'NONE';
    t1.resize(160, 40);
    t1.x = 30; t1.y = 40;
    t1.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 }, opacity: 1 }];
    const group = host.api.group([bg, t1], frame);
    group.name = 'Полупрозрачная группа';
    group.opacity = 0.5;
    window.subtreeExportCalls = 0;
    group.exportAsync = async () => { window.subtreeExportCalls++; return Uint8Array.from(pngBytes); };
    host.select([frame]);
  }, samplePng);
  await ui.locator('#exportFrames').filter({ hasText: 'Группа C8.2-R2' }).waitFor();
  await ui.locator('#export').click();
  await wait('Требуется подтверждение локальной растеризации');
  assert.match(await ui.locator('#export-fallback-list').textContent(), /Полупрозрачная группа/);
  assert.match(await ui.locator('#export-fallback-list').textContent(), /утратит редактируемость текста/);
  assert.equal(await page.evaluate(() => window.subtreeExportCalls), 0);
  await page.evaluate(() => {
    const group = host.api.currentPage.selection[0].children[0];
    const t2 = host.api.createText();
    t2.name = 'Текст 2';
    t2.fontName = { family: 'Inter', style: 'Regular' };
    t2.characters = 'Добавлен после предложения';
    t2.textAutoResize = 'NONE';
    t2.resize(160, 40);
    t2.x = 40; t2.y = 60;
    t2.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 0 }, opacity: 1 }];
    group.appendChild(t2);
  });
  await ui.locator('#export-fallback-confirm').click();
  await wait('Требуется подтверждение локальной растеризации');
  assert.equal(await page.evaluate(() => window.subtreeExportCalls), 0, 'adding text inside candidate group must reject stale consent');
  assert.ok(await ui.locator('#download').isHidden());

  // 7) Hard blocker (blendMode MULTIPLY) must NOT show fallback UI
  await page.evaluate(() => {
    const frame = host.api.createFrame();
    frame.name = 'Блокер';
    frame.resize(200, 200);
    const bad = host.api.createRectangle();
    bad.name = 'Умножение';
    bad.blendMode = 'MULTIPLY';
    bad.fills = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 1 }];
    frame.appendChild(bad);
    host.select([frame]);
  });
  await ui.locator('#exportFrames').filter({ hasText: 'Блокер' }).waitFor();
  await ui.locator('#export').click();
  await ui.locator('#status[data-error]').waitFor();
  assert.ok(await ui.locator('#export-fallback').isHidden());
  assert.ok(await ui.locator('#download').isHidden());

  // 8) C8.2-R3: Nested [outerFrame, innerFrame] fallback consent, ABA nodechange stale-consent rejection,
  //    same-ID context clearing, single exportAsync reuse, and exportSeriesName input clearing download
  await page.evaluate(pngBytes => {
    const outer = host.api.createFrame();
    outer.name = 'Внешний R3';
    outer.resize(600, 500);
    outer.fills = [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.14 }, opacity: 1 }];

    const inner = host.api.createFrame();
    inner.name = 'Внутренний R3';
    inner.resize(300, 260);
    inner.x = 120;
    inner.y = 80;
    inner.fills = [{ type: 'SOLID', color: { r: 0.16, g: 0.18, b: 0.24 }, opacity: 1 }];
    outer.appendChild(inner);

    const ang = host.api.createRectangle();
    ang.name = 'Угловой R3';
    ang.resize(120, 90);
    ang.x = 30;
    ang.y = 40;
    ang.fills = [{
      type: 'GRADIENT_ANGULAR', opacity: 1,
      gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [
        { position: 0, color: { r: 1, g: 0.2, b: 0, a: 1 } },
        { position: 1, color: { r: 0, g: 0.4, b: 1, a: 1 } },
      ],
    }];
    window.nestedR3ExportCalls = 0;
    window.nestedR3Ang = ang;
    ang.exportAsync = async () => { window.nestedR3ExportCalls++; return Uint8Array.from(pngBytes); };
    inner.appendChild(ang);
    host.select([outer, inner]);
  }, samplePng);
  await ui.locator('#exportFrames').filter({ hasText: 'Внешний R3' }).waitFor();
  await ui.locator('#exportMode').selectOption('documents');

  // 8a) Offer -> ABA nodechange (mutate + revert) -> confirm MUST reject stale consent with 0 exportAsync and re-offer
  await ui.locator('#export').click();
  await wait('Требуется подтверждение локальной растеризации');
  assert.ok(await ui.locator('#export-fallback-confirm').isEnabled());
  assert.equal(await page.evaluate(() => window.nestedR3ExportCalls), 0);
  await page.evaluate(() => {
    const ang = window.nestedR3Ang;
    ang.x = 90;
    host.emitNodeChange([{ type: 'PROPERTY_CHANGE', id: ang.id, node: ang }]);
    ang.x = 30;
    host.emitNodeChange([{ type: 'PROPERTY_CHANGE', id: ang.id, node: ang }]);
  });
  await ui.locator('#export-fallback-confirm').click();
  await wait('Требуется подтверждение локальной растеризации');
  assert.equal(await page.evaluate(() => window.nestedR3ExportCalls), 0, 'ABA nodechange must invalidate consent with 0 exportAsync calls');

  // 8b) Same-ID context event MUST clear #export-fallback and disable confirm
  await page.evaluate(() => host.select([...host.api.currentPage.selection]));
  await ui.locator('#export-fallback').waitFor({ state: 'hidden' });
  assert.ok(await ui.locator('#export-fallback-confirm').isDisabled());

  // 8c) Fresh offer -> confirm -> downloads BOTH cards with fallback image and exportAsync called ONLY ONCE
  await ui.locator('#export').click();
  await wait('Требуется подтверждение локальной растеризации');
  await ui.locator('#export-fallback-confirm').click();
  await wait('Файл готов');
  assert.equal(await page.evaluate(() => window.nestedR3ExportCalls), 1, 'shared nested fallback scene must call exportAsync only once');
  const nestedDlPromise = page.waitForEvent('download');
  await ui.locator('#download').click();
  const nestedBytes = await readFile(await (await nestedDlPromise).path());
  const nestedDecoded = decodeExchange(new Uint8Array(nestedBytes)).value;
  assert.equal(nestedDecoded.documents.length, 2, 'must export both outer and inner cards');
  const outerInnerGrp = nestedDecoded.documents[0].slides[0].nodes.find(n => n.name === 'Внутренний R3');
  assert.ok(outerInnerGrp && outerInnerGrp.kind === 'group');
  const outerFb = outerInnerGrp.children.find(n => n.name === 'Угловой R3');
  assert.ok(outerFb && outerFb.kind === 'rect' && outerFb.image, 'outer card must have raster image on fallback layer');
  const innerFb = nestedDecoded.documents[1].slides[0].nodes.find(n => n.name === 'Угловой R3');
  assert.ok(innerFb && innerFb.kind === 'rect' && innerFb.image, 'inner card must have raster image on fallback layer');
  assert.equal(nestedDecoded.diagnostics.filter(d => d.code === 'export.raster-fallback').length, 2);

  // 8d) Typing into #exportSeriesName (input event without blur/change) clears download state
  await page.evaluate(() => {
    const f1 = host.api.createFrame(), f2 = host.api.createFrame();
    f1.name = 'Серия A';
    f2.name = 'Серия B';
    host.select([f1, f2]);
  });
  await ui.locator('#exportFrames').filter({ hasText: 'Серия A' }).waitFor();
  await ui.locator('#exportMode').selectOption('series');
  await ui.locator('#export').click();
  await wait('Файл готов');
  assert.ok(await ui.locator('#download').isVisible());
  await ui.locator('#exportSeriesName').focus();
  await ui.locator('#exportSeriesName').pressSequentially('Новая');
  assert.ok(await ui.locator('#download').isHidden(), 'input event on exportSeriesName must immediately clear download state');
}
