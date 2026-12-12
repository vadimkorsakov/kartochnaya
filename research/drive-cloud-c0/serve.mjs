import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const port = Number(process.env.C0_PORT || 4190);
const host = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
  const relPath = reqUrl.pathname === '/' ? '/research/drive-cloud-c0/harness.html' : reqUrl.pathname;
  const safeRel = normalize(decodeURIComponent(relPath)).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
  const fullPath = resolve(root, safeRel);
  if (!fullPath.startsWith(root)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const body = await readFile(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME[extname(fullPath)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
  }
});

server.listen(port, host, () => {
  console.log(`КАРТОЧНАЯ C0 стенд запущен: http://localhost:${port}/research/drive-cloud-c0/harness.html`);
});
