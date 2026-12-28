// Fresh storage and identical samples for each group of browser captures.
// Recreate work/original.html from c9e0a02 before running the comparisons.
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require(path.resolve(process.argv[2] || '../../..','node_modules/playwright'));
const versions = {main:'work/stock-main.html',d4m:'work/original.html',r1:'mobile.html'};
const android = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';
async function capture(browser,name,scenario) {
  const ctx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,offline:true,colorScheme:'dark',userAgent:android});
  const page=await ctx.newPage();
  const cdp=await ctx.newCDPSession(page);
  await cdp.send('Emulation.setUserAgentOverride',{userAgent:android,userAgentMetadata:{brands:[{brand:'Google Chrome',version:'141'}],platform:'Android',platformVersion:'',architecture:'',model:'',mobile:true}});
  page.setDefaultTimeout(4500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const tap=s=>page.locator(s).first().tap();
  const snap=async key=>{
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(300);
    await page.screenshot({path:'shots/'+name+'-'+key+'.jpg',quality:90});
  };
  try {
    await page.goto(pathToFileURL(path.resolve(versions[name])).href);
    await page.waitForTimeout(400);
    await scenario(page,tap,snap,name);
    if(errors.length) throw Error(errors.join('\n'));
  } finally { await ctx.close() }
}
async function editor(page,tap,snap,name) {

  await snap('home');
  await tap('#homeEditorBtn');
  await snap('canvas');
  await tap('#documentTabsMenuToggle');
  await snap('tabs');
  await tap('#documentTabsMenuClose');
  await tap('#mobileSeriesToggle');
  await tap('#mobileSeriesAdd');
  await snap('create');
  await tap('#seriesCreateClose');
  await tap('[data-mobile=shapes]:visible');
  await snap('shapes');
  await tap('#shapeTrayClose');
  await tap('[data-mobile=marquee]:visible');
  await snap('selection');
  await tap('#selectKindBtn');
  await snap('modes');

}
async function properties(page,tap,snap,name) {

  await tap('#homeEditorBtn');
  await tap('[data-mobile=layers]:visible');
  await snap('layers');
  if(name==='r1') {
    await tap('#r1-expand');
    await snap('expanded');
    await tap('#r1-expand');
  }
  await tap('#mobileLayersClose');
  await tap('[data-mobile=assets]:visible');
  await snap('assets');
  await tap('#assetsPopoverClose');
  await tap('[data-mobile=settings]:visible');
  await snap('export');
  await page.evaluate(()=>document.querySelector('[data-action=makeCard]').scrollIntoView({block:'end'}));
  await snap('release');
  await tap('#closePanelBtn');
  await tap('[data-mobile=layers]:visible');
  await tap('#mobileLayerList .layer-name:has-text("Скульптура")');
  await tap('#mobileLayersClose');
  await tap('#mobileContext [data-mobile=more]');
  await snap('more');
  await page.evaluate(()=>document.querySelector('#mobilePropertyUI .mp-body').scrollTop=9999);
  await snap('more-end');

}
async function text(page,tap,snap,name) {

  await tap('#homeEditorBtn');
  await tap('#historyToggle');
  await snap('history');
  await tap('#historyToggle');
  await tap('[data-mobile=layers]:visible');
  await tap('#mobileLayerList .layer-name:has-text("Заголовок")');
  await tap('#mobileLayersClose');
  await snap('text');
  for(const tool of ['format','color','spacing','position','effects','more']) {
    await tap('#mobileContext [data-mobile='+tool+']');
    await snap(tool==='more'?'more-text':tool);
    if(tool==='position'){
     await tap('#mobilePropertyUI .mp-tabs button:has-text("Геометрия")');
     await snap('geometry');
    }
  }
  await tap('#mobileContext [data-mobile=edit]');
  await page.waitForTimeout(500);
  await snap('rich');

  if(!await page.locator('#mobileRichText #more-button').count())throw new Error('Rich text unavailable');
  await tap('#mobileRichText #more-button');
  await snap('rich-menu');
  await tap('#mobileRichText #more-button');
  await page.setViewportSize({width:390,height:490});
  await snap('keyboard');

}
async function home(page,tap,snap,name) {

  await snap('home');
  if(name==='r1') {
    await tap('.d4m-all-projects-btn');
    await snap('projects');
    await tap('.project-choice');
    await tap('[data-library-view=list]');
    await snap('list');
    await tap('[data-filter=card]');
    await snap('cards');
  }
  for (const [section,key] of Object.entries({fonts:'fonts',export:'transfer',data:'backups',settings:'settings'})) {
    await tap('[data-home-nav='+section+']');
    await snap(key);
    if(section==='export'){
     await page.locator('#homeExportDocument').selectOption({index:1});
     await snap('transfer-doc');
    }
    if(section==='data'){
     await tap('#homeDataPane .home-pane-heading button');
     await snap('backup-preflight');
     await page.keyboard.press('Escape');
     await tap('#zipStorage');
     await snap('backup-create');
     await tap('#zipRestore');
     await snap('backup-restore');
     await tap('#zipCancel');
    }
    if(section==='fonts'){
     await page.locator('#fontCatalogSearch').fill('нет результатов');
     await snap('fonts-empty');
    }
    if(section==='settings'){
     await page.evaluate(()=>document.querySelector('#homeMain').scrollTop=9999);
     await snap('settings-end');
    }
  }

}
async function resources(page,tap,snap,name) {

  const src=require('node:fs').readFileSync('work/sample-poster.txt','utf8');
  const photos=await page.evaluate(async src=>{
    const image=new Image();image.src=src;await image.decode();
    return [0,1,2,3].map(i=>{
     const canvas=document.createElement('canvas');canvas.width=canvas.height=360;
     const ctx=canvas.getContext('2d');ctx.drawImage(image,100*i,100*i,540,540,0,0,360,360);
     return canvas.toDataURL('image/jpeg');
    });
  },src);
  const folders=[{id:'a',name:'Фотографии'},{id:'b',name:'Обложки'},{id:'c',name:'Вложенная папка',parentId:'a'}];
  const project={id:'demo',name:'Фестиваль',resourceFolders:folders,resources:['Открытие фестиваля — план на вечер','Постер','Обложка','Фото'].map((name,i)=>({id:'asset'+i,name,src:photos[i],folderId:i===3?'a':null}))};
  const documents=[{id:'doc',type:'template',title:'Программа',width:1080,height:1350,background:'#fafafa',groups:[],elements:[],rulers:[],updatedAt:Date.now(),createdAt:Date.now()}];
  await page.locator('#jsonInput').setInputFiles({name:'demo.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'kartochnaya-project-v1',project,documents}))});
  await page.waitForTimeout(3600);
  if(await page.locator('.project-choice:has-text("Фестиваль"):visible').count())await tap('.project-choice:has-text("Фестиваль")');
  await tap('[data-filter=resource]');
  await snap('resources');
  await tap('[data-filter=template]');
  await tap('#projectGrid [data-projectact=open]');
  await tap('[data-mobile=assets]:visible');
  await snap('filled');
  await tap('#assetsPopoverGrid [data-folder-open]');
  await snap('folder');

}
async function tools(page,tap,snap,name) {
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
  if(name==="r1" && !elements.every(e=>e[1]<=390)) throw new Error("Magic controls overflow");
  await tap('[data-mobile=marquee]:visible');
  return {crop:true,selection:true};
}
async function richTools(page,tap,snap,name) {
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
async function classic(page,tap,snap,name) {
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
(async()=>{
  const browser=await chromium.launch();
  try {
    for(const name of process.argv.slice(3).length ? process.argv.slice(3) : Object.keys(versions)){
      for(const scenario of process.env.R1_EXTRA ? [tools,richTools,classic] : [editor,properties,text,home,resources,tools,richTools,classic]){
        console.log(name,scenario.name);
        await capture(browser,name,scenario);
      }
    }
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1;});
