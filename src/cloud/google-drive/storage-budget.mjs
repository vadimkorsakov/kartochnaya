import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { canEvictLocalCopy } from './working-copy.mjs';
import { analyzeRetention } from './history-archive.mjs';
import { diagnoseSharedBlobs } from './asset-blobs.mjs';

const LEGACY_META_INSPECT_CAP = 32;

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
                Array.isArray(id[3]) && !['state','title','project','res-state','font-state','asset-blob-meta','asset-blob-index','font-blob-index'].includes(id[3][0])) visit(id,null);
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

export async function inventory(db,ctx,blocked=()=>false,metadataOnly=false,blockedHistory=()=>false,blockedResource=()=>false) {
  const sizes = {originals:0,linked:0,offline:0,work:0,queue:0,cache:0,resources:0,fonts:0,thumbs:0,service:0};
  const diagnostics = {orphans:0,unmatchedThumbs:0,operations:0,uploads:0};
  const history = {
    docCount:0,count:0,bytes:0,older:0,olderBytes:0,currentCount:0,currentBytes:0,
    protectedCount:0,thumbs:0,cachedThumbBytes:0,cachedMetaBytes:0,hasCachedThumb:false,hasCachedMeta:false,
    archive:null,
  };
  const groups = new Map(), linked = new Set(), blockedProjects = new Set(), thumbnails = new Set();
  const activeDocIds = new Set(), activeRows = [], protectedRevKeys = new Set(), activeBaseKeys = new Set(), pendingDocIds = new Set();
  const assetBlobs = new Map(), assetBlobMeta = new Map(), deferredMetaAssets = [], assetBlobIndex = new Map(), fontBlobIndex = new Map();
  const referencedAssetShas = new Set(), pinnedAssetShas = new Set(), pendingAssetShas = new Set();
  const referencedFontShas = new Set(), pendingFontShas = new Set();
  const referencedAssetSizes = new Map(), referencedFontSizes = new Map();
  const activeResourceKeys = new Set(), activeFolderKeys = new Set(), activeFontKeys = new Set();
  let localResourceBytes = 0, localFontBytes = 0;
  const localFontShas = new Set(), cloudFontRecords = [];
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
    if (['asset-blob','asset-blob-meta','asset-blob-index','font-blob-index','res-meta','res-state','folder-meta','folder-state','res-local-optout','font-meta','font-state','font-local-optout','resource-roots','dedup-stats'].includes(tag)) {
      if (tag === 'asset-blob') {
        const sha = d[1];
        if (metadataOnly) {
          deferredMetaAssets.push({c,a,sha});
          return;
        }
        if (row?.value && binary(row.value.bytes)) {
          const {bytes,...meta} = row.value;
          sizes.service += recordBytes(meta);
          const length = bytes.size ?? bytes.byteLength;
          assetBlobs.set(key([c,a,sha]),{
            c,a,sha,length,time:row.value.lastAccessedAt || row.value.cachedAt || 0,
            fileId:row.value.fileId || '',verified:!!(row.value.verified && row.value.byteLength===length),
          });
        }
        return;
      }
      if (!metadataOnly && row) sizes.service += recordBytes(row);
      const val = row?.value;
      if (tag === 'asset-blob-meta' && val) {
        assetBlobMeta.set(key([c,a,d[1]]),val);
      } else if (tag === 'asset-blob-index' && active(c,a) && val && !val.trashed) {
        assetBlobIndex.set(key([c,a,val.sha256]),val);
      } else if (tag === 'font-blob-index' && active(c,a) && val && !val.trashed) {
        fontBlobIndex.set(key([c,a,val.sha256]),val);
      } else if (tag === 'res-state' && val) {
        if (val.pending || val.flight) diagnostics.operations++;
        if (active(c,a) && val.meta && !val.meta.deleted) {
          activeResourceKeys.add(key([p,d[1]]));
          referencedAssetShas.add(val.meta.assetSha);
          if (val.meta.assetSha && Number(val.meta.size) > 0 && !referencedAssetSizes.has(val.meta.assetSha)) {
            referencedAssetSizes.set(val.meta.assetSha, Number(val.meta.size));
          }
          if (val.meta.thumbId) thumbnails.add(key([c,a,val.meta.thumbId,val.meta.assetSha]));
          if (val.pinned) pinnedAssetShas.add(val.meta.assetSha);
          if (val.pending || val.flight) pendingAssetShas.add(val.meta.assetSha);
        }
      } else if (tag === 'folder-state' && val) {
        if (val.pending || val.flight) diagnostics.operations++;
        if (active(c,a) && val.meta && !val.meta.deleted) activeFolderKeys.add(key([p,d[1]]));
      } else if (tag === 'font-state' && val) {
        if (val.pending || val.flight) diagnostics.operations++;
        if (active(c,a) && val.meta && !val.meta.deleted) {
          activeFontKeys.add(d[1]);
          referencedFontShas.add(val.meta.fontSha);
          if (val.meta.fontSha && Number(val.meta.size) > 0 && !referencedFontSizes.has(val.meta.fontSha)) {
            referencedFontSizes.set(val.meta.fontSha, Number(val.meta.size));
          }
          if (val.pending || val.flight) pendingFontShas.add(val.meta.fontSha);
        }
      }
      return;
    }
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
  if (!metadataOnly) {
    // Prefer the freshest local lastAccessedAt when touchAssetBlobAccess updated only asset-blob-meta.
    for (const [k, item] of assetBlobs) {
      const meta = assetBlobMeta.get(k);
      if (meta?.lastAccessedAt && meta.lastAccessedAt > item.time) item.time = meta.lastAccessedAt;
    }
  }
  const legacyAssets = [];
  for (const {c,a,sha} of deferredMetaAssets) {
    const k = key([c,a,sha]);
    const meta = assetBlobMeta.get(k);
    const indexed = assetBlobIndex.get(k);
    if (meta) {
      const length = Number.isSafeInteger(meta.byteLength) && meta.byteLength > 0 ? meta.byteLength : 0;
      const verified = Boolean(meta.verified && length > 0);
      assetBlobs.set(k,{
        c,a,sha,length,
        time:Number(meta.lastAccessedAt || meta.cachedAt || 0),
        fileId:meta.fileId || indexed?.fileId || '',
        verified,
      });
    } else {
      legacyAssets.push({c,a,sha,k,indexed});
    }
  }
  // Bounded one-by-one fallback for legacy cached asset-blob records without asset-blob-meta.
  // Never trusts remote asset-blob-index for local verification, byteLength or lastAccessedAt.
  for (let i = 0; i < legacyAssets.length; i++) {
    const {c,a,sha,k,indexed} = legacyAssets[i];
    if (i < LEGACY_META_INSPECT_CAP) {
      const rec = await runStoreRequest(db,'cloud_docs','readonly',s=>s.get([c,a,['blobs'],['asset-blob',sha],'']));
      const v = rec?.value;
      if (v && binary(v.bytes)) {
        const length = v.bytes.size ?? v.bytes.byteLength;
        assetBlobs.set(k,{
          c,a,sha,length,
          time:Number(v.lastAccessedAt || v.cachedAt || 0),
          fileId:v.fileId || indexed?.fileId || '',
          verified:Boolean(v.verified && v.byteLength===length),
        });
      }
    } else {
      // Fail-closed beyond bounded inspection cap: never evict without verified local metadata.
      assetBlobs.set(k,{
        c,a,sha,
        length:Number(indexed?.size || 0),
        time:0,
        fileId:indexed?.fileId || '',
        verified:false,
      });
    }
  }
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
    await walk(db,'projects',(_,proj)=>{
      const {resources,resourceFolders,cover,...meta} = proj;
      if (resources?.length) {
        const rb = recordBytes(resources);
        sizes.resources += rb;
        localResourceBytes += rb;
        for (const r of resources) if (r?.id) activeResourceKeys.add(key([proj.id,r.id]));
      }
      if (resourceFolders?.length) {
        sizes.service += recordBytes(resourceFolders);
        for (const f of resourceFolders) if (f?.id) activeFolderKeys.add(key([proj.id,f.id]));
      }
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
    await walk(db,'fonts',(_,row)=>{
      const bytes = recordBytes(row);
      sizes.fonts += bytes;
      localFontBytes += bytes;
      if (row?.signature) localFontShas.add(row.signature);
      if (row?.id) activeFontKeys.add(row.id);
    });
    await walk(db,'cloud_fonts',([c,a,sha],row)=>{
      cloudFontRecords.push({c,a,sha,row});
    });
    for (const name of ['settings','cloud_projects']) {
      await walk(db,name,(_,row)=>{
        sizes[row.key==='shapes-v1'?'resources':'service'] += recordBytes(row);
      });
    }
  }
  const candidates = [], excluded = {};
  let cacheAssetBytes = 0, protectedAssetBytes = 0, cacheFontBytes = 0, protectedFontBytes = 0;
  for (const item of assetBlobs.values()) {
    if (!item.length) continue;
    if (!active(item.c,item.a)) {
      sizes.resources += item.length;
      excluded['Другой или отключённый аккаунт'] = (excluded['Другой или отключённый аккаунт'] || 0) + item.length;
      continue;
    }
    if (pinnedAssetShas.has(item.sha)) {
      sizes.resources += item.length;
      protectedAssetBytes += item.length;
      continue;
    }
    if (pendingAssetShas.has(item.sha) || !item.verified) {
      sizes.resources += item.length;
      protectedAssetBytes += item.length;
      excluded['Нужна проверка или отправка'] = (excluded['Нужна проверка или отправка'] || 0) + item.length;
      continue;
    }
    if (blockedResource({kind:'asset-blob',sha256:item.sha})) {
      sizes.resources += item.length;
      protectedAssetBytes += item.length;
      excluded['Ресурс используется'] = (excluded['Ресурс используется'] || 0) + item.length;
      continue;
    }
    sizes.cache += item.length;
    cacheAssetBytes += item.length;
    candidates.push({kind:'asset-blob',sha256:item.sha,fileId:item.fileId,bytes:item.length,time:item.time});
  }
  for (const {c,a,sha,row} of cloudFontRecords) {
    if (!row) continue;
    const {bytes:rawBytes,...meta} = row;
    if (!metadataOnly) sizes.service += recordBytes(meta);
    const length = binary(rawBytes) ? (rawBytes.size ?? rawBytes.byteLength) : 0;
    if (!length) continue;
    if (!active(c,a)) {
      sizes.fonts += length;
      excluded['Другой или отключённый аккаунт'] = (excluded['Другой или отключённый аккаунт'] || 0) + length;
      continue;
    }
    if (row.pinned || localFontShas.has(sha) || pendingFontShas.has(sha)) {
      sizes.fonts += length;
      protectedFontBytes += length;
      continue;
    }
    if (!row.verified || row.byteLength !== length) {
      sizes.fonts += length;
      protectedFontBytes += length;
      excluded['Нужна проверка шрифта'] = (excluded['Нужна проверка шрифта'] || 0) + length;
      continue;
    }
    if (blockedResource({kind:'cloud-font',sha256:sha})) {
      sizes.fonts += length;
      protectedFontBytes += length;
      excluded['Шрифт используется'] = (excluded['Шрифт используется'] || 0) + length;
      continue;
    }
    sizes.cache += length;
    cacheFontBytes += length;
    candidates.push({kind:'cloud-font',sha256:sha,fileId:row.fileId || '',bytes:length,time:row.lastAccessedAt || row.cachedAt || 0});
  }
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
  const blobDiag = ctx && !metadataOnly
    ? await diagnoseSharedBlobs(db, ctx, { referencedAssetShas, referencedFontShas })
    : null;
  if (blobDiag) {
    for (const [sha, sz] of referencedAssetSizes) {
      if (!assetBlobIndex.has(key([ctx.clientId, ctx.accountId, sha]))) {
        blobDiag.uniqueAssetBlobs += 1;
        blobDiag.totalUniqueBlobs += 1;
        blobDiag.knownAssetCloudBytes += sz;
        blobDiag.knownTotalCloudBytes += sz;
      }
    }
    for (const [sha, sz] of referencedFontSizes) {
      if (!fontBlobIndex.has(key([ctx.clientId, ctx.accountId, sha]))) {
        blobDiag.uniqueFontBlobs += 1;
        blobDiag.totalUniqueBlobs += 1;
        blobDiag.knownFontCloudBytes += sz;
        blobDiag.knownTotalCloudBytes += sz;
      }
    }
  }
  const resourcesSummary = {
    resourceCount: activeResourceKeys.size,
    folderCount: activeFolderKeys.size,
    fontCount: activeFontKeys.size,
    localBytes: localResourceBytes + localFontBytes,
    localResourceBytes,
    localFontBytes,
    cacheBytes: cacheAssetBytes + cacheFontBytes,
    cacheAssetBytes,
    cacheFontBytes,
    protectedBytes: localResourceBytes + localFontBytes + protectedAssetBytes + protectedFontBytes,
    protectedAssetBytes,
    protectedFontBytes,
    ...(blobDiag || {
      uniqueAssetBlobs: 0,
      uniqueFontBlobs: 0,
      totalUniqueBlobs: 0,
      totalDuplicateFiles: 0,
      totalOrphanedBlobs: 0,
      knownTotalCloudBytes: 0,
      knownAssetCloudBytes: 0,
      knownFontCloudBytes: 0,
      avoidedUploadBytes: 0,
      avoidedUploadCount: 0,
    }),
  };
  return {sizes,total,available,excluded,candidates,diagnostics,history,resources:resourcesSummary};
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
