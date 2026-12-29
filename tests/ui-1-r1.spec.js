const { test, expect, openHome, createDocument, createText, addShape, openAdvancedTypography }=require('./helpers');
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
  if(width===1280){
   await expect(page.locator('#desktopExportTrigger')).toBeHidden();
   await expect(page.locator('#desktopHistorySlot')).toBeHidden();
   await expect(page.locator('#desktopSaveSlot')).toBeHidden();
  }
  await page.locator('#homeEditorBtn').click();
  await expect(page.locator('.stage-toolbar')).toHaveCSS('background-color',colors[theme].surface);
  if(width===1280){
   await expect(page.locator('#desktopExportTrigger')).toBeVisible();
   await expect(page.locator('.left-panel')).toHaveCSS('background-color',colors[theme].surface);
   await expect(page.locator('#rightPanel')).toHaveCSS('background-color',colors[theme].surface);
   await expect(page.locator('#dockSelect')).toHaveCSS('color',colors[theme][accent]);
   const plus=await page.locator('#documentTabsPlus').boundingBox();
   const tab=await page.locator('.document-tab.active').boundingBox();
   expect(plus.x-tab.x-tab.width).toBeLessThan(24);
  }
  await page.screenshot({path:path.join('docs/assets/ui-1-r1',`editor-${width}-${theme}-${accent}.png`)});
 }
});

test('UI-1-R1 extended desktop matrix: home, typography contrast, compact layers, series grid and viewports',async({page})=>{
 await page.setViewportSize({width:1280,height:720});
 await openHome(page);
 await createDocument(page,'Типографика и серия',1080,1350);
 await createText(page,'КАРТОЧНАЯ');
 await page.locator('#seriesSidebarAdd').click();
 await page.locator('#seriesCreateBlank').click();
 await page.locator('#seriesSidebarAdd').click();
 await page.locator('#seriesCreateBlank').click();
 await page.locator('#seriesSidebarList [data-side-slide="0"]').click();
 await page.locator('#layers [data-layer] .layer-name').first().click();

 await openAdvancedTypography(page);
 const underline=page.locator('#inspector [data-text-decoration="underline"]');
 await expect(underline).toBeVisible();
 await underline.click();
 await expect(underline).toHaveAttribute('aria-pressed','true');

 for(const theme of ['light','dark']){
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav="settings"]').click();
  await page.locator('[data-ui-theme="'+theme+'"]').click();
  await page.locator('[data-ui-accent="indigo"]').click();
  await page.locator('[data-home-nav="workspace"]').click();
  await expect(page.locator('#desktopExportTrigger')).toBeHidden();
  await page.screenshot({path:path.join('docs/assets/ui-1-r1',`home-1280-${theme}.png`)});

  await page.locator('#homeEditorBtn').click();
  await openAdvancedTypography(page);
  const style=await underline.evaluate(el=>{const s=getComputedStyle(el);return {color:s.color,bg:s.backgroundColor}});
  expect(style.color,'active typography button icon must contrast with accent background').not.toBe(style.bg);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:path.join('docs/assets/ui-1-r1',`editor-text-1280-${theme}.png`)});

  await page.locator('#layerDensityToggle').click();
  await expect(page.locator('#layerDensityToggle')).toHaveAttribute('aria-pressed','true');
  await page.screenshot({path:path.join('docs/assets/ui-1-r1',`editor-compact-1280-${theme}.png`)});
  await page.locator('#layerDensityToggle').click();

  for(const [w,h] of [[1024,768],[1920,1080]]){
   await page.setViewportSize({width:w,height:h});
   await expect(page.locator('#desktopToolRail')).toBeVisible();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
   await page.screenshot({path:path.join('docs/assets/ui-1-r1',`editor-${w}-${theme}.png`)});
  }
  await page.setViewportSize({width:1280,height:720});
 }
});
