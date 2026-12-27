import {chromium} from 'playwright'
import {fileURLToPath,pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import fs from 'node:fs'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const browser=await chromium.launch()
const p=await browser.newPage({colorScheme:'light'})
const errors=[]
p.on('pageerror',e=>errors.push(e.message))
p.on('requestfailed',r=>errors.push(r.url()))
p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())})
await p.goto(pathToFileURL(process.cwd()+'/index.html').href)
p.setDefaultTimeout(3000)
const shot=async n=>p.screenshot({path:'shots/'+n+'.jpg',quality:87,animations:'disabled'})
const size=(width,height)=>p.setViewportSize({width,height})
const set=(c,t,screen='editor',color='#3659dc')=>p.evaluate(([c,t,s,color])=>{concept=c;view=s;theme({theme:t,color});draw()},[c,t,screen,color])
for(const [w,h] of [[1440,900],[390,844]]){
 await size(w,h)
 for(const c of ['C','A','B'])for(const t of ['light','dark']){
 await set(c,t)
 await shot(c+t+w)
 }
 await set('C','light','library')
 await shot('library'+w)
 await set('C','dark','editor','#ffdd15')
 await shot('gold'+w)
}

const measured=[]
for(const [w,h] of [[1440,900],[390,844],[1280,720],[1366,768],[1920,1080],[2560,1440],[360,800],[412,915],[768,1024],[844,390],[320,640],[640,360]]){
 await size(w,h)
 for(const c of ['A','B','C']){
 await set(c,'light')
 const m=await p.evaluate(()=>{
 const art=$('.sheet').getBoundingClientRect()
 const desk=$('.desk').getBoundingClientRect()
 const outside=[...document.querySelectorAll('button,input,select')].filter(el=>el.offsetWidth&&!el.closest('aside')).filter(el=>{const box=el.getBoundingClientRect();return box.right>innerWidth+1||box.left< -1}).map(el=>el.outerHTML.slice(0,55))
 return {width:innerWidth,height:innerHeight,concept,poster:[art.width,art.height].map(Math.round),desk:[desk.width,desk.height],outside}
 })
 measured.push(m)
 if(c==='C'&&[360,768,844].includes(w))await shot('check'+w)
 }
}
console.log('overflow',measured.filter(m=>m.outside.length))
fs.writeFileSync('geometry.json',JSON.stringify(measured,null,2))
for(const w of [360,390,768,1440]){
 await size(w,844)
 for(const v of await p.evaluate(()=>Object.keys(views))){
 await set('C','dark',v)
 const overflow=await p.evaluate(()=>[$('#app').scrollWidth-innerWidth,document.body.scrollWidth-innerWidth])
 if(Math.max(...overflow)>1)errors.push([v,w,overflow])
 if(w===390&&['catalog','icons','settings'].includes(v))await shot(v+w)
 }
}
await size(1440,900)
await set('C','light')
await p.locator('[data-do=tool-text]').press('Enter')
assert.equal(await p.evaluate(()=>document.activeElement.dataset.do),'tool-text')
await p.locator('[data-do=export]').click()
await p.getByRole('dialog',{name:'Экспорт PNG'}).waitFor()
await p.keyboard.press('Escape')
await p.locator('#view').selectOption('library')
await p.locator('input[type=search]').fill('Алтай')
assert.equal(await p.locator('[data-storage]:visible').count(),1)
await p.locator('[data-storage]:visible').click()
await p.locator('#lab [data-do=mobile]').click()
await p.locator('footer [data-do=layers]').click()
await shot('layersPreview')
await p.locator('[data-do=layer-2]').click()
await p.locator('#theme').selectOption('dark')
await p.reload()
assert.equal(await p.evaluate(()=>root.dataset.theme),'dark')
await p.selectOption('#theme','system')
await p.emulateMedia({colorScheme:'dark'})
await p.waitForFunction(()=>root.dataset.theme==='dark')
await p.emulateMedia({colorScheme:'light'})
await p.waitForFunction(()=>root.dataset.theme==='light')
const doc=async()=>p.evaluate(async()=>{
 const svg=$('.sheet .print').cloneNode(true)
 svg.querySelector('.selection')?.remove()
 svg.setAttribute('width',640)
 svg.setAttribute('height',800)
 const img=new Image()
 img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg))
 await img.decode()
 const canvas=document.createElement('canvas')
 canvas.width=640;canvas.height=800
 canvas.getContext('2d').drawImage(img,0,0)
 return canvas.toDataURL()
})
const before=await doc()
await set('C','dark','editor','#ff02de')
assert((await doc())===before)
for(const t of ['light','dark']){
 await set('C',t)
 const result=await p.evaluate(()=>{
 const css=getComputedStyle(root)
 const [bg,field,desk,ink,...labels]=['surface','field','desk','ink','muted','good','warn','danger'].map(k=>css.getPropertyValue('--'+k).trim())
 const colors=[...palette,'#fafafa','#030303','#8e898a','#a87621','#ffffff','#000000']
 for(let j=0;j<4096;j++)colors.push(hex([j>>8,(j>>4)&15,j&15].map(x=>x*17)))
 let min=21,halo=21
 for(const seed of colors){
 const v=derive(seed,bg,field,desk,ink)
 for(const c of [v.tint,v.over,v.on,bg,field,desk])min=Math.min(min,contrast(v.action,c))
 halo=Math.min(halo,contrast(v.action,v.halo))
 }
 return {min,halo,count:colors.length,semantic:labels.map(c=>contrast(c,bg)),icons:Object.keys(paths).length}
 })
 console.log(t,result)
 assert(result.min>=4.5&&result.halo>=3&&Math.min(...result.semantic)>=4.5)
}
await size(390,844)
await set('C','light','settings')
await p.locator('[data-do="#ffd90c"]').click()
assert((await p.locator('#preview').innerText()).includes('#FFD90C'))
await p.locator('[data-do=reset]').click()
assert.equal(await p.evaluate(()=>prefs.color),'#3659dc')
await p.selectOption('#view','compare')
assert.equal(await p.locator('figure img').first().getAttribute('src'),'shots/old390.jpg')
await p.selectOption('#view','catalog')
await p.locator('[popovertarget]').click()
await p.locator('#colorPopup').waitFor()
await p.keyboard.press('Escape')
await p.selectOption('#view','icons')
assert.equal(await p.locator('.glyphGrid svg').count(),108)
await p.selectOption('#scale','32')
assert.equal(await p.locator('.glyphGrid svg').first().getAttribute('width'),'32')
await browser.close()
console.log(errors)
assert.deepEqual(errors,[])
assert(!measured.some(m=>m.outside.length))
