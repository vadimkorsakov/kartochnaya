import { signature } from './linked-local.mjs';
import { isRevisionAncestor } from './catalog.mjs';

export const keyFor = (projectId,docId) => JSON.stringify([projectId,docId]);
export const labels = {
  error:'Требует внимания', busy:'Синхронизация…', pending:'Ожидает синхронизации',
  pinned:'Сохранён для работы офлайн', both:'На устройстве и в облаке',
  outdated:'В облаке новая версия. Обнови перед открытием.',
  cloud:'Только в облаке', local:'Только на устройстве',
};

// Scope the join before grouping. A C3 independent copy can share its original's
// docId but lives under a different project. Never pick a winner by timestamp.
export function unifiedRows(locals, context, catalog = context?.catalog) {
  const groups = new Map();
  for (const local of locals) {
    const key = keyFor(local.projectId,local.id);
    groups.set(key,{key,local,versions:[]});
  }
  if (context) for (const versions of catalog.values()) for (const r of versions) {
    if (r.clientId !== context.clientId || r.accountId !== context.accountId) continue;
    const key = keyFor(r.projectId,r.docId);
    const hasLocal = groups.has(key);
    // A retired catalog entry alone is not a document. Keep recoverable
    // device data visible as a conflict, never as a live cloud link.
    if (r.deleted && !r.cached && !r.work && !context.states.has(key) && !hasLocal) continue;
    const group = groups.get(key) || {key,versions:[]};
    group.versions.push(r);
    groups.set(key,group);
  }
  return [...groups.values()].map(({key,local,versions}) => {
    const work = context?.states.get(key) || versions.find(r => r.work)?.work;
    const activeVersions = versions.filter(r => !r.deleted && !r.missingRemote);
    const heads = activeVersions.filter(r => r.head);
    const remote = heads.length === 1 ? heads[0] : (heads[0] || versions.find(r => r.head) || versions[0]);
    const remoteDeleted = versions.length > 0 && activeVersions.length === 0;
    const graphProblem = heads.length > 1 || activeVersions.some(r => r.conflict || r.duplicate || r.cycle || r.missingParent);
    const linked = !!work?.linked;
    const changed = linked && (!local || signature(local) !== work.digest);
    const contentPending = !!(work?.dirty || work?.pending);
    const differentHead = !!(work?.base?.revisionId && remote?.head && !remoteDeleted &&
      work.base.revisionId !== remote.revisionId && work.pending?.revisionId !== remote.revisionId);
    const hasParentLinks = activeVersions.some(r => r.parentRevisionId || r.mergedRev || r.mergedRevisionIds?.length);
    const baseIsAncestor = hasParentLinks
      ? isRevisionAncestor(activeVersions,work?.base?.revisionId,remote?.revisionId)
      : activeVersions.some(r => r.revisionId === work?.base?.revisionId);
    const canFastForward = !graphProblem && !remoteDeleted && heads.length === 1 && differentHead &&
      !contentPending && !changed && !work?.conflict && baseIsAncestor;
    const outdated = canFastForward;
    const mismatch = (local && remote && !remoteDeleted && !linked) || (differentHead && !canFastForward);
    const remoteDeletedConflict = remoteDeleted && !!(local || work?.dirty || work?.pending ||
      work?.pinned || work?.linked || versions.some(r => r.cached));
    if (remoteDeleted && !remoteDeletedConflict) return null;
    const device = !!(local || versions.some(r => r.cached) || (!linked && (contentPending || work?.base)));
    const cloud = !!remote && !remoteDeleted;
    const pinned = !!work?.pinned;
    const busy = context?.busy.get(key);
    const conflict = !!(graphProblem || mismatch || remoteDeletedConflict || work?.conflict);
    const conflictKind = !conflict ? null : remoteDeletedConflict ? 'deleted' :
      activeVersions.some(r => r.duplicate || r.cycle || r.missingParent) ? 'integrity' :
      (local && remote && !remoteDeleted && !linked) ? 'unlinked' : 'branches';
    const meta = context?.titles?.get(key);
    const titleState = cloud && meta?.epoch === (remote.epoch || '') ? meta : undefined;
    const pending = contentPending || !!titleState?.pending;
    const titleError = titleState?.conflict ? 'Названия изменены одновременно. Выбери общее название.' : context?.titleErrors?.get(key);
    const failure = titleError || context?.errors.get(key);
    const attention = !!(failure || conflict || changed || work?.error);
    const status = busy ? 'busy' : attention ? 'error' : pending ? 'pending' : outdated ? 'outdated' : pinned ? 'pinned' :
      cloud ? device ? 'both' : 'cloud' : 'local';
    const item = local || {...remote,...work?.summary};
    return {key,local,remote,heads,versions,remoteDeleted,conflictKind,work,linked,changed,conflict,outdated,failure,
      device,cloud,pinned,busy,pending,contentPending,attention,status,titleState,titleError,
      projectId:item.projectId,docId:local?.id ?? remote.docId,docType:local?.type ?? remote.docType,
      title:titleState?.title || (!local && !work?.summary && remote?.fullTitle) || (item.title || 'Без названия')+(!local && !work?.summary && remote.titleTruncated ? '…' : ''),
      slideCount:local ? local.slides?.length || 1 : item.slideCount,
      width:item.width,height:item.height,createdAt:item.createdAt,updatedAt:item.updatedAt};
  }).filter(Boolean);
}

// Views are transient and belong to this account context. Only an actual
// local write creates a projects record. Device badges come from rows alone.
export function unifiedProjects(locals,ctx) {
  if (!ctx) return locals;
  const byId = new Map(locals.map(p => [p.id,p]));
  for (const p of ctx.projects.values()) {
    if (p.clientId !== ctx.clientId || p.accountId !== ctx.accountId ||
        p.ambiguous || p.missingRemote || p.retired || byId.has(p.projectId)) continue;
    const id = p.projectId;
    let view = ctx.views.get(id);
    if (!view) {
      const now = Date.now();
      view = {id,createdAt:now,updatedAt:now,resources:[],resourceFolders:[],exportCounters:{}};
      ctx.views.set(id,view);
    }
    view.name = p.name;
    view.cover = p.cover || '';
    byId.set(id,view);
  }
  return [...byId.values()];
}

const collate = new Intl.Collator('ru',{numeric:true});
export function browse(rows,{query = '', sort = 'updated-desc', type = 'all', project, storage = 'all'} = {}) {
  const term = query.toLocaleLowerCase('ru').trim();
  const [field,direction] = sort.split('-');
  const date = field === 'created' ? 'createdAt' : 'updatedAt';
  return rows.filter(r => (!project || r.projectId === project) &&
    (type === 'all' || type === r.docType || type === 'series' && r.slideCount > 1) &&
    (storage === 'all' || (storage === 'local' ? r.device && !r.cloud && !r.linked : r[storage])) &&
    r.title.toLocaleLowerCase('ru').includes(term)).sort((a,b) => {
    const diff = field === 'title' ? collate.compare(a.title,b.title) : (a[date] || 0)-(b[date] || 0);
    return direction === 'asc' ? diff : -diff;
  });
}

// Only a known linked snapshot without an uncertain upload can be discarded.
// The removal journal already binds the exact local digest and remote head.
export function discardableUpload(row) {
  return !!(row.local && row.cloud && row.linked && row.work?.dirty &&
    !row.work.pending && !row.changed && !row.conflict && !row.busy && !row.outdated &&
    !row.titleState?.pending && !row.titleError && row.remote?.revisionId &&
    row.work.base?.revisionId === row.remote.revisionId && signature(row.local) === row.work.digest);
}

export function unpublished(row) {
  return !!(row?.local && row.linked && !row.remote && !row.cloud && !row.busy &&
    !row.conflict && !row.changed && row.work?.dirty && !row.work.pending &&
    row.work.base?.revisionId === null && row.work.digest === signature(row.local));
}
