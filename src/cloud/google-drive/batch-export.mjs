import { Zip, ZipPassThrough } from 'fflate';
import { truncateUtf8 } from './documents.mjs';
import { prepareCloudPreviewResources } from './editor-session.mjs';

const problem = message => Object.assign(Error(message),{userMessage:true});
const pause = () => new Promise(resolve => setTimeout(resolve,0));
export const archiveLimit = 96 * 1024 * 1024;
export const tooLarge = 'Лимит экспорта — 96 МБ или 2 000 файлов. Выбери меньше документов и скачай их частями.';
export function safeStem(title) {
  const clean = String(title || '').normalize('NFKC').replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu,'_').trim();
  const base = truncateUtf8(clean,120).text.replace(/^[. ]+|[. ]+$/g,'') || 'Документ';
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)/i.test(base) ? '_'+base : base;
}
function uniqueName() {
  const used = new Set();
  return (name,extension = '') => {
    const base = safeStem(name);
    let next = base, n = 1;
    while (used.has((next+extension).toLowerCase())) next = base+' ('+(++n)+')';
    used.add((next+extension).toLowerCase());
    return next;
  };
}

// Keep only completed encoded entries and one detached source. A failed
// series contributes no entries. Stream STORE in chunks to yield during CRC.
export function batchArchive(host,format,rows,projects) {
  const folders = new Map(), stems = new Map(), names = uniqueName();
  const separate = new Set(rows.map(r => r.projectId)).size > 1;
  for (const p of projects) folders.set(p.id,separate ? names(p.name)+'/' : '');
  const chunks = [];
  let bytes = 0, count = 0, error;
  const zip = new Zip((err,part) => {
    if (err) error = err;
    else chunks.push(new Blob([part]));
  });
  async function add(row,decoded,signal) {
    const doc = structuredClone(decoded?.doc || row.local);
    const folder = folders.get(row.projectId);
    if (folder == null) throw problem('Проект недоступен.');
    if (!stems.has(folder)) stems.set(folder,uniqueName());
    const series = format === 'png' && doc.slides?.length > 1;
    const base = folder+stems.get(folder)(doc.title,series ? '' : '.'+format);
    const entries = [];
    let size = 0;
    async function append(path,blob) {
      size += blob.size + 1024;
      if (bytes + size > archiveLimit || count + entries.length >= 2000) throw problem(tooLarge);
      entries.push({path,blob});
    }
    const resources = decoded && format === 'png' && await prepareCloudPreviewResources({...decoded,doc});
    try {
      if (format === 'png') {
        const length = doc.slides?.length || 1;
        for (let i=0;i<length;i++) {
          signal.throwIfAborted();
          const path = length > 1 ? base+'/'+String(i+1).padStart(3,'0') : base;
          await append(path+'.png',await host.batchPNG(doc,i));
          await pause();
        }
      } else {
        const blob = await host.batchFile(format,doc,decoded,signal);
        await append(base+'.'+format,blob);
      }
    } finally { resources?.dispose?.(); }
    signal.throwIfAborted();
    for (const {path,blob} of entries) {
      const file = new ZipPassThrough(path);
      zip.add(file);
      const step = 1024*1024;
      for (let i=0;i<blob.size;i+=step) {
        const data = await blob.slice(i,i+step).arrayBuffer();
        file.push(new Uint8Array(data),i+step>=blob.size);
        if (error) throw error;
        if (i+step<blob.size) await pause();
      }
    }
    count += entries.length;
    bytes += size;
  }
  return {add,finish() {
    if (!count) return;
    zip.end();
    if (error) throw error;
    host.download(new Blob(chunks,{type:'application/zip'}),'Карточная · '+format.toUpperCase()+'.zip');
  }};
}
