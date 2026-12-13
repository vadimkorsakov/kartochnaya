import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
import { singleCardFixture } from '../research/drive-cloud-c0/fixtures.mjs';
import { packDocumentPackage } from '../src/cloud/package.mjs';
import { sha256Hex } from '../src/exchange/sha256.mjs';
import {
  createFolder, metadata, pages, changes, startPageToken, documentDriveEndpoint, retryDelay, patchMetadata,
} from '../src/cloud/google-drive/transport.mjs';
import {
  reserveRevision, saveRevision, loadRevision, loadThumbnail, assertAppPropertiesBudget,
} from '../src/cloud/google-drive/documents.mjs';

const api = 'https://www.googleapis.com';
function mockDrive() {
  let seq = 0;
  const files = new Map(), pending = new Map(), media = new Map(), calls = [];
  const controller = new AbortController();
  const op = {
    signal:controller.signal, check(){ controller.signal.throwIfAborted(); },
    async request(address,{method='GET',body,headers}={}) {
      documentDriveEndpoint(address,method);
      const url = new URL(address), q = url.searchParams, id = url.pathname.split('/').pop();
      calls.push({id,method,media:q.has('alt')});
      if (id === 'generateIds') return Response.json({ids:Array.from({length:+q.get('count')},()=> 'id-'+ ++seq)});
      if (id === 'startPageToken') return Response.json({startPageToken:'init'});
      if (id === 'changes') return Response.json(q.get('pageToken') === 'init'
        ? {changes:[{fileId:'removed',removed:true}],nextPageToken:'second'}
        : {changes:[{fileId:'new'}],newStartPageToken:'done'});
      if (method === 'POST') {
        const data = JSON.parse(body);
        if (files.has(data.id)) return Response.json({},{status:409});
        if (!q.has('uploadType')) {
          files.set(data.id,data);
          if (op.lost) throw Error('lost');
          return Response.json(data);
        }
        pending.set(data.id,data);
        return new Response(null,{headers:{Location:address+'&upload_id='+data.id}});
      }
      if (method === 'PUT') {
        const key = q.get('upload_id'), file = pending.get(key);
        if (!body.length) return Response.json({id:key});
        assert.match(headers['Content-Range'],/^bytes 0-/);
        files.set(key,{...file,size:String(body.length),sha256Checksum:sha256Hex(body)});
        media.set(key,body.slice());
        if (op.lost) throw Error('lost final acknowledgement');
        return Response.json({id:key});
      }
      if (method==='PATCH') {
        Object.assign(files.get(id),JSON.parse(body));
        return Response.json(files.get(id));
      }
      if (id==='files') return Response.json(q.has('pageToken') ?
        {files:[{id:'b'}]}:{files:[{id:'a'}],nextPageToken:'2'});
      if (q.has('alt')) return new Response(media.get(id));
      return Response.json(files.get(id)||{}, {status:files.has(id)?200:404});
    },
  };
  return { op, calls, files, media, controller };
}

test('immutable revisions, lost acknowledgements, retry by ID, thumbnail-only read and integrity', async () => {
  const {op,calls,files,media} = mockDrive();
  const {doc} = singleCardFixture();
  doc.title='Очень длинное название 🌍'.repeat(12);
  const preview={bytes:createSyntheticPng(),ext:'png'};
  const one=await packDocumentPackage({doc,revisionId:'first',preview});
  const options={folderId:'cards',thumbnailFolderId:'thumbs',allocation:await reserveRevision(op,true)};
  op.lost=true;
  const {entry}=await saveRevision(op,one,options);
  assert.ok(entry.titleTruncated && !entry.title.includes('\ufffd'));
  assertAppPropertiesBudget(files.get(entry.sourceFileId).appProperties);
  await saveRevision(op,one,options);
  assert.equal(files.size,2);
  calls.length=0;
  assert.deepEqual((await loadThumbnail(op,entry)).bytes,preview.bytes);
  assert.deepEqual(calls.map(c=>c.id),[entry.thumbFileId,entry.thumbFileId]);
  op.lost=false;
  for (const rev of ['left','right']) {
    const next=await packDocumentPackage({doc:{...doc,title:rev},revisionId:rev,parentRevisionId:'first'});
    const saved=await saveRevision(op,next,{folderId:'cards',allocation:await reserveRevision(op)});
    assert.equal(saved.entry.parentRevisionId,'first');
    assert.equal((await loadRevision(op,saved.file.id)).doc.title,rev);
    await assert.rejects(saveRevision(op,next,{folderId:'cards',allocation:{fileId:entry.sourceFileId}}),/не подтверждён/);
  }
  assert.equal(files.size,4);
  assert.deepEqual((await loadRevision(op,entry.sourceFileId)).doc,doc);
  media.get(entry.sourceFileId)[0]^=1;
  await assert.rejects(loadRevision(op,entry.sourceFileId),/SHA-256/);
});

test('limited endpoints, no destructive metadata and no arbitrary authenticated destinations', async () => {
  for (const [url,method] of [
    [api+'/drive/v3/files/id','DELETE'],[api+'/drive/v3/files/id/permissions','POST'],
    [api+'/drive/v3/files/id?removeParents=folder','PATCH'],[api+'/drive/v3/changes','POST'],
    ['https://www.googleapis.com.invalid/drive/v3/files','GET'],['http://www.googleapis.com/drive/v3/files','GET'],
    [api+'/drive/v3/files?access_token=X','GET'],[api+'/drive/v3/files/generateIds','PATCH'],
    [api+'/upload/drive/v3/files?uploadType=resumable','PUT'],
  ]) assert.throws(()=>documentDriveEndpoint(url,method));
  const {op,calls}=mockDrive();
  await assert.rejects(patchMetadata(op,'id',{trashed:true}));
  await assert.rejects(metadata(op,'../id'));
  assert.equal(calls.length,0);
  assert.throws(()=>assertAppPropertiesBudget({key:'я'.repeat(61)}));
  assert.throws(()=>assertAppPropertiesBudget(Object.fromEntries(Array.from({length:31},(_,i)=>[i,'val']))));
});

test('folder reconciliation, partial metadata updates and bounded changes/files pagination', async () => {
  const {op,calls} = mockDrive();
  op.lost=true;
  const folder=await createFolder(op,{id:'preallocated',name:'Test'});
  assert.equal(folder.id,'preallocated');
  assert.equal(calls.filter(c=>c.method==='POST').length,1);
  assert.equal((await patchMetadata(op,folder.id,{name:'Renamed'})).name,'Renamed');
  const list=[], updates=[];
  await pages(op,{q:'trashed = false'},rows=>list.push(...rows));
  assert.deepEqual(list.map(i=>i.id),['a','b']);
  const end=await changes(op,await startPageToken(op),rows=>updates.push(...rows));
  assert.equal(end,'done');
  assert.deepEqual(updates.map(i=>i.fileId),['removed','new']);
  op.request=async()=>Response.json({files:[],nextPageToken:'loop'});
  await assert.rejects(pages(op,{},()=>{}),/Пагинация/);
});

test('401, 403, rate limits, retries, abort, no blind POST replay', async () => {
  const {op,controller}=mockDrive();
  const response=(status,reason)=>Response.json({error:{errors:[{reason}]}},{status});
  for (const [status,reason,code] of [[401,'','auth_expired'],[403,'storageQuotaExceeded','storage_quota'],
    [403,'insufficientPermissions','insufficient_permissions'],[403,'accessNotConfigured','service_disabled']]) {
    op.request=async()=>response(status,reason);
    await assert.rejects(metadata(op,'id'),{code});
  }
  assert.equal(retryDelay(new Response(null,{headers:{'Retry-After':'4'}}),0),4000);
  let count=0;
  op.request=async()=>++count<3 ? response(403,'rateLimitExceeded') : Response.json({id:'id'});
  await metadata(op,'id');
  assert.equal(count,3);
  count=0;
  op.request=async()=>{count++;throw Error('offline')};
  await assert.rejects(createFolder(op,{name:'New'}),{code:'uncertain'});
  assert.equal(count,1);
  op.request=async()=>response(429);
  const pending=metadata(op,'id');
  setTimeout(()=>controller.abort(),10);
  await assert.rejects(pending,{name:'AbortError'});
});
