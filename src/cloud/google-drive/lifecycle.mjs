import { listTitles, checkedTitleFile, titleHeads, applyTitle } from './document-titles.mjs';
import { listRevisionMeta, checkedRevisionMetaFile } from './revision-metadata.mjs';
import { listProjectMetadata, checkedMetaFile, metadataHead } from './project-metadata.mjs';
import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { signature } from './linked-local.mjs';
import { scanCatalog, resolveHeads, listProjectThumbs, listFolders, discoverProjects, epochFor } from './catalog.mjs';
import { CLOUD_APP, loadRevision, assertRevision } from './documents.mjs';
import { generateIds, createFile, metadata, trashBinary, patchMetadata, FOLDER_MIME } from './transport.mjs';
import { PACKAGE_MIME } from '../package.mjs';

const store = 'cloud_docs';
const range = prefix => IDBKeyRange.bound(prefix,[...prefix,[]],false,true);
const stop = (message = 'Состав проекта или версии изменились. Обнови список и проверь документы. Удаление остановлено.') => {
  throw Object.assign(Error(message),{userMessage:true});
};
const projectSignature = p => p && signature({...p,resourceFolders:p.resourceFolders || []});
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
async function inspectDevice(db,plan,sharedKeys) {
  const [client,account,pid] = scoped(plan);
  const local = new Map(plan.locals), linked = new Set();
  const heads = new Map(plan.heads.map(r => [r.docId,r]));
  const read = (name,fn) => runStoreRequest(db,name,'readonly',fn);
  const keys = sharedKeys || await read(store,s => s.getAllKeys());
  for (const [c,a,p,tag,id] of keys) {
    if (p !== pid) continue;
    const type = Array.isArray(tag) && tag[0];
    if (type === 'removal' && (!id || belongs(plan,id)) &&
        (c !== client || a !== account || id !== slot(plan) || !(plan.markerId || plan.ticket)))
      stop('В этом проекте уже есть незавершённое удаление. Продолжи его в исходном аккаунте.');
    if (type === 'project' && plan.mode === 'project') {
      if (c !== client || a !== account) stop('Для удаления проекта выбери исходный аккаунт Drive.');
      if ((await read(store,s => s.get([c,a,p,tag,id])))?.pending) stop('Сначала сохрани название и обложку в Drive.');
    }
    if (type === 'folders' && plan.mode === 'project') stop('Сначала заверши создание папок Drive.');
    if (!belongs(plan,type ? (tag[1] || id) : tag)) continue;
    if (type === 'removal' || type === 'local' || type === 'history-cache') continue;
    if (type === 'restore' || type === 'history-copy') stop('Сначала заверши восстановление или копирование версии.');
    if (type === 'rev-meta') {
      const info = (await read(store,s => s.get([c,a,p,tag,id])))?.value;
      if (info?.pending || info?.flight) stop('Сначала заверши сохранение описания версии.');
    }
    if (type === 'title') {
      const info = (await read(store,s => s.get([c,a,p,tag,id])))?.value;
      if (info?.pending || info?.conflict) stop('Сначала подтверди название документа.');
    }
    if (type === 'outbox' || type === 'draft') stop('Сначала отправь незавершённые правки.');
    if (type === 'state') {
      if (c !== client || a !== account) stop('Документ связан с другим аккаунтом. Проверь его перед удалением.');
      const state = (await read(store,s => s.get([c,a,p,tag,id])))?.value;
      const base = heads.get(id);
      if (state?.linked) linked.add(id);
      if (!base || !state || unsafe(state) || state.base?.revisionId !== base.revisionId ||
          state.base.sourceSha256 !== base.sourceSha256 || state.base.sourceFileId !== base.sourceFileId ||
          state.linked && state.digest !== local.get(id)) stop('Сначала синхронизируй изменения и проверь версии.');
    }
    if (!type && id && c === client && a === account && !heads.has(tag))
      stop('Есть локальная копия без подтверждённой облачной версии. Сначала обнови список.');
    if (!type && !id && !(await read(store,s => s.get([c,a,p,tag,id])))?.confirmed)
      stop('Сначала заверши перенос документа.');
  }
  for (const [id,digest] of local) {
    if (heads.has(id) && !linked.has(id) && !plan.imported) stop();
    const doc = await read('docs',s => s.get(id));
    if (!doc || doc.projectId !== pid || signature(doc) !== digest) stop();
  }
  if (plan.mode === 'project') {
    const project = await read('projects',s => s.get(pid));
    if (projectSignature(project) !== plan.projectDigest) stop();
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
    if (unexpected) stop();
  }
}

async function inventory(op,plan) {
  const {projectId} = plan;
  const folders = await listFolders(op);
  const project = discoverProjects(folders).find(p => p.projectId === projectId);
  if (!project || project.ambiguous || project.folderId !== plan.folderId ||
      !folders.find(f => f.id === project.folderId)?.ownedByMe) stop('Не удалось подтвердить владельца и папку проекта.');
  const {rows,invalid,retired,stops} = await scanCatalog(op,projectId);
  const versions = resolveHeads(rows.filter(r => belongs(plan,r.docId)));
  const heads = new Map(versions.filter(r => r.head).map(r => [r.docId,r]));
  if (invalid || retired || versions.some(r => r.deleted || r.duplicate || r.conflict || r.missingParent || r.cycle) ||
      heads.size !== plan.heads.length) stop();
  for (const expected of plan.heads) {
    const head = heads.get(expected.docId);
    if (!head) stop();
    assertRevision(head,expected);
  }
  const files = [];
  const names = await listTitles(op,projectId,plan.mode === 'project' ? undefined : plan.ids[0]);
  if (plan.mode === 'project' && [...names.keys()].some(id=>!heads.has(id)))
    stop('В Drive обнаружены названия без исходников. Проверь проект перед удалением.');
  for (const head of heads.values()) {
    const group = names.get(head.docId);
    const ids = titleHeads(project,head,group);
    const expected = plan.titles?.find(t => t.docId === head.docId);
    if (ids.length !== (expected ? 1 : 0) || expected && (ids[0] !== expected.id ||
        group.get(ids[0]).sha256Checksum !== expected.sha)) stop('Название изменилось. Обнови каталог.');
    if (plan.mode !== 'device') for (const file of group?.values() || []) files.push(checkedTitleFile(project,file));
  }
  if (plan.mode !== 'device') {
    const revMetas = await listRevisionMeta(op,projectId,plan.mode === 'project' ? undefined : plan.ids[0]);
    for (const group of revMetas.values()) for (const file of group.values()) files.push(checkedRevisionMetaFile(project,file));
  }
  if (plan.mode === 'project') {
    const infos = (await listProjectMetadata(op,projectId)).get(projectId);
    if ((metadataHead(project,infos)?.id || '') !== (plan.metaId || '')) stop('Метаданные проекта изменились. Обнови каталог.');
    for (const file of infos?.values() || []) files.push(checkedMetaFile(project,file));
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
      const thumb = thumbs.get(id), p = thumb.appProperties;
      thumbs.delete(id);
      if (thumb.trashed || !thumb.ownedByMe || !project.dirs['thumbs-dir'] || thumb.parents?.[0] !== project.dirs['thumbs-dir'] ||
          !['image/png','image/jpeg','image/webp'].includes(thumb.mimeType) || p?.app !== CLOUD_APP ||
          p.kind !== 'doc-thumb' || p.projId !== projectId || p.docId !== docId || p.revId !== revisionId ||
          !p.thumbSha || p.thumbSha !== thumb.sha256Checksum) stop();
      files.push({projectId,docId,revisionId,id,kind:'doc-thumb',parent:project.dirs['thumbs-dir'],sha:p.thumbSha,mime:thumb.mimeType});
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
    const latest = await inventory(op,plan);
    const before = new Map(files.map(f => [f.id,f]));
    if (files.length !== latest.files.length || latest.files.some(f => {
      const expected = before.get(f.id);
      return !expected || signature(expected) !== signature(f);
    }) || !whole && epochFor([...latest.previous,markerId]) !== plan.epoch) stop();
  }
  const marker = known ? await metadata(op,markerId) :
    await createFile(op,{id:markerId,name:'Удалено · '+markerId,mimeType:markerMime,
      parents:[folderId],appProperties:props});
  if (!marker.ownedByMe || marker.trashed || marker.parents?.[0] !== folderId || marker.mimeType !== markerMime ||
      Object.keys(props).some(k => marker.appProperties?.[k] !== props[k])) stop();
  // Never extend a confirmed plan to include a concurrent writer's new file.
  const planned = new Map(files.map(f => [f.id,f]));
  async function checkGraph(final = false) {
    const {rows,invalid,retired,stops,projectStops} = await scanCatalog(op,projectId);
    if (invalid || (whole ? projectStops.size !== 1 || !projectStops.has(markerId) :
        retired || epochFor(stops.get(plan.ids[0]) || []) !== plan.epoch)) stop();
    for (const r of rows) {
      const refs = [r.thumbFileId,...r.extraThumbs].filter(Boolean);
      if (!belongs(plan,r.docId)) {
        if (refs.some(id => planned.has(id))) stop();
        continue;
      }
      const file = planned.get(r.sourceFileId);
      if (final || r.duplicate || file?.sha !== r.sourceSha256 || file.revisionId !== r.revisionId ||
          file.docId !== r.docId || refs.some(id => planned.get(id)?.revisionId !== r.revisionId)) stop();
    }
    if (whole) {
      const infos = (await listProjectMetadata(op,projectId)).get(projectId);
      for (const file of infos?.values() || [])
        if (final || planned.get(file.id)?.sha !== file.appProperties.metaSha) stop();
    }
    const names = await listTitles(op,projectId,whole ? undefined : plan.ids[0]);
    for (const group of names.values()) for (const file of group.values())
      if (final || planned.get(file.id)?.sha !== file.appProperties.metaSha) stop();
    if (plan.mode !== 'device') {
      const revMetas = await listRevisionMeta(op,projectId,whole ? undefined : plan.ids[0]);
      for (const group of revMetas.values()) for (const file of group.values())
        if (final || planned.get(file.id)?.sha !== file.appProperties.metaSha) stop();
    }
    const thumbs = await listProjectThumbs(op,projectId);
    for (const [id,file] of thumbs) if (belongs(plan,file.appProperties.docId) && (final || !planned.has(id))) stop();
  }
  await checkGraph();
  for (const file of files) await trashBinary(op,file);
  await checkGraph(true);
  if (whole) {
    // drive.file cannot enumerate unrelated children. Never recursively trash
    // folders. Retire only the app identity and clear its former project name.
    const folder = await metadata(op,folderId), p = folder.appProperties;
    if (!folder.ownedByMe || folder.trashed || folder.mimeType !== FOLDER_MIME || p?.app !== CLOUD_APP ||
        p.projId !== projectId || !['project-root','retired-project'].includes(p.kind)) stop();
    if (p.kind !== 'retired-project') {
      const result = await patchMetadata(op,folderId,{name:'Удалённый проект',appProperties:{...p,kind:'retired-project'}});
      if (result.appProperties?.kind !== 'retired-project') stop();
    }
  }
}

async function commitDevice(db,plan,check) {
  const prefix = scoped(plan), {projectId,mode,clientId,accountId} = plan;
  const whole = mode === 'project';
  await runStoreTransaction(db,['projects','docs',store,'cloud_projects','cloud_catalog','cloud_thumbs'],'readwrite',access => {
    check();
    const docs = access('docs'), cloud = access(store);
    if (mode !== 'detach') for (const [id] of plan.locals) docs.delete(id);
    if (whole && plan.projectDigest) {
      const projects = access('projects');
      projects.delete(projectId);
    }
    if (!accountId) return;
    if (whole) {
      access('cloud_projects').delete(prefix);
      cloud.delete(range(prefix));
      // Array keys sort after every string ID. Delete each service namespace
      // explicitly rather than treating [] as an inclusive high sentinel.
      for (const tag of ['state','draft','outbox','local','folders','project','title','historic-title']) cloud.delete(range([...prefix,[tag]]));
      for (const tag of ['rev-meta','history-cache','restore','history-copy'])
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
        for (const tag of ['rev-meta','history-copy'])
          cloud.delete(IDBKeyRange.bound([...prefix,[tag,id]],[...prefix,[tag,id],[]],false,true));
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
  return {plan};
}

function makePlan({mode,projectId,folderId,metaId,title,rows,localProject}, {clientId,accountId}) {
  return {mode,projectId,folderId,metaId,title,clientId,accountId,
    titles:rows.filter(r => r.titleState?.versions?.length === 1).map(r => ({docId:r.docId,...r.titleState.versions[0]})),
    ids:rows.map(r => r.docId),locals:rows.filter(r => r.local).map(r => [r.docId,signature(r.local)]),
    projectDigest:projectSignature(localProject),
    heads:rows.filter(r => r.remote).map(({remote:{work,...r}}) => r)};
}

// Preview reads durable state, including work hidden by the account selector.
// The actual operation always repeats validation under the exclusive lock.
export function checkProjectRemoval(db,scope,projectId,localProject,rows) {
  return inspectDevice(db,makePlan({mode:'project',projectId,localProject,rows},scope));
}

// Register a whole selection in one transaction per project. There is no
// Drive mutation until this ticket is promoted to a complete C4.1 plan.
export async function registerDeletes(db,scope,rows,folderId) {
  const plans = rows.map(row => ({...makePlan({mode:'delete',projectId:row.projectId,
    rows:[row],title:row.title,folderId},scope),ticket:crypto.randomUUID()}));
  const keys = await runStoreRequest(db,store,'readonly',s=>s.getAllKeys());
  await Promise.all(plans.map(plan=>inspectDevice(db,plan,keys)));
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
  rows,localProject,title,resume,materialize}) {
  check();
  const plan = resume ? structuredClone(resume) : makePlan({mode,projectId,folderId,metaId,title,rows,localProject},scope);
  if (plan.clientId !== scope.clientId || plan.accountId !== scope.accountId) stop();
  if (resume) {
    const record = await runStoreRequest(db,store,'readonly',s => s.get(journalKey(plan)));
    if (!record || signature(record.value) !== signature(plan)) stop();
  } else if (mode !== 'project' && rows.length !== 1 || !['detach','delete','device','project'].includes(mode)) stop();
  await inspectDevice(db,plan);
  if (!resume && mode === 'device' && !plan.heads.length) stop();
  if (!resume && mode === 'detach' && !plan.heads.length) stop();
  if (!resume && rows.some(r => r.pending || r.busy || r.attention || r.outdated || r.linked && !r.cloud))
    stop('Сначала заверши синхронизацию и проверь версии документов.');
  if (!plan.markerId && (plan.heads.length || mode === 'project' && folderId)) {
    const {files,previous} = await remote(op => inventory(op,plan));
    if (mode === 'device' || mode === 'detach') {
      const head = plan.heads[0];
      const data = await remote(op => loadRevision(op,head.sourceFileId,{expectedEntry:head,limits,verifyImage}));
      applyTitle(data.doc,plan.titles?.find(t => t.docId === head.docId)?.title);
      // Do not discard the only copy of a dependency lost in a ZIP restore.
      if (plan.locals.length) {
        if (signature(data.doc) !== plan.locals[0][1]) stop('Содержимое на устройстве отличается от Google Drive.');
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
    [plan.markerId] = await remote(op => generateIds(op,1));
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
    await inspectDevice(db,plan);
    await remote(op => executeDrive(op,plan,!!resume?.markerId));
  }
  check();
  return commitDevice(db,plan,check);
}
