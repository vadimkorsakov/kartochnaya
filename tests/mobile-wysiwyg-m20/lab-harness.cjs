const {readFile}=require('node:fs/promises');
const {join}=require('node:path');
const {build}=require('esbuild');
const {expect}=require('@playwright/test');
const {patch}=require('../mobile-wysiwyg-m0/harness.cjs');

const word='красное', original=patch().text;
const start=original.indexOf(word),end=start+word.length;
const fixture=(extra={})=>{
 const e={type:'text',...patch(),w:300,h:470,...extra};
 if(!extra.text){
  const at=e.text.indexOf('обычный');
  e.textRuns.find(r=>r.start===at).style.fontWeight='700';
 }
 return e;
};
const wip=page=>page.evaluate(()=>m20.state());
const at=(page,anchor,focus=anchor)=>page.evaluate(([a,f])=>m20.select(a,f),[anchor,focus]);
const expected=(page,start,end,text)=>page.evaluate(args=>m20.expected(...args),[start,end,text]);
const waitClean=page=>expect.poll(async()=>(await wip(page)).clean).toBe(true);
const waitRecovery=page=>expect(page.locator('#recover')).toBeVisible();

let files;
async function install(page,e=fixture(),options={}){
 files??=Promise.all([
  readFile(join(__dirname,'lab.html'),'utf8'),
  readFile(join(__dirname,'../../src/styles/legacy-01.css'),'utf8'),
  build({entryPoints:[join(__dirname,'lab.mjs')],bundle:true,format:'iife',platform:'browser',write:false}),
 ]);
 const [html,css,bundle]=await files;
 const styles=css.split('\n').filter(line=>/^\.(inline-wysiwyg|wysiwyg-canvas-ink)/.test(line)).join('\n');
 const origin=options.nativeFlow?'https://m202.invalid':'';
 await page.route('**/__m20/lab.html',route=>route.fulfill({contentType:'text/html; charset=utf-8',
  headers:options.nativeFlow?{'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"}:{},
  body:html.replace('</style>',styles+'\n</style>')}));
 await page.route('**/__m20/lab.js',route=>route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text}));
 await page.goto(origin+'/__m20/lab.html');
 if(options.fixtureFont){
  const bytes=await readFile(join(__dirname,'../fixtures/fonts/DejaVuSans.ttf'));
  await page.evaluate(async data=>{
   const face=new FontFace('M202 Fixture',Uint8Array.from(atob(data),c=>c.charCodeAt(0)));
   document.fonts.add(await face.load());
  },bytes.toString('base64'));
 }
 await page.evaluate(([e,options])=>m20.open(e,options),[e,options]);
}
module.exports={original,start,end,fixture,wip,at,expected,waitClean,waitRecovery,install};
