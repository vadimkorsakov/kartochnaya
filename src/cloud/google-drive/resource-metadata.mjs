import { sha256Hex } from '../../exchange/sha256.mjs';
import { CLOUD_APP, assertAppPropertiesBudget } from './documents.mjs';
import { downloadMedia, pages, resumableUpload, validId } from './transport.mjs';

export const RES_META_KIND = 'res-meta';
export const FOLDER_META_KIND = 'folder-meta';
export const FONT_META_KIND = 'font-meta';
export const META_MIME = 'application/json';
export const META_MAX_BYTES = 4096;

const filter = (k, v) => `appProperties has { key='${k}' and value='${v}' }`;
const isSha = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const parentsOf = p => Array.from({ length: 8 }, (_, i) => p['parent' + i]).filter(Boolean);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const invalid = msg => Object.assign(Error(msg || 'Метаданные ресурсов в Drive не прошли проверку.'), { userMessage: true });

const ORDER_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const SAFE_ORDER_ALPHABET = ORDER_ALPHABET.slice(1, 61);
export const validSortOrder = v => typeof v === 'string' && v.length <= 64 && /^[0-9A-Za-z]*$/.test(v);
export const normalizeSortOrder = v => (validSortOrder(v) ? v : '');

export function generateOrderKey(prevKey = '', nextKey = '') {
  const a = normalizeSortOrder(prevKey);
  const bOrig = normalizeSortOrder(nextKey);
  if (!a && !bOrig) return 'V';
  if (a && bOrig && a >= bOrig) return null;
  let b = bOrig;
  let prefix = '';
  let cand = '';
  for (let i = 0; i < 64; i++) {
    const lo = i < a.length ? ORDER_ALPHABET.indexOf(a[i]) : 0;
    const hi = b ? (i < b.length ? ORDER_ALPHABET.indexOf(b[i]) : ORDER_ALPHABET.length) : ORDER_ALPHABET.length;
    if (hi - lo > 1) {
      cand = prefix + ORDER_ALPHABET[Math.floor((lo + hi) / 2)];
      break;
    }
    if (hi - lo === 1) {
      prefix += ORDER_ALPHABET[lo];
      b = '';
      continue;
    }
    if (b && i === b.length - 1 && lo === 0) return null;
    prefix += ORDER_ALPHABET[lo];
  }
  if (!cand || cand.length > 64) return null;
  if (a && cand <= a) return null;
  if (bOrig && cand >= bOrig) return null;
  return cand;
}

export function generateSpacedOrderKeys(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (!n) return [];
  const base = SAFE_ORDER_ALPHABET.length;
  let width = 2;
  let capacity = base ** width;
  while (capacity <= n + 1 && width < 64) {
    width++;
    capacity = base ** width;
  }
  const keys = [];
  for (let i = 1; i <= n; i++) {
    let val = Math.floor((i * capacity) / (n + 1));
    let key = '';
    for (let w = 0; w < width; w++) {
      key = SAFE_ORDER_ALPHABET[val % base] + key;
      val = Math.floor(val / base);
    }
    keys.push(key);
  }
  return keys;
}

export function computeManualReorderUpdates(items, draggedIds, targetId, insertAfter) {
  const draggedSet = new Set(draggedIds);
  const draggedItems = items.filter(x => draggedSet.has(x.id));
  if (!draggedItems.length) return [];
  const remaining = items.filter(x => !draggedSet.has(x.id));
  const targetIdx = remaining.findIndex(x => x.id === targetId);
  if (targetIdx < 0) return [];
  const insertAt = insertAfter ? targetIdx + 1 : targetIdx;
  const desired = [...remaining.slice(0, insertAt), ...draggedItems, ...remaining.slice(insertAt)];
  if (desired.every((item, i) => item.id === items[i]?.id)) return [];

  let remainingValid = true;
  for (let i = 0; i < remaining.length; i++) {
    const k = normalizeSortOrder(remaining[i].sortOrder);
    if (!k || (i > 0 && k <= normalizeSortOrder(remaining[i - 1].sortOrder))) {
      remainingValid = false;
      break;
    }
  }

  if (remainingValid) {
    const prevKey = insertAt > 0 ? normalizeSortOrder(remaining[insertAt - 1].sortOrder) : '';
    const nextKey = insertAt < remaining.length ? normalizeSortOrder(remaining[insertAt].sortOrder) : '';
    let cursor = prevKey;
    const assigned = [];
    let ok = true;
    for (const item of draggedItems) {
      const k = generateOrderKey(cursor, nextKey);
      if (!k) { ok = false; break; }
      assigned.push({ id: item.id, sortOrder: k });
      cursor = k;
    }
    if (ok) {
      const updatesById = new Map(assigned.map(u => [u.id, u.sortOrder]));
      const simulated = desired.map(item => ({
        ...item,
        sortOrder: updatesById.has(item.id) ? updatesById.get(item.id) : normalizeSortOrder(item.sortOrder),
      }));
      const resorted = simulated.slice().sort(compareManualOrder);
      if (resorted.every((item, i) => item.id === desired[i].id)) {
        return assigned.filter(u => {
          const orig = draggedItems.find(x => x.id === u.id);
          return normalizeSortOrder(orig?.sortOrder) !== u.sortOrder;
        });
      }
    }
  }

  const keys = generateSpacedOrderKeys(desired.length);
  const updates = [];
  for (let i = 0; i < desired.length; i++) {
    if (normalizeSortOrder(desired[i].sortOrder) !== keys[i]) {
      updates.push({ id: desired[i].id, sortOrder: keys[i] });
    }
  }
  return updates;
}

export function compareManualOrder(a, b) {
  const ka = normalizeSortOrder(a?.sortOrder);
  const kb = normalizeSortOrder(b?.sortOrder);
  if (ka && kb && ka !== kb) return ka < kb ? -1 : 1;
  if (ka !== kb) return ka ? -1 : 1;
  const ca = Number(a?.createdAt || 0);
  const cb = Number(b?.createdAt || 0);
  if (ca !== cb) return ca - cb;
  const nameCmp = String(a?.name || '').localeCompare(String(b?.name || ''), 'ru');
  if (nameCmp !== 0) return nameCmp;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

export const validMetaEntityId = id =>
  typeof id === 'string' && id.length > 0 && id.length <= 100 && !/[\x00-\x1f]/.test(id);

export const validResourceName = name =>
  typeof name === 'string' && name.trim().length > 0 && name.length <= 180 && !/[\x00-\x1f]/.test(name);

export const validFolderName = name =>
  typeof name === 'string' && name.trim().length > 0 && name.length <= 100 && !/[\x00-\x1f]/.test(name);

export function checkedResMetaFile(project, file) {
  const p = file?.appProperties;
  const size = Number(file?.size);
  if (!validId(file?.id) || !file.ownedByMe || file.mimeType !== META_MIME || file.trashed ||
      file.parents?.length !== 1 || file.parents[0] !== project.folderId ||
      p?.app !== CLOUD_APP || p.kind !== RES_META_KIND || p.schema !== '1' ||
      p.projId !== project.projectId || !validMetaEntityId(p.resId) ||
      !isSha(p.metaSha) || file.sha256Checksum !== p.metaSha ||
      !Number.isSafeInteger(size) || size <= 0 || size > META_MAX_BYTES) {
    throw invalid('Метаданные ресурса в Drive не прошли проверку.');
  }
  return {
    id: file.id,
    parent: project.folderId,
    projectId: project.projectId,
    resId: p.resId,
    kind: RES_META_KIND,
    mime: META_MIME,
    sha: p.metaSha,
    parents: parentsOf(p),
    size,
  };
}

export function checkedFolderMetaFile(project, file) {
  const p = file?.appProperties;
  const size = Number(file?.size);
  if (!validId(file?.id) || !file.ownedByMe || file.mimeType !== META_MIME || file.trashed ||
      file.parents?.length !== 1 || file.parents[0] !== project.folderId ||
      p?.app !== CLOUD_APP || p.kind !== FOLDER_META_KIND || p.schema !== '1' ||
      p.projId !== project.projectId || !validMetaEntityId(p.folderId) ||
      !isSha(p.metaSha) || file.sha256Checksum !== p.metaSha ||
      !Number.isSafeInteger(size) || size <= 0 || size > META_MAX_BYTES) {
    throw invalid('Метаданные папки в Drive не прошли проверку.');
  }
  return {
    id: file.id,
    parent: project.folderId,
    projectId: project.projectId,
    folderId: p.folderId,
    kind: FOLDER_META_KIND,
    mime: META_MIME,
    sha: p.metaSha,
    parents: parentsOf(p),
    size,
  };
}

export async function listResMeta(op, projectId, resId = null) {
  if (!validId(projectId)) throw invalid();
  const q = ['trashed = false', filter('app', CLOUD_APP), filter('kind', RES_META_KIND), filter('projId', projectId)];
  if (resId) q.push(filter('resId', resId));
  const groups = new Map();
  await pages(op, { q: q.join(' and '), pageSize: 1000 }, files => {
    for (const f of files) {
      const p = f.appProperties;
      if (f.trashed || p?.app !== CLOUD_APP || p.kind !== RES_META_KIND ||
          p.projId !== projectId || !validMetaEntityId(p.resId) || (resId && p.resId !== resId)) continue;
      if (!groups.has(p.resId)) groups.set(p.resId, new Map());
      groups.get(p.resId).set(f.id, f);
    }
  });
  return groups;
}

export async function listFolderMeta(op, projectId, folderId = null) {
  if (!validId(projectId)) throw invalid();
  const q = ['trashed = false', filter('app', CLOUD_APP), filter('kind', FOLDER_META_KIND), filter('projId', projectId)];
  if (folderId) q.push(filter('folderId', folderId));
  const groups = new Map();
  await pages(op, { q: q.join(' and '), pageSize: 1000 }, files => {
    for (const f of files) {
      const p = f.appProperties;
      if (f.trashed || p?.app !== CLOUD_APP || p.kind !== FOLDER_META_KIND ||
          p.projId !== projectId || !validMetaEntityId(p.folderId) || (folderId && p.folderId !== folderId)) continue;
      if (!groups.has(p.folderId)) groups.set(p.folderId, new Map());
      groups.get(p.folderId).set(f.id, f);
    }
  });
  return groups;
}

export function resolveDagHeads(filesMap, checkFn) {
  const graph = new Map();
  const heads = new Set();
  const checked = new Map();
  for (const file of filesMap?.values() || []) {
    const c = checkFn(file);
    checked.set(file.id, c);
    graph.set(file.id, c.parents);
    heads.add(file.id);
  }
  for (const ids of graph.values()) {
    for (const id of ids) {
      if (!graph.has(id)) throw invalid('Неполная цепочка метаданных в Drive.');
      heads.delete(id);
    }
  }
  const done = new Set();
  const path = new Set();
  const stack = [...heads];
  while (stack.length) {
    const id = stack.at(-1);
    if (done.has(id)) { stack.pop(); continue; }
    if (path.has(id)) { done.add(id); path.delete(id); stack.pop(); continue; }
    path.add(id);
    for (const p of graph.get(id) || []) {
      if (path.has(p)) throw invalid('Цикл в метаданных Drive.');
      stack.push(p);
    }
  }
  if (done.size !== graph.size || heads.size > 8) throw invalid('Повреждён граф метаданных Drive.');
  return { headIds: [...heads].sort(), checked };
}

export async function readResMetaNodes(op, project, resId, filesMap, cachedNodes = new Map()) {
  const { headIds, checked } = resolveDagHeads(filesMap, f => checkedResMetaFile(project, f));
  const nodes = new Map();
  // Read heads and ancestors needed for LCA (cached nodes avoid extra GETs)
  const queue = [...headIds];
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    const meta = checked.get(id);
    const cached = cachedNodes.get(id);
    if (cached && cached.sha === meta.sha && sameJson(cached.parents, meta.parents)) {
      nodes.set(id, cached);
      for (const p of cached.parents) queue.push(p);
      continue;
    }
    const bytes = await downloadMedia(op, id, meta.size, META_MAX_BYTES);
    if (sha256Hex(bytes) !== meta.sha) throw invalid('Контрольная сумма метаданных ресурса не совпадает.');
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (data.schema !== 1 || data.projectId !== project.projectId || data.resId !== resId ||
        !sameJson(data.parents || [], meta.parents) || !isSha(data.assetSha) ||
        !validResourceName(data.name) || typeof data.deleted !== 'boolean') {
      throw invalid('Некорректный формат метаданных ресурса.');
    }
    const node = {
      id,
      sha: meta.sha,
      parents: data.parents || [],
      projectId: data.projectId,
      resId: data.resId,
      name: data.name,
      folderId: data.folderId || '',
      sortOrder: normalizeSortOrder(data.sortOrder),
      assetSha: data.assetSha,
      blobFileId: data.blobFileId || '',
      thumbId: data.thumbId || '',
      thumbSha: data.thumbSha || '',
      mime: data.mime || 'image/webp',
      size: Number(data.size || 0),
      width: Number(data.width || 0),
      height: Number(data.height || 0),
      deleted: !!data.deleted,
      createdAt: Number(data.createdAt || 0),
      updatedAt: Number(data.updatedAt || 0),
    };
    nodes.set(id, node);
    for (const p of node.parents) queue.push(p);
  }
  return { headIds, nodes };
}

export async function readFolderMetaNodes(op, project, folderId, filesMap, cachedNodes = new Map()) {
  const { headIds, checked } = resolveDagHeads(filesMap, f => checkedFolderMetaFile(project, f));
  const nodes = new Map();
  const queue = [...headIds];
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    const meta = checked.get(id);
    const cached = cachedNodes.get(id);
    if (cached && cached.sha === meta.sha && sameJson(cached.parents, meta.parents)) {
      nodes.set(id, cached);
      for (const p of cached.parents) queue.push(p);
      continue;
    }
    const bytes = await downloadMedia(op, id, meta.size, META_MAX_BYTES);
    if (sha256Hex(bytes) !== meta.sha) throw invalid('Контрольная сумма метаданных папки не совпадает.');
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (data.schema !== 1 || data.projectId !== project.projectId || data.folderId !== folderId ||
        !sameJson(data.parents || [], meta.parents) || !validFolderName(data.name) ||
        typeof data.deleted !== 'boolean') {
      throw invalid('Некорректный формат метаданных папки.');
    }
    const node = {
      id,
      sha: meta.sha,
      parents: data.parents || [],
      projectId: data.projectId,
      folderId: data.folderId,
      name: data.name,
      parentId: data.parentId || '',
      sortOrder: normalizeSortOrder(data.sortOrder),
      deleted: !!data.deleted,
      createdAt: Number(data.createdAt || 0),
      updatedAt: Number(data.updatedAt || 0),
    };
    nodes.set(id, node);
    for (const p of node.parents) queue.push(p);
  }
  return { headIds, nodes };
}

export function findLowestCommonAncestor(nodes, headIds) {
  if (!headIds.length) return null;
  if (headIds.length === 1) return nodes.get(headIds[0]) || null;
  const ancestorsOf = startId => {
    const set = new Set();
    const stack = [startId];
    while (stack.length) {
      const id = stack.pop();
      if (set.has(id) || !nodes.has(id)) continue;
      set.add(id);
      for (const p of nodes.get(id).parents || []) stack.push(p);
    }
    return set;
  };
  const sets = headIds.map(ancestorsOf);
  const common = [...sets[0]].filter(id => sets.every(s => s.has(id)));
  if (!common.length) return null;
  const commonSet = new Set(common);
  // A lowest common ancestor has no child inside `commonSet`
  const hasChildInCommon = new Set();
  for (const id of common) {
    for (const p of nodes.get(id)?.parents || []) {
      if (commonSet.has(p)) hasChildInCommon.add(p);
    }
  }
  const lowest = common.filter(id => !hasChildInCommon.has(id)).sort();
  return nodes.get(lowest[0]) || null;
}

function mergeField(headValues, baseValue, serialize = v => String(v ?? '')) {
  const unique = new Map();
  for (const v of headValues) unique.set(serialize(v), v);
  if (unique.size === 1) return { resolved: true, value: headValues[0] };
  if (baseValue !== undefined) {
    const baseKey = serialize(baseValue);
    const changed = [...unique.entries()].filter(([k]) => k !== baseKey);
    if (changed.length === 1) return { resolved: true, value: changed[0][1] };
  }
  return { resolved: false, values: [...unique.values()] };
}

function mergeSortOrder(versions, baseValue) {
  const merged = mergeField(versions.map(v => normalizeSortOrder(v.sortOrder)), baseValue !== undefined ? normalizeSortOrder(baseValue) : undefined);
  if (merged.resolved) return merged.value;
  // Concurrent sortOrder edits resolve deterministically via LWW (never raise conflict).
  const ordered = versions.slice().sort((a, b) => {
    const dt = Number(b.updatedAt || 0) - Number(a.updatedAt || 0);
    if (dt !== 0) return dt;
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
  return normalizeSortOrder(ordered[0]?.sortOrder);
}

export function reconcileResourceMeta(nodes, headIds, baseMeta = null) {
  if (!headIds.length) {
    return { headIds: [], meta: null, conflict: null, merged: false };
  }
  if (headIds.length === 1) {
    return { headIds, meta: nodes.get(headIds[0]), conflict: null, merged: false };
  }
  const versions = headIds.map(id => nodes.get(id)).filter(Boolean);
  const base = findLowestCommonAncestor(nodes, headIds) || baseMeta || undefined;

  const delMerge = mergeField(versions.map(v => !!v.deleted), base ? !!base.deleted : undefined);
  const nameMerge = mergeField(versions.map(v => v.name), base?.name);
  const folderMerge = mergeField(versions.map(v => v.folderId || ''), base ? (base.folderId || '') : undefined);
  const contentKey = v => JSON.stringify([v.assetSha, v.size]);
  const contentMerge = mergeField(
    versions.map(v => ({
      assetSha: v.assetSha,
      blobFileId: v.blobFileId,
      thumbId: v.thumbId,
      thumbSha: v.thumbSha,
      mime: v.mime,
      size: v.size,
      width: v.width,
      height: v.height,
    })),
    base ? {
      assetSha: base.assetSha,
      blobFileId: base.blobFileId,
      thumbId: base.thumbId,
      thumbSha: base.thumbSha,
      mime: base.mime,
      size: base.size,
      width: base.width,
      height: base.height,
    } : undefined,
    contentKey,
  );

  // Check delete vs edit/move conflict explicitly
  const someDeleted = versions.some(v => v.deleted);
  const someAlive = versions.some(v => !v.deleted);
  if (someDeleted && someAlive) {
    const alive = versions.filter(v => !v.deleted);
    const editedWhileDeleted = !base || base.deleted ||
      alive.some(v => v.name !== base.name || (v.folderId || '') !== (base.folderId || '') || v.assetSha !== base.assetSha);
    if (editedWhileDeleted) {
      return {
        headIds,
        meta: alive[0],
        merged: false,
        conflict: {
          kind: 'delete-vs-edit',
          headIds,
          versions,
          fields: ['deleted'],
        },
      };
    }
  }

  const conflictFields = [];
  if (!delMerge.resolved) conflictFields.push('deleted');
  if (!nameMerge.resolved) conflictFields.push('name');
  if (!folderMerge.resolved) conflictFields.push('folderId');
  if (!contentMerge.resolved) conflictFields.push('content');

  if (conflictFields.length) {
    return {
      headIds,
      meta: versions[0],
      merged: false,
      conflict: {
        kind: conflictFields.includes('content')
          ? 'concurrent-content'
          : conflictFields.includes('name') ? 'concurrent-rename' : 'concurrent-move',
        headIds,
        versions,
        fields: conflictFields,
      },
    };
  }

  const content = contentMerge.value;
  const sortOrder = mergeSortOrder(versions, base ? base.sortOrder : undefined);
  return {
    headIds,
    merged: true,
    conflict: null,
    meta: {
      ...versions[0],
      name: nameMerge.value,
      folderId: folderMerge.value,
      sortOrder,
      deleted: delMerge.value,
      assetSha: content.assetSha,
      blobFileId: content.blobFileId,
      thumbId: content.thumbId,
      thumbSha: content.thumbSha,
      mime: content.mime,
      size: content.size,
      width: content.width,
      height: content.height,
      parents: headIds,
      updatedAt: Math.max(...versions.map(v => Number(v.updatedAt || 0))),
    },
  };
}

export function reconcileFolderMeta(nodes, headIds, baseMeta = null) {
  if (!headIds.length) {
    return { headIds: [], meta: null, conflict: null, merged: false };
  }
  if (headIds.length === 1) {
    return { headIds, meta: nodes.get(headIds[0]), conflict: null, merged: false };
  }
  const versions = headIds.map(id => nodes.get(id)).filter(Boolean);
  const base = findLowestCommonAncestor(nodes, headIds) || baseMeta || undefined;

  const delMerge = mergeField(versions.map(v => !!v.deleted), base ? !!base.deleted : undefined);
  const nameMerge = mergeField(versions.map(v => v.name), base?.name);
  const parentMerge = mergeField(versions.map(v => v.parentId || ''), base ? (base.parentId || '') : undefined);

  const someDeleted = versions.some(v => v.deleted);
  const someAlive = versions.some(v => !v.deleted);
  if (someDeleted && someAlive) {
    const alive = versions.filter(v => !v.deleted);
    const edited = !base || base.deleted ||
      alive.some(v => v.name !== base.name || (v.parentId || '') !== (base.parentId || ''));
    if (edited) {
      return {
        headIds,
        meta: alive[0],
        merged: false,
        conflict: { kind: 'delete-vs-edit', headIds, versions, fields: ['deleted'] },
      };
    }
  }

  const conflictFields = [];
  if (!delMerge.resolved) conflictFields.push('deleted');
  if (!nameMerge.resolved) conflictFields.push('name');
  if (!parentMerge.resolved) conflictFields.push('parentId');

  if (conflictFields.length) {
    return {
      headIds,
      meta: versions[0],
      merged: false,
      conflict: {
        kind: conflictFields.includes('name') ? 'concurrent-rename' : 'concurrent-move',
        headIds,
        versions,
        fields: conflictFields,
      },
    };
  }

  const sortOrder = mergeSortOrder(versions, base ? base.sortOrder : undefined);
  return {
    headIds,
    merged: true,
    conflict: null,
    meta: {
      ...versions[0],
      name: nameMerge.value,
      parentId: parentMerge.value,
      sortOrder,
      deleted: delMerge.value,
      parents: headIds,
      updatedAt: Math.max(...versions.map(v => Number(v.updatedAt || 0))),
    },
  };
}

export async function publishResMeta(op, project, payload, { id, parents = [] }) {
  if (!validId(id) || !validId(project?.folderId) || !validId(project?.projectId)) {
    throw invalid('Неверные параметры публикации метаданных ресурса.');
  }
  const clean = {
    schema: 1,
    projectId: project.projectId,
    resId: payload.resId,
    parents,
    name: String(payload.name || '').trim().slice(0, 180),
    folderId: payload.folderId || '',
    ...(normalizeSortOrder(payload.sortOrder) ? { sortOrder: normalizeSortOrder(payload.sortOrder) } : {}),
    assetSha: payload.assetSha,
    blobFileId: payload.blobFileId || '',
    thumbId: payload.thumbId || '',
    thumbSha: payload.thumbSha || '',
    mime: payload.mime || 'image/webp',
    size: Number(payload.size || 0),
    width: Number(payload.width || 0),
    height: Number(payload.height || 0),
    deleted: !!payload.deleted,
    createdAt: Number(payload.createdAt || Date.now()),
    updatedAt: Number(payload.updatedAt || Date.now()),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(clean));
  if (bytes.byteLength > META_MAX_BYTES) throw invalid('Метаданные ресурса превышают 4 КБ.');
  const metaSha = sha256Hex(bytes);
  const props = {
    app: CLOUD_APP,
    kind: RES_META_KIND,
    schema: '1',
    projId: project.projectId,
    resId: clean.resId,
    metaSha,
  };
  parents.slice(0, 8).forEach((pid, i) => { props['parent' + i] = pid; });
  const file = await resumableUpload(op, bytes, {
    id,
    name: `res-meta__${clean.resId}__${id}.json`,
    mimeType: META_MIME,
    parents: [project.folderId],
    appProperties: assertAppPropertiesBudget(props),
  }, { maxBytes: META_MAX_BYTES });
  return { ...clean, id: file.id || id, sha: metaSha };
}

export async function publishFolderMeta(op, project, payload, { id, parents = [] }) {
  if (!validId(id) || !validId(project?.folderId) || !validId(project?.projectId)) {
    throw invalid('Неверные параметры публикации метаданных папки.');
  }
  const clean = {
    schema: 1,
    projectId: project.projectId,
    folderId: payload.folderId,
    parents,
    name: String(payload.name || '').trim().slice(0, 100),
    parentId: payload.parentId || '',
    ...(normalizeSortOrder(payload.sortOrder) ? { sortOrder: normalizeSortOrder(payload.sortOrder) } : {}),
    deleted: !!payload.deleted,
    createdAt: Number(payload.createdAt || Date.now()),
    updatedAt: Number(payload.updatedAt || Date.now()),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(clean));
  if (bytes.byteLength > META_MAX_BYTES) throw invalid('Метаданные папки превышают 4 КБ.');
  const metaSha = sha256Hex(bytes);
  const props = {
    app: CLOUD_APP,
    kind: FOLDER_META_KIND,
    schema: '1',
    projId: project.projectId,
    folderId: clean.folderId,
    metaSha,
  };
  parents.slice(0, 8).forEach((pid, i) => { props['parent' + i] = pid; });
  const file = await resumableUpload(op, bytes, {
    id,
    name: `folder-meta__${clean.folderId}__${id}.json`,
    mimeType: META_MIME,
    parents: [project.folderId],
    appProperties: assertAppPropertiesBudget(props),
  }, { maxBytes: META_MAX_BYTES });
  return { ...clean, id: file.id || id, sha: metaSha };
}

export function wouldCreateFolderCycle(folders, folderId, targetParentId) {
  if (!targetParentId) return false;
  if (folderId === targetParentId) return true;
  const byId = new Map(folders.filter(f => !f.deleted).map(f => [f.id, f]));
  const seen = new Set([folderId]);
  let cur = targetParentId;
  while (cur) {
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = byId.get(cur)?.parentId || '';
  }
  return false;
}

// Preserves all folders and resources on concurrent parent deletion or cycle:
// affected items are surfaced safely at root with an explicit warning flag instead of being dropped.
export function validateAndNormalizeFolderTree(folders, resources) {
  const byId = new Map();
  for (const f of folders) {
    if (f && !f.deleted) byId.set(f.id, { ...f });
  }
  const normalizedFolders = [];
  for (const f of byId.values()) {
    let cur = f.parentId || '';
    const seen = new Set([f.id]);
    let cycle = false;
    let missingParent = false;
    while (cur) {
      if (seen.has(cur)) { cycle = true; break; }
      const parent = byId.get(cur);
      if (!parent) { missingParent = true; break; }
      seen.add(cur);
      cur = parent.parentId || '';
    }
    const effectiveParentId = (cycle || missingParent || !f.parentId || !byId.has(f.parentId)) ? '' : f.parentId;
    normalizedFolders.push({
      ...f,
      effectiveParentId,
      treeIssue: cycle ? 'cycle' : missingParent ? 'missing-parent' : '',
    });
  }
  const normalizedResources = (resources || []).map(r => {
    if (!r || r.deleted) return r;
    const missingFolder = !!(r.folderId && !byId.has(r.folderId));
    return {
      ...r,
      effectiveFolderId: missingFolder ? '' : (r.folderId || ''),
      treeIssue: missingFolder ? 'missing-folder' : '',
    };
  });
  return { folders: normalizedFolders, resources: normalizedResources };
}

export function buildUnifiedResourceView({
  projectId,
  localProject = null,
  cloudFolders = new Map(),
  cloudResources = new Map(),
  cachedAssetShas = new Set(),
  optOutIds = new Set(),
}) {
  const localFolders = new Map((localProject?.resourceFolders || []).map(f => [f.id, f]));
  const localAssets = new Map((localProject?.resources || []).map(a => [a.id, a]));

  const folderIds = new Set([...localFolders.keys(), ...cloudFolders.keys()]);
  const rawFolders = [];
  for (const id of folderIds) {
    const local = localFolders.get(id) || null;
    const cloud = cloudFolders.get(id) || null;
    const meta = cloud?.meta || null;
    if (meta?.deleted && !local) continue;
    const deletedCloud = !!meta?.deleted;
    const name = local?.name || meta?.name || 'Папка';
    const parentId = local ? (local.parentId || '') : (meta?.parentId || '');
    const status = cloud?.conflict ? 'conflict'
      : cloud?.error ? 'error'
      : cloud?.pending ? 'pending'
      : (local && meta && !deletedCloud) ? 'both'
      : (meta && !deletedCloud) ? 'cloud' : 'local';
    rawFolders.push({
      id,
      projectId,
      name,
      parentId,
      sortOrder: normalizeSortOrder(meta?.sortOrder || local?.sortOrder),
      local,
      cloud: meta && !deletedCloud ? meta : null,
      cloudState: cloud || null,
      status,
      conflict: cloud?.conflict || null,
      error: cloud?.error || '',
      createdAt: Number(local?.createdAt || meta?.createdAt || 0),
      updatedAt: Number(meta?.updatedAt || local?.createdAt || 0),
      deleted: false,
    });
  }

  const resIds = new Set([...localAssets.keys(), ...cloudResources.keys()]);
  const rawResources = [];
  for (const id of resIds) {
    const local = localAssets.get(id) || null;
    const cloud = cloudResources.get(id) || null;
    const meta = cloud?.meta || null;
    if (meta?.deleted && !local) continue;
    const hasRemote = !!(meta && !meta.deleted);
    const hasCached = !!(hasRemote && cachedAssetShas.has(meta.assetSha));
    const pinned = !!(cloud?.pinned);
    const optedOut = optOutIds.has(id);
    const status = cloud?.conflict ? 'conflict'
      : cloud?.error ? 'error'
      : cloud?.busy ? 'busy'
      : cloud?.pending ? 'pending'
      : (local && hasRemote) ? 'both'
      : hasRemote ? (pinned ? 'pinned' : hasCached ? 'cached' : 'cloud')
      : 'local';
    rawResources.push({
      id,
      projectId,
      name: local?.name || meta?.name || 'Ресурс',
      folderId: local ? (local.folderId || '') : (meta?.folderId || ''),
      sortOrder: normalizeSortOrder(meta?.sortOrder || local?.sortOrder),
      assetSha: meta?.assetSha || cloud?.localSha || '',
      blobFileId: meta?.blobFileId || '',
      thumbId: meta?.thumbId || '',
      thumbSha: meta?.thumbSha || '',
      mime: meta?.mime || '',
      size: Number(meta?.size || cloud?.localSize || 0),
      width: Number(local?.width || meta?.width || 0),
      height: Number(local?.height || meta?.height || 0),
      local,
      cloud: hasRemote ? meta : null,
      cloudState: cloud || null,
      pinned,
      hasCached,
      optedOut,
      status,
      conflict: cloud?.conflict || null,
      error: cloud?.error || '',
      createdAt: Number(local?.createdAt || meta?.createdAt || 0),
      updatedAt: Number(meta?.updatedAt || local?.createdAt || 0),
      deleted: false,
    });
  }

  return validateAndNormalizeFolderTree(rawFolders, rawResources);
}
