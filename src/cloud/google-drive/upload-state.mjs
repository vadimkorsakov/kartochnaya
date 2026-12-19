import { runStoreTransaction } from '../../storage/indexeddb.mjs';

// Serialize acknowledgements with local edits, including edits from another
// tab. A newer intent keeps its own payload, even when it is a tombstone.
export function uploadWriter(db, ctx, current, projectId, tag, id, map, state) {
  const epoch = ctx.connectionEpoch;
  const key = [ctx.clientId,ctx.accountId,projectId,[tag,id],''];
  const valid = () => ctx === current() && epoch === ctx.connectionEpoch && !ctx.controller?.signal.aborted;
  return async (next, published = false) => {
    if (!valid()) return false;
    let saved, observed;
    await runStoreTransaction(db,['cloud_docs'],'readwrite',access => {
      const table = access('cloud_docs');
      const req = table.get(key);
      req.onsuccess = () => {
        const live = observed = req.result?.value;
        if (!valid() || !live?.pending || live.conflict) return;
        if (live.pending === state.pending) {
          saved = {...next, ...(live.pinned !== undefined && {pinned:live.pinned})};
        } else if (published && live.flight?.token === state.pending) {
          saved = {...live,baseMeta:next.baseMeta,headIds:next.headIds,flight:null,
            conflict:next.conflict,blobFlight:null};
        }
        if (saved) table.put({...req.result,value:saved});
      };
    });
    if (!valid()) return false;
    if (!saved) {
      if (map.get(id)?.pending === state.pending) {
        if (observed) map.set(id,observed);
        else map.delete(id);
      }
      return false;
    }
    map.set(id,saved);
    return true;
  };
}
