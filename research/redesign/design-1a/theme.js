const root=document.documentElement
const system=matchMedia('(prefers-color-scheme: dark)')
const palette=['#3659dc','#8050cc','#cd387f','#198351','#df610e','#ffd90c','#d92b35','#008d94']
let prefs={theme:'system',color:palette[0]}
try{Object.assign(prefs,JSON.parse(localStorage.getItem('design1a')))}catch{}
const rgb=h=>h.slice(1).match(/../g).map(x=>parseInt(x,16))
const hex=v=>'#'+v.map(x=>Math.max(0,Math.min(255,Math.round(x))).toString(16).padStart(2,'0')).join('')
const linear=x=>(x/=255)<=.04045?x/12.92:((x+.055)/1.055)**2.4
const lum=c=>rgb(c).map(linear).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0)
function contrast(a,b){const x=lum(a)+.05,y=lum(b)+.05;return Math.max(x,y)/Math.min(x,y)}
function mix(a,b,t){const end=rgb(b);return hex(rgb(a).map((v,i)=>v+(end[i]-v)*t))}
function derive(seed,bg,field,desk,ink){
 // Keep the seed if possible. Search toward the theme's foreground.
 const ok=c=>[bg,field,desk,mix(bg,c,.09)].every(x=>contrast(c,x)>=4.6)
 let action=seed
 if(!ok(seed)){
 let lo=0,hi=1
 for(let i=0;i<12;i++){
 const t=(lo+hi)/2
 if(ok(mix(seed,ink,t)))hi=t
 else lo=t
 }
 action=mix(seed,ink,hi)
 }
 return {action,halo:lum(action)>.18?'#10141a':'#ffffff',tint:mix(bg,action,.09),over:mix(bg,action,.06),press:mix(bg,action,.15),on:contrast(action,'#ffffff')>=4.5?'#ffffff':'#000000'}
}
function theme(changes={}){
 Object.assign(prefs,changes)
 if(!/^#[\da-f]{6}$/i.test(prefs.color))prefs.color=palette[0]
 root.dataset.theme=prefs.theme==='system'?(system.matches?'dark':'light'):prefs.theme
 const css=getComputedStyle(root)
 const colors=derive(prefs.color,...['surface','field','desk','ink'].map(k=>css.getPropertyValue('--'+k).trim()))
 for(const [k,v] of Object.entries(colors))root.style.setProperty('--'+k,v)
 try{localStorage.setItem('design1a',JSON.stringify(prefs))}catch{}
}
theme()
system.addEventListener('change',()=>theme())
