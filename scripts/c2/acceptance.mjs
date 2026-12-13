import { createDriveSession, validClientId } from '../../src/cloud/google-drive/session.mjs';
import {
  createFolder, pages, generateIds, changes, startPageToken, documentDriveEndpoint,
} from '../../src/cloud/google-drive/transport.mjs';
import { saveRevision, reserveRevision, loadThumbnail, loadRevision } from '../../src/cloud/google-drive/documents.mjs';
import { packDocumentPackage } from '../../src/cloud/package.mjs';

const $ = id => document.getElementById(id);
const log = message => { $('report').textContent += message + '\n'; };
let running = false, started = false;
function update(view) {
  $('status').textContent = view.message;
  $('client').disabled = $('prepare').disabled = running || view.busy || view.status === 'connected';
  $('connect').disabled = !view.ready || view.busy || view.status === 'connected';
  $('run').disabled = started || running || view.status !== 'connected';
}
const session = createDriveSession({validateEndpoint:documentDriveEndpoint,changed:update});
$('client').oninput = () => session.configure('');
$('prepare').onclick = async () => {
  const id = $('client').value.trim();
  if (!validClientId(id)) return log('Проверьте Client ID');
  session.configure(id);
  await session.prepare();
};
$('connect').onclick = () => session.connect();
$('stop').onclick = () => session.disconnect();
$('run').onclick = async () => {
  if (running || started) return;
  running = started = true;
  update(session.view());
  try {
    await session.withDriveOperation(async op => {
      const projectId = crypto.randomUUID(), id = crypto.randomUUID();
      const token = await startPageToken(op);
      const name = 'КАРТОЧНАЯ C2 · проверка ' + projectId;
      log(name);
      const folder = await createFolder(op, {id:(await generateIds(op))[0],name});
      const folderId = folder.id, createdAt = Date.now();
      let parentRevisionId = null;
      for (const title of ['Первая версия','Вторая версия']) {
        const doc = { id,projectId,title,type:'card',createdAt,updatedAt:Date.now(),width:300,height:180,
          background:'#ffffff',groups:[],elements:[{
            type:'text',id:'heading',x:20,y:60,w:260,h:60,text:title,visible:true,fontFamily:'Arial',
            fontWeight:'400',fontSize:24,textColor:'#24203e',rotation:0,opacity:100,
          }] };
        const canvas = document.createElement('canvas');
        canvas.width = doc.width;
        canvas.height = doc.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = doc.background;
        ctx.fillRect(0,0,doc.width,doc.height);
        ctx.fillStyle = doc.elements[0].textColor;
        ctx.font = '24px Arial';
        ctx.fillText(title,20,84);
        const blob = await new Promise(resolve=>canvas.toBlob(resolve));
        const preview = {bytes:new Uint8Array(await blob.arrayBuffer()),ext:'png'};
        const packed = await packDocumentPackage({doc,preview,parentRevisionId});
        const allocation = await reserveRevision(op,true);
        const {entry} = await saveRevision(op,packed,{folderId,thumbnailFolderId:folderId,allocation});
        const thumb = await loadThumbnail(op,entry);
        const restored = await loadRevision(op,entry.sourceFileId,{expectedSha256:packed.sha256});
        if (JSON.stringify(doc)!==JSON.stringify(restored.doc) || entry.parentRevisionId!==parentRevisionId)
          throw Error('Несовпадение исходника или родителя');
        log(title+' · '+entry.revisionId+' · '+thumb.bytes.length+' Б PNG · SHA-256 '+packed.sha256);
        parentRevisionId = entry.revisionId;
      }
      const files = [];
      await pages(op,{q:`'${folderId}' in parents and trashed=false`,pageSize:2},rows=>files.push(...rows));
      if (files.length!==4) throw Error('Ожидалось четыре файла, получено '+files.length);
      const ids = new Set(files.map(f=>f.id));
      let count = 0;
      await changes(op,token,rows=>{count+=rows.filter(r=>ids.has(r.fileId)).length;});
      log('Готово. Файлов 4. Видимых изменений этих файлов ' + count);
    });
  } catch (error) { log('Проверка прервана. '+error.message); }
  finally { running=false; update(session.view()); }
};
