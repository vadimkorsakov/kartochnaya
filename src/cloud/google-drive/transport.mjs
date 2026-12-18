import { driveEndpoint } from './session.mjs';

export const CHUNK_BYTES = 8 * 1024 * 1024;
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,mimeType,size,createdTime,modifiedTime,ownedByMe,version,headRevisionId,sha256Checksum,parents,trashed,appProperties';
export const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id);
const query = params => '?' + new URLSearchParams(params);
export function classifyDriveError(status, body = {}) {
  const reasons = [
    ...(Array.isArray(body?.error?.errors) ? body.error.errors : []).map(e => e?.reason),
    ...(Array.isArray(body?.error?.details) ? body.error.details : []).map(d => d?.reason),
  ].filter(Boolean);

  const message = String(body?.error?.message || '');
  if (status === 410 || (status === 400 && (reasons.some(r => ['invalid', 'invalidParameter', 'invalidChangeToken', 'invalidPageToken'].includes(r)) ||
      /pageToken|startPageToken|change.?token/i.test(message)))) {
    return { code: 'invalid_change_token', status, retryable: false, message: 'Позиция синхронизации устарела. Выполняем полную сверку каталога.' };
  }
  if (status === 401) return { code: 'auth_expired', status, retryable: false, message: 'Срок доступа истёк (401). Подключи Google Drive повторно.' };
  if (status === 403) {
    if (reasons.some(r => ['storageQuotaExceeded', 'quotaExceeded'].includes(r))) {
      return { code: 'storage_quota', status, retryable: false, message: 'Недостаточно места в Google Drive (403 storageQuotaExceeded).' };
    }
    if (reasons.some(r => ['userRateLimitExceeded', 'rateLimitExceeded'].includes(r))) {
      return { code: 'rate_limit', status, retryable: true, message: 'Превышена минутная квота запросов Drive API (403).' };
    }
    if (reasons.some(r => ['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'].includes(r))) {
      return { code: 'insufficient_permissions', status, retryable: false, message: 'Недостаточно разрешений Drive API (403). Проверь scope drive.file.' };
    }
    if (reasons.some(r => ['accessNotConfigured', 'serviceDisabled', 'SERVICE_DISABLED'].includes(r))) {
      return { code: 'service_disabled', status, retryable: false, message: 'Google Drive API отключён в проекте Google Cloud (403).' };
    }
    return { code: 'forbidden', status, retryable: false, message: 'Drive API запретил доступ (403). Проверь разрешения аккаунта.' };
  }
  if (status === 404) return { code: 'not_found', status, retryable: false, message: 'Файл или папка в Google Drive не найдены (404).' };
  if (status === 409) return { code: 'already_exists', status, retryable: false, message: 'Файл с таким ID уже существует в Google Drive (409).' };
  if (status === 429) return { code: 'rate_limit', status, retryable: true, message: 'Превышен лимит запросов Drive API (429).' };
  if (status >= 500) return { code: 'server_error', status, retryable: true, message: `Временная ошибка сервера Google Drive (${status}).` };
  return { code: 'http_error', status, retryable: false, message: `Ошибка Drive API (${status}).` };
}

const CHANGES = 'https://www.googleapis.com/drive/v3/changes';
const uncertain = () => Object.assign(Error('Результат операции Drive не подтверждён. Проверь список файлов перед повтором.'), {code:'uncertain'});

// Extend only the account session used by the app. Keep the original ZIP
// endpoint policy available to existing callers and the C0 compatibility tests.
export function documentDriveEndpoint(value, method = 'GET') {
  const url = new URL(value);
  if (url.origin !== 'https://www.googleapis.com' || url.username || url.password || url.hash ||
      url.searchParams.has('access_token') || url.searchParams.has('oauth_token') ||
      [...url.searchParams.keys()].some(k => url.searchParams.getAll(k).length !== 1))
    throw Error('Недопустимый адрес Drive API');
  if (method === 'GET' && /^\/drive\/v3\/changes(?:\/startPageToken)?$/.test(url.pathname)) return url.href;
  if (method === 'PATCH' && /^\/drive\/v3\/files\/(?!generateIds$)[a-zA-Z0-9_-]{1,200}$/.test(url.pathname) &&
      [...url.searchParams.keys()].every(k => k === 'fields')) return url.href;
  if (method === 'PUT' && url.pathname === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'resumable' &&
      /^[a-zA-Z0-9_.-]+$/.test(url.searchParams.get('upload_id') || '')) return url.href;
  return driveEndpoint(url.href, method);
}

function fileUrl(id) {
  if (!validId(id) || id === 'generateIds') throw Error('Недопустимый ID файла');
  return API + '/' + id;
}
async function failure(res) {
  const body = await res.json().catch(() => ({}));
  const info = classifyDriveError(res.status, body);
  return Object.assign(Error(info.message), info);
}

export function retryDelay(res, attempt) {
  const hint = res?.headers.get('Retry-After');
  const ms = !hint ? 0 : /^\d+$/.test(hint) ? Number(hint)*1000 : Date.parse(hint)-Date.now();
  return Math.max(ms || 0, 250 * 2**attempt);
}
function delay(op, ms) {
  op.check();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(op.signal.reason); };
    const timer = setTimeout(() => { op.signal?.removeEventListener('abort', abort); resolve(); }, ms);
    op.signal?.addEventListener('abort', abort, { once:true });
  });
}

// Only GET and zero-byte status probes can be repeated automatically.
async function request(op, url, init, probe = false) {
  const method = init?.method || 'GET';
  documentDriveEndpoint(url, method);
  for (let attempt = 0; ; attempt++) {
    op.check();
    let res;
    try { res = await op.request(url, init); }
    catch (error) {
      if (error?.code === 'auth_expired' || error?.code === 'auth_required') throw error;
      op.check();
      if ((!probe && method !== 'GET') || attempt >= 2) {
        if (method !== 'GET') throw uncertain();
        throw Object.assign(Error(error?.message || 'Ошибка сети Drive API'), { code: error?.code || 'network_error', retryable: true });
      }
    }
    op.check();
    if (res?.ok || (probe && res?.status === 308)) return res;
    const error = res && await failure(res);
    if (error && !error.retryable) throw error;
    const ms = retryDelay(res, attempt);
    if ((!probe && method !== 'GET') || attempt >= 2 || ms > 30000) {
      if (probe || (method !== 'GET' && res.status >= 500)) throw uncertain();
      throw error;
    }
    await delay(op, ms);
  }
}
async function json(response) {
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Некорректное подтверждение Drive API');
  return data;
}
export async function metadata(op, id) {
  const file = await json(await request(op, fileUrl(id) + query({fields:FIELDS})));
  op.check();
  if (file.id !== id) throw uncertain();
  return file;
}
async function paginate(op, fetchPage, visit, first = '') {
  const seen = new Set();
  let token = first;
  do {
    if (typeof token !== 'string' || seen.has(token) || seen.size >= 1000) throw Error('Пагинация Drive повреждена или превышен лимит');
    seen.add(token);
    const data = await json(await request(op, fetchPage(token)));
    op.check();
    await visit(data);
    token = data.nextPageToken ?? '';
  } while (token !== '');
}
export async function pages(op, { q, orderBy = 'createdTime', pageSize = 100 }, visit) {
  return paginate(op, pageToken => API + query({
    q, orderBy, pageSize, fields:'nextPageToken,incompleteSearch,files(' + FIELDS + ')', ...(pageToken && {pageToken}),
  }), data => {
    if (data.incompleteSearch || !Array.isArray(data.files)) throw Error('Неполный список Drive');
    return visit(data.files);
  });
}
export async function startPageToken(op) {
  const data = await json(await request(op, CHANGES + '/startPageToken?fields=startPageToken'));
  if (!data.startPageToken || typeof data.startPageToken !== 'string') throw Error('Нет токена изменений Drive');
  return data.startPageToken;
}
export async function changes(op, token, visit) {
  if (!token) throw Error('Нужен токен изменений Drive');
  let next;
  await paginate(op, pageToken => CHANGES + query({
    pageToken, pageSize:1000, spaces:'drive', includeRemoved:'true',
    fields:'nextPageToken,newStartPageToken,changes(fileId,removed,time,file(' + FIELDS + '))',
  }), data => {
    if (!Array.isArray(data.changes)) throw Error('Повреждён список изменений Drive');
    next = data.newStartPageToken;
    return visit(data.changes, { nextPageToken: data.nextPageToken || '', newStartPageToken: data.newStartPageToken || '' });
  }, token);
  if (typeof next !== 'string' || !next) throw Error('Нет следующего токена Drive');
  return next;
}
export async function generateIds(op, count = 1) {
  if (!Number.isInteger(count) || count < 1 || count > 1000) throw Error('Некорректное число ID');
  const { ids } = await json(await request(op, API + '/generateIds' + query({count, space:'drive', fields:'ids'})));
  if (!Array.isArray(ids) || new Set(ids).size !== count || ids.length !== count || !ids.every(validId)) throw Error('Некорректные ID Drive');
  return ids;
}

async function writeMetadata(op, url, method, data) {
  const res = await request(op, url + query({fields:FIELDS}), {
    method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
  });
  const result = await json(res).catch(() => { throw uncertain(); });
  if (!validId(result.id)) throw uncertain();
  return result;
}
export async function patchMetadata(op, id, data) {
  if (!Object.keys(data).length || Object.keys(data).some(k => !['name','description','appProperties'].includes(k)))
    throw Error('Изменение этого поля запрещено');
  const file = await writeMetadata(op, fileUrl(id), 'PATCH', data);
  if (file.id !== id) throw uncertain();
  return file;
}
const TRASHABLE_KINDS = new Set([
  'doc-rev', 'doc-thumb', 'project-meta', 'doc-meta', 'rev-meta',
  'res-meta', 'folder-meta', 'font-meta',
]);
const META_TRASH_KINDS = new Set([
  'project-meta', 'doc-meta', 'rev-meta', 'res-meta', 'folder-meta', 'font-meta',
]);

function matchesTrashIdentity(p, expected) {
  if (p.kind === 'res-meta') return p.projId === expected.projectId && validId(expected.resId) && p.resId === expected.resId;
  if (p.kind === 'folder-meta') return p.projId === expected.projectId && validId(expected.folderId) && p.folderId === expected.folderId;
  if (p.kind === 'font-meta') return validId(expected.fontId) && p.fontId === expected.fontId;
  return p.projId === expected.projectId && p.docId === expected.docId && p.revId === expected.revisionId;
}

// Only lifecycle operations can trash a verified, individually owned binary.
// Shared content-addressed blobs (asset-blob, asset-thumb, font-blob) are never trashed here.
export async function trashBinary(op, expected, { allowMissing = false } = {}) {
  let file;
  try { file = await metadata(op, expected.id); }
  catch (error) {
    if (allowMissing && error?.code === 'not_found') return;
    throw error;
  }
  const p = file.appProperties;
  const expectedShaProp = p?.kind === 'doc-thumb'
    ? p.thumbSha
    : META_TRASH_KINDS.has(p?.kind) ? p.metaSha : p?.docSha;
  if (!file.ownedByMe || !expected.sha || file.sha256Checksum !== expected.sha ||
      file.mimeType === FOLDER_MIME || file.mimeType !== expected.mime ||
      file.parents?.length !== 1 || file.parents[0] !== expected.parent ||
      p?.app !== 'karto-cloud-v1' || p.kind !== expected.kind ||
      !TRASHABLE_KINDS.has(p.kind) ||
      !matchesTrashIdentity(p, expected) ||
      expectedShaProp !== expected.sha)
    throw Object.assign(Error('Принадлежность файла Drive не подтверждена. Обнови список и проверь проект.'), {
      code: 'ownership_mismatch',
      userMessage: true,
    });
  if (file.trashed) return;
  const result = await writeMetadata(op,fileUrl(file.id),'PATCH',{trashed:true});
  if (result.id !== file.id || !result.trashed) throw uncertain();
}
export async function createFile(op, data) {
  if (data.id != null) fileUrl(data.id);
  try {
    const file = await writeMetadata(op, API, 'POST', data);
    if (data.id && file.id !== data.id) throw uncertain();
    return file;
  } catch (error) {
    if (!data.id || !['already_exists','uncertain'].includes(error.code)) throw error;
    return reconcile(op, data);
  }
}
export const createFolder = (op, data) => createFile(op, {...data, mimeType:FOLDER_MIME});

async function reconcile(op, data, size) {
  const file = await metadata(op, data.id).catch(error => {
    op.check();
    if (error.status === 404) throw uncertain();
    throw error;
  });
  if (file.trashed || file.mimeType !== data.mimeType || file.name !== data.name ||
      (size != null && Number(file.size) !== size) ||
      data.parents?.some(id => !file.parents?.includes(id)) ||
      Object.entries(data.appProperties || {}).some(([k,v]) => file.appProperties?.[k] !== v)) throw uncertain();
  return file;
}

export async function resumableUpload(op, bytes, data, { maxBytes, progress = () => {} }) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || !Number.isSafeInteger(maxBytes) || bytes.length > maxBytes)
    throw Error('Файл превышает лимит загрузки');
  if (data.id != null) fileUrl(data.id);
  try {
    return await send(op, bytes, data, progress);
  } catch (error) {
    op.check();
    if (!data.id || !['uncertain','already_exists'].includes(error.code)) throw error;
    return reconcile(op, data, bytes.length);
  }
}
async function send(op, bytes, data, progress) {
  const size = bytes.length;
  const initial = await request(op, UPLOAD, {
    method:'POST', headers:{ 'Content-Type':'application/json', 'X-Upload-Content-Type':data.mimeType, 'X-Upload-Content-Length':String(size) },
    body:JSON.stringify(data),
  });
  let url;
  try { url = documentDriveEndpoint(initial.headers.get('Location'), 'PUT'); }
  catch { throw Error('Drive вернул недопустимый адрес сеанса загрузки.'); }
  let confirmed = 0, sent = 0, stalls = 0;
  const report = () => progress({ sent, confirmed, total: size });
  function incomplete(res, max) {
    const range = res.headers.get('Range');
    const match = range && /^bytes=0-(\d+)$/.exec(range);
    const next = range === null ? 0 : match ? Number(match[1]) + 1 : NaN;
    if (!Number.isSafeInteger(next) || next < confirmed || next > max || next > size) throw uncertain();
    if (next === confirmed) { if (++stalls > 3) throw uncertain(); } else stalls = 0;
    confirmed = next; report();
  }
  async function probe() {
    return request(op, url, { method:'PUT', headers:{ 'Content-Range':'bytes */' + size }, body:new Uint8Array(0) }, true);
  }
  let result, failures = 0;
  while (!result) {
    op.check();
    const end = Math.min(confirmed + CHUNK_BYTES, size);
    let res;
    if (confirmed === size) res = await probe();
    else {
      sent = Math.max(sent, end);
      report();
      try {
        res = await op.request(url, {
          method:'PUT', headers:{ 'Content-Type':data.mimeType, 'Content-Range':`bytes ${confirmed}-${end-1}/${size}` },
          body:bytes.subarray(confirmed, end),
        });
      } catch { op.check(); }
      if (!res || (!res.ok && res.status !== 308)) {
        const error = res && await failure(res);
        if (error && !error.retryable) throw error;
        const ms = retryDelay(res, failures++);
        if (failures > 5 || ms > 30000) throw uncertain();
        await delay(op, ms);
        res = await probe();
      }
    }
    if (res.status === 308) { incomplete(res, sent); continue; }
    if (![200,201].includes(res.status)) throw uncertain();
    result = await json(res).catch(() => null);
    if (!validId(result?.id)) {
      const status = await probe();
      result = null;
      if (status.status === 308) { incomplete(status, sent); continue; }
      result = await json(status).catch(() => null);
      if (!validId(result?.id)) throw uncertain();
    }
  }
  if (data.id && data.id !== result.id) throw uncertain();
  progress({ sent, confirmed, total:size, phase:'verify' });
  const file = await reconcile(op, {...data, id:result.id}, size);
  confirmed = size;
  report();
  return file;
}

export async function downloadMedia(op, id, size, maxBytes) {
  if (!Number.isSafeInteger(size) || size <= 0 || !Number.isSafeInteger(maxBytes) || size > maxBytes)
    throw Error('Файл превышает бюджет памяти устройства');
  const res = await request(op, fileUrl(id) + '?alt=media');
  const length = res.headers.get('Content-Length');
  if (length !== null && Number(length) !== size) { await res.body?.cancel(); throw Error('Размер скачивания не совпадает с metadata.'); }
  if (!res.body?.getReader) throw Error('Браузер не поддерживает ограниченное потоковое скачивание.');
  let bytes;
  try { bytes = new Uint8Array(size); } catch { await res.body.cancel(); throw Error('Недостаточно памяти для файла. Освободи память или используй компьютер.'); }
  const reader = res.body.getReader(); let offset = 0;
  try {
    while (true) {
      op.check(); const { done, value } = await reader.read(); if (done) break;
      if (value.length > size - offset) throw Error('Содержимое превышает допустимый размер файла.');
      bytes.set(value, offset); offset += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  if (offset !== size) throw Error('Файл скачан не полностью.');
  op.check();
  return bytes;
}
