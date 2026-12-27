const {chromium}=require('playwright')
;(async()=>{
 const b=await chromium.launch()
 try{
  const p=await b.newPage()
  const url=require('node:url').pathToFileURL(process.cwd()+'/review.html')
  await p.goto(url.href)
  const n=await p.locator('option').count()
  for(let i=0;i<n;i++){
   await p.selectOption('select',String(i))
   await p.evaluate(()=>Promise.all([...document.images].map(e=>e.decode())))
  }
  console.log(n,'pairs')
 }finally{await b.close()}
})()
