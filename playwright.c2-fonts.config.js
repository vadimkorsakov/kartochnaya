const {defineConfig} = require('@playwright/test');
const {resolve} = require('node:path');
const base = require('./playwright.config');

// Optional physical file handoff between engines. The regular Chromium and
// standalone suites remain self-contained and do not require Firefox.
const reference = resolve('work/c2-fonts-reference.kartodoc');
module.exports = defineConfig({
  ...base, testMatch:'**/native-fonts.smoke.spec.js', workers:1,
  outputDir:'test-results/c2-fonts', reporter:[['list']],
  projects:[
    {name:'c2-fonts-source', grep:/connected catalog/, use:{browserName:'chromium'},
      metadata:{writeReference:reference}},
    {name:'c2-fonts-receiver', dependencies:['c2-fonts-source'], grep:/manual files resolve/,
      use:{browserName:'firefox',launchOptions:{}}, metadata:{readReference:reference}},
  ],
});
