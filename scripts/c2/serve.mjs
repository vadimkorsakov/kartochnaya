import { createServer } from 'node:http';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export async function createAcceptanceServer() {
  const { outputFiles } = await build({
    entryPoints:['scripts/c2/acceptance.mjs'], bundle:true, platform:'browser', write:false, format:'esm',
  });
  const html = await readFile(new URL('./acceptance.html',import.meta.url));
  return createServer((req,res) => {
    // Match the exact raw path without normalizing traversal or decoding escapes.
    const [path] = req.url.split('?', 1);
    if (!['localhost:4191','127.0.0.1:4191'].includes(req.headers.host) || req.method !== 'GET' ||
        !['/','/acceptance.js'].includes(path)) return res.writeHead(404).end();
    const js = path === '/acceptance.js';
    res.writeHead(200, {
      'Content-Type':js?'text/javascript':'text/html; charset=utf-8', 'Cache-Control':'no-store',
      'Referrer-Policy':'no-referrer', 'X-Frame-Options':'DENY',
    });
    res.end(js ? outputFiles[0].contents : html);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await createAcceptanceServer();
  server.listen(4191,'127.0.0.1',()=>console.log('C2 · http://localhost:4191/'));
}
