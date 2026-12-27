const { readFile } = require('node:fs/promises');
const { test, expect, fixturePath, openHome, importPayload, records, openLibraryDocument, canvasPoint, exportedDocument } = require('./helpers');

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

async function openCropScene(page) {
  const src = 'data:image/png;base64,' + (await readFile(fixturePath('sample.png'))).toString('base64');
  const group = (id, parentId = null) => ({ id, name: id, parentId, visible: true, collapsed: false, locked: false });
  await openHome(page);
  await importPayload(page, {
    format: 'kartochnaya-project-v1',
    project: { id: 'p-crop-lock', name: 'CropLock', resources: [], resourceFolders: [] },
    documents: [{
      id: 'd-crop-lock', projectId: 'p-crop-lock', title: 'CropLock', type: 'template',
      width: 400, height: 300, background: '#ffffff', backgroundAlpha: 100, createdAt: 1, updatedAt: 1,
      groups: [group('outer'), group('inner', 'outer')],
      elements: [
        {
          id: 'A', name: 'A', type: 'rect', groupId: 'inner', x: 60, y: 50, w: 180, h: 140,
          rotation: 0, visible: true, locked: false, opacity: 100, fill: '#779922', fillType: 'image',
          fillOpacity: 100, stroke: '#000000', strokeWidth: 0, corner: 0,
          imageSrc: src, imageFit: 'fill', cropX: 0, cropY: 0, cropZoom: 1, cropRotation: 0,
        },
        {
          id: 'B', name: 'B', type: 'rect', x: 270, y: 50, w: 80, h: 80,
          rotation: 0, visible: true, locked: false, opacity: 100, fill: '#336699', fillType: 'solid',
        },
      ],
    }],
    fonts: [],
  });
  await expect(page.locator('#toast')).toContainText('Импортировано проектов');
  await openLibraryDocument(page, (await records(page, 'docs')).find(d => d.title === 'CropLock').id);
}

async function savedCropDoc(page) {
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  return (await records(page, 'docs')).find(d => d.title === 'CropLock');
}

async function enterAndDragCrop(page, dx = 44, dy = 24, release = true) {
  await row(page, 'A').locator('.layer-name').click();
  await page.locator('#inspector [data-action="toggleCrop"]').click();
  const preview = page.locator('#cropPreview');
  await expect(page.locator('#cropActions')).toBeVisible();
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate(el => el.width > 80 && el.height > 80)).toBe(true);
  const box = await preview.boundingBox();
  const sx = box.x + box.width / 2, sy = box.y + box.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + dx, sy + dy, { steps: 6 });
  if (release) await page.mouse.up();
  await expect.poll(async () => {
    const a = (await exportedDocument(page)).elements.find(e => e.id === 'A');
    return Math.abs(a.cropX) > 1 && Math.abs(a.cropY) > 1;
  }).toBe(true);
  return { box, sx, sy };
}

test('FIX-UX-1-R3 P2: locking layer cancels open crop, preserves lock and unrelated changes, supports Undo/Redo and recrop', async ({ page }) => {
  await openCropScene(page);

  // Unrelated change on sibling B must be preserved when crop on A is canceled by lock.
  await page.locator('#layers [data-layeract="visibility"][data-kind="layer"][data-id="B"]').click();
  expect((await savedCropDoc(page)).elements.find(e => e.id === 'B').visible).toBe(false);

  const { sx, sy } = await enterAndDragCrop(page, 46, 26);
  // Draft must not be persisted before confirmation.
  const midDoc = (await records(page, 'docs')).find(d => d.title === 'CropLock');
  expect(midDoc.elements.find(e => e.id === 'A').cropX).toBe(0);
  expect(midDoc.elements.find(e => e.id === 'A').cropY).toBe(0);

  // Lock A via layers panel while crop is open.
  await page.locator('#layers [data-layeract="lock"][data-kind="layer"][data-id="A"]').click();
  await expect(page.locator('#cropActions')).toBeHidden();
  await expect(page.locator('#cropPreview')).toBeHidden();

  const lockedDoc = await savedCropDoc(page);
  const aLocked = lockedDoc.elements.find(e => e.id === 'A');
  expect(aLocked.locked).toBe(true);
  expect(aLocked.cropX).toBe(0);
  expect(aLocked.cropY).toBe(0);
  expect(aLocked.cropZoom).toBe(1);
  expect(aLocked.cropRotation).toBe(0);
  expect(aLocked.imageFit).toBe('fill');
  expect(lockedDoc.elements.find(e => e.id === 'B').visible).toBe(false);

  // Further drag, wheel, Enter must not modify locked A.
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 50, sy + 30, { steps: 4 });
  await page.mouse.up();
  await page.mouse.wheel(0, -120);
  await page.keyboard.press('Enter');
  const afterAttempt = (await savedCropDoc(page)).elements.find(e => e.id === 'A');
  expect(afterAttempt.locked).toBe(true);
  expect(afterAttempt.cropX).toBe(0);
  expect(afterAttempt.cropY).toBe(0);
  expect(afterAttempt.cropZoom).toBe(1);

  // Undo unlocks A without resurrecting the canceled crop; Redo re-locks A cleanly.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await exportedDocument(page)).elements.find(e => e.id === 'A').locked).toBe(false);
  const afterUndo = await savedCropDoc(page);
  expect(afterUndo.elements.find(e => e.id === 'A').cropX).toBe(0);
  expect(afterUndo.elements.find(e => e.id === 'A').cropY).toBe(0);

  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => (await exportedDocument(page)).elements.find(e => e.id === 'A').locked).toBe(true);
  const afterRedo = await savedCropDoc(page);
  expect(afterRedo.elements.find(e => e.id === 'A').cropX).toBe(0);
  expect(afterRedo.elements.find(e => e.id === 'A').cropY).toBe(0);

  // Unlock A and verify normal crop & confirm works.
  await page.locator('#layers [data-layeract="lock"][data-kind="layer"][data-id="A"]').click();
  await savedCropDoc(page);
  await enterAndDragCrop(page, 40, 22);
  await page.locator('#cropDoneBtn').click();
  await expect(page.locator('#cropActions')).toBeHidden();
  const confirmed = (await savedCropDoc(page)).elements.find(e => e.id === 'A');
  expect(confirmed.locked).toBe(false);
  expect(confirmed.imageFit).toBe('crop');
  expect(Math.abs(confirmed.cropX)).toBeGreaterThan(1);
  expect(Math.abs(confirmed.cropY)).toBeGreaterThan(1);
});

test('FIX-UX-1-R3 P2: locking parent or grandparent group cancels open crop and restores fields', async ({ page }) => {
  await openCropScene(page);

  for (const groupId of ['inner', 'outer']) {
    await enterAndDragCrop(page, 42, 24);
    await page.locator(`#layers [data-layeract="lock"][data-kind="group"][data-id="${groupId}"]`).click();
    await expect(page.locator('#cropActions')).toBeHidden();
    await expect(page.locator('#cropPreview')).toBeHidden();

    const doc = await savedCropDoc(page);
    expect(doc.groups.find(g => g.id === groupId).locked).toBe(true);
    const a = doc.elements.find(e => e.id === 'A');
    expect(a.cropX).toBe(0);
    expect(a.cropY).toBe(0);
    expect(a.imageFit).toBe('fill');

    // Undo / Redo check
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await exportedDocument(page)).groups.find(g => g.id === groupId).locked).toBe(false);
    expect((await exportedDocument(page)).elements.find(e => e.id === 'A').cropX).toBe(0);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(async () => (await exportedDocument(page)).groups.find(g => g.id === groupId).locked).toBe(true);
    expect((await savedCropDoc(page)).elements.find(e => e.id === 'A').cropX).toBe(0);

    // Unlock before next check
    await page.locator(`#layers [data-layeract="lock"][data-kind="group"][data-id="${groupId}"]`).click();
    await savedCropDoc(page);
  }

  // Normal crop still works after unlocking both ancestors.
  await enterAndDragCrop(page, 38, 20);
  await page.locator('#cropDoneBtn').click();
  const confirmed = (await savedCropDoc(page)).elements.find(e => e.id === 'A');
  expect(confirmed.imageFit).toBe('crop');
  expect(Math.abs(confirmed.cropX)).toBeGreaterThan(1);
});

test('FIX-UX-1-R3 P2: locking mid-drag cancels gesture and ignores delayed pointer events', async ({ page }) => {
  await openCropScene(page);
  const { sx, sy } = await enterAndDragCrop(page, 46, 26, false);

  // Trigger lock WITHOUT releasing the active pointer drag.
  await page.locator('#layers [data-layeract="lock"][data-kind="layer"][data-id="A"]').evaluate(el => el.click());
  await expect(page.locator('#cropActions')).toBeHidden();
  await expect(page.locator('#cropPreview')).toBeHidden();

  // Send further mouse move, release, and synthetic delayed pointer events on canvas & cropPreview.
  await page.mouse.move(sx + 90, sy + 60, { steps: 5 });
  await page.mouse.up();
  await page.evaluate(({ x, y }) => {
    for (const id of ['cropPreview', 'canvas']) {
      const target = document.getElementById(id);
      for (const type of ['pointermove', 'pointerup']) {
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: y }));
      }
    }
  }, { x: sx + 120, y: sy + 80 });

  const doc = await savedCropDoc(page);
  const a = doc.elements.find(e => e.id === 'A');
  expect(a.locked).toBe(true);
  expect(a.cropX).toBe(0);
  expect(a.cropY).toBe(0);
  expect(a.cropZoom).toBe(1);
  expect(a.cropRotation).toBe(0);
  expect(a.imageFit).toBe('fill');
});
