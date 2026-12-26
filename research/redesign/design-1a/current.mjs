import { chromium } from 'playwright'
import { compileHTML } from '../../../scripts/compile-html.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { importPayload, savedDocument, openLibraryDocument } from '../../../tests/helpers.js'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const html=await compileHTML(), browser=await chromium.launch()
const fixture=name=>JSON.parse(readFileSync('../../../tests/fixtures/visual-'+name+'.json'))
const card=fixture('shapes'), title=fixture('text').document.elements[0]
Object.assign(card.document,{title:'Побережье Камчатки · осенняя серия',background:'#ffecce'})
const [rect,circle]=card.document.elements
card.document.elements=[
 {...circle,x:170,y:35,w:122,h:122,opacity:100,fill:'#f05b32',name:'Солнце'},
 {...rect,x:0,y:140,w:320,h:100,fill:'#165461',name:'Океан'},
 {...title,x:16,y:42,w:278,h:70,text:'Камчатка',fontFamily:'Arial',fontSize:47,fontWeight:'700',name:'Камчатка'},
 {...title,id:'caption',x:19,y:193,w:275,h:26,text:'ТИХИЙ ОКЕАН     /     56° С. Ш.',fontFamily:'Arial',fontSize:13,textColor:'#fff5df',name:'Координаты'}]
const stats=[]
for(const [width,height] of [[1440,900],[390,844],[1280,720],[1366,768],[1920,1080],[2560,1440],[360,800],[412,915],[768,1024],[844,390]]){
 const p=await browser.newPage({viewport:{width,height},hasTouch:width<1000,isMobile:width<1000})
 p.setDefaultTimeout(4000)
 await p.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({contentType:'text/html',body:html}):r.abort())
 await p.goto('http://localhost/')
 const shot=async label=>{await p.waitForTimeout(330);await p.screenshot({path:'shots/'+label+width+'.jpg',quality:83})}
 await p.locator('#createTemplateBtn').waitFor()
 if([1440,390].includes(width))await shot('home')
 await importPayload(p,card)
 const doc=await savedDocument(p,card.document.title+' (импорт)',4)
 await openLibraryDocument(p,doc.id)
 await p.waitForTimeout(320)
 const box=await p.locator('#canvas').boundingBox()
 await p.mouse.click(box.x+box.width*.31,box.y+box.height*.29)
 await shot('old')
 stats.push(await p.evaluate(()=>{
 const controls=[...document.querySelectorAll('button,input,select,[role=button]')].filter(e=>e.getClientRects().length&&e.offsetWidth)
 const size=e=>Math.min(e.offsetHeight,e.offsetWidth)
 const canvas=document.querySelector('#canvas').getBoundingClientRect()
 const visual=controls.filter(e=>!e.closest('#canvas,#inlineWysiwyg,.layer-thumb,.project-thumb,.color-control,[data-color]')&&!e.matches('input[type=color]'))
 const colors=[...new Set(visual.flatMap(e=>['color','backgroundColor','borderTopColor'].map(k=>getComputedStyle(e)[k])))]
 const heights=visual.map(e=>e.offsetHeight)
 const icons=[...document.querySelectorAll('button svg,button img')].filter(e=>e.getClientRects().length).map(e=>Math.round(e.getBoundingClientRect().width))
 return {colors,heights,icons,width:innerWidth,height:innerHeight,canvas:[canvas.width,canvas.height],controls:controls.length,below24:controls.filter(e=>size(e)<24).length,below48:controls.filter(e=>size(e)<48).length,examples:controls.filter(e=>size(e)<32).slice(0,8).map(e=>[e.id||e.className,size(e)])}
 }))
 console.log(width,stats.at(-1).canvas)
 if(width===1440){
 for(const [selector,name] of [['.typography-trigger','type'],['.color-control button','paint'],['#historyToggle','history']]){
 const b=p.locator(selector+':visible').first()
 if(await b.count()){await b.evaluate(el=>el.click());await shot(name);await p.keyboard.press('Escape')}
 }
 }
 if(width===390){
 for(const key of ['font','color','format','layers']){
 const b=p.locator('#mobileContext [data-mobile="'+key+'"]')
 if(await b.count()){await b.evaluate(el=>el.click());await shot(key);await p.keyboard.press('Escape')}
 }
 }
 if(width===390||width===1440){
 for(const [sel,name] of [['#mobileLayersHeaderBtn','layers'],['#dockShapes','shapes'],['#documentTabsMenuToggle','tabs']]){
 if(await p.locator(sel).isVisible()){await p.locator(sel).evaluate(el=>el.click());await shot(name);await p.keyboard.press('Escape')}
 }}
 await p.close()
}
writeFileSync('measurements.json',JSON.stringify(stats,null,2))
for(const colorScheme of ['light','dark']){
 const p=await browser.newPage({viewport:{width:580,height:640},colorScheme})
 await p.setContent(readFileSync('../../../integrations/figma/src/ui.html','utf8'))
 await p.screenshot({path:'shots/figma-'+colorScheme+'.jpg',quality:85})
 await p.close()
}
await browser.close()
