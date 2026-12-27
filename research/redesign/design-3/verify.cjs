const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const url=f=>require('node:url').pathToFileURL(require('node:path').resolve(f)).href
const errors=[],checks=[]
const watch=p=>{
 p.setDefaultTimeout(4000)
 p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
 p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url())})
}
fs.mkdirSync('shots',{recursive:true})
const shot=async(p,name)=>{
 await p.mouse.move(1,1)
 await p.evaluate(()=>document.fonts.ready)
 await p.waitForTimeout(200)
 await p.screenshot({path:'shots/'+name+'.jpg',quality:86})
}
async function desktop(b){
 const p=await b.newPage()
 watch(p)
 const loc=a=>p.locator('[data-a="'+a+'"]').first(),tap=a=>loc(a).click()
 const box=s=>p.locator(s).first().boundingBox()
 for(const [width,height] of [[1280,720],[1440,900],[1920,1080],[768,1024],[1024,768]]){
   await p.setViewportSize({width,height})
   await p.emulateMedia({colorScheme:width===1440||width===768?'dark':'light'})
   for(const [k,file] of [['before','../design-2/index.html'],['after','desktop.html']]){
    await p.goto(url(file))
    await shot(p,width+'-'+k)
   }
   if(width>=970){
    const l=await box('aside'),nav=await box('nav'),scene=await box('#scene')
    assert.equal(l.x+l.width,nav.x)
    assert.equal(nav.x+nav.width,scene.x)
   }
   await tap('left')
   await tap('left')
   assert.equal(await p.evaluate(()=>document.body.scrollWidth),width)
   checks.push({width,height,rail:await box('nav'),scene:await box('#scene')})
 }
 await p.setViewportSize({width:1280,height:720})
 await p.reload()
 const scale=p.locator('#scale')
 await scale.fill('137');await scale.press('Enter')
 assert.equal((await box('#paper')).width,2740)
 await tap('fit')
 const paper=await box('#paper')
 for(const mode of ['side','popup']){
   await tap('settings');await tap('mode:'+mode);await tap('cancel')
   for(const k of ['advanced','fill','fx','stroke','position','crop']){
     if(k==='crop')await tap('pick:9')
     const trigger=p.locator('.right [data-a="'+k+'"]').first()
     await trigger.scrollIntoViewIfNeeded()
     const top=await p.locator('.right .scroll').evaluate(e=>e.scrollTop)
     const w=(await box('.right')).width
     await trigger.click()
     assert.equal((await box('.sheet.side,.right')).width,w)
     assert.deepEqual(await box('#paper'),paper)
     if(k==='advanced'){
       await tap('lists');await shot(p,mode)
       await tap('back')
     }
     await p.locator('.sheet [data-a=apply]').first().click()
     assert.equal(await p.locator('.right .scroll').evaluate(e=>e.scrollTop),top)
   }
   await tap('pick:1')
 }
 await tap('treeMode');assert.equal(await p.locator('.mini').count(),0)
 await tap('treeMode');assert.ok(await p.locator('.mini').count())
 await tap('fold:10');assert.equal(await loc('pick:2').count(),0);await tap('fold:10')
 for(const k of ['lock:1','hide:1']){await tap(k);await tap(k)}
 await p.locator('#divider').press('ArrowDown')
 for(const [n,count] of [10,1,3,100,30].entries()){
   await tap('home');await tap('project:1');await tap('section:'+(n%3===1?'Шаблоны':'Карточки'));await tap('doc:'+n)
   assert.equal(await p.locator('.thumbs button').count(),count)
   const tiles=await p.locator('.thumbs button').evaluateAll(bs=>bs.map(b=>b.getBoundingClientRect().toJSON()))
   if(count>=3)assert.equal(tiles[0].y,tiles[2].y)
   if(count>3)assert.ok(tiles[0].bottom<=tiles[3].top)
   const rows=await p.locator('.layer').count()
   if(n===3){assert.ok(rows>=100);await tap('pick:119');await shot(p,'large')}
   await tap('page:'+(count-1));assert.equal(await loc('page:'+(count-1)).getAttribute('class'),'on')
   checks.push({count,rows})
 }
 for(const id of [1,2]){
   await tap('home');await shot(p,'projects');await tap('project:'+id)
   for(const tab of ['Шаблоны','Карточки','Версии','Ресурсы','Параметры']){
    await tap('section:'+tab)
    const keys=await p.locator('[data-doc]').evaluateAll(els=>els.map(e=>+e.dataset.doc))
    assert.ok(keys.every(n=>Math.floor(n/6)+1===id))
    if(tab==='Карточки')assert.match(await p.locator('#collection').innerText(),/Орбита/)
    if(tab==='Ресурсы')assert.match(await p.locator('#collection').innerText(),/Скульптура/)
   }
   await tap('section:Карточки');await tap('doc:'+(id-1)*6)
   if(id===2)assert.equal(await loc('doc:0').count(),0)
 }
 await p.close()
}
async function mobile(b){
 for(const [width,height] of [[320,640],[360,800],[390,844],[412,915],[430,932]]){
   const p=await b.newPage({viewport:{width,height},isMobile:true,hasTouch:true,colorScheme:width===360||width===412?'dark':'light'})
   watch(p)
   await p.goto(url('mobile.html'))
   await p.locator('#labOptions select').last().selectOption({index:width%3})
   await p.locator('[data-docid] [data-projectact=open]').first().tap()
   const tools=()=>p.locator('#mobileContext button').evaluateAll(bs=>bs.map(b=>b.dataset.mobile))
   const layer=async name=>{
     await p.locator('[data-mobile=layers]:visible').tap()
     await p.locator('#mobileLayerList .layer-name').filter({hasText:name}).first().tap()
     await p.locator('#mobileLayersClose').tap()
   }
   const toggle=()=>p.locator('#compareSkin').tap()
   if(width===390)await shot(p,'canvas')
   await layer('Заголовок')
   const order=await tools()
   await shot(p,width+'-after')
   await toggle()
   assert.equal(await p.evaluate(()=>document.querySelector('#skin').disabled),true)
   assert.deepEqual(await tools(),order)
   await shot(p,width+'-before')
   await toggle()
   await p.locator('#mobileContext [data-mobile=edit]').tap()
   const input=p.locator('#inlineText')
   await input.evaluate(e=>{e.focus();e.setSelectionRange(0,4,'backward');e.dispatchEvent(new Event('select',{bubbles:true}))})
   await toggle();await toggle()
   assert.deepEqual(await input.evaluate(e=>[e===document.activeElement,e.selectionStart,e.selectionEnd,e.selectionDirection]),[true,0,4,'backward'])
   await p.locator('#mobileContext [data-mobile=font]').tap()
   if(width===390)await shot(p,'font')
   assert.equal(await p.evaluate(()=>document.body.scrollWidth),width)
   const dbs=await p.evaluate(async()=>(await indexedDB.databases()).map(x=>x.name))
   assert.deepEqual(dbs,['design3_lab_v1'])
   checks.push({width,height,order,dbs})
   await p.close()
 }
}
;(async()=>{
 const b=await chromium.launch()
 try{
  if(process.argv[2]!=='mobile')await desktop(b)
  if(process.argv[2]!=='desktop')await mobile(b)
  assert.deepEqual(errors,[])
  fs.writeFileSync((process.argv[2]||'checks')+'.json',JSON.stringify(checks,null,2))
  console.log('OK',checks.length)
 }finally{await b.close()}
})()
