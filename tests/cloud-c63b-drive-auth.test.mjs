import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openDatabase } from '../src/storage/indexeddb.mjs';
import {
  createDriveSession,
  CLIENT_ID_KEY,
  DRIVE_SCOPE,
  EXPIRY_WARNING_MS,
  formatRemainingAccess,
} from '../src/cloud/google-drive/session.mjs';
import {
  createDriveAccounts,
  ACCOUNTS_KEY,
  GIS_PREWARM_KEY,
} from '../src/cloud/google-drive/accounts.mjs';
import { createCloudLibrary } from '../src/cloud/google-drive/library.mjs';
import { loadGoogleIdentity, peekGoogleIdentity } from '../src/cloud/google-drive/gis.mjs';
import { readPreferences } from '../src/backup/archive.mjs';

globalThis.IDBKeyRange = IDBKeyRange;

const CLIENT_ID = 'c63b-test.apps.googleusercontent.com';
const OTHER_CLIENT_ID = 'c63b-other.apps.googleusercontent.com';
const flushMicrotasks = async (n = 10) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    _map: map,
  };
}

function makeFakeGis({ onRequest } = {}) {
  const configs = [];
  let requestCalls = 0;
  let initCalls = 0;
  const oauth2 = {
    initTokenClient(config) {
      initCalls++;
      configs.push(config);
      return {
        requestAccessToken(options) {
          requestCalls++;
          if (onRequest) onRequest(config, options, requestCalls);
        },
      };
    },
  };
  return {
    oauth2,
    configs,
    get requestCalls() { return requestCalls; },
    get initCalls() { return initCalls; },
  };
}

function makeMockDocument() {
  const scripts = [];
  const head = {
    append(el) {
      scripts.push(el);
    },
  };
  return {
    scripts,
    head,
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        src: '',
        async: false,
        referrerPolicy: '',
        onload: null,
        onerror: null,
        removed: false,
        remove() {
          this.removed = true;
          const idx = scripts.indexOf(this);
          if (idx >= 0) scripts.splice(idx, 1);
        },
      };
    },
  };
}

test('formatRemainingAccess formats bounded human-readable durations', () => {
  assert.equal(formatRemainingAccess(0), '');
  assert.equal(formatRemainingAccess(-5000), '');
  assert.equal(formatRemainingAccess(NaN), '');
  assert.equal(formatRemainingAccess(10_000), 'меньше 1 мин');
  assert.equal(formatRemainingAccess(59_999), 'меньше 1 мин');
  assert.equal(formatRemainingAccess(60_000), '1 мин');
  assert.equal(formatRemainingAccess(4 * 60_000 + 1), '5 мин');
  assert.equal(formatRemainingAccess(5 * 60_000), '5 мин');
  assert.equal(formatRemainingAccess(59 * 60_000 + 1000), '1 ч');
  assert.equal(formatRemainingAccess(60 * 60_000), '1 ч');
  assert.equal(formatRemainingAccess(75 * 60_000), '1 ч 15 мин');
});

test('gis.mjs: shared load, ref-counted abort, timeout, retry, and peekGoogleIdentity without OAuth calls', async t => {
  const prevDoc = globalThis.document;
  const prevGoogle = globalThis.google;
  const doc = makeMockDocument();
  globalThis.document = doc;
  delete globalThis.google;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.google = prevGoogle;
  });

  assert.equal(peekGoogleIdentity(), null);

  // Already-aborted signal never appends a script tag
  const preAbort = new AbortController();
  preAbort.abort();
  await assert.rejects(() => loadGoogleIdentity({ signal: preAbort.signal }), err => err.code === 'aborted');
  assert.equal(doc.scripts.length, 0);

  // Two callers share one script; aborting only the first keeps the script alive for the second
  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = loadGoogleIdentity({ signal: c1.signal });
  const p2 = loadGoogleIdentity({ signal: c2.signal });
  assert.equal(doc.scripts.length, 1);
  c1.abort();
  await assert.rejects(() => p1, err => err.code === 'aborted');
  assert.equal(doc.scripts.length, 1, 'script must stay while another waiter is active');

  // Aborting the last waiter removes the script and resets loader state for retry
  c2.abort();
  await assert.rejects(() => p2, err => err.code === 'aborted');
  assert.equal(doc.scripts.length, 0, 'script must be removed once all waiters abort');

  // Timeout removes script and allows subsequent retry
  const pTimeout = loadGoogleIdentity({ timeoutMs: 15_000 });
  assert.equal(doc.scripts.length, 1);
  t.mock.timers.tick(15_001);
  await assert.rejects(() => pTimeout, /gis_unavailable/);
  assert.equal(doc.scripts.length, 0);

  // Successful retry caches oauth2 without invoking initTokenClient
  const gis = makeFakeGis();
  const pOk = loadGoogleIdentity();
  assert.equal(doc.scripts.length, 1);
  globalThis.google = { accounts: { oauth2: gis.oauth2 } };
  doc.scripts[0].onload();
  assert.equal(await pOk, gis.oauth2);
  assert.equal(peekGoogleIdentity(), gis.oauth2);
  assert.equal(gis.initCalls, 0);
  assert.equal(gis.requestCalls, 0);
});

test('D1 + opt-out/opt-in GIS preparation: default zero GIS; opt-in prewarm without OAuth; 1-click sync activation; cancel/error/retry/Client ID/offline', async t => {
  const storage = makeStorage({ [CLIENT_ID_KEY]: CLIENT_ID });
  let online = true;
  let supported = true;
  let loadCalls = 0;
  let loadDeferred = null;
  const gis = makeFakeGis({
    onRequest: config => config.callback({ access_token: 'tok-opt', expires_in: 3600, scope: DRIVE_SCOPE }),
  });

  const manager = createDriveAccounts({
    storage,
    online: () => online,
    supported: () => supported,
    hasUserActivation: () => false,
    gisLoader: ({ signal }) => {
      loadCalls++;
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(Object.assign(Error('aborted'), { code: 'aborted' }));
        signal?.addEventListener('abort', onAbort, { once: true });
        loadDeferred = {
          resolve: val => { signal?.removeEventListener('abort', onAbort); resolve(val); },
          reject: err => { signal?.removeEventListener('abort', onAbort); reject(err); },
          signal,
        };
      });
    },
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => online,
      supported: () => supported,
      load: async () => gis.oauth2,
      request: async () => json({ user: { permissionId: 'acc-A', displayName: 'User A', emailAddress: 'a@example.invalid' } }),
    }),
  });
  t.after(() => manager.close());

  // Default opt-out: reload() must NOT load GIS
  manager.reload();
  assert.equal(loadCalls, 0);
  assert.equal(manager.view().gis.enabled, false);
  assert.equal(manager.view().gis.ready, false);

  // Unsupported (file://): opt-in does NOT load GIS
  supported = false;
  await manager.setGisPrewarm(true);
  assert.equal(loadCalls, 0);
  assert.equal(manager.view().gis.status, 'unsupported');
  supported = true;

  // Offline: opt-in does NOT load GIS until online
  online = false;
  await manager.setGisPrewarm(true);
  assert.equal(loadCalls, 0);
  assert.equal(manager.view().gis.status, 'offline');

  // Coming online triggers opt-in prewarm without calling initTokenClient/requestAccessToken
  online = true;
  manager.networkChanged();
  await flushMicrotasks(5);
  assert.equal(loadCalls, 1);
  assert.equal(manager.view().gis.status, 'preparing');
  assert.equal(gis.initCalls, 0);
  assert.equal(gis.requestCalls, 0);

  // Failure -> error state, retryable
  loadDeferred.reject(new Error('network_error'));
  await flushMicrotasks(5);
  assert.equal(manager.view().gis.status, 'error');
  assert.equal(gis.requestCalls, 0);

  // Retry succeeds without OAuth calls
  const retryPromise = manager.retryGisPrewarm();
  await flushMicrotasks(5);
  assert.equal(loadCalls, 2);
  loadDeferred.resolve(gis.oauth2);
  assert.equal(await retryPromise, true);
  assert.equal(manager.view().gis.status, 'ready');
  assert.equal(manager.view().gis.ready, true);
  assert.equal(gis.initCalls, 0);
  assert.equal(gis.requestCalls, 0);

  // Opt-in enabled + GIS ready -> authorize() calls requestAccessToken synchronously in 1 click!
  let syncActive = true;
  const authRes = manager.authorize();
  assert.equal(gis.requestCalls, 1, 'prepared opt-in GIS must open OAuth synchronously on first click');
  assert.equal(syncActive, true);
  syncActive = false;
  await authRes;
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A')?.session.view().status, 'connected');

  // Reconnect with prepared GIS is also synchronous in 1 click!
  const beforeReconnect = gis.requestCalls;
  const recRes = manager.reconnect('acc-A');
  assert.equal(gis.requestCalls, beforeReconnect + 1, 'reconnect must invoke requestAccessToken synchronously when GIS is ready');
  await recRes;
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A')?.session.view().status, 'connected');

  // Disabling opt-in cancels in-flight prewarm on next Client ID change
  manager.configure(OTHER_CLIENT_ID);
  await flushMicrotasks(5);
  assert.equal(loadCalls, 3, 'changing Client ID with opt-in on re-prepares cleanly');
  const firstOtherSignal = loadDeferred.signal;
  await manager.setGisPrewarm(false);
  assert.equal(firstOtherSignal.aborted, true, 'disabling opt-in must abort in-flight prewarm');
  assert.equal(manager.view().gis.enabled, false);

  // GIS_PREWARM_KEY must NEVER enter ZIP backup preferences
  const prefs = readPreferences(storage);
  assert.equal(Object.hasOwn(prefs, GIS_PREWARM_KEY), false);
  assert.equal(Object.hasOwn(prefs, CLIENT_ID_KEY), false);
});

test('slow GIS load + lost user activation never opens popup; sets activationLost and waits for second click', async t => {
  const storage = makeStorage({ [CLIENT_ID_KEY]: CLIENT_ID });
  let resolveLoad;
  let userActive = false;
  const gis = makeFakeGis({
    onRequest: config => config.callback({ access_token: 'tok-slow', expires_in: 3600, scope: DRIVE_SCOPE }),
  });

  const manager = createDriveAccounts({
    storage,
    hasUserActivation: () => userActive,
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => true,
      supported: () => true,
      load: () => new Promise(resolve => { resolveLoad = resolve; }),
      request: async () => json({ user: { permissionId: 'acc-A', displayName: 'User A' } }),
    }),
  });
  t.after(() => manager.close());
  manager.reload();

  // Seed account A disconnected (as after reload)
  storage.setItem(ACCOUNTS_KEY, JSON.stringify([{ provider: 'google-drive', id: 'acc-A', name: 'User A', clientId: CLIENT_ID }]));
  manager.reload();

  const pendingReconnect = manager.reconnect('acc-A');
  await flushMicrotasks(4);
  assert.equal(gis.requestCalls, 0);

  // GIS finishes loading after user activation expired
  userActive = false;
  resolveLoad(gis.oauth2);
  await pendingReconnect;
  assert.equal(gis.requestCalls, 0, 'must NEVER call requestAccessToken without user activation');
  assert.equal(manager.view().authorization?.ready, true);
  assert.equal(manager.view().authorization?.activationLost, true);
  assert.match(manager.view().authorization?.message, /Нажми кнопку ещё раз/);

  // Explicit second click opens synchronously
  userActive = true;
  await manager.reconnect('acc-A');
  assert.equal(gis.requestCalls, 1);
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A')?.session.view().status, 'connected');
  assert.equal(manager.view().authorization, null);
});

test('D4 + pre-expiry 5-minute warning, minute updates, tab sleep expiry, and bounded timer cleanup', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const events = [];
  const gis = makeFakeGis({
    onRequest: config => config.callback({ access_token: 'tok-warn', expires_in: 600, scope: DRIVE_SCOPE }),
  });
  const session = createDriveSession({
    online: () => true,
    supported: () => true,
    warningMs: EXPIRY_WARNING_MS,
    load: async () => gis.oauth2,
    request: async () => json({ user: { permissionId: 'acc-1', displayName: 'One' } }),
    changed: v => events.push({ status: v.status, expiringSoon: v.expiringSoon, rem: formatRemainingAccess(v.remainingMs) }),
  });
  t.after(() => session.disconnect());
  session.configure(CLIENT_ID);
  await session.prepare();
  session.connect();
  await flushMicrotasks(10);

  assert.equal(session.view().status, 'connected');
  assert.equal(session.view().expiringSoon, false);
  assert.equal(session.view().remainingMs, 600_000);

  // Advance to 4m59s remaining -> pre-expiry warning enters
  t.mock.timers.tick(301_000);
  assert.equal(session.view().status, 'connected');
  assert.equal(session.view().expiringSoon, true);
  assert.equal(formatRemainingAccess(session.view().remainingMs), '5 мин');
  assert.ok(events.some(e => e.expiringSoon === true && e.rem === '5 мин'));

  // Advance 1 minute -> warning updates
  t.mock.timers.tick(60_000);
  assert.equal(formatRemainingAccess(session.view().remainingMs), '4 мин');

  // Jump clock directly past expiresAt (simulating suspended timer) -> view() MUST report expired immediately
  t.mock.timers.setTime(1_000_000 + 605_000);
  const v = session.view();
  assert.equal(v.status, 'expired');
  assert.equal(v.expiresAt, 0);
  assert.equal(v.expiringSoon, false);
  assert.equal(v.remainingMs, 0);

  // checkExpiry transitions internal state to expired and does NOT trigger requestAccessToken
  session.checkExpiry();
  assert.equal(gis.requestCalls, 1);
  assert.equal(session.view().status, 'expired');

  // Reconnect and verify disconnect clears timers cleanly without later emits
  session.connect();
  await flushMicrotasks(10);
  assert.equal(session.view().status, 'connected');
  const countBeforeDisconnect = events.length;
  session.disconnect();
  const afterDisconnect = events.length;
  assert.ok(afterDisconnect > countBeforeDisconnect);
  t.mock.timers.tick(700_000);
  assert.equal(events.length, afterDisconnect, 'timers must be fully cleared after disconnect');
});

test('D2 + safe handover: blocked before click, blocked if op/archive lease starts during popup, and preserves live session on cancel/deny/wrong account', async t => {
  const storage = makeStorage({ [CLIENT_ID_KEY]: CLIENT_ID });
  let nextResponse = null;
  let holdPopup = false;
  let activePopupConfig = null;
  const gis = makeFakeGis({
    onRequest: config => {
      activePopupConfig = config;
      if (holdPopup) return;
      if (nextResponse?.popupError) {
        config.error_callback({ type: nextResponse.popupError });
      } else {
        config.callback({ access_token: nextResponse.token, expires_in: 3600, scope: DRIVE_SCOPE });
      }
    },
  });

  let who = 'acc-A';
  let wsBlocked = false;
  const manager = createDriveAccounts({
    storage,
    hasUserActivation: () => true,
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => true,
      supported: () => true,
      load: async () => gis.oauth2,
      request: async (url, init) => {
        const u = new URL(url);
        if (u.pathname.endsWith('/about')) {
          return json({ user: { permissionId: who, displayName: 'Google ' + who, emailAddress: who + '@example.invalid' } });
        }
        if (u.pathname === '/drive/v3/files') {
          if (init.method === 'POST') return json({ ...JSON.parse(init.body), id: 'folder-' + who });
          return json({ files: [] });
        }
        return json({});
      },
    }),
  });
  t.after(() => manager.close());
  const unsub = manager.addHandoverGuard(id => (id === 'acc-A' && wsBlocked ? 'Выполняется отправка документа.' : null));
  t.after(unsub);
  manager.reload();

  // Connect A initially
  nextResponse = { token: 'tok-gen1' };
  await manager.authorize();
  manager.authorize();
  await flushMicrotasks(10);
  const originalSession = manager.get('acc-A').session;
  assert.equal(originalSession.view().status, 'connected');

  // 1) Pre-expiry reconnect blocked BEFORE popup when workspace guard is active
  wsBlocked = true;
  const calls1 = gis.requestCalls;
  await manager.reconnect('acc-A');
  assert.equal(gis.requestCalls, calls1);
  assert.equal(manager.get('acc-A').session, originalSession);
  assert.equal(originalSession.view().status, 'connected');
  assert.match(manager.view().authNotice, /Выполняется отправка/);
  wsBlocked = false;

  // 2) Cancel popup preserves live session
  nextResponse = { popupError: 'popup_closed' };
  await manager.reconnect('acc-A');
  assert.equal(manager.get('acc-A').session, originalSession);
  assert.equal(originalSession.view().status, 'connected');

  // 3) Access denied preserves live session
  nextResponse = { token: '', popupError: 'access_denied' };
  await manager.reconnect('acc-A');
  assert.equal(manager.get('acc-A').session, originalSession);
  assert.equal(originalSession.view().status, 'connected');

  // 4) Wrong account (permissionId B instead of A) preserves live session A
  who = 'acc-B';
  nextResponse = { token: 'tok-wrong-b' };
  await manager.reconnect('acc-A');
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A').session, originalSession);
  assert.equal(originalSession.view().status, 'connected');
  assert.equal(manager.get('acc-B'), undefined);
  who = 'acc-A';

  // 5) Workspace operation starts WHILE popup is open -> completion re-checks guard & discards candidate
  holdPopup = true;
  await manager.reconnect('acc-A');
  const popupCfg = activePopupConfig;
  wsBlocked = true;
  popupCfg.callback({ access_token: 'tok-while-busy', expires_in: 3600, scope: DRIVE_SCOPE });
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A').session, originalSession, 'live session must survive when op started during popup');
  assert.equal(originalSession.view().status, 'connected');
  assert.match(manager.view().authNotice, /Сеанс не обновлён/);
  wsBlocked = false;
  holdPopup = false;

  // 6) Clean pre-expiry reconnect succeeds and swaps session atomically
  nextResponse = { token: 'tok-gen2' };
  await manager.reconnect('acc-A');
  await flushMicrotasks(10);
  assert.notEqual(manager.get('acc-A').session, originalSession);
  assert.equal(manager.get('acc-A').session.view().status, 'connected');
  assert.equal(originalSession.view().status, 'disconnected');
  assert.equal(manager.view().authNotice, '');
});

test('D3: stale targeted callback cannot resurrect deleted account, clobber replaced session, or cross Client ID', async t => {
  const storage = makeStorage({ [CLIENT_ID_KEY]: CLIENT_ID });
  const pendingConfigs = [];
  const manager = createDriveAccounts({
    storage,
    hasUserActivation: () => true,
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => true,
      supported: () => true,
      load: async () => ({
        initTokenClient(config) {
          return { requestAccessToken() { pendingConfigs.push(config); } };
        },
      }),
      request: async () => json({ user: { permissionId: 'acc-A', displayName: 'User A' } }),
    }),
  });
  t.after(() => manager.close());
  manager.reload();

  await manager.authorize();
  manager.authorize();
  pendingConfigs.at(-1).callback({ access_token: 'tok-1', expires_in: 3600, scope: DRIVE_SCOPE });
  await flushMicrotasks(10);
  const accountA = manager.get('acc-A');

  // Case A: account removed while callback is pending
  await manager.reconnect('acc-A');
  const staleRemoved = pendingConfigs.at(-1);
  manager.remove('acc-A');
  staleRemoved.callback({ access_token: 'tok-ghost', expires_in: 3600, scope: DRIVE_SCOPE });
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A'), undefined, 'deleted account must never be resurrected');

  // Re-add account A
  await manager.authorize();
  manager.authorize();
  pendingConfigs.at(-1).callback({ access_token: 'tok-2', expires_in: 3600, scope: DRIVE_SCOPE });
  await flushMicrotasks(10);
  const accA2 = manager.get('acc-A');

  // Case B: session replaced while callback is pending
  await manager.reconnect('acc-A');
  const staleReplaced = pendingConfigs.at(-1);
  const previousSession = accA2.session;
  t.after(() => previousSession.disconnect());
  const replacement = createDriveSession({
    online: () => true,
    supported: () => true,
    load: async () => ({ initTokenClient: () => ({ requestAccessToken() {} }) }),
    request: async () => json({ user: { permissionId: 'acc-A', displayName: 'User A' } }),
  });
  replacement.configure(CLIENT_ID);
  accA2.session = replacement;
  staleReplaced.callback({ access_token: 'tok-stale-session', expires_in: 3600, scope: DRIVE_SCOPE });
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A').session, replacement);
  assert.notEqual(accA2, accountA);

  // Case C: Client ID changed while callback is pending
  await manager.reconnect('acc-A');
  const staleClient = pendingConfigs.at(-1);
  manager.configure(OTHER_CLIENT_ID);
  staleClient.callback({ access_token: 'tok-old-client', expires_in: 3600, scope: DRIVE_SCOPE });
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A').session.view().status, 'disconnected');
});

test('D5: library.remote() throws typed error codes for offline, auth_expired, and auth_required', async t => {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());

  for (const [status, expectedCode] of [
    ['offline', 'offline'],
    ['expired', 'auth_expired'],
    ['disconnected', 'auth_required'],
  ]) {
    const account = {
      session: {
        view: () => ({ status, accountId: 'acc-1', clientId: CLIENT_ID }),
        withDriveOperation: () => assert.fail('must not call withDriveOperation when disconnected'),
      },
    };
    const manager = {
      get: id => (id === 'acc-1' ? account : null),
      view: () => ({ clientId: CLIENT_ID }),
    };
    const lib = createCloudLibrary({ db, manager, accountId: 'acc-1' });
    await assert.rejects(
      () => lib.listProjects(),
      err => err.code === expectedCode,
      `expected error.code === '${expectedCode}' when status === '${status}'`,
    );
  }
});

test('transient failures (403, 429, 503, network, timeout) preserve verified grant; offline->online restores valid and rejects expired', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50_000 });
  let online = true;
  let mode = 'ok';
  const gis = makeFakeGis({
    onRequest: config => config.callback({ access_token: 'tok-live', expires_in: 120, scope: DRIVE_SCOPE }),
  });
  const session = createDriveSession({
    online: () => online,
    supported: () => true,
    load: async () => gis.oauth2,
    request: async url => {
      if (url.includes('/about')) return json({ user: { permissionId: 'acc-1', displayName: 'One', emailAddress: 'one@example.invalid' } });
      if (mode === '403') return json({ error: { errors: [{ reason: 'forbidden' }] } }, 403);
      if (mode === '429') return json({}, 429);
      if (mode === '503') return json({}, 503);
      if (mode === 'network') throw new TypeError('Failed to fetch');
      if (mode === '401') return json({}, 401);
      return json({ files: [] });
    },
  });
  t.after(() => session.disconnect());
  session.configure(CLIENT_ID);
  await session.prepare();
  session.connect();
  await flushMicrotasks(10);
  assert.equal(session.view().status, 'connected');

  for (const kind of ['403', '429', '503']) {
    mode = kind;
    const res = await session.withDriveOperation(op => op.request('https://www.googleapis.com/drive/v3/files'));
    assert.equal(res.status, Number(kind));
    assert.equal(session.view().status, 'connected', `${kind} must preserve verified grant`);
  }

  mode = 'network';
  await assert.rejects(
    () => session.withDriveOperation(op => op.request('https://www.googleapis.com/drive/v3/files')),
    err => err.code === 'network_error' && err.retryable === true,
  );
  assert.equal(session.view().status, 'connected', 'transient network failure must preserve verified grant');

  // Offline -> online BEFORE expiry restores grant without re-auth
  online = false;
  session.networkChanged();
  assert.equal(session.view().status, 'offline');
  online = true;
  session.networkChanged();
  assert.equal(session.view().status, 'connected');
  assert.equal(gis.requestCalls, 1);

  // Offline -> online AFTER expiry transitions cleanly to expired without re-auth
  online = false;
  session.networkChanged();
  t.mock.timers.setTime(50_000 + 125_000);
  online = true;
  session.networkChanged();
  assert.equal(session.view().status, 'expired');
  assert.equal(gis.requestCalls, 1);

  // Real 401 expires grant immediately
  session.connect();
  await flushMicrotasks(10);
  assert.equal(session.view().status, 'connected');
  mode = '401';
  await assert.rejects(
    () => session.withDriveOperation(op => op.request('https://www.googleapis.com/drive/v3/files')),
    err => err.code === 'auth_expired' && err.status === 401,
  );
  assert.equal(session.view().status, 'expired');
});

test('D6 & D7: editor tracks authInterrupted and workspace-ui surfaces activationLost', async () => {
  const editorSrc = await readFile(new URL('../src/cloud/google-drive/editor-session.mjs', import.meta.url), 'utf8');
  assert.match(editorSrc, /authInterrupted/);
  assert.match(editorSrc, /hasActiveTransfer/);
  const wsSrc = await readFile(new URL('../src/cloud/google-drive/workspace-ui.mjs', import.meta.url), 'utf8');
  assert.match(wsSrc, /activationLost/);
  assert.match(wsSrc, /addHandoverGuard/);
  assert.match(wsSrc, /expiringSoon/);
});

test('two independent accounts A & B remain isolated; zero tokens in storage or view', async t => {
  const storage = makeStorage({ [CLIENT_ID_KEY]: CLIENT_ID });
  let picked = 'A';
  const gis = makeFakeGis({
    onRequest: config => config.callback({ access_token: 'mem-token-' + picked, expires_in: 3600, scope: DRIVE_SCOPE }),
  });
  const manager = createDriveAccounts({
    storage,
    hasUserActivation: () => true,
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => true,
      supported: () => true,
      load: async () => gis.oauth2,
      request: async (url, init) => {
        const tok = new Headers(init.headers).get('Authorization');
        const id = tok.endsWith('A') ? 'A' : 'B';
        return json({ user: { permissionId: id, displayName: 'Acc ' + id, emailAddress: id + '@example.invalid' } });
      },
    }),
  });
  t.after(() => manager.close());
  manager.reload();

  picked = 'A';
  await manager.authorize();
  manager.authorize();
  await flushMicrotasks(10);

  picked = 'B';
  await manager.authorize();
  manager.authorize();
  await flushMicrotasks(10);

  // Guard on A must NOT block B
  const unsub = manager.addHandoverGuard(id => (id === 'A' ? 'Busy A' : null));
  t.after(unsub);
  assert.equal(manager.handoverBlocked('A'), true);
  assert.equal(manager.handoverBlocked('B'), false);

  const durable = JSON.stringify([...storage._map]);
  const viewDump = JSON.stringify(manager.view());
  assert.ok(!durable.includes('mem-token-'));
  assert.ok(!viewDump.includes('mem-token-'));
  assert.ok(!JSON.stringify(manager.get('A').session.view()).includes('mem-token-'));
  assert.ok(!JSON.stringify(manager.get('B').session.view()).includes('mem-token-'));
});
