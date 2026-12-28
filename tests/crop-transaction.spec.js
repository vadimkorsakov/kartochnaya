const { readFile } = require('node:fs/promises');
const { test, expect, fixturePath, openHome, importPayload, records, openLibraryDocument, exportedDocument } = require('./helpers');

const row = (page, id) => page.locator(`#layers [data-sort="${id}"]`);
const action = (page, id, name) => page.locator(`#layers [data-layeract="${name}"][data-kind="layer"][data-id="${id}"]`);
const cropFields = e => e && Object.fromEntries(['imageFit','cropX','cropY','cropZoom','cropRotation','cropFlipX','cropFlipY'].filter(k => Object.hasOwn(e,k)).map(k => [k,e[k]]));
const photo = doc => doc.elements.find(e => e.id === 'A');
const sibling = doc => doc.elements.find(e => e.id === 'B');
async function stored(page) { return (await records(page,'docs')).find(d => d.title === 'Crop transaction'); }
async function working(page) { return exportedDocument(page); }
async function scene(page, vector=false, another=false) {
  const imageSrc = 'data:image/png;base64,' + (await readFile(fixturePath('sample.png'))).toString('base64');
  await openHome(page);
  const payload = {format:'kartochnaya-project-v1',project:{id:'crop-p',name:'Crop transactions',resources:[],resourceFolders:[]},fonts:[],documents:[{
    id:'crop-d',projectId:'crop-p',title:'Crop transaction',type:'template',width:400,height:300,background:'#ffffff',createdAt:1,updatedAt:1,groups:[],elements:[
      {id:'A',name:'A',type:vector?'path':'rect',x:60,y:50,w:180,h:140,rotation:0,visible:true,locked:false,opacity:100,fillType:'image',imageSrc,fillOpacity:100,strokeWidth:0,imageFit:'fill',cropX:0,cropY:0,cropZoom:1,cropRotation:0,
        ...(vector?{pathClosed:true,pathNodes:[{x:0,y:.15},{x:.65,y:0},{x:1,y:.6},{x:.6,y:1},{x:.1,y:.8}]}:{})},
      {id:'B',name:'B',type:'rect',x:270,y:50,w:80,h:80,rotation:0,visible:true,locked:false,opacity:100,fillType:'solid',fill:'#336699'}
    ]}]};
  if(another)payload.documents.push({...structuredClone(payload.documents[0]),id:'other-d',title:'Other crop'});
  await importPayload(page,payload);
  await expect(page.locator('#toast')).toContainText('Импортировано проектов');
  await openLibraryDocument(page,(await stored(page)).id);
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  return cropFields(photo(await working(page)));
}
async function draft(page,dx=40) {
  await row(page,'A').locator('[data-select-layer-thumb]').click();
  await page.locator('#inspector [data-action="toggleCrop"]').click();
  const preview=page.locator('#cropPreview');
  await expect(preview).toBeVisible();
  const box=await preview.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y); await page.mouse.down();
  await page.mouse.move(x+dx,y+22,{steps:6}); await page.mouse.up();
  await page.mouse.wheel(0,-100);
  const current=cropFields(photo(await working(page)));
  expect(Math.abs(current.cropX)).toBeGreaterThan(1);
  expect(Math.abs(current.cropY)).toBeGreaterThan(1);
  expect(current.cropZoom).not.toBe(1);
  return current;
}
async function reload(page) {
  await page.reload();
  await expect(page.locator('#homeScreen')).toBeVisible();
  await openLibraryDocument(page,(await stored(page)).id);
  return working(page);
}
async function cleanStored(page,before) {
  await expect.poll(async()=>cropFields(photo(await stored(page)))).toEqual(before);
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
}

test('R4 F-01: unrelated visibility during crop never records draft in Undo/Redo',async({page})=>{
  const before=await scene(page);
  await draft(page);
  await action(page,'B','visibility').click();
  await expect(page.locator('#cropActions')).toBeVisible();
  expect(sibling(await working(page)).visible).toBe(false);
  await action(page,'A','lock').click();
  await expect(page.locator('#cropActions')).toBeHidden();
  expect(cropFields(photo(await working(page)))).toEqual(before);
  await page.locator('#undoBtn').click();
  const undone=await working(page);
  expect(photo(undone).locked).toBe(false);
  expect(sibling(undone).visible).toBe(false);
  expect(cropFields(photo(undone))).toEqual(before);
  await cleanStored(page,before);
  await page.locator('#redoBtn').click();
  expect(cropFields(photo(await working(page)))).toEqual(before);
  await cleanStored(page,before);
  expect(sibling(await reload(page)).visible).toBe(false);
  expect(cropFields(photo(await working(page)))).toEqual(before);
});

test('R4 F-02: cancel after debounce saves sibling changed DURING vector photo crop',async({page})=>{
  const before=await scene(page,true);
  await draft(page);
  await action(page,'B','visibility').click();
  await expect(page.locator('#cropActions')).toBeVisible();
  await page.waitForTimeout(650); // Deliberately expire the production 420 ms debounce while crop owns A.
  expect(cropFields(photo(await stored(page)))).toEqual(before);
  await page.locator('#cropCancelBtn').click();
  // Observe IDB first: no export, tab switch or forced save may rescue the debounce.
  await expect.poll(async()=>sibling(await stored(page)).visible).toBe(false);
  expect(cropFields(photo(await working(page)))).toEqual(before);
  expect(sibling(await working(page)).visible).toBe(false);
  await cleanStored(page,before);
  expect(sibling(await reload(page)).visible).toBe(false);
  expect(cropFields(photo(await working(page)))).toEqual(before);
});

test('R4 F-03: selecting sibling cancels draft before ordinary edit/history/save',async({page})=>{
  const before=await scene(page);
  await draft(page);
  await row(page,'B').locator('.layer-name').click();
  await expect(page.locator('#cropActions')).toBeHidden();
  const opacity=page.locator('#inspector [data-key="opacity"]');
  await opacity.fill('63'); await opacity.press('Tab');
  await expect.poll(async()=>sibling(await stored(page)).opacity).toBe(63);
  expect(cropFields(photo(await working(page)))).toEqual(before);
  expect(cropFields(photo(await stored(page)))).toEqual(before);
  await page.locator('#undoBtn').click();
  expect(cropFields(photo(await working(page)))).toEqual(before);
  await page.locator('#redoBtn').click();
  await cleanStored(page,before);
  expect(sibling(await reload(page)).opacity).toBe(63);
  expect(cropFields(photo(await working(page)))).toEqual(before);
});

async function recrop(page,before) {
  const next=await draft(page);
  await page.locator('#cropDoneBtn').click();
  await expect(page.locator('#cropActions')).toBeHidden();
  await expect.poll(async()=>cropFields(photo(await stored(page)))).toEqual(next);
  expect(next).not.toEqual(before);
  return next;
}

test('R4 confirmation is one crop step after unrelated visibility and lock commits',async({page})=>{
  const before=await scene(page,true),initial=await page.locator('#historyEntries button').count();
  const next=await draft(page);
  await action(page,'B','visibility').click();
  await action(page,'B','lock').click();
  await expect(page.locator('#cropActions')).toBeVisible();
  await expect(page.locator('#historyEntries button')).toHaveCount(initial+2);
  await page.locator('#cropDoneBtn').click();
  await expect(page.locator('#historyEntries button')).toHaveCount(initial+3);
  await expect(page.locator('#historyEntries button').last()).toContainText('Кадрирование фото');
  await expect.poll(async()=>cropFields(photo(await stored(page)))).toEqual(next);
  for(let i=0;i<2;i++) {
    await page.locator('#undoBtn').click();
    const doc=await working(page);
    expect(cropFields(photo(doc))).toEqual(before);
    expect(sibling(doc).visible).toBe(false);
    if(i===0)expect(sibling(doc).locked).toBe(true);
  }
  for(let i=0;i<2;i++)await page.locator('#redoBtn').click();
  await expect.poll(async()=>cropFields(photo(await stored(page)))).toEqual(next);
  const reloaded=await reload(page);
  expect(cropFields(photo(reloaded))).toEqual(next);
  expect(photo(reloaded).pathClosed).toBe(true);
  expect(photo(reloaded).pathNodes).toHaveLength(5);
});

test('R4 repeat selection retains session; deselection cancels and allows recrop',async({page})=>{
  const before=await scene(page);
  const next=await draft(page);
  await row(page,'A').locator('[data-select-layer-thumb]').click();
  await expect(page.locator('#cropActions')).toBeVisible();
  expect(cropFields(photo(await working(page)))).toEqual(next);
  await row(page,'A').locator('.layer-name').click({modifiers:['Control']});
  await expect(page.locator('#cropActions')).toBeHidden();
  expect(cropFields(photo(await working(page)))).toEqual(before);
  await cleanStored(page,before);
  await recrop(page,before);
});

test('R4 Undo/history preview resolves crop before replacing layer objects',async({page})=>{
  const before=await scene(page);
  await action(page,'B','visibility').click();
  await draft(page);
  await page.locator('#undoBtn').click();
  await expect(page.locator('#cropActions')).toBeHidden();
  await expect(page.locator('#saveStatus')).toContainText('предпросмотр');
  await page.locator('#redoBtn').click();
  expect(cropFields(photo(await working(page)))).toEqual(before);
  await cleanStored(page,before);
  await recrop(page,before);
});

test('R4 Home/tab round trip retains owner draft; cancel saves unrelated sibling',async({page})=>{
  const before=await scene(page),next=await draft(page);
  await action(page,'B','visibility').click();
  await page.locator('#documentTabsHome').click();
  await expect(page.locator('#homeScreen')).toBeVisible();
  expect(cropFields(photo(await stored(page)))).toEqual(before);
  await page.locator(`[data-tab-id="${(await stored(page)).id}"]`).click();
  await expect(page.locator('#cropActions')).toBeVisible();
  expect(cropFields(photo(await working(page)))).toEqual(next);
  await page.locator('#cropCancelBtn').click();
  await expect.poll(async()=>sibling(await stored(page)).visible).toBe(false);
  await cleanStored(page,before);
  await recrop(page,before);
});

for(const background of [false,true])test(`R4 ${background?'background':'active'} tab close completes crop through its owner`,async({page})=>{
  await scene(page);
  const next=await draft(page),id=(await stored(page)).id;
  await action(page,'B','visibility').click();
  if(background)await page.locator('#documentTabsHome').click();
  await page.locator(`[data-tab-id="${id}"] .document-tab-close`).click();
  await expect(page.locator(`[data-tab-id="${id}"]`)).toHaveCount(0);
  await expect.poll(async()=>cropFields(photo(await stored(page)))).toEqual(next);
  expect(sibling(await stored(page)).visible).toBe(false);
  await expect(page.locator('#homeScreen')).toBeVisible();
  await openLibraryDocument(page,id);
  await expect(page.locator('#cropActions')).toBeHidden();
  expect(cropFields(photo(await working(page)))).toEqual(next);
});

for(const tool of ['v','b','t'])test(`R4 switching with ${tool} cancels draft before new tool can consume it`,async({page})=>{
  const before=await scene(page);
  await draft(page);
  await action(page,'B','visibility').click();
  await page.locator('#canvas').focus();
  await page.keyboard.press(tool);
  await expect(page.locator('#cropActions')).toBeHidden();
  await expect.poll(async()=>sibling(await stored(page)).visible).toBe(false);
  await cleanStored(page,before);
  expect(cropFields(photo(await working(page)))).toEqual(before);
});

for(const reason of ['pointercancel','lostpointercapture','blur'])test(`R4 ${reason} rolls back current gesture only, retains crop session`,async({page})=>{
  const before=await scene(page),next=await draft(page);
  const box=await page.locator('#cropPreview').boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
  await page.locator('#canvas').evaluate(el=>el.addEventListener('pointerdown',ev=>window.cropTestPointerId=ev.pointerId,{once:true}));
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+18,y+12,{steps:3});
  if(reason==='blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  else await page.locator('#canvas').dispatchEvent(reason,{pointerId:await page.evaluate(()=>window.cropTestPointerId),pointerType:'mouse'});
  await page.mouse.up();
  await expect(page.locator('#cropActions')).toBeVisible();
  expect(cropFields(photo(await working(page)))).toEqual(next);
  expect(cropFields(photo(await stored(page)))).toEqual(before);
  await page.locator('#cropCancelBtn').click();
  await cleanStored(page,before);
  await recrop(page,before);
});

async function observeWrites(page) {
  await page.addInitScript(()=>{
    window.cropWrites={hold:false,fail:false,releases:[],attempts:[],complete:0,aborts:0};
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      const req=put.apply(this,args);
      if(this.name==='docs'){
        const store=this,tx=this.transaction;
        cropWrites.attempts.push(structuredClone(args[0]));
        tx.addEventListener('complete',()=>cropWrites.complete++);
        tx.addEventListener('abort',()=>cropWrites.aborts++);
        req.addEventListener('success',()=>{
          if(cropWrites.fail){tx.abort();return}
          if(cropWrites.hold){
            let released=false;cropWrites.releases.push(()=>released=true);
            const pump=()=>{if(!released)store.get(args[0].id).addEventListener('success',pump)};pump();
          }
        });
      }
      return req;
    };
  });
}

test('R4 pending prior save then cancel queues clean sibling state, status awaits transaction complete',async({page})=>{
  await observeWrites(page);
  const before=await scene(page);
  await page.evaluate(()=>cropWrites.hold=true);
  await action(page,'B','lock').click();
  // Enter crop immediately; its flush issues the pre-crop record and holds the transaction.
  await draft(page);
  await expect.poll(()=>page.evaluate(()=>cropWrites.releases.length)).toBeGreaterThan(0);
  await action(page,'B','visibility').click();
  await page.waitForTimeout(650);
  await page.locator('#cropCancelBtn').click();
  await page.waitForTimeout(650);
  await expect(page.locator('#saveStatus')).toHaveText('Сохраняем…');
  await page.evaluate(()=>{cropWrites.hold=false;cropWrites.releases.splice(0).forEach(f=>f())});
  await expect.poll(async()=>sibling(await stored(page)).visible).toBe(false);
  await cleanStored(page,before);
  const writes=await page.evaluate(()=>cropWrites.attempts);
  for(const doc of writes.filter(d=>d.title==='Crop transaction'))expect(cropFields(photo(doc))).toEqual(before);
  expect(sibling(await reload(page)).visible).toBe(false);
});

test('R4 failed post-cancel write retains error; retry confirms sibling without canceled crop',async({page})=>{
  await observeWrites(page);
  const before=await scene(page);
  await draft(page);
  await action(page,'B','visibility').click();
  await page.waitForTimeout(650);
  await page.evaluate(()=>cropWrites.fail=true);
  await page.locator('#cropCancelBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('Ошибка сохранения');
  expect(sibling(await stored(page)).visible).toBe(true);
  expect(cropFields(photo(await stored(page)))).toEqual(before);
  await expect.poll(()=>page.evaluate(()=>cropWrites.aborts)).toBeGreaterThan(0);
  await page.evaluate(()=>cropWrites.fail=false);
  await page.locator('#retryLocalSave').click();
  await expect.poll(async()=>sibling(await stored(page)).visible).toBe(false);
  await cleanStored(page,before);
  expect(sibling(await reload(page)).visible).toBe(false);
  expect(cropFields(photo(await working(page)))).toEqual(before);
});

test('R4 deleting crop owner ends session; Undo restores only confirmed photo and permits recrop',async({page})=>{
  const before=await scene(page);
  await draft(page);
  await action(page,'B','visibility').click();
  await page.locator('#canvas').focus();
  await page.keyboard.press('Delete');
  await expect(page.locator('#cropActions')).toBeHidden();
  await expect.poll(async()=>!!photo(await stored(page))).toBe(false);
  await page.locator('#undoBtn').click();
  expect(cropFields(photo(await working(page)))).toEqual(before);
  expect(sibling(await working(page)).visible).toBe(false);
  await cleanStored(page,before);
  await recrop(page,before);
});

test('R4 switching canvas keeps existing explicit completion contract and isolates root/slides history',async({page})=>{
  await scene(page,true);
  const next=await draft(page);
  await action(page,'B','visibility').click();
  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesNewWidth').fill('410');
  await page.locator('#seriesNewHeight').fill('310');
  await page.locator('#seriesCreateBlank').click();
  await expect(page.locator('#cropActions')).toBeHidden();
  await expect.poll(async()=>(await stored(page)).slides?.length).toBe(2);
  const doc=await stored(page);
  expect(cropFields(photo(doc.slides[0]))).toEqual(next);
  expect(sibling(doc.slides[0]).visible).toBe(false);
  expect(doc.elements).toHaveLength(0);
  await page.locator('#seriesSidebarList [data-side-slide="0"]').click();
  expect(cropFields(photo(await working(page)))).toEqual(next);
  await page.locator('#undoBtn').click(); // undo adding the canvas
  expect(cropFields(photo(await working(page)))).toEqual(next);
  await page.locator('#undoBtn').click(); // undo the single crop completion
  const undone=await working(page);
  expect(photo(undone).imageFit).toBe('fill');
  expect(photo(undone).cropX).toBe(0);
  expect(sibling(undone).visible).toBe(false);
});

test.describe('mobile crop transaction',()=>{
  test.use({hasTouch:true});
  test('mobile viewport touch Cancel preserves sibling; pinch/pan changes camera without committing draft',async({page,browserName})=>{
    const before=await scene(page,true),next=await draft(page);
    await action(page,'B','visibility').click();
    await page.setViewportSize({width:390,height:844});
    await expect(page.locator('#cropActions')).toBeVisible();
    if(browserName==='chromium'){
      const client=await page.context().newCDPSession(page);
      const box=await page.locator('#canvas').boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
      const finger=(id,x,y)=>({id,x,y,radiusX:2,radiusY:2,force:1});
      await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[finger(1,x-25,y),finger(2,x+25,y)]});
      await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[finger(1,x-42,y+10),finger(2,x+42,y+10)]});
      await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await client.detach();
    }
    expect(cropFields(photo(await working(page)))).toEqual(next);
    expect(cropFields(photo(await stored(page)))).toEqual(before);
    await page.locator('#cropCancelBtn').tap();
    await expect.poll(async()=>sibling(await stored(page)).visible).toBe(false);
    await cleanStored(page,before);
    expect(cropFields(photo(await working(page)))).toEqual(before);
  });
});

test('R4 ZIP after cancel contains sibling edit made during crop and no draft',async({page})=>{
  const before=await scene(page,true);
  await draft(page);
  await action(page,'B','visibility').click();
  await page.waitForTimeout(650);
  await page.locator('#cropCancelBtn').click();
  // Persistence must settle before entering Home or the ZIP barrier.
  await expect.poll(async()=>sibling(await stored(page)).visible).toBe(false);
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  const download=page.waitForEvent('download');
  await page.locator('#zipConfirm').click();
  const bytes=await readFile(await (await download).path());
  const parsed=await (await import('../src/backup/archive.mjs')).readBackup(bytes);
  const doc=parsed.data.docs.find(d=>d.title==='Crop transaction');
  expect(sibling(doc).visible).toBe(false);
  expect(cropFields(photo(doc))).toEqual(before);
  expect(photo(doc).pathClosed).toBe(true);
  await page.locator('#zipCancel').click();
});

test('R4 two crop tabs with same element IDs close and cancel through separate session owners',async({page})=>{
  const before=await scene(page,false,true),base=await stored(page),nextA=await draft(page);
  await action(page,'B','visibility').click();
  await page.locator('#documentTabsHome').click();
  const second=(await records(page,'docs')).find(d=>d.title==='Other crop');
  await openLibraryDocument(page,second.id);
  const nextB=await draft(page,56);
  await page.locator(`[data-tab-id="${base.id}"] .document-tab-close`).click();
  await expect(page.locator(`[data-tab-id="${base.id}"]`)).toHaveCount(0);
  await expect(page.locator('#cropActions')).toBeVisible();
  expect(cropFields(photo(await working(page)))).toEqual(nextB);
  expect(cropFields(photo(await stored(page)))).toEqual(nextA);
  expect(sibling(await stored(page)).visible).toBe(false);
  expect(cropFields(photo((await records(page,'docs')).find(d=>d.id===second.id)))).toEqual(before);
  await page.locator('#cropCancelBtn').click();
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  expect(cropFields(photo(await working(page)))).toEqual(before);
  expect(cropFields(photo(await stored(page)))).toEqual(nextA);
});

test('R4 closing a background crop from Home preserves the previous screen with other tabs open',async({page})=>{
  await scene(page,false,true);
  const first=await stored(page);
  const second=(await records(page,'docs')).find(d=>d.title==='Other crop');
  await page.locator('#documentTabsHome').click();
  await openLibraryDocument(page,second.id);
  await page.locator(`[data-tab-id="${first.id}"]`).click();
  const next=await draft(page);
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=settings]').click();
  await page.locator(`[data-tab-id="${first.id}"] .document-tab-close`).click();
  await expect(page.locator(`[data-tab-id="${first.id}"]`)).toHaveCount(0);
  await expect(page.locator('#homeScreen')).toBeVisible();
  await expect(page.locator('#homeSettingsPane')).toBeVisible();
  expect(cropFields(photo(await stored(page)))).toEqual(next);
  await page.locator(`[data-tab-id="${second.id}"]`).click();
  await expect(page.locator('#cropActions')).toBeHidden();
});

for(const operation of ['duplicate','clipboard','confirmed clipboard'])test(`R4.1 ${operation} copies confirmed crop fields`,async({page})=>{
  const before=await scene(page,true);
  const changed=await draft(page);
  if(operation==='confirmed clipboard')await page.locator('#cropDoneBtn').click();
  await page.locator('#canvas').focus();
  if(operation==='duplicate')await page.keyboard.press('Control+d');
  else {
    await page.keyboard.press('Control+c');
    if(operation==='clipboard')await page.locator('#cropCancelBtn').click();
    await page.locator('#canvas').focus();
    await page.keyboard.press('Control+v');
  }
  const expected=operation==='confirmed clipboard'?changed:before;
  const doc=await working(page),copy=doc.elements.find(e=>e.id!=='A'&&e.id!=='B');
  expect(copy).toBeTruthy();
  expect(cropFields(copy)).toEqual(expected);
  expect(cropFields(photo(doc))).toEqual(expected);
  expect(copy.pathNodes).toEqual(photo(doc).pathNodes);
  await expect.poll(async()=>(await stored(page)).elements.length).toBe(3);
  const persisted=await stored(page);
  expect(cropFields(persisted.elements.find(e=>e.id===copy.id))).toEqual(expected);
  const reopened=await reload(page);
  expect(cropFields(reopened.elements.find(e=>e.id===copy.id))).toEqual(expected);
});
