const {browser,page}=require('./audit.cjs')
const {chromium}=require('playwright')
const {pathToFileURL}=require('node:url')
const assert=require('node:assert/strict')
;(async()=>{
 const b=await browser(chromium)
 try{
 const p=await page(b,true,360,800)
 await p.goto(pathToFileURL(__dirname+'/evidence.html').href)
 const links=await p.evaluate(async()=>{
 const result=[]
 for(const option of document.querySelectorAll('#group option')){
 const select=document.querySelector('#group')
 select.value=option.value
 select.dispatchEvent(new Event('change'))
 for(const n of document.images){await n.decode();result.push(n.src)}
 }
 return [result.length,new Set(result).size,document.documentElement.scrollWidth]
 })
 assert.deepEqual(links,[54,54,360])
 await p.selectOption('#group','1')
 await p.selectOption('#models','C')
 assert.equal(await p.locator('figure').count(),2)
 console.log('Галерея проверена, все 54 снимка открываются')
 }finally{await b.close()}
})()
