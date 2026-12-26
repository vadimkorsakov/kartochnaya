import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const docs='../../../docs/redesign/design-1a'
const json=f=>JSON.parse(fs.readFileSync(f,'utf8'))
const findings=json(docs+'/findings.json')
const fields='id area platform severity evidence currentBehavior impact recommendation affectedFiles dependencies effort acceptanceCriteria'.split(' ')
assert.equal(new Set(findings.map(f=>f.id)).size,findings.length)
const cache=new Map()
let links=0
function checkLink(href){
 if(/^https?:/.test(href))return
 const [rel,line]=href.split('#L')
 const f=path.resolve(docs,rel)
 assert(fs.existsSync(f),href)
 if(line){
 if(!cache.has(f))cache.set(f,fs.readFileSync(f,'utf8').split('\n').length)
 assert(+line>0&&+line<=cache.get(f),href)
 }
 links++
}
for(const f of findings){
 assert(/^VIS-\d{3}$/.test(f.id))
 for(const k of fields)assert(f[k]?.length,k)
 for(const loc of f.affectedFiles)checkLink('../../../'+loc.replace(':','#L'))
 for(const proof of f.evidence)if(proof.endsWith('.jpg'))checkLink(proof)
}
for(const name of fs.readdirSync(docs).filter(f=>f.endsWith('.md'))){
 for(const m of fs.readFileSync(path.join(docs,name),'utf8').matchAll(/\]\(([^)]+)\)/g))checkLink(m[1])
}
for(const f of fs.readdirSync('.').filter(f=>f.endsWith('.json')))json(f)
json('zoom/manifest.json')
const sprite=fs.readFileSync('sprite.svg','utf8')
const ids=[...sprite.matchAll(/<symbol id="(\w+)"/g)].map(m=>m[1])
assert.equal(new Set(ids).size,108)
for(const [,key] of fs.readFileSync(docs+'/icon-map.md','utf8').matchAll(/\| `(\w+)`/g))assert(ids.includes(key),key)
const changes=execFileSync('git',['status','--porcelain','-uall'],{cwd:'../../../',encoding:'utf8'}).trimEnd()
for(const change of changes.split(/\r?\n/).filter(Boolean))assert(/^(?:docs|research)\/redesign\/design-1a\//.test(change.slice(3)),change)
console.log({links,findings:findings.length,icons:ids.length,shots:fs.readdirSync('shots').length})
