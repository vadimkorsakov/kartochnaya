import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { readFile } from 'node:fs/promises';
import { examples } from '../scripts/c2/fixtures.mjs';
import { createAllFixtures, seriesCardFixture, nonFigmaNativeFixture } from '../research/drive-cloud-c0/fixtures.mjs';
import { createDocumentThumbnail } from '../research/drive-cloud-c0/thumbnail.mjs';
import { packDocumentPackage as c0 } from '../research/drive-cloud-c0/package.mjs';
import { writeZip, sha256Hex } from '../src/exchange/zip.mjs';
import {
  packDocumentPackage as pack, unpackDocumentPackage as unpack, inspectDocumentContainer,
  readDocumentFile, nativeFilename, DEFAULT_LIMITS, MOBILE_LIMITS,
} from '../src/cloud/package.mjs';
import { importNativeCopy } from '../src/storage/native-import.mjs';
import { openDatabase, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { readWorkspaceSnapshot } from '../src/backup/storage.mjs';

const limits = { payloadBytes:1e7, archiveBytes:1e7 };
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const parse = bytes => JSON.parse(new TextDecoder().decode(bytes));

test('C0 v1 with thumbnails decodes without identity changes or dependencies on local stores', async () => {
  for (const fx of createAllFixtures()) {
    const { bytes } = await c0({...fx,preview:await createDocumentThumbnail(fx.doc)});
    const result = await unpack(bytes);
    assert.deepEqual(result.doc,fx.doc);
    assert.deepEqual(result.dependencies.fonts,fx.fonts);
    assert.ok(result.preview.bytes.length);
  }
});

test('native cards, templates, series and shipped samples preserve the complete source', async () => {
  for (const fx of await examples()) {
    const bytes = await readFile(new URL('../docs/drive-cloud-storage/c2-fixtures/' + fx.name + '.kartodoc',import.meta.url));
    assert.deepEqual((await unpack(bytes)).doc,fx.doc);
    fx.doc.additional = { arbitrary:['extra',true, {id:'private'}] };
    const result = await unpack((await pack(fx)).bytes);
    assert.deepEqual(result.doc,fx.doc);
    assert.deepEqual(result.dependencies.fonts,fx.fonts);
    assert.deepEqual(result.dependencies.listMarkers,fx.listMarkers);
  }
  assert.doesNotMatch(nativeFilename('../evil\u202e/:*?'),/[/\u202e:*?]/);
});

test('hidden slides, different prefixes, MIME aliases and unpadded data keep one binary', async () => {
  const {doc} = seriesCardFixture();
  const base = doc.elements[0].imageSrc;
  doc.slides[1].elements[0].imageSrc = base.replace('image/png','IMAGE/X-PNG;charset=utf-8');
  doc.slides[2].elements.push({ id:'locked', type:'raster', visible:false, locked:true,
    rasterSrc:base.replace('image/png','application/octet-stream').replace(/=+$/,'') });
  const result = await pack({doc});
  assert.equal(result.stats.assetCount,1);
  assert.equal(result.stats.deduplicatedAssets,3);
  assert.deepEqual(result.manifest.requiredFeatures,['asset-variants']);
  assert.deepEqual((await unpack(result.bytes)).doc,doc);
});

test('font selection follows inherited weight on textRuns and hidden layers only', async () => {
  const fixtures = await examples();
  const {doc} = seriesCardFixture();
  const {fonts,doc:rich} = fixtures.find(f => f.name === 'complex-rich-text');
  rich.elements[0].visible = false;
  delete rich.elements[0].textRuns[0].style.fontFamily;
  doc.slides[2].elements.push(rich.elements[0]);
  const extra = {...fonts[0],id:'unused',weight:200};
  const result = await unpack((await pack({doc,fonts:[...fonts,extra]})).bytes);
  assert.deepEqual(result.dependencies.fonts,fonts);
  assert.ok((await pack({doc})).warnings.length);
});

const original = await pack(seriesCardFixture());
function edit(callback) {
  const entries = new Map([...inspectDocumentContainer(original.bytes)].map(([key,value]) => [key,value.bytes]));
  const m = parse(entries.get('manifest.json')), d = parse(entries.get('document.json')), deps = parse(entries.get('dependencies.json'));
  callback(m,d,deps,entries);
  for (const [path, value] of [['document.json',d],['dependencies.json',deps]]) {
    const bytes = encode(value);
    entries.set(path,bytes);
    Object.assign(m.files.find(f=>f.path===path),{bytes:bytes.length,sha256:sha256Hex(bytes)});
  }
  entries.set('manifest.json',encode(m));
  return writeZip(entries, limits);
}
for (const [name,mutate] of Object.entries({
  version:m=>m.formatVersion++,
  feature:m=>m.requiredFeatures.push('unknown'),
  identity:m=>m.docId='changed',
  hash:m=>m.files.at(-1).sha256='0'.repeat(64),
  duplicate:m=>m.files.push(m.files[0]),
  absent:(_m,_d,deps)=>deps.assets={},
  mime:(_m,_d,deps)=>Object.values(deps.assets)[0].mime='text/html',
  prefix:(_m,_d,deps)=>Object.values(deps.assets)[0].prefix='data:image/svg+xml;base64,',
  external:(_m,d)=>d.slides[2].elements[0].rasterSrc='https://invalid.example/',
  dangling:(_m,d)=>d.elements[0].imageSrc+='x',
  orphan:(m,_d,_deps,entries)=>{
    const bytes = encode('unknown');
    const path = 'assets/'+sha256Hex(bytes)+'.png';
    entries.set(path,bytes);
    m.files.push({path,bytes:bytes.length,sha256:sha256Hex(bytes)});
  },
  graph:(_m,d)=>d.elements[0].clipBaseId=d.elements[0].id,
  duplicateLayer:(_m,d)=>d.elements.push(d.elements[0]),
  missingBase:(_m,d)=>d.elements[0].pathBoundary={sourceId:'unknown'},
  depth:(_m,d)=>{let item=d;for(let i=0;i<80;i++)item=item.nested={}},
  poison:(_m,d)=>Object.assign(d,{constructor:'unsafe'}),
  font:(m,_d,deps)=>{deps.fonts.push({fontRef:'missing'});m.fontCount++},
})) test('reject repacked input: '+name,async()=>assert.rejects(unpack(edit(mutate))));

test('STORE header consistency, paths, CRC and ZIP64', async () => {
  const bytes = original.bytes;
  const central = new DataView(bytes.buffer).getUint32(bytes.length-6,true);
  for (const offset of [0,6,8,14,30,51,central,central+8,central+10,central+30,central+46,bytes.length-1]) {
    const bad=bytes.slice(); bad[offset]^=1;
    await assert.rejects(unpack(bad));
  }
  const bad = bytes.slice();
  bad.fill(255,bad.length-12,bad.length-10);
  await assert.rejects(unpack(bad));
  const corrupted = bytes.slice();
  inspectDocumentContainer(corrupted).get('document.json').bytes[0]^=1;
  await assert.rejects(unpack(corrupted),/CRC-32/);
  const traversal = bytes.slice();
  for (const at of [30,central+46]) traversal.set(new TextEncoder().encode('../'),at);
  await assert.rejects(unpack(traversal),/путь/);
});

test('budgets apply before file read and before asset expansion', async () => {
  let read=false;
  await assert.rejects(readDocumentFile({size:MOBILE_LIMITS.maxArchiveBytes+1,arrayBuffer(){read=true}},MOBILE_LIMITS));
  assert.equal(read,false);
  for (const key of ['maxArchiveBytes','maxEntries','maxManifestBytes','maxAssetBytes','maxDocumentJsonBytes','maxDependenciesBytes','maxExpandedBytes'])
    await assert.rejects(unpack(original.bytes,{limits:{...DEFAULT_LIMITS,[key]:1}}));
  await assert.rejects(unpack(original.bytes,{limits:{...DEFAULT_LIMITS,maxExpandedBytes:original.bytes.length*2}}));
});

test('C1 transaction: nonempty destination, conflicting vector, rollback, repeated imports and missing target', async () => {
  const db = await openDatabase({indexedDB:new IDBFactory()});
  const fx = nonFigmaNativeFixture();
  fx.doc.groups.push({ id:'parent' });
  fx.doc.groups[0].parentId='parent';
  const decoded = await unpack((await pack(fx)).bytes);
  const local = {id:'local',projectId:'target',title:'original'};
  const shape = {...fx.shapeCatalog[0].shapes[0],d:'M 1 1 L 20 20 Z'};
  await runStoreTransaction(db,['projects','docs','settings'],'readwrite',store=>{
    store('projects').add({id:'target'});
    store('docs').add(local);
    store('settings').put({key:'shapes-v1',sections:[{name:'Local',shapes:[shape]}]});
  });
  const options = { projectId:'target', generateId:()=>crypto.randomUUID(), prepareFonts:async()=>({records:[],faces:[]}) };
  const initial = await readWorkspaceSnapshot(db);
  await assert.rejects(importNativeCopy(db,decoded,{...options,projectId:'gone'}),/недоступен/);
  const tx = db.transaction.bind(db);
  db.transaction = (...args) => {
    const t = tx(...args);
    if (args[1]==='readwrite') {
      const docs = t.objectStore('docs'), add = docs.add.bind(docs);
      docs.add = value => {const req=add(value);req.onsuccess=()=>t.abort();return req};
    }
    return t;
  };
  await assert.rejects(importNativeCopy(db,decoded,options));
  db.transaction = tx;
  assert.deepEqual(await readWorkspaceSnapshot(db),initial);
  const a = await importNativeCopy(db,decoded,options), b = await importNativeCopy(db,decoded,options);
  assert.notEqual(a.doc.id,b.doc.id);
  assert.notEqual(a.doc.elements[0].id,b.doc.elements[0].id);
  for (const {doc} of [a,b]) {
    const [base,clip,text] = doc.elements;
    assert.equal(base.groupId,doc.groups[0].id);
    assert.equal(doc.groups[0].parentId,doc.groups[1].id);
    assert.equal(clip.clipBaseId,base.id);
    assert.equal(text.pathBoundary.sourceId,base.id);
    assert.notEqual(base.vectorId,shape.id);
  }
  const after = await readWorkspaceSnapshot(db);
  assert.deepEqual(after.docs.find(d=>d.id==='local'),local);
  assert.equal(after.docs.length,3);
  assert.ok(after.settings.some(s=>s.markers?.includes('❖')));
  assert.deepEqual(decoded.doc,fx.doc);
  db.close();
});

test('actual duplicate ZIP path, mismatched type, wrong font and font budget', async () => {
  const zip = original.bytes.slice();
  const pattern = Buffer.from('document.json');
  const bytes = Buffer.from(zip.buffer);
  for (const index of [bytes.indexOf(pattern),bytes.lastIndexOf(pattern)]) zip.set(Buffer.from('manifest.json'),index);
  await assert.rejects(unpack(zip),/Повторный путь/);
  const fixture = seriesCardFixture();
  const layer = fixture.doc.elements[0];
  layer.imageSrc = layer.imageSrc.replace('image/png','image/jpeg');
  await assert.rejects(pack(fixture),/формат/);
  const rich = (await examples()).find(f=>f.name==='complex-rich-text');
  const packed = await pack(rich);
  await assert.rejects(unpack(packed.bytes,{limits:{...DEFAULT_LIMITS,maxFontBytes:4096}}),/шрифта/);
  rich.fonts[0].data = 'data:font/ttf;base64,AAAAAAAAAAAAAAAA';
  await assert.rejects(pack(rich),/шрифта/);
});

test('reject nested cycles, invalid shapes and nonportable image sources before packaging',async()=>{
  const graph=nonFigmaNativeFixture();
  graph.doc.groups[0].parentId=graph.doc.groups[0].id;
  await assert.rejects(pack(graph),/циклическая/);
  graph.doc.groups[0].parentId=null;
  graph.shapeCatalog[0].shapes[0].d='<script/>';
  await assert.rejects(pack(graph),/контур/);
  const fx=seriesCardFixture();
  fx.doc.elements[0].imageSrc='https://invalid.example/photo.png';
  await assert.rejects(pack(fx),/Data URL/);
});

test('system references stay references when no bytes are supplied',async()=>{
  const {doc}=seriesCardFixture();
  doc.elements[1].fontFamily='@system:'+encodeURIComponent(JSON.stringify(['Example',[[700,'normal','Bold','Example-Bold','Example Bold']]]));
  const result=await pack({doc});
  assert.equal(result.manifest.fontCount,0);
  assert.match(result.warnings.join(' '),/ссылки/);
  assert.deepEqual((await unpack(result.bytes)).doc,doc);
});

test('JPEG survives C2 and C0 packages, including repeated data URLs and a JPEG preview', async () => {
  const { default: jpeg } = await import('jpeg-js');
  const { data } = jpeg.encode({ width:8, height:8, data:Buffer.alloc(8*8*4, 192) });
  const { doc } = seriesCardFixture();
  const url = 'data:image/jpeg;base64,' + data.toString('base64');
  for (const canvas of [doc,...doc.slides]) {
    for (const layer of canvas.elements) if (layer.imageSrc) layer.imageSrc = url;
  }
  for (const writer of [pack,c0]) {
    const { bytes } = await writer({doc,preview:{bytes:data,ext:'jpg'}});
    const result = await unpack(bytes);
    assert.deepEqual(result.doc,doc);
    assert.equal(result.manifest.assetCount,1);
    assert.equal(result.preview.path,'preview.jpg');
    assert.deepEqual([...result.preview.bytes],[...data]);
  }
  doc.elements[0].imageSrc = 'data:image/jpeg;base64,' + data.subarray(0,-2).toString('base64');
  await assert.rejects(pack({doc}),/jpeg-header/);
});

test('C2 acceptance server ignores query strings only for the two local GET routes', async t => {
  const { createAcceptanceServer } = await import('../scripts/c2/serve.mjs');
  const { request } = await import('node:http');
  const server = await createAcceptanceServer();
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  function fetchRoute(path, method='GET', host='localhost:4191') {
    return new Promise((resolve,reject) => {
      request({hostname:'127.0.0.1',port:server.address().port,path,method,headers:{host}}, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({status:res.statusCode,type:res.headers['content-type'],body:Buffer.concat(chunks)}));
      }).on('error',reject).end();
    });
  }
  for (const path of ['/','/acceptance.js']) {
    const plain = await fetchRoute(path);
    assert.equal(plain.status,200);
    assert.match(plain.type,path === '/' ? /^text\/html/ : /^text\/javascript/);
    assert.deepEqual(await fetchRoute(path+'?v=2&next=%2F','GET','127.0.0.1:4191'),plain);
  }
  for (const args of [['/missing?x'],['/a/../acceptance.js?v'],['/?v','POST'],['/?v','GET','example.org']])
    assert.equal((await fetchRoute(...args)).status,404);
});
