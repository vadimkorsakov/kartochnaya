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

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeEditorDom() {
  function makeEl(tag) {
    const attrs = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id: '',
      hidden: false,
      disabled: false,
      textContent: '',
      title: '',
      dataset: {},
      children: [],
      classList: {
        add(...cs) { cs.forEach(c => classes.add(c)); },
        remove(...cs) { cs.forEach(c => classes.delete(c)); },
        toggle(c, force) {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
        contains: c => classes.has(c),
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) { this.children.push(...nodes); },
      querySelector(sel) {
        if (sel === 'span') return this._span ||= makeEl('span');
        if (sel === 'svg') return this._svg ||= makeEl('svg');
        if (sel === '.ws-update-dismiss') return this._dismiss ||= makeEl('button');
        if (sel === '.ws-update-apply') return this._apply ||= makeEl('button');
        return makeEl('div');
      },
      matches: () => false,
      contains: () => false,
      addEventListener() {},
      focus() {},
      click() {},
      set innerHTML(v) { this._html = v; },
      get innerHTML() { return this._html || ''; },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
      get className() { return [...classes].join(' '); },
      set outerHTML(_v) {},
    };
    return el;
  }
  const bySelector = new Map();
  const get = sel => {
    if (!bySelector.has(sel)) bySelector.set(sel, makeEl('div'));
    return bySelector.get(sel);
  };
  return {
    createElement: makeEl,
    body: makeEl('body'),
    querySelector: sel => (sel === 'dialog[open]' ? null : get(sel)),
    addEventListener() {},
    removeEventListener() {},
    fonts: { add() {}, delete() {} },
  };
}

function makeInMemoryLocks() {
  const held = new Set();
  return {
    async request(name, opts, cb) {
      if (opts?.ifAvailable && held.has(name)) return cb(null);
      held.add(name);
      try { return await cb({ name }); }
      finally { held.delete(name); }
    },
  };
}

test('P1-R1-1: editor transfer tracks logical lifecycle per accountId outside workspace and after tab close', async t => {
  const { installDriveEditor } = await import('../src/cloud/google-drive/editor-session.mjs');
  const { mockDrive } = await import('./cloud-drive-mock.mjs');
  const { packDocumentPackage } = await import('../src/cloud/package.mjs');

  const prevDoc = globalThis.document;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevMO = globalThis.MutationObserver;
  const prevFontFace = globalThis.FontFace;
  globalThis.document = makeEditorDom();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: true, locks: makeInMemoryLocks() },
  });
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.FontFace = class { constructor() {} async load() { return this; } };
  t.after(() => {
    globalThis.document = prevDoc;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    globalThis.MutationObserver = prevMO;
    globalThis.FontFace = prevFontFace;
  });

  const db = await openDatabase({ indexedDB: new IDBFactory() });
  t.after(() => db.close());

  const driveA = mockDrive();
  const storage = makeStorage({ [CLIENT_ID_KEY]: CLIENT_ID });
  let uploadGate = null;
  let uploadStarted = null;
  let uploadSettled = null;
  let activePopup = null;
  const reqLog = [];
  const pubLog = [];
  const gis = makeFakeGis({
    onRequest: config => {
      activePopup = config;
    },
  });

  const manager = createDriveAccounts({
    storage,
    hasUserActivation: () => true,
    peekGis: () => gis.oauth2,
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => true,
      supported: () => true,
      load: async () => gis.oauth2,
      request: async (url, init = {}) => {
        const u = new URL(url);
        reqLog.push(`${init.method || 'GET'} ${u.pathname}`);
        if (u.pathname.endsWith('/about')) {
          const auth = new Headers(init.headers).get('Authorization') || '';
          const id = auth.includes('tok-B') ? 'acc-B' : 'acc-A';
          return json({ user: { permissionId: id, displayName: 'User ' + id } });
        }
        if (init.method === 'PUT' && u.pathname === '/upload/drive/v3/files' && uploadGate) {
          const gate = uploadGate;
          uploadGate = null;
          uploadStarted?.resolve();
          await gate.promise;
        }
        return driveA.request(url, { method: init.method || 'GET', body: init.body });
      },
    }),
  });
  t.after(() => manager.close());
  manager.reload();

  // Connect A and seed a cloud project + initial doc revision
  await manager.authorize();
  if (!activePopup) {
    manager.authorize();
    await flushMicrotasks(5);
  }
  activePopup.callback({ access_token: 'tok-A-1', expires_in: 3600, scope: DRIVE_SCOPE });
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A')?.session.view().status, 'connected');

  const libA = createCloudLibrary({ db, manager, accountId: 'acc-A' });
  const proj = await libA.createProject('Proj A');
  const initialDoc = {
    id: 'doc-1',
    projectId: proj.projectId,
    type: 'card',
    title: 'Card 1',
    width: 100,
    height: 100,
    elements: [],
    createdAt: 1,
    updatedAt: 1,
  };
  const tinyPng = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  const tinyPreview = { bytes: tinyPng, ext: 'png' };
  const packed = await packDocumentPackage({
    doc: initialDoc,
    project: { id: proj.projectId, name: proj.name },
    preview: tinyPreview,
    fonts: [],
    shapeCatalog: [],
  });
  const docRow = await libA.copy(
    proj.projectId,
    [initialDoc],
    async () => packed,
    () => {},
  ).then(async () => (await libA.listDocuments(proj.projectId)).rows[0]);

  let openSession = null;
  let workspaceContext = { clientId: CLIENT_ID, accountId: 'acc-B' }; // Different workspace account B!
  const editor = installDriveEditor({
    manager,
    manage() {},
    back() {},
    refresh() {},
    host: {
      db: () => db,
      limits: () => undefined,
      verifyImage: async () => true,
      cover: d => d,
      preview: async () => tinyPreview,
      derivatives: async p => p,
      shapes: () => [],
      fonts: () => [],
      localDocs: () => [],
      open(_doc, session) { openSession = session; },
      flush: async () => true,
      tabSyncState: () => ({ open: true, clean: true, hasUndoHistory: false, busyGesture: false }),
      replaceOpenDoc() {},
      applyLinkedCloudUpdate: async () => {},
      export() {},
      leave() {},
      notify() {},
      refreshStatus() {},
      storage: {
        get context() { return workspaceContext; },
        online: true,
        rows: () => [],
        decorate: d => d,
        publish(_r, state, sending) {
          pubLog.push({ sending: Boolean(sending), dirty: Boolean(state?.dirty), error: Boolean(state?.error), conflict: Boolean(state?.conflict) });
          if (!sending && uploadSettled) {
            const done = uploadSettled;
            uploadSettled = null;
            done.resolve();
          }
        },
        scheduleCache() {},
        readProject: async () => {},
      },
    },
  });

  // Wire the exact workspace-ui handover guard contract (account-scoped editor transfer check outside workspace check)
  const unsub = manager.addHandoverGuard((accountId, { mode = 'reconnect' } = {}) => {
    if (editor.hasActiveTransfer?.(accountId)) return 'Выполняется отправка документа из редактора.';
    if (workspaceContext?.accountId === accountId) return null;
    return null;
  });
  t.after(unsub);

  // Open account A doc while workspace is B (fromWorkspace = false)
  await editor.open(docRow, proj, new AbortController().signal, false);
  assert.ok(openSession);

  // Pause next PUT at controlled barrier
  const barrier = createDeferred();
  uploadGate = barrier;
  uploadStarted = createDeferred();
  const edited = { ...initialDoc, title: 'Edited Card 1', updatedAt: 2 };
  await openSession.write(edited);

  // Start reconnect popup BEFORE upload starts
  await manager.reconnect('acc-A');
  const pendingReconnectCfg = activePopup;

  // Start upload while popup is open
  await openSession.saveNow();
  assert.equal(openSession.isTransferring(), true, `transfer must start: pubs=${JSON.stringify(pubLog)} reqs=${JSON.stringify(reqLog.slice(-6))}`);
  await uploadStarted.promise;

  // 1) Active transfer for A must block A and NOT block independent B
  assert.equal(editor.hasActiveTransfer('acc-A'), true, 'acc-A transfer must be tracked');
  assert.equal(editor.hasActiveTransfer('acc-B'), false, 'unrelated acc-B must not be blocked');
  assert.equal(manager.handoverBlocked('acc-A'), true);
  assert.equal(manager.handoverBlocked('acc-B'), false);

  // 2) Close editor tab while upload is still in flight -> logical transfer MUST stay tracked!
  openSession.close();
  assert.equal(editor.has(), false, 'tab session is already removed from open sessions');
  assert.equal(editor.hasActiveTransfer('acc-A'), true, 'closed tab in-flight transfer must still block acc-A handover');
  assert.equal(manager.handoverBlocked('acc-A'), true);

  // 3) Reconnect callback arrives while closed-tab upload is still paused -> MUST reject handover and keep original grant
  const originalSessionA = manager.get('acc-A').session;
  pendingReconnectCfg.callback({ access_token: 'tok-A-2', expires_in: 3600, scope: DRIVE_SCOPE });
  await flushMicrotasks(15);
  assert.equal(manager.get('acc-A').session, originalSessionA, 'live session A must survive while closed-tab write is active');
  assert.equal(originalSessionA.view().status, 'connected');
  assert.match(manager.view().authNotice, /Сеанс не обновлён/);

  // 4) Release upload barrier -> write completes cleanly with exactly 1 new revision (2 total)
  uploadSettled = createDeferred();
  barrier.resolve();
  await uploadSettled.promise;
  await flushMicrotasks(10);
  assert.equal(editor.hasActiveTransfer('acc-A'), false, 'transfer must clear after settlement');
  assert.equal(manager.handoverBlocked('acc-A'), false);
  const revs = [...driveA.files.values()].filter(f => !f.trashed && f.appProperties?.kind === 'doc-rev');
  assert.equal(revs.length, 2, 'must produce exactly one new revision with zero duplicates');
});

test('P1-R1-1b: inFlightUpdates are scoped per accountId and do not block unrelated account B', async t => {
  const { installDriveEditor } = await import('../src/cloud/google-drive/editor-session.mjs');
  const prevDoc = globalThis.document;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevMO = globalThis.MutationObserver;
  globalThis.document = makeEditorDom();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: true },
  });
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  t.after(() => {
    globalThis.document = prevDoc;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    globalThis.MutationObserver = prevMO;
  });

  const sourceGate = createDeferred();
  const sourceStarted = createDeferred();
  const ctxA = {
    clientId: CLIENT_ID,
    accountId: 'acc-A',
    conflicts: new Set(),
    library: {
      source: async () => {
        sourceStarted.resolve();
        await sourceGate.promise;
        throw Error('abort_after_check');
      },
    },
  };
  const editor = installDriveEditor({
    manager: { get: () => null, view: () => ({ clientId: CLIENT_ID }), handoverBlocked: () => false },
    manage() {},
    back() {},
    refresh() {},
    host: {
      db: () => null,
      limits: () => ({}),
      verifyImage: async () => true,
      tabSyncState: () => ({ open: true, clean: true, hasUndoHistory: false, busyGesture: false }),
      notify() {},
      refreshStatus() {},
      storage: {
        context: ctxA,
        rows: () => [{
          key: 'p1:d1',
          projectId: 'p1',
          docId: 'd1',
          local: { id: 'd1' },
          outdated: true,
          conflict: false,
          remote: { revisionId: 'rev-2' },
        }],
        readProject: async () => {},
      },
    },
  });

  const extPromise = editor.onExternalChanges(ctxA, new Set(['p1:d1']));
  await sourceStarted.promise;
  assert.equal(editor.hasActiveTransfer('acc-A'), true, 'in-flight update for A must block A');
  assert.equal(editor.hasActiveTransfer('acc-B'), false, 'in-flight update for A must NOT block B');
  sourceGate.resolve();
  await extPromise;
  assert.equal(editor.hasActiveTransfer('acc-A'), false);
});

test('P1-R1-2: continueAuthorization preserves reconnect mode after activationLost, cancel, and popup-time blockers', async t => {
  const storage = makeStorage({ [CLIENT_ID_KEY]: CLIENT_ID });
  let userActive = false;
  let resolveLoad = null;
  let holdPopup = false;
  let activePopup = null;
  let replaceActive = false;
  let useDeferredLoad = false;
  const guardCalls = [];
  const gis = makeFakeGis({
    onRequest: config => {
      activePopup = config;
      if (holdPopup) return;
      config.callback({ access_token: 'tok-ok', expires_in: 3600, scope: DRIVE_SCOPE });
    },
  });

  // Case 1: fresh manager (cold GIS, no cachedOAuth) -> reconnect() hits slow GIS -> activationLost -> workspace replace appears -> continueAuthorization() MUST stay in reconnect mode
  storage.setItem(ACCOUNTS_KEY, JSON.stringify([{ provider: 'google-drive', id: 'acc-A', name: 'Google A', clientId: CLIENT_ID }]));
  const coldManager = createDriveAccounts({
    storage,
    hasUserActivation: () => userActive,
    peekGis: () => null,
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => true,
      supported: () => true,
      load: () => new Promise(r => { resolveLoad = r; }),
      request: async () => json({ user: { permissionId: 'acc-A', displayName: 'Google A' } }),
    }),
  });
  t.after(() => coldManager.close());
  const coldUnsub = coldManager.addHandoverGuard((id, info) => {
    guardCalls.push({ id, mode: info?.mode });
    if (replaceActive && info?.mode === 'reconnect') return 'Подготовлена замена рабочего пространства.';
    return null;
  });
  t.after(coldUnsub);
  coldManager.reload();

  userActive = false;
  const slowReconnect = coldManager.reconnect('acc-A');
  await flushMicrotasks(4);
  resolveLoad(gis.oauth2);
  await slowReconnect;
  assert.equal(coldManager.view().authorization?.activationLost, true);
  assert.equal(coldManager.view().authorization?.mode, 'reconnect');

  replaceActive = true;
  userActive = true;
  const callsBefore1 = gis.requestCalls;
  assert.equal(typeof coldManager.continueAuthorization, 'function', 'manager must expose continueAuthorization');
  await coldManager.continueAuthorization();
  assert.equal(gis.requestCalls, callsBefore1, 'must NOT open popup when reconnect candidate is blocked by workspace replace');
  assert.match(coldManager.view().authNotice, /замена рабочего пространства/);
  replaceActive = false;
  coldManager.close();

  const manager = createDriveAccounts({
    storage,
    hasUserActivation: () => userActive,
    peekGis: () => (useDeferredLoad ? null : gis.oauth2),
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => true,
      supported: () => true,
      load: () => (useDeferredLoad ? new Promise(r => { resolveLoad = r; }) : Promise.resolve(gis.oauth2)),
      request: async () => json({ user: { permissionId: 'acc-A', displayName: 'Google A' } }),
    }),
  });
  t.after(() => manager.close());
  const unsub = manager.addHandoverGuard((id, info) => {
    guardCalls.push({ id, mode: info?.mode });
    if (replaceActive && info?.mode === 'reconnect') return 'Подготовлена замена рабочего пространства.';
    return null;
  });
  t.after(unsub);
  manager.reload();

  // Connect A initially (call twice so initial setup works even on pre-fix HEAD)
  userActive = true;
  await manager.authorize();
  if (manager.get('acc-A').session.view().status !== 'connected') {
    manager.authorize();
    await flushMicrotasks(10);
  }
  const originalSession = manager.get('acc-A').session;
  assert.equal(originalSession.view().status, 'connected');

  // Case 2: reconnect() popup cancelled -> verified archive lease created -> continueAuthorization() MUST keep archive lease intact
  holdPopup = true;
  await manager.reconnect('acc-A');
  activePopup.error_callback({ type: 'popup_closed' });
  await flushMicrotasks(5);
  assert.equal(manager.view().authorization?.mode, 'reconnect');

  // Simulate verified ZIP downloaded for acc-A (archive lease active)
  const accA = manager.get('acc-A');
  const origDownload = accA.client.download;
  accA.client.download = async () => ({ bytes: new Uint8Array([1, 2, 3]), filename: 'a.zip', projects: 1, warnings: [] });
  await manager.downloadArchive('acc-A', 'file-1', 1024);
  accA.client.download = origDownload;
  manager.checkArchive();

  const callsBefore2 = gis.requestCalls;
  await manager.continueAuthorization();
  assert.equal(gis.requestCalls, callsBefore2, 'must NOT open popup during active archive lease');
  manager.checkArchive(); // Must NOT have cleared the verified archive lease!
  assert.equal(manager.get('acc-A').session, originalSession);

  // Case 3: continueAuthorization() after archive cleared opens popup -> archive appears WHILE popup is open -> callback MUST discard candidate & preserve archive
  manager.clearArchive();
  holdPopup = true;
  await manager.continueAuthorization();
  const inFlightPopup = activePopup;
  accA.client.download = async () => ({ bytes: new Uint8Array([4, 5, 6]), filename: 'b.zip', projects: 1, warnings: [] });
  await manager.downloadArchive('acc-A', 'file-2', 1024);
  accA.client.download = origDownload;
  inFlightPopup.callback({ access_token: 'tok-stale-reconnect', expires_in: 3600, scope: DRIVE_SCOPE });
  await flushMicrotasks(10);
  manager.checkArchive(); // Verified archive lease MUST survive!
  assert.equal(manager.get('acc-A').session, originalSession);
  assert.match(manager.view().authNotice, /Сеанс не обновлён/);
  manager.clearArchive();

  // Case 4: explicit authorize('acc-A') still preserves existing C6.3-A contract (mode: 'authorize', clears archive)
  accA.client.download = async () => ({ bytes: new Uint8Array([7, 8, 9]), filename: 'c.zip', projects: 1, warnings: [] });
  await manager.downloadArchive('acc-A', 'file-3', 1024);
  accA.client.download = origDownload;
  holdPopup = false;
  replaceActive = true; // workspace replace blocks reconnect, NOT explicit authorize
  manager.authorize('acc-A');
  await flushMicrotasks(10);
  assert.throws(() => manager.checkArchive(), /исходного/);
  assert.notEqual(manager.get('acc-A').session, originalSession);
});

test('P2-R1-3: opt-out keeps cold zero GIS, but uses already-loaded GIS synchronously on first click for new and targeted authorize', async t => {
  const storage = makeStorage({ [CLIENT_ID_KEY]: CLIENT_ID });
  let externalGis = null;
  let loadCalls = 0;
  let resolveLoad = null;
  let userActive = false;
  const gis = makeFakeGis({
    onRequest: config => config.callback({ access_token: 'tok-sync', expires_in: 3600, scope: DRIVE_SCOPE }),
  });

  const manager = createDriveAccounts({
    storage,
    hasUserActivation: () => userActive,
    peekGis: () => externalGis,
    gisLoader: () => { loadCalls++; return Promise.resolve(gis.oauth2); },
    sessionFactory: opts => createDriveSession({
      ...opts,
      online: () => true,
      supported: () => true,
      load: () => { loadCalls++; return new Promise(r => { resolveLoad = r; }); },
      request: async () => json({ user: { permissionId: 'acc-A', displayName: 'User A' } }),
    }),
  });
  t.after(() => manager.close());
  manager.reload();

  // Cold opt-out: zero GIS before click
  assert.equal(manager.view().gis.enabled, false);
  assert.equal(loadCalls, 0);

  // Slow cold GIS load with lost activation: never opens popup, sets activationLost
  const coldPrep = manager.authorize();
  await flushMicrotasks(3);
  assert.equal(loadCalls, 1);
  assert.equal(gis.requestCalls, 0);
  userActive = false;
  resolveLoad(gis.oauth2);
  await coldPrep;
  assert.equal(gis.requestCalls, 0);
  assert.equal(manager.view().authorization?.activationLost, true);

  // Now GIS is genuinely loaded in the page even though opt-in prewarm is still OFF
  externalGis = gis.oauth2;
  manager.cancelAuthorization();
  userActive = true;

  // 1) New account authorize() MUST open OAuth synchronously on FIRST click without extra load
  const loadsBeforeAdd = loadCalls;
  manager.authorize();
  assert.equal(gis.requestCalls, 1, 'authorize() must open OAuth synchronously on first click when GIS is already loaded even under opt-out');
  assert.equal(loadCalls, loadsBeforeAdd);
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A')?.session.view().status, 'connected');

  // 2) Targeted authorize('acc-A') after disconnect MUST also open OAuth synchronously on FIRST click
  manager.disconnect('acc-A');
  const callsBeforeTarget = gis.requestCalls;
  manager.authorize('acc-A');
  assert.equal(gis.requestCalls, callsBeforeTarget + 1, 'targeted authorize(id) must open OAuth synchronously on first click when GIS is already loaded even under opt-out');
  await flushMicrotasks(10);
  assert.equal(manager.get('acc-A')?.session.view().status, 'connected');
});
