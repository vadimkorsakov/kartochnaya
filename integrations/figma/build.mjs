import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--no-qa')) throw new Error('Usage: node build.mjs [--no-qa]');
const dev = args.length === 0;
const out = new URL(dev ? 'dist/' : 'dist-no-qa/', import.meta.url);
await mkdir(out, { recursive: true });
const common = {
  bundle: true, format: 'iife', platform: 'browser', target: 'es2020', write: false, minifySyntax: true,
  define: { __F2_DEV__: JSON.stringify(dev) }, legalComments: 'eof',
};
const [sandbox, ui] = await Promise.all(['main', 'ui'].map(name =>
  build({ ...common, entryPoints: [new URL('src/' + name + '.ts', import.meta.url).pathname] })));
let template = await readFile(new URL('src/ui.html', import.meta.url), 'utf8');
if (!dev) template = template.replace(/<!-- DEV_START -->[\s\S]*?<!-- DEV_END -->/, '');
const script = ui.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const manifest = {
  name: 'КАРТОЧНАЯ · F2', id: 'REPLACE_WITH_FIGMA_ASSIGNED_ID', api: '1.0.0', main: 'main.js', ui: 'ui.html',
  editorType: ['figma'], documentAccess: 'dynamic-page', networkAccess: { allowedDomains: ['none'] },
};
await Promise.all([
  writeFile(new URL('main.js', out), sandbox.outputFiles[0].text),
  writeFile(new URL('ui.html', out), template.replace('/* SCRIPT */', () => script)),
  writeFile(new URL('manifest.template.json', out), JSON.stringify(manifest, null, 2) + '\n'),
]);
