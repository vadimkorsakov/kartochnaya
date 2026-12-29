const {test,expect,openHome,importPayload,records,openLibraryDocument,exportedDocument,exportPNG,canvasPoint,openAdvancedTypography}=require('./helpers');
const fs=require('node:fs/promises'),path=require('node:path');
const fixture=require('./fixtures/canvas-graph.json');
test.use({serviceWorkers:'block'});
test.describe.configure({timeout:60000});

async function seed(page,patch={},url='/'){
 await page.setViewportSize({width:1600,height:1100});
 await page.route('**/__shipping/**',async route=>{
  const name=new URL(route.request().url()).pathname.slice('/__shipping/'.length);
  if(!['render/rich-text-layout.mjs','render/text-baseline-shift.mjs','render/text-decorations.mjs','render/system-fonts.mjs','render/font-metadata.mjs',
   'model/rich-text.mjs','model/text-case.mjs','model/text-projection.mjs','model/text-typography.mjs',
   'model/paragraph-style.mjs','model/text-paragraphs.mjs','model/list-presets.mjs','model/line-height.mjs','render/card-paint.mjs',
   'render/text-stroke.mjs','core/primitives.mjs','core/gradient-model.mjs','core/colors.mjs',
   'core/quadratic-rectangle.mjs','core/stroke-pattern.mjs'].includes(name))return route.abort();
  await route.fulfill({body:await fs.readFile(path.join(__dirname,'../src',name)),contentType:'text/javascript'});
 });
 await page.addInitScript(()=>{
  window.justifyDraws=[];window.justifyExport=[];
  const p=CanvasRenderingContext2D.prototype,clear=p.clearRect;
  p.clearRect=function(...a){if(this.canvas.id==='canvas')window.justifyDraws=[];return clear.apply(this,a)};
  for(const method of ['fillText','strokeText','fillRect']){
   const native=p[method];p[method]=function(...args){
    const out=this.canvas.id==='canvas'?window.justifyDraws:window.captureJustifyExport?window.justifyExport:null;
    if(out)out.push({method,args,font:this.font,spacing:this.letterSpacing,baseline:this.textBaseline,alpha:this.globalAlpha,color:method==='strokeText'?this.strokeStyle:this.fillStyle,dash:this.getLineDash(),cap:this.lineCap,lineWidth:this.lineWidth});
    return native.apply(this,args);
   };
  }
 });
 await openHome(page,url);const payload=structuredClone(fixture);payload.documents=[payload.documents[0]];
 const doc=payload.documents[0];doc.groups=[];doc.background='#ffffff';doc.elements=doc.elements.filter(e=>e.id==='title');
 Object.assign(doc.elements[0],{text:'AA   BB CC DD EE\nFF GG\n\nHH II\r\nJJ\tKK\u00a0LL 👩‍💻 é',x:20,y:20,w:130,h:210,fontFamily:'Arial',fontSize:20,lineHeight:1.2,letterSpacing:0,textColor:'#111111',autoFontSize:false,rotation:0,textAlign:'justify',verticalAlign:'top',...patch});
 await importPayload(page,payload);await expect(page.locator('#toast')).toContainText('Импортировано проектов');
 const stored=(await records(page,'docs')).find(d=>d.elements.some(e=>e.id==='title'));await openLibraryDocument(page,stored.id);
 for(let i=0;i<60;i++){const z=parseInt(await page.locator('#zoomLabel').textContent());if(z===100)break;await page.locator(z>100?'#zoomOutBtn':'#zoomInBtn').click()}
 await expect(page.locator('#zoomLabel')).toHaveText('100%');return stored;
}
const layer=d=>d.elements.find(e=>e.id==='title');
async function projection(page,e){return page.evaluate(async e=>{
 const {createRichTextLayoutEngine}=await import('/__shipping/render/rich-text-layout.mjs');
 return createRichTextLayoutEngine(document.createElement('canvas').getContext('2d'),document.fonts).layoutJustified(e);
},e)}
const glyphs=calls=>calls.filter(p=>p.method!=='fillRect');
// Firefox exposes Canvas globalAlpha with float32 rounding; keep a strict numeric tolerance.
const alphaNear=(actual,expected)=>Math.abs(actual-expected)<=1e-6;
async function parity(page,info,label){
 for(let i=0;i<60;i++){const z=parseInt(await page.locator('#zoomLabel').textContent());if(z===100)break;await page.locator(z>100?'#zoomOutBtn':'#zoomInBtn').click()}
 await page.keyboard.press('Escape');const p=await canvasPoint(page,310,230);await page.mouse.click(p.x,p.y);
 const screen=await page.locator('#canvas').evaluate(c=>({width:c.width,height:c.height,data:[...c.getContext('2d').getImageData(0,0,c.width,c.height).data]}));
 expect([screen.width,screen.height]).toEqual([320,240]);
 const calls=await page.evaluate(()=>window.justifyDraws);
 await page.evaluate(()=>{window.justifyExport=[];window.captureJustifyExport=true});const png=await exportPNG(page);
 const exported=await page.evaluate(()=>{window.captureJustifyExport=false;return window.justifyExport});
 // Full glyph state, coordinates and decoration rectangles agree, with no duplicate calls.
 expect(exported).toEqual(calls);
 let max=0,changed=0;for(let i=0;i<screen.data.length;i++){const d=Math.abs(screen.data[i]-png.image.data[i]);max=Math.max(max,d);if(d)changed++}
 expect(max).toBeLessThanOrEqual(1);
 const measurement={maxChannelDelta:max,changedChannels:changed,glyphCalls:glyphs(calls).length};
 console.log('Justify parity',info.project.name,label,JSON.stringify(measurement));
 await info.attach(label+'.json',{body:JSON.stringify({measurement,calls}),contentType:'application/json'});
 await info.attach(label+'-export.png',{body:png.bytes,contentType:'image/png'});
 await info.attach(label+'-editor.png',{body:await page.screenshot(),contentType:'image/png'});
 return calls;
}

for(const rich of [false,true])test(`shared justify actual glyphs, decorations and Canvas/PNG: rich=${rich}`,async({page},info)=>{
 const patch=rich?{underline:true,textRuns:[
  {start:0,end:2,style:{fontFamily:'serif',fontSize:24,fontWeight:'700',fontStyle:'italic',lineHeight:1.4,letterSpacing:1,textColor:'#cc2244',fillOpacity:45,strokeWidth:1,strokeOpacity:35,strokeStyle:'dashed',stroke:'#2233bb',strikethrough:true}},
  {start:5,end:7,style:{fontFamily:'monospace',fontSize:18,letterSpacing:-1,textColor:'#2255bb',fillOpacity:70,strokeWidth:2,strokeOpacity:60,strokeStyle:'dotted',stroke:'#cc2244'}},
 ]}:{};
 const doc=await seed(page,patch),e=layer(doc),before=structuredClone(e),layout=await projection(page,e);
 expect(layout.rows.some(r=>r.justification.extraPerSpace>0)).toBe(true);
 expect(layout.rows.filter(r=>!r.softWrap).every(r=>r.justification.extraPerSpace===0)).toBe(true);
 expect(layout.rows.some(r=>r.width>e.w&&Math.abs(r.justification.contentWidth-e.w)<1e-6)).toBe(true);
 const calls=await parity(page,info,rich?'rich':'plain'),fills=calls.filter(p=>p.method==='fillText');
 const parts=layout.rows.filter(r=>r.y<=e.h).flatMap(r=>r.fragments);
 expect(fills.map(p=>p.args)).toEqual(parts.map(p=>[p.text,p.x,p.y]));
 expect(fills.every(p=>p.baseline==='alphabetic')).toBe(true);
 expect(fills.map(p=>p.args[0]).join('')).toBe(e.text.replace(/[\r\n]/g,''));
 if(rich){
  const strokes=calls.filter(p=>p.method==='strokeText');
  expect(strokes.map(p=>p.args)).toEqual(parts.filter(p=>p.style.strokeWidth>0).map(p=>[p.text,p.x,p.y]));
  expect(strokes.some(p=>alphaNear(p.alpha,.35)&&p.dash[0]===4)).toBe(true);
  expect(strokes.some(p=>alphaNear(p.alpha,.6)&&p.cap==='round'&&p.dash[0]===1)).toBe(true);
  expect(fills.some(p=>alphaNear(p.alpha,.45)&&p.color==='#cc2244'&&p.font.includes('italic')&&p.font.includes('24px'))).toBe(true);
  const rects=calls.filter(p=>p.method==='fillRect'&&p.args[3]<5);
  expect(rects.map(p=>p.args)).toEqual(layout.rows.flatMap(r=>r.decorations).map(r=>[r.x,r.y,r.width,r.height]));
  const first=layout.rows[0];expect(Math.max(...first.decorations.map(r=>r.x+r.width))).toBeGreaterThanOrEqual(e.w);
 }
 const saved=layer(await exportedDocument(page));expect(saved.text).toBe(before.text);expect(saved.textRuns).toEqual(before.textRuns);
 await page.reload();await expect(page.locator('#homeScreen')).toBeVisible();await openLibraryDocument(page,doc.id);
 const reopened=layer(await exportedDocument(page));expect(reopened.text).toBe(saved.text);expect(reopened.textRuns).toEqual(saved.textRuns);
 await parity(page,info,'reopened-'+rich);
});

test('justify textarea fallback, undo/redo, closing painter and zoom/mobile export',async({page},info)=>{
 const doc=await seed(page,{text:'AA BB CC DD EE'},'/?experimentalJustifyWysiwyg=0'),original=layer(doc).text;
 await page.locator('#layers [data-layer="title"] .layer-name').click();let p=await canvasPoint(page,50,35);await page.mouse.dblclick(p.x,p.y);
 await expect(page.locator('#inlineText')).toBeFocused();await expect(page.locator('#inlineWysiwyg')).toBeHidden();
 await page.locator('#inlineText').fill(original+' FF');await page.keyboard.press('Control+Enter');await expect(page.locator('#inlineText')).toBeHidden();
 expect(layer(await exportedDocument(page)).text).toBe(original+' FF');
 await page.keyboard.press('Control+z');expect(layer(await exportedDocument(page)).text).toBe(original);
 await page.keyboard.press('Control+Shift+z');expect(layer(await exportedDocument(page)).text).toBe(original+' FF');
 const calls=await parity(page,info,'closed');await page.locator('#zoomOutBtn').click();
 expect(glyphs(await page.evaluate(()=>window.justifyDraws))).toEqual(glyphs(calls));
 await page.setViewportSize({width:390,height:844});await expect(page.locator('#inlineWysiwyg')).toBeHidden();
 // Mobile uses the same document-space glyphs regardless of viewport scale.
 expect(glyphs(await page.evaluate(()=>window.justifyDraws))).toEqual(glyphs(calls));
 await page.evaluate(()=>{window.justifyExport=[];window.captureJustifyExport=true});await exportPNG(page);
 expect(glyphs(await page.evaluate(()=>window.justifyExport))).toEqual(glyphs(calls));
});

test('real Canvas geometry: hanging spaces cannot shrink auto-fit or enlarge content sizing',async({page},info)=>{
 await seed(page);
 const source=await fs.readFile(path.join(__dirname,'../src/editor.js'),'utf8');
  const fit=source.slice(source.indexOf('function autoFitTextFont('),source.indexOf('function setTextAutoFont('));
 const results=await page.evaluate(async fit=>{
  const {createRichTextLayoutEngine,supportsHorizontalTextLayout,retainRichTextSizeBase,richTextFont,resolveRichTextStyle}=await import('/__shipping/render/rich-text-layout.mjs');
  const c=document.createElement('canvas').getContext('2d'),engine=createRichTextLayoutEngine(c,document.fonts);
  const run=new Function('richTextEngine','supportsHorizontalTextLayout','retainRichTextSizeBase','textFitContext','fontString',fit+';return {autoFitTextFont,fitTextBoxToContent}')(engine,supportsHorizontalTextLayout,retainRichTextSizeBase,c,e=>richTextFont(resolveRichTextStyle(e)));
  const cases=[];
  for(const text of ['AA   BB CC DD EE','AA BB\n\nCC DD\r\n','A\tB C\u00a0D EE','ABCDEFGHIJKLMNO','AV fi é 👩‍💻 AA BB'])for(const letterSpacing of [-1,0,2]){
   const e={type:'text',text,w:105,h:180,fontFamily:'Arial',fontSize:20,lineHeight:1.2,letterSpacing,autoFontSize:true,textAlign:'justify'},before=structuredClone(e);
   const natural=engine.layout({...e,textAlign:'left'}),projected=engine.layoutJustified(e);
   const manual=engine.layoutJustified({...e,autoFontSize:false});
   const left={...e,textAlign:'left'};run.autoFitTextFont(left);run.autoFitTextFont(e);
   const sized={...before},sizedLeft={...before,textAlign:'left'};run.fitTextBoxToContent(sized);run.fitTextBoxToContent(sizedLeft);
   const hanging=row=>row.width>before.w+.001&&Math.abs(row.justification.contentWidth-before.w)<.001;
   cases.push({text,letterSpacing,fontSize:e.fontSize,leftSize:left.fontSize,box:[sized.w,sized.h],leftBox:[sizedLeft.w,sizedLeft.h],
    manualHanging:manual.rows.some(hanging),autoHanging:projected.rows.some(hanging),hidden:projected.rows.some(r=>r.hiddenSeparator),
    wraps:projected.rows.map(r=>[r.start,r.end]),naturalWraps:natural.rows.map(r=>[r.start,r.end]),sourcePreserved:e.text===before.text});
  }
  c.font='20px Arial';c.fontKerning='normal';c.letterSpacing='0px';const boundary=c.measureText('AA BB CC').width;
  const edge=[-.1,0,.1].map(d=>engine.layoutJustified({text:'AA BB CC',w:boundary+d,h:100,fontSize:20}).rows.length);
  const items={type:'text',text:'One\nTwo',w:290,h:90,fontFamily:'Arial',fontSize:20,lineHeight:1.2,autoFontSize:true,
   paragraphRuns:[{start:0,style:{listKind:'bullet'}},{start:4,style:{listKind:'bullet'}}]};
  const spaced={...items,paragraphRuns:items.paragraphRuns.map(p=>({...p,style:{...p.style,listItemSpacing:24}}))};
  const sized={...items},sizedSpaced={...spaced};
  run.fitTextBoxToContent(sized);run.fitTextBoxToContent(sizedSpaced);
  run.autoFitTextFont(items);run.autoFitTextFont(spaced);
  return {cases,boundary,edge,listFit:[items.fontSize,spaced.fontSize],listHeightIncrease:sizedSpaced.h-sized.h};
 },fit);
 for(const c of results.cases){expect(c.fontSize).toBe(c.leftSize);expect(c.box).toEqual(c.leftBox);expect(c.wraps).toEqual(c.naturalWraps);expect(c.sourcePreserved).toBe(true)}
 expect(results.cases.some(c=>c.manualHanging)).toBe(true);
 expect(results.cases.some(c=>c.hidden)).toBe(true);
 expect(results.cases.some(c=>c.autoHanging)).toBe(false);
 expect(results.edge[0]).toBeGreaterThan(results.edge[1]);expect(results.edge[1]).toBe(results.edge[2]);
 expect(results.listFit[1]).toBeLessThan(results.listFit[0]);
 expect(results.listHeightIncrease).toBe(24);
 await info.attach('geometry.json',{body:JSON.stringify(results,null,2),contentType:'application/json'});
});

test('real Canvas auto-fit agrees with an exhaustive scan of tenths',async({page},info)=>{
 await seed(page);
 const results=await page.evaluate(async()=>{
  const {createRichTextLayoutEngine}=await import('/__shipping/render/rich-text-layout.mjs');
  const engine=createRichTextLayoutEngine(document.createElement('canvas').getContext('2d'),document.fonts);
  const paragraph='При вставке большого объёма текста автоматический подбор иногда выбирает неоправданно маленький размер шрифта. В нижней части текстовой рамки остаётся много свободного места.';
  const text=Array(5).fill(paragraph).join('\n\n');
  const list='Пункт 1\nДлинный второй пункт\nТретий пункт';
  const paragraphRuns=[0,8,29].map((start,index)=>({start,style:{
   listKind:'ordered',...(index===0?{listStart:9}:{}),listIndent:10,listGap:7,listItemSpacing:9,listMarkerScale:140,
  }}));
  const examples=[
   {text,w:120,h:490,max:56},
   {text,w:220,h:490,max:56},
   {text,w:360,h:490,max:56},
   {text:'Тест автоматического подбора размера текста.',w:180,h:110,max:100},
   {text:list,w:133,h:105,max:106,paragraphRuns,textAlign:'justify',
    textRuns:[{start:11,end:18,style:{fontSize:30,fontWeight:'700',baselineShift:'super'}}]},
  ];
  return examples.map(({max,...example})=>{
   const layer={type:'text',autoFontSize:true,fontFamily:'Arial',fontSize:20,textRunsBaseFontSize:20,lineHeight:1.1,...example};
   const layout=fontSize=>layer.textAlign==='justify'?engine.layoutJustified({...layer,fontSize}):engine.layout({...layer,fontSize});
   let expected=1;
   for(let tick=10;tick<=max*10;tick++)if(layout(tick/10).fits)expected=tick/10;
   const actual=engine.fitFontSize(layer), block=layout(actual);
   return {w:layer.w,h:layer.h,actual,expected,height:block.height,rows:block.rows.length,nextFits:layout((Math.round(actual*10)+1)/10).fits};
  });
 });
 for(const item of results){
  expect(item.actual,JSON.stringify(item)).toBe(item.expected);
  expect(item.height).toBeLessThanOrEqual(item.h);
  expect(item.nextFits).toBe(false);
 }
 await info.attach('autofit-oracle.json',{body:JSON.stringify(results,null,2),contentType:'application/json'});
});

test('justify retains contextual glyph origin across stroke and opacity run boundaries',async({page})=>{
 await seed(page);
 const rows=await page.evaluate(async()=>{
  const {createRichTextLayoutEngine}=await import('/__shipping/render/rich-text-layout.mjs');
  const engine=createRichTextLayoutEngine(document.createElement('canvas').getContext('2d'),document.fonts);
  return ['AV','fi'].map(text=>{
   const e={text,w:200,h:100,fontFamily:'serif',fontSize:32,textRuns:[{start:0,end:1,style:{fillOpacity:50,strokeWidth:1}}]};
   return {natural:engine.layout(e).rows[0].fragments,justify:engine.layoutJustified(e).rows[0].fragments};
  });
 });
 for(const row of rows)expect(row.justify.map(p=>[p.text,p.x,p.logicalX??p.x])).toEqual(row.natural.map(p=>[p.text,p.x,p.logicalX??p.x]));
});

test('list spacing has shared desktop and mobile Canvas/PNG geometry with pixel-identical zero spacing',async({page},info)=>{
 const text='AA BB CC DD EE\nNext item\nLast item';
 const starts=[0,text.indexOf('Next'),text.indexOf('Last')];
 const paragraphRuns=starts.map((start,i)=>({start,style:{listKind:'ordered',...(i===0?{listStart:9}:{})}}));
 const doc=await seed(page,{text,paragraphRuns}),e=layer(doc);
 const bare=(await exportPNG(page)).image.data;
 const zero=await page.evaluate(async e=>{
  const {createRichTextLayoutEngine}=await import('/__shipping/render/rich-text-layout.mjs');
  const c=document.createElement('canvas').getContext('2d'),engine=createRichTextLayoutEngine(c,document.fonts);
  const draw=element=>{
   c.canvas.width=320;c.canvas.height=240;
   c.textBaseline='alphabetic';c.fillStyle='#111111';
   for(const row of engine.layoutJustified(element).rows)for(const part of [row.marker,...row.fragments]){
    if(!part)continue;
    c.font=part.style.fontSize+'px Arial';c.fillText(part.text,part.x,part.y);
   }
   return c.canvas.toDataURL();
  };
  return draw(e)===draw({...e,paragraphRuns:e.paragraphRuns.map(run=>({...run,style:{...run.style,listItemSpacing:0}}))});
 },e);
 expect(zero).toBe(true);
 await page.locator('#layers .layer-name').first().click();
 await openAdvancedTypography(page);
 await page.getByRole('button',{name:'Настроить существующий список'}).click();
 const field=page.locator('[data-list-field=listItemSpacing]');
 await field.fill('23.5');await field.press('Enter');
 const saved=layer(await exportedDocument(page));
 expect(saved.paragraphRuns).toEqual(paragraphRuns.map(run=>({...run,style:{...run.style,listItemSpacing:23.5}})));
 const calls=await parity(page,info,'list-item-spacing');
 const spaced=(await exportPNG(page)).image.data;
 expect(spaced.equals(bare)).toBe(false);
 const layout=await projection(page,saved);
 expect(calls.filter(call=>call.method==='fillText').map(p=>p.args)).toEqual(layout.rows.flatMap(r=>[r.marker,...r.fragments].filter(Boolean)).map(p=>[p.text,p.x,p.y]));
 await page.setViewportSize({width:390,height:844});
 expect(glyphs(await page.evaluate(()=>window.justifyDraws))).toEqual(glyphs(calls));
 expect((await exportPNG(page)).image.data.equals(spaced)).toBe(true);
});

async function measureBackdrops(page, cases){
 const source=await fs.readFile(path.join(__dirname,'../src/editor.js'),'utf8');
 const mixed=source.slice(source.indexOf('function mixedTextLayout('),source.indexOf('// The editable surface projects'));
 const backdrop=source.slice(source.indexOf('function tf43Backdrop('),source.indexOf('function tf43Under('));
 return page.evaluate(async({mixed,backdrop,cases})=>{
  const {createRichTextLayoutEngine,supportsHorizontalTextLayout,richTextFont}=await import('/__shipping/render/rich-text-layout.mjs');
  const {layoutHorizontalText}=await import('/__shipping/render/card-paint.mjs');
  const engine=createRichTextLayoutEngine(document.createElement('canvas').getContext('2d'),document.fonts),rows=[];
  let radius;
  const canvas=d=>Object.assign(document.createElement('canvas'),{width:d.width,height:d.height});
  const run=new Function('richTextEngine','supportsHorizontalTextLayout','richTextFont','layoutHorizontalText','fxCanvas','tf45UnionPath',`
   const app={},pngRendering=false,clamp=(x,a,b)=>Math.max(a,Math.min(b,x)),normalizeHex=x=>x,fxLimitMask=()=>{};
   ${mixed}\n${backdrop}\nreturn tf43Backdrop;`)(engine,supportsHorizontalTextLayout,richTextFont,layoutHorizontalText,canvas,(c,r,value)=>{radius=value;rows.push(...r);c.beginPath();for(const p of r)c.rect(p.l,p.t,p.r-p.l,p.b-p.t)});
  return cases.map(({e,spread=3,roundness=0,probes=[]})=>{
   rows.length=0;
   run(e,{spread,roundness},{width:320,height:240});
   const layout=layoutHorizontalText(engine,e);
   const c=canvas({width:1,height:1}).getContext('2d');c.textBaseline='alphabetic';c.fontKerning='normal';
   const ink=layout.rows.filter(row=>row.y<e.h).map(row=>[row.marker,...row.fragments].filter(p=>p?.text.trim()).map(part=>{
    c.font=richTextFont(part.style);c.letterSpacing=part.style.letterSpacing+'px';
    const m=c.measureText(part.text);
    return {top:part.y-m.actualBoundingBoxAscent,bottom:part.y+m.actualBoundingBoxDescent,part};
   }).filter(p=>p.bottom>p.top&&p.bottom>0&&p.top<e.h)).filter(parts=>parts.length);
   const body=probes.map((entries,i)=>entries.map(([index,probe])=>{
    const {part}=ink[i][index];c.font=richTextFont(part.style);c.letterSpacing='0px';
    const m=c.measureText(probe);
    return {top:part.y-m.actualBoundingBoxAscent,bottom:part.y+m.actualBoundingBoxDescent};
   }));
   return {rows:[...rows],layout,ink,body,radius};
  });
 },{mixed,backdrop,cases});
}

test('text backdrop measures justified visible fragments instead of hanging source spaces',async({page})=>{
 const doc=await seed(page,{text:'AA   BB CC DD EE'}),e=layer(doc);
 const [result]=await measureBackdrops(page,[{e}]);
 const visible=result.layout.rows.filter(r=>r.fragments.some(p=>p.text.trim()));
 expect(result.rows).toHaveLength(visible.length);
 for(const [i,row] of visible.entries()){
  const parts=row.fragments.filter(p=>p.text.trim());expect(result.rows[i].l).toBe(parts[0].x-3);
  expect(result.rows[i].r).toBe(parts.at(-1).x+parts.at(-1).width+3);
  if(row.justification.extraPerSpace>0){expect(result.rows[i].r).toBeCloseTo(e.w+3,6);expect(row.width).toBeGreaterThan(e.w)}
 }
});


test('text backdrop balances exterior ink around the letter bodies on visible rows',async({page})=>{
 const base=layer(await seed(page,{text:'КОНЦЕРТ ГРУППЫ',fontSize:28,w:290,h:210,textAlign:'center'}));
 const cases=[
  {text:'КОНЦЕРТ ГРУППЫ',probes:[[[0,'Н']]],edge:'bottom'},
  {text:'КОНЦЕРТ',probes:[[[0,'Н']]],edge:'bottom'},
  {text:'КОНТУР',probes:[[[0,'Н']]]},
  {text:'ЙОД ЁЛКА',probes:[[[0,'Н']]],edge:'top',fontFamily:'serif',spread:0},
  {text:'урфдцщ',probes:[[[0,'х']]],fontFamily:'serif',spread:8,roundness:82},
  {text:'Ay éj',probes:[[[0,'H']]],edge:'bottom',fontFamily:'serif'},
  {text:'ÁBCD',probes:[[[0,'H']]],edge:'top'},
  {text:'Mixщ',textRuns:[{start:3,end:4,style:{fontSize:46,fontFamily:'serif',bold:true,italic:true,baselineShift:'sub'}}],
   probes:[[[0,'H'],[1,'х']]]},
  {text:'КОНТУР\nЦЕНТР',probes:[[[0,'Н']],[[0,'Н']]],edge:'bottom'},
  {text:'ЁЛКА\nКОНТУР',probes:[[[0,'Н']],[[0,'Н']]],edge:'top'},
  {text:'КОНТУР\nЙОД ЦЕНТР\nКОНТУР',probes:[[[0,'Н']],[],[[0,'Н']]],interior:true},
  {text:'КОНТУР\nЙЁЦЩ',h:32,probes:[[[0,'Н']]]},
  {text:'123 ! 😀',probes:[]},
  {text:'КОНТУР\nЦЕНТР',probes:[[[1,'Н']],[[1,'Н']]],paragraphRuns:[{start:0,style:{listKind:'ordered'}},{start:7,style:{listKind:'ordered'}}]},
 ];
 const results=await measureBackdrops(page,cases.map(({probes,spread,roundness,edge,interior,...patch})=>({e:{...base,...patch},probes,spread,roundness})));
 for(const [i,{rows,ink,body,radius}] of results.entries()){
  const {text,spread=3,roundness=0,edge,interior,h=base.h}=cases[i],first=rows[0],last=rows.at(-1);
  const inkTop=Math.min(...ink[0].map(p=>p.top)),inkBottom=Math.min(h,Math.max(...ink.at(-1).map(p=>p.bottom)));
  const top=body.length?Math.min(...body[0].map(p=>p.top)):inkTop;
  const bottom=body.length?Math.max(...body.at(-1).map(p=>p.bottom)):inkBottom;
  const upper=top-first.t-spread,lower=last.b-bottom-spread;
  expect(upper,text).toBeCloseTo(lower,6);
  expect(upper,text).toBeCloseTo(Math.max(0,top-inkTop,inkBottom-bottom),6);
  expect(first.t,text).toBeLessThanOrEqual(inkTop-spread);
  expect(last.b,text).toBeGreaterThanOrEqual(inkBottom+spread);
  if(edge==='top')expect(top-inkTop,text).toBeGreaterThan(0);
  if(edge==='bottom')expect(inkBottom-bottom,text).toBeGreaterThan(0);
  if(interior){
   const oldTop=Math.min(...ink[1].map(p=>p.top))-spread,oldBottom=Math.max(...ink[1].map(p=>p.bottom))+spread;
   expect(rows[1].t).toBeCloseTo((Math.max(...ink[0].map(p=>p.bottom))+spread+oldTop)/2,6);
   expect(rows[1].b).toBeCloseTo((oldBottom+Math.min(...ink[2].map(p=>p.top))-spread)/2,6);
  }
  if(h===32)expect(rows).toHaveLength(1);
  if(cases[i].paragraphRuns)expect(first.l).toBe(ink[0][0].part.x-spread);
  if(roundness)expect(radius).toBeGreaterThan(0);
  else expect(radius).toBe(0);
 }
});
