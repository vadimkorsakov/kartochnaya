const { test, expect, openHome, importPayload, records, openLibraryDocument, canvasPoint } = require('./helpers');

async function open(page, locked=true) {
  const shape=(id,x,extra={})=>({id,name:id,type:'rect',x,y:40,w:64,h:50,rotation:0,visible:true,opacity:100,fill:'#779922',fillType:'solid',...extra});
  const group=(id,parentId=null)=>({id,name:id,parentId,visible:true,collapsed:false,locked:false});
  await openHome(page);
  await importPayload(page,{format:'kartochnaya-project-v1',project:{id:'p',name:'Locks',resources:[],resourceFolders:[]},
    documents:[{id:'d',projectId:'p',title:'Locks',type:'template',width:320,height:240,background:'#ffffff',backgroundAlpha:100,
      createdAt:1,updatedAt:1,groups:[group('outer'),group('inner','outer')],
      elements:[shape('A',32,{locked,groupId:'inner'}),shape('B',130),shape('C',216,{locked})]}],fonts:[]});
  await expect(page.locator('#toast')).toContainText('Импортировано проектов');
  await openLibraryDocument(page,(await records(page,'docs')).find(d=>d.title==='Locks').id);
}
async function saved(page) {
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  return (await records(page,'docs')).find(d=>d.title==='Locks');
}
const row=(page,id)=>page.locator(`#layers [data-sort="${id}"]`);

test.describe('mobile layer menu',()=>{
  test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  for(const key of ['l:C','g:outer']) test('protects '+key,async({page})=>{
    await open(page);
    await page.locator('#mobileToolbars [data-mobile="layers"]:visible').tap();
    await page.locator(`[data-mobile-layer-menu="${key}"]`).tap();
    page.on('dialog',dialog=>dialog.accept());
    const button=page.locator('[data-mobile-layer-action="delete"]');
    if(await button.isEnabled()) await button.tap();
    expect((await saved(page)).elements.map(e=>e.id)).toEqual(['A','B','C']);
    await expect(button).toBeDisabled();
  });
});

test('locked inspector, context commands and mixed selection',async({page})=>{
  await open(page);
  await row(page,'C').locator('.layer-name').click();
  const opacity=page.locator('#inspector [data-key="opacity"]');
  if(await opacity.isEnabled()){await opacity.fill('41');await opacity.press('Tab')}
  for(const action of ['flipH','back','createMask']){
    await row(page,'C').click({button:'right'});
    const item=page.locator(`#contextMenu [data-menu="${action}"]`);
    if(await item.isEnabled()) await item.evaluate(el=>el.click()); else await page.keyboard.press('Escape');
  }
  await row(page,'C').locator('.layer-name').click();
  await row(page,'B').locator('.layer-name').click({modifiers:['Control']});
  await page.keyboard.press('Control+g');
  const doc=await saved(page);
  expect.soft(doc.groups).toHaveLength(2);
  expect.soft(doc.elements.map(e=>e.id)).toEqual(['A','B','C']);
  const c=doc.elements.find(e=>e.id==='C');
  expect.soft(c.opacity).toBe(100);
  expect.soft(c.flipX).toBeFalsy();
  expect.soft(c.layerMaskSrc).toBeFalsy();
  await page.keyboard.press('Delete');
  expect((await saved(page)).elements.map(e=>e.id)).toEqual(['A','C']);
  await page.keyboard.press('Control+z');
  await expect(page.locator('#saveStatus')).toContainText('предпросмотр');
  await expect(row(page,'B')).toBeVisible();
  expect((await records(page,'docs')).find(d=>d.title==='Locks').elements.map(e=>e.id)).toEqual(['A','C']);
  await page.keyboard.press('Control+Shift+z');
  await expect(row(page,'B')).toHaveCount(0);
  expect((await saved(page)).elements.map(e=>e.id)).toEqual(['A','C']);
});

test('Alt click without motion leaves no duplicate',async({page})=>{
  await open(page,false);
  const p=await canvasPoint(page,162,65);
  await page.keyboard.down('Alt');
  await page.mouse.click(p.x,p.y);
  await page.keyboard.up('Alt');
  await expect(page.locator('#layers [data-layer]:not([data-group-id])')).toHaveCount(3,{timeout:1000});
  expect((await saved(page)).elements).toHaveLength(3);
});

test('cancel first stroke leaves no blank layer',async({page})=>{
  await open(page,false);
  await page.locator('#canvas').focus();
  await page.keyboard.press('b');
  const p=await canvasPoint(page,162,65);
  await page.mouse.move(p.x,p.y);
  await page.mouse.down();
  await page.locator('#canvas').dispatchEvent('pointercancel',{pointerId:1,pointerType:'mouse'});
  await page.mouse.up();
  await expect(page.locator('#layers [data-layer]:not([data-group-id])')).toHaveCount(3,{timeout:1000});
});

test('invalid width has an accessible message and focus',async({page})=>{
  await openHome(page);
  await page.click('#createTemplateBtn');
  const field=page.locator('#newDocW');
  await field.fill('99');
  await page.click('#confirmNewDoc');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('aria-invalid','true');
  await expect(field).toHaveAccessibleDescription(/100.*5000/);
  await field.fill('320');
  await expect(field).not.toHaveAttribute('aria-invalid','true');
});
