import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const rootDir = resolve(import.meta.dirname, '../..');
const loaderUrl = pathToFileURL(join(import.meta.dirname, 'ts-loader.mjs')).href;
const registerCode = `import { register } from 'node:module'; register(${JSON.stringify(loaderUrl)});`;
const preloadArg = 'data:text/javascript;base64,' + Buffer.from(registerCode).toString('base64');

const steps = [
  ['C7b unit tests', [process.execPath, ['--test', 'tests/figma-batch-export.test.mjs'], rootDir]],
  ['C7b -> C7a mockHost test', [process.execPath, ['--import', preloadArg, '--test', 'tests/figma-batch-export-c7a.test.mjs'], rootDir]],
  ['C7a TS test suite', [process.execPath, ['scripts/figma-batch/run-ts-tests.mjs'], rootDir]],
  ['C7b browser export test', [process.execPath, ['scripts/figma-batch/browser-c7b-export.test.mjs'], rootDir]],
];

for (const [label, [cmd, args, cwd]] of steps) {
  console.log(`\n=== ${label} ===`);
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (res.status !== 0) {
    process.exitCode = res.status ?? 1;
    break;
  }
}
