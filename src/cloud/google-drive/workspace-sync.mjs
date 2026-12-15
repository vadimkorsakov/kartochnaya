import { changeStorage, checkProjectRemoval } from './lifecycle.mjs';
import { createCloudLibrary } from './library.mjs';
import { signature, writeLinked, protectsOriginal, deviceOnlyIds } from './linked-local.mjs';
import { keyFor, unifiedRows } from './unified-model.mjs';
import { advice } from './library-feedback.mjs';
import { packDocumentPackage } from '../package.mjs';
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
        states:new Map(),conflicts:new Set(),scan:0,errors:new Map(),busy:new Map(),timers:new Map(),queue:Promise.resolve()};
      update(true);
    }
    const ctx = current;
    ctx.auto = auto === true;
    const online = connected(ctx);
    if (ctx.online !== online) {
      if (online) for (const [key,error] of ctx.errors)
        if (error === 'Для загрузки нужен интернет.' || error === 'Подключи Google Drive в настройках.') ctx.errors.delete(key);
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

  async function readProject(ctx,id,remote) {
    const {library} = ctx;
    const {rows,invalid} = remote ? await library.listDocuments(id) : {rows:await library.readCatalog(id)};
    if (invalid) ctx.warning = 'Часть записей Drive повреждена. Проверь проект перед отправкой.';
    const states = await library.states(id);
    for (const [docId,state] of states) {
      const key = keyFor(id,docId), prior = ctx.states.get(key);
      if (!prior || state.generation >= prior.generation) ctx.states.set(key,state);
    }
    for (const row of rows) if (!states.has(row.docId)) ctx.states.delete(keyFor(id,row.docId));
    ctx.catalog.set(id,rows);
    for (const [docId,state] of states) if (state.linked) ctx.conflicts.delete(keyFor(id,docId));
    for (const r of rows) {
      const state = states.get(r.docId);
      if (state?.linked && (r.conflict || r.missingRemote || r.duplicate || r.cycle || r.deleted ||
          r.missingParent || r.head && r.revisionId !== state.base.revisionId && r.revisionId !== state.pending?.revisionId))
        ctx.conflicts.add(keyFor(id,r.docId));
    }
  }
  async function refresh(remote = true,resume = false) {
    const ctx = current;
    if (!ctx || ctx.removing) return;
    const scan = ++ctx.scan;
    ctx.loading = true;
    ctx.warning = '';
    update();
    try {
      ctx.removals = await ctx.library.removals();
      const cached = await ctx.library.cachedProjects();
      const localIds = host.projectList().map(p => p.id);
      for (const p of cached) if (!p.retired) ctx.projects.set(p.projectId,p);
      for (const id of new Set([...localIds,...ctx.projects.keys(),...cached.map(p => p.projectId)])) {
        if (ctx !== current || scan !== ctx.scan) return;
        await readProject(ctx,id,false);
        if (!ctx.projects.has(id) && ctx.catalog.get(id)?.some(r => r.cached || r.work)) {
          const prior = cached.find(p => p.projectId === id);
          if (prior) ctx.projects.set(id,prior);
        }
      }
      if (ctx !== current || scan !== ctx.scan) return;
      update();
      if (remote && connected(ctx)) {
        const projects = await ctx.library.listProjects();
        for (const p of projects) {
          if (ctx !== current || scan !== ctx.scan) return;
          ctx.projects.set(p.projectId,p);
          if (!p.missingRemote || p.retired) await readProject(ctx,p.projectId,true);
          if (p.retired && !ctx.catalog.get(p.projectId)?.some(r => r.cached || r.work)) ctx.projects.delete(p.projectId);
          if (p.missingRemote && !p.retired || p.ambiguous) ctx.warning = 'Проверь папки проекта в Google Drive.';
        }
      }
    } catch (error) { ctx.warning = advice(error); }
    finally {
      if (ctx === current && scan === ctx.scan) {
        ctx.loading = false;
        update();
        if (resume && connected(ctx)) for (const row of rows()) {
          if (!row.pending || row.changed || row.conflict || ctx.removals?.some(p =>
            p.projectId === row.projectId && (p.mode === 'project' || p.ids.includes(row.docId)))) continue;
          if (row.local && row.linked) schedule(ctx,row.local,0);
          else if (!row.local && !editor.owns(ctx,row)) enqueue(ctx,row,true);
        }
      }
    }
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
      const work = ctx.library.workingCopy(doc.projectId,draft ? doc.docId : doc.id);
      ctx.busy.set(key,'Отправка в облако…');
      ctx.errors.delete(key);
      update();
      try {
        const next = await work.resume(draft ?
          (snapshot,parent) => editor.packDraft(snapshot,parent,ctx.projects.get(doc.projectId)) :
          async ({doc},parentRevisionId) => {
          const preview = await host.preview(host.cover(doc));
          return host.derivatives(await packDocumentPackage({doc,project:{id:doc.projectId,name:name(doc.projectId)},
            fonts:host.fonts().filter(f => !isSystemFont(f.family)),shapeCatalog:host.shapes(),
            limits:host.limits(),preview,parentRevisionId}),doc);
        },!draft);
        if (ctx !== current) return;
        if (!ctx.projects.has(doc.projectId))
          for (const project of await ctx.library.cachedProjects()) ctx.projects.set(project.projectId,project);
        await readProject(ctx,doc.projectId,false);
        if (next.dirty) enqueue(ctx,doc,draft);
      } catch (error) {
        if (work.state && work.state.generation >= ctx.states.get(key)?.generation) ctx.states.set(key,work.state);
        if (connected(ctx)) ctx.errors.set(key,advice(error));
      } finally {
        ctx.busy.delete(key);
        if (ctx === current) update();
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
        schedule(ctx,doc,0);
      } catch (error) { ctx.errors.set(key,advice(error)); }
    }
    update();
  }
  async function retry(doc) {
    const ctx = current, state = ctx?.states.get(keyOf(doc));
    if (!state?.linked || signature(doc) !== state.digest) return attach([doc]);
    return enqueue(ctx,doc);
  }
  async function remove(options) {
    const ctx = current;
    if (ctx?.loading || ctx?.removing || editor.has() || ctx?.busy.size)
      throw Object.assign(Error('Закрой вкладки Drive и дождись завершения синхронизации.'),{userMessage:true});
    const {projectId,mode} = options;
    let project = ctx?.projects.get(projectId);
    if (ctx) { ctx.removing = true; ctx.scan++; }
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
          for (const map of [ctx.states,ctx.errors,ctx.busy,ctx.timers,ctx.conflicts]) map.delete(key);
        }
      });
    } finally {
      if (ctx) ctx.removing = false;
      if (ctx === current) { await refresh(false,true); update(); }
    }
  }
  return {remove,rows,select,changed,refresh,created,write,attach,retry,readProject,
    deviceOnlyIds:id => deviceOnlyIds(host.db(),id),
    checkDeletion:(id,docs) => checkProjectRemoval(host.db(),current || {},id,host.projectList().find(p => p.id === id),docs),
    retryDraft:row => enqueue(current,row,true),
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
      if (sending) ctx.busy.set(key,'Отправка в облако…');
      else ctx.busy.delete(key);
      if (host.home()) update();
    },
    get context(){return current;},get online(){return connected(current);}};
}
