const {test,expect,openHome,createDocument,addShape,exportedDocument,records,savedDocument,openLibraryDocument,canvasPoint}=require('./helpers');

const history = page => page.locator('#historyEntries [data-history-index]').evaluateAll(nodes =>
 nodes.map(node => [node.textContent, node.classList.contains('active')]));
async function setup(page){
 await openHome(page);
 await createDocument(page,'Routing');
 await addShape(page);
 await page.locator('#canvas').focus();
 return savedDocument(page,'Routing',1);
}

test('Home never forwards keyboard or layer clipboard commands to a hidden tab',async({page})=>{
 const doc=await setup(page);
 await page.keyboard.press('Control+c');
 const before=await history(page);
 await page.click('#documentTabsHome');
 await page.keyboard.press('Delete');
 // Wait beyond the autosave delay, including the negative case where no write occurs.
 await page.waitForTimeout(800);
 const persisted=async()=> (await records(page,'docs')).find(d=>d.id===doc.id).elements;
 expect(await persisted()).toEqual(doc.elements);
 for(const key of ['Backspace','ArrowDown','Shift+ArrowLeft','Control+c','Control+x','Control+v',
  'Control+d','Control+g','Control+Shift+g','Control+z','Control+y','Control+w','Meta+d','Control+a','b','p','m','Enter','Escape']){
  await page.evaluate(()=>document.activeElement.blur());
  await page.keyboard.press(key);
  expect(await history(page),key).toEqual(before);
 }
 await expect(page.locator(`[data-tab-id="${doc.id}"]`)).toHaveCount(1);
 await page.click(`[data-tab-id="${doc.id}"]`);
 expect((await exportedDocument(page)).elements).toEqual(doc.elements);
 await page.locator('#canvas').press('Control+z');
 // The first step is the read-only original preview, never a persisted deletion.
 await expect(page.locator('#historyEntries [data-history-index="0"]')).toHaveClass(/active/);
 await expect(page.locator('#layers [data-layer]')).toHaveCount(0);
 expect(await persisted()).toEqual(doc.elements);
 await page.keyboard.press('Control+Shift+z');
 await savedDocument(page,'Routing',1);
 await page.reload();
 await openLibraryDocument(page,doc.id);
 expect((await exportedDocument(page)).elements).toEqual(doc.elements);
});

test('Mobile tab menu takes ArrowDown without moving selection',async({page})=>{
 const doc=await setup(page);
 const before=await history(page);
 await page.setViewportSize({width:390,height:844});
 await page.locator('#documentTabsMenuToggle').press('ArrowDown');
 await expect(page.locator('#documentTabsMenu')).toBeVisible();
 expect(await history(page)).toEqual(before);
 await page.keyboard.press('Escape');
 expect((await exportedDocument(page)).elements).toEqual(doc.elements);
});

test('New document traps focus and returns it on Escape',async({page})=>{
 await openHome(page);
 await page.click('#createTemplateBtn');
 await expect(page.locator('#newDocTitle')).toBeFocused();
 for(const key of ['Shift+Tab','Tab'])for(let i=0;i<14;i++){
  await page.keyboard.press(key);
  expect(await page.locator('#sizeDialog :focus').count()).toBe(1);
 }
 await page.keyboard.press('Escape');
 await expect(page.locator('#createTemplateBtn')).toBeFocused();
});

test('Space pans after inspector interaction without editing the layer',async({page})=>{
 await setup(page);
 const stage=page.locator('#stageScroller');
 const before=await exportedDocument(page), entries=await history(page);
 await page.locator('#inspector .ins-object-title').click({position:{x:4,y:10}});
 await expect(page.locator('#inspector')).toBeFocused();
 await page.keyboard.down('Space');
 await expect(stage).toHaveClass(/hand-mode/);
 const point=await page.locator('#canvas').boundingBox();
 const left=await stage.evaluate(el=>el.scrollLeft);
 await page.mouse.move(point.x+point.width/2,point.y+point.height/2);
 await page.mouse.down();
 await page.mouse.move(point.x+point.width/2-40,point.y+point.height/2);
 await page.mouse.up();
 expect(await stage.evaluate(el=>el.scrollLeft)).toBeGreaterThan(left);
 await page.keyboard.up('Space');
 await expect(stage).not.toHaveClass(/hand-mode/);
 await page.keyboard.down('Space');
 await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
 await expect(stage).not.toHaveClass(/hand-mode/);
 await page.keyboard.up('Space');
 expect(await exportedDocument(page)).toEqual(before);
 expect(await history(page)).toEqual(entries);
});

test('Space activates Home, but holds temporary hand over canvas',async({page})=>{
 await setup(page);
 await page.keyboard.down('Space');
 await expect(page.locator('#stageScroller')).toHaveClass(/hand-mode/);
 await page.keyboard.up('Space');
 await page.locator('#documentTabsHome').press('Space');
 await expect(page.locator('#homeScreen')).toBeVisible();
});

test('Keyboard context menu owns both submenus and returns focus',async({page})=>{
 const doc=await setup(page),before=await history(page);
 await page.keyboard.press('Shift+F10');
 await expect(page.locator('#contextMenu')).toBeVisible();
 for(const key of ['End','ArrowUp','ArrowUp','ArrowUp','ArrowUp','ArrowRight'])
  await page.keyboard.press(key);
 await expect(page.locator('[data-menu=front]')).toBeFocused();
 for(const key of ['ArrowLeft','ArrowDown','ArrowRight'])await page.keyboard.press(key);
 await expect(page.locator('[data-menu=left]')).toBeFocused();
 await page.keyboard.press('Escape');
 await page.keyboard.press('Escape');
 await expect(page.locator('#canvas')).toBeFocused();
 expect(await history(page)).toEqual(before);
 expect((await exportedDocument(page)).elements).toEqual(doc.elements);
});

test('IME, consumed events and an unconfirmed number do not travel document history',async({page})=>{
 const doc=await setup(page),before=await history(page);
 await page.evaluate(()=>{
  const canvas=document.querySelector('#canvas');
  for(const composing of [true,false]){
   const event=new KeyboardEvent('keydown',{key:'Delete',code:'Delete',isComposing:composing,bubbles:true,cancelable:true});
   if(!composing)event.preventDefault();
   canvas.dispatchEvent(event);
  }
 });
 expect(await history(page)).toEqual(before);
 const x=page.locator('#inspector input[data-key=x]');
 await x.focus();
 await x.selectText();
 await page.keyboard.type('77');
 await page.keyboard.press('Control+z');
 expect(await history(page)).toEqual(before);
 await x.fill('123');
 expect(await x.evaluate(field=>{
  const close=new KeyboardEvent('keydown',{key:'w',code:'KeyW',ctrlKey:true,bubbles:true,cancelable:true});
  return field.dispatchEvent(close);
 })).toBe(true);
 await expect(x).toBeFocused();
 await page.keyboard.press('Escape');
 expect((await exportedDocument(page)).elements[0].x).toEqual(doc.elements[0].x);
});

test('Pointer cancellation rolls back movement with no history entry',async({page})=>{
 const doc=await setup(page),before=await history(page);
 const layer=doc.elements[0],p=await canvasPoint(page,layer.x+layer.w/2,layer.y+layer.h/2);
 await page.mouse.move(p.x,p.y);
 await page.mouse.down();
 await page.mouse.move(p.x+42,p.y+15);
 await page.locator('#canvas').dispatchEvent('pointercancel',{pointerId:1,pointerType:'mouse'});
 await page.mouse.up();
 expect(await history(page)).toEqual(before);
 expect((await exportedDocument(page)).elements).toEqual(doc.elements);
});

test('Row menu binds to its group or child and cannot delete a previously selected sibling',async({page})=>{
 const first=await setup(page);
 await page.keyboard.press('Control+d');
 const rows=page.locator('#layers [data-layer]');
 await rows.last().locator('.layer-name').click({modifiers:['Control']});
 await page.keyboard.press('Control+g');
 const group=page.locator('#layers [data-group-id]');
 await expect(group).toHaveCount(1);
 await addShape(page);
 const before=await savedDocument(page,'Routing',3);
 const sibling=before.elements.find(e=>!e.groupId);
 const remove=page.locator('#contextMenu [data-menu=delete]');
 for(const accept of [false,true]){
  const steps=await history(page);
  await group.locator('.layer-name').click({button:'right'});
  await expect(group).toHaveClass(/selected/);
  page.once('dialog',dialog=>accept?dialog.accept():dialog.dismiss());
  await remove.click();
  if(!accept)expect(await history(page)).toEqual(steps);
 }
 const result=await savedDocument(page,'Routing',1);
 expect(result.elements).toEqual([sibling]);
 expect(result.groups).toEqual([]);
 await page.locator('#canvas').press('Control+z');
 await expect(group).toHaveCount(1);
 const id=first.elements[0].id;
 const child=page.locator(`#layers [data-layer="${id}"]`);
 for(const keyboard of [false,true]){
  await page.locator(`#layers [data-layer="${sibling.id}"] .layer-name`).click();
  if(keyboard)await child.locator('[data-layeract=visibility]').press('Shift+F10');
  else await child.locator('.layer-name').click({button:'right'});
  await expect(page.locator('#layers .selected')).toHaveCount(1);
  await expect(child).toHaveClass(/selected/);
  await remove.click();
  expect((await savedDocument(page,'Routing',2)).elements).toEqual(before.elements.filter(e=>e.id!==id));
  await page.locator('#canvas').press('Control+z');
  await expect(child).toHaveCount(1);
 }
});

test('Delayed SVG dialog on top of a tab picker restores both focus scopes',async({page})=>{
 await setup(page);
 await page.evaluate(()=>{
  const read=File.prototype.text;
  File.prototype.text=async function(){
   await new Promise(resolve=>window.finishSVG=resolve);
   return read.call(this);
  };
 });
 await page.locator('#shapeSvgInput').setInputFiles({
  name:'one.svg',mimeType:'image/svg+xml',
  buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20"/></svg>')
 });
 const plus=page.locator('#documentTabsPlus');
 await plus.focus();
 await plus.click();
 const close=page.locator('#tabPickerDialog .dialog-close');
 await expect(close).toBeFocused();
 await page.evaluate(()=>window.finishSVG());
 await expect(page.locator('#shapeSaveName')).toBeFocused();
 await page.keyboard.press('Shift+Tab');
 await expect(page.locator('#shapeSaveShade :focus')).toHaveCount(1);
 await page.keyboard.press('Escape');
 await expect(close).toBeFocused();
 await page.keyboard.press('Escape');
 await expect(plus).toBeFocused();
});
