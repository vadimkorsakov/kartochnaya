import { discardableUpload, unpublished } from './unified-model.mjs';
import { listTitles, checkedTitleFile, titleHeads, applyTitle } from './document-titles.mjs';
import { listRevisionMeta, checkedRevisionMetaFile } from './revision-metadata.mjs';
import { listProjectMetadata, checkedMetaFile, metadataHead } from './project-metadata.mjs';
import { listResMeta, checkedResMetaFile, listFolderMeta, checkedFolderMetaFile } from './resource-metadata.mjs';
import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { signature } from './linked-local.mjs';
import { scanCatalog, resolveHeads, listProjectThumbs, listFolders, discoverProjects, epochFor } from './catalog.mjs';
import { CLOUD_APP, loadRevision, assertRevision } from './documents.mjs';
import { generateIds, createFile, metadata, trashBinary, patchMetadata, FOLDER_MIME } from './transport.mjs';
import { PACKAGE_MIME } from '../package.mjs';

const store = 'cloud_docs';
const range = prefix => IDBKeyRange.bound(prefix,[...prefix,[]],false,true);
const stop = (message = 'Состав проекта или версии изменились. Обнови список и проверь документы. Удаление остановлено.', extra = {}) => {
  throw Object.assign(Error(message),{userMessage:true,code:'cloud_versions_changed',...extra});
};
export class CloudVersionsChangedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AbortError';
    this.code = 'cloud_versions_changed';
    this.userMessage = true;
  }
}
export const projectSignature = p => p && signature({...p,resourceFolders:p.resourceFolders || []});
const unsafe = state => state?.dirty || state?.pending || state?.conflict || state?.error;
const belongs = (plan,id) => plan.mode === 'project' || plan.ids.includes(id);
const markerMime = 'application/octet-stream';
const scoped = plan => [plan.clientId,plan.accountId,plan.projectId];
const slot = plan => plan.ticket ? plan.ids[0] : '';
const journalKey = plan => [...scoped(plan),['removal'],slot(plan)];
const journal = plan => ({clientId:plan.clientId,accountId:plan.accountId,projectId:plan.projectId,
  docId:['removal'],revisionId:slot(plan),value:plan});

export async function removals(db,clientId,accountId) {
  const keys = await runStoreRequest(db,store,'readonly',s => s.getAllKeys(range([clientId,accountId])));
  return Promise.all(keys.filter(k => Array.isArray(k[3]) && k[3][0] === 'removal')
    .map(async k => (await runStoreRequest(db,store,'readonly',s => s.get(k)))?.value)).then(plans => plans.filter(Boolean));
}

// Check durable originals as well as C4 drafts, pending C3 creates and links
// outside the selected account. Never assume that the visible filter is complete.
async function inspectDevice(db,plan,sharedKeys,{resuming = false,discardIds = new Set()} = {}) {
  const [client,account,pid] = scoped(plan);
  const local = new Map(plan.locals), linked = new Set();
  const heads = new Map(plan.heads.map(r => [r.docId,r]));
  const read = (name,fn) => runStoreRequest(db,name,'readonly',fn);
  if (plan.mode === 'project' && plan.projectDigest) {
    const projects = await read('cloud_projects',s => s.getAllKeys());
    if (projects.some(([c,a,p]) => p === pid && (c !== client || a !== account)))
      stop('Для удаления проекта выбери исходный аккаунт Drive.',{code:'foreign_account'});
  }
  const keys = sharedKeys || await read(store,s => s.getAllKeys());
  for (const [c,a,p,tag,id] of keys) {
    if (p !== pid) continue;
    const type = Array.isArray(tag) && tag[0];
    if (type === 'removal' && (!id || belongs(plan,id)) &&
        (c !== client || a !== account || id !== slot(plan) || !(plan.markerId || plan.ticket)))
      stop('В этом проекте уже есть незавершённое удаление. Продолжи его в исходном аккаунте.',{code:'unfinished_operation'});
    if (type === 'project' && plan.mode === 'project') {
      if (c !== client || a !== account) stop('Для удаления проекта выбери исходный аккаунт Drive.',{code:'foreign_account'});
      if ((await read(store,s => s.get([c,a,p,tag,id])))?.pending) stop('Сначала сохрани название и обложку в Drive.',{code:'unsaved_local_changes'});
    }
    if (type === 'folders' && plan.mode === 'project') stop('Сначала заверши создание папок Drive.',{code:'unfinished_operation'});
    if (!belongs(plan,type ? (tag[1] || id) : tag)) continue;
    if (type === 'removal' || type === 'local' || type === 'history-cache' || type === 'resolution') continue;
    if (type === 'restore') {
      const rec = (await read(store,s => s.get([c,a,p,tag,id])))?.value;
      const restoreDocId = tag[1];
      const restoredRev = rec?.restoredRevisionId || rec?.packed?.manifest?.revisionId;
      const stateRec = c === client && a === account ? (await read(store,s => s.get([c,a,p,['state'],restoreDocId])))?.value : null;
      const alreadyDone = c === client && a === account && !!restoredRev &&
        heads.get(restoreDocId)?.revisionId === restoredRev &&
        stateRec?.base?.revisionId === restoredRev && !stateRec.dirty && !stateRec.pending &&
        (!local.has(restoreDocId) || stateRec.digest === local.get(restoreDocId));
      if (!alreadyDone) stop('Сначала заверши восстановление или копирование версии.',{code:'unfinished_operation'});
      continue;
    }
    if (type === 'history-copy') {
      const rec = (await read(store,s => s.get([c,a,p,tag,id])))?.value;
      const copyDocId = rec?.entry?.docId || rec?.created?.doc?.id || tag[1];
      const catMatches = c === client && a === account && (rec?.entry?.sourceFileId || rec?.allocation?.fileId)
        ? await read('cloud_catalog',s => s.getAll(range([c,a,p,copyDocId])))
        : [];
      const landed = c === client && a === account && (
        !rec || (!rec.allocation && !rec.entry) ||
        (rec.entry?.sourceFileId && catMatches.some(r => r.sourceFileId === rec.entry.sourceFileId && !r.deleted && !r.missingRemote)) ||
        (rec.allocation?.fileId && catMatches.some(r => r.sourceFileId === rec.allocation.fileId && !r.deleted && !r.missingRemote))
      );
      if (!landed) stop('Сначала заверши восстановление или копирование версии.',{code:'unfinished_operation'});
      continue;
    }
    if (type === 'rev-meta') {
      const info = (await read(store,s => s.get([c,a,p,tag,id])))?.value;
      if (info?.pending || info?.flight) stop('Сначала заверши сохранение описания версии.',{code:'metadata_changed'});
    }
    if (type === 'res-state' || type === 'folder-state') {
      const info = (await read(store,s => s.get([c,a,p,tag,id])))?.value;
      if (c !== client || a !== account) {
        if (info?.pending || info?.flight || info?.conflict)
          stop('Ресурсы проекта связаны с другим аккаунтом. Проверь его перед удалением.',{code:'foreign_account'});
      } else if (info?.pending || info?.flight) {
        stop('Сначала заверши синхронизацию ресурсов и папок проекта.',{code:'unsaved_local_changes'});
      }
      continue;
    }
    if (type === 'res-meta' || type === 'folder-meta' || type === 'res-local-optout') continue;
    if (type === 'title') {
      const info = (await read(store,s => s.get([c,a,p,tag,id])))?.value;
      if (info?.pending || info?.conflict) stop('Сначала подтверди название документа.',{code:'metadata_changed'});
    }
    if (type === 'outbox' || type === 'draft') stop('Сначала отправь незавершённые правки.',{code:'unsaved_local_changes'});
    if (type === 'state') {
      if (c !== client || a !== account) stop('Документ связан с другим аккаунтом. Проверь его перед удалением.',{code:'foreign_account'});
      const state = (await read(store,s => s.get([c,a,p,tag,id])))?.value;
      const base = heads.get(id);
      if (state?.linked) linked.add(id);
      if (!base) {
        if (plan.mode === 'project' && state && !state.linked && !state.dirty && !state.pending && !state.pinned) {
          const catRows = await read('cloud_catalog',s => s.getAll(range([c,a,p,id])));
          if (!catRows.length || catRows.every(r => r.deleted)) continue;
        }
        stop('Сначала синхронизируй изменения и проверь версии.',{code:'cloud_versions_changed'});
      }
      const baseMismatch = !state || state.base?.revisionId !== base.revisionId ||
        state.base.sourceSha256 !== base.sourceSha256 || state.base.sourceFileId !== base.sourceFileId;
      const localDirty = !!(state?.dirty || state?.pending || (state?.linked && state.digest !== local.get(id)));
      const discard = (plan.mode === 'delete' || plan.mode === 'project') &&
        (discardIds.has(id) || resuming && (plan.ticket || plan.markerId)) &&
        state?.linked && state.dirty && !state.pending && !state.conflict &&
        local.has(id) && state.digest === local.get(id);
      if (localDirty && !discard) stop('На устройстве есть неотправленные правки. Сначала сохрани или синхронизируй изменения.',{code:'unsaved_local_changes'});
      if (baseMismatch || (!(resuming && plan.markerId) && (state.conflict || state.error && !discard)))
        stop('Сначала синхронизируй изменения и проверь версии.',{code:'cloud_versions_changed'});
    }
    if (!type && id && c === client && a === account && !heads.has(tag)) {
      if (plan.mode === 'project') {
        const catRow = await read('cloud_catalog',s => s.get([c,a,p,tag,id]));
        const stateRec = (await read(store,s => s.get([c,a,p,['state'],tag])))?.value;
        const localDoc = await read('docs',s => s.get(tag));
        if (catRow?.deleted && !localDoc && !stateRec?.linked && !stateRec?.dirty && !stateRec?.pending && !stateRec?.pinned)
          continue;
      }
      stop('Есть локальная копия без подтверждённой облачной версии. Сначала обнови список.',{code:'cloud_versions_changed'});
    }
    if (!type && !id && !(await read(store,s => s.get([c,a,p,tag,id])))?.confirmed)
      stop('Сначала заверши перенос документа.',{code:'unfinished_operation'});
  }
  for (const [id,digest] of local) {
    if (heads.has(id) && !linked.has(id) && !plan.imported) stop();
    const doc = await read('docs',s => s.get(id));
    if (!doc || doc.projectId !== pid || signature(doc) !== digest)
      stop('Документы на устройстве изменились. Обнови список и повтори.',{code:'unsaved_local_changes'});
  }
  if (plan.mode === 'project') {
    const project = await read('projects',s => s.get(pid));
    if (projectSignature(project) !== plan.projectDigest)
      stop('Данные проекта на устройстве изменились. Обнови список и повтори.',{code:'metadata_changed'});
    let unexpected = false;
    await runStoreTransaction(db,['docs'],'readonly',access => {
      const cursor = access('docs').openCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return;
        if (!local.has(c.key) && c.value.projectId === pid) unexpected = true;
        else c.continue();
      };
    });
    if (unexpected) stop('В проекте появились новые локальные документы. Обнови список и повтори.',{code:'unsaved_local_changes'});
  }
}

function checkedThumbFile(project, thumb, projectId, docId, revisionId) {
  const p = thumb.appProperties;
  if (thumb.trashed || !thumb.ownedByMe || !project.dirs['thumbs-dir'] || thumb.parents?.[0] !== project.dirs['thumbs-dir'] ||
      !['image/png','image/jpeg','image/webp'].includes(thumb.mimeType) || p?.app !== CLOUD_APP ||
      p.kind !== 'doc-thumb' || p.projId !== projectId || (docId && p.docId !== docId) ||
      (revisionId && p.revId !== revisionId) || !p.thumbSha || p.thumbSha !== thumb.sha256Checksum) stop();
  return {projectId,docId:p.docId,revisionId:p.revId,id:thumb.id,kind:'doc-thumb',
    parent:project.dirs['thumbs-dir'],sha:p.thumbSha,mime:thumb.mimeType};
}

async function inventory(op,plan) {
  const {projectId} = plan;
  const folders = await listFolders(op);
  const project = discoverProjects(folders).find(p => p.projectId === projectId);
  if (!project || project.ambiguous || project.folderId !== plan.folderId ||
      !folders.find(f => f.id === project.folderId)?.ownedByMe)
    stop('Не удалось подтвердить владельца и папку проекта.',{code:'ownership_mismatch'});
  const {rows,invalid,retired,stops,projectStops} = await scanCatalog(op,projectId);
  if (invalid) stop();

  if (retired) {
    if (plan.mode !== 'project') stop('Проект уже удаляется или удалён в Google Drive.',{code:'cloud_versions_changed'});
    const stopIds = [...projectStops].sort();
    for (const sid of stopIds) {
      const marker = await metadata(op,sid);
      if (!marker.ownedByMe || marker.trashed || marker.parents?.[0] !== project.folderId ||
          marker.mimeType !== markerMime || marker.appProperties?.app !== CLOUD_APP ||
          marker.appProperties?.kind !== 'project-stop' || marker.appProperties?.projId !== projectId)
        stop('Не удалось подтвердить маркер удаления проекта.',{code:'ownership_mismatch'});
    }
    const existingStopId = stopIds[0];
    const files = [];
    const infos = (await listProjectMetadata(op,projectId)).get(projectId);
    if (infos?.size) {
      if (plan.metaId && (metadataHead(project,infos)?.id || '') !== plan.metaId)
        stop('Метаданные проекта изменились. Обнови каталог.',{code:'metadata_changed'});
      for (const file of infos.values()) files.push(checkedMetaFile(project,file));
    }
    const names = await listTitles(op,projectId);
    for (const group of names.values()) for (const file of group.values()) files.push(checkedTitleFile(project,file));
    const revMetas = await listRevisionMeta(op,projectId);
    for (const group of revMetas.values()) for (const file of group.values()) files.push(checkedRevisionMetaFile(project,file));
    const resMetas = await listResMeta(op,projectId);
    for (const group of resMetas.values()) for (const file of group.values()) files.push(checkedResMetaFile(project,file));
    const folderMetas = await listFolderMeta(op,projectId);
    for (const group of folderMetas.values()) for (const file of group.values()) files.push(checkedFolderMetaFile(project,file));
    const thumbs = await listProjectThumbs(op,projectId);

    if (!rows.length) {
      if (plan.heads.length) stop();
      for (const thumb of thumbs.values()) files.push(checkedThumbFile(project,thumb,projectId));
      return {files,previous:[],existingStopId};
    }

    const remainingDocIds = [...new Set(rows.map(r => r.docId))].sort();
    if (!plan.completeRemoteRemoval) {
      stop(`Удаление этого проекта уже начато на другом устройстве, но не завершено (в Drive осталось документов: ${remainingDocIds.length}). Обнови список и подтверди завершение удаления.`,{
        code:'remote_removal_in_progress',
        remainingDocIds,
        remainingDocs:remainingDocIds.length,
      });
    }
    const expectedIds = [...(plan.expectedRemainingDocIds || [])].sort();
    if (JSON.stringify(remainingDocIds) !== JSON.stringify(expectedIds))
      stop('Состав оставшихся документов проекта изменился. Обнови список и подтверди удаление заново.');

    for (const r of rows) {
      const {docId,revisionId} = r;
      if (r.duplicate) stop();
      const source = {projectId,docId,revisionId,kind:'doc-rev',id:r.sourceFileId,sha:r.sourceSha256,
        parent:project.dirs[r.docType === 'card' ? 'cards-dir' : 'templates-dir'],mime:PACKAGE_MIME};
      const file = await metadata(op,source.id);
      if (file.trashed || !file.ownedByMe || !source.parent || file.parents?.[0] !== source.parent ||
          file.sha256Checksum !== source.sha || file.appProperties?.revId !== revisionId) stop();
      files.push(source);
      for (const id of [r.thumbFileId,...r.extraThumbs].filter(Boolean)) {
        if (!thumbs.has(id)) stop();
        const thumb = thumbs.get(id);
        thumbs.delete(id);
        files.push(checkedThumbFile(project,thumb,projectId,docId,revisionId));
      }
    }
    for (const thumb of thumbs.values()) files.push(checkedThumbFile(project,thumb,projectId));
    return {files,previous:[],existingStopId};
  }

  const versions = resolveHeads(rows.filter(r => belongs(plan,r.docId)));
  const heads = new Map(versions.filter(r => r.head).map(r => [r.docId,r]));
  if (versions.some(r => r.deleted || r.duplicate || r.conflict || r.missingParent || r.cycle) ||
      heads.size !== plan.heads.length) stop();
  for (const expected of plan.heads) {
    const head = heads.get(expected.docId);
    if (!head) stop();
    assertRevision(head,expected);
  }
  const files = [];
  const names = await listTitles(op,projectId,plan.mode === 'project' ? undefined : plan.ids[0]);
  if (plan.mode === 'project' && [...names.keys()].some(id => !heads.has(id) && !stops.has(id)))
    stop('В Drive обнаружены названия без исходников. Проверь проект перед удалением.',{code:'metadata_changed'});
  for (const head of heads.values()) {
    const group = names.get(head.docId);
    const ids = titleHeads(project,head,group);
    const expected = plan.titles?.find(t => t.docId === head.docId);
    if (ids.length !== (expected ? 1 : 0) || expected && (ids[0] !== expected.id ||
        group.get(ids[0]).sha256Checksum !== expected.sha))
      stop('Название изменилось. Обнови каталог.',{code:'metadata_changed'});
    if (plan.mode !== 'device') for (const file of group?.values() || []) files.push(checkedTitleFile(project,file));
  }
  if (plan.mode === 'project') {
    for (const [docId,group] of names) if (!heads.has(docId))
      for (const file of group.values()) files.push(checkedTitleFile(project,file));
  }
  if (plan.mode !== 'device') {
    const versionKeys = new Set(versions.map(v => JSON.stringify([v.docId,v.revisionId])));
    const revMetas = await listRevisionMeta(op,projectId,plan.mode === 'project' ? undefined : plan.ids[0]);
    for (const group of revMetas.values()) for (const file of group.values()) {
      const checked = checkedRevisionMetaFile(project,file);
      if (!belongs(plan,checked.docId)) stop('Обнаружены метаданные другого документа.',{code:'metadata_changed'});
      const liveHead = heads.get(checked.docId);
      if (liveHead && (file.appProperties.epoch || '') === (liveHead.epoch || '') &&
          !versionKeys.has(JSON.stringify([checked.docId,checked.revisionId])))
        stop('Метаданные версии не соответствуют каталогу. Обнови список.',{code:'metadata_changed'});
      if (plan.mode === 'project' && !liveHead && !stops.has(checked.docId))
        stop('В Drive обнаружены описания версий без исходников. Проверь проект перед удалением.',{code:'metadata_changed'});
      files.push(checked);
    }
  }
  if (plan.mode === 'project') {
    const infos = (await listProjectMetadata(op,projectId)).get(projectId);
    if ((metadataHead(project,infos)?.id || '') !== (plan.metaId || ''))
      stop('Метаданные проекта изменились. Обнови каталог.',{code:'metadata_changed'});
    for (const file of infos?.values() || []) files.push(checkedMetaFile(project,file));
    const resMetas = await listResMeta(op,projectId);
    for (const group of resMetas.values()) for (const file of group.values()) files.push(checkedResMetaFile(project,file));
    const folderMetas = await listFolderMeta(op,projectId);
    for (const group of folderMetas.values()) for (const file of group.values()) files.push(checkedFolderMetaFile(project,file));
  }
  const thumbs = plan.mode === 'device' ? new Map() : await listProjectThumbs(op,projectId);
  const external = new Set(rows.filter(r => !belongs(plan,r.docId)).flatMap(r => [r.thumbFileId,...r.extraThumbs]));
  for (const r of versions) {
    const {docId,revisionId} = r;
    const source = {projectId,docId,revisionId,kind:'doc-rev',id:r.sourceFileId,sha:r.sourceSha256,
      parent:project.dirs[r.docType === 'card' ? 'cards-dir' : 'templates-dir'],mime:PACKAGE_MIME};
    const file = await metadata(op,source.id);
    if (file.trashed || !file.ownedByMe || !source.parent || file.parents?.[0] !== source.parent ||
        file.sha256Checksum !== source.sha || file.appProperties?.revId !== revisionId) stop();
    files.push(source);
    if (plan.mode === 'device') continue;
    for (const id of [r.thumbFileId,...r.extraThumbs].filter(Boolean)) {
      if (external.has(id) || !thumbs.has(id)) stop();
      const thumb = thumbs.get(id);
      thumbs.delete(id);
      files.push(checkedThumbFile(project,thumb,projectId,docId,revisionId));
    }
  }
  for (const file of thumbs.values()) if (belongs(plan,file.appProperties.docId))
    stop('В Drive обнаружена миниатюра без подтверждённой версии. Дождись завершения загрузки и обнови список.');
  return {files,previous:[...(stops.get(plan.ids[0]) || [])]};
}

async function executeDrive(op,plan,resuming) {
  const {projectId,folderId,markerId,files} = plan;
  const whole = plan.mode === 'project';
  const props = {app:CLOUD_APP,projId:projectId,kind:whole ? 'project-stop' : 'doc-stop',
    ...(!whole && {docId:plan.ids[0]})};
  const current = resuming && await scanCatalog(op,projectId);
  const known = current && (whole ? current.projectStops : current.stops.get(plan.ids[0]))?.has(markerId);
  if (resuming && !known) {
    // A crash can leave a plan without a marker. Do not retire a newer
    // version that arrived while this device was offline.
    let latest;
    try {
      latest = await inventory(op,plan);
    } catch (error) {
      const transientOrAuth = ['ownership_mismatch','auth_expired','auth_required','offline','network_error',
        'rate_limit','server_error','insufficient_permissions','service_disabled','forbidden','aborted'].includes(error?.code);
      if (!transientOrAuth && (error?.userMessage || /каталог|ревизи|верси|метаданн/i.test(error?.message || ''))) {
        stop('Удаление не началось в Google Drive, но состав проекта изменился. Можно безопасно отменить незавершённое удаление и проверить проект заново.',{
          code:'plan_stale_unstarted',
          canDiscard:true,
        });
      }
      throw error;
    }
    const before = new Map(files.map(f => [f.id,f]));
    if (files.length !== latest.files.length || latest.files.some(f => {
      const expected = before.get(f.id);
      return !expected || signature(expected) !== signature(f);
    }) || !whole && epochFor([...latest.previous,markerId]) !== plan.epoch) {
      stop('Удаление не началось в Google Drive, но состав проекта изменился. Можно безопасно отменить незавершённое удаление и проверить проект заново.',{
        code:'plan_stale_unstarted',
        canDiscard:true,
      });
    }
  }
  const marker = known ? await metadata(op,markerId) :
    await createFile(op,{id:markerId,name:'Удалено · '+markerId,mimeType:markerMime,
      parents:[folderId],appProperties:props});
  if (!marker.ownedByMe || marker.trashed || marker.parents?.[0] !== folderId || marker.mimeType !== markerMime ||
      Object.keys(props).some(k => marker.appProperties?.[k] !== props[k]))
    stop('Не удалось подтвердить маркер удаления в Google Drive.',{code:'ownership_mismatch'});
  // Never extend a confirmed plan to include a concurrent writer's new file.
  const planned = new Map(files.map(f => [f.id,f]));
  const unexpectedStop = () => stop(
    'После начала удаления в Google Drive появились новые файлы. Автоматическое удаление остановлено, чтобы не потерять новые данные. Проверь проект и подтверди удаление заново.',
    {code:'unexpected_remote_files',partiallyDeleted:true,canReconfirm:true},
  );
  async function checkGraph(final = false) {
    const {rows,invalid,retired,stops,projectStops} = await scanCatalog(op,projectId);
    if (invalid || (whole ? !projectStops.has(markerId) || (!plan.reusedMarker && projectStops.size !== 1) :
        retired || epochFor(stops.get(plan.ids[0]) || []) !== plan.epoch)) stop();
    if (whole && projectStops.size > 1) {
      for (const sid of projectStops) {
        if (sid === markerId) continue;
        const m = await metadata(op,sid);
        if (!m.ownedByMe || m.appProperties?.projId !== projectId || m.appProperties?.kind !== 'project-stop') stop();
      }
    }
    for (const r of rows) {
      const refs = [r.thumbFileId,...r.extraThumbs].filter(Boolean);
      if (!belongs(plan,r.docId)) {
        if (refs.some(id => planned.has(id))) stop();
        continue;
      }
      const file = planned.get(r.sourceFileId);
      if (final || r.duplicate) stop();
      if (!file) {
        if (resuming && known) unexpectedStop();
        stop();
      }
      if (file.sha !== r.sourceSha256 || file.revisionId !== r.revisionId ||
          file.docId !== r.docId || refs.some(id => planned.get(id)?.revisionId !== r.revisionId)) stop();
    }
    if (whole) {
      const infos = (await listProjectMetadata(op,projectId)).get(projectId);
      for (const file of infos?.values() || []) {
        if (final) stop();
        const expected = planned.get(file.id);
        if (!expected) {
          if (resuming && known) unexpectedStop();
          stop();
        }
        if (expected.sha !== file.appProperties.metaSha) stop();
      }
    }
    const names = await listTitles(op,projectId,whole ? undefined : plan.ids[0]);
    for (const group of names.values()) for (const file of group.values()) {
      if (final) stop();
      const expected = planned.get(file.id);
      if (!expected) {
        if (resuming && known) unexpectedStop();
        stop();
      }
      if (expected.sha !== file.appProperties.metaSha) stop();
    }
    if (plan.mode !== 'device') {
      const revMetas = await listRevisionMeta(op,projectId,whole ? undefined : plan.ids[0]);
      for (const group of revMetas.values()) for (const file of group.values()) {
        if (final) stop();
        const expected = planned.get(file.id);
        if (!expected) {
          if (resuming && known) unexpectedStop();
          stop();
        }
        if (expected.kind !== 'rev-meta' || expected.docId !== file.appProperties.docId ||
            expected.revisionId !== file.appProperties.revId || expected.sha !== file.appProperties.metaSha ||
            file.sha256Checksum !== expected.sha) stop();
      }
    }
    if (whole) {
      const resMetas = await listResMeta(op,projectId);
      for (const group of resMetas.values()) for (const file of group.values()) {
        if (final) stop();
        const expected = planned.get(file.id);
        if (!expected) {
          if (resuming && known) unexpectedStop();
          stop();
        }
        if (expected.kind !== 'res-meta' || expected.resId !== file.appProperties.resId ||
            expected.sha !== file.appProperties.metaSha || file.sha256Checksum !== expected.sha) stop();
      }
      const folderMetas = await listFolderMeta(op,projectId);
      for (const group of folderMetas.values()) for (const file of group.values()) {
        if (final) stop();
        const expected = planned.get(file.id);
        if (!expected) {
          if (resuming && known) unexpectedStop();
          stop();
        }
        if (expected.kind !== 'folder-meta' || expected.folderId !== file.appProperties.folderId ||
            expected.sha !== file.appProperties.metaSha || file.sha256Checksum !== expected.sha) stop();
      }
    }
    const thumbs = await listProjectThumbs(op,projectId);
    for (const [id,file] of thumbs) if (belongs(plan,file.appProperties.docId)) {
      if (final) stop();
      if (!planned.has(id)) {
        if (resuming && known) unexpectedStop();
        stop();
      }
    }
  }
  await checkGraph();
  for (const file of files) await trashBinary(op,file,{allowMissing:!!(resuming && known)});
  await checkGraph(true);
  if (whole) {
    // drive.file cannot enumerate unrelated children. Never recursively trash
    // folders. Retire only the app identity and clear its former project name.
    const folder = await metadata(op,folderId), p = folder.appProperties;
    if (!folder.ownedByMe || folder.trashed || folder.mimeType !== FOLDER_MIME || p?.app !== CLOUD_APP ||
        p.projId !== projectId || !['project-root','retired-project'].includes(p.kind))
      stop('Не удалось подтвердить папку проекта в Google Drive.',{code:'ownership_mismatch'});
    if (p.kind !== 'retired-project') {
      const result = await patchMetadata(op,folderId,{name:'Удалённый проект',appProperties:{...p,kind:'retired-project'}});
      if (result.appProperties?.kind !== 'retired-project') stop();
    }
  }
}

// Project IDs occupy the same key position across every client and account.
// Unknown namespaces also disqualify the local shortcut.
const projectStores = ['cloud_projects','cloud_catalog',store];
const containsProject = (keys,id) => keys.some(key => key[2] === id);

export async function hasProjectRecords(db,id) {
  const keys = await Promise.all(projectStores.map(name =>
    runStoreRequest(db,name,'readonly',table => table.getAllKeys())));
  return keys.some(list => containsProject(list,id));
}

// Check whether a project containing unpublished first uploads has no foreign
// records, outboxes, catalogs, resources, or other cloud metadata.
// Allows the pending 7ffa53f ['project'] rename record for the same account.
export async function canCancelUnpublished(db, scope, projectId, rows, expectedProjectDigest = undefined) {
  if (!db || !scope?.clientId || !scope?.accountId || !projectId || !rows?.length) return false;
  if (!rows.some(unpublished) || !rows.every(r => r.local && !r.remote && (!r.linked || unpublished(r)))) return false;
  const byId = new Map(rows.map(r => [r.docId, r]));
  const [projKeys, catKeys, cloudKeys, liveProject] = await Promise.all([
    runStoreRequest(db, 'cloud_projects', 'readonly', s => s.getAllKeys()),
    runStoreRequest(db, 'cloud_catalog', 'readonly', s => s.getAllKeys()),
    runStoreRequest(db, store, 'readonly', s => s.getAllKeys()),
    expectedProjectDigest !== undefined ? runStoreRequest(db, 'projects', 'readonly', s => s.get(projectId)) : Promise.resolve(undefined),
  ]);
  if (expectedProjectDigest !== undefined && (!liveProject || projectSignature(liveProject) !== expectedProjectDigest)) return false;
  if (projKeys.some(k => k[2] === projectId) || catKeys.some(k => k[2] === projectId)) return false;
  const expected = new Set(rows.filter(r => r.linked).map(r => r.docId));
  for (const key of cloudKeys) {
    const [client, account, p, tag, id] = key;
    if (p !== projectId) continue;
    if (client !== scope.clientId || account !== scope.accountId) return false;
    const type = Array.isArray(tag) && tag[0];
    if (type === 'project' && !id) continue;
    const row = byId.get(id);
    if (type === 'local' && row && !row.linked) continue;
    if (type !== 'state' || !row?.linked) return false;
    const rec = await runStoreRequest(db, store, 'readonly', s => s.get(key));
    const state = rec?.value;
    if (!state?.linked || !state.dirty || state.conflict || state.pending || state.base?.revisionId !== null ||
        state.generation !== row.work.generation || state.digest !== signature(row.local)) return false;
    expected.delete(id);
  }
  return expected.size === 0;
}

// A first upload with no outbox has not allocated a Drive revision.
// Compare every account's keys and discard only matching unstarted links.
// Keep the original local-only path strict for confirmations made before attach.
export async function removeUnpublished(db,ctx,rows,project,check) {
  const pid = rows[0].projectId;
  const byId = new Map(rows.map(row=>[row.docId,row]));
  const plan = makePlan({mode:project ? 'project' : 'delete',projectId:pid,rows,localProject:project},ctx);
  const stores = ['docs',store,'cloud_catalog',...(project ? ['projects','cloud_projects'] : [])];
  let failure = null;
  try {
    await runStoreTransaction(db,stores,'readwrite',access=>{
      check();
      const docs = access('docs'), cloud = access(store);
      const abort = (msg = 'Состав копий изменился. Обнови список и повтори удаление.') => {
        failure ||= new CloudVersionsChangedError(msg);
        try { docs.transaction.abort(); } catch {}
      };
      const keys = cloud.getAllKeys();
      keys.onsuccess = () => {
        const expected = new Set(rows.filter(r=>r.linked).map(r=>r.docId));
        for (const key of keys.result) {
          const [client,account,p,tag,id] = key;
          if (p !== pid) continue;
          const type = Array.isArray(tag) && tag[0];
          if (!project && !byId.has(type ? tag[1] || id : tag) && !(type === 'removal' && !id)) continue;
          const row = byId.get(id);
          if (client !== ctx.clientId || account !== ctx.accountId) return abort('Обнаружены записи другого аккаунта Drive. Выбери исходный аккаунт.');
          if (project && type === 'project' && !id) {
            cloud.delete(key);
            continue;
          }
          if (type === 'local' && row && !row.linked) {
            cloud.delete(key);
            continue;
          }
          if (type !== 'state' || !row?.linked) return abort('Обнаружены незавершённые записи Drive. Обнови список и проверь проект.');
          expected.delete(id);
          const req = cloud.get(key);
          req.onsuccess = () => {
            const state = req.result?.value;
            if (!state?.linked || !state.dirty || state.conflict || state.pending || state.base?.revisionId !== null ||
                state.generation !== row.work.generation || state.digest !== signature(row.local))
              return abort('Состояние документа изменилось во время удаления. Обнови список и повтори.');
            cloud.delete(key);
          };
        }
        if (expected.size) abort();
      };
      for (const name of project ? ['cloud_catalog','cloud_projects'] : ['cloud_catalog']) {
        const req = access(name).getAllKeys();
        req.onsuccess = () => {
          for (const key of req.result) {
            if (key[2] !== pid) continue;
            if (project) return abort('Обнаружены опубликованные данные проекта в Drive. Обнови список и проверь версии.');
            if (!byId.has(key[3])) continue;
            const entry = access(name).get(key);
            entry.onsuccess = () => {
              if (!entry.result?.deleted) abort('Обнаружена опубликованная версия документа в Drive. Обнови список и проверь версии.');
            };
          }
        };
      }
      const seen = new Set();
      const scan = docs.openCursor(project ? undefined : rows[0].docId);
      scan.onsuccess = () => {
        const cursor = scan.result;
        if (!cursor) {
          if (seen.size !== byId.size) abort();
          return;
        }
        if (cursor.value.projectId === pid && (project || byId.has(cursor.key))) {
          const row = byId.get(cursor.key);
          if (!row?.local || signature(cursor.value) !== signature(row.local))
            return abort('Документы на устройстве изменились. Обнови список и повтори удаление.');
          seen.add(cursor.key);
          cursor.delete();
        }
        cursor.continue();
      };
      if (project) {
        const req = access('projects').get(pid);
        req.onsuccess = () => {
          if (!req.result || projectSignature(req.result) !== plan.projectDigest)
            return abort('Данные проекта на устройстве изменились. Обнови список и повтори удаление.');
          access('projects').delete(pid);
        };
      }
    });
  } catch (error) {
    throw failure || error;
  }
  return {plan};
}

async function commitDevice(db,plan,check,localOnly = false) {
  const prefix = scoped(plan), {projectId,mode,clientId,accountId} = plan;
  const whole = mode === 'project';
  let failure = null;
  try {
    await runStoreTransaction(db,['projects','docs',store,'cloud_projects','cloud_catalog','cloud_thumbs'],'readwrite',access => {
      check();
      const docs = access('docs'), cloud = access(store);
      const abort = msg => {
        failure ||= new CloudVersionsChangedError(msg);
        try { docs.transaction.abort(); } catch {}
      };
      if (localOnly) {
        // Serialize the last check with linked writes and folder reservations.
        // Abort rolls back both the project and every queued document delete.
        for (const name of projectStores) {
          const request = access(name).getAllKeys();
          request.onsuccess = () => {
            if (containsProject(request.result,projectId))
              abort('Обнаружены записи Google Drive. Обнови список и проверь проект.');
          };
        }
        if (whole) {
          const expectedDocs = new Map(plan.locals);
          const seenDocs = new Set();
          const scan = docs.openCursor();
          scan.onsuccess = () => {
            const c = scan.result;
            if (!c) {
              if (seenDocs.size !== expectedDocs.size)
                return abort('Документы на устройстве изменились. Обнови список и повтори удаление.');
              if (mode !== 'detach') for (const [id] of plan.locals) docs.delete(id);
              return;
            }
            if (c.value?.projectId === projectId) {
              const expectedDigest = expectedDocs.get(c.key);
              if (!expectedDigest || signature(c.value) !== expectedDigest)
                return abort('Документы на устройстве изменились. Обнови список и повтори удаление.');
              seenDocs.add(c.key);
            }
            c.continue();
          };
        }
      }
      if (mode !== 'detach' && !(localOnly && whole)) for (const [id] of plan.locals) docs.delete(id);
      if (whole && plan.projectDigest) {
        const projects = access('projects');
        if (localOnly) {
          const req = projects.get(projectId);
          req.onsuccess = () => {
            if (!req.result || projectSignature(req.result) !== plan.projectDigest)
              return abort('Данные проекта на устройстве изменились. Обнови список и повтори удаление.');
            projects.delete(projectId);
          };
        } else {
          projects.delete(projectId);
        }
      }
      if (!accountId) return;
      if (whole) {
        access('cloud_projects').delete(prefix);
        cloud.delete(range(prefix));
        // Array keys sort after every string ID. Delete each service namespace
        // explicitly rather than treating [] as an inclusive high sentinel.
        for (const tag of ['state','draft','outbox','local','folders','project','title','historic-title']) cloud.delete(range([...prefix,[tag]]));
        for (const tag of ['rev-meta','history-cache','restore','history-copy','res-meta','res-state','folder-meta','folder-state','res-local-optout'])
          cloud.delete(IDBKeyRange.bound([...prefix,[tag]],[...prefix,[tag,[]]],false,true));
        cloud.delete(IDBKeyRange.bound([...prefix,['resolution']],[...prefix,['resolution',[]]]));
        access('cloud_catalog').delete(range(prefix));
      } else for (const id of plan.ids) {
        cloud.delete(range([...prefix,id]));
        for (const tag of ['state','draft','outbox','local']) cloud.delete([...prefix,[tag],id]);
        cloud.delete(IDBKeyRange.bound([...prefix,['history-cache',id]],[...prefix,['history-cache',id],[]],false,true));
        if (mode !== 'device') {
          for (const tag of ['title','historic-title']) cloud.delete([...prefix,[tag],id]);
          cloud.delete([...prefix,['restore',id],'']);
          cloud.delete(IDBKeyRange.bound([...prefix,['rev-meta',id]],[...prefix,['rev-meta',id],[]],false,true));
          cloud.delete(IDBKeyRange.bound([...prefix,['history-copy',id]],[...prefix,['history-copy',id,[]]],false,true));
          cloud.delete(IDBKeyRange.bound([...prefix,['resolution',id]],[...prefix,['resolution',id,[]]],false,true));
        }
        if (mode !== 'device') access('cloud_catalog').delete(range([...prefix,id]));
        if (mode === 'detach') cloud.put({clientId,accountId,projectId,docId:['local'],revisionId:id,epoch:plan.epoch});
      }
      if (mode !== 'device') {
        const cursor = access('cloud_thumbs').openCursor(range([clientId,accountId]));
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (!c) return;
          if (c.value.projectId === projectId && belongs(plan,c.value.docId)) c.delete();
          c.continue();
        };
      }
      cloud.delete(journalKey(plan));
    });
  } catch (error) {
    throw failure || error;
  }
  return {plan};
}

const planSignature = value => {
  if (!value || typeof value !== 'object') return signature(value);
  const { queueState, queueMessage, ...rest } = value;
  return signature(rest);
};
function makePlan({mode,projectId,folderId,metaId,title,rows,localProject,completeRemoteRemoval,expectedRemainingDocIds}, {clientId,accountId}) {
  return {mode,projectId,folderId,metaId,title,clientId,accountId,
    ...(completeRemoteRemoval ? {completeRemoteRemoval:true,expectedRemainingDocIds:[...(expectedRemainingDocIds || [])]} : {}),
    titles:rows.filter(r => r.titleState?.versions?.length === 1).map(r => ({docId:r.docId,...r.titleState.versions[0]})),
    ids:rows.map(r => r.docId),locals:rows.filter(r => r.local).map(r => [r.docId,signature(r.local)]),
    projectDigest:projectSignature(localProject),
    heads:rows.filter(r => r.remote).map(({remote:{work,...r}}) => r)};
}

// Preview reads durable state, including work hidden by the account selector.
// The actual operation always repeats validation under the exclusive lock.
const confirmedUploads = rows => new Set(rows.filter(discardableUpload).map(r => r.docId));

export function checkProjectRemoval(db,scope,projectId,localProject,rows) {
  return inspectDevice(db,makePlan({mode:'project',projectId,localProject,rows},scope),undefined,{discardIds:confirmedUploads(rows)});
}

// Register a whole selection in one transaction per project. There is no
// Drive mutation until this ticket is promoted to a complete C4.1 plan.
export async function registerDeletes(db,scope,rows,folderId,{queued = false} = {}) {
  const plans = rows.map(row => ({...makePlan({mode:'delete',projectId:row.projectId,
    rows:[row],title:row.title,folderId},scope),ticket:crypto.randomUUID(),...(queued ? {queued:true} : {})}));
  const keys = await runStoreRequest(db,store,'readonly',s=>s.getAllKeys());
  const discardIds = confirmedUploads(rows);
  await Promise.all(plans.map(plan=>inspectDevice(db,plan,keys,{discardIds})));
  await runStoreTransaction(db,[store],'readwrite',access => {
    scope.controller.signal.throwIfAborted();
    for (const plan of plans) access(store).add(journal(plan));
  });
  return plans;
}

// Never discard a promoted journal, even if the request timed out before
// the client saw the response. A marker or some files may already be gone.
export async function releaseTicket(db,plan) {
  await runStoreTransaction(db,[store],'readwrite',access => {
    const table = access(store), key = journalKey(plan), req = table.get(key);
    req.onsuccess = () => {
      const current = req.result?.value;
      if (current?.ticket === plan.ticket && !current.markerId) table.delete(key);
    };
  });
}

// Called under the editor's exclusive workspace lock, after its save FIFO and
// the account upload queue drain. No Drive mutation before the durable plan.
export async function changeStorage({db,scope,remote,check,limits,verifyImage,mode,projectId,folderId,metaId,
  rows,localProject,title,resume,materialize,completeRemoteRemoval,expectedRemainingDocIds,localOnly = false}) {
  check();
  const plan = resume ? structuredClone(resume) :
    makePlan({mode,projectId,folderId,metaId,title,rows,localProject,completeRemoteRemoval,expectedRemainingDocIds},scope);
  if (plan.clientId !== scope.clientId || plan.accountId !== scope.accountId) stop();
  if (resume) {
    const record = await runStoreRequest(db,store,'readonly',s => s.get(journalKey(plan)));
    if (!record || planSignature(record.value) !== planSignature(plan)) stop();
  } else if (mode !== 'project' && rows.length !== 1 || !['detach','delete','device','project'].includes(mode)) stop();
  const discardIds = !resume && mode === 'project' ? confirmedUploads(rows) : new Set();
  await inspectDevice(db,plan,undefined,{resuming:!!resume,discardIds});
  if (!resume && mode === 'device' && !plan.heads.length) stop();
  if (!resume && mode === 'detach' && !plan.heads.length) stop();
  if (!resume && rows.some(r => !discardIds.has(r.docId) && (r.pending || r.busy || r.attention || r.outdated || r.linked && !r.cloud)))
    stop('Сначала заверши синхронизацию и проверь версии документов.',{code:'unsaved_local_changes'});
  if (localOnly) {
    if (mode !== 'project' || resume || !localProject || plan.accountId || folderId || metaId ||
        plan.heads.length || plan.locals.length !== rows.length || completeRemoteRemoval) stop();
    return commitDevice(db,plan,check,true);
  }
  if (!plan.markerId && (plan.heads.length || mode === 'project' && folderId)) {
    const {files,previous,existingStopId} = await remote(op => inventory(op,plan));
    if (mode === 'device' || mode === 'detach') {
      const head = plan.heads[0];
      const data = await remote(op => loadRevision(op,head.sourceFileId,{expectedEntry:head,limits,verifyImage}));
      applyTitle(data.doc,plan.titles?.find(t => t.docId === head.docId)?.title);
      // Do not discard the only copy of a dependency lost in a ZIP restore.
      if (plan.locals.length) {
        if (signature(data.doc) !== plan.locals[0][1]) stop('Содержимое на устройстве отличается от Google Drive.',{code:'unsaved_local_changes'});
        if (mode === 'detach' && data.dependencies.fonts.length) {
          const fonts = await runStoreRequest(db,'fonts','readonly',s => s.getAll());
          for (const font of data.dependencies.fonts)
            if (!fonts.some(f => f.data === font.data && f.family === font.family))
              stop('На устройстве отсутствует шрифт из облачной версии. Скачай .kartodoc перед удалением.');
        }
      }
      if (mode === 'device') {
        await remote(op => inventory(op,plan));
        return commitDevice(db,plan,check);
      }
      if (!plan.locals.length) {
        if (!materialize) stop();
        plan.data = data;
      }
    }
    plan.files = files;
    if (existingStopId) {
      plan.markerId = existingStopId;
      plan.reusedMarker = true;
    } else {
      [plan.markerId] = await remote(op => generateIds(op,1));
    }
    plan.epoch = epochFor([...previous,plan.markerId]);
    check();
    if (plan.data) {
      const data = plan.data;
      delete plan.data;
      // The independent document, embedded dependencies and recovery plan
      // commit together. A quota failure here leaves Drive untouched.
      await materialize(data,doc => {
        plan.imported = true;
        plan.locals = [[doc.id,signature(doc)]];
        return journal(plan);
      },check);
    } else await runStoreRequest(db,store,'readwrite',s => plan.ticket ? s.put(journal(plan)) : s.add(journal(plan)));
  }
  if (plan.markerId) {
    check();
    await inspectDevice(db,plan,undefined,{resuming:!!(resume || plan.reusedMarker),discardIds});
    await remote(op => executeDrive(op,plan,!!(resume?.markerId || plan.reusedMarker)));
  }
  check();
  return commitDevice(db,plan,check);
}

export async function discardUnstartedRemoval({db,scope,remote,check,plan}) {
  check();
  if (!plan || plan.clientId !== scope.clientId || plan.accountId !== scope.accountId) stop();
  const record = await runStoreRequest(db,store,'readonly',s => s.get(journalKey(plan)));
  if (!record || planSignature(record.value) !== planSignature(plan))
    stop('Журнал незавершённого удаления не найден.',{code:'unfinished_operation'});
  if (plan.markerId) {
    await remote(async op => {
      const {projectStops,stops} = await scanCatalog(op,plan.projectId);
      const whole = plan.mode === 'project';
      const known = (whole ? projectStops : stops.get(plan.ids[0]))?.has(plan.markerId);
      if (known)
        stop('Удаление уже начато в Google Drive — отменить его нельзя. Нажми «Продолжить удаление».',{
          code:'already_started',partiallyDeleted:true,
        });
      if (whole && plan.folderId) {
        const folder = await metadata(op,plan.folderId);
        if (folder.trashed || folder.appProperties?.kind === 'retired-project')
          stop('Проект уже удалён в Google Drive. Нажми «Продолжить удаление» для очистки локальных записей.',{
            code:'already_started',partiallyDeleted:true,
          });
      }
    });
  }
  check();
  await runStoreRequest(db,store,'readwrite',s => s.delete(journalKey(plan)));
  return {discarded:true,plan};
}

async function collectIncompleteFiles(op,plan) {
  const {projectId} = plan;
  const whole = plan.mode === 'project';
  const folders = await listFolders(op);
  const project = discoverProjects(folders).find(p => p.projectId === projectId);
  if (!project || project.ambiguous || project.folderId !== plan.folderId ||
      !folders.find(f => f.id === project.folderId)?.ownedByMe)
    stop('Не удалось подтвердить владельца и папку проекта.',{code:'ownership_mismatch'});
  const {rows,invalid} = await scanCatalog(op,projectId);
  if (invalid) stop();
  const files = [];
  if (whole) {
    const infos = (await listProjectMetadata(op,projectId)).get(projectId);
    for (const file of infos?.values() || []) files.push(checkedMetaFile(project,file));
  }
  const names = await listTitles(op,projectId,whole ? undefined : plan.ids[0]);
  for (const group of names.values()) for (const file of group.values()) files.push(checkedTitleFile(project,file));
  if (plan.mode !== 'device') {
    const revMetas = await listRevisionMeta(op,projectId,whole ? undefined : plan.ids[0]);
    for (const group of revMetas.values()) for (const file of group.values()) files.push(checkedRevisionMetaFile(project,file));
  }
  const thumbs = plan.mode === 'device' ? new Map() : await listProjectThumbs(op,projectId);
  for (const r of rows) {
    if (!belongs(plan,r.docId) || r.duplicate) continue;
    const source = {projectId,docId:r.docId,revisionId:r.revisionId,kind:'doc-rev',id:r.sourceFileId,sha:r.sourceSha256,
      parent:project.dirs[r.docType === 'card' ? 'cards-dir' : 'templates-dir'],mime:PACKAGE_MIME};
    const file = await metadata(op,source.id);
    if (file.trashed || !file.ownedByMe || !source.parent || file.parents?.[0] !== source.parent ||
        file.sha256Checksum !== source.sha || file.appProperties?.revId !== r.revisionId) stop();
    files.push(source);
    if (plan.mode !== 'device') {
      for (const id of [r.thumbFileId,...r.extraThumbs].filter(Boolean)) {
        if (!thumbs.has(id)) stop();
        const thumb = thumbs.get(id);
        thumbs.delete(id);
        files.push(checkedThumbFile(project,thumb,projectId,r.docId,r.revisionId));
      }
    }
  }
  for (const thumb of thumbs.values()) {
    if (belongs(plan,thumb.appProperties?.docId)) files.push(checkedThumbFile(project,thumb,projectId));
  }
  const plannedIds = new Set((plan.files || []).map(f => f.id));
  const extraFiles = files.filter(f => !plannedIds.has(f.id));
  const extraDocIds = [...new Set(extraFiles.map(f => f.docId).filter(Boolean))].sort();
  return {files,extraFiles,extraDocIds};
}

export async function inspectIncompleteRemoval({db,scope,remote,check,plan}) {
  check();
  if (!plan || plan.clientId !== scope.clientId || plan.accountId !== scope.accountId) stop();
  const record = await runStoreRequest(db,store,'readonly',s => s.get(journalKey(plan)));
  if (!record || planSignature(record.value) !== planSignature(plan))
    stop('Журнал незавершённого удаления не найден.',{code:'unfinished_operation'});
  return remote(op => collectIncompleteFiles(op,plan));
}

export async function reconfirmRemoval({db,scope,remote,check,plan,expectedExtraIds = []}) {
  check();
  if (!plan || plan.clientId !== scope.clientId || plan.accountId !== scope.accountId) stop();
  const record = await runStoreRequest(db,store,'readonly',s => s.get(journalKey(plan)));
  if (!record || planSignature(record.value) !== planSignature(plan))
    stop('Журнал незавершённого удаления не найден.',{code:'unfinished_operation'});
  const next = structuredClone(plan);
  const {files,extraFiles} = await remote(op => collectIncompleteFiles(op,next));
  const actualExtra = extraFiles.map(f => f.id).sort();
  const expectedExtra = [...expectedExtraIds].sort();
  if (JSON.stringify(actualExtra) !== JSON.stringify(expectedExtra))
    stop('В Google Drive снова появились новые файлы. Обнови список и подтверди удаление повторно.',{
      code:'unexpected_remote_files',partiallyDeleted:true,canReconfirm:true,
    });
  next.files = files;
  check();
  await inspectDevice(db,next,undefined,{resuming:true});
  await runStoreRequest(db,store,'readwrite',s => s.put(journal(next)));
  await remote(op => executeDrive(op,next,true));
  check();
  return commitDevice(db,next,check);
}
