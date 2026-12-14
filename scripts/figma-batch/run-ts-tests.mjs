import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const figmaDir = resolve(import.meta.dirname, '../../integrations/figma');
const testDir = join(figmaDir, 'test');
const testFiles = readdirSync(testDir)
  .filter(name => name.endsWith('.test.ts'))
  .sort()
  .map(name => join(testDir, name));

const extraArgs = process.argv.slice(2);
const targetArgs = extraArgs.some(arg => arg.endsWith('.test.ts'))
  ? extraArgs
  : [...extraArgs, ...testFiles];

const preloadUrl = pathToFileURL(join(import.meta.dirname, 'register-ts-loader.mjs')).href;

const result = spawnSync(
  process.execPath,
  ['--import', preloadUrl, '--test', ...targetArgs],
  { cwd: figmaDir, stdio: 'inherit' },
);
process.exitCode = result.status ?? 1;
