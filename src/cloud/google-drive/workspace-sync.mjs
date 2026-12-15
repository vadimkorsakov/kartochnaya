import { changeStorage, checkProjectRemoval } from './lifecycle.mjs';
import { createCloudLibrary } from './library.mjs';
import { signature, writeLinked, protectsOriginal, deviceOnlyIds } from './linked-local.mjs';
import { collectConflictVersions, resolveConflict } from './conflicts.mjs';
import { reserveRevision, saveRevision } from './documents.mjs';
import { keyFor, unifiedRows } from './unified-model.mjs';
import { advice } from './library-feedback.mjs';
import { packDocumentPackage, shapeSections } from '../package.mjs';
import { runStoreTransaction } from '../../storage/indexeddb.mjs';
import { isSystemFont } from '../../render/system-fonts.mjs';

const preference = 'kartochnaya-drive-workspace-v1';
function settings() {
  try { return JSON.parse(localStorage.getItem(preference)) || {}; } catch { return {}; }
}

// Only an explicit workspace choice enables access. ZIP recipients and the
// most recently authorised session are never used as implicit destinations.
export function workspaceSync(manager,host,editor,update) {
  let current, ready = false, choice = settings();
  const origins = new Map();
  const keyOf = doc => keyFor(doc.projectId,doc.id);
  const name = id => host.projectList().find(p => p.id === id)?.name;
  const rows = () => unifiedRows(host.localDocs(),current);
  const connected = ctx => !!ctx && ctx === current && navigator.onLine && ctx.library.connected();
  const pollDelay = ctx => {
    const custom = Number(globalThis.__KARTO_C5_POLL_MS);
    const base = Number.isFinite(custom) && custom > 0 ? custom : (editor.has() ? 30000 : 45000);
    if (!ctx.syncFailures) return base;
    return Math.min(300000, Math.max(base, 15000 * (2 ** Math.min(4, ctx.syncFailures - 1))));
  };
  function stopPoll(ctx) {
    if (ctx?.pollTimer) {
      clearTimeout(ctx.pollTimer);
      ctx.pollTimer = null;
    }
  }
  function schedulePoll(ctx) {
    stopPoll(ctx);
    if (!ctx || ctx !== current || ctx.removing || ctx.syncPaused || !connected(ctx)) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    ctx.pollTimer = setTimeout(() => {
      ctx.pollTimer = null;
      if (ctx === current && connected(ctx) && !ctx.removing && !ctx.syncPaused) {
        void refresh(true, true, { quiet: true });
      }
    }, pollDelay(ctx));
  }

  function select(accountId,auto = false) {
    const clientId = manager.view().clientId;
    if (accountId && !manager.get(accountId)) return;
    try { localStorage.setItem(preference,JSON.stringify({clientId,accountId,auto})); }
    catch { host.notify('Не удалось сохранить выбор аккаунта.'); return; }
    choice = {clientId,accountId,auto};
    changed();
  }
  function changed() {
    if (!ready) return;
    const {clientId,accountId,auto} = choice;
    const account = host.db() && clientId && clientId === manager.view().clientId && manager.get(accountId);
    if (current && !account && accountId) choice = {};
    if (current && (account !== current.account || clientId !== current.clientId)) {
      current.controller.abort();
      stopPoll(current);
      for (const timer of current.timers.values()) clearTimeout(timer);
      current = null;
      update(true);
    }
    if (!account) { update(); return; }
    if (!current) {
      const controller = new AbortController();
      const library = createCloudLibrary({db:host.db(),manager,accountId,signal:controller.signal,
        limits:host.limits(),verifyImage:host.verifyImage,projectName:name});
      current = {account,clientId,accountId,library,controller,projects:new Map(),catalog:new Map(),
        states:new Map(),conflicts:new Set(),scan:0,errors:new Map(),busy:new Map(),timers:new Map(),
        uploadFailures:new Map(),syncFailures:0,syncPaused:false,bootstrapped:false,lastSyncAt:0,
        pollTimer:null,syncInFlight:null,syncQueued:null,queue:Promise.resolve()};
      update(true);
    }
    const ctx = current;
    ctx.auto = auto === true;
    const online = connected(ctx);
    if (ctx.online !== online) {
      if (online) {
        ctx.syncPaused = false;
        ctx.syncFailures = 0;
        ctx.uploadFailures.clear();
        for (const [key,error] of ctx.errors)
          if (error === 'Для загрузки нужен интернет.' || error === 'Подключи Google Drive в настройках.') ctx.errors.delete(key);
      } else {
        stopPoll(ctx);
      }
      ctx.online = online;
      void refresh(online,true);
    }
    update();
  }
  document.addEventListener('karto-workspace-ready',() => { ready = true; changed(); },{once:true});
  window.addEventListener('storage',e => {
    if (e.key && e.key !== preference) return;
    const next = settings();
    // Never adopt another tab's destination in an existing editing session.
    choice = next.clientId === choice.clientId && next.accountId === choice.accountId ? next : {};
    changed();
  });
  document.addEventListener('visibilitychange',() => {
    const ctx = current;
    if (!ctx) return;
    if (document.visibilityState === 'hidden') {
      stopPoll(ctx);
      return;
    }
    if (connected(ctx) && !ctx.removing && !ctx.syncPaused) {
      if (Date.now() - (ctx.lastSyncAt || 0) >= 5000) void refresh(true,true,{quiet:true});
      else schedulePoll(ctx);
    }
  });
  window.addEventListener('focus',() => {
    const ctx = current;
    if (ctx && connected(ctx) && !ctx.removing && !ctx.syncPaused &&
        document.visibilityState !== 'hidden' && Date.now() - (ctx.lastSyncAt || 0) >= 5000) {
      void refresh(true,true,{quiet:true});
    }
  });

  async function readProject(ctx,id,remote) {
    const {library} = ctx;
    const {rows,invalid} = remote ? await library.listDocuments(id) : {rows:await library.readCatalog(id)};
    if (invalid) ctx.warning = 'Часть записей Drive повреждена. Проверь проект перед отправкой.';
    const states = await library.states(id);
    for (const [docId,state] of states) {
      const key = keyFor(id,docId), prior = ctx.states.get(key);
      if (!prior || state.generation >= prior.generation) ctx.states.set(key,state);
    }
    for (const key of [...ctx.states.keys()]) {
      try {
        const [proj, docId] = JSON.parse(key);
        if (proj === id && !states.has(docId)) ctx.states.delete(key);
      } catch {}
    }
    ctx.catalog.set(id,rows);
    for (const [docId,state] of states) if (state.linked) ctx.conflicts.delete(keyFor(id,docId));
    for (const r of rows) {
      const state = states.get(r.docId);
      if (state?.linked && (r.conflict || r.missingRemote || r.duplicate || r.cycle || r.deleted ||
          r.missingParent || r.head && r.revisionId !== state.base.revisionId && r.revisionId !== state.pending?.revisionId))
        ctx.conflicts.add(keyFor(id,r.docId));
    }
  }

  async function loadCachedState(ctx,scan) {
    ctx.removals = await ctx.library.removals();
    const cached = await ctx.library.cachedProjects();
    const localIds = host.projectList().map(p => p.id);
    for (const p of cached) if (!p.retired) ctx.projects.set(p.projectId,p);
    for (const id of new Set([...localIds,...ctx.projects.keys(),...cached.map(p => p.projectId)])) {
      if (ctx !== current || scan !== ctx.scan) return false;
      await readProject(ctx,id,false);
      if (!ctx.projects.has(id) && ctx.catalog.get(id)?.some(r => r.cached || r.work)) {
        const prior = cached.find(p => p.projectId === id);
        if (prior) ctx.projects.set(id,prior);
      }
    }
    return ctx === current && scan === ctx.scan;
  }

  async function refresh(remote = true,resume = false,{forceFull = false,quiet = false} = {}) {
    const ctx = current;
    if (!ctx || ctx.removing) return;
    if (ctx.syncInFlight) {
      if (remote) {
        ctx.syncQueued = {
          remote: true,
          resume: resume || !!ctx.syncQueued?.resume,
          forceFull: forceFull || !!ctx.syncQueued?.forceFull,
        };
      }
      return ctx.syncInFlight;
    }

    const scan = ++ctx.scan;
    const showBusy = !quiet || !ctx.bootstrapped || forceFull;
    if (showBusy) {
      ctx.loading = true;
      ctx.warning = '';
      update();
    }

    ctx.syncInFlight = (async () => {
      try {
        if (!ctx.bootstrapped || !remote || forceFull) {
          if (!await loadCachedState(ctx,scan)) return;
          if (!remote) {
            update();
            return;
          }
          if (showBusy) update();
        }
        if (remote && connected(ctx)) {
          stopPoll(ctx);
          const syncResult = forceFull ? await ctx.library.fullSync() : await ctx.library.syncChanges();
          if (ctx !== current || scan !== ctx.scan) return;
          ctx.bootstrapped = true;
          ctx.syncFailures = 0;
          ctx.syncPaused = false;
          ctx.lastSyncAt = syncResult.lastSyncAt || Date.now();
          ctx.removals = await ctx.library.removals();
          if (syncResult.invalidProjects) ctx.warning = 'Часть записей Drive повреждена. Проверь проект перед отправкой.';
          else if (!quiet) ctx.warning = '';

          if (syncResult.hasChanges || !ctx.projects.size) {
            const freshProjects = await ctx.library.cachedProjects();
            const freshMap = new Map(freshProjects.map(p => [p.projectId,p]));
            for (const pid of [...ctx.projects.keys()]) {
              if (!freshMap.has(pid) && !ctx.catalog.get(pid)?.some(r => r.cached || r.work))
                ctx.projects.delete(pid);
            }
            for (const p of freshProjects) {
              if (ctx !== current || scan !== ctx.scan) return;
              ctx.projects.set(p.projectId,p);
              if (p.retired && !ctx.catalog.get(p.projectId)?.some(r => r.cached || r.work)) ctx.projects.delete(p.projectId);
              if (p.missingRemote && !p.retired || p.ambiguous) ctx.warning = 'Проверь папки проекта в Google Drive.';
            }
            for (const pid of syncResult.changedProjects) {
              if (ctx !== current || scan !== ctx.scan) return;
              await readProject(ctx,pid,false);
              const proj = ctx.projects.get(pid);
              if (proj?.retired && !ctx.catalog.get(pid)?.some(r => r.cached || r.work)) ctx.projects.delete(pid);
            }
            if (syncResult.changedDocs.size) {
              await editor.onExternalChanges?.(ctx,syncResult.changedDocs);
            }
            update();
          } else if (showBusy) {
            update();
          }
        }
      } catch (error) {
        if (ctx === current) {
          const expired = ctx.account.session.view().status === 'expired';
          const msg = error?.message || '';
          const fatal = expired || ['auth_expired','storage_quota','insufficient_permissions','service_disabled'].includes(error?.code) ||
            /истёк|подключи Google/i.test(msg);
          if (fatal) ctx.syncPaused = true;
          else ctx.syncFailures = (ctx.syncFailures || 0) + 1;
          if (fatal || !quiet || ctx.syncFailures >= 2) {
            ctx.warning = expired ? 'Срок доступа истёк. Подключи Google Drive повторно.' : advice(error);
          }
        }
      } finally {
        if (ctx === current) {
          ctx.syncInFlight = null;
          ctx.loading = false;
          if (showBusy || ctx.warning) update();
          schedulePoll(ctx);
          if (resume && connected(ctx)) {
            const now = Date.now();
            for (const row of rows()) {
              const failInfo = ctx.uploadFailures.get(row.key);
              if (failInfo && failInfo.nextAt > now) continue;
              if (!row.pending || row.changed || row.conflict || row.outdated || ctx.removals?.some(p =>
                p.projectId === row.projectId && (p.mode === 'project' || p.ids.includes(row.docId)))) continue;
              if (row.local && row.linked) schedule(ctx,row.local,0);
              else if (!row.local && !editor.owns(ctx,row)) enqueue(ctx,row,true);
            }
          }
          if (ctx.syncQueued) {
            const next = ctx.syncQueued;
            ctx.syncQueued = null;
            void refresh(next.remote,next.resume,{forceFull:next.forceFull,quiet:true});
          }
        }
      }
    })();
    return ctx.syncInFlight;
  }

  function created(doc) {
    if (current?.auto) origins.set(doc.id,current);
  }
  async function write(doc,signal,local) {
    const ctx = current, key = keyOf(doc);
    const attach = ctx && origins.get(doc.id) === ctx;
    origins.delete(doc.id);
    if (!ctx || (!attach && !ctx.states.get(key)?.linked)) return local();
    const before = !attach && host.localDocs().find(d => d.id === doc.id);
    if (before && signature(before) !== ctx.states.get(key).digest) return local();
    try {
      const state = await writeLinked(host.db(),ctx,doc,{attach,expected:before && signature(before),signal});
      ctx.states.set(key,state);
      ctx.errors.delete(key);
      ctx.uploadFailures.delete(key);
      schedule(ctx,doc,attach ? 0 : state.base.sourceSizeBytes >= 4194304 ? 45000 : 12000);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.stale) throw error;
      // A quota failure in auxiliary metadata must not cost a local save.
      await local();
      ctx.errors.set(key,'Не удалось записать очередь отправки. Сохрани в облаке повторно.');
    }
  }

  function schedule(ctx,doc,delay) {
    const key = keyOf(doc);
    clearTimeout(ctx.timers.get(key));
    if (!connected(ctx)) return;
    ctx.timers.set(key,setTimeout(() => {
      ctx.timers.delete(key);
      enqueue(ctx,doc);
    },delay));
  }
  function enqueue(ctx,doc,draft = false) {
    const key = draft ? doc.key : keyOf(doc);
    clearTimeout(ctx.timers.get(key));
    ctx.queue = ctx.queue.then(async () => {
      if (!connected(ctx) || ctx.removing || !host.canWrite() || !ctx.states.get(key)?.dirty) return;
      if (draft && editor.owns(ctx,doc)) return;
      const projectId = doc.projectId, docId = draft ? doc.docId : doc.id;
      const work = ctx.library.workingCopy(projectId,docId);
      ctx.busy.set(key,'Отправка в облако…');
      ctx.errors.delete(key);
      update();
      try {
        const next = await work.resume(draft ?
          (snapshot,parent) => editor.packDraft(snapshot,parent,ctx.projects.get(projectId)) :
          async ({doc},parentRevisionId) => {
          const preview = await host.preview(host.cover(doc));
          return host.derivatives(await packDocumentPackage({doc,project:{id:projectId,name:name(projectId)},
            fonts:host.fonts().filter(f => !isSystemFont(f.family)),shapeCatalog:host.shapes(),
            limits:host.limits(),preview,parentRevisionId}),doc);
        },!draft);
        if (ctx !== current) return;
        ctx.uploadFailures.delete(key);
        if (!ctx.projects.has(projectId))
          for (const project of await ctx.library.cachedProjects()) ctx.projects.set(project.projectId,project);
        await readProject(ctx,projectId,false);
        ctx.lastSyncAt = Date.now();
        schedulePoll(ctx);
        if (next.dirty) enqueue(ctx,doc,draft);
      } catch (error) {
        if (work.state && work.state.generation >= ctx.states.get(key)?.generation) ctx.states.set(key,work.state);
        if (error?.conflict) await readProject(ctx,projectId,false).catch(() => {});
        if (connected(ctx)) {
          ctx.errors.set(key,advice(error));
          const msg = error?.message || '';
          const retryable = !error?.conflict && !['auth_expired','storage_quota','insufficient_permissions','service_disabled','forbidden','not_found'].includes(error?.code) &&
            (error?.retryable || /сети|интернет|время ожидания|429|5\d\d/i.test(msg));
          if (retryable) {
            const prev = ctx.uploadFailures.get(key)?.count || 0;
            const count = prev + 1;
            const backoff = Math.min(120000, 15000 * (2 ** Math.min(3, count - 1)));
            ctx.uploadFailures.set(key,{ count, nextAt: Date.now() + backoff });
            if (!draft) schedule(ctx,doc,backoff);
          }
        }
      } finally {
        ctx.busy.delete(key);
        if (ctx === current) {
          update();
          host.refreshStatus();
        }
      }
    });
    return ctx.queue;
  }
  async function attach(docs,explicit = true) {
    const ctx = current;
    if (!ctx || !host.canWrite()) return;
    for (const doc of docs) {
      if (ctx !== current || !host.canWrite()) break;
      const key = keyOf(doc);
      try {
        const state = await writeLinked(host.db(),ctx,doc,{attach:true,explicit,write:false,signal:ctx.controller.signal});
        ctx.states.set(key,state);
        ctx.errors.delete(key);
        ctx.uploadFailures.delete(key);
        schedule(ctx,doc,0);
      } catch (error) { ctx.errors.set(key,advice(error)); }
    }
    update();
  }
  async function retry(doc) {
    const ctx = current, key = keyOf(doc), state = ctx?.states.get(key);
    ctx?.uploadFailures.delete(key);
    if (!state?.linked || signature(doc) !== state.digest) return attach([doc]);
    return enqueue(ctx,doc);
  }
  async function updateOutdated(row,signal) {
    const ctx = current;
    if (!ctx || !row?.remote) throw Error('Нет доступного обновления.');
    if (row.local) {
      const decoded = await ctx.library.source(row.projectId,row.docId,row.remote.revisionId,{cancel:signal});
      await host.applyLinkedCloudUpdate(row.docId,decoded,row.remote,ctx,row.work?.base?.revisionId,row.work?.digest,{signal});
    } else {
      const work = ctx.library.workingCopy(row.projectId,row.docId);
      await work.fastForward(row.remote,signal);
    }
    await readProject(ctx,row.projectId,false);
    update();
  }
  async function inspectConflict(row,{refreshRemote = false} = {}) {
    const ctx = current;
    if (!ctx) throw Error('Аккаунт Google Drive не выбран.');
    const projName = name(row.projectId) || ctx.projects.get(row.projectId)?.name || 'Проект';
    return collectConflictVersions({
      db:host.db(), scope:ctx, library:ctx.library, row,
      localDoc:row.local || null, projectName:projName, refreshRemote,
    });
  }
  async function runResolveConflict(row,options) {
    const ctx = current;
    if (!ctx) throw Error('Аккаунт Google Drive не выбран.');
    const openSession = editor.sessionFor?.(ctx,row.projectId,row.docId);
    const tabState = host.tabSyncState(openSession ? openSession.id : row.docId);
    if (tabState.open && tabState.active && !openSession) {
      await host.flush(row.docId);
    }
    const localPackDoc = async ({doc},parentRevisionId,mergedRevisionIds = []) => {
      const preview = await host.preview(host.cover(doc));
      const projName = name(row.projectId) || ctx.projects.get(row.projectId)?.name || '';
      return host.derivatives(await packDocumentPackage({
        doc, project:{id:row.projectId,name:projName},
        fonts:host.fonts().filter(f => !isSystemFont(f.family)),
        shapeCatalog:host.shapes(), limits:host.limits(),
        preview, parentRevisionId, mergedRevisionIds,
      }), doc);
    };
    const createCopyAndSync = async (sec,copyTitle,project,sig) => {
      const created = await host.createIndependentCopy(sec,copyTitle,project,sig);
      const copyDoc = created.doc;
      const packed = sec.source === 'device' && !sec.dependencies
        ? await (async () => {
            const preview = await host.preview(host.cover(copyDoc));
            return host.derivatives(await packDocumentPackage({
              doc:copyDoc, project:{id:project.projectId,name:project.name},
              fonts:host.fonts().filter(f => !isSystemFont(f.family)),
              shapeCatalog:host.shapes(), limits:host.limits(), preview, parentRevisionId:null,
            }), copyDoc);
          })()
        : await (async () => {
            const preview = await host.preview(host.cover(copyDoc));
            const deps = created.decoded?.dependencies || sec.decoded?.dependencies || { fonts:[], shapeCatalogEntries:[] };
            return host.derivatives(await packDocumentPackage({
              doc:copyDoc, project:{id:project.projectId,name:project.name},
              fonts:deps.fonts || [], shapeCatalog:shapeSections(deps.shapeCatalogEntries || []),
              limits:host.limits(), preview, parentRevisionId:null,
            }), copyDoc);
          })();
      const remote = action => ctx.account.session.withDriveOperation(action,{signal:sig ? AbortSignal.any([ctx.controller.signal,sig]) : ctx.controller.signal});
      const allocation = await remote(op => reserveRevision(op,!!packed.manifest.previewPath,packed.extraPreviews?.length));
      const folderId = project.dirs[packed.manifest.docType === 'template' ? 'templates-dir' : 'cards-dir'];
      const {entry} = await remote(op => saveRevision(op,packed,{
        folderId, thumbnailFolderId:project.dirs['thumbs-dir'], allocation, limits:host.limits(),
      }));
      if (created.local) {
        const cleanBase = (({work, ...rest}) => rest)(entry);
        await runStoreTransaction(host.db(),['cloud_docs','cloud_catalog'],'readwrite',access => {
          access('cloud_docs').put({
            clientId:ctx.clientId, accountId:ctx.accountId, projectId:project.projectId,
            docId:['state'], revisionId:copyDoc.id,
            value:{ base:cleanBase, linked:true, dirty:false, pending:null, conflict:false, error:false,
              generation:1, digest:signature(copyDoc), lastAccessedAt:Date.now() },
          });
          access('cloud_catalog').put({...entry, clientId:ctx.clientId, accountId:ctx.accountId, scannedAt:Date.now(), head:true});
        });
      } else {
        await runStoreTransaction(host.db(),['cloud_catalog'],'readwrite',access => {
          access('cloud_catalog').put({...entry, clientId:ctx.clientId, accountId:ctx.accountId, scannedAt:Date.now(), head:true});
        });
      }
      return { doc:copyDoc, entry };
    };

    const exec = async (sessionCtx) => {
      const packDoc = sessionCtx
        ? sessionCtx.packDoc
        : row.local
          ? localPackDoc
          : (draft,parent,mergedIds) => editor.packDraft(draft,parent,ctx.projects.get(row.projectId),mergedIds);
      const result = await resolveConflict({
        db:host.db(), scope:ctx, library:ctx.library,
        remote:(action,sig) => ctx.account.session.withDriveOperation(action,{signal:sig ? AbortSignal.any([ctx.controller.signal,sig]) : ctx.controller.signal}),
        check:() => { if (ctx !== current) throw Error('Аккаунт изменился.'); },
        limits:host.limits(), verifyImage:host.verifyImage,
        projectId:row.projectId, docId:row.docId,
        strategy:options.strategy,
        primaryVersionId:options.primaryVersionId,
        expectedHeadIds:options.expectedHeadIds,
        packDoc,
        applyLocalDoc:(decoded,headRow,opts) => host.applyLinkedCloudUpdate(row.docId,decoded,headRow,ctx,undefined,undefined,opts),
        createIndependentCopy:createCopyAndSync,
        withOpenLock:sessionCtx ? fn => fn() : null,
        signal:options.signal,
      });
      if (sessionCtx) await sessionCtx.applyResolution(result);
      if (result.createdCopies?.length) host.finishCopies?.();
      if (result.detached) ctx.states.delete(row.key);
      await readProject(ctx,row.projectId,false);
      ctx.conflicts.delete(row.key);
      ctx.errors.delete(row.key);
      ctx.uploadFailures.delete(row.key);
      update();
      host.refreshStatus();
      return result;
    };

    return openSession ? openSession.withLock(exec) : exec(null);
  }
  async function remove(options) {
    const ctx = current;
    if (ctx?.loading || ctx?.removing || editor.has() || ctx?.busy.size)
      throw Object.assign(Error('Закрой вкладки Drive и дождись завершения синхронизации.'),{userMessage:true});
    const {projectId,mode} = options;
    let project = ctx?.projects.get(projectId);
    if (ctx) { ctx.removing = true; ctx.scan++; stopPoll(ctx); }
    try {
      await host.exclusive(options,async () => {
        await ctx?.queue;
        if (ctx !== current || !host.canWrite()) throw Error('Аккаунт изменился');
        if (ctx && !project) project = (await ctx.library.cachedProjects()).find(p => p.projectId === projectId);
        const args = {...options,folderId:project?.folderId,
          localProject:host.projectList().find(p => p.id === projectId),
          materialize:(data,detach,check) => host.materialize(data,project,detach,check)};
        const result = ctx ? await ctx.library.changeStorage(args) :
          await changeStorage({...args,scope:{},check:() => { if (current) throw Error(); },db:host.db()});
        host.removed(result);
        if (!ctx) return;
        ctx.catalog.delete(projectId);
        if (mode === 'project') ctx.projects.delete(projectId);
        for (const id of result.plan.ids) {
          const key = keyFor(projectId,id);
          clearTimeout(ctx.timers.get(key));
          for (const map of [ctx.states,ctx.errors,ctx.busy,ctx.timers,ctx.conflicts,ctx.uploadFailures]) map.delete(key);
        }
      });
    } finally {
      if (ctx) ctx.removing = false;
      if (ctx === current) { await refresh(false,true); update(); schedulePoll(ctx); }
    }
  }
  return {remove,rows,select,changed,refresh,created,write,attach,retry,readProject,
    updateOutdated,inspectConflict,resolveConflict:runResolveConflict,
    deviceOnlyIds:id => deviceOnlyIds(host.db(),id),
    checkDeletion:(id,docs) => checkProjectRemoval(host.db(),current || {},id,host.projectList().find(p => p.id === id),docs),
    retryDraft:row => { current?.uploadFailures.delete(row.key); return enqueue(current,row,true); },
    disconnect(id) { if (id === choice.accountId) select(''); },
    protect:doc => !!current?.states.get(keyOf(doc))?.linked,
    async canDelete(projectId,docId) {
      try {
        if (!await protectsOriginal(host.db(),projectId,docId)) return true;
        host.notify('Есть связанные документы. Удаление недоступно, чтобы сохранить правки.');
      } catch { host.notify('Не удалось проверить сохранность документов.'); }
      return false;
    },
    publish(scope,state,sending) {
      const ctx = current;
      if (!ctx || scope.clientId !== ctx.clientId || scope.accountId !== ctx.accountId) return;
      const key = keyFor(scope.projectId,scope.docId);
      ctx.states.set(key,state);
      if (!state?.conflict) ctx.conflicts.delete(key);
      if (sending) ctx.busy.set(key,'Отправка в облако…');
      else ctx.busy.delete(key);
      if (host.home()) update();
    },
    get context(){return current;},get online(){return connected(current);}};
}
