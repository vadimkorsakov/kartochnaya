import { DEFAULT_LIMITS, PACKAGE_MIME, nativeFilename, unpackDocumentPackage, validateImage } from '../package.mjs';
import { sha256Hex } from '../../exchange/sha256.mjs';
import { validId, generateIds, metadata, resumableUpload, downloadMedia } from './transport.mjs';

export const CLOUD_APP = 'karto-cloud-v1';
const thumbnailMimes = { png:'image/png', jpg:'image/jpeg', webp:'image/webp' };
const thumbLimit = 512 * 1024;
export const MAX_APP_PROPERTIES = 30;
export const MAX_APP_PROPERTY_BYTES = 124;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

export function utf8ByteLength(value) {
  return encoder.encode(String(value ?? '')).length;
}

export function truncateUtf8(value, maxBytes) {
  const raw = String(value ?? '');
  const encoded = encoder.encode(raw);
  if (encoded.length <= maxBytes) return { text: raw, truncated: false };
  // Cut at valid UTF-8 codepoint boundary so surrogate/multibyte chars never split.
  let end = maxBytes;
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end--;
  let result = decoder.decode(encoded.subarray(0, end));
  if (result.endsWith('\ufffd')) result = result.slice(0, -1);
  return { text: result, truncated: true };
}

export function assertAppPropertiesBudget(props) {
  const entries = Object.entries(props || {});
  if (entries.length > MAX_APP_PROPERTIES) {
    throw Error(`Превышен лимит appProperties (${entries.length} > ${MAX_APP_PROPERTIES})`);
  }
  for (const [key, value] of entries) {
    if (typeof value !== 'string') throw Error(`Значение appProperties.${key} должно быть строкой`);
    const total = utf8ByteLength(key) + utf8ByteLength(value);
    if (total > MAX_APP_PROPERTY_BYTES) {
      throw Error(`Превышен лимит 124 байт для appProperties.${key}: ${total} байт`);
    }
  }
  return props;
}

export function encodeDocRevisionProperties({
  appNamespace = CLOUD_APP,
  projectId,
  docId,
  docType,
  revId,
  parentRev = null,
  mergedRev = null,
  mergedRevisionIds = [],
  restoredFrom = null,
  docSha,
  thumbId = '',
  width,
  height,
  slideCount = 1,
  createdAt = 0,
  updatedAt = 0,
  title = '',
  deleted = false,
}) {
  const merged = Array.isArray(mergedRevisionIds) && mergedRevisionIds.length
    ? mergedRevisionIds.map(v => String(v))
    : mergedRev ? [String(mergedRev)] : [];
  if (merged.length > 8 || new Set(merged).size !== merged.length ||
      merged.some(id => !id || id === revId || id === parentRev))
    throw Error('Неверные объединённые ревизии');
  if (![projectId,docId,revId].every(v => typeof v === 'string' && v.length) ||
      !['template','card'].includes(docType) || !/^[a-f0-9]{64}$/.test(docSha) || parentRev === revId ||
      (restoredFrom && (typeof restoredFrom !== 'string' || restoredFrom === revId)) ||
      (thumbId && !validId(thumbId)) || ![width,height,slideCount].every(v => Number.isFinite(v) && v > 0) ||
      ![createdAt,updatedAt].every(Number.isSafeInteger)) throw Error('Неверные параметры ревизии');
  const maxTitleValueBytes = MAX_APP_PROPERTY_BYTES - utf8ByteLength('title');
  const titleInfo = truncateUtf8(title, maxTitleValueBytes);
  const props = {
    app: String(appNamespace),
    kind: 'doc-rev',
    schema: '1',
    projId: String(projectId),
    docId: String(docId),
    docType: docType === 'template' ? 'template' : 'card',
    revId: String(revId),
    parentRev: parentRev ? String(parentRev) : '',
    mergedRev: merged[0] ? String(merged[0]) : '',
    docSha: String(docSha),
    thumbId: String(thumbId || ''),
    dims: `${Math.round(Number(width) || 0)}x${Math.round(Number(height) || 0)}x${Math.max(1, Math.trunc(Number(slideCount) || 1))}`,
    cAt: String(Math.trunc(Number(createdAt) || 0)),
    uAt: String(Math.trunc(Number(updatedAt) || 0)),
    title: titleInfo.text,
    titleTrunc: titleInfo.truncated ? '1' : '0',
    deleted: deleted ? '1' : '0',
  };
  for (let i = 1; i < merged.length; i++) props['mergedRev' + (i + 1)] = merged[i];
  if (restoredFrom) props.restoredFrom = String(restoredFrom);
  return assertAppPropertiesBudget(props);
}

export function decodeDocRevisionProperties(file) {
  const p = file?.appProperties;
  if (!validId(file?.id) || file.trashed || file.mimeType !== PACKAGE_MIME ||
      p?.app !== CLOUD_APP || p.kind !== 'doc-rev' || p.schema !== '1' ||
      !['card','template'].includes(p.docType) || !p.projId || !p.docId || !p.revId ||
      p.revId === p.parentRev || (p.restoredFrom && p.restoredFrom === p.revId) ||
      (p.thumbId && !validId(p.thumbId)) || !/^[a-f0-9]{64}$/.test(p.docSha)) return null;
  try { assertAppPropertiesBudget(p); } catch { return null; }
  const mergedRevisionIds = [p.mergedRev, p.mergedRev2, p.mergedRev3, p.mergedRev4,
    p.mergedRev5, p.mergedRev6, p.mergedRev7, p.mergedRev8].filter(v => typeof v === 'string' && v.length);
  if (new Set(mergedRevisionIds).size !== mergedRevisionIds.length ||
      mergedRevisionIds.some(id => id === p.revId || id === p.parentRev)) return null;
  const dims = /^(\d+)x(\d+)x(\d+)$/.exec(p.dims);
  const size = Number(file.size);
  if (!dims || !Number.isSafeInteger(size) || size <= 0 ||
      ![p.cAt,p.uAt].every(value => Number.isSafeInteger(Number(value))) ||
      dims.slice(1).some((n,i) => +n <= 0 || +n > (i === 2 ? 500 : 5000))) return null;
  return {
    projectId:p.projId, docId:p.docId, docType:p.docType, revisionId:p.revId,
    parentRevisionId:p.parentRev || null, mergedRev:mergedRevisionIds[0] || null, mergedRevisionIds,
    sourceFileId:file.id, sourceSizeBytes:size, sourceSha256:p.docSha, thumbFileId:p.thumbId || null,
    width:+dims[1], height:+dims[2], slideCount:+dims[3], createdAt:+p.cAt, updatedAt:+p.uAt,
    title:p.title, titleTruncated:p.titleTrunc === '1', deleted:p.deleted === '1',
    epoch:p.epoch || '',
    restoredFromRevisionId:p.restoredFrom || null,
    extraThumbs:[p.thumb2,p.thumb3].filter(validId),
    remoteModifiedTime:file.modifiedTime || file.createdTime || null,
  };
}

function properties(manifest, docSha, thumbId) {
  if (!manifest.projectId) throw Error('Для Drive нужен стабильный ID проекта');
  return encodeDocRevisionProperties({
    ...manifest, revId:manifest.revisionId, parentRev:manifest.parentRevisionId,
    mergedRev:manifest.mergedRevisionIds?.[0] || null, mergedRevisionIds:manifest.mergedRevisionIds || [],
    restoredFrom:manifest.restoredFromRevisionId || null,
    docSha, thumbId,
  });
}

// Keep this small allocation with the pending revision. On an uncertain
// outcome reuse the same IDs and bytes. Never PATCH a document's contents.
export async function reserveRevision(op, withThumbnail = false, extra = 0) {
  const [fileId, thumbnailId, ...extraIds] = await generateIds(op, withThumbnail ? 2 + extra : 1);
  return { fileId, thumbnailId, ...(extra && {extraIds}) };
}

function verifyChecksum(file, hash) {
  if (file.sha256Checksum && file.sha256Checksum !== hash) throw Error('SHA-256 файла Drive не совпадает');
}

export async function saveRevision(op, packed, {
  folderId, thumbnailFolderId, allocation, limits = DEFAULT_LIMITS, progress, epoch = '',
}) {
  const { fileId, thumbnailId } = allocation;
  if (!validId(fileId) || !validId(folderId) ||
      (thumbnailId && (!validId(thumbnailId) || thumbnailId === fileId || !validId(thumbnailFolderId))))
    throw Error('Неверные ID Drive');
  const { manifest:m, packageSha256, preview } = await unpackDocumentPackage(packed.bytes, {limits});
  if (packageSha256 !== packed.sha256) throw Error('Пакет изменился перед загрузкой');
  const appProperties = properties(m, packageSha256, thumbnailId);
  if (epoch) appProperties.epoch = epoch;
  for (const [i,id] of (allocation.extraIds || []).entries()) {
    const bytes = packed.extraPreviews[i];
    if (i > 1 || i+1 >= m.slideCount || !validId(id) || bytes.length > thumbLimit) throw Error('Неверная миниатюра серии');
    validateImage(bytes,'png',true);
    const thumbSha = sha256Hex(bytes);
    const file = await resumableUpload(op,bytes,{
      id,name:fileId+'-'+(i+2)+'.png',mimeType:'image/png',parents:[thumbnailFolderId],
      appProperties:assertAppPropertiesBudget({app:CLOUD_APP,kind:'doc-thumb',projId:m.projectId,
        docId:m.docId,revId:m.revisionId,thumbSha,slide:String(i+2)}),
    },{maxBytes:thumbLimit});
    verifyChecksum(file,thumbSha);
    appProperties['thumb'+(i+2)] = id;
  }
  assertAppPropertiesBudget(appProperties);
  let thumbnailFile = null;
  if (thumbnailId) {
    if (!preview || preview.bytes.length > thumbLimit) throw Error('Нет подходящей миниатюры');
    const ext = preview.path.split('.')[1], thumbSha = sha256Hex(preview.bytes);
    thumbnailFile = await resumableUpload(op, preview.bytes, {
      id:thumbnailId, name:fileId + '.' + ext, mimeType:thumbnailMimes[ext], parents:[thumbnailFolderId],
      appProperties:assertAppPropertiesBudget({
        app:CLOUD_APP, kind:'doc-thumb', projId:m.projectId, docId:m.docId, revId:m.revisionId, thumbSha,
      }),
    }, {maxBytes:thumbLimit});
    verifyChecksum(thumbnailFile, thumbSha);
  }
  const file = await resumableUpload(op, packed.bytes, {
    id:fileId, name:nativeFilename(m.title).replace(/\.kartodoc$/, '__' + fileId + '.kartodoc'),
    mimeType:PACKAGE_MIME, parents:[folderId], appProperties,
  }, {maxBytes:limits.maxArchiveBytes, progress});
  verifyChecksum(file, packageSha256);
  const entry = decodeDocRevisionProperties(file);
  if (!entry) throw Error('Повреждены метаданные ревизии');
  return { entry, file, thumbnailFile };
}

export async function loadRevision(op, fileId, { limits = DEFAULT_LIMITS, expectedSha256, expectedEntry, verifyImage } = {}) {
  const file = await metadata(op, fileId);
  const entry = decodeDocRevisionProperties(file);
  if (!entry || entry.deleted || (expectedSha256 && expectedSha256 !== entry.sourceSha256))
    throw Error('Недоступная или изменённая ревизия');
  if (expectedEntry) assertRevision(entry, expectedEntry);
  verifyChecksum(file, entry.sourceSha256);
  const bytes = await downloadMedia(op, fileId, entry.sourceSizeBytes, limits.maxArchiveBytes);
  if (sha256Hex(bytes) !== entry.sourceSha256) throw Error('SHA-256 пакета Drive не совпадает');
  const decoded = await unpackDocumentPackage(bytes, { limits, verifyImage });
  const expected = properties(decoded.manifest, entry.sourceSha256, entry.thumbFileId);
  if (Object.entries(expected).some(([k,v]) => v !== (file.appProperties[k] ?? '')))
    throw Error('Манифест не совпадает с метаданными Drive');
  return { ...decoded, bytes };
}

export function assertRevision(entry, expected) {
  const keys = ['projectId','docId','revisionId','sourceFileId','sourceSizeBytes','sourceSha256',
    'width','height','slideCount','docType','title','titleTruncated','parentRevisionId','mergedRev',
    'thumbFileId','createdAt','updatedAt','deleted'];
  if (keys.some(key => entry[key] !== expected[key]) || (entry.epoch || '') !== (expected.epoch || '') ||
      (entry.restoredFromRevisionId || '') !== (expected.restoredFromRevisionId || '') ||
      JSON.stringify(entry.extraThumbs || []) !== JSON.stringify(expected.extraThumbs || []) ||
      JSON.stringify(entry.mergedRevisionIds || []) !== JSON.stringify(expected.mergedRevisionIds || [])) {
    throw Object.assign(Error('Ревизия отличается от каталога. Обнови каталог.'), { code: 'cloud_versions_changed', userMessage: true });
  }
}

export async function loadThumbnail(op, entry) {
  if (!entry.thumbFileId) return null;
  const file = await metadata(op, entry.thumbFileId);
  const p = file.appProperties;
  const ext = Object.keys(thumbnailMimes).find(key => thumbnailMimes[key] === file.mimeType);
  if (file.trashed || !ext || p?.app !== CLOUD_APP || p.kind !== 'doc-thumb' ||
      p.projId !== entry.projectId || p.docId !== entry.docId || p.revId !== entry.revisionId ||
      !/^[a-f0-9]{64}$/.test(p.thumbSha)) throw Error('Неверная миниатюра ревизии');
  const bytes = await downloadMedia(op, file.id, Number(file.size), thumbLimit);
  if (sha256Hex(bytes) !== p.thumbSha) throw Error('Повреждена миниатюра Drive');
  validateImage(bytes, ext, true);
  return { bytes, mime:file.mimeType };
}
