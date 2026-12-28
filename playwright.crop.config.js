const {defineConfig}=require('@playwright/test');
const base=require('./playwright.config');
// Same prepared Firefox and app server as the repository's selection diagnostics.
module.exports=defineConfig({
  ...base,
  outputDir:'test-results/crop-firefox',
  reporter:[['list'],['json',{outputFile:'test-results/crop-firefox-results.json'}]],
  projects:[{name:'firefox-crop',testMatch:'**/crop-transaction.spec.js',use:{browserName:'firefox',launchOptions:{}}}],
});
