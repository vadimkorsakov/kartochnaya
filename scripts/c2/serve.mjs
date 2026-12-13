import { createServer } from 'node:http';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

const { outputFiles } = await build({
  entryPoints:['scripts/c2/acceptance.mjs'], bundle:true, platform:'browser', write:false, format:'esm',
});
const html = await readFile(new URL('./acceptance.html',import.meta.url));
createServer((req,res) => {
  if (!['localhost:4191','127.0.0.1:4191'].includes(req.headers.host) || req.method !== 'GET' ||
      !['/','/acceptance.js'].includes(req.url)) return res.writeHead(404).end();
  const js = req.url === '/acceptance.js';
  res.writeHead(200, {
    'Content-Type':js?'text/javascript':'text/html; charset=utf-8', 'Cache-Control':'no-store',
    'Referrer-Policy':'no-referrer', 'X-Frame-Options':'DENY',
  });
  res.end(js ? outputFiles[0].contents : html);
}).listen(4191,'127.0.0.1',()=>console.log('C2 · http://localhost:4191/'));
