const {browser,page,snap}=require('./audit.cjs')
const {chromium}=require('playwright')
const {readFileSync,writeFileSync}=require('node:fs')
const {records,addShape,createDocument}=require('../../../tests/helpers')
const {build}=require('esbuild')
const base='file://'+__dirname+'/.run/kartochnaya.html'
const out={}
const save=()=>writeFileSync(__dirname+'/probes.json',JSON.stringify(out,null,2)+'\n')
;(async()=>{
 const b=await browser(chromium)
 try{
 const p=await page(b)
 await p.addInitScript(()=>{
 const original=IDBObjectStore.prototype.put
 IDBObjectStore.prototype.put=function(...args){
 const req=original.apply(this,args)
 if(this.name==='docs'&&window.fail)req.addEventListener('success',()=>this.transaction.abort())
 return req
 }
 })
 await p.goto(base)
 await p.waitForSelector('#createTemplateBtn')
 await p.click('#createTemplateBtn')
 out.dialog=await p.evaluate(()=>{let dlg=document.querySelector('#sizeDialog');return {name:dlg.ariaLabel,title:dlg.querySelector('h2').textContent,focus:document.activeElement.id}})
 await p.keyboard.press('Shift+Tab')
 out.shiftTab=await p.evaluate(()=>({id:document.activeElement.id,inside:!!document.activeElement.closest('#sizeDialog')}))
 await p.keyboard.press('Escape')
 await createDocument(p,'Проверка',320,240)
 await p.waitForTimeout(1400)
 out.contrast=await p.evaluate(()=>['#saveStatus','#sizeLabel','#zoomLabel','#documentTabsHome','#exportBtn','#fitBtn','#newPaintLayerBtn'].map(s=>{
 const n=document.querySelector(s),cs=getComputedStyle(n),b=n.getBoundingClientRect()
 const layers=[]
 for(let a=n;a;a=a.parentElement){let c=getComputedStyle(a);layers.push(c.backgroundColor);if(c.backgroundColor.startsWith('rgb('))break}
 return {s,color:cs.color,backgrounds:layers,size:cs.fontSize,box:[b.width,b.height]}
 }))
 await p.evaluate(()=>window.fail=true)
 await addShape(p)
 await p.waitForSelector('#emergencyExportBtn')
 await snap(p,'save-error')
 out.failure=await p.innerText('#saveStatus')
 out.guard=await p.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))
 await p.waitForTimeout(400)
 out.visible=await p.locator('#layers [data-layer]').count()
 await p.reload()
 await p.waitForSelector('#homeScreen')
 out.persisted=(await records(p,'docs')).find(x=>x.title==='Проверка')?.elements.length
 save()
 for(const s of ['data','settings','fonts']){
 await p.click('[data-home-nav='+s+']')
 await snap(p,'home-'+s)
 if(s==='data'){await p.click('#zipStorage');await snap(p,'zip');await p.click('#zipCancel')}
 }
 await p.click('[data-home-nav=workspace]')
 await createDocument(p,'Импорт',1080,1350)
 const chosen=p.waitForEvent('filechooser');await p.locator('[data-add=image]:visible').first().click();await (await chosen).setFiles('tests/fixtures/sample.png')
 await p.waitForSelector('#layers [data-layer]')
 await snap(p,'photo')
 await p.locator('#figmaExportBtn').evaluate(n=>n.click())
 await p.waitForSelector('#figmaExchangeDialog')
 await snap(p,'exchange')
 out.exchange=await p.innerText('#figmaExchangeDialog')
 await p.close();save()
 // Только UI плагина. API хоста и контроллер Figma отсутствуют.
 const plugin=await page(b,false,480,740)
 const code=await build({entryPoints:['integrations/figma/src/ui.ts'],write:false,bundle:true,platform:'browser',format:'iife',target:'es2020',define:{__F2_DEV__:'false',__PLUGIN_BUILD_INFO__:JSON.stringify({type:'production',version:'demo',sha:'fa36e74d',signature:'demo'})}})
 const template=readFileSync('integrations/figma/src/ui.html','utf8').replace(/<!-- DEV_START -->[\s\S]*?<!-- DEV_END -->/,'')
 await plugin.setContent(template,{waitUntil:'domcontentloaded'})
 await plugin.addScriptTag({content:code.outputFiles[0].text})
 out.plugin=[]
 for(const s of ['', '#batch-toggle','#tools-toggle']){
 if(s)await plugin.click(s)
 await snap(plugin,'plugin'+s.replace('#','-'))
 out.plugin.push(await plugin.evaluate(()=>({buttons:[...document.querySelectorAll('button')].filter(n=>n.offsetWidth).map(n=>n.id),width:document.documentElement.scrollWidth})))
 save()
 }
 }finally{save();await b.close()}
})()
