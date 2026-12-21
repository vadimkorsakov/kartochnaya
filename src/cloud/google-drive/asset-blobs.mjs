import { sha256Hex } from '../../exchange/sha256.mjs';
import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { validateImage } from '../package.mjs';
import { CLOUD_APP, assertAppPropertiesBudget } from './documents.mjs';
import { listFolders } from './catalog.mjs';
import {
  FOLDER_MIME,
  createFolder,
  downloadMedia,
  generateIds,
  metadata,
  pages,
  resumableUpload,
  validId,
} from './transport.mjs';

export const MAX_ASSET_BLOB_BYTES = 32 * 1024 * 1024;
export const MAX_ASSET_THUMB_BYTES = 512 * 1024;
export const MAX_FONT_BLOB_BYTES = 16 * 1024 * 1024;

const docsStore = 'cloud_docs';
const thumbsStore = 'cloud_thumbs';
const fontsStore = 'cloud_fonts';
const prop = (k, v) => `appProperties has { key='${k}' and value='${v}' }`;
const baseQuery = `trashed = false and ${prop('app', CLOUD_APP)}`;
const range = prefix => IDBKeyRange.bound(prefix, [...prefix, []], false, true);
const isSha = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

const MIME_TO_EXT = new Map([
  ['image/webp', 'webp'],
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/jpg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/svg+xml', 'svg'],
  ['font/woff2', 'woff2'],
  ['font/woff', 'woff'],
  ['font/ttf', 'ttf'],
  ['font/otf', 'otf'],
  ['application/font-woff2', 'woff2'],
  ['application/font-woff', 'woff'],
  ['application/x-font-woff', 'woff'],
  ['application/x-font-woff2', 'woff2'],
  ['application/x-font-ttf', 'ttf'],
  ['application/x-font-truetype', 'ttf'],
  ['application/x-font-otf', 'otf'],
  ['application/vnd.ms-opentype', 'otf'],
]);

const EXT_TO_MIME = new Map([
  ['webp', 'image/webp'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['svg', 'image/svg+xml'],
  ['woff2', 'font/woff2'],
  ['woff', 'font/woff'],
  ['ttf', 'font/ttf'],
  ['otf', 'font/otf'],
]);

export function base64ToBytes(base64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64);
  if (typeof Buffer === 'function') return new Uint8Array(Buffer.from(base64, 'base64'));
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  if (typeof Buffer === 'function') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('base64');
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function decodeDataUrl(url, maxBytes = MAX_ASSET_BLOB_BYTES) {
  if (typeof url !== 'string' || !url.startsWith('data:')) throw Error('Некорректный Data URL');
  const comma = url.indexOf(',');
  if (comma < 0) throw Error('Некорректный Data URL');
  const header = url.slice(5, comma);
  const parts = header.split(';');
  const mime = (parts[0] || 'application/octet-stream').toLowerCase();
  const isBase64 = parts.some(p => p.toLowerCase() === 'base64');
  const payload = url.slice(comma + 1);
  const bytes = isBase64
    ? base64ToBytes(payload)
    : new TextEncoder().encode(decodeURIComponent(payload));
  if (!bytes.byteLength || bytes.byteLength > maxBytes) throw Error('Размер файла превышает лимит');
  return { mime, bytes };
}

export function encodeDataUrl(bytes, mime) {
  return `data:${mime || 'application/octet-stream'};base64,${bytesToBase64(bytes)}`;
}

export function inspectFontBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12 || bytes.byteLength > MAX_FONT_BLOB_BYTES) {
    throw Error('Некорректный файл шрифта');
  }
  const sig = String.fromCharCode(...bytes.subarray(0, 4));
  const ext = new Map([
    ['wOF2', 'woff2'],
    ['wOFF', 'woff'],
    ['OTTO', 'otf'],
    ['\x00\x01\x00\x00', 'ttf'],
    ['true', 'ttf'],
  ]).get(sig);
  if (!ext) throw Error('Неподдерживаемый формат шрифта');
  return { ext, mime: EXT_TO_MIME.get(ext) };
}

export function inspectAssetBytes(bytes, mimeHint = '') {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_ASSET_BLOB_BYTES) {
    throw Error('Некорректный размер ресурса');
  }
  const hintExt = MIME_TO_EXT.get(String(mimeHint || '').toLowerCase()) || 'bin';
  if (hintExt === 'svg' || (bytes[0] === 0x3c && /<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 512))))) {
    return { ext: 'svg', mime: 'image/svg+xml' };
  }
  const actualExt = validateImage(bytes, hintExt, false);
  return { ext: actualExt, mime: EXT_TO_MIME.get(actualExt) || 'application/octet-stream' };
}

function canonicalSort(a, b) {
  const ta = String(a?.createdTime || '');
  const tb = String(b?.createdTime || '');
  if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

function pickCanonicalFolder(folders, kind, parentId) {
  const matches = folders.filter(f =>
    !f.trashed && f.ownedByMe && f.mimeType === FOLDER_MIME &&
    f.appProperties?.app === CLOUD_APP && f.appProperties?.kind === kind &&
    (!parentId || f.parents?.includes(parentId)),
  );
  if (!matches.length) return null;
  return matches.sort(canonicalSort)[0];
}

export async function readResourceRootsCache(db, scope, signal) {
  const rec = await runStoreRequest(
    db, docsStore, 'readonly',
    s => s.get([scope.clientId, scope.accountId, ['sync'], ['resource-roots'], '']),
    signal,
  );
  return rec?.value || null;
}

async function writeResourceRootsCache(db, scope, value, signal) {
  await runStoreRequest(
    db, docsStore, 'readwrite',
    s => s.put({
      clientId: scope.clientId,
      accountId: scope.accountId,
      projectId: ['sync'],
      docId: ['resource-roots'],
      revisionId: '',
      value,
    }),
    signal,
  );
  return value;
}

const inFlightRoots = new Map();
const inFlightBlobUploads = new Map();

export async function ensureResourceRoots(op, db, scope, { forceRefresh = false } = {}) {
  if (!forceRefresh && db) {
    const cached = await readResourceRootsCache(db, scope, op.signal);
    if (cached && validId(cached.cloudRootId) && validId(cached.assetsDirId) &&
        validId(cached.assetThumbsDirId) && validId(cached.fontsDirId)) {
      return cached;
    }
  }
  const key = JSON.stringify([scope.clientId, scope.accountId]);
  if (!forceRefresh && inFlightRoots.has(key)) {
    return inFlightRoots.get(key);
  }
  const work = (async () => {
    const folders = await listFolders(op);
    let cloudRoot = pickCanonicalFolder(folders, 'cloud-root', null);
    let assetsRoot = cloudRoot ? pickCanonicalFolder(folders, 'assets-root', cloudRoot.id) : null;
    let assetThumbsDir = assetsRoot ? pickCanonicalFolder(folders, 'asset-thumbs-dir', assetsRoot.id) : null;
    let fontsRoot = cloudRoot ? pickCanonicalFolder(folders, 'fonts-root', cloudRoot.id) : null;

    const missingCount = (!cloudRoot ? 1 : 0) + (!assetsRoot ? 1 : 0) + (!assetThumbsDir ? 1 : 0) + (!fontsRoot ? 1 : 0);
    if (missingCount > 0) {
      const ids = await generateIds(op, missingCount);
      let idx = 0;
      const ensure = async (existing, kind, name, parentId) => {
        if (existing) return existing;
        const appProperties = assertAppPropertiesBudget({ app: CLOUD_APP, kind });
        const created = await createFolder(op, {
          id: ids[idx++],
          name,
          ...(parentId && { parents: [parentId] }),
          appProperties,
        });
        if (created.trashed || created.mimeType !== FOLDER_MIME ||
            (parentId && !created.parents?.includes(parentId)) ||
            created.appProperties?.app !== CLOUD_APP || created.appProperties?.kind !== kind) {
          throw Error('Drive не подтвердил папку общих ресурсов');
        }
        return created;
      };
      cloudRoot = await ensure(cloudRoot, 'cloud-root', 'КАРТОЧНАЯ', null);
      assetsRoot = await ensure(assetsRoot, 'assets-root', 'Ресурсы', cloudRoot.id);
      assetThumbsDir = await ensure(assetThumbsDir, 'asset-thumbs-dir', 'Миниатюры', assetsRoot.id);
      fontsRoot = await ensure(fontsRoot, 'fonts-root', 'Шрифты', cloudRoot.id);
    }

    const roots = {
      cloudRootId: cloudRoot.id,
      assetsDirId: assetsRoot.id,
      assetThumbsDirId: assetThumbsDir.id,
      fontsDirId: fontsRoot.id,
      updatedAt: Date.now(),
    };
    if (db) await writeResourceRootsCache(db, scope, roots, op.signal);
    return roots;
  })();
  if (!forceRefresh) inFlightRoots.set(key, work);
  try {
    return await work;
  } finally {
    if (inFlightRoots.get(key) === work) inFlightRoots.delete(key);
  }
}

export async function recordDedupSaving(db, scope, bytesSaved) {
  if (!db || !(bytesSaved > 0)) return;
  const key = [scope.clientId, scope.accountId, ['sync'], ['dedup-stats'], ''];
  await runStoreTransaction(db, [docsStore], 'readwrite', access => {
    const table = access(docsStore);
    const req = table.get(key);
    req.onsuccess = () => {
      const prev = req.result?.value || { avoidedUploadBytes: 0, avoidedUploadCount: 0 };
      table.put({
        clientId: scope.clientId,
        accountId: scope.accountId,
        projectId: ['sync'],
        docId: ['dedup-stats'],
        revisionId: '',
        value: {
          avoidedUploadBytes: Number(prev.avoidedUploadBytes || 0) + bytesSaved,
          avoidedUploadCount: Number(prev.avoidedUploadCount || 0) + 1,
          updatedAt: Date.now(),
        },
      });
    };
  });
}

export async function readDedupStats(db, scope, signal) {
  const rec = await runStoreRequest(
    db, docsStore, 'readonly',
    s => s.get([scope.clientId, scope.accountId, ['sync'], ['dedup-stats'], '']),
    signal,
  );
  return rec?.value || { avoidedUploadBytes: 0, avoidedUploadCount: 0, updatedAt: 0 };
}

function checkedAssetBlobFile(file, assetsDirId, expectedSha = null, expectedSize = null) {
  const p = file?.appProperties;
  const size = Number(file?.size);
  if (!file || file.trashed || !file.ownedByMe || !validId(file.id) ||
      file.mimeType === FOLDER_MIME || file.parents?.length !== 1 || file.parents[0] !== assetsDirId ||
      p?.app !== CLOUD_APP || p.kind !== 'asset-blob' || p.schema !== '1' ||
      !isSha(p.assetSha) || file.sha256Checksum !== p.assetSha ||
      !Number.isSafeInteger(size) || size <= 0 || size > MAX_ASSET_BLOB_BYTES ||
      (expectedSha && p.assetSha !== expectedSha) ||
      (expectedSize != null && size !== expectedSize)) {
    return null;
  }
  const dimsMatch = /^(\d+)x(\d+)$/.exec(p.dims || '');
  return {
    fileId: file.id,
    sha256: p.assetSha,
    size,
    mime: file.mimeType,
    width: dimsMatch ? Number(dimsMatch[1]) : 0,
    height: dimsMatch ? Number(dimsMatch[2]) : 0,
    thumbId: validId(p.thumbId) ? p.thumbId : '',
    thumbSha: isSha(p.thumbSha) ? p.thumbSha : '',
    createdTime: file.createdTime || '',
    trashed: false,
    verifiedAt: Date.now(),
  };
}

function checkedFontBlobFile(file, fontsDirId, expectedSha = null, expectedSize = null) {
  const p = file?.appProperties;
  const size = Number(file?.size);
  if (!file || file.trashed || !file.ownedByMe || !validId(file.id) ||
      file.mimeType === FOLDER_MIME || file.parents?.length !== 1 || file.parents[0] !== fontsDirId ||
      p?.app !== CLOUD_APP || p.kind !== 'font-blob' || p.schema !== '1' ||
      !isSha(p.fontSha) || file.sha256Checksum !== p.fontSha ||
      !Number.isSafeInteger(size) || size <= 0 || size > MAX_FONT_BLOB_BYTES ||
      (expectedSha && p.fontSha !== expectedSha) ||
      (expectedSize != null && size !== expectedSize)) {
    return null;
  }
  return {
    fileId: file.id,
    sha256: p.fontSha,
    size,
    mime: file.mimeType,
    createdTime: file.createdTime || '',
    trashed: false,
    verifiedAt: Date.now(),
  };
}

export function assetBlobMetaKey(scope, sha256) {
  return [scope.clientId, scope.accountId, ['blobs'], ['asset-blob-meta', sha256], ''];
}

async function reconcileBlobIndex(db, scope, tag, verified, { sha256 = null } = {}) {
  if (!db) return;
  const idxRange = sha256
    ? IDBKeyRange.bound(
        [scope.clientId, scope.accountId, ['blobs'], [tag, sha256], ''],
        [scope.clientId, scope.accountId, ['blobs'], [tag, sha256], []],
        false,
        true,
      )
    : IDBKeyRange.bound(
        [scope.clientId, scope.accountId, ['blobs'], [tag, ''], ''],
        [scope.clientId, scope.accountId, ['blobs'], [tag, []], []],
        false,
        true,
      );
  const liveSet = new Set(verified.map(item => JSON.stringify([item.sha256, item.fileId])));
  await runStoreTransaction(db, [docsStore], 'readwrite', access => {
    const table = access(docsStore);
    const keysReq = table.getAllKeys(idxRange);
    keysReq.onsuccess = () => {
      for (const existingKey of keysReq.result || []) {
        const existingSha = existingKey[3]?.[1];
        const existingFileId = existingKey[4];
        if (!liveSet.has(JSON.stringify([existingSha, existingFileId]))) {
          table.delete(existingKey);
        }
      }
      for (const item of verified) {
        table.put({
          clientId: scope.clientId,
          accountId: scope.accountId,
          projectId: ['blobs'],
          docId: [tag, item.sha256],
          revisionId: item.fileId,
          value: item,
        });
      }
    };
  });
}

async function indexBlobCandidates(db, scope, tag, sha256, candidates) {
  if (!db || !candidates.length) return;
  await runStoreTransaction(db, [docsStore], 'readwrite', access => {
    const table = access(docsStore);
    for (const item of candidates) {
      table.put({
        clientId: scope.clientId,
        accountId: scope.accountId,
        projectId: ['blobs'],
        docId: [tag, sha256],
        revisionId: item.fileId,
        value: item,
      });
    }
  });
}

export async function listAssetBlobs(op, db, scope, { sha256 = null, forceRefreshRoots = false } = {}) {
  const roots = await ensureResourceRoots(op, db, scope, { forceRefresh: forceRefreshRoots });
  const parts = [baseQuery, prop('kind', 'asset-blob')];
  if (sha256) parts.push(prop('assetSha', sha256));
  const verified = [];
  await pages(op, { q: parts.join(' and '), pageSize: 1000 }, files => {
    for (const f of files) {
      const checked = checkedAssetBlobFile(f, roots.assetsDirId, sha256);
      if (checked) verified.push(checked);
    }
  });
  op.check?.();
  op.signal?.throwIfAborted();
  verified.sort(canonicalSort);
  if (db) {
    await reconcileBlobIndex(db, scope, 'asset-blob-index', verified, { sha256 });
  }
  return { roots, blobs: verified };
}

export async function listFontBlobs(op, db, scope, { sha256 = null, forceRefreshRoots = false } = {}) {
  const roots = await ensureResourceRoots(op, db, scope, { forceRefresh: forceRefreshRoots });
  const parts = [baseQuery, prop('kind', 'font-blob')];
  if (sha256) parts.push(prop('fontSha', sha256));
  const verified = [];
  await pages(op, { q: parts.join(' and '), pageSize: 1000 }, files => {
    for (const f of files) {
      const checked = checkedFontBlobFile(f, roots.fontsDirId, sha256);
      if (checked) verified.push(checked);
    }
  });
  op.check?.();
  op.signal?.throwIfAborted();
  verified.sort(canonicalSort);
  if (db) {
    await reconcileBlobIndex(db, scope, 'font-blob-index', verified, { sha256 });
  }
  return { roots, blobs: verified };
}

export async function reconcileSharedBlobIndexes(op, db, scope, { assets = true, fonts = true, forceRefreshRoots = false } = {}) {
  let assetCount = 0;
  let fontCount = 0;
  let refreshedRoots = false;
  if (assets) {
    const res = await listAssetBlobs(op, db, scope, { sha256: null, forceRefreshRoots });
    assetCount = res.blobs.length;
    refreshedRoots = forceRefreshRoots;
  }
  if (fonts) {
    const res = await listFontBlobs(op, db, scope, { sha256: null, forceRefreshRoots: forceRefreshRoots && !refreshedRoots });
    fontCount = res.blobs.length;
  }
  return { assetsReconciled: !!assets, fontsReconciled: !!fonts, assetCount, fontCount };
}

async function uploadAssetThumb(op, roots, thumbId, thumbBytes, thumbMime, assetSha) {
  const thumbInfo = inspectAssetBytes(thumbBytes, thumbMime);
  if (thumbBytes.byteLength > MAX_ASSET_THUMB_BYTES) throw Error('Миниатюра ресурса слишком большая');
  const thumbSha = sha256Hex(thumbBytes);
  const file = await resumableUpload(op, thumbBytes, {
    id: thumbId,
    name: `${assetSha.slice(0, 16)}__${thumbId}.${thumbInfo.ext}`,
    mimeType: thumbInfo.mime,
    parents: [roots.assetThumbsDirId],
    appProperties: assertAppPropertiesBudget({
      app: CLOUD_APP,
      kind: 'asset-thumb',
      schema: '1',
      assetSha,
      thumbSha,
    }),
  }, { maxBytes: MAX_ASSET_THUMB_BYTES });
  if (file.sha256Checksum && file.sha256Checksum !== thumbSha) {
    throw Error('SHA-256 миниатюры ресурса не совпадает');
  }
  return { thumbId, thumbSha, thumbMime: thumbInfo.mime };
}

export async function findOrUploadAssetBlob(op, db, scope, {
  bytes,
  mime = '',
  width = 0,
  height = 0,
  thumbBytes = null,
  thumbMime = 'image/webp',
  flight = null,
  onFlight = null,
}) {
  const info = inspectAssetBytes(bytes, mime);
  const sha256 = sha256Hex(bytes);
  const byteLength = bytes.byteLength;
  const uploadKey = JSON.stringify([scope.clientId, scope.accountId, 'asset', sha256]);
  if (inFlightBlobUploads.has(uploadKey)) {
    await inFlightBlobUploads.get(uploadKey).catch(() => {});
  }
  const work = (async () => {
    const { roots, blobs } = await listAssetBlobs(op, db, scope, { sha256 });
    const matching = blobs.filter(b => b.size === byteLength);

    if (matching.length) {
      const canonical = matching[0];
      let thumbId = canonical.thumbId;
      let thumbSha = canonical.thumbSha;
      if (thumbId) {
        try {
          const tm = await metadata(op, thumbId);
          if (tm.trashed || !tm.ownedByMe || tm.parents?.[0] !== roots.assetThumbsDirId ||
              (thumbSha && tm.sha256Checksum !== thumbSha)) {
            thumbId = '';
            thumbSha = '';
          }
        } catch {
          thumbId = '';
          thumbSha = '';
        }
      }
      if (!thumbId && thumbBytes?.byteLength) {
        const id = flight?.thumbId || (await generateIds(op, 1))[0];
        if (!flight?.thumbId && onFlight) await onFlight({ ...(flight || {}), thumbId: id });
        const uploadedThumb = await uploadAssetThumb(op, roots, id, thumbBytes, thumbMime, sha256);
        thumbId = uploadedThumb.thumbId;
        thumbSha = uploadedThumb.thumbSha;
      }
      await recordDedupSaving(db, scope, byteLength);
      if (db) {
        await cacheAssetBlobLocally(db, scope, {
          bytes,
          mime: info.mime,
          byteLength,
          width: width || canonical.width || 0,
          height: height || canonical.height || 0,
          fileId: canonical.fileId,
          sha256,
        });
      }
      return {
        fileId: canonical.fileId,
        sha256,
        size: byteLength,
        mime: canonical.mime || info.mime,
        width: width || canonical.width || 0,
        height: height || canonical.height || 0,
        thumbId,
        thumbSha,
        deduplicated: true,
        duplicateCount: matching.length,
      };
    }

    let activeFlight = flight;
    if (!activeFlight?.blobId || (thumbBytes?.byteLength && !activeFlight?.thumbId)) {
      const need = thumbBytes?.byteLength ? (activeFlight?.blobId ? 1 : 2) : 1;
      const allocated = await generateIds(op, need);
      activeFlight = {
        ...(activeFlight || {}),
        blobId: activeFlight?.blobId || allocated[0],
        ...(thumbBytes?.byteLength && { thumbId: activeFlight?.thumbId || allocated[activeFlight?.blobId ? 0 : 1] }),
      };
      if (onFlight) await onFlight(activeFlight);
    }

    let thumbId = '';
    let thumbSha = '';
    if (thumbBytes?.byteLength) {
      const uploadedThumb = await uploadAssetThumb(op, roots, activeFlight.thumbId, thumbBytes, thumbMime, sha256);
      thumbId = uploadedThumb.thumbId;
      thumbSha = uploadedThumb.thumbSha;
    }

    const blobProps = {
      app: CLOUD_APP,
      kind: 'asset-blob',
      schema: '1',
      assetSha: sha256,
      dims: `${Math.max(0, Math.round(Number(width) || 0))}x${Math.max(0, Math.round(Number(height) || 0))}`,
      cAt: String(Date.now()),
      ...(thumbId && { thumbId }),
      ...(thumbSha && { thumbSha }),
    };

    const uploaded = await resumableUpload(op, bytes, {
      id: activeFlight.blobId,
      name: `${sha256.slice(0, 16)}__${activeFlight.blobId}.${info.ext}`,
      mimeType: info.mime,
      parents: [roots.assetsDirId],
      appProperties: assertAppPropertiesBudget(blobProps),
    }, { maxBytes: MAX_ASSET_BLOB_BYTES });

    if ((uploaded.sha256Checksum && uploaded.sha256Checksum !== sha256) ||
        (uploaded.size != null && Number(uploaded.size) !== byteLength)) {
      throw Error('Drive не подтвердил контрольную сумму загруженного ресурса');
    }

    const entry = {
      fileId: uploaded.id,
      sha256,
      size: byteLength,
      mime: info.mime,
      width: Math.max(0, Math.round(Number(width) || 0)),
      height: Math.max(0, Math.round(Number(height) || 0)),
      thumbId,
      thumbSha,
      createdTime: uploaded.createdTime || new Date().toISOString(),
      trashed: false,
      verifiedAt: Date.now(),
    };
    await indexBlobCandidates(db, scope, 'asset-blob-index', sha256, [entry]);
    if (db) {
      await cacheAssetBlobLocally(db, scope, {
        bytes,
        mime: info.mime,
        byteLength,
        width: entry.width,
        height: entry.height,
        fileId: entry.fileId,
        sha256,
      });
    }

    return {
      ...entry,
      deduplicated: false,
      duplicateCount: 1,
    };
  })();
  inFlightBlobUploads.set(uploadKey, work);
  try {
    return await work;
  } finally {
    if (inFlightBlobUploads.get(uploadKey) === work) inFlightBlobUploads.delete(uploadKey);
  }
}

export async function findOrUploadFontBlob(op, db, scope, {
  bytes,
  flight = null,
  onFlight = null,
}) {
  const info = inspectFontBytes(bytes);
  const sha256 = sha256Hex(bytes);
  const byteLength = bytes.byteLength;
  const uploadKey = JSON.stringify([scope.clientId, scope.accountId, 'font', sha256]);
  if (inFlightBlobUploads.has(uploadKey)) {
    await inFlightBlobUploads.get(uploadKey).catch(() => {});
  }
  const work = (async () => {
    const { roots, blobs } = await listFontBlobs(op, db, scope, { sha256 });
    const matching = blobs.filter(b => b.size === byteLength);

    if (matching.length) {
      const canonical = matching[0];
      await recordDedupSaving(db, scope, byteLength);
      if (db) {
        await cacheCloudFontLocally(db, scope, {
          sha256,
          bytes,
          mime: info.mime,
          byteLength,
          fileId: canonical.fileId,
        });
      }
      return {
        fileId: canonical.fileId,
        sha256,
        size: byteLength,
        mime: canonical.mime || info.mime,
        deduplicated: true,
        duplicateCount: matching.length,
      };
    }

    let activeFlight = flight;
    if (!activeFlight?.blobId) {
      const [blobId] = await generateIds(op, 1);
      activeFlight = { ...(activeFlight || {}), blobId };
      if (onFlight) await onFlight(activeFlight);
    }

    const uploaded = await resumableUpload(op, bytes, {
      id: activeFlight.blobId,
      name: `${sha256.slice(0, 16)}__${activeFlight.blobId}.${info.ext}`,
      mimeType: info.mime,
      parents: [roots.fontsDirId],
      appProperties: assertAppPropertiesBudget({
        app: CLOUD_APP,
        kind: 'font-blob',
        schema: '1',
        fontSha: sha256,
        cAt: String(Date.now()),
      }),
    }, { maxBytes: MAX_FONT_BLOB_BYTES });

    if ((uploaded.sha256Checksum && uploaded.sha256Checksum !== sha256) ||
        (uploaded.size != null && Number(uploaded.size) !== byteLength)) {
      throw Error('Drive не подтвердил контрольную сумму загруженного шрифта');
    }

    const entry = {
      fileId: uploaded.id,
      sha256,
      size: byteLength,
      mime: info.mime,
      createdTime: uploaded.createdTime || new Date().toISOString(),
      trashed: false,
      verifiedAt: Date.now(),
    };
    await indexBlobCandidates(db, scope, 'font-blob-index', sha256, [entry]);
    if (db) {
      await cacheCloudFontLocally(db, scope, {
        sha256,
        bytes,
        mime: info.mime,
        byteLength,
        fileId: entry.fileId,
      });
    }
    return {
      ...entry,
      deduplicated: false,
      duplicateCount: 1,
    };
  })();
  inFlightBlobUploads.set(uploadKey, work);
  try {
    return await work;
  } finally {
    if (inFlightBlobUploads.get(uploadKey) === work) inFlightBlobUploads.delete(uploadKey);
  }
}

export async function readCachedAssetBlob(db, scope, sha256, signal) {
  if (!db || !isSha(sha256)) return null;
  const rec = await runStoreRequest(
    db, docsStore, 'readonly',
    s => s.get([scope.clientId, scope.accountId, ['blobs'], ['asset-blob', sha256], '']),
    signal,
  );
  const v = rec?.value;
  if (!v?.bytes) return null;
  const bytes = v.bytes instanceof Uint8Array ? v.bytes : new Uint8Array(v.bytes);
  if (!v.verified || bytes.byteLength !== v.byteLength || sha256Hex(bytes) !== sha256) return null;
  return { ...v, bytes };
}

export async function cacheAssetBlobLocally(db, scope, {
  bytes,
  mime,
  byteLength = bytes.byteLength,
  width = 0,
  height = 0,
  fileId = '',
  sha256,
}) {
  if (!db || !isSha(sha256)) return null;
  const now = Date.now();
  const value = {
    bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
    mime,
    byteLength,
    width,
    height,
    fileId,
    sha256,
    verified: true,
    cachedAt: now,
    lastAccessedAt: now,
  };
  await runStoreTransaction(db, [docsStore], 'readwrite', access => {
    const table = access(docsStore);
    table.put({
      clientId: scope.clientId,
      accountId: scope.accountId,
      projectId: ['blobs'],
      docId: ['asset-blob', sha256],
      revisionId: '',
      value,
    });
    table.put({
      clientId: scope.clientId,
      accountId: scope.accountId,
      projectId: ['blobs'],
      docId: ['asset-blob-meta', sha256],
      revisionId: '',
      value: {
        sha256,
        byteLength,
        mime,
        width,
        height,
        fileId,
        verified: true,
        cachedAt: now,
        lastAccessedAt: now,
      },
    });
  });
  return value;
}

export async function touchAssetBlobAccess(db, scope, sha256) {
  if (!db || !isSha(sha256)) return;
  const blobKey = [scope.clientId, scope.accountId, ['blobs'], ['asset-blob', sha256], ''];
  const metaKey = assetBlobMetaKey(scope, sha256);
  const now = Date.now();
  await runStoreTransaction(db, [docsStore], 'readwrite', access => {
    const table = access(docsStore);
    const metaReq = table.get(metaKey);
    metaReq.onsuccess = () => {
      if (metaReq.result?.value) {
        table.put({ ...metaReq.result, value: { ...metaReq.result.value, lastAccessedAt: now } });
        return;
      }
      // Backfill companion metadata for legacy cached asset-blob records without rewriting bytes repeatedly.
      const blobReq = table.get(blobKey);
      blobReq.onsuccess = () => {
        const v = blobReq.result?.value;
        if (!v) return;
        const raw = v.bytes;
        const len = raw instanceof Uint8Array ? raw.byteLength : (raw?.size ?? raw?.byteLength ?? -1);
        const verified = !!(v.verified && len > 0 && (v.byteLength == null || v.byteLength === len));
        table.put({
          clientId: scope.clientId,
          accountId: scope.accountId,
          projectId: ['blobs'],
          docId: ['asset-blob-meta', sha256],
          revisionId: '',
          value: {
            sha256,
            byteLength: len > 0 ? len : 0,
            mime: v.mime || '',
            width: v.width || 0,
            height: v.height || 0,
            fileId: v.fileId || '',
            verified,
            cachedAt: v.cachedAt || now,
            lastAccessedAt: now,
          },
        });
        table.put({ ...blobReq.result, value: { ...v, lastAccessedAt: now } });
      };
    };
  });
}

export async function readCachedCloudFont(db, scope, sha256, signal) {
  if (!db || !isSha(sha256)) return null;
  const rec = await runStoreRequest(
    db, fontsStore, 'readonly',
    s => s.get([scope.clientId, scope.accountId, sha256]),
    signal,
  );
  if (!rec?.bytes) return null;
  const bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes);
  if (!rec.verified || bytes.byteLength !== rec.byteLength || sha256Hex(bytes) !== sha256) return null;
  return { ...rec, bytes };
}

export async function cacheCloudFontLocally(db, scope, {
  sha256,
  bytes,
  mime,
  byteLength = bytes.byteLength,
  fileId = '',
  pinned = false,
}) {
  if (!db || !isSha(sha256)) return null;
  const now = Date.now();
  const key = [scope.clientId, scope.accountId, sha256];
  let saved;
  await runStoreTransaction(db, [fontsStore], 'readwrite', access => {
    const table = access(fontsStore);
    const req = table.get(key);
    req.onsuccess = () => {
      const prev = req.result;
      saved = {
        clientId: scope.clientId,
        accountId: scope.accountId,
        sha256,
        bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
        mime,
        byteLength,
        fileId: fileId || prev?.fileId || '',
        pinned: !!(pinned || prev?.pinned),
        verified: true,
        cachedAt: prev?.cachedAt || now,
        lastAccessedAt: now,
      };
      table.put(saved);
    };
  });
  return saved;
}

const isFatalBlobError = err => {
  const tag = err?.code || err?.name;
  return tag === 'auth_expired' || tag === 'auth_required' || tag === 'AbortError' ||
    tag === 'aborted' || tag === 'QuotaExceededError' || tag === 'network_error' ||
    tag === 'offline' || err?.status === 401;
};

async function downloadWithCandidateFallback({
  op,
  primaryFileId,
  checkPrimary,
  listAlternatives,
  tryCandidate,
  failureMessage,
}) {
  const tried = new Set();
  if (validId(primaryFileId)) {
    let checked = null;
    try {
      const file = await metadata(op, primaryFileId);
      checked = checkPrimary(file);
    } catch (error) {
      if (isFatalBlobError(error)) throw error;
    }
    if (checked) {
      tried.add(checked.fileId);
      const result = await tryCandidate(checked);
      if (result) return result;
    } else {
      tried.add(primaryFileId);
    }
  }

  const alternatives = await listAlternatives();
  for (const candidate of alternatives) {
    if (tried.has(candidate.fileId)) continue;
    tried.add(candidate.fileId);
    const result = await tryCandidate(candidate);
    if (result) return result;
  }

  throw Object.assign(Error(failureMessage), {
    code: 'blob_integrity_failed',
    userMessage: true,
  });
}

export async function downloadVerifiedAssetBlob(op, db, scope, {
  sha256,
  fileId = '',
  expectedSize = null,
  mime = '',
  touchAccess = true,
}) {
  if (!isSha(sha256)) throw Error('Отсутствует контрольная сумма ресурса');
  const cached = await readCachedAssetBlob(db, scope, sha256, op.signal);
  if (cached) {
    if (touchAccess) await touchAssetBlobAccess(db, scope, sha256).catch(() => {});
    return { ...cached, fromCache: true };
  }

  const roots = await ensureResourceRoots(op, db, scope);
  return downloadWithCandidateFallback({
    op,
    primaryFileId: fileId,
    checkPrimary: file => checkedAssetBlobFile(file, roots.assetsDirId, sha256, expectedSize),
    listAlternatives: async () => {
      const listed = await listAssetBlobs(op, db, scope, { sha256 });
      return listed.blobs.filter(b => expectedSize == null || b.size === expectedSize);
    },
    tryCandidate: async candidate => {
      try {
        const bytes = await downloadMedia(op, candidate.fileId, candidate.size, MAX_ASSET_BLOB_BYTES);
        if (bytes.byteLength !== candidate.size || sha256Hex(bytes) !== sha256) return null;
        const info = inspectAssetBytes(bytes, candidate.mime || mime);
        let saved = null;
        let quotaExceeded = false;
        try {
          saved = await cacheAssetBlobLocally(db, scope, {
            bytes,
            mime: info.mime,
            byteLength: bytes.byteLength,
            width: candidate.width,
            height: candidate.height,
            fileId: candidate.fileId,
            sha256,
          });
        } catch (cacheError) {
          if (cacheError?.name !== 'QuotaExceededError') throw cacheError;
          quotaExceeded = true;
        }
        return {
          ...(saved || { bytes, mime: info.mime, byteLength: bytes.byteLength, width: candidate.width, height: candidate.height, sha256, fileId: candidate.fileId }),
          quotaExceeded,
          fromCache: false,
        };
      } catch (error) {
        if (isFatalBlobError(error)) throw error;
        return null;
      }
    },
    failureMessage: 'Не удалось подтвердить целостность ресурса из Google Drive.',
  });
}

export async function downloadVerifiedFontBlob(op, db, scope, {
  sha256,
  fileId = '',
  expectedSize = null,
  pinned = false,
  touchAccess = true,
}) {
  if (!isSha(sha256)) throw Error('Отсутствует контрольная сумма шрифта');
  const cached = await readCachedCloudFont(db, scope, sha256, op.signal);
  if (cached) {
    if (touchAccess || pinned) {
      await runStoreTransaction(db, [fontsStore], 'readwrite', access => {
        const table = access(fontsStore);
        const req = table.get([scope.clientId, scope.accountId, sha256]);
        req.onsuccess = () => {
          if (!req.result) return;
          table.put({
            ...req.result,
            pinned: !!(pinned || req.result.pinned),
            lastAccessedAt: Date.now(),
          });
        };
      }).catch(() => {});
    }
    return { ...cached, fromCache: true };
  }

  const roots = await ensureResourceRoots(op, db, scope);
  return downloadWithCandidateFallback({
    op,
    primaryFileId: fileId,
    checkPrimary: file => checkedFontBlobFile(file, roots.fontsDirId, sha256, expectedSize),
    listAlternatives: async () => {
      const listed = await listFontBlobs(op, db, scope, { sha256 });
      return listed.blobs.filter(b => expectedSize == null || b.size === expectedSize);
    },
    tryCandidate: async candidate => {
      try {
        const bytes = await downloadMedia(op, candidate.fileId, candidate.size, MAX_FONT_BLOB_BYTES);
        if (bytes.byteLength !== candidate.size || sha256Hex(bytes) !== sha256) return null;
        const info = inspectFontBytes(bytes);
        let saved = null;
        let quotaExceeded = false;
        try {
          saved = await cacheCloudFontLocally(db, scope, {
            sha256,
            bytes,
            mime: info.mime,
            byteLength: bytes.byteLength,
            fileId: candidate.fileId,
            pinned,
          });
        } catch (cacheError) {
          if (cacheError?.name !== 'QuotaExceededError') throw cacheError;
          if (pinned) throw cacheError;
          quotaExceeded = true;
        }
        return {
          ...(saved || { bytes, mime: info.mime, byteLength: bytes.byteLength, sha256, fileId: candidate.fileId }),
          quotaExceeded,
          fromCache: false,
        };
      } catch (error) {
        if (isFatalBlobError(error)) throw error;
        return null;
      }
    },
    failureMessage: 'Не удалось подтвердить целостность шрифта из Google Drive.',
  });
}

export async function verifyAssetBlobOnDrive(op, db, scope, { sha256, fileId = '', expectedSize = null }) {
  if (!isSha(sha256)) return null;
  const roots = await ensureResourceRoots(op, db, scope);
  if (validId(fileId)) {
    try {
      const file = await metadata(op, fileId);
      const checked = checkedAssetBlobFile(file, roots.assetsDirId, sha256, expectedSize);
      if (checked) return checked;
    } catch {}
  }
  const listed = await listAssetBlobs(op, db, scope, { sha256 });
  return listed.blobs.find(b => expectedSize == null || b.size === expectedSize) || null;
}

export async function verifyFontBlobOnDrive(op, db, scope, { sha256, fileId = '', expectedSize = null }) {
  if (!isSha(sha256)) return null;
  const roots = await ensureResourceRoots(op, db, scope);
  if (validId(fileId)) {
    try {
      const file = await metadata(op, fileId);
      const checked = checkedFontBlobFile(file, roots.fontsDirId, sha256, expectedSize);
      if (checked) return checked;
    } catch {}
  }
  const listed = await listFontBlobs(op, db, scope, { sha256 });
  return listed.blobs.find(b => expectedSize == null || b.size === expectedSize) || null;
}

export async function readCachedAssetThumbnail(db, scope, { thumbId, assetSha, thumbSha = '' }, signal) {
  if (!db || !validId(thumbId) || !isSha(assetSha)) return null;
  const cached = await runStoreRequest(
    db, thumbsStore, 'readonly',
    s => s.get([scope.clientId, scope.accountId, thumbId, assetSha]),
    signal,
  );
  if (!cached?.bytes || (thumbSha && cached.sha256 !== thumbSha)) return null;
  const bytes = cached.bytes instanceof Uint8Array ? cached.bytes : new Uint8Array(cached.bytes);
  if (thumbSha && sha256Hex(bytes) !== thumbSha) return null;
  return { bytes, mime: cached.mime, sha256: cached.sha256, fromCache: true };
}

export async function loadAssetThumbnail(op, db, scope, { thumbId, assetSha, thumbSha = '' }) {
  if (!validId(thumbId) || !isSha(assetSha)) return null;
  const cached = await readCachedAssetThumbnail(db, scope, { thumbId, assetSha, thumbSha }, op.signal);
  if (cached) return cached;
  const roots = await ensureResourceRoots(op, db, scope);
  const file = await metadata(op, thumbId);
  const p = file?.appProperties;
  if (file.trashed || !file.ownedByMe || file.parents?.[0] !== roots.assetThumbsDirId ||
      p?.app !== CLOUD_APP || p.kind !== 'asset-thumb' || p.assetSha !== assetSha ||
      (thumbSha && file.sha256Checksum !== thumbSha) ||
      !Number.isSafeInteger(Number(file.size)) || Number(file.size) <= 0 || Number(file.size) > MAX_ASSET_THUMB_BYTES) {
    throw Error('Миниатюра ресурса в Drive не прошла проверку');
  }
  const expectedSha = thumbSha || file.sha256Checksum;
  const bytes = await downloadMedia(op, thumbId, Number(file.size), MAX_ASSET_THUMB_BYTES);
  if (expectedSha && sha256Hex(bytes) !== expectedSha) throw Error('SHA-256 миниатюры повреждён');
  const info = inspectAssetBytes(bytes, file.mimeType);
  if (db) {
    await runStoreRequest(db, thumbsStore, 'readwrite', s => s.put({
      clientId: scope.clientId,
      accountId: scope.accountId,
      thumbFileId: thumbId,
      revisionId: assetSha,
      bytes,
      mime: info.mime,
      sha256: expectedSha || sha256Hex(bytes),
      byteLength: bytes.byteLength,
      kind: 'asset-thumb',
      lastAccessedAt: Date.now(),
    }));
  }
  return { bytes, mime: info.mime, sha256: expectedSha || sha256Hex(bytes), fromCache: false };
}

export async function diagnoseSharedBlobs(db, scope, {
  referencedAssetShas = new Set(),
  referencedFontShas = new Set(),
} = {}) {
  const assetGroups = new Map();
  const fontGroups = new Map();
  if (db) {
    const [assetRecs, fontRecs] = await Promise.all([
      runStoreRequest(
        db, docsStore, 'readonly',
        s => s.getAll(IDBKeyRange.bound(
          [scope.clientId, scope.accountId, ['blobs'], ['asset-blob-index', ''], ''],
          [scope.clientId, scope.accountId, ['blobs'], ['asset-blob-index', []], []],
          false,
          true,
        )),
      ),
      runStoreRequest(
        db, docsStore, 'readonly',
        s => s.getAll(IDBKeyRange.bound(
          [scope.clientId, scope.accountId, ['blobs'], ['font-blob-index', ''], ''],
          [scope.clientId, scope.accountId, ['blobs'], ['font-blob-index', []], []],
          false,
          true,
        )),
      ),
    ]);
    for (const rec of assetRecs) {
      if (!rec.value || rec.value.trashed) continue;
      const sha = rec.value.sha256;
      if (!assetGroups.has(sha)) assetGroups.set(sha, []);
      assetGroups.get(sha).push(rec.value);
    }
    for (const rec of fontRecs) {
      if (!rec.value || rec.value.trashed) continue;
      const sha = rec.value.sha256;
      if (!fontGroups.has(sha)) fontGroups.set(sha, []);
      fontGroups.get(sha).push(rec.value);
    }
  }
  const dedupStats = db ? await readDedupStats(db, scope) : { avoidedUploadBytes: 0, avoidedUploadCount: 0 };

  let totalAssetBlobFiles = 0;
  let duplicateAssetBlobFiles = 0;
  let orphanedAssetBlobs = 0;
  let knownAssetCloudBytes = 0;
  for (const [sha, list] of assetGroups) {
    totalAssetBlobFiles += list.length;
    if (list.length > 1) duplicateAssetBlobFiles += list.length - 1;
    if (!referencedAssetShas.has(sha)) orphanedAssetBlobs += 1;
    for (const item of list) knownAssetCloudBytes += Number(item.size || 0);
  }

  let totalFontBlobFiles = 0;
  let duplicateFontBlobFiles = 0;
  let orphanedFontBlobs = 0;
  let knownFontCloudBytes = 0;
  for (const [sha, list] of fontGroups) {
    totalFontBlobFiles += list.length;
    if (list.length > 1) duplicateFontBlobFiles += list.length - 1;
    if (!referencedFontShas.has(sha)) orphanedFontBlobs += 1;
    for (const item of list) knownFontCloudBytes += Number(item.size || 0);
  }

  return {
    uniqueAssetBlobs: assetGroups.size,
    totalAssetBlobFiles,
    duplicateAssetBlobFiles,
    orphanedAssetBlobs,
    knownAssetCloudBytes,
    uniqueFontBlobs: fontGroups.size,
    totalFontBlobFiles,
    duplicateFontBlobFiles,
    orphanedFontBlobs,
    knownFontCloudBytes,
    totalUniqueBlobs: assetGroups.size + fontGroups.size,
    totalDuplicateFiles: duplicateAssetBlobFiles + duplicateFontBlobFiles,
    totalOrphanedBlobs: orphanedAssetBlobs + orphanedFontBlobs,
    knownTotalCloudBytes: knownAssetCloudBytes + knownFontCloudBytes,
    avoidedUploadBytes: Number(dedupStats.avoidedUploadBytes || 0),
    avoidedUploadCount: Number(dedupStats.avoidedUploadCount || 0),
    gcPolicy: 'diagnostic-only',
  };
}
