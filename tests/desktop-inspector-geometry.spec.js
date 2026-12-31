const {test,expect,openHome,createDocument,addShape,exportedDocument,importPayload,records,openLibraryDocument,canvasPoint,exportPNG}=require('./helpers');
test.use({viewport:{width:1280,height:720}});
const field=(p,k)=>p.locator(`#inspector [data-ins-geometry][data-key="${k}"]`);
async function scene(page,{group=false,locked=false}={}){
 await openHome(page);await importPayload(page,{format:'kartochnaya-project-v1',project:{id:'geo-p',name:'Geometry',resources:[],resourceFolders:[]},documents:[{id:'geo-d',projectId:'geo-p',title:'Geometry',type:'template',width:600,height:400,background:'#ffffff',createdAt:1,updatedAt:1,groups:group?[{id:'g',name:'Проверяемая группа',visible:true,locked:false}]:[],elements:[{id:'A',name:'Первый',type:'rect',x:60,y:70,w:80,h:60,rotation:0,opacity:100,fill:'#8563e8',fillType:'solid',visible:true,groupId:group?'g':undefined},{id:'B',name:'Второй',type:'rect',x:220,y:170,w:100,h:90,rotation:0,opacity:40,fill:'#238279',fillType:'solid',visible:true,locked,groupId:group?'g':undefined}]}],fonts:[]});
 await expect(page.locator('#toast')).toContainText('Импортировано проектов');await openLibraryDocument(page,(await records(page,'docs')).find(d=>d.title==='Geometry').id);
 if(group)await page.locator('#layers [data-group-id=g] .layer-name').first().click();else{await page.locator('#layers [data-layer=A] .layer-name').click();await page.locator('#layers [data-layer=B] .layer-name').click({modifiers:['Control']})}
}
async function scrub(page,input,delta,cancel=false){const box=await input.boundingBox();await page.keyboard.down('Alt');await page.mouse.move(box.x+22,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+22+delta,box.y+box.height/2,{steps:6});if(cancel)await page.keyboard.press('Escape');await page.mouse.up();await page.keyboard.up('Alt')}
test('UI-2.1 paired fields keep numeric editing, steppers, transforms, history, save/reopen and PNG',async({page})=>{
 await openHome(page);await createDocument(page,'Geometry single',600,400);await addShape(page);const before=(await exportedDocument(page)).elements;
 expect(await page.locator('#inspector .ins-geometry-grid [data-ins-geometry]').evaluateAll(nodes=>nodes.map(n=>n.dataset.key))).toEqual(['x','y','w','h','rotation','opacity','corner']);
 await expect(page.locator('[data-ins-section="Фигура"]')).toHaveCount(0);
 const radius=field(page,'corner'),rotation=await field(page,'rotation').boundingBox();
 const box=await radius.boundingBox();
 expect(box.x).toBeCloseTo(rotation.x);
 expect(box.y).toBeGreaterThan(rotation.y);
 await radius.fill('12');await radius.press('Enter');
 expect((await exportedDocument(page)).elements[0].corner).toBe(12);
 await page.locator('#undoBtn').click();
 await field(page,'x').fill('87.5');await field(page,'x').press('Enter');expect((await exportedDocument(page)).elements[0].x).toBe(87.5);
 await page.locator('#undoBtn').click();expect((await exportedDocument(page)).elements).toEqual(before);await page.locator('#redoBtn').click();
 await scrub(page,field(page,'y'),40);const scrubbed=(await exportedDocument(page)).elements[0];await page.locator('#undoBtn').click();expect((await exportedDocument(page)).elements[0].y).toBe(before[0].y);await page.locator('#redoBtn').click();
 await scrub(page,field(page,'w'),32,true);expect((await exportedDocument(page)).elements[0].w).toBe(scrubbed.w);
 await field(page,'opacity').fill('37');await field(page,'opacity').press('Enter');expect((await exportedDocument(page)).elements[0].opacity).toBe(37);
 await page.locator('[data-ins-command=actions]').click();await page.locator('#contextMenu [data-menu=flipV]').click();expect((await exportedDocument(page)).elements[0].flipY).toBe(true);
 const x=(await exportedDocument(page)).elements[0].x;await page.locator('[data-ins-command=geometry]').click();await page.locator('[data-ins-command=nudge-right]').click({modifiers:['Shift']});expect((await exportedDocument(page)).elements[0].x).toBe(x+10);await page.keyboard.press('Escape');
 await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');const saved=(await records(page,'docs')).find(d=>d.title==='Geometry single');await page.reload();await openLibraryDocument(page,saved.id);await page.locator('#layers [data-layer] .layer-name').first().click();expect((await exportedDocument(page)).elements).toEqual(saved.elements);await exportPNG(page,600,400);
});
test('UI-2.1 mixed selection preview cancels without a write, commits one history step and syncs during drag',async({page})=>{
 await scene(page);await expect(field(page,'opacity')).toHaveValue('');await expect(field(page,'opacity')).toHaveAttribute('placeholder','Разные');const before=(await exportedDocument(page)).elements;
 await field(page,'opacity').focus();await field(page,'opacity').press('Tab');expect((await exportedDocument(page)).elements).toEqual(before);
 await field(page,'opacity').fill('64');expect((await exportedDocument(page)).elements).toEqual(before);await field(page,'opacity').press('Escape');expect((await exportedDocument(page)).elements).toEqual(before);await expect(field(page,'opacity')).toHaveValue('');
 await field(page,'x').fill('95');await field(page,'x').press('Enter');const after=(await exportedDocument(page)).elements;expect(after[0].x-before[0].x).toBe(35);expect(after[1].x-before[1].x).toBe(35);await page.locator('#undoBtn').click();expect((await exportedDocument(page)).elements).toEqual(before);await page.locator('#redoBtn').click();
 await scrub(page,field(page,'y'),40,true);expect((await exportedDocument(page)).elements).toEqual(after);
 await scrub(page,field(page,'y'),40);const moved=(await exportedDocument(page)).elements;expect(moved[0].y-after[0].y).toBe(10);expect(moved[1].y-after[1].y).toBe(10);await page.locator('#undoBtn').click();expect((await exportedDocument(page)).elements).toEqual(after);
 const from=await canvasPoint(page,after[0].x+40,after[0].y+30,600,400);await page.mouse.move(from.x,from.y);await page.mouse.down();await page.mouse.move(from.x+35,from.y+20,{steps:6});expect(Number(await field(page,'x').inputValue())).toBeGreaterThan(95);await page.keyboard.press('Escape');await page.mouse.up();expect((await exportedDocument(page)).elements).toEqual(after);
});
test('UI-2.1 group proportional sizing preserves ratios and name; inherited locks prevent edits',async({page})=>{
 await scene(page,{group:true});await expect(page.locator('#inspectorContent')).toHaveAttribute('data-inspector-kind','group');const before=(await exportedDocument(page)).elements;const width=Number(await field(page,'w').inputValue());await field(page,'w').fill(String(width*2));await field(page,'w').press('Enter');const after=(await exportedDocument(page)).elements;for(let i=0;i<2;i++){expect(after[i].w).toBe(before[i].w*2);expect(after[i].h).toBe(before[i].h*2)}expect(after[1].x-after[0].x).toBe((before[1].x-before[0].x)*2);await page.locator('#undoBtn').click();expect((await exportedDocument(page)).elements).toEqual(before);
 await page.locator('#layers [data-group-id=g] .layer-name').first().click();await page.getByRole('textbox',{name:'Имя группы',exact:true}).fill('Имя группы сохранено');await page.getByRole('textbox',{name:'Имя группы',exact:true}).press('Tab');expect((await exportedDocument(page)).groups[0].name).toBe('Имя группы сохранено');
 await page.locator('#layers [data-group-id=g] [data-layeract=lock]').first().click();await expect(field(page,'x')).toBeDisabled();await expect(field(page,'opacity')).toBeDisabled();
});
test('UI-2.1 selection containing a locked member disables geometry without changing alignment scope',async({page})=>{
 await scene(page,{locked:true});await expect(field(page,'w')).toBeDisabled();await expect(page.locator('#inspector [data-align-scope=all] button')).toHaveCount(6);for(const b of await page.locator('#inspector [data-align-scope=all] button').all())await expect(b).toBeDisabled();
});
test('UI-2.1 minimum group size keeps each frame valid and reports the applied bound',async({page})=>{
 await scene(page,{group:true});await field(page,'w').fill('1');await field(page,'w').press('Enter');const es=(await exportedDocument(page)).elements;for(const e of es){expect(e.w).toBeGreaterThanOrEqual(1);expect(e.h).toBeGreaterThanOrEqual(1)}const actual=Math.max(...es.map(e=>e.x+e.w))-Math.min(...es.map(e=>e.x));expect(Number(await field(page,'w').inputValue())).toBeCloseTo(actual,2);
});
test('UI-3 extended geometry supports float and panel modes, flip, nudge, and preserves zoom/scroll',async({page})=>{
 await scene(page);
 const trigger=page.locator('[data-ins-command=geometry]'),surface=page.locator('#desktopPropertySurface');
 const zoomBefore=await page.locator('#zoomLabel').textContent();
 const scrollBefore=await page.locator('#stageScroller').evaluate(el=>({l:el.scrollLeft,t:el.scrollTop}));
 await trigger.click();
 await expect(surface).toBeVisible();
 await expect(surface).toHaveAttribute('data-kind','geometry');
 await expect(surface).toHaveAttribute('data-mode','float');
 await expect(surface.getByText('Размеры выделения связаны.')).toBeVisible();
 await expect(trigger).toHaveAttribute('aria-expanded','true');
 expect(await page.locator('#zoomLabel').textContent()).toBe(zoomBefore);
 expect(await page.locator('#stageScroller').evaluate(el=>({l:el.scrollLeft,t:el.scrollTop}))).toEqual(scrollBefore);
 await surface.locator('[data-property-mode]').click();
 await expect(surface).toHaveAttribute('data-mode','panel');
 await expect(page.locator('[data-ins-geometry]')).toHaveCount(6);
 await expect(surface.locator('[data-ins-geometry]')).toHaveCount(6);
 const before=(await exportedDocument(page)).elements;
 await surface.locator('[data-ins-command=nudge-right]').click();
 expect((await exportedDocument(page)).elements[0].x).toBe(before[0].x+1);
 await surface.locator('[data-ins-command=flipH]').click();
 const flipped=(await exportedDocument(page)).elements;
 expect(flipped.map(e=>e.flipX)).toEqual([true,true]);
 await page.keyboard.press('Escape');
 await expect(surface).toBeHidden();
 await expect(trigger).toBeFocused();
 await expect(page.locator('#inspector [data-ins-geometry]')).toHaveCount(6);
 await page.keyboard.press('Control+z');
 expect((await exportedDocument(page)).elements.map(e=>!!e.flipX)).toEqual([false,false]);
 expect((await exportedDocument(page)).elements[0].x).toBe(before[0].x+1);
 await page.keyboard.press('Control+z');
 expect((await exportedDocument(page)).elements).toEqual(before);
});
