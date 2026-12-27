const {chromium}=require('playwright')
const assert=require('node:assert/strict')
;(async()=>{
 const b=await chromium.launch()
 try{
  const p=await b.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url())})
  await p.context().setOffline(true)
  p.setDefaultTimeout(4500)
  await p.goto(require('node:url').pathToFileURL(process.cwd()+'/mobile.html').href)
  await p.locator('#homeEditorBtn').tap()
  await p.locator('#mobileSeriesToggle').tap()
  await p.locator('#mobileSeriesAdd').tap()
  await p.locator('#seriesCreateBlank').tap()
  await p.locator('#mobileSeriesToggle').tap()
  const tiles=p.locator('#mobileSeriesList > *')
  await tiles.nth(1).waitFor()
  await p.waitForTimeout(300)
  console.log(await tiles.evaluateAll(es=>es.map(e=>[e.className,e.textContent.slice(0,30)])))
  await p.screenshot({path:'shots/switch.jpg'})
  await tiles.first().tap()
  await p.waitForTimeout(700)
  await p.reload()
  await p.locator('#homeEditorBtn').tap()
  await p.locator('#mobileSeriesToggle').tap()
  await tiles.nth(1).waitFor()
  const state=await p.evaluate(async()=>({
   names:(await indexedDB.databases()).map(x=>x.name),
   keys:[...Object.keys(localStorage),...Object.keys(sessionStorage)]
  }))
  assert.deepEqual(state.names,['design3_lab_v1'])
  assert.ok(state.keys.every(key=>key.startsWith('design3:')))
  assert.deepEqual(errors,[])
  console.log(state)
 }finally{await b.close()}
})()
