const {browser,page,snap}=require('./audit.cjs')
const {chromium}=require('playwright')
const {writeFileSync}=require('node:fs')
const assert=require('node:assert/strict')
const out=[]
;(async()=>{
 const b=await browser(chromium)
 try{
 for(const touch of [false,true])for(const proto of [false,true]){
 const p=touch?await b.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,locale:'ru-RU'}):await page(b,false,1440,900)
 await p.route(/^https?:/,r=>r.abort())
 const row={touch,proto,paths:{}}
 out.push(row)
 const count=()=>p.locator(proto?'[data-o]':'#layers [data-layer]').count()
 await p.goto('file://'+__dirname+(proto?'/index.html':'/.run/kartochnaya.html'))
 let clicks=[]
 const hit=async s=>{await p.locator(s).first()[touch?'tap':'click']();clicks.push(s)}
 const end=async k=>{
 await p.waitForTimeout(250)
 row.paths[k]={clicks,focus:await p.evaluate(()=>document.activeElement?.id||document.activeElement?.dataset.a||document.activeElement?.tagName),layers:await count()}
 clicks=[]
 writeFileSync(__dirname+'/paired.json',JSON.stringify(out,null,2)+'\n')
 }
 if(proto){await hit('[data-a=home]');clicks=[]}
 await hit(proto?'[data-a=new]':'#createTemplateBtn')
 if(proto)await p.selectOption('#kind','Шаблон')
 for(const [a,b,v] of [['Title','name','Полюс'],['W','w','1080'],['H','h','1350']])await p.fill(proto?'#'+b:'#newDoc'+a,v)
 await hit(proto?'[data-a=create]':'#confirmNewDoc')
 await p.waitForSelector(proto?'#paper':'#canvas')
 await end('create')
 await hit(proto?'[data-a="tool:shape"]':touch?'[data-mobile=shapes]:visible':'#dockShapes')
 await hit(proto?'#paper':'[data-tray-shape=basic0]')
 await end('shape')
 assert.equal(await count(),1)
 if(touch&&!proto){
 await p.waitForTimeout(500)
 await snap(p,'bubble')
 let bubble=p.locator('#quickBubble [data-quick=duplicate]')
 row.geometry=await bubble.boundingBox()
 console.log('Копия',row.geometry)
 if(row.geometry.y<0||row.geometry.y>810||row.geometry.x<0||row.geometry.x>360){
 await hit('[data-mobile=layers]:visible')
 await hit('#mobileLayerList .layer-name')
 await hit('#mobileLayersClose')
 }
 }
 await hit(proto?'[data-a=copy]:visible':touch?'#quickBubble [data-quick=duplicate]':'#inspector [data-action=duplicate]')
 await end('copy')
 assert.equal(await count(),2)
 await hit(proto?'[data-a=undo]:visible':'#undoBtn')
 await end('undo')
 assert.equal(await count(),1)
 await hit(proto?'[data-a=redo]:visible':'#redoBtn')
 await end('redo')
 assert.equal(await count(),2)
 if(touch)await hit(proto?'footer.mini [data-a=layers]':'[data-mobile=layers]:visible')
 const target=proto?'.layer [data-a^="lock:"]':(touch?'#mobileLayerList':'#layers')+' [data-layeract=lock]'
 await hit(target)
 const title=await p.locator(target).first().getAttribute('title')
 assert.match(title,/Разблокировать/)
 await end('lock')
 await hit(proto?'.layer [data-a^="hide:"]':(touch?'#mobileLayerList':'#layers')+' [data-layeract=visibility]')
 await end('hide')
 if(touch)await hit(proto?'#close':'#mobileLayersClose')
 clicks=[]
 if(touch&&!proto){await hit('#documentTabsMenuToggle');await hit('#documentTabsMenuExport')}
 if(proto)await hit('[data-a=export]')
 await p.waitForSelector(proto?'[data-a=simulate]':'#exportBtn')
 await end('reachPng')
 if(!proto){
 const pending=p.waitForEvent('download')
 await hit('#exportBtn')
 row.png=(await pending).suggestedFilename()
 }
 await p.close()
 }
 }finally{await b.close()}
})()
