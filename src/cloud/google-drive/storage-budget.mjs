import { runStoreTransaction } from '../../storage/indexeddb.mjs';
import { canEvictLocalCopy } from './working-copy.mjs';
import { analyzeRetention } from './history-archive.mjs';

const encode = new TextEncoder();
const key = JSON.stringify;
const binary = v => v instanceof Blob || v instanceof ArrayBuffer || ArrayBuffer.isView(v);

// UTF-8 JSON is a proxy for structured data only. Count binary payloads once
// per record, never stringify a typed array into a map of decimal properties.
export function recordBytes(value) {
  let bytes = 0;
  const seen = new WeakSet();
  const json = JSON.stringify(value,(_,v)=>{
    if (v && typeof v === 'object') {
      if (seen.has(v)) return undefined;
      seen.add(v);
      if (binary(v)) { bytes += v.size ?? v.byteLength; return undefined; }
    }
    return v;
  });
  return bytes + (json ? encode.encode(json).length : 0);
}

// Resume by primary key in a new transaction so autosaves can interleave.
// This is an estimate, never authority to delete a record.
async function walk(db,name,visit,metadataOnly=false) {
  let after;
  do {
    const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after,true);
    after = undefined;
    let count = 0;
    await runStoreTransaction(db,[name],'readonly',access=>{
      const table = access(name);
      // Only catalog rows are small enough to clone in pages. The automatic
      // planner reads keys plus relevant control records, never source bytes.
      if (name==='cloud_catalog' || metadataOnly) {
        const keys = table.getAllKeys(range,256);
        const rows = name==='cloud_catalog' && table.getAll(range,256);
        (rows || keys).onsuccess = ()=>{
          if (keys.result.length===256) after = keys.result.at(-1);
          keys.result.forEach((id,index)=>{
            if (rows) visit(id,rows.result[index]);
            else if (name==='docs' || typeof id[3]==='string' && id[4] ||
                Array.isArray(id[3]) && !['state','title','project'].includes(id[3][0])) visit(id,null);
            else {
              const value = table.get(id);
              value.onsuccess = ()=>visit(id,value.result);
            }
          });
        };
        return;
      }
      const request = table.openCursor(range);
      request.onsuccess = ()=>{
        const cursor = request.result;
        if (!cursor) return;
        visit(cursor.key,cursor.value);
        if (++count === 128) after = cursor.key;
        else cursor.continue();
      };
    });
  } while (after !== undefined);
}

export async function inventory(db,ctx,blocked=()=>false,metadataOnly=false,blockedHistory=()=>false) {
  const sizes = {originals:0,linked:0,offline:0,work:0,queue:0,cache:0,resources:0,fonts:0,thumbs:0,service:0};
  const diagnostics = {orphans:0,unmatchedThumbs:0,operations:0,uploads:0};
  const history = {
    docCount:0,count:0,bytes:0,older:0,olderBytes:0,currentCount:0,currentBytes:0,
    protectedCount:0,thumbs:0,cachedThumbBytes:0,cachedMetaBytes:0,hasCachedThumb:false,hasCachedMeta:false,
    archive:null,
  };
  const groups = new Map(), linked = new Set(), blockedProjects = new Set(), thumbnails = new Set();
  const activeDocIds = new Set(), activeRows = [], protectedRevKeys = new Set(), activeBaseKeys = new Set(), pendingDocIds = new Set();
  const active = (c,a)=>ctx && c===ctx.clientId && a===ctx.accountId;
  function group(c,a,p,d) {
    const id = key([c,a,p,d]);
    if (!groups.has(id)) groups.set(id,{
      projectId:p,docId:d,rows:new Map(),packages:[],historyCache:[],scope:key([c,a,p]),local:key([p,d]),active:active(c,a),
    });
    return groups.get(id);
  }
  await walk(db,'cloud_catalog',([c,a,p,d,r],row)=>{
    if (!metadataOnly) sizes.service += recordBytes(row);
    group(c,a,p,d).rows.set(r,row);
    const previews = [row.thumbFileId,...(row.extraThumbs || [])].filter(Boolean);
    if (!metadataOnly) for (const id of previews) thumbnails.add(key([c,a,id,r]));
    if (active(c,a) && !row.missingRemote && !row.deleted && !row.duplicate) {
      activeRows.push(row);
      activeDocIds.add(d);
      history.count++;
      const sizeBytes = Number(row.sourceSizeBytes) || 0;
      history.bytes += sizeBytes;
      if (row.head) {
        history.currentCount++;
        history.currentBytes += sizeBytes;
      } else {
        history.older++;
        history.olderBytes += sizeBytes;
      }
      history.thumbs += previews.length;
    }
  });
  await walk(db,'cloud_docs',([c,a,p,d,r],row)=>{
    const tag = Array.isArray(d) ? d[0] : '';
    const g = group(c,a,p,tag ? (d[1] || r) : d);
    if (metadataOnly && !tag && r) {
      const entry = g.rows.get(r);
      g.packages.push({r,length:entry?.sourceSizeBytes || 0,verified:!!entry});
      return;
    }
    if (metadataOnly && tag === 'history-cache' && r) {
      const entry = g.rows.get(r);
      g.historyCache.push({r,length:entry?.sourceSizeBytes || 0,sha256:entry?.sourceSha256 || '',verified:!!entry});
      return;
    }
    if (!tag && r && binary(row.bytes)) {
      const {bytes,...meta} = row;
      sizes.service += recordBytes(meta);
      const length = bytes.size ?? bytes.byteLength;
      g.packages.push({r,length,time:row.lastAccessedAt,verified:row.verified && row.byteLength===length && row.sha256===g.rows.get(r)?.sourceSha256});
      if (!g.rows.has(r)) diagnostics.orphans++;
      return;
    }
    if (tag === 'history-cache' && r && binary(row?.bytes)) {
      const {bytes,...meta} = row;
      sizes.service += recordBytes(meta);
      const length = bytes.size ?? bytes.byteLength;
      const entry = g.rows.get(r);
      g.historyCache.push({
        r,length,time:row.lastAccessedAt,sha256:row.sha256,
        verified:row.verified && row.byteLength===length && (!entry || row.sha256===entry.sourceSha256),
      });
      return;
    }
    const size = metadataOnly ? 0 : recordBytes(row);
    if (tag==='state') {
      g.state = row.value;
      if (row.value?.linked) linked.add(g.local);
      if (active(c,a) && row.value?.base?.revisionId) activeBaseKeys.add(key([p,d[1] || r,row.value.base.revisionId]));
      if (active(c,a) && (row.value?.dirty || row.value?.pending)) pendingDocIds.add(d[1] || r);
      sizes[row.value?.pending ? 'queue' : 'service'] += size;
      if (row.value?.pending) g.upload = true;
    } else if (tag==='draft') {
      sizes.work += size;
      g.blocked = true;
      if (active(c,a)) pendingDocIds.add(d[1] || r);
    } else if (tag==='outbox' || !tag && !row.confirmed) {
      sizes.queue += size;
      g.upload = true;
      g.blocked = true;
      if (active(c,a)) pendingDocIds.add(tag ? (d[1] || r) : d);
    } else if (tag==='rev-meta') {
      sizes.service += size;
      if (active(c,a)) {
        history.cachedMetaBytes += size;
        history.hasCachedMeta = true;
        if (row.value?.protected) protectedRevKeys.add(key([p,d[1],r]));
      }
      if (row.value?.pending || row.value?.flight) {
        diagnostics.operations++;
        g.blocked = true;
        if (active(c,a)) pendingDocIds.add(d[1]);
      }
    } else {
      sizes.service += size;
      if (active(c,a) && tag==='title' && !metadataOnly) {
        history.cachedMetaBytes += size;
        history.hasCachedMeta = true;
      }
      if (tag==='removal' || tag==='resolution' || tag==='restore' || tag==='history-copy' || tag==='folders' ||
          tag==='project' && row.pending || tag==='title' && (row.value?.flight || row.value?.pending)) diagnostics.operations++;
      if (tag==='project' && row.pending) blockedProjects.add(g.scope);
      if (tag==='removal' && !r) blockedProjects.add(g.scope);
      if (['removal','local','resolution','restore','history-copy'].includes(tag) ||
          tag==='title' && (row.value?.pending || row.value?.flight || row.value?.conflict)) {
        g.blocked = true;
        if (active(c,a) && d[1]) pendingDocIds.add(d[1]);
      }
    }
  },metadataOnly);
  history.docCount = activeDocIds.size;
  for (const r of activeRows) {
    if (protectedRevKeys.has(key([r.projectId,r.docId,r.revisionId]))) history.protectedCount++;
  }
  history.archive = analyzeRetention(activeRows,{
    protectedKeys:protectedRevKeys,
    activeBaseKeys,
    pendingDocIds,
    policy:{mode:'keep-last-n',keepLast:5},
  });
  const originals = new Set();
  await walk(db,'docs',(id,doc)=>{
    if (metadataOnly) { originals.add(id); return; }
    const local = key([doc.projectId,id]);
    originals.add(local);
    sizes[linked.has(local)?'linked':'originals'] += recordBytes(doc);
  },metadataOnly);
  if (!metadataOnly) {
    await walk(db,'projects',(_,{resources,cover,...meta})=>{
      if (resources?.length) sizes.resources += recordBytes(resources);
      if (cover) sizes.thumbs += recordBytes(cover);
      sizes.service += recordBytes(meta);
    });
    await walk(db,'cloud_thumbs',(id,row)=>{
      const bytes = recordBytes(row);
      sizes.thumbs += bytes;
      if (active(id[0],id[1])) {
        history.cachedThumbBytes += bytes;
        history.hasCachedThumb = true;
      }
      if (!thumbnails.has(key(id))) diagnostics.unmatchedThumbs++;
    });
    for (const name of ['fonts','cloud_fonts','settings','cloud_projects']) {
      await walk(db,name,(_,row)=>{
        sizes[name.endsWith('fonts')?'fonts':row.key==='shapes-v1'?'resources':'service'] += recordBytes(row);
      });
    }
  }
  const candidates = [], excluded = {};
  let processed = 0;
  for (const g of groups.values()) {
    if (++processed%512===0) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(resolve=>setTimeout(resolve,0));
    }
    if (g.upload) diagnostics.uploads++;
    for (const hc of g.historyCache) {
      sizes.cache += hc.length;
      if (!g.active) {
        excluded['Другой или отключённый аккаунт'] = (excluded['Другой или отключённый аккаунт'] || 0) + hc.length;
        continue;
      }
      const entry = g.rows.get(hc.r);
      if (!hc.verified || !entry || entry.deleted || entry.missingRemote || entry.duplicate) {
        excluded['Нужна проверка версий'] = (excluded['Нужна проверка версий'] || 0) + hc.length;
        continue;
      }
      if (blockedHistory(g.projectId,g.docId,hc.r)) {
        excluded['Версия используется'] = (excluded['Версия используется'] || 0) + hc.length;
        continue;
      }
      candidates.push({
        kind:'history-cache',
        projectId:g.projectId,
        docId:g.docId,
        revisionId:hc.r,
        sha256:hc.sha256,
        head:entry,
        bytes:hc.length,
        time:hc.time || entry.lastAccessedAt || 0,
      });
    }
    if (!g.packages.length) continue;
    const state = g.state;
    const rows = [...g.rows.values()], heads = rows.filter(r=>r.head), head = heads[0];
    const bytes = g.packages.reduce((n,item)=>n+item.length,0);
    const category = state?.pinned ? 'offline' :
      state?.linked || originals.has(metadataOnly ? head?.docId : g.local) || state?.dirty || state?.pending || g.blocked ? 'work' : 'cache';
    sizes[category] += bytes;
    if (category !== 'cache') continue;
    const reason = !g.active ? 'Другой или отключённый аккаунт' :
      blockedProjects.has(g.scope) || heads.length!==1 || !g.packages.some(i=>i.r===head.revisionId) ||
      g.packages.some(i=>!i.verified || !g.rows.has(i.r) || i.length!==g.rows.get(i.r).sourceSizeBytes) ||
      rows.some(r=>r.conflict || r.deleted || r.duplicate || r.missingRemote || r.missingParent || r.cycle) ||
      !canEvictLocalCopy(state,head,head.sourceSha256) ? 'Нужна проверка версий' :
      blocked(head) ? 'Документ открыт или занят' : '';
    if (reason) { excluded[reason] = (excluded[reason] || 0)+bytes; continue; }
    const time = g.packages.reduce((n,i)=>Math.max(n,i.time||0,g.rows.get(i.r).lastAccessedAt||0),state?.lastAccessedAt||0);
    candidates.push({head,bytes,time,access:state?.lastAccessedAt});
  }
  const total = Object.values(sizes).reduce((a,b)=>a+b,0);
  const available = candidates.reduce((n,item)=>n+item.bytes,0);
  return {sizes,total,available,excluded,candidates,diagnostics,history};
}

export function lru(candidates) {
  return candidates.slice().sort((a,b)=>a.time-b.time);
}

export async function trimCache(snapshot,limit,evict,job,progress) {
  let freed = 0;
  for (const item of lru(snapshot.candidates)) {
    if (snapshot.sizes.cache-freed<=limit || job.cancelled) break;
    try {
      freed += await evict(item);
      job.success++;
    } catch (error) {
      if (error.retryable || ['auth_expired','rate_limit','service_disabled','insufficient_permissions'].includes(error.code) ||
          error.name==='QuotaExceededError' || error.name==='AbortError' || /Ошибка сети Drive API/.test(error.message)) job.cancelled = true;
      job.failed.push({title:'Копия сохранена',message:error.userMessage ? error.message :
        'Не удалось подтвердить безопасность. Проверь подключение и версии.',partial:true});
    }
    progress(freed);
    if (!job.cancelled && (job.success+job.failed.length)%4===0) await new Promise(resolve=>setTimeout(resolve,300));
  }
  return freed;
}
