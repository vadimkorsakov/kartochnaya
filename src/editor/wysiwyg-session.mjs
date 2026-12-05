import {applyParagraphListStyle} from '../model/paragraph-style.mjs';
import {richTextSpans, resolveRichTextStyle, richTextFont, retainRichTextSizeBase} from '../render/rich-text-layout.mjs';
import {replaceText, applyTextStyle, applyBaselineShift, applyTextCase} from '../model/rich-text.mjs';
import {displayToSource, sourceToDisplay, textCaseIntervalAt, textGraphemes} from '../model/text-case.mjs';
import {recordInlineHistory, moveInlineHistory} from '../model/inline-text-history.mjs';
import {paintHorizontalTextPass, hasHorizontalTextStroke} from '../render/text-stroke.mjs';

const ctx = document.createElement('canvas').getContext('2d');
const needsCanvasInk = projection => hasHorizontalTextStroke(projection)||projection.rows.some(row=>row.marker||row.decorations.some(d=>d.advanced)||row.fragments.some(p=>p.style.fillOpacity!==100));
function lineHeight(style) {
 ctx.font=richTextFont(style);const m=ctx.measureText('Mg');
 if(!Number.isFinite(m.fontBoundingBoxAscent)||!Number.isFinite(m.fontBoundingBoxDescent)||!(m.width>0))throw Error('Font metrics unavailable');
 return Math.max(style.fontSize*style.lineHeight,m.fontBoundingBoxAscent+m.fontBoundingBoxDescent)+'px';
}
// CSS inline baselines need not equal Canvas fontBoundingBox baselines.
// Measure the actual inline baseline before positioning any editable glyphs.
function unifiedDOMOffset(base, projection, text, offsets) {
 const sample=text.split('\n')[0]||'Mg';
 // Color/alpha previews do not change the CSS baseline. Keep the text in the
 // key too: fallback glyphs can use different font metrics within one family.
 const key=JSON.stringify([richTextFont(base),base.letterSpacing,projection.height,projection.baseline,sample]);
 if(offsets.has(key))return offsets.get(key);
 const probe=document.createElement('div'),baseline=document.createElement('span');
 Object.assign(probe.style,{position:'fixed',left:'-100000px',top:'0',visibility:'hidden',padding:'0',margin:'0',border:'0',font:richTextFont(base),fontKerning:'normal',lineHeight:projection.height+'px',letterSpacing:base.letterSpacing+'px',whiteSpace:'break-spaces',width:'max-content'});
 baseline.style.cssText='display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline;line-height:0';
 probe.append(document.createTextNode(sample),baseline);document.body.append(probe);
 try {
  const offset=projection.baseline-(baseline.getBoundingClientRect().bottom-probe.getBoundingClientRect().top);
  if(offsets.size>=512)offsets.clear();
  offsets.set(key,offset);return offset;
 }
 finally {probe.remove();}
}
// Justify shares the desktop default; the explicit opt-out is URL-only.
export function justifyWysiwygEnabled() {
 const params=new URLSearchParams(location.search);
 return params.get('experimentalTextWysiwyg')!=='0'&&params.get('experimentalJustifyWysiwyg')!=='0';
}

export function eligibleWysiwyg(e, locked=false, available=()=>true, compatible=()=>false) {
 if(e.textAlign==='justify'&&!justifyWysiwygEnabled())return false;
 // Rich inline editing is the desktop default. The explicit =0 switch is
 // retained only for diagnosis and for fallback-focused regression tests.
 // A previous opt-in gate left normal users on plain textarea, making range
 // color/font/size changes invisible until the editor was closed.
 if(new URLSearchParams(location.search).get('experimentalTextWysiwyg')==='0'||matchMedia('(max-width:760px), (pointer:coarse)').matches||/Android|iPhone|iPad|AppleWebKit(?!.*(?:Chrome|Chromium|Edg))/i.test(navigator.userAgent))return false;
 if(locked||e.type!=='text'||(e.textMode&&e.textMode!=='horizontal')||e.rotation||e.textPathId||e.mobileArcRadius||e.text.includes('\r')||(e.textAlign&&!['left','center','right','justify'].includes(e.textAlign))||(e.verticalAlign&&!['top','middle','bottom'].includes(e.verticalAlign)))return false;
 if((e.fillType&&e.fillType!=='solid')||e.maskSrc||e.mask||e.layerMaskSrc||e.clipped||(e.effects||[]).some(f=>f.enabled!==false)||e.flipX||e.flipY||(e.blendMode&&!['normal','source-over'].includes(e.blendMode))||(e.opacity??100)!==100)return false;
 // Supported paint semantics apply equally to plain and sparse-rich text.
 // Geometry is supplied by the shared row layout, never a CSS parity guess.
 if(!compatible(e))return false;
 try {return [resolveRichTextStyle(e),...richTextSpans(e).map(p=>p.style)].every(s=>available(s.fontFamily)&&document.fonts.check(richTextFont(s))&&!!lineHeight(s));}catch{return false;}
}

// Canonical layer + the editor's existing session history own all confirmed data.
// Unknown DOM remains on screen until explicit recovery; it is never persisted.
export function createWysiwygSession({host, element, history, onChange, onFallback, onRecovery, available=()=>true, compatible=()=>false, layout=()=>null, fit=()=>false, viewport=()=>({width:Infinity,height:Infinity}), nativeTransactions=false, nativeParagraphs}) {
 let layer=element, composing=false, fallback=null, pasteText=null, confirmedHTML, confirmedSource, caseProjection=null, inactive=false;
 const safe={phase:'confirmed', deferred:false};
 let nativeEdit=null, nativeTimer, recoverySelection=null;
 let savedSelection=null, savedAffinity=null, projectedRows=null, preview=null, verticalX=null;
 const abort=new AbortController(), listen=(name,fn)=>host.addEventListener(name,fn,{signal:abort.signal});
 const baselineOffsets=new Map();
 let nativeBoundaries=new WeakMap();
 for(const type of ['loadingdone','loadingerror'])document.fonts.addEventListener(type,()=>baselineOffsets.clear(),{signal:abort.signal});
 const overlay=document.createElement('canvas');overlay.dataset.textStrokeOverlay='';overlay.setAttribute('aria-hidden','true');
 Object.assign(overlay.style,{position:'absolute',pointerEvents:'none',transformOrigin:'0 0',zIndex:'7',display:'none'});
 host.after(overlay);
 let density=1,overlayKey=null,decorationProjection=null;
 function decorationBackgrounds(node,row,canvasInk){
  Object.assign(node.style,{
   backgroundImage:canvasInk?'':row.decorations.map(r=>`linear-gradient(${r.color}, ${r.color})`).join(','),
   backgroundPosition:row.decorations.map(r=>`${r.x}px ${r.y-row.y}px`).join(','),
   backgroundSize:row.decorations.map(r=>`${r.width}px ${r.height}px`).join(','),backgroundRepeat:'no-repeat',
  });
 }
 function syncDecorationProjection(){
  const value=preview?.draft||layer;
  if(decorationProjection?.value!==value)decorationProjection={value,layout:layout(value)};
  const projection=decorationProjection.layout;
  if(!needsCanvasInk(projection)){
   [...host.querySelectorAll('[data-wysiwyg-row]')].forEach((node,i)=>decorationBackgrounds(node,projection.rows[i],false));
   confirmedHTML=host.innerHTML;
  }
  syncOverlay();
 }
 function releaseOverlay(){overlay.remove();overlay.width=overlay.height=1;host.classList.remove('wysiwyg-canvas-ink');}
 function syncOverlay(nextDensity=density){
  density=nextDensity;
  if(nativeParagraphs)return;
  if(inactive||fallback||composing){overlay.style.display='none';host.classList.remove('wysiwyg-canvas-ink');return;}
  const inkLayer=preview?.draft||layer;
  const projection=decorationProjection?.value===inkLayer?decorationProjection.layout:layout(inkLayer),active=needsCanvasInk(projection);
  host.classList.toggle('wysiwyg-canvas-ink',active);overlay.style.display=active?'block':'none';
  if(!active)return;
  const frame=viewport();
  // Match the main Canvas's complete raster and CSS box. A cropped Canvas with
  // a CSS scale/translation gets a different compositor sampling phase in
  // Gecko at fractional zoom, even when its backing pixels are identical.
  const matrix=new DOMMatrix(host.style.transform||undefined);
  overlay.style.left=((parseFloat(host.style.left)||0)-(layer.x||0)*matrix.a)+'px';overlay.style.top=((parseFloat(host.style.top)||0)-(layer.y||0)*matrix.d)+'px';
  overlay.style.transform='none';
  const width=Number.isFinite(frame.width)?frame.width:layer.w,height=Number.isFinite(frame.height)?frame.height:layer.h;
  overlay.style.width=width*matrix.a+'px';overlay.style.height=height*matrix.d+'px';
  const key=JSON.stringify([inkLayer,density,width,height]);if(key===overlayKey)return;overlayKey=key;
  overlay.width=Math.max(1,Math.round(width*density));overlay.height=Math.max(1,Math.round(height*density));
  const c=overlay.getContext('2d');c.setTransform(density,0,0,density,0,0);
  c.translate((layer.x||0)+layer.w/2,(layer.y||0)+layer.h/2);c.translate(-layer.w/2,-layer.h/2);
  paintHorizontalTextPass(c,inkLayer,projection,'fill');paintHorizontalTextPass(c,inkLayer,projection,'stroke');
 }
 function selectionInside(){const s=getSelection();return host.contains(s.anchorNode)&&host.contains(s.focusNode);}
 function stop(reason){clearPointerGesture();clearTimeout(nativeTimer);recoverySelection=nativeEdit?.selection??recoverySelection;nativeEdit=null;pasteText=null;fallback=reason;safe.phase='recovery-required';syncOverlay();if(!inactive)onRecovery(reason);}
 function installProjection(value,selection,affinity,draft,hadFocus,display){
  if(!draft){
   const next=structuredClone(value);
   for(const key of Object.keys(element))delete element[key];Object.assign(element,next);layer=element;
  }
  confirmedSource=layer.text;caseProjection=display||null;confirmedHTML=host.innerHTML;
  syncOverlay();
  // setBaseAndExtent can focus contenteditable and blur a panel input.
  savedSelection={...selection};savedAffinity=affinity;
  if(hadFocus){
   if(document.activeElement!==host)host.focus({preventScroll:true});
   restoreSavedSelection();
  }
 }
 function project(value,selection,affinity=null,{draft=false}={}){pointerEpoch++;clearPointerGesture();selectingWithPointer=false;
  verticalX=null;
  // Probe measurements also attach temporary DOM nodes. Capture the owner
  // before any measurement, not just before replaceChildren: the browser can
  // reset its contenteditable Range while those probes are attached.
  const hadFocus=document.activeElement===host;
  if(selection?.start!==undefined)selection={anchor:selection.direction==='backward'?selection.end:selection.start,focus:selection.direction==='backward'?selection.start:selection.end};
  // Prepare every metric and node before touching the canonical layer or DOM.
  const base=resolveRichTextStyle(value),spans=richTextSpans(value);
  const styles=[base,...spans.map(p=>p.style)];
  for(const style of styles)if(!available(style.fontFamily)||!document.fonts.check(richTextFont(style)))throw Error('Font unavailable');
  const heights=styles.map(style=>lineHeight(style));
  // Canvas owns wrapping, per-row ascent/descent and fragment advances.
  // Position editable display spans at those coordinates; CSS never reflows
  // them. Soft wraps add no characters. A hard LF lives in its preceding row.
  const projection=layout(value);
  if(!projection?.rows?.length)throw Error('Text layout unavailable');
  // The isolated native-transaction lab can supply a source-only paragraph
  // projection. Model, validation, history and recovery stay in this session.
  if(nativeParagraphs){
   if(!nativeTransactions||(projection.caseProjection&&projection.caseProjection.text!==value.text))throw Error('Native paragraphs require a source projection');
   const nodes=nativeParagraphs(value,base,spans);
   if(nodes.map(node=>node.textContent).join('')!==value.text)throw Error('Incomplete native paragraph projection');
   if(nodes.length!==host.childNodes.length||nodes.some((node,i)=>!node.isEqualNode(host.childNodes[i])))host.replaceChildren(...nodes);
   projectedRows=projection.rows;
   installProjection(value,selection,null,draft,hadFocus,null);
   return;
  }
  const canvasInk=needsCanvasInk(projection);
  const nodes=[],boundaries=new WeakMap();
  const display=projection.caseProjection;
  const atomicHits=display?.intervals.filter(p=>p.atomic||p.displayEnd-p.displayStart!==p.sourceEnd-p.sourceStart) || [];
  let sourceEnd=0, atomicHit=0;
  for(const [rowIndex,row] of projection.rows.entries()){
   const rowNode=document.createElement('span');rowNode.dataset.wysiwygRow='';
   Object.assign(rowNode.style,{position:'absolute',display:'inline-block',left:'0px',top:row.y+'px',height:row.height+'px',whiteSpace:'pre',fontSize:'0px',lineHeight:'0px'});
   // CSS backgrounds contain no DOM nodes or characters, so native Selection,
   // UTF-16 indexing and confirmedHTML validation keep their existing contract.
   rowNode.style.width=value.w+'px';
   decorationBackgrounds(rowNode,row,canvasInk);
   nodes.push(rowNode);let advance=0;
   const parts=row.fragments.length?row.fragments:[{text:'',style:row.emptyStyle||base,x:row.x}];
   for(let i=0;i<parts.length;i++){
    const part=parts[i],span=document.createElement('span');span.dataset.wysiwygFragment='';
    const before=i>0&&parts[i-1].y!==part.y,after=i+1<parts.length&&parts[i+1].y!==part.y;
    const start=part.start??row.start,end=part.end??row.start;
    const displayStart=display?sourceToDisplay(display,start):start;
    const atomicIntervals=[];
    if(display){
     if(start!==sourceEnd||end<start||display.text.slice(displayStart,sourceToDisplay(display,end))!==part.text)throw Error('Invalid text projection coverage');
     sourceEnd=end;
     while(atomicHits[atomicHit]?.sourceStart<end)atomicIntervals.push(atomicHits[atomicHit++]);
    }
    if(before||after||atomicIntervals.length)boundaries.set(span,{part,rowIndex,before,after,displayStart,atomicIntervals});
    const offset=unifiedDOMOffset(part.style,{height:row.height,baseline:(part.y??row.baseline)-row.y},part.text,baselineOffsets);
    span.append(document.createTextNode(part.text));
    // Source newlines live with their preceding row, including empty rows.
    if(i===parts.length-1&&row.nextStart>row.end){
     span.firstChild.data+=value.text.slice(row.end,row.nextStart);
     sourceEnd=row.nextStart;
    }
    Object.assign(span.style,{position:'relative',display:'inline-block',verticalAlign:'top',marginLeft:part.x-advance+'px',top:offset+'px',height:row.height+'px',
     font:richTextFont(part.style),fontKerning:'normal',lineHeight:row.height+'px',letterSpacing:part.style.letterSpacing+'px',
     color:part.style.textColor,whiteSpace:'pre',overflowWrap:'normal'});
    if(value.autoFontSize&&/^\t+$/u.test(part.text))span.style.tabSize=Math.max(0,part.width/part.text.length)+'px';
    span.style.setProperty('--wysiwyg-ink',part.style.textColor);
    rowNode.append(span);ctx.font=richTextFont(part.style);ctx.letterSpacing=part.style.letterSpacing+'px';ctx.fontKerning='normal';const naturalWidth=ctx.measureText(part.text).width;
    const expanded=part.text===' '&&row.justification?.spaces.includes(part.start);
    if(expanded)span.style.wordSpacing=(part.width-naturalWidth)+'px';
    advance=part.x+(expanded||span.style.tabSize?part.width:naturalWidth);
   }
   if(row.hiddenSeparator){
    const {start,end}=row.hiddenSeparator;
    if(display&&start!==sourceEnd)throw Error('Invalid separator projection coverage');
    const separator=document.createElement('span'), last=row.fragments.at(-1);
    const left=(last.logicalX??last.x)+last.width;
    const top=unifiedDOMOffset(last.style,{height:row.height,baseline:last.y-row.y},last.text,baselineOffsets);
    separator.dataset.wysiwygSeparator='';
    separator.append(document.createTextNode(display?
     display.text.slice(sourceToDisplay(display,start),sourceToDisplay(display,end)):value.text.slice(start,end)));
    ctx.font=richTextFont(last.style);ctx.letterSpacing='0px';ctx.fontKerning='normal';
    Object.assign(separator.style,{position:'absolute',left:left+'px',top:top+'px',width:'0px',
     font:richTextFont(last.style),fontKerning:'normal',lineHeight:row.height+'px',letterSpacing:'0px',
     wordSpacing:-ctx.measureText(' ').width+'px',whiteSpace:'pre',color:'transparent'});
    rowNode.append(separator);
    sourceEnd=end;
   }
  }
  if(display&&sourceEnd!==value.text.length)throw Error('Incomplete text projection coverage');
  decorationProjection=null;
  // The browser can blur contenteditable while replaceChildren invalidates
  // its current Range, particularly when a trailing LF gains a caret sentinel.
  // Capture ownership BEFORE the DOM change and restore it only for a session
  // that already owned focus. Inspector/color fields must keep their focus.
  Object.assign(host.style,{font:richTextFont(base),fontKerning:'normal',lineHeight:heights[0],letterSpacing:base.letterSpacing+'px'});
  projectedRows=projection.rows;nativeBoundaries=boundaries;
  host.replaceChildren(...nodes);
  if(!host.childNodes.length)host.append(document.createTextNode(''));
  if(!value.text||value.text.endsWith('\n')){const br=document.createElement('br');br.dataset.caretSentinel='';nodes.at(-1).lastChild.append(br);}
  if(display||projection.paragraphs||value.autoFontSize){
   // Inline boxes preserve native caret affinity. Correct subpixel
   // accumulation across the independently rounded margins of long rows.
   const positions=nodes.flatMap((node,i)=>{
    const box=node.getBoundingClientRect(), scale=box.width/value.w;
    if(!(scale>0))return [];
    return Array.from(node.querySelectorAll('[data-wysiwyg-fragment]'),(span,j)=>{
     const actual=(span.getBoundingClientRect().left-box.left)/scale;
     return {span,offset:(projection.rows[i].fragments[j]?.x??projection.rows[i].x)-actual};
    });
   });
   for(const {span,offset} of positions){
    // Quantize the new auto-fit correction to CSS layout subpixels, so a
    // focus/paint-only change cannot perturb geometry by floating-point noise.
    const correction=value.autoFontSize?Math.round(offset*64)/64:offset;
    if(Math.abs(correction)>=1/64)span.style.left=correction+'px';
   }
  }
  installProjection(value,selection,affinity,draft,hadFocus,display);
 }
 function matchesProjection(){return layer.text===confirmedSource&&host.innerHTML===confirmedHTML&&readText()===(caseProjection?.text??confirmedSource);}
 function clean(){try{return !composing&&!fallback&&!safe.deferred&&matchesProjection();}catch{return false;}}
 const caret=c=>({start:Math.min(c.anchor,c.focus),end:Math.max(c.anchor,c.focus),direction:c.anchor>c.focus?'backward':'forward'});
 function commit(value,before,after,action='input'){
  // Fit the next snapshot before history and DOM are committed: all renderers
  // and Undo/Redo must use the same canonical fontSize.
  if(value.autoFontSize)fit(value);
  const origin=structuredClone(layer);
  try{project(value,after);}
  catch(error){
   if(nativeTransactions){
    for(const key of Object.keys(element))delete element[key];
    Object.assign(element,origin);
   }
   throw error;
  }
  recordInlineHistory(history,origin,caret(before));
  const previousIndex=history.index;
  recordInlineHistory(history,value,caret(after));
  // A confirmed input is distinct while editing, but adjacent inputs can be
  // grouped into one document-history step when the session closes.
  if(history.index!==previousIndex)history.states[history.index].action=action;
  if(action==='native-input')clearNativeEdit();
  onChange();
 }
 function travel(direction){if(nativeTransactions&&(composing||nativeEdit))return;finishPreview();if(!clean()){stop('История недоступна до восстановления ввода');return;}const previousIndex=history.index,state=moveInlineHistory(history,direction);if(state){try{project(state.element,state.caret);onChange();}catch{history.index=previousIndex;stop('Шрифт или проекция недоступны для истории');}}}
 function requestFallback(reason){
  if(nativeTransactions&&(composing||nativeEdit))return false;
  if(!clean()){stop('Нужно восстановить подтверждённый ввод');return false;}
  finishPreview();
  let selection;try{selection=rememberSelection();}catch{stop('Не удалось сохранить выделение');return false;}
  onFallback(selection,reason);return true;
 }
 function cancelStyleDraft(){
  if(!preview?.draft)return;
  const previous=preview;
  preview=null;decorationProjection=null;
  if(previous.paragraphGeometry&&clean()){
   let selection=previous.selection;
   try{selection=rememberSelection();}catch{}
   try{project(layer,selection,savedAffinity);}catch{stop('Не удалось восстановить подтверждённый текст');}
   return;
  }
  if(clean())syncDecorationProjection();
 }
 function finishPreview(){
  if(!preview)return;
  if(preview.draft){cancelStyleDraft();return;}
  const previousIndex=history.index;
  recordInlineHistory(history,layer,caret(preview.selection));
  // Only a completed, non-no-op style preview becomes a separate action.
  if(history.index!==previousIndex)history.states[history.index].action='style';
  preview=null;onChange();
 }
 function applyUnderlineStyle(next,{key,selection,final}){
  if(!clean()||inactive||safe.phase!=='confirmed')return false;
  let current;
  try{current=rememberSelection();}catch{return false;}
  if(current.anchor!==selection.anchor||current.focus!==selection.focus)return false;
  if(preview&&(preview.key!==key||!preview.draft))finishPreview();
  if(JSON.stringify(next)===JSON.stringify(layer)){cancelStyleDraft();return true;}
  const projection=JSON.stringify(next)===JSON.stringify(preview?.draft)?decorationProjection?.layout:layout(next);
  if(!projection?.rows) return false;
  if(!final){
   preview={draft:next,key,selection};
   decorationProjection={value:next,layout:projection};
   syncDecorationProjection();
   return true;
  }
  preview=null;
  recordInlineHistory(history,layer,caret(selection));
  Object.assign(layer,next);
  if(!next.textRuns)delete layer.textRuns;
  if(!next.underlineDetails)delete layer.underlineDetails;
  const previousIndex=history.index;
  recordInlineHistory(history,layer,caret(selection));
  if(history.index!==previousIndex)history.states[history.index].action='style';
  decorationProjection={value:layer,layout:projection};
  syncDecorationProjection();onChange();
  return true;
 }
 function applyParagraphProjection(next,{key,selection,final,geometry}){
  if(!clean()||inactive||safe.phase!=='confirmed')return false;
  let current;
  try{current=rememberSelection();}catch{return false;}
  if(current.anchor!==selection.anchor||current.focus!==selection.focus)return false;
  if(preview&&(preview.key!==key||!preview.draft))finishPreview();
  if(!compatible(next))return false;
  const pending=preview;
  if(!final){
   preview={draft:next,key,selection,paragraph:true,paragraphGeometry:geometry};
   try{
    if(geometry)project(next,selection,savedAffinity,{draft:true});
    else syncDecorationProjection();
   }catch{preview=pending;return false;}
   return true;
  }
  const previous=structuredClone(layer),range=caret(selection);
  preview=null;
  if(geometry){
   try{project(next,selection,savedAffinity);}catch{preview=pending;return false;}
  }else{
   // The editable HTML contains text only. Paint changes update its overlay.
   if(next.paragraphRuns)layer.paragraphRuns=next.paragraphRuns;
   else delete layer.paragraphRuns;
   decorationProjection=null;
   syncDecorationProjection();
  }
  recordInlineHistory(history,previous,range);
  recordInlineHistory(history,layer,range);
  history.states[history.index].action='style';
  onChange();return true;
 }
 function applyStyle(patch,{key,final=false,range=true}={}){
  if(nativeTransactions&&(composing||nativeEdit))return false;
  if(!clean()||safe.phase!=='confirmed'||inactive){stop('Нужно восстановить подтверждённый ввод');return true;}
  let selection;try{selection=rememberSelection();}catch{return false;}
  if(range&&selection.anchor===selection.focus)return false;
  if(preview&&(preview.key!==key||preview.selection.anchor!==selection.anchor||preview.selection.focus!==selection.focus))finishPreview();
  const origin=preview?.element||structuredClone(layer);
  if(!compatible(origin))return false;
  let next=range?applyTextStyle(origin,Math.min(selection.anchor,selection.focus),Math.max(selection.anchor,selection.focus),patch):structuredClone(origin);
  const preserveSize=['textAlign','verticalAlign','typography'].includes(key);
  if(!range){
   if(['underline','strikethrough'].includes(key))next=applyTextStyle(next,0,next.text.length,{[key]:null});
   if(!preserveSize)retainRichTextSizeBase(next);Object.assign(next,patch);
  }
  if(key==='fontSize')next.autoFontSize=false;
  // Alignment and typography settings leave the saved size and run-size
  // base available for reversal. displaySample guards projected ink overflow.
  if(!preserveSize)retainRichTextSizeBase(next);
  if(!preserveSize&&next.autoFontSize&&!['underline','strikethrough','strokeWidth','stroke','fillOpacity','strokeOpacity','strokeStyle'].includes(key))fit(next,{preserveSizeBase:true});
  if(!compatible(next))return false;
  // project preflights fonts and metrics; a failure leaves layer/history intact.
  try{project(next,selection,key==='typography'?savedAffinity:null);}catch{return false;}
  if(!preview){recordInlineHistory(history,origin,caret(selection));preview={key,element:origin,selection};}
  if(final)finishPreview();else onChange();
  return true;
 }
 // Positioned row/fragment boxes introduce duplicate native caret stops and
// browser-dependent vertical affinity. Navigate canonical grapheme offsets
// and shared visual rows; native Selection still paints and owns the caret.
const applyRangeStyle=(patch,options)=>applyStyle(patch,options);
const applyLayerStyle=(patch,options)=>applyStyle(patch,{...options,range:false});
const graphemes=textGraphemes;
const sourceBoundaries=()=>[...(caseProjection?.intervals.map(part=>part.sourceStart) ??
 Array.from(graphemes.segment(layer.text),part=>part.index)),layer.text.length];
function changeGraphemeStyle(apply,value){
 if(!clean()||safe.phase!=='confirmed'||inactive||!compatible(layer))return false;
 let selection;try{selection=rememberSelection();}catch{return false;}
 const range=caret(selection);
 const clusters=graphemes.segment(layer.text);
 if([range.start,range.end].some(i=>i!==layer.text.length&&clusters.containing(i)?.index!==i))return false;
 const next=apply(layer,value,range.start===range.end?null:range);
 if(next===layer)return false;
 if(next.autoFontSize)fit(next,{preserveSizeBase:true});
 if(!compatible(next))return false;
 finishPreview();
 const previous=structuredClone(layer);
 try{project(next,selection,savedAffinity);}catch{return false;}
 recordInlineHistory(history,previous,range);
 recordInlineHistory(history,next,range);
 history.states[history.index].action='style';
 onChange();return true;
}

// Correct native clicks at expanded spaces and shared offsets between glyphs
// on different baselines. The editable nodes and native Selection own the caret.
let pointerEpoch=0,pointerGesture=null,listDrag=null,selectingWithPointer=false,pointerRefocus=false;
const clearPointerGesture=()=>{const p=pointerGesture;pointerGesture=null;listDrag=null;if(p?.task!==undefined)clearTimeout(p.task);};
// Register for the session lifetime. Each projection invalidates pending clicks.
{
 const doc=host.ownerDocument;
 const watch=(target,type,handler,capture=false)=>target.addEventListener(type,handler,{capture,signal:abort.signal});
 function stretchedHit(clientX,clientY){
  if(layer.textAlign!=='justify'||inactive||fallback||composing||safe.phase!=='confirmed'||!clean())return null;
  const rect=host.getBoundingClientRect(),css=getComputedStyle(host),matrix=new DOMMatrix(css.transform==='none'?undefined:css.transform);
  if(matrix.b||matrix.c||matrix.a<=0||matrix.d<=0)return null;
  const sx=rect.width/parseFloat(css.width),sy=rect.height/parseFloat(css.height);
  if(!(sx>0&&sy>0))return null;
  const x=(clientX-rect.left)/sx,y=(clientY-rect.top)/sy,projection=layout(layer);
  const key=JSON.stringify([layer,[rect.x,rect.y,rect.width,rect.height],projection.rows.map(r=>[r.start,r.end,r.y,r.height,r.carets,r.justification])]);
  for(const [rowIndex,row] of projection.rows.entries()){
   if(y<row.y||y>=row.y+row.height||!(row.justification?.extraPerSpace>0))continue;
   for(const start of row.justification.spaces){
    if(layer.text[start]!==' ')continue;
    const before=row.carets.find(p=>p.offset===start),after=row.carets.find(p=>p.offset===start+1);
    if(!before||!after||!(after.x>before.x)||x<before.x||x>after.x)continue;
    return {rowIndex,start,end:start+1,target:x<=(before.x+after.x)/2?start:start+1,key,x,before:before.x,after:after.x};
   }
  }
  return null;
 }
 function pointerHit(x,y,target){
  const space=stretchedHit(x,y);if(space)return space;
  const span=target.closest('[data-wysiwyg-fragment]'),boundary=nativeBoundaries.get(span);
  if(!boundary||inactive||safe.phase!=='confirmed'||!clean())return null;
  const {part}=boundary,node=span.firstChild;
  const range=doc.createRange();
  for(const interval of boundary.atomicIntervals){
   range.setStart(node,interval.displayStart-boundary.displayStart);range.setEnd(node,interval.displayEnd-boundary.displayStart);
   const rect=range.getBoundingClientRect();
   if(x>rect.left&&x<rect.right&&y>=rect.top&&y<=rect.bottom){
    return {...boundary,node,start:interval.sourceStart,key:interval,interval,
     target:x<=(rect.left+rect.right)/2?interval.sourceStart:interval.sourceEnd};
   }
  }
  if(!boundary.before&&!boundary.after)return null;
  range.setStart(node,0);range.setEnd(node,part.text.length);
  const rect=range.getBoundingClientRect();
  if(x<rect.left||x>rect.right||y<rect.top||y>rect.bottom)return null;
  return {...boundary,node,start:part.start,key:node};
 }
 function listHit(clientX,clientY){
  const nodes=host.children;
  for(const [i,row] of projectedRows.entries()){
   if(!row.marker)continue;
   const box=nodes[i].getBoundingClientRect();
   if(row.spacingBefore&&clientX>=box.left&&clientX<box.right){
    const gap=row.spacingBefore*box.height/row.height;
    if(clientY>=box.top-gap&&clientY<box.top){
     return clientY<box.top-gap/2?{offset:projectedRows[i-1].end,index:i-1}:{offset:row.start,index:i};
    }
   }
   if(clientY<box.top||clientY>=box.bottom)continue;
   const x=(clientX-box.left)*layer.w/box.width;
   if(x>=row.marker.columnX&&x<row.x)return {offset:row.start,index:i};
  }
  return null;
 }
 function dragFromList(event){
  const drag=listDrag;
  if(!drag||event.pointerId!==drag.id)return;
  const hit=listHit(event.clientX,event.clientY);
  if(hit){setSelection(drag.anchor,hit.offset,hit.index,drag.rowIndex);return;}
  const native=doc.caretPositionFromPoint?.(event.clientX,event.clientY) ?? doc.caretRangeFromPoint?.(event.clientX,event.clientY);
  const node=native?.offsetNode ?? native?.startContainer;
  if(!node||!host.contains(node))return;
  try{
   const offset=domPointToDisplay(index(),node,native.offset ?? native.startOffset);
   const source=caseProjection?displayToSource(caseProjection,offset,offset>sourceToDisplay(caseProjection,drag.anchor)):offset;
   const focus=source===layer.text.length?source:graphemes.segment(layer.text).containing(source)?.index??source;
   const row=Array.prototype.indexOf.call(host.children,node.parentElement.closest('[data-wysiwyg-row]'));
   setSelection(drag.anchor,focus,row<0?null:row,drag.rowIndex);
  }catch{}
 }
 listen('pointerdown',event=>{
  clearPointerGesture();
  // A real click chooses a NEW caret. In Firefox the host can gain focus
  // after hit-testing; restoring the previously saved range would undo it.
  // Programmatic and keyboard focus still restore the saved selection.
  pointerRefocus=event.isTrusted&&(nativeParagraphs||event.pointerType==='mouse')&&event.isPrimary&&event.button===0;
  if(nativeParagraphs)return;
  if(!event.isTrusted||event.pointerType!=='mouse'||!event.isPrimary||event.button!==0||event.altKey||event.ctrlKey||event.metaKey)return;
  const list=layer.paragraphRuns?.length&&clean()&&listHit(event.clientX,event.clientY);
  if(list){
   const anchor=event.shiftKey&&selectionInside()?readSelection().anchor:list.offset;
   event.preventDefault();
   host.focus({preventScroll:true});
   const anchorRow=anchor===list.offset?list.index:null;
   setSelection(anchor,list.offset,list.index,anchorRow);
   listDrag={id:event.pointerId,anchor,rowIndex:anchorRow};
   return;
  }
  selectingWithPointer=!!caseProjection;
  const hit=pointerHit(event.clientX,event.clientY,event.target);if(!hit)return;
  let anchor=null,anchorNode=null,anchorOffset=null;
  if(event.shiftKey){try{if(document.activeElement!==host||!selectionInside())return;anchor=readSelection().anchor;anchorNode=getSelection().anchorNode;anchorOffset=getSelection().anchorOffset}catch{return}}
  pointerGesture={id:event.pointerId,x:event.clientX,y:event.clientY,epoch:pointerEpoch,key:hit.key,start:hit.start,rowIndex:hit.rowIndex,anchor,anchorNode,anchorOffset,shift:event.shiftKey,up:false};
 });
 watch(doc,'pointerdown',event=>{if(!host.contains(event.target))clearPointerGesture()},true);
 watch(doc,'pointermove',event=>{dragFromList(event);const p=pointerGesture;if(p&&!p.clicked&&p.id===event.pointerId&&(event.clientX!==p.x||event.clientY!==p.y))clearPointerGesture()},true);
 watch(doc,'pointerup',event=>{
  pointerRefocus=false;
  if(listDrag?.id===event.pointerId){dragFromList(event);listDrag=null;}
  if(selectingWithPointer){
   selectingWithPointer=false;
   if(!pointerGesture)queueMicrotask(normalizeNativeSelection);
  }
  const p=pointerGesture;if(!p||p.id!==event.pointerId)return;
  if(!host.contains(event.target)||event.clientX!==p.x||event.clientY!==p.y){clearPointerGesture();return}
  p.up=true;
 },true);
 watch(doc,'pointercancel',()=>{pointerRefocus=false;selectingWithPointer=false;clearPointerGesture();normalizeNativeSelection()},true);
 listen('dragstart',clearPointerGesture);
 listen('focusout',()=>{selectingWithPointer=false;clearPointerGesture()});
 watch(window,'blur',()=>{selectingWithPointer=false;clearPointerGesture()});
 listen('compositionstart',clearPointerGesture);
 function flushBeforeInput(event){
  if(event.isComposing||event.keyCode===229||composing){clearPointerGesture();return}
  if(pointerGesture?.clicked)applyClick();else clearPointerGesture();
 }
 listen('keydown',flushBeforeInput);
 listen('beforeinput',flushBeforeInput);
 watch(doc,'selectionchange',event=>{
  if(event.isTrusted&&pointerGesture?.clicked)applyClick();
  if(!selectingWithPointer&&!pointerGesture)normalizeNativeSelection();
 });
 function normalizeNativeSelection(){
  if(!caseProjection||document.activeElement!==host||!selectionInside()||!clean())return;
  try{readSelection(true)}catch{}
 }
 function applyClick(){
  const p=pointerGesture;if(!p?.clicked)return;
  pointerGesture=null;if(p.task!==undefined)clearTimeout(p.task);
  const hit=pointerHit(p.cx,p.cy,p.target);
  if(document.activeElement!==host||!hit||p.epoch!==pointerEpoch||p.key!==hit.key||p.start!==hit.start||p.rowIndex!==hit.rowIndex){return}
  let native;try{native=readSelection()}catch{return}
  if(!p.shift&&native.anchor!==native.focus){return}
  if(p.shift&&!host.contains(p.anchorNode)){return}
  if(hit.interval){
   const {interval,node,displayStart}=hit;
   const target=p.shift?(p.anchor>=interval.sourceEnd?interval.sourceStart:interval.sourceEnd):hit.target;
   const offset=sourceToDisplay(caseProjection,target)-displayStart;
   getSelection().setBaseAndExtent(p.shift?p.anchorNode:node,p.shift?p.anchorOffset:offset,node,offset);
   saveNativeSelection();return;
  }
  if(hit.node){
   // Chromium can pick the correct UTF-16 offset inside the clicked fragment
   // while placing its native caret in the adjacent fragment at that offset.
   const {part,node,displayStart}=hit,selection=getSelection(),offset=(caseProjection?sourceToDisplay(caseProjection,native.focus):native.focus)-displayStart;
   if(!(hit.before&&native.focus===part.start||hit.after&&native.focus===part.end))return;
   if(selection.focusNode!==node||selection.focusOffset!==offset){
    selection.setBaseAndExtent(p.shift?p.anchorNode:node,p.shift?p.anchorOffset:offset,node,offset);
    saveNativeSelection();
   }
   return;
  }
  const anchor=p.shift?p.anchor:hit.target;
  const sameAnchor=!p.shift||(getSelection().anchorNode===p.anchorNode&&getSelection().anchorOffset===p.anchorOffset);
  if(native.anchor===anchor&&native.focus===hit.target&&sameAnchor){return}
  setSelection(anchor,hit.target,hit.rowIndex);
  if(p.shift){const s=getSelection();s.setBaseAndExtent(p.anchorNode,p.anchorOffset,s.focusNode,s.focusOffset)}
 }
 listen('click',event=>{
  const p=pointerGesture;
  if(!p)return;
  if(!p.up||!event.isTrusted||event.button!==0||event.detail!==1||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey!==p.shift||document.activeElement!==host){clearPointerGesture();return}
  const hit=pointerHit(event.clientX,event.clientY,event.target);
  if(!hit||p.epoch!==pointerEpoch||p.key!==hit.key||p.start!==hit.start||p.rowIndex!==hit.rowIndex){clearPointerGesture();return}
  p.clicked=true;p.cx=event.clientX;p.cy=event.clientY;p.target=event.target;
  // A native Selectionchange may run first. Input guards consume the same
  // token if the browser prioritizes keyboard/beforeinput over the timer task.
  p.task=setTimeout(()=>{if(pointerGesture===p)applyClick()});
 });
}

listen('pointerdown',()=>{verticalX=null;});
listen('keydown',event=>{
 if(nativeParagraphs||composing||event.isComposing||event.altKey||!clean())return;
 const key=event.key,modified=event.ctrlKey||event.metaKey,vertical=['ArrowUp','ArrowDown'].includes(key);
 if(!['ArrowLeft','ArrowRight','Home','End','ArrowUp','ArrowDown'].includes(key)||(modified&&key.startsWith('Arrow')))return;
 finishPreview();let c;try{c=readSelection();}catch{return;}
 const rows=layout(layer).rows,rowNodes=[...host.querySelectorAll('[data-wysiwyg-row]')];
 const focusNode=getSelection().focusNode;
 let rowIndex=rowNodes.indexOf((focusNode.nodeType===3?focusNode.parentElement:focusNode).closest('[data-wysiwyg-row]'));
 if(rowIndex<0)rowIndex=Math.max(0,rows.findLastIndex(r=>r.start<=c.focus));
 const row=rows[rowIndex],boundaries=sourceBoundaries();
 let next=c.focus,targetRow=null;
 if(vertical){
  const xAt=(row,offset)=>{
   const shared=row.carets?.find(p=>p.offset===offset);if(shared)return shared.x;
   const part=row.fragments.findLast(p=>p.start<=offset)||row.fragments[0];if(!part)return row.x;
   const x=part.logicalX??part.x;
   if(offset>=part.end)return x+part.width;
   ctx.font=richTextFont(part.style);ctx.letterSpacing=part.style.letterSpacing+'px';ctx.fontKerning='normal';
   const text=caseProjection?caseProjection.text.slice(sourceToDisplay(caseProjection,part.start),sourceToDisplay(caseProjection,offset)):layer.text.slice(part.start,offset);
   return x+ctx.measureText(text).width;
  };
  if(verticalX===null)verticalX=xAt(row,c.focus);
  targetRow=Math.max(0,Math.min(rows.length-1,rowIndex+(key==='ArrowUp'?-1:1)));
  const target=rows[targetRow],points=boundaries.filter(i=>i>=target.start&&i<=target.end);
  next=points.reduce((best,i)=>Math.abs(xAt(target,i)-verticalX)<Math.abs(xAt(target,best)-verticalX)?i:best,points[0]??target.start);
 }else{
  verticalX=null;
  if(key==='Home'||key==='End'){
   next=modified?(key==='Home'?0:layer.text.length):(key==='Home'?row.paragraph?.start??row.start:row.end);
   targetRow=modified?(key==='Home'?0:rows.length-1):key==='Home'?row.paragraph?.firstRow??rowIndex:rowIndex;
  }else if(!event.shiftKey&&c.anchor!==c.focus)next=key==='ArrowLeft'?Math.min(c.anchor,c.focus):Math.max(c.anchor,c.focus);
  else next=key==='ArrowLeft'?(boundaries.findLast(i=>i<c.focus)??0):(boundaries.find(i=>i>c.focus)??layer.text.length);
 }
 event.preventDefault();setSelection(event.shiftKey?c.anchor:next,next,targetRow);
});
listen('paste',e=>{pasteText=e.clipboardData?.getData('text/plain')??null;});
// Serialize canonical source intervals, independent of visual row boxes.
// Cancel native cut before it can merge rows or send deleteByCut to fallback.
for(const type of ['copy','cut'])listen(type,event=>{
 if(!clean()||!selectionInside()||!event.clipboardData)return;
 let selection;try{selection=readSelection();}catch{return;}
 const start=Math.min(selection.anchor,selection.focus),end=Math.max(selection.anchor,selection.focus);
 if(start===end)return;
 event.clipboardData.setData('text/plain',layer.text.slice(start,end));event.preventDefault();
 if(type==='cut'){
  finishPreview();
  try{
   const action=layer.paragraphRuns?.length&&layer.text.slice(start,end).includes('\n')?'paragraph':'input';
   commit(replaceText(layer,start,end,''),selection,{anchor:start,focus:start},action);
  }
  catch{stop('Text projection unavailable');}
 }
});
 // The opt-in is used by the isolated research harness. The regular editor
 // continues to require explicit recovery for desktop composition.
 listen('compositionstart',()=>{
  if(nativeTransactions&&!inactive){
   if(!nativeEdit&&!composing&&!preview&&clean())nativeEdit=captureNativeEdit();
   else if(nativeEdit)nativeEdit.invalid=true;
   composing=true;safe.deferred=true;safe.phase='composing';syncOverlay();return;
  }
  composing=true;safe.deferred=true;safe.phase='composing';syncOverlay();onRecovery('IME: завершите композицию, затем восстановите подтверждённый текст');
 });
 listen('compositionend',event=>{
  composing=false;
  if(inactive)host.contentEditable='false';
  if(!nativeTransactions||inactive||!nativeEdit){stop('Результат IME требует явного восстановления');return;}
  nativeEdit.data=event.data;
  safe.phase='native-pending';
  // Some engines report the terminal input on either side of compositionend.
  // Give the current event sequence one task. A later mutation needs its own
  // beforeinput, just like ordinary typing.
  nativeTimer=setTimeout(finishNativeEdit,0);
 });
function index(){
 let text='';const points=new Map(),leaves=[];
 function visit(node){
  const start=text.length;
  if(node.nodeType===3){text+=node.data;leaves.push({node,start,end:text.length});return;}
  if(node!==host&&!['SPAN','BR'].includes(node.nodeName))throw Error('Unsupported native DOM: '+node.nodeName);
  const offsets=[text.length];
  if(node.nodeName==='BR'){
   if(node.hasAttribute('data-caret-sentinel')){points.set(node,offsets);return;}
   // A sole or final BR after another BR is the browser's empty-line sentinel.
   if(node.nextSibling || (node.previousSibling && node.previousSibling.nodeName!=='BR' && !text.endsWith('\n')))text+='\n';
  }else for(const child of node.childNodes){visit(child);offsets.push(text.length);}
  points.set(node,offsets);
 }
 visit(host);return {text,points,leaves};
}
const readText=()=>index().text;
function domPointToDisplay(map,node,offset){
 if(node.nodeType===3){const leaf=map.leaves.find(p=>p.node===node);if(leaf&&offset>=0&&offset<=node.length)return leaf.start+offset;}
 else {const offsets=map.points.get(node);if(offsets&&offset>=0&&offset<offsets.length)return offsets[offset];}
 throw Error('Point outside candidate surface');
}
function offsetToDomPoint(offset,rowIndex=null,map=index()){
 if(!Number.isInteger(offset)||offset<0||offset>layer.text.length)throw Error('Invalid UTF-16 offset');
 if(caseProjection)offset=sourceToDisplay(caseProjection,offset);
 // Keep the selection anchored in a live text node whenever possible.
 // The host-level point before a trailing <br> can be normalised by Chromium
 // to the start of contenteditable after a controlled Enter, losing the caret.
 const preferred=rowIndex===null?null:host.querySelectorAll('[data-wysiwyg-row]')[rowIndex];
 const leaves=[...map.leaves].reverse().filter(p=>!preferred||preferred.contains(p.node));
 const leaf=leaves.find(p=>offset>=p.start&&offset<=p.end);
 if(leaf)return {node:leaf.node,offset:offset-leaf.start};
 const sentinel=host.querySelector('br[data-caret-sentinel]');
 if(sentinel&&offset===map.text.length)return {node:sentinel.parentNode,offset:[...sentinel.parentNode.childNodes].indexOf(sentinel)};
 for(const [node,offsets] of map.points){const i=offsets.indexOf(offset);if(i>=0)return {node,offset:i};}
 throw Error('Unmapped offset');
}
function validSelection(c,text=layer.text){
 const split=i=>i>0&&i<text.length&&/[\uD800-\uDBFF]/.test(text[i-1])&&/[\uDC00-\uDFFF]/.test(text[i]);
 return c&&[c.anchor,c.focus].every(i=>Number.isInteger(i)&&i>=0&&i<=text.length&&!split(i));
}
function readSelection(normalize=false){
 const s=getSelection(),map=index();
 let anchor=domPointToDisplay(map,s.anchorNode,s.anchorOffset),focus=domPointToDisplay(map,s.focusNode,s.focusOffset);
 if(caseProjection){
  const displayAnchor=anchor,displayFocus=focus;
  const interval=s.isCollapsed?textCaseIntervalAt(caseProjection.intervals,focus,'displayEnd'):null;
  const nearestEnd=interval&&focus-interval.displayStart>interval.displayEnd-focus;
  anchor=displayToSource(caseProjection,anchor,s.isCollapsed?nearestEnd:anchor>focus);
  focus=displayToSource(caseProjection,focus,s.isCollapsed?nearestEnd:displayFocus>displayAnchor);
  if(normalize){
   const rows=[...host.children];
   const point=(node,offset,source,display)=>sourceToDisplay(caseProjection,source)===display?
    {node,offset}:offsetToDomPoint(source,rows.indexOf((node.nodeType===3?node.parentElement:node).closest('[data-wysiwyg-row]')),map);
   const a=point(s.anchorNode,s.anchorOffset,anchor,displayAnchor),f=point(s.focusNode,s.focusOffset,focus,displayFocus);
   if(a.node!==s.anchorNode||a.offset!==s.anchorOffset||f.node!==s.focusNode||f.offset!==s.focusOffset)s.setBaseAndExtent(a.node,a.offset,f.node,f.offset);
  }
 }
 const c={anchor,focus};if(!validSelection(c))throw Error('Invalid selection');return c;
}
function saveNativeSelection(normalize=!selectingWithPointer&&!pointerGesture){
 savedSelection=readSelection(normalize);
 if(nativeParagraphs){savedAffinity=null;return;}
 const selection=getSelection(),nodes=[...host.children];
 const upstream=(node,offset)=>{
  const index=nodes.indexOf(node.parentElement.closest('[data-wysiwyg-row]'));
  return !!projectedRows[index]?.softWrap&&projectedRows[index].end===offset;
 };
 const anchor=upstream(selection.anchorNode,savedSelection.anchor),focus=upstream(selection.focusNode,savedSelection.focus);
 savedAffinity=anchor||focus?{anchor,focus}:null;
}
function rememberSelection(){
 // Only this host may update its saved UTF-16 selection. Never inspect panel
 // input selection, even if the browser retains a DOM range in the host.
 if(document.activeElement===host&&clean())saveNativeSelection();
 if(!validSelection(savedSelection))throw Error('No confirmed selection');
 return {...savedSelection};
}
function setSelection(anchor,focus=anchor,rowIndex=null,anchorRow=anchor===focus?rowIndex:null){
 const c={anchor,focus};if(!validSelection(c))throw Error('Invalid selection');
 if(caseProjection){
  const backward=anchor>focus,collapsed=anchor===focus;
  c.anchor=displayToSource(caseProjection,sourceToDisplay(caseProjection,anchor,backward||collapsed));
  c.focus=displayToSource(caseProjection,sourceToDisplay(caseProjection,focus,!backward));
  ({anchor,focus}=c);
 }
 const a=offsetToDomPoint(anchor,anchorRow),f=offsetToDomPoint(focus,rowIndex);
 getSelection().setBaseAndExtent(a.node,a.offset,f.node,f.offset);savedSelection=c;savedAffinity=null;
}
function restoreSavedSelection(){
 const {anchor,focus}=savedSelection;
 const upstream=(offset,preferred)=>preferred?projectedRows.findIndex(row=>row.softWrap&&row.end===offset):-1;
 const a=upstream(anchor,savedAffinity?.anchor),f=upstream(focus,savedAffinity?.focus);
 setSelection(anchor,focus,f<0?null:f,a<0?null:a);
}
listen('focusout',()=>{if(nativeEdit)nativeEdit.invalid=true;if(selectionInside()&&clean()){try{saveNativeSelection();}catch{}}});
listen('focus',()=>{if(!pointerRefocus&&validSelection(savedSelection)&&clean())restoreSavedSelection();});

const nativeCompositionTypes=new Set(['insertCompositionText','deleteCompositionText','deleteByComposition','insertFromComposition']);
const graphemeBoundary=(text,offset)=>offset===text.length||graphemes.segment(text).containing(offset)?.index===offset;
function captureNativeEdit(event){
 if(!clean()||document.activeElement!==host||!selectionInside()||(caseProjection&&caseProjection.text!==layer.text))return null;
 try{
  saveNativeSelection(false);
  const selection={...savedSelection}, ranges=event?.getTargetRanges()??[];
  if(ranges.length>1)return null;
  let {start,end}=caret(selection);
  if(ranges.length){
   const map=index(),range=ranges[0];
   start=domPointToDisplay(map,range.startContainer,range.startOffset);
   end=domPointToDisplay(map,range.endContainer,range.endOffset);
  }else if(event?.inputType==='insertReplacementText')return null;
  if(start>end||![start,end].every(offset=>graphemeBoundary(layer.text,offset)))return null;
  return {selection,affinity:savedAffinity,start,end,source:layer.text,snapshot:JSON.stringify(layer),type:event?.inputType,data:event?.data};
 }catch{return null;}
}
function nativeResult(edit){
 const {source,start,end,data}=edit;
 if(typeof data!=='string'||!data.length||!data.isWellFormed()||/[\r\n]/u.test(data))return null;
 const text=source.slice(0,start)+data+source.slice(end),offset=start+data.length;
 return graphemeBoundary(text,offset)?{text,offset}:null;
}
function clearNativeEdit(){nativeEdit=null;safe.deferred=false;safe.phase='confirmed';}
function confirmNativeEdit(edit,result){
 const selection={anchor:result.offset,focus:result.offset};
 if(result.text===edit.source){
  project(structuredClone(layer),selection);
  clearNativeEdit();return;
 }
 const next=replaceText(layer,edit.start,edit.end,edit.data);
 if(!compatible(next))throw Error('Unsupported projection');
 commit(next,edit.selection,selection,'native-input');
}
function finishNativeEdit(){
 clearTimeout(nativeTimer);
 const edit=nativeEdit;
 if(!edit||inactive||composing)return;
 try{
  if(edit.invalid||document.activeElement!==host||JSON.stringify(layer)!==edit.snapshot)throw Error();
  if(edit.type&&!edit.input)throw Error();
  // The browser is evidence for one frozen replacement, never the source of
  // styles or a guessed diff. Verify the complete indexed text and the caret.
  const map=index(),actual=map.text,result=nativeResult(edit);
  if(!edit.type&&edit.data===''&&actual===edit.source){
   project(structuredClone(layer),edit.selection,edit.affinity);
   clearNativeEdit();
  }else{
   if(!result||actual!==result.text)throw Error();
   const native=getSelection(),offset=domPointToDisplay(map,native.focusNode,native.focusOffset);
   if(!native.isCollapsed||offset!==result.offset)throw Error();
   confirmNativeEdit(edit,result);
  }
 }catch{stop('Не удалось подтвердить нативное изменение');}
}
function matchesCompositionIntent(event){
 return nativeCompositionTypes.has(event.inputType)||
  (event.inputType==='insertText'&&!composing&&event.data===nativeEdit.data);
}
function handleNativeBeforeInput(event){
 if(composing||nativeEdit&&!nativeEdit.type){
  if(nativeEdit&&!matchesCompositionIntent(event)){
   nativeEdit.invalid=true;
   if(event.cancelable&&!event.isComposing)event.preventDefault();
  }
  return true;
 }
 if(nativeEdit)finishNativeEdit();
 if(!((event.inputType==='insertText'&&!event.cancelable)||event.inputType==='insertReplacementText')||event.isComposing||fallback)return false;
 const edit=captureNativeEdit(event),result=edit&&nativeResult(edit);
 if(event.cancelable)event.preventDefault();
 if(!result){stop('Нет подтверждённого диапазона или текста замены');return true;}
 if(event.cancelable){
  try{confirmNativeEdit(edit,result);}catch{recoverySelection=edit.selection;stop('Не удалось подтвердить замену текста');}
 }else{
  nativeEdit=edit;safe.deferred=true;safe.phase='native-pending';
  nativeTimer=setTimeout(finishNativeEdit,0);
 }
 return true;
}
listen('beforeinput',e=>{
 if(!nativeTransactions)finishPreview();
 if(inactive){if(e.cancelable&&!composing&&!e.isComposing)e.preventDefault();return;}
 if(nativeTransactions&&!composing&&!nativeEdit)finishPreview();
 if(nativeTransactions&&handleNativeBeforeInput(e))return;
 {
  if(safe.phase==='recovery-required'){if(e.cancelable&&!composing&&!e.isComposing)e.preventDefault();return;}
  if(composing||e.isComposing){safe.deferred=true;safe.phase='composing';return;}
  if(!['insertLineBreak','insertParagraph','insertText','insertFromPaste','deleteContentBackward','deleteContentForward','historyUndo','historyRedo'].includes(e.inputType)){
   if(e.cancelable){e.preventDefault();requestFallback('canceled unsupported intent');}
   else stop('noncancelable unsupported intent');
   return;
  }
 }
 if(['historyUndo','historyRedo'].includes(e.inputType)){
  if(!e.cancelable){stop('noncancelable history requires fallback');return;}
  e.preventDefault();
  if(!e.isComposing)travel(e.inputType==='historyUndo'?-1:1);
  return;
 }
 if(fallback)return;

 if(composing||e.isComposing){stop('composition requires fallback');return;}
 if(!e.cancelable){stop('noncancelable beforeinput requires fallback');return;}
 if(!selectionInside()){stop('selection outside host');return;}
 if(layer.text.includes('\r')){stop('legacy CR requires fallback');return;}
 let selection;
 try{if(!matchesProjection()){stop('DOM differs from confirmed projection');return;}selection=readSelection(true);}
 catch{stop('unsupported DOM');return;}
 let start=Math.min(selection.anchor,selection.focus),end=Math.max(selection.anchor,selection.focus);
 if(nativeTransactions&&![start,end].every(offset=>graphemeBoundary(layer.text,offset))){
  e.preventDefault();stop('Выделение разделяет составной символ');return;
 }
 // replaceText expands surrogate boundaries; refuse a split-pair caret rather
 // than restoring an offset inconsistent with the required min(anchor,focus)+1.
 const split=i=>i>0&&i<layer.text.length&&/[\uD800-\uDBFF]/.test(layer.text[i-1])&&/[\uDC00-\uDFFF]/.test(layer.text[i]);
 if(split(start)||split(end)){stop('selection splits surrogate pair');return;}
 const paragraph=layer.paragraphRuns?.length?projectedRows.findLast(row=>row.start<=start)?.paragraph:null;
 const beginning=paragraph?.start===start&&start===end;
 if(e.inputType==='insertLineBreak'||e.inputType==='insertParagraph'){
  e.preventDefault();
  try{
   if(beginning&&paragraph.end===start){
    commit(applyParagraphListStyle(layer,{listKind:'none'},{start,end}),selection,selection,'style');
   }else{
    commit(replaceText(layer,start,end,'\n'),selection,{anchor:start+1,focus:start+1},paragraph?'paragraph':'input');
   }
  }catch{stop('Text projection unavailable');return;}

  safe.phase='confirmed';
  if(!compatible(layer))requestFallback('Текст вышел за пределы поддерживаемых строк');
  // A canceled controlled operation needs no native reconciliation.
  return;
 }
 if(!['insertText','insertFromPaste','deleteContentBackward','deleteContentForward'].includes(e.inputType)){
  stop('unsupported inputType: '+e.inputType);return;
 }
 const data=e.inputType==='insertFromPaste'?(e.dataTransfer?.getData('text/plain')??pasteText):e.data;
 pasteText=null;
 if(e.inputType==='insertFromPaste'&&data===null){stop('paste without plaintext context');return;}
 // Geometry and source intervals belong to the model. Letting the native
 // editor merge positioned row boxes makes visual boundaries into deletion
 // stops and can generate unsupported DIV/BR markup (especially Firefox).
 // Confirm supported intents before replacing DOM; never infer canonical rich
 // text from browser-generated markup or persist an unconfirmed composition.
 e.preventDefault();
 if(beginning&&e.inputType==='deleteContentBackward'){
  try{commit(applyParagraphListStyle(layer,{listKind:'none'},{start,end}),selection,selection,'style');}
  catch{stop('Text projection unavailable');}
  return;
 }
 if(e.inputType.startsWith('delete')&&start===end){
  const points=sourceBoundaries();
  if(e.inputType==='deleteContentBackward')start=points.findLast(i=>i<start)??0;
  else end=points.find(i=>i>end)??layer.text.length;
 }
 // Match native textarea/plaintext newline semantics for Windows clipboard.
 const inserted=e.inputType.startsWith('delete')?'':typeof data==='string'?data.replace(/\r\n?/g,'\n'):data;
 if(typeof inserted!=='string'){stop('input without plaintext context');return;}
 if(nativeTransactions&&!inserted.isWellFormed()){stop('Некорректная последовательность UTF-16');return;}
 try{
  const next=replaceText(layer,start,end,inserted);
  const structural=(layer.paragraphRuns?.length||next.paragraphRuns?.length)&&
   (inserted.includes('\n')||layer.text.slice(start,end).includes('\n'));
  commit(next,selection,{anchor:start+inserted.length,focus:start+inserted.length},structural?'paragraph':'input');
  safe.phase='confirmed';
 }catch{stop('Text projection unavailable');}
});
listen('input',event=>{
 if(nativeEdit){
  if(nativeEdit.type)nativeEdit.input=event.inputType===nativeEdit.type&&event.data===nativeEdit.data&&!event.isComposing;
  else if(!matchesCompositionIntent(event))nativeEdit.invalid=true;
  return;
 }
 if(inactive||composing||safe.deferred)return;
 // Canceled controlled intents may still be followed by a redundant input.
 // Any actual DOM mutation without a confirmed intent remains recoverable.
 try{if(!matchesProjection())stop('input without beforeinput context');}
 catch{stop('unsupported native DOM');}
});

 host.contentEditable='plaintext-only';host.classList.remove('hidden');
 const initial={anchor:layer.text.length,focus:layer.text.length};project(structuredClone(layer),initial);recordInlineHistory(history,layer,caret(initial));
 return {get composing(){return composing;},get phase(){return safe.phase;},travel,readSelection,rememberSelection,setSelection(...args){if(nativeTransactions&&safe.deferred)return;clearPointerGesture();return setSelection(...args);},requestFallback,clean,applyRangeStyle,applyLayerStyle,
  changeBaselineShift:value=>changeGraphemeStyle(applyBaselineShift,value),changeTextCase:value=>changeGraphemeStyle(applyTextCase,value),applyUnderlineStyle,cancelUnderlinePreview:cancelStyleDraft,finishPreview,syncOverlay,
  applyParagraphProjection,cancelParagraphPreview(){if(preview?.paragraph)cancelStyleDraft();},
  owns:value=>!inactive&&layer===value,
  preserve(){pointerEpoch++;clearPointerGesture();clearTimeout(nativeTimer);nativeEdit=null;inactive=true;releaseOverlay();if(!composing)host.contentEditable='false';},
  focus(){host.focus({preventScroll:true});},
  recover(){if(composing||nativeEdit)return false;fallback=null;safe.deferred=false;safe.phase='confirmed';project(structuredClone(layer),recoverySelection??{anchor:layer.text.length,focus:layer.text.length});recoverySelection=null;onChange();return true;},
  dispose(){pointerEpoch++;clearPointerGesture();clearTimeout(nativeTimer);nativeEdit=null;inactive=true;abort.abort();releaseOverlay();host.classList.add('hidden');}
 };
}
