import test from 'node:test';
import assert from 'node:assert/strict';
import {fontDeclarationSize,richTextFont,resolveRichTextStyle,richTextSpans,retainRichTextSizeBase,usesRichTextLayout,supportsHorizontalTextLayout,createRichTextLayoutEngine} from '../src/render/rich-text-layout.mjs';
import {paragraphListLimits,paragraphListMinimums} from '../src/model/paragraph-style.mjs';

const base={text:'А😀 Б',fontSize:20,fontWeight:'500',fontStyle:'oblique',textColor:'#123456',letterSpacing:2};
test('explicit keys win within a scope, run aliases override the base, missing keys inherit',()=>{
 assert.equal(resolveRichTextStyle(base,{bold:true}).fontWeight,'700');
 assert.equal(resolveRichTextStyle(base,{bold:false}).fontWeight,'400');
 assert.equal(resolveRichTextStyle(base,{bold:true,fontWeight:'300'}).fontWeight,'300');
 assert.equal(resolveRichTextStyle(base,{italic:false}).fontStyle,'normal');
 assert.equal(resolveRichTextStyle(base,{italic:false,fontStyle:'italic'}).fontStyle,'italic');
 assert.equal(resolveRichTextStyle({...base,bold:true,italic:true}).fontWeight,'500');
 assert.equal(resolveRichTextStyle({...base,bold:true,italic:true}).fontStyle,'oblique');
 assert.deepEqual(resolveRichTextStyle(base,{textColor:'red'}),{fontFamily:'Arial',fontWeight:'500',fontStyle:'oblique',fontSize:20,baselineShift:'normal',fillOpacity:100,strokeOpacity:100,strokeStyle:'solid',textColor:'red',letterSpacing:2,lineHeight:1.15,underline:false,strikethrough:false,strokeWidth:0,stroke:'#000000'});
});
test('render projection repairs UTF-16 ranges without mutating source or unknown properties',()=>{
 const e={...base,textRuns:[{start:2,end:3,style:{fontSize:40,underline:true,baselineShift:'super',fontFeatures:{liga:0}}}]};
 const before=structuredClone(e),spans=richTextSpans(e);
 assert.equal(spans.map(s=>s.text).join(''),e.text);
 assert.equal(spans[1].text,'😀');assert.equal(spans[1].style.fontSize,40);
 // The previously reserved baselineShift now changes geometry. Other extensions stay source-only.
 assert.equal(spans[1].style.underline,true);assert.equal(spans[1].style.baselineShift,'super');assert.match(richTextFont(spans[1].style), /26px/);assert.deepEqual(e,before);
 retainRichTextSizeBase(e);assert.equal(e.textRunsBaseFontSize,20);
 e.fontSize=10;assert.equal(richTextSpans(e)[1].style.fontSize,20);
 assert.deepEqual(e.textRuns,before.textRuns);
});
test('plain horizontal text uses the shared painter while specialized modes keep their own geometry',()=>{
 assert.equal(supportsHorizontalTextLayout({...base}),true);
 assert.equal(supportsHorizontalTextLayout({...base,textAlign:'justify'}),true);
 assert.equal(supportsHorizontalTextLayout({...base,textRuns:[]}),true);
 assert.equal(supportsHorizontalTextLayout({...base,textRuns:[{start:0,end:1,style:{textColor:'red'}}]}),true);
 for(const patch of [{textMode:'vertical'},{textMode:'path'},{textMode:'boundary'},{mobileArcRadius:30}])
  assert.equal(supportsHorizontalTextLayout({...base,...patch}),false);
});
test('sparse-run editing predicate continues to distinguish plain layers',()=>{
 for(const patch of [{textRuns:undefined},{textRuns:[]},{textMode:'vertical'},{textMode:'path'},{textMode:'boundary'},{mobileArcRadius:30}])
  assert.equal(usesRichTextLayout({...base,textRuns:[{start:0,end:1,style:{bold:true}}],...patch}),false);
});
test('bounded measurement cache reuses layouts and invalidates on font completion/error',()=>{
 let calls=0;const events={};
 const context={measureText(text){calls++;const size=parseFloat(this.font.match(/([\d.]+)px/)[1]);return {width:[...text].length*size/2,fontBoundingBoxAscent:size*.8,fontBoundingBoxDescent:size*.2}}};
 const engine=createRichTextLayoutEngine(context,{size:0,addEventListener:(name,fn)=>events[name]=fn});
 const e={...base,w:80,h:200,textRuns:[{start:1,end:3,style:{fontSize:40}}]};
 const first=engine.layout(e),count=calls;assert.equal(engine.layout(e),first);assert.equal(calls,count);
 assert.equal(first.rows.flatMap(r=>r.fragments).map(p=>p.text).join(''),base.text);
 const next=engine.layout({...e,w:40});assert.notEqual(next,first);
 assert.ok(next.rows.length>first.rows.length);
 for(const name of ['loadingdone','loadingerror']){events[name]();const before=calls;assert.notEqual(engine.layout(e),first);assert.ok(calls>before)}
});

test('source intervals preserve UTF-16, hard/soft wraps, empty rows and CR compatibility',()=>{
 const context={measureText(text){return {width:[...text].length*10,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4}}};
 const engine=createRichTextLayoutEngine(context);
 for(const text of ['', '\n', '\n\n', 'A😀👩‍💻Б\n\nC\n', 'AB\r\nC\rD\r', 'alpha     beta']){
  const rows=engine.layout({text,w:35,h:100,fontSize:20,textRuns:[{start:1,end:3,style:{textColor:'red'}}]}).rows;
  assert.equal(rows[0].start,0);assert.equal(rows.at(-1).nextStart,text.length);
  const boundaries=new Set([0,text.length,...Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text),p=>p.index)]);
  for(let i=0;i<rows.length;i++){
   const row=rows[i];assert.ok(row.start<=row.end&&row.end<=row.nextStart);
   if(i+1<rows.length)assert.equal(row.nextStart,rows[i+1].start);
   assert.equal(row.softWrap,i+1<rows.length&&row.end===row.nextStart);
   if(row.nextStart>row.end)assert.match(text.slice(row.end,row.nextStart),/^\r?\n$/);
   for(const p of row.fragments){assert.ok(p.start>=row.start&&p.end<=row.end);assert.ok(boundaries.has(p.start)&&boundaries.has(p.end));assert.equal(p.text,text.slice(p.start,p.end).replaceAll('\r',''));}
  }
 }
});

test('obsolete legacy-top metadata cannot change unified Canvas line geometry or cache',()=>{
 const context={measureText(text){return {width:text.length*20,fontBoundingBoxAscent:29,fontBoundingBoxDescent:7}}};
 const engine=createRichTextLayoutEngine(context);
 const source={text:'ABCD\nABCD',w:200,h:120,fontFamily:'Arial',fontSize:32,lineHeight:1.15,textRuns:[{start:1,end:3,style:{textColor:'#11aa33'}}]};
 const before=structuredClone(source),unified=engine.layout(source);
 const imported=engine.layout({...source,textLayoutMode:'legacy-top'});
 assert.strictEqual(imported,unified,'old metadata cannot create a second layout');
 assert.equal(unified.rows[0].baseline,29.4);
 assert.ok(Math.abs(unified.rows[1].baseline-unified.rows[0].baseline-Math.max(32*1.15,36))<1e-10);
 assert.deepEqual(source,before);
});

test('plain and color-only styles preserve the same line metrics in unified layout',()=>{
 const context={measureText(text){
  const size=parseFloat(this.font.match(/([\d.]+)px/)[1]);
  return {width:[...text].length*size*.6,fontBoundingBoxAscent:size*.8,fontBoundingBoxDescent:size*.2};
 }};
 const engine=createRichTextLayoutEngine(context);
 const plain={text:'HHHH HHHH',w:300,h:90,fontFamily:'Arial',fontSize:24,lineHeight:1.2};
 const decorated={...plain,textRuns:[{start:2,end:6,style:{textColor:'#ff0000'}}]};
 const a=engine.layout(plain),b=engine.layout(decorated);
 assert.equal(a.rows[0].baseline,b.rows[0].baseline);
 assert.equal(a.rows[0].height,b.rows[0].height);
 assert.equal(a.rows[0].width,b.rows[0].width);
 assert.equal(a.rows[0].fragments[0].text,'HHHH HHHH');
 assert.equal(b.rows[0].fragments.map(f=>f.text).join(''),'HHHH HHHH');
 assert.equal(a.height,b.height);
});

test('color-only range boundaries retain contextual kerning and wrapping',()=>{
 const context={measureText(text){
  const characters=[...text].length;
  const pairs=(text.match(/AV/g)||[]).length;
  return {width:characters*12-pairs*3,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4};
 }};
 const engine=createRichTextLayoutEngine(context);
 const source={text:'AVATAR',w:70,h:90,fontFamily:'Arial',fontSize:20,lineHeight:1.15};
 const colorOnly={...source,textRuns:[{start:1,end:3,style:{textColor:'#ff2211'}}]};
 const plain=engine.layout(source),styled=engine.layout(colorOnly);
 assert.equal(plain.rows.length,1);
 assert.equal(styled.rows.length,1,'a color boundary must not introduce a wrap');
 assert.equal(styled.rows[0].width,plain.rows[0].width);
 assert.equal(styled.rows[0].baseline,plain.rows[0].baseline);
 assert.deepEqual(styled.rows[0].fragments.map(f=>f.text),['A','VA','TAR']);
 assert.deepEqual(styled.rows[0].fragments.map(f=>f.x),[0,12,33]);
 assert.deepEqual(styled.rows[0].fragments.map(f=>f.width),[12,21,36]);
 assert.equal(styled.rows[0].fragments[1].style.textColor,'#ff2211');
 assert.equal(source.textRuns,undefined,'rendering must not mutate the plain source');
});

test('font declaration shares CSS/Canvas precision without rewriting source or run sizes',()=>{
 const element={text:'АБ',fontSize:28.3125,textRunsBaseFontSize:42,textRuns:[{start:1,end:2,style:{fontSize:59}}]};
 const before=structuredClone(element),spans=richTextSpans(element);
 assert.match(richTextFont(spans[0].style),/28\.3125px/);
 assert.equal(spans[1].style.fontSize,59*28.3125/42);
 for(const part of spans){const painted=fontDeclarationSize(part.style.fontSize);assert.ok(Math.abs(painted-part.style.fontSize)<=part.style.fontSize/128);}
 assert.deepEqual(element,before);
});

test('shared font precision remains representable across size exponents',()=>{
 for(const [source,painted] of [[28.3125,28.25],[39.75,40],[65.5,66],[129,128],[450,448]]){
  const style=resolveRichTextStyle({fontSize:source});assert.equal(fontDeclarationSize(style.fontSize),painted);assert.match(richTextFont(style),new RegExp(' '+source+'px '));assert.equal(style.fontSize,source);
 }
});

test('range leading survives glyph/token coalescing without changing kerning, wraps or x',()=>{
 const context={measureText(text){return {width:text.length*12-(text.match(/AV/g)||[]).length*3,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4}}};
 const engine=createRichTextLayoutEngine(context),base={text:'AVATAR AVATAR AVATAR',fontSize:20,lineHeight:1.2,w:100,h:400};
 const a=engine.layout(base),b=engine.layout({...base,textRuns:[{start:1,end:3,style:{lineHeight:3}}]});
 assert.deepEqual(b.rows.map(r=>[r.start,r.end,r.width,r.fragments.map(p=>[p.text,p.x,p.width])]),a.rows.map(r=>[r.start,r.end,r.width,r.fragments.map(p=>[p.text,p.x,p.width])]));
 assert.equal(b.rows[0].height,40);assert.equal(b.rows[0].baseline,36);
 assert.equal(b.rows[1].height,24);assert.equal(b.rows[1].y-a.rows[1].y,18);
 assert.equal(b.rows[1].baseline-b.rows[0].baseline,24,'first-row leading adds no inter-row gap');
 assert.equal(b.rows[0].fragments.length,1,'lineHeight cannot split glyph painting');
 // Oversized tokens use per-grapheme heights rather than the whole token max.
 const c=engine.layout({...base,w:30,text:'AVATAR',textRuns:[{start:0,end:1,style:{lineHeight:3}}]});
 assert.deepEqual(c.rows.map(r=>r.height),[40,24,44]);
});

test('mixed size/leading uses each source requirement plus max ascent/descent, first baseline centered',()=>{
 const context={measureText(text){const size=parseFloat(this.font.match(/([\d.]+)px/)[1]);return {width:text.length*size/2,fontBoundingBoxAscent:size*.8,fontBoundingBoxDescent:size*.2}}};
 const engine=createRichTextLayoutEngine(context);
 const e={text:'ABCD',fontSize:20,lineHeight:1,w:400,h:400,textRuns:[{start:1,end:2,style:{fontSize:40,lineHeight:1}},{start:2,end:3,style:{lineHeight:4}}]};
 const row=engine.layout(e).rows[0];assert.equal(row.height,80);assert.equal(row.baseline,52);
 assert.ok(row.fragments.every(p=>p.y===52));
 const scaled=engine.layout({...e,fontSize:10,textRunsBaseFontSize:20}).rows[0];assert.equal(scaled.height,40);assert.equal(scaled.baseline,26);
});

test('empty rows use LF leading with legacy font metrics, including terminal LF',()=>{
 const context={measureText(text){return {width:text.length*10,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4}}};
 const engine=createRichTextLayoutEngine(context),base={text:'A\n\n',fontSize:20,lineHeight:1.2,w:100,h:400};
 assert.deepEqual(engine.layout(base).rows.map(r=>r.height),[22,24,26]);
 const legacyMixed={...base,textRuns:[{start:2,end:3,style:{fontSize:40,fontFamily:'serif'}}]};
 assert.deepEqual(engine.layout(legacyMixed).rows.map(r=>r.height),[22,24,26],'existing empty-row font metrics stay unchanged');
 assert.deepEqual(engine.layout({...legacyMixed,textRuns:[{start:2,end:3,style:{fontSize:40,lineHeight:3}}]}).rows.map(r=>r.height),[22,60,62]);
 const rows=engine.layout({...base,textRuns:[{start:2,end:3,style:{lineHeight:3}}]}).rows;
 assert.deepEqual(rows.map(r=>r.height),[22,60,62]);assert.deepEqual(rows.map(r=>r.baseline),[18,78,138]);
 for(const value of [0,-1,NaN,Infinity,'bad'])assert.ok(Number.isFinite(engine.layout({...base,lineHeight:value,textRuns:[{start:0,end:1,style:{lineHeight:value}}]}).height));
});

test('leading boundaries do not split continuous U/S rectangles or introduce fractional seams',()=>{
 const context={measureText(text){return {width:text.length*11.3,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4}}};
 const engine=createRichTextLayoutEngine(context),e={text:'Привет мир',fontSize:20,lineHeight:1.2,w:200,h:200,underline:true,strikethrough:true};
 const a=engine.layout(e).rows[0],b=engine.layout({...e,textRuns:[{start:1,end:4,style:{lineHeight:3}}]}).rows[0];
 assert.equal(a.decorations.length,2);assert.equal(b.decorations.length,2);
 const relative=row=>row.decorations.map(({y,...r})=>({...r,y:y-row.baseline}));
 assert.deepEqual(relative(b),relative(a));
});

const leadingContext={measureText(text){return {width:text.length*10,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4}}};
test('A/B/C: middle leading shifts B and C equally, end leading shifts only C',()=>{
 const engine=createRichTextLayoutEngine(leadingContext),e={text:'A\nB\nC',fontSize:20,lineHeight:1.2,w:100,h:200};
 const a=engine.layout(e),b=engine.layout({...e,textRuns:[{start:2,end:3,style:{lineHeight:2.2}}]});
 assert.deepEqual(a.rows.map(r=>r.baseline),[18,42,66]);
 assert.deepEqual(b.rows.map(r=>r.baseline),[18,62,86]);
 assert.equal(b.rows[2].baseline-b.rows[1].baseline,24);
 assert.equal(b.height-a.height,20);
 assert.deepEqual(engine.layout({...e,textRuns:[{start:4,end:5,style:{lineHeight:2.2}}]}).rows.map(r=>r.baseline),[18,42,86]);
});

test('first-row half-leading is block padding: no extra gap after it; uniform rhythm stays unchanged',()=>{
 const engine=createRichTextLayoutEngine(leadingContext),e={text:'A\nB\nC',fontSize:20,lineHeight:1.2,w:100,h:200};
 const first=engine.layout({...e,textRuns:[{start:0,end:1,style:{lineHeight:2.2}}]});
 assert.deepEqual(first.rows.map(r=>r.baseline),[28,52,76]);assert.equal(first.height,92);
 for(const lineHeight of [1,1.2,2.2,3]){
  const h=20*lineHeight,padding=(h-20)/2,layout=engine.layout({...e,lineHeight});
  assert.deepEqual(layout.rows.map(r=>r.baseline),[16+padding,16+padding+h,16+padding+2*h]);
  assert.equal(layout.height,3*h);
  assert.equal(engine.layout({...e,text:'A',lineHeight}).height,h);
 }
});

test('soft-wrap middle/end fragment and empty LF own the preceding interval, retaining source offsets',()=>{
 const engine=createRichTextLayoutEngine(leadingContext);
 for(const e of [{text:'ABCDEFGH',w:20},{text:'A\n\nC\nD',w:100},{text:'A\r\n\r\nC\r\nD',w:100}]){
  const source={...e,fontSize:20,lineHeight:1.2,h:300},before=engine.layout(source);
  assert.equal(before.rows.length,4);
  for(const index of [1,2,3]){
   const row=before.rows[index],start=row.start,end=start+1;
   const after=engine.layout({...source,textRuns:[{start,end,style:{lineHeight:2.2}}]});
   assert.deepEqual(after.rows.map(r=>r.baseline),before.rows.map((r,i)=>r.baseline+(i>=index?20:0)));
   assert.deepEqual(after.rows.map(r=>[r.start,r.end,r.nextStart,r.softWrap,r.width]),before.rows.map(r=>[r.start,r.end,r.nextStart,r.softWrap,r.width]));
  }
 }
 // LF on a nonempty row cannot change its leading; the blank terminal row inherits it.
 const e={text:'A\n',w:100,h:200,fontSize:20,lineHeight:1.2};
 assert.deepEqual(engine.layout({...e,textRuns:[{start:1,end:2,style:{lineHeight:3}}]}).rows.map(r=>r.baseline),[18,78]);
});

test('mixed families/sizes reserve previous descent plus current ascent, never previous leading',()=>{
 const context={measureText(text){
  const size=parseFloat(this.font.match(/([\d.]+)px/)[1]),deep=this.font.includes('Deep'),tall=this.font.includes('Tall');
  return {width:text.length*size/2,fontBoundingBoxAscent:size*(deep ? .7 : tall ? .95 : .8),fontBoundingBoxDescent:size*(deep ? .5 : tall ? .1 : .2)};
 }};
 const engine=createRichTextLayoutEngine(context),e={text:'A\nBC\nD\nE',fontSize:20,lineHeight:1.2,w:200,h:400,textRuns:[
  {start:0,end:1,style:{fontSize:40,fontFamily:'Deep',lineHeight:.5}},
  {start:2,end:3,style:{fontSize:30,fontFamily:'Tall',lineHeight:.5}},
 ]};
 const layout=engine.layout(e);assert.deepEqual(layout.rows.map(r=>r.baseline),[28,76.5,100.5,124.5]);
 for(let i=0;i<layout.rows.length;i++){
  const row=layout.rows[i],parts=row.fragments.map(p=>{context.font=richTextFont(p.style);return context.measureText(p.text)});
  const top=row.baseline-Math.max(...parts.map(m=>m.fontBoundingBoxAscent)),bottom=row.baseline+Math.max(...parts.map(m=>m.fontBoundingBoxDescent));
  assert.ok(top>=row.y);assert.ok(bottom<=row.y+row.height);
  if(i)assert.ok(top>=layout.rows[i-1].y+layout.rows[i-1].height,'adjacent font bounds do not intersect');
  assert.ok(row.fragments.every(p=>p.y===row.baseline));
 }
 const changed=engine.layout({...e,textRuns:[...e.textRuns,{start:3,end:4,style:{lineHeight:4}}]});
 assert.deepEqual(changed.rows.map(r=>r.baseline),[28,108,132,156]);
});

test('vertical alignment uses the same block height without changing baseline intervals',()=>{
 const engine=createRichTextLayoutEngine(leadingContext),e={text:'A\nB\nC',fontSize:20,lineHeight:1.2,w:100,h:200,textRuns:[{start:2,end:3,style:{lineHeight:2.2}}]};
 const top=engine.layout(e);assert.equal(top.height,92);
 for(const [verticalAlign,offset] of [['middle',54],['bottom',108]]){
  const aligned=engine.layout({...e,verticalAlign});assert.equal(aligned.height,92);
  assert.deepEqual(aligned.rows.map(r=>r.baseline),top.rows.map(r=>r.baseline+offset));
  assert.deepEqual(aligned.rows.map(r=>r.y),top.rows.map(r=>r.y+offset));
 }
});

test('stroke opacity is paint-only, preserves contextual shaping and does not split un-stroked ligatures',()=>{
 const context={measureText(text){return {width:[...text].length*10-(text.includes('AV')?2:0)-(text.includes('fi')?1:0),fontBoundingBoxAscent:16,fontBoundingBoxDescent:4};}};
 const engine=createRichTextLayoutEngine(context);
 const base={text:'AV fi 😀\nAV fi wrapped',w:72,h:200,fontSize:20,lineHeight:1.2,strokeWidth:3,underline:true,strikethrough:true};
 const geometry=x=>x.rows.map(({start,end,nextStart,width,y,height,baseline})=>({start,end,nextStart,width,y,height,baseline}));
 for(const [start,end] of [[0,1],[3,4],[3,5],[1,6]]){
  const before=engine.layout(base),after=engine.layout({...base,textRuns:[{start,end,style:{strokeOpacity:40}}]});
  assert.deepEqual(geometry(after),geometry(before));
  assert.ok(after.rows.flatMap(r=>r.fragments).some(p=>p.style.strokeOpacity===40));
  assert.ok(after.rows.flatMap(r=>r.decorations).every(r=>r.fillOpacity===100));
 }
 const av=engine.layout({...base,textRuns:[{start:0,end:1,style:{strokeOpacity:0}}]});assert.equal(av.rows[0].fragments[1].x,8);
 const plain=engine.layout({...base,strokeWidth:0}),invisible=engine.layout({...base,strokeWidth:0,textRuns:[{start:3,end:4,style:{strokeOpacity:0}}]});
 assert.deepEqual(invisible.rows.map(r=>r.fragments.map(p=>[p.text,p.x,p.width])),plain.rows.map(r=>r.fragments.map(p=>[p.text,p.x,p.width])));
});

test('stroke style is paint-only, preserves contextual shaping and does not split un-stroked ligatures',()=>{
 const context={measureText(text){return {width:[...text].length*10-(text.includes('AV')?2:0)-(text.includes('fi')?1:0),fontBoundingBoxAscent:16,fontBoundingBoxDescent:4};}};
 const engine=createRichTextLayoutEngine(context);
 const base={text:'AV fi 😀\nAV fi wrapped',w:72,h:200,fontSize:20,lineHeight:1.2,strokeWidth:3,underline:true,strikethrough:true};
 const geometry=x=>x.rows.map(({start,end,nextStart,width,y,height,baseline})=>({start,end,nextStart,width,y,height,baseline}));
 for(const [start,end] of [[0,1],[3,4],[3,5],[1,6]]){
  const before=engine.layout(base),after=engine.layout({...base,textRuns:[{start,end,style:{strokeStyle:'dashed'}}]});
  assert.deepEqual(geometry(after),geometry(before));
  assert.ok(after.rows.flatMap(r=>r.fragments).some(p=>p.style.strokeStyle==='dashed'));
  assert.ok(after.rows.flatMap(r=>r.decorations).every(r=>r.fillOpacity===100));
 }
 const av=engine.layout({...base,textRuns:[{start:0,end:1,style:{strokeStyle:'dotted'}}]});assert.equal(av.rows[0].fragments[1].x,8);
 const plain=engine.layout({...base,strokeWidth:0}),invisible=engine.layout({...base,strokeWidth:0,textRuns:[{start:3,end:4,style:{strokeStyle:'dotted'}}]});
 assert.deepEqual(invisible.rows.map(r=>r.fragments.map(p=>[p.text,p.x,p.width])),plain.rows.map(r=>r.fragments.map(p=>[p.text,p.x,p.width])));
});

test('layer-only, full-range and redundant-boundary dotted resolve to the same actual painter fragment',async()=>{
 const base={text:'AV fi TEST',fontFamily:'Arial',fontSize:72,fontWeight:'400',w:827,h:555,fillType:'solid',fillOpacity:100,textColor:'#033aff',strokeWidth:5,stroke:'#0030ff',strokeOpacity:100};
 const variants=[
  {...base,strokeStyle:'dotted',textRuns:[{start:0,end:10,style:{fillOpacity:0}}]},
  {...base,strokeStyle:'solid',textRuns:[{start:0,end:10,style:{fillOpacity:0,strokeStyle:'dotted'}}]},
  {...base,strokeStyle:'dotted',textRuns:[{start:0,end:3,style:{fillOpacity:0}},{start:3,end:10,style:{fillOpacity:0,strokeStyle:'dotted'}}]},
 ];
 const {paintHorizontalTextPass}=await import('../src/render/text-stroke.mjs');
 const context={measureText(text){return {width:[...text].length*36-(text.includes('AV')?2:0)-(text.includes('fi')?1:0),fontBoundingBoxAscent:60,fontBoundingBoxDescent:14};}};
 const engine=createRichTextLayoutEngine(context),layouts=variants.map(e=>engine.layout(e));
 assert.deepEqual(layouts[1],layouts[0]);assert.deepEqual(layouts[2],layouts[0]);
 for(const l of layouts){assert.equal(l.rows[0].fragments.length,1);const p=l.rows[0].fragments[0];assert.equal(p.text,'AV fi TEST');assert.equal(p.start,0);assert.equal(p.end,10);assert.equal(p.style.strokeStyle,'dotted');assert.equal(p.style.fillOpacity,0);}
 const paint=(element,layout)=>{
  const calls=[],stack=[],c={globalAlpha:1,dash:[],lineCap:'butt',lineWidth:1,font:'initial',letterSpacing:'0px',
   save(){stack.push({globalAlpha:this.globalAlpha,dash:this.dash,lineCap:this.lineCap,lineWidth:this.lineWidth,font:this.font,letterSpacing:this.letterSpacing});},restore(){Object.assign(this,stack.pop());},beginPath(){},rect(){},clip(){},setLineDash(d){this.dash=d;},fillRect(){},
   fillText(text,x,y){calls.push({method:'fill',text,x,y,alpha:this.globalAlpha,font:this.font,letterSpacing:this.letterSpacing});},
   strokeText(text,x,y){calls.push({method:'stroke',text,x,y,alpha:this.globalAlpha,dash:this.dash,cap:this.lineCap,width:this.lineWidth,font:this.font,letterSpacing:this.letterSpacing});},
  };
  paintHorizontalTextPass(c,element,layout,'fill');paintHorizontalTextPass(c,element,layout,'stroke');return calls;
 };
 const calls=variants.map((e,i)=>paint(e,layouts[i]));assert.deepEqual(calls[1],calls[0]);assert.deepEqual(calls[2],calls[0]);
 assert.deepEqual(calls[0].map(c=>[c.method,c.text,c.alpha]),[['fill','AV fi TEST',0],['stroke','AV fi TEST',1]]);
 assert.deepEqual(calls[0][1].dash,[1,10]);assert.equal(calls[0][1].cap,'round');assert.equal(calls[0][1].width,5);assert.equal(calls[0][1].letterSpacing,'0px');

});

test('row origins include aligned empty LF rows and retain fragment advances',()=>{
 const context={measureText(text){return {width:[...text].length*10,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4}}};
 const engine=createRichTextLayoutEngine(context);
 for(const textAlign of ['left','center','right']){
  const e={text:'AB\n\nC\n',w:100,h:200,fontSize:20,textAlign,textRuns:[{start:1,end:2,style:{textColor:'red'}}]},before=structuredClone(e);
  const rows=engine.layout(e).rows;assert.equal(rows.length,4);
  for(const row of rows){
   const expected=textAlign==='center'?(100-row.width)/2:textAlign==='right'?100-row.width:0;
   assert.equal(row.x,expected);if(row.fragments.length)assert.equal(row.fragments[0].x,row.x);
  }
  assert.equal(rows[1].width,0);assert.equal(rows[3].width,0);assert.deepEqual(e,before);
 }
});

test('vertical origins use shared block height for empty rows, wrapping, mixed leading and overflow',()=>{
 const engine=createRichTextLayoutEngine(leadingContext);
 for(const patch of [
  {text:'A'}, {text:'A\n\n\nB\n'}, {text:'AAAA BBBB CCCC',w:50},
  {text:'AB\nCD',textRuns:[{start:1,end:4,style:{fontSize:32,lineHeight:2,letterSpacing:-1}}]},
  {text:'A\nB\nC',h:10}, {text:'A\nB',lineHeight:.8}
 ]){
  const e={fontSize:20,lineHeight:1.2,w:100,h:200,...patch},top=engine.layout(e);
  for(const verticalAlign of ['top','middle','bottom']){
   const aligned=engine.layout({...e,verticalAlign}),offset=verticalAlign==='middle'?Math.max(0,(e.h-top.height)/2):verticalAlign==='bottom'?Math.max(0,e.h-top.height):0;
   assert.equal(aligned.height,top.height);
   assert.deepEqual(aligned.rows,top.rows.map(row=>({...row,y:row.y+offset,baseline:row.baseline+offset,fragments:row.fragments.map(p=>({...p,y:p.y+offset})),decorations:row.decorations.map(d=>({...d,y:d.y+offset}))})));
  }
 }
});

test('experimental justify reuses wraps, preserves UTF-16/source/runs and only expands soft rows',()=>{
 const context={measureText(text){const n=[...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text)].length;return {width:n*(10+parseFloat(this.letterSpacing)),fontBoundingBoxAscent:16,fontBoundingBoxDescent:4}}};
 const engine=createRichTextLayoutEngine(context);
 for(const text of ['one','one two','one   two three four','one two\nthree four\n\nfive six\n','abcdefghijklmnop','😀 e\u0301 👩‍👩‍👧‍👦 more words here',' A B C D ','A\r\nB C D E','A\rB C D E'])for(const letterSpacing of [-1,0,2])for(const w of [49.99,50,50.01,100]){
  const e={text,w,h:400,fontSize:20,letterSpacing,textAlign:'justify',textRuns:[{start:0,end:2,style:{bold:true,textColor:'red',underline:true,strokeWidth:2}}]},before=structuredClone(e);
  const natural=engine.layout({...e,textAlign:'left'}),result=engine.layoutJustified(e);
  assert.deepEqual(e,before);
  assert.deepEqual(result.rows.map(r=>[r.start,r.end,r.nextStart,r.softWrap,r.baseline]),natural.rows.map(r=>[r.start,r.end,r.nextStart,r.softWrap,r.baseline]));
  for(let i=0;i<result.rows.length;i++){
   const row=result.rows[i],old=natural.rows[i];
   assert.equal(row.fragments.map(p=>p.text).join(''),old.fragments.map(p=>p.text).join(''));
   for(const p of row.fragments){assert.equal(p.text,text.slice(p.start,p.end).replaceAll('\r',''));assert.ok([p.x,p.y,p.width].every(Number.isFinite));assert.ok(p.x>=0&&p.width>=0);}
   for(const c of row.carets){assert.ok(Number.isFinite(c.x)&&c.x>=0);assert.ok([...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text)].some(s=>s.index===c.offset)||c.offset===text.length);}
   if(row.justification.extraPerSpace){assert.ok(row.softWrap);assert.ok(Math.abs(row.justification.contentWidth-w)<1e-8);assert.ok(row.justification.extraPerSpace>0);assert.ok(Math.abs((row.fragments.findLast(p=>/\S/u.test(p.text)).x+row.fragments.findLast(p=>/\S/u.test(p.text)).width)-w)<1e-8);}
   if(!row.softWrap)assert.equal(row.width,old.width);
  }
  assert.deepEqual(engine.layout({...e,textAlign:'left'}),natural,'projection cannot mutate cached layout');
 }
});

test('justify expands each interior ordinary space, keeps trailing spaces and all paragraph ends natural',()=>{
 const engine=createRichTextLayoutEngine(leadingContext);
 const e={text:'A  B C D\nE F\n\nG H',w:75,h:300,fontSize:20,textAlign:'justify'};
 const rows=engine.layoutJustified(e).rows;
 assert.equal(rows[0].softWrap,true);assert.equal(rows[0].justification.extraPerSpace,15/3);
 assert.deepEqual(rows[0].justification.spaces,[1,2,4]);
 assert.equal(rows[0].justification.contentWidth,75);assert.equal(rows[0].width,85);
 assert.ok(rows.filter(r=>!r.softWrap).every(r=>r.justification.extraPerSpace===0));
 for(const text of ['\n\n','ABCDEFG','A\tB C','A\u00a0B C']){
  const r=engine.layoutJustified({...e,text,w:40});
  assert.ok(r.rows.every(row=>row.justification.extraPerSpace===0));
 }
});

test('justify supports mixed metrics and paint ranges, retaining left/center/right caches',()=>{
 const engine=createRichTextLayoutEngine({measureText(text){const size=parseFloat(this.font.match(/([\d.]+)px/)[1]);return {width:[...text].length*(size/2+parseFloat(this.letterSpacing)),fontBoundingBoxAscent:size*.8,fontBoundingBoxDescent:size*.2}}});
 const e={text:'AA BB CC DD EE',w:130,h:300,fontSize:20,textRuns:[{start:3,end:5,style:{fontFamily:'serif',fontSize:32,bold:true,italic:true,letterSpacing:2,lineHeight:2,underline:true,strikethrough:true,textColor:'red',strokeWidth:2,stroke:'#0000ff'}}]};
 const old=['left','center','right'].map(textAlign=>engine.layout({...e,textAlign}));
 const result=engine.layoutJustified(e),word=result.rows[0].fragments.find(p=>p.text==='BB');
 assert.equal(word.style.fontSize,32);assert.equal(word.width,36);assert.equal(word.style.stroke,'#0000ff');assert.ok(result.rows[0].decorations.length>=2);
 for(const [i,textAlign] of ['left','center','right'].entries())assert.deepEqual(engine.layout({...e,textAlign}),old[i]);
 assert.equal(supportsHorizontalTextLayout({...e,textAlign:'justify'}),true);
});

test('justify preserves contextual glyph origins and separate logical advances at paint boundaries',()=>{
 const engine=createRichTextLayoutEngine({measureText(text){return {width:text==='AV'?20:[...text].length*12,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4}}});
 const e={text:'AV',w:100,h:100,fontSize:20,textRuns:[{start:0,end:1,style:{fillOpacity:50,strokeWidth:1}}]};
 const natural=engine.layout(e).rows[0],justified=engine.layoutJustified(e).rows[0];
 assert.equal(natural.fragments[1].x,8);assert.equal(natural.fragments[1].logicalX,12);
 assert.deepEqual(justified.fragments.map(p=>[p.text,p.x,p.logicalX]),natural.fragments.map(p=>[p.text,p.x,p.logicalX]));
});

test('advanced decoration leaves Justify glyphs, wraps, baselines and carets unchanged',()=>{
 const engine=createRichTextLayoutEngine({measureText(text){
   const size=parseFloat(this.font.match(/([\d.]+)px/)[1]);
   return {width:text.length*size/2-(text.includes('AV')?2:0),fontBoundingBoxAscent:size*.8,fontBoundingBoxDescent:size*.2};
 }});
 const source={...base,text:'AV fi  и ещё 👩‍💻\nе\u0301 конец',w:85,h:210,textAlign:'justify',verticalAlign:'bottom',autoFontSize:true,textRunsBaseFontSize:40,
  textRuns:[{start:3,end:5,style:{fontSize:30,textColor:'#765432'}}]};
 const advanced={...source,underline:true,underlineDetails:{style:'wavy',offset:0,thickness:4,color:'#f60',opacity:73},
  textRuns:[...source.textRuns,{start:1,end:8,style:{underlineDetails:{style:'dotted',color:'inherit',opacity:0}}}]};
 const geometry=layout=>({width:layout.width,height:layout.height,rows:layout.rows.map(({decorations,fragments,...row})=>({...row,
  fragments:fragments.map(({style:{underline,underlineDetails,...style},...part})=>({...part,style}))}))});
 const layout=engine.layoutJustified(advanced);
 assert.deepEqual(geometry(layout),geometry(engine.layoutJustified(source)));
 assert.ok(layout.rows.some(row=>row.justification.extraPerSpace>0));
 const decorations=layout.rows.flatMap(r=>r.decorations);
 assert.ok(decorations.some(d=>d.style==='dotted'&&d.fillOpacity===0&&d.color===base.textColor));
 assert.ok(decorations.some(d=>d.style==='wavy'&&d.height===4&&d.color==='#ff6600'));
 for(const row of layout.rows)for(const d of row.decorations)assert.equal(d.y,row.baseline-2);
});

test('manual underline survives auto-fit scale, and inherited paint follows effective range style',()=>{
 const engine=createRichTextLayoutEngine({measureText(text){
  const size=parseFloat(this.font.match(/([\d.]+)px/)[1]);
  return {width:text.length*size/2,fontBoundingBoxAscent:size*.8,fontBoundingBoxDescent:size*.2};
 }});
 const e={text:'abcd',w:100,h:70,fontSize:20,textRunsBaseFontSize:40,autoFontSize:true,
  textColor:'#123456',fillOpacity:84,underline:true,strikethrough:true,underlineDetails:{style:'dotted',offset:0,thickness:6,color:'#da2'},
  textRuns:[{start:2,end:4,style:{fontSize:32,textColor:'#335577',fillOpacity:50,
   underlineDetails:{thickness:'auto',offset:'auto',color:'inherit'}}}]};
 for(const fontSize of [20,40]){
  const l=engine.layout({...e,fontSize}), u=l.rows.flatMap(r=>r.decorations).filter(d=>d.kind==='underline');
  assert.equal(u[0].height,6);assert.equal(u[0].y,l.rows[0].baseline-3);assert.equal(u[0].color,'#ddaa22');assert.equal(u[0].fillOpacity,84);
  const size=fontSize/40*32,t=Math.max(1,size/19);
  assert.equal(u[1].height,t);assert.equal(u[1].y,l.rows[0].baseline+size*.1-t/2);
  assert.equal(u[1].color,'#335577');assert.equal(u[1].fillOpacity,50);
 }
 const gradient=engine.layout({...e,fillType:'gradient'});
 assert.ok(gradient.rows[0].decorations.every(d=>!d.advanced));
 const simple={...e,textRuns:[]};
 const changed={...simple,textRuns:[{start:1,end:2,style:{underlineDetails:{style:'wavy',thickness:8}}}]};
 const strikes=doc=>engine.layout(doc).rows.flatMap(r=>r.decorations).filter(d=>d.kind==='strikethrough');
 assert.deepEqual(strikes(simple),strikes(changed));
});

test('indices measure reduced advances and reserve nominal metrics on mixed and index-only rows',()=>{
 const context={measureText(text){
  const size=parseFloat(this.font.match(/([\d.]+)px/)[1]);
  return {width:text.length*size/2,fontBoundingBoxAscent:size*.8,fontBoundingBoxDescent:size*.2};
 }};
 const engine=createRichTextLayoutEngine(context);
 const e={text:'X2X2\n22\n',fontSize:40,lineHeight:1.2,w:200,h:200,textRuns:[
  {start:1,end:2,style:{baselineShift:'sub'}},{start:3,end:4,style:{baselineShift:'super'}},
  {start:5,end:8,style:{baselineShift:'super'}},
 ]};
 const [first,second,blank]=engine.layout(e).rows;
 assert.deepEqual(first.fragments.map(p=>p.width),[20,13,20,13]);
 assert.deepEqual(first.fragments.map(p=>p.x),[0,20,33,53]);
 assert.deepEqual(first.fragments.map(p=>p.style.fontSize),[40,40,40,40]);
 for(const [i,dy] of [0,7.2,0,-14].entries())assert.ok(Math.abs(first.fragments[i].y-first.baseline-dy)<1e-8);
 assert.equal(second.baseline-first.baseline,48);
 assert.ok(Math.abs(blank.baseline-second.baseline-48)<1e-8);
 assert.equal(blank.fragments.length,0);
 assert.equal(blank.emptyStyle.baselineShift,'normal');
 const indexed=engine.layout({...e,text:'2',textRuns:undefined,baselineShift:'super'});
 assert.equal(indexed.height,48);
 assert.equal(indexed.rows[0].fragments[0].width,13);
});

test('Justify retains signed baselines, source intervals and repeated spaces after natural index shaping',()=>{
 const ctx={measureText(text){
  const size=parseFloat(this.font.match(/([\d.]+)px/)[1]);
  return {width:text.length*size/2,fontBoundingBoxAscent:size*.8,fontBoundingBoxDescent:size*.2};
 }};
 const engine=createRichTextLayoutEngine(ctx),text='H2  x2  word\r\n\nH2\n';
 const e={text,w:160,h:260,fontSize:40,underline:true,textRunsBaseFontSize:32,textRuns:[
  {start:1,end:2,style:{baselineShift:'sub',fontSize:32}},
  {start:5,end:6,style:{baselineShift:'super',fontSize:32}},
 ]};
 const natural=engine.layout(e),justified=engine.layoutJustified(e),[first,...last]=justified.rows;
 assert.equal(first.softWrap,true);
 assert.deepEqual(first.justification.spaces,[2,3]);
 assert.equal(first.justification.contentWidth,e.w);
 assert.deepEqual(first.fragments.filter(p=>p.text==='2').map(p=>p.width),[13,13]);
 assert.deepEqual(first.fragments.filter(p=>p.text==='2').map(p=>p.y),natural.rows[0].fragments.filter(p=>p.text==='2').map(p=>p.y));
 const x=offset=>first.carets.find(p=>p.offset===offset).x;
 assert.equal(x(6),e.w);
 assert.equal(x(2),33);
 assert.equal(x(5),e.w-13);
 assert.equal(first.decorations.find(d=>d.start===5).x,x(5));
 assert.equal(last.at(-1).start,text.length);
 assert.equal(last.at(-1).fragments.length,0);
 assert.ok(last.every(row=>row.justification.extraPerSpace===0));
});

test('shifted ascent and descent can both exceed the nominal font bounds',()=>{
 const ctx={measureText(text){
  const size=parseFloat(this.font.match(/([\d.]+)px/)[1]);
  return {width:text.length*size/2,fontBoundingBoxAscent:size*.6,fontBoundingBoxDescent:size*.2,
   actualBoundingBoxAscent:size*.58,actualBoundingBoxDescent:size*.19};
 }};
 const engine=createRichTextLayoutEngine(ctx),e={text:'xy',fontSize:40,lineHeight:.6,w:100,h:30,textRuns:[
  {start:0,end:1,style:{baselineShift:'super'}},{start:1,end:2,style:{baselineShift:'sub'}},
 ]};
 const result=engine.layout(e),[row]=result.rows;
 assert.ok(Math.abs(row.baseline-29.6)<1e-8);
 assert.ok(Math.abs(row.height-42)<1e-8);
 assert.ok(Math.abs(result.inkOverflow-(row.fragments[1].y+26*.19-e.h))<1e-8);
});

test('case expansion wraps atomically and maps source carets and T1/T2 decorations through justify',()=>{
 const context={measureText(text){return {width:[...text].length*10,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4}}};
 const engine=createRichTextLayoutEngine(context);
 const e={text:'av ß  i\u0307 long\r\nﬃ\n',w:98,h:400,fontSize:20,textCase:'upper',textRuns:[
  {start:1,end:2,style:{textCase:'original'}},
  {start:3,end:4,style:{underline:true,underlineDetails:{style:'wavy'},baselineShift:'super'}},
 ]};
 const natural=engine.layout(e), justified=engine.layoutJustified(e);
 assert.equal(natural.rows[0].fragments[0].text,'Av '); // Case metadata did not split the fragment.
 const first=justified.rows[0], expansion=first.fragments.find(f=>f.text==='SS');
 assert.deepEqual([expansion.start,expansion.end,expansion.style.baselineShift],[3,4,'super']);
 assert.equal(first.carets.find(p=>p.offset===4).x-first.carets.find(p=>p.offset===3).x,20);
 const wavy=first.decorations.find(d=>d.style==='wavy');
 assert.deepEqual([wavy.start,wavy.end,wavy.x,wavy.width],[3,4,expansion.x,20]);
 assert.ok(first.justification.spaces.includes(2));
 const all=justified.rows.flatMap(row=>row.carets.map(c=>c.offset));
 assert.ok(!all.includes(e.text.indexOf('\u0307'))&&!all.includes(e.text.indexOf('\n')));
 const narrow=engine.layout({...e,text:'ßﬃ',textRuns:[],w:15});
 assert.deepEqual(narrow.rows.map(row=>[row.start,row.end,row.fragments[0].text]),[[0,1,'SS'],[1,2,'FFI']]);
 assert.equal(engine.layout({...e,textMode:'vertical'}).caseProjection,undefined);
 assert.equal(engine.layout({...e,textCase:'invalid',textRuns:[]}).caseProjection,undefined);
 assert.strictEqual(engine.layout(e),natural);
});

function autoFitTestEngine() {
 return createRichTextLayoutEngine({
  measureText(text) {
   const size = parseFloat(this.font.match(/([\d.]+)px/)[1]);
   const tracking = parseFloat(this.letterSpacing) || 0;
   const width = [...text].reduce((sum, ch) => sum + (ch === '\t' ? 2 : ch === ' ' ? .25 : .5)*size + tracking, 0);
   return {width, fontBoundingBoxAscent:size*.8, fontBoundingBoxDescent:size*.2,
    actualBoundingBoxLeft:0, actualBoundingBoxRight:width,
    actualBoundingBoxAscent:size*.78, actualBoundingBoxDescent:size*.18};
  },
 });
}

test('auto-fit owns only soft-wrap U+0020 separators without changing the source or fixed-size rows', () => {
 const engine = autoFitTestEngine();
 const layer = {text:'alpha   beta\n  gamma delta\n\na\u00a0b\u202fc\tZ\nend  ',fontSize:10,w:36,h:200,
  autoFontSize:true,textRuns:[{start:5,end:8,style:{fontSize:80,underline:true}}]};
 const before = structuredClone(layer);
 const layout = engine.layout(layer);
 assert.deepEqual(layout.rows.map(row => row.fragments.map(part => part.text).join('')),
  ['alpha','beta','  gamma','delta','','a\u00a0b\u202fc','\tZ','end  ']);
 const restored = layout.rows.map(row => {
  const hidden = row.hiddenSeparator;
  const painted = row.fragments.map(part => part.text).join('');
  if (hidden) {
   assert.ok(row.softWrap);
   assert.equal(hidden.end,row.end);
   assert.equal(row.decorations.length,0);
  }
  return painted + (hidden ? layer.text.slice(hidden.start,hidden.end) : '') + layer.text.slice(row.end,row.nextStart);
 }).join('');
 assert.equal(restored,layer.text);
 assert.deepEqual(layer,before);
 assert.deepEqual(layout.rows[0].hiddenSeparator,{start:5,end:8});
 assert.ok(layout.rows[0].height<20,'hidden styled spaces must not add leading');
 const manual = engine.layout({...layer,autoFontSize:false});
 assert.ok(manual.rows.every(row => !row.hiddenSeparator));
 assert.notStrictEqual(manual,layout);
 const justified = engine.layoutJustified({...layer,text:'aa bb  ccccc',w:35,textRuns:[]});
 assert.deepEqual(justified.rows[0].justification.spaces,[2]);
 assert.deepEqual(justified.rows[0].hiddenSeparator,{start:5,end:7});
 assert.equal(justified.rows[0].justification.contentWidth,35);
});

test('auto-fit shrinks a whole styled token, including T3 expansions, NBSP and intact graphemes', () => {
 const engine = autoFitTestEngine();
 const text = 'X straße\u00a0👩‍💻';
 const layer = {text,fontSize:20,textRunsBaseFontSize:20,autoFontSize:true,textCase:'upper',w:65,h:150,
  textRuns:[{start:4,end:8,style:{fontSize:40,italic:true}}]};
 const fitted = engine.fitFontSize(layer);
 const actual = engine.layout({...layer,fontSize:fitted});
 assert.equal(actual.fits,true);
 assert.equal(engine.layout({...layer,fontSize:fitted+.1}).fits,false);
 const token = actual.rows.find(row => row.start===2);
 assert.equal(token.fragments.map(p=>p.text).join(''),'STRASSE\u00a0👩‍💻');
 assert.equal(token.fragments.at(-1).end,text.length);
 assert.equal(token.fragments[1].style.fontSize,fitted*2);
 assert.equal(engine.fitFontSize({...layer,fontSize:fitted}),fitted);
 const emergency = {...layer,text:'https://example.com/'+'x'.repeat(50),w:5,textCase:'original',textRuns:[]};
 assert.equal(engine.fitFontSize(emergency),1);
 const fallback = engine.layout({...emergency,fontSize:1});
 assert.equal(fallback.fits,false);
 assert.deepEqual(fallback.rows.map(row=>row.fragments.map(p=>p.text).join('')),[emergency.text]);
 assert.equal(engine.fitFontSize({...layer,text:''}),20);
});

test('auto-fit matches exhaustive tenths for representative frames and mixed list geometry', () => {
 const engine = autoFitTestEngine();
 const text = 'Первый пункт\nСледующий очень длинный\nПоследний пункт';
 const e = {text,fontSize:16,textRunsBaseFontSize:16,autoFontSize:true,lineHeight:1.3,letterSpacing:.45,
  textRuns:[{start:16,end:22,style:{fontSize:24,lineHeight:1.5,baselineShift:'super'}}],
  paragraphRuns:text.split('\n').map((_,i,a)=>({start:a.slice(0,i).reduce((n,line)=>n+line.length+1,0),style:{
   listKind:'ordered',listStart:i===0?9:undefined,listIndent:8,listGap:6,listItemSpacing:8,listMarkerScale:145,
  }}))};
 for (const frame of [{w:90,h:68},{w:130,h:110},{w:96,h:155},{w:180,h:72}]) {
  for (const textAlign of ['left','justify']) {
   const layer = {...e,...frame,textAlign};
   const layout = fontSize => textAlign==='justify' ? engine.layoutJustified({...layer,fontSize}) : engine.layout({...layer,fontSize});
   const fitted = engine.fitFontSize(layer);
   let expected = 1;
   // Even one unstyled row requires 1.3 * fontSize; these frames
   // preclude candidates above 120px independently of the wrap algorithm.
   for(let tick=10;tick<=1200;tick++)if(layout(tick/10).fits)expected=tick/10;
   assert.equal(fitted,expected,JSON.stringify({frame,textAlign}));
   const projection = layout(fitted);
   assert.ok(projection.fits);
   assert.ok(projection.height<=frame.h);
   assert.deepEqual(projection.rows.filter(row=>row.marker).map(row=>row.marker.text),['9.','10.','11.']);
   assert.ok(projection.rows.some(row=>row.spacingBefore===8));
  }
 }
});

test('auto-fit searches beyond a height failure when taller words regroup on a single row', () => {
 const engine = autoFitTestEngine();
 const layer = {text:'aa bb cc dd ee ff',w:55,h:130,fontSize:20,autoFontSize:true,
  textRuns:[{start:6,end:11,style:{lineHeight:5}}]};
 const layout = fontSize => engine.layout({...layer,fontSize});
 assert.equal(layout(15.7).fits,false);
 assert.equal(layout(15.8).fits,true);
 assert.equal(layout(15.8).rows[1].fragments.map(part=>part.text).join(''),'cc dd');
 let maximum=1;
 for(let tick=10;tick<=260;tick++)if(layout(tick/10).fits)maximum=tick/10;
 assert.equal(maximum,17.8);
 assert.equal(engine.fitFontSize(layer),maximum);
});

const tallMarker = '🧑‍💻';
const markerMetricContext = {
 measureText(text) {
  const size = parseFloat(this.font.match(/([\d.]+)px/)[1]);
  const serif = this.font.includes('Georgia');
  const [ascent, descent] = text === '•' ? [.35, -.15] : text === tallMarker ? [.88, .12] :
   text === 'H' ? [serif ? .8 : .7, 0] : text === 'x' ? [serif ? .4 : .5, 0] :
    text === 'Overshoot' ? [.98, .95] : [.7, .16];
  return {width:text === tallMarker ? size : text.length * size / 2,
   fontBoundingBoxAscent:size * .8, fontBoundingBoxDescent:size * .2,
   actualBoundingBoxAscent:size * ascent, actualBoundingBoxDescent:size * descent};
 },
};
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} ≈ ${expected}`);
const markerLayer = {fontSize:40,w:260,h:300,lineHeight:1.15};
const listRun = (start, style = {}) => ({start,style:{listKind:'bullet',...style}});

test('bullet ink follows the displayed letter case at legacy, Auto and manual sizes', () => {
 const engine = createRichTextLayoutEngine(markerMetricContext);
 const cases = [
  ['HILL', -14], ['xenon', -10], ['Xenon', -14], ['xÉnon', -14], ['xǅ', -14],
  ['КОНЦЕРТ', -14], ['концерт', -10], ['Концерт', -14], ['слово Внутри', -14], ['е\u0308!', -10],
  ['.,?', -10], ['123', -10], [tallMarker, -10], ['', -10], ['   ', -10],
 ];
 for (const [text, axis] of cases) {
  for (const scale of [undefined, 'auto', 30, 75, 100, 200]) {
   const style = scale === undefined ? {} : {listMarkerScale:scale};
   const row = engine.layout({...markerLayer,text,w:330,paragraphRuns:[listRun(0,style)]}).rows[0];
   assert.equal(row.marker.style.fontSize, 40 * (typeof scale === 'number' ? scale / 100 : 1));
   close(row.marker.y - row.baseline - row.marker.style.fontSize / 4, axis);
   assert.equal(row.marker.x + row.marker.width + 8, row.x);
  }
 }
 const text = 'item one that wraps\n\nitem two', e = {...markerLayer,text,w:120};
 const starts = [0,text.indexOf('\n') + 1,text.lastIndexOf('\n') + 1];
 const rows = engine.layout({...e,paragraphRuns:starts.map(start => listRun(start))}).rows;
 const autoRows = engine.layout({...e,paragraphRuns:starts.map(start => listRun(start,{listMarkerScale:'auto'}))}).rows;
 const geometry = rows => rows.map(({paragraph,...row}) => row);
 assert.deepEqual(geometry(rows), geometry(autoRows));
 assert.ok(rows.some(row => row.softWrap));
 assert.deepEqual(rows.filter(row => row.marker).map(row => row.start), starts);
 const plain = engine.layout({...markerLayer,text:'Test\n\nTest'}).rows;
 const listed = engine.layout({...markerLayer,text:'Test\n\nTest',paragraphRuns:[0,5,6].map(start => listRun(start))}).rows;
 assert.deepEqual(listed.map(r => [r.y,r.height,r.baseline]),plain.map(r => [r.y,r.height,r.baseline]));
});

test('case and typography are projected before choosing the first visual row’s bullet axis', () => {
 const engine = createRichTextLayoutEngine(markerMetricContext);
 const layout = patch => engine.layout({...markerLayer,paragraphRuns:[listRun(0)],...patch});
 const axis = row => row.marker.y - row.baseline - 10;
 for (const [patch, rows, expected] of [
  [{text:'straße',textCase:'upper'}, ['STRASSE'], -14],
  [{text:'АБВ',textCase:'lower'}, ['абв'], -10],
  [{text:'1 X 2',typography:{enabled:true,rules:{multiply:true}}}, ['1 × 2'], -10],
  [{text:'abcd EFG',w:138}, ['abcd ', 'EFG'], -10],
  [{text:'abcd\nEFG'}, ['abcd', 'EFG'], -10],
 ]) {
  const result = layout(patch).rows;
  assert.deepEqual(result.map(row => row.fragments.map(part => part.text).join('')), rows);
  close(axis(result[0]), expected);
  assert.ok(result.slice(1).every(row => !row.marker));
 }
});

test('bullet bands use effective unshifted letter styles and handle shifted-only and empty rows', () => {
 const engine = createRichTextLayoutEngine(markerMetricContext);
 const firstLine = textRuns => engine.layout({...markerLayer,text:' ABC\nLater',textRuns,paragraphRuns:[listRun(0)]}).rows[0];
 const textRuns = [
  {start:0,end:1,style:{fontSize:100}},
  {start:1,end:2,style:{fontSize:64,baselineShift:'super'}},
  {start:2,end:3,style:{fontFamily:'Georgia',fontSize:50}},
  {start:3,end:4,style:{baselineShift:'sub'}},
  {start:5,end:10,style:{fontSize:120}},
 ];
 const anchor = row => row.marker.y - row.baseline - 10;
 close(anchor(firstLine(textRuns)), -20);
 const [sup, regular] = textRuns.slice(1,3);
 close(anchor(firstLine([{...regular,start:1,end:2},{...sup,start:2,end:3},textRuns[3]])), -20);
 close(anchor(firstLine([regular])), -20);
 close(anchor(firstLine([{...regular,start:1,end:2}])), -20);
 close(anchor(firstLine([{start:1,end:4,style:{baselineShift:'super'}}])), -14 - 9.1);
 close(anchor(firstLine([{start:1,end:4,style:{baselineShift:'sub'}}])), 7.2 - 9.1);
 close(anchor(firstLine([{start:1,end:2,style:{baselineShift:'super'}},{start:2,end:4,style:{baselineShift:'sub'}}])), -12.5);
 close(anchor(engine.layout({...markerLayer,text:'\n',textRuns:[{start:0,end:1,style:{baselineShift:'super'}}],
  paragraphRuns:[listRun(0)]}).rows[0]), -10);
 const mixed = (text, textRuns) => engine.layout({...markerLayer,text,textRuns,paragraphRuns:[listRun(0)]}).rows[0];
 const large = {fontFamily:'Georgia',fontSize:60,bold:true,italic:true};
 close(anchor(mixed('ab!', [{start:1,end:2,style:large},{start:2,end:3,style:{fontSize:160}}])), -12);
 close(anchor(mixed('abC', [{start:1,end:2,style:large},{start:2,end:3,style:{fontSize:160,baselineShift:'super'}}])), -24);
 close(anchor(mixed('1C', [{start:1,end:2,style:{...large,baselineShift:'super'}}])), -14);
 close(anchor(mixed('123', [{start:0,end:3,style:large}])), -10);
});

test('full bullet and counter size ranges reserve ink without collisions, and large emoji participate in autofit', () => {
 const engine = createRichTextLayoutEngine(markerMetricContext);
 const text = 'Before\nLarge marker\nAfter';
 const min = paragraphListMinimums.listMarkerScale, max = paragraphListLimits.listMarkerScale;
 for (const scale of ['auto', 37.5, 125.25, 199.95, ...Array.from({length:max-min+1}, (_,i) => min+i)]) {
  for (const {style,ascent,descent} of [
   {style:{listMarker:tallMarker},ascent:.88,descent:.12},
   {style:{listKind:'ordered',listStart:27,listCounterStyle:'latin-lower-dot'},ascent:.7,descent:.16},
  ]) {
   const layout = engine.layout({...markerLayer,text,w:440,paragraphRuns:[listRun(7,{...style,listMarkerScale:scale})]});
   const [before,row,after] = layout.rows, {marker} = row;
   const size = marker.style.fontSize, top = marker.y - size * ascent, bottom = marker.y + size * descent;
   assert.ok(top >= before.baseline + 40 * .16 - 1e-7);
   assert.ok(top >= row.y - 1e-7 && bottom <= row.y + row.height + 1e-7);
   assert.ok(bottom <= after.baseline - 40 * .7 + 1e-7);
   close(layout.inkOverflow, 0);
   if (style.listKind === 'ordered') {
    assert.equal(marker.text, 'aa.');
    assert.equal(marker.y, row.baseline);
   } else {
    assert.equal(marker.text, tallMarker);
    close((top + bottom) / 2 - row.baseline, -14);
   }
  }
 }
 const paragraphRuns = [listRun(7,{listMarker:tallMarker,listMarkerScale:max})];
 const layer = {...markerLayer,text,h:100,paragraphRuns,autoFontSize:true};
 const fitted = engine.fitFontSize(layer);
 assert.ok(fitted < engine.fitFontSize({...layer,paragraphRuns:[listRun(7,{listMarker:tallMarker,listMarkerScale:'auto'})]}));
 const layout = engine.layout({...layer,fontSize:fitted});
 assert.equal(layout.fits,true);
 close(layout.inkOverflow,0);
 assert.equal(engine.layout({...layer,fontSize:fitted + .1}).fits,false);
});

test('a large marker clears adjacent glyph ink that exceeds the nominal font box', () => {
 const engine = createRichTextLayoutEngine(markerMetricContext);
 const [before,row,after] = engine.layout({...markerLayer,text:'Overshoot\nCenter\nOvershoot',
  lineHeight:.5,verticalAlign:'middle',paragraphRuns:[listRun(10,{listMarker:tallMarker,listMarkerScale:200})]}).rows;
 const top = row.marker.y - 80 * .88, bottom = row.marker.y + 80 * .12;
 close(top, before.baseline + 40 * .95);
 close(bottom, after.baseline - 40 * .98);
});

test('mixed AUTO keeps Figma hard breaks, blank paragraphs and graphemes through wrapping',()=>{
 const engine=createRichTextLayoutEngine({measureText(text){
  return {width:[...text].length*10,fontBoundingBoxAscent:16,fontBoundingBoxDescent:4};
 }});
 for(const separator of ['\n','\r\n','\u2028','\u2029']){
  const text='Inter 20\nInter 32'+separator+'тестовая строка\n\n👩‍🚀 ❤️';
  const layer={text,w:250,h:200,fontSize:20,lineHeight:'auto',
   textRuns:[{start:9,end:33+separator.length-1,style:{fontSize:32,lineHeight:1.2}}]};
  const layout=engine.layout(layer);
  const words=row=>row.fragments.map(fragment=>fragment.text).join('');
  assert.deepEqual(layout.rows.map(words),['Inter 20','Inter 32','тестовая строка','','👩‍🚀 ❤️']);
  assert.equal(text.slice(layout.rows[1].end,layout.rows[1].nextStart),separator);
  const wrapped=engine.layout({...layer,w:90});
  assert.ok(wrapped.rows.length>layout.rows.length);
  assert.equal(wrapped.rows.flatMap(row=>row.fragments).map(part=>part.text).join(''),
   'Inter 20Inter 32тестовая строка👩‍🚀 ❤️');
 }
});
test('explicit leading can cross glyph bounds while the same legacy multiplier retains old geometry', () => {
 const engine=createRichTextLayoutEngine(leadingContext);
 const base={text:'А\nБ\nВ',fontSize:20,lineHeight:.2,w:120,h:200};
 const legacy=engine.layout(base);
 assert.deepEqual(legacy.rows.map(row=>row.baseline),[16,36,56]);
 for(const percent of [150,120,100,80,60,40,20,.001]){
  const {rows}=engine.layout({...base,lineHeight:{unit:'percent',value:percent}});
  assert.ok(Math.abs(rows[1].baseline-rows[0].baseline-percent/5)<1e-10);
  assert.ok(rows.every(row=>row.height>0));
 }
 const px={unit:'px',value:2.75};
 const mixed={...base,text:'А\nБ👩‍🚀\nВ',lineHeight:px,textRuns:[{start:2,end:3,style:{fontSize:40,baselineShift:'super'}}]};
 const {rows,height}=engine.layout(mixed);
 assert.equal(rows[1].baseline-rows[0].baseline,2.75);
 assert.equal(rows[2].baseline-rows[1].baseline,2.75);
 assert.ok(height>20);
 const p=engine.layout({...mixed,lineHeight:{unit:'percent',value:20}});
 assert.equal(p.rows[1].baseline-p.rows[0].baseline,8);
 assert.equal(p.rows[2].baseline-p.rows[1].baseline,4);
 assert.ok(engine.layout({...mixed,lineHeight:'auto'}).rows[1].baseline-engine.layout({...mixed,lineHeight:'auto'}).rows[0].baseline>2.75);
});
