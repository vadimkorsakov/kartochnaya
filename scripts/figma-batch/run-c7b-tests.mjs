import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const rootDir = resolve(import.meta.dirname, '../..');
const preloadUrl = pathToFileURL(join(import.meta.dirname, 'register-ts-loader.mjs')).href;

const steps = [
  ['C7b unit tests', [process.execPath, ['--test', 'tests/figma-batch-export.test.mjs'], rootDir]],
  ['C7c cloud unit tests', [process.execPath, ['--test', 'tests/figma-batch-cloud-c7c.test.mjs'], rootDir]],
  ['C7b -> C7a mockHost test', [process.execPath, ['--import', preloadUrl, '--test', 'tests/figma-batch-export-c7a.test.mjs'], rootDir]],
  ['C7c -> C7a mockHost test', [process.execPath, ['--import', preloadUrl, '--test', 'tests/figma-batch-cloud-c7a.test.mjs'], rootDir]],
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
