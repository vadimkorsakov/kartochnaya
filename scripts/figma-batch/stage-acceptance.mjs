import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '../..');
const figmaDir = resolve(rootDir, 'integrations/figma');
const distDir = resolve(figmaDir, 'dist');

function runNode(scriptPath, cwd = rootDir) {
  const res = spawnSync(process.execPath, [scriptPath], { cwd, stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

// 1. Build dev plugin bundle (dist/)
const tscRes = spawnSync(
  process.execPath,
  [resolve(figmaDir, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'],
  { cwd: figmaDir, stdio: 'inherit' },
);
if (tscRes.status !== 0) process.exit(tscRes.status ?? 1);

runNode(resolve(figmaDir, 'build.mjs'), figmaDir);

// 2. Generate C7a batch fixtures
runNode(resolve(import.meta.dirname, 'generate-fixtures.mjs'), rootDir);

// 3. Stage separate C7a development manifest template
const template = JSON.parse(await readFile(resolve(distDir, 'manifest.template.json'), 'utf8'));
const c7aManifest = {
  ...template,
  name: 'КАРТОЧНАЯ · C7a Batch Dev',
};
await writeFile(
  resolve(distDir, 'c7a-dev-manifest.template.json'),
  JSON.stringify(c7aManifest, null, 2) + '\n',
);

const pathsSummary = [
  'КАРТОЧНАЯ C7a · Local Physical Acceptance Kit',
  `Plugin dist directory: ${distDir}`,
  `Plugin main.js: ${resolve(distDir, 'main.js')}`,
  `Plugin ui.html: ${resolve(distDir, 'ui.html')}`,
  `Dev manifest template: ${resolve(distDir, 'c7a-dev-manifest.template.json')}`,
  `Batch fixtures dir: ${resolve(distDir, 'batch-fixtures')}`,
  `Build info: ${resolve(distDir, 'build.json')}`,
].join('\n');

await writeFile(resolve(distDir, 'ACCEPTANCE-PATHS.txt'), pathsSummary + '\n');
console.log('\n' + pathsSummary);
