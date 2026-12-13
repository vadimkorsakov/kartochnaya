import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
const root = new URL('../../', import.meta.url);
const allowed = new Set(['tests/spikes/fixture.html','tests/spikes/surface.mjs','src/render/rich-text-layout.mjs','src/render/text-baseline-shift.mjs','src/render/text-stroke.mjs','src/render/text-decorations.mjs','src/model/rich-text.mjs','src/model/text-case.mjs','src/model/text-projection.mjs','src/model/text-typography.mjs','src/model/paragraph-style.mjs','src/model/text-paragraphs.mjs','src/model/list-presets.mjs','src/model/inline-text-history.mjs','tests/fixtures/fonts/DejaVuSans.ttf','tests/fixtures/fonts/DejaVuSans-Bold.ttf','tests/fixtures/fonts/DejaVuSerif.ttf']);
allowed.add('src/model/line-height.mjs');
allowed.add('src/render/system-fonts.mjs');
allowed.add('src/render/font-metadata.mjs');
createServer(async(req,res)=>{
 const path = new URL(req.url,'http://localhost').pathname.slice(1);
 if(!allowed.has(path)){res.writeHead(404).end();return;}
 const data=await readFile(new URL(path,root));
 res.setHeader('Content-Type',path.endsWith('.html')?'text/html':path.endsWith('.ttf')?'font/ttf':'text/javascript');res.end(data);
}).listen(4175,'127.0.0.1');
