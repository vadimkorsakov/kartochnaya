import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { verifyClassicJavaScript } from './compile-javascript.mjs';

export const mobileRichTextPreviewPath = 'diagnostics/mobile-rich-text/index.html';
const digest = value => createHash('sha256').update(value).digest('base64');

export async function buildMobileRichTextPreview(sourceDirectory) {
 const directory = resolve(sourceDirectory, 'diagnostics/m21');
 const shared = resolve(sourceDirectory, 'editor/mobile-rich-text');
 const [template, shellStyle, viewStyle, bundle] = await Promise.all([
  readFile(resolve(directory, 'index.html'), 'utf8'),
  readFile(resolve(directory, 'style.css'), 'utf8'),
  readFile(resolve(shared, 'view.css'), 'utf8'),
  build({
   entryPoints: ['diagnostics/m21/main.mjs'], absWorkingDir: resolve(sourceDirectory),
   bundle: true, format: 'iife', platform: 'browser', target: 'es2022', charset: 'utf8', write: false, metafile: true,
  }),
 ]);
 // Only diagnostics, the pure model/renderer, and the M1 range-style adapter
 // are allowed in the bundle. CSP also gives the page an opaque origin.
 const allowed = /^(diagnostics\/m21\/|core\/|model\/|render\/|editor\/(?:mobile-text-style|mobile-rich-text\/(?:clipboard|formatting|paragraph-dom|preview-camera|session|source-background|controls|view))\.mjs$)/u;
 if (Object.keys(bundle.metafile.inputs).some(path => !allowed.test(path))) throw Error('Unexpected M2.1 dependency');
 const style = shellStyle + viewStyle;
 const script = bundle.outputFiles[0].text;
 verifyClassicJavaScript(script);
 if (/<\/style/iu.test(style)) throw Error('Unsafe M2.1 stylesheet');
 const html = template.replace('__STYLE__', () => style).replace('__SCRIPT__', () => script);
 const csp = [
  "sandbox allow-scripts", "default-src 'none'", `script-src 'sha256-${digest(script)}'`,
  `style-src 'sha256-${digest(style)}'`, 'img-src data:', "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
 ].join('; ');
 const headers = ['/diagnostics/mobile-rich-text', '/diagnostics/mobile-rich-text/', '/' + mobileRichTextPreviewPath]
  .map(path => `${path}\n  Cache-Control: no-store\n  Referrer-Policy: no-referrer\n  X-Robots-Tag: noindex, nofollow\n  Content-Security-Policy: ${csp}\n`).join('');
 return { entry: { name: mobileRichTextPreviewPath, data: Buffer.from(html) }, headers };
}
