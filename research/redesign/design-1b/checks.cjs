// Настройки прогона без изменения конфигурации приложения и эталонов.
const cloud=process.env.MOCK_DRIVE==='1'
const pwa=cloud&&process.env.PWA_COPY==='1'
const root=require('node:path').resolve(__dirname,'../../..')
const base=require(root+(cloud?'/playwright.netlify.config.js':'/playwright.config.js'))
module.exports={...base,testDir:pwa?__dirname+'/.run/pwa-check/tests':root+'/tests',
  testIgnore:cloud&&!pwa?'**/netlify.spec.js':base.testIgnore,
  webServer:{...base.webServer,cwd:root,command:cloud?'node research/redesign/design-1b/server.cjs':base.webServer.command},
  workers:cloud?1:2,outputDir:__dirname+'/.run/'+(pwa?'pwa-test':cloud?'drive':'local'),
  reporter:[['dot']],projects:base.projects.slice(0,1),
  use:{...base.use,launchOptions:{...base.use.launchOptions,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']}}}
