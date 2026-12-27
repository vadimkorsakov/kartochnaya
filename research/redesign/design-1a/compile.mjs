import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const {primitive,semantic,component}=JSON.parse(fs.readFileSync('tokens.json'))
const block=(selector,values)=>selector+' {\n'+Object.entries(values).map(([k,v])=>'  --'+k+': '+(v.startsWith('$')?'var(--'+v.slice(1)+')':v)+';').join('\n')+'\n}\n'
fs.writeFileSync('tokens.css',block(':root',{...primitive,...semantic.shared,...semantic.light,...component})+block('[data-theme=dark]',semantic.dark))

const drawings=fs.readFileSync('icons.js','utf8')
const icons=[...drawings.matchAll(/(\w+):\['([^']+)','([^']+)'\]/gm)]
fs.writeFileSync('sprite.svg','<svg xmlns="http://www.w3.org/2000/svg">\n'+icons.map(([,id,title,d])=>'<symbol id="'+id+'" viewBox="0 0 24 24"><title>'+title+'</title><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="'+(id==='more'?3.5:1.75)+'" d="'+d+'"/></symbol>').join('\n')+'\n</svg>\n')
