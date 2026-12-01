const {test,expect}=require('@playwright/test');
const {PNG}=require('pngjs');
const {createHash}=require('node:crypto');
const {openHome,importPayload,records,openLibraryDocument,exportPNG}=require('../helpers');
const graph=require('../fixtures/canvas-graph.json');
const {original,start,end,fixture,wip,at,expected,waitClean,waitRecovery,install}=require('./lab-harness.cjs');

const nativeFlow='pre-wrap';
const sampleFlow=(page,images=false)=>page.evaluate(images=>m20.nativeGeometry(images),images);
const dataPNG=url=>PNG.sync.read(Buffer.from(url.slice(url.indexOf(',')+1),'base64'));

function pixelDiff(first,second){
 expect([first.width,first.height]).toEqual([second.width,second.height]);
 let pixels=0,maxChannel=0,inkUnion=0,inkMismatch=0;
 // Ignore the bright yellow Chromium composition background in the ink
 // mask. The unfiltered RGBA comparison still includes all changed pixels.
 const ink=(data,i)=>.2126*data[i]+.7152*data[i+1]+.0722*data[i+2]<160;
 for(let i=0;i<first.data.length;i+=4){
  const a=ink(first.data,i), b=ink(second.data,i);
  if(a||b)inkUnion++;
  if(a!==b)inkMismatch++;
  let delta=0;
  for(let channel=0;channel<4;channel++)delta=Math.max(delta,Math.abs(first.data[i+channel]-second.data[i+channel]));
  if(delta)pixels++;
  maxChannel=Math.max(maxChannel,delta);
 }
 return {pixels,maxChannel,inkMismatch,inkUnion};
}

async function nativeRaster(page,info,label,sample){
 const nativeBytes=await page.locator('#stage').screenshot();
 const dom=PNG.sync.read(nativeBytes), measured=dataPNG(sample.measuredPNG), canonical=dataPNG(sample.canonicalPNG);
 const rgba=image=>createHash('sha256').update(image.data).digest('hex');
 const raster={domMeasured:pixelDiff(dom,measured),domCanonical:pixelDiff(dom,canonical),
  measuredCanonical:pixelDiff(measured,canonical),rgbaDigests:[dom,measured,canonical].map(rgba)};
 if(label==='mixed-justify-pre-wrap'||label==='grow'||label==='commit'){
  for(const [name,bytes] of [['DOM',nativeBytes],['measured',PNG.sync.write(measured)],['canonical',PNG.sync.write(canonical)]]){
   await info.attach(label+'-'+name+'.png',{body:bytes,contentType:'image/png'});
  }
 }
 return raster;
}

async function paintedCaret(page){
 const png=PNG.sync.read(await page.locator('#stage').screenshot({caret:'initial'}));
 const points=[];
 for(let x=0;x<png.width;x++){
  let start=null;
  for(let y=0;y<=png.height;y++){
   const i=(y*png.width+x)*4;
   const caret=y<png.height&&png.data[i]===120&&png.data[i+1]===87&&png.data[i+2]===222;
   if(caret)start??=y;
   else if(start!==null){
    if(y-start>=3)points.push({x,top:start,bottom:y});
    start=null;
   }
  }
 }
 return points;
}

async function attachFlow(info,name,report){
 await info.attach(name,{body:JSON.stringify(report,null,2),contentType:'application/json'});
}

function summary({canonicalPNG,measuredPNG,...geometry}){
 return geometry;
}

const staticFixtures=[
 ['short',fixture({text:'Привет, мир!',textRuns:[]})],
 ...['left','center','right','justify'].map(textAlign=>['mixed-'+textAlign,fixture({textAlign})]),
 ['typography',fixture({
  text:'AV office  Ввод и размеры 👩‍💻  е́\n\nШирина   слова\tи перенос\u00a0вместе\n'+
   'Сверхдлинноесловобезразделителейсодержащемногоразныхбукв\n',
  letterSpacing:.5,textAlign:'justify',
  textRuns:[{start:0,end:2,style:{textColor:'#bb0000'}},
   {start:2,end:9,style:{fontStyle:'italic',fontFamily:'DejaVu Serif',letterSpacing:1,underline:true}},
   {start:11,end:18,style:{fontSize:35,fontWeight:'700',lineHeight:1.55,strikethrough:true}}],
 })],
 ['hidden-separator',fixture({text:'AA   BB CC DD EE\n\nFF GG\n',w:105,autoFontSize:true,
  fontSize:20,textRuns:[],textAlign:'justify'})],
 ['shared-font',fixture({text:'AV To ffi  Ёж и буквы с разной высотой.\nЕщё строка с пробелами и е́.',
  fontFamily:'M202 Fixture',textAlign:'justify',textRuns:[{start:10,end:22,style:{fontSize:31,letterSpacing:1}}],
 })],
];

for(const viewport of [{width:360,height:640},{width:390,height:844}]){
 test.describe('M2.0.2 '+viewport.width,()=>{
  test.use({viewport});

  test('M2.0.2 static CSS and measured painter',async({page,browser},info)=>{
   test.setTimeout(60_000);
   const report=[];
   for(const [name,e] of staticFixtures)for(const flow of ['pre-wrap','break-spaces']){
    await install(page,e,{nativeFlow:flow,fixtureFont:name==='shared-font'});
    const sample=await sampleFlow(page,true);
    expect(await wip(page)).toMatchObject({element:e,dom:e.text,clean:true});
    expect(sample.domMatches).toBe(true);
    expect(sample.matched).toBeGreaterThan(0);
    expect(sample.ambiguousRanges).toBe(0);
    if(name==='hidden-separator')expect(sample.hiddenSeparators.length).toBeGreaterThan(0);
    const label=name+'-'+flow;
    const raster=await nativeRaster(page,info,label,sample);
    report.push({name,flow,...summary(sample),raster});
   }
   expect(report.some(s=>s.differentRow>0)).toBe(true);
   expect(report.some(s=>s.maxOnSameRow.baselineProxy>1)).toBe(true);
   await attachFlow(info,'m202-static.json',{browser:browser.version(),viewport,report});
  });

  for(const scenario of ['middle','edge','reverse']){
   test('M2.0.2 CDP '+scenario,async({page,browser},info)=>{
    const textAlign=scenario==='edge'?'justify':'left';
    const second=original.indexOf('Второй'),last=original.indexOf('Последний');
    const e=fixture({textAlign,...(scenario==='reverse'?{paragraphRuns:[
     {start:second,style:{listKind:'bullet'}},{start:last,style:{listKind:'ordered'}},
    ]}:{})});
    await install(page,e,{nativeFlow});
    const cdp=await page.context().newCDPSession(page);
    const report=[];
    const compose=(text,start=text.length,end=start)=>cdp.send('Input.imeSetComposition',{text,selectionStart:start,selectionEnd:end});
    const first=scenario==='reverse'?start+1:16, lastSelected=scenario==='reverse'?end-1:first;
    let from=first,to=lastSelected;
    if(scenario==='edge'){
     const {edgeTarget}=await sampleFlow(page);
     expect(edgeTarget).toBeTruthy();
     await page.touchscreen.tap(edgeTarget.x,edgeTarget.y);
     expect((await wip(page)).caret).toEqual({anchor:edgeTarget.offset,focus:edgeTarget.offset});
     from=to=edgeTarget.offset;
    }else await at(page,to,from);

    async function sample(label,text,images=false){
     const result=await sampleFlow(page,images);
     if(images){
      result.paintedCaret=await paintedCaret(page);
      result.raster=await nativeRaster(page,info,label,result);
     }
     report.push({label,...summary(result)});
     if(text===undefined)return result;
     expect(await wip(page)).toMatchObject({element:e,history:{index:0,states:[{element:e}]},
      phase:'composing',dom:e.text.slice(0,from)+text+e.text.slice(to)});
     expect(result).toMatchObject({startCount:1,endCount:0,domMatches:true,composingNode:true,sameParagraphs:true,sameSelectionRange:true});
     expect(result.updates.every(s=>s.sameNode&&s.trusted)).toBe(true);
     expect(result.scroll.slice(0,2)).toEqual([0,0]);
     expect(result.composingVisible[0]).toBe(result.composingVisible[1]);
     expect(result.focus).toBe(from+text.length);
     expect(result.caret?.visible).toBe(true);
     return result;
    }

    const before=await sample('before');
    expect([before.anchor,before.focus]).toEqual([to,from]);
    if(scenario==='reverse'){
     expect(before.selectionRects.length).toBeGreaterThan(0);
     expect(before.caret).toBeNull();
    }
    const short='ёс👩‍💻е\u0301';
    if(scenario==='middle'){
     await compose('ё');await sample('start','ё');
     const long='композиция с длинной строкой и emoji 👩‍💻 '.repeat(3)+'е\u0301';
     await compose(long);const grown=await sample('grow',long,true);
     expect(grown.composingRows[0]).toBeGreaterThan(2);
     await compose(long,2,7);
     const highlighted=await sample('composition-selection');
     expect([highlighted.anchor,highlighted.focus]).toEqual([from+2,from+7]);
     expect(highlighted.selectionRects.length).toBeGreaterThan(0);
     expect(highlighted.caret).toBeNull();
     await compose(short);await sample('shrink',short);
    }else if(scenario==='edge'){
     await compose('композиция');await sample('start','композиция');
     await page.setViewportSize({...viewport,height:viewport.height-140});
     await page.evaluate(()=>m20.resize(.8));
     const resized=await sample('resize','композиция');
     expect([resized.scale,...resized.viewport]).toEqual([.8,viewport.width,viewport.height-140]);
     await compose('композиция и ё');await sample('update','композиция и ё');
     await compose('');await waitClean(page);
     const cancelled=await sample('cancel');
     expect(cancelled).toMatchObject({startCount:1,endCount:1,domMatches:true,focus:from});
     expect(await wip(page)).toMatchObject({element:e,history:{index:0,states:[{element:e}]}});
     await attachFlow(info,'m202-cdp.json',{browser:browser.version(),viewport,scenario,report,trace:await page.evaluate(()=>m20.trace())});
     return;
    }else{
     await compose('ёж');await sample('start','ёж');
     await compose(short);await sample('replace',short);
    }
    const next=await expected(page,from,to,short);
    await cdp.send('Input.insertText',{text:short});await waitClean(page);
    const commit=await sample('commit',undefined,true);
    expect(commit).toMatchObject({startCount:1,endCount:1,domMatches:true,focus:from+short.length});
    expect(await wip(page)).toMatchObject({element:next,history:{index:1,states:[{element:e},{element:next}]}});
    await page.keyboard.insertText('я');
    expect((await wip(page)).history.index).toBe(2);
    await page.keyboard.press('Control+z');
    expect((await wip(page)).element).toEqual(next);
    await page.keyboard.press('Control+z');
    expect(await wip(page)).toMatchObject({element:e,caret:{anchor:to,focus:from},history:{index:0}});
    await page.keyboard.press('Control+y');
    expect((await wip(page)).element).toEqual(next);
    await page.locator('#finish').tap();
    const done=PNG.sync.read(await page.locator('#stage').screenshot());
    const doneDiff=pixelDiff(done,dataPNG(commit.canonicalPNG));
    expect(doneDiff.maxChannel).toBeLessThanOrEqual(1);
    expect(commit.raster.domCanonical.inkMismatch).toBeGreaterThan(0);
    const shipping=scenario==='middle'?await shippingRaster(page,next,commit):null;
    await attachFlow(info,'m202-cdp.json',{browser:browser.version(),viewport,scenario,report,doneDiff,shipping,
     trace:await page.evaluate(()=>m20.trace())});
   });
  }
 });
}

async function shippingRaster(lab,value,preview){
 // The shipping editor gets a copy of the confirmed test fixture on its own
 // origin. The experimental page never opens the app or reads its storage.
 const page=await lab.context().newPage();
 try{
  await page.setViewportSize({width:1280,height:900});
  await openHome(page);
  const payload=structuredClone(graph),doc=payload.documents[0];
  const title=doc.elements.find(e=>e.id==='title');
  payload.documents=[{...doc,width:value.w,height:value.h,groups:[],elements:[
   {...title,...value,x:0,y:0,groupId:null},
  ]}];
  await importPayload(page,payload);
  const stored=(await records(page,'docs')).find(d=>d.elements.some(e=>e.id==='title'));
  await openLibraryDocument(page,stored.id);
  for(let i=0;i<60;i++){
   const zoom=parseInt(await page.locator('#zoomLabel').textContent());
   if(zoom===100)break;
   await page.locator(zoom>100?'#zoomOutBtn':'#zoomInBtn').click();
  }
  await expect(page.locator('#zoomLabel')).toHaveText('100%');
  const canvas=dataPNG(await page.locator('#canvas').evaluate(canvas=>canvas.toDataURL()));
  const png=(await exportPNG(page,value.w,value.h)).image;
  const canvasPNG=pixelDiff(canvas,png), canonicalPNG=pixelDiff(dataPNG(preview.canonicalPNG),png);
  const measuredPNG=pixelDiff(dataPNG(preview.measuredPNG),png);
  expect(canvasPNG.maxChannel).toBeLessThanOrEqual(1);
  expect(canonicalPNG.maxChannel).toBeLessThanOrEqual(1);
  expect(measuredPNG.inkMismatch).toBeGreaterThan(0);
  return {canvasPNG,canonicalPNG,measuredPNG};
 }finally{await page.close();}
}

test('M2.0.2 recovery, close and origin isolation',async({page},info)=>{
 const e=fixture();
 await install(page,e,{nativeFlow});
 expect(new URL(page.url()).origin).toBe('https://m202.invalid');
 expect(await page.evaluate(async()=>indexedDB.databases())).toEqual([]);
 const blocked=await page.evaluate(async()=>fetch('http://127.0.0.1:4173/').then(()=>false,()=>true));
 expect(blocked).toBe(true);
 await at(page,16);
 const cdp=await page.context().newCDPSession(page);
 const raster=()=>page.locator('#ink').evaluate(canvas=>canvas.toDataURL());
 const before=await raster();
 await cdp.send('Input.imeSetComposition',{text:'черновик',selectionStart:8,selectionEnd:8});
 expect((await sampleFlow(page)).composingNode).toBe(true);
 await page.evaluate(()=>document.querySelector('#finish').click());
 await cdp.send('Input.insertText',{text:'черновик'});
 expect(await wip(page)).toMatchObject({element:e,history:{index:0,states:[{element:e}]}});
 expect(await raster()).toBe(before);
 await page.evaluate(([e,nativeFlow])=>m20.open(e,{nativeFlow}),[e,nativeFlow]);
 await at(page,16);
 await cdp.send('Input.imeSetComposition',{text:'ёж',selectionStart:2,selectionEnd:2});
 await page.locator('#editor').evaluate(host=>host.append(document.createElement('b')));
 await cdp.send('Input.insertText',{text:'ёж'});
 await waitRecovery(page);
 const rejected=await wip(page);
 expect(rejected).toMatchObject({element:e,history:{index:0},phase:'recovery-required'});
 await page.locator('#recover').tap();
 expect(await wip(page)).toMatchObject({element:e,dom:e.text,history:{index:0},clean:true});
 await at(page,16);
 await page.keyboard.insertText('я');
 expect(await wip(page)).toMatchObject({element:{text:e.text.slice(0,16)+'я'+e.text.slice(16)},history:{index:1},clean:true});
 expect(await page.evaluate(async()=>indexedDB.databases())).toEqual([]);
 await attachFlow(info,'m202-recovery.json',{origin:new URL(page.url()).origin,blocked,closedRasterIdentical:true,recovered:true});
});

test('M2.0.2 native normalization of LF in an empty paragraph',async({page},info)=>{
 const e=fixture({text:'А\n\nБ\n',textRuns:[]});
 await install(page,e,{nativeFlow});
 const empty=page.locator('[data-native-paragraph]').nth(1),box=await empty.boundingBox();
 await page.touchscreen.tap(box.x+2,box.y+box.height/2);
 expect((await wip(page)).caret).toEqual({anchor:2,focus:2});
 const before=await sampleFlow(page);
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Input.imeSetComposition',{text:'ё',selectionStart:1,selectionEnd:1});
 const during=await sampleFlow(page);
 const native=await wip(page);
 const paragraphHTML=await empty.evaluate(node=>node.innerHTML);
 expect(native).toMatchObject({element:e,dom:'А\nёБ\n',history:{index:0},phase:'composing'});
 expect(during.domMatches).toBe(false);
 await cdp.send('Input.insertText',{text:'ё'});
 await expect.poll(async()=>(await wip(page)).phase).toMatch(/confirmed|recovery-required/);
 const terminal=await wip(page);
 const after=await sampleFlow(page);
 await attachFlow(info,'m202-empty.json',{
  before:summary(before),during:summary(during),paragraphHTML,rawDOM:native.dom,terminal,after:summary(after),
 });
 if(terminal.phase==='confirmed'){
  expect(terminal).toMatchObject({element:{text:'А\nё\nБ\n'},dom:'А\nё\nБ\n',history:{index:1}});
 }else{
  expect(terminal).toMatchObject({element:e,history:{index:0}});
  await page.locator('#recover').tap();
  expect(await wip(page)).toMatchObject({element:e,dom:e.text,history:{index:0},clean:true});
 }
});

test('M2.0.2 performance of full-document geometry reads',async({page},info)=>{
 const timings=[];
 for(const [name,e] of [['mixed',fixture()],['long',fixture({text:(original+'\n').repeat(20),textRuns:[],h:10000})]]){
  await install(page,e,{nativeFlow});
  await at(page,4);
  const samples=[];
  for(let i=0;i<12;i++){
   await page.keyboard.insertText('а');
   await expect.poll(()=>page.evaluate(()=>m20.metrics().frames.length)).toBe(i+1);
   const {rangeMs,geometryMs}=await sampleFlow(page);
   samples.push({rangeMs,geometryMs});
  }
  const metrics=await page.evaluate(()=>m20.metrics());
  const quantiles=values=>{
   const sorted=[...values].sort((a,b)=>a-b);
   return {p50:(sorted[5]+sorted[6])/2,p95:sorted[11]};
  };
  timings.push({name,utf16:e.text.length,samples:samples.length,metrics,inputToFrame:quantiles(metrics.frames),
   ranges:quantiles(samples.map(s=>s.rangeMs)),geometry:quantiles(samples.map(s=>s.geometryMs))});
 }
 await attachFlow(info,'m202-performance.json',timings);
});
