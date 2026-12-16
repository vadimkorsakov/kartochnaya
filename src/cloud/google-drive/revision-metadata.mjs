import { sha256Hex } from '../../exchange/sha256.mjs';
import { runStoreTransaction, runStoreRequest } from '../../storage/indexeddb.mjs';
import { CLOUD_APP, assertAppPropertiesBudget, assertRevision, decodeDocRevisionProperties } from './documents.mjs';
import { epochFor } from './catalog.mjs';
import { pages, validId, downloadMedia, generateIds, resumableUpload, metadata, FOLDER_MIME } from './transport.mjs';

const kind = 'rev-meta', mime = 'application/json', maxBytes = 4096;
const store = 'cloud_docs';
const problem = message => Object.assign(Error(message), { userMessage: true });
const invalid = () => problem('Метаданные версии в Drive не прошли проверку. Обнови каталог.');
const stale = () => problem('Документ изменился или удалён. Обнови каталог.');
const filter = (k, v) => "appProperties has { key='" + k + "' and value='" + v + "' }";
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const parents = p => Array.from({ length: 8 }, (_, i) => p['parent' + i]).filter(Boolean);

export const validVersionLabel = label =>
  typeof label === 'string' && label.length <= 120 && label.isWellFormed();

export async function listRevisionMeta(op, projectId, docId) {
  if (!validId(projectId) || (docId && !validId(docId))) throw invalid();
  const q = ['trashed = false', filter('app', CLOUD_APP), filter('kind', kind), filter('projId', projectId)];
  if (docId) q.push(filter('docId', docId));
  const groups = new Map();
  await pages(op, { q: q.join(' and '), pageSize: 1000 }, files => {
    for (const f of files) {
      const p = f.appProperties;
      if (f.trashed || p?.app !== CLOUD_APP || p.kind !== kind || p.projId !== projectId ||
          (docId && p.docId !== docId) || !validId(p.docId) || !validId(p.revId)) continue;
      const key = JSON.stringify([p.docId, p.revId]);
      if (!groups.has(key)) groups.set(key, new Map());
      groups.get(key).set(f.id, f);
    }
  });
  return groups;
}

export function checkedRevisionMetaFile(project, file) {
  const p = file.appProperties;
  if (!validId(file.id) || !file.ownedByMe || file.mimeType !== mime || file.trashed ||
      file.parents?.length !== 1 || file.parents[0] !== project.folderId ||
      p?.app !== CLOUD_APP || p.projId !== project.projectId || !validId(p.docId) || !validId(p.revId) ||
      p.schema !== '1' || p.kind !== kind || (p.epoch && !/^[a-f0-9]{64}$/.test(p.epoch)) ||
      !/^[a-f0-9]{64}$/.test(p.metaSha) || file.sha256Checksum !== p.metaSha ||
      !Number.isSafeInteger(+file.size) || +file.size <= 0 || +file.size > maxBytes) throw invalid();
  return {
    id: file.id,
    parent: project.folderId,
    projectId: project.projectId,
    docId: p.docId,
    revisionId: p.revId,
    kind,
    mime,
    sha: p.metaSha,
  };
}

export function revisionMetaHeads(project, row, files = new Map()) {
  const graph = new Map(), heads = new Set();
  for (const file of files.values()) {
    const p = file.appProperties;
    if ((p.epoch || '') !== (row.epoch || '')) continue;
    const checked = checkedRevisionMetaFile(project, file);
    if (checked.docId !== row.docId || checked.revisionId !== row.revisionId) throw invalid();
    graph.set(file.id, parents(p));
    heads.add(file.id);
  }
  for (const ids of graph.values()) {
    for (const id of ids) {
      if (!graph.has(id)) throw invalid();
      heads.delete(id);
    }
  }
  const done = new Set(), path = new Set(), stack = [...heads];
  while (stack.length) {
    const id = stack.at(-1);
    if (done.has(id)) { stack.pop(); continue; }
    if (path.has(id)) { done.add(id); path.delete(id); stack.pop(); continue; }
    path.add(id);
    for (const parent of graph.get(id)) {
      if (path.has(parent)) throw invalid();
      stack.push(parent);
    }
  }
  if (done.size !== graph.size || heads.size > 8) throw invalid();
  return [...heads].sort();
}

export async function readRevisionMeta(op, project, row, files, prior) {
  if (prior?.base?.some(id => !files?.has(id))) throw invalid();
  const ids = revisionMetaHeads(project, row, files);
  const versions = [];
  for (const id of ids) {
    const file = files.get(id), p = file.appProperties;
    const cached = prior?.versions?.find(v => v.id === id);
    if (cached) {
      if (cached.sha !== p.metaSha || !same(cached.parents, parents(p))) throw invalid();
      versions.push(cached);
      continue;
    }
    const bytes = await downloadMedia(op, id, +file.size, maxBytes);
    if (sha256Hex(bytes) !== p.metaSha) throw invalid();
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (data.schema !== 1 || data.docId !== row.docId || data.revisionId !== row.revisionId ||
        data.projectId !== project.projectId || data.epoch !== (row.epoch || '') ||
        !same(data.parents, parents(p)) || !validVersionLabel(data.label) ||
        typeof data.protected !== 'boolean') throw invalid();
    versions.push({
      id,
      label: data.label.trim(),
      protected: data.protected,
      sha: p.metaSha,
      parents: data.parents,
      updatedAt: Number(data.updatedAt || 0),
    });
  }
  return versions;
}

export function reconcileRevisionMeta(old, versions, epoch) {
  const ids = versions.map(v => v.id);
  const base = old?.base || [];
  const acknowledged = old?.flight && ids.includes(old.flight.id);
  if (!ids.length && base.length) throw invalid();
  if (acknowledged) {
    const match = versions.find(v => v.id === old.flight.id);
    if (match.label !== old.flight.label || match.protected !== old.flight.protected) throw invalid();
  }
  const next = { ...(old || {}), versions, epoch };
  if (acknowledged) {
    if (old.pending === old.flight.token) delete next.pending;
    delete next.flight;
    next.base = [old.flight.id];
  }
  next.conflict = next.pending ? !same(ids, next.base) : ids.length > 1;
  if (!next.pending) {
    if (ids.length === 1) {
      next.label = versions[0].label;
      next.protected = versions[0].protected;
      next.base = ids;
    } else if (ids.length > 1) {
      const sorted = versions.slice().sort((a, b) => a.id.localeCompare(b.id));
      const nonEmpty = sorted.find(v => v.label);
      next.label = nonEmpty ? nonEmpty.label : '';
      // Never drop protection during concurrent metadata edits on two devices.
      next.protected = sorted.some(v => v.protected);
      next.base = ids;
    }
  }
  return next;
}

async function live(op, project, row) {
  const root = await metadata(op, project.folderId);
  if (!root.ownedByMe || root.trashed || root.mimeType !== FOLDER_MIME || root.appProperties?.app !== CLOUD_APP ||
      root.appProperties.kind !== 'project-root' || root.appProperties.projId !== row.projectId) throw stale();
  const file = await metadata(op, row.sourceFileId);
  const base = decodeDocRevisionProperties(file);
  if (!file.ownedByMe || !base || base.deleted || base.epoch !== row.epoch || file.sha256Checksum !== row.sourceSha256 ||
      file.parents?.length !== 1 || file.parents[0] !== project.dirs[row.docType === 'card' ? 'cards-dir' : 'templates-dir']) throw stale();
  assertRevision(base, row);
  const stops = [];
  for (const type of ['project-stop', 'doc-stop']) {
    const q = ['trashed = false', filter('app', CLOUD_APP), filter('projId', row.projectId), filter('kind', type)];
    if (type === 'doc-stop') q.push(filter('docId', row.docId));
    await pages(op, { q: q.join(' and '), pageSize: 1000 }, files => {
      if (type === 'project-stop' && files.length) throw stale();
      stops.push(...files.map(f => f.id));
    });
  }
  if ((stops.length ? epochFor(stops) : '') !== row.epoch) throw stale();
}

export async function sendRevisionMeta(op, project, row, current, save) {
  const { projectId, docId, revisionId, epoch } = row;
  async function inspect(value) {
    const groups = await listRevisionMeta(op, projectId, docId);
    const files = groups.get(JSON.stringify([docId, revisionId]));
    return reconcileRevisionMeta(value, await readRevisionMeta(op, project, row, files, value), epoch);
  }
  await live(op, project, row);
  let value = await inspect(current);
  if (value.conflict || !value.pending || (current?.flight && !value.flight)) return save(value);
  if (!value.flight) {
    const [id] = await generateIds(op);
    value = await save({
      ...value,
      flight: { id, token: value.pending, label: value.label || '', protected: !!value.protected },
    });
  }
  const { id, label, protected: isProtected } = value.flight;
  const data = {
    schema: 1,
    projectId,
    docId,
    revisionId,
    epoch,
    parents: value.base || [],
    label: String(label || ''),
    protected: !!isProtected,
    updatedAt: Date.now(),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const props = {
    app: CLOUD_APP,
    kind,
    projId: projectId,
    docId,
    revId: revisionId,
    epoch,
    schema: '1',
    metaSha: sha256Hex(bytes),
  };
  (value.base || []).forEach((v, i) => { props['parent' + i] = v; });
  await resumableUpload(op, bytes, {
    id,
    name: 'Версия · ' + id + '.json',
    parents: [project.folderId],
    mimeType: mime,
    appProperties: assertAppPropertiesBudget(props),
  }, { maxBytes });
  await live(op, project, row);
  const result = await inspect(value);
  if (result.flight && !result.conflict) throw problem('Drive ещё не подтвердил метаданные версии.');
  return save(result);
}

export async function cachedRevisionMeta(db, { clientId, accountId }, projectId, docId) {
  const prefix = docId
    ? [clientId, accountId, projectId, ['rev-meta', docId]]
    : [clientId, accountId, projectId, ['rev-meta']];
  const high = docId ? [...prefix, []] : [clientId, accountId, projectId, ['rev-meta', []]];
  return runStoreRequest(db, store, 'readonly', s => s.getAll(IDBKeyRange.bound(prefix, high, false, true)));
}

export async function storeRevisionMeta(db, ctx, row, prior, next) {
  const { clientId, accountId } = ctx, { projectId, docId, revisionId } = row;
  const prefix = [clientId, accountId, projectId];
  const value = { ...next, version: crypto.randomUUID() };
  let failure;
  await runStoreTransaction(db, [store, 'cloud_catalog'], 'readwrite', access => {
    const cloud = access(store);
    const ticket = cloud.get([...prefix, ['removal'], docId]);
    const removal = cloud.get([...prefix, ['removal'], '']);
    const previous = cloud.get([...prefix, ['rev-meta', docId], revisionId]);
    const revision = access('cloud_catalog').get([...prefix, docId, revisionId]);
    revision.onsuccess = () => {
      try {
        ctx.controller.signal.throwIfAborted();
        const plan = removal.result?.value, r = revision.result;
        if (ticket.result || !r || r.deleted || r.missingRemote || r.epoch !== (value.epoch || '') ||
            previous.result?.value.version !== prior?.version ||
            (plan && (plan.mode === 'project' || plan.ids.includes(docId)))) throw stale();
        cloud.put({ clientId, accountId, projectId, docId: ['rev-meta', docId], revisionId, value });
      } catch (error) {
        failure = error;
        cloud.transaction.abort();
      }
    };
  }).catch(error => { throw failure || error; });
  return value;
}
