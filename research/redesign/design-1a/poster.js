// Original vector print. All document colours are literal, independent of the UI.
const prints=[
 ['Камчатка','#ffeed0','#fa5029','#102f42','#1b5965','#46989a','56° 07′ N   160° 38′ E'],
 ['Алтай','#f6e5c4','#e4972e','#172e28','#395441','#9caa74','50° 43′ N   86° 59′ E'],
 ['Сахалин','#f5e1dc','#d72c49','#281c3a','#524068','#ad7799','50° 41′ N   142° 57′ E'],
 ['Курилы','#d9e8ed','#ff7750','#152743','#275689','#6199b4','45° 01′ N   147° 52′ E']
]
const bounds=[[38,88,564,139],[38,35,564,37],[300,250,260,260],[0,318,640,272],[0,530,640,270],[0,0,640,800]]
function poster(i=0,selected=-1){
 const [title,paper,red,navy,sea,foam,coords]=prints[i]
 let seed=762+i
 const rnd=()=>((seed=seed*16807%2147483647)/2147483647)
 const repeat=(n,fn)=>Array.from({length:n},(_,j)=>fn(j)).join('')
 const line=(d,c,w=1)=>'<path d="'+d+'" stroke="'+c+'" stroke-width="'+w+'" fill="none"/>'
 const shape=(d,c)=>'<path d="'+d+'" fill="'+c+'"/>'
 const txt=(x,y,n,s,c=navy,attr='')=>'<text x="'+x+'" y="'+y+'" font-size="'+n+'" fill="'+c+'" '+attr+'>'+s+'</text>'
 const ridge=(y,h)=>'M0 '+y+repeat(32,j=>' L'+(j+1)*20+' '+Math.round(y-18*Math.sin(j/3)-rnd()*h))+'V800H0Z'
 const box=bounds[selected]
 return '<svg class="print" viewBox="0 0 640 800" role="img" aria-label="Плакат '+title+'" font-family="Arial,sans-serif">'+
 '<svg width="640" height="800" overflow="hidden"><rect width="640" height="800" fill="'+paper+'"/>'+
 txt(42,58,16,'АТЛАС  /  РОССИЯ',navy,'letter-spacing="3" font-weight="bold"')+
 txt(598,58,16,'ВЫПУСК   0'+(i+1),navy,'text-anchor="end" letter-spacing="2"')+
 line('M42 78H598',navy,1.6)+
 txt(34,198,134,title,navy,'font-family="Georgia,serif" font-weight="bold" letter-spacing="-6" textLength="564" lengthAdjust="spacingAndGlyphs"')+
 txt(42,251,15,coords,navy,'letter-spacing="2"')+
 '<circle cx="430" cy="380" r="130" fill="'+red+'"/>'+
 repeat(7,j=>{let x=74+rnd()*157,y=298+rnd()*66;return line('M'+x+' '+y+'q8 -1 13 5 4 -8 14 -9',navy,2.4)})+
 shape(ridge(480,53),foam)+shape(ridge(500,37),sea)+
 shape('M-20 558L71 503 108 495 143 465 178 452 242 396 284 366 311 332 326 329 342 319 362 324 395 370 425 393 465 441 513 463 561 505 650 531V600H0Z',navy)+
 shape('M84 512L180 451 242 396 284 366 311 332 326 329 342 319 362 324 395 370 425 393 465 441 422 413 392 382 403 403 371 365 359 344 373 386 353 363 354 397 339 349 305 421 318 373 268 428 286 395 250 421 213 462 234 426 166 480 171 466Z',paper)+
 repeat(60,j=>{let dx=rnd()*2-1,y=369+rnd()*123,x=340+dx*(y-330)*1.13;return shape('M'+x+' '+y+'l'+(dx*45-5)+' '+(rnd()*46+6)+' -10 6z',j%3?sea:foam)})+
 shape(ridge(556,24),sea)+shape('M0 536H640V800H0Z',foam)+
 repeat(120,j=>line('M'+(rnd()*630)+' '+(537+rnd()*178)+'q13 -4 '+(rnd()*88+12)+' 0',j%4?sea:paper,1+rnd()*3))+
 repeat(5,j=>shape('M-10 '+(550+j*38)+'q90 -24 198 18t215 7 260 -22v67H-10z',j%2?sea:navy))+
 repeat(55,j=>line('M'+(rnd()*680-60)+' '+(580+rnd()*157)+'q25 -5 '+(rnd()*87+12)+' 1',j%5?foam:paper,1.3))+
 shape('M0 484L32 498 49 521 97 538 122 571 186 594 210 622 245 637 0 676Z',navy)+
 repeat(42,j=>{let x=rnd()*155,y=510+x*.63+rnd()*24,h=rnd()*70+20;return shape('M'+x+' '+y+'l9 0 -7 -12 6 1 -6 -15 4 2 -7 -'+(h*.55)+' -7 '+(h*.55)+' 4 -1 -7 17 4 -1 -6 15Z',navy)})+
 shape('M0 742Q165 704 313 737T640 698V800H0Z',navy)+
 txt(42,769,16,i===1?'ГОРНЫЕ ХРЕБТЫ':'БЕРЕГА ТИХОГО ОКЕАНА',paper,'letter-spacing="3"')+
 txt(598,769,16,'0'+(i+1)+'   /   04',paper,'text-anchor="end"')+
 '</svg>'+(box?selection(...box):'')+'</svg>'
}
function selection(x,y,w,h){
 const outline='<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" fill="none" vector-effect="non-scaling-stroke" '
 return '<g class="selection">'+outline+'stroke="var(--halo)" stroke-width="4"/>'+outline+'stroke="var(--action)" stroke-width="1.6"/>'+
 [x,x+w].flatMap(a=>[y,y+h].map(b=>'<rect x="'+(a-6)+'" y="'+(b-6)+'" width="12" height="12" fill="var(--halo)" stroke="var(--action)" stroke-width="2" vector-effect="non-scaling-stroke"/>')).join('')+'</g>'
}
