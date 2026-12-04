import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exchangeBundle } from './bundle.mjs';

const page = (script, pwa = '') => `<!doctype html>
<html lang="ru">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Проверка пакета КАРТОЧНАЯ ↔ Figma</title>
${pwa}
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { max-width: 52rem; margin: 3rem auto; padding: 0 1.25rem; line-height: 1.5; }
  label, button { display: block; margin: 0.8rem 0; }
  pre { background: color-mix(in srgb, CanvasText 6%, Canvas); padding: 1rem; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
<main>
<h1>Проверка пакета КАРТОЧНАЯ ↔ Figma</h1>
<label for="package">Выбрать файл обмена</label>
<input id="package" type="file" accept=".kartofx,.zip,application/zip">
<button id="download" type="button" disabled>Скачать переупакованный файл</button>
<pre id="result" aria-live="polite"></pre>
</main>
<script>${script.replace(/<\/script/gi, '<\\/script')}</script>
</html>
`;

const worker = `const cacheName = 'exchange-harness-v1';
const pageUrl = new URL('harness.html', self.registration.scope).href;
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.add(pageUrl)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.method === 'GET' && event.request.url === pageUrl) {
    event.respondWith(caches.match(pageUrl).then(cached => cached || fetch(event.request)));
  }
});
`;

export async function writeHarness(directory) {
  const { code } = await exchangeBundle(new URL('./harness-client.mjs', import.meta.url));
  const serviceWorker = "navigator.serviceWorker.register('./sw.js');\n";
  const pwa = join(directory, 'pwa');
  await mkdir(pwa, { recursive: true });
  await Promise.all([
    writeFile(join(directory, 'harness.html'), page(code)),
    writeFile(join(pwa, 'harness.html'), page(serviceWorker + code, '<link rel="manifest" href="manifest.webmanifest">')),
    writeFile(join(pwa, 'sw.js'), worker),
    writeFile(join(pwa, 'manifest.webmanifest'), JSON.stringify({
      name: 'Проверка пакета КАРТОЧНАЯ ↔ Figma', short_name: 'Проверка обмена',
      start_url: './harness.html', display: 'standalone',
    })),
  ]);
}
