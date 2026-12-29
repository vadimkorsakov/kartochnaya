const fs = require('node:fs');
const {join} = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');
const {importPayload, records, openLibraryDocument} = require('../../../../tests/helpers');
const project = require('../../../../tests/fixtures/canvas-graph.json');

function payload() {
  const img = join(__dirname, '../art.jpg');
  const imageSrc = 'data:image/jpeg;base64,' + fs.readFileSync(img).toString('base64');
  const [template, card] = project.documents;
  project.project.name = 'События';
  const base = {visible:true, locked:false, rotation:0, opacity:100, fillOpacity:100, strokeWidth:0};
  const text = {...base, type:'text', textMode:'horizontal', fillType:'solid', fill:'#ffffff',
    textColor:'#ffffff', fontWeight:'700', fontFamily:'Arial', autoFontSize:false, lineHeight:1};
  const content = {
    width:2000, height:2000, background:'#100e20', groups:[],
    elements:[
      {...base, id:'image', type:'image', name:'Фото', imageSrc, imageFit:'fill', fillType:'image',
        x:0, y:0, w:2000, h:2000, effects:[{id:'soft', type:'gaussianBlur', radius:4, enabled:false}]},
      {...text, id:'name', name:'Заголовок', text:'ОРБИТА', x:90, y:130, w:1820, h:370, fontSize:380, letterSpacing:-22},
      {...text, id:'date', name:'Дата', text:'24.08   /   20:00', x:90, y:1710, w:1000, h:170, fontSize:115, letterSpacing:-4},
      {...text, id:'venue', name:'Сцена', text:'Сцена «Волна»', x:1050, y:1730, w:850, h:130, fontSize:90, fontWeight:'500', letterSpacing:-2, textAlign:'right'},
      {...text, id:'tag', name:'Жанр', text:'ЭЛЕКТРОННАЯ МУЗЫКА', x:96, y:70, w:1300, h:65, fontSize:46, letterSpacing:6},
      {...text, id:'live', name:'Номер', text:'LIVE    /    01', x:1380, y:70, w:510, h:65, fontSize:46, letterSpacing:6, textAlign:'right'},
      {...text, id:'season', name:'Серия', text:'ЛЕТНЯЯ СЕРИЯ    /    2027', x:220, y:1887, w:1600, h:70, fontSize:45, letterSpacing:5},
      {...base, type:'rect', fillType:'solid', fill:'#ffffff', id:'rule',name:'Линия', x:96,y:1680,w:1808,h:5},
      {...base, type:'rect', fillType:'solid', fill:'#ceff56', corner:15, id:'marker',name:'Маркер', x:94,y:1900,w:86,h:26},
    ],
  };
  Object.assign(template, content, {title:'Афиша'});
  Object.assign(card, content, {title:'Орбита', hasCustomName:true, activeSlideIndex:0});
  const rect = {...base, type:'rect', fillType:'solid', fill:'#e6fa6c', x:90,y:1520,w:460,h:100};
  card.slides = [
    {id:'poster', ...content},
    {id:'variant', ...content, elements:[...content.elements.filter(e=>e.id!=='date'),
      content.elements.find(e=>e.id==='date'), {...rect,id:'bar',name:'Акцент'}]},
  ];
  return project;
}

async function capture(browser) {
  const p = await browser.newPage({viewport:{width:390,height:844}, hasTouch:true,
    isMobile:true, locale:'ru-RU', reducedMotion:'reduce'});
  await p.route(/^https?:/, r => r.abort());
  await require('../../../../tests/helpers').emulateAndroidBrowserBrand(p,'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36');
  p.setDefaultTimeout(5000);
  const errors = [];
  p.on('pageerror', error => errors.push(error.message));
  const tap = selector => p.locator(selector).tap();
  const tool = key => tap('#mobileToolbars [data-mobile='+key+']:visible');
  const metrics = {browser:browser.version(), states:{}};
  const snap = async name => {
    await p.waitForTimeout(280);
    metrics.states[name] = await p.evaluate(() => {
      const shown = selector => [...document.querySelectorAll(selector)].find(e => e.getClientRects().length);
      const box = selector => {
        const r = shown(selector)?.getBoundingClientRect();
        return r && [r.x,r.y,r.width,r.height].map(Math.round);
      };
      const rich = shown('#mobileRichText');
      const tools = rich ? '#mobileRichText #tools' : '#mobilePrimary,#mobileContext';
      const row = shown(tools);
      return {stage:box(rich ? '#mobileRichText #source' : '#stageScroller'),
        paper:box(rich ? '#mobileRichText #card' : '#canvas'),
        confirm:box(rich ? '#mobileRichText #done' : '#mobileConfirm'), bubble:box('#quickBubble'),
        row:box(tools), contentWidth:row?.scrollWidth,
        tools:row && [...row.querySelectorAll('[data-mobile],[data-rich-tool]')].filter(e => e.getClientRects().length)
          .map(e => e.dataset.mobile || e.dataset.richTool).join(' '),
        sheet:box('.mp-sheet,.mp-pill')};
    });
    await p.screenshot({path:join(__dirname, name+'.jpg'), quality:86, animations:'disabled'});
    console.log(name);
  };
  const layer = async name => {
    await tool('layers');
    await p.locator('#mobileLayerList .layer-name').getByText(name,{exact:true}).tap();
    await tap('#mobileLayersClose');
  };
  await p.goto(pathToFileURL(join(__dirname,'../../../../dist/kartochnaya.html')).href);
  await p.waitForSelector('#createTemplateBtn');
  await importPayload(p,payload());
  await p.getByText('Импортировано проектов',{exact:false}).first().waitFor();
  const d = (await records(p,'docs')).find(x=>x.title==='Орбита');
  await tap('[data-filter=card]');
  await openLibraryDocument(p,d.id);
  await p.waitForTimeout(2400);
  await snap('empty');
  await layer('Заголовок');
  await snap('text');
  await tool('edit');
  await p.locator('#mobileRichText #source').waitFor();
  await snap('edit');
  await p.locator('#mobileRichText #source').evaluate(host=>{
    const node = document.createTreeWalker(host,NodeFilter.SHOW_TEXT).nextNode();
    getSelection().setBaseAndExtent(node,0,node,3);
  });
  await tap('#mobileRichText [data-rich-tool=format]');
  await snap('range');
  await tap('#mobileRichText #done');
  await tool('font');
  await snap('fonts');
  await tap('#mobilePropertyUI [data-mp-action=expand]');
  await snap('families');
  await tool('size');
  await snap('size');
  await tool('color');
  await snap('palette');
  await tap('#mobilePropertyUI [data-mp-action=expand]');
  await snap('color');
  await tap('#mobilePropertyUI [data-mp-action=colorEdit]');
  await snap('picker');
  await tap('#mobileConfirm');
  await tool('format');
  await snap('format');
  await tap('#mobilePropertyUI [data-mp-format=typography]');
  await snap('rules');
  await tap('#mobileConfirm');
  await tap('#mobilePropertyUI [data-mp-format=bullet]');
  await tap('#mobilePropertyUI [data-mp-format=listSettings]');
  await snap('lists');
  await tap('#mobileConfirm');
  await tap('#mobilePropertyUI [data-mp-format=bullet]');
  await tool('spacing');
  await snap('spacing');
  await tool('paint');
  await snap('paint');
  await tool('position');
  await snap('position');
  await tool('more');
  await snap('more');
  await tool('layers');
  await snap('layers');
  await tap('#mobileLayerList [data-mobile-layer-menu="l:name"]');
  await snap('layer-menu');
  await tap('#mobileLayerList [data-mobile-layer-menu="l:name"]');
  await tap('#mobileLayersClose');
  await layer('Фото');
  await snap('photo');
  await tool('effects');
  await snap('effects');
  await tool('opacity');
  await snap('opacity');
  await tool('crop');
  await snap('fit');
  await tap('[data-mp-image-mode=crop]');
  await snap('crop');
  await tap('#cropCancelBtn');
  await tap('#mobileSeriesToggle');
  await snap('series');
  await tap('#mobileSeriesList [data-side-slide="1"]');
  if (await p.isVisible('#mobileSeriesClose')) await tap('#mobileSeriesClose');
  await layer('Акцент');
  await snap('shape');
  await tool('stroke');
  await snap('stroke');
  await tap('#mobileConfirm');
  await tool('layers');
  await tap('#mobileLayersSelect');
  for (const name of ['Акцент','Дата']) {
    await p.locator('#mobileLayerList .layer-name').getByText(name,{exact:true}).tap();
  }
  await snap('multiple');
  await tap('[data-multi-action=group]');
  await p.locator('#mobileLayerList .group-row').scrollIntoViewIfNeeded();
  await p.waitForTimeout(3400);
  await snap('group-layers');
  await tap('#mobileLayersClose');
  await snap('group');
  await tap('#historyToggle');
  await snap('history');
  await tap('#historyToggle');
  await tap('#documentTabsMenuToggle');
  await snap('documents');
  await tap('#documentTabsMenuExport');
  await snap('export');
  await tap('#closePanelBtn');
  await tap('#documentTabsHome');
  await tap('[data-home-nav=export]');
  await snap('import');
  await tap('[data-home-nav=data]');
  await snap('backup');
  if (errors.length) throw Error(errors.join('\n'));
  fs.writeFileSync(join(__dirname, 'geometry.json'),JSON.stringify(metrics,null,2)+'\n');
}
(async()=>{
  const browser = await chromium.launch();
  try {
    if(process.argv.includes('--desktop')){
      const p=await browser.newPage({viewport:{width:1440,height:900},offline:true})
      await p.goto(pathToFileURL(join(__dirname,'../../../../dist/kartochnaya.html')).href)
      await p.waitForSelector('#createTemplateBtn')
      await importPayload(p,payload())
      await p.getByText('Импортировано проектов',{exact:false}).first().waitFor()
      const doc=(await records(p,'docs')).find(x=>x.title==='Орбита')
      await p.locator('[data-filter=card]').click()
      await openLibraryDocument(p,doc.id)
      await p.waitForTimeout(3000)
      const box=await p.locator('#canvas').boundingBox()
      await p.mouse.click(box.x+box.width*.3,box.y+box.height*.15)
      await p.waitForTimeout(400)
      await p.screenshot({path:join(__dirname,'desktop.jpg'),quality:88})
    }else await capture(browser)
  } finally {await browser.close()}
})();
