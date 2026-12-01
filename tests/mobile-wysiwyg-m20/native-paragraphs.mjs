import {textGraphemes} from '../../src/model/text-case.mjs';
import {projectParagraphLists} from '../../src/model/paragraph-style.mjs';
import {richTextFont} from '../../src/render/rich-text-layout.mjs';
import {textDecorationRects} from '../../src/render/text-decorations.mjs';
import {paintHorizontalTextPass} from '../../src/render/text-stroke.mjs';

const context=document.createElement('canvas').getContext('2d');
const round=n=>Math.round(n*100)/100;
const whitespace=/^\s+$/u;
const edgeTolerance=.5; // Reporting tolerance for fractional CSS/device-pixel edges.
const effectiveStyles=new WeakMap();

function measure(style,text){
 context.font=richTextFont(style);
 context.fontKerning='normal';
 context.letterSpacing=style.letterSpacing+'px';
 return context.measureText(text);
}

function css(style){
 const font=measure(style,'Mg');
 return {
  font:richTextFont(style),fontKerning:'normal',letterSpacing:style.letterSpacing+'px',wordSpacing:'normal',
  lineHeight:Math.max(style.fontSize*style.lineHeight,font.fontBoundingBoxAscent+font.fontBoundingBoxDescent)+'px',
  color:style.textColor,textDecorationLine:[
   style.underline&&'underline',style.strikethrough&&'line-through',
  ].filter(Boolean).join(' ')||'none',
 };
}

export function nativeParagraphs(host,whiteSpace){
 host.dataset.nativeFlow=whiteSpace;
 return (value,base,spans)=>{
  const paragraphs=[];
  const lists=projectParagraphLists(value.text,value.paragraphRuns);
  let start=0, spanIndex=0;
  for(const text of value.text.split('\n')){
   const end=start+text.length, nextStart=end+(end<value.text.length?1:0);
   const paragraph=document.createElement('span');
   paragraph.dataset.nativeParagraph='';
   effectiveStyles.set(paragraph,base);
   Object.assign(paragraph.style,css({...base,underline:false,strikethrough:false}),{textAlign:value.textAlign||'left'});
   const spacing=lists[paragraphs.length]?.spacingBefore;
   if(spacing)paragraph.style.marginTop=spacing+'px';
   while(spans[spanIndex]?.start<nextStart){
    const part=spans[spanIndex];
    const span=document.createElement('span');
    const fragment=value.text.slice(Math.max(start,part.start),Math.min(nextStart,part.end));
    effectiveStyles.set(span,part.style);
    Object.assign(span.style,css(part.style));
    span.append(document.createTextNode(fragment));
    paragraph.append(span);
    if(part.end>nextStart)break;
    spanIndex++;
   }
   if(start===nextStart){
    const br=document.createElement('br');
    br.dataset.caretSentinel='';
    paragraph.append(br);
   }
   paragraphs.push(paragraph);
   start=nextStart;
  }
  return paragraphs;
 };
}

function nativeRange(node,start,end=start){
 const range=document.createRange();
 range.setStart(node,start);
 range.setEnd(node,end);
 return range;
}

function sourceOffset(host,node,offset){
 if(!host.contains(node))return null;
 const range=document.createRange();
 range.setStart(host,0);
 range.setEnd(node,offset);
 return range.toString().length;
}

// Group LTR inline boxes in document order. A line continues while boxes
// overlap vertically and their inline positions advance. Mixed font heights
// and multiple descent estimates in a single visual line are allowed.
function continuesVisualLine(previous,rect){
 return rect.top<previous.bottom&&rect.bottom>previous.top&&rect.left>=previous.right-edgeTolerance;
}

function readRows(host,local){
 let offset=0, ambiguousRanges=0, leafLineDisagreements=0;
 const rows=[],leaves=[];
 for(const paragraph of host.children){
  const firstRow=rows.length;
  let previous=null,row=null;
  const walker=document.createTreeWalker(paragraph,NodeFilter.SHOW_TEXT);
  let node;
  while((node=walker.nextNode())){
   const style=effectiveStyles.get(node.parentElement)||effectiveStyles.get(paragraph);
   leaves.push({node,start:offset,end:offset+node.length});
   const lineRects=[...nativeRange(node,0,node.length).getClientRects()].filter(r=>r.width>0);
   const lineBands=lineRects.filter((rect,i)=>!lineRects.slice(0,i).some(other=>
    Math.abs(other.top-rect.top)<edgeTolerance&&Math.abs(other.bottom-rect.bottom)<edgeTolerance));
   const leafRows=new Set();
   for(const {segment,index} of textGraphemes.segment(node.data)){
    if(segment==='\n')continue;
    const rects=[...nativeRange(node,index,index+segment.length).getClientRects()].filter(r=>r.height>0);
    if(rects.length!==1)ambiguousRanges++;
    if(!rects.length)continue;
    const rect=local(rects[0]);
    const start=offset+index, end=start+segment.length;
    const font=measure(style,segment);
    if(!previous||!continuesVisualLine(previous,rect)){
     row={start,end,paragraph,glyphs:[],y:rect.top,fragments:[],decorations:[]};
     rows.push(row);
    }
    const glyph={start,end,rect,baseline:rect.bottom-font.fontBoundingBoxDescent,
     fontAscent:font.fontBoundingBoxAscent,fontDescent:font.fontBoundingBoxDescent,segment,style,node};
    row.glyphs.push(glyph);
    if(rect.right>rect.left)leafRows.add(row);
    row.y=Math.min(row.y,rect.top);
    row.end=end;
    previous=rect;
   }
   if(lineBands.length!==leafRows.size)leafLineDisagreements++;
   offset+=node.length;
  }
  if(rows.length===firstRow){
   const rect=local(paragraph.getBoundingClientRect());
   rows.push({start:offset-paragraph.textContent.length,end:offset-paragraph.textContent.length,paragraph,
    y:rect.top,glyphs:[],fragments:[],decorations:[]});
  }
 }
 return {rows,leaves,ambiguousRanges,leafLineDisagreements};
}

function painterRows(rows,justify){
 for(const row of rows){
  let part,leaf;
  for(const glyph of row.glyphs){
   const {start,end,rect,baseline,segment,style,node}=glyph;
   // A tab or an expanded justify space is an advance, not a shaped word.
   const advance=segment==='\t'||(justify&&segment===' ');
   if(!part||node!==leaf||advance){
    part={text:'',x:rect.left,y:baseline,width:0,start,end,style};
    if(segment!=='\t')row.fragments.push(part);
   }
   part.text+=segment;
   part.end=end;
   part.width=rect.right-part.x;
   if(advance){row.decorations.push(...textDecorationRects(part,style));part=null;}
   else leaf=node;
  }
  for(const part of row.fragments){
   if(!(justify&&part.text===' '))row.decorations.push(...textDecorationRects(part,part.style));
  }
 }
 return {rows};
}

function compare(rows,canonical,composition){
 const positions=new Map(), canonicalIntervals=[],nativeIntervals=[];
 const nativeByOffset=new Map(rows.flatMap(row=>row.glyphs.map(glyph=>[glyph.start,glyph])));
 const expandedSpaces=[];
 for(const [index,row] of canonical.rows.entries()){
  const visible=[];
  const carets=new Map(row.carets?.map(point=>[point.offset,point.x]));
  for(const part of row.fragments){
   if(part.text===' '&&row.justification?.spaces.includes(part.start)){
    const rect=nativeByOffset.get(part.start)?.rect;
    if(rect)expandedSpaces.push({offset:part.start,native:round(rect.right-rect.left),canonical:round(part.width)});
   }
   for(const {segment,index:offset} of textGraphemes.segment(part.text)){
    if(whitespace.test(segment))continue;
    const start=part.start+offset;
    const font=measure(part.style,segment);
    const x=carets.get(start)??((part.logicalX??part.x)+measure(part.style,part.text.slice(0,offset)).width);
    positions.set(start,{x,y:part.y,top:part.y-font.fontBoundingBoxAscent,index});
    visible.push(start);
   }
  }
  canonicalIntervals.push(visible.length?[visible[0],visible.at(-1)]:[]);
 }
 const max={x:0,baselineProxy:0,rangeTop:0}, sameRow={...max};
 let matched=0, differentRow=0;
 const activeRows=new Set(), activeCanonicalRows=new Set();
 const baselineCounts=[];
 for(const [index,row] of rows.entries()){
  const visible=row.glyphs.filter(g=>!whitespace.test(g.segment));
  nativeIntervals.push(visible.length?[visible[0].start,visible.at(-1).start]:[]);
  baselineCounts.push(new Set(visible.map(g=>Math.round(g.baseline))).size);
  for(const glyph of visible){
   const p=positions.get(glyph.start);
   if(composition&&glyph.start>=composition.start&&glyph.end<=composition.end){
    activeRows.add(index);
    if(p)activeCanonicalRows.add(p.index);
   }
   if(!p)continue;
   matched++;
   if(p.index!==index)differentRow++;
   const error={x:Math.abs(p.x-glyph.rect.left),baselineProxy:Math.abs(p.y-glyph.baseline),
    rangeTop:Math.abs(p.top-glyph.rect.top)};
   for(const key of Object.keys(error)){
    max[key]=Math.max(max[key],error[key]);
    if(p.index===index)sameRow[key]=Math.max(sameRow[key],error[key]);
   }
  }
 }
 return {rows:[rows.length,canonical.rows.length],nativeIntervals,canonicalIntervals,matched,differentRow,baselineCounts,
  max:Object.fromEntries(Object.entries(max).map(([k,v])=>[k,round(v)])),
  maxOnSameRow:Object.fromEntries(Object.entries(sameRow).map(([k,v])=>[k,round(v)])),
  composingRows:[activeRows.size,activeCanonicalRows.size],expandedSpaces,
  hiddenSeparators:canonical.rows.flatMap(row=>row.hiddenSeparator?[row.hiddenSeparator]:[]),
  softWraps:canonical.rows.filter(row=>row.softWrap).map(row=>row.end),
 };
}

export function measureNativeFlow(host,value,canonical,composition){
 const start=performance.now();
 const box=host.getBoundingClientRect(), scale=box.width/value.w, selection=getSelection();
 const local=r=>({left:(r.left-box.left)/scale,top:(r.top-box.top)/scale,
  right:(r.right-box.left)/scale,bottom:(r.bottom-box.top)/scale});
 const visible=r=>r.bottom>r.top&&r.left*scale+box.left>=Math.max(box.left,0)-edgeTolerance&&
  r.right*scale+box.left<=Math.min(box.right,innerWidth)+edgeTolerance&&
  r.top*scale+box.top>=Math.max(box.top,0)-edgeTolerance&&
  r.bottom*scale+box.top<=Math.min(box.bottom,innerHeight)+edgeTolerance;
 const {rows,leaves,ambiguousRanges,leafLineDisagreements}=readRows(host,local);
 const hasSelection=selection.rangeCount&&host.contains(selection.focusNode)&&host.contains(selection.anchorNode);
 const liveRects=hasSelection?[...selection.getRangeAt(0).getClientRects()].map(local):[];
 const selectionRects=selection.isCollapsed?[]:liveRects;
 const focusRects=hasSelection?[...nativeRange(selection.focusNode,selection.focusOffset).getClientRects()].map(local):[];
 const caret=liveRects.at(-1);
 const glyphs=rows.flatMap(row=>row.glyphs);
 const softWrapIndex=rows.findIndex((row,index)=>row.paragraph===rows[index+1]?.paragraph);
 const edge=softWrapIndex<0?null:rows[softWrapIndex].glyphs.findLast(g=>!whitespace.test(g.segment));
 const edgeTarget=edge&&{offset:edge.end,x:box.left+(edge.rect.left+edge.rect.right*3)/4*scale,
  y:box.top+(edge.rect.top+edge.rect.bottom)/2*scale};
 const active=composition?glyphs.filter(g=>g.start>=composition.start&&g.end<=composition.end&&!whitespace.test(g.segment)):[];
 const probe=g=>g&&{offset:g.start,end:g.end,rect:g.rect,baselineProxy:round(g.baseline)};
 const rangeSamples={composingFirst:probe(active[0]),composingLast:probe(active.at(-1)),
  softWrapBefore:probe(edge),softWrapAfter:probe(rows[softWrapIndex+1]?.glyphs[0]),
  firstGraphemes:glyphs.slice(0,3).map(probe),
  tabs:glyphs.filter(g=>g.segment==='\t').map(probe),
  hiddenSeparators:canonical.rows.flatMap(row=>row.hiddenSeparator?
   glyphs.filter(g=>g.start>=row.hiddenSeparator.start&&g.end<=row.hiddenSeparator.end).map(probe):[])};
 const rangeMs=round(performance.now()-start);
 const comparison=compare(rows,canonical,composition);
 const projection=painterRows(rows,value.textAlign==='justify');
 return {projection,leaves, summary:{...comparison,rangeMs,geometryMs:round(performance.now()-start),
  scroll:[host.scrollLeft,host.scrollTop,window.scrollX,window.scrollY],scale:round(scale),viewport:[innerWidth,innerHeight],
  scrollExtent:[host.clientWidth,host.scrollWidth,host.clientHeight,host.scrollHeight],
  composingVisible:[active.filter(g=>visible(g.rect)).length,active.length],
  focus:sourceOffset(host,selection.focusNode,selection.focusOffset),
  anchor:sourceOffset(host,selection.anchorNode,selection.anchorOffset),
  caret:hasSelection&&selection.isCollapsed?{rect:caret,visible:!!caret&&visible(caret)}:null,
  selectionRects,focusRects,ambiguousRanges,leafLineDisagreements,edgeTarget,rangeSamples}};
}

export function paintOnWhite(canvas,value,projection){
 canvas.width=value.w;canvas.height=value.h;
 const painter=canvas.getContext('2d');
 painter.fillStyle='#fff';painter.fillRect(0,0,value.w,value.h);
 paintHorizontalTextPass(painter,value,projection,'fill');
 paintHorizontalTextPass(painter,value,projection,'stroke');
 return canvas.toDataURL();
}
