import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import { buildRevision } from './build-revision.mjs';

export const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url));
export function verifyClassicJavaScript(code) {
  if (code.includes('{{KARTOCHNAYA:')) throw new Error('Unresolved JavaScript marker');
  if (/<\/script/i.test(code)) throw new Error('Unsafe inline script closing tag');
  if (/\bimport\s*\(/.test(code)) throw new Error('Dynamic runtime imports are not allowed');
  // Parse as a classic script, so unresolved static imports/exports fail here.
  new vm.Script(code, { filename: 'kartochnaya.bundle.js' });
}

async function rasterNotices(inputs) {
  const sources = [];
  if (inputs.some(path => /(?:^|\/)node_modules\/pako\//.test(path))) {
    sources.push(['pako 2.1.0', '../node_modules/pako/LICENSE']);
  }
  if (inputs.some(path => path.endsWith('/jpeg-js/lib/decoder.js'))) {
    sources.push(['jpeg-js 0.4.4', '../node_modules/jpeg-js/LICENSE'],
      ['jpeg-js/lib/decoder.js · Copyright 2011 notmasteryet · Apache-2.0', './exchange/licenses/Apache-2.0.txt']);
  }
  if (!sources.length) return '';
  const notices = await Promise.all(sources.map(async ([name, file]) =>
    name + '\n' + (await readFile(new URL(file, import.meta.url), 'utf8')).trim()));
  return '\n/*!\n' + notices.join('\n\n').replaceAll('*/', '* /') + '\n*/\n';
}

export async function bundleJavaScript(directory = sourceRoot, { transformEditor, buildType } = {}) {
  const result = await build({
    entryPoints: ['editor.js'],
    plugins: transformEditor ? [{ name: 'distribution-editor', setup(builder) {
      builder.onLoad({ filter: /[\\/]editor\.js$/ }, async args => ({
        contents: transformEditor(await readFile(args.path, 'utf8')), loader: 'js', resolveDir: resolve(directory),
      }));
    } }] : [],
    absWorkingDir: resolve(directory),
    nodePaths: [fileURLToPath(new URL('../node_modules/', import.meta.url))],
    bundle: true, platform: 'browser', format: 'iife', target: 'es2022',
    minify: false, treeShaking: false, sourcemap: false, charset: 'utf8',
    banner: { js: '"use strict";' },
    // esbuild escapes HTML-sensitive sequences inside strings/templates/regexes.
    supported: { 'inline-script': true },
    define: {
      __KARTOCHNAYA_EDITOR_SHA__: JSON.stringify(buildRevision(directory)),
      __KARTOCHNAYA_EDITOR_TYPE__: JSON.stringify(buildType === 'netlify' ? 'Netlify PWA' : 'Standalone / PWA'),
    },
    write: false, metafile: true, logLevel: 'silent',
  });
  if (result.warnings.length) throw new Error(result.warnings.map(w => w.text).join('\n'));
  if (result.outputFiles.length !== 1 || Object.values(result.metafile.outputs).some(o => o.imports.length)) {
    throw new Error('Expected one browser bundle without runtime imports');
  }
  // Check original inputs too: esbuild can omit comments containing stale markers.
  for (const file of Object.keys(result.metafile.inputs)) {
    if ((await readFile(resolve(directory, file), 'utf8')).includes('{{KARTOCHNAYA:')) {
      throw new Error('Unresolved JavaScript source marker');
    }
  }
  const code = result.outputFiles[0].text + await rasterNotices(Object.keys(result.metafile.inputs));
  verifyClassicJavaScript(code);
  return { code: Buffer.from(code), metafile: result.metafile };
}

export async function compileJavaScript(directory = sourceRoot, options = {}) {
  return (await bundleJavaScript(directory, options)).code;
}
