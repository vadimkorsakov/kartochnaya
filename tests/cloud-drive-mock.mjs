import { sha256Hex } from '../src/exchange/sha256.mjs';
import { FOLDER_MIME } from '../src/cloud/google-drive/transport.mjs';

export function mockDrive() {
  let seq = 0;
  let tokenGen = 1;
  const changeLog = [];
  const recordChange = (fileId, file, removed = false) => {
    changeLog.push({
      fileId,
      removed: !!removed || !!file?.trashed,
      time: new Date().toISOString(),
      file: file ? structuredClone(file) : null,
    });
  };
  class TrackedFilesMap extends Map {
    set(id, file) {
      super.set(id, file);
      recordChange(id, file, !!file?.trashed);
      return this;
    }
    delete(id) {
      const had = super.delete(id);
      if (had) recordChange(id, null, true);
      return had;
    }
  }
  const files = new TrackedFilesMap(), pending = new Map(), media = new Map(), calls = [];
  const drive = {
    files, calls, media, changeLog, pageSize: 1000, changePageSize: 1000,
    removeFile(id) {
      return files.delete(id);
    },
    trashFile(id) {
      const f = files.get(id);
      if (!f) return false;
      f.trashed = true;
      recordChange(id, f, true);
      return true;
    },
    renameFile(id, name) {
      const f = files.get(id);
      if (!f) return false;
      f.name = name;
      recordChange(id, f, !!f.trashed);
      return true;
    },
    emitDuplicateChange(id) {
      const f = files.get(id);
      recordChange(id, f || null, !f || !!f.trashed);
    },
    invalidateChangeTokens() {
      tokenGen++;
    },
    async request(address, { method = 'GET', body } = {}) {
      const url = new URL(address), q = url.searchParams, id = url.pathname.split('/').pop();
      const call = { id, method, media: q.has('alt'), kind: files.get(id)?.appProperties?.kind };
      calls.push(call);
      const failure = drive.fault?.(call, q);
      if (failure) return failure;
      if (id === 'generateIds') return Response.json({ ids: Array.from({ length: +q.get('count') }, () => 'id-' + ++seq) });
      if (url.pathname === '/drive/v3/changes/startPageToken') {
        return Response.json({ startPageToken: `chg-${tokenGen}-${changeLog.length}` });
      }
      if (url.pathname === '/drive/v3/changes') {
        const token = q.get('pageToken') || '';
        const match = /^chg-(\d+)-(\d+)$/.exec(token);
        const gen = match ? Number(match[1]) : -1;
        const offset = match ? Number(match[2]) : -1;
        if (!match || gen !== tokenGen || offset < 0 || offset > changeLog.length) {
          return Response.json({
            error: { code: 400, message: 'Invalid pageToken', errors: [{ reason: 'invalid' }] },
          }, { status: 400 });
        }
        const limit = Math.max(1, Math.min(drive.changePageSize || drive.pageSize, Number(q.get('pageSize') || 1000)));
        const slice = changeLog.slice(offset, offset + limit).map(entry => ({
          fileId: entry.fileId,
          removed: entry.removed,
          time: entry.time,
          ...(entry.file && { file: structuredClone(entry.file) }),
        }));
        const nextOffset = offset + slice.length;
        const payload = nextOffset < changeLog.length
          ? { changes: slice, nextPageToken: `chg-${tokenGen}-${nextOffset}` }
          : { changes: slice, newStartPageToken: `chg-${tokenGen}-${nextOffset}` };
        const json = JSON.stringify(payload);
        call.bytes = Buffer.byteLength(json);
        return new Response(json, { headers: { 'Content-Type': 'application/json' } });
      }
      if (method === 'PATCH') {
        const f = files.get(id);
        if (!f) return Response.json({}, { status: 404 });
        Object.assign(f, JSON.parse(body), { modifiedTime: new Date().toISOString() });
        recordChange(id, f, !!f.trashed);
        return Response.json(f);
      }
      if (method === 'POST') {
        const now = new Date().toISOString();
        const data = { createdTime: now, modifiedTime: now, ...JSON.parse(body), ownedByMe: true };
        if (files.has(data.id)) return Response.json({}, { status: 409 });
        if (!q.has('uploadType')) {
          files.set(data.id, data);
          return Response.json(data);
        }
        pending.set(data.id, data);
        return new Response(null, { headers: { Location: address + '&upload_id=' + data.id } });
      }
      if (method === 'PUT') {
        const key = q.get('upload_id'), file = pending.get(key);
        if (!body.length) return Response.json({ id: key });
        const now = new Date().toISOString();
        const stored = { createdTime: file?.createdTime || now, modifiedTime: now, ...file, size: String(body.length), sha256Checksum: sha256Hex(body) };
        files.set(key, stored);
        media.set(key, body.slice());
        return Response.json({ id: key });
      }
      if (id === 'files') {
        const query = q.get('q') || '';
        call.catalog = query.includes('doc-rev');
        const match = [...query.matchAll(/key='([^']+)' and value='([^']+)'/g)];
        const parentMatch = [...query.matchAll(/'([^']+)' in parents/g)].map(m => m[1]);
        const kindMatches = match.filter(([, k]) => k === 'kind').map(([, , v]) => v);
        const multiKind = query.includes(' or ') && kindMatches.length > 1;
        const otherMatches = match.filter(([, k]) => k !== 'kind');
        const rows = [...files.values()].filter(f => !f.trashed &&
          (!query.includes('mimeType =') || f.mimeType === FOLDER_MIME) &&
          (!parentMatch.length || parentMatch.some(pid => f.parents?.includes(pid))) &&
          (!call.catalog || ['doc-rev', 'doc-stop', 'project-stop'].includes(f.appProperties?.kind)) &&
          (!kindMatches.length || call.catalog || (multiKind ? kindMatches.includes(f.appProperties?.kind) : f.appProperties?.kind === kindMatches[0])) &&
          otherMatches.every(([, k, v]) => f.appProperties?.[k] === v));
        const start = Number(q.get('pageToken')), end = start + Math.min(drive.pageSize, Number(q.get('pageSize')));
        const json = JSON.stringify({ files: rows.slice(start, end), nextPageToken: end < rows.length ? String(end) : undefined });
        call.bytes = Buffer.byteLength(json);
        return new Response(json, { headers: { 'Content-Type': 'application/json' } });
      }
      if (q.has('alt')) return new Response(media.get(id));
      return Response.json(files.get(id) || {}, { status: files.has(id) ? 200 : 404 });
    },
  };
  return drive;
}
