import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { signature } from './linked-local.mjs';
import { metadata } from './transport.mjs';
import { sha256Hex } from '../../exchange/sha256.mjs';
import { scanCatalog, resolveHeads, isRevisionAncestor } from './catalog.mjs';
import { assertRevision, decodeDocRevisionProperties, reserveRevision, saveRevision } from './documents.mjs';

const store = 'cloud_docs';
const range = prefix => IDBKeyRange.bound(prefix, [...prefix, []], false, true);
const problem = message => Object.assign(Error(message), { userMessage: true });
const conflict = () => Object.assign(problem('Есть другая версия или файл пропал из Google Drive. Сохрани свои правки в .kartodoc.'), { conflict: true });
const busy = () => problem('Документ уже открыт или отправляется. Закрой его в другой вкладке или дождись завершения отправки.');
const same = (base, row) => base && row && base.revisionId === row.revisionId &&
  base.sourceFileId === row.sourceFileId && base.sourceSha256 === row.sourceSha256;

// Drive IDs are strings. An array in the docId key component cannot collide
// with any C3 source or receipt, including the empty revisionId sentinel.
export async function workingStates(db, prefix, signal) {
  const keys = [...prefix, ['state']];
  const rows = await runStoreRequest(db, store, 'readonly', s => s.getAll(range(keys)), signal);
  return new Map(rows.map(row => [row.revisionId, row.value]));
}

export function canEvictLocalCopy(state, row, hash, { open = false, shared = 0 } = {}) {
  return !!row?.head && !row.conflict && !row.deleted && !row.duplicate && !row.missingRemote &&
    !row.missingParent && !row.cycle && !state?.linked && !state?.dirty && !state?.pending && !state?.pinned &&
    !state?.conflict && !state?.error && !open && !shared && !!hash && hash === row.sourceSha256 &&
    (!state || same(state.base, row));
}

function acquire(locks, key) {
  if (!locks) throw problem('Для безопасного редактирования нужен браузер с поддержкой блокировки вкладок (Web Locks).');
  return new Promise((resolve, reject) => {
    const held = locks.request('karto-drive:' + JSON.stringify(key), { ifAvailable:true }, lock => {
      if (!lock) { reject(busy()); return; }
      return new Promise(release => resolve(() => { release(); return held; }));
    }).catch(reject);
  });
}

function headOf(rows, invalid) {
  const heads = rows.filter(r => r.head);
  if (invalid || heads.length !== 1 || rows.some(r => r.conflict || r.duplicate || r.missingParent ||
      r.deleted || r.missingRemote || r.cycle)) throw conflict();
  return heads[0];
}

// One Web Lock spans open → edit → close, including any outstanding upload.
// Short read-modify-write transactions allow edits during packing and I/O.
export function workingCopy({ db, prefix, projectId, docId, library, remote, check, limits, locks }) {
  const scope = [...prefix, projectId];
  const key = tag => [...scope, [tag], docId];
  const record = (tag, value) => ({clientId:prefix[0], accountId:prefix[1], projectId,
    docId:[tag], revisionId:docId, value});
  let release, sending, state, fresh = false;
  const read = async tag => (await runStoreRequest(db,store,'readonly',s => s.get(key(tag))))?.value;
  async function lock() {
    check();
    const unlock = await acquire(locks,[...scope,docId]);
    try {
      check();
      const plan = (await runStoreRequest(db,store,'readonly',s => s.get([...scope,['removal'],''])))?.value;
      if (await read('removal') || plan && (plan.mode === 'project' || plan.ids.includes(docId)))
        throw problem('Сначала заверши удаление в этом проекте.');
      state = await read('state');
      release = unlock;
    } catch (error) { unlock(); throw error; }
  }
  function close() {
    const unlock = release;
    if (!unlock) return;
    if (sending) return sending.then(close,close);
    release = null;
    return unlock();
  }
  async function update(change, signal) {
    if (!release) throw busy();
    let next, failure;
    await runStoreTransaction(db,[store],'readwrite',access => {
      const table = access(store), req = table.get(key('state'));
      req.onsuccess = () => {
        try {
          signal?.throwIfAborted();
          next = change(req.result?.value, table);
          if (next) table.put(record('state', next));
          else table.delete(key('state'));
        } catch (error) { failure = error; table.transaction.abort(); }
      };
    }).catch(error => { throw failure || error; });
    state = next;
  }
  async function versions(cancel) {
    const {rows,invalid,epochs,retired} = await library.listDocuments(projectId,cancel);
    if (retired || state?.linked && !state.base.revisionId && (state.epoch || '') !== (epochs.get(docId) || '')) throw conflict();
    const history = rows.filter(r => r.docId === docId);
    // A first upload is the only operation allowed to start without a head.
    if (!history.length && !invalid && state?.linked && !state.base.revisionId) return {head:null,history};
    return {head:headOf(history,invalid), history};
  }
  async function graph(cancel) {
    return (await versions(cancel)).head;
  }
  function compatible(row) {
    if (!row) return state?.linked && !state.base.revisionId;
    const op = state?.pending;
    return same(state?.base,row) || (op && op.revisionId === row.revisionId &&
      op.fileId === row.sourceFileId && op.sha256 === row.sourceSha256 && row.parentRevisionId === state.base.revisionId);
  }
  async function open(selected,cancel) {
    await lock();
    try {
      if (state?.linked || selected.clientId !== prefix[0] || selected.accountId !== prefix[1]) throw conflict();
      const local = await library.status(projectId,docId,selected.revisionId);
      assertRevision(local,selected);
      let row = local, history = [], disputed = false;
      fresh = false;
      if (library.connected()) {
        try { ({head:row, history} = await versions(cancel)); fresh = true; }
        catch (error) {
          cancel?.throwIfAborted();
          if (error.conflict) disputed = true;
          else if (!state && !local.cached) throw error;
        }
      }
      if (!fresh) {
        history = (await library.readCatalog(projectId)).filter(r => r.docId === docId);
        try { row = headOf(history,0); } catch { disputed = true; }
      }
      let data;
      if (state?.dirty || state?.pending) {
        data = await read('draft');
        if (!data || data.generation !== state.generation || data.doc.id !== docId || data.doc.projectId !== projectId)
          throw problem('Не удалось прочитать правки на устройстве. Исходник сохранён отдельно.');
        disputed ||= !compatible(row);
      } else {
        if (disputed && !state && !local.cached) throw conflict();
        if (state && !disputed && row && state.base?.revisionId && row.revisionId !== state.base.revisionId &&
            !isRevisionAncestor(history, state.base.revisionId, row.revisionId)) {
          disputed = true;
        }
        if (state && (disputed || (!fresh && !row.cached))) row = state.base;
        const decoded = await library.source(projectId,docId,row.revisionId,{cacheOnly:!fresh,cancel});
        data = {doc:decoded.doc, dependencies:decoded.dependencies, warnings:decoded.warnings};
      }
      check();
      cancel?.throwIfAborted();
      const {work, ...base} = row;
      // Recovery and emergency export must still work when a full device
      // cannot write even access metadata. A later edit must commit normally.
      await update(old => ({
        generation:0, ...old, base:old?.dirty ? old.base : base, conflict:disputed,
        lastAccessedAt:Date.now(),
      }),cancel).catch(error => {
        if (error.name !== 'QuotaExceededError' || !state || (!state.dirty && !same(state.base,base))) throw error;
        state = {...state,conflict:disputed,base:state.dirty ? state.base : base};
      });
      return data;
    } catch (error) { close(); throw error; }
  }
  async function save(data,signal,updatingFrom) {
    if (data.doc.id !== docId || data.doc.projectId !== projectId) throw Error('Неверный документ');
    // Keep the original account key even if OAuth expires during a local write.
    await update((old,table) => {
      // An incoming head can commit between the last tab check and a
      // user's autosave. The edit still descends from the displayed base.
      if (updatingFrom && !same(old.base,updatingFrom)) old = {...old,base:updatingFrom,conflict:true};
      const generation = old.generation+1;
      table.put(record('draft',{...data,generation}));
      const {title,updatedAt,width,height,slides} = data.doc;
      return {...old,generation,dirty:true,lastAccessedAt:Date.now(),
        summary:{title,updatedAt,width,height,slideCount:slides?.length || 1}};
    },signal);
  }
  async function pin(selected,pinned,cancel) {
    if (release) {
      if (!same(state?.base,selected) || state.conflict) throw conflict();
      await update(old => ({...old,pinned}),cancel);
      return state;
    }
    try {
      if (pinned) {
        await open(selected,cancel);
        if (state.conflict) throw conflict();
      }
      else await lock();
      await update(old => ({...old,base:old?.base || selected,pinned}),cancel);
      return state;
    } finally { await close(); }
  }
  async function evict(selected,cancel,allowed = () => true) {
    await lock();
    try {
      // Detached exports can run concurrently with an editor. Their short
      // shared read lease is independent of the editor's lifetime lock.
      const unlock = await acquire(locks,[...scope,docId,'source']);
      try {
        return await verifiedEviction(selected,cancel,allowed);
      } finally { await unlock(); }
    } finally { await close(); }
  }

  async function verifiedEviction(selected,cancel,allowed) {
    function guard(current) {
      check();
      cancel?.throwIfAborted();
      if (!library.connected() || globalThis.navigator?.onLine === false || !allowed(current)) throw busy();
    }
    guard();
    if (selected.clientId !== prefix[0] || selected.accountId !== prefix[1] ||
        selected.projectId !== projectId || selected.docId !== docId) throw conflict();
    const history = await runStoreRequest(db,'cloud_catalog','readonly',s=>s.getAll(range([...scope,docId])));
    const head = headOf(history);
    assertRevision(head,selected);
    guard(head);
    if (!canEvictLocalCopy(state,head,head.sourceSha256)) throw conflict();
    const keys = await runStoreRequest(db,store,'readonly',s=>s.getAllKeys(range([...scope,docId])));
    const ids = new Set(keys.map(k=>k[4]).filter(Boolean));
    const cached = history.filter(r=>ids.has(r.revisionId)).sort((a,b)=>Number(a.head)-Number(b.head));
    if (!ids.has(head.revisionId) || cached.length !== ids.size) throw conflict();
    let hash;
    for (const row of cached) {
      guard();
      const decoded = await library.source(projectId,docId,row.revisionId,{cacheOnly:true,cancel,touchAccess:false});
      hash = decoded.packageSha256;
      const file = await remote(op => metadata(op,row.sourceFileId),cancel);
      const actual = decodeDocRevisionProperties(file);
      if (!actual || file.sha256Checksum !== hash) throw conflict();
      assertRevision(actual,row);
    }
    // Re-read ancestry and stop markers after validating the individual files.
    const scan = await remote(op => scanCatalog(op,projectId,docId),cancel);
    const live = resolveHeads(scan.rows.filter(r=>r.docId === docId));
    assertRevision(headOf(live,scan.invalid || scan.retired),head);
    const revisions = new Map(live.map(r=>[r.revisionId,r]));
    for (const row of cached) assertRevision(revisions.get(row.revisionId),row);
    let failure, freed = 0;
    await runStoreTransaction(db,[store,'cloud_catalog','docs'],'readwrite',access=>{
      const table = access(store);
      const verify = fn => () => {
        try { guard(); fn(); }
        catch (error) { failure = error; table.transaction.abort(); }
      };
      const old = table.get(key('state'));
      const title = table.get(key('title'));
      const project = table.get([...scope,['project'],'']);
      const receipt = table.get([...scope,docId,'']);
      const blockers = ['draft','outbox','local','removal'].map(tag=>table.getKey(key(tag)));
      blockers.push(table.getKey([...scope,['removal'],'']),
        table.getKey(IDBKeyRange.bound([...scope,['resolution',docId]],[...scope,['resolution',docId,[]]])));
      const original = access('docs').get(docId);
      const entries = access('cloud_catalog').getAll(range([...scope,docId]));
      const packages = table.getAllKeys(range([...scope,docId]));
      packages.onsuccess = verify(()=>{
        const work = old.result?.value, name = title.result?.value;
        const latest = headOf(entries.result);
        assertRevision(latest,head);
        if (old.result && !work || title.result && !name || !canEvictLocalCopy(work,latest,hash) ||
            work?.lastAccessedAt !== state?.lastAccessedAt ||
            latest.lastAccessedAt !== head.lastAccessedAt || original.result?.projectId === projectId ||
            blockers.some(r=>r.result) || project.result?.pending || name?.pending || name?.flight || name?.conflict ||
            receipt.result && !receipt.result.confirmed ||
            packages.result.some(k=>k[4] && !ids.has(k[4]))) throw conflict();
        // One package at a time, under the write lock. Abort rolls back every
        // deletion if even the last package changed during the network checks.
        function remove(index) {
          if (index === cached.length) { table.delete(key('state')); return; }
          const row = cached[index], id = [...scope,docId,row.revisionId];
          const request = table.get(id);
          request.onsuccess = verify(()=>{
            const data = request.result;
            if (!data?.verified || data.bytes?.byteLength !== row.sourceSizeBytes ||
                sha256Hex(data.bytes) !== row.sourceSha256) throw conflict();
            freed += data.bytes.byteLength;
            table.delete(id);
            remove(index+1);
          });
        }
        remove(0);
      });
    }).catch(error=>{throw failure || error;});
    state = null;
    return freed;
  }

  async function upload(pack) {
    check();
    if (!state?.dirty) return;
    if (state.conflict) throw conflict();
    let local;
    if (state.linked) {
      // Local saves do not wait for this Web Lock. Read the durable intent
      // and the corresponding model together, even during an older replay.
      let snapshot, model;
      await runStoreTransaction(db,['docs',store],'readonly',access => {
        snapshot = access(store).get(key('state'));
        model = access('docs').get(docId);
      });
      state = snapshot.result?.value;
      local = model.result;
      if (!state?.linked || !local || signature(local) !== state.digest) throw conflict();
    }
    const base = state.base;
    let operation = await read('outbox');
    if (!operation) {
      if (state.pending) throw problem('Не удалось прочитать отправляемый файл. Сохрани правки в .kartodoc.');
      const draft = state.linked ? {doc:local,generation:state.generation} : await read('draft');
      if (!draft || draft.generation !== state.generation || draft.doc.id !== docId ||
          draft.doc.projectId !== projectId) throw conflict();
      const packed = await pack(draft,base.revisionId);
      const m = packed.manifest;
      if (m.docId !== docId || m.projectId !== projectId || m.parentRevisionId !== base.revisionId ||
          m.docType !== base.docType || !m.previewPath) throw Error('Неверный снимок или отсутствует миниатюра');
      operation = {packed,generation:draft.generation};
      // Even if allocation fails or the browser closes, retry the same bytes.
      await update((old,table) => {
        table.add(record('outbox',operation));
        return {...old,pending:{revisionId:m.revisionId,sha256:packed.sha256}};
      });
    }
    const {packed,generation} = operation;
    if (packed.manifest.revisionId !== state.pending?.revisionId || packed.sha256 !== state.pending.sha256 ||
        packed.manifest.parentRevisionId !== base.revisionId || packed.manifest.docId !== docId ||
        packed.manifest.projectId !== projectId || generation > state.generation) throw conflict();
    const project = state.linked && !base.revisionId ? await library.ensureLocalProject(projectId) :
      (await library.listProjects()).find(p => p.projectId === projectId);
    const folderId = project?.dirs[base.docType === 'template' ? 'templates-dir' : 'cards-dir'];
    if (!folderId || !project.dirs['thumbs-dir'] || project.ambiguous || project.missingRemote) throw conflict();
    if (!operation.allocation) {
      operation.allocation = await remote(op => reserveRevision(op,true,packed.extraPreviews?.length));
      await update((old,table) => {
        table.put(record('outbox',operation));
        return {...old,pending:{...old.pending,fileId:operation.allocation.fileId}};
      });
    }
    // A previous attempt may already be visible as the unique head. Replay
    // both creates with the same IDs so C2 verifies both files via 409/GET.
    if (!compatible(await graph())) throw conflict();
    const {entry} = await remote(op => saveRevision(op,packed,{
      folderId,thumbnailFolderId:project.dirs['thumbs-dir'],allocation:operation.allocation,limits,epoch:base.epoch || state.epoch,
    }));
    const head = await graph();
    if (!same(entry,head)) {
      if (!head || same(base,head)) throw Error('Drive ещё не подтвердил новую версию.');
      throw conflict();
    }
    assertRevision(head,entry);
    check();
    await update((old,table) => {
      if (old.pending?.fileId !== entry.sourceFileId || !same(old.base,base)) throw conflict();
      const lastAccessedAt = Date.now();
      if (!old.linked) table.put({clientId:prefix[0],accountId:prefix[1],projectId,docId,revisionId:entry.revisionId,
        verified:true,sha256:packed.sha256,bytes:packed.bytes,byteLength:packed.bytes.length,lastAccessedAt});
      table.delete(key('outbox'));
      if (old.generation === generation) table.delete(key('draft'));
      return {...old,base:entry,summary:old.generation === generation ? null : old.summary,dirty:old.generation !== generation,pending:null,error:false,lastAccessedAt};
    });
    fresh = true;
  }
  async function resume(pack,linked) {
    await lock();
    try {
      if (!state || !!state.linked !== linked) throw conflict();
      await send(pack);
      return state;
    } finally { await close(); }
  }
  async function fastForward(headRow, cancel, prepare) {
    const owned = !!release;
    if (!owned) await lock();
    try {
      if (state?.linked || state?.dirty || state?.pending || state?.conflict) throw conflict();
      const prevBase = state?.base || null;
      const { head, history } = await versions(cancel);
      if (head.revisionId !== headRow.revisionId) throw conflict();
      if (prevBase?.revisionId && prevBase.revisionId !== head.revisionId &&
          !isRevisionAncestor(history, prevBase.revisionId, head.revisionId)) throw conflict();
      const decoded = await library.source(projectId, docId, head.revisionId, { cancel });
      const checkTab = await prepare?.(decoded);
      const { work, ...cleanBase } = head;
      await update(old => {
        checkTab?.();
        if (old?.linked || old?.dirty || old?.pending || old?.conflict ||
            (prevBase && !same(old?.base, prevBase))) throw conflict();
        return {
          generation: 0,
          ...old,
          base: cleanBase,
          conflict: false,
          error: false,
          lastAccessedAt: Date.now(),
        };
      }, cancel);
      fresh = true;
      return decoded;
    } finally {
      if (!owned) await close();
    }
  }
  async function resolveWithRevision(headRow, packed = null, cancel) {
    const { work, ...cleanBase } = headRow;
    await update((old, table) => {
      table.delete(key('draft'));
      table.delete(key('outbox'));
      const lastAccessedAt = Date.now();
      if (packed?.bytes) {
        table.put({
          clientId: prefix[0], accountId: prefix[1], projectId, docId,
          revisionId: cleanBase.revisionId, verified: true,
          sha256: packed.sha256, bytes: packed.bytes, byteLength: packed.bytes.length, lastAccessedAt,
        });
      }
      return {
        generation: 0,
        ...(old || {}),
        base: cleanBase,
        linked: false,
        dirty: false,
        pending: null,
        conflict: false,
        error: false,
        summary: null,
        lastAccessedAt,
      };
    }, cancel);
    fresh = true;
    return state;
  }
  function send(pack) {
    if (!release) return Promise.reject(busy());
    sending ||= upload(pack).catch(async error => {
      fresh = false;
      await update(old => ({...old,error:true,conflict:old.conflict || !!error.conflict})).catch(() => {});
      throw error;
    }).finally(() => { sending = null; });
    return sending;
  }
  return {open,close,save,send,resume,pin,evict,fastForward,resolveWithRevision,get state(){return state;},get fresh(){return fresh;}};
}
