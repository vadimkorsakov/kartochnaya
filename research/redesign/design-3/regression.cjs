// Run the repository suites in temporary copies, changing only storage addresses.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http')
const dir=path.resolve('work/checks-local'),main=path.resolve(process.argv[2])
fs.mkdirSync(dir,{recursive:true})
fs.cpSync(path.join(main,'tests/fixtures'),path.join(dir,'fixtures'),{recursive:true})
for(const file of ['helpers.js',...['inline-text','text-routing','text-m16','text-m16-android','rich-text-app'].map(k=>'mobile-'+k+'.spec.js')]){
 const src=fs.readFileSync(path.join(main,'tests',file),'utf8')
 fs.writeFileSync(path.join(dir,file),src.replaceAll('kartochnaya_local_v1','design3_lab_v1').replaceAll("'kartochnaya-mobile-text-editor'","'design3:kartochnaya-mobile-text-editor'"))
}
process.env.KARTOCHNAYA_M3_TEST_DEFAULT=require(path.join(main,'src/editor/mobile-rich-text/preference.mjs')).mobileTextEditorDefault
const server=http.createServer((req,res)=>{
 if(req.url==='/favicon.ico'){res.writeHead(204);res.end();return}
 res.setHeader('content-type','text/html; charset=utf-8')
 fs.createReadStream('mobile.html').pipe(res)
}).listen(0,'127.0.0.1',()=>{
 fs.writeFileSync(path.join(dir,'pw.cjs'),`module.exports={outputDir:'./test-results',workers:2,timeout:45000,expect:{timeout:7000},use:{locale:'ru-RU',baseURL:'http://127.0.0.1:${server.address().port}'},projects:[{name:'chromium'}]}`)
 require('node:child_process').spawn(process.execPath,[require.resolve('@playwright/test/cli'),'test','-c','pw.cjs','--reporter=list',...process.argv.slice(3)],{stdio:'inherit',cwd:dir}).on('exit',code=>{server.close();process.exitCode=code})
})
