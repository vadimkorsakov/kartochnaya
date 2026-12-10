import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { writeInventory } from './inventory.mjs';
import { mockFigmaPoster, posterDocument, posterLayers, posterProject } from './render-fixtures.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeRaster } from '../../src/exchange/raster-pixels.mjs';
import { sha256Hex } from '../../src/exchange/zip.mjs';
import { combined, bytes } from '../figma-f5a/fixtures.mjs';
import { extendedFixtures } from './extended-fixtures.mjs';
import { native } from '../figma-f4b/fixtures.mjs';

const root = new URL('../../', import.meta.url);
const target = new URL('dist/figma-round-trip-qa/', root);
const path = name => new URL(name, target);
for (const name of ['', 'fixtures/', 'plugin/', 'licenses/', 'fonts/']) await mkdir(path(name), { recursive: true });
const put = (source, dest) => copyFile(new URL(source, root), path(dest));
const initial = structuredClone(combined);
initial.document.id = 'round-trip-mixed';
initial.document.title = 'Round-trip · Фигуры, текст и фото';
initial.document.type = 'card';
initial.document.groups = [
  { id: 'frames', name: 'Фигуры и фото', visible: true, locked: false, parentId: null },
  { id: 'photos', name: 'Фото', visible: true, locked: false, parentId: 'frames' },
];
for (const [i, layer] of initial.document.elements.entries()) if (i >= 3) layer.groupId = i < 6 ? 'photos' : 'frames';
const typography = structuredClone(native);
typography.document.title = 'Round-trip · Списки и подчёркивание';
typography.document.elements[0].h = 60;
typography.document.elements[0].exchangeTextClip = true;
for (const [name, document] of [['mixed.kartofx', initial], ['typography.kartofx', typography]]) {
  const result = await encodeKartochnayaSnapshotWithImages(document, {
    createdAt: '2026-12-01T00:00:00.000Z',
    validatePixels: decodeRaster,
    transcodeWebP: asset => Promise.resolve(bytes(asset.id === sha256Hex(bytes('opaque.webp')) ? 'opaque.png' : 'alpha.png')),
  });
  if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
  await writeFile(path('fixtures/' + name), result.bytes);
}
for (const name of ['minimal.kartofx', 'invalid-crc.kartofx']) {
  await put('integrations/figma/dist/fixtures/' + name, 'fixtures/' + name);
}
for (const name of ['main.js', 'ui.html', 'manifest.template.json', 'build.json', 'HEAD.txt']) await put('integrations/figma/dist/' + name, 'plugin/' + name);
for (const name of ['fast-sha256', 'pako', 'jpeg-js']) await put('integrations/figma/node_modules/' + name + '/LICENSE', 'licenses/' + name + '.txt');
await put('scripts/exchange/licenses/Apache-2.0.txt', 'licenses/Apache-2.0.txt');
await put('scripts/figma-f5a/images/opaque.png', 'fixtures/replacement.png');
await put('tests/fixtures/fonts/NimbusSans-Regular.otf', 'fonts/NimbusSans-Regular.otf');
await put('tests/fixtures/fonts/NimbusSans-LICENSE.txt', 'licenses/NimbusSans-LICENSE.txt');
await put('src/assets/fonts/Roboto-OFL.txt', 'licenses/Roboto-OFL.txt');
await extendedFixtures((name, data) => writeFile(path(name), data));
const { back, foreground } = posterLayers();
for (const count of [1, 4]) {
  const name = 'Poster-' + count;
  const fixture = await mockFigmaPoster(posterDocument(name, [...back, ...foreground], count));
  await writeFile(path('fixtures/' + name + '.kartofx'), fixture.bytes);
}
for (const count of [1, 5, 10, 20]) {
  const name = 'Poster-native-' + count;
  const fixture = posterDocument(name, [...back, ...foreground], count);
  await writeFile(path('fixtures/' + name + '.json'), JSON.stringify(posterProject(fixture)));
}
const diagnostic = await mockFigmaPoster(posterDocument('Poster-no-effects', [...back, ...foreground], 1), false);
await writeFile(path('fixtures/Poster-no-effects.kartofx'), diagnostic.bytes);
await put('docs/figma-integration/37-final-performance-acceptance.md', 'README.md');
await put('docs/figma-integration/35-final-qa-follow-up.md', '35-final-qa-follow-up.md');
await mkdir(path('performance/'), { recursive: true });
for (const name of ['firefox-before.json', 'firefox-after.json', 'chromium-comparison.json', 'mobile-comparison.json', 'firefox-independent.json']) {
  await put('docs/figma-integration/performance/' + name, 'performance/' + name);
}
await put('docs/figma-integration/36-native-export-audit.md', '36-native-export-audit.md');
await put('docs/figma-integration/33-final-desktop-qa.md', 'FULL-ACCEPTANCE.md');
await put('docs/figma-integration/31-desktop-qa-findings.md', 'FINDINGS.md');
await put('docs/figma-integration/32-final-compatibility.md', 'COMPATIBILITY.md');
await put('docs/figma-integration/34-community-release.md', 'RELEASE.md');
await put('scripts/figma-round-trip/observations/f7-f9-figma-api.json', 'figma-api-observations.json');
await put('scripts/figma-round-trip/observations/final-qa-native-text.json', 'figma-api-final-qa.json');
await put('node_modules/@noble/hashes/LICENSE', 'licenses/noble-hashes.txt');
if (process.env.KARTOFX_CAPTURE_QA === '1') {
  const evidence = new URL('test-results/figma-round-trip-evidence/', root);
  for (const name of ['fixtures/E-ui-series.kartofx', 'fixtures/E-returned-series.kartofx',
    'fixtures/F-ui-card.kartofx', 'renders/A-abstract7-returned.png', 'renders/B-ui-gradient-returned.png',
    'renders/B-ui-line-returned.png', 'renders/C-ui-crop-returned.png', 'renders/F-ui-card-source.png',
    'renders/F9-preview-import.png', 'renders/F9-preview-export.png', 'renders/QA-07-lines-source.png',
    ...['compact', 'standard', 'wide'].map(size => 'renders/F7-F9-window-' + size + '.png')]) {
    await readFile(new URL(name, evidence));
  }
  await cp(evidence, target, { recursive: true });
}
await put('integrations/figma/dist/HEAD.txt', 'HEAD.txt');
await writeInventory(target);

const update = new URL('dist/figma-plugin-update/', root);
await mkdir(update, { recursive: true });
for (const name of ['main.js', 'ui.html', 'build.json', 'HEAD.txt']) {
  await copyFile(path('plugin/' + name), new URL(name, update));
}
await writeInventory(update);
