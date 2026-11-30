const {readFile}=require('node:fs/promises');
const {join}=require('node:path');
const {build}=require('esbuild');
const {test,expect}=require('@playwright/test');
const {PNG}=require('pngjs');
const {patch}=require('../mobile-wysiwyg-m0/harness.cjs');

const word='красное', original=patch().text;
const start=original.indexOf(word),end=start+word.length;
const fixture=(extra={})=>{
 const e={type:'text',...patch(),w:300,h:470,...extra};
 if(!extra.text){
  const at=e.text.indexOf('обычный');
  e.textRuns.find(r=>r.start===at).style.fontWeight='700';
 }
 return e;
};
const wip=page=>page.evaluate(()=>m20.state());
const at=(page,anchor,focus=anchor)=>page.evaluate(([a,f])=>m20.select(a,f),[anchor,focus]);
const expected=(page,start,end,text)=>page.evaluate(args=>m20.expected(...args),[start,end,text]);
const waitClean=page=>expect.poll(async()=>(await wip(page)).clean).toBe(true);
const waitRecovery=page=>expect(page.locator('#recover')).toBeVisible();

let files;
async function install(page,e=fixture(),options={}){
 files??=Promise.all([
  readFile(join(__dirname,'lab.html'),'utf8'),
  readFile(join(__dirname,'../../src/styles/legacy-01.css'),'utf8'),
  build({entryPoints:[join(__dirname,'lab.mjs')],bundle:true,format:'iife',platform:'browser',write:false}),
 ]);
 const [html,css,bundle]=await files;
 const styles=css.split('\n').filter(line=>/^\.(inline-wysiwyg|wysiwyg-canvas-ink)/.test(line)).join('\n');
 await page.route('**/__m20/lab.html',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:html.replace('</style>',styles+'\n</style>')}));
 await page.route('**/__m20/lab.js',route=>route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text}));
 await page.goto('/__m20/lab.html');
 await page.evaluate(([e,options])=>m20.open(e,options),[e,options]);
}
async function evidence(info,name,value){
 await info.attach(name,{body:JSON.stringify(value,null,2),contentType:'application/json'});
 console.log(name,JSON.stringify(value));
}
function composition(page,type,data=''){
 return page.locator('#editor').evaluate((host,{type,data})=>host.dispatchEvent(new CompositionEvent('composition'+type,{bubbles:true,data})),{type,data});
}
function replay(page,{inputType,data,cancelable=false,change=true,target=false,isComposing=false,terminalBeforeMutation}){
 return page.locator('#editor').evaluate((host,options)=>{
  const {inputType,data,cancelable,change,target,isComposing,terminalBeforeMutation}=options;
  const sel=getSelection(),range=sel.getRangeAt(0);
  const event=new InputEvent('beforeinput',{bubbles:true,cancelable,inputType,data,isComposing});
  if(target)Object.defineProperty(event,'getTargetRanges',{value:()=>[new StaticRange({
   startContainer:range.startContainer,startOffset:range.startOffset,endContainer:range.endContainer,endOffset:range.endOffset,
  })]});
  const proceed=host.dispatchEvent(event);
  if(terminalBeforeMutation!==undefined)host.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:terminalBeforeMutation}));
  if(proceed&&change){
   const node=range.startContainer,from=range.startOffset,to=range.endOffset;
   if(node!==range.endContainer||node.nodeType!==3)throw Error('Replay requires one text node');
   node.replaceData(from,to-from,data);
   sel.collapse(node,from+data.length);
   host.dispatchEvent(new InputEvent('input',{bubbles:true,inputType,data,isComposing}));
  }
  return proceed;
 },{inputType,data,cancelable,change,target,isComposing,terminalBeforeMutation});
}

test('CDP IME updates native DOM, commits once, preserves runs and restores backward history',async({page},info)=>{
 const second=original.indexOf('Второй'),last=original.indexOf('Последний');
 const e=fixture({paragraphRuns:[{start:second,style:{listKind:'bullet'}},{start:last,style:{listKind:'ordered'}}]});
 await install(page,e);await at(page,end,start);
 const next=await expected(page,start,end,'ёж👩‍💻е\u0301');
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Input.imeSetComposition',{text:'ё',selectionStart:1,selectionEnd:1});
 expect(await wip(page)).toMatchObject({element:e,phase:'composing',history:{index:0}});
 expect((await wip(page)).dom).toContain('ё');
 const row=await page.locator('#editor').evaluateHandle(host=>host.firstElementChild);
 await cdp.send('Input.imeSetComposition',{text:'ёж',selectionStart:2,selectionEnd:2});
 expect(await wip(page)).toMatchObject({element:e,history:{index:0}});
 expect(await row.evaluate(node=>node.isConnected)).toBe(true);
 await cdp.send('Input.insertText',{text:'ёж👩‍💻е\u0301'});
 await waitClean(page);
 expect(await wip(page)).toMatchObject({element:next,history:{index:1},caret:{anchor:start+9,focus:start+9}});
 expect(next.textRuns.find(r=>r.start===start).style).toEqual({textColor:'#ff0000',underline:true});
 expect(next.paragraphRuns.map(r=>r.style)).toEqual(e.paragraphRuns.map(r=>r.style));
 await page.keyboard.press('Control+z');
 expect(await wip(page)).toMatchObject({element:e,history:{index:0},caret:{anchor:end,focus:start}});
 await page.keyboard.press('Control+y');
 expect(await wip(page)).toMatchObject({element:next,history:{index:1}});
 await evidence(info,'cdp-events',await page.evaluate(()=>m20.trace().map(({type,inputType,isComposing,cancelable,trusted,phase})=>({type,inputType,isComposing,cancelable,trusted,phase}))));
});

test('CDP cancellation discards tentative text and leaves no undo step',async({page})=>{
 const e=fixture();
 await install(page,e);await at(page,2);
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Input.imeSetComposition',{text:'врем',selectionStart:4,selectionEnd:4});
 expect((await wip(page)).dom).not.toBe(e.text);
 await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
 await waitClean(page);
 expect(await wip(page)).toMatchObject({element:e,dom:e.text,history:{index:0},caret:{anchor:2,focus:2}});
});

test('replays end before final input and input before end, with both composition intents',async({page})=>{
 await install(page);await at(page,2);
 const first=await expected(page,2,2,'ё');
 await composition(page,'start');await composition(page,'update','ё');
 await replay(page,{inputType:'insertCompositionText',data:'ё',isComposing:true,terminalBeforeMutation:'ё'});
 await waitClean(page);expect(await wip(page)).toMatchObject({element:first,history:{index:1}});
 const second=await expected(page,3,3,'е\u0301');
 await composition(page,'start');await composition(page,'update','е\u0301');
 await replay(page,{inputType:'insertCompositionText',data:'е\u0301',isComposing:true,cancelable:true});
 expect(await wip(page)).toMatchObject({element:first,history:{index:1}});
 await composition(page,'end','е\u0301');await waitClean(page);
 expect(await wip(page)).toMatchObject({element:second,history:{index:2},caret:{anchor:5,focus:5}});
});

test('explicit replacement and noncancelable insertText use a single verified source range',async({page})=>{
 await install(page);await at(page,3,1);
 let next=await expected(page,1,3,'Ж');
 expect(await replay(page,{inputType:'insertReplacementText',data:'Ж',target:true,cancelable:true})).toBe(false);
 expect(await wip(page)).toMatchObject({element:next,history:{index:1}});
 await at(page,2,1);next=await expected(page,1,2,'жё');
 await replay(page,{inputType:'insertReplacementText',data:'жё',target:true});
 await waitClean(page);expect(await wip(page)).toMatchObject({element:next,history:{index:2}});
 await at(page,3);next=await expected(page,3,3,'🙂');
 await replay(page,{inputType:'insertText',data:'🙂'});
 await waitClean(page);expect(await wip(page)).toMatchObject({element:next,history:{index:3},caret:{anchor:5,focus:5}});
});

test('a same-text replacement across runs preserves both formatting and history',async({page})=>{
 const e=fixture();
 await install(page,e);await at(page,start+2,start-2);
 const proceed=await replay(page,{inputType:'insertReplacementText',data:e.text.slice(start-2,start+2),target:true,cancelable:true});
 expect(proceed).toBe(false);
 expect(await wip(page)).toMatchObject({element:e,history:{index:0},caret:{anchor:start+2,focus:start+2}});
});

test('ambiguous replacement, foreign mutation, split grapheme and changed owner recover safely',async({page})=>{
 const e=fixture();
 await install(page,e);await at(page,2);
 await replay(page,{inputType:'insertReplacementText',data:'ч',cancelable:true});
 await waitRecovery(page);
 expect(await wip(page)).toMatchObject({element:e,history:{index:0}});
 await page.locator('#recover').tap();
 await at(page,2);await composition(page,'start');
 await replay(page,{inputType:'insertCompositionText',data:'э',isComposing:true});
 await page.locator('#editor').evaluate(host=>host.lastElementChild.append(document.createElement('b')));
 await composition(page,'end','э');await waitRecovery(page);
 expect(await wip(page)).toMatchObject({element:e,history:{index:0}});
 await page.locator('#recover').tap();
 const emoji=e.text.indexOf('👨');
 await at(page,emoji+2);await composition(page,'start');
 await composition(page,'end','Z');await waitRecovery(page);
 expect(await wip(page)).toMatchObject({element:e,history:{index:0}});
 await page.locator('#recover').tap();
 await at(page,2);await composition(page,'start');
 await replay(page,{inputType:'insertCompositionText',data:'э',isComposing:true});
 await page.locator('#numeric').tap();
 await composition(page,'end','э');await waitRecovery(page);
 expect(await wip(page)).toMatchObject({element:e,history:{index:0},focus:'numeric'});
});

test('delayed composition or unpaired input from the old host cannot publish',async({page})=>{
 const e=fixture();
 await install(page,e);await at(page,2);
 const image=()=>page.locator('#ink').evaluate(canvas=>canvas.toDataURL());
 const before=await image();
 await composition(page,'start');await replay(page,{inputType:'insertCompositionText',data:'э',isComposing:true});
 await page.locator('#finish').tap();await composition(page,'end','э');
 expect(await wip(page)).toMatchObject({element:e,history:{index:0}});
 expect(await image()).toBe(before);
 expect(await page.evaluate(async()=>indexedDB.databases())).toEqual([]);
 await page.evaluate(e=>m20.open(e),e);await at(page,2);
 await page.locator('#editor').evaluate(host=>{
  getSelection().focusNode.insertData(2,'ע');
  host.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:'ע'}));
 });
 await waitRecovery(page);
 expect(await wip(page)).toMatchObject({element:e,history:{index:0}});
});

test('controlled Cyrillic, ZWJ delete, line break and plaintext paste stay in shared history',async({page})=>{
 const e=fixture();
 await install(page,e);await at(page,3);
 const text='ыс👨‍👩‍👧‍👦';
 await page.keyboard.insertText('ы');await page.keyboard.insertText('с');await page.keyboard.insertText('👨‍👩‍👧‍👦');
 expect((await wip(page)).element.text).toBe(e.text.slice(0,3)+text+e.text.slice(3));
 await page.keyboard.press('Backspace');await page.keyboard.press('Enter');
 const i=await wip(page);expect(i.element.text).toBe(e.text.slice(0,3)+'ыс\n'+e.text.slice(3));
 const paste='е\u0301\n🪶';
 const next=await expected(page,6,6,paste);
 await page.context().grantPermissions(['clipboard-read','clipboard-write']);
 await page.evaluate(text=>navigator.clipboard.writeText(text),paste);
 await page.keyboard.press('Control+v');
 expect(await wip(page)).toMatchObject({element:next,history:{index:6}});
});

test('mobile bold adapter holds backward range across numeric focus and falls back explicitly',async({page},info)=>{
 await install(page);await at(page,end,start);
 await page.locator('#numeric').tap();await expect(page.locator('#numeric')).toBeFocused();
 await page.locator('#bold').tap();
 let s=await wip(page);
 expect(s.element.textRuns).toEqual(fixture().textRuns.map((r,i)=>i===0?{...r,style:{...r.style,fontWeight:'700'}}:r));
 expect(s.history).toMatchObject({index:1});
 expect(s.history.states[1].caret).toEqual({start,end,direction:'backward'});
 expect(s.clean).toBe(true);
 await page.locator('#editor').focus();
 expect((await wip(page)).caret).toEqual({anchor:end,focus:start});
 await page.keyboard.press('Control+z');expect((await wip(page)).element).toEqual(fixture());
 await page.keyboard.press('Control+y');expect((await wip(page)).element).toEqual(s.element);
 await info.attach('prototype',{body:await page.screenshot(),contentType:'image/png'});
 await page.locator('#report').tap();
 const trace=await page.locator('#trace').inputValue();
 expect(trace).toContain('numeric-focus');expect(trace).not.toContain(word);expect(trace).not.toContain('textRuns');
 await page.locator('#editor').focus();
 await replay(page,{inputType:'insertFromDrop',data:'X',cancelable:true,change:false});
 await expect(page.locator('#plain')).toBeFocused();
 expect(await page.locator('#plain').evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection])).toEqual([start,end,'backward']);
});

test('changed display projection rejects native IME but maps controlled edits to source',async({page})=>{
 const e=fixture({text:'aßc',textRuns:[],textCase:'upper'});
 await install(page,e);await at(page,2);
 expect((await wip(page)).dom).toBe('ASSC');
 await composition(page,'start');await composition(page,'end','ё');await waitRecovery(page);
 expect(await wip(page)).toMatchObject({element:e,history:{index:0}});
 await page.locator('#recover').tap();await at(page,2,1);await page.keyboard.insertText('я');
 expect(await wip(page)).toMatchObject({element:{text:'aяc'},dom:'AЯC',caret:{anchor:2,focus:2}});
});

for(const viewport of [{width:360,height:640},{width:390,height:844}])test.describe('M2.0.1 '+viewport.width,()=>{
 test.use({viewport});
 test('CDP reproduces horizontal scrolling during IME at a soft-wrap boundary (frozen control)',async({page},info)=>{
 test.setTimeout(90_000);
 const e=fixture();
 await install(page,e);
 const points=await page.evaluate(()=>m20.geometry().points);
 const point=points.find(p=>p.kind==='soft-end'&&p.x>220);
 expect(point).toBeDefined();
 await page.touchscreen.tap(point.x,point.y);
 const {caret,row}=await wip(page);
 expect(caret).toEqual({anchor:point.offset,focus:point.offset});
 expect(row).toBe(point.row);
 const geometry=()=>page.locator('#editor').evaluate(host=>{
  const c=getSelection().getRangeAt(0).getBoundingClientRect(),r=host.getBoundingClientRect();
  const first=host.querySelector('[data-wysiwyg-fragment]').getBoundingClientRect();
  return {caretX:c.x-r.x,caretY:c.y-r.y,hostWidth:r.width,scrollLeft:host.scrollLeft,
   firstFragmentX:first.x-r.x,clipped:c.x>r.right};
 });
 const before=await geometry();
 const cdp=await page.context().newCDPSession(page), text='композиция';
 await cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
 const composing=await geometry();
 await info.attach('active-ime',{body:await page.screenshot(),contentType:'image/png'});
 const next=await expected(page,point.offset,point.offset,text);
 expect(await wip(page)).toMatchObject({element:e,history:{index:0},phase:'composing'});
 await cdp.send('Input.insertText',{text});await waitClean(page);
 expect(await wip(page)).toMatchObject({element:next,history:{index:1}});
 const afterCommit=await geometry();
 await evidence(info,'soft-wrap-ime-caret',{before,composing,afterCommit});
 expect(before.scrollLeft).toBe(0);
 expect(composing.scrollLeft).toBeGreaterThan(2);
 expect(composing.firstFragmentX).toBeLessThan(-2);
 expect(afterCommit.scrollLeft).toBe(0);
 });

 for(const mode of ['positioned','flow'])for(const textAlign of ['left','justify']){
  test('CDP active draft '+mode+' '+textAlign,async({page},info)=>{
   test.setTimeout(90_000);
   const e=fixture({textAlign}), options={compositionLayout:mode}, reports=[];
   const cdp=await page.context().newCDPSession(page);
   await install(page,e,options);
   const setComposition=text=>cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
   const current=()=>page.evaluate(()=>m20.compositionGeometry());
   const counts=()=>page.evaluate(()=>m20.compositionCounts());
   async function settled(label,zoom=1){
    const data=await page.locator('#editor').evaluate(host=>{
     const r=host.getBoundingClientRect(), selection=getSelection(),range=document.createRange();
     range.setStart(selection.focusNode,selection.focusOffset);range.collapse(true);
     const c=range.getBoundingClientRect(), p=host.querySelector('[data-wysiwyg-fragment]').getBoundingClientRect();
     return {scroll:[host.scrollLeft,host.scrollTop],caret:{x:c.x-r.x,y:c.y-r.y},
      firstFragmentX:p.x-r.x,scale:r.width/parseFloat(host.style.width)};
    });
    reports.push({label,...data});
    if(mode==='flow'&&label.endsWith('/after'))expect(data.scroll).toEqual([0,0]);
    expect(data.scale).toBeCloseTo(zoom,3);
   }
   const sample=async(label,range,input)=>{
    const data=await current();
    expect(await wip(page)).toMatchObject({element:e,history:{index:0,states:[{element:e}]},phase:'composing',
     dom:e.text.slice(0,range.start)+input+e.text.slice(range.end)});
    expect(data).toMatchObject({utf16:input.length,startCount:1,endCount:0,phase:'composing'});
    expect(data.caret.offset).toBe(range.start+input.length);
    reports.push({label,...data});
    return data;
   };
   const trace=[];
   async function captureTrace(label){
    trace.push({label,events:await page.evaluate(()=>m20.trace())});
   }
   async function finish(label,range,input,commit){
    if(commit){
     const next=await expected(page,range.start,range.end,input);
     await cdp.send('Input.insertText',{text:input});await waitClean(page);
     expect(await wip(page)).toMatchObject({element:next,history:{index:1,states:[{element:e},{element:next}]}});
     await settled(label+'/after');
     await page.keyboard.insertText('я');
     expect((await wip(page)).history.index).toBe(2);
     await page.keyboard.press('Control+z');
     expect((await wip(page)).element).toEqual(next);
     await page.keyboard.press('Control+z');
     expect(await wip(page)).toMatchObject({element:e,history:{index:0}});
     await page.keyboard.press('Control+y');
     expect((await wip(page)).element).toEqual(next);
    }else{
     await setComposition('');await waitClean(page);
     expect(await wip(page)).toMatchObject({element:e,history:{index:0,states:[{element:e}]}});
     await settled(label+'/after',.8);
    }
    expect(await counts()).toEqual({startCount:1,endCount:1});
   }

   await at(page,16);await settled('middle/before');
   const middle={start:16,end:16};
   await setComposition('ё');await sample('middle/start',middle,'ё');
   const long='композиция с длинной строкой и emoji 👩‍💻 '.repeat(3)+'е\u0301';
   await setComposition(long);
   const expanded=await sample('middle/grow',middle,long);
   expect(expanded.composing.expectedRows).toBeGreaterThanOrEqual(3);
   expect(expanded.composing.nativeBaselines).not.toBe(expanded.composing.expectedRows);
   expect(expanded.caret.error[1]).toBeGreaterThan(2);
   const short='ёс👩‍💻е\u0301';
   await setComposition(short);await sample('middle/shrink',middle,short);
   await finish('middle',middle,short,true);await captureTrace('middle');

   await page.reload();
   await page.evaluate(([value,settings])=>m20.open(value,settings),[e,options]);
   const edge=await page.evaluate(()=>{
    const points=m20.geometry().points;
    return points.find(p=>p.kind==='soft-end'&&p.x>220)||
     points.filter(p=>p.kind==='inside'&&p.softWrap&&p.row===0).sort((a,b)=>b.x-a.x)[0];
   });
   expect(edge).toBeDefined();
   await page.touchscreen.tap(edge.x,edge.y);
   expect((await wip(page)).caret).toEqual({anchor:edge.offset,focus:edge.offset});
   await settled('edge/before');
   const range={start:edge.offset,end:edge.offset};
   const nearEdge='композиция';
   await setComposition(nearEdge);await sample('edge/start',range,nearEdge);
   await page.setViewportSize({...viewport,height:viewport.height-140});
   await page.evaluate(()=>m20.resize(.8));
   await sample('edge/resize',range,nearEdge);
   await setComposition(nearEdge+' и ё');await sample('edge/update',range,nearEdge+' и ё');
   await finish('edge',range,nearEdge+' и ё',false);await captureTrace('edge');

   await page.setViewportSize(viewport);
   await page.reload();
   await page.evaluate(([value,settings])=>m20.open(value,settings),[e,options]);
   const selection={start:start+1,end:end-1};
   await at(page,selection.end,selection.start);await settled('selected/before');
   await setComposition('ёж');await sample('selected/start',selection,'ёж');
   await setComposition(short);await sample('selected/update',selection,short);
   await finish('selected',selection,short,true);await captureTrace('selected');
   await info.attach('active-draft-'+mode+'-'+textAlign,{body:JSON.stringify({reports,trace},null,2),contentType:'application/json'});
   const grow=reports.find(r=>r.label==='middle/grow');
   console.log('active-draft',JSON.stringify({mode,textAlign,width:viewport.width,grow:{
    scroll:grow.scroll,rows:[grow.composing.expectedRows,grow.composing.nativeBaselines],
    visible:[grow.composing.shown,grow.composing.points],caretError:grow.caret.error,
   }}));
  });
 }

 test('CDP detects stale native composition after moving an isolated span to a draft row',async({page},info)=>{
  test.setTimeout(90_000);
  const prefix='Ш'.repeat(15)+' ', text=prefix+'ёж\nСледом неизменный абзац.';
  const e=fixture({text,textRuns:[{start:prefix.length,end:prefix.length+2,style:{textColor:'#ff0000'}}]});
  await install(page,e,{compositionLayout:'positioned'});
  const start=prefix.length;
  await at(page,start+2,start);
  const next=await expected(page,start,start+2,'композиция');
  const cdp=await page.context().newCDPSession(page);
  const reports=[];
  for(const text of ['ёж','композиция','композиция']){
   await cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
   reports.push(await page.evaluate(()=>m20.compositionGeometry()));
   expect(await wip(page)).toMatchObject({element:e,history:{index:0},phase:'composing'});
  }
  await cdp.send('Input.insertText',{text:'композиция'});await waitRecovery(page);
  const rejected=await wip(page);
  expect(rejected).toMatchObject({element:e,history:{index:0,states:[{element:e}]},phase:'recovery-required'});
  const terminal={actualLength:rejected.dom.length,expectedLength:next.text.length,phase:rejected.phase};
  await info.attach('isolated-move-'+viewport.width,{body:JSON.stringify({reports,terminal,events:await page.evaluate(()=>m20.trace())},null,2),contentType:'application/json'});
  console.log('isolated-move',JSON.stringify({width:viewport.width,reports,terminal}));
  expect(reports[1]).toMatchObject({moves:1,nodeConnected:true,sameRow:false,sameRange:false,endCount:0,caret:{visible:false}});
  expect(rejected.dom).not.toBe(next.text);
  await page.locator('#recover').tap();await waitClean(page);
  expect(await wip(page)).toMatchObject({element:e,dom:e.text,history:{index:0}});
 });
});

test('closing active draft leaves the confirmed raster and history intact',async({page})=>{
 const e=fixture();
 await install(page,e,{compositionLayout:'flow'});
 await at(page,16);
 const raster=()=>page.locator('#ink').evaluate(canvas=>canvas.toDataURL());
 const originalRaster=await raster();
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Input.imeSetComposition',{text:'врем',selectionStart:4,selectionEnd:4});
 expect(await wip(page)).toMatchObject({element:e,history:{index:0},phase:'composing'});
 expect((await wip(page)).dom).not.toBe(e.text);
 await page.evaluate(()=>document.querySelector('#finish').click());
 await cdp.send('Input.insertText',{text:'врем'});
 expect(await wip(page)).toMatchObject({element:e,history:{index:0,states:[{element:e}]}});
 expect(await raster()).toBe(originalRaster);
 expect(await page.evaluate(async()=>indexedDB.databases())).toEqual([]);
 await page.evaluate(value=>m20.open(value,{compositionLayout:'flow'}),e);await at(page,16);
 await page.keyboard.insertText('я');
 expect(await wip(page)).toMatchObject({element:{text:e.text.slice(0,16)+'я'+e.text.slice(16)},history:{index:1}});
});

for(const viewport of [{width:360,height:640},{width:390,height:844}]){
 test.describe(String(viewport.width),()=>{
  test.use({viewport});
  for(const [name,zoom,extra] of [
   ['left',1,{}],['justify',1,{textAlign:'justify'}],['case-zoom',.8,{textCase:'upper'}],
  ])test('native hit geometry '+name,async({page},info)=>{
   await install(page,fixture(extra),{zoom});
   const data=await page.evaluate(()=>m20.geometry()), hits=[];
   for(const kind of ['inside','row-start','soft-start','soft-end','before-lf','empty','space-left','space-right']){
    const group=data.points.filter(p=>p.kind===kind);
    const count=Math.min(kind==='inside'?10:5,group.length);
    for(let i=0;i<count;i++){
     const hit=group[Math.floor(i*group.length/count)];
     await page.touchscreen.tap(hit.x,hit.y);
     const s=await wip(page);
     hits.push({kind,row:hit.row,expected:hit.offset,actual:s.caret?.focus,actualRow:s.row,
      collapsed:s.caret?.anchor===s.caret?.focus});
     await page.waitForTimeout(520);
    }
   }
   const max=values=>Math.round(Math.max(...values)*1000)/1000;
   const errors=data.rows.flatMap(r=>r.errors);
   const report={width:viewport.width,zoom,rows:data.rows.length,positions:errors.length,
    startX:max(errors.filter(p=>p.start).map(p=>p.x)),allX:max(errors.map(p=>p.x)),baselineProxyY:max(errors.map(p=>p.baseline)),
    rowY:max(data.rows.map(p=>p.boxY)),rowHeight:max(data.rows.map(p=>p.boxHeight)),
    hitCount:hits.length,wrongOffset:hits.filter(p=>p.expected!==p.actual).length,
    wrongRow:hits.filter(p=>p.actualRow!==p.row).length,notCollapsed:hits.filter(p=>!p.collapsed).length,
    failed:hits.filter(p=>p.expected!==p.actual||p.row!==p.actualRow||!p.collapsed)};
   expect(errors.length).toBeGreaterThan(200);
   expect(hits.length).toBeGreaterThan(15);
   expect((await wip(page)).element.text).toBe(original);
   await evidence(info,'geometry-'+viewport.width+'-'+name,report);
   expect({offset:report.wrongOffset,row:report.wrongRow,range:report.notCollapsed}).toEqual({offset:0,row:0,range:0});
  });
 });
}

test('DOM and shared painter snapshot, then short and long input timings',async({page},info)=>{
 await install(page);const stage=page.locator('#stage');
 const live=PNG.sync.read(await stage.screenshot());
 await page.locator('#finish').tap();const painted=PNG.sync.read(await stage.screenshot());
 function bounds(png,color){
  let x=png.width,y=png.height,right=-1,bottom=-1;
  for(let i=0;i<png.width*png.height;i++){
   const [r,g,b]=png.data.subarray(i*4,i*4+3);
   if(color?(r<240||g>100||b>100):(r>100||g>100||b>100))continue;
   const a=i%png.width,c=Math.floor(i/png.width);x=Math.min(x,a);y=Math.min(y,c);right=Math.max(right,a);bottom=Math.max(bottom,c);
  }
  return {x,y,right,bottom};
 }
 await evidence(info,'raster',{dpr:1,liveDark:bounds(live,false),canvasDark:bounds(painted,false),
  liveRed:bounds(live,true),canvasRed:bounds(painted,true)});
 for(const [name,e] of [['short',fixture()],['long',fixture({text:(original+'\n').repeat(20),textRuns:[],h:10000})]]){
  await page.evaluate(e=>m20.open(e),e);await at(page,4);
  const samples=12;
  for(let i=0;i<samples;i++){
   await page.keyboard.insertText('а');
   await expect.poll(()=>page.evaluate(()=>m20.metrics().frames.length)).toBe(i+1);
  }
  const metrics=await page.evaluate(()=>m20.metrics());
  const sorted=[...metrics.frames].sort((a,b)=>a-b);
  const p50=(sorted[5]+sorted[6])/2,p95=sorted[Math.ceil(samples*.95)-1];
  await evidence(info,name+'-performance',{length:e.text.length,...metrics,p50,p95});
 }
});
