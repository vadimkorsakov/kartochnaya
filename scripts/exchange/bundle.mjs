import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const license = new URL('../../node_modules/@noble/hashes/LICENSE', import.meta.url);

export async function exchangeBundle(entry, { globalName } = {}) {
  const result = await build({
    entryPoints: [fileURLToPath(entry)],
    bundle: true,
    minify: true,
    platform: 'browser',
    target: 'es2020',
    format: 'iife',
    globalName,
    write: false,
    metafile: true,
    legalComments: 'inline',
    banner: { js: '/*! @noble/hashes 2.0.1\n' + await readFile(license, 'utf8') + '\n*/' },
  });
  return { code: result.outputFiles[0].text, metafile: result.metafile };
}
