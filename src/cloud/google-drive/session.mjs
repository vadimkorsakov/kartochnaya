import { loadGoogleIdentity } from './gis.mjs';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const CLIENT_ID_KEY = 'kartochnaya-google-drive-client-id';
export const EXPIRY_WARNING_MS = 5 * 60 * 1000;
export const validClientId = value => value.length <= 512 && /^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(value);

export function formatRemainingAccess(remainingMs) {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return '';
  if (remainingMs < 60_000) return 'меньше 1 мин';
  const totalMins = Math.ceil(remainingMs / 60_000);
  if (totalMins < 60) return totalMins + ' мин';
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins ? `${hours} ч ${mins} мин` : `${hours} ч`;
}
const messages = {
  access_denied: 'Доступ не предоставлен. Можно подключить повторно.',
  popup_closed: 'Окно авторизации закрыто. Можно подключить повторно.',
  popup_failed_to_open: 'Браузер заблокировал окно Google. Разреши popup для этого сайта и нажми подключение повторно.',
  origin_mismatch: 'Адрес сайта не разрешён в Google Cloud. Проверь Authorized JavaScript origins для этого Client ID.',
};

// Validate before adding Authorization, including every resumable Location.
export function driveEndpoint(value, method = 'GET') {
  const url = new URL(value);
  if (url.origin !== 'https://www.googleapis.com' || url.username || url.password || url.hash || url.searchParams.has('access_token')) throw Error('Недопустимый адрес Drive API');
  const files = /^\/drive\/v3\/files(?:\/[A-Za-z0-9_-]+)?$/.test(url.pathname);
  const upload = url.pathname === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'resumable';
  if (!(files && (method === 'GET' || (method === 'POST' && url.pathname === '/drive/v3/files'))) && !(upload && (method === 'POST' || (method === 'PUT' && /^[A-Za-z0-9_-]+$/.test(url.searchParams.get('upload_id') || ''))))) throw Error('Недопустимый запрос Drive API');
  return url.href;
}

// Access tokens live only in this closure. No background OAuth/refresh.
export function createDriveSession({ load = loadGoogleIdentity, request = globalThis.fetch.bind(globalThis), online = () => navigator.onLine, supported = () => location.protocol === 'https:' || (location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)), changed = () => {}, expectedId = null, loginHint, validateEndpoint = driveEndpoint, warningMs = EXPIRY_WARNING_MS } = {}) {
  let clientId = '', oauth = null, token = null, expiresAt = 0;
  let state = { status: 'unconfigured', message: 'Не настроен Client ID.', account: '' };
  let generation = 0, deadline, expiry, expiringTimer, warningTickTimer, abort, lastWarningKey = '';
  const operations = new Set();
  const busy = () => ['preparing', 'authorizing', 'checking'].includes(state.status);
  const emit = (status, message, account = '', accountId = '', email) => { state = { status, message, account, accountId, email }; changed(view()); };
  function clearExpiryTimers() {
    clearTimeout(expiry);
    clearTimeout(expiringTimer);
    clearTimeout(warningTickTimer);
    expiry = expiringTimer = warningTickTimer = undefined;
  }
  function warningKeyNow() {
    if (!token || !expiresAt || state.status !== 'connected') return '';
    const remaining = expiresAt - Date.now();
    if (remaining <= 0 || remaining > warningMs) return '';
    return formatRemainingAccess(remaining);
  }
  function scheduleExpiryTimers() {
    clearExpiryTimers();
    if (!token || !expiresAt) return;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) { expire(); return; }
    expiry = setTimeout(expire, Math.min(remaining, 2147483647));
    if (state.status !== 'connected') return;
    if (remaining > warningMs) {
      expiringTimer = setTimeout(checkExpiry, Math.min(remaining - warningMs, 2147483647));
    } else if (remaining > 60_000) {
      const remIntoMinute = remaining % 60_000;
      const step = Math.max(1000, Math.min(60_000, remIntoMinute || 60_000));
      warningTickTimer = setTimeout(checkExpiry, step);
    }
  }
  function clear() {
    generation++; clearTimeout(deadline); clearExpiryTimers(); abort?.abort(); abort = null;
    for (const controller of operations) controller.abort();
    token = null; expiresAt = 0; lastWarningKey = '';
  }
  function fail(message, status = 'error') { clear(); emit(status, message); }
  function available() {
    if (!supported()) { fail('Авторизация недоступна в file://. Открой КАРТОЧНУЮ на HTTPS-сайте.'); return false; }
    if (!online()) { fail('Отсутствует интернет. Локальные проекты и ZIP доступны.', 'offline'); return false; }
    return true;
  }
  function view() {
    const now = Date.now();
    const expiredNow = Boolean(token && expiresAt > 0 && now >= expiresAt);
    if (expiredNow) {
      return {
        ...state,
        status: 'expired',
        message: 'Срок доступа истёк. Подключи Google Drive повторно.',
        clientId,
        generation,
        expiresAt: 0,
        remainingMs: 0,
        expiringSoon: false,
        ready: !!oauth,
        busy: false,
        supported: supported(),
        online: online(),
      };
    }
    const remainingMs = token && expiresAt > 0 ? Math.max(0, expiresAt - now) : 0;
    const expiringSoon = Boolean(token && state.status === 'connected' && remainingMs > 0 && remainingMs <= warningMs);
    return { ...state, clientId, generation, expiresAt, remainingMs, expiringSoon, ready: !!oauth, busy: busy(), supported: supported(), online: online() };
  }
  function configure(value) {
    clear(); clientId = value; oauth = null;
    emit(value ? 'disconnected' : 'unconfigured', value ? 'Не подключён.' : 'Не настроен Client ID.');
  }
  function adoptPrepared(oauthClient) {
    if (busy() || !clientId || !oauthClient?.initTokenClient || !available()) return false;
    clear();
    oauth = oauthClient;
    emit('disconnected', 'Авторизация подготовлена. Нажми «Подключить Google Drive», чтобы открыть окно Google.');
    return true;
  }
  async function prepare() {
    if (busy() || !clientId || !available()) return;
    clear(); const run = generation; emit('preparing', 'Подготовка авторизации…');
    try {
      const result = await load();
      if (run !== generation) return;
      oauth = result; emit('disconnected', 'Авторизация подготовлена. Нажми «Подключить Google Drive», чтобы открыть окно Google.');
    } catch { if (run === generation) fail('Не удалось загрузить Google Identity Services. Проверь интернет и блокировщики, затем повтори подготовку.'); }
  }
  function connect() {
    if (busy() || !clientId || !oauth || !available()) return;
    clear(); const run = generation;
    emit('authorizing', 'Ожидаем разрешение в окне Google…');
    deadline = setTimeout(() => { if (run === generation) fail('Время ожидания Google истекло. Подключи повторно.'); }, 120000);
    const onError = error => { if (run === generation && state.status === 'authorizing') fail(messages[error?.type || error?.error] || 'Ошибка подключения к Google. Проверь Client ID, интернет и настройки OAuth.'); };
    try {
      const client = oauth.initTokenClient({
        client_id: clientId, scope: DRIVE_SCOPE, include_granted_scopes: false,
        ...(expectedId && loginHint ? { login_hint: loginHint } : {}),
        error_callback: onError,
        callback: response => { void verify(response, run); },
      });
      // Called only from an explicit action with user activation.
      client.requestAccessToken({ prompt: expectedId ? '' : 'select_account' });
    } catch (error) { onError(error); }
  }
  async function verify(response, run) {
    if (run !== generation || state.status !== 'authorizing') return;
    clearTimeout(deadline);
    if (response?.error) { fail(messages[response.error] || 'Google отклонил авторизацию. Проверь Client ID и настройки OAuth.'); return; }
    if (typeof response?.scope !== 'string' || !response.scope.split(/\s+/).includes(DRIVE_SCOPE)) { fail('Не предоставлено разрешение drive.file. Подключи повторно и разреши доступ к файлам приложения.'); return; }
    const seconds = Number(response.expires_in);
    if (typeof response.access_token !== 'string' || !response.access_token || !Number.isFinite(seconds) || seconds <= 0) { fail('Google вернул неполный ответ авторизации. Подключи повторно.'); return; }
    token = response.access_token; expiresAt = Date.now() + Math.min(seconds * 1000, 2147483647);
    abort = new AbortController();
    deadline = setTimeout(() => { if (run === generation) fail('Drive API не ответил вовремя. Проверь интернет и подключи повторно.'); }, 15000);
    emit('checking', 'Проверяем доступ к Google Drive API…');
    scheduleExpiryTimers();
    try {
      const res = await request('https://www.googleapis.com/drive/v3/about?fields=user(permissionId,displayName,emailAddress)', {
        method: 'GET', headers: { Authorization: 'Bearer ' + token }, signal: abort.signal, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      });
      if (run !== generation) return;
      if (res.status === 401) { fail('Срок доступа истёк. Подключи Google Drive повторно.', 'expired'); return; }
      if (res.status === 403) {
        const body = await res.json().catch(() => ({}));
        if (run !== generation) return;
        const reasons = [...(body.error?.errors || []).map(e => e.reason), ...(body.error?.details || []).map(e => e.reason)];
        const disabled = reasons.some(r => ['accessNotConfigured', 'serviceDisabled', 'SERVICE_DISABLED'].includes(r));
        const permission = reasons.some(r => ['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'].includes(r));
        fail(disabled ? 'Google Drive API недоступен: включи его в Google Cloud проекте этого Client ID.' : permission ? 'Drive API: недостаточно разрешений. Подключи повторно и предоставь drive.file.' : 'Google Drive API запретил доступ (403). Проверь ограничения аккаунта, квоты и настройки API в Google Cloud.'); return;
      }
      if (!res.ok) { fail('Google Drive API временно недоступен. Подключи повторно позже.'); return; }
      const body = await res.json();
      if (run !== generation) return;
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('invalid_response');
      clearTimeout(deadline); abort = null;
      const user = body.user || {};
      if (typeof user.permissionId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(user.permissionId)) { fail('Google не подтвердил устойчивый ID аккаунта. Подключи повторно.'); return; }
      if (expectedId && user.permissionId !== expectedId) { fail('Выбран другой Google-аккаунт. Исходная запись сохранена. Выбери нужный аккаунт или добавь другой отдельно.'); return; }
      const account = typeof user.displayName === 'string' && user.displayName || typeof user.emailAddress === 'string' && user.emailAddress || '';
      if (token && Date.now() >= expiresAt) { expire(); return; }
      emit('connected', 'Google Drive подключён' + (account ? ' — ' + account : '') + '.', account, user.permissionId, user.emailAddress);
      lastWarningKey = warningKeyNow();
      scheduleExpiryTimers();
    } catch { if (run === generation) fail(online() ? 'Ошибка сети при проверке Google Drive. Подключи повторно.' : 'Отсутствует интернет. Локальные проекты и ZIP доступны.', online() ? 'error' : 'offline'); }
  }
  function expire() {
    if (token) {
      state = { ...state, status: 'expired' };
      fail('Срок доступа истёк. Подключи Google Drive повторно.', 'expired');
    }
  }
  function checkExpiry() {
    if (token && expiresAt > 0 && Date.now() >= expiresAt) {
      expire();
      return;
    }
    if (token && state.status === 'connected') {
      const nextKey = warningKeyNow();
      scheduleExpiryTimers();
      if (nextKey !== lastWarningKey) {
        lastWarningKey = nextKey;
        changed(view());
      }
    }
  }
  function networkChanged() {
    if (!online() && ['offline','expired'].includes(state.status)) return;
    if (!online() && token && state.accountId && state.status === 'connected') {
      // Preserve only an already verified, still expiring in-memory grant.
      // Abort the current generation. Never revive a login in progress.
      generation++;
      clearTimeout(expiringTimer); clearTimeout(warningTickTimer);
      expiringTimer = warningTickTimer = undefined;
      lastWarningKey = '';
      for (const controller of operations) controller.abort();
      emit('offline','Отсутствует интернет. Локальные проекты и ZIP доступны.',state.account,state.accountId,state.email);
    } else if (!online()) { fail('Отсутствует интернет. Локальные проекты и ZIP доступны.', 'offline'); }
    else if (token && Date.now() >= expiresAt) expire();
    else if (state.status === 'offline' && token && state.accountId) {
      emit('connected','Google Drive подключён.',state.account,state.accountId,state.email);
      lastWarningKey = warningKeyNow();
      scheduleExpiryTimers();
    }
    else if (state.status === 'offline') emit(clientId ? 'disconnected' : 'unconfigured', clientId ? 'Не подключён. Интернет доступен, можно подключиться.' : 'Не настроен Client ID.');
  }
  async function withDriveOperation(action, { signal: external } = {}) {
    if (token && Date.now() >= expiresAt) expire();
    if (!token || state.status !== 'connected') {
      throw Object.assign(Error('Подключи Google Drive повторно.'), {
        code: state.status === 'expired' ? 'auth_expired' : state.status === 'offline' ? 'offline' : 'auth_required',
        userMessage: true,
      });
    }
    const run = generation, controller = new AbortController(); operations.add(controller);
    const signal = external ? AbortSignal.any([controller.signal, external]) : controller.signal;
    const abortErr = () => state.status === 'expired'
      ? Object.assign(Error('Срок доступа истёк. Подключи Google Drive повторно.'), {
          code: 'auth_expired',
          status: 401,
          userMessage: true,
        })
      : Object.assign(Error('Облачная операция прервана. Проверь список копий перед повторной загрузкой.'), {
          code: 'aborted',
        });
    const check = () => {
      if (token && Date.now() >= expiresAt) expire();
      if (signal.aborted || run !== generation || !token) throw abortErr();
    };
    let rejectAbort;
    const cancelled = new Promise((_, reject) => {
      rejectAbort = () => reject(abortErr());
    });
    signal.addEventListener('abort', rejectAbort, { once: true });
    try {
      check();
      return await Promise.race([cancelled, action({ signal, check, request: async (value, options = {}) => {
        check();
        const method = options.method || 'GET', endpoint = validateEndpoint(value, method);
        const headers = new Headers(options.headers); headers.set('Authorization', 'Bearer ' + token);
        let res;
        try { res = await request(endpoint, { ...options, method, headers, signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]), credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }); }
        catch {
          check();
          const isOnline = online();
          throw Object.assign(Error(isOnline ? 'Ошибка сети или время ожидания Drive API истекло.' : 'Отсутствует интернет. Локальные проекты и ZIP доступны.'), {
            code: isOnline ? 'network_error' : 'offline',
            retryable: true,
          });
        }
        check();
        if (res.status === 401) {
          expire();
          throw Object.assign(Error('Срок доступа истёк. Подключи Google Drive повторно.'), {
            code: 'auth_expired',
            status: 401,
            userMessage: true,
          });
        }
        return res;
      } })]);
    } finally { signal.removeEventListener('abort', rejectAbort); operations.delete(controller); controller.abort(); }
  }
  return { view, configure, adoptPrepared, prepare, connect, networkChanged, withDriveOperation, checkExpiry, disconnect() { clear(); emit(clientId ? 'disconnected' : 'unconfigured', clientId ? 'Не подключён.' : 'Не настроен Client ID.'); } };
}
