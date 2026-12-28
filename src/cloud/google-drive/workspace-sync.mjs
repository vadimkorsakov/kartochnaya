import { titleSync } from './title-sync.mjs';
import { revisionMetaSync } from './revision-meta-sync.mjs';
import { resourceSync } from './resource-sync.mjs';
import { fontSync } from './font-sync.mjs';
import { buildRevisionTimeline } from './revision-history.mjs';
import { restoreHistoricalVersion, copyHistoricalVersion } from './revision-restore.mjs';
import { prepareCloudPreviewResources, substituteCloudFonts } from './editor-session.mjs';
import { CloudVersionsChangedError, canCancelUnpublished, removeUnpublished, changeStorage, checkProjectRemoval, hasProjectRecords, projectSignature, registerDeletes, releaseTicket } from './lifecycle.mjs';
import { createCloudLibrary } from './library.mjs';
import { signature, writeLinked, protectsOriginal, deviceOnlyIds, devicePreferences } from './linked-local.mjs';
import { collectConflictVersions, resolveConflict } from './conflicts.mjs';
import { reserveRevision, saveRevision } from './documents.mjs';
import { unpublished, discardableUpload, keyFor, unifiedRows, unifiedProjects } from './unified-model.mjs';
import { advice } from './library-feedback.mjs';
import { packDocumentPackage, shapeSections } from '../package.mjs';
import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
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
  const projects = () => unifiedProjects(host.projectList(),current);
  const scopeWarning = 'Проект связан с другим аккаунтом Drive. Выбери исходный аккаунт для синхронизации.';
  const removalStatuses = new Map();
  const cancelledTickets = new Set();
  const confirmedProjectByRows = new WeakMap();
  const confirmedProjectById = new Map();
  const sameDocIds = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const sortedDocIds = docs => (docs || []).map(r => r.docId).sort();
  function rememberConfirmedProject(ctx, projectId, docs, localProject) {
    const entry = {
      ctx,
      projectId,
      localProject: localProject ? structuredClone(localProject) : null,
      projectDigest: projectSignature(localProject),
      docIds: sortedDocIds(docs),
    };
    if (docs && typeof docs === 'object') confirmedProjectByRows.set(docs, entry);
    confirmedProjectById.set(projectId, entry);
  }
  function resolveConfirmedProject(ctx, projectId, options) {
    const saved = confirmedProjectById.get(projectId);
    confirmedProjectById.delete(projectId);
    if (options.localProject) return structuredClone(options.localProject);
    const byRows = options.rows && typeof options.rows === 'object' ? confirmedProjectByRows.get(options.rows) : null;
    if (byRows && byRows.ctx === ctx && byRows.projectId === projectId) return byRows.localProject ? structuredClone(byRows.localProject) : null;
    if (saved && saved.ctx === ctx && saved.projectId === projectId && sameDocIds(saved.docIds, sortedDocIds(options.rows))) {
      return saved.localProject ? structuredClone(saved.localProject) : null;
    }
    const live = host.projectList().find(p => p.id === projectId);
    return live ? structuredClone(live) : null;
  }
  let exclusiveQueue = Promise.resolve();
  function withExclusiveLock(options, fn) {
    const task = exclusiveQueue.then(() => host.exclusive(options, fn));
    exclusiveQueue = task.catch(() => {});
    return task;
  }
  const planStatusKey = plan => (plan?.projectId || '') + ':' + (plan?.ticket || plan?.mode || '');
  function setRemovalStatus(ctx, plan, state, message = '') {
    if (!plan) return;
    const key = planStatusKey(plan);
    if (!state) removalStatuses.delete(key);
    else removalStatuses.set(key, { state, message, updatedAt: Date.now() });
    if (ctx === current) update();
  }
  async function persistPlanQueueState(plan, fields) {
    const db = host.db();
    if (!db || !plan?.clientId || !plan?.accountId || !plan?.projectId) return;
    Object.assign(plan, fields);
    const slotId = plan.ticket ? plan.ids?.[0] : '';
    const key = [plan.clientId, plan.accountId, plan.projectId, ['removal'], slotId];
    await runStoreTransaction(db, ['cloud_docs'], 'readwrite', access => {
      const table = access('cloud_docs');
      const req = table.get(key);
      req.onsuccess = () => {
        if (!req.result) return;
        table.put({ ...req.result, value: { ...req.result.value, ...fields } });
      };
    }).catch(() => {});
  }
  async function isPurelyLocalDoc(projectId, docId) {
    const db = host.db();
    if (!db || !projectId || !docId) return false;
    const ctx = current;
    const key = keyFor(projectId, docId);
    if (ctx && (ctx.states.has(key) || ctx.titles.has(key) ||
        ctx.catalog.get(projectId)?.some(r => r.docId === docId && !r.deleted) ||
        ctx.removals?.some(p => p.projectId === projectId && p.ids?.includes(docId)))) {
      return false;
    }
    const cloudTags = new Set(['state', 'outbox', 'draft', 'removal', 'title', 'rev-meta', 'restore', 'history-copy']);
    const docsKeys = await runStoreRequest(db, 'cloud_docs', 'readonly', s => s.getAllKeys());
    for (const [c, a, p, tag, id] of docsKeys) {
      if (p !== projectId) continue;
      if (Array.isArray(tag)) {
        if (cloudTags.has(tag[0]) && (tag[1] === docId || id === docId || (!tag[1] && !id))) return false;
      } else if (id === docId || tag === docId) {
        return false;
      }
    }
    const catKeys = await runStoreRequest(db, 'cloud_catalog', 'readonly', s => s.getAllKeys());
    for (const k of catKeys) {
      if (k[2] === projectId && k[3] === docId) {
        const rec = await runStoreRequest(db, 'cloud_catalog', 'readonly', s => s.get(k));
        if (rec && !rec.deleted) return false;
      }
    }
    return true;
  }
  const isActiveDelete = (ctx, ticket) => !!(ticket && (ctx.activeDeletes?.has(ticket) ||
    (ctx.activeDeleteSets && [...ctx.activeDeleteSets].some(s => s.has(ticket)))));
  function resumeQueuedRemovals(ctx) {
    if (!ctx || ctx !== current || !connected(ctx) || !ctx.removals?.length) return;
    for (const plan of ctx.removals) {
      // A batch already owns its registered tickets. A refresh between
      // documents must not enqueue the next ticket a second time.
      if (!plan.queued || plan.markerId || isActiveDelete(ctx, plan.ticket)) continue;
      if (plan.queueState === 'needs-confirm' || plan.queueState === 'error') continue;
      const st = removalStatuses.get(planStatusKey(plan))?.state;
      if (st === 'waiting-op' || st === 'checking' || st === 'running') continue;
      setRemovalStatus(ctx,plan,'waiting-op');
      void remove({ ...plan, resume: plan, queued: true }).catch(() => {});
    }
  }
  const initializing = new WeakMap();
  function materializeProject(project) {
    const ctx = current;
    const removingThisProject = ctx?.removingProjectId === project?.id ||
      ctx?.removals?.some(p => p.scope === 'project' && p.projectId === project?.id && p.mode === 'delete');
    if (!ctx || !host.canWrite() || removingThisProject || !projects().includes(project))
      throw Error('Проект недоступен. Проверь подключение Google Drive.');
    if (initializing.has(project)) return initializing.get(project);
    const task = ctx.library.materializeProject(project).finally(() => initializing.delete(project));
    initializing.set(project,task);
    return task;
  }
  const name = id => projects().find(p => p.id === id)?.name;
  const deleting = (ctx,projectId,docId) => ctx?.removals?.some(p=>
    p.mode === 'delete' && p.projectId === projectId && p.ids.includes(docId));
  const rows = () => {
    const hidden = new Set(current?.removals?.filter(p=>p.mode === 'delete').map(p=>keyFor(p.projectId,p.ids[0])));
    return unifiedRows(host.localDocs(),current).filter(r=>!hidden.has(r.key));
  };
  // A full catalog render is paged. Long operations revalidate one identity
  // at a time against the latest project snapshot, not an old DOM position.
  const indexes = new WeakMap();
  function lookup(projectId,docId) {
    if (deleting(current,projectId,docId)) return;
    const versions = current?.catalog.get(projectId);
    if (versions && !indexes.has(versions)) {
      const byId = new Map();
      for (const r of versions) {
        if (!byId.has(r.docId)) byId.set(r.docId,[]);
        byId.get(r.docId).push(r);
      }
      indexes.set(versions,byId);
    }
    const local = host.localDocs().find(d=>d.id === docId && d.projectId === projectId);
    return unifiedRows(local ? [local] : [],current,[indexes.get(versions)?.get(docId) || []])[0];
  }
  const connected = ctx => !!ctx && ctx === current && globalThis.navigator?.onLine !== false && ctx.library.connected();
  const titles = titleSync({host,editor,connected,rows,lookup,update,current:() => current});
  const revMeta = revisionMetaSync({host,connected,lookup,update,current:() => current});
  const localRemovals = new Set();
  const resources = resourceSync({host,connected,update,current:() => current,localRemovals});
  const fonts = fontSync({host,connected,update,current:() => current});
  const activeHistory = new Map();
  const historyKey = (p,d,r) => JSON.stringify([p,d,r]);
  const setHistoryBusy = (p,d,r,on) => {
    const k = historyKey(p,d,r);
    const n = activeHistory.get(k) || 0;
    if (on) activeHistory.set(k,n + 1);
    else if (n <= 1) activeHistory.delete(k);
    else activeHistory.set(k,n - 1);
  };
  const isHistoryBusy = (p,d,r) => (activeHistory.get(historyKey(p,d,r)) || 0) > 0;
  const isProjectHistoryBusy = (p,docIds = null) => {
    for (const [k,n] of activeHistory) {
      if (n <= 0) continue;
      const [pid,did] = JSON.parse(k);
      if (pid === p && (!docIds || docIds.has(did))) return true;
    }
    return false;
  };
  const pollDelay = ctx => {
    const custom = Number(globalThis.__KARTO_C5_POLL_MS);
    const base = Number.isFinite(custom) && custom > 0 ? custom : (editor.has() ? 30000 : 45000);
    if (!ctx.syncFailures) return base;
    return Math.min(300000, Math.max(base, 15000 * (2 ** Math.min(4, ctx.syncFailures - 1))));
  };
  // Serialize metadata writes with each other, independently of document
  // transfers. Failed/offline edits retain their baseline for the next poll.
  function syncMetadata(ctx,ids) {
    for (const id of ids) ctx.metaPending.add(id);
    ctx.metaQueue = ctx.metaQueue.then(async () => {
      if (!connected(ctx) || ctx.removing || !host.canWrite()) return;
      const epoch = ctx.connectionEpoch;
      let changed = false;
      const linked = new Set();
      for (const [key,state] of ctx.states) if (state.linked) linked.add(JSON.parse(key)[0]);
      const locals = new Map(host.projectList().map(p => [p.id,p]));
      for (const id of [...ctx.metaPending]) {
        if (epoch !== ctx.connectionEpoch) break;
        ctx.metaPending.delete(id);
        const remote = ctx.projects.get(id), local = locals.get(id);
        if (!local || !remote || ctx.foreign.has(id) || ctx !== current || ctx.removing) continue;
        try {
          const result = await ctx.library.syncMetadata(local,remote,linked.has(id));
          if (epoch !== ctx.connectionEpoch) { ctx.metaPending.add(id); break; }
          if (result && ctx.projects.get(id) === remote) { ctx.projects.set(id,result); changed = true; }
          ctx.metaErrors.delete(id);
        } catch (error) {
          if (epoch !== ctx.connectionEpoch) ctx.metaPending.add(id);
          else ctx.metaErrors.set(id,advice(error));
        }
      }
      return changed;
    });
    return ctx.metaQueue;
  }
  async function editMetadata(local,prior) {
    const ctx = current;
    if (!ctx || ctx.foreign.has(local.id)) return false;
    if (!ctx.projects.has(local.id)) {
      // The first linked upload may already have reserved the old folder name.
      // Journal the edit now so enqueue can publish it once the project exists.
      const uploading = host.localDocs().some(doc => {
        if (doc.projectId !== local.id) return false;
        const state = ctx.states.get(keyOf(doc));
        return state?.linked && state.dirty && !state.base?.revisionId;
      });
      if (!uploading) return false;
    }
    await ctx.library.editMetadata(local,prior);
    Object.assign(prior,local);
    void syncMetadata(ctx,[local.id]).then(() => { if (ctx === current) update(); });
    return true;
  }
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

  function select(accountId,auto = false,extras = {}) {
    const clientId = manager.view().clientId;
    if (accountId && !manager.get(accountId)) return;
    const autoResources = extras.autoResources !== undefined ? !!extras.autoResources : !!choice.autoResources;
    const autoFonts = extras.autoFonts !== undefined ? !!extras.autoFonts : !!choice.autoFonts;
    try { localStorage.setItem(preference,JSON.stringify({clientId,accountId,auto,autoResources,autoFonts})); }
    catch { host.notify('Не удалось сохранить выбор аккаунта.'); return; }
    choice = {clientId,accountId,auto,autoResources,autoFonts};
    changed();
  }
  function setAutoResources(enabled) {
    select(choice.accountId || '',choice.auto === true,{autoResources:!!enabled});
  }
  function setAutoFonts(enabled) {
    select(choice.accountId || '',choice.auto === true,{autoFonts:!!enabled});
  }
  function changed() {
    if (!ready) return;
    const {clientId,accountId,auto,autoResources,autoFonts} = choice;
    const account = host.db() && clientId && clientId === manager.view().clientId && manager.get(accountId);
    if (current && !account && accountId) choice = {};
    if (current && (account !== current.account || clientId !== current.clientId)) {
      current.controller.abort();
      removalStatuses.clear();
      confirmedProjectById.clear();
      clearTimeout(current.titleTimer);
      clearTimeout(current.revMetaTimer);
      clearTimeout(current.resQueueTimer);
      clearTimeout(current.fontQueueTimer);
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
      current = {account,clientId,accountId,library,controller,projects:new Map(),views:new Map(),catalog:new Map(),
        titles:new Map(),titleSending:new Set(),titleFlight:new Map(),titleErrors:new Map(),titleWrites:0,
        revMeta:new Map(),revMetaSending:new Set(),revMetaFlight:new Map(),revMetaErrors:new Map(),revMetaWrites:0,
        resMeta:new Map(),folderMeta:new Map(),resOptOut:new Map(),cachedAssetShas:new Set(),
        resSending:new Set(),resFlight:new Map(),resErrors:new Map(),folderSending:new Set(),folderFlight:new Map(),folderErrors:new Map(),
        fontMeta:new Map(),fontOptOut:new Set(),cachedFontShas:new Set(),pinnedFontShas:new Set(),loadedCloudFonts:new Map(),
        fontSending:new Set(),fontFlight:new Map(),fontErrors:new Map(),
        states:new Map(),conflicts:new Set(),scan:0,errors:new Map(),busy:new Map(),timers:new Map(),
        uploadFailures:new Map(),syncFailures:0,syncPaused:false,bootstrapped:false,lastSyncAt:0,
        stoppingProjects:new Set(),removalHints:new Map(),
        foreign:new Set(),metaQueue:Promise.resolve(),metaErrors:new Map(),metaPending:new Set(),connectionEpoch:0,
        get warning() {
          const problem = [...this.projects.values()].find(p => p.metaError || p.missingRemote && !p.retired || p.ambiguous);
          const session = this.account.session.view();
          return [session.status === 'expired' ? session.message : this.connectionError,this.integrityError,[...this.foreign].some(id => this.projects.has(id)) && scopeWarning,problem && (problem.metaError || 'Проверь папки проекта в Google Drive.'),
            this.metaErrors.values().next().value].filter(Boolean).join(' ');
        },
        pollTimer:null,syncInFlight:null,syncQueued:null,queue:Promise.resolve()};
      update(true);
    }
    const ctx = current;
    ctx.auto = auto === true;
    ctx.autoResources = autoResources === true;
    ctx.autoFonts = autoFonts === true;
    const online = connected(ctx);
    // The registry keeps the account object when replacing its OAuth session.
    const session = account.session;
    if (ctx.online !== online || ctx.session !== session) {
      ctx.scanController?.abort();
      ctx.session = session;
      ctx.connectionEpoch++;
      if (online) {
        ctx.connectionError = '';
        ctx.connectionCode = '';
        ctx.syncPaused = false;
        ctx.syncFailures = 0;
        ctx.uploadFailures.clear();
        const isTransientError = error => typeof error === 'string' &&
          /интернет|подключи Google|срок доступа|нет связи|время ожидания|временно недоступен|лимит|429|5\d\d/i.test(error);
        for (const [key,error] of ctx.errors) if (isTransientError(error)) ctx.errors.delete(key);
        for (const [key,error] of ctx.titleErrors) if (isTransientError(error)) ctx.titleErrors.delete(key);
        for (const [key,error] of ctx.revMetaErrors) if (isTransientError(error)) ctx.revMetaErrors.delete(key);
        for (const [key,error] of ctx.metaErrors) if (isTransientError(error)) ctx.metaErrors.delete(key);
        for (const [key,error] of ctx.resErrors || []) if (isTransientError(error)) ctx.resErrors.delete(key);
        for (const [key,error] of ctx.folderErrors || []) if (isTransientError(error)) ctx.folderErrors.delete(key);
        for (const [key,error] of ctx.fontErrors || []) if (isTransientError(error)) ctx.fontErrors.delete(key);
      } else {
        ctx.syncPaused = true;
        stopPoll(ctx);
      }
      ctx.online = online;
      if (online) ctx.reloadCache = true;
      void refresh(online,true).then(() => {
        if (online && ctx === current && connected(ctx)) resumeQueuedRemovals(ctx);
      });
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
    ctx.account.session.checkExpiry?.();
    if (connected(ctx) && !ctx.removing && !ctx.syncPaused) {
      if (ctx.connectionError || Date.now() - (ctx.lastSyncAt || 0) >= 5000) void refresh(true,true,{quiet:true});
      else schedulePoll(ctx);
    }
  });
  window.addEventListener('pageshow',event => {
    if (!event.persisted || !current) return;
    current.account.session.checkExpiry?.();
    if (connected(current) && !current.syncPaused) void refresh(true,true,{quiet:true});
  });
  window.addEventListener('focus',() => {
    const ctx = current;
    if (!ctx) return;
    ctx.account.session.checkExpiry?.();
    if (connected(ctx) && !ctx.removing && !ctx.syncPaused &&
        document.visibilityState !== 'hidden' && Date.now() - (ctx.lastSyncAt || 0) >= 5000) {
      void refresh(true,true,{quiet:true});
    }
  });

  async function readProject(ctx,id,remote) {
    if (ctx.foreign.has(id)) return;
    const {library} = ctx;
    const {rows,invalid} = remote ? await library.listDocuments(id) : {rows:await library.readCatalog(id)};
    if (invalid) ctx.integrityError = 'Часть записей Drive повреждена. Проверь проект перед отправкой.';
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

  async function loadRemovals(ctx) {
    // A concurrent refresh must not replace newly registered tickets with
    // the result of an older IndexedDB read.
    const before = ctx.removals;
    const plans = await ctx.library.removals();
    if (before === ctx.removals) {
      ctx.removals = plans;
      for (const plan of plans) {
        if (!plan.queued) continue;
        const key = planStatusKey(plan);
        if (!removalStatuses.has(key)) {
          const state = plan.queueState === 'needs-confirm' ? 'needs-confirm'
            : plan.queueState === 'error' ? 'error'
            : !connected(ctx) ? 'waiting-auth' : 'queued';
          removalStatuses.set(key, { state, message: plan.queueMessage || '', updatedAt: Date.now() });
        }
      }
    }
  }

  async function loadCachedState(ctx,scan) {
    await loadRemovals(ctx);
    const foreign = await ctx.library.foreignProjects();
    ctx.foreign = new Set(host.projectList().filter(p => foreign.has(p.id)).map(p => p.id));
    const cached = await ctx.library.cachedProjects();
    const localIds = host.projectList().map(p => p.id);
    for (const p of cached) if (!p.retired) ctx.projects.set(p.projectId,p);
    for (const id of new Set([...localIds,...ctx.projects.keys(),...cached.map(p => p.projectId)])) {
      if (ctx !== current || scan !== ctx.scan) return false;
      await titles.load(ctx,id);
      await revMeta.load(ctx,id);
      await resources.load(ctx,id);
      await readProject(ctx,id,false);
      if (!ctx.projects.has(id) && ctx.catalog.get(id)?.some(r => r.cached || r.work)) {
        const prior = cached.find(p => p.projectId === id);
        if (prior) ctx.projects.set(id,prior);
      }
    }
    await fonts.load(ctx);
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
          quiet: quiet && ctx.syncQueued?.quiet !== false,
        };
      }
      return ctx.syncInFlight;
    }

    const scan = ++ctx.scan, epoch = ctx.connectionEpoch, priorWarning = ctx.warning;
    const showBusy = !quiet || !ctx.bootstrapped || forceFull;
    if (showBusy) {
      ctx.loading = true;
      update();
    }

    ctx.syncInFlight = (async () => {
      try {
        if (!ctx.bootstrapped || ctx.reloadCache || !remote || forceFull) {
          if (!await loadCachedState(ctx,scan)) return;
          if (!remote) {
            update();
            return;
          }
          if (showBusy) update();
        }
        if (remote && epoch === ctx.connectionEpoch && connected(ctx)) {
          stopPoll(ctx);
          const first = !ctx.bootstrapped || ctx.reloadCache;
          ctx.reloadCache = true;
          ctx.scanController = new AbortController();
          const signal = ctx.scanController.signal;
          const syncResult = forceFull || (!quiet && ctx.integrityError) ?
            await ctx.library.fullSync(signal) : await ctx.library.syncChanges(signal);
          if (ctx !== current || scan !== ctx.scan || epoch !== ctx.connectionEpoch) return;
          ctx.bootstrapped = true;
          ctx.connectionCode = '';
          ctx.connectionError = '';
          ctx.syncFailures = 0;
          ctx.syncPaused = false;
          ctx.lastSyncAt = syncResult.lastSyncAt || Date.now();
          if (syncResult.stoppingProjects) ctx.stoppingProjects = new Set(syncResult.stoppingProjects);
          await loadRemovals(ctx);
          if (signal.aborted || ctx !== current) return;
          if (syncResult.invalidProjects) ctx.integrityError = 'Часть записей Drive повреждена. Проверь проект перед отправкой.';
          else if (syncResult.mode === 'full') ctx.integrityError = '';

          if (first || syncResult.hasChanges || !ctx.projects.size) {
            const freshProjects = await ctx.library.cachedProjects();
            if (signal.aborted || ctx !== current) return;
            const freshMap = new Map(freshProjects.map(p => [p.projectId,p]));
            for (const pid of [...ctx.projects.keys()]) {
              if (!freshMap.has(pid) && !ctx.catalog.get(pid)?.some(r => r.cached || r.work)) {
                ctx.projects.delete(pid);
                ctx.stoppingProjects?.delete(pid);
              }
            }
            for (const p of freshProjects) {
              if (signal.aborted || ctx !== current || scan !== ctx.scan) return;
              ctx.projects.set(p.projectId,p);
              if (p.retired && !ctx.catalog.get(p.projectId)?.some(r => r.cached || r.work)) {
                ctx.projects.delete(p.projectId);
                ctx.stoppingProjects?.delete(p.projectId);
              }
            }
            for (const pid of syncResult.changedProjects) {
              if (signal.aborted || ctx !== current || scan !== ctx.scan) return;
              await readProject(ctx,pid,false);
              const proj = ctx.projects.get(pid);
              if (proj?.retired && !ctx.catalog.get(pid)?.some(r => r.cached || r.work)) {
                ctx.projects.delete(pid);
                ctx.stoppingProjects?.delete(pid);
              }
            }
            if (syncResult.changedDocs.size) {
              await editor.onExternalChanges?.(ctx,syncResult.changedDocs);
            }
            update();
          } else if (showBusy) {
            update();
          }
          if (signal.aborted || ctx !== current) return;
          if (first || syncResult.hasChanges || ctx.metaErrors.size || ctx.metaPending.size) {
            const changed = await syncMetadata(ctx,first ? ctx.projects.keys() : [...syncResult.changedProjects,...ctx.metaErrors.keys()]);
            if (changed && ctx === current) update();
          }
          if (signal.aborted || ctx !== current) return;
          if (syncResult.removedFiles?.size) for (const [key,item] of ctx.titles)
            if (item.versions?.some(v=>syncResult.removedFiles.has(v.id))) syncResult.changedTitles.add(JSON.parse(key)[0]);
          const titleProjects = first || syncResult.mode === 'full' ? ctx.projects.keys() :
            new Set([...(syncResult.changedTitles || []),...[...ctx.titleErrors.keys()].map(key => JSON.parse(key)[0])]);
          if (first || syncResult.mode === 'full' || titleProjects.size) {
            await titles.pull(ctx,titleProjects);
            if (ctx === current) update();
          }
          if (signal.aborted || ctx !== current) return;
          if (syncResult.removedFiles?.size && ctx.revMeta) {
            for (const [k,item] of ctx.revMeta)
              if (item.versions?.some(v => syncResult.removedFiles.has(v.id))) syncResult.changedRevMeta?.add(JSON.parse(k)[0]);
          }
          const revMetaProjects = first || syncResult.mode === 'full' ? ctx.projects.keys() :
            new Set([...(syncResult.changedRevMeta || []),...[...(ctx.revMetaErrors?.keys() || [])].map(k => JSON.parse(k)[0])]);
          if (first || syncResult.mode === 'full' || revMetaProjects.size) {
            await revMeta.pull(ctx,revMetaProjects);
            if (ctx === current) update();
          }
          if (signal.aborted || ctx !== current) return;
          const resProjects = first || syncResult.mode === 'full'
            ? [...ctx.projects.keys()]
            : [...new Set([
                ...(syncResult.changedResourceProjects || []),
                ...(syncResult.changedFolderProjects || []),
                ...[...(ctx.resErrors?.keys() || []), ...(ctx.folderErrors?.keys() || [])].map(k => JSON.parse(k)[0]),
              ])];
          if (syncResult.removedFiles?.size) {
            for (const [pid, map] of ctx.resMeta || []) {
              for (const st of map.values()) if (st.headIds?.some(id => syncResult.removedFiles.has(id)) && !resProjects.includes(pid)) resProjects.push(pid);
            }
            for (const [pid, map] of ctx.folderMeta || []) {
              for (const st of map.values()) if (st.headIds?.some(id => syncResult.removedFiles.has(id)) && !resProjects.includes(pid)) resProjects.push(pid);
            }
          }
          if (resProjects.length) {
            await resources.pull(ctx, resProjects);
            if (ctx === current) update();
          }
          if (signal.aborted || ctx !== current) return;
          let fontRemoved = false;
          if (syncResult.removedFiles?.size && ctx.fontMeta) {
            for (const st of ctx.fontMeta.values()) if (st.headIds?.some(id => syncResult.removedFiles.has(id))) { fontRemoved = true; break; }
          }
          if (first || syncResult.mode === 'full' || syncResult.changedFonts || fontRemoved || ctx.fontErrors?.size) {
            await fonts.pull(ctx);
            if (ctx === current) update();
          }
          if (signal.aborted || ctx !== current) return;
          if (syncResult.changedBlobs || syncResult.reconcileAssetBlobs || syncResult.reconcileFontBlobs || syncResult.mode === 'full') {
            const needAssets = Boolean(syncResult.reconcileAssetBlobs || syncResult.changedBlobs || syncResult.mode === 'full');
            const needFonts = Boolean(syncResult.reconcileFontBlobs || syncResult.changedBlobs || syncResult.mode === 'full');
            const forceRefreshRoots = Boolean(syncResult.needResourceRoots);
            try {
              await ctx.library.reconcileBlobs?.({ assets: needAssets, fonts: needFonts, forceRefreshRoots, cancel: signal });
            } catch (blobError) {
              if (syncResult.mode === 'full') {
                await ctx.library.markBlobReconcileIntent?.({ assets: needAssets, fonts: needFonts, needResourceRoots: forceRefreshRoots }).catch(() => {});
              }
              throw blobError;
            }
            if (signal.aborted || ctx !== current) return;
            await ctx.library.clearBlobReconcileIntent?.({
              assets: needAssets,
              fonts: needFonts,
              expectedEpoch: syncResult.blobReconcileEpoch,
            }, signal);
            if (ctx === current) {
              update();
              host.storage?.scheduleCache?.();
            }
          }
          if (ctx !== current || epoch !== ctx.connectionEpoch) return;
          ctx.reloadCache = false;
          ctx.syncedEpoch = epoch;
          if (first || syncResult.hasChanges || showBusy) host.storage?.scheduleCache?.();
        }
      } catch (error) {
        if (ctx === current && scan === ctx.scan && epoch === ctx.connectionEpoch) {
          const expired = ctx.account.session.view().status === 'expired';
          const fatal = expired || ['auth_expired','auth_required','storage_quota','insufficient_permissions','service_disabled'].includes(error?.code);
          if (fatal) ctx.syncPaused = true;
          else ctx.syncFailures = (ctx.syncFailures || 0) + 1;
          if (fatal || !quiet || ctx.syncFailures >= 2) {
            ctx.connectionCode = expired ? 'auth_expired' : error?.code;
            ctx.connectionError = expired ? 'Срок доступа истёк. Подключи Google Drive повторно.' : advice(error);
          }
        }
      } finally {
        if (ctx === current) {
          ctx.scanController = null;
          ctx.syncInFlight = null;
          ctx.loading = false;
          if (showBusy || priorWarning !== ctx.warning) update();
          // A quiet scan can block reconnect while the expiry warning is shown.
          else if (!host.home()) host.refreshStatus?.();
          schedulePoll(ctx);
          if (resume && epoch === ctx.connectionEpoch && ctx.syncedEpoch === epoch && connected(ctx) && !ctx.syncPaused) {
            titles.schedule(ctx);
            revMeta.schedule(ctx);
            resources.schedule(ctx);
            fonts.schedule(ctx);
            const now = Date.now();
            for (const row of rows()) {
              const failInfo = ctx.uploadFailures.get(row.key);
              if (failInfo && failInfo.nextAt > now) continue;
              if (!row.work?.dirty || row.changed || row.conflict || row.outdated || ctx.removals?.some(p =>
                p.projectId === row.projectId && (p.mode === 'project' || p.ids.includes(row.docId)))) continue;
              if (row.local && row.linked) schedule(ctx,row.local,0);
              else if (!row.local && !editor.owns(ctx,row)) enqueue(ctx,row,true);
            }
          }
          if (ctx.syncQueued) {
            const next = ctx.syncQueued;
            ctx.syncQueued = null;
            void refresh(next.remote,next.resume,{forceFull:next.forceFull,quiet:next.quiet});
          } else if (connected(ctx)) {
            resumeQueuedRemovals(ctx);
          }
        }
      }
    })();
    return ctx.syncInFlight;
  }

  // Import the card, its dependencies and the initial linked generation
  // together. A restart between the IDB commit and scheduling is harmless.
  function newCardLink(ctx,projectId) {
    if (ctx !== current || ctx.foreign.has(projectId) || ctx.removing) throw Error(scopeWarning);
    if (!ctx.auto) return;
    let value;
    return {
      journal(doc) {
        if (ctx !== current || !ctx.auto || ctx.removing) throw Error('Настройки хранения изменились.');
        value = {base:{revisionId:null,docType:doc.type},linked:true,dirty:true,generation:1,digest:signature(doc)};
        return {clientId:ctx.clientId,accountId:ctx.accountId,projectId,docId:['state'],revisionId:doc.id,value};
      },
      committed(doc) {
        if (ctx !== current) return;
        ctx.states.set(keyOf(doc),value);
        schedule(ctx,doc,0);
      },
    };
  }
  function created(doc) {
    if (current?.auto) {
      if (current.foreign.has(doc.projectId)) { host.notify(scopeWarning); return; }
      origins.set(doc.id,current);
    }
  }
  async function write(doc,signal,local) {
    const ctx = current, key = keyOf(doc);
    if (localRemovals.has(doc.projectId)) throw Error('Проект удаляется.');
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
      const projectId = doc.projectId, docId = draft ? doc.docId : doc.id;
      if (localRemovals.has(projectId) || deleting(ctx,projectId,docId) || draft && editor.owns(ctx,doc)) return;
      const work = ctx.library.workingCopy(projectId,docId);
      const epoch = ctx.connectionEpoch;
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
        // Keep a new custom name searchable even after device eviction when
        // the immutable revision cannot fit it into a Drive property.
        if (!draft && !next.dirty && next.base?.titleTruncated && !ctx.titles.has(key)) {
          const row = rows().find(r=>r.key === key);
          if (row?.local && row.cloud && (row.docType !== 'card' || row.local.hasCustomName))
            await titles.rename(row,row.local.title);
        }
        await syncMetadata(ctx,[projectId]);
        ctx.lastSyncAt = Date.now();
        schedulePoll(ctx);
        if (next.dirty) enqueue(ctx,doc,draft);
      } catch (error) {
        if (work.state && work.state.generation >= ctx.states.get(key)?.generation) ctx.states.set(key,work.state);
        if (error?.conflict) await readProject(ctx,projectId,false).catch(() => {});
        if (epoch === ctx.connectionEpoch && connected(ctx)) {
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
          host.storage?.scheduleCache?.();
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
      if (ctx.removingKeys?.has(key) || localRemovals.has(doc.projectId)) continue;
      if (ctx.foreign.has(doc.projectId)) { host.notify(scopeWarning); continue; }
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
  async function inspectHistory(row,{refreshRemote = false, flushTab = false} = {}) {
    const ctx = current;
    if (!ctx) throw Error('Аккаунт Google Drive не выбран.');
    const {projectId,docId} = row;
    if (refreshRemote && connected(ctx)) {
      await readProject(ctx,projectId,true);
      await revMeta.pull(ctx,[projectId],docId).catch(() => {});
    }
    const catalogRows = (ctx.catalog.get(projectId) || await ctx.library.readCatalog(projectId))
      .filter(r => r.docId === docId);
    const docEpoch = catalogRows.find(r => !r.deleted && r.epoch)?.epoch || row.remote?.epoch || '';
    const revMetaMap = revMeta.docMetaMap(ctx,projectId,docId,docEpoch);
    const timeline = buildRevisionTimeline(catalogRows,{revMetaMap});
    let liveRow = lookup(projectId,docId) || row;
    const openSession = editor.sessionFor?.(ctx,projectId,docId);
    let tabState = host.tabSyncState(openSession ? openSession.id : docId);
    if (flushTab && !openSession && tabState.open && !tabState.clean && !tabState.busyGesture && host.flush) {
      await host.flush(tabState.tabId).catch(() => {});
      if (ctx !== current) throw Error('Аккаунт изменился.');
      liveRow = lookup(projectId,docId) || row;
      tabState = host.tabSyncState(openSession ? openSession.id : docId);
    }
    const hasUnsavedEdits = !!(
      (tabState.open && !tabState.clean) ||
      liveRow.work?.dirty ||
      liveRow.work?.pending ||
      (liveRow.local && (!liveRow.work?.linked || signature(liveRow.local) !== liveRow.work?.digest))
    );
    const currentHead = timeline.find(t => t.isCurrent) || null;
    return {
      projectId,
      docId,
      projectName:name(projectId) || ctx.projects.get(projectId)?.name || 'Проект',
      docTitle:liveRow.title || currentHead?.title || row.title || 'Без названия',
      hasCustomName:liveRow.local ? liveRow.local.hasCustomName : !!liveRow.titleState?.title,
      timeline,
      currentHead,
      hasConflict:!!(liveRow.conflict || timeline.some(t => t.isConflictHead || t.conflict)),
      hasUnsavedEdits,
      discardEdits:hasUnsavedEdits && !liveRow.work?.pending && !liveRow.busy &&
        (liveRow.work?.linked && liveRow.local || !tabState.open && liveRow.work?.dirty) &&
        !tabState.busyGesture && liveRow.work?.base?.revisionId === currentHead?.revisionId ? {
          generation:liveRow.work.generation,
          digest:liveRow.local ? signature(liveRow.local) : null,
          tab:tabState.open ? signature(host.tabDocSnapshot(tabState.tabId)) : null,
        } : null,
      isLinked:!!(liveRow.local || liveRow.work?.linked),
      online:connected(ctx),
      openTab:tabState.open,
    };
  }

  async function packSnapshotWithDeps({doc,dependencies},project,parentRevisionId = null,mergedRevisionIds = [],restoredFromRevisionId = null) {
    const deps = dependencies || {fonts:[],shapeCatalogEntries:[],listMarkers:[]};
    const cover = host.cover(doc);
    const resources = await prepareCloudPreviewResources({doc:cover,dependencies:deps},new Set());
    try {
      return await host.derivatives(await packDocumentPackage({
        doc,
        project:{id:project.projectId,name:project.name},
        fonts:deps.fonts || [],
        shapeCatalog:shapeSections(deps.shapeCatalogEntries || []),
        limits:host.limits(),
        preview:await host.preview(cover),
        parentRevisionId,
        mergedRevisionIds,
        restoredFromRevisionId,
      }),doc,c => substituteCloudFonts(c,resources.aliases));
    } finally {
      resources.dispose();
    }
  }

  async function restoreRevision(row,options = {}) {
    const ctx = current;
    if (!ctx) throw Error('Аккаунт Google Drive не выбран.');
    const openSession = editor.sessionFor?.(ctx,row.projectId,row.docId);
    const tabId = openSession ? openSession.id : row.docId;
    const project = ctx.projects.get(row.projectId);
    const remote = (action,sig) => ctx.account.session.withDriveOperation(action,{
      signal:sig ? AbortSignal.any([ctx.controller.signal,sig]) : ctx.controller.signal,
    });
    const packCurrentLocal = async ({doc},parentRevisionId,mergedRevisionIds = []) => {
      const preview = await host.preview(host.cover(doc));
      const projName = name(row.projectId) || project?.name || '';
      return host.derivatives(await packDocumentPackage({
        doc,project:{id:row.projectId,name:projName},
        fonts:host.fonts().filter(f => !isSystemFont(f.family)),
        shapeCatalog:host.shapes(),limits:host.limits(),
        preview,parentRevisionId,mergedRevisionIds,
      }),doc);
    };
    const exec = async (sessionCtx) => {
      clearTimeout(ctx.timers.get(row.key));
      ctx.timers.delete(row.key);
      const targetProj = ctx.projects.get(row.projectId) || {projectId:row.projectId,name:name(row.projectId) || 'Проект'};
      const packRestored = (snapshot,parentRev,mergedIds = [],restoredFrom = null) =>
        packSnapshotWithDeps(snapshot,targetProj,parentRev,mergedIds,restoredFrom);
      const packCurrent = sessionCtx
        ? sessionCtx.packDoc
        : row.local
          ? packCurrentLocal
          : (draft,parentRev,mergedIds) => editor.packDraft(draft,parentRev,targetProj,mergedIds);
      if (options.discardEdits && sessionCtx) throw Error('Документ открыт в другой сессии.');
      const checkActive = () => {
        if (ctx !== current || ctx.controller.signal.aborted) {
          throw Object.assign(Error('Аккаунт изменился.'), { accountChanged: true, userMessage: true });
        }
      };
      const guardTab = options.discardEdits && (() => {
        checkActive();
        const tab = host.tabSyncState(tabId);
        if (tab.busyGesture ||
            (tab.open ? signature(host.tabDocSnapshot(tabId)) : null) !== options.discardEdits.tab)
          throw Object.assign(Error('Документ изменился во время восстановления. Проверь версии.'),
            {localChangedDuringRestore:true,userMessage:true,tabClosed:!tab.open && options.discardEdits.tab !== null});
      });
      const opSignal = options.signal ? AbortSignal.any([ctx.controller.signal, options.signal]) : ctx.controller.signal;
      const result = await restoreHistoricalVersion({
        db:host.db(),
        scope:ctx,
        library:ctx.library,
        remote,
        check:() => {
          checkActive();
          guardTab?.();
        },
        limits:host.limits(),
        verifyImage:host.verifyImage,
        projectId:row.projectId,
        docId:row.docId,
        targetRevisionId:options.targetRevisionId,
        expectedHeadId:options.expectedHeadId,
        preserveTitle:options.preserveTitle,
        preserveHasCustomName:options.preserveHasCustomName,
        saveCurrentFirst:!!options.saveCurrentFirst,
        discardEdits:options.discardEdits,
        packDoc:packRestored,
        packCurrentDoc:packCurrent,
        flushCurrent:() => host.tabSyncState(tabId).open ? host.flush(tabId) : Promise.resolve(),
        applyLocalDoc:async (decoded,headRow,opts) => {
          const res = await host.applyLinkedCloudUpdate(row.docId,decoded,headRow,ctx,undefined,undefined,{...opts,guardTab,checkActive,signal:opSignal});
          if (res?.state) ctx.states.set(row.key,res.state);
          return res;
        },
        applyOpenSession:sessionCtx ? res => sessionCtx.applyResolution(res) : null,
        onStage:options.onStage,
        withOpenLock:sessionCtx ? fn => fn() : null,
        signal:opSignal,
      });
      clearTimeout(ctx.timers.get(row.key));
      ctx.timers.delete(row.key);
      await readProject(ctx,row.projectId,false);
      if (connected(ctx)) {
        await titles.pull(ctx,[row.projectId]).catch(() => {});
        await revMeta.pull(ctx,[row.projectId],row.docId).catch(() => {});
      }
      ctx.conflicts.delete(row.key);
      ctx.errors.delete(row.key);
      ctx.uploadFailures.delete(row.key);
      update();
      host.refreshStatus();
      host.storage?.scheduleCache?.();
      return result;
    };
    return openSession ? openSession.withLock(exec) : exec(null);
  }

  async function copyRevision(row,options = {}) {
    const ctx = current;
    if (!ctx) throw Error('Аккаунт Google Drive не выбран.');
    const project = ctx.projects.get(row.projectId) || {projectId:row.projectId,name:name(row.projectId) || 'Проект'};
    const remote = (action,sig) => ctx.account.session.withDriveOperation(action,{
      signal:sig ? AbortSignal.any([ctx.controller.signal,sig]) : ctx.controller.signal,
    });
    const result = await copyHistoricalVersion({
      db:host.db(),
      scope:ctx,
      library:ctx.library,
      remote,
      check:() => { if (ctx !== current) throw Error('Аккаунт изменился.'); },
      limits:host.limits(),
      projectId:row.projectId,
      docId:row.docId,
      targetRevisionId:options.targetRevisionId,
      copyTitle:options.copyTitle,
      autoUpload:options.localOnly ? false : options.autoUpload ?? ctx.auto,
      localOnly:options.localOnly,
      project,
      packDoc:(snapshot,parentRev,mergedIds = []) => packSnapshotWithDeps(snapshot,project,parentRev,mergedIds),
      createIndependentCopy:(sec,copyTitle,proj,sig,journal) =>
        host.createIndependentCopy(sec,copyTitle,proj,sig,journal,options.localOnly),
      onStage:options.onStage,
      signal:options.signal,
    });
    await readProject(ctx,row.projectId,false);
    host.finishCopies?.();
    update();
    host.refreshStatus();
    host.storage?.scheduleCache?.();
    return result;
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
    const createCopyAndSync = async (sec,copyTitle,project,sig,{step,record,save}) => {
      const created = step.created || await host.createIndependentCopy(sec,copyTitle,project,sig,
        doc => record({created:{doc,local:true}}));
      const copyDoc = created.doc;
      const packed = step.packed || (sec.source === 'device' && !sec.dependencies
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
          })());
      const remote = action => ctx.account.session.withDriveOperation(action,{signal:sig ? AbortSignal.any([ctx.controller.signal,sig]) : ctx.controller.signal});
      const allocation = step.allocation || await remote(op => reserveRevision(op,!!packed.manifest.previewPath,packed.extraPreviews?.length));
      if (!step.allocation) await save({created:{doc:copyDoc,local:created.local},packed,allocation});
      const folderId = project.dirs[packed.manifest.docType === 'template' ? 'templates-dir' : 'cards-dir'];
      const {entry} = await remote(op => saveRevision(op,packed,{
        folderId, thumbnailFolderId:project.dirs['thumbs-dir'], allocation, limits:host.limits(),
      }));
      if (created.local) {
        const cleanBase = (({work, ...rest}) => rest)(entry);
        await runStoreTransaction(host.db(),['cloud_docs','cloud_catalog'],'readwrite',access => {
          access('cloud_docs').put(record({entry}));
          access('cloud_docs').add({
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
      if (!result.detached && connected(ctx)) {
        await titles.pull(ctx,[row.projectId]).catch(error => ctx.titleErrors.set(row.key,advice(error)));
        titles.schedule(ctx);
      }
      ctx.errors.delete(row.key);
      ctx.uploadFailures.delete(row.key);
      update();
      host.refreshStatus();
      return result;
    };

    return openSession ? openSession.withLock(exec) : exec(null);
  }
  async function cancelFirstUpload(rows,project,discardTabs) {
    const ctx = current, projectId = rows[0].projectId;
    const mode = project ? 'project' : 'delete';
    const check = () => {
      if (!ctx || current !== ctx || !host.canWrite() || ctx.foreign.has(projectId) ||
          isProjectHistoryBusy(projectId) || project && (ctx.projects.has(projectId) || resources.active(projectId)) ||
          rows.some(r=>{
            const live = lookup(projectId,r.docId);
            return r.projectId !== projectId || !live?.local || live.local !== r.local ||
              live.busy || live.remote || live.linked !== r.linked || live.linked && !unpublished(live);
          })) throw Object.assign(Error('Состав копий изменился. Повтори проверку.'),{userMessage:true});
    };
    check();
    if (localRemovals.has(projectId)) throw Error('Проект удаляется.');
    localRemovals.add(projectId);
    try {
      await withExclusiveLock({projectId,mode,rows,discardTabs},async () => {
        const result = await removeUnpublished(host.db(),ctx,rows,project,check);
        host.removed(result);
        clearProjectContextMaps(ctx,projectId,result.plan.ids,mode);
        update();
      });
    } finally { localRemovals.delete(projectId); }
  }

  async function removeLocalDocument(row,discardTabs) {
    if (unpublished(row)) return cancelFirstUpload([row],null,discardTabs);
    const ctx = current;
    const {projectId,docId} = row;
    await withExclusiveLock({mode:'delete',projectId,rows:[row],discardTabs},async () => {
      if (!await isPurelyLocalDoc(projectId,docId) || current !== ctx ||
          lookup(projectId,docId)?.local !== row.local || origins.has(docId))
        throw Object.assign(Error('Документ изменился. Проверь копии и повтори удаление.'),{userMessage:true});
      const result = await removeUnpublished(host.db(),ctx || {},[row],null,() => {
        if (current !== ctx || !host.canWrite() || ctx?.foreign.has(projectId)) throw Error(scopeWarning);
      });
      host.removed(result);
      update();
    });
  }

  async function stageDeletes(rows,active, { queued = false, discardTabs } = {}) {
    const ctx = current;
    const tickets = new Map();
    if (!ctx) return tickets;
    for (const projectId of new Set(rows.map(r=>r.projectId))) {
      const group = rows.filter(r=>r.projectId === projectId);
      const projectDiscard = discardTabs instanceof Map ? discardTabs.get(projectId) : discardTabs;
      try {
        await withExclusiveLock({mode:'delete',projectId,rows:group,discardTabs:projectDiscard},async () => {
          if (ctx !== current || ctx.foreign.has(projectId) || group.some(r => {
            const now = lookup(projectId,r.docId);
            return !now || (now.pending || now.busy || now.attention || now.outdated || now.linked && !now.cloud) &&
              !(discardableUpload(now) && discardableUpload(r)) ||
              now.remote?.revisionId !== r.remote?.revisionId || now.local !== r.local || now.device !== r.device ||
              now.title !== r.title || now.titleState?.version !== r.titleState?.version ||
              editor.sessionFor(ctx,projectId,r.docId) || ctx.titleSending.has(r.key);
          })) throw Object.assign(Error('Документы изменились. Проверь версии и повтори удаление.'),{userMessage:true});
          const plans = await registerDeletes(host.db(),ctx,group,ctx.projects.get(projectId)?.folderId, { queued });
          if (ctx !== current || ctx.controller.signal.aborted) {
            throw Object.assign(Error('Аккаунт изменился'),{userMessage:true});
          }
          ctx.activeDeletes = active;
          if (active) {
            ctx.activeDeleteSets ||= new Set();
            ctx.activeDeleteSets.add(active);
          }
          for (const plan of plans) {
            active.add(plan.ticket);
            if (queued) {
              setRemovalStatus(ctx, plan, !connected(ctx) ? 'waiting-auth' : ctx.syncInFlight || ctx.removing ? 'waiting-op' : 'queued');
            }
          }
          ctx.removals = [...(ctx.removals || []),...plans];
          plans.forEach((plan,i)=>tickets.set(group[i].key,plan));
          update();
        });
      } catch (error) {
        for (const row of group) tickets.set(row.key,{error});
      }
    }
    return tickets;
  }
  async function remove(options) {
    const ctx = current;
    try {
      return await executeRemoval(options);
    } catch (error) {
      if (error?.code === 'remote_removal_in_progress' && ctx === current && options.projectId) {
        ctx.removalHints?.set(options.projectId, {
          remainingDocIds: error.remainingDocIds || [],
          remainingDocs: error.remainingDocs || 0,
        });
      }
      const keepQueued = !!(options.queued && options.resume?.ticket && !options.resume?.markerId &&
        ['auth_expired','auth_required','offline','cloud_versions_changed','plan_stale_unstarted','metadata_changed','unexpected_remote_files'].includes(error?.code));
      if (ctx === current && error?.code !== 'foreign_account' && options.resume?.ticket && !keepQueued) {
        await releaseTicket(host.db(),options.resume);
        setRemovalStatus(ctx, options.resume, null);
        if (ctx === current) { await loadRemovals(ctx).catch(() => {}); update(); }
      }
      throw error;
    }
  }
  function clearProjectContextMaps(ctx,projectId,ids,mode) {
    if (!ctx) return;
    if (mode === 'project') {
      ctx.projects.delete(projectId);
      ctx.views.delete(projectId);
      ctx.metaErrors.delete(projectId);
      ctx.metaPending.delete(projectId);
      ctx.stoppingProjects?.delete(projectId);
      ctx.removalHints?.delete(projectId);
      for (const map of [ctx.titles,ctx.titleErrors,ctx.states,ctx.errors,ctx.busy,ctx.conflicts,ctx.uploadFailures]) {
        for (const k of [...map.keys()]) {
          try { if (JSON.parse(k)[0] === projectId) map.delete(k); } catch {}
        }
      }
      for (const [k,timer] of [...ctx.timers]) {
        try { if (JSON.parse(k)[0] === projectId) { clearTimeout(timer); ctx.timers.delete(k); } } catch {}
      }
      if (ctx.revMeta) for (const rk of [...ctx.revMeta.keys()]) {
        try { if (JSON.parse(rk)[0] === projectId) { ctx.revMeta.delete(rk); ctx.revMetaErrors?.delete(rk); } } catch {}
      }
      ctx.resMeta?.delete(projectId);
      ctx.folderMeta?.delete(projectId);
      ctx.resOptOut?.delete(projectId);
      for (const map of [ctx.resErrors,ctx.folderErrors]) {
        if (!map) continue;
        for (const rk of [...map.keys()]) {
          try { if (JSON.parse(rk)[0] === projectId) map.delete(rk); } catch {}
        }
      }
      return;
    }
    for (const id of ids) {
      const key = keyFor(projectId,id);
      clearTimeout(ctx.timers.get(key));
      if (mode !== 'device') {
        ctx.titles.delete(key);
        if (ctx.revMeta) for (const rk of [...ctx.revMeta.keys()]) {
          const [pid,did] = JSON.parse(rk);
          if (pid === projectId && did === id) { ctx.revMeta.delete(rk); ctx.revMetaErrors?.delete(rk); }
        }
      }
      for (const map of [ctx.titleErrors,ctx.states,ctx.errors,ctx.busy,ctx.timers,ctx.conflicts,ctx.uploadFailures]) map.delete(key);
    }
  }
  function localCandidate(ctx,id,docs) {
    if (ctx !== current || !host.projectList().some(p => p.id === id) || resources.active(id) ||
        isProjectHistoryBusy(id) || docs.some(r => r.projectId !== id || !r.local || r.cloud || r.remote ||
          r.linked || r.pending || r.busy || r.attention || r.outdated || origins.has(r.docId) ||
          editor.sessionFor(ctx,id,r.docId))) return false;
    if (!ctx) return true;
    if (ctx.projects.has(id) || ctx.views.has(id) || ctx.catalog.get(id)?.length || ctx.foreign.has(id) ||
        ctx.metaPending.has(id) || ctx.metaErrors.has(id) || ctx.projectEnsurePromises?.has(id) ||
        ctx.resMeta.get(id)?.size || ctx.folderMeta.get(id)?.size || ctx.resOptOut.get(id)?.size ||
        ctx.stoppingProjects.has(id) || ctx.removalHints.has(id) || ctx.removingProjectId === id ||
        ctx.removals?.some(plan => plan.projectId === id)) return false;
    for (const map of [ctx.states,ctx.busy,ctx.timers,ctx.errors,ctx.uploadFailures,ctx.conflicts,
      ctx.titles,ctx.titleSending,ctx.titleFlight,ctx.titleErrors,ctx.revMeta,ctx.revMetaSending,
      ctx.revMetaFlight,ctx.revMetaErrors,ctx.resSending,ctx.folderSending,ctx.resFlight,ctx.folderFlight,
      ctx.resErrors,ctx.folderErrors]) {
      for (const key of map.keys()) if (JSON.parse(key)[0] === id) return false;
    }
    return true;
  }

  async function isPurelyLocalProject(id,docs = rows().filter(row => row.projectId === id)) {
    const ctx = current;
    return !!(id && host.db() && localCandidate(ctx,id,docs) &&
      !await hasProjectRecords(host.db(),id) && localCandidate(ctx,id,docs));
  }

  async function removeLocalProject(ctx,options,confirmedProject = null) {
    const {projectId,rows} = options;
    const projectSnapshot = confirmedProject ?? options.localProject ?? host.projectList().find(p => p.id === projectId);
    const check = () => {
      if (!host.canWrite() || !localCandidate(ctx,projectId,rows))
        throw new CloudVersionsChangedError('Состояние проекта изменилось. Проверь проект и повтори удаление.');
    };
    // Reserve before yielding. Operations already writing a link are also
    // caught by the cloud store checks in the deletion transaction.
    check();
    localRemovals.add(projectId);
    try {
      await withExclusiveLock(options,async () => {
        const result = await changeStorage({...options,scope:{},db:host.db(),check,localOnly:true,
          localProject:projectSnapshot});
        host.removed(result);
        if (ctx) {
          ctx.catalog.delete(projectId);
          clearProjectContextMaps(ctx,projectId,result.plan.ids,'project');
        }
      });
    } finally { localRemovals.delete(projectId); }
  }

  async function executeRemoval(options) {
    const ctx = current;
    const {projectId,mode,queued} = options;
    const plan = options.resume || null;
    const ticket = plan?.ticket || '';
    if (plan && (!ctx || plan.accountId !== ctx.accountId || plan.clientId !== ctx.clientId))
      throw Object.assign(Error(scopeWarning),{userMessage:true,code:'foreign_account'});
    if (ticket && cancelledTickets.has(ticket)) {
      cancelledTickets.delete(ticket);
      return null;
    }
    const targets = new Set(plan?.ids || options.rows?.map(r => r.docId) || []);
    const scopeIds = mode === 'project' ? null : targets;
    if (ctx?.foreign.has(projectId)) throw Object.assign(Error(scopeWarning),{code:'foreign_account',userMessage:true});
    if ([...targets].some(id => editor.sessionFor(ctx,projectId,id)) || isProjectHistoryBusy(projectId,scopeIds)) {
      throw Object.assign(Error('Закрой выбранные документы и дождись завершения операции истории.'),{code:'unfinished_operation',userMessage:true});
    }

    const confirmedProject = mode === 'project' && !plan ? resolveConfirmedProject(ctx, projectId, options) : null;

    if (mode === 'project' && !plan && !options.metaId && !options.completeRemoteRemoval) {
      if (options.rows?.some(unpublished) && !ctx?.projects.has(projectId) && !ctx?.foreign.has(projectId)) {
        if (await canCancelUnpublished(host.db(),ctx,projectId,options.rows)) {
          if (!confirmedProject) throw Error('Проект недоступен.');
          return cancelFirstUpload(options.rows,confirmedProject,options.discardTabs);
        }
        if (options.confirmedLocal === true) {
          throw new CloudVersionsChangedError('Состав копий изменился. Обнови список и повтори удаление.');
        }
      }
      // A local confirmation must never become permission to trash a new Drive copy.
      const local = options.confirmedLocal ?? await isPurelyLocalProject(projectId,options.rows);
      if (localRemovals.has(projectId) || resources.active(projectId))
        throw Object.assign(Error('Дождись завершения операции над проектом.'),{userMessage:true});
      if (local) return removeLocalProject(ctx,options,confirmedProject);
    }

    const waitIncompatible = async () => {
      if (!ctx) return;
      if (ctx.syncInFlight || ctx.removing || titles.hasSending(ctx,projectId,scopeIds) ||
          revMeta.hasSending(ctx,projectId,scopeIds) || (mode === 'project' && resources.hasSending(ctx,projectId))) {
        if (plan) setRemovalStatus(ctx, plan, 'waiting-op');
        if (ctx.syncInFlight) await ctx.syncInFlight.catch(() => {});
        await ctx.queue;
        await ctx.metaQueue;
        await titles.waitIdle(ctx,projectId,scopeIds);
        await revMeta.waitIdle(ctx,projectId,scopeIds);
        if (mode === 'project') await resources.waitIdle(ctx,projectId);
      }
    };

    const runStep = async () => {
      if (ticket && cancelledTickets.has(ticket)) {
        cancelledTickets.delete(ticket);
        return null;
      }
      if (ctx && ctx !== current) throw Error('Аккаунт изменился');
      await waitIncompatible();
      if (ctx !== current) throw Error('Аккаунт изменился');
      if (ticket && cancelledTickets.has(ticket)) {
        cancelledTickets.delete(ticket);
        return null;
      }
      if (ctx && !connected(ctx)) {
        if (queued && plan && !plan.markerId) {
          await persistPlanQueueState(plan, { queued: true, queueState: 'waiting-auth', queueMessage: '' });
          setRemovalStatus(ctx, plan, 'waiting-auth');
        }
        throw Object.assign(Error('Ожидает подключения Google Drive.'), { code: 'auth_required', userMessage: true });
      }
      if (!queued && (ctx?.loading || ctx?.removing ||
          titles.hasSending(ctx,projectId,scopeIds) ||
          revMeta.hasSending(ctx,projectId,scopeIds) ||
          (mode === 'project' && resources.hasSending(ctx,projectId)) ||
          [...targets].some(id => {
            const key = keyFor(projectId,id);
            return ctx?.busy.has(key) || ctx?.titleSending.has(key);
          }))) {
        throw Object.assign(Error('Закрой выбранные документы и дождись завершения синхронизации.'),{code:'unfinished_operation',userMessage:true});
      }
      let project = ctx?.projects.get(projectId);
      if (ctx) {
        if (ctx.titleTimer) { clearTimeout(ctx.titleTimer); ctx.titleTimer = null; }
        if (ctx.revMetaTimer) { clearTimeout(ctx.revMetaTimer); ctx.revMetaTimer = null; }
        if (mode === 'project' && ctx.resQueueTimer) { clearTimeout(ctx.resQueueTimer); ctx.resQueueTimer = null; }
        if (mode === 'project') ctx.removingProjectId = projectId;
        ctx.removingKeys = new Set([...targets].map(id=>keyFor(projectId,id)));
        ctx.removing = true;
        stopPoll(ctx);
      }
      if (plan) setRemovalStatus(ctx, plan, 'checking');
      if (ctx && (mode === 'device' || mode === 'detach')) {
        for (const key of ctx.removingKeys) ctx.busy.set(key,'Проверяем копии…');
        update();
      }
      try {
        await withExclusiveLock({mode,projectId,rows:options.rows || [],resume:options.resume,discardTabs:options.discardTabs},async () => {
          if (ctx) {
            await ctx.queue;
            await ctx.metaQueue;
            await titles.waitIdle(ctx,projectId,scopeIds);
            await revMeta.waitIdle(ctx,projectId,scopeIds);
            if (mode === 'project') await resources.waitIdle(ctx,projectId);
          }
          if (ctx !== current || !host.canWrite()) throw Error('Аккаунт изменился');
          if (ctx && !project) project = (await ctx.library.cachedProjects()).find(p => p.projectId === projectId);
          if (plan) setRemovalStatus(ctx, plan, 'running');
          const args = {...options,folderId:project?.folderId,
            localProject:confirmedProject ?? host.projectList().find(p => p.id === projectId),
            materialize:(data,detach,check) => host.materialize(data,project,detach,check)};
          const result = ctx ? await ctx.library.changeStorage(args) :
            await changeStorage({...args,scope:{},check:() => { if (current) throw Error(); },db:host.db()});
          host.removed(result);
          if (plan) setRemovalStatus(ctx, plan, null);
          if (!ctx) return;
          ctx.catalog.delete(projectId);
          clearProjectContextMaps(ctx,projectId,result.plan.ids,mode);
        });
      } catch (error) {
        if (queued && plan && !plan.markerId) {
          if (['auth_expired','auth_required','offline'].includes(error?.code)) {
            await persistPlanQueueState(plan, { queued: true, queueState: 'waiting-auth', queueMessage: '' });
            setRemovalStatus(ctx, plan, 'waiting-auth');
          } else if (['cloud_versions_changed','plan_stale_unstarted','metadata_changed','unexpected_remote_files'].includes(error?.code)) {
            await persistPlanQueueState(plan, { queued: true, queueState: 'needs-confirm', queueMessage: advice(error) });
            setRemovalStatus(ctx, plan, 'needs-confirm', advice(error));
          } else {
            setRemovalStatus(ctx, plan, 'error', advice(error));
          }
        }
        throw error;
      } finally {
        if (ctx) {
          if (ctx.removingKeys) for (const key of ctx.removingKeys) ctx.busy.delete(key);
          ctx.removingProjectId = null;
          ctx.removing = false;
          ctx.removingKeys = null;
        }
        if (ctx === current) {
          await loadRemovals(ctx).catch(() => {});
          await refresh(false,true).catch(() => {});
          update();
          schedulePoll(ctx);
        }
      }
    };

    if (ctx) {
      const next = (ctx.removalQueue || Promise.resolve()).then(runStep);
      ctx.removalQueue = next.catch(() => {});
      return next;
    }
    return runStep();
  }
  async function cancelQueuedRemoval(plan) {
    const ctx = current;
    if (!ctx || !plan || plan.markerId) throw Object.assign(Error('Удаление уже началось в Google Drive — отменить его нельзя.'), { userMessage: true });
    if (plan.accountId !== ctx.accountId || plan.clientId !== ctx.clientId ||
        ['checking','running'].includes(removalStatuses.get(planStatusKey(plan))?.state))
      throw Object.assign(Error('Проверь аккаунт и состояние удаления.'),{userMessage:true});
    if (plan.ticket) cancelledTickets.add(plan.ticket);
    await releaseTicket(host.db(), plan);
    setRemovalStatus(ctx, plan, null);
    ctx.removals = (ctx.removals || []).filter(p => p.ticket !== plan.ticket);
    await loadRemovals(ctx).catch(() => {});
    update();
  }
  async function discardUnstartedRemoval(plan) {
    const ctx = current;
    if (!ctx || ctx.removing) throw Object.assign(Error('Дождись завершения текущей операции.'),{userMessage:true});
    ctx.removing = true;
    stopPoll(ctx);
    try {
      await withExclusiveLock({mode:plan.mode,projectId:plan.projectId,rows:[],resume:plan},async () => {
        if (ctx.syncInFlight) await ctx.syncInFlight.catch(() => {});
        await ctx.queue;
        await ctx.metaQueue;
        await titles.waitIdle(ctx,plan.projectId,plan.mode === 'project' ? null : new Set(plan.ids || []));
        await revMeta.waitIdle(ctx,plan.projectId,plan.mode === 'project' ? null : new Set(plan.ids || []));
        if (plan.mode === 'project') await resources.waitIdle(ctx,plan.projectId);
        if (ctx !== current || !host.canWrite()) throw Error('Аккаунт изменился');
        await ctx.library.discardUnstartedRemoval(plan);
        setRemovalStatus(ctx, plan, null);
      });
    } finally {
      ctx.removing = false;
      if (ctx === current) {
        await loadRemovals(ctx).catch(() => {});
        await refresh(false,true).catch(() => {});
        update();
        schedulePoll(ctx);
      }
    }
  }
  async function inspectIncompleteRemoval(plan) {
    const ctx = current;
    if (!ctx) throw Error('Аккаунт Google Drive не выбран.');
    return ctx.library.inspectIncompleteRemoval(plan);
  }
  async function reconfirmRemoval(plan,expectedExtraIds = []) {
    const ctx = current;
    if (!ctx || ctx.removing) throw Object.assign(Error('Дождись завершения текущей операции.'),{userMessage:true});
    ctx.removing = true;
    stopPoll(ctx);
    try {
      await withExclusiveLock({mode:plan.mode,projectId:plan.projectId,rows:[],resume:plan},async () => {
        if (ctx.syncInFlight) await ctx.syncInFlight.catch(() => {});
        await ctx.queue;
        await ctx.metaQueue;
        await titles.waitIdle(ctx,plan.projectId,plan.mode === 'project' ? null : new Set(plan.ids || []));
        await revMeta.waitIdle(ctx,plan.projectId,plan.mode === 'project' ? null : new Set(plan.ids || []));
        if (plan.mode === 'project') await resources.waitIdle(ctx,plan.projectId);
        if (ctx !== current || !host.canWrite()) throw Error('Аккаунт изменился');
        const result = await ctx.library.reconfirmRemoval(plan,expectedExtraIds);
        host.removed(result);
        setRemovalStatus(ctx, plan, null);
        if (ctx === current) {
          ctx.catalog.delete(plan.projectId);
          clearProjectContextMaps(ctx,plan.projectId,result.plan.ids,plan.mode);
        }
      });
    } finally {
      ctx.removing = false;
      if (ctx === current) {
        await loadRemovals(ctx).catch(() => {});
        await refresh(false,true).catch(() => {});
        update();
        schedulePoll(ctx);
      }
    }
  }
  function activeOperationError() {
    const ctx = current;
    if (!ctx) return null;
    if (ctx.loading || ctx.syncInFlight) return 'Дождись завершения синхронизации Google Drive.';
    if (ctx.removing) return 'Дождись завершения удаления в Google Drive.';
    if (ctx.busy?.size) return 'Дождись завершения отправки или загрузки документов Google Drive.';
    if (ctx.titleSending?.size || ctx.revMetaSending?.size || ctx.resSending?.size || ctx.folderSending?.size || ctx.fontSending?.size) {
      return 'Дождись завершения фоновой синхронизации метаданных или ресурсов Google Drive.';
    }
    if (ctx.titleFlight?.size || ctx.revMetaFlight?.size || ctx.resFlight?.size || ctx.folderFlight?.size || ctx.fontFlight?.size) {
      return 'Есть незавершённая операция отправки метаданных или ресурсов Google Drive.';
    }
    if (activeHistory.size > 0) return 'Дождись завершения операции с историей версий.';
    return null;
  }
  function hasActiveOperation(accountId) {
    return Boolean(current && (!accountId || current.accountId === accountId) && activeOperationError());
  }
  function freezeForReplace() {
    const ctx = current;
    if (!ctx) return () => {};
    const prevPaused = ctx.syncPaused;
    ctx.syncPaused = true;
    stopPoll(ctx);
    clearTimeout(ctx.titleTimer); ctx.titleTimer = null;
    clearTimeout(ctx.revMetaTimer); ctx.revMetaTimer = null;
    clearTimeout(ctx.resQueueTimer); ctx.resQueueTimer = null;
    clearTimeout(ctx.fontQueueTimer); ctx.fontQueueTimer = null;
    for (const timer of ctx.timers.values()) clearTimeout(timer);
    ctx.timers.clear();
    return () => {
      if (ctx === current && !ctx.controller.signal.aborted) {
        ctx.syncPaused = prevPaused;
        if (connected(ctx) && !prevPaused) schedulePoll(ctx);
      }
    };
  }
  function stopForReplace() {
    const ctx = current;
    if (!ctx) return;
    ctx.syncPaused = true;
    ctx.controller.abort();
    stopPoll(ctx);
    clearTimeout(ctx.titleTimer);
    clearTimeout(ctx.revMetaTimer);
    clearTimeout(ctx.resQueueTimer);
    clearTimeout(ctx.fontQueueTimer);
    for (const timer of ctx.timers.values()) clearTimeout(timer);
    ctx.timers.clear();
    current = null;
  }
  return {removeLocalDocument,stageDeletes,remove,cancelQueuedRemoval,discardUnstartedRemoval,inspectIncompleteRemoval,reconfirmRemoval,isPurelyLocalDoc,isPurelyLocalProject,activeOperationError,hasActiveOperation,freezeForReplace,stopForReplace,removalState:plan => removalStatuses.get(planStatusKey(plan)) || null,rows,lookup,projects,rename:titles.rename,decorate:titles.decorate,titleFor:titles.titleFor,
    async editorTitle(doc,session,previous) {
      const ctx = current;
      if (!ctx || !previous || doc.type === 'card' && !doc.hasCustomName) return;
      if (session && (session.clientId !== ctx.clientId || session.accountId !== ctx.accountId)) return;
      const key = session?.docKey || keyOf(doc);
      const old = ctx.titles.get(key);
      if (!old || old.title === doc.title || JSON.parse(previous).title === doc.title) return;
      const row = rows().find(r=>r.key === key);
      if (row?.titleState && (session || row.linked)) await titles.rename(row,doc.title,{fromEditor:true});
    },
    retryTitle(row) {
      if (!current) return;
      if (!row.titleState?.pending) return refresh(true,true);
      current.titleErrors.delete(row.key);
      titles.schedule(current);
    },
    newCardLink,editMetadata,materializeProject,select,changed,refresh,created,write,attach,retry,readProject,
    updateOutdated,inspectConflict,resolveConflict:runResolveConflict,
    inspectHistory,restoreRevision,copyRevision,
    updateRevisionMeta:revMeta.updateMeta,
    retryRevisionMeta:revMeta.retry,
    refreshRevisionMeta:(projectId,docId) => current ? revMeta.pull(current,[projectId],docId) : Promise.resolve(),
    resources,
    fonts,
    setAutoResources,
    setAutoFonts,
    setHistoryBusy,isHistoryBusy,
    preferences:() => devicePreferences(host.db()),
    deviceOnlyIds:id => deviceOnlyIds(host.db(),id),
    async checkDeletion(id,docs,localProjectOverride = null) {
      const ctx = current;
      const liveProj = localProjectOverride || host.projectList().find(p => p.id === id);
      const frozenProject = liveProj ? structuredClone(liveProj) : null;
      const expectedDigest = projectSignature(frozenProject);
      confirmedProjectById.delete(id);
      if (docs?.some(unpublished) && !ctx?.projects.has(id) && !ctx?.foreign.has(id) &&
          await canCancelUnpublished(host.db(),ctx,id,docs,expectedDigest)) {
        if (ctx === current) rememberConfirmedProject(ctx,id,docs,frozenProject);
        return true;
      }
      await checkProjectRemoval(host.db(),ctx || {},id,frozenProject,docs);
      const local = await isPurelyLocalProject(id,docs);
      if (ctx === current) rememberConfirmedProject(ctx,id,docs,frozenProject);
      return local;
    },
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
