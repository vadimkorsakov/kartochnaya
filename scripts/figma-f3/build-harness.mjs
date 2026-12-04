import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exchangeBundle } from '../exchange/bundle.mjs';

const out = new URL('../../dist/figma-f3-basic-export/', import.meta.url).pathname;
const { code } = await exchangeBundle(new URL('harness-client.mjs', import.meta.url));
await mkdir(out, { recursive: true });
await writeFile(join(out, 'harness.html'), `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Экспорт .kartofx из КАРТОЧНОЙ</title>
<style>
:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif; }
body { margin: 3rem auto; max-width: 46rem; padding: 0 1.25rem; }
h1 { font-size: clamp(1.35rem, 5vw, 2rem); }
label, button { display: block; margin: .75rem 0; }
input, select, button { font: inherit; max-width: 100%; }
button { padding: .45rem .7rem; }
[hidden] { display: none; }
#diagnostics { padding-left: 1.25rem; overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
<h1>Экспорт .kartofx из КАРТОЧНОЙ</h1>
<p>Откройте штатный JSON карточки или шаблона. Файл обрабатывается локально.</p>
<label for="file">Выбрать JSON</label>
<input id="file" type="file" accept=".json,application/json">
<label for="canvas">Холст для экспорта</label>
<select id="canvas" disabled></select>
<p id="status" role="status">Выберите файл.</p>
<ul id="diagnostics" aria-label="Диагностика экспорта"></ul>
<button id="cancel" type="button" hidden>Отменить подготовку</button>
<button id="download" type="button" disabled>Скачать .kartofx</button>
</main>
<script>${code.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`);
