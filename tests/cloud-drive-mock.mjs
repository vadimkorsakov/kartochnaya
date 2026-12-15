import { sha256Hex } from '../src/exchange/sha256.mjs';
import { FOLDER_MIME } from '../src/cloud/google-drive/transport.mjs';

export function mockDrive() {
  let seq = 0;
  const files = new Map(), pending = new Map(), media = new Map(), calls = [];
  const drive = {
    files, calls, media, pageSize:1000,
    async request(address,{method='GET',body}={}) {
      const url = new URL(address), q = url.searchParams, id = url.pathname.split('/').pop();
      const call = {id,method,media:q.has('alt'),kind:files.get(id)?.appProperties.kind};
      calls.push(call);
      const failure = drive.fault?.(call,q);
      if (failure) return failure;
      if (id === 'generateIds') return Response.json({ids:Array.from({length:+q.get('count')},()=> 'id-'+ ++seq)});
      if (method === 'PATCH') {
        const f = files.get(id);
        if (!f) return Response.json({},{status:404});
        Object.assign(f,JSON.parse(body));
        return Response.json(f);
      }
      if (method === 'POST') {
        const data = {...JSON.parse(body),ownedByMe:true};
        if (files.has(data.id)) return Response.json({},{status:409});
        if (!q.has('uploadType')) {
          files.set(data.id,data);
          return Response.json(data);
        }
        pending.set(data.id,data);
        return new Response(null,{headers:{Location:address+'&upload_id='+data.id}});
      }
      if (method === 'PUT') {
        const key = q.get('upload_id'), file = pending.get(key);
        if (!body.length) return Response.json({id:key});
        files.set(key,{...file,size:String(body.length),sha256Checksum:sha256Hex(body)});
        media.set(key,body.slice());
        return Response.json({id:key});
      }
      if (id === 'files') {
        const query = q.get('q');
        call.catalog = query.includes('doc-rev');
        const match = [...query.matchAll(/key='([^']+)' and value='([^']+)'/g)];
        const rows = [...files.values()].filter(f => !f.trashed &&
          (!query.includes('mimeType =') || f.mimeType === FOLDER_MIME) &&
          (!call.catalog || ['doc-rev','doc-stop','project-stop'].includes(f.appProperties?.kind)) &&
          match.every(([,k,v]) => call.catalog && k==='kind' || f.appProperties?.[k] === v));
        const start = Number(q.get('pageToken')), end = start+Math.min(drive.pageSize,Number(q.get('pageSize')));
        const json = JSON.stringify({files:rows.slice(start,end),nextPageToken:end < rows.length ? String(end) : undefined});
        call.bytes = Buffer.byteLength(json);
        return new Response(json,{headers:{'Content-Type':'application/json'}});
      }
      if (q.has('alt')) return new Response(media.get(id));
      return Response.json(files.get(id)||{}, {status:files.has(id)?200:404});
    },
  };
  return drive;
}
