import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Port 4190 is reserved for ManageSieve and blocked by Firefox; default to 4191.
export const DEFAULT_C0_PORT = 4191;

export function resolveC0Port(env = process.env) {
  const raw = env?.C0_PORT;
  if (raw === undefined || raw === '') return DEFAULT_C0_PORT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw Error(`Некорректный порт C0_PORT: ${raw}`);
  }
  return parsed;
}

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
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

export function createC0Server(port = resolveC0Port()) {
  return createServer(async (req, res) => {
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = resolveC0Port();
  const server = createC0Server(port);
  server.listen(port, host, () => {
    console.log(`КАРТОЧНАЯ C0 стенд запущен: http://localhost:${port}/research/drive-cloud-c0/harness.html`);
  });
}
