const {browser,page,snap}=require('./audit.cjs')
const {chromium}=require('playwright')
;(async()=>{
 const b=await browser(chromium)
 try{
 for(const [w,h] of [[1440,900],[390,844],[768,1024],[844,390]]){
 const p=await page(b,w<1000,w,h)
 await p.goto('file://'+__dirname+'/index.html')
 await snap(p,'C-'+w)
 if(w===390||w===1440){
 await p.locator('[data-o="5"]').click()
 if(w===390)await p.locator('footer.mini [data-a="props"]').tap()
 await snap(p,'selected-'+w)
 }
 await p.close()
 }
 }finally{await b.close()}
})()
