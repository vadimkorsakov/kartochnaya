const { test, expect, openHome, createDocument, createText, addShape }=require('./helpers');
const path=require('node:path');
const colors={light:{surface:'rgb(255, 255, 255)',ink:'rgb(33, 35, 46)',indigo:'rgb(102, 77, 210)',teal:'rgb(0, 109, 101)',rose:'rgb(183, 53, 89)',blue:'rgb(39, 89, 198)'},dark:{surface:'rgb(34, 35, 43)',ink:'rgb(244, 244, 250)',indigo:'rgb(180, 164, 247)',teal:'rgb(126, 181, 177)',rose:'rgb(220, 158, 175)',blue:'rgb(152, 175, 228)'}};
for(const width of [1280,390])test('UI-1-R1 applied surfaces and accents '+width,async({page})=>{
 await page.setViewportSize({width,height:width===1280?720:844});
 await openHome(page);await createDocument(page,'Серия · визуальная проверка',1080,1350);
 if(width===1280){await createText(page,'КАРТОЧНАЯ');await addShape(page);}
 for(const theme of ['light','dark'])for(const accent of ['indigo','teal','rose','blue']){
  await page.locator('#documentTabsHome').click();await page.locator('[data-home-nav="settings"]').click();
  await page.locator('[data-ui-theme="'+theme+'"]').click();await page.locator('[data-ui-accent="'+accent+'"]').click();
  await page.locator('[data-home-nav="workspace"]').click();
  await expect(page.locator('#homeEditorBtn')).toHaveCSS('background-color',colors[theme][accent]);
  await page.locator('#homeEditorBtn').click();
  await expect(page.locator('.stage-toolbar')).toHaveCSS('background-color',colors[theme].surface);
  if(width===1280){
   await expect(page.locator('.left-panel')).toHaveCSS('background-color',colors[theme].surface);
   await expect(page.locator('#rightPanel')).toHaveCSS('background-color',colors[theme].surface);
   await expect(page.locator('#dockSelect')).toHaveCSS('color',colors[theme][accent]);
  }
  await page.screenshot({path:path.join('docs/assets/ui-1-r1',`editor-${width}-${theme}-${accent}.png`)});
 }
});
