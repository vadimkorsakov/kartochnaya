import {createWysiwygSession} from '../../src/editor/wysiwyg-session.mjs';
import {mobileTextStyle} from '../../src/editor/mobile-text-style.mjs';
import {createInlineHistory} from '../../src/model/inline-text-history.mjs';
import {replaceText} from '../../src/model/rich-text.mjs';
import {sourceToDisplay, textGraphemes} from '../../src/model/text-case.mjs';
import {createRichTextLayoutEngine, richTextFont} from '../../src/render/rich-text-layout.mjs';
import {paintHorizontalTextPass} from '../../src/render/text-stroke.mjs';
import {observeComposition} from './composition-layout.mjs';

const $=id=>document.getElementById(id);
const host=$('editor'), canvas=$('ink'), plain=$('plain'), stage=$('stage');
const painter=canvas.getContext('2d');
const metrics=document.createElement('canvas').getContext('2d');
const nativeContext=document.createElement('canvas').getContext('2d');
const engine=createRichTextLayoutEngine(metrics,document.fonts);
const trace=[], frames=[], longAnimationFrames=[];
let element, history, session, scale, measurements, previousLayout, lastInputAt, lastConfirmed, openedAt, compositionProbe;

if(PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')){
 new PerformanceObserver(list=>{
  for(const entry of list.getEntries())if(entry.startTime>=openedAt)longAnimationFrames.push(Math.round(entry.duration));
 }).observe({type:'long-animation-frame'});
}

const round=n=>Math.round(n*1000)/1000;
const confirmed=()=>JSON.stringify([element,history.index]);
const addTrace=(type,extra={})=>{
 let selection,current;
 try{selection=session.rememberSelection();}catch{}
 const native=getSelection();
 if(host.contains(native.anchorNode)&&host.contains(native.focusNode)){
  const range=document.createRange(), offset=(node,i)=>{
   range.setStart(host,0);range.setEnd(node,i);return range.toString().length;
  };
  const anchor=offset(native.anchorNode,native.anchorOffset), focus=offset(native.focusNode,native.focusOffset);
  current={anchor,focus,direction:anchor>focus?'backward':anchor<focus?'forward':'none'};
 }
 trace.push({type,ms:round(performance.now()),phase:session?.phase,selection,current,...extra});
 if(trace.length>120)trace.shift();
};
function viewport(){
 const v=window.visualViewport;
 addTrace('viewport',{height:round(v.height),offsetTop:round(v.offsetTop),scale:round(v.scale)});
}
window.visualViewport.addEventListener('resize',viewport);
window.visualViewport.addEventListener('scroll',viewport);
new MutationObserver(records=>{
 const count=records.filter(r=>r.addedNodes.length).length;
 measurements.projections+=count;
 if(count&&lastInputAt!==null)measurements.inputToProjectionMs.push(round(performance.now()-lastInputAt));
})
 .observe(host,{childList:true});
function layout(value){
 const t=performance.now(), sample=engine.displaySample(value);
 const result=sample.textAlign==='justify'?engine.layoutJustified(sample):engine.layout(sample);
 measurements.layoutCalls++;
 if(result===previousLayout)measurements.sameLayout++;
 measurements.layoutMs+=performance.now()-t;
 previousLayout=result;
 return result;
}
function paint(){
 measurements.paints++;
 painter.clearRect(0,0,canvas.width,canvas.height);
 const projection=layout(element);
 paintHorizontalTextPass(painter,element,projection,'fill');
 paintHorizontalTextPass(painter,element,projection,'stroke');
}
function resize(zoom){
 scale=zoom;
 stage.style.width=element.w*zoom+'px';stage.style.height=element.h*zoom+'px';
 for(const node of [host,canvas])Object.assign(node.style,{width:element.w+'px',height:element.h+'px',transform:'scale('+zoom+')'});
}
function open(value,{zoom=1,nativeTransactions=true,compositionLayout}={}){
 compositionProbe?.dispose();
 session?.dispose();
 element=structuredClone(value);history=createInlineHistory(element);resize(zoom);
 trace.length=0;frames.length=0;longAnimationFrames.length=0;previousLayout=null;lastInputAt=null;
 openedAt=performance.now();lastConfirmed=confirmed();
 measurements={projections:0,layoutCalls:0,sameLayout:0,layoutMs:0,paints:0,inputToProjectionMs:[]};
 canvas.width=value.w;canvas.height=value.h;
 canvas.hidden=true;plain.hidden=true;host.hidden=false;$('recover').hidden=true;$('status').textContent='';
 session=createWysiwygSession({host,element,history,layout,nativeTransactions,compatible:e=>{
  return e.type==='text'&&(!e.textMode||e.textMode==='horizontal')&&!e.rotation&&!e.autoFontSize&&
   (e.fillType||'solid')==='solid'&&layout(e).rows.every(row=>Number.isFinite(row.baseline)&&row.height>0);
 },onChange(){
  const next=confirmed();
  addTrace('confirmed',{changed:next!==lastConfirmed});lastConfirmed=next;
  paint();
  const t=lastInputAt;
  if(t!==null){
   queueMicrotask(()=>{lastInputAt=null;});
   requestAnimationFrame(()=>requestAnimationFrame(()=>{
    frames.push(round(performance.now()-t));
    addTrace('frame',{inputToFrameMs:frames.at(-1)});
   }));
  }
 },onFallback(selection){
  compositionProbe?.dispose();
  session.dispose();host.hidden=true;plain.hidden=false;plain.value=element.text;
  plain.focus();plain.setSelectionRange(Math.min(selection.anchor,selection.focus),Math.max(selection.anchor,selection.focus),
   selection.anchor>selection.focus?'backward':'forward');
  $('status').textContent='Локальное текстовое поле';
 },onRecovery(){
  $('recover').hidden=false;
  $('status').textContent='Восстановите подтверждённый текст';
 }});
 compositionProbe=compositionLayout&&observeComposition({host,mode:compositionLayout,session,element,layout,
  record:addTrace});
 paint();viewport();
}
for(const type of ['compositionstart','compositionupdate','compositionend','beforeinput','input']){
 host.addEventListener(type,event=>{
  const before=confirmed();
  if(type==='beforeinput'||type==='compositionend')lastInputAt??=performance.now();
  const entry={inputType:event.inputType,isComposing:event.isComposing,cancelable:event.cancelable,trusted:event.isTrusted};
  queueMicrotask(()=>addTrace(type,{...entry,changed:before!==confirmed()}));
 },true);
}
host.addEventListener('keydown',event=>{
 if(!(event.ctrlKey||event.metaKey)||event.isComposing||!['KeyZ','KeyY'].includes(event.code))return;
 event.preventDefault();session.travel(event.code==='KeyY'||event.shiftKey?1:-1);
});
$('bold').addEventListener('pointerdown',()=>{
 if(session.clean())session.rememberSelection();
});
$('bold').addEventListener('click',()=>{
 if(!session.clean()||!session.owns(element))return;
 const {anchor,focus}=session.rememberSelection(),start=Math.min(anchor,focus),end=Math.max(anchor,focus);
 if(start===end||[start,end].some(i=>i!==element.text.length&&textGraphemes.segment(element.text).containing(i)?.index!==i))return;
 const state=mobileTextStyle(element,{kind:'range',start,end},'bold');
 session.applyRangeStyle({fontWeight:state.value===true?'400':'700'},{key:'fontWeight',final:true});
 addTrace('bold');
});
$('recover').onclick=()=>{
 if(session.recover()){$('recover').hidden=true;$('status').textContent='';}
};
$('finish').onclick=()=>{
 compositionProbe?.dispose();
 session.dispose();host.hidden=true;plain.hidden=true;$('recover').hidden=true;canvas.hidden=false;
 paint();
};
$('report').onclick=async()=>{
 const report=$('trace');report.hidden=false;
 report.value=JSON.stringify(trace,null,2);report.select();
 try{await navigator.clipboard.writeText(report.value);}catch{}
};
$('numeric').addEventListener('focus',()=>addTrace('numeric-focus'));

function geometry(){
 const projection=layout(element), display=projection.caseProjection;
 const rect=host.getBoundingClientRect(), points=[];
 const offsetAt=source=>display?sourceToDisplay(display,source):source;
 const rows=projection.rows.map((row,rowIndex)=>{
  const rowNode=host.children[rowIndex], rowBox=rowNode.getBoundingClientRect();
  const parts=[...rowNode.querySelectorAll('[data-wysiwyg-fragment]')];
  const base={row:rowIndex,softWrap:!!row.softWrap,start:row.start,end:row.end,nextStart:row.nextStart};
  const insert=(kind,offset,x,y)=>points.push({...base,kind,offset,x:rect.left+x*scale,y:rect.top+y*scale});
  const errors=[];
  for(const [i,part] of row.fragments.entries()){
   const node=parts[i].firstChild, range=document.createRange();
   nativeContext.font=richTextFont(part.style);
   nativeContext.fontKerning='normal';nativeContext.letterSpacing=part.style.letterSpacing+'px';
   const measure=text=>nativeContext.measureText(text);
   const font=measure(part.text), y=part.y-(font.fontBoundingBoxAscent-font.fontBoundingBoxDescent)/2;
   const source=[...textGraphemes.segment(element.text.slice(part.start,part.end))]
    .map(p=>p.index+part.start).concat(part.end);
   for(const offset of source){
    const index=offsetAt(offset)-offsetAt(part.start);
    range.setStart(node,index);range.collapse(true);
    const r=range.getBoundingClientRect();
    const x=part.x+(offset===part.end?part.width:measure(part.text.slice(0,index)).width);
    errors.push({start:offset===part.start,x:Math.abs((r.x-rect.x)/scale-x),
     baseline:Math.abs((r.bottom-rect.top)/scale-font.fontBoundingBoxDescent-part.y)});
    if(offset>part.start&&offset<part.end&&/\S/u.test(part.text[index]||''))insert('inside',offset,x+0.1,y);
   }
   if(row.justification?.spaces.includes(part.start)&&part.text===' '&&part.width>0){
    insert('space-left',part.start,part.x+part.width*.25,y);
    insert('space-right',part.end,part.x+part.width*.75,y);
   }
  }
  if(!row.fragments.length)insert('empty',row.start,Math.max(1,row.x),row.y+row.height/2);
  if(row.fragments.length){
   const first=row.fragments[0],last=row.fragments.at(-1), y=row.baseline-row.height*.35;
   insert(rowIndex&&projection.rows[rowIndex-1].softWrap?'soft-start':'row-start',row.start,first.x+.1,y);
   insert(row.softWrap?'soft-end':row.nextStart>row.end?'before-lf':'row-end',row.end,last.x+last.width+.15,y);
  }
  return {...base,errors,boxY:Math.abs((rowBox.y-rect.y)/scale-row.y),boxHeight:Math.abs(rowBox.height/scale-row.height)};
 });
 return {rows,points:points.filter(p=>p.x>=rect.left&&p.x<Math.min(rect.right,innerWidth)
  &&p.y>=rect.top&&p.y<Math.min(rect.bottom,innerHeight)),mapped:!!display};
}

window.m20={open,geometry,resize,
 compositionGeometry:()=>compositionProbe?.sample(),
 compositionCounts:()=>compositionProbe?.counts(),
 select(anchor,focus=anchor){session.focus();session.setSelection(anchor,focus);},
 state(){
  let caret=null;
  try{caret=session.readSelection();}catch{}
  const focus=getSelection().focusNode, row=focus?.parentElement?.closest('[data-wysiwyg-row]');
  return {element,history,caret,row:[...host.children].indexOf(row),phase:session.phase,clean:session.clean(),
   focus:document.activeElement?.id,dom:host.textContent};
 },
 expected(start,end,text){return replaceText(element,start,end,text);},
 metrics(){return {...measurements,layoutMs:round(measurements.layoutMs),frames,longAnimationFrames,descendants:host.querySelectorAll('*').length};},
 trace:()=>trace,
};
