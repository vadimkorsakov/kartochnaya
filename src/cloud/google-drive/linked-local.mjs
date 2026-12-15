import { runStoreTransaction, runStoreRequest } from '../../storage/indexeddb.mjs';
import { sha256Hex } from '../../exchange/sha256.mjs';

// The local document stays in docs (and in independent ZIP backups). Only
// account-scoped metadata belongs in cloud_docs. A restore must never enqueue
// an unrelated or older snapshot merely because it has the same ID.
const signatures = new WeakMap();
export function signature(confirmed) {
  if (!signatures.has(confirmed))
    signatures.set(confirmed,sha256Hex(new TextEncoder().encode(JSON.stringify(confirmed))));
  return signatures.get(confirmed);
}

export async function writeLinked(db,scope,doc,{attach = false, explicit = false, write = true, expected, signal} = {}) {
  const {clientId,accountId} = scope, projectId = doc.projectId;
  const key = [clientId,accountId,projectId,['state'],doc.id];
  const digest = signature(doc);
  let result, failure;
  signal?.throwIfAborted();
  await runStoreTransaction(db,['docs','cloud_docs'],'readwrite',access => {
    const local = access('docs'), cloud = access('cloud_docs');
    const cancel = () => { try { local.transaction.abort(); } catch {} };
    signal?.addEventListener('abort',cancel,{once:true});
    const cleanup = () => signal?.removeEventListener('abort',cancel);
    local.transaction.addEventListener('abort',cleanup);
    local.transaction.addEventListener('complete',cleanup);
    const preference = [clientId,accountId,projectId,['local'],doc.id];
    const localOnly = cloud.get(preference);
    const removal = cloud.get([clientId,accountId,projectId,['removal'],'']);
    const previous = local.get(doc.id), request = cloud.get(key);
    request.onsuccess = () => {
      const old = request.result?.value;
      const plan = removal.result?.value;
      if (plan && (plan.mode === 'project' || plan.ids.includes(doc.id)) || localOnly.result && !explicit) {
        failure = Object.assign(Error('Документ защищён от автоматической отправки.'),{userMessage:true,stale:true});
        cancel();
        return;
      }
      if (expected && (old?.digest !== expected || !previous.result || signature(previous.result) !== expected)) {
        failure = Object.assign(Error('Документ изменён в другой вкладке. Скачай правки отдельно.'),{stale:true});
        cancel();
        return;
      }
      if ((!write && (!previous.result || signature(previous.result) !== digest)) ||
          (old && !old.linked) || (!attach && !old?.linked)) {
        failure = Error('Документ изменился. Обнови библиотеку перед отправкой.');
        cancel();
        return;
      }
      if (localOnly.result) cloud.delete(preference);
      if (write) local.put(doc);
      result = {base:{revisionId:null,docType:doc.type},...old,...(localOnly.result && {epoch:localOnly.result.epoch}),linked:true,dirty:true,
        generation:(old?.generation || 0)+1,digest};
      cloud.put({clientId,accountId,projectId,docId:['state'],revisionId:doc.id,value:result});
    };
  }).catch(error => { throw failure || error; });
  return result;
}

// A bulk action must respect a deliberate choice of device-only storage,
// even if the user has since changed the default Drive account.
export async function deviceOnlyIds(db,projectId) {
  const keys = await runStoreRequest(db,'cloud_docs','readonly',s => s.getAllKeys());
  return new Set(keys.filter(([, ,p,tag]) => p === projectId && Array.isArray(tag) && tag[0] === 'local')
    .map(key => key[4]));
}

// A disconnected account can still have an unsent local original. Inspect
// keys only on explicit deletion, never load packages or surface identities.
export async function protectsOriginal(db,projectId,docId) {
  const keys = await runStoreRequest(db,'cloud_docs','readonly',s => s.getAllKeys());
  return keys.some(([, ,p,tag,id]) => p === projectId && Array.isArray(tag) &&
    tag[0] === 'state' && (!docId || id === docId));
}
