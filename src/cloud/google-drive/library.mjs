import { listProjectMetadata, readProjectMetadata, publishProjectMetadata, mergeProjectMetadata } from './project-metadata.mjs';
import { changeStorage, discardUnstartedRemoval, inspectIncompleteRemoval, reconfirmRemoval, removals } from './lifecycle.mjs';
import { bootstrapChanges, clearBlobReconcileIntent, markBlobReconcileIntent, readSyncCheckpoint, syncChanges } from './changes-sync.mjs';
import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { DEFAULT_LIMITS, unpackDocumentPackage, validateImage } from '../package.mjs';
import { sha256Hex } from '../../exchange/sha256.mjs';
import { workingCopy, workingStates } from './working-copy.mjs';
import { assetBlobMetaKey, reconcileSharedBlobIndexes, verifyAssetBlobOnDrive, verifyFontBlobOnDrive } from './asset-blobs.mjs';
import { generateIds } from './transport.mjs';
import { loadRevision, loadThumbnail, reserveRevision, saveRevision, assertRevision } from './documents.mjs';
import { listFolders, discoverProjects, ensureProject, scanCatalog, revisionKey, resolveHeads } from './catalog.mjs';

const projects = 'cloud_projects', catalog = 'cloud_catalog', docs = 'cloud_docs', thumbs = 'cloud_thumbs';
const range = prefix => IDBKeyRange.bound(prefix, [...prefix, []], false, true);
const offline = () => Error('Нужны интернет и подключение к Google Drive.');
const cacheInfo = bytes => ({ byteLength: bytes.length, verified: true, lastAccessedAt: Date.now() });

// Each instance belongs to one account and one UI lifetime. No token, GIS
// client or decoded document is kept in the cache of project metadata.
export function createCloudLibrary({ db, manager, accountId, signal, limits = DEFAULT_LIMITS, verifyImage, projectName, locks = globalThis.navigator?.locks }) {
  const account = manager.get(accountId), clientId = manager.view().clientId;
  if (!db || !account || !clientId) throw Error('Недоступно хранилище или аккаунт.');
  const scope = { clientId, accountId }, prefix = [clientId, accountId];
  const check = () => {
    signal?.throwIfAborted();
    if (manager.get(accountId) !== account || manager.view().clientId !== clientId)
      throw Object.assign(Error('Выбран другой аккаунт.'),{userMessage:true});
  };
  function connected() {
    check();
    const view = account.session.view();
    return view.status === 'connected' && view.accountId === accountId && view.clientId === clientId;
  }
  function remote(action, cancel) {
    if (!connected()) {
      const status = account.session.view().status;
      const isOffline = globalThis.navigator?.onLine === false || status === 'offline';
      const code = isOffline ? 'offline' : status === 'expired' ? 'auth_expired' : 'auth_required';
      const text = isOffline
        ? 'Нет интернета. Локальные проекты и ZIP доступны.'
        : status === 'expired'
          ? 'Срок доступа истёк. Подключи Google Drive повторно.'
          : 'Нужны интернет и подключение к Google Drive.';
      throw Object.assign(Error(text), { code, userMessage: true });
    }
    return account.session.withDriveOperation(action, { signal: cancel && signal ? AbortSignal.any([signal,cancel]) : cancel || signal });
  }
  async function request(store, mode, action) {
    check();
    const value = await runStoreRequest(db, store, mode, action, signal);
    check();
    return value;
  }
  const get = (store,...keys) => request(store,'readonly',s => s.get([...prefix,...keys]));
  const list = (store,...keys) => request(store,'readonly',s => s.getAll(range([...prefix,...keys])));
  const put = (store,row,method = 'put') => request(store,'readwrite',s => s[method]({ ...row, ...scope }));
  // Only inspect keys. Account-specific fields, including baselines and
  // outboxes, must never be merged into another account's project.
  async function foreignProjects() {
    const keys = await request(docs,'readonly',s => s.getAllKeys());
    const own = new Set(), foreign = new Set();
    for (const [client,account,id,tag] of keys) {
      if (!Array.isArray(tag) || tag[0] !== 'project') continue;
      (client === clientId && account === accountId ? own : foreign).add(id);
    }
    for (const id of own) foreign.delete(id);
    return foreign;
  }
  const cachedProjects = async () => (await list(projects)).filter(p => p.projectId);
  async function listProjects(cancel) {
    const folders = await remote(listFolders,cancel);
    const found = discoverProjects(folders);
    const retired = new Set(folders.filter(f => f.appProperties.kind === 'retired-project').map(f => f.appProperties.projId));
    const previous = await cachedProjects(), current = new Map(found.map(p => [p.projectId,p]));
    if (found.length) await remote(async op => {
      const byId = await listProjectMetadata(op);
      const old = new Map(previous.map(p => [p.projectId,p]));
      for (const p of found) if (!p.ambiguous) {
        const prior = old.get(p.projectId);
        const info = await readProjectMetadata(op,p,byId.get(p.projectId),prior);
        if (info.metaError && prior?.metaId) Object.assign(p,{name:prior.name,cover:prior.cover,metaId:prior.metaId,metaSha:prior.metaSha});
        Object.assign(p,info);
      }
    },cancel);
    check();
    await runStoreTransaction(db,[projects],'readwrite', store => {
      for (const p of previous) if (!current.has(p.projectId)) store(projects).put({...p, missingRemote:true,retired:retired.has(p.projectId)});
      for (const p of found) store(projects).put({...p,...scope});
    });
    return cachedProjects();
  }

  async function createProject(value,cancel) {
    const name = value.trim();
    if (!name || name.length > 180) throw Error('Введи название проекта до 180 символов.');
    let plan = await get(projects,'');
    if (plan && plan.name !== name) throw Error('Сначала заверши создание проекта «' + plan.name + '» с тем же названием.');
    if (!plan) {
      plan = { projectId:'', name, target:crypto.randomUUID(), ids:await remote(op => generateIds(op,6),cancel) };
      await put(projects,plan,'add');
    }
    const result = await remote(async op => ensureProject(op, await listFolders(op), {...plan, projectId:plan.target}),cancel);
    check();
    await runStoreTransaction(db,[projects],'readwrite', store => {
      const table = store(projects);
      table.put({...result,...scope});
      const pending = table.get([...prefix,'']);
      pending.onsuccess = () => { if (pending.result?.target === plan.target) table.delete([...prefix,'']); };
    });
    return result;
  }

  // The local project ID is stable across retries. Persist the folder
  // allocation before POST, including a race between two new documents.
  async function ensureLocalProject(projectId) {
    const name = projectName?.(projectId);
    if (!name) throw Error('Проект недоступен.');
    const folders = await remote(listFolders);
    if (folders.some(f => f.appProperties.kind === 'retired-project' && f.appProperties.projId === projectId))
      throw Error('Этот проект удалён из Drive.');
    const found = discoverProjects(folders).find(p => p.projectId === projectId);
    let plan = await get(docs,projectId,['folders'],'');
    const complete = found && ['templates-dir','cards-dir','thumbs-dir'].every(k => found.dirs[k]);
    if (complete && !plan && !found.ambiguous) return found;
    if (found?.ambiguous || (found && plan?.ids[2] !== found.folderId) ||
        (!plan && await get(projects,projectId))) throw Error('Проверь папки проекта в Drive.');
    if (!plan) {
      plan = {projectId,docId:['folders'],revisionId:'',name,ids:await remote(op => generateIds(op,6))};
      try { await put(docs,plan,'add'); }
      catch (error) {
        if (error.name !== 'ConstraintError') throw error;
        plan = await get(docs,projectId,['folders'],'');
      }
    }
    const result = complete ? found : await remote(op => ensureProject(op,folders,plan));
    check();
    await runStoreTransaction(db,[projects,docs],'readwrite',access => {
      access(projects).put({...result,...scope});
      access(docs).delete([...prefix,projectId,['folders'],'']);
    });
    return result;
  }

  async function withCacheState(projectId, snapshot) {
    const [rows,keys,states,names] = await Promise.all([
      snapshot || list(catalog,projectId),
      request(docs,'readonly',s => s.getAllKeys(range([...prefix,projectId]))),
      workingStates(db,[...prefix,projectId],signal),
      list(docs,projectId,['historic-title']),
    ]);
    const historic = new Map(names.map(n=>[n.revisionId,n]));
    const cached = new Set(keys.filter(k => typeof k[3] === 'string' && k[4]).map(k => JSON.stringify(k.slice(3))));
    const historyCached = new Set(keys.filter(k => Array.isArray(k[3]) && k[3][0] === 'history-cache' && k[4])
      .map(k => JSON.stringify([k[3][1],k[4]])));
    for (const row of rows) {
      const name = historic.get(row.docId);
      if (row.titleTruncated && name && name.sha === row.sourceSha256) row.fullTitle = name.title;
      const revKey = revisionKey(row);
      row.cached = cached.has(revKey);
      row.historyCached = historyCached.has(revKey);
      const state = states.get(row.docId);
      if (state) row.work = state;
    }
    // Fresh scans and IDB reads expose the same order, independent of Drive pagination.
    if (snapshot) rows.sort((a,b) => {
      const field = a.docId === b.docId ? 'revisionId' : 'docId';
      return a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0;
    });
    return rows;
  }

  async function listDocuments(projectId, cancel) {
    const { rows, invalid, epochs, retired, stops, projectStops } = await remote(op => scanCatalog(op,projectId),cancel);
    const scannedAt = Date.now();
    const seen = new Map(rows.map(r => [revisionKey(r),r]));
    check();
    cancel?.throwIfAborted();
    await runStoreTransaction(db,[catalog],'readwrite', store => {
      const table = store(catalog);
      // Keep a single transaction alive through IDB events. Yield between
      // batches instead of cloning 10,000 rows in one main-thread task.
      let offset = 0;
      function writePage() {
        if (signal?.aborted || cancel?.aborted) { table.transaction.abort(); return; }
        let last;
        const end = Math.min(rows.length,offset+200);
        while (offset < end) {
          const row = rows[offset++];
          Object.assign(row,scope,{scannedAt});
          last = table.put(row);
        }
        if (offset < rows.length) last.onsuccess = writePage;
      }
      // Read the previous snapshot under the same write lock. Another tab
      // can finish its scan while this one is still fetching Drive pages.
      const previous = table.getAll(range([...prefix,projectId]));
      previous.onsuccess = () => {
        for (const r of previous.result) {
          const next = seen.get(revisionKey(r));
          if (!next) rows.push({...r, missingRemote:true,
            deleted:r.deleted || retired || epochs.has(r.docId) && epochs.get(r.docId) !== (r.epoch || '')});
          else if (next.sourceSha256 !== r.sourceSha256) Object.assign(next,r,{duplicate:true});
          else if (r.lastAccessedAt) next.lastAccessedAt = r.lastAccessedAt;
        }
        resolveHeads(rows);
        writePage();
      };
    });
    return { rows:await withCacheState(projectId,rows), invalid, epochs, retired, stops, projectStops };
  }

  async function status(projectId,docId,revisionId) {
    if (!projectId || !docId || !revisionId) throw Error('Не указана ревизия.');
    const row = await get(catalog,projectId,docId,revisionId);
    if (!row) throw Error('Ревизия отсутствует в каталоге.');
    const key = await request(docs,'readonly',s => s.getKey([...prefix,projectId,docId,revisionId]));
    return {...row,cached:!!key};
  }

  async function source(projectId,docId,revisionId,{ cacheOnly = false, cancel, touchAccess = true } = {}) {
    const entry = await status(projectId,docId,revisionId);
    if (entry.sourceSizeBytes > limits.maxArchiveBytes) throw Error('Исходник превышает лимит устройства.');
    const local = await get(docs,projectId,docId,revisionId);
    let result;
    if (local) {
      if (!local.verified || local.bytes?.length !== entry.sourceSizeBytes ||
          sha256Hex(local.bytes) !== entry.sourceSha256) throw Error('Повреждён локальный пакет. SHA-256 не совпадает.');
      result = { ...await unpackDocumentPackage(local.bytes,{limits,verifyImage}), bytes:local.bytes };
    } else {
      if (cacheOnly || entry.missingRemote || entry.deleted || entry.duplicate)
        throw Error('Нет доступной копии этой ревизии.');
      result = await remote(op => loadRevision(op,entry.sourceFileId,{
        expectedEntry:entry, expectedSha256:entry.sourceSha256, limits, verifyImage,
      }),cancel);
    }
    const m = result.manifest;
    if (m.projectId !== projectId || m.docId !== docId || m.revisionId !== revisionId ||
        result.packageSha256 !== entry.sourceSha256) throw Error('Подмена ревизии.');
    assertRevision(await status(projectId,docId,revisionId),entry);
    cancel?.throwIfAborted();
    if (!local) {
      await put(docs,{projectId,docId,revisionId,sha256:result.packageSha256,bytes:result.bytes,...cacheInfo(result.bytes)});
    }
    if (touchAccess) {
      // Access statistics must never force a second write of a large package
      // or prevent recovery from a full storage device.
      await touch(catalog,[projectId,docId,revisionId]);
    }
    return result;
  }

  function withHistoryLease(projectId,docId,revisionId,fn,cancel) {
    const key = [...prefix,projectId,docId,'history',revisionId];
    return locks ? locks.request('karto-drive:'+JSON.stringify(key),{mode:'shared',signal:cancel},fn) : fn();
  }

  async function historySource(projectId,docId,revisionId,{ cacheOnly = false, cancel } = {}) {
    const entry = await status(projectId,docId,revisionId);
    if (entry.sourceSizeBytes > limits.maxArchiveBytes) throw Error('Исходник превышает лимит устройства.');
    const local = await get(docs,projectId,docId,revisionId);
    if (local) {
      if (!local.verified || local.bytes?.length !== entry.sourceSizeBytes ||
          sha256Hex(local.bytes) !== entry.sourceSha256) throw Error('Повреждён локальный пакет. SHA-256 не совпадает.');
      const decoded = await unpackDocumentPackage(local.bytes,{limits,verifyImage});
      if (decoded.manifest.projectId !== projectId || decoded.manifest.docId !== docId ||
          decoded.manifest.revisionId !== revisionId || decoded.packageSha256 !== entry.sourceSha256)
        throw Error('Подмена ревизии.');
      return { ...decoded, bytes:local.bytes, fromCache:true };
    }
    const ephemeral = await get(docs,projectId,['history-cache',docId],revisionId);
    let result;
    if (ephemeral) {
      if (!ephemeral.verified || ephemeral.bytes?.length !== entry.sourceSizeBytes ||
          sha256Hex(ephemeral.bytes) !== entry.sourceSha256) throw Error('Повреждён локальный пакет. SHA-256 не совпадает.');
      result = { ...await unpackDocumentPackage(ephemeral.bytes,{limits,verifyImage}), bytes:ephemeral.bytes, fromCache:true };
    } else {
      if (cacheOnly || entry.missingRemote || entry.deleted || entry.duplicate)
        throw Error('Нет доступной копии этой ревизии.');
      result = await remote(op => loadRevision(op,entry.sourceFileId,{
        expectedEntry:entry, expectedSha256:entry.sourceSha256, limits, verifyImage,
      }),cancel);
    }
    const m = result.manifest;
    if (m.projectId !== projectId || m.docId !== docId || m.revisionId !== revisionId ||
        result.packageSha256 !== entry.sourceSha256) throw Error('Подмена ревизии.');
    assertRevision(await status(projectId,docId,revisionId),entry);
    cancel?.throwIfAborted();
    if (!ephemeral) {
      await put(docs,{projectId,docId:['history-cache',docId],revisionId,sha256:result.packageSha256,
        bytes:result.bytes,...cacheInfo(result.bytes)}).catch(error => {
        if (error.name !== 'QuotaExceededError') throw error;
      });
    } else {
      await touch(docs,[projectId,['history-cache',docId],revisionId]);
    }
    return result;
  }

  async function evictHistoryCache(projectId,docId,revisionId,expectedSha256,cancel,allowed = () => true) {
    check();
    cancel?.throwIfAborted();
    if (!locks) throw Error('Для очистки кэша нужна поддержка Web Locks.');
    const lockKey = 'karto-drive:'+JSON.stringify([...prefix,projectId,docId,'history',revisionId]);
    let freed = 0;
    const ok = await locks.request(lockKey,{ifAvailable:true},async lock => {
      if (!lock) throw Object.assign(Error('Версия сейчас используется.'),{userMessage:true});
      let failure;
      await runStoreTransaction(db,[docs],'readwrite',access => {
        const table = access(docs), id = [...prefix,projectId,['history-cache',docId],revisionId];
        const req = table.get(id);
        req.onsuccess = () => {
          try {
            check();
            cancel?.throwIfAborted();
            if (!allowed()) throw Object.assign(Error('Операция отменена.'),{userMessage:true});
            const data = req.result;
            if (!data) return;
            if (!data.verified || data.sha256 !== expectedSha256 || sha256Hex(data.bytes) !== expectedSha256)
              throw Object.assign(Error('Не удалось подтвердить кэш версии.'),{userMessage:true});
            freed = data.bytes.byteLength;
            table.delete(id);
          } catch (error) { failure = error; table.transaction.abort(); }
        };
      }).catch(error => { throw failure || error; });
      return true;
    });
    if (!ok) throw Object.assign(Error('Версия сейчас используется.'),{userMessage:true});
    return freed;
  }

  async function evictAssetBlob(sha256, { expectedSize, fileId } = {}, cancel, allowed = () => true) {
    check();
    cancel?.throwIfAborted();
    if (!locks) throw Error('Для очистки кэша нужна поддержка Web Locks.');
    const lockKey = 'karto-drive:' + JSON.stringify(['asset-blob', clientId, accountId, sha256]);
    let freed = 0;
    const ok = await locks.request(lockKey, { ifAvailable: true }, async lock => {
      if (!lock) throw Object.assign(Error('Ресурс сейчас используется.'), { userMessage: true });
      const verified = await remote(op => verifyAssetBlobOnDrive(op, db, scope, { sha256, fileId, expectedSize }), cancel);
      if (!verified) throw Object.assign(Error('Не удалось подтвердить копию ресурса в Google Drive.'), { userMessage: true });
      let failure;
      await runStoreTransaction(db, [docs], 'readwrite', access => {
        const table = access(docs);
        const key = [...prefix, ['blobs'], ['asset-blob', sha256], ''];
        const metaKey = assetBlobMetaKey(scope, sha256);
        const req = table.get(key);
        let targetDone = false;
        let scanDone = false;
        let blocked = false;
        const finish = () => {
          if (!targetDone || !scanDone || blocked) return;
          try {
            check();
            cancel?.throwIfAborted();
            if (!allowed()) throw Object.assign(Error('Операция отменена.'), { userMessage: true });
            const data = req.result;
            if (!data?.value) return;
            const v = data.value;
            const bytes = v.bytes instanceof Uint8Array ? v.bytes : new Uint8Array(v.bytes);
            if (!v.verified || (expectedSize != null && bytes.byteLength !== expectedSize) || sha256Hex(bytes) !== sha256) {
              throw Object.assign(Error('Не удалось подтвердить кэш ресурса.'), { userMessage: true });
            }
            freed = bytes.byteLength;
            table.delete(key);
            table.delete(metaKey);
          } catch (error) { failure = error; table.transaction.abort(); }
        };
        req.onsuccess = () => { targetDone = true; finish(); };

        // Scan ONLY string-project res-state records via a key-only cursor that
        // jumps past each project immediately (zero .kartodoc, history-cache,
        // draft, outbox or unrelated asset-blob bytes ever loaded).
        const projKeyRange = IDBKeyRange.bound([...prefix, ''], [...prefix, []], false, true);
        const cursorReq = table.openKeyCursor(projKeyRange);
        cursorReq.onsuccess = () => {
          if (blocked) return;
          const cursor = cursorReq.result;
          if (!cursor) { scanDone = true; finish(); return; }
          const projId = cursor.key[2];
          if (typeof projId !== 'string') { scanDone = true; finish(); return; }
          const resStateRange = IDBKeyRange.bound(
            [...prefix, projId, ['res-state', ''], ''],
            [...prefix, projId, ['res-state', []], []],
            false,
            true,
          );
          const stateReq = table.getAll(resStateRange);
          stateReq.onsuccess = () => {
            try {
              for (const rec of stateReq.result || []) {
                if (rec?.value?.meta?.assetSha === sha256 && !rec.value.meta.deleted) {
                  if (rec.value.pinned || rec.value.pending || rec.value.flight) {
                    blocked = true;
                    throw Object.assign(Error('Ресурс защищён или ещё синхронизируется.'), { userMessage: true });
                  }
                }
              }
              cursor.continue([...prefix, projId + '\u0000', '', '']);
            } catch (error) { failure = error; table.transaction.abort(); }
          };
        };
      }).catch(error => { throw failure || error; });
      return true;
    });
    if (!ok) throw Object.assign(Error('Ресурс сейчас используется.'), { userMessage: true });
    return freed;
  }

  async function evictCloudFont(sha256, { expectedSize, fileId } = {}, cancel, allowed = () => true) {
    check();
    cancel?.throwIfAborted();
    if (!locks) throw Error('Для очистки кэша нужна поддержка Web Locks.');
    const lockKey = 'karto-drive:' + JSON.stringify(['font-blob', clientId, accountId, sha256]);
    let freed = 0;
    const ok = await locks.request(lockKey, { ifAvailable: true }, async lock => {
      if (!lock) throw Object.assign(Error('Шрифт сейчас используется.'), { userMessage: true });
      const verified = await remote(op => verifyFontBlobOnDrive(op, db, scope, { sha256, fileId, expectedSize }), cancel);
      if (!verified) throw Object.assign(Error('Не удалось подтвердить копию шрифта в Google Drive.'), { userMessage: true });
      let failure;
      await runStoreTransaction(db, ['cloud_fonts', docs], 'readwrite', access => {
        const fontsTable = access('cloud_fonts');
        const docsTable = access(docs);
        const key = [...prefix, sha256];
        const req = fontsTable.get(key);
        const fontStatesReq = docsTable.getAll(IDBKeyRange.bound(
          [...prefix, ['fonts'], ['font-state', ''], ''],
          [...prefix, ['fonts'], ['font-state', []], []],
          false,
          true,
        ));
        fontStatesReq.onsuccess = () => {
          try {
            check();
            cancel?.throwIfAborted();
            if (!allowed()) throw Object.assign(Error('Операция отменена.'), { userMessage: true });
            const data = req.result;
            if (!data) return;
            const bytes = data.bytes instanceof Uint8Array ? data.bytes : new Uint8Array(data.bytes);
            if (!data.verified || data.pinned || (expectedSize != null && bytes.byteLength !== expectedSize) || sha256Hex(bytes) !== sha256) {
              throw Object.assign(Error('Шрифт защищён или кэш не подтверждён.'), { userMessage: true });
            }
            for (const rec of fontStatesReq.result || []) {
              if (rec.value?.meta?.fontSha === sha256 && !rec.value.meta.deleted && (rec.value.pending || rec.value.flight)) {
                throw Object.assign(Error('Шрифт ещё синхронизируется.'), { userMessage: true });
              }
            }
            freed = bytes.byteLength;
            fontsTable.delete(key);
          } catch (error) { failure = error; fontsTable.transaction.abort(); }
        };
      }).catch(error => { throw failure || error; });
      return true;
    });
    if (!ok) throw Object.assign(Error('Шрифт сейчас используется.'), { userMessage: true });
    return freed;
  }

  async function touch(store,keys) {
    try {
      await runStoreTransaction(db,[store],'readwrite', access => {
        const table = access(store), req = table.get([...prefix,...keys]);
        req.onsuccess = () => {
          if (req.result && !signal?.aborted) table.put({...req.result,lastAccessedAt:Date.now()});
        };
      });
    } catch (error) {
      if (error.name !== 'QuotaExceededError') throw error;
    }
    check();
  }

  async function thumbnail(entry,cancel) {
    if (!entry.thumbFileId || entry.accountId !== accountId || entry.clientId !== clientId) return null;
    const { projectId,docId,revisionId,thumbFileId } = entry;
    let item = await get(thumbs,thumbFileId,revisionId);
    const cached = !!item;
    if (item) {
      if (item.projectId !== projectId || item.docId !== docId || item.bytes.length > 512*1024 ||
          item.sha256 !== sha256Hex(item.bytes)) throw Error('Повреждена миниатюра.');
      validateImage(item.bytes,({'image/png':'png','image/webp':'webp','image/jpeg':'jpg'})[item.mime],true);
    } else {
      if (!connected()) return null;
      const image = await remote(op => loadThumbnail(op,entry),cancel);
      item = {...image,projectId,docId,revisionId,thumbFileId,sha256:sha256Hex(image.bytes)};
    }
    await verifyImage?.(item.bytes,item.mime);
    cancel?.throwIfAborted();
    if (!cached) await put(thumbs,{...item,...cacheInfo(item.bytes)});
    return new Blob([item.bytes],{type:item.mime});
  }

  // Empty revisionId is the durable first-upload receipt, never a cache hit.
  // Reserve with add before sending bytes, including when two tabs race.
  async function copy(projectId, selection, pack, report, cancel) {
    const project = (await listProjects(cancel)).find(p => p.projectId === projectId);
    if (!project || project.ambiguous || project.missingRemote ||
        !['cards-dir','templates-dir','thumbs-dir'].every(k => project.dirs[k]))
      throw Error('Не удалось однозначно определить папки проекта.');
    const {rows,invalid,epochs,retired} = await listDocuments(projectId,cancel);
    if (retired) throw Error('Этот проект удалён из Drive.');
    if (invalid) throw Error('В каталоге повреждены записи. Копирование остановлено во избежание дубликатов.');
    const existing = new Set(rows.map(r => r.docId));
    for (const item of selection) {
      check();
      if (cancel?.aborted || !connected()) break;
      const docId = item.id;
      let pending;
      try {
        pending = await get(docs,projectId,docId,'');
        if (existing.has(docId) || epochs.has(docId) || pending?.confirmed) {
          report(item,'Пропущен · уже есть или ранее отправлен');
          continue;
        }
        if (pending && (!pending.packed?.bytes || pending.packed.manifest.docId !== docId ||
            pending.packed.manifest.projectId !== projectId || !pending.allocation?.fileId))
          throw Error('Нельзя восстановить отправку. Проверь файлы в Drive.');
        const retry = !!pending;
        if (!pending) {
          const packed = await pack(item,project);
          cancel?.throwIfAborted();
          if (packed.manifest.projectId !== projectId || packed.manifest.docId !== docId ||
              packed.manifest.parentRevisionId) throw Error('Неверная идентичность пакета.');
          const allocation = await remote(op => reserveRevision(op,!!packed.manifest.previewPath,packed.extraPreviews?.length),cancel);
          pending = {projectId,docId,revisionId:'',packed,allocation};
          await put(docs,pending,'add');
        }
        const {packed,allocation} = pending;
        const folderId = project.dirs[packed.manifest.docType === 'template' ? 'templates-dir' : 'cards-dir'];
        const {entry} = await remote(op => saveRevision(op,packed,{
          allocation,folderId,thumbnailFolderId:project.dirs['thumbs-dir'],limits,
        }),cancel);
        existing.add(docId);
        report(item,'Загружен · ' + entry.revisionId + (retry ? ' · исходный снимок повторной отправки' : '') + ' ' + packed.warnings.join(' '));
        await put(docs,{projectId,docId,revisionId:'',confirmed:entry.revisionId,allocation});
      } catch (error) {
        report(item,(existing.has(docId) ? 'Не сохранена квитанция' : pending ? 'Не подтверждён' : 'Ошибка') + ' · ' + error.message);
        if (error.name === 'QuotaExceededError') break;
      }
    }
  }

  // Detached exports never create a cache entry or open an editor session.
  function exportSource(entry,cancel,{preferDevice = false,deviceOnly = false} = {}) {
    const key = [...prefix,entry.projectId,entry.docId,'source'];
    const read = () => readExport(entry,cancel,preferDevice,deviceOnly);
    return locks ? locks.request('karto-drive:'+JSON.stringify(key),{mode:'shared',signal:cancel},read) : read();
  }
  async function readExport(entry,cancel,preferDevice,deviceOnly) {
    check();
    const {projectId,docId,revisionId} = entry;
    if (entry.clientId !== clientId || entry.accountId !== accountId) throw Error('Выбран другой аккаунт.');
    const draft = await get(docs,projectId,['draft'],docId);
    if (draft) {
      const current = await get(docs,projectId,['state'],docId);
      if (draft.value.generation !== current?.value.generation || draft.value.doc.id !== docId ||
          draft.value.doc.projectId !== projectId) throw Error('Не удалось прочитать правки.');
      return structuredClone(draft.value);
    }
    const row = await status(projectId,docId,revisionId);
    // A snapshot export makes no claim to be the newest remote head.
    // Keep the source lease, manifest identity and full package validation.
    if (preferDevice && row.cached) {
      assertRevision(row,entry);
      return source(projectId,docId,revisionId,{cacheOnly:true,cancel});
    }
    if (deviceOnly) throw Object.assign(Error('Локальная версия изменилась. Открой меню повторно.'),{userMessage:true});
    if (connected() && !row.missingRemote && !row.deleted) {
      const current = await remote(op => scanCatalog(op,projectId),cancel);
      const history = resolveHeads(current.rows.filter(r => r.docId === docId));
      const head = history.find(r => r.head);
      if (current.invalid || current.retired || !head || history.some(r => r.deleted || r.conflict || r.missingParent || r.cycle || r.duplicate))
        throw Object.assign(Error('Сначала проверь версии документа в Google Drive.'),{userMessage:true});
      assertRevision(head,entry);
    }
    assertRevision(row,entry);
    if (row.cached) return source(projectId,docId,revisionId,{cacheOnly:true,cancel});
    return remote(op => loadRevision(op,row.sourceFileId,{limits,verifyImage,expectedEntry:row}),cancel);
  }
  // Drive filenames and appProperties can both be lossy. Only trust the
  // verified revision. Keep its title even after the package cache is evicted.
  const reading = new Map();
  function historicalTitle(entry,cancel) {
    const {projectId,docId,sourceSha256:sha} = entry;
    if (!reading.has(sha)) reading.set(sha,(async () => {
      const cached = await get(docs,projectId,['historic-title'],docId);
      if (cached?.sha === sha) return cached.title;
      const data = entry.cached
        ? await source(projectId,docId,entry.revisionId,{cacheOnly:true,cancel})
        : await exportSource(entry,cancel);
      if (data.packageSha256 !== sha || !data.manifest.title) throw Error('Нет полного названия');
      const title = data.manifest.title;
      await put(docs,{projectId,docId:['historic-title'],revisionId:docId,sha,title});
      return title;
    })().finally(()=>reading.delete(sha)));
    return reading.get(sha);
  }
  const combine = cancel => cancel && signal ? AbortSignal.any([signal,cancel]) : cancel || signal;
  // The baseline and pending edit stay outside the portable project/ZIP.
  const baseline = id => get(docs,id,['project'],'');
  const projectRecord = (id,values) => ({...scope,projectId:id,docId:['project'],revisionId:'',...values});
  async function editMetadata(local,prior) {
    const id = local.id;
    check();
    await runStoreTransaction(db,['projects',docs],'readwrite',access => {
      const table = access(docs), request = table.get([...prefix,id,['project'],'']);
      const saved = access('projects').get(id);
      saved.onsuccess = () => {
        if (signal?.aborted || saved.result?.name !== prior.name || saved.result?.cover !== prior.cover) {
          table.transaction.abort(); return;
        }
        const base = request.result || projectRecord(id,{name:prior.name,cover:prior.cover || ''});
        table.put({...base,pending:{name:local.name,cover:local.cover || ''}});
        access('projects').put({...saved.result,name:local.name,cover:local.cover,updatedAt:local.updatedAt});
      };
    });
  }
  async function syncMetadata(local,project,linked) {
    const id = local.id, base = await baseline(id);
    if ((!base && !linked) || project.retired || project.missingRemote || project.ambiguous) return;
    const before = {name:local.name,cover:local.cover || ''};
    if (!base?.pending && base?.name === before.name && base.cover === before.cover &&
        before.name === project.name && before.cover === (project.cover || '') &&
        base.base === (project.metaId || '')) return;
    const merged = mergeProjectMetadata(before,project,base);
    const changed = merged.name !== project.name || merged.cover !== (project.cover || '');
    if (changed && base && (base.pending?.name !== before.name || base.pending?.cover !== before.cover))
      throw Object.assign(Error('Локальные данные проекта отличаются от Drive. Проверь название и обложку.'),{userMessage:true});
    const info = changed ? await remote(op => publishProjectMetadata(op,project,merged)) : {};
    const next = {...project,...info};
    check();
    await runStoreTransaction(db,['projects',projects,docs],'readwrite',access => {
      const table = access('projects'), saved = table.get(id);
      const cached = access(projects).get([...prefix,id]);
      cached.onsuccess = () => {
        if (signal?.aborted || !saved.result || saved.result.name !== before.name || (saved.result.cover || '') !== before.cover ||
            !cached.result || cached.result.metaId !== project.metaId || cached.result.retired) {
          table.transaction.abort(); return;
        }
        if (changed) access(projects).put({...cached.result,...info});
        if (merged.name !== before.name || merged.cover !== before.cover) table.put({...saved.result,...merged});
        access(docs).put(projectRecord(id,{...merged,base:next.metaId || ''}));
      };
    });
    check();
    if (local.name === before.name && (local.cover || '') === before.cover) Object.assign(local,merged);
    return next;
  }
  async function materializeProject(project) {
    check();
    const remoteProject = await get(projects,project.id);
    if (!remoteProject || remoteProject.missingRemote || remoteProject.ambiguous || remoteProject.retired)
      throw Error('Не удалось подтвердить проект. Обнови каталог.');
    await runStoreTransaction(db,['projects',docs],'readwrite',access => {
      check();
      access('projects').add(project);
      access(docs).put({...scope,projectId:project.id,docId:['project'],revisionId:'',
        name:project.name,cover:project.cover,base:remoteProject.metaId || ''});
    });
    check();
  }
  async function scanDocument(projectId, onlyDoc, cancel) {
    const result = await remote(op => scanCatalog(op, projectId, onlyDoc), cancel);
    resolveHeads(result.rows);
    return result;
  }

  const library = { historicalTitle, titleOperation:remote, connected, foreignProjects, exportSource, materializeProject, editMetadata, syncMetadata,
    removals:() => removals(db,clientId,accountId),
    changeStorage:options => changeStorage({...options,db,scope,remote,check,limits,verifyImage}),
    discardUnstartedRemoval:plan => discardUnstartedRemoval({db,scope,remote,check,plan}),
    inspectIncompleteRemoval:plan => inspectIncompleteRemoval({db,scope,remote,check,plan}),
    reconfirmRemoval:(plan,expectedExtraIds) => reconfirmRemoval({db,scope,remote,check,plan,expectedExtraIds}),
    ensureLocalProject, states:id => workingStates(db,[...prefix,id],signal), listProjects, cachedProjects, createProject, listDocuments, scanDocument, readCatalog:projectId => withCacheState(projectId), status,
    source, historySource, evictHistoryCache, evictAssetBlob, evictCloudFont, withHistoryLease, thumbnail, copy, dependencies:async (...args) => (await source(...args)).dependencies,
    reconcileBlobs:({assets = true, fonts = true, forceRefreshRoots = false, cancel} = {}) =>
      remote(op => reconcileSharedBlobIndexes(op, db, scope, {assets, fonts, forceRefreshRoots}), cancel),
    clearBlobReconcileIntent:(opts, cancel) => clearBlobReconcileIntent(db, prefix, opts, combine(cancel)),
    markBlobReconcileIntent:(opts, cancel) => markBlobReconcileIntent(db, prefix, opts, combine(cancel)) };
  library.syncChanges = cancel => syncChanges({db,prefix,remote,check,signal:combine(cancel),library});
  library.fullSync = cancel => bootstrapChanges({db,prefix,remote,check,signal:combine(cancel),library});
  library.syncCheckpoint = () => readSyncCheckpoint(db,prefix,signal);
  library.workingCopy = (projectId,docId) => workingCopy({db,prefix,projectId,docId,library,remote,check,limits,locks});
  return library;
}
