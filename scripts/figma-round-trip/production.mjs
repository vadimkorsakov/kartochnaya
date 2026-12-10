import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { writeInventory } from './inventory.mjs';

const root = new URL('../../', import.meta.url);
const dist = new URL('integrations/figma/dist-no-qa/', root);
const target = new URL('dist/figma-production/', root);
const copy = (from, to) => copyFile(new URL(from, root), new URL(to, target));

const [build, head, manifest, main, ui] = await Promise.all(['build.json', 'HEAD.txt', 'manifest.template.json', 'main.js', 'ui.html']
  .map(name => readFile(new URL(name, dist), 'utf8')));
const identity = JSON.parse(build);
if (identity.type !== 'production' || identity.sha !== head.trim() ||
    !main.includes(identity.signature) || !ui.includes(identity.signature) ||
    /dev\.fault|runShaBenchmark/.test(main) || /id="(dev|probe|inspect|fault|sha-benchmark)"/.test(ui)) {
  throw Error('A matching production bundle without QA controls is required');
}
const { name, networkAccess, documentAccess, editorType, id } = JSON.parse(manifest);
if (name !== 'КАРТОЧНАЯ' || documentAccess !== 'dynamic-page' || JSON.stringify(editorType) !== '["figma"]' ||
    JSON.stringify(networkAccess) !== '{"allowedDomains":["none"]}' || id !== 'REPLACE_WITH_FIGMA_ASSIGNED_ID') {
  throw Error('Production manifest must use the existing Figma ID and scoped access');
}

await mkdir(new URL('licenses/', target), { recursive: true });
await Promise.all([
  ...['main.js', 'ui.html', 'manifest.template.json', 'build.json', 'HEAD.txt'].map(name =>
    copy('integrations/figma/dist-no-qa/' + name, name)),
  ...['fast-sha256', 'pako', 'jpeg-js'].map(name => copy('integrations/figma/node_modules/' + name + '/LICENSE', 'licenses/' + name + '.txt')),
  copy('node_modules/@noble/hashes/LICENSE', 'licenses/noble-hashes.txt'),
  copy('scripts/exchange/licenses/Apache-2.0.txt', 'licenses/Apache-2.0.txt'),
  copy('docs/figma-integration/34-community-release.md', 'README.md'),
  copy('docs/figma-integration/32-final-compatibility.md', 'COMPATIBILITY.md'),
  copy('docs/figma-integration/35-final-qa-follow-up.md', 'ACCEPTANCE.md'),
]);
if (process.env.KARTOFX_CAPTURE_QA === '1') {
  await mkdir(new URL('previews/', target), { recursive: true });
  for (const name of ['F9-preview-import.png', 'F9-preview-export.png', 'QA-12-production-diagnostics.png']) {
    await copy('test-results/figma-round-trip-evidence/renders/' + name, 'previews/' + name);
  }
}
await writeInventory(target);
console.log(JSON.stringify({ sha: identity.sha, mainBytes: Buffer.byteLength(main), uiBytes: Buffer.byteLength(ui) }));
