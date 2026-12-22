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

import { inventory, recordBytes, trimCache } from '../src/cloud/google-drive/storage-budget.mjs';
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
  // C6.3-A GAP-2: selective restore still leaves cloud_* untouched; replaceWorkspace
  // fails closed on unverified cloud_fonts and preserves every store.
  await assert.rejects(replaceWorkspace(db,zip.bytes,before),{code:'cloud_blockers'});
  assert.deepEqual(await readWorkspaceSnapshot(db),before);
  for (const name of stores) assert.deepEqual(await read(db,name),[sentinel]);
  await executeSelectiveRestoreTransaction(db,{projects:[{id:'copy'}],generateId:crypto.randomUUID});
  for (const name of stores) assert.deepEqual(await read(db,name),[sentinel]);
  // Once cloud_fonts is a verified recoverable cache entry, clean replace commits
  // atomically and clears proven-recoverable cloud_* caches.
  const verifiedFont = {clientId:'client',accountId:'user',sha256:'sha',fileId:'font-file',verified:true,bytes:new Uint8Array([1,2,3,4]),byteLength:4};
  await put(db,'cloud_fonts',verifiedFont);
  await replaceWorkspace(db,zip.bytes,await readWorkspaceSnapshot(db));
  for (const name of stores) assert.deepEqual(await read(db,name),[]);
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

// Web Locks are supplied by Chromium in the browser suite. This double also
// runs under Node 22, where navigator.locks isn't available.
function lockManager() {
  const keys = new Set();
  return {async request(key, options, run) {
    if (options.mode==='shared') assert.ok(key.endsWith('"source"]'));
    else assert.equal(options.ifAvailable,true);
    if (keys.has(key)) return run(null);
    keys.add(key);
    try { return await run({name:key}); } finally { keys.delete(key); }
  }};
}
async function editing(t, fixture = fixtures[0]) {
  const h = await setup(t);
  const locks = lockManager(), lib = h.bind('editor',{locks});
  const project = await lib.createProject('Проверка');
  const pid = project.projectId, id = fixture.doc.id;
  await lib.copy(pid,[{...fixture,id}],pack,(_,report)=>assert.match(report,/Загружен/));
  const rows = async () => (await lib.listDocuments(pid)).rows;
  const [base] = await rows();
  const copy = () => lib.workingCopy(pid,id);
  const work = copy(), data = await work.open(base);
  const head = async () => (await rows()).find(r=>r.head);
  const save = title => work.save({...data,doc:{...data.doc,title}});
  const revisions = () => [...h.drive.files.values()].filter(f => f.appProperties.kind==='doc-rev');
  return {...h,lib,base,copy,work,data,head,save,rows,revisions,pid,id};
}
const repack = ({doc,dependencies},parentRevisionId) => packDocumentPackage({
  doc,fonts:dependencies.fonts,shapeCatalog:dependencies.shapeCatalogEntries.map(({sectionName:name,shape})=>({name,shapes:[shape]})),
  parentRevisionId,preview,
});

for (const fixture of fixtures) test('C4: immutable round trip '+fixture.name,async t=>{
  const {lib,work,base,save,head,revisions,pid,id,data,db} = await editing(t,fixture);
  await work.send(repack);
  assert.equal(revisions().length,1);
  await save('Название');
  await work.send(repack);
  assert.equal(work.state.dirty,false);
  const child = await head();
  assert.equal(child.parentRevisionId,base.revisionId);
  assert.notEqual(child.thumbFileId,base.thumbFileId);
  const current = await lib.source(pid,id,child.revisionId,{cacheOnly:true});
  assert.deepEqual(current.doc,{...data.doc,title:'Название'});
  assert.deepEqual(current.dependencies.fonts,data.dependencies.fonts);
  assert.equal((await readWorkspaceSnapshot(db)).docs.length,0);
  assert.equal((await read(db,'cloud_docs')).filter(r=>r.revisionId==='').length,1);
  await work.send(repack);
  assert.equal(revisions().length,2);
  await work.close();
});

test('C4: a later edit cannot be acknowledged by an older snapshot, two senders join',async t=>{
  const {work,save,head,revisions} = await editing(t);
  await save('Первая');
  const sending = work.send(async (...args) => { await save('Вторая'); return repack(...args); });
  assert.equal(work.send(repack),sending);
  await sending;
  assert.equal(work.state.dirty,true);
  const parent = await head();
  assert.equal(parent.title,'Первая');
  await work.send(repack);
  const next = await head();
  assert.equal(next.title,'Вторая');
  assert.equal(next.parentRevisionId,parent.revisionId);
  assert.equal(revisions().length,3);
  await work.close();
});

for (const stage of ['thumbnail','source','receipt']) test('C4: restart with uncertain '+stage+', same ID and exact bytes',async t=>{
  const {drive,work,copy,save,base,head,revisions,db} = await editing(t);
  await save('Снимок');
  let accepted = false;
  drive.fault = (call,q) => {
    if (stage==='receipt' && revisions().length===2 && call.id==='files') accepted = true;
    if (stage!=='receipt' && call.method==='POST' && q.has('uploadType') &&
        (stage==='thumbnail' || drive.files.size===9)) accepted = true;
    if (accepted) return Response.json({},{status:403});
  };
  await assert.rejects(work.send(repack));
  assert.equal(work.state.dirty,true);
  const operation = (await read(db,'cloud_docs')).find(r=>r.docId[0]==='outbox').value;
  await save('Новые правки');
  await work.close();
  drive.fault = null;
  const reopened = copy();
  assert.equal((await reopened.open(base)).doc.title,'Новые правки');
  await reopened.send(()=>assert.fail('retry must not repack'));
  const child = await head();
  assert.equal(child.sourceFileId,operation.allocation.fileId);
  assert.deepEqual(drive.media.get(child.sourceFileId),operation.packed.bytes);
  assert.equal(reopened.state.dirty,true);
  await reopened.send(repack);
  assert.equal((await head()).parentRevisionId,child.revisionId);
  assert.equal(revisions().length,3);
  await reopened.close();
});

for (const stage of ['before','after','deleted']) test('C4: protect draft against graph change '+stage,async t=>{
  const {drive,work,copy,save,base,rows,revisions} = await editing(t);
  const [parent] = revisions();
  const branch = () => drive.files.set('remote',{...parent,id:'remote',
    appProperties:{...parent.appProperties,revId:'other',parentRev:base.revisionId}});
  await save('Мои правки');
  if (stage==='deleted') drive.files.delete(parent.id);
  if (stage==='before') branch();
  if (stage==='after') drive.fault = call => { if (call.method==='PUT') branch(); };
  await assert.rejects(work.send(repack),e=>e.conflict);
  assert.ok(work.state.conflict && work.state.dirty);
  if (stage==='after') assert.equal((await rows()).filter(r=>r.head).length,2);
  if (stage==='before') assert.equal(revisions().length,2);
  await work.close();
  const resumed = copy();
  assert.equal((await resumed.open(base)).doc.title,'Мои правки');
  assert.ok(resumed.state.conflict);
  await resumed.close();
  await assert.rejects(copy().evict(base));
});

test('C4: second tab, pin, eviction, cold reopen, expired session and workspace restore',async t=>{
  const {drive,work,copy,base,db,sessions,data} = await editing(t);
  await assert.rejects(copy().open(base),/вкладке/);
  await assert.rejects(copy().evict(base),/вкладке/);
  await work.close();
  await copy().pin(base,true);
  await assert.rejects(copy().evict(base));
  await copy().pin(base,false);
  await copy().evict(base);
  const media = () => drive.calls.filter(c=>c.media && c.kind==='doc-rev').length;
  assert.equal(media(),1);
  const warm = copy();
  await warm.open(base);
  assert.equal(media(),2);
  sessions.get('editor').session.online = false;
  await warm.save({...data,doc:{...data.doc,title:'Без связи'}});
  await assert.rejects(warm.send(repack));
  await warm.close();
  const zip = await createBackup({projects:[{id:'p'}],docs:[],fonts:[],settings:[]});
  // C6.3-A GAP-2: replaceWorkspace blocks while an unsynced cloud draft exists,
  // protecting the sole copy of offline edits.
  await assert.rejects(replaceWorkspace(db,zip.bytes,await readWorkspaceSnapshot(db)),{code:'cloud_blockers'});
  await assert.rejects(copy().evict(base));
  const recovered = copy();
  assert.equal((await recovered.open(base)).doc.title,'Без связи');
  assert.equal(media(),2);
  await recovered.close();
});

test('C4: aborted local write retains last committed generation and can be retried',async t=>{
  const {db,save,work,base,copy} = await editing(t);
  await save('Подтверждена');
  const transact = db.transaction.bind(db);
  db.transaction = (...args) => {
    const tx = transact(...args);
    if (args[1]==='readwrite' && args[0].includes('cloud_docs')) {
      const table = tx.objectStore('cloud_docs'), write = table.put.bind(table);
      table.put = row => {
        const request = write(row);
        if (row.docId[0]==='draft') request.addEventListener('success',()=>tx.abort());
        return request;
      };
    }
    return tx;
  };
  await assert.rejects(save('Не записана'));
  db.transaction = transact;
  assert.equal(work.state.generation,1);
  await work.close();
  const next = copy();
  const data = await next.open(base);
  assert.equal(data.doc.title,'Подтверждена');
  await next.save({...data,doc:{...data.doc,title:'Повтор'}});
  assert.equal(next.state.generation,2);
  await next.close();
});

test('C4: abort after accepted upload rolls back receipt, restart reconciles before clearing the draft',async t=>{
  const {db,save,work,copy,head,revisions} = await editing(t);
  await save('Принята сервером');
  const transact = db.transaction.bind(db);
  db.transaction = (...args) => {
    const tx = transact(...args);
    if (args[1]==='readwrite' && args[0].includes('cloud_docs')) {
      const table = tx.objectStore('cloud_docs'), remove = table.delete.bind(table);
      table.delete = key => {
        const request = remove(key);
        if (key[3][0]==='outbox') request.addEventListener('success',()=>tx.abort());
        return request;
      };
    }
    return tx;
  };
  await assert.rejects(work.send(repack));
  db.transaction = transact;
  assert.equal(revisions().length,2);
  assert.ok(work.state.pending && work.state.dirty);
  await work.close();
  const next = copy(), child = await head();
  assert.equal((await next.open(child)).doc.title,'Принята сервером');
  await next.send(()=>assert.fail('confirmed bytes must survive rollback'));
  assert.equal(next.state.dirty,false);
  assert.equal(revisions().length,2);
  await next.close();
  await copy().evict(child);
  const stored = await read(db,'cloud_docs');
  assert.equal(stored.length,1);
  assert.equal(stored[0].revisionId,'');
});

test('C4: eviction fails closed without authoritative checksum or after a client switch',async t=>{
  const {work,copy,base,revisions,db,switchClient} = await editing(t);
  await work.close();
  const [file] = revisions();
  delete file.sha256Checksum;
  await assert.rejects(copy().evict(base));
  switchClient();
  await assert.rejects(copy().evict(base),/аккаунт/);
  assert.ok((await read(db,'cloud_docs')).some(r=>r.revisionId===base.revisionId && r.verified));
});

test('C4: a real edit while the source PUT is stalled survives confirmation and restart',async t=>{
  const {drive,work,save,copy,head} = await editing(t);
  await save('A');
  let arrived, proceed;
  const waiting = new Promise(resolve=>{arrived=resolve;});
  const gate = new Promise(resolve=>{proceed=resolve;});
  const request = drive.request;
  drive.request = async (url,options)=>{
    if (options?.method==='PUT' && new URL(url).searchParams.get('upload_id')===work.state.pending?.fileId) {
      arrived();
      await gate;
    }
    return request(url,options);
  };
  const transfer = work.send(repack);
  await waiting;
  await save('B');
  proceed();
  await transfer;
  await work.close();
  const child = await head(), next = copy();
  assert.equal(child.title,'A');
  assert.equal((await next.open(child)).doc.title,'B');
  await next.send(repack);
  assert.equal((await head()).parentRevisionId,child.revisionId);
  await next.close();
});

import { unifiedRows, browse, keyFor } from '../src/cloud/google-drive/unified-model.mjs';
import { writeLinked, signature, protectsOriginal } from '../src/cloud/google-drive/linked-local.mjs';

test('C4.1: scoped identity, one card per graph, independent storage flags and combined filters',() => {
  const local = {id:'doc',projectId:'p',title:'Зима',type:'card',updatedAt:2};
  const ctx = {clientId:'client',accountId:'user',catalog:new Map(),states:new Map(),errors:new Map(),busy:new Map()};
  const head = {clientId:'client',accountId:'user',projectId:'p',docId:'doc',title:'Зима',head:true,revisionId:'2',docType:'card'};
  ctx.catalog.set('p',[{...head,head:false,revisionId:'1'},head,{...head,accountId:'alien',docId:'hidden'},
    {...head,clientId:'other',docId:'other'},{...head,projectId:'q',slideCount:4,updatedAt:4},
    {...head,docId:'b',cached:true,work:{pinned:true,dirty:true,error:true}}]);
  const key = keyFor('p','doc');
  ctx.states.set(key,{linked:true,base:head,digest:signature(local)});
  const docs = [local,{...local,id:'old',title:'Лето',updatedAt:1}];
  const rows = unifiedRows(docs,ctx);
  assert.deepEqual(rows.map(r => r.status),['both','local','cloud','error']);
  assert.deepEqual(browse(rows,{storage:'device',sort:'title-desc'}).map(r=>r.docId),['old','doc','b']);
  assert.equal(browse(rows,{query:'  зИМ ',storage:'cloud'}).length,3);
  assert.equal(browse(rows,{type:'series'})[0].projectId,'q');
  for (const storage of ['pending','attention','pinned']) assert.equal(browse(rows,{storage})[0].docId,'b');
  assert.equal(browse(rows,{sort:'updated-asc',project:'p',storage:'local'})[0].title,'Лето');
  ctx.busy.set(key,'Отправка');
  assert.equal(unifiedRows(docs,ctx)[0].status,'busy');
  ctx.busy.clear();
  assert.equal(unifiedRows([{...local,title:'Восстановлен'}],ctx)[0].status,'error');
  ctx.states.set(key,{base:{...head,revisionId:'1'},pinned:true});
  assert.equal(unifiedRows([],ctx)[0].status,'outdated');
  ctx.states.get(key).dirty = true;
  assert.equal(unifiedRows([],ctx)[0].conflict,true);
  ctx.states.set(key,{linked:true,base:head,digest:signature(local)});
  ctx.catalog.get('p').push({...head,conflict:true,revisionId:'branch'});
  assert.equal(unifiedRows(docs,ctx)[0].conflict,true);
});

test('C4.1: durable offline intent, first PUT retry, subsequent edits, restore and account boundaries',async t => {
  const {db,bind,drive} = await setup(t);
  const scope = {clientId:'c3.apps.googleusercontent.com',accountId:'main'};
  const lib = bind('main',{locks:lockManager(),projectName:()=>'Весна'});
  const doc = {...items[0].doc,projectId:'spring'};
  const send = () => lib.workingCopy(doc.projectId,doc.id).resume(({doc},parentRevisionId) =>
    packDocumentPackage({doc,preview,parentRevisionId}),true);
  await writeLinked(db,scope,doc,{attach:true});
  assert.equal(drive.calls.length,0);
  assert.equal((await lib.states('spring')).get(doc.id).dirty,true);
  assert.equal((await bind('other').states('spring')).size,0);
  assert.equal(await protectsOriginal(db,'spring',doc.id),true);
  assert.equal(await protectsOriginal(db,'spring','other'),false);
  // A rescan between the root and its children must not strand the allocation.
  drive.fault = c => c.method==='POST' && drive.files.size===3 ? Response.json({},{status:403}) : null;
  await assert.rejects(send());
  assert.equal((await lib.listProjects())[0].projectId,'spring');
  drive.fault = c => c.method==='PUT' ? Response.json({},{status:403}) : null;
  await assert.rejects(send());
  assert.deepEqual(await read(db,'docs'),[doc]);
  const allocated = (await lib.states('spring')).get(doc.id).pending.fileId;
  const edited = {...doc,title:'Май'};
  await writeLinked(db,scope,edited);
  drive.fault = null;
  const first = await send();
  assert.equal(first.base.sourceFileId,allocated);
  assert.equal(first.dirty,true);
  const second = await send();
  assert.equal(second.base.parentRevisionId,first.base.revisionId);
  assert.equal(second.dirty,false);
  await send();
  assert.equal([...drive.files.values()].filter(f => f.appProperties.kind==='doc-rev').length,2);
  assert.equal([...drive.files.values()].filter(f => f.appProperties.kind==='project-root').length,1);
  assert.equal((await lib.readCatalog('spring')).filter(r=>r.head).length,1);
  await writeLinked(db,scope,{...doc,title:'Новая правка'});
  await put(db,'docs',doc);
  await assert.rejects(writeLinked(db,scope,edited,{expected:signature(doc)}),{stale:true});
  await assert.rejects(send());
  assert.deepEqual(await read(db,'docs'),[doc]);
});

async function lifecycle(t) {
  const h = await setup(t);
  const scope = {clientId:'c3.apps.googleusercontent.com',accountId:'writer'};
  const lib = h.bind('writer',{locks:lockManager(),projectName:()=>'Весна'});
  const projectId = 'atelier', localProject = {id:projectId,name:'Весна',resources:[{id:'one'}]};
  await put(h.db,'projects',localProject);
  const local = {...items[0].doc,projectId};
  const send = () => lib.workingCopy(projectId,local.id).resume(({doc},parentRevisionId) =>
    packDocumentPackage({doc,preview,parentRevisionId}),true);
  const link = (doc,opts) => writeLinked(h.db,scope,doc,opts);
  await link(local,{attach:true});
  await send();
  const project = (await lib.cachedProjects())[0];
  const options = async mode => {
    const {rows} = await lib.listDocuments(projectId);
    return {projectId,localProject,mode,folderId:project.folderId,rows:rows.filter(r=>r.head).map(remote=>({
      remote,docId:remote.docId,local:remote.docId === local.id ? local : null,cloud:true,
    }))};
  };
  return {...h,lib,scope,local,projectId,project,options,send,link};
}

test('C4.1 lifecycle: durable detach retires the graph, rejects stale jobs, permits explicit reattachment',async t=>{
  const {db,lib,local,link,send,drive,options,projectId} = await lifecycle(t);
  const original = {...local};
  const staleState = (await read(db,'cloud_docs')).find(r=>r.docId[0]==='state');
  const staleAccount = (await setup(t));
  staleAccount.drive.request = drive.request;
  const stale = staleAccount.bind('writer',{locks:lockManager(),projectName:()=>'Весна'});
  await put(staleAccount.db,'docs',original);
  await put(staleAccount.db,'cloud_docs',{...staleState,value:{...staleState.value,dirty:true}});
  await lib.changeStorage(await options('detach'));
  assert.deepEqual(await read(db,'docs'),[local]);
  assert.equal((await lib.states(projectId)).size,0);
  assert.equal((await lib.listDocuments(projectId)).rows.length,0);
  assert.equal([...drive.files.values()].filter(f=>f.trashed).length,2);
  const resume = () => stale.workingCopy(projectId,local.id).resume(({doc},parentRevisionId)=>
    packDocumentPackage({doc,preview,parentRevisionId}),true);
  await assert.rejects(resume());
  await put(staleAccount.db,'cloud_docs',{...staleState,value:{...staleState.value,dirty:true,base:{revisionId:null,docType:local.type}}});
  await assert.rejects(resume());
  const {deviceOnlyIds} = await import('../src/cloud/google-drive/linked-local.mjs');
  assert.ok((await deviceOnlyIds(db,projectId)).has(local.id));
  await assert.rejects(link(local,{attach:true}),{stale:true});
  await assert.rejects(send());
  const edited = {...local,title:'Другое название'};
  await put(db,'docs',edited);
  await link(edited,{attach:true,write:false,explicit:true});
  await send();
  assert.equal((await lib.listDocuments(projectId)).rows.length,1);
  assert.equal((await lib.states(projectId)).get(local.id).dirty,false);
});

test('C4.1 lifecycle: eviction verifies bytes, rejects dirty or alien states and reopens cloud-only',async t=>{
  const {db,lib,local,link,send,drive,options,projectId} = await lifecycle(t);
  const before = await options('device'), head = before.rows[0].remote;
  const bytes = drive.media.get(head.sourceFileId);
  drive.media.set(head.sourceFileId,Buffer.alloc(bytes.length));
  await assert.rejects(lib.changeStorage(before),/SHA/);
  drive.media.set(head.sourceFileId,bytes);
  const state = (await read(db,'cloud_docs')).find(r=>r.docId[0]==='state');
  await put(db,'cloud_docs',{...state,accountId:'alien'});
  await assert.rejects(lib.changeStorage(before),/аккаунт/);
  await runStoreRequest(db,'cloud_docs','readwrite',s=>s.delete([state.clientId,'alien',projectId,['state'],local.id]));
  await link(local);
  await assert.rejects(lib.changeStorage(before),/синхронизируй/);
  assert.deepEqual(await read(db,'docs'),[local]);
  await send();
  await assert.rejects(lib.changeStorage(before));
  const optionsNow = await options('device');
  await lib.changeStorage(optionsNow);
  assert.deepEqual(await read(db,'docs'),[]);
  const rows = await lib.readCatalog(projectId);
  assert.equal(rows.length,2);
  assert.ok(rows.every(r=>!r.cached && !r.work));
  const work = lib.workingCopy(projectId,local.id);
  assert.deepEqual((await work.open(rows.find(r=>r.head))).doc,local);
  await work.close();
  const all = await options('delete');
  all.rows[0].local = null;
  await lib.changeStorage(all);
  assert.equal((await lib.listDocuments(projectId)).rows.length,0);
  assert.equal([...drive.files.values()].filter(f=>f.trashed).length,4);
});

test('C4.1 lifecycle: mixed project, partial trash, lost acknowledgement, restart, other files preserved',async t=>{
  const {db,lib,bind,drive,options,projectId,project,local} = await lifecycle(t);
  await lib.copy(projectId,items.slice(1,3),pack,(_,report)=>assert.match(report,/Загружен/));
  const other = {...local,id:'only-here'};
  await put(db,'docs',other);
  const request = await options('project');
  request.rows.push({local:other,docId:other.id});
  drive.files.set('zip',{id:'zip',name:'backup.zip',parents:[project.folderId],appProperties:{app:'karto-backup'}});
  const first = request.rows[0].remote;
  const file = drive.files.get(first.thumbFileId);
  file.ownedByMe = false;
  await assert.rejects(lib.changeStorage(request));
  assert.equal(drive.calls.filter(c=>c.method==='PATCH').length,0);
  file.ownedByMe = true;
  let writes = 0;
  const sendRequest = drive.request;
  drive.request = async (url,params={})=>{
    const response = await sendRequest(url,params);
    if (params.method === 'PATCH' && ++writes===2) return Response.json({},{status:503});
    return response;
  };
  await assert.rejects(lib.changeStorage(request));
  assert.equal((await read(db,'docs')).length,2);
  assert.equal([...drive.files.values()].filter(f=>f.trashed).length,2);
  assert.deepEqual(await bind('second').removals(),[]);
  const fresh = bind('writer');
  const [resume] = await fresh.removals();
  await assert.rejects(bind('alien').changeStorage({resume}));
  drive.request = sendRequest;
  await fresh.changeStorage({resume});
  assert.equal((await fresh.removals()).length,0);
  assert.equal((await fresh.states(projectId)).size,0);
  assert.equal((await read(db,'docs')).length,0);
  assert.deepEqual(await read(db,'projects'),[]);
  assert.equal((await fresh.listProjects()).length,0);
  assert.equal([...drive.files.values()].filter(f=>f.trashed).length,6);
  assert.equal(drive.files.get('zip').trashed,undefined);
  assert.equal(drive.files.get(project.folderId).trashed,undefined);
  assert.equal(drive.files.get(project.folderId).appProperties.kind,'retired-project');
});

test('C4.1 lifecycle: empty Drive project retires without recursive trash',async t=>{
  const {lib,drive} = await setup(t);
  const {projectId,folderId} = await lib.createProject('Пустой');
  drive.files.set('photo',{id:'photo',parents:[folderId],appProperties:{}});
  await lib.changeStorage({mode:'project',projectId,folderId,rows:[]});
  assert.deepEqual(await lib.listProjects(),[]);
  assert.equal(drive.files.get('photo').trashed,undefined);
  assert.equal(drive.files.get(folderId).appProperties.kind,'retired-project');
  await assert.rejects(lib.ensureLocalProject(projectId));
});

test('C4.1 lifecycle: orphan preview and concurrent writer prevent destructive progress',async t=>{
  const {lib,drive,options,db,local} = await lifecycle(t);
  const req = await options('delete');
  const {thumbFileId,sourceFileId} = req.rows[0].remote;
  const thumb = drive.files.get(thumbFileId);
  drive.files.set('orphan',{...thumb,id:'orphan'});
  await assert.rejects(lib.changeStorage(req),/миниатюра/);
  assert.deepEqual(await lib.removals(),[]);
  drive.files.delete('orphan');
  const request = drive.request;
  drive.request = async (url,params={})=>{
    const response = await request(url,params);
    if (params.method === 'POST' && JSON.parse(params.body).appProperties?.kind === 'doc-stop') {
      const file = drive.files.get(sourceFileId);
      drive.files.set('late',{...file,id:'late',appProperties:{...file.appProperties,
        revId:'later',parentRev:file.appProperties.revId,thumbId:''}});
    }
    return response;
  };
  await assert.rejects(lib.changeStorage(req));
  const [resume] = await lib.removals();
  assert.ok(resume);
  assert.ok(drive.files.has('late'));
  await assert.rejects(lib.changeStorage({resume}));
  assert.deepEqual(await read(db,'docs'),[local]);
  assert.equal(drive.calls.filter(c=>c.method==='PATCH').length,0);
});

test('C4.1 lifecycle: after interruption before marker, recheck the full plan before retiring any version',async t=>{
  const {lib,drive,options,db,local} = await lifecycle(t);
  const req = await options('detach');
  drive.fault = c => c.method==='POST' ? Response.json({},{status:403}) : null;
  await assert.rejects(lib.changeStorage(req));
  const [resume] = await lib.removals();
  assert.ok(resume);
  drive.fault = null;
  const file = drive.files.get(req.rows[0].remote.sourceFileId);
  drive.files.set('arrived',{...file,id:'arrived',appProperties:{...file.appProperties,
    revId:'later',parentRev:file.appProperties.revId,thumbId:''}});
  await assert.rejects(lib.changeStorage({resume}));
  assert.equal(drive.files.has(resume.markerId),false);
  assert.deepEqual(await read(db,'docs'),[local]);
  drive.files.delete('arrived');
  await lib.changeStorage({resume});
  assert.equal(drive.files.get(resume.markerId).appProperties.kind,'doc-stop');
  assert.deepEqual(await lib.removals(),[]);
});


test('C6: binary payloads, local resources, linked originals and isolated managed cache',async t=>{
  const {db,drive,base,work,copy} = await editing(t);
  await work.close();
  const bytes = new Uint8Array(23);
  assert.equal(recordBytes(bytes),23);
  assert.equal(recordBytes(bytes.buffer),23);
  assert.equal(recordBytes(new Blob([bytes])),23);
  assert.equal(recordBytes({bytes,alias:bytes}),25);
  const local = {id:'local',projectId:'paper',title:'Рукопись'};
  await put(db,'docs',local);
  await put(db,'projects',{id:'paper',resources:[bytes]});
  await put(db,'fonts',{id:'font',bytes:bytes.buffer});
  await put(db,'cloud_docs',{clientId:'other',accountId:'other',projectId:'paper',docId:['state'],revisionId:'local',value:{linked:true}});
  const calls = drive.calls.length;
  const snapshot = await inventory(db,base);
  assert.equal(snapshot.sizes.linked,recordBytes(local));
  assert.equal(snapshot.sizes.resources,recordBytes([bytes]));
  assert.equal(snapshot.sizes.fonts,recordBytes({id:'font',bytes:bytes.buffer}));
  assert.equal(snapshot.sizes.cache,base.sourceSizeBytes);
  assert.equal(snapshot.available,base.sourceSizeBytes);
  assert.equal(snapshot.history.bytes,base.sourceSizeBytes);
  assert.equal((await inventory(db,null)).available,0);
  assert.equal((await inventory(db,{...base,accountId:'other'})).available,0);
  assert.equal((await inventory(db,base,()=>true)).available,0);
  assert.equal(drive.calls.length,calls);
  await copy().pin(base,true);
  assert.equal((await inventory(db,base)).sizes.offline,base.sourceSizeBytes);
  await copy().pin(base,false);
  const requests = drive.calls.length;
  assert.equal(await copy().evict(base),base.sourceSizeBytes);
  assert.equal(drive.calls.length-requests,2);
  assert.ok(drive.calls.slice(requests).every(c=>c.method==='GET' && !c.media));
  const after = await inventory(db,base);
  assert.equal(after.sizes.cache,0);
  assert.equal(after.history.count,1);
  assert.deepEqual(await read(db,'docs'),[local]);
  await assert.rejects(copy().evict(base));
});

test('C6: LRU stops at the limit, skips failures, supports unlimited and cancellation',async ()=>{
  const snapshot = {sizes:{cache:100},candidates:[3,1,2].map(time=>({time,bytes:25}))};
  const calls = [], job = {success:0,failed:[]};
  const run = limit=>trimCache(snapshot,limit,async item=>{
    calls.push(item.time);
    if (item.time===1) throw Error();
    return item.bytes;
  },job,()=>{});
  assert.equal(await run(Infinity),0);
  assert.equal(await run(75),25);
  assert.deepEqual(calls,[1,2]);
  assert.equal(job.failed.length,1);
  assert.equal(await run(0),50);
  job.cancelled = true;
  assert.equal(await run(0),0);
});

for (const tag of ['title','draft','outbox','removal','local','state','resolution']) {
  test('C6: final transaction rejects a concurrent '+tag+' write',async t=>{
    const {work,copy,drive,base,lib,db,id,pid} = await editing(t);
    await work.close();
    const raw = drive.request;
    let injected = false;
    drive.request = async(url,options)=>{
      const response = await raw(url,options);
      if (!injected) {
        injected = true;
        await put(db,'cloud_docs',{clientId:base.clientId,accountId:base.accountId,projectId:pid,
          docId:tag==='resolution'?[tag,id,'step']:[tag],revisionId:id,
          value:tag==='state'?{...work.state,pinned:true}:{pending:'rename'}});
      }
      return response;
    };
    await assert.rejects(copy().evict(base));
    assert.ok(injected);
    assert.ok((await lib.status(pid,id,base.revisionId)).cached);
    assert.equal((await inventory(db,base)).available,0);
  });
}

test('C6: quota abort during eviction preserves the source and does not change access time',async t=>{
  const {work,copy,lib,db,pid,id,base} = await editing(t);
  await work.close();
  const before = await lib.status(pid,id,base.revisionId);
  assert.ok(before.lastAccessedAt);
  const transact = db.transaction.bind(db);
  db.transaction = (names,mode,...args)=>{
    if (mode==='readwrite' && names.includes('docs')) throw new DOMException('Full','QuotaExceededError');
    return transact(names,mode,...args);
  };
  await assert.rejects(copy().evict(base),{name:'QuotaExceededError'});
  const row = await lib.status(pid,id,base.revisionId);
  assert.ok(row.cached);
  assert.equal(row.lastAccessedAt,before.lastAccessedAt);
});

test('C6: unindexed packages, thumbnails, receipts and pending project metadata remain protected',async t=>{
  const {db,base,work,copy,id,pid} = await editing(t);
  await work.close();
  const scope = {clientId:base.clientId,accountId:base.accountId,projectId:pid};
  const bytes = new Uint8Array(41);
  await put(db,'cloud_docs',{...scope,docId:'unknown',revisionId:'unknown',bytes});
  await put(db,'cloud_thumbs',{...scope,thumbFileId:'unknown',revisionId:'unknown',bytes});
  await put(db,'cloud_docs',{...scope,docId:id,revisionId:'',packed:{bytes}});
  await put(db,'cloud_docs',{...scope,docId:['project'],revisionId:'',pending:{name:'Новое'}});
  for (const metadataOnly of [true,false]) {
    const snapshot = await inventory(db,scope,()=>false,metadataOnly);
    assert.equal(snapshot.available,0);
    assert.equal(snapshot.diagnostics.operations,1);
    assert.equal(snapshot.diagnostics.uploads,1);
    if (!metadataOnly) {
      assert.equal(snapshot.diagnostics.orphans,1);
      assert.equal(snapshot.diagnostics.unmatchedThumbs,1);
      assert.ok(snapshot.sizes.queue>=bytes.length);
    }
  }
  const before = await read(db,'cloud_docs');
  await assert.rejects(copy().evict(base));
  assert.deepEqual(await read(db,'cloud_docs'),before);
});

test('C6: disconnect, export lease, changed package and late account switch never commit eviction',async t=>{
  const {db,base,work,copy,drive,sessions,switchClient,lib,pid,id} = await editing(t);
  await work.close();
  const session = sessions.get('editor').session;
  session.online = false;
  await assert.rejects(copy().evict(base));
  session.online = true;
  const raw = drive.request;
  let release, started;
  const gate = new Promise(resolve=>release=resolve);
  const reading = new Promise(resolve=>started=resolve);
  drive.request = async(...args)=>{ started(); await gate; return raw(...args); };
  const detached = lib.exportSource(base);
  await reading;
  await assert.rejects(copy().evict(base),/вкладке/);
  release();
  await detached;
  const source = (await read(db,'cloud_docs')).find(r=>r.docId===id && r.revisionId===base.revisionId);
  let mutated = false;
  drive.request = async(...args)=>{
    if (!mutated) {
      mutated = true;
      const bytes = source.bytes.slice();
      bytes[0] ^= 1;
      await put(db,'cloud_docs',{...source,bytes});
    }
    return raw(...args);
  };
  await assert.rejects(copy().evict(base));
  assert.ok(mutated && (await lib.status(pid,id,base.revisionId)).cached);
  await put(db,'cloud_docs',source);
  drive.request = async(...args)=>{ switchClient(); return raw(...args); };
  await assert.rejects(copy().evict(base));
  assert.ok((await read(db,'cloud_docs')).some(r=>r.docId===id && r.revisionId===base.revisionId));
});

test('C6.2.5: explicit device snapshot export avoids Drive while online',async t=>{
  const {base,work,drive,lib} = await editing(t);
  await work.close();
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const request = drive.request;
  drive.request = async (...args) => { started.resolve(); await gate.promise; return request(...args); };
  const remoteCheck = lib.exportSource(base);
  await started.promise;
  const start = performance.now();
  try {
    let checked = false;
    remoteCheck.then(()=>{ checked = true; },()=>{ checked = true; });
    const snapshot = await lib.exportSource(base,undefined,{preferDevice:true});
    console.log('C6.2.5 cached export with blocked Drive (ms)',Math.round(performance.now()-start));
    assert.equal(checked,false);
    assert.equal(snapshot.manifest.revisionId,base.revisionId);
    assert.equal(snapshot.packageSha256,base.sourceSha256);
  } finally { gate.resolve(); await remoteCheck; }
});
