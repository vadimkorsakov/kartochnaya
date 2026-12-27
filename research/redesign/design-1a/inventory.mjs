import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const base='../../../',docs=base+'docs/redesign/design-1a/'
const paths=execFileSync('git',['ls-files','src','integrations/figma/src','scripts/compile-html.mjs','tests'],{cwd:base,encoding:'utf8'}).trim().split(/\r?\n/)
const stats={},sites=[],icons=new Map(),symbols=[],rules={},selectors={},png={}
function add(group,value){
 const list=stats[group]??=new Map()
 list.set(value,(list.get(value)||0)+1)
}
function icon(key,where,label){
 const item=icons.get(key)??{where,label,count:0}
 item.count++
 if(!item.label)item.label=label
 icons.set(key,item)
}
const link=(path,line)=>'['+path.replace('src/','')+':'+line+']('+base+path+'#L'+line+')'
const clean=s=>s.replace(/[|<>]/g,' ').replace(/\s+/g,' ').trim()
for(const path of paths){
 if(path.includes('/inline-icons/')){
 const buf=fs.readFileSync(base+path)
 png[path.split('/').pop()]=buf.readUInt32BE(16)+'×'+buf.readUInt32BE(20)
 }
 if(!/\.(?:[cm]?js|html|ts|css)$/.test(path)||path.startsWith('tests/'))continue
 const src=fs.readFileSync(base+path,'utf8'),css=path.endsWith('.css')
 let fn='',dyn=0,inline=0,svg=0,ids=[],fns=[]
 const ui=!/diagnostics\/m21|^scripts/.test(path)
 for(const [i,row] of src.split('\n').entries()){
 const where=link(path,i+1)
 const name=row.match(/^\s*(?:export )?(?:async )?function ([\w$]+)/)?.[1]
 if(name)fn=name
 const hits=row.match(/innerHTML\s*[+=]|insertAdjacentHTML|createElement\(|showModal\(|<button\b/g)?.length||0
 const styles=row.match(/\bstyle\s*=\s*["']|\.style(?:\.|\[)|setAttribute\(['"]style/g)?.length||0
 inline+=styles;dyn+=hits
 if((hits||styles)&&fn&&!fns.includes(fn))fns.push(fn)
 for(const m of row.matchAll(/\bid=["']([\w-]+)["']/g))ids.push('[#'+m[1]+']('+base+path+'#L'+(i+1)+')')
 if(css){
 for(const m of row.matchAll(/([^{}]+)\{([^{}]+)\}/g)){
 const sel=m[1].trim(),body=m[2].trim()
 const key=sel+'{'+body+'}'
 rules[key]=(rules[key]||0)+1
 selectors[sel]=(selectors[sel]||0)+1
 if(/::?(before|after)/.test(sel)&&/content\s*:/.test(body))icon('CSS '+sel,where,body.match(/content\s*:\s*([^;]+)/)?.[1])
 }
 for(const m of row.matchAll(/(?:min|max)-(?:width|height)\s*:\s*([\d.]+px)\s*\)/g))add('breakpoint',m[0].slice(0,-1))
 }
 if(ui&&(css||path.endsWith('html')||hits||styles||/<style>|(?:color|background|border)\s*:/i.test(row))){
 const blocks=css||path.endsWith('html')?row:[...row.matchAll(/style=["']([^"']*)["']|(?:^|[{}])([^{}]*?(?:color|background|border)\s*:[^{}]*)(?=\})/ig)].map(x=>x[1]||x[2]).join(';')
 for(const m of blocks.matchAll(/(?:^|[;{"])\s*([\w-]+)\s*:\s*([^;}<"]+)/g)){
 const k=m[1],v=m[2].trim()
 if(/^(?:font-size|font-weight|font-family|padding(?:-\w+)?|margin(?:-\w+)?|gap|border-radius|box-shadow|text-shadow|height|min-height|z-index|line-height)$/.test(k))add(k,v)
 if(/^border(?:-(?:top|bottom|left|right))?(?:-width)?$/.test(k))add('border width',v.split(' ')[0])
 if(/^(color|background(?:-color)?|border[\w-]*|outline|box-shadow|text-shadow|--[\w-]+)$/.test(k)&&!/[\x24]|url\(/.test(v)){
 for(const c of v.matchAll(/#[a-f\d]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)|\b(?:white|black|transparent)\b/ig))add(k.startsWith('--')?'token literal':'direct literal',c[0].toLowerCase())
 }
 }
 }
 if(!ui)continue
 svg+=(row.match(/<svg\b/g)||[]).length
 for(const m of row.matchAll(/<button\b([^>]*)>([^<]{0,80})/g)){
 const label=m[1].match(/(?:aria-label|title|id)="([^"]+)"/)?.[1]
 for(const s of m[2].matchAll(/[\p{Extended_Pictographic}\u2190-\u2bff×±−+…≡]/gu))icon(s[0],where,label||m[2])
 }
 for(const m of row.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/g))icon('SVG '+(symbols.push(where)),where,fn||row.slice(Math.max(0,m.index-90),m.index).match(/(?:aria-label|title|id)="([^"]+)"/)?.[1])
 for(const m of row.matchAll(/[\p{Extended_Pictographic}\u2190-\u2bff×±−…≡]/gu))if(!icons.has(m[0]))icon(m[0],where,fn)
 }
 sites.push({path,lines:src.split('\n').length,dyn,inline,svg,ids:[...new Set(ids)],fns})
}
const sorted=Object.fromEntries(Object.entries(stats).map(([k,v])=>[k,Object.fromEntries([...v].sort((a,b)=>b[1]-a[1]))]))
const sum=l=>l.reduce((a,b)=>a+b,0)
const result={files:sites.length,inline:sum(sites.map(s=>s.inline)),markup:sum(sites.map(s=>s.dyn)),svgStarts:sum(sites.map(s=>s.svg)),png,cssRules:sum(Object.values(rules)),duplicates:sum(Object.values(rules).map(n=>n-1)),repeatedSelectors:Object.values(selectors).filter(n=>n>1).length,values:sorted}
fs.writeFileSync('metrics.json',JSON.stringify(result,null,2))
const table=Object.entries(sorted).map(([k,v])=>[k,sum(Object.values(v)),Object.keys(v).length,clean(Object.entries(v).slice(0,6).map(([x,n])=>x+' × '+n).join(', '))].join(' | ')).join('\n')
console.log({...result,values:undefined},table)
fs.writeFileSync(docs+'atlas.md',['# Указатель исходников','Срез по строкам. Для функций указано ближайшее предшествующее объявление, включая вложенные. Нули означают отсутствие совпадений по шаблону.','','Метрика | Вхождений | Вариантов | Частые значения','---|---:|---:|---',table,'','Источник | HTML / DOM | style | svg | Символы и селекторы','---|---:|---:|---:|---',...sites.map(s=>[link(s.path,1),s.dyn,s.inline,s.svg,[...s.fns,...s.ids].join(', ')||'—'].join(' | ')),''].join('\n'))
fs.writeFileSync(docs+'glyphs.md',['# Индекс кандидатов в пиктограммы','Включает пунктуацию, декоративные псевдоэлементы и математические знаки. См. [правила переноса](iconography.md). Для SVG указан порядковый номер однострочного литерала.','','Знак | Первое место | Контекст | Совпадения','---|---|---|---:',...[...icons].map(([key,{where,label,count}])=>[clean(key),where,clean(label||'—').slice(0,88),count].join(' | ')),''].join('\n'))

const drawings=Object.fromEntries([...fs.readFileSync('icons.js','utf8').matchAll(/(\w+):\['([^']+)','([^']+)'\]/g)].map(m=>[m[1],m[2]]))
const replacement={typography:'font',textFit:'fit',image:'photo',rect:'square',color:'fill',align:'left',spacing:'spacing',duplicate:'copy',delete:'trash',eyeOff:'hide',alignLeft:'left',alignRight:'right',alignCenter:'center',alignJustify:'justify',chevronRight:'forward',chevronDown:'down',folder:'assets',sliders:'settings',pipette:'picker',mobilePipette:'picker',mobileFont:'font',mobileSize:'size',mobileFormat:'bold',mobileSpacing:'tracking',mobileStroke:'stroke',mobileEffects:'effects',mobileUnlock:'unlock',exchange:'replace',synced:'sync',alert:'warning',clock:'history',refresh:'sync',card:'photo',save:'import',format:'bold',paint:'fill',aleft:'objectLeft',aright:'objectRight',atop:'alignTop',abottom:'alignBottom',ahcenter:'objectCenter',avcenter:'alignMiddle',backward:'lower'}
const rows=[]
function entry(key,source,problem,target=replacement[key]||key){
 if(!drawings[target])throw Error(key)
 rows.push([key,source,drawings[target],problem,'`'+target+'`'].join(' | '))
}
for(const k in png)entry(k,'[PNG]('+base+'src/assets/inline-icons/'+k+')','Растр 512, фиксированная графика',k.split('.')[0])
const editor='src/editor.js',cloud='src/cloud/google-drive/library-view.mjs'
for(const [file,start,end] of [[editor,909,935],[editor,5674,5676],[editor,8659,8659],[editor,9142,9146],[cloud,3,27]]){
 const lines=fs.readFileSync(base+file,'utf8').split('\n')
 for(let i=start;i<=end;i++){
 for(const m of lines[i-1].matchAll(/(?:iconPaths\.(\w+)=|(\w+):)\s*'([^']+)'/g)){
 const key=m[1]||m[2],glyph=start===8659
 const target=(start===9142?{forward:'up',back:'rear'}[key]:file===cloud?{right:'forward'}[key]:null)||replacement[key]||key
 entry(glyph?key+' '+m[3]:key,link(file,i),glyph?'Зависит от шрифта':'Отдельный словарь',target)
 }
 }
}
fs.writeFileSync(docs+'icon-map.md',['# Перенос именованных иконок','Назначение уточняется подписью действия. Повторы отражают повторные определения. Для облачной загрузки на устройство нужен текст «Скачать», для импорта в документ «Импорт».','','Сейчас | Место | Роль | Причина | Новый ключ','---|---|---|---|---',...rows,''].join('\n'))
console.log(rows.length,Object.keys(drawings).length)
