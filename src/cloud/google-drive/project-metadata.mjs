import { sha256Hex } from '../../exchange/sha256.mjs';
import { validateImage } from '../package.mjs';
import { CLOUD_APP, assertAppPropertiesBudget } from './documents.mjs';
import { pages, validId, downloadMedia, generateIds, resumableUpload, metadata, FOLDER_MIME } from './transport.mjs';

const kind = 'project-meta', mime = 'application/json', maxBytes = 768 * 1024;
const invalid = () => Object.assign(Error('Проверь название и обложку проекта в Drive.'),{userMessage:true});
const conflict = () => Object.assign(Error('Название или обложка изменены одновременно. Обе версии сохранены. Проверь проект в Drive.'),{userMessage:true});
const filter = (k,v) => "appProperties has { key='"+k+"' and value='"+v+"' }";

function validate(value,id) {
  if (value?.schema !== 1 || value.projectId !== id || typeof value.name !== 'string' ||
      !value.name.trim() || value.name.length > 512 || typeof value.cover !== 'string') throw invalid();
  if (value.cover) {
    const match = /^data:image\/(png|webp|jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(value.cover);
    if (!match || match[2].length > 700000) throw invalid();
    validateImage(Uint8Array.from(atob(match[2]),c => c.charCodeAt(0)),match[1] === 'jpeg' ? 'jpg' : match[1],true);
  }
}

// Immutable children of the project root. Drive names and timestamps do not
// select a winner. Legacy roots without a metadata file remain valid.
export async function listProjectMetadata(op,id) {
  if (id && !validId(id)) throw invalid();
  const q = ['trashed = false',filter('app',CLOUD_APP),filter('kind',kind)];
  if (id) q.push(filter('projId',id));
  const result = new Map();
  await pages(op,{q:q.join(' and '),pageSize:1000},files => {
    for (const f of files) {
      const p = f.appProperties;
      if (f.trashed || p?.app !== CLOUD_APP || p.kind !== kind || !validId(p.projId)) continue;
      if (!result.has(p.projId)) result.set(p.projId,new Map());
      result.get(p.projId).set(f.id,f);
    }
  });
  return result;
}

export function checkedMetaFile(project,file) {
  const p = file.appProperties;
  if (!validId(file.id) || !file.ownedByMe || file.mimeType !== mime ||
      file.parents?.length !== 1 || file.parents[0] !== project.folderId ||
      p.projId !== project.projectId || p.schema !== '1' || p.kind !== kind ||
      !/^[a-f0-9]{64}$/.test(p.metaSha) || file.sha256Checksum !== p.metaSha ||
      (p.parent && !validId(p.parent))) throw invalid();
  return {id:file.id,parent:project.folderId,projectId:project.projectId,kind,mime,sha:p.metaSha};
}

export function metadataHead(project,files) {
  if (!files?.size) return;
  const heads = new Set(files.keys());
  for (const file of files.values()) {
    checkedMetaFile(project,file);
    heads.delete(file.appProperties.parent);
  }
  if (heads.size !== 1) throw conflict();
  const first = files.get([...heads][0]);
  let cursor = first, remaining = files.size;
  while (cursor && remaining > 0) {
    remaining--;
    const parent = cursor.appProperties.parent;
    if (parent && !files.has(parent)) throw invalid();
    cursor = files.get(parent);
  }
  if (remaining || cursor) throw invalid();
  return first;
}

export async function readProjectMetadata(op,project,files,previous) {
  let file;
  try { file = metadataHead(project,files); }
  catch (error) { return {metaError:error.message}; }
  if (!file) return previous?.metaId ? {metaError:invalid().message} : {};
  const metaId = file.id, metaSha = file.appProperties.metaSha;
  if (previous?.metaId === metaId && previous.metaSha === metaSha)
    return {metaId,metaSha,name:previous.name,cover:previous.cover};
  const size = Number(file.size);
  if (!Number.isSafeInteger(size) || size <= 0 || size > maxBytes) return {metaError:invalid().message};
  const bytes = await downloadMedia(op,metaId,size,maxBytes);
  try {
    if (sha256Hex(bytes) !== metaSha) throw invalid();
    const value = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    validate(value,project.projectId);
    return {metaId,metaSha,name:value.name,cover:value.cover};
  } catch { return {metaError:invalid().message}; }
}

export async function publishProjectMetadata(op,project,value) {
  const {projectId,folderId} = project;
  const root = await metadata(op,folderId);
  if (!root.ownedByMe || root.trashed || root.mimeType !== FOLDER_MIME || root.appProperties?.app !== CLOUD_APP ||
      root.appProperties.kind !== 'project-root' || root.appProperties.projId !== projectId) throw invalid();
  const getHead = async () => metadataHead(project,(await listProjectMetadata(op,projectId)).get(projectId));
  const prior = await getHead();
  const data = {schema:1,projectId,name:value.name,cover:value.cover || project.cover || ''};
  validate(data,projectId);
  const bytes = new TextEncoder().encode(JSON.stringify(data)), metaSha = sha256Hex(bytes);
  if (prior?.appProperties.metaSha === metaSha) return {name:data.name,cover:data.cover,metaId:prior.id,metaSha};
  if ((prior?.id || '') !== (project.metaId || '')) throw conflict();
  const [id] = await generateIds(op);
  const appProperties = assertAppPropertiesBudget({app:CLOUD_APP,kind,projId:projectId,schema:'1',metaSha,parent:prior?.id || ''});
  await resumableUpload(op,bytes,{id,name:'Проект · '+id+'.json',parents:[folderId],mimeType:mime,appProperties},{maxBytes});
  const confirmed = await getHead();
  if (confirmed?.id !== id || confirmed.appProperties.metaSha !== metaSha) throw conflict();
  return {metaId:id,metaSha,name:data.name,cover:data.cover};
}

// Merge independently edited fields against the last confirmed pair. Never
// interpret a missing device cover as a request to delete a remote image.
export function mergeProjectMetadata(local,remote,base) {
  if (remote.metaError) throw Object.assign(Error(remote.metaError),{userMessage:true});
  const result = {};
  for (const field of ['name','cover']) {
    const a = local[field] || '', b = remote[field] || '';
    if (a && b && a !== b && (!base || (base[field] !== a && base[field] !== b))) throw conflict();
    result[field] = (!a || (base && a === base[field] && b)) ? b : a;
  }
  return result;
}
