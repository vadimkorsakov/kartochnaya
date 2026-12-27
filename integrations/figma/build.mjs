import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { buildRevision } from '../../scripts/build-revision.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--no-qa')) throw new Error('Usage: node build.mjs [--no-qa]');
const dev = args.length === 0;
const out = new URL(dev ? 'dist/' : 'dist-no-qa/', import.meta.url);
await mkdir(out, { recursive: true });
const identity = {
  version: JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8')).version,
  sha: buildRevision(new URL('.', import.meta.url)),
  type: dev ? 'qa' : 'production',
  signature: '__KARTOCHNAYA_BUILD_SIGNATURE__',
};
const common = {
  bundle: true, format: 'iife', platform: 'browser', target: 'es2020', write: false, minifySyntax: true, metafile: true,
  define: { __F2_DEV__: JSON.stringify(dev), __PLUGIN_BUILD_INFO__: JSON.stringify(identity) }, legalComments: 'eof',
};
const sharedHash = fileURLToPath(new URL('../../src/exchange/sha256.mjs', import.meta.url));
const sandboxHash = fileURLToPath(new URL('src/sha256-fast.ts', import.meta.url));
const selectSandboxHash = {
  name: 'figma-sandbox-sha256',
  setup(build) {
    if (!dev) {
      build.onResolve({ filter: /^\.\/qa-(sha|text|layer)\.ts$/ }, args => ({ path: args.path.includes('sha') ? 'benchmark' : args.path.includes('layer') ? 'layer-inspection' : 'inspection', namespace: 'disabled-qa' }));
      build.onLoad({ filter: /.*/, namespace: 'disabled-qa' }, () => ({
        contents: 'export const runShaBenchmark = undefined, inspectText = undefined, inspectSelectedLayer = undefined;',
      }));
    }
    build.onResolve({ filter: /^@noble\/hashes\/sha2\.js$/ }, ({ importer }) => {
      if (importer === sharedHash) return { path: sandboxHash };
    });
  },
};
const [sandbox, ui] = await Promise.all(['main', 'ui'].map(name =>
  build({ ...common, entryPoints: [fileURLToPath(new URL('src/' + name + '.ts', import.meta.url))],
    plugins: name === 'main' ? [selectSandboxHash] : [] })));
const inputs = bundle => Object.values(bundle.metafile.outputs).flatMap(output => Object.keys(output.inputs));
const sandboxInputs = inputs(sandbox);
const uiInputs = inputs(ui);
const hasFast = paths => paths.some(path => /(?:^|\/)fast-sha256\//.test(path));
const hasNoble = paths => paths.some(path => path.endsWith('/@noble/hashes/sha2.js'));
if (!hasFast(sandboxInputs) || hasFast(uiInputs) || !hasNoble(uiInputs) || hasNoble(sandboxInputs) !== dev ||
    [...sandboxInputs, ...uiInputs].some(path => /(?:^|\/)asmcrypto\.js\//.test(path)) ||
    (!dev && sandboxInputs.some(path => !path.startsWith('disabled-qa:') && /qa-(?:sha|text|layer)\.ts$/.test(path)))) {
  throw new Error('Unexpected SHA-256 implementation in a Figma bundle');
}
let template = await readFile(new URL('src/ui.html', import.meta.url), 'utf8');
if (!dev) template = template.replace(/<!-- DEV_START -->[\s\S]*?<!-- DEV_END -->/, '');
const signature = createHash('sha256')
  .update(sandbox.outputFiles[0].text).update(ui.outputFiles[0].text).update(template).digest('hex');
const stamp = content => content.replaceAll(identity.signature, signature);
const script = stamp(ui.outputFiles[0].text).replace(/<\/script/gi, '<\\/script');
const manifest = {
  name: 'КАРТОЧНАЯ', id: 'REPLACE_WITH_FIGMA_ASSIGNED_ID', api: '1.0.0', main: 'main.js', ui: 'ui.html',
  editorType: ['figma'], documentAccess: 'dynamic-page', networkAccess: { allowedDomains: ['none'] },
};
const legalFiles = [
  ['fast-sha256 1.3.0', 'node_modules/fast-sha256/LICENSE'],
  ['pako 2.1.0', 'node_modules/pako/LICENSE'],
  ['jpeg-js 0.4.4', 'node_modules/jpeg-js/LICENSE'],
  ['jpeg-js decoder · Copyright 2011 notmasteryet · Apache-2.0', '../../scripts/exchange/licenses/Apache-2.0.txt'],
  ['@noble/hashes 2.0.1', '../../node_modules/@noble/hashes/LICENSE'],
];
async function notice(files) {
  const sections = await Promise.all(files.map(async ([name, path]) => name + '\n' +
    (await readFile(new URL(path, import.meta.url), 'utf8')).trim()));
  return '\n/*!\n' + sections.join('\n\n').replaceAll('*/', '* /') + '\n*/\n';
}
const [mainNotice, uiNotice] = await Promise.all([
  notice(dev ? legalFiles : legalFiles.slice(0, -1)), notice(legalFiles.slice(1)),
]);
await Promise.all([
  writeFile(new URL('main.js', out), stamp(sandbox.outputFiles[0].text) + mainNotice),
  writeFile(new URL('HEAD.txt', out), identity.sha + '\n'),
  writeFile(new URL('build.json', out), JSON.stringify({ ...identity, signature }, null, 2) + '\n'),
  writeFile(new URL('ui.html', out), template.replace('/* SCRIPT */', () => script + uiNotice.replace(/<\/script/gi, '<\\/script'))),
  writeFile(new URL('manifest.template.json', out), JSON.stringify(manifest, null, 2) + '\n'),
]);
