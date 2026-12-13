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

const loaderUrl = pathToFileURL(join(import.meta.dirname, 'ts-loader.mjs')).href;
const registerCode = `import { register } from 'node:module'; register(${JSON.stringify(loaderUrl)});`;
const preloadArg = 'data:text/javascript;base64,' + Buffer.from(registerCode).toString('base64');

const result = spawnSync(
  process.execPath,
  ['--import', preloadArg, '--test', ...testFiles],
  { cwd: figmaDir, stdio: 'inherit' },
);
process.exitCode = result.status ?? 1;
