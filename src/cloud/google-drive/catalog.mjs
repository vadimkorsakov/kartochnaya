import { CLOUD_APP, decodeDocRevisionProperties, assertAppPropertiesBudget } from './documents.mjs';
import { pages, createFolder, FOLDER_MIME, validId } from './transport.mjs';

const prop = (key, value) => `appProperties has { key='${key}' and value='${value}' }`;
const base = "trashed = false and " + prop('app', CLOUD_APP);
const projectKey = id => validId(id) && id.length <= 118;
const directoryNames = {
  'cards-dir': 'Карточки', 'templates-dir': 'Шаблоны', 'thumbs-dir': 'Миниатюры',
};

export async function listFolders(op) {
  const folders = new Map();
  await pages(op, { q: base + ` and mimeType = '${FOLDER_MIME}'`, pageSize: 1000 }, files => {
    for (const f of files) {
      if (!validId(f?.id) || f.trashed || f.mimeType !== FOLDER_MIME || f.appProperties?.app !== CLOUD_APP) continue;
      folders.set(f.id, f);
    }
  });
  return [...folders.values()].sort((a,b) => a.id.localeCompare(b.id));
}

function matching(folders, kind, parent, projectId) {
  return folders.filter(f => f.appProperties.kind === kind && (!parent || f.parents?.includes(parent)) &&
    (!projectId || f.appProperties.projId === projectId));
}

export function discoverProjects(folders) {
  const projects = new Map();
  for (const f of matching(folders, 'project-root')) {
    const projectId = f.appProperties.projId;
    if (!projectKey(projectId)) continue;
    if (projects.has(projectId)) {
      projects.get(projectId).ambiguous = true;
      continue;
    }
    const dirs = {};
    for (const kind of Object.keys(directoryNames)) {
      const matches = matching(folders, kind, f.id, projectId);
      if (matches.length) dirs[kind] = matches[0].id;
    }
    projects.set(projectId, { projectId, name: String(f.name || projectId), folderId: f.id, dirs });
  }
  return [...projects.values()];
}

// A persisted plan reserves every ID before the first POST. A retry reconciles
// the same IDs even when files.list has not caught up with a successful create.
export async function ensureProject(op, folders, { projectId, name, ids }) {
  async function ensure(kind, label, parent, id, scoped = true) {
    const existing = matching(folders, kind, parent, scoped ? projectId : null);
    if (kind === 'project-root' && existing.length > 1) throw Error('Несколько папок одного проекта. Запись остановлена.');
    if (existing.length) return existing[0].id;
    const appProperties = assertAppPropertiesBudget({ app: CLOUD_APP, kind, ...(scoped && { projId: projectId }) });
    const file = await createFolder(op, { id, name: label, ...(parent && { parents: [parent] }), appProperties });
    if (file.trashed || file.mimeType !== FOLDER_MIME || (parent && !file.parents?.includes(parent)) ||
        Object.keys(appProperties).some(k => file.appProperties?.[k] !== appProperties[k]))
      throw Error('Drive не подтвердил папку проекта');
    folders.push(file);
    return file.id;
  }
  const root = await ensure('cloud-root', 'КАРТОЧНАЯ', null, ids[0], false);
  const projects = await ensure('projects-root', 'Проекты', root, ids[1], false);
  const project = await ensure('project-root', name, projects, ids[2]);
  let i = 3;
  for (const [kind,label] of Object.entries(directoryNames)) await ensure(kind, label, project, ids[i++]);
  return discoverProjects(folders).find(p => p.projectId === projectId);
}

export const revisionKey = r => JSON.stringify([r.docId, r.revisionId]);
const parents = r => [r.parentRevisionId, r.mergedRev].filter(Boolean);

// Iterative leaf removal also detects cycles in a disconnected component.
// Never elect a preferred head by timestamp.
export function resolveHeads(rows) {
  const groups = new Map();
  for (const r of rows) {
    r.head = r.conflict = r.missingParent = r.cycle = false;
    if (r.missingRemote) continue;
    if (!groups.has(r.docId)) groups.set(r.docId, new Map());
    groups.get(r.docId).set(r.revisionId, r);
  }
  for (const group of groups.values()) {
    const children = new Map();
    for (const r of group.values()) for (const p of parents(r)) {
      if (!group.has(p)) r.missingParent = true;
      else children.set(p, (children.get(p) || 0) + 1);
    }
    for (const r of group.values()) r.head = !children.has(r.revisionId);
    const leaves = [...group.values()].filter(r => r.head);
    const conflict = leaves.length > 1 || [...group.values()].some(r => r.duplicate);
    let count = 0;
    while (leaves.length) {
      count++;
      for (const p of parents(leaves.pop())) if (group.has(p)) {
        children.set(p, children.get(p)-1);
        if (!children.get(p)) leaves.push(group.get(p));
      }
    }
    for (const r of group.values()) {
      r.cycle = count !== group.size;
      r.conflict = conflict || r.cycle;
    }
  }
  return rows;
}

export async function scanCatalog(op, projectId) {
  if (!projectKey(projectId)) throw Error('Неверный ID проекта');
  const q = [base, prop('kind','doc-rev'), prop('projId',projectId)].join(' and ');
  const revisions = new Map();
  let invalid = 0;
  await pages(op, { q, pageSize: 1000 }, files => {
    for (const file of files) {
      const r = decodeDocRevisionProperties(file);
      const p = file?.appProperties;
      if (!r || r.projectId !== projectId || !['0','1'].includes(p.deleted) ||
          !['0','1'].includes(p.titleTrunc) || typeof p.title !== 'string' ||
          ![p.cAt,p.uAt].every(v => /^\d+$/.test(v) && +v <= 8640000000000000) ||
          (file.sha256Checksum && file.sha256Checksum !== r.sourceSha256)) {
        invalid++;
        continue;
      }
      const key = revisionKey(r), prior = revisions.get(key);
      if (!prior) revisions.set(key,r);
      else if (prior.sourceFileId !== r.sourceFileId || prior.sourceSha256 !== r.sourceSha256) prior.duplicate = true;
    }
  });
  op.check();
  return { rows: [...revisions.values()], invalid };
}
