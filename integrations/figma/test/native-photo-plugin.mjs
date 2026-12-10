import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { photos } from './photo-layouts.mjs';

const target = process.argv[2];
if (!target) throw new Error('Supply an output directory for the fixture plugin.');
await mkdir(target, { recursive: true });
const inputs = await Promise.all(photos.map(async name => {
  const bytes = await readFile(new URL('photos/' + name, import.meta.url));
  return JSON.stringify(name) + ': ' + JSON.stringify(bytes.toString('base64'));
}));
const { outputFiles } = await build({
  bundle: true, write: false, format: 'iife', target: 'es2020', platform: 'browser',
  stdin: { resolveDir: new URL('.', import.meta.url).pathname, contents: `
    import { makePhotoLayouts } from './photo-layouts.mjs';
    const files = { ${inputs.join(',\n')} };
    const unavailable = [];
    makePhotoLayouts(figma, name => figma.base64Decode(files[name]), (name, error) => {
      unavailable.push(name);
      console.warn(name, error);
    }).then(frames => {
      figma.currentPage.selection = frames;
      figma.viewport.scrollAndZoomIntoView(frames);
      figma.closePlugin(unavailable.length ? 'Замените отсутствующие заливки: ' + unavailable.join(', ') : 'Две афиши QA-15 готовы.');
    }, error => {
      console.error(error);
      figma.closePlugin('Не удалось создать макеты QA-15.');
    });
  ` },
});
await writeFile(resolve(target, 'main.js'), outputFiles[0].contents);
await writeFile(resolve(target, 'manifest.template.json'), JSON.stringify({
  name: 'КАРТОЧНАЯ · Генератор афиш QA-15', id: 'REPLACE_WITH_FIGMA_ASSIGNED_ID', api: '1.0.0', main: 'main.js',
  editorType: ['figma'], documentAccess: 'dynamic-page', networkAccess: { allowedDomains: ['none'] },
}, null, 2) + '\n');
