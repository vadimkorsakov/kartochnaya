import { spawnSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { PNG } from 'pngjs';
import { packDocumentPackage, unpackDocumentPackage } from '../../src/cloud/package.mjs';
import { reserveRevision, saveRevision } from '../../src/cloud/google-drive/documents.mjs';
import { rasterAndMasksFixture } from '../../research/drive-cloud-c0/fixtures.mjs';

async function measure(mib) {
  const { doc } = rasterAndMasksFixture();
  const width = 2048, height = Math.round(mib * 128);
  const bytes = Buffer.alloc(width*height*4);
  // Deterministic high entropy raster. Level zero keeps the target size stable.
  let seed = 42;
  for (let i=0; i<bytes.length; i++) {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    bytes[i] = seed >>> 24;
  }
  const url = 'data:image/png;base64,' + PNG.sync.write({width,height,data:bytes},{deflateLevel:0}).toString('base64');
  doc.elements[0].imageSrc = doc.elements[1].rasterSrc = url;
  const start = performance.now();
  const packed = await packDocumentPackage({doc});
  const mid = performance.now();
  const decoded = await unpackDocumentPackage(packed.bytes);
  const end = performance.now();
  assert.deepEqual(decoded.doc,doc);
  const rss = process.resourceUsage().maxRSS;
  let calls = 0, file;
  const op = {check(){},async request(url, init) {
    calls++;
    if (url.includes('generateIds')) return Response.json({ids:['fixture']});
    if (init?.method === 'POST') {
      file = {...JSON.parse(init.body),size:String(packed.bytes.length)};
      return new Response(null,{headers:{Location:url+'&upload_id=mock'}});
    }
    if (init?.method === 'PUT') {
      const end = Number(init.headers['Content-Range'].split('-')[1].split('/')[0]);
      if (end+1 < packed.bytes.length) return new Response(null,{status:308,headers:{Range:'bytes=0-'+end}});
    }
    return Response.json(file);
  }};
  await saveRevision(op,packed,{folderId:'cards',allocation:await reserveRevision(op)});
  const {rawJsonBytes,packageBytes,assetCount,savedBytes} = packed.stats;
  console.log(JSON.stringify({mib,rawJsonBytes,packageBytes,assetCount,savedBytes,
    packMs:Math.round(mid-start),unpackMs:Math.round(end-mid),peakMiB:Math.round(rss/1024),mockRequests:calls}));
}

if (process.argv[2]) await measure(Number(process.argv[2]));
else for (const size of [0.25,1,8,24,31]) {
  const processResult = spawnSync(process.execPath,[process.argv[1],String(size)],{stdio:'inherit'});
  if (processResult.status !== 0) throw Error('Benchmark failed: ' + size);
}
