import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const at = path => fileURLToPath(new URL(path, import.meta.url));
const [flag, id, ...extra] = process.argv.slice(2);
if (flag !== undefined && (flag !== '--plugin-id' || !/^\d+$/.test(id ?? '') || extra.length)) {
  throw new Error('Usage: npm run build [-- --plugin-id <Figma-assigned id>]');
}
await mkdir(at('./dist/'), { recursive: true });
const png = await readFile(at('../../tests/fixtures/sample.png'));
await build({
  entryPoints: [at('./plugin/main.ts')],
  outfile: at('./dist/main.js'),
  bundle: true,
  format: 'iife',
  target: 'es2020',
  define: { __F0_PROBE_PNG__: JSON.stringify(png.toString('base64')) },
});
await copyFile(at('./plugin/ui.html'), at('./dist/ui.html'));
const manifest = {
  name: 'КАРТОЧНАЯ · F0',
  id: id ?? 'REPLACE_WITH_FIGMA_ASSIGNED_ID',
  api: '1.0.0',
  main: 'main.js',
  ui: 'ui.html',
  editorType: ['figma'],
  documentAccess: 'dynamic-page',
  networkAccess: { allowedDomains: ['none'] },
};
if (!id) await rm(at('./dist/manifest.json'), { force: true });
await writeFile(at('./dist/manifest.template.json'), JSON.stringify({ ...manifest, id: 'REPLACE_WITH_FIGMA_ASSIGNED_ID' }, null, 2) + '\n');
if (id) await writeFile(at('./dist/manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
