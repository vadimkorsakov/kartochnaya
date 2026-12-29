const fs=require('node:fs');
const {test,expect,openHome,importPayload,records,openLibraryDocument,fixturePath,openDesktopExport}=require('./helpers');
const {PNG}=require('pngjs');
function fixture(){const src='data:image/png;base64,'+fs.readFileSync(fixturePath('sample.png')).toString('base64');const base={rotation:0,opacity:100,visible:true,locked:false,fillType:'solid',fill:'#7457ed',stroke:'#000000',strokeWidth:0};return {format:'kartochnaya-project-v1',project:{id:'ui21',name:'UI-2.1 · синтетический контроль',resources:[],resourceFolders:[]},documents:[{id:'ui21doc',projectId:'ui21',title:'UI-2.1 · инспектор',type:'template',width:600,height:600,background:'#100e20',createdAt:1,updatedAt:1,groups:[{id:'g',name:'Событие',visible:true,locked:false}],elements:[{...base,id:'shape',name:'Круг',type:'circle',x:180,y:170,w:260,h:260,fillType:'gradient',fill:'#ceff56',fill2:'#7457ed',gradientMode:'radial',gradientStart:{x:.5,y:.5},gradientEnd:{x:1,y:.5},gradientStops:[{id:'s1',pos:0,color:'#ceff56',alpha:100},{id:'s2',pos:100,color:'#7457ed',alpha:100}]},{...base,id:'text',name:'ОРБИТА',type:'text',text:'ОРБИТА',textColor:'#ffffff',fill:'#ffffff',fontFamily:'Arial',fontSize:70,fontWeight:'700',fontStyle:'normal',lineHeight:1.15,textAlign:'left',verticalAlign:'top',x:40,y:30,w:510,h:105},{...base,id:'photo',name:'Фотография',type:'image',fillType:'image',imageSrc:src,imageFit:'fill',cropZoom:1,cropX:0,cropY:0,cropRotation:0,x:35,y:455,w:130,h:90},{...base,id:'raster',name:'Растровый слой',type:'raster',fillType:'none',rasterSrc:src,x:180,y:470,w:65,h:65},{...base,id:'path',name:'Векторный контур',type:'path',x:470,y:180,w:70,h:130,pathClosed:true,pathNodes:[{x:0,y:0},{x:1,y:.5},{x:0,y:1}]},{...base,id:'child1',name:'24.08 / 20:00',type:'rect',x:300,y:490,w:80,h:20,groupId:'g'},{...base,id:'child2',name:'Сцена «Волна»',type:'rect',x:400,y:490,w:130,h:20,groupId:'g'},{...base,id:'locked',name:'Заблокированный слой с длинным русским названием',type:'rect',x:40,y:380,w:90,h:25,locked:true}]}],fonts:[]}}
async function open(page,payload=fixture()){await openHome(page);await importPayload(page,payload);await expect(page.locator('#toast')).toContainText('Импортировано проектов');await openLibraryDocument(page,(await records(page,'docs')).find(d=>d.title==='UI-2.1 · инспектор').id);await expect(page.locator('#toast')).not.toHaveClass(/show/)}
async function choose(page,state){if(state==='canvas'){await page.locator('#canvas').focus();await page.keyboard.press('Escape');return}if(state==='group'){await page.locator('#layers .layer-sort[data-group-id=g]>.layer-name').click();return}await page.locator(`#layers [data-layer="${state==='multiple'?'shape':state}"]>.layer-name`).click();if(state==='multiple')await page.locator('#layers [data-layer=text]>.layer-name').click({modifiers:['Control']})}
async function measure(page){return page.locator('#inspector').evaluate(root=>{const box=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}};const fields=[...root.querySelectorAll('.ins-geometry-grid>.compact-field')].map(box),buttons=[...root.querySelectorAll('[data-align-scope=all] button')].map(b=>{const r=b.getBoundingClientRect(),icon=b.querySelector('.ds-symbol'),g=icon.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(icon);const ink=range.getBoundingClientRect();return {action:b.dataset.align,box:box(b),icon:box(icon),glyphRange:box({getBoundingClientRect:()=>ink}),dx:(g.left+g.width/2)-(r.left+r.width/2),dy:(g.top+g.height/2)-(r.top+r.height/2)}});const panel=root.getBoundingClientRect();const overflow=[...root.querySelectorAll('.compact-field,.ins-object-title,.ins-transform-row,.action-row')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>({class:e.className,extra:e.scrollWidth-e.clientWidth}));return {fields,buttons,panelWidth:panel.width,overflow}})}
for(const [width,height]of [[1920,1080],[1280,720],[1024,768]])test(`UI-2.1 rendered theme/accent/state matrix ${width}`,async({page},info)=>{
 test.setTimeout(180000);await page.setViewportSize({width,height});await open(page);const result=[];
 for(const theme of ['light','dark','system'])for(const accent of ['indigo','teal','rose','blue']){
  await page.locator('#documentTabsHome').click();await page.locator('[data-home-nav=settings]').click();await page.locator(`[data-ui-theme=${theme}]`).click();await page.locator(`[data-ui-accent=${accent}]`).click();await page.locator('#homeEditorBtn').click();
  for(const state of ['canvas','shape','text','photo','group','multiple','locked']){
   await choose(page,state);await page.locator('#inspector').evaluate(el=>el.scrollTop=0);const metrics=await measure(page);expect(metrics.overflow,`${theme}/${accent}/${state}`).toEqual([]);for(const f of metrics.fields)expect(f.h).toBe(32);for(const b of metrics.buttons){expect(Math.abs(b.dx)).toBeLessThan(.6);expect(Math.abs(b.dy)).toBeLessThan(.6)}
   result.push({width,height,theme,accent,state,...metrics});
   if(accent==='indigo'&&((width===1280&&theme==='light'&&['canvas','text','multiple'].includes(state))||(width===1920&&theme==='system'&&state==='group')))await page.screenshot({path:info.outputPath(`after-${width}-${theme}-${state}.png`)});
  }
 }
 // Verify actual glyph ink, not only the containing button.
 await choose(page,'shape');await page.mouse.move(2,2);const ink=[];
 for(const icon of await page.locator('#inspector [data-align-scope=all] .ds-symbol').all()){
  const png=PNG.sync.read(await icon.screenshot()),bg=[...png.data.subarray(0,3)];let minX=png.width,minY=png.height,maxX=-1,maxY=-1;
  for(let y=0;y<png.height;y++)for(let x=0;x<png.width;x++){const i=(y*png.width+x)*4;if(Math.max(...bg.map((c,k)=>Math.abs(png.data[i+k]-c)))>50){minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y)}}
  const dx=(minX+maxX+1)/2-png.width/2,dy=(minY+maxY+1)/2-png.height/2;ink.push({glyph:await icon.textContent(),minX,minY,maxX,maxY,dx,dy});expect(Math.abs(dx)).toBeLessThanOrEqual(2);expect(Math.abs(dy)).toBeLessThanOrEqual(2);
 }
 await page.emulateMedia({colorScheme:'dark'});await expect(page.locator('#rightPanel')).toHaveCSS('background-color','rgb(34, 35, 43)');
 fs.writeFileSync(info.outputPath(`measurements-${width}.json`),JSON.stringify({viewport:{width,height},states:result.length,matrix:result.map(({theme,accent,state,overflow})=>({theme,accent,state,overflow})),geometry:result.filter(r=>r.theme==='light'&&r.accent==='indigo'),ink},null,2));await info.attach('UI-2.1 measurements',{body:JSON.stringify({states:result.length,ink}),contentType:'application/json'});
});
test('UI-2.1 raster, vector and mask controls remain real; long names and hover are stable',async({page},info)=>{
 await page.setViewportSize({width:1024,height:768});await open(page);
 await choose(page,'raster');await expect(page.locator('#rasterFillAction')).toBeVisible();await choose(page,'path');await expect(page.locator('[data-action=editPath]')).toBeVisible();
 await choose(page,'shape');await page.locator('[data-ins-command=actions]').click();await page.locator('#contextMenu [data-menu=createMask]').click();await expect(page.locator('[data-mask-exit]')).toBeVisible();await page.locator('[data-mask-exit]').click();await page.locator('[data-ins-command=mask]').click();await expect(page.locator('[data-mask-exit]')).toBeVisible();await page.locator('[data-mask-exit]').click();
 const name=page.getByRole('textbox',{name:'Имя слоя',exact:true});const text='Длинное русское название фигуры, которое должно помещаться целиком';await name.fill(text);await name.press('Tab');await expect(name).toHaveValue(text);
 expect(await name.evaluate(e=>e.offsetHeight)).toBeLessThanOrEqual(52);
 await name.focus();await name.press('Control+End');
 expect(await name.evaluate(e=>e.selectionEnd)).toBe(text.length);
 await name.press('Tab');
 const button=page.locator('#inspector [data-align=left]').first(),before=await button.boundingBox();await button.hover();expect(await button.boundingBox()).toEqual(before);await button.focus();await expect(button).toBeFocused();await page.screenshot({path:info.outputPath('after-1024-mask.png')});
});

async function measureTypography(page) {
 return page.locator('.desktop-type-actions').evaluate(root => {
  const box = element => element.getBoundingClientRect();
  const frame = box(root);
  return [...root.querySelectorAll('.action-row button,.alignbar button,.paragraph-list-controls button')].map(control => {
   const rect = box(control);
   const inner = control.querySelector('svg,u,s,span');
   const icon = inner && box(inner);
   const row = box(control.parentElement);
   const next = control.nextElementSibling;
   const sibling = next?.matches('button,.text-auto-font') && box(next);
   return {
    name: control.title || control.getAttribute('aria-label'),
    width: rect.width, height: rect.height,
    fits: rect.left >= frame.left - .1 && rect.right <= frame.right + .1 &&
      control.scrollWidth <= control.clientWidth + 1,
    gap: sibling && Math.abs(sibling.top - rect.top) < .1 ? sibling.left - rect.right : null,
    dx: icon ? (icon.left + icon.right - rect.left - rect.right) / 2 : 0,
    dy: icon ? (icon.top + icon.bottom - rect.top - rect.bottom) / 2 : 0,
    rowWidth: row.width,
   };
  });
 });
}

for (const [width, height] of [[1920,1080],[1280,720],[1024,768]]) {
 test(`UI-2.1-R1 typography and export at ${width}`, async ({page},info) => {
  test.setTimeout(120000);
  await page.setViewportSize({width,height});
  await open(page);
  const measurements=[];
  for(const theme of ['light','dark'])for(const accent of ['indigo','teal','rose','blue']){
   await page.locator('#documentTabsHome').click();
   await page.locator('[data-home-nav=settings]').click();
   await page.locator(`[data-ui-theme=${theme}]`).click();
   await page.locator(`[data-ui-accent=${accent}]`).click();
   await page.locator('#homeEditorBtn').click();
   await choose(page,'text');
   const details=page.locator('#desktopPropertySurface');
   const summary=page.locator('[data-ins-command=typography]');
   await expect(details).toBeHidden();
   await expect(summary).toHaveAttribute('aria-expanded','false');
   await summary.press('Enter');
   await expect(summary).toHaveAttribute('aria-expanded','true');
   await details.locator('.desktop-type-actions').scrollIntoViewIfNeeded();
   const metrics=await measureTypography(page);
   for(const control of metrics){
    expect(control.fits,control.name).toBe(true);
    expect(control.height,control.name).toBe(32);
    if(control.gap!==null)expect(control.gap,control.name).toBeCloseTo(4);
    expect(Math.abs(control.dx),control.name).toBeLessThanOrEqual(1);
    expect(Math.abs(control.dy),control.name).toBeLessThanOrEqual(1);
   }
   const auto=details.getByRole('checkbox',{name:'Автоподбор размера текста под рамку'});
   const original=await auto.locator('..').boundingBox();
   const fit=await details.locator('[data-property-fit]').boundingBox();
   expect(original.width).toBeCloseTo(fit.width);
   expect(original.y).toBeCloseTo(fit.y);
   expect(original.height).toBeCloseTo(fit.height);
   expect(original.x+original.width).toBeLessThan(fit.x);
   for(const action of await details.locator('.property-frame-actions > *').all()){
    expect(await action.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
   }
   await auto.hover();
   await auto.focus();
   await expect(auto).toBeFocused();
   expect(await auto.locator('..').boundingBox()).toEqual(original);
   if(width===1280&&theme==='light'&&accent==='indigo')
    await page.screenshot({path:info.outputPath('after-1280-expanded.png')});
   if(width===1024&&theme==='dark'&&accent==='teal')
    await page.screenshot({path:info.outputPath('after-1024-dark-teal-expanded.png')});
   await details.locator('[data-property-back]').press('Space');
   await expect(summary).toBeFocused();
   await expect(auto).toBeHidden();

   await openDesktopExport(page);
   const menu=page.getByRole('dialog',{name:'Экспорт',exact:true});
   const menuBox=await menu.boundingBox(),triggerBox=await page.locator('#desktopExportTrigger').boundingBox();
   expect(menuBox.y).toBeCloseTo(triggerBox.y+triggerBox.height+8);
   expect(menuBox.x+menuBox.width).toBeCloseTo(triggerBox.x+triggerBox.width);
   expect(menuBox.y+menuBox.height).toBeLessThan(height);
   await expect(menu.locator('.export-label')).toHaveText(['PNG','.kartofx','JSON','ZIP']);
   await expect(menu.getByRole('button',{name:'Скачать .kartodoc'})).toBeVisible();
   if(width===1024&&theme==='dark'&&accent==='teal')
    await page.screenshot({path:info.outputPath('after-1024-dark-teal-export.png')});
   await page.keyboard.press('Escape');
   await expect(menu).toBeHidden();
   measurements.push({width,height,theme,accent,metrics,menuBox});
  }
  fs.writeFileSync(info.outputPath(`typography-export-${width}.json`),JSON.stringify(measurements,null,2));
 });
}

test('UI-2A visual review of basic metrics and both property placements', async ({page},info) => {
 const appearance=async theme=>{
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=settings]').click();
  await page.locator(`[data-ui-theme=${theme}]`).click();
  await page.locator('#homeEditorBtn').click();
  await choose(page,'text');
 };
 const shot=async name=>{
  await page.mouse.move(2,2);
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:info.outputPath(name+'.png')});
 };
 await page.setViewportSize({width:1280,height:720});
 const payload=fixture();
 payload.documents[0].elements.find(el=>el.id==='text').textRuns=[{start:1,end:3,style:{letterSpacing:-2.5,lineHeight:{unit:'percent',value:125}}}];
 await open(page,payload);
 await appearance('light');
 const headers=await page.locator('#inspector [data-ins-section]').evaluateAll(nodes=>
  nodes.filter(el=>['Заливка','Обводка','Эффекты'].includes(el.dataset.insSection))
   .map(el=>[el.dataset.insSection,el.getBoundingClientRect().bottom]));
 expect(headers.map(([name])=>name)).toEqual(['Заливка','Обводка','Эффекты']);
 for(const [name,bottom] of headers)expect(bottom,name).toBeLessThanOrEqual(720);
 const metrics=await page.locator('.desktop-metric').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
 expect(metrics).toHaveLength(3);
 await expect(page.locator('.desktop-metric [data-key=lineHeight]')).toHaveAttribute('placeholder','Разные');
 await expect(page.locator('.desktop-metric [data-key=letterSpacing]')).toHaveAttribute('placeholder','Разные');
 for(const box of metrics){expect(box.height).toBe(32);expect(box.top).toBe(metrics[0].top);}
 await shot('1280-light-inspector');
 await page.locator('[data-ins-command=typography]').click();
 await shot('1280-light-float');
 await page.locator('[data-property-mode]').click();
 await shot('1280-light-panel');
 await page.locator('[data-property-back]').click();
 await page.setViewportSize({width:1920,height:1080});
 await page.locator('[data-ins-command=typography]').click();
 await shot('1920-light-float');
 await page.locator('[data-property-back]').click();

 await page.setViewportSize({width:1920,height:1080});
 await appearance('dark');
 const root=page.locator('#desktopPropertySurface');
 await page.locator('[data-ins-command=typography]').click();
 await expect(root).toHaveAttribute('data-mode','float');
 const width=(await page.locator('#rightPanel').boundingBox()).width;
 await shot('1920-dark-float');
 await root.locator('[data-property-mode]').click();
 await expect(root).toHaveAttribute('data-mode','panel');
 expect((await page.locator('#rightPanel').boundingBox()).width).toBe(width);
 await shot('1920-dark-panel');
 await page.setViewportSize({width:1280,height:720});
 await shot('1280-dark-panel');
 await root.locator('[data-property-mode]').click();
 await shot('1280-dark-float');
 await root.locator('[data-property-mode]').click();

 await page.setViewportSize({width:1024,height:768});
 await root.locator('[data-property-mode]').click();
 await shot('1024-dark-float');
 await root.locator('[data-property-back]').click();
 const name=page.getByRole('textbox',{name:'Имя слоя',exact:true});
 await name.fill('ОРБИТА · текстовый слой с длинным русским названием');
 await name.press('Tab');
 await page.locator('[data-ins-command=typography]').click();
 await root.locator('[data-list-kind=bullet]').click();
 await expect(root.getByRole('button',{name:'Назад к типографике'})).toBeVisible();
 await shot('1024-dark-list-settings');
 await page.keyboard.press('Escape');
 await expect(root.locator('[data-list-kind=bullet]')).toBeFocused();
 await page.keyboard.press('Escape');
 await expect(page.locator('[data-ins-command=typography]')).toBeFocused();
});
