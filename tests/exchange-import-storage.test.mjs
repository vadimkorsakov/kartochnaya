import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { openDatabase, runStoreRequest } from '../src/storage/indexeddb.mjs';
import { commitExchangeDocuments } from '../src/storage/exchange-import.mjs';

const target = { id: 'target', createdAt: 1 };
const original = { id: 'original', projectId: target.id, title: 'original data' };
const newDocs = ['a', 'b'].map(id => ({ id, projectId: target.id }));
const current = () => {};

async function setup() {
  const factory = new IDBFactory();
  const open = () => openDatabase({ indexedDB: factory });
  const db = await open();
  await runStoreRequest(db, 'projects', 'readwrite', store => store.add(target));
  await runStoreRequest(db, 'docs', 'readwrite', store => store.add(original));
  return { db, open };
}
const records = db => runStoreRequest(db, 'docs', 'readonly', store => store.getAll());

test('collision on second add leaves existing records intact, then retry and reload persist the whole batch', async () => {
  const { db, open } = await setup();
  await assert.rejects(commitExchangeDocuments(db, target, [newDocs[0], { ...original, title: 'overwrite' }], current),
    { name: 'ConstraintError' });
  assert.deepEqual(await records(db), [original]);
  await commitExchangeDocuments(db, target, newDocs, current);
  db.close();
  const reloaded = await open();
  assert.deepEqual(await records(reloaded), [...newDocs, original]);
  reloaded.close();
});

test('missing or recreated project, superseded context and cancellation do not create documents', async () => {
  const { db } = await setup();
  const attempt = check => commitExchangeDocuments(db, target, newDocs, check);
  let checks = 0;
  await assert.rejects(attempt(() => { if (++checks > 1) throw Error('project changed'); }), /project changed/);
  await assert.rejects(attempt(() => { throw new DOMException('cancelled', 'AbortError'); }), { name: 'AbortError' });
  await runStoreRequest(db, 'projects', 'readwrite', store => store.delete(target.id));
  const destination = error => error.diagnostic?.code === 'import.destination';
  await assert.rejects(attempt(current), destination);
  await runStoreRequest(db, 'projects', 'readwrite', store => store.add({ ...target, createdAt: 2 }));
  await assert.rejects(attempt(current), destination);
  assert.deepEqual(await records(db), [original]);
  db.close();
  await assert.rejects(attempt(current), { name: 'InvalidStateError' });
});

test('quota error or explicit transaction abort during the second add rolls back the first write', async () => {
  const { db } = await setup();
  const add = IDBObjectStore.prototype.add;
  try {
    for (const abort of [false, true]) {
      IDBObjectStore.prototype.add = function (record) {
        if (this.name === 'docs' && record.id === 'b') {
          if (abort) { this.transaction.abort(); return; }
          throw new DOMException('injected quota failure', 'QuotaExceededError');
        }
        return add.call(this, record);
      };
      await assert.rejects(commitExchangeDocuments(db, target, newDocs, current), { name: abort ? 'AbortError' : 'QuotaExceededError' });
      assert.deepEqual(await records(db), [original]);
    }
  } finally { IDBObjectStore.prototype.add = add; }
  await commitExchangeDocuments(db, target, newDocs, current);
  assert.deepEqual(await records(db), [...newDocs, original]);
  db.close();
});
