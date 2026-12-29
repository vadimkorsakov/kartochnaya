const {test,expect,openHome,createDocument,addShape,exportedDocument}=require('./helpers');
for(const mode of ['panel','float'])test('UI-1-R1 shared fill '+mode+' keeps target, history and focus',async({page})=>{
 await openHome(page);await createDocument(page,'Заливка '+mode,1080,1350);await addShape(page);
 const before=await exportedDocument(page);
 await page.locator('#documentTabsHome').click();await page.locator('[data-home-nav=settings]').click();await page.locator('[data-ui-fill-mode='+mode+']').click();await page.locator('#homeEditorBtn').click();
 const inspector=await page.locator('#rightPanel').boundingBox();await page.locator('#inspector [data-fill-open=fill]').click();
 const picker=page.locator('#fillPopover');await expect(picker).toBeVisible();const box=await picker.boundingBox();
 expect((await page.locator('#rightPanel').boundingBox()).width).toBe(inspector.width);
 if(mode==='panel'){expect(box.x).toBe(inspector.x+1);expect(box.width).toBe(inspector.width-1)}
 else{expect(box.x+box.width).toBeLessThanOrEqual(inspector.x);const header=await picker.locator('.popover-head').boundingBox();await page.mouse.move(header.x+60,header.y+20);await page.mouse.down();await page.mouse.move(header.x-100,header.y+80,{steps:5});await page.mouse.up();expect((await picker.boundingBox()).x).toBeLessThan(box.x-50)}
 const hex=picker.locator('[data-cp-part="0"]');await hex.fill('#126655');await hex.press('Tab');
 await page.screenshot({path:'docs/assets/ui-1-r1/fill-'+mode+'.png'});
 await picker.locator('[data-fill-close]').click();await expect(picker).toBeHidden();
 await expect(page.locator('#inspector [data-fill-open=fill]')).toBeFocused();
 expect((await exportedDocument(page)).elements[0].fill.toLowerCase()).toBe('#126655');
 await page.locator('#undoBtn').click();expect((await exportedDocument(page)).elements[0].fill).toBe(before.elements[0].fill);
 await page.locator('#inspector [data-fill-open=fill]').click();await page.locator('#dockShapes').click();await expect(picker).toBeHidden();
 await page.locator('[data-tray-shape=basic0]').click();await expect(page.locator('#layers .layer-sort')).toHaveCount(2);
 await page.locator('#inspector [data-fill-open=fill]').click();await page.locator('#layers .layer-name').last().click();await expect(picker).toBeHidden();
});
