const { test, expect, openHome, createDocument, exportedDocument, importPayload, records, openLibraryDocument } = require('./helpers');
const fixture = require('./fixtures/canvas-graph.json');

const touch = { viewport: { width: 390, height: 844 }, hasTouch: true };
const tool = (page, name) => page.locator(`#mobileToolbars [data-mobile="${name}"]:visible`);
async function blank(page) {
  await openHome(page);
  await createDocument(page, 'Mobile safety', 1080, 1350);
}
async function square(page) {
  await blank(page);
  await tool(page, 'shapes').tap();
  await page.locator('[data-tray-shape=basic0]').tap();
}
async function reachable(locator) {
  await expect.poll(() => locator.evaluate(node => {
    const r = node.getBoundingClientRect();
    return r.width > 0 && node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
}

test.describe('mobile safety', () => {
  test.use(touch);
  for (const width of [320, 360, 375, 390, 412, 430]) test(`quick duplicate after insertion at ${width}`, async ({page}) => {
    await page.setViewportSize({width, height: width === 320 ? 640 : 844});
    await square(page);
    const duplicate = page.locator('#quickBubble [data-quick=duplicate]');
    await reachable(duplicate);
    await duplicate.tap();
    expect((await exportedDocument(page)).elements).toHaveLength(2);
    await page.setViewportSize({width:844, height:390});
    await reachable(duplicate);
  });

  test('mask removal preserves shape, undo restores exact mask', async ({page}) => {
    await square(page);
    await tool(page,'layers').tap();
    const menu = page.locator('#mobileLayerList [data-mobile-layer-menu]');
    await menu.tap();
    await page.locator('[data-mobile-layer-action=mask]').tap();
    const before = (await exportedDocument(page)).elements[0];
    const {layerMaskSrc, ...unmasked} = before;
    expect(layerMaskSrc).toContain('data:image/png');
    await menu.tap();
    const remove = page.locator('[data-mobile-layer-action=removeMask]');
    await expect(remove).toBeVisible();
    await remove.tap();
    expect((await exportedDocument(page)).elements[0]).toEqual(unmasked);
    await page.locator('#mobileLayersClose').tap();
    await page.locator('#undoBtn').tap();
    expect((await exportedDocument(page)).elements[0]).toEqual(before);
  });

  for (const name of ['brush', 'pen']) test(`${name} supports touch and undo`, async ({page}) => {
    await blank(page);
    await expect(tool(page,name)).toBeVisible();
    await tool(page,name).tap();
    await page.touchscreen.tap(130,320);
    if (name === 'pen') await page.touchscreen.tap(230,420);
    await tool(page,'finishDrawing').tap();
    const {elements} = await exportedDocument(page);
    expect(elements).toHaveLength(1);
    expect(elements[0].type).toBe(name === 'pen' ? 'path' : 'raster');
    await page.locator('#undoBtn').tap();
    expect((await exportedDocument(page)).elements).toEqual([]);
  });

  test('resize preserves auto fit across breakpoints and leaves manual zoom alone', async ({page}) => {
    test.setTimeout(90_000);
    await page.setViewportSize({width:2560,height:1440});
    await blank(page);
    const canvas = page.locator('#canvas');
    for (const [width,height] of [[360,800], ...[759,760,761,767,768,769,820,899,900,901].map(w=>[w,1024]),
      [844,390],[900,459],[900,460],[900,461],[1024,768],[1280,720],[1366,768],[1440,900],[1920,1080]]) {
      await page.setViewportSize({width,height});
      await expect.poll(async()=> (await canvas.boundingBox()).width, {message:`fit ${width}×${height}`})
        .toBeLessThanOrEqual(width);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      const before = await canvas.boundingBox();
      if(width>=759 && width<=901 && height>=1024) expect(before.width).toBeGreaterThanOrEqual(500);
      await page.locator('#fitBtn').click();
      const after = await canvas.boundingBox();
      expect(Math.abs(after.width-before.width), `fit ${width}×${height}`).toBeLessThan(1);
      expect(Math.abs(after.y-before.y)).toBeLessThan(2);
    }
    await page.locator('#zoomInBtn').click();
    const manual = (await canvas.boundingBox()).width;
    await page.setViewportSize({width:1280,height:720});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    expect((await canvas.boundingBox()).width).toBe(manual);
  });
});

for (const mobile of [false,true]) test.describe(mobile?'touch tree':'mouse tree', () => {
  test.use(mobile ? touch : {viewport:{width:1440,height:900}});
  test('canvas selection reveals active layer among 120 rows', async ({page}) => {
    await openHome(page);
    const payload = structuredClone(fixture), doc = payload.documents[0];
    payload.documents = [doc]; doc.groups = [];
    doc.elements = Array.from({length:120},(_,i)=>({...doc.elements[3],id:'rect'+i,name:'Sector '+i,
      x:6+i%12*26,y:4+Math.floor(i/12)*23,w:20,h:20}));
    await importPayload(page,payload);
    await expect(page.locator('#toast')).toContainText('Импортировано проектов');
    await openLibraryDocument(page,(await records(page,'docs')).find(x=>x.title===doc.title).id);
    await page.locator('#fitBtn').click();
    const r = await page.locator('#canvas').boundingBox();
    const point = [r.x+16*r.width/320,r.y+14*r.height/240];
    if(mobile) {
      await page.touchscreen.tap(...point);
      await tool(page,'layers').tap();
    } else await page.mouse.click(...point);
    await reachable(page.locator((mobile?'#mobileLayerList':'#layers')+' [data-layer=rect0].selected'));
  });
});

test('cancelling the first brush stroke does not create an empty layer',async({page})=>{
  await blank(page);
  await page.locator('#dockBrush').click();
  const canvas = page.locator('#canvas'), r = await canvas.boundingBox();
  await page.mouse.move(r.x+r.width/2,r.y+80);
  await page.mouse.down();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect((await exportedDocument(page)).elements).toEqual([]);
});

test.describe('mobile overlays', () => {
  test.use(touch);
  for(const panel of ['layers','color'])test('Fit follows tablet resize under '+panel, async ({page})=>{
    await square(page);
    await tool(page,panel).tap();
    if(panel==='color')await page.locator('[data-mp-action=colorEdit]').tap();
    await page.setViewportSize({width:768,height:1024});
    const canvas=page.locator('#canvas');
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await page.locator(panel==='layers'?'#mobileLayersClose':'[data-mp-action=done]').tap();
    await expect.poll(async()=> (await canvas.boundingBox()).width).toBeGreaterThan(500);
    const before=await canvas.boundingBox();
    await page.locator('#fitBtn').click();
    const after=await canvas.boundingBox();
    expect(Math.abs(after.width-before.width)).toBeLessThan(1);
    expect(Math.abs(after.y-before.y)).toBeLessThan(2);
  });
  test('Layers reveals the current shape temporarily and restores the camera', async ({page}) => {
    await square(page);
    const canvas = page.locator('#canvas');
    const before = await canvas.boundingBox();
    await tool(page,'layers').tap();
    const sheet = await page.locator('#mobileLayersSheet').boundingBox();
    await expect.poll(async () => {
      const current = await canvas.boundingBox();
      return current.y + current.height / 2;
    }).toBeLessThan(sheet.y);
    await page.locator('#mobileLayersClose').tap();
    await expect.poll(async () => Math.abs((await canvas.boundingBox()).y - before.y)).toBeLessThan(2);
    await page.locator('#mobileContext').evaluate(n=>n.scrollLeft=n.scrollWidth);
    await reachable(page.locator('#mobileContext button').last());
    await reachable(page.locator('#mobileConfirm'));
  });
});

test.describe('mobile drawing and toolbar', () => {
  test.use(touch);
  test('cancel an open pen path, then use brush settings in the same row', async ({page}) => {
    await blank(page);
    await tool(page,'pen').tap();
    await page.touchscreen.tap(130,320);
    await page.touchscreen.tap(230,420);
    await tool(page,'cancelDrawing').tap();
    expect((await exportedDocument(page)).elements).toEqual([]);
    await tool(page,'brush').tap();
    await expect(page.locator('#inkPopover')).toBeHidden();
    await tool(page,'brushSettings').tap();
    await reachable(page.locator('#inkClose'));
    await page.locator('#inkClose').tap();
    await tool(page,'brushSettings').tap();
    await page.evaluate(()=>history.back());
    await expect(page.locator('#inkPopover')).toBeHidden();
    await expect(tool(page,'finishDrawing')).toBeVisible();
    await tool(page,'finishDrawing').tap();
    await expect(tool(page,'text')).toBeVisible();
  });
  test('text ribbon can scroll to the end without covering confirmation',async({page})=>{
    await blank(page);
    await tool(page,'text').tap();
    const context=page.locator('#mobileContext'),done=page.locator('#mobileConfirm');
    for(const width of [320,360,390,412,430]){
      await page.setViewportSize({width,height:800});
      await context.evaluate(n=>n.scrollLeft=n.scrollWidth);
      const last=context.locator('button').last();
      await reachable(last);
      await reachable(done);
      const r=await last.boundingBox(),b=await done.boundingBox();
      expect(r.x+r.width).toBeLessThanOrEqual(b.x);
    }
  });
});
