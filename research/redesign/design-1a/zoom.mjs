import {chromium} from 'playwright'
import {fileURLToPath,pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const ext=fileURLToPath(new URL('zoom',import.meta.url))
const ctx=await chromium.launchPersistentContext('',{channel:'chromium',viewport:{width:1440,height:900},args:['--log-file=NUL','--disable-extensions-except='+ext,'--load-extension='+ext]})
try{
const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:4500})
const p=ctx.pages()[0]
await p.goto(pathToFileURL(process.cwd()+'/index.html').href)
for(const scale of [1,1.25,1.5,2]){
 const actual=await worker.evaluate(async factor=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});await chrome.tabs.setZoom(tab.id,factor);return chrome.tabs.getZoom(tab.id)},scale)
 await p.waitForTimeout(200)
 const dims=await p.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio,document.body.scrollWidth,$('#app').scrollWidth,$('.art').clientWidth])
 console.log(scale,actual,dims)
 assert(Math.abs(actual-scale)<.01&&Math.abs(dims[0]-1440/scale)<2&&dims[3]<=dims[0]&&dims[4]<=dims[0])
}
}finally{await ctx.close()}
