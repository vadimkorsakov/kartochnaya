// Тот же статический набор Netlify без копирования в work/.
const {createServer}=require('node:http')
const {readFile}=require('node:fs/promises')
const {resolve,extname,sep}=require('node:path')
const root=resolve(__dirname,'.run/netlify')
createServer(async(req,res)=>{
 try{
 const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname)
 const file=resolve(root,'.'+name+(name.endsWith('/')?'index.html':''))
 if(!file.startsWith(root+sep)||!['GET','HEAD'].includes(req.method))throw Error()
 const data=await readFile(file)
 res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.js':'text/javascript','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml','.json':'application/json'})[extname(file)]||'application/octet-stream','Cache-Control':'no-cache'})
 res.end(req.method==='HEAD'?undefined:data)
 }catch{res.writeHead(404).end()}
}).listen(4174,'127.0.0.1')
