export const GIS_URL = 'https://accounts.google.com/gsi/client';
let activeLoad = null;

export function peekGoogleIdentity() {
  return globalThis.google?.accounts?.oauth2?.initTokenClient ? globalThis.google.accounts.oauth2 : null;
}

function abortError() {
  return Object.assign(new Error('Загрузка Google Identity Services отменена.'), { name: 'AbortError', code: 'aborted' });
}

// Called only by an explicit preparation action or opt-in GIS prewarm, never during editor startup.
export function loadGoogleIdentity({ signal, timeoutMs = 15000 } = {}) {
  const ready = peekGoogleIdentity();
  if (ready) return Promise.resolve(ready);
  if (signal?.aborted) return Promise.reject(abortError());

  if (!activeLoad) {
    const script = document.createElement('script');
    const state = { script, timer: null, waiters: new Set(), finished: false };
    activeLoad = state;

    const cleanupWaiter = waiter => {
      if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort);
    };
    const finish = ok => {
      if (state.finished) return;
      state.finished = true;
      clearTimeout(state.timer);
      script.onload = script.onerror = null;
      if (activeLoad === state) activeLoad = null;
      const oauth = ok ? peekGoogleIdentity() : null;
      const waiters = [...state.waiters];
      state.waiters.clear();
      if (!oauth) script.remove();
      for (const waiter of waiters) {
        cleanupWaiter(waiter);
        if (oauth) waiter.resolve(oauth);
        else waiter.reject(new Error('gis_unavailable'));
      }
    };

    state.finish = finish;
    state.timer = setTimeout(() => finish(false), timeoutMs);
    script.src = GIS_URL;
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    document.head.append(script);
  }

  const state = activeLoad;
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject, signal, onAbort: null };
    if (signal) {
      waiter.onAbort = () => {
        if (state.finished || !state.waiters.has(waiter)) return;
        state.waiters.delete(waiter);
        signal.removeEventListener('abort', waiter.onAbort);
        waiter.reject(abortError());
        if (state.waiters.size === 0 && !state.finished) {
          state.finished = true;
          clearTimeout(state.timer);
          state.script.onload = state.script.onerror = null;
          state.script.remove();
          if (activeLoad === state) activeLoad = null;
        }
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
    }
    state.waiters.add(waiter);
  });
}
