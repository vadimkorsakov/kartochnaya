// Run from the repository root with PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.
import { build } from 'esbuild';
import { chromium } from 'playwright';
const {outputFiles} = await build({stdin:{contents:`
  export * from './src/cloud/google-drive/storage-budget.mjs';
  export * from './src/storage/indexeddb.mjs';`,resolveDir:process.cwd()},
  bundle:true,format:'iife',globalName:'c6',write:false});
const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args:['--enable-precise-memory-info']});
try {
  for (const count of [100,1000,10000]) {
    const page = await browser.newPage();
    await page.route('https://c6.test/',route=>route.fulfill({contentType:'text/html',body:'<title>Storage</title>'}));
    await page.goto('https://c6.test/');
    await page.addScriptTag({content:outputFiles[0].text});
    console.log(await page.evaluate(async count=>{
      const db = await c6.openDatabase();
      const scope = {clientId:'client',accountId:'user',projectId:'studio'};
      const bytes = new Uint8Array(4096);
      for (let i=0;i<count;i+=100) {
        await c6.runStoreTransaction(db,['cloud_docs','cloud_catalog'],'readwrite',access=>{
          for (let j=i;j<i+100;j++) {
            const id = {...scope,docId:'doc'+j,revisionId:'r'+j};
            access('cloud_catalog').put({...id,sourceFileId:'f'+j,sourceSizeBytes:bytes.length,
              sourceSha256:'a'.repeat(64),head:true,title:'Макет '+j,lastAccessedAt:(j*7919)%count});
            access('cloud_docs').put({...id,verified:true,bytes,byteLength:bytes.length,sha256:'a'.repeat(64)});
          }
        });
      }
      let heap = 0, gap = 0, last = performance.now();
      const sample = ()=>{
        heap = Math.max(heap,performance.memory.usedJSHeapSize);
        const now = performance.now();
        gap = Math.max(gap,now-last);
        last = now;
      };
      const timer = setInterval(sample,16);
      const start = performance.now();
      const full = await c6.inventory(db,scope);
      const end = performance.now();
      const plan = await c6.inventory(db,scope,()=>false,true);
      const sorted = performance.now();
      const order = c6.lru(plan.candidates);
      const stop = performance.now();
      sample();
      clearInterval(timer);
      if (order.length!==count || full.available!==count*4096 || order[0].time!==0) throw Error('inventory mismatch');
      db.close();
      return {count,inventoryMs:end-start,planMs:sorted-end,lruMs:stop-sorted,heapMB:heap/1e6,maxTickMs:gap,available:full.available};
    },count));
    await page.close();
  }
} finally { await browser.close(); }
