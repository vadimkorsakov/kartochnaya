const fs = require('node:fs')
const {pathToFileURL} = require('node:url')
const path = require('node:path')
const read = f=>fs.readFileSync(f,'utf8')
const data = f=>fs.readFileSync('../design-2/'+f).toString('base64')
async function build(){
 const {compileHTML}=await import(pathToFileURL(path.resolve(process.argv[2],'scripts/compile-html.mjs')))
 // Encode a compact copy for the sample document to avoid megabytes per autosave.
 const browser=await require('playwright').chromium.launch()
 const page=await browser.newPage()
 const poster=await page.evaluate(async src=>{
   const img=new Image()
   img.src='data:image/jpeg;base64,'+src
   await img.decode()
   const canvas=document.createElement('canvas')
   canvas.width=canvas.height=840
   canvas.getContext('2d').drawImage(img,0,0,840,840)
   return canvas.toDataURL('image/jpeg',.84)
 },data('art.jpg'))
 await browser.close()
 const html=(await compileHTML(undefined,{transformEditor:src=>src
   .replace(/^if\('serviceWorker'in navigator.*$/m,'')

   .replace(/\];return d\}\s*function ensureGroupData/,()=>`];
   d.elements.splice(1,1,mk('image',{fillType:'image',name:'Скульптура · изображение',w:1080,h:900,imageSrc:'${poster}'}));
   for(const e of d.elements.slice(4,7))e.groupId='label';
   return d}
   function ensureGroupData`)
 })).toString()
 const changed=html.replace(/^ +$/gm,'').replaceAll('kartochnaya_local_v1','design3_lab_v1')
   .replaceAll('kartochnaya-workspace-v1','design3-workspace')
   .replace(/\b(localStorage|sessionStorage)\b/g,'lab_$1')
   .replace('<meta charset="utf-8">',`<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data: blob:; img-src data: blob:; worker-src blob:; connect-src data: blob:; base-uri 'none'; form-action 'none'">
<script>
function labStorage(store){
 const key=k=>'design3:'+k
 return {getItem:k=>store.getItem(key(k)),setItem:(k,v)=>store.setItem(key(k),v),removeItem:k=>store.removeItem(key(k))}
}
try{window.lab_localStorage=labStorage(localStorage)}catch{}
try{window.lab_sessionStorage=labStorage(sessionStorage)}catch{}
</script>`)
   .replace('</head>',()=>`<style>#compareSkin{flex:0 0 44px;height:40px;border:0;background:transparent;color:inherit;font-weight:bold}#labOptions{display:flex;gap:6px;align-items:center}#labOptions input{width:40px}@font-face{font-family:Symbols;src:url(data:font/woff2;base64,${data('icons/symbols.woff2')})}</style>
<style id="skin">${read('mobile.css').replace('ICONS',require('./symbols.cjs'))}</style></head>`)
   .replace('</body>',()=>`<script>${read('switch.js')}</script><!--${read('../design-2/icons/LICENSE').replaceAll('--','- -')}--></body>`)
 if(!changed.includes('design3_lab_v1')||changed.includes('serviceWorker.register'))throw Error('Isolation')
 fs.writeFileSync('mobile.html',changed)
}
build()
