const {defineConfig}=require('@playwright/test');
const base=require('./playwright.config');

module.exports=defineConfig({
 ...base,
 testDir:'./tests/mobile-wysiwyg-m20',
 testMatch:'**/*.experiment.js',
 workers:1,
 outputDir:'work/mobile-m20/artifacts',
 reporter:[['list'],['json',{outputFile:'work/mobile-m20/results.json'}]],
 projects:[
  {name:'chromium-m20',use:{browserName:'chromium'}},
  ...(process.env.KARTOCHNAYA_M202_FIREFOX==='1'?[{
   name:'firefox-m202',grep:/M2\.0\.2 static/,use:{browserName:'firefox',launchOptions:{},hasTouch:false,isMobile:false},
  }]:[]),
 ],
 use:{...base.use,viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'},
});
