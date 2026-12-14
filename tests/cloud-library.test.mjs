import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase, runStoreRequest } from '../src/storage/indexeddb.mjs';
import { createBackup } from '../src/backup/archive.mjs';
import { replaceWorkspace } from '../src/backup/replace.mjs';
import { executeSelectiveRestoreTransaction } from '../src/backup/selective-restore.mjs';
import { readWorkspaceSnapshot } from '../src/backup/storage.mjs';
import { MOBILE_LIMITS, packDocumentPackage } from '../src/cloud/package.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { resolveHeads } from '../src/cloud/google-drive/catalog.mjs';
import { createSyntheticPng } from '../research/drive-cloud-c0/thumbnail.mjs';
import { examples } from '../scripts/c2/fixtures.mjs';
import { mockDrive } from './cloud-drive-mock.mjs';

globalThis.IDBKeyRange = IDBKeyRange;
const fixtures = await examples();
const preview = {bytes:createSyntheticPng({width:24,height:30}),ext:'png'};
const items = fixtures.filter(f => ['single-card','series-card','template','complex-rich-text','series-template'].includes(f.name))
  .map(f => ({...f,id:f.doc.id}));
const pack = (f,p) => packDocumentPackage({...f,doc:{...f.doc,projectId:p.projectId},preview});
const read = (db,name) => runStoreRequest(db,name,'readonly',s => s.getAll());
const put = (db,name,row) => runStoreRequest(db,name,'readwrite',s => s.put(row));

async function setup(t) {
  const db = await openDatabase({indexedDB:new IDBFactory()});
  t.after(() => db.close());
  const drive = mockDrive(), sessions = new Map();
  let clientId = 'c3.apps.googleusercontent.com';
  function bind(accountId = 'a',options = {}) {
    const session = {
      online:true,
      view:() => ({accountId,clientId,status:session.online?'connected':'expired'}),
      withDriveOperation:(fn,{signal = new AbortController().signal}) =>
        fn({request:drive.request,signal,check:() => signal.throwIfAborted()}),
    };
    sessions.set(accountId,{session,name:'Одинаковое имя'});
    return createCloudLibrary({db,accountId,manager:{get:id=>sessions.get(id),view:()=>({clientId})},...options});
  }
  const lib = bind();
  return {lib,drive,db,bind,sessions,switchClient(){clientId = 'other.apps.googleusercontent.com';}};
}

test('C3: v3 open tab blocks upgrade, retry preserves all records including personal settings, both ZIP paths ignore cloud',async t => {
  const indexedDB = new IDBFactory();
  const old = await new Promise(resolve => {
    const r = indexedDB.open('kartochnaya_local_v1',3);
    r.onupgradeneeded = () => {
      for (const name of ['projects','docs','fonts','settings']) r.result.createObjectStore(name,{keyPath:name==='settings'?'key':'id'});
    };
    r.onsuccess = () => resolve(r.result);
  });
  await put(old,'projects',{id:'demo',resources:[{id:'image',src:'data:image/png;base64,AAAA'}]});
  await put(old,'docs',{id:'doc',projectId:'demo',width:320,height:240,elements:[]});
  await put(old,'fonts',{id:'font',data:'data:font/ttf;base64,AA=='});
  for (const key of ['shapes-v1','list-markers-v1','custom']) await put(old,'settings',{key,markers:['•']});
  const before = await readWorkspaceSnapshot(old);
  let blocked = false;
  await assert.rejects(openDatabase({indexedDB,onBlocked(){blocked = true;}}),{name:'InvalidStateError'});
  assert.equal(blocked,true);
  old.close();
  const db = await openDatabase({indexedDB});
  t.after(()=>db.close());
  assert.equal(db.version,4);
  assert.deepEqual(await readWorkspaceSnapshot(db),before);
  const stores = [...db.objectStoreNames].filter(n=>n.startsWith('cloud_'));
  const sentinel = {clientId:'client',accountId:'user',projectId:'demo',docId:'doc',revisionId:'rev',thumbFileId:'file',sha256:'sha'};
  for (const name of stores) await put(db,name,sentinel);
  const zip = await createBackup({projects:[{id:'new'}],docs:[],fonts:[],settings:[]});
  await replaceWorkspace(db,zip.bytes,before);
  await executeSelectiveRestoreTransaction(db,{projects:[{id:'copy'}],generateId:crypto.randomUUID});
  for (const name of stores) assert.deepEqual(await read(db,name),[sentinel]);
});

test('C3: interrupted plan resumes by ID, same folder names and other namespaces remain independent',async t => {
  const {lib,drive,bind} = await setup(t);
  drive.files.set('alien',{id:'alien',mimeType:'application/vnd.google-apps.folder',name:'КАРТОЧНАЯ',appProperties:{app:'karto-cloud-c0',kind:'cloud-root'}});
  drive.fault = c => c.method==='POST' && drive.files.size === 4 ? Response.json({},{status:403}) : null;
  await assert.rejects(lib.createProject('Demo'),/403/);
  drive.fault = null;
  const again = bind();
  const p = await again.createProject('Demo');
  assert.equal(drive.files.size,7);
  const q = await again.createProject('Demo');
  assert.notEqual(p.projectId,q.projectId);
  assert.equal(drive.files.size,11);
  drive.files.get(p.folderId).name='Renamed';
  assert.equal((await again.listProjects()).find(f=>f.projectId===p.projectId).name,'Renamed');
});

test('C3: all slides, fonts, repeat, pagination, isolated caches, no media during scan, one immutable source offline',async t => {
  const {lib,drive,db,bind,sessions,switchClient} = await setup(t);
  const {projectId} = await lib.createProject('A');
  const results = [];
  await lib.copy(projectId,items,pack,(item,msg)=>results.push(msg));
  assert.equal(results.length,5);
  assert.ok(results.every(msg=>msg.startsWith('Загружен')),results.join());
  const count = drive.files.size;
  await lib.copy(projectId,items,pack,(item,msg)=>assert.match(msg,/Пропущен/));
  assert.equal(drive.files.size,count);
  drive.calls.length = 0;
  drive.pageSize = 2;
  const {rows} = await lib.listDocuments(projectId);
  assert.equal(rows.length,5);
  assert.equal(rows.filter(r=>r.slideCount===3).length,2);
  assert.equal(drive.calls.length,3);
  assert.ok(rows.every(r=>!r.cached && r.head && !r.conflict));
  const rich = rows.find(r=>r.docId===items.find(f=>f.name==='complex-rich-text').id);
  await lib.thumbnail(rich);
  await lib.thumbnail(rich);
  assert.equal(drive.calls.filter(c=>c.media && c.kind==='doc-thumb').length,1);
  assert.equal(drive.calls.filter(c=>c.media && c.kind==='doc-rev').length,0);
  const args = [projectId,rich.docId,rich.revisionId];
  const result = await lib.source(...args);
  assert.equal(result.doc.id,rich.docId);
  assert.deepEqual(result.dependencies.fonts.map(f=>f.family),['C2 Demo','C2 Demo']);
  sessions.get('a').session.online = false;
  assert.equal((await lib.dependencies(...args,{cacheOnly:true})).fonts.length,2);
  assert.equal(drive.calls.filter(c=>c.media && c.kind==='doc-rev').length,1);
  assert.deepEqual(await read(db,'docs'),[]);
  const b = bind('b');
  assert.deepEqual(await b.cachedProjects(),[]);
  assert.deepEqual(await b.readCatalog(projectId),[]);
  assert.equal(await b.thumbnail(rich),null);
  await assert.rejects(b.source(...args),/отсутствует/);
  await b.listDocuments(projectId);
  assert.equal((await b.readCatalog(projectId)).some(r=>r.cached),false);
  switchClient();
  await assert.rejects(lib.readCatalog(projectId),/другой аккаунт/);
  assert.deepEqual(await bind().readCatalog(projectId),[]);
});

test('C3: partial failure, cancellation, persisted allocation and original bytes on retry',async t => {
  const {lib,drive,bind,db} = await setup(t);
  const {projectId} = await lib.createProject('A');
  const cancel = new AbortController(), results = [];
  drive.fault = c => c.method==='PUT' && drive.media.size===2 ? Response.json({},{status:403}) : null;
  await lib.copy(projectId,items,pack,(item,msg)=>{
    results.push(msg);
    if (results.length===2) cancel.abort();
  },cancel.signal);
  assert.match(results[0],/Загружен/);
  assert.match(results[1],/Не подтверждён.*403/);
  assert.equal(results.length,2);
  const receipt = (await read(db,'cloud_docs')).find(r=>r.packed);
  drive.fault = null;
  const again = bind();
  await again.copy(projectId,[items[1]],()=>assert.fail('repack'),(item,msg)=>results.push(msg));
  assert.match(results[2],/Загружен/);
  assert.deepEqual(drive.media.get(receipt.allocation.fileId),receipt.packed.bytes);
});

test('C3: failed page leaves catalog untouched, mobile preflight, changed IDs, bad SHA, lost source remains cached',async t => {
  const {lib,drive,bind} = await setup(t);
  const {projectId} = await lib.createProject('A');
  await lib.copy(projectId,items.slice(0,2),pack,()=>{});
  const {rows} = await lib.listDocuments(projectId);
  const r = rows[0], file = drive.files.get(r.sourceFileId);
  const args = [projectId,r.docId,r.revisionId];
  drive.pageSize = 1;
  drive.fault = (_,q) => q.has('pageToken') ? Response.json({incompleteSearch:true,files:[]}) : null;
  await assert.rejects(lib.listDocuments(projectId),/Неполный/);
  assert.deepEqual(await lib.readCatalog(projectId),rows);
  drive.fault = null;
  file.appProperties.revId='changed';
  await assert.rejects(lib.source(...args),/отличается/);
  file.appProperties.revId=r.revisionId;
  const size = file.size;
  file.size = String(MOBILE_LIMITS.maxArchiveBytes+1);
  await lib.listDocuments(projectId);
  const phone = bind('a',{limits:MOBILE_LIMITS});
  await assert.rejects(phone.source(...args),/лимит/);
  assert.equal(drive.calls.filter(c=>c.media).length,0);
  file.size = size;
  await phone.listDocuments(projectId);
  drive.media.get(file.id)[0]^=1;
  await assert.rejects(phone.source(...args),/SHA-256/);
  drive.media.get(file.id)[0]^=1;
  await phone.source(...args);
  drive.files.delete(file.id);
  const missing = (await phone.listDocuments(projectId)).rows.find(v=>v.docId===r.docId);
  assert.ok(missing.cached && missing.missingRemote);
  assert.equal((await phone.source(...args)).manifest.docId,r.docId);
});

test('C3: DAG retains competing heads, both parents, cycles, missing parents and tombstones',()=>{
  const rev = (revisionId,parentRevisionId,mergedRev) => ({docId:'d',revisionId,parentRevisionId,mergedRev});
  const rows = [rev('a'),rev('b','a'),{...rev('c','a'),deleted:true}];
  resolveHeads(rows);
  assert.deepEqual(rows.filter(r=>r.head && r.conflict).map(r=>r.revisionId),['b','c']);
  rows.push(rev('d','b','c'));
  resolveHeads(rows);
  assert.equal(rows.some(r=>r.conflict),false);
  rows.push(rev('e','d','missing'),rev('x','y'),rev('y','x'));
  resolveHeads(rows);
  assert.ok(rows[4].missingParent && rows.every(r=>r.conflict && r.cycle));
});

test('C3: duplicate, malformed and deleted revisions stay explicit and never start an implicit download',async t=>{
  const {lib,drive} = await setup(t);
  const {projectId} = await lib.createProject('Duplicates');
  await lib.copy(projectId,[items[0]],pack,()=>{});
  const file = [...drive.files.values()].find(f=>f.appProperties.kind==='doc-rev');
  drive.files.set('duplicate',{...file,id:'duplicate'});
  drive.files.set('bad',{...file,id:'bad',appProperties:{...file.appProperties,dims:'1x1x5001'}});
  drive.files.set('deleted',{...file,id:'deleted',appProperties:{...file.appProperties,deleted:'1',docId:'gone'}});
  const {rows,invalid} = await lib.listDocuments(projectId);
  assert.equal(invalid,1);
  assert.equal(rows.length,2);
  assert.ok(rows.some(r=>r.deleted));
  assert.ok(rows.some(r=>r.duplicate && r.conflict));
  for (const r of rows) await assert.rejects(lib.source(projectId,r.docId,r.revisionId),/копии/);
  assert.equal(drive.calls.some(c=>c.media),false);
});

test('C3: cancellation inside a multi-batch transaction rolls back every row',async t=>{
  const {lib,drive,db} = await setup(t);
  const {projectId} = await lib.createProject('Many');
  await lib.copy(projectId,[items[0]],pack,()=>{});
  const {rows} = await lib.listDocuments(projectId);
  const original = drive.files.get(rows[0].sourceFileId);
  for (let i=0;i<400;i++) {
    const id = 'copy'+i;
    drive.files.set(id,{...original,id,appProperties:{...original.appProperties,docId:id}});
  }
  const cancel = new AbortController();
  const transact = db.transaction.bind(db);
  db.transaction = (...args) => {
    const tx = transact(...args);
    if (args[1]==='readwrite' && tx.objectStoreNames.contains('cloud_catalog')) {
      const table = tx.objectStore('cloud_catalog'), write = table.put.bind(table);
      table.put = row => {
        const request = write(row);
        request.addEventListener('success',()=>cancel.abort());
        return request;
      };
    }
    return tx;
  };
  await assert.rejects(lib.listDocuments(projectId,cancel.signal),{name:'AbortError'});
  assert.deepEqual(await lib.readCatalog(projectId),rows);
});

test('C3: account change cancels pending requests and IndexedDB quota never clears local data',async t=>{
  const {drive,bind,db} = await setup(t);
  const active = new AbortController();
  const lib = bind('first',{signal:active.signal});
  const {projectId} = await lib.createProject('Offline');
  await lib.copy(projectId,[items[0]],pack,()=>{});
  const {rows} = await lib.listDocuments(projectId);
  drive.fault = () => {active.abort();};
  await assert.rejects(lib.listDocuments(projectId),{name:'AbortError'});
  drive.fault = null;
  const other = bind('other');
  assert.deepEqual(await other.readCatalog(projectId),[]);
  const back = bind('first');
  assert.deepEqual(await back.readCatalog(projectId),rows);
  const transact = db.transaction.bind(db);
  db.transaction = (...args) => {
    if (args[1]==='readwrite' && args[0]==='cloud_docs') throw new DOMException('Full','QuotaExceededError');
    return transact(...args);
  };
  await assert.rejects(back.source(projectId,rows[0].docId,rows[0].revisionId),{name:'QuotaExceededError'});
  assert.deepEqual(await back.readCatalog(projectId),rows);
  assert.equal((await read(db,'cloud_docs')).length,1); // upload receipt only
});
