const {chromium}=require('playwright')
const {pathToFileURL}=require('url')
;(async()=>{
 const b=await chromium.launch()
 try{
 for(const agent of [false,true]){
 const p=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,...(agent?{userAgent:'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36'}:{})})
 if(agent){
 const ua=await p.evaluate(()=>navigator.userAgent)
 const cdp=await p.context().newCDPSession(p)
 await cdp.send('Emulation.setUserAgentOverride',{userAgent:ua,userAgentMetadata:{brands:[{brand:'Google Chrome',version:'141'}],platform:'Android',platformVersion:'',architecture:'',model:'',mobile:true}})
 }
 p.setDefaultTimeout(3000)
 await p.context().setOffline(true)
 await p.goto(pathToFileURL(process.cwd()+'/mobile.html').href)
 const shot=async n=>{await p.waitForTimeout(280);await p.screenshot({path:'shots/'+n+'.jpg',quality:88})}
 const tap=s=>p.locator(s).first().tap()
 const tool=k=>tap('[data-mobile='+k+']:visible')
 const layer=async name=>{
   await tool('layers')
   await p.locator('#mobileLayerList .layer-name').filter({hasText:name}).first().tap()
   await tap('#mobileLayersClose')
 }
 if(!agent){
 for(const key of ['settings','export','workspace']){
 await tap('[data-home-nav='+key+']')
 await shot(key)
 }
 }
 await tap('#homeEditorBtn')
 if(agent){
 await layer('Заголовок')
 await tool('edit')
 await shot('rich')
 console.log('rich',await p.locator('#mobileRichText:visible').count())
 continue
 }
 for(const [name,id] of [['Скульптура','photo'],['Салатовая','shape'],['Группа','group'],['Заголовок','text']]){
 await layer(name)
 await shot(id)
 const order=await p.locator('#mobileContext button').evaluateAll(bs=>bs.map(b=>b.dataset.mobile))
 console.log(id,order.join(' '))
 if(id==='text')console.log(await p.locator('#mobileContext,#mobileConfirm,#mobileContext button').evaluateAll(bs=>bs.slice(0,7).map(b=>[b.id,b.offsetLeft,b.offsetWidth,getComputedStyle(b).paddingRight])))
 const key={photo:'crop',shape:'stroke',text:'color'}[id]
 if(key&&order.includes(key)){
 await p.locator('#mobileContext [data-mobile='+key+']').evaluate(el=>el.scrollIntoView({inline:'center'}))
 await tool(key)
 await shot(key)
 }
 await p.reload()
 await tap('#homeEditorBtn')
 }
 await p.close()
 }
 }finally{await b.close()}
})()
