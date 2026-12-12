import { sha256Hex } from './package.mjs';

export const CHUNK_BYTES = 8 * 1024 * 1024;
export const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
export const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable';
export const DRIVE_CHANGES_API = 'https://www.googleapis.com/drive/v3/changes';

const VALID_ID = /^[A-Za-z0-9_-]{1,200}$/;

export function cloudDriveEndpoint(value, method = 'GET') {
  const url = new URL(value);
  if (url.origin !== 'https://www.googleapis.com' || url.username || url.password || url.hash || url.searchParams.has('access_token')) {
    throw Error('Недопустимый адрес Drive API');
  }
  const m = String(method || 'GET').toUpperCase();
  const path = url.pathname;
  if (path === '/drive/v3/files' && (m === 'GET' || m === 'POST')) return url.href;
  if (path === '/drive/v3/files/generateIds' && m === 'GET') return url.href;
  const fileMatch = /^\/drive\/v3\/files\/([A-Za-z0-9_-]{1,200})$/.exec(path);
  if (fileMatch && fileMatch[1] !== 'generateIds' && (m === 'GET' || m === 'PATCH')) return url.href;
  if (/^\/drive\/v3\/files\/[A-Za-z0-9_-]{1,200}\/revisions$/.test(path) && m === 'GET') return url.href;
  if (path === '/drive/v3/changes/startPageToken' && m === 'GET') return url.href;
  if (path === '/drive/v3/changes' && m === 'GET') return url.href;
  if (path === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'resumable') {
    if (m === 'POST') return url.href;
    if (m === 'PUT' && /^[A-Za-z0-9_.-]+$/.test(url.searchParams.get('upload_id') || '')) return url.href;
  }
  throw Error(`Недопустимый запрос Drive API: ${m} ${path}`);
}

export function queryString(params) {
  return '?' + new URLSearchParams(params);
}

export async function readErrorBody(res) {
  try {
    const body = await res.clone().json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return {};
  }
}

export function classifyDriveError(status, body = {}) {
  const reasons = [
    ...(body?.error?.errors || []).map(e => e?.reason),
    ...(body?.error?.details || []).map(d => d?.reason),
  ].filter(Boolean);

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

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason || Error('Операция прервана')); return; }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(signal.reason || Error('Операция прервана')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryDelayMs(res, attempt, baseDelayMs, maxDelayMs) {
  const retryAfter = Number(res?.headers?.get?.('Retry-After'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(maxDelayMs, retryAfter * 1000);
  }
  const exp = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
  return Math.round(exp * (0.75 + Math.random() * 0.5));
}

export async function requestWithRetry(op, url, options = {}, retryOpts = {}) {
  const maxRetries = retryOpts.maxRetries ?? 3;
  const baseDelayMs = retryOpts.baseDelayMs ?? 250;
  const maxDelayMs = retryOpts.maxDelayMs ?? 4000;
  const sleep = retryOpts.sleep || defaultSleep;

  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    op.check();
    let res;
    try {
      res = await op.request(url, options);
    } catch (error) {
      op.check();
      lastError = error;
      if (attempt === maxRetries) throw error;
      await sleep(retryDelayMs(null, attempt, baseDelayMs, maxDelayMs), op.signal);
      continue;
    }
    op.check();
    if (res.ok) return res;
    const body = await readErrorBody(res);
    const info = classifyDriveError(res.status, body);
    if (!info.retryable || attempt === maxRetries) {
      throw Object.assign(Error(info.message), { code: info.code, status: res.status, retryable: info.retryable });
    }
    await sleep(retryDelayMs(res, attempt, baseDelayMs, maxDelayMs), op.signal);
  }
  throw lastError || Error('Ошибка запроса Drive API');
}

export async function jsonResponse(res) {
  let value;
  try { value = await res.json(); } catch { throw Error('Не удалось прочитать ответ Drive API.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Некорректный JSON-ответ Drive API.');
  return value;
}

export async function generateDriveIds(op, count = 1, retryOpts = {}) {
  const n = Math.max(1, Math.min(100, Math.trunc(count)));
  const res = await requestWithRetry(op, DRIVE_FILES_API + '/generateIds' + queryString({ count: String(n), space: 'drive' }), { method: 'GET' }, retryOpts);
  const data = await jsonResponse(res);
  if (!Array.isArray(data.ids) || data.ids.length !== n || data.ids.some(id => !VALID_ID.test(id))) {
    throw Error('Drive API вернул некорректный список generateIds.');
  }
  return data.ids;
}

export async function resumableUpload(op, {
  bytes,
  metadata,
  contentType = 'application/octet-stream',
  fields = 'id,name,mimeType,size,createdTime,modifiedTime,parents,trashed,appProperties,headRevisionId,version',
  chunkBytes = CHUNK_BYTES,
  onProgress = () => {},
  retryOpts = {},
} = {}) {
  op.check();
  if (!(bytes instanceof Uint8Array) || bytes.byteLength <= 0) throw Error('Нельзя загрузить пустой файл в Drive.');
  const size = bytes.byteLength;
  const sleep = retryOpts.sleep || defaultSleep;

  let initialRes;
  try {
    initialRes = await requestWithRetry(
      op,
      DRIVE_UPLOAD_API + '&' + new URLSearchParams({ fields }),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Upload-Content-Type': contentType,
          'X-Upload-Content-Length': String(size),
        },
        body: JSON.stringify(metadata),
      },
      retryOpts
    );
  } catch (error) {
    // Idempotent conflict recovery when pre-generated Drive file ID already succeeded on an earlier attempt.
    if (error.code === 'already_exists' && VALID_ID.test(metadata?.id || '')) {
      const existing = await jsonResponse(await requestWithRetry(op, `${DRIVE_FILES_API}/${metadata.id}${queryString({ fields })}`, { method: 'GET' }, retryOpts));
      if (Number(existing.size) === size && existing.appProperties?.revId === metadata.appProperties?.revId) {
        return existing;
      }
    }
    throw error;
  }

  const location = initialRes.headers.get('Location');
  let uploadUrl;
  try { uploadUrl = cloudDriveEndpoint(location, 'PUT'); }
  catch { throw Error('Drive вернул недопустимый адрес сеанса загрузки.'); }

  const uncertain = () => Object.assign(Error('Результат загрузки не подтверждён. Проверь список файлов перед повтором.'), { code: 'upload_uncertain' });
  let confirmed = 0;
  let sent = 0;
  let stalls = 0;

  const report = (phase = 'uploading') => onProgress({ sent, confirmed, total: size, phase });

  function handle308(res, max) {
    const range = res.headers.get('Range');
    const match = range && /^bytes=0-(\d+)$/.exec(range);
    const next = range === null ? 0 : match ? Number(match[1]) + 1 : NaN;
    if (!Number.isSafeInteger(next) || next < confirmed || next > max || next > size) throw uncertain();
    if (next === confirmed) {
      if (++stalls > 3) throw uncertain();
    } else {
      stalls = 0;
    }
    confirmed = next;
    report();
  }

  async function probe() {
    for (let attempt = 0; attempt < 3; attempt++) {
      op.check();
      let res;
      try {
        res = await op.request(uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Range': `bytes */${size}` },
          body: new Uint8Array(0),
        });
      } catch {
        op.check();
      }
      if (res) {
        if ([200, 201, 308].includes(res.status)) return res;
        if (res.status !== 429 && res.status < 500) {
          const info = classifyDriveError(res.status, await readErrorBody(res));
          throw Object.assign(Error(info.message), { code: info.code, status: res.status });
        }
      }
      if (attempt < 2) await sleep(retryDelayMs(res, attempt, retryOpts.baseDelayMs ?? 300, retryOpts.maxDelayMs ?? 3000), op.signal);
    }
    throw uncertain();
  }

  let completed;
  while (!completed) {
    op.check();
    const end = Math.min(confirmed + chunkBytes, size);
    let res;
    try {
      if (confirmed === size) {
        res = await probe();
      } else {
        sent = Math.max(sent, end);
        report();
        res = await op.request(uploadUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': contentType,
            'Content-Range': `bytes ${confirmed}-${end - 1}/${size}`,
          },
          body: bytes.subarray(confirmed, end),
        });
      }
    } catch {
      op.check();
      res = await probe();
    }
    if (res.status === 429 || res.status >= 500) res = await probe();
    if (res.status === 308) { handle308(res, sent); continue; }
    if (![200, 201].includes(res.status)) {
      const info = classifyDriveError(res.status, await readErrorBody(res));
      throw Object.assign(Error(info.message), { code: info.code, status: res.status });
    }
    try {
      completed = await jsonResponse(res);
      if (!VALID_ID.test(completed.id || '')) throw Error();
    } catch {
      completed = null;
      const statusRes = await probe();
      if (statusRes.status === 308) { handle308(statusRes, sent); continue; }
      try {
        completed = await jsonResponse(statusRes);
        if (!VALID_ID.test(completed.id || '')) throw Error();
      } catch {
        throw uncertain();
      }
    }
  }

  report('verify');
  const verified = await jsonResponse(await requestWithRetry(op, `${DRIVE_FILES_API}/${completed.id}${queryString({ fields })}`, { method: 'GET' }, retryOpts));
  op.check();
  if (verified.id !== completed.id || Number(verified.size) !== size) throw uncertain();
  confirmed = size;
  report('done');
  return verified;
}

export async function streamingDownload(op, fileId, {
  expectedSize = null,
  maxBytes = 128 * 1024 * 1024,
  expectedSha256 = null,
  retryOpts = {},
} = {}) {
  op.check();
  if (!VALID_ID.test(fileId || '')) throw Error('Недопустимый ID файла Drive');
  if (expectedSize !== null && expectedSize > maxBytes) {
    throw Error('Файл превышает лимит памяти устройства');
  }
  const res = await requestWithRetry(op, `${DRIVE_FILES_API}/${fileId}?alt=media`, { method: 'GET' }, retryOpts);
  const headerLength = res.headers.get('Content-Length');
  const declared = headerLength !== null ? Number(headerLength) : expectedSize;
  if (headerLength !== null && expectedSize !== null && Number(headerLength) !== expectedSize) {
    await res.body?.cancel?.();
    throw Error('Размер скачивания не совпадает с метаданными');
  }
  if (declared !== null && (!Number.isSafeInteger(declared) || declared <= 0 || declared > maxBytes)) {
    await res.body?.cancel?.();
    throw Error('Недопустимый размер скачиваемого файла');
  }
  if (!res.body?.getReader) throw Error('Потоковое чтение не поддерживается браузером');

  const chunks = [];
  let total = 0;
  const reader = res.body.getReader();
  try {
    while (true) {
      op.check();
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.length > maxBytes || (expectedSize !== null && total + value.length > expectedSize)) {
        throw Error('Скачанный поток превышает ожидаемый размер');
      }
      chunks.push(value);
      total += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  if (expectedSize !== null && total !== expectedSize) {
    throw Error('Файл скачан не полностью');
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  op.check();
  if (expectedSha256) {
    const actual = await sha256Hex(out);
    if (actual !== expectedSha256) throw Error('SHA-256 скачанного файла не совпадает');
  }
  return out;
}
