import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { normalizeRuns, validateRuns, applyLayerUnderlineStyle, applyBaselineShift, applyTextCase, effectiveTextCase, applyTextStyle, removeTextStyle, replaceText, updateText, clearTextFormatting, effectiveTextStyles, effectiveTextStyleAt, splitTextRuns, transformText, createTextEditHistory, editTextWithHistory } from '../src/model/rich-text.mjs';
import { remapCanvasGraph, remapDocumentGraph, selectCanvasGraph } from '../src/model/canvas-graph.mjs';
import { openDatabase, runStoreRequest } from '../src/storage/indexeddb.mjs';
import { createBackup, readBackup } from '../src/backup/archive.mjs';
import { projectTextCase, textCaseValues } from '../src/model/text-case.mjs';
import { richTextSpans, supportsHorizontalTextLayout } from '../src/render/rich-text-layout.mjs';
import { applyMobileRichFormatting } from '../src/editor/mobile-rich-text/formatting.mjs';
const run = (start,end,style) => ({start,end,style});
const plain = () => ({id:'text',type:'text',text:'Привет 😀\nмир',fontFamily:'Arial',fontSize:24,textColor:'#000'});
const rich = () => applyTextStyle(plain(),0,6,{fontWeight:'700'});
const canonical = e => assert.equal(validateRuns(e.text,e.textRuns,e),true);

test('plain text stays sparse and unchanged; pure operations do not mutate inputs',()=>{
  const e=plain(),before=structuredClone(e);
  assert.deepEqual(normalizeRuns(e.text),[]);assert.equal(validateRuns(e.text),true);
  assert.equal(updateText(e,e.text),e);assert.equal(updateText(e,'Новый').textRuns,undefined);
  assert.deepEqual(clearTextFormatting(e),e);assert.equal(applyTextStyle(e,1,1,{bold:true}).textRuns,undefined);
  assert.deepEqual(e,before);
});
test('overrides use layer defaults; mixed selections include gaps',()=>{
  let e=rich();e=applyTextStyle(e,9,12,{fontFamily:'Serif',fontSize:40,textColor:'#f00',fontStyle:'italic'});
  assert.equal(e.text,plain().text);assert.equal(e.textRuns.length,2);
  assert.equal(effectiveTextStyleAt(e,0).fontWeight,'700');assert.equal(effectiveTextStyleAt(e,7).fontSize,24);
  assert.equal(effectiveTextStyleAt(e,10).fontSize,40);assert.equal(effectiveTextStyles(e).length,4);canonical(e);
});
test('partial overlap splits, repeated patches are idempotent, null removes a key',()=>{
  let e=applyTextStyle({text:'abcdef'},0,4,{bold:true,textColor:'red'});
  e=applyTextStyle(e,2,6,{italic:true,textColor:'blue'});
  assert.deepEqual(e.textRuns,[run(0,2,{bold:true,textColor:'red'}),run(2,4,{bold:true,italic:true,textColor:'blue'}),run(4,6,{italic:true,textColor:'blue'})]);
  assert.deepEqual(applyTextStyle(e,2,6,{italic:true,textColor:'blue'}),e);
  e=removeTextStyle(e,1,5,['textColor']);assert.equal(e.textRuns[1].style.textColor,undefined);canonical(e);
});
test('identical neighbors merge; base-equal formatting disappears; split is safe',()=>{
  const e=applyTextStyle(applyTextStyle({text:'abcd',fontSize:20},0,2,{bold:true}),2,4,{bold:true});
  assert.deepEqual(e.textRuns,[run(0,4,{bold:true})]);
  assert.deepEqual(splitTextRuns(e,2),{left:[run(0,2,{bold:true})],right:[run(2,4,{bold:true})]});
  assert.equal(applyTextStyle({text:'abc',fontSize:20},0,3,{fontSize:20}).textRuns,undefined);
  assert.equal(clearTextFormatting(e).textRuns,undefined);
});
test('insertions inherit left, or right at start; gaps and range boundaries are deterministic',()=>{
  const e={text:'abcdef',textRuns:[run(1,3,{bold:true}),run(4,6,{italic:true})]};
  assert.deepEqual(replaceText(e,2,2,'XY').textRuns,[run(1,5,{bold:true}),run(6,8,{italic:true})]);
  assert.deepEqual(replaceText(e,3,3,'!').textRuns,[run(1,4,{bold:true}),run(5,7,{italic:true})]);
  assert.deepEqual(replaceText(e,4,4,'!').textRuns,[run(1,3,{bold:true}),run(5,7,{italic:true})]);
  assert.deepEqual(replaceText({text:'ab',textRuns:[run(0,2,{bold:true})]},0,0,'!').textRuns,[run(0,3,{bold:true})]);
});
test('deletions/replacements preserve survivors, shift runs, and merge across removed gaps',()=>{
  const e={text:'aa--bb',textRuns:[run(0,2,{bold:true}),run(4,6,{bold:true})]};
  assert.deepEqual(replaceText(e,2,4).textRuns,[run(0,4,{bold:true})]);
  assert.deepEqual(replaceText(e,1,5,'X').textRuns,[run(0,3,{bold:true})]);
  assert.deepEqual(replaceText(e,0,6),{text:''});
});
test('UTF-16: surrogate boundaries expand selections, snap insertions, preserve Cyrillic/newlines/combining and ZWJ text',()=>{
  const text='Я😀е\u0301\n👩‍💻';
  let e=applyTextStyle({text},2,3,{bold:true});assert.deepEqual(e.textRuns,[run(1,3,{bold:true})]);
  assert.equal(replaceText(e,2,3).text,'Яе\u0301\n👩‍💻');
  assert.equal(replaceText(e,2,2,'!').text,'Я!😀е\u0301\n👩‍💻');
  e=updateText(e,'Я😁е\u0301\n👩‍💻');assert.equal(e.text,'Я😁е\u0301\n👩‍💻');canonical(e);
  assert.equal(updateText(e,text).text,text);assert.equal(effectiveTextStyleAt(e,2).bold,true);
});
test('invalid saved data repairs predictably, last overlapping key wins; no mutation',()=>{
  const runs=[null,{},run(-3,2,{bold:true}),run(1,99,{italic:true}),run(3,2,{bold:true}),run(.5,2,{bold:true}),run(0,NaN,{bold:true}),run(0,1,{lineHeight:2,fontSize:-1,bold:'yes'}),run(1,3,{bold:false})];
  const before=structuredClone(runs), fixed=normalizeRuns('abc',runs);
  assert.deepEqual(fixed,[run(0,1,{bold:true,lineHeight:2}),run(1,3,{bold:false,italic:true})]);
  assert.equal(validateRuns('abc',runs),false);assert.equal(validateRuns('abc',fixed),true);assert.deepEqual(runs,before);
  assert.deepEqual(normalizeRuns('abc','broken'),[]);assert.deepEqual(normalizeRuns('',runs),[]);
});
test('extensions survive and merge structurally, paragraph properties cannot become character overrides',()=>{
  const style={underline:true,underlineDetails:{color:'#ff0000',thickness:2,future:{yes:true}},baselineShift:'super',fontFeatures:{liga:false},future:[1,'a']};
  const e=applyTextStyle({text:'ab'},0,2,style);assert.deepEqual(e.textRuns[0].style,style);
  assert.deepEqual(normalizeRuns('ab',[run(0,1,{fontFeatures:{a:1,b:2}}),run(1,2,{fontFeatures:{b:2,a:1}})]),[run(0,2,{fontFeatures:{a:1,b:2}})]);
  const bad=JSON.parse('{"__proto__":{"polluted":true},"constructor":1,"textAlign":"center"}');
  assert.equal(applyTextStyle({text:'ab'},0,2,bad).textRuns,undefined);assert.equal({}.polluted,undefined);
  // Decoration detail uses an extension object; built-in underline is boolean.
  assert.equal(e.textRuns[0].style.baselineShift,'super');
});
test('textarea reconciliation uses selection for repeated characters and supports IME replacement',()=>{
  const e={text:'aaaa',textRuns:[run(1,3,{bold:true})]};
  assert.deepEqual(updateText(e,'aaaaa',{start:1,end:1}).textRuns,[run(2,4,{bold:true})]);
  assert.deepEqual(updateText(e,'aaaaa').textRuns,[run(1,3,{bold:true})]);
  assert.equal(updateText(rich(),'Привет мир',{start:7,end:9}).text,'Привет мир');
  for(const text of ['Привет 👍\nмир','漢字','', '😀😀', 'Привет 😀\nмир!'])canonical(updateText(rich(),text));
});
test('length-changing Unicode transforms retain each original character style',()=>{
  const e={text:'aßя',textRuns:[run(1,2,{bold:true})]};
  const next=transformText(e,c=>c.toUpperCase());assert.equal(next.text,'ASSЯ');assert.deepEqual(next.textRuns,[run(1,3,{bold:true})]);assert.equal(e.text,'aßя');
});
test('JSON, ZIP backup, IndexedDB and document/selection clones preserve sparse fields independently',async()=>{
  const element=applyTextCase(applyBaselineShift({...rich(),baselineShift:'super',textCase:'upper'},'normal',{start:0,end:3}),'original',{start:1,end:3}),doc={id:'d',projectId:'p',width:320,height:240,elements:[element]},data={projects:[{id:'p',name:'Rich'}],docs:[doc],fonts:[],settings:[]};
  const json=JSON.parse(JSON.stringify(doc));assert.deepEqual(json,doc);
  const restored=(await readBackup((await createBackup(data)).bytes)).data.docs[0];assert.deepEqual(restored,doc);
  const db=await openDatabase({indexedDB:new IDBFactory()});await runStoreRequest(db,'docs','readwrite',s=>s.put(doc));assert.deepEqual(await runStoreRequest(db,'docs','readonly',s=>s.get('d')),doc);db.close();
  let n=0;const gen=()=>`copy-${++n}`;
  for(const copy of [remapDocumentGraph(doc,gen),remapCanvasGraph(selectCanvasGraph(doc,['text']),gen,{selection:true})]){
    assert.deepEqual(copy.elements[0].textRuns,element.textRuns);copy.elements[0].textRuns[0].style.fontWeight='100';assert.equal(element.textRuns[0].style.fontWeight,'700');
  }
});
test('deterministic edit sequence always stays bounded, normalized and serializable',()=>{
  let e=rich();let seed=7;const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed};
  for(let i=0;i<150;i++){
    const a=random()%(e.text.length+1),b=random()%(e.text.length+1),start=Math.min(a,b),end=Math.max(a,b);
    e=i%2?replaceText(e,start,end,['Я','😀','\n',''][random()%4]):applyTextStyle(e,start,end,{bold:!!(random()%2)});
    canonical(e);assert.deepEqual(JSON.parse(JSON.stringify(e)),e);
    for(const r of e.textRuns||[]){assert.ok(r.start>=0&&r.end<=e.text.length&&r.start<r.end);}
  }
});

test('actual mobile case uses the saved canonical text and the five nondestructive states',async()=>{
  const e={type:'text',text:'aß я\nhello. мир ΣΟΣ',mobileCase:1,mobileRawText:'stale',
    mobileRawTextRuns:[run(0,3,{underline:true})],textRuns:[run(1,2,{bold:true}),run(5,10,{italic:true})]};
  const {format,notices}=await mobileFormatCommand(e);
  const raw=e.text,runs=structuredClone(e.textRuns);
  const expected=[raw,'ASS Я\nHELLO. МИР ΣΟΣ','aß я\nhello. мир σος','Aß Я\nHello. Мир Σος','Aß я\nHello. Мир σος'];
  for(const [i,value] of expected.entries()){
    format('textCase',textCaseValues[i]);assert.equal(e.text,raw);assert.deepEqual(e.textRuns,runs);
    assert.equal(effectiveTextCase(e),textCaseValues[i]);assert.equal(projectTextCase(e.text,richTextSpans(e)).text,value);
    assert.equal(e.mobileRawText,'stale');canonical(e);
  }
  format('textCase','upper');
  Object.assign(e,replaceText(e,e.text.length,e.text.length,' Hello'));
  format('textCase','original');
  assert.equal(e.text,raw+' Hello');assert.equal(e.textCase,undefined);assert.equal(notices.length,0);
});
async function mobileFormatCommand(e){
  const {readFile}=await import('node:fs/promises'),vm=await import('node:vm');
  const source=await readFile(new URL('../src/editor.js',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('function mobileV36ApplyTypography('),source.indexOf('function mobileV36CasePanel()'));
  const notices=[];
  const restoreTextRuns=(layer,runs)=>{if(runs===undefined)delete layer.textRuns;else layer.textRuns=structuredClone(runs)};
  const context={app:{},mobileRichFormatting:null,active:()=>e,mobileV36Small:()=>true,mobileTextPanelOwner:{},
    mobileV36State:{tool:'format'},mobileTextTarget:()=>({kind:'layer'}),
    applyTextCase,toast:value=>notices.push(value),pauseInlineTextInput(){},
    restoreInlineElement(layer,value){Object.assign(layer,value);restoreTextRuns(layer,value.textRuns);if(!value.textCase)delete layer.textCase},
    rememberLayerSelection(){},commit(){},restoreSelectionWithoutFocus(){},mobileV36SyncTextStyle(){}};
  vm.createContext(context);vm.runInContext(body,context);
  return {format:context.mobileV36ApplyTypography,notices};
}
test('case changes only effective case overrides, preserving gaps, overlap and unrelated fields',()=>{
  const text='aß👩‍💻İz',base={text,textCase:'upper',fontSize:32,metadata:{keep:true},textRuns:[
    run(0,2,{textCase:'title',fontSize:20,underlineDetails:{style:'wavy'},extension:{id:8}}),
    run(1,2,{textCase:'INVALID',baselineShift:'super'}),run(2,7,{textCase:'lower'}),run(7,8,{textCase:'lower'}),
  ]};
  assert.equal(effectiveTextCase(base),'mixed');
  assert.equal(effectiveTextCase(base,{start:0,end:2}),'title');
  assert.equal(effectiveTextCase(base,{start:2,end:8}),'lower');
  assert.equal(effectiveTextCase(base,{start:8,end:9}),'upper');
  assert.equal(applyTextCase(base,'invalid'),base);
  assert.equal(applyTextCase(base,'title',{start:0,end:2}),base);
  assert.equal(applyTextCase(base,'original',{start:3,end:7}),base);
  const range=applyTextCase(base,'original',{start:1,end:2});
  assert.deepEqual(range.textRuns[1].style,{textCase:'original',fontSize:20,underlineDetails:{style:'wavy'},extension:{id:8},baselineShift:'super'});
  const edited=replaceText(range,2,2,'κ');
  assert.equal(effectiveTextCase(edited,{start:1,end:3}),'original');
  const next=applyTextCase(range,'sentence');
  assert.deepEqual(next.textRuns,range.textRuns.slice(0,2).map(({style,...r})=>{const {textCase,...rest}=style;return {...r,style:rest}}));
  assert.equal(next.text,text);assert.equal(next.fontSize,base.fontSize);assert.deepEqual(next.metadata,base.metadata);
  assert.equal(applyTextCase(next,'sentence'),next);
  assert.equal(clearTextFormatting(next).textCase,undefined);assert.equal(clearTextFormatting(next).text,text);
});

test('native textarea undo/redo restores deleted formatting, grouped edits and branching',()=>{
  const initial=rich();let element=initial,history=createTextEditHistory(element);
  const edit=(text,inputType)=>{const next=editTextWithHistory(element,history,text,{inputType});element=next.element;history=next.history;canonical(element)};
  edit('');assert.equal(element.textRuns,undefined);
  edit(initial.text,'historyUndo');assert.deepEqual(element,initial);
  edit('','historyRedo');assert.equal(element.textRuns,undefined);
  edit(initial.text,'historyUndo');
  edit(initial.text+'a');edit(initial.text+'ab');
  edit(initial.text,'historyUndo');assert.deepEqual(element,initial);
  edit(initial.text+'ab','historyRedo');assert.equal(element.text,initial.text+'ab');
  edit(initial.text,'historyUndo');edit('Новое');assert.equal(history.states.at(-1).text,'Новое');assert.equal(history.states.some(s=>s.text===initial.text+'ab'),false);
  assert.deepEqual(initial,rich());
});

test('resizing the base to a stored run size must not discard that run during text edits',()=>{
  const e={text:'aB',fontSize:40,textRunsBaseFontSize:20,textRuns:[run(1,2,{fontSize:40})]},before=structuredClone(e);
  assert.deepEqual(normalizeRuns(e.text,e.textRuns,e),e.textRuns);
  assert.deepEqual(updateText(e,'aB!').textRuns,[run(1,3,{fontSize:40})]);
  assert.deepEqual(applyTextStyle(e,0,1,{textColor:'red'}).textRuns,[run(0,1,{textColor:'red'}),run(1,2,{fontSize:40})]);
  assert.deepEqual(e,before);
  const cleared=clearTextFormatting({...e,textLayoutMode:'legacy-top'});assert.equal(cleared.textLayoutMode,undefined);assert.equal(cleared.textRunsBaseFontSize,undefined);assert.equal(cleared.fontSize,40);
  assert.deepEqual(applyTextStyle(cleared,0,1,{fontSize:20}).textRuns,[run(0,1,{fontSize:20})]);
});

test('base-equal explicit styles and aliases keep their render priority through normalization and edits',()=>{
  const e={text:'AB',fontWeight:'400',fontStyle:'normal',textRuns:[run(0,2,{fontWeight:'400',bold:true,fontStyle:'normal',italic:true})]};
  assert.deepEqual(normalizeRuns(e.text,e.textRuns,e),e.textRuns);
  assert.deepEqual(updateText(e,'AB!').textRuns,[run(0,3,e.textRuns[0].style)]);
  const aliases={text:'AB',fontWeight:'400',bold:true,fontStyle:'normal',italic:true,textRuns:[run(0,2,{bold:true,italic:true})]};
  assert.deepEqual(normalizeRuns(aliases.text,aliases.textRuns,aliases),aliases.textRuns);
  assert.deepEqual(updateText(aliases,'AB!').textRuns,[run(0,3,{bold:true,italic:true})]);
});

test('lineHeight is a sparse positive numeric multiplier, independent of fitted size units and other keys',()=>{
 const base={text:'Привет мир',fontSize:10,textRunsBaseFontSize:20,lineHeight:1.2};
 let e=applyTextStyle(base,1,5,{lineHeight:2,fontSize:40,underline:true,letterSpacing:1.5,fontFeatures:{liga:0}});
 assert.equal(effectiveTextStyleAt(e,0).lineHeight,1.2);assert.equal(effectiveTextStyleAt(e,2).lineHeight,2);
 e=applyTextStyle(e,2,4,{lineHeight:3});assert.equal(effectiveTextStyleAt(e,2).fontSize,40);assert.equal(effectiveTextStyleAt(e,2).underline,true);
 e=applyTextStyle(e,2,4,{lineHeight:1.2});assert.equal(e.textRuns.find(r=>r.start===2).style.lineHeight,undefined);
 assert.equal(effectiveTextStyleAt(replaceText(e,1,1,'!'),1).lineHeight,1.2);
 for(const lineHeight of [0,-1,NaN,Infinity,'2',null,{},[]])assert.deepEqual(normalizeRuns(base.text,[run(0,2,{lineHeight,underline:true})],base),[run(0,2,{underline:true})]);
 canonical(e);assert.equal(base.textRuns,undefined);
});

test('actual mobile target adapter refuses sessionless, stale, locked and unsupported range routes before mutation',async()=>{
 const {readFile}=await import('node:fs/promises'),vm=await import('node:vm');
 const source=await readFile(new URL('../src/editor.js',import.meta.url),'utf8');
 const adapter=source.slice(source.indexOf('let mobileTextSession=null'),source.indexOf('function inlineStyleRange()'));
 const e={id:'one',text:'Привет 👨‍👩‍👧‍👦',type:'text',textAlign:'left',fontWeight:'400'};
 const editor={value:e.text},doc={id:'doc',elements:[e]},app={doc,editingId:e.id,inlineSession:{},selectedIds:[e.id]};
 let selected=e,notices=[];
 const horizontal=e=>!e.textMode||e.textMode==='horizontal';
 const context={app,document:{activeElement:null},active:()=>selected,$:()=>editor,mobileV36Small:()=>true,isLayerLocked:e=>e.locked,
  supportsHorizontalTextLayout:horizontal,supportsParagraphLists:horizontal,Intl,toast:message=>notices.push(message)};
 vm.createContext(context);vm.runInContext(adapter,context);
 const reset=()=>vm.runInContext(`mobileTextSession={doc:app.doc,element:active(),text:active().text,revision:1,caret:{start:0,end:6,direction:'backward'}};mobileTextPanelOwner={doc:app.doc,element:active(),session:mobileTextSession,revision:1}`,context);
 const target=key=>JSON.parse(JSON.stringify(context.mobileTextTarget(key)));
 reset();assert.deepEqual(target('bold'),{kind:'range',elementId:'one',revision:1,start:0,end:6,direction:'backward'});
 for(const key of ['textCase','baselineShift'])assert.deepEqual(target(key),target('bold'));
 assert.equal(target('typography').kind,'layer');
 for(const key of ['textCase','baselineShift','typography']){
  for(const unsupported of [{rotation:10},{textPathId:'path'},{mobileArcRadius:10}]){
   Object.assign(e,unsupported);assert.equal(target(key).kind,'unsupported');delete e[Object.keys(unsupported)[0]];
  }
  app.selectedIds=[e.id,'two'];assert.equal(target(key).kind,'unsupported');app.selectedIds=[e.id];
  vm.runInContext('mobileTextSession.caret={start:4,end:4,direction:"none"}',context);
  assert.equal(target(key).kind,'layer');
  vm.runInContext('mobileTextSession.caret=null',context);assert.equal(target(key).kind,'unsupported');reset();
 }
 assert.equal(target('textAlign').kind,'layer');assert.equal(target('opacity').kind,'layer');
 e.textAlign='justify';assert.equal(target('bold').kind,'range');e.textAlign='left';
 Object.assign(editor,{selectionStart:0,selectionEnd:0,selectionDirection:'none'});context.document.activeElement=editor;
 vm.runInContext('mobileTextSession.formatting=true;app.inlineCaret={start:0,end:0,direction:"none"}',context);context.rememberMobileTextTarget(true);
 assert.deepEqual(target('bold'),{kind:'range',elementId:'one',revision:1,start:0,end:6,direction:'backward'});context.document.activeElement=null;reset();
 e.textMode='vertical';assert.equal(target('bold').kind,'unsupported');delete e.textMode;
 for(const key of ['strokeOpacity','strokeStyle'])assert.equal(target(key).kind,'unsupported');
 app.inlineSession=null;for(const key of ['fontFamily','fontVariant','bold','italic','fontSize','textColor','underline','strikethrough','letterSpacing','lineHeight','strokeWidth','stroke'])assert.equal(target(key).kind,'unsupported');
 // The actual generic dispatcher must stop before any of its model/commit paths.
 vm.runInContext(source.match(/^function changeProperty\(.*$/m)[0],context);
 const before=structuredClone(e);for(const key of ['strokeOpacity','strokeStyle','bold','fontSize'])context.changeProperty(key,42,true);
 assert.deepEqual(e,before);assert.equal(notices.length,4);
 app.inlineSession={};e.locked=true;assert.equal(target('bold').kind,'unsupported');delete e.locked;
 selected={...e,id:'two'};assert.equal(target('bold').kind,'unsupported');selected=e;
 app.doc={...doc};assert.equal(target('bold').kind,'unsupported');app.doc=doc;
 vm.runInContext('mobileTextSession={...mobileTextSession}',context);assert.equal(target('bold').kind,'unsupported');reset();
 e.text+='!';editor.value=e.text;context.document.activeElement=editor;context.app.inlineCaret={start:0,end:6,direction:'backward'};context.rememberMobileTextTarget();assert.equal(target('bold').kind,'unsupported');e.text=before.text;editor.value=e.text;context.document.activeElement=null;
 vm.runInContext('mobileTextSession.revision++',context);assert.equal(target('bold').kind,'unsupported');reset();
 vm.runInContext('mobileTextSession.composing=true',context);assert.equal(target('bold').kind,'unsupported');reset();
 vm.runInContext('mobileTextSession.caret={start:7,end:9,direction:"backward"}',context);assert.equal(target('bold').kind,'unsupported');
 vm.runInContext('mobileTextSession.caret={start:0,end:0,direction:"none"}',context);assert.equal(target('bold').kind,'layer');
 assert.deepEqual(target('bullet'),{kind:'paragraph',elementId:'one',revision:1,start:0,end:0,direction:'none'});
 reset();e.text+='!';editor.value=e.text;assert.equal(target('number').kind,'unsupported');
 e.text+='?';editor.value=e.text;context.confirmMobileTextRevision(e);assert.equal(target('bold').kind,'unsupported');vm.runInContext('mobileTextPanelOwner.revision=mobileTextSession.revision',context);assert.equal(target('bold').kind,'range');
});

test('underline details merge per field across overlapping ranges and preserve explicit resets',()=>{
  const base={text:'abcd',mobileUnderline:true,underlineDetails:{color:'#112233',thickness:5,offset:7}};
  const e={...base,textRuns:[run(0,2,{underlineDetails:{style:'wavy',opacity:0,future:{enabled:true}},future:{x:1}}),
    run(1,3,{underline:false,underlineDetails:{thickness:'auto',color:'inherit',offset:0},future:{y:2}})]};
  const next=applyTextStyle(e,1,2,{underlineDetails:{thickness:2,color:'#AbC',offset:Infinity,opacity:-1,style:'dash'}});
  assert.deepEqual(next.textRuns[1].style,{underline:false,underlineDetails:{style:'wavy',opacity:0,offset:0,color:'#aabbcc',thickness:2,future:{enabled:true}},future:{y:2}});
  const removed=applyTextStyle(next,1,2,{underlineDetails:{thickness:null}});
  assert.deepEqual(effectiveTextStyles(removed).map(p=>p.style.underlineDetails),[
    {color:'#112233',thickness:5,offset:7,style:'wavy',opacity:0,future:{enabled:true}},
    {color:'#aabbcc',thickness:5,offset:0,style:'wavy',opacity:0,future:{enabled:true}},
    {color:'inherit',thickness:'auto',offset:0},
    {color:'#112233',thickness:5,offset:7},
  ]);
  assert.deepEqual(updateText(removed,'ab!cd',{start:2,end:2}).textRuns[1].style,removed.textRuns[1].style);
  assert.equal(clearTextFormatting(removed).textRuns,undefined);
  assert.deepEqual(clearTextFormatting(removed).underlineDetails,base.underlineDetails);
});

test('a layer underline edit clears one range field and preserves explicit unrelated overrides',()=>{
  const e={text:'abcd',underline:false,textColor:'#123456',underlineDetails:{style:'wavy',thickness:4,future:{id:1}},
    textRuns:[run(0,2,{underline:false,textColor:'#123456',underlineDetails:{thickness:'auto',opacity:0}}),
      run(2,4,{underlineDetails:{thickness:-1,offset:-900,color:'#xyz',opacity:101,style:'dashed'}})]};
  const next=applyLayerUnderlineStyle(e,{underlineDetails:{thickness:3.25}});
  assert.deepEqual(next.underlineDetails,{style:'wavy',thickness:3.25,future:{id:1}});
  assert.deepEqual(next.textRuns,[run(0,2,{underline:false,textColor:'#123456',underlineDetails:{opacity:0}})]);
  assert.deepEqual(e.textRuns[0].style.underlineDetails,{thickness:'auto',opacity:0});
  assert.deepEqual(applyTextStyle(next,0,2,{underlineDetails:null}).textRuns,[run(0,2,{underline:false,textColor:'#123456'})]);
});

test('indices inherit through gaps and editing, and invalid overrides leave earlier keys intact',()=>{
  const source={text:'A😀БCD',baselineShift:'super',textRuns:[
    run(1,5,{baselineShift:'sub',fontSize:30,strokeOpacity:100}),
    run(2,4,{baselineShift:'normal',underlineDetails:{style:'wavy'},extension:{keep:true}}),
    run(3,6,{baselineShift:'invalid',strikethrough:true}),
  ]};
  const runs=normalizeRuns(source.text,source.textRuns,source);
  assert.equal(runs[0].style.baselineShift,'normal');
  assert.deepEqual(runs[0].style.extension,{keep:true});
  assert.equal(effectiveTextStyleAt(source,3).baselineShift,'normal');
  assert.equal(effectiveTextStyleAt(source,4).baselineShift,'sub');
  assert.equal(effectiveTextStyleAt(source,5).baselineShift,'super');
  assert.equal(effectiveTextStyleAt({text:'A',baselineShift:4},0).baselineShift,'normal');
  const edited=replaceText(source,3,4,'яю');
  assert.equal(edited.text,'A😀яюCD');
  assert.equal(effectiveTextStyleAt(edited,4).baselineShift,'normal');
  assert.equal(effectiveTextStyleAt(edited,5).baselineShift,'sub');
  assert.equal(effectiveTextStyleAt(replaceText(edited,1,5,''),1).baselineShift,'sub');
  assert.deepEqual(clearTextFormatting(source),{text:source.text});
});

test('range and layer index cycles preserve nominal size, decorations and explicit paint',()=>{
  const source={text:'H2O',fontSize:32,textRunsBaseFontSize:24,autoFontSize:true,textRuns:[
    run(1,2,{fontSize:36,stroke:'#112233',strokeOpacity:100,fillOpacity:100,strikethrough:true,underlineDetails:{style:'dotted',offset:6}}),
  ]};
  const range={start:1,end:2};
  for(const target of [range,null]){
    let result=source;
    for(const mode of ['super','sub','normal']){
      result=applyBaselineShift(result,mode,target);
      assert.equal(applyBaselineShift(result,mode,target),result);
    }
    assert.deepEqual(result,source);
  }
  const indexed=applyBaselineShift(applyBaselineShift(source,'sub'),'normal',range);
  assert.equal(indexed.baselineShift,'sub');
  assert.equal(indexed.textRuns[0].style.baselineShift,'normal');
  assert.equal(applyBaselineShift(indexed,'bad',range),indexed);
  assert.equal(applyBaselineShift(indexed,'super',{start:1,end:1}),indexed);
  const reset=applyBaselineShift(indexed,'sub');
  assert.deepEqual(reset.textRuns,source.textRuns);
});

test('mobile index and case commands share the source operations and preserve adjacent styles', () => {
  const element = {
    ...plain(), text:'ß2\nмир', textRunsBaseFontSize:24,
    textRuns:[run(0,1,{textColor:'#741aab'}),run(1,2,{fontSize:36,underline:true,strikethrough:true,
      underlineDetails:{style:'dotted',opacity:65},letterSpacing:2,lineHeight:1.6})],
    paragraphRuns:[{start:0,style:{listKind:'ordered',listStart:9}}],
  };
  const initial = structuredClone(element);
  const range = {kind:'range',start:1,end:2}, layer = {kind:'layer'};
  const apply = (value,target,key,setting) => applyMobileRichFormatting(value,target,key,setting);
  for (const shift of ['sub','super','normal']) {
    assert.deepEqual(apply(element,range,'baselineShift',shift), applyBaselineShift(element,shift,range));
    assert.deepEqual(apply(element,layer,'baselineShift',shift), applyBaselineShift(element,shift));
  }
  for (const mode of textCaseValues) {
    assert.deepEqual(apply(element,range,'textCase',mode), applyTextCase(element,mode,range));
    assert.deepEqual(apply(element,layer,'textCase',mode), applyTextCase(element,mode));
  }
  const indexed = apply(element,range,'baselineShift','sub');
  const uppercase = apply(indexed,layer,'textCase','upper');
  assert.equal(uppercase.text, element.text);
  assert.equal(uppercase.fontSize,24);
  assert.equal(uppercase.textRunsBaseFontSize,24);
  assert.deepEqual(uppercase.paragraphRuns, element.paragraphRuns);
  const inserted = replaceText(uppercase,2,2,'3');
  assert.deepEqual(effectiveTextStyleAt(inserted,2), effectiveTextStyleAt(inserted,1));
  assert.equal(effectiveTextStyleAt(inserted,2).baselineShift,'sub');
  const toggled = apply(apply(indexed,range,'underline',false),range,'underline',true);
  assert.deepEqual(toggled,indexed);
  assert.deepEqual(element,initial);
});
