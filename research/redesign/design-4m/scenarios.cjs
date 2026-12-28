// R1 interaction checks on synthetic projects using the shipping controls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const main = path.resolve(process.argv[2] || '../../..');
const {chromium} = require(path.join(main,'node_modules/playwright'));
const url = pathToFileURL(path.resolve(__dirname,'mobile.html')).href;
const result = process.argv[3] && fs.existsSync('work/scenarios.json') ? JSON.parse(fs.readFileSync('work/scenarios.json')) : {};
const android = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';
function buildStressPayload() {
  const groups = [
    { id: 'g0', name: 'Композиция (уровень 1)', parentId: null, collapsed: false, visible: true, locked: false },
    { id: 'g1', name: 'Заголовочный блок (ур. 2)', parentId: 'g0', collapsed: false, visible: true, locked: false },
    { id: 'g2', name: 'Подпись и бейджи (ур. 3)', parentId: 'g1', collapsed: false, visible: true, locked: false },
    { id: 'g3', name: 'Декор и метки (ур. 4)', parentId: 'g2', collapsed: false, visible: true, locked: false },
  ];
  const elements = [];
  for (let i = 0; i < 105; i++) {
    const gid = i < 4 ? 'g3' : i < 10 ? 'g2' : i < 18 ? 'g1' : i < 26 ? 'g0' : null;
    const isText = i % 3 === 0;
    elements.push({
      id: 's_' + i,
      name: isText ? `Текстовый слой №${i + 1} — длинное название` : `Фигура №${i + 1}`,
      groupId: gid, x: 50, y: 50, w: 200, h: 80, rotation: 0, opacity: 100,
      visible: i !== 2, locked: i === 1, blendMode: 'normal',
      ...(isText
        ? { type: 'text', text: `Слой ${i + 1}`, fontFamily: 'Roboto', fontSize: 32, fontWeight: 700, textColor: '#16181f', textAlign: 'left', verticalAlign: 'top', lineHeight: 1.2 }
        : { type: 'rect', fillType: 'solid', fill: '#5552d6', stroke: '#000000', strokeWidth: 0, corner: 12 }),
    });
  }
  return {
    format: 'kartochnaya-project-v1',
    project: { id: 'm_proj', name: 'Тест 105 слоёв', resources: [] },
    documents: [{ id: 'm_doc', title: 'Стресс-тест 105', type: 'template', width: 1080, height: 1350, background: '#f5f5f5', groups, elements, rulers: [], updatedAt: Date.now(), createdAt: Date.now() }],
  };
}


async function importJson(page, payload, name) {
  await page.locator('#jsonInput').setInputFiles({
    name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)),
  });
  await page.waitForTimeout(3000);
}

async function records(page, store) {
  return page.evaluate(store=>new Promise((resolve,reject)=>{
    const db = indexedDB.open('design4m_lab_v1');
    db.onerror = ()=>reject(db.error);
    db.onsuccess = ()=>{
      const request = db.result.transaction(store).objectStore(store).getAll();
      request.onsuccess = ()=>resolve(request.result);
      request.onerror = ()=>reject(request.error);
      db.result.close();
    };
  }),store);
}

async function run(browser, name, test) {
  const ctx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,offline:true,colorScheme:'dark',userAgent:android});
  const page=await ctx.newPage();
  const cdp=await ctx.newCDPSession(page);
  await cdp.send('Emulation.setUserAgentOverride',{userAgent:android,userAgentMetadata:{brands:[{brand:'Google Chrome',version:'141'}],platform:'Android',platformVersion:'',architecture:'',model:'',mobile:true}});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{ if(/^https?:/.test(req.url())) errors.push('Network request'); });
  const tap=selector=>page.locator(selector).first().tap();
  const snap=async key=>{
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(300);
    await page.screenshot({path:'shots/r1-'+key+'.jpg',quality:90});
  };
  const doc=async()=>{
    const download=page.waitForEvent('download',{timeout:4500});
    await page.locator('#jsonExportBtn').evaluate(btn=>btn.click());
    return JSON.parse(fs.readFileSync(await (await download).path(),'utf8')).document;
  };
  try {
    await page.goto(url);
    await page.locator('#homeEditorBtn').waitFor();
    await page.waitForTimeout(300);
    const facts = await test({page,tap,snap,doc});
    assert.deepEqual(errors,[]);
    result[name]={pass:true,...facts};
  } catch(e) {
    await page.screenshot({path:'work/debug-'+name+'.jpg'});
    result[name]={pass:false,error:e.message.slice(0,320)};
    console.error(name,e.message.slice(0,400),e.stack.split('\n').slice(-3));
  } finally {
    await ctx.close();
    fs.writeFileSync('work/scenarios.json',JSON.stringify(result,null,2));
  }
}
async function layers({page,tap,snap,doc}) {
  await importJson(page,buildStressPayload(),'nested.json');
  await tap('#projectGrid [data-projectact=open]');
  await tap('[data-mobile=layers]:visible');
  const list=page.locator('#mobileLayerList');
  const rows=list.locator('.mobile-layer');
  assert.ok(await rows.count()>=105);
  const before=await doc();
  const first=rows.first();
  const id=await first.getAttribute('data-sort');
  const original=before.elements.find(e=>e.id===id);
  await first.locator('[data-layeract=visibility]').tap();
  const hidden=(await doc()).elements.find(e=>e.id===id);
  assert.notEqual(hidden.visible,original.visible);
  await first.locator('[data-layeract=visibility]').tap();
  await first.locator('[data-layeract=lock]').tap();
  assert.equal((await doc()).elements.find(e=>e.id===id).locked,true);
  await first.locator('[data-layeract=lock]').tap();
  await tap('#r1-expand');
  const a=await first.locator('.mobile-drag-handle').boundingBox();
  const b=await rows.nth(3).boundingBox();
  await page.mouse.move(a.x+a.width/2,a.y+a.height/2);
  await page.mouse.down();
  await page.mouse.move(b.x+44,b.y+30,{steps:10});
  await page.mouse.up();
  const reordered=await doc();
  assert.notDeepEqual(reordered.elements.map(e=>e.id),before.elements.map(e=>e.id));
  await list.evaluate(el=>el.scrollTop=el.scrollHeight);
  await snap('nested');
  const geometry=await list.evaluate(el=>{
    const rects=[...el.querySelectorAll('.layer-actions button')].map(e=>e.getBoundingClientRect());
    let overlaps=0;
    for(const [i,a] of rects.entries()) for(const b of rects.slice(i+1)){
      if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>.5 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>.5) overlaps++;
    }
    return {overlaps,rows:el.querySelectorAll('.mobile-layer').length};
  });
  assert.equal(geometry.overlaps,0);
  await list.evaluate(el=>el.scrollTop=0);
  await tap('#mobileLayersSelect');
  await rows.nth(0).locator('.mobile-layer-check').tap();
  await rows.nth(1).locator('.mobile-layer-check').tap();
  await snap('multi');
  assert.equal(await list.locator('.mobile-layer-check:checked').count(),2);
  return geometry;
}
async function shapes({page,tap,snap,doc}) {
  await tap('#homeEditorBtn');
  const before=await doc();
  await tap('[data-mobile=shapes]:visible');
  const groups=page.locator('#shapeSections .shape-section');
  const count=await groups.count();
  const total=await page.locator('[data-tray-shape]').count();
  assert.equal(total,130);
  for (let i=0;i<count;i++) {
    await groups.nth(i).scrollIntoViewIfNeeded();
    await snap('group-'+i);
  }
  await page.locator('#shapeSearch').fill('нет таких фигур');
  await snap('shapes-empty');
  assert.equal(await page.locator('[data-tray-shape]').count(),0);
  await page.locator('#shapeSearch').fill('');
  await page.locator('#shapeSvgInput').setInputFiles({
    name:'demo.svg',mimeType:'image/svg+xml',
    buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M5 5 L95 5 L50 95 Z"/></svg>')
  });
  await snap('svg-import');
  await tap('#shapeSaveConfirm');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-tray-shape]').count(),131);
  await tap('[data-mobile=shapes]:visible');
  await tap('[data-tray-shape]');
  assert.equal((await doc()).elements.length,before.elements.length+1);
  await tap('#mobileContext [data-mobile=more]');
  await snap('more-shape');
  return {groups:count,total,svgImported:true};
}
async function rich({page,tap,snap,doc}) {
  await tap('#homeEditorBtn');
  const text=async()=> (await doc()).elements.find(e=>e.name==='Заголовок');
  const initial=await text();
  const edit=async()=>{
    await tap('[data-mobile=layers]:visible');
    await tap('#mobileLayerList .layer-name:has-text("Заголовок")');
    await tap('#mobileLayersClose');
    await tap('#mobileContext [data-mobile=edit]');
    await page.locator('#source').waitFor();
  };
  const source=page.locator('#source');
  await edit();
  assert.ok(await source.evaluate(el=>document.activeElement===el));
  await source.evaluate(el=>{
    const node=document.createTreeWalker(el,NodeFilter.SHOW_TEXT).nextNode();
    getSelection().setBaseAndExtent(node,4,node,0);
  });
  await tap('[data-rich-tool=format]');
  await tap('#mobileRichText [data-mp-format=bold]');
  await snap('rich-format');
  await tap('#mobileRichText #done');
  const formatted=await text();
  assert.ok(formatted.textRuns?.length>0);
  assert.equal(formatted.text,initial.text);
  await tap('#undoBtn');
  assert.deepEqual((await text()).textRuns,initial.textRuns);
  await tap('#redoBtn');
  assert.deepEqual((await text()).textRuns,formatted.textRuns);
  await edit();
  await source.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    document.execCommand('selectAll');
    document.execCommand('insertText',false,'Черновик');
    el.dispatchEvent(new CompositionEvent('compositionend',{data:'Черновик',bubbles:true}));
  });
  assert.equal(await source.innerText(),'Черновик');
  await tap('#mobileRichText #more-button');
  await tap('#mobileRichText button:has-text("Отменить правку")');
  const confirm=page.locator('#mobileRichText button:has-text("Отменить правку"):visible');
  if(await confirm.count()) await confirm.first().tap();
  await page.locator('#mobileRichText').waitFor({state:'hidden'});
  assert.equal((await text()).text,initial.text);
  return {textRuns:formatted.textRuns.length,composition:'synthetic'};
}
async function documents({page,tap,snap,doc}) {
  const payload=buildStressPayload();
  const base=payload.documents[0];
  payload.documents=Array.from({length:20},(_,i)=>({...base,id:'doc'+i,title:'Шаблон '+(i+1)+' · Длинное название для проверки прокрутки',groups:[],elements:[]}));
  await importJson(page,payload,'documents.json');
  await snap('templates');
  const stored=(await records(page,'docs')).filter(d=>d.title.startsWith('Шаблон '));
  assert.equal(stored.length,20);
  await tap('#projectGrid [data-projectact=open]');
  await tap('#mobileSeriesToggle');
  await tap('#mobileSeriesAdd');
  await tap('.r1-tabs button:last-child');
  await snap('from-template');
  await tap('#seriesTemplateGrid .series-template-item');
  assert.equal((await doc()).slides.length,2);
  await tap('#mobileSeriesToggle');
  await tap('#mobileSeriesAdd');
  if(await page.locator('#seriesDuplicateActive').isVisible()){
    await tap('#seriesDuplicateActive');
    assert.equal((await doc()).slides.length,3);
  } else await tap('#seriesCreateClose');
  for(let i=1;i<20;i++){
    await tap('#documentTabsMenuToggle');
    if(i===1||i===5) await snap('tabs-'+i);
    await tap('#documentTabsMenuAdd');
    if(i===1) await snap('picker');
    await tap('[data-tab-picker-project]:has-text("Тест 105")');
    const target=stored.find(d=>d.title.startsWith('Шаблон '+(i+1)+' ·'));
    await tap('[data-tab-picker-doc="'+target.id+'"]');
  }
  await tap('#documentTabsMenuToggle');
  const list=page.locator('#documentTabsMenuList');
  assert.equal(await list.locator('[data-mobile-tab-id]').count(),20);
  await list.evaluate(el=>el.scrollTop=el.scrollHeight);
  await snap('tabs-20');
  assert.ok(await list.evaluate(el=>el.scrollTop>0));
  const first=list.locator('[data-mobile-tab-id]').first();
  const id=await first.getAttribute('data-mobile-tab-id');
  await first.locator('[data-mobile-tab-activate]').tap();
  assert.equal((await doc()).id,id);
  await tap('#documentTabsMenuToggle');
  await tap('[data-mobile-tab-close]');
  assert.equal(await list.locator('[data-mobile-tab-id]').count(),19);
  return {opened:20,afterClose:19};
}
async function duplicate({page,tap,snap,doc}) {
  await tap('#homeEditorBtn');
  const before=await doc();
  await tap('#mobileSeriesToggle');
  await tap('#mobileSeriesAdd');
  await tap('#seriesDuplicateActive');
  const after=await doc();
  assert.equal(after.slides.length,2);
  assert.equal(after.slides[1].elements.length,before.elements.length);
  assert.notEqual(after.slides[1].elements[0].id,before.elements[0].id);
  await tap('#mobileSeriesToggle');
  await snap('series');
  return {slides:2};
}
async function tools({page,tap,snap,doc}) {
  await tap('#homeEditorBtn');
  await tap('[data-mobile=layers]:visible');
  await tap('#mobileLayerList .mobile-layer-more');
  await snap('layer-menu');
  await tap('#mobileLayersClose');
  await tap('[data-mobile=layers]:visible');
  await tap('#mobileLayerList .layer-name:has-text("Скульптура")');
  await tap('#mobileLayersClose');
  await tap('#mobileContext [data-mobile=crop]');
  await snap('image-modes');
  await tap('[data-mp-image-mode=crop]');
  await snap('crop');
  await tap('#cropCancelBtn');
  await tap('#mobileConfirm');
  await tap('[data-mobile=marquee]:visible');
  await tap('#selectKindBtn');
  await tap('[data-select-kind=magic]');
  await snap('magic');
  const elements=await page.locator('#selectionToolbar').evaluate(el=>[...el.querySelectorAll('button,input')].filter(e=>e.offsetWidth).map(e=>[e.id,e.getBoundingClientRect().right]));
  assert.ok(elements.every(e=>e[1]<=390));
  await tap('[data-mobile=marquee]:visible');
  return {crop:true,selection:true};
}
async function projectStates({page,tap,snap,doc}) {
  await tap('#projectGrid [data-projectact=card]');
  await page.waitForTimeout(600);
  if(await page.locator('#documentTabsHome').isVisible()) await tap('#documentTabsHome');
  await tap('[data-filter=card]');
  await snap('card-saved');
  assert.ok(await page.locator('#projectGrid [data-docid]').count());
  await tap('[data-filter=template]');
  await tap('.d4m-all-projects-btn');
  await tap('#createProjectBtn');
  await page.waitForTimeout(3000);
  await snap('new-project');
  await tap('[data-filter=card]');
  await snap('empty-project');
  assert.equal(await page.locator('#projectGrid [data-docid]').count(),0);
  return {card:true};
}
async function resources({page,tap,snap,doc}) {
  const src=fs.readFileSync('work/sample-poster.txt','utf8');
  const payload=buildStressPayload();
  payload.documents[0].elements=[];
  payload.documents[0].groups=[];
  payload.project.resources=[{id:'p1',name:'Обложка',src,folderId:null}];
  await importJson(page,payload,'resource.json');
  await tap('#projectGrid [data-projectact=open]');
  await tap('[data-mobile=assets]:visible');
  await tap('#assetsPopoverGrid [data-insert-pop-id]');
  await page.waitForTimeout(500);
  const saved=await doc();
  assert.ok(saved.elements.some(e=>e.imageSrc && e.type==='image'));
  await snap('insert-resource');
  return {insert:true};
}
async function richTools({page,tap,snap}) {
  await tap('#homeEditorBtn');
  await tap('[data-mobile=layers]:visible');
  await tap('#mobileLayerList .layer-name:has-text("Заголовок")');
  await tap('#mobileLayersClose');
  await tap('#mobileContext [data-mobile=edit]');
  await tap('#mobileRichText #layer-button');
  await snap('text-layers');
  await tap('#mobileRichText #layer-button');
  await tap('#mobileRichText #clipboard-button');
  await snap('clipboard');
  await tap('#mobileRichText #clipboard-button');
  for(const name of ['font','size','color','spacing','stroke','opacity','effects']) {
    await tap('#mobileRichText [data-rich-tool='+name+']');
    await snap('rich-'+name);
  }
  return {tools:7};
}
async function classic({page,tap,snap}) {
  await tap('[data-home-nav=settings]');
  await tap('[name=mobile-text-editor][value=classic]');
  await tap('#homeEditorBtn');
  await tap('[data-mobile=layers]:visible');
  await tap('#mobileLayerList .layer-name:has-text("Заголовок")');
  await tap('#mobileLayersClose');
  await tap('#mobileContext [data-mobile=edit]');
  await page.locator('#inlineText').waitFor();
  await snap('classic');
  await page.setViewportSize({width:390,height:490});
  await snap('classic-short');
  return {editor:'classic'};
}
async function more({page,tap,snap,doc}) {
  await tap('#homeEditorBtn');
  const layers=()=>tap('[data-mobile=layers]:visible');
  const close=()=>tap('#mobileLayersClose');
  const menu=()=>tap('#mobileContext [data-mobile=more]');
  await layers();
  await tap('#mobileLayerList .group-row .layer-name');
  await close();
  await menu();
  await snap('more-group');
  await tap('#mobilePropertyUI [data-mp-action=done]');
  await layers();
  await tap('#mobileLayerList .layer-name:has-text("Дата")');
  await close();
  await menu();
  await tap('[data-mp-more=lock]');
  await snap('more-locked');
  assert.ok(await page.locator('[data-mp-more=delete]').isDisabled());
  const saved=await doc();
  assert.ok(saved.elements.find(e=>e.name==='Дата').locked);
  await tap('[data-mp-more=lock]');
  await tap('#mobilePropertyUI [data-mp-action=done]');
  await layers();
  await tap('#mobileLayersSelect');
  await tap('#mobileLayerList .mobile-layer:nth-child(2) input');
  await tap('#mobileLayerList .mobile-layer:nth-child(3) input');
  await close();
  await menu();
  await snap('more-multi');
  return {group:true,locked:true,multi:true};
}
async function projects({page,tap,snap}) {
  const payload=buildStressPayload();
  const base=payload.documents[0];
  const projects=Array.from({length:21},(_,i)=>({
    project:{id:'p'+i,name:'Проект '+(i+1)+' · Архив сезонных мероприятий',resources:[]},
    documents:[{...base,id:'doc'+i,title:'Афиша '+(i+1),groups:[],elements:[],background:i%2?'#005450':'#cfe965'}]
  }));
  await importJson(page,{format:'kartochnaya-workspace-v1',projects},'projects.json');

  await tap('.d4m-all-projects-btn');
  await snap('projects-many');
  const cards=page.locator('#projectChooser .project-choice');
  const stored=await records(page,'docs');
  assert.equal(new Set(stored.map(d=>d.projectId)).size,22);
  assert.ok(await cards.count()>=21);
  await cards.last().tap();
  await snap('project-inside');
  assert.equal(await page.locator('#projectGrid [data-docid]').count(),1);
  const projectId=await cards.last().getAttribute('data-switch-project');
  assert.equal(await page.locator('#projectGrid [data-docid]').getAttribute('data-docid'),stored.find(d=>d.projectId===projectId).id);
  await tap('.d4m-all-projects-btn');
  await cards.nth(1).tap();
  assert.equal(await page.locator('#projectGrid [data-docid]').count(),1);
  return {count:await cards.count(),isolated:true};
}
(async()=>{
  const browser=await chromium.launch();
  try {
    for(const [name,test] of Object.entries({layers,shapes,rich,documents,projects,more,duplicate,tools,projectStates,resources,richTools,classic})){
      if(!process.argv[3] || process.argv[3].split(',').includes(name)) await run(browser,name,test);
    }
  } finally {await browser.close()}
  if(Object.values(result).some(r=>!r.pass)) process.exitCode=1;
})();
