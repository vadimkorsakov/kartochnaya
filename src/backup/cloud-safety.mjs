import { runStoreTransaction } from '../storage/indexeddb.mjs';

export const CLOUD_STORES = Object.freeze([
  'cloud_projects',
  'cloud_catalog',
  'cloud_thumbs',
  'cloud_docs',
  'cloud_fonts',
]);

export const WORKSPACE_PREF_KEY = 'kartochnaya-drive-workspace-v1';

const BLOCKER_TAGS = Object.freeze({
  draft: ['cloud_draft', 'Несинхронизированный облачный черновик (может быть единственной копией)'],
  outbox: ['cloud_outbox', 'Неотправленный пакет документа (outbox)'],
  removal: ['cloud_removal', 'Незавершённое или частичное удаление в Google Drive'],
  restore: ['cloud_restore', 'Незавершённое восстановление исторической версии'],
  resolution: ['cloud_resolution', 'Незавершённое разрешение конфликта версий'],
  'history-copy': ['cloud_history_copy', 'Незавершённое копирование исторической версии'],
  folders: ['cloud_folders_allocation', 'Незавершённое создание папок проекта в Drive'],
});

const CONTROL_TAGS = new Set([
  'state',
  'project',
  'title',
  'rev-meta',
  'res-state',
  'folder-state',
  'font-state',
  'asset-blob-meta',
]);

const PURE_CACHE_TAGS = new Set([
  'history-cache',
  'asset-blob-index',
  'font-blob-index',
  'resource-roots',
  'dedup-stats',
  'changes',
  'historic-title',
  'res-meta',
  'folder-meta',
  'font-meta',
  'local',
  'res-local-optout',
  'font-local-optout',
]);

const BLOCKER_LABELS = Object.freeze({
  cloud_draft: 'облачные черновики',
  cloud_outbox: 'очередь отправки документов (outbox)',
  first_upload_receipt: 'неподтверждённые первые загрузки',
  cloud_removal: 'незавершённые удаления в Drive',
  cloud_restore: 'незавершённые восстановления версий',
  cloud_resolution: 'незавершённые разрешения конфликтов',
  cloud_history_copy: 'незавершённое копирование истории',
  cloud_folders_allocation: 'незавершённое создание папок',
  unsynced_doc_state: 'несинхронизированные состояния/конфликты документов',
  pending_project_creation: 'незавершённое создание облачного проекта',
  pending_project_meta: 'неотправленные изменения метаданных проекта',
  pending_title: 'неотправленные/конфликтные названия документов',
  pending_rev_meta: 'неотправленные метаданные ревизий',
  pending_resource: 'неотправленные/конфликтные ресурсы',
  pending_folder: 'неотправленные/конфликтные папки ресурсов',
  pending_font: 'неотправленные/конфликтные шрифты',
  unverified_asset_blob: 'неподтверждённые локальные байты ресурсов',
  unverified_cloud_font: 'неподтверждённые локальные байты шрифтов',
  unknown_cloud_record: 'неизвестные служебные записи cloud_docs',
});

export function existingCloudStores(db) {
  if (!db?.objectStoreNames) return [];
  const names = db.objectStoreNames;
  const has = typeof names.contains === 'function'
    ? name => names.contains(name)
    : name => Array.from(names).includes(name);
  return CLOUD_STORES.filter(has);
}

const encodeKey = value => {
  try { return JSON.stringify(value); } catch { return String(value); }
};

function makeBlocker(kind, reason, keyParts = []) {
  const [clientId = '', accountId = '', projectId = '', docId = '', revisionId = ''] = keyParts;
  return {
    safe: false,
    kind,
    reason,
    clientId,
    accountId,
    projectId,
    docId,
    revisionId,
  };
}

function makeSafe(category, keyParts = [], meta = null) {
  const [clientId = '', accountId = '', projectId = '', docId = '', revisionId = ''] = keyParts;
  return {
    safe: true,
    category,
    clientId,
    accountId,
    projectId,
    docId,
    revisionId,
    ...(meta && { meta }),
  };
}

function controlDigest(value) {
  if (!value || typeof value !== 'object') return null;
  const v = value.value ?? value;
  const picked = {};
  for (const field of [
    'generation', 'digest', 'dirty', 'pending', 'flight', 'conflict', 'error',
    'linked', 'pinned', 'verified', 'byteLength', 'fileId', 'confirmed', 'version',
    'epoch', 'sha256', 'assetSha', 'fontSha', 'lastAccessedAt', 'deleted',
  ]) {
    if (v[field] !== undefined) picked[field] = v[field];
  }
  if (value.pending !== undefined && picked.pending === undefined) picked.pending = value.pending;
  if (value.confirmed !== undefined && picked.confirmed === undefined) picked.confirmed = value.confirmed;
  if (value.verified !== undefined && picked.verified === undefined) picked.verified = value.verified;
  if (v.base?.revisionId !== undefined) picked.baseRev = v.base.revisionId;
  if (v.meta?.deleted !== undefined) picked.metaDeleted = v.meta.deleted;
  if (v.meta?.assetSha !== undefined) picked.metaAssetSha = v.meta.assetSha;
  if (v.meta?.fontSha !== undefined) picked.metaFontSha = v.meta.fontSha;
  if (v.meta?.headId !== undefined) picked.metaHeadId = v.meta.headId;
  if (Array.isArray(v.headIds)) picked.headIds = v.headIds;
  return picked;
}

export function classifyCloudDocKey(key, record = undefined) {
  if (!Array.isArray(key) || key.length < 5) {
    return makeBlocker('unknown_cloud_record', 'Некорректный ключ записи cloud_docs', Array.isArray(key) ? key : []);
  }
  const [, , , docId, revisionId] = key;
  if (typeof docId === 'string') {
    if (revisionId === '') {
      if (record === undefined) return { needsValue: true };
      if (!record?.confirmed) {
        return makeBlocker('first_upload_receipt', 'Неподтверждённая квитанция первой загрузки документа', key);
      }
      return makeSafe('clean-state', key, { confirmed: record.confirmed });
    }
    return makeSafe('cache', key);
  }
  if (!Array.isArray(docId) || typeof docId[0] !== 'string') {
    return makeBlocker('unknown_cloud_record', 'Неизвестный формат ключа cloud_docs', key);
  }
  const tag = docId[0];
  if (Object.hasOwn(BLOCKER_TAGS, tag)) {
    const [kind, reason] = BLOCKER_TAGS[tag];
    return makeBlocker(kind, reason, key);
  }
  if (tag === 'asset-blob') {
    if (record === undefined) return { needsValue: true };
    const v = record?.value;
    const bytes = v?.bytes;
    const len = bytes ? (bytes.size ?? bytes.byteLength) : -1;
    if (!v || !v.verified || !(len > 0) || (v.byteLength != null && v.byteLength !== len)) {
      return makeBlocker('unverified_asset_blob', 'Локальные байты ресурса не подтверждены для восстановления из Drive', key);
    }
    return makeSafe('cache', key, { byteLength: len, fileId: v.fileId || '', verified: true });
  }
  if (CONTROL_TAGS.has(tag)) {
    if (record === undefined) return { needsValue: true };
    const val = record?.value;
    if (tag === 'state') {
      if (val && (val.dirty || val.pending || val.conflict || val.error)) {
        return makeBlocker('unsynced_doc_state', 'Есть несинхронизированные изменения, конфликт или ошибка документа', key);
      }
      return makeSafe('clean-state', key, controlDigest(record));
    }
    if (tag === 'project') {
      if (record?.pending) {
        return makeBlocker('pending_project_meta', 'Есть неотправленные изменения названия/обложки проекта', key);
      }
      return makeSafe('clean-state', key, controlDigest(record));
    }
    if (tag === 'title') {
      if (val && (val.pending || val.flight || val.conflict)) {
        return makeBlocker('pending_title', 'Есть неотправленное или конфликтное название документа', key);
      }
      return makeSafe('clean-state', key, controlDigest(record));
    }
    if (tag === 'rev-meta') {
      if (val && (val.pending || val.flight)) {
        return makeBlocker('pending_rev_meta', 'Есть неотправленные метаданные ревизии', key);
      }
      return makeSafe('clean-state', key, controlDigest(record));
    }
    if (tag === 'res-state') {
      if (val && (val.pending || val.flight || val.conflict)) {
        return makeBlocker('pending_resource', 'Есть неотправленный или конфликтный ресурс проекта', key);
      }
      return makeSafe('clean-state', key, controlDigest(record));
    }
    if (tag === 'folder-state') {
      if (val && (val.pending || val.flight || val.conflict)) {
        return makeBlocker('pending_folder', 'Есть неотправленная или конфликтная папка ресурсов', key);
      }
      return makeSafe('clean-state', key, controlDigest(record));
    }
    if (tag === 'font-state') {
      if (val && (val.pending || val.flight || val.conflict)) {
        return makeBlocker('pending_font', 'Есть неотправленный или конфликтный шрифт', key);
      }
      return makeSafe('clean-state', key, controlDigest(record));
    }
    if (tag === 'asset-blob-meta') {
      const len = Number(val?.byteLength);
      if (!val || !val.verified || !Number.isSafeInteger(len) || len <= 0) {
        return makeBlocker('unverified_asset_blob', 'Локальные метаданные кэша ресурса не подтверждены', key);
      }
      return makeSafe('cache', key, { byteLength: len, fileId: val.fileId || '', verified: true });
    }
  }
  if (PURE_CACHE_TAGS.has(tag)) {
    return makeSafe('cache', key);
  }
  return makeBlocker('unknown_cloud_record', `Неизвестный тип служебной записи cloud_docs: ${tag}`, key);
}

export function formatCloudBlockers(blockers = []) {
  if (!blockers.length) return '';
  const counts = new Map();
  for (const b of blockers) {
    counts.set(b.kind, (counts.get(b.kind) || 0) + 1);
  }
  const parts = [];
  for (const [kind, count] of counts) {
    parts.push(`${BLOCKER_LABELS[kind] || kind}: ${count}`);
  }
  return parts.join(', ');
}

export function inspectCloudStoresInTx(storeFn, cloudStores, onDone) {
  if (!cloudStores.length) {
    onDone({
      blockers: [],
      counts: {
        cloudProjects: 0,
        cloudCatalog: 0,
        cloudThumbs: 0,
        cloudDocs: 0,
        cloudFonts: 0,
        recoverableTotal: 0,
        blockerTotal: 0,
      },
      accounts: [],
      hasCloudData: false,
      fingerprint: 'no-cloud-stores',
    });
    return;
  }

  const blockers = [];
  const accountSet = new Set();
  const trackAccount = key => {
    if (Array.isArray(key) && key.length >= 2 && key[0] && key[1]) {
      accountSet.add(JSON.stringify([key[0], key[1]]));
    }
  };
  const counts = {
    cloudProjects: 0,
    cloudCatalog: 0,
    cloudThumbs: 0,
    cloudDocs: 0,
    cloudFonts: 0,
    recoverableTotal: 0,
    blockerTotal: 0,
  };
  const fpParts = {
    projects: [],
    catalog: [],
    thumbs: [],
    fonts: [],
    docKeys: [],
    docControls: [],
  };

  let pending = 0;
  let startedAll = false;
  const finish = () => {
    if (!startedAll || pending > 0) return;
    counts.blockerTotal = blockers.length;
    const total = counts.cloudProjects + counts.cloudCatalog + counts.cloudThumbs + counts.cloudDocs + counts.cloudFonts;
    counts.recoverableTotal = Math.max(0, total - counts.blockerTotal);
    const accounts = [...accountSet].sort().map(s => JSON.parse(s));
    const fingerprint = JSON.stringify({
      p: fpParts.projects,
      c: fpParts.catalog,
      t: fpParts.thumbs,
      f: fpParts.fonts,
      dk: fpParts.docKeys,
      dc: fpParts.docControls,
    });
    onDone({
      blockers,
      counts,
      accounts,
      hasCloudData: total > 0,
      fingerprint,
    });
  };
  const dec = () => { pending--; finish(); };

  if (cloudStores.includes('cloud_projects')) {
    pending++;
    const req = storeFn('cloud_projects').getAll();
    req.onsuccess = () => {
      const rows = req.result || [];
      counts.cloudProjects = rows.length;
      for (const row of rows) {
        const key = [row.clientId, row.accountId, row.projectId];
        trackAccount(key);
        fpParts.projects.push([row.clientId, row.accountId, row.projectId, row.metaId || '', !!row.retired, !!row.missingRemote]);
        if (!row.projectId) {
          blockers.push(makeBlocker('pending_project_creation', 'Незавершённое создание проекта в Google Drive', [row.clientId, row.accountId, '', '', '']));
        }
      }
      dec();
    };
  }

  if (cloudStores.includes('cloud_catalog')) {
    pending++;
    const req = storeFn('cloud_catalog').getAllKeys();
    req.onsuccess = () => {
      const keys = req.result || [];
      counts.cloudCatalog = keys.length;
      for (const key of keys) {
        trackAccount(key);
        fpParts.catalog.push(encodeKey(key));
      }
      dec();
    };
  }

  if (cloudStores.includes('cloud_thumbs')) {
    pending++;
    const req = storeFn('cloud_thumbs').getAllKeys();
    req.onsuccess = () => {
      const keys = req.result || [];
      counts.cloudThumbs = keys.length;
      for (const key of keys) {
        trackAccount(key);
        fpParts.thumbs.push(encodeKey(key));
      }
      dec();
    };
  }

  if (cloudStores.includes('cloud_fonts')) {
    pending++;
    const table = storeFn('cloud_fonts');
    const keysReq = table.getAllKeys();
    keysReq.onsuccess = () => {
      const keys = keysReq.result || [];
      counts.cloudFonts = keys.length;
      if (!keys.length) { dec(); return; }
      for (const key of keys) {
        trackAccount(key);
        pending++;
        const recReq = table.get(key);
        recReq.onsuccess = () => {
          const rec = recReq.result;
          const bytes = rec?.bytes;
          const len = bytes ? (bytes.size ?? bytes.byteLength) : -1;
          const ok = !!(rec && rec.verified && rec.fileId && len > 0 && (rec.byteLength == null || rec.byteLength === len));
          fpParts.fonts.push([encodeKey(key), ok, rec?.fileId || '', !!rec?.pinned, len]);
          if (!ok) {
            blockers.push(makeBlocker('unverified_cloud_font', 'Локальные байты облачного шрифта не подтверждены', [key[0], key[1], ['fonts'], ['font-blob'], key[2]]));
          }
          dec();
        };
      }
      dec();
    };
  }

  if (cloudStores.includes('cloud_docs')) {
    pending++;
    const table = storeFn('cloud_docs');
    const keysReq = table.getAllKeys();
    keysReq.onsuccess = () => {
      const keys = keysReq.result || [];
      counts.cloudDocs = keys.length;
      const metaBlobKeys = new Set();
      for (const key of keys) {
        trackAccount(key);
        fpParts.docKeys.push(encodeKey(key));
        if (Array.isArray(key[3]) && key[3][0] === 'asset-blob-meta' && typeof key[3][1] === 'string') {
          metaBlobKeys.add(encodeKey([key[0], key[1], key[3][1]]));
        }
      }
      for (const key of keys) {
        const docId = key[3];
        if (Array.isArray(docId) && docId[0] === 'asset-blob' && typeof docId[1] === 'string') {
          if (metaBlobKeys.has(encodeKey([key[0], key[1], docId[1]]))) {
            continue; // Verified through companion asset-blob-meta without reading binary bytes.
          }
        }
        const initial = classifyCloudDocKey(key);
        if (initial.needsValue) {
          pending++;
          const valReq = table.get(key);
          valReq.onsuccess = () => {
            const res = classifyCloudDocKey(key, valReq.result ?? null);
            fpParts.docControls.push([encodeKey(key), controlDigest(valReq.result), res.safe]);
            if (!res.safe) blockers.push(res);
            dec();
          };
        } else if (!initial.safe) {
          blockers.push(initial);
          fpParts.docControls.push([encodeKey(key), null, false]);
        }
      }
      dec();
    };
  }

  startedAll = true;
  finish();
}

export async function inspectCloudStores(db) {
  const cloudStores = existingCloudStores(db);
  if (!cloudStores.length) {
    return {
      blockers: [],
      counts: {
        cloudProjects: 0,
        cloudCatalog: 0,
        cloudThumbs: 0,
        cloudDocs: 0,
        cloudFonts: 0,
        recoverableTotal: 0,
        blockerTotal: 0,
      },
      accounts: [],
      hasCloudData: false,
      fingerprint: 'no-cloud-stores',
    };
  }
  let result;
  await runStoreTransaction(db, cloudStores, 'readonly', store => {
    inspectCloudStoresInTx(store, cloudStores, value => { result = value; });
  });
  return result;
}
