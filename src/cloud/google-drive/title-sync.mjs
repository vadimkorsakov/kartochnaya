import { applyTitle, cachedTitles, listTitles, readTitles, reconcileTitles, sendTitle, storeTitle, validTitle } from './document-titles.mjs';
import { keyFor } from './unified-model.mjs';
import { advice } from './library-feedback.mjs';

const problem = message => Object.assign(Error(message),{userMessage:true});
export function titleSync({host,editor,connected,rows,lookup,update,current}) {
  const relevant = (ctx,row) => ctx === current() && host.canWrite() && !ctx.foreign.has(row.projectId) &&
    row.cloud && !row.remoteDeleted && !row.changed && !row.conflict && !ctx.projects.get(row.projectId)?.ambiguous &&
    !ctx.removals?.some(p => p.projectId === row.projectId && (p.mode === 'project' || p.ids.includes(row.docId)));
  function titleFor(ctx,projectId,docId,epoch) {
    const item = ctx?.titles.get(keyFor(projectId,docId));
    if (item && (epoch == null || item.epoch === epoch)) return item.title;
  }
  async function load(ctx,id) {
    const stamp = ctx.titleWrites;
    const records = await cachedTitles(host.db(),ctx,id);
    if (stamp !== ctx.titleWrites) return load(ctx,id);
    for (const record of records) ctx.titles.set(keyFor(id,record.revisionId),record.value);
  }
  async function commit(ctx,row,prior,next,fromEditor = false) {
    if (!relevant(ctx,row)) throw problem('Сначала проверь версии и аккаунт документа.');
    const {value,local,state} = await storeTitle(host.db(),ctx,row,prior,next);
    ctx.titleWrites++;
    ctx.titles.set(row.key,value);
    ctx.titleErrors.delete(row.key);
    if (state) ctx.states.set(row.key,state);
    if (!fromEditor && ctx === current() && value.title && (value.title !== prior?.title || local)) {
      const session = editor.sessionFor(ctx,row.projectId,row.docId);
      host.reflectTitle(session?.id || (row.local && row.docId),value.title,local);
    }
    return value;
  }
  async function rename(row,title,{resolve = false,fromEditor = false,batch = false} = {}) {
    if (!validTitle(title)) throw problem('Введи название от 1 до 180 символов.');
    if (!row.remote && !row.cloud) return host.renameLocal(row.local,title);
    const ctx = current();
    if (!ctx || !relevant(ctx,row) || ctx.removingKeys?.has(row.key) || !ctx.projects.get(row.projectId)?.folderId ||
        row.remote.clientId !== ctx.clientId || row.remote.accountId !== ctx.accountId)
      throw problem('Сначала проверь версии и аккаунт документа.');
    const old = ctx.titles.get(row.key);
    if (old?.version !== row.titleState?.version && old?.title !== row.title)
      throw problem('Название уже изменилось. Проверь новое значение.');
    if (old?.conflict && !resolve) throw problem('Сначала выбери общее название в меню документа.');
    const epoch = row.remote.epoch || '';
    const prior = old?.epoch === epoch ? old : undefined;
    const base = resolve ? prior.versions.map(v => v.id) : prior?.base || [];
    await commit(ctx,row,old,{...prior,epoch,title,base,pending:crypto.randomUUID(),conflict:false,
      flight:resolve ? undefined : prior?.flight},fromEditor);
    if (!batch) update();
    else if (!ctx.titlePaint) ctx.titlePaint = setTimeout(() => {
      ctx.titlePaint = null;
      if (ctx === current()) update();
    },150);
    schedule(ctx);
  }

  // At most two independent uploads. The IDB token is authoritative even
  // when two browser windows wake or a rename arrives during an upload.
  function schedule(ctx) {
    if (!connected(ctx) || ctx.removing || !host.canWrite()) return;
    if (ctx.titleTimer) return;
    ctx.titleTimer = setTimeout(() => drain(ctx),120);
  }
  function drain(ctx) {
    ctx.titleTimer = null;
    if (!connected(ctx) || ctx.removing || !host.canWrite()) return;
    const epoch = ctx.connectionEpoch;
    let started = false;
    for (const [key,intent] of ctx.titles) {
      if (ctx.titleSending.size >= 2) break;
      if (!intent.pending || intent.conflict || ctx.titleSending.has(key) || ctx.titleErrors.has(key)) continue;
      const row = lookup(...JSON.parse(key));
      if (!row?.titleState || !relevant(ctx,row)) continue;
      started = true;
      ctx.titleSending.add(key);
      if (!ctx.titleFlight) ctx.titleFlight = new Map();
      const project = ctx.projects.get(row.projectId);
      let prior = row.titleState;
      const promise = ctx.library.titleOperation(op => sendTitle(op,project,row.remote,prior,async next => {
        if (ctx.removingKeys?.has(key) || prior.version !== ctx.titles.get(key)?.version)
          throw problem('Название изменилось во время отправки.');
        prior = await commit(ctx,row,prior,next);
        return prior;
      })).catch(error => {
        if (epoch === ctx.connectionEpoch && ctx.titles.get(key)?.version === prior.version) ctx.titleErrors.set(key,advice(error));
      }).finally(() => {
        ctx.titleSending.delete(key);
        ctx.titleFlight?.delete(key);
        if (ctx === current()) { update(); schedule(ctx); }
      });
      ctx.titleFlight.set(key,promise);
    }
    if (started) update();
  }

  function hasSending(ctx,projectId,docIds = null) {
    if (!ctx?.titleSending?.size) return false;
    for (const key of ctx.titleSending) {
      const [pid,did] = JSON.parse(key);
      if (pid === projectId && (!docIds || docIds.has(did))) return true;
    }
    return false;
  }

  async function waitIdle(ctx,projectId,docIds = null) {
    if (!ctx) return;
    if (ctx.titleTimer) { clearTimeout(ctx.titleTimer); ctx.titleTimer = null; }
    if (!ctx.titleFlight?.size) return;
    const pending = [];
    for (const [key,promise] of ctx.titleFlight) {
      const [pid,did] = JSON.parse(key);
      if (pid === projectId && (!docIds || docIds.has(did))) pending.push(promise);
    }
    if (pending.length) await Promise.allSettled(pending);
  }

  async function pull(ctx,ids) {
    const connection = ctx.connectionEpoch;
    const docs = new Map(rows().filter(r => relevant(ctx,r)).map(r => [r.key,r]));
    for (const id of ids) {
      if (connection !== ctx.connectionEpoch) return;
      const project = ctx.projects.get(id);
      if (!project || project.retired || project.missingRemote || ctx.foreign.has(id)) continue;
      let groups;
      try {
        groups = await ctx.library.titleOperation(op => listTitles(op,id));
      } catch (error) {
        if (connection !== ctx.connectionEpoch || ctx.controller.signal.aborted ||
            ctx.account?.session?.view?.().status === 'expired' ||
            ['auth_expired','storage_quota','insufficient_permissions','service_disabled'].includes(error?.code))
          throw error;
        continue;
      }
      for (const [key,value] of ctx.titles) {
        const [pid,docId] = JSON.parse(key);
        if (pid === id && (value.base?.length || value.pending) && !groups.has(docId)) groups.set(docId,new Map());
      }
      for (const [docId,files] of groups) {
        if (connection !== ctx.connectionEpoch) return;
        const key = keyFor(id,docId), row = docs.get(key), old = ctx.titles.get(key);
        if (!row || ctx.titleSending.has(key) || ctx.removing) continue;
        const epoch = row.remote.epoch || '', prior = old?.epoch === epoch ? old : undefined;
        try {
          const versions = await ctx.library.titleOperation(op => readTitles(op,project,row.remote,files,prior));
          if (connection !== ctx.connectionEpoch) return;
          const next = reconcileTitles(prior,versions,epoch);
          if (!versions.length && !prior) continue;
          if (JSON.stringify(next) !== JSON.stringify(old) || row.local && next.title && row.local.title !== next.title)
            await commit(ctx,row,old,next);
          ctx.titleErrors.delete(key);
        } catch (error) {
          if (connection === ctx.connectionEpoch && ctx.titles.get(key)?.version === old?.version) ctx.titleErrors.set(key,advice(error));
        }
      }
    }
  }
  function decorate(data,entry) {
    const ctx = current();
    if (!ctx || entry.clientId !== ctx.clientId || entry.accountId !== ctx.accountId) return data;
    const title = titleFor(ctx,entry.projectId,entry.docId,entry.epoch);
    if (!title || data.doc.title === title && (data.doc.type !== 'card' || data.doc.hasCustomName)) return data;
    const {bytes,...copy} = data;
    return {...copy,doc:applyTitle({...data.doc},title)};
  }
  return {load,rename,pull,schedule,decorate,titleFor,hasSending,waitIdle};
}
