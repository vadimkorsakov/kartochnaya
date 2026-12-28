const { readFile } = require('node:fs/promises');
const { test, expect, fixturePath, openHome, importPayload, records, openLibraryDocument, exportedDocument } = require('./helpers');

const row = (page, id) => page.locator(`#layers [data-sort="${id}"]`);
const action = (page, id, name) => page.locator(`#layers [data-layeract="${name}"][data-kind="layer"][data-id="${id}"]`);
const cropFields = e => Object.fromEntries(['imageFit','cropX','cropY','cropZoom','cropRotation','cropFlipX','cropFlipY'].filter(k => Object.hasOwn(e,k)).map(k => [k,e[k]]));
const photo = doc => doc.elements.find(e => e.id === 'A');
const sibling = doc => doc.elements.find(e => e.id === 'B');
async function stored(page) { return (await records(page,'docs')).find(d => d.title === 'Crop transaction'); }
async function working(page) { return exportedDocument(page); }
async function scene(page, vector=false) {
  const imageSrc = 'data:image/png;base64,' + (await readFile(fixturePath('sample.png'))).toString('base64');
  await openHome(page);
  await importPayload(page, {format:'kartochnaya-project-v1',project:{id:'crop-p',name:'Crop transactions',resources:[],resourceFolders:[]},fonts:[],documents:[{
    id:'crop-d',projectId:'crop-p',title:'Crop transaction',type:'template',width:400,height:300,background:'#ffffff',createdAt:1,updatedAt:1,groups:[],elements:[
      {id:'A',name:'A',type:vector?'path':'rect',x:60,y:50,w:180,h:140,rotation:0,visible:true,locked:false,opacity:100,fillType:'image',imageSrc,fillOpacity:100,strokeWidth:0,imageFit:'fill',cropX:0,cropY:0,cropZoom:1,cropRotation:0,
        ...(vector?{pathClosed:true,pathNodes:[{x:0,y:.15},{x:.65,y:0},{x:1,y:.6},{x:.6,y:1},{x:.1,y:.8}]}:{})},
      {id:'B',name:'B',type:'rect',x:270,y:50,w:80,h:80,rotation:0,visible:true,locked:false,opacity:100,fillType:'solid',fill:'#336699'}
    ]}]});
  await expect(page.locator('#toast')).toContainText('Импортировано проектов');
  await openLibraryDocument(page,(await stored(page)).id);
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  return cropFields(photo(await working(page)));
}
async function draft(page) {
  await row(page,'A').locator('.layer-name').click();
  await page.locator('#inspector [data-action="toggleCrop"]').click();
  const preview=page.locator('#cropPreview');
  await expect(preview).toBeVisible();
  const box=await preview.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y); await page.mouse.down();
  await page.mouse.move(x+40,y+22,{steps:6}); await page.mouse.up();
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
  expect(cropFields(photo(await working(page)))).toEqual(before);
  expect(sibling(await working(page)).visible).toBe(false);
  // Observe IDB first: no export, tab switch or forced save may rescue the debounce.
  await expect.poll(async()=>sibling(await stored(page)).visible).toBe(false);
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
