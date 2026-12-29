import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { zipSync, unzipSync } from 'fflate';
import { chromium } from '@playwright/test';
import { encodeExchange, EXCHANGE_FORMAT, typographyEnvelope } from '../../src/exchange/index.mjs';

const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, root));
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const out = new URL('dist/workflows-qa/', root);
await mkdir(out, { recursive: true });
const bytes = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
const hash = data => createHash('sha256').update(data).digest('hex');

function layer(id, text, y, fontSize, lineHeight, extra = {}) {
  return { id, name: id, type: 'text', x: 52, y, w: 796, h: 130, fontFamily: 'Roboto', fontSize,
    fontWeight: '400', lineHeight, text, textAlign: 'left', verticalAlign: 'top', visible: true,
    textColor: '#182141', fill: '#182141', fillType: 'solid', opacity: 100, ...extra };
}
const percent = value => ({ unit: 'percent', value });
const px = value => ({ unit: 'px', value });
const list = 'Первая строка\nВторая строка ½\nТретья строка';
const mixedText = 'Большой и малый кегль\nСмешанные начертания 2';
const chart = { id: 'QA-W4', title: 'W4. Интерлиньяж', type: 'template', width: 900, height: 980,
  background: '#f5f1e8', backgroundAlpha: 100, groups: [], elements: [
    layer('Акцидентный заголовок', 'АФИША\nВЕЧЕР\nМОСКВА', 30, 128, percent(62), { h: 285, fontWeight: '900' }),
    layer('AUTO · обычный текст', 'Тест шрифта, размера и переноса.\nКириллица, ½ и emoji 👩‍🚀.', 333, 30, 'auto'),
    layer('42 px · смешанный текст', mixedText, 455, 30, px(42), { h: 145, textRuns: [
      { start: 0, end: 7, style: { fontSize: 64, fontWeight: '700' } },
      { start: 25, end: 34, style: { fontStyle: 'italic' } },
      { start: mixedText.length - 1, end: mixedText.length, style: { baselineShift: 'super' } },
    ] }),
    layer('Список · 82%', list, 626, 32, percent(82), { paragraphRuns: [0, list.indexOf('\n') + 1, list.lastIndexOf('\n') + 1]
      .map(start => ({ start, style: { listKind: 'bullet' } })) }),
    layer('Автоподбор · 29 px', 'Автоподбор размера\nИзмени ширину или шаг строк', 811, 36, px(29), { h: 135, autoFontSize: true }),
  ] };
const json = document => bytes({ format: 'kartochnaya-v1', document, fonts: [] });
const legacy = { ...chart, id: 'QA-W4-legacy', title: 'Контроль прежних документов', elements: chart.elements.map(element => ({
  ...element, lineHeight: element.lineHeight === 'auto' ? 'auto' : element.lineHeight.unit === 'px' ? 1.15 : element.lineHeight.value / 100,
})) };

const fgText = { font: { family: 'Roboto', style: 'Regular' }, size: 62, letterSpacing: 0,
  lineHeight: px(25), fill: { color: '#182141', opacity: 1 }, decoration: 'NONE' };
const documents = [{ id: 'qa-art', kind: 'card', name: 'W3. Афиша из Figma', slides: [{ id: 'qa-frame', name: 'Обложка',
  width: 580, height: 420, background: { color: '#f5f1e8', opacity: 1 }, nodes: [
    { id: 'rect', kind: 'rect', name: 'Плашка', locked: true, visible: true, transform: [[1, 0, 38], [0, 1, 36]],
      w: 504, h: 336, opacity: 1, corner: 24, fill: { color: '#e2cbff', opacity: 1 } },
    { id: 'heading', kind: 'text', name: 'Заголовок', locked: false, visible: true, transform: [[1, 0, 66], [0, 1, 100]],
      w: 440, h: 210, opacity: 1, text: { value: 'АФИША\nВЕЧЕР', base: fgText, align: 'LEFT', vertical: 'TOP', runs: [] } },
  ] }] }];
const packageBytes = encodeExchange({ format: EXCHANGE_FORMAT, ...typographyEnvelope(documents),
  producer: { id: 'kartochnaya', version: 'qa-w1-w4' }, createdAt: new Date().toISOString(), diagnostics: [], documents, assets: [] }).bytes;

const files = Object.fromEntries(await Promise.all([
  ...['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf', 'DejaVuSerif.ttf', 'LICENSE.txt']
    .map(name => read('tests/fixtures/fonts/' + name).then(data => ['fonts/' + name, data])),
  read('tests/fixtures/sample.png').then(data => ['resources/sample.png', data]),
]));
Object.assign(files, {
  'README.md': await read('docs/workflows-w1-w4-qa.md'), 'HEAD.txt': bytes(head + '\n'),
  'resources/badge.svg': bytes('<svg xmlns="http://www.w3.org/2000/svg" width="180" height="120" viewBox="0 0 180 120"><rect width="180" height="120" rx="24" fill="#8b53de"/><circle cx="90" cy="60" r="37" fill="#fed858"/></svg>'),
  'resources/rings.svg': bytes('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><g fill="none" stroke="#0d6178" stroke-width="9"><circle cx="80" cy="80" r="65"/><circle cx="80" cy="80" r="40"/></g></svg>'),
  'W3-poster.kartofx': packageBytes, 'W4-leading.json': json(chart), 'W4-legacy.json': json(legacy),
});

const standalone = await read('dist/kartochnaya.html');
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined });
async function render(bundle, fixture, title) {
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1400, height: 1000 } });
  try {
    await page.route('http://127.0.0.1:4330/', route => route.fulfill({ contentType: 'text/html', body: bundle }));
    await page.goto('http://127.0.0.1:4330/');
    await page.locator('#createTemplateBtn').waitFor({ state: 'visible' });
    await page.locator('#jsonInput').setInputFiles({ name: 'leading.json', mimeType: 'application/json', buffer: fixture });
    await page.locator('#projectGrid article').filter({ hasText: title }).locator('[data-projectact=open]').click();
    const exportTrigger = page.locator('#desktopExportTrigger');
    if (await exportTrigger.isVisible()) await exportTrigger.click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#exportBtn').click()]);
    return await readFile(await download.path());
  } finally { await page.close(); }
}
try {
  for (const [file, document] of [['W4-leading', chart], ['W4-legacy', legacy]]) {
    files[file + '.png'] = await render(standalone, files[file + '.json'], document.title);
  }
  if (process.env.QA_BASELINE_HTML) {
    const before = await render(await readFile(process.env.QA_BASELINE_HTML), files['W4-legacy.json'], legacy.title);
    files['W4-legacy-before.png'] = before;
    if (hash(before) !== hash(files['W4-legacy.png'])) throw Error('Legacy PNG changed from the baseline');
  }
} finally { await browser.close(); }

const plugin = Object.fromEntries(await Promise.all(['main.js', 'ui.html', 'manifest.template.json', 'build.json', 'HEAD.txt'].map(name =>
  read('integrations/figma/dist-no-qa/' + name).then(data => [name, data]))));
if (plugin['HEAD.txt'].toString().trim() !== head || JSON.parse(plugin['build.json']).type !== 'production')
  throw Error('Plugin bundle does not match the current revision');
plugin['README.md'] = bytes('Сохрани существующий ID в manifest.json локального плагина. Замени main.js и ui.html файлами из этого комплекта. Контрольный SHA указан в HEAD.txt.\n');
for (const name of ['fast-sha256', 'pako', 'jpeg-js']) plugin[`licenses/${name}.txt`] = await read(`integrations/figma/node_modules/${name}/LICENSE`);
plugin['licenses/noble-hashes.txt'] = await read('node_modules/@noble/hashes/LICENSE');
plugin['licenses/Apache-2.0.txt'] = await read('scripts/exchange/licenses/Apache-2.0.txt');

const inventory = entries => bytes(Object.entries(entries).sort(([a],[b]) => a.localeCompare(b)).map(([name,data]) => `${hash(data)}  ${name}`).join('\n') + '\n');
const deliverables = {};
for (const [name, entries] of [['W1-W4-QA.zip', files], ['W1-W4-Figma-plugin.zip', plugin]]) {
  entries.SHA256SUMS = inventory(entries);
  const zip = zipSync(entries, { level: 6 });
  const restored = unzipSync(zip);
  if (Object.entries(entries).some(([file, data]) => hash(restored[file]) !== hash(data))) throw Error('ZIP verification failed: ' + name);
  await writeFile(new URL(name, out), zip);
  deliverables[name] = zip;
}
await writeFile(new URL('SHA256SUMS', out), inventory(deliverables));
