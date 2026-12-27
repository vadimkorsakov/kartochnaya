const {browser,page,snap}=require('./audit.cjs')
const {chromium}=require('playwright')
const {records,importPayload,openLibraryDocument}=require('../../../tests/helpers')
const {writeFileSync}=require('node:fs')
const {pathToFileURL}=require('node:url')
const assert=require('node:assert/strict')
;(async()=>{
 const b=await browser(chromium),out=[]
 try{
 for(const touch of [false,true]){
 const p=await page(b,touch,...touch?[390,844]:[1440,900])
 await p.goto(pathToFileURL(__dirname+'/.run/kartochnaya.html').href)
 await p.waitForSelector('#createTemplateBtn')
 await p.click('[data-filter=template]')
 const fixture=structuredClone(require('../../../tests/fixtures/canvas-graph.json'))
 const d=fixture.documents[0]
 fixture.documents=[d];d.groups=[]
 d.elements=Array.from({length:120},(_,i)=>({...d.elements[3],id:'rect'+i,name:'Сектор '+(i+1),x:6+i%12*26,y:4+Math.floor(i/12)*23,fill:i?'#ab92fb':'#fc745a'}))
 await importPayload(p,fixture)
 await p.waitForTimeout(600)
 for(let i=0;i<60 && !(await records(p,'docs')).some(x=>x.title===d.title);i++)await p.waitForTimeout(100)
 if(await p.isVisible('[data-filter=template]'))await p.click('[data-filter=template]')
 await openLibraryDocument(p,(await records(p,'docs')).find(x=>x.title===d.title).id)
 await p.waitForSelector('#canvas')
 await p.locator('#fitBtn').click();await p.waitForTimeout(500)
 const box=await p.locator('#canvas').boundingBox()
 const hit=async(x,y)=>p[touch?'touchscreen':'mouse'][touch?'tap':'click'](box.x+x*box.width/320,box.y+y*box.height/240)
 await hit(16,14)
 if(touch)await p.locator('#mobileToolbars [data-mobile=layers]:visible').tap()
 const root=touch?'#mobileLayerList':'#layers'
 await p.waitForTimeout(500)
 const value=await p.locator(root).evaluate(n=>{
 const active=n.querySelector('[data-layer].selected')
 const rect=active?.getBoundingClientRect()
 return {total:n.querySelectorAll('[data-layer]').length,selected:active?.querySelector('.layer-name')?.textContent,
 y:rect?.y,visible:!!rect&&!!active.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)),scroll:n.scrollTop,height:n.clientHeight}
 })
 assert.equal(value.total,120)
 out.push({touch,...value})
 await snap(p,'tree-'+(touch?'390':'1440'))
 await p.close()
 }
 console.log(out)
 writeFileSync(__dirname+'/layers.json',JSON.stringify(out,null,2)+'\n')
 }finally{await b.close()}
})()
