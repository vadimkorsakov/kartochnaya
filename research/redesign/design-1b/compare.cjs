const {browser,page,measure,snap,matrix}=require('./audit.cjs')
const {chromium,firefox}=require('playwright')
const {writeFileSync}=require('node:fs')
const assert=require('node:assert/strict')
const url='file://'+__dirname+'/'
async function test(engine){
 const b=await browser(engine),ff=engine===firefox
 const log=process.argv.includes('matrix')?require('./comparison.json'):{engine:b.version()},errors=[]
 const save=()=>writeFileSync(__dirname+'/'+(ff?'prototype-ff':'comparison')+'.json',JSON.stringify(log,null,2).replace(/\[\s+(\d+),\s+(\d+)\s+\]/g,'[$1,$2]')+'\n')
 try{
 for(const touch of process.argv.includes('matrix')?[]:[false,true]){
 const p=await page(b,touch,...(touch?[390,844]:[1440,900]))
 p.on('pageerror',e=>errors.push(e.message))
 let trace=[],out=log[touch?'touch':'mouse']={}
 const hit=async(a,sel='')=>{
 const n=p.locator(sel||'[data-a="'+a+'"]:visible').first()
 await n[touch?'tap':'click']()
 trace.push(a)
 }
 const end=k=>{out[k]=trace;trace=[]}
 const count=()=>p.locator('[data-o]').count()
 const shot=async n=>{if(!ff)await snap(p,n+(touch?'-390':'-1440'))}
 await p.goto(url+'index.html')
 await hit('выбор','[data-o="5"]')
 if(touch)await hit('props','footer.mini [data-a=props]')
 await shot('selected')
 await hit('copy',touch?'dialog [data-a=copy]':'')
 assert.equal(await count(),6)
 end('copy')
 await hit('undo');assert.equal(await count(),5)
 await hit('redo');assert.equal(await count(),6)
 await hit('undo')
 await hit('home')
 await shot('library')
 assert.ok((await p.locator('.preview .thumb').first().boundingBox()).height>40)
 await p.keyboard.press('Delete')
 await hit('open:0')
 assert.equal(await count(),5)
 end('homeGuard')
 if(touch)await hit('layers','footer.mini [data-a=layers]')
 await hit('lock:5')
 if(touch)await hit('закрыть','#close')
 await p.keyboard.press('Delete')
 assert.equal(await count(),5)
 end('lock')
 if(touch)await hit('layers','footer.mini [data-a=layers]')
 await hit('lock:5')
 await hit('hide:5')
 assert.equal(await count(),4)
 await hit('hide:5')
 if(touch)await hit('закрыть','#close')
 end('hideShow')
 const title=await p.locator('[data-o="5"]').boundingBox()
 const pt=[title.x+40,title.y+20]
 if(touch){await p.touchscreen.tap(...pt);await p.touchscreen.tap(...pt)}
 else await p.mouse.dblclick(...pt)
 trace.push('слово','слово')
 if(!await p.isVisible('#draft')){
 console.log('Повторная проверка явной команды',touch,await p.evaluate(()=>[lastTap,tool,d().sel,document.activeElement?.id]))
 if(touch)await hit('props','footer.mini [data-a=props]')
 await hit('edit')
 }
 await p.fill('#draft','НОЧЬ')
 await hit('apply')
 assert.equal(await p.innerText('[data-o="5"]'),'НОЧЬ')
 end('edit')
 await hit('slides','footer:visible [data-a=slides]')
 await hit('slide:1','dialog [data-a="slide:1"]')
 assert.equal(await p.locator('#paper').innerText().then(s=>s.includes('ВОЛНА')),true)
 await hit('export')
 await hit('all')
 await hit('simulate')
 end('series')
 await hit('sync')
 await hit('conflict')
 await shot('conflict')
 await hit('both')
 await hit('home')
 assert.equal(await p.locator('.card').count(),4)
 end('conflict')
 await hit('new')
 await p.fill('#name','Север')
 await p.selectOption('#kind','Шаблон')
 await p.fill('#w','1080');await p.fill('#h','1350')
 await hit('create')
 assert.equal(await count(),0)
 end('new')
 await hit('tool:shape')
 await hit('холст','#paper')
 assert.equal(await count(),1)
 end('shape')
 await hit('undo');assert.equal(await count(),0)
 await hit('redo');assert.equal(await count(),1)
 end('history')
 const obj=p.locator('[data-o]').first()
 const drag=async(n,x,y)=>{
 let r=await n.boundingBox(),sx=r.x+r.width/2,sy=r.y+r.height/2
 await p.mouse.move(sx,sy);await p.mouse.down();await p.mouse.move(sx+x,sy+y,{steps:5});await p.mouse.up()
 }
 const start=await obj.boundingBox()
 await drag(obj,15,12);assert.ok((await obj.boundingBox()).x>start.x)
 await drag(p.locator('.handle'),18,14);assert.ok((await obj.boundingBox()).width>start.width)
 if(touch)await hit('menu')
 await hit('settings')
 await hit('theme')
 assert.ok(await p.locator('body.dark').count())
 await shot('dark')
 if(touch&&!ff){
 const c=await p.context().newCDPSession(p),r=await obj.boundingBox(),x=r.x+20,y=r.y+20
 const touchAt=(type,...pts)=>c.send('Input.dispatchTouchEvent',{type,touchPoints:pts.map(([x,y],id)=>({x,y,id}))})
 let w=(await p.locator('#paper').boundingBox()).width
 await touchAt('touchStart',[x,y]);await touchAt('touchMove',[x+14,y]);await touchAt('touchStart',[x+14,y],[x+65,y])
 await touchAt('touchMove',[x+14,y],[x+110,y]);await touchAt('touchEnd')
 assert.ok((await p.locator('#paper').boundingBox()).width>w)
 await p.waitForTimeout(500);await p.evaluate(()=>reset())
 assert.ok(Math.abs((await obj.boundingBox()).x-r.x)<1)
 out.pinch='масштаб вырос, исходный X восстановлен'
 }
 await p.close();save()
 }
 assert.deepEqual(errors,[])
 if(ff||process.argv.includes('only'))return
 const p=await page(b,true)
 await p.goto(url+'index.html')
 for(const mode of ['A','B','C']){
 await p.setViewportSize({width:1440,height:900})
 await p.reload()
 await p.locator('header [data-a=settings]').click();await p.locator('[data-a="mode:'+mode+'"]').click()
 log[mode]=await matrix(p,true,mode);save()
 await p.setViewportSize({width:1440,height:900})
 await p.click('header [data-a=new]')
 await p.selectOption('#kind','Шаблон')
 await p.click('[data-a=create]')
 log['empty'+mode]=await matrix(p,true,'empty'+mode);save()
 await p.setViewportSize({width:1440,height:900})
 await p.click('header [data-a="open:0"]')
 }
 await p.goto(url+'.run/kartochnaya.html')
 await p.setViewportSize({width:1440,height:900})
 await p.click('#createTemplateBtn')
 await p.fill('#newDocW','1080');await p.fill('#newDocH','1350')
 await p.click('#confirmNewDoc');await p.waitForSelector('#canvas')
 log.fit=[]
 for(const {viewport:[width,height]} of log.C.slice(0,10)){
 await p.setViewportSize({width,height});await p.waitForTimeout(330)
 await p.locator('#fitBtn').click();await p.waitForTimeout(350)
 log.fit.push(await p.evaluate(measure))
 if([390,768,844,1440].includes(width))await snap(p,'fit-'+width)
 }
 save()
 }finally{save();await b.close()}
}
test(process.argv.includes('ff')?firefox:chromium)
