import {replaceText} from '../../src/model/rich-text.mjs';
import {textGraphemes} from '../../src/model/text-case.mjs';
import {richTextFont} from '../../src/render/rich-text-layout.mjs';

const ctx=document.createElement('canvas').getContext('2d');
const round=n=>Math.round(n*100)/100;

function textLeaves(host){
 const walker=document.createTreeWalker(host,NodeFilter.SHOW_TEXT), leaves=[];
 let text='',node;
 while((node=walker.nextNode())){
  const start=text.length;
  text+=node.data;
  if(node.length)leaves.push({node,start,end:text.length});
 }
 return {text,leaves};
}

function measure(part){
 ctx.font=richTextFont(part.style);
 ctx.fontKerning='normal';
 ctx.letterSpacing=part.style.letterSpacing+'px';
 return ctx.measureText(part.text);
}

function textRect(node,start,end=start){
 const range=document.createRange();
 range.setStart(node,start);
 range.setEnd(node,end);
 return range.getBoundingClientRect();
}

function pointGeometry(host,leaves,projection,start,end,paragraphStart,paragraphEnd){
 const box=host.getBoundingClientRect(), scale=box.width/parseFloat(host.style.width);
 const selection=getSelection();
 const local=r=>({x:(r.x-box.x)/scale,y:(r.y-box.y)/scale,right:(r.right-box.x)/scale,bottom:(r.bottom-box.y)/scale});
 const visible=r=>{
  // Range edges can round by a CSS subpixel at the viewport boundary.
  return r.width+r.height>0&&r.left>=Math.max(box.left,0)-.5&&r.right<=Math.min(box.right,innerWidth)+.5&&
   r.top>=Math.max(box.top,0)-.5&&r.bottom<=Math.min(box.bottom,innerHeight)+.5;
 };
 const errors={active:[0,0],samePrefix:[0,0],otherParagraphs:[0,0]};
 // Historical M2.0.1 proxy. Distinct estimates can belong to one line.
 const activeRows=new Set(), nativeBaselines=new Set();
 const activeBounds=[];
 let leafIndex=0, focusExpected=null, shown=0, activePoints=0, measurable=0;
 const focus=leaves.find(p=>p.node===selection.focusNode);
 const focusOffset=focus&&focus.start+selection.focusOffset;
 for(const [rowIndex,row] of projection.rows.entries()){
  for(const part of row.fragments){
   const font=measure(part);
   for(const {segment,index} of textGraphemes.segment(part.text)){
    const offset=part.start+index,last=offset+segment.length;
    while(leaves[leafIndex]?.end<=offset)leafIndex++;
    const leaf=leaves[leafIndex];
    if(!leaf||leaf.start>offset||leaf.end<last||/^\s+$/u.test(segment))continue;
    const rect=textRect(leaf.node,offset-leaf.start,last-leaf.start), actual=local(rect);
    const x=part.x+measure({...part,text:part.text.slice(0,index)}).width;
    const baseline=actual.bottom-font.fontBoundingBoxDescent;
    const inComposition=offset>=start&&last<=end;
    const group=inComposition?'active':offset<start&&offset>=paragraphStart?'samePrefix':
     (offset<paragraphStart||offset>=paragraphEnd)?'otherParagraphs':null;
    if(group){
     const error=errors[group];
     error[0]=Math.max(error[0],Math.abs(actual.x-x));
     error[1]=Math.max(error[1],Math.abs(baseline-part.y));
    }
    if(inComposition){
     activeRows.add(rowIndex);
     nativeBaselines.add(Math.round(baseline));
     activePoints++;
     if(visible(rect))shown++;
     activeBounds.push(actual);
    }
    if(last===focusOffset||offset===focusOffset&&!focusExpected){
     const width=last===focusOffset?(last===part.end?part.width:measure({...part,text:part.text.slice(0,index+segment.length)}).width):x-part.x;
     focusExpected={x:part.x+width,baseline:part.y,descent:font.fontBoundingBoxDescent};
    }
    measurable++;
   }
  }
 }
 const r=selection.rangeCount&&host.contains(selection.focusNode)&&selection.getRangeAt(0).getBoundingClientRect();
 const caret=r&&local(r);
 const bounds=activeBounds.length&&{
  x:Math.min(...activeBounds.map(r=>r.x)),y:Math.min(...activeBounds.map(r=>r.y)),
  right:Math.max(...activeBounds.map(r=>r.right)),bottom:Math.max(...activeBounds.map(r=>r.bottom)),
 };
 return {
  scroll:[host.scrollLeft,host.scrollTop],viewport:[innerWidth,innerHeight],scale:round(scale),
  caret:caret&&{x:round(caret.x),y:round(caret.y),offset:focusOffset,visible:visible(r),
   error:focusExpected&&[round(Math.abs(caret.x-focusExpected.x)),round(Math.abs(caret.bottom-focusExpected.descent-focusExpected.baseline))]},
  composing:bounds&&{bounds:Object.fromEntries(Object.entries(bounds).map(([k,v])=>[k,round(v)])),
   expectedRows:activeRows.size,nativeBaselines:nativeBaselines.size,shown,points:activePoints},
  errors:Object.fromEntries(Object.entries(errors).map(([k,value])=>[k,value.map(round)])),measurable,
 };
}

// Both alternatives are restricted to the lab. Observe browser-owned text
// and selection. Scratch layout values never reach the session's commit path.
export function observeComposition({host,mode,session,element,layout,record}){
 const controller=new AbortController(), {signal}=controller;
 const on=(type,fn)=>host.addEventListener(type,fn,{signal});
 let tx,last,endCount=0,startCount=0;

 function style(node,patch){
  if(!tx.styles.has(node))tx.styles.set(node,{});
  const saved=tx.styles.get(node);
  for(const [key,value] of Object.entries(patch)){
   if(!Object.hasOwn(saved,key))saved[key]=node.style[key];
   node.style[key]=value;
  }
 }
 function restore(){
  if(!tx)return;
  for(const [node,original] of tx.styles)Object.assign(node.style,original);
  tx.styles.clear();
 }

 function flowStart(){
  const initial=tx.base.rows;
  const rows=initial.map((row,i)=>({row,node:host.children[i]}));
  tx.activeRows=rows.filter(({row})=>row.start>=tx.paragraphStart&&row.start<tx.paragraphEnd);
  tx.otherRows=rows.filter(row=>!tx.activeRows.includes(row));
  style(host,{textAlign:element.textAlign,boxSizing:'border-box',paddingTop:tx.activeRows[0].row.y+'px'});
  for(const {row,node} of tx.activeRows){
   style(node,{display:'contents'});
   Array.from(node.querySelectorAll('[data-wysiwyg-fragment]')).forEach((span,i)=>{
    const part=row.fragments[i];
    if(!part)return;
    const {fontSize,lineHeight,underline,strikethrough}=part.style;
    style(span,{position:'static',display:'inline',marginLeft:'0',height:'auto',verticalAlign:'baseline',
     lineHeight:fontSize*lineHeight+'px',wordSpacing:'normal',whiteSpace:'break-spaces',overflowWrap:'anywhere',
     textDecorationLine:[underline&&'underline',strikethrough&&'line-through'].filter(Boolean).join(' ')||'none'});
   });
  }
 }

 function movePositioned(map,draft,projection){
  // Absolute rows can only represent a text leaf in one row. Inactive DOM
  // stays intact for this probe too. A leaf across two rows is counted.
  const placements=[], delta=draft.text.length-tx.source.length;
  for(const leaf of map.leaves){
   const end=leaf.end-(leaf.node.data.endsWith('\n')?1:0);
   if(end<=leaf.start)continue;
   const row=projection.rows.find(r=>leaf.start>=r.start&&end<=r.end);
   const part=row?.fragments.find(p=>leaf.start>=p.start&&end<=p.end);
   if(!part){
    const reason=row?'draft splits a leaf into fragments':'draft splits a leaf across rows';
    if(leaf.node===tx.node)return reason;
    continue;
   }
   placements.push({leaf,row,part,end});
  }
  const editing=placements.find(p=>p.leaf.node===tx.node);
  if(!editing)return 'composing leaf unavailable';
  const span=tx.node.parentElement, parent=span.parentElement;
  const old=tx.originRow;
  const oldStart=old.start+(old.start>tx.end?delta:0);
  // Try a state-preserving reparent only when a new row after the old
  // source row preserves DOM text order. The probe never chops a text node.
  if(editing.row.start>oldStart&&parent===tx.parentRow){
   if(span.nextElementSibling||typeof host.moveBefore!=='function')return 'no state-preserving move in source order';
   const row=document.createElement('span');
   row.dataset.wysiwygRow='';
   row.style.cssText=parent.style.cssText;
   row.style.top=editing.row.y+'px';
   host.insertBefore(row,parent.nextSibling);
   row.moveBefore(span,null);
   tx.moves++;
  }
  for(const {leaf,row,part,end} of placements){
   const node=leaf.node.parentElement, font=measure(part);
   const x=part.x+measure({...part,text:part.text.slice(0,leaf.start-part.start)}).width;
   const parentRect=node.parentElement.getBoundingClientRect(), hostBox=host.getBoundingClientRect();
   const scale=hostBox.width/parseFloat(host.style.width);
   const parentY=(parentRect.y-hostBox.y)/scale+host.scrollTop;
   style(node,{position:'absolute',marginLeft:'0',left:x+'px',top:'0px'});
   if(part.text===' '&&part.start===leaf.start&&part.end===end)style(node,{wordSpacing:(part.width-font.width)+'px'});
   const glyph=textRect(leaf.node,0,Math.min(end-leaf.start,leaf.node.length));
   const nativeBaseline=(glyph.bottom-parentRect.top)/scale-font.fontBoundingBoxDescent;
   style(node,{top:(part.y-parentY-nativeBaseline)+'px'});
  }
  return 'repositioned';
 }

 on('compositionstart',()=>{
  startCount++;
  const base=layout(element);
  if(session.phase!=='composing'||base.caseProjection&&base.caseProjection.text!==element.text)return;
  const {anchor,focus}=session.rememberSelection();
  const start=Math.min(anchor,focus), end=Math.max(anchor,focus);
  const paragraphStart=element.text.slice(0,start).lastIndexOf('\n')+1;
  const lf=element.text.indexOf('\n',start), paragraphEnd=lf===-1?element.text.length:lf+1;
  if(end>=paragraphEnd&&lf!==-1)return;
  tx={source:element.text,start,end,base,paragraphStart,paragraphEnd,styles:new Map(),moves:0};
  if(mode==='flow')flowStart();
 });
 on('compositionend',()=>{
  endCount++;
  restore();
  tx=null;
 });
 on('beforeinput',event=>{
  if(!tx||!event.isTrusted||event.inputType!=='insertCompositionText')return;
  const offset=(node,index)=>{
   if(!host.contains(node))return null;
   const range=document.createRange();
   range.setStart(host,0);
   range.setEnd(node,index);
   return range.toString().length;
  };
  const targets=event.getTargetRanges().map(range=>({
   start:offset(range.startContainer,range.startOffset),end:offset(range.endContainer,range.endOffset),
   composingNode:!!tx.node&&range.startContainer===tx.node&&range.endContainer===tx.node,
  }));
  record('composition-target',{targets,moves:tx.moves});
 });
 on('input',event=>{
  if(!tx||session.phase!=='composing'||!event.isTrusted||event.inputType!=='insertCompositionText'||!event.isComposing||!event.data)return;
  const draft=replaceText(element,tx.start,tx.end,event.data), map=textLeaves(host);
  if(map.text!==draft.text){
   tx.draft=null;
   last={result:'native text differs',expectedLength:draft.text.length,actualLength:map.text.length,
    sameNode:!!tx.node?.isConnected&&getSelection().focusNode===tx.node,moves:tx.moves,startCount,endCount,phase:session.phase};
   record('composition-geometry',last);
   return;
  }
  const end=tx.start+event.data.length;
  const native=getSelection(), range=native.getRangeAt(0);
  const {anchorNode,anchorOffset,focusNode,focusOffset}=native;
  const nativeLeaf=map.leaves.find(p=>p.start<=tx.start&&p.end>=end);
  if(!tx.node&&nativeLeaf){
   tx.node=nativeLeaf.node;
   tx.originRow=tx.base.rows[[...host.children].indexOf(tx.node.parentElement.closest('[data-wysiwyg-row]'))];
   tx.parentRow=tx.node.parentElement.closest('[data-wysiwyg-row]');
  }
  tx.draft=layout(draft);
  tx.rangeEnd=end;
  tx.result='frozen';
  if(mode==='positioned'&&tx.originRow&&nativeLeaf?.node===tx.node)tx.result=movePositioned(map,draft,tx.draft);
  if(mode==='flow'){
   const delta=map.text.length-tx.source.length;
   for(const {row,node} of tx.otherRows){
    const target=tx.draft.rows.find(r=>r.start===row.start+(row.start>=tx.paragraphEnd?delta:0));
    if(target)style(node,{top:target.y+'px'});
   }
   tx.result='native flow';
  }
  tx.sameRange=native.rangeCount>0&&range===native.getRangeAt(0)&&anchorNode===native.anchorNode&&anchorOffset===native.anchorOffset&&
   focusNode===native.focusNode&&focusOffset===native.focusOffset;
  last=sample();
  record('composition-geometry',last);
 });
 function sample(){
  if(!tx?.draft)return last;
  return {result:tx.result,utf16:tx.rangeEnd-tx.start,
   ...pointGeometry(host,textLeaves(host).leaves,tx.draft,tx.start,tx.rangeEnd,tx.paragraphStart,
    tx.paragraphEnd+tx.rangeEnd-tx.start-(tx.end-tx.start)),
   nodeConnected:!!tx.node?.isConnected,
   sameNode:!!tx.node?.isConnected&&getSelection().focusNode===tx.node,
   sameRow:!!tx.node?.isConnected&&tx.node.parentElement.closest('[data-wysiwyg-row]')===tx.parentRow,
   sameRange:tx.sameRange,moves:tx.moves,startCount,endCount,phase:session.phase};
 }
 return {sample,counts:()=>({startCount,endCount}),dispose(){controller.abort();restore();tx=null;}};
}
