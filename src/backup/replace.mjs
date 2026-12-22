import { createBackup, readBackup, readPreferences, PREFERENCE_KEYS, STORES } from './archive.mjs';
import { existingCloudStores, formatCloudBlockers, inspectCloudStores, inspectCloudStoresInTx, WORKSPACE_PREF_KEY } from './cloud-safety.mjs';
import { runStoreTransaction } from '../storage/indexeddb.mjs';

const encode = value => JSON.stringify(value);

// Validation finishes before opening the destructive transaction. Local reads,
// cloud safety/drift inspection and all clears/puts share one atomic lock:
// another writer cannot enter the check/clear gap, and unresolved cloud
// drafts/outbox/removal/flight records abort BEFORE any store is cleared.
export async function replaceWorkspace(db, bytes, expected, checkPreferences = () => {}, options = {}) {
  const { manifest, data } = await readBackup(bytes);
  if (manifest.scope !== 'workspace') throw Error('Для замены нужен полный архив workspace');
  if (!expected || STORES.some(name => !Array.isArray(expected[name]))) throw Error('Нет страховочного снимка');
  const cloudStores = existingCloudStores(db);
  const txStores = [...STORES, ...cloudStores];
  let failure;
  try {
    await runStoreTransaction(db, txStores, 'readwrite', store => {
      const tx = store(STORES[0]).transaction;
      const abortWith = error => {
        failure ||= error;
        try { tx.abort(); } catch {}
      };
      try { checkPreferences(); } catch (error) { abortWith(error); return; }
      let remaining = STORES.length;
      let localDone = false;
      let cloudState = null;
      const maybeCommit = () => {
        if (!localDone || !cloudState) return;
        try {
          checkPreferences();
          if (cloudState.blockers.length > 0) {
            abortWith(Object.assign(
              Error(
                `Замена заблокирована: обнаружены незавершённые облачные данные или операции (${formatCloudBlockers(cloudState.blockers)}). ` +
                'Сохрани или синхронизируй их перед заменой. ZIP v1 не содержит облачные черновики и очереди.',
              ),
              { code: 'cloud_blockers', blockers: cloudState.blockers },
            ));
            return;
          }
          if (options.expectedCloud?.fingerprint && cloudState.fingerprint !== options.expectedCloud.fingerprint) {
            abortWith(Object.assign(
              Error('Облачное состояние изменилось после подготовки. Подготовь замену заново.'),
              { code: 'cloud_drift' },
            ));
            return;
          }
          // No await, normalization, ID remapping, timestamps or generated defaults.
          for (const target of STORES) {
            store(target).clear();
            for (const record of data[target]) store(target).put(record);
          }
          // Clear ONLY after proving inside this exact lock that every record in
          // cloud_* is a recoverable cache or clean stale state with zero blockers.
          for (const target of cloudStores) {
            store(target).clear();
          }
        } catch (error) { abortWith(error); }
      };
      for (const name of STORES) {
        const request = store(name).getAll();
        request.onsuccess = () => {
          try {
            if (encode(request.result) !== encode(expected[name])) {
              abortWith(Error('Локальные данные изменились после подготовки. Подготовь замену заново.'));
              return;
            }
            if (--remaining === 0) { localDone = true; maybeCommit(); }
          } catch (error) { abortWith(error); }
        };
      }
      inspectCloudStoresInTx(store, cloudStores, result => {
        cloudState = result;
        maybeCommit();
      });
    });
  } catch (error) {
    throw failure || error;
  }
  return data.preferences;
}

export function applyWorkspacePreferences(storage, preferences) {
  const failures = [];
  for (const key of PREFERENCE_KEYS) {
    try {
      if (Object.hasOwn(preferences, key)) storage.setItem(key, preferences[key]);
      else storage.removeItem(key);
    } catch { failures.push(key); }
  }
  return failures;
}

function resetCloudWorkspacePreference(storage) {
  try {
    if (storage.getItem(WORKSPACE_PREF_KEY) !== null) {
      storage.removeItem(WORKSPACE_PREF_KEY);
    }
    return [];
  } catch {
    return [WORKSPACE_PREF_KEY];
  }
}

// Only this session's protected snapshot authorizes replacement. Packaging an
// optional recovery file neither grants nor invalidates that authority.
export function createReplacementSession({ begin, end, db, storage, download, stop, reload, checkCloud = () => {} }) {
  let state = 'idle', expected, expectedCloud, preferences, workspacePref, preparing, releasing;
  const release = () => releasing ||= (async () => {
    state = 'cancelling'; expected = expectedCloud = preferences = workspacePref = null;
    try { await end(); } finally { state = 'idle'; releasing = null; }
  })();
  const cancel = async () => {
    if (state === 'committed') return;
    if (state === 'committing' || state === 'packaging') throw Error('Дождись завершения операции');
    if (state === 'preparing' || state === 'cancelling') {
      state = 'cancelling';
      await preparing?.catch(() => {});
    }
    if (state !== 'idle') await release();
  };
  return {
    committed: () => state === 'committed',
    cloudCoverage() {
      if (!expectedCloud) return null;
      return {
        hasCloudData: expectedCloud.hasCloudData,
        counts: { ...expectedCloud.counts },
        accounts: expectedCloud.accounts.map(pair => [...pair]),
        workspaceConfigured: workspacePref !== null,
      };
    },
    prepare() {
      if (state !== 'idle') return Promise.reject(Error('Операция уже начата'));
      state = 'preparing';
      preparing = (async () => { try {
        expected = await begin();
        preferences = readPreferences(storage);
        workspacePref = storage.getItem(WORKSPACE_PREF_KEY);
        if (state !== 'preparing') throw Error('Подготовка отменена');
        if (!expected || STORES.some(name => !Array.isArray(expected[name]))) throw Error('Контрольный снимок не подтверждён');
        expectedCloud = await inspectCloudStores(db());
        if (state !== 'preparing') throw Error('Подготовка отменена');
        if (expectedCloud.blockers.length > 0) {
          throw Object.assign(
            Error(
              `Замена заблокирована: обнаружены незавершённые облачные данные или операции (${formatCloudBlockers(expectedCloud.blockers)}). ` +
              'Сохрани или синхронизируй их перед заменой. ZIP v1 не содержит облачные черновики и очереди.',
            ),
            { code: 'cloud_blockers', blockers: expectedCloud.blockers },
          );
        }
        state = 'ready';
        // Do not expose mutable references to the session's comparison proof.
        return Object.fromEntries(STORES.map(name => [name, expected[name].length]));
      } catch (error) { await release(); throw error; } })();
      return preparing;
    },
    async downloadSafety({ extensions = {} } = {}) {
      if (state !== 'ready') throw Error('Сначала подготовь замену');
      state = 'packaging';
      try {
        const hasExt = extensions && Object.keys(extensions).length > 0;
        const safety = await createBackup(expected, hasExt ? { preferences, extensions } : { preferences });
        await download(new Blob([safety.bytes], { type: 'application/zip' }), safety.filename);
      } finally { state = 'ready'; }
    },
    async commit(bytes, checkActive = () => {}) {
      if (state !== 'ready') throw Error('Замена не подготовлена');
      state = 'committing';
      let restored;
      try {
        const checkPreferences = () => {
          checkActive();
          checkCloud();
          if (encode(readPreferences(storage)) !== encode(preferences)) throw Error('Настройки изменились. Подготовь замену заново');
          if (storage.getItem(WORKSPACE_PREF_KEY) !== workspacePref) throw Error('Выбранный облачный аккаунт изменился. Подготовь замену заново');
        };
        checkPreferences();
        // Recheck after asynchronous ZIP validation, before queuing any writes.
        restored = await replaceWorkspace(db(), bytes, expected, checkPreferences, { expectedCloud });
      } catch (error) { await release(); throw error; }
      state = 'committed';
      const hadCloudWorkspace = workspacePref !== null || !!expectedCloud?.hasCloudData;
      expected = expectedCloud = preferences = workspacePref = null;
      // From here no recovery write to IndexedDB is permitted, even if storage
      // or navigation fails. The stopped editor remains locked until reload.
      stop();
      const failures = applyWorkspacePreferences(storage, restored);
      if (hadCloudWorkspace) failures.push(...resetCloudWorkspacePreference(storage));
      reload(failures);
      return failures;
    },
    cancel,
  };
}
