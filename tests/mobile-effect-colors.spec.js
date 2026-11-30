const {test,expect,openHome,importPayload,records,openLibraryDocument,exportedDocument}=require('./helpers');
const graph=require('./fixtures/canvas-graph.json');

test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});

async function openLayer(page,text=false){
 await openHome(page);
 const payload=structuredClone(graph);payload.documents=[payload.documents[0]];
 if(!text){
  payload.documents[0].groups=[];
  payload.documents[0].elements=[{...payload.documents[0].elements[3],id:'independent',x:40,y:40,w:160,h:120}];
 }
 await importPayload(page,payload);
 await expect(page.locator('#toast')).toContainText('Импортировано проектов');
 let doc;
 await expect.poll(async()=>{
  doc=(await records(page,'docs')).find(d=>d.title==='Graph template');return doc?.id;
 }).toBeTruthy();
 await openLibraryDocument(page,doc.id);
 await page.locator('#mobileToolbars [data-mobile="layers"]:visible').tap();
 await page.locator('#mobileLayerList [data-layer="'+(text?'title':'independent')+'"] .layer-name').tap();
 await page.locator('#mobileLayersClose').tap();
 const effects=page.locator('#mobileContext [data-mobile="effects"]');
 await effects.scrollIntoViewIfNeeded();await effects.tap();
}
async function openEffect(page,type){
 const tile=page.locator('#mobilePropertyUI [data-mp-effect="'+type+'"]');
 await expect(tile).toBeVisible();
 await tile.tap();
 await expect(page.locator('#mobilePropertyUI [data-mp-fx-pick="'+type+'"]')).toHaveCount(1);
}
async function layer(page,text=false){
 const id=text?'title':'independent';
 return (await exportedDocument(page)).elements.find(e=>e.id===id);
}
async function pickBySharedColorEditor(page,type,expectedProperty,text=false){
 const trigger=page.locator('#mobilePropertyUI [data-mp-fx-pick="'+type+'"]');
 await trigger.tap();
 const editor=page.getByRole('dialog',{name:'Свой цвет',exact:true});
 await expect(editor).toBeVisible();
 await expect(page.locator('#fillPopover')).toBeHidden();
 await expect(editor.getByRole('button',{name:/градиент/i})).toHaveCount(0);
 const value=()=>layer(page,text).then(e=>expectedProperty==='fx'?e.effects.find(f=>f.type===type).color:e[expectedProperty]);
 const previous=await value();
 await editor.locator('[data-mp-plane]').tap({position:{x:30,y:35}});
 await expect.poll(value).not.toBe(previous);
 const field=editor.getByRole('textbox',{name:'HEX цвет'});
 await field.fill('#22BB88');await field.press('Enter');
 await expect.poll(async()=>(await value()).toLowerCase()).toBe('#22bb88');
 await expect(field).toHaveValue(/22BB88/i);
 await editor.getByRole('button',{name:'Назад'}).tap();
 await expect(editor).toBeHidden();
 await expect(trigger).toContainText('#22BB88');
 return value();
}
for(const [type,property] of [['glow','mobileGlowColor'],['outline','stroke'],['background','mobileBackgroundColor']]){
 test('mobile '+type+' color changes through unified picker and persists in the correct property',async({page})=>{
  await openLayer(page,false);
  await openEffect(page,type);
  const before=await layer(page);
  await pickBySharedColorEditor(page,type,property);
  const after=await layer(page);
  expect(after[property].toLowerCase()).toBe('#22bb88');
  if(type!=='outline')expect(after.fill).toBe(before.fill);
  await page.locator('#mobilePropertyUI [data-mp-fx-pick]').tap();
  await expect(page.locator('[data-mp-hex]')).toHaveValue(/22BB88/i);
  await page.getByRole('dialog',{name:'Свой цвет'}).getByRole('button',{name:'Готово'}).tap();
 });
}

test('mobile textGlow with effect ID edits its own color instead of layer fill',async({page})=>{
 await openLayer(page,true);
 await openEffect(page,'textGlow');
 const before=await layer(page,true);
 await pickBySharedColorEditor(page,'textGlow','fx',true);
 const after=await layer(page,true);
 expect(after.effects.find(f=>f.type==='textGlow').color.toLowerCase()).toBe('#22bb88');
 expect(after.fill).toBe(before.fill);
});

test('mobile secondary effect color edits only the second color and shares effect opacity',async({page})=>{
 await openLayer(page,true);
 await page.locator('[data-mp-effect="textGlitch"]').tap();
 const trigger=page.locator('[data-mp-fx-pick="textGlitch"][data-mp-color-key="color2"]');
 const getEffect=async()=>(await layer(page,true)).effects.find(f=>f.type==='textGlitch');
 const before=await getEffect();
 await trigger.tap();
 const editor=page.getByRole('dialog',{name:'Свой цвет'});
 const field=editor.getByRole('textbox',{name:'HEX цвет'});
 await field.fill('#14AABB');
 await field.press('Enter');
 const alpha=editor.locator('[data-mp-effect-alpha]');
 await alpha.fill('62');
 await expect.poll(getEffect).toMatchObject({color:before.color,color2:'#14aabb',opacity:62});
 await page.locator('#undoBtn').tap();
 await expect(alpha).toHaveValue('100');
 await expect(field).toHaveValue('#14AABB');
 await page.locator('#redoBtn').tap();
 await expect(alpha).toHaveValue('62');
 await field.fill('#556677');
 await editor.getByRole('button',{name:'Готово'}).tap();
 await expect(editor).toBeHidden();
 await expect.poll(getEffect).toMatchObject({color2:'#556677',opacity:62});
 await page.locator('#undoBtn').tap();
 await expect.poll(getEffect).toMatchObject({color2:'#14aabb',opacity:62});
});
