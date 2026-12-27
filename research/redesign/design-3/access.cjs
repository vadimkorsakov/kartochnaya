const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const fs=require('node:fs')
;(async()=>{
 const b=await chromium.launch()
 try{
 const rows=[]
 for(const mode of ['base','design3']){
 const p=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
 p.setDefaultTimeout(4000)
 const external=[]
 p.on('request',r=>{if(/^https?:/.test(r.url()))external.push(r.url())})
 await p.context().setOffline(true)
 await p.goto(require('node:url').pathToFileURL(process.cwd()+'/mobile.html').href)
 const tap=selector=>p.locator(selector).first().tap()
 const tool=k=>tap('[data-mobile='+k+']:visible')
 const snap=async key=>{
   await p.waitForTimeout(200)
   await p.screenshot({path:'shots/'+key+'-'+mode+'.jpg',quality:86})
 }
 if(mode==='base')await tap('#compareSkin')
 await tap('#homeEditorBtn')
 await tool('layers')
 await snap('layers')
 await tap('#mobileLayersSelect')
 await p.locator('[data-mobile-select]').nth(0).tap()
 await p.locator('[data-mobile-select]').nth(1).tap()
 await snap('multi')
 await tap('#mobileLayersSelect')
 await p.locator('#mobileLayerList .layer-name').filter({hasText:'Заголовок'}).first().tap()
 await tap('#mobileLayersClose')
 const targets=['edit','font','size','color','format','spacing','paint','effects']
 for(const key of targets){
   const el=p.locator('#mobileContext [data-mobile='+key+']')
   const visible=await el.evaluate(e=>{
     const r=e.getBoundingClientRect()
     return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===e
   })
   if(!visible)await el.evaluate(e=>e.scrollIntoView({inline:'center'}))
   await el.tap()
   if(key==='edit')assert.ok(await p.locator('#inlineText').isVisible())
   else await p.locator('#mobilePropertyUI.mp-open').waitFor()
   if(['format','spacing','effects'].includes(key))await snap(key)
   rows.push({mode,key,taps:1,scroll:!visible})
   await p.locator('#mobileContext').evaluate(e=>e.scrollLeft=0)
 }
 assert.deepEqual(external,[])
 await p.reload()
 await tap('#homeEditorBtn')
 await tap('#mobileSeriesToggle')
 await snap('series')
 await p.close()
 }
 for(let r of rows.slice(0,8))assert.ok(r.scroll||!rows.find(x=>x.key===r.key&&x.mode==='design3').scroll)
 fs.writeFileSync('access.json',JSON.stringify(rows,null,2))
 console.log(rows)
 }finally{await b.close()}
})()
