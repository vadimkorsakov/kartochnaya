import {
  DRIVE_FILES_API,
  DRIVE_CHANGES_API,
  queryString,
  requestWithRetry,
  jsonResponse,
  generateDriveIds,
  resumableUpload,
  streamingDownload,
} from './transport.mjs';
import { PACKAGE_MIME, unpackDocumentPackage } from './package.mjs';
import { validateThumbnail } from './thumbnail.mjs';

export const CLOUD_APP_C0 = 'karto-cloud-c0';
export const CLOUD_ROOT_NAME_C0 = 'КАРТОЧНАЯ — C0 эксперимент';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const MAX_APP_PROPERTIES = 30;
export const MAX_APP_PROPERTY_BYTES = 124;

export const CATALOG_FIELDS = 'id,name,mimeType,size,createdTime,modifiedTime,parents,trashed,appProperties,headRevisionId,version';
export const CHANGES_FIELDS = 'nextPageToken,newStartPageToken,changes(fileId,removed,time,file(' + CATALOG_FIELDS + '))';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });
const VALID_ID = /^[A-Za-z0-9_-]{1,200}$/;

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
  appNamespace = CLOUD_APP_C0,
  projectId,
  docId,
  docType,
  revId,
  parentRev = null,
  mergedRev = null,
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
    mergedRev: mergedRev ? String(mergedRev) : '',
    docSha: String(docSha),
    thumbId: String(thumbId || ''),
    dims: `${Math.round(Number(width) || 0)}x${Math.round(Number(height) || 0)}x${Math.max(1, Math.trunc(Number(slideCount) || 1))}`,
    cAt: String(Math.trunc(Number(createdAt) || 0)),
    uAt: String(Math.trunc(Number(updatedAt) || 0)),
    title: titleInfo.text,
    titleTrunc: titleInfo.truncated ? '1' : '0',
    deleted: deleted ? '1' : '0',
  };
  return assertAppPropertiesBudget(props);
}

export function decodeDocRevisionProperties(file) {
  const p = file?.appProperties;
  if (!file || !VALID_ID.test(file.id || '') || file.trashed || !p || p.kind !== 'doc-rev') return null;
  if (!p.app || !p.projId || !p.docId || !p.revId || !/^[a-f0-9]{64}$/.test(p.docSha || '')) return null;
  const dimsMatch = /^(\d+)x(\d+)x(\d+)$/.exec(p.dims || '');
  if (!dimsMatch) return null;
  const size = Number(file.size || 0);
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  return {
    app: p.app,
    projectId: p.projId,
    docId: p.docId,
    docType: p.docType === 'template' ? 'template' : 'card',
    revId: p.revId,
    revisionId: p.revId,
    parentRev: p.parentRev || null,
    parentRevisionId: p.parentRev || null,
    mergedRev: p.mergedRev || null,
    sourceFileId: file.id,
    sourceFileName: String(file.name || ''),
    sourceSizeBytes: size,
    sourceSha256: p.docSha,
    thumbFileId: p.thumbId && VALID_ID.test(p.thumbId) ? p.thumbId : null,
    width: Number(dimsMatch[1]),
    height: Number(dimsMatch[2]),
    slideCount: Number(dimsMatch[3]),
    createdAt: Number(p.cAt || 0),
    updatedAt: Number(p.uAt || 0),
    title: String(p.title || ''),
    titleTruncated: p.titleTrunc === '1',
    deleted: p.deleted === '1',
    remoteModifiedTime: file.modifiedTime || file.createdTime || null,
    headRevisionId: file.headRevisionId || null,
  };
}

export function resolveDocumentRevisions(files, { appNamespace = CLOUD_APP_C0, projectId = null, thumbnailIds = null } = {}) {
  const byDoc = new Map();
  const orphans = [];

  for (const file of files || []) {
    const rev = decodeDocRevisionProperties(file);
    if (!rev || rev.app !== appNamespace) continue;
    if (projectId && rev.projectId !== projectId) continue;
    if (!byDoc.has(rev.docId)) byDoc.set(rev.docId, []);
    byDoc.get(rev.docId).push(rev);
  }

  const entries = [];
  for (const [docId, revs] of byDoc) {
    const revMap = new Map(revs.map(r => [r.revId, r]));
    const superseded = new Set();
    for (const r of revs) {
      if (r.parentRev) superseded.add(r.parentRev);
      if (r.mergedRev) superseded.add(r.mergedRev);
      if (r.parentRev && !revMap.has(r.parentRev)) {
        orphans.push({ kind: 'missing-parent-revision', docId, revId: r.revId, missingParentRev: r.parentRev, fileId: r.sourceFileId });
      }
    }
    const heads = revs
      .filter(r => !superseded.has(r.revId))
      .sort((a, b) => (b.updatedAt - a.updatedAt) || a.revId.localeCompare(b.revId));

    const primary = heads[0] || revs.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!primary) continue;
    if (thumbnailIds && primary.thumbFileId && !thumbnailIds.has(primary.thumbFileId)) {
      orphans.push({ kind: 'missing-thumbnail', docId, revId: primary.revId, thumbFileId: primary.thumbFileId });
    }
    entries.push({
      ...primary,
      revisionCount: revs.length,
      heads: heads.map(h => ({
        revId: h.revId,
        revisionId: h.revId,
        parentRev: h.parentRev,
        sourceFileId: h.sourceFileId,
        sourceSha256: h.sourceSha256,
        sourceSizeBytes: h.sourceSizeBytes,
        thumbFileId: h.thumbFileId,
        updatedAt: h.updatedAt,
      })),
      conflict: heads.length > 1,
    });
  }

  entries.sort((a, b) => (b.updatedAt - a.updatedAt) || a.docId.localeCompare(b.docId));
  return { entries, orphans };
}

function safeDriveTitle(name, fallback = 'Без названия') {
  const clean = String(name || '').normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').trim().slice(0, 120);
  return clean || fallback;
}

export function createCloudDriveStore({ appNamespace = CLOUD_APP_C0, rootName = CLOUD_ROOT_NAME_C0, retryOpts = {} } = {}) {
  const folderCache = new Map();

  async function listPages(op, params) {
    const items = [];
    let pageToken = '';
    let pageCount = 0;
    let requestCount = 0;
    const seenTokens = new Set();
    do {
      op.check();
      const res = await requestWithRetry(
        op,
        DRIVE_FILES_API + queryString({
          pageSize: '1000',
          spaces: 'drive',
          fields: `nextPageToken,files(${CATALOG_FIELDS})`,
          ...params,
          ...(pageToken ? { pageToken } : {}),
        }),
        { method: 'GET' },
        retryOpts
      );
      requestCount++;
      const data = await jsonResponse(res);
      if (!Array.isArray(data.files)) throw Error('Некорректный ответ списка файлов Drive API');
      items.push(...data.files);
      pageToken = data.nextPageToken || '';
      pageCount++;
      if (pageToken) {
        if (seenTokens.has(pageToken) || pageCount > 200) throw Error('Пагинация Drive API повреждена или слишком велика');
        seenTokens.add(pageToken);
      }
    } while (pageToken);
    return { items, pageCount, requestCount };
  }

  async function findOrCreateFolder(op, { name, parentId = null, props, cacheKey }) {
    const cached = folderCache.get(cacheKey);
    if (cached) {
      const checkRes = await op.request(`${DRIVE_FILES_API}/${cached}${queryString({ fields: CATALOG_FIELDS })}`, { method: 'GET' });
      if (checkRes.ok) {
        const meta = await jsonResponse(checkRes);
        if (!meta.trashed && meta.mimeType === FOLDER_MIME && meta.appProperties?.app === appNamespace && meta.appProperties?.kind === props.kind) {
          return cached;
        }
      }
      folderCache.delete(cacheKey);
    }

    const qParts = [
      'trashed = false',
      `mimeType = '${FOLDER_MIME}'`,
      `appProperties has { key='app' and value='${appNamespace}' }`,
      `appProperties has { key='kind' and value='${props.kind}' }`,
    ];
    if (props.projId) qParts.push(`appProperties has { key='projId' and value='${props.projId}' }`);
    if (parentId) qParts.push(`'${parentId}' in parents`);

    const { items } = await listPages(op, { q: qParts.join(' and '), orderBy: 'createdTime' });
    const existing = items.find(f => !f.trashed && f.mimeType === FOLDER_MIME && f.appProperties?.app === appNamespace && f.appProperties?.kind === props.kind && (!props.projId || f.appProperties?.projId === props.projId));
    if (existing) {
      folderCache.set(cacheKey, existing.id);
      return existing.id;
    }

    assertAppPropertiesBudget(props);
    const created = await jsonResponse(await requestWithRetry(
      op,
      DRIVE_FILES_API + queryString({ fields: CATALOG_FIELDS }),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          mimeType: FOLDER_MIME,
          ...(parentId ? { parents: [parentId] } : {}),
          appProperties: props,
        }),
      },
      retryOpts
    ));
    folderCache.set(cacheKey, created.id);
    return created.id;
  }

  async function ensureWorkspaceFolders(op, { projectId, projectName = 'Экспериментальный проект' } = {}) {
    if (!projectId || !/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) {
      throw Error('Некорректный ID облачного проекта');
    }
    const rootId = await findOrCreateFolder(op, {
      name: rootName,
      props: { app: appNamespace, kind: 'cloud-root' },
      cacheKey: `root:${appNamespace}`,
    });
    const projectsRootId = await findOrCreateFolder(op, {
      name: 'Проекты',
      parentId: rootId,
      props: { app: appNamespace, kind: 'projects-root' },
      cacheKey: `projects:${appNamespace}`,
    });
    const projectFolderId = await findOrCreateFolder(op, {
      name: safeDriveTitle(projectName, projectId),
      parentId: projectsRootId,
      props: { app: appNamespace, kind: 'project-root', projId: projectId },
      cacheKey: `proj:${projectId}`,
    });
    const [cardsFolderId, templatesFolderId, thumbsFolderId] = await Promise.all([
      findOrCreateFolder(op, {
        name: 'Карточки',
        parentId: projectFolderId,
        props: { app: appNamespace, kind: 'cards-dir', projId: projectId },
        cacheKey: `cards:${projectId}`,
      }),
      findOrCreateFolder(op, {
        name: 'Шаблоны',
        parentId: projectFolderId,
        props: { app: appNamespace, kind: 'templates-dir', projId: projectId },
        cacheKey: `templates:${projectId}`,
      }),
      findOrCreateFolder(op, {
        name: 'Миниатюры',
        parentId: projectFolderId,
        props: { app: appNamespace, kind: 'thumbs-dir', projId: projectId },
        cacheKey: `thumbs:${projectId}`,
      }),
    ]);
    return { rootId, projectsRootId, projectFolderId, cardsFolderId, templatesFolderId, thumbsFolderId };
  }

  async function uploadDocumentRevision(op, {
    projectId,
    projectName = 'Экспериментальный проект',
    packed,
    thumbnail,
    useGenerateIds = true,
    onProgress = () => {},
  }) {
    const folders = await ensureWorkspaceFolders(op, { projectId, projectName });
    const m = packed.manifest;
    const ids = useGenerateIds ? await generateDriveIds(op, thumbnail ? 2 : 1, retryOpts) : [];
    const pkgDriveId = ids[0] || undefined;
    const thumbDriveId = thumbnail && ids[1] ? ids[1] : undefined;

    let thumbnailFile = null;
    if (thumbnail) {
      const thumbProps = assertAppPropertiesBudget({
        app: appNamespace,
        kind: 'doc-thumb',
        projId: projectId,
        docId: m.docId,
        revId: m.revisionId,
        thumbSha: thumbnail.sha256,
      });
      thumbnailFile = await resumableUpload(op, {
        bytes: thumbnail.bytes,
        contentType: thumbnail.mime,
        metadata: {
          ...(thumbDriveId ? { id: thumbDriveId } : {}),
          name: `${m.docId}__${m.revisionId}.${thumbnail.ext}`,
          mimeType: thumbnail.mime,
          parents: [folders.thumbsFolderId],
          appProperties: thumbProps,
        },
        retryOpts,
      });
    }

    const docProps = encodeDocRevisionProperties({
      appNamespace,
      projectId,
      docId: m.docId,
      docType: m.docType,
      revId: m.revisionId,
      parentRev: m.parentRevisionId,
      docSha: packed.sha256,
      thumbId: thumbnailFile?.id || '',
      width: m.width,
      height: m.height,
      slideCount: m.slideCount,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      title: m.title,
    });

    const targetDir = m.docType === 'template' ? folders.templatesFolderId : folders.cardsFolderId;
    const packageFile = await resumableUpload(op, {
      bytes: packed.bytes,
      contentType: PACKAGE_MIME,
      metadata: {
        ...(pkgDriveId ? { id: pkgDriveId } : {}),
        name: `${safeDriveTitle(m.title, m.docId)}__${m.docId}__${m.revisionId}.kartodoc`,
        mimeType: PACKAGE_MIME,
        parents: [targetDir],
        appProperties: docProps,
      },
      onProgress,
      retryOpts,
    });

    const decoded = decodeDocRevisionProperties(packageFile);
    return {
      folders,
      thumbnailFile,
      packageFile,
      catalogEntry: decoded ? { ...decoded, heads: [{ revId: decoded.revId, revisionId: decoded.revId, parentRev: decoded.parentRev, sourceFileId: decoded.sourceFileId, sourceSha256: decoded.sourceSha256, sourceSizeBytes: decoded.sourceSizeBytes, thumbFileId: decoded.thumbFileId, updatedAt: decoded.updatedAt }], conflict: false, revisionCount: 1 } : null,
    };
  }

  async function listProjectCatalog(op, { projectId = null } = {}) {
    const qParts = [
      'trashed = false',
      `appProperties has { key='app' and value='${appNamespace}' }`,
    ];
    if (projectId) qParts.push(`appProperties has { key='projId' and value='${projectId}' }`);
    const { items, pageCount, requestCount } = await listPages(op, { q: qParts.join(' and ') });

    const revisionFiles = [];
    const thumbnailFiles = new Map();
    for (const file of items) {
      if (file.trashed || file.appProperties?.app !== appNamespace) continue;
      if (file.appProperties?.kind === 'doc-rev') revisionFiles.push(file);
      else if (file.appProperties?.kind === 'doc-thumb') thumbnailFiles.set(file.id, file);
    }
    const { entries, orphans } = resolveDocumentRevisions(revisionFiles, {
      appNamespace,
      projectId,
      thumbnailIds: new Set(thumbnailFiles.keys()),
    });
    const usedThumbs = new Set(entries.map(e => e.thumbFileId).filter(Boolean));
    for (const [thumbId, file] of thumbnailFiles) {
      if (!usedThumbs.has(thumbId) && file.appProperties?.docId) {
        orphans.push({ kind: 'unreferenced-thumbnail', docId: file.appProperties.docId, thumbFileId: thumbId });
      }
    }
    return { entries, revisionCount: revisionFiles.length, thumbnailCount: thumbnailFiles.size, orphans, pageCount, requestCount };
  }

  async function getChangesStartToken(op) {
    const data = await jsonResponse(await requestWithRetry(op, `${DRIVE_CHANGES_API}/startPageToken`, { method: 'GET' }, retryOpts));
    if (typeof data.startPageToken !== 'string' || !data.startPageToken) throw Error('Не получен startPageToken Drive API');
    return data.startPageToken;
  }

  async function listCatalogChanges(op, pageToken) {
    if (!pageToken) throw Error('Требуется pageToken для changes.list');
    const changes = [];
    let current = pageToken;
    let newStartPageToken = '';
    let pages = 0;
    while (current) {
      op.check();
      const data = await jsonResponse(await requestWithRetry(
        op,
        DRIVE_CHANGES_API + queryString({ pageToken: current, pageSize: '1000', fields: CHANGES_FIELDS, includeRemoved: 'true' }),
        { method: 'GET' },
        retryOpts
      ));
      pages++;
      if (!Array.isArray(data.changes)) throw Error('Некорректный ответ changes.list');
      for (const ch of data.changes) {
        const props = ch.file?.appProperties;
        if (ch.removed || props?.app === appNamespace) changes.push(ch);
      }
      if (data.newStartPageToken) newStartPageToken = data.newStartPageToken;
      current = data.nextPageToken || '';
      if (pages > 200) throw Error('Слишком много страниц changes.list');
    }
    return { changes, newStartPageToken: newStartPageToken || pageToken, pages };
  }

  async function downloadDocumentPackage(op, catalogEntry, { maxBytes = 128 * 1024 * 1024, remapIds = false, generateId = null, targetProjectId = null } = {}) {
    if (!catalogEntry?.sourceFileId || !catalogEntry?.sourceSha256) throw Error('Некорректная запись каталога документа');
    const bytes = await streamingDownload(op, catalogEntry.sourceFileId, {
      expectedSize: catalogEntry.sourceSizeBytes,
      maxBytes,
      expectedSha256: catalogEntry.sourceSha256,
      retryOpts,
    });
    const unpacked = await unpackDocumentPackage(bytes, { remapIds, generateId, targetProjectId });
    if (unpacked.manifest.docId !== catalogEntry.docId || unpacked.manifest.revisionId !== catalogEntry.revisionId) {
      throw Error('Содержимое .kartodoc не соответствует записи каталога');
    }
    return { bytes, ...unpacked };
  }

  async function downloadThumbnail(op, catalogEntry) {
    if (!catalogEntry?.thumbFileId) return null;
    const meta = await jsonResponse(await requestWithRetry(op, `${DRIVE_FILES_API}/${catalogEntry.thumbFileId}${queryString({ fields: CATALOG_FIELDS })}`, { method: 'GET' }, retryOpts));
    if (meta.trashed || meta.appProperties?.app !== appNamespace || meta.appProperties?.kind !== 'doc-thumb') {
      throw Error('Миниатюра документа удалена или недоступна');
    }
    const bytes = await streamingDownload(op, meta.id, {
      expectedSize: Number(meta.size),
      maxBytes: 512 * 1024,
      expectedSha256: meta.appProperties?.thumbSha || null,
      retryOpts,
    });
    return validateThumbnail(bytes, { mime: meta.mimeType || 'image/png', expectedSha256: meta.appProperties?.thumbSha || null });
  }

  return {
    ensureWorkspaceFolders,
    uploadDocumentRevision,
    listProjectCatalog,
    getChangesStartToken,
    listCatalogChanges,
    downloadDocumentPackage,
    downloadThumbnail,
    reset() { folderCache.clear(); },
  };
}
