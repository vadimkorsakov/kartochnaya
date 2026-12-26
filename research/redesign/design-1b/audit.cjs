const {chromium,firefox}=require('playwright')
const {records,addShape,createText,importPayload,openLibraryDocument}=require('../../../tests/helpers')
const {writeFileSync,mkdirSync}=require('node:fs')
const {pathToFileURL}=require('node:url')
const {execFileSync}=require('node:child_process')

const run=__dirname+'/.run'
mkdirSync(run,{recursive:true})
process.env.TMPDIR=run
const widths=[325,360,370,380,390,500,540,760,940,980,1000,1020,1050,1100,1150]
const screens=[[1280,720],[1366,768],[1440,900],[1920,1080],[2560,1440],[360,800],[390,844],[412,915],[768,1024],[844,390]]
const edges=[...new Set(widths.flatMap(w=>[w-1,w,w+1]))].map(w=>[w,800])
for(const w of [599,600,601,899,900,901])for(const h of [399,400,401,459,460,461])edges.push([w,h])
async function snap(p,id){
 const jpeg=await p.screenshot({type:'jpeg',quality:92,animations:'disabled'})
 execFileSync('convert',['jpeg:-','-resize','1440x1100>','-quality','81',__dirname+'/screens/'+id+'.webp'],{input:jpeg})
}
function measure(proto=false){
 const el=s=>document.querySelector(s)
 const rect=s=>el(s)?.getBoundingClientRect()
 const visible=n=>{if(!n||!n.offsetWidth||!n.offsetHeight)return false
  let r=n.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2
  for(let a=n;a;a=a.parentElement)if(+getComputedStyle(a).opacity===0)return false
  return n.contains(document.elementFromPoint(x,y))}
 let stage=rect(proto?'#stage':'#stageScroller'),paper=rect(proto?'#paper':'#canvas')
 let all=[...document.querySelectorAll('button,input,select,[role=button]')].filter(visible)
 let small=all.filter(n=>Math.min(n.offsetWidth,n.offsetHeight)<24)
 let open=0,total=0
 for(let y=5;y<innerHeight;y+=10)for(let x=5;x<innerWidth;x+=10){
  total++
  const n=document.elementFromPoint(x,y)
  if(n?.closest(proto?'#stage':'#stageScroller')&&!n.closest('button,input,#quickBubble,.series-active-label'))open++
 }
 const box=r=>[r.width,r.height].map(Math.round)
 return {viewport:[innerWidth,innerHeight],mobile:proto?matchMedia('(max-width: 760px), (max-height: 480px) and (max-width: 930px)').matches:visible(el('#documentTabsMenuToggle')),stage:box(stage),paper:box(paper),free:+(100*open/total).toFixed(1),controls:all.length,small:small.map(n=>n.id||n.title||n.className||n.tagName).slice(0,8),nSmall:small.length,status:visible(el(proto?'#status':'#saveStatus')),overflow:document.documentElement.scrollWidth-innerWidth}
}
async function matrix(p,proto,mode='C'){
 const results=[]
 for(const [width,height] of [...screens,...(!proto||mode==='C'?edges:[])]){
  await p.setViewportSize({width,height})
  await p.waitForTimeout(300)
  await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
  const data=await p.evaluate(measure,proto)
  results.push(data)
  if((width===1440||width===390&&height===844||width===844||width===768)&&!mode.startsWith('empty'))await snap(p,(proto?mode:'base')+'-'+width)
 }
 return results
}
async function browser(engine){
 return engine.launch(engine===chromium?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{env:{...process.env,HOME:run}})
}
async function page(b,touch=false,width=1440,height=900){
 const p=await b.newPage({viewport:{width,height},locale:'ru-RU',hasTouch:touch,reducedMotion:'reduce'})
 await p.route(/^https?:/,r=>r.abort())
 p.setDefaultTimeout(25000)
 p.on('pageerror',e=>console.error(e.message))
 return p
}
async function audit(engine){
 const b=await browser(engine),ff=engine===firefox
 const file=pathToFileURL(run+'/kartochnaya.html').href
 const log={engine:b.version()},save=()=>writeFileSync(__dirname+'/'+(ff?'firefox':'baseline')+'.json',JSON.stringify(log,null,2).replace(/\[\s+(\d+),\s+(\d+)\s+\]/g,'[$1,$2]')+'\n')
 try{
 for(const touch of [false,true]){
 const p=await page(b,touch,...(touch?[390,844]:[1440,900]))
 const a=log[touch?'touch':'mouse']={}
 const hit=s=>p.locator(s).first()[touch?'tap':'click']()
 const focus=()=>p.evaluate(()=>document.activeElement.id||document.activeElement.className||document.activeElement.tagName)
 const data=async()=>{await p.waitForTimeout(1200);return (await records(p,'docs')).filter(d=>['Север','Graph template'].includes(d.title)).map(d=>({name:d.title,items:d.elements.map(e=>[e.type,e.y,e.locked,e.visible])}))}
 await p.goto(file)
 await p.waitForSelector('#createTemplateBtn')
 if(!ff){
 for(const nav of ['fonts','export','data','settings','workspace']){
 await hit('[data-home-nav='+nav+']')
 a[nav]=await p.locator('#homeScreen button:visible').count()
 if(nav==='workspace'||nav==='export')await snap(p,'base-'+nav+(touch?'-m':''))
 }}
 await hit('#createTemplateBtn')
 a.focus=[await focus()]
 for(let i=0;i<8;i++){await p.keyboard.press('Tab');a.focus.push(await focus())}
 await p.keyboard.press('Escape')
 a.escape=await p.isVisible('#sizeDialog')
 if(!a.escape)await hit('#createTemplateBtn')
 a.kind=await p.textContent('#confirmNewDoc')
 if(!ff)await snap(p,'base-new'+(touch?'-m':''))
 for(const [s,v] of [['Title','Север'],['W','1080'],['H','1350']])await p.fill('#newDoc'+s,v)
 await hit('#confirmNewDoc')
 await p.waitForSelector('#canvas')
 await p.waitForTimeout(450)
 a.initial=await p.evaluate(measure)
 if(!ff&&touch){log.matrix=await matrix(p,false);await p.setViewportSize({width:390,height:844});await p.waitForTimeout(500)}
 save()
 if(!touch){
 await addShape(p)
 a.before=await data()
 if(!ff)await snap(p,'base-shape')
 await hit('#documentTabsHome')
 await p.waitForSelector('#homeScreen')
 a.homeFocus=await focus()
 await p.keyboard.press('Delete')
 a.afterDelete=await data()
 await hit('#documentTabsScroll .document-tab-label')
 a.layersAfter=await p.locator('#layers [data-layer]').count()
 await p.keyboard.press('Control+z')
 a.undo=await data()
 if(!await p.locator('#layers [data-layer]').count())await addShape(p)
 else await hit('#layers .layer-name')
 await p.keyboard.press('Control+d')
 a.duplicate=await data()
 await hit('#layers [data-layeract=visibility]')
 a.hide=await data()
 await hit('#layers [data-layeract=lock]')
 a.lock=await data()
 await hit('#zoomInBtn')
 a.zoom=await p.innerText('#zoomLabel')
 await hit('#fitBtn')
 await p.locator('#documentTabsHome').focus()
 await p.keyboard.press('Space')
 a.spaceHome=await p.isVisible('#homeScreen')
 save()
 if(!a.spaceHome){
 await createText(p,'Полярная ночь')
 a.text=await data()
 if(!ff)await snap(p,'base-text')
 }
 }else{
 a.actions=await p.locator('#mobileToolbars [data-mobile]:visible').evaluateAll(ns=>ns.map(n=>n.dataset.mobile))
 await hit('#documentTabsHome')
 const fixture=structuredClone(require('../../../tests/fixtures/canvas-graph.json'))
 const d=fixture.documents[0];fixture.documents=[d];d.groups=[];d.elements=[d.elements[3]]
 await importPayload(p,fixture)
 await p.waitForSelector('#projectGrid [data-docid]')
 await openLibraryDocument(p,(await records(p,'docs')).find(x=>x.title===d.title).id)
 const layers='#mobileToolbars [data-mobile=layers]:visible'
 await hit(layers)
 await hit('#mobileLayerList .layer-name')
 if(!ff)await snap(p,'base-layers')
 await hit('#mobileLayersClose')
 a.before=await data()
 await p.locator('#documentTabsMenuToggle').focus()
 await p.keyboard.press('ArrowDown')
 a.menu=await p.isVisible('#documentTabsMenu')
 a.afterArrow=await data()
 if(a.menu)await hit('#documentTabsMenuClose')
 await hit(layers)
 await hit('#mobileLayerList [data-layeract=lock]')
 a.lock=await data()
 await hit('[data-mobile-layer-menu]')
 a.options=await p.innerText('#mobileLayerActionMenu')
 await hit('[data-mobile-layer-action=delete]')
 a.deleted=await data()
 }
 save();await p.close()
 }
 }finally{save();await b.close()}
}
module.exports={browser,page,measure,snap,matrix}
if(require.main===module)audit(process.argv.includes('ff')?firefox:chromium)
