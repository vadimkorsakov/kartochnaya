import { penPathData } from './core/pen-path.mjs';
import { lineStartFraction, lineLengthFraction, lineMarkerGeometry, lineMarkerOutlineWidth } from './core/marked-line-geometry.mjs';
import { downloadStem, exchangeDownloadName } from './core/download-name.mjs';
import { strokeDashPattern } from './core/stroke-pattern.mjs';
import {pathFor, hexAlpha, fillPaint, layoutHorizontalText, paintSolidHorizontalText, paintShape, paintCardBackground, transformLayer} from './render/card-paint.mjs';
import {mobileRichTextFallback, openMobileRichTextView} from './editor/mobile-rich-text/app-view.mjs';
import {mobileRichTextPreference, mobileTextEditorDefault, resolveMobileTextEditorMode} from './editor/mobile-rich-text/preference.mjs';
import {mobileTextStyle} from './editor/mobile-text-style.mjs';
import {createMobileTextPaint, mobileTextPaintTitles, mobileTextPaintContent, mobileColorFields, mobileTextPaintUnderlineOpacity} from './editor/mobile-text-paint.mjs';
import {createMobileListSettings, mobileListSettingsContent} from './editor/mobile-list-settings.mjs';
import { nextZoom, parseZoomPercent } from './core/zoom.mjs';
import {eligibleWysiwyg, justifyWysiwygEnabled, createWysiwygSession} from './editor/wysiwyg-session.mjs';
import {paintHorizontalTextPass, hasHorizontalTextStroke} from './render/text-stroke.mjs';
import { createInlineHistory, recordInlineHistory, moveInlineHistory } from './model/inline-text-history.mjs';
import { applyTextStyle, applyBaselineShift, applyTextCase, applyLayerUnderlineStyle, effectiveTextCase, isBaselineShift, underlineDefaults, underlineLimits, updateText, createTextEditHistory, editTextWithHistory } from './model/rich-text.mjs';
import {applyParagraphListStyle, cleanImportedListMarkers, effectiveParagraphStyleAt, paragraphListState, paragraphListDefaults, paragraphListLimits, paragraphListMinimums, paragraphRangeForSelection, normalizeParagraphRuns} from './model/paragraph-style.mjs';
import {listMarkerGroups, listCounterStyles, isBuiltinListMarker, isEmojiListMarker, listMarkerMaxLength, listMarkerPercent, validateListMarker} from './model/list-presets.mjs';
import { isTextCase, textCaseValues } from './model/text-case.mjs';
import { cleanImportedTypography, normalizeTypography, typographyDefaults, nbspDefaults } from './model/text-typography.mjs';
import { cssLineHeight, isExplicitLineHeight, isLineHeight, lineHeightDistance, lineHeightLimits, lineHeightMinimum, sameLineHeight } from './model/line-height.mjs';
import { supportsHorizontalTextLayout, richTextFont, richTextSpans, resolveRichTextStyle, retainRichTextSizeBase, createRichTextLayoutEngine } from './render/rich-text-layout.mjs';
import { createReplacementSession } from './backup/replace.mjs';
import { createInstanceGuard } from './backup/instances.mjs';
import { installBackupUI } from './backup/ui.mjs';
import { packDocumentPackage, readDocumentFile, nativeFilename, shapeSections, PACKAGE_MIME, DEFAULT_LIMITS, MOBILE_LIMITS } from './cloud/package.mjs';
import { applyCloudUpdateToLinked, readLinkedDocAndState, reconcilePostCommitTabConflict, signature } from './cloud/google-drive/linked-local.mjs';
import { importNativeCopy } from './storage/native-import.mjs';
import { collectReferencedFontFaces, selectArchiveFonts, selectRestorePlan, executeSelectiveRestoreTransaction } from './backup/selective-restore.mjs';
import { readWorkspaceSnapshot, createWorkspaceBarrier } from './backup/storage.mjs';
import { openDatabase, runStoreRequest, runStoreTransaction } from './storage/indexeddb.mjs';
import { listMarkerLibraryLimit, loadListMarkers, updateListMarkers } from './storage/list-marker-library.mjs';
import { planLayerGroup } from './model/group-plan.mjs';
import { prepareProjectImport } from './model/project-integrity.mjs';
import { remapCanvasGraph, remapDocumentGraph, selectCanvasGraph, canvasGraphIds } from './model/canvas-graph.mjs';
import { toLocal, boundsOf, handleCoords, gradientLocalPoint, gradientDocPoint } from './core/geometry.mjs';
import { BUILTIN_SHAPE_SECTIONS } from './core/builtin-shapes.mjs';
import { validateShapeCatalog } from './core/shape-catalog.mjs';
import { measureVectorArtwork, tightVectorPlacement, svgRoundRectD, vectorCornerRadius, vectorPathTransform, vectorPointInFrame } from './core/vector-geometry.mjs';
import { html, clamp, fmt } from './core/primitives.mjs';
import { rgbHex, hexRgb, relativeLuminance, hsvRGB, rgbHSV, rgbHSL, hslRGB, normalizeHex, cpFormatValues } from './core/colors.mjs';
import { readImageResource } from './render/image-resource.mjs';
import { collectCanvasResources, prepareCanvasResources } from './render/export-resources.mjs';
import { readFontMetadata, fontBuffer } from './render/font-metadata.mjs';
import { createFontResources, selectCustomFont, fileFontMeta, exactFileForFace, existingConflictAlias, normaliseFont, sameFontData } from './render/font-resource.mjs';
import { embeddedFontPermitted, createSystemFonts, fontFamilyLabel, isSystemFont, systemFontReference } from './render/system-fonts.mjs';
import { sha256Hex } from './exchange/sha256.mjs';
import { createLayerMasks } from './render/layer-masks.mjs';
import { createPreviewSurfaces } from './render/preview-surfaces.mjs';
import { createGradientModel, readGradientStops, readGradientGeometry } from './core/gradient-model.mjs';
import { installFigmaExchange } from './editor/figma-exchange.mjs';
import { fontFaceSlotKey, hasValidFontMagic, remapElementForAutoFitAliases } from './editor/figma-batch-font-alias.mjs';
import { distinctProjectFiles, fileDropPlan, isFontFile, isImageFile } from './editor/file-drop.mjs';
import { commitExchangeDocuments } from './storage/exchange-import.mjs';
import { fail as exchangeFail } from './exchange/data.mjs';
import { encodeKartochnayaSnapshotWithImages } from './exchange/adapters/kartochnaya-export.mjs';
import { slideFields as SLIDE_FIELDS } from './exchange/adapters/kartochnaya-import.mjs';
import { createBrowserExchangeFonts, isBundledRobotoReady, loadBundledRoboto } from './exchange/adapters/browser-fonts.mjs';
import { validateBrowserRaster, transcodeBrowserWebP } from './exchange/adapters/browser-raster.mjs';

(()=>{'use strict';
const mobileMediaQuery=matchMedia('((max-width:760px) or ((max-width:910px) and ((min-height:960px) or ((pointer:coarse) and (max-height:460px) and (orientation:landscape)))))');
function mobileV36Small(){return mobileMediaQuery.matches}
function mobileRichTextSupported(){
 if(!mobileV36Small()||!matchMedia('(pointer:coarse)').matches)return false;
 const {userAgent,userAgentData}=navigator;
 // Brave can use Chrome's UA. Prefer the browser brands when they are available.
 const androidChrome=/\bAndroid\b/i.test(userAgent)&&/\bChrome\/[\d.]+ (?:Mobile )?Safari\/[\d.]+$/.test(userAgent)&&
  !/;\s*wv\b|\bVersion\//i.test(userAgent);
 const brands=userAgentData?.brands;
 const chromiumSupported=androidChrome&&(!brands?.length||brands.some(({brand})=>brand==='Google Chrome'||brand==='Brave'));
 // Firefox for Android uses Gecko. Keep the same API and layer admission gates.
 const androidFirefox=/\bAndroid\b/i.test(userAgent)&&/\bGecko\/[\d.]+\s+Firefox\/[\d.]+$/.test(userAgent);
 return (chromiumSupported||androidFirefox)&&
  typeof globalThis.HTMLDialogElement?.prototype.showModal==='function'&&typeof ''.isWellFormed==='function'&&
  typeof globalThis.InputEvent?.prototype.getTargetRanges==='function';
}
function mobileTextEditorMode(){
 try{return resolveMobileTextEditorMode(localStorage.getItem(mobileRichTextPreference))}catch{return 'classic'}
}
function blockMobileRichTextAction(){
 if(!app.mobileRichText)return false;
 app.mobileRichText.view?.notify('Сначала завершите или отмените правку текста.');
 return true;
}

const $=s=>document.querySelector(s), $$=s=>Array.from(document.querySelectorAll(s));
for(const type of ['click','pointerdown','input','change'])window.addEventListener(type,event=>{
 if(app.mobileRichText&&!event.target.closest?.('#mobileRichText,#documentCloseDialog')){
  event.preventDefault();event.stopImmediatePropagation();
 }
},true);
const uid=()=>globalThis.crypto?.randomUUID?.()||('id-'+Date.now()+'-'+Math.random().toString(36).slice(2));
const { gradientStops, gradientGeometry, gradientSample, addGradientStop } = createGradientModel(uid);
const clone=o=>JSON.parse(JSON.stringify(o));
const types={path:'Контур Безье',text:'Текст',image:'Изображение',rect:'Прямоугольник',circle:'Круг',triangle:'Треугольник',star:'Звезда',hexagon:'Шестиугольник',parallelogram:'Параллелограмм',diamond:'Ромб',pentagon:'Пятиугольник',octagon:'Восьмиугольник',chevron:'Шеврон',arrow:'Стрелка',heart:'Сердце',cross:'Крест',trapezoid:'Трапеция',speech:'Облачко',semicircle:'Полукруг'};
const syms={path:'⌁',text:'T',image:'▧',rect:'▭',circle:'◯',triangle:'△',star:'☆',hexagon:'⬡',parallelogram:'▱',diamond:'◇',pentagon:'⬠',octagon:'⯃',chevron:'❯',arrow:'➜',heart:'♡',cross:'✚',trapezoid:'▱',speech:'▢',semicircle:'◠'};

/* v0.22: editable SVG paths, one full catalogue shared by thumbnails and Canvas */
let SHAPE_SECTIONS = structuredClone(BUILTIN_SHAPE_SECTIONS);
const SHAPE_INDEX=new Map(SHAPE_SECTIONS.flatMap(g=>g.shapes.map(s=>[s.id,s])));
const vectorPathCache=new Map();
function makeVectorPath(e){
 let d=e.vectorD || SHAPE_INDEX.get(e.vectorId)?.d || '';
 if(e.vectorRoundable && e.corner>0){const box=e.vectorViewBox;d=svgRoundRectD(vectorCornerRadius(box,e.w,e.h,e.corner),box)}
 const key=d+'|'+e.w+'|'+e.h+'|'+(e.vectorParts?JSON.stringify(e.vectorParts):'')+'|'+(e.vectorViewBox?JSON.stringify(e.vectorViewBox):'');
 if(vectorPathCache.has(key))return vectorPathCache.get(key);
 const p=new Path2D(),norm=new DOMMatrix(vectorPathTransform(e.vectorViewBox,e.w,e.h));if(e.vectorParts?.length){for(const part of e.vectorParts){try{p.addPath(new Path2D(part.d),norm.multiply(new DOMMatrix(part.matrix)))}catch(ex){console.warn('SVG часть пропущена',ex)}}}else p.addPath(new Path2D(d),norm);
 if(vectorPathCache.size>200)vectorPathCache.clear();vectorPathCache.set(key,p);return p;
}
function vectorCaps(c,e){
 const stroke=Number(e.strokeWidth)||0;if(!stroke)return;
 c.save();c.fillStyle=hexAlpha(e.stroke||'#111111',e.strokeOpacity??100);c.strokeStyle=c.fillStyle;
 c.lineWidth=lineMarkerOutlineWidth(stroke);
 c.translate(e.w*lineStartFraction,e.h/2);
 for(const marker of lineMarkerGeometry(e.w*lineLengthFraction,e.h,stroke,e.vectorCapStart,e.vectorCapEnd)){
  const {kind,x,y,w,h,d}=marker;
  let path;
  if(d){path=new Path2D();path.addPath(new Path2D(d),new DOMMatrix([1,0,0,1,x,y]));}
  else {path=new Path2D();if(kind==='circle')path.arc(x+w/2,y+h/2,w/2,0,Math.PI*2);else path.rect(x,y,w,h);}
  if(e.vectorOutlineCaps){c.fillStyle='#fff';c.fill(path);c.stroke(path);c.fillStyle=c.strokeStyle}else c.fill(path);
 }
 c.restore();
}
function paintVectorElement(c,e){
 const p=makeVectorPath(e),alpha=clamp((e.opacity??100)/100,0,1);
 const winding=e.vectorFillRule==='nonzero'?'nonzero':'evenodd';
 if(!e.vectorLine){
  if(e.fillType==='image'){c.save();c.clip(p,winding);c.globalAlpha*=clamp((e.fillOpacity??100)/100,0,1);imageInside(c,e);c.restore()}
  else if(e.fillType!=='none'){c.fillStyle=fillPaint(c,e);c.globalAlpha*=clamp((e.fillOpacity??100)/100,0,1);c.fill(p,winding);c.globalAlpha=alpha}
 }
 const sw=Math.max(0,Number(e.strokeWidth)||0);
 if(sw>0){
  c.save();
  c.lineWidth=sw;c.strokeStyle=hexAlpha(e.stroke||'#111111',e.strokeOpacity??100);
  c.lineJoin=e.strokeJoin??'round';c.lineCap=e.strokeStyle==='dotted'?'round':e.strokeCap??(e.vectorLine?'round':'butt');
  c.setLineDash(strokeDashPattern(e.strokeStyle,sw,e.strokeDashProfile??'vector'));
  c.stroke(p);c.restore();
 }
 if(e.vectorLine)vectorCaps(c,e);
}
function makeVectorShape(id){
 const spec=SHAPE_INDEX.get(id);if(!spec)return;
 if(!app.doc)return;
 app.handTool=false;app.spaceDown=false;if(app.penTool)setPenMode(false);if(app.marqueeTool||app.insertTool)activateMove();
 const e=defaultElement('rect'),side=Math.min(app.doc.width,app.doc.height),line=spec.mode==='line';
 e.type='vector';e.vectorId=spec.id;e.vectorD=spec.d;e.vectorParts=spec.parts?clone(spec.parts):undefined;e.vectorLine=line;
 e.vectorCapStart=spec.capStart||'none';e.vectorCapEnd=spec.capEnd||'none';e.vectorOutlineCaps=!!spec.outlineCaps;
 e.vectorRoundable=['basic0','basic1','flow2'].includes(id);e.name=spec.name;
 e.w=Math.round(side*(line?.65:.44));e.h=Math.round(side*(line?.13:.44));
 e.x=Math.round((app.doc.width-e.w)/2);e.y=Math.round((app.doc.height-e.h)/2);
 if(line){e.fillType='none';e.strokeWidth=Math.round(side*.009);e.stroke='#17171a';e.strokeStyle=spec.lineStyle||'solid';}
 else {e.fillType='solid';e.fill='#ab92fb';e.strokeWidth=0;}
 if(id==='basic1')e.corner=Math.round(side*.07);
 // Tighten only newly inserted filled vectors; saved layers and lines retain
 // their old geometry. Repositioning keeps the painted artwork in place.
 if(!line){const box=measureVectorArtwork(spec);const tight=tightVectorPlacement(e,box);if(tight)Object.assign(e,tight)}
 app.doc.elements.push(e);setSelected([e.id],true);commit();refreshLayers();refreshInspector();refreshMobileTools();
}
function shapeSvg(spec){
 if(spec.mode==='line'){
  const dashed=spec.lineStyle==='dashed'?'stroke-dasharray="9 6"':spec.lineStyle==='dotted'?'stroke-dasharray="1 6"':'';
  const capShape=(kind,x,left)=>{if(!kind||kind==='none')return '';const a=left?-1:1;let out='';if(kind==='arrow')out=`<path d="M ${x-a*2} 38 L ${x+a*11} 50 L ${x-a*2} 62 Z"/>`;else if(kind==='circle')out=`<circle cx="${x}" cy="50" r="7"/>`;else if(kind==='square')out=`<rect x="${x-7}" y="43" width="14" height="14"/>`;else if(kind==='diamond')out=`<path d="M ${x-10} 50 L ${x} 40 L ${x+10} 50 L ${x} 60 Z"/>`;else if(kind==='bar')out=`<rect x="${x-2}" y="37" width="4" height="26"/>`;return `<g ${spec.outlineCaps?'fill="#24242b" stroke="currentColor" stroke-width="3"':'fill="currentColor"'}>${out}</g>`};
  return `<svg viewBox="0 0 100 100" aria-hidden="true" style="color:#ffffff;fill:currentColor"><path d="${spec.d}" stroke="currentColor" stroke-width="3.5" fill="none" stroke-linecap="round" ${dashed}/>${capShape(spec.capStart,7,true)}${capShape(spec.capEnd,93,false)}</svg>`;
 }
 return `<svg viewBox="0 0 100 100" aria-hidden="true" style="color:#ffffff;fill:currentColor">${spec.parts?.length?spec.parts.map(part=>`<path d="${html(part.d)}" transform="matrix(${part.matrix.join(' ')})"/>`).join(''):`<path d="${html(spec.d)}"/>`}</svg>`;
}
function shapeSectionsHtml(query=''){
 const q=query.trim().toLocaleLowerCase('ru');let found=0;
 const out=SHAPE_SECTIONS.map((section,index)=>{
  const shapes=section.shapes.filter(s=>!q||(s.name+' '+section.name).toLocaleLowerCase('ru').includes(q));found+=shapes.length;
  if(q&&!shapes.length)return '';
  return `<section class="shape-section"><div class="shape-section-title"><span class="shape-category-name">${html(section.name)} <span>${shapes.length}</span></span><button class="shape-cat-btn" data-cat-move="${index}" data-dir="-1" title="Выше" ${index===0?'disabled':''}>↑</button><button class="shape-cat-btn" data-cat-move="${index}" data-dir="1" title="Ниже" ${index===SHAPE_SECTIONS.length-1?'disabled':''}>↓</button><button class="shape-cat-btn danger" data-cat-remove="${index}" title="Удалить категорию">×</button></div><div class="shape-items">${shapes.map(s=>`<div class="shape-choice"><button class="shape-preview-btn" type="button" data-tray-shape="${html(s.id)}" title="${html(s.name)}" aria-label="Добавить: ${html(s.name)}">${shapeSvg(s)}</button><button class="shape-remove" data-shape-remove="${html(s.id)}" title="Удалить фигуру">×</button></div>`).join('')}</div>${section.shapes.length?'':'<p class="shape-empty">Пустая категория. Добавь новую фигуру через импорт SVG или «Перо».</p>'}</section>`;
 }).join('');const count=$('#shapeFoundCount');if(count)count.textContent=found+' фигур';return out||'<div class="shape-no-results">Ничего не найдено</div>';
}

// v0.26: persisted mutable shape library. Built-in shapes are used only for first-run initialization.
function shapeCatalogSnapshot(){return JSON.parse(JSON.stringify(SHAPE_SECTIONS))}
function applyShapeCatalog(data){const newCatalog=validateShapeCatalog(data);SHAPE_SECTIONS=newCatalog;SHAPE_INDEX.clear();for(const group of SHAPE_SECTIONS)for(const s of group.shapes)SHAPE_INDEX.set(s.id,s);if(!$('#shapeTray').classList.contains('hidden'))refreshShapeTray();}
async function persistShapeCatalog(){const sections=shapeCatalogSnapshot();try{if(app.db)await dbOp('settings','readwrite',s=>s.put({key:'shapes-v1',sections}));else {localStorage.setItem('kartochnaya-shapes-v1',JSON.stringify(sections));toast('Фигуры сохранены в localStorage; документы — только в памяти')}}catch(err){console.warn(err);toast('Ошибка сохранения фигур · сохранение не подтверждено');throw err}}
async function loadShapeCatalog(){let data=null;try{const r=await dbOp('settings','readonly',s=>s.get('shapes-v1'));data=r?.sections;if(!data){const local=localStorage.getItem('kartochnaya-shapes-v1');if(local)data=JSON.parse(local)}}catch(err){console.warn('Каталог из памяти не прочитан',err)}if(data)try{applyShapeCatalog(data)}catch(err){console.warn('Используется базовый каталог',err)}}
function refreshShapeTray(){if($('#shapeSections'))$('#shapeSections').innerHTML=shapeSectionsHtml($('#shapeSearch')?.value||'');}
function shapeCategoryOptions(){return SHAPE_SECTIONS.map((g,i)=>`<option value="${i}">${html(g.name)}</option>`).join('')+'<option value="new">＋ Создать новую категорию…</option>'}
function chosenShapeCategory(){const sel=$('#shapeSaveCategory');if(sel.value==='new'){
 const name=$('#shapeNewCategory').value.trim();if(!name)throw Error('Укажи название категории');const existing=SHAPE_SECTIONS.findIndex(g=>g.name.toLocaleLowerCase()===name.toLocaleLowerCase());if(existing>=0)return existing;SHAPE_SECTIONS.push({name:name.slice(0,100),shapes:[]});return SHAPE_SECTIONS.length-1}
 const i=Number(sel.value);if(!Number.isInteger(i)||i<0||i>=SHAPE_SECTIONS.length)throw Error('Категория не выбрана');return i;
}
// Dialogs implemented with divs need the focus and inert behavior supplied by
// showModal() to native dialogs. Restore only inert flags we actually added.
const editorDialogs=[];
function currentDialog(){return editorDialogs.at(-1)}
function dialogControls(root){
 return [...root.querySelectorAll('button,input,textarea,select,summary,a[href],[tabindex]')]
  .filter(el=>el.tabIndex>=0&&!el.matches(':disabled')&&!el.closest('[inert]')&&el.getClientRects().length&&getComputedStyle(el).visibility==='visible');
}
function openEditorDialog(root,cancel,initial){
 if(currentDialog()?.root===root)return;
 const entry={root,cancel,opener:document.activeElement,background:[],suspended:[]};
 // An async result may open an overlay outside the current dialog subtree.
 // Temporarily release only inert flags installed by an earlier stack entry.
 for(const lower of editorDialogs){
  for(const node of lower.background){
   if(node.inert&&node.contains(root)){node.inert=false;entry.suspended.push(node)}
  }
 }
 editorDialogs.push(entry);
 root.classList.remove('hidden');
 for(let node=root;node!==document.body;node=node.parentElement){
  for(const other of node.parentElement.children){
   if(other===node||other.inert||other.matches('script,style,dialog,#shade'))continue;
   other.inert=true;entry.background.push(other);
  }
 }
 root.tabIndex=-1;
 (root.querySelector(initial)||dialogControls(root)[0]||root).focus({preventScroll:true});
}
function closeEditorDialog(root){
 const entry=currentDialog();if(entry?.root!==root)return;
 editorDialogs.pop();root.classList.add('hidden');
 for(const node of entry.background)node.inert=false;
 for(const node of entry.suspended)node.inert=true;
 const opener=entry.opener;
 if(opener?.isConnected&&!opener.matches('body,:disabled')&&!opener.closest('[inert]')&&opener.getClientRects().length)
  opener.focus({preventScroll:true});
 else (currentDialog()?.root||(homeVisible()?$('#createTemplateBtn'):canvas)).focus({preventScroll:true});
}
function systemKey(ev){
 return ev.defaultPrevented||ev.isComposing||ev.keyCode===229||ev.getModifierState?.('AltGraph');
}
function modalOpen(){return !!(currentDialog()||document.querySelector('dialog[open]'))}
function activeDocumentVisible(){
 return !!app.doc&&!homeVisible()&&!$('#app').classList.contains('hidden')&&liveDocumentTab()?.id===app.doc.id;
}
function editorSurface(){
 return activeDocumentVisible()&&!modalOpen()&&!app.mobileRichText;
}
function ownsInput(target){
 return target?.isContentEditable||target?.closest?.('input,textarea,select,[role=textbox]');
}
function editorKey(ev){
 return !systemKey(ev)&&editorSurface()&&$('#documentTabsMenu').classList.contains('hidden')&&!ev.target.closest?.('#documentTabs,#documentTabsMenu,#homeScreen,#contextMenu,#maskContextMenu,[role=menu]');
}
window.addEventListener('keydown',ev=>{
 if(systemKey(ev))return;
 const native=ev.target.closest?.('dialog[open]');
 const dialog=native?{root:native}:currentDialog();
 if(!dialog||!native&&document.querySelector('dialog[open]'))return;
 if(ev.key==='Escape'&&!native){
  ev.preventDefault();ev.stopImmediatePropagation();
  if(!ev.repeat)dialog.cancel();
 }else if(ev.key==='Tab'){
  const items=dialogControls(dialog.root);
  const index=items.indexOf(document.activeElement);
  if(index<0||index===(ev.shiftKey?0:items.length-1)){
   ev.preventDefault();ev.stopImmediatePropagation();
   (items.at(ev.shiftKey?-1:0)||dialog.root).focus();
  }
 }
},true);
function shapeModalOpen(spec,caption){app.shapePending=spec;$('#shapeSaveTitle').textContent=caption;$('#shapeSaveName').value=spec.name||'Новая фигура';$('#shapeSaveCategory').innerHTML=shapeCategoryOptions();$('#shapeNewCategory').classList.add('hidden');$('#shapeNewCategory').value='';openEditorDialog($('#shapeSaveShade'),shapeModalClose,'#shapeSaveName');$('#shapeSaveName').focus();$('#shapeSaveName').select();}
function shapeModalClose(){closeEditorDialog($('#shapeSaveShade'));app.shapePending=null;app.shapeQueue=[];}
$('#shapeSaveCategory').onchange=()=>$('#shapeNewCategory').classList.toggle('hidden',$('#shapeSaveCategory').value!=='new');
$('#shapeSaveCancel').onclick=shapeModalClose;
$('#shapeSaveShade').addEventListener('pointerdown',ev=>{if(ev.target.id==='shapeSaveShade')shapeModalClose()});
$('#shapeSaveConfirm').onclick=async()=>{try{const s=app.shapePending;if(!s)return;const name=$('#shapeSaveName').value.trim();if(!name)throw Error('Название не указано');const i=chosenShapeCategory();const spec={...s,id:uid(),name:name.slice(0,100)};SHAPE_SECTIONS[i].shapes.push(spec);SHAPE_INDEX.set(spec.id,spec);await persistShapeCatalog();const next=app.shapeQueue?.shift();shapeModalClose();refreshShapeTray();toast('Фигура добавлена в «'+SHAPE_SECTIONS[i].name+'»');if(next)shapeModalOpen(next,'Импорт SVG')}catch(err){toast(err.message||'Ошибка добавления')}};
function makePenLibrarySpec(e){if(e.type==='vector')return {name:e.name||'Векторная фигура',d:e.vectorD,mode:e.vectorLine?'line':undefined,parts:e.vectorParts?clone(e.vectorParts):undefined};
 if(e.type!=='path'||!e.pathNodes?.length)throw Error('Выбери контур, созданный «Пером»');const d=penPathData(e.pathNodes,e.pathClosed,100);
 return {name:e.name||'Контур Безье',d,mode:e.pathClosed?'shape':'line'};
}
function openSaveSelectedShape(){const e=active();if(!e||!['path','vector'].includes(e.type)){toast('Выбери векторный контур');return}shapeModalOpen(makePenLibrarySpec(e),'Сохранить в «Фигуры»')}
// SVG importer: a strict geometry whitelist, flattened to geometric parts with transforms.
function svgTransformMatrix(value){let total=new DOMMatrix();const re=/([a-zA-Z]+)\s*\(([^)]*)\)/g;let m;
 while((m=re.exec(value||''))){const a=m[2].trim().split(/[\s,]+/).map(Number),name=m[1].toLowerCase();let t=new DOMMatrix();if(a.some(v=>!Number.isFinite(v)))continue;
 if(name==='translate')t=t.translate(a[0]||0,a[1]||0);else if(name==='scale')t=t.scale(a[0]??1,a[1]??a[0]??1);else if(name==='rotate')t=t.translate(a[1]||0,a[2]||0).rotate(a[0]||0).translate(-(a[1]||0),-(a[2]||0));else if(name==='matrix'&&a.length===6)t=new DOMMatrix(a);else if(name==='skewx')t=t.skewX(a[0]||0);else if(name==='skewy')t=t.skewY(a[0]||0);else continue;total=total.multiply(t)
 }return total;
}
function svgPathForNode(node){const tag=node.localName?.toLowerCase(),v=k=>Number(node.getAttribute(k)||0);if(tag==='path')return node.getAttribute('d')||'';
 if(tag==='polygon'||tag==='polyline'){const pts=(node.getAttribute('points')||'').trim().split(/[\s,]+/).map(Number);if(pts.length<4||pts.length%2||pts.some(n=>!Number.isFinite(n)))return '';return 'M '+pts[0]+' '+pts[1]+pts.slice(2).reduce((s,n,i)=>s+(i%2?' '+n:' L '+n),'')+(tag==='polygon'?' Z':'')}
 if(tag==='rect'){let x=v('x'),y=v('y'),w=v('width'),h=v('height');if(w<=0||h<=0)return '';const r=Math.max(0,Math.min(w/2,h/2,Number(node.getAttribute('rx')||node.getAttribute('ry')||0)));return r?`M ${x+r} ${y} H ${x+w-r} A ${r} ${r} 0 0 1 ${x+w} ${y+r} V ${y+h-r} A ${r} ${r} 0 0 1 ${x+w-r} ${y+h} H ${x+r} A ${r} ${r} 0 0 1 ${x} ${y+h-r} V ${y+r} A ${r} ${r} 0 0 1 ${x+r} ${y} Z`:`M ${x} ${y} H ${x+w} V ${y+h} H ${x} Z`}
 const cx=v('cx'),cy=v('cy'),rx=tag==='circle'?v('r'):v('rx'),ry=tag==='circle'?v('r'):v('ry');if(['circle','ellipse'].includes(tag)&&rx>0&&ry>0)return `M ${cx+rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx-rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx+rx} ${cy} Z`;return '';
}
async function svgFilesToShapes(files){const shapes=[];for(const file of [...files].slice(0,60)){if(!/\.svg$/i.test(file.name))continue;try{
 const svgText=await file.text();if(svgText.length>2000000)throw Error('Файл слишком большой');const xml=new DOMParser().parseFromString(svgText,'image/svg+xml');if(xml.querySelector('parsererror')||xml.documentElement.localName!=='svg')throw Error('Неверный SVG');const root=xml.documentElement;
 let vb=(root.getAttribute('viewBox')||'').trim().split(/[\s,]+/).map(Number);if(vb.length!==4||vb.some(v=>!Number.isFinite(v))||vb[2]<=0||vb[3]<=0){const w=parseFloat(root.getAttribute('width'))||100,h=parseFloat(root.getAttribute('height'))||100;vb=[0,0,w,h]}
 const scale=Math.min(90/vb[2],90/vb[3]),x0=5+(90-vb[2]*scale)/2-vb[0]*scale,y0=5+(90-vb[3]*scale)/2-vb[1]*scale;
 const norm=new DOMMatrix([scale,0,0,scale,x0,y0]),parts=[];const allowed=new Set(['path','polygon','polyline','rect','circle','ellipse']);
 function walk(node,matrix){const tag=node.localName?.toLowerCase();const current=matrix.multiply(svgTransformMatrix(node.getAttribute?.('transform')||''));if(allowed.has(tag)){const d=svgPathForNode(node);if(d&&/^[\s\d.eE+\-,MmZzLlHhVvCcSsQqTtAa]+$/.test(d))parts.push({d,matrix:[current.a,current.b,current.c,current.d,current.e,current.f]})}
 for(const child of node.children||[])if(['g',...allowed].includes(child.localName?.toLowerCase()))walk(child,current)}
 walk(root,norm);if(!parts.length||parts.length>500)throw Error('Не найдено поддерживаемых контуров');shapes.push({name:file.name.replace(/\.svg$/i,''),d:'M 0 0',parts});
 }catch(err){console.warn(err);toast('SVG «'+file.name+'»: '+err.message)}}
 if(!shapes.length){toast('Не найдено подходящих SVG');return}app.shapeQueue=shapes.slice(1);shapeModalOpen(shapes[0],'Импорт SVG');}

const builtinFonts=['Arial','Georgia','Verdana','Tahoma','Trebuchet MS','Times New Roman','Impact','Courier New','Roboto','sans-serif'];
const app={mobileRichText:null,resourceFolderId:null,resourceFolderProjectId:null,shapeQueue:[],shapePending:null,doc:null,docs:[],projects:[],currentProjectId:null,fonts:[],selected:null,zoom:.3,drag:null,history:[],historyIndex:0,dirty:false,saveTimer:null,db:null,filter:'template',cropMode:false,cropBefore:null,cropSession:null,pendingImage:null,panelOpen:false,selectedIds:[],guides:[],altDown:false,mouseDoc:null,pinch:null,spaceDown:false,handTool:false,handDrag:null,editingId:null,editorBefore:null,layerClipboard:null,multiMode:false,mobileLayersOpen:false,layerPointer:null,showRulers:true,guideDrag:null,mobilePane:'',scrub:null,contextTarget:null,groupIsolation:null,contextGuide:-1,penTool:false,penDraft:null,penEditId:null,penNode:-1,penHover:null,marqueeTool:false,marqueeKind:'rect',magicTolerance:32,pixelSelection:null,pixelDraft:null,selectionTargetId:null,insertTool:null,insertShape:'rect',fontPreview:null,inkTool:null,inkDraft:null,inkSettings:{size:18,color:'#7457ed',alpha:100,hardness:100,smoothing:48,profile:'round'},maskEditId:null,maskPaintColor:'#000000',maskDraft:null,textToolMode:'horizontal',textDraft:null,textPathDraft:null,altBrushDrag:null};
const canvas=$('#canvas'),ctx=canvas.getContext('2d'),imgCache=new Map();
const rasterCache=new Map(); // data URL -> live offscreen canvas for immediate rendering of strokes
function rememberRaster(src,cv){rasterCache.set(src,cv);if(rasterCache.size>24)rasterCache.delete(rasterCache.keys().next().value)}
function toast(msg){const n=$('#toast');n.textContent=msg;n.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>n.classList.remove('show'),2900)}
function storageWarning(error){console.warn('Локальное хранилище:',error);$('#saveStatus').textContent='Хранение недоступно · сохранение не подтверждено';refreshSaveStatus();toast('Локальное хранилище недоступно: невозможно подтвердить сохранение. Не закрывай приложение')}
let newWorkspace=false;
async function openDB(){try{return await openDatabase({onCreated:()=>{newWorkspace=true},onBlocked:()=>{
 const warning=document.createElement('p');warning.setAttribute('role','alert');
 warning.textContent='Обновление хранилища заблокировано. Сохрани изменения и закрой другие вкладки КАРТОЧНОЙ, затем перезагрузи эту страницу. Изменения здесь не сохраняются.';
 $('#homeWorkspacePane').prepend(warning);
},onVersionChange:()=>{app.db=null;storageWarning('Соединение закрыто: база обновляется в другой вкладке')},onClose:()=>{app.db=null;storageWarning('Соединение закрыто браузером')}})}catch(error){storageWarning(error);return null}}
const workspaceBarrier=createWorkspaceBarrier();
let zipWorkspaceBusy=false,replacementFrozen=false,replacementSealed=false,replacementStopped=false;
const workspaceInstances=createInstanceGuard();
const reportedWriteFailures=new WeakSet();
function reportWriteFailure(error){
 if(reportedWriteFailures.has(error))return;
 if(error instanceof Error)reportedWriteFailures.add(error);
 console.warn('Запись не подтверждена:',error);
 toast('Сохранение не подтверждено. Не закрывай приложение');
}
async function dbOp(store,mode,fn,signal){try{if(!workspaceInstances.writable()||(mode==='readwrite'&&replacementSealed))throw Error('Записи остановлены для замены рабочего пространства');return await workspaceBarrier.track(runStoreRequest(app.db,store,mode,fn,signal),{store,write:mode==='readwrite'})}catch(error){if(mode==='readwrite'&&!signal?.aborted)reportWriteFailure(error);throw error}}
function startupReadFailure(error){app.db?.close();app.db=null;storageWarning(error)}
async function startupWrite(store,record){try{await dbOp(store,'readwrite',s=>s.put(record));return true}catch(error){storageWarning(error);return false}}
async function loadAll(){
 try{app.docs=await dbOp('docs','readonly',s=>s.getAll())||[]}catch(error){startupReadFailure(error)}
 try{app.projects=await dbOp('projects','readonly',s=>s.getAll())||[]}catch(error){startupReadFailure(error)}
 const known=new Set(app.projects.map(p=>p.id));
 const recover=(id,name)=>({id,name,cover:'',resources:[],resourceFolders:[],exportCounters:{},createdAt:Date.now(),updatedAt:Date.now()});
 if(!known.size&&!app.docs.length&&(newWorkspace||!app.db)){
  const first=recover(uid(),'Мой проект');
  await startupWrite('projects',first);app.projects.push(first);
 }
 // Recover a missing parent under its original ID. Only legacy documents
 // without any project identity need a newly allocated recovery ID.
 let legacyId;
 for(const d of app.docs){
  const id=d.projectId||(legacyId||=uid());
  if(!known.has(id)){
   const parent=recover(id,'Восстановленный проект');
   if(app.db&&!await startupWrite('projects',parent))continue;
   app.projects.push(parent);known.add(id);
  }
  if(!d.projectId&&await startupWrite('docs',{...d,projectId:id}))d.projectId=id;
 }
 let remembered='';try{remembered=localStorage.getItem('kartochnaya_current_project')||''}catch(e){}
 app.currentProjectId=app.projects.some(p=>p.id===remembered)?remembered:app.projects.at(0)?.id||null;
 await loadShapeCatalog();
 try{app.fonts=await dbOp('fonts','readonly',s=>s.getAll())||[]}catch(error){startupReadFailure(error)}
 for(const f of app.fonts)await loadFontFace(f);
 await loadBundledRoboto();
}
function availableProjects(){return cloudLibraryHost.storage?.projects()||app.projects}
function currentProject(){return availableProjects().find(p=>p.id===app.currentProjectId)}
async function ensureProject(id){
 const project=availableProjects().find(p=>p.id===id);
 if(!project||deletingProjectId===id||deletedProjectIds.has(id))throw Error('Проект недоступен. Проверь выбранный аккаунт и проект.');
 if(!app.projects.includes(project)){
  const storage=cloudLibraryHost.storage;
  await workspaceBarrier.track(storage.materializeProject(project),{store:'projects',write:true});
  if(!app.projects.includes(project))app.projects.push(project);
 }
 return project;
}
async function persistProject(p){
 if(p.id===deletingProjectId||deletedProjectIds.has(p.id))throw Object.assign(Error('Проект удаляется или уже удалён'),{userMessage:true});
 p.updatedAt=Date.now();
 const prior=availableProjects().find(project=>project.id===p.id);
 if(prior){
  await ensureProject(p.id);
  if((prior.name!==p.name||prior.cover!==p.cover)&&await cloudLibraryHost.storage?.editMetadata(p,prior))return;
 }
 await dbOp('projects','readwrite',store=>store.put(clone(p)));
}
async function persistProjectForUI(p){
 try{await persistProject(p);return true}
 catch(error){
  if(error?.userMessage)toast(error.message);
  else reportWriteFailure(error);
  return false;
 }
}
function projectDocs(pid=app.currentProjectId){return app.docs.filter(d=>d.projectId===pid)}
function useProjectId(id){
 if(id&&!availableProjects().some(p=>p.id===id))return false;
 app.resumeAfterRestore=null;app.resourceFolderId=null;app.resourceFolderProjectId=null;app.currentProjectId=id||null;
 try{if(id)localStorage.setItem('kartochnaya_current_project',id);else localStorage.removeItem('kartochnaya_current_project')}catch(e){}
 renderDocumentTabs();const badge=$('#homeProjectBadge');if(badge)badge.textContent=currentProject()?.name||'Проекты';
 return true;
}

function weightLabel(weight,style=''){
 const labels={100:'Thin',200:'ExtraLight',300:'Light',400:'Regular',500:'Medium',600:'SemiBold',700:'Bold',800:'ExtraBold',900:'Black'};
 return (labels[Number(weight)]||String(weight))+(style==='italic'?' Italic':'');
}
function baseFontFamilies(){return [...new Map([...builtinFonts,...editorFonts().map(f=>normaliseFont(f).family),...systemFonts.families()]
 .map(name=>[name.toLowerCase(),name])).values()]}
function fontFamilies(){const base=baseFontFamilies(),extra=cloudLibraryHost.fontsUI?.cloudFamilies('all')||[];
 if(!extra.length)return base;
 const map=new Map(base.map(n=>[n.toLowerCase(),n]));
 for(const n of extra)if(!map.has(n.toLowerCase()))map.set(n.toLowerCase(),n);
 return [...map.values()];}
function baseFontVariants(family){
 const system=systemFontReference(family);
 if(system)return system.faces.map(face=>[`${face.weight}:${face.style}`,face.face]);
 const variants=editorFonts().filter(f=>normaliseFont(f).family===family);
 if(!variants.length)return [['400','Regular'],['500','Medium'],['600','SemiBold'],['700','Bold'],['800','ExtraBold'],['900','Black']].flatMap(([weight,label])=>[[weight+':normal',label],[weight+':italic',label+' Italic']]);
 return [...new Map(variants.map(f=>[`${f.weight}:${f.style}`,[`${f.weight}:${f.style}`,weightLabel(f.weight,f.style)]])).values()].sort((a,b)=>Number.parseInt(a[0])-Number.parseInt(b[0]));
}
function fontVariants(family){
 const variants=editorFonts().filter(f=>normaliseFont(f).family===family);
 if(!variants.length&&!systemFontReference(family)){
  const cloud=cloudLibraryHost.fontsUI?.cloudVariants(family);
  if(cloud?.length)return cloud;
 }
 return baseFontVariants(family);
}
function regularVariant(family){const options=fontVariants(family);return options.find(x=>x[0]==='400:normal')?.[0]||[...options].sort((a,b)=>Math.abs(parseInt(a[0])-400)-Math.abs(parseInt(b[0])-400)||(a[0].endsWith('normal')?-1:1))[0]?.[0]||'400:normal'}
function chosenVariant(e){return `${e.fontWeight||'400'}:${e.fontStyle||'normal'}`}
function v41ProjectFontFamilies(){
 const pid=app.doc?.projectId||app.currentProjectId;
 const docs=[...app.docs.filter(d=>d.projectId===pid)];
 if(app.doc?.projectId===pid){const ix=docs.findIndex(d=>d.id===app.doc.id);if(ix>=0)docs[ix]=app.doc;else docs.push(app.doc)}
 for(const tab of documentTabSession.tabs){if(tab.doc.projectId!==pid)continue;const ix=docs.findIndex(d=>d.id===tab.doc.id);if(ix>=0)docs[ix]=tab.doc;else docs.push(tab.doc)}
 const names=new Map();for(const d of docs){const slideElements=(d.slides||[]).flatMap(x=>x.elements||[]);for(const e of [...(d.elements||[]),...slideElements])if(e.type==='text'){
  for(const name of [e.fontFamily||'Arial',...(e.textRuns||[]).map(run=>run.style?.fontFamily)].filter(Boolean))
   if(!names.has(name.toLowerCase()))names.set(name.toLowerCase(),name);
 }}return [...names.values()];
}
const v41FontCategories=[['all','Все шрифты'],['custom','Пользовательские'],['system','Системные'],['project','Шрифты проекта']];
let v41DesktopFontCategory='all';
function v41FontsByCategory(category){
 if(category==='custom'){
  const base=app.fonts.map(f=>normaliseFont(f).family),extra=cloudLibraryHost.fontsUI?.cloudFamilies('custom')||[];
  return [...new Map([...base,...extra].map(n=>[n.toLowerCase(),n])).values()];
 }
 if(category==='system')return [...new Set([...systemFonts.families(),...app.fonts.filter(f=>isSystemFont(f.family)).map(f=>f.family)])];
 if(category==='project')return v41ProjectFontFamilies();
 return fontFamilies();
}
function v41FontUnavailable(name){return isSystemFont(name)?!editorFonts().some(f=>f.family===name)&&!systemFonts.has(name)&&!systemFonts.status(name):
 !builtinFonts.some(f=>f.toLowerCase()===name.toLowerCase())&&!editorFonts().some(f=>f.family.toLowerCase()===name.toLowerCase())&&!cloudLibraryHost.fontsUI?.isAvailable(name);}
const fontCloudTags={cloud:'В облаке',pinned:'Офлайн',cached:'Кэш',pending:'Ожидает',loading:'Загрузка…',error:'Ошибка'};
function v41FontOptions(names,chosen){
 const counts=new Map();for(const name of names){const label=fontFamilyLabel(name).toLowerCase();counts.set(label,(counts.get(label)||0)+1)}
 return names.map(f=>{
 const unavailable=v41FontUnavailable(f);
 const cloudStatus=cloudLibraryHost.fontsUI?.statusFor(f);
 const label=fontFamilyLabel(f),source=fontCloudTags[cloudStatus]||(counts.get(label.toLowerCase())>1?(isSystemFont(f)?'ОС':'Файл'):'›');
 return `<button type="button" class="font-family-item ${chosen===f?'current':''}" role="option" data-font-option="${html(f)}" ${unavailable?'disabled title="Семейство не установлено"':''} ${isSystemFont(f)?'':`style="font-family:${html(JSON.stringify(f))}"`}>${html(label)}<span class="${fontCloudTags[cloudStatus]?'font-cloud-tag':''}">${unavailable?'Недоступен':source}</span></button>`;
 }).join('')||'<div class="v41-font-empty">В этой категории нет шрифтов</div>'}
// Show the effective font of the selected characters, not the layer default.
// Range overrides may cover the entire layer while e.fontFamily stays unchanged.
function inspectorFontFamily(e){
 if(!e||e.type!=='text')return e?.fontFamily||'Arial';
 const selected=app.selectedIds.length>1&&picked().every(layer=>layer.type==='text')?picked():[e];
 const families=[];
 for(const layer of selected){
  const spans=richTextSpans(layer);
  const caret=app.editingId===layer.id?app.inlineCaret:null;
  const start=caret?Math.min(caret.start,caret.end):0,end=caret?Math.max(caret.start,caret.end):0;
  let relevant=spans;
  if(caret&&Number.isFinite(start)&&Number.isFinite(end)){
   if(end>start)relevant=spans.filter(span=>span.start<end&&span.end>start);
   else if(spans.length)relevant=[spans.find(span=>span.start<=start&&start<span.end)||spans.at(-1)];
  }
  if(relevant.length)families.push(...relevant.map(span=>span.style.fontFamily));
  else families.push(layer.fontFamily||'Arial');
 }
 const first=families[0]||'Arial';
 return families.every(family=>family===first)?first:null;
}
// Numeric typography fields share the same effective range/caret lookup.
// A run may override the entire layer default; null represents Mixed.
function inspectorFontSize(e){return inspectorNumericTextStyle(e,'fontSize',24)}
function inspectorLetterSpacing(e){return inspectorNumericTextStyle(e,'letterSpacing',0)}
function inspectorLineHeight(e){return inspectorNumericTextStyle(e,'lineHeight',1.15)}
function inspectorStrokeColor(e){
 if(e?.type!=='text')return e?.stroke||'#000000';
 const layers=app.selectedIds.length>1&&picked().every(x=>x.type==='text')?picked():[e],values=[];
 for(const layer of layers){
  const caret=app.editingId===layer.id?app.inlineCaret:null;
  const spans=richTextSpans(layer),selected=!caret?spans:caret.end>caret.start?spans.filter(s=>s.start<caret.end&&s.end>caret.start):[spans.find(s=>s.start<=caret.start&&s.end>caret.start)||spans.at(-1)].filter(Boolean);
  values.push(...(selected.length?selected.map(s=>s.style.stroke):[resolveRichTextStyle(layer).stroke]));
 }
 return values.every(v=>v===values[0])?values[0]:null;
}
function inspectorStrokeStyleValue(e){
 const caret=app.wysiwyg&&app.inlineCaret;
 const values=caret?richTextSpans(e).filter(s=>caret.end>caret.start?s.start<caret.end&&s.end>caret.start:s.start<=caret.start&&s.end>caret.start).map(s=>s.style.strokeStyle):[e.strokeStyle??'solid'];
 return values.length&&values.every(v=>v===values[0])?values[0]:values.length?null:e.strokeStyle??'solid';
}
function inspectorStrokeStyleOptions(e){
 const value=inspectorStrokeStyleValue(e);
 return (value===null?'<option value="" disabled selected>Mixed</option>':'')+[['solid','Сплошная'],['dashed','Пунктирная'],['dotted','Точечная']].map(([key,label])=>`<option value="${key}" ${key===value?'selected':''}>${label}</option>`).join('');
}
function textStrokeControls(e){
 const width=inspectorNumericTextStyle(e,'strokeWidth',0),color=inspectorStrokeColor(e);
 const row=fillRow('Цвет обводки','stroke',color||'#000000');
 return `${color===null?row.replace('>#000000<','>Mixed<'):row}<div class="cols2"><label>Толщина, px<input data-key="strokeWidth" type="number" min="0" max="500" step="1" value="${width===null?'':fmt(width)}"${width===null?' placeholder="Mixed"':''}></label><label>Вид обводки<select data-key="strokeStyle">${inspectorStrokeStyleOptions(e)}</select></label></div>`;
}
function inspectorNumericTextStyle(e,key,fallback){
 if(!e||e.type!=='text')return e?.[key]??fallback;
 const layers=app.selectedIds.length>1&&picked().every(layer=>layer.type==='text')?picked():[e];
 const values=[];
 for(const layer of layers){
  const spans=key==='lineHeight'&&!supportsHorizontalTextLayout(layer)?[]:richTextSpans(layer),caret=app.editingId===layer.id?app.inlineCaret:null;
  let relevant=spans;
  if(caret&&Number.isFinite(caret.start)&&Number.isFinite(caret.end)){
   const start=Math.min(caret.start,caret.end),end=Math.max(caret.start,caret.end);
   if(end>start)relevant=spans.filter(span=>span.start<end&&span.end>start);
   else if(spans.length)relevant=[spans.find(span=>span.start<=start&&start<span.end)||spans.at(-1)];
  }
  if(relevant.length)values.push(...relevant.map(span=>span.style[key]));
  else values.push(resolveRichTextStyle(layer)[key]);
 }
 const first=values[0]??fallback;
 return values.every(value=>sameLineHeight(value,first)||Math.abs(value-first)<1e-6)?first:null;
}
function fontSizeField(e,label='Размер, px'){
 const size=inspectorFontSize(e);
 return `<label>${label}<input data-key="fontSize" type="number" value="${size===null?'':fmt(size)}" min="1" max="100000" step="any" data-step-amount="1"${size===null?' placeholder="Mixed"':''}></label>`;
}
function letterSpacingField(e){
 const spacing=inspectorLetterSpacing(e);
 return `<label>Трекинг<input data-key="letterSpacing" type="number" value="${spacing===null?'':fmt(spacing)}" step=".5"${spacing===null?' placeholder="Mixed"':''}></label>`;
}
function lineHeightField(e){
 const value=inspectorLineHeight(e);
 if(supportsHorizontalTextLayout(e))return lineHeightControl(value);
 return `<label>Интерлиньяж<input data-key="lineHeight" type="number" value="${typeof value==='number'?fmt(value):''}" min=".05" step=".05"${value===null?' placeholder="Mixed"':value==='auto'?' placeholder="Авто"':''}></label>`;
}
function lineHeightUnit(value){return value==='auto'?'auto':isExplicitLineHeight(value)?value.unit:'legacy'}
function lineHeightDisplay(value){return isExplicitLineHeight(value)?value.value:typeof value==='number'?value:''}
function resetLineHeight(value){return lineHeightUnit(value)==='legacy'?resolveRichTextStyle({}).lineHeight:'auto'}
function lineHeightUnitSelect(unit){
 return `<select data-line-height-unit aria-label="Единицы интерлиньяжа">${[...(unit==='legacy'?[['legacy','×']]:[]),['auto','Авто'],['percent','%'],['px','px']].map(([key,label])=>`<option value="${key}" ${unit===key?'selected':''}>${label}</option>`).join('')}</select>`;
}
function lineHeightControl(value){
 const unit=lineHeightUnit(value),legacy=unit==='legacy';
 return `<div class="line-height-control"><label>Интерлиньяж<input data-key="lineHeight" data-line-height-input type="number" min="${legacy?.05:lineHeightMinimum}" ${legacy?'':'max="'+(lineHeightLimits[unit]??lineHeightLimits.percent)+'"'} step="${legacy?.05:'any'}" inputmode="decimal" value="${lineHeightDisplay(value)}" placeholder="${value==null?'Mixed':unit==='auto'?'Авто':''}" ${unit==='auto'?'disabled':''}></label>
 ${lineHeightUnitSelect(unit)}<button type="button" class="mp-spacing-reset" data-line-height-reset title="Сбросить интерлиньяж" aria-label="Сбросить интерлиньяж">${uiIcon('reset')}</button></div>`;
}
function syncLineHeightControl(input,value){
 const unit=lineHeightUnit(value),legacy=unit==='legacy',range=input.type==='range';
 const select=input.closest('.line-height-control').querySelector('[data-line-height-unit]');
 if(legacy&&!select.querySelector('[value=legacy]'))select.prepend(new Option('×','legacy'));
 if(!legacy)select.querySelector('[value=legacy]')?.remove();
 select.value=unit;
 input.min=legacy?(range?.5:.05):lineHeightMinimum;input.step=legacy&&(!input.dataset.mpKey||range)?.05:'any';
 input.disabled=unit==='auto';input.max=legacy?(range?4:''):(range?(unit==='px'?160:400):lineHeightLimits[unit]??lineHeightLimits.percent);
 input.value=lineHeightDisplay(value);input.placeholder=value==null?(input.dataset.mpKey?'Разные':'Mixed'):unit==='auto'?'Авто':'';
}
function readLineHeightInput(input){const unit=input.closest('.line-height-control').querySelector('[data-line-height-unit]').value;return unit==='legacy'?input.valueAsNumber:{unit,value:input.valueAsNumber}}
function convertLineHeight(element,current,unit,size){
 if(unit==='auto')return 'auto';
 size||=resolveRichTextStyle(element).fontSize;
 const rows=(current==='auto'||current==null||!isExplicitLineHeight(current))?richTextEngine.layout(element).rows:null;
 const distance=rows?.length>1?rows[1].baseline-rows[0].baseline:rows?.[0]?.height||lineHeightDistance(current,size);
 return {unit,value:clamp(unit==='px'?distance:100*distance/size,lineHeightMinimum,lineHeightLimits[unit])};
}
function bindLineHeightControl(root,mobile=false){
 const apply=value=>{
  if(mobile){
   if(rejectMobilePanelTarget('lineHeight'))return;
   if(mobileRichFormatting)mobileRichFormatting.session.suspendInput();
   mobileV36Property('lineHeight',value,true);mobileV36SyncTextStyle();
  }else{changeProperty('lineHeight',value,true);syncInspectorFontFamily()}
 };
 root.addEventListener('change',event=>{
  const field=event.target;
  if(!field.matches('[data-line-height-unit]'))return;
  const e=mobile?mobilePanelElement():active()||picked()[0];if(!e)return;
  const current=mobile?mobileV36Style('lineHeight').value:inspectorLineHeight(e);
  apply(convertLineHeight(e,current,field.value,mobile?mobileV36Style('fontSize').value:inspectorFontSize(e)));
 });
 root.addEventListener('click',event=>{
  if(event.target.closest('[data-line-height-reset]'))apply(resetLineHeight(inspectorLineHeight(active()||picked()[0])));
 });
}
// Effective font weight/style may differ from the base layer after a range edit.
function inspectorFontVariant(e){
 if(!e||e.type!=='text')return chosenVariant(e||{});
 const layers=app.selectedIds.length>1&&picked().every(layer=>layer.type==='text')?picked():[e],variants=[];
 for(const layer of layers){
  const spans=richTextSpans(layer),caret=app.editingId===layer.id?app.inlineCaret:null;
  let relevant=spans;
  if(caret&&Number.isFinite(caret.start)&&Number.isFinite(caret.end)){
   const start=Math.min(caret.start,caret.end),end=Math.max(caret.start,caret.end);
   relevant=end>start?spans.filter(span=>span.start<end&&span.end>start):
    spans.length?[spans.find(span=>span.start<=start&&start<span.end)||spans.at(-1)]:[];
  }
  if(relevant.length)variants.push(...relevant.map(span=>span.style.fontWeight+':'+span.style.fontStyle));
  else variants.push(chosenVariant(layer));
 }
 const first=variants[0]||'400:normal';
 return variants.every(variant=>variant===first)?first:null;
}
function inspectorVariantOptions(family,variant){
 const variants=fontVariants(family);
 if(variant&&!variants.some(([key])=>key===variant)){
  const [weight,style]=variant.split(':');variants.unshift([variant,weightLabel(weight,style)]);
 }
 return (variant===null?'<option value="" disabled selected>Mixed</option>':'')+
  variants.map(([key,label])=>`<option value="${html(key)}" ${key===variant?'selected':''}>${html(label)}</option>`).join('');
}
function fontVariantField(e){
 const family=inspectorFontFamily(e)||e?.fontFamily||'Arial',variant=inspectorFontVariant(e);
 return `<label>Начертание<select data-key="fontVariant" data-font-variant-family="${html(family)}">${inspectorVariantOptions(family,variant)}</select></label>`;
}
function fontSelectControl(e){const family=inspectorFontFamily(e);return `<div class="font-control"><span class="font-control-label">Семейство шрифта</span><button type="button" class="font-family-trigger" data-font-open="1" aria-haspopup="listbox" aria-expanded="false"><span data-font-current="1" style="font-family:${family?html(JSON.stringify(family)):'inherit'}">${html(family?fontFamilyLabel(family):'Mixed')}</span><span>⌄</span></button><div class="font-family-menu hidden" role="listbox"><div class="v41-font-filters"><label>Категория: <select data-font-filter="1" aria-label="Категория шрифтов">${v41FontCategories.map(([id,name])=>`<option value="${id}" ${v41DesktopFontCategory===id?'selected':''}>${name}</option>`).join('')}</select></label></div><input class="v41-font-search" data-font-search="1" type="search" placeholder="Поиск шрифта" aria-label="Поиск шрифта"><div class="v41-font-list"></div></div></div>`}
// Avoid changing the value of a property control while its input/change
// callback is applying that exact value to selected text.
let inspectorEditingControl=null;
function syncInspectorFontFamily(){
 syncTextDecorationButtons();syncBaselineShiftControls();syncTextCaseControls();syncParagraphListControls();
 const label=$('#inspector [data-font-current]'),e=active();
 if(!label||e?.type!=='text')return;
 const strokeInput=$('#inspector [data-key="strokeWidth"]');
 if(strokeInput&&document.activeElement!==strokeInput&&strokeInput!==inspectorEditingControl){
  const width=inspectorNumericTextStyle(e,'strokeWidth',0);strokeInput.value=width===null?'':fmt(width);strokeInput.placeholder=width===null?'Mixed':'';
 }
 const strokeRow=$('#inspector [data-fill-open="stroke"]');
 if(strokeRow){const color=inspectorStrokeColor(e);strokeRow.querySelector('.fill-value').textContent=color?color.toUpperCase():'Mixed';strokeRow.querySelector('.fill-preview').style.background=color||'repeating-linear-gradient(45deg,#888 0 4px,#ddd 4px 8px)';}
 const strokeStyle=$('#inspector [data-key="strokeStyle"]');if(strokeStyle&&strokeStyle!==inspectorEditingControl){const value=inspectorStrokeStyleValue(e);if(strokeStyle.value!==(value??'')||!!strokeStyle.querySelector('option[value=""]')!==(value===null))strokeStyle.innerHTML=inspectorStrokeStyleOptions(e);}
 const family=inspectorFontFamily(e);
 label.textContent=family?fontFamilyLabel(family):'Mixed';
 label.style.fontFamily=family?JSON.stringify(family):'inherit';
 const sizeInput=$('#inspector [data-key="fontSize"]');
 if(sizeInput&&document.activeElement!==sizeInput&&sizeInput!==inspectorEditingControl){
  const size=inspectorFontSize(e);
  sizeInput.value=size===null?'':fmt(size);
  sizeInput.placeholder=size===null?'Mixed':'';
 }
 const spacingInput=$('#inspector [data-key="letterSpacing"]');
 if(spacingInput&&document.activeElement!==spacingInput&&spacingInput!==inspectorEditingControl){
  const spacing=inspectorLetterSpacing(e);
  spacingInput.value=spacing===null?'':fmt(spacing);
  spacingInput.placeholder=spacing===null?'Mixed':'';
 }
 const heightInput=$('#inspector [data-key="lineHeight"]');
 if(heightInput&&document.activeElement!==heightInput&&heightInput!==inspectorEditingControl){
  const value=inspectorLineHeight(e);
  if(heightInput.hasAttribute('data-line-height-input'))syncLineHeightControl(heightInput,value);
  else{heightInput.value=typeof value==='number'?fmt(value):'';heightInput.placeholder=value===null?'Mixed':value==='auto'?'Авто':''}
 }
 const variantSelect=$('#inspector select[data-key="fontVariant"]');
 if(variantSelect&&document.activeElement!==variantSelect&&variantSelect!==inspectorEditingControl){
  const variantFamily=family||e.fontFamily||'Arial',variant=inspectorFontVariant(e);
  if(variantSelect.dataset.fontVariantFamily!==variantFamily){
   variantSelect.innerHTML=inspectorVariantOptions(variantFamily,variant);
   variantSelect.dataset.fontVariantFamily=variantFamily;
  }else{
   const mixed=variantSelect.querySelector('option[value=""]');
   if(variant===null&&!mixed){const option=new Option('Mixed','');option.disabled=true;variantSelect.insertBefore(option,variantSelect.firstChild);}
   if(variant!==null&&mixed)mixed.remove();
   if(variant!==null&&![...variantSelect.options].some(option=>option.value===variant)){
    const [weight,style]=variant.split(':');variantSelect.add(new Option(weightLabel(weight,style),variant));
   }
  }
  variantSelect.value=variant??'';
 }
 const menu=label.closest('.font-control')?.querySelector('.font-family-menu');
 if(menu&&!menu.classList.contains('hidden'))for(const opt of menu.querySelectorAll('[data-font-option]'))opt.classList.toggle('current',opt.dataset.fontOption===family);
}
function v41RefreshDesktopFonts(menu){if(!menu)return;const searchInput=menu.querySelector('[data-font-search]'),term=(searchInput?.value||'').toLowerCase().trim();const selected=inspectorFontFamily(active());menu.querySelector('.v41-font-list').innerHTML=v41FontOptions(v41FontsByCategory(v41DesktopFontCategory).filter(n=>fontFamilyLabel(n).toLowerCase().includes(term)),selected);menu.querySelector('[data-font-filter]').value=v41DesktopFontCategory;const uiSearch=$('#inspector [data-ui-font-search]'),uiFilter=$('#inspector [data-ui-font-filter]');if(uiSearch&&document.activeElement!==uiSearch&&uiSearch.value!==(searchInput?.value||''))uiSearch.value=searchInput?.value||'';if(uiFilter&&uiFilter.value!==v41DesktopFontCategory)uiFilter.value=v41DesktopFontCategory;}
const fontResources=createFontResources({createFace:(...args)=>new FontFace(...args),fontSet:document.fonts});
const systemFonts=createSystemFonts({
 findFile:face=>exactFileForFace(face,app.fonts),
 query:typeof window.queryLocalFonts==='function'?()=>window.queryLocalFonts():null,
 createFace:(...args)=>new FontFace(...args),fontSet:document.fonts,
});
try{systemFonts.restore(JSON.parse(localStorage.getItem('karto_manual_fonts')||'[]'))}catch{}
const systemFontWarnings=new Set();
let systemFontRepaint=0;
function fontLibraryChanged(){
 systemFonts.filesChanged();
 systemFontWarnings.clear();
 richTextEngine.invalidate();
}
function registerImportedFaces(faces){
 if(!faces.length)return;
 fontResources.register(faces);
 fontLibraryChanged();
 systemFontUpdated();
}
function systemFontUpdated(){
 if(systemFontRepaint)return;
 systemFontRepaint=requestAnimationFrame(()=>{
  systemFontRepaint=0;richTextEngine.invalidate();
  if(homeVisible())renderLibrary();
  else{paint();refreshLayers();refreshSeriesResources()}
  app.mobileRichText?.view?.schedulePreview();
 });
}
function storedSystemFace({family,weight,style}){
 return app.fonts.find(font=>font.family===family&&String(font.weight)===String(weight)&&font.style===style);
}
function prepareSystemFace(family,weight='400',style='normal',warn=false){
 const exact=storedSystemFace({family,weight,style})
  &&[...document.fonts].some(face=>face.family.replaceAll('"','')===family&&face.weight===String(weight)&&face.style===style&&face.status==='loaded');
 if(exact)return Promise.resolve(true);
 const task=systemFonts.request(family,weight,style);
 if(task.started)task.completion.then(ready=>{if(ready){richTextEngine.invalidate();systemFontUpdated()}});
 if(warn){
  const key=JSON.stringify([family,weight,style]);
  if(!systemFontWarnings.has(key)){
   systemFontWarnings.add(key);
   task.completion.then(ready=>{if(!ready)toast('Системное начертание недоступно: '+fontFamilyLabel(family)+' · '+weightLabel(weight,style)+'. Используется Roboto')});
  }
 }
 return task.completion;
}
async function loadFontFace(f){normaliseFont(f);try{
 await prepareCanvasResources({images:[],fonts:[{family:f.family}]},{prepareFont:()=>fontResources.load(f)});
 return true;
}catch(e){console.warn('Font load failure',f.name,e);toast('Не удалось загрузить '+fontFamilyLabel(f.family||f.name));return false}}
// A document may contain multiple fully editable canvases. The original root
// fields continue to point at the active canvas for the existing paint engine.
// Windows-safe names, used consistently for live card titles and PNG downloads.
function sanitizeCardTitle(value){return String(value??'').replace(/[\r\n\t]+/g,' ').replace(/[\\\/:*?"'«»„“”.,]/g,'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().replace(/[ .]+$/,'').slice(0,120)||'Без названия'}
function cardTitleSource(d){if(!d)return null;
 if(d.type==='card'&&d.slides?.length){for(let i=0;i<d.slides.length;i++){
  const elems=i===d.activeSlideIndex?d.elements:d.slides[i].elements;
  const e=elems?.find(x=>x.type==='text'&&x.isTitleLayer);if(e)return e;
 }}return d.elements?.find(x=>x.type==='text'&&x.isTitleLayer)||null}
function syncAutoCardTitle(d=app.doc){if(!d||d.type!=='card'||d.hasCustomName)return false;const source=cardTitleSource(d);if(!source)return false;const next=sanitizeCardTitle(source.text);if(d.title===next)return false;d.title=next;if(d===app.doc)renderDocumentTabs();return true}
function markCardNameManual(d=app.doc){if(d?.type==='card')d.hasCustomName=true}
function resetAutoCardName(){const d=app.doc;if(d?.type!=='card')return;if(document.activeElement?.matches?.('[data-doc=\"title\"]'))document.activeElement.blur();d.hasCustomName=false;syncAutoCardTitle(d);commit('Автоматическое название карточки');refreshInspector();renderDocumentTabs()}

function makeSlideFromDoc(d){const s={id:uid(),label:'',createdAt:Date.now()};for(const key of SLIDE_FIELDS)if(d[key]!==undefined)s[key]=clone(d[key]);return s}
function hasSlides(d){return Array.isArray(d?.slides)&&d.slides.length>0}
function cloneDocumentGraph(source){return remapDocumentGraph(source,uid,{reservedIds:app.docs.flatMap(canvasGraphIds)})}
function ensureDocumentSlides(d,create=d?.type==='card'){
 if(!hasSlides(d)){
  if(!create)return;
  d.slides=[makeSlideFromDoc(d)];d.activeSlideIndex=0;
 }
 d.activeSlideIndex=clamp(Math.trunc(Number(d.activeSlideIndex)||0),0,d.slides.length-1);
 for(const slide of d.slides){slide.id ||= uid();slide.elements ||= [];slide.groups ||= [];slide.background ||= '#ffffff';slide.width ||= d.width;slide.height ||= d.height}
}
// Keep absent optional defaults in old slides until their effective values change.
function syncCurrentSlide(d=app.doc){ensureDocumentSlides(d);const old=d?.slides?.[d.activeSlideIndex];if(!old)return;for(const key of SLIDE_FIELDS)if(d[key]!==undefined){if(old[key]===undefined&&((key==='backgroundAlpha'&&d[key]===100)||(['rulers','palette'].includes(key)&&Array.isArray(d[key])&&!d[key].length)))continue;old[key]=clone(d[key])}}
function slideAsDoc(d,index){if(!hasSlides(d))return d;
 const i=Math.max(0,Math.min(d.slides.length-1,index));const item={...d,rulers:[],palette:[],backgroundAlpha:100};for(const key of SLIDE_FIELDS)if(d.slides[i]?.[key]!==undefined)item[key]=d.slides[i][key];return item;
}
function applySlideToRoot(d,index){
 const slide=d.slides?.[index];if(!slide)return;d.rulers=[];d.palette=[];d.backgroundAlpha=100;for(const key of SLIDE_FIELDS)if(slide[key]!==undefined)d[key]=clone(slide[key]);d.activeSlideIndex=index;boundaryRememberDoc(d);
}
function newDoc({title='Новый шаблон',width=1080,height=1350,type='template'}={}){return {id:uid(),projectId:app.currentProjectId,title,type,width,height,background:'#ffffff',backgroundAlpha:100,palette:[],rulers:[],elements:[],createdAt:Date.now(),updatedAt:Date.now()}}
function defaultElement(type){const d=app.doc,W=d.width,H=d.height,base=Math.min(W,H),w=base*.65,h=base*.35;const common={id:uid(),type,name:types[type],x:Math.round((W-w)/2),y:Math.round((H-h)/2),w:Math.round(w),h:Math.round(h),rotation:0,opacity:100,visible:true,locked:false,fillType:'solid',fillOpacity:100,fill:'#ab92fb',fill2:'#fb8c67',gradientAngle:90,fillAlpha1:100,fillAlpha2:100,stroke:'#161926',strokeWidth:0,corner:0,imageSrc:'',cropX:0,cropY:0,cropZoom:1,cropRotation:0,imageFit:'fill'};if(type==='path')return {...common,name:'Контур Безье',pathNodes:[],pathClosed:true,strokeWidth:3};if(type==='text')return {...common,name:'Заголовок',text:'Ваш заголовок',w:Math.round(base*.8),h:Math.round(base*.22),x:Math.round(base*.1),fontSize:Math.round(base*.078),autoFontSize:true,fontFamily:'Arial',fontWeight:'400',textColor:'#10121a',textAlign:'left',lineHeight:1.1,letterSpacing:0};if(type==='image')return {...common,name:'Фото',w:Math.round(base*.8),h:Math.round(base*.8),x:Math.round((W-base*.8)/2),y:Math.round((H-base*.8)/2),fillType:'image'};if(type==='circle')return {...common,w:Math.round(base*.48),h:Math.round(base*.48),x:Math.round((W-base*.48)/2),y:Math.round((H-base*.48)/2)};if(type==='star')return {...common,w:Math.round(base*.4),h:Math.round(base*.4),x:Math.round((W-base*.4)/2),y:Math.round((H-base*.4)/2)};return common}
function exampleDoc(){const d=newDoc({title:'Афиша · пример',width:1080,height:1350});const mk=(type,o)=>({ ...defaultLike(type),...o,id:uid(),type});function defaultLike(type){return {name:types[type],x:0,y:0,w:300,h:200,rotation:0,opacity:100,visible:true,locked:false,fillType:'solid',fillOpacity:100,fill:'#12151a',fill2:'#d9ff00',gradientAngle:90,fillAlpha1:100,fillAlpha2:100,stroke:'#000000',strokeWidth:0,corner:0,imageSrc:'',cropX:0,cropY:0,cropZoom:1,cropRotation:0,imageFit:'fill'}}
const tx=(text,x,y,w,h,size,color,weight='700',name=text)=>mk('text',{name,text,x,y,w,h,fontSize:size,fontFamily:'Arial',fontWeight:weight,textColor:color,textAlign:'left',lineHeight:1.06,letterSpacing:0});
d.background='#f5f3ed';d.elements=[mk('rect',{name:'Тёмная подложка',x:0,y:0,w:1080,h:830,fill:'#22252b'}),mk('rect',{name:'Градиент для фото',x:0,y:550,w:1080,h:410,fillType:'gradient',fill:'#22252b',fill2:'#f5f3ed',gradientAngle:90}),mk('star',{name:'Салатовая звезда',x:-105,y:290,w:400,h:400,rotation:20,fill:'#d4fc15'}),mk('star',{name:'Фиолетовая звезда',x:840,y:640,w:270,h:270,rotation:-12,fill:'#ab79fa'}),tx('ТУМАН • ПОСТЫ',58,64,500,65,45,'#ffffff','900','Логотип'),mk('rect',{name:'Рубрика: плашка',x:58,y:930,w:177,h:49,fill:'#d4fc15'}),tx('КОНЦЕРТ',70,935,150,43,31,'#161716','800','Рубрика'),tx('КОНЦЕРТ ГРУППЫ',58,1006,980,67,68,'#16171a','900','Заголовок'),tx('«НАЗВАНИЕ ГРУППЫ»',58,1084,970,74,65,'#16171a','900','Название'),tx('●  Место проведения',58,1235,590,58,31,'#16171a','400','Место'),tx('▦  26 сентября',720,1235,330,58,29,'#16171a','400','Дата')];return d}
function ensureGroupData(d){
 d.groups ||= [];
 const known=new Set(d.groups.map(g=>g.id));
 for(const e of d.elements)if(e.groupId&&!known.has(e.groupId)){
  d.groups.push({id:e.groupId,name:e.groupLabel||'Группа',parentId:null,collapsed:false,visible:true,locked:false});known.add(e.groupId)
 }
 for(const g of d.groups){if(g.visible===undefined)g.visible=true;if(g.locked===undefined)g.locked=false;}
}
function groupInfo(id){return app.doc?.groups?.find(g=>g.id===id)||null}
function groupAncestor(child,parent){let g=groupInfo(child),guard=0;while(g&&guard++<100){if(g.id===parent)return true;g=groupInfo(g.parentId)}return false}
function groupMembers(id){return app.doc.elements.filter(e=>e.groupId&&groupAncestor(e.groupId,id))}
// Inherited group flags never overwrite an individual layer's own settings.
// Keep a document argument for rendering inactive canvases in a series and exporting PNG.
function ancestorGroups(groupId,doc=app.doc){
 const groups=doc?.groups||[],chain=[],seen=new Set();let id=groupId;
 while(id&&!seen.has(id)){seen.add(id);const g=groups.find(x=>x.id===id);if(!g)break;chain.push(g);id=g.parentId||null;}
 return chain;
}
function isLayerVisible(e,doc=app.doc){return !!e&&e.visible!==false&&!ancestorGroups(e.groupId,doc).some(g=>g.visible===false)}
function isLayerLocked(e,doc=app.doc){return !!e&&(e.locked===true||ancestorGroups(e.groupId,doc).some(g=>g.locked===true))}
function groupEffectiveVisible(g,doc=app.doc){return !!g&&!ancestorGroups(g.id,doc).some(p=>p.visible===false)}
function groupEffectiveLocked(g,doc=app.doc){return !!g&&ancestorGroups(g.id,doc).some(p=>p.locked===true)}
function groupDescendantIds(id){return app.doc.groups.filter(g=>groupAncestor(g.id,id)).map(g=>g.id)}
function expandSelection(ids,isolated=false){if(!app.doc)return [];if(isolated)return ids;const chosen=new Set(ids);for(const id of ids){const e=app.doc.elements.find(x=>x.id===id);if(e?.groupId){let g=groupInfo(e.groupId);while(g?.parentId)g=groupInfo(g.parentId);if(g)for(const m of groupMembers(g.id))chosen.add(m.id)}}return app.doc.elements.filter(e=>chosen.has(e.id)).map(e=>e.id)}
function selectGroup(id,toggle=false){
 const members=groupMembers(id).map(e=>e.id);
 const gs=toggle?[...(app.selectedGroupIds||[])]:[];
 if(toggle&&gs.includes(id))gs.splice(gs.indexOf(id),1);else gs.push(id);
 const els=new Set(toggle?app.selectedIds:[]);
 if(toggle&&app.selectedGroupIds?.includes(id))for(const x of members)els.delete(x);else for(const x of members)els.add(x);
 setSelected([...els],true);
 app.selectedGroupIds=gs;
 app.focusGroupId=gs.length===1?gs[0]:null;
 refreshLayers();refreshInspector();updateQuickBubble();
}
// A folder operation is atomic, including empty locked subfolders.
function protectedGroup(id){
 return groupEffectiveLocked(groupInfo(id)) ||
  groupDescendantIds(id).some(child=>groupInfo(child)?.locked) ||
  groupMembers(id).some(e=>e.locked);
}
function rejectLocked(){
 toast('Сначала разблокируй слой или группу в списке слоёв');
 return false;
}
function setTitleLayer(layer,enabled){
 if(layer?.type!=='text')return;
 const previous=app.doc.elements.filter(e=>e.isTitleLayer&&e.type==='text');
 if(isLayerLocked(layer)||previous.some(e=>isLayerLocked(e)))return rejectLocked();
 if(enabled&&layer.isTitleLayer&&previous.length===1)return;
 for(const e of previous)e.isTitleLayer=false;
 layer.isTitleLayer=enabled;
 syncAutoCardTitle();commit('Заголовок карточки');refreshLayers();refreshInspector();
}
function toggleLayerLocks(){
 const targets=picked().filter(e=>!groupEffectiveLocked(groupInfo(e.groupId)));
 if(!targets.length)return rejectLocked();
 const locked=!targets.every(e=>e.locked);
 for(const e of targets)e.locked=locked;
 if(locked)cancelCropIfTargetLocked();
 commit();refreshLayers();refreshInspector();updateQuickBubble();
}
function groupSelected(){
 if(picked().some(e=>isLayerLocked(e))||app.selectedGroupIds?.some(protectedGroup))return rejectLocked();
 const id=uid();let plan;
 try{plan=planLayerGroup(app.doc,app.selectedIds,app.selectedGroupIds||[],id)}catch(error){toast(error.message);return false}
 const grp={id,name:'Группа '+(()=>{let n=1;while(app.doc.groups.some(g=>g.name==='Группа '+n))n++;return n})(),parentId:plan.parentId,collapsed:false,visible:true,locked:false};
 rememberLayerSelection();
 app.doc.groups.push(grp);
 for(const e of plan.leaves){e.groupId=grp.id;delete e.groupLabel}
 for(const g of plan.roots)g.parentId=grp.id;
 app.doc.elements=plan.elements;
 const from=groupMembers(grp.id);
 setSelected(from.map(e=>e.id),true);app.selectedGroupIds=[grp.id];app.focusGroupId=grp.id;commit();refreshLayers();refreshInspector();toast('Группа создана');return true;
}
function ungroupSelected(){
 const targets=(app.selectedGroupIds?.length?app.selectedGroupIds:app.focusGroupId?[app.focusGroupId]:[]);
 // Legacy selection of all sibling members also supports Ctrl+G to ungroup.
 if(!targets.length){const a=picked(),g=a[0]?.groupId;if(g&&groupMembers(g).length===a.length&&a.every(e=>groupAncestor(e.groupId,g)))targets.push(g)}
 if(!targets.length)return;
 if(targets.some(protectedGroup))return rejectLocked();
 rememberLayerSelection();
 for(const id of [...new Set(targets)]){
  const g=groupInfo(id);if(!g)continue;
  for(const e of app.doc.elements)if(e.groupId===id)e.groupId=g.parentId||null;
  for(const child of app.doc.groups)if(child.parentId===id)child.parentId=g.parentId||null;
  app.doc.groups=app.doc.groups.filter(x=>x.id!==id)
 }
 app.selectedGroupIds=[];app.focusGroupId=null;commit();refreshLayers();refreshInspector();toast('Группа разгруппирована');
}
function isOneGroup(){if(app.selectedGroupIds?.length===1){const id=app.selectedGroupIds[0],members=groupMembers(id);return members.length===app.selectedIds.length&&members.every(m=>app.selectedIds.includes(m.id))}const a=picked(),g=a[0]?.groupId;return a.length>0&&g&&a.every(e=>e.groupId===g)&&groupMembers(g).length===a.length}
function toggleGroup(){if(isOneGroup())ungroupSelected();else groupSelected()}
// Clipboard stores the selected graph, including explicit group entities.
function selectedCanvasGraph(elements=picked(),inferGroups=false){
 const groupIds=[...(app.selectedGroupIds||[])];
 if(inferGroups){const ids=new Set(elements.map(e=>e.id));for(const g of app.doc.groups||[]){const members=groupMembers(g.id);if(members.length&&members.every(e=>ids.has(e.id)))groupIds.push(g.id)}}
 return selectCanvasGraph(cropConfirmedDocument(app.doc),elements.map(e=>e.id),groupIds);
}
function appendCanvasGraph(source,offset=0,suffix=' копия',preserveExternal=true){
 const graph=remapCanvasGraph(source,uid,{selection:true,reservedIds:canvasGraphIds(app.doc),availableElementIds:preserveExternal?app.doc.elements.map(e=>e.id):[],availableGroupIds:preserveExternal?(app.doc.groups||[]).map(g=>g.id):[]});
 for(const g of graph.groups||[])g.name+=suffix;
 for(const e of graph.elements){e.x+=offset;e.y+=offset;e.name+=suffix}
 app.doc.groups.push(...(graph.groups||[]));
 const copiedIds=new Set(graph.elements.map(e=>e.id));
 for(const e of graph.elements){
  // A lone clipped copy must stay in the available base's stacking chain. The
  // renderer intentionally derives clipping from order; append would mask it
  // against an unrelated last layer despite a correct clipBaseId.
  const base=e.clipped&&!copiedIds.has(e.clipBaseId)?app.doc.elements.findIndex(item=>item.id===e.clipBaseId):-1;
  if(base>=0&&(app.doc.elements[base].groupId||null)===(e.groupId||null)){
   let at=base+1;while(at<app.doc.elements.length&&app.doc.elements[at].clipped&&(app.doc.elements[at].groupId||null)===(e.groupId||null))at++;
   app.doc.elements.splice(at,0,e);
  }else app.doc.elements.push(e);
 }
 return graph.elements.map(e=>e.id);
}
function copyLayers(){const a=picked();if(!a.length)return;app.layerClipboard={...selectedCanvasGraph(a),documentId:app.doc.id,slideId:app.doc.slides?.[app.doc.activeSlideIndex]?.id};toast('Скопировано слоёв: '+a.length)}
function pasteLayers(offset=24){if(!app.layerClipboard?.elements.length)return;const source=app.layerClipboard,sameCanvas=source.documentId===app.doc.id&&source.slideId===app.doc.slides?.[app.doc.activeSlideIndex]?.id;const ids=appendCanvasGraph(source,offset,' копия',sameCanvas);setSelected(ids,true);commit();toast('Вставлено слоёв: '+ids.length)}
function reorderLayer(sourceId,targetId,edge='before',sourceGroupId=null,targetGroupId=null){
 const all=app.doc.elements,sg=sourceGroupId||null,tg=targetGroupId||null;
 if(sg&&protectedGroup(sg))return rejectLocked();
 if(!sg&&isLayerLocked(all.find(e=>e.id===sourceId)))return false;
 if((sg&&tg&&groupAncestor(tg,sg))||(sg&&sg===tg))return false;
 const moving=sg?groupMembers(sg):all.filter(e=>e.id===sourceId);if(!moving.length)return false;
 const dest=edge==='inside'&&tg?tg:tg?(groupInfo(tg)?.parentId||null):(all.find(e=>e.id===targetId)?.groupId||null);
 if(groupEffectiveLocked(groupInfo(dest)))return rejectLocked();
 const movingIds=new Set(moving.map(e=>e.id));
 const targetBlock=tg?groupMembers(tg):all.filter(e=>e.id===targetId);
 if(!tg&&movingIds.has(targetId))return false;
 const remaining=all.filter(e=>!movingIds.has(e.id));
 let pos=remaining.length;
 if(edge==='inside'&&tg){pos=remaining.findIndex(e=>e.groupId&&groupAncestor(e.groupId,tg));if(pos<0)pos=remaining.length;}
 else if(targetBlock.length){const tgt=targetBlock.filter(e=>!movingIds.has(e.id));if(!tgt.length)return false;const indices=tgt.map(e=>remaining.indexOf(e));pos=edge==='before'?Math.max(...indices)+1:Math.min(...indices)}
 remaining.splice(pos,0,...moving);app.doc.elements=remaining;

 if(sg){const g=groupInfo(sg);if(g)g.parentId=dest}
 else if(moving[0])moving[0].groupId=dest;
 for(const child of app.doc.elements)if(child.clipped&&!isLayerLocked(child)){const base=findClipBase(app.doc,child);if(!base){child.clipped=false;delete child.clipBaseId}else child.clipBaseId=base.id}
 commit();refreshLayers();return true;
}
function layerRows(){
 const d=app.doc;ensureGroupData(d);
 const out=[],all=[...d.elements].reverse();
 const score=id=>{const members=groupMembers(id);return Math.max(-1,...members.map(e=>d.elements.indexOf(e)))};
 function walk(parent,depth){
  const items=[...d.groups.filter(g=>(g.parentId||null)===parent).map(g=>({kind:'group',groupId:g.id,score:score(g.id),name:g.name})),...all.filter(e=>(e.groupId||null)===parent).map(e=>({kind:'item',id:e.id,e,score:d.elements.indexOf(e)}))];
  items.sort((a,b)=>b.score-a.score);
  for(const item of items){out.push({...item,depth});if(item.kind==='group'&&!groupInfo(item.groupId).collapsed)walk(item.groupId,depth+1)}
 }
 walk(null,0);return out;
}
// Exact silhouette of the two overlapping T glyphs supplied for text layers.
// The vector follows the reference bitmap contours, but inherits the UI color.
const textLayerIcon='<svg class="text-layer-glyph" viewBox="0 0 512 512" aria-hidden="true" focusable="false"><path d="M0 32H351V127H320V64H191V447H255V479H96V448H160V64H32V127H0Z M224 160H511V223H480V192H383V447H447V479H288V448H352V192H256V223H224Z"/></svg>';
function layerThumbnail(e){
 try{
  const thumb=document.createElement('canvas');thumb.width=46;thumb.height=36;
  const c=thumb.getContext('2d');c.clearRect(0,0,46,36);
  c.fillStyle='#ffffff';c.fillRect(0,0,46,36);c.fillStyle='#e7e7eb';for(let y=0;y<36;y+=8)for(let x=0;x<46;x+=8)if((x/8+y/8)%2<1)c.fillRect(x,y,8,8);
  const b=boundsOf(e),w=Math.max(1,b.right-b.x),h=Math.max(1,b.bottom-b.y),scale=Math.min(42/w,32/h);
  c.setTransform(scale,0,0,scale,23-scale*(b.x+b.right)/2,18-scale*(b.y+b.bottom)/2);paintMaskedBase(c,e,app.doc);
  return thumb.toDataURL('image/png');
 }catch(err){return ''}
}
// Containers express hierarchy; rows keep a fixed local inset on both surfaces.
function renderLayerTree(renderRow){
 const rows=layerRows();let result='',open=0;
 for(const row of rows){
  while(open>row.depth){result+='</div></section>';open--}
  if(row.kind==='group'){
   const g=groupInfo(row.groupId),selected=(app.selectedGroupIds||[]).includes(g.id);
   result+=`<section class="layer-group ${selected?'selected-group':''}" data-group-container="${g.id}">${renderRow(row)}<div class="group-children" ${g.collapsed?'hidden':''}>`;open++;
  }else result+=renderRow(row);
 }
 while(open-- >0)result+='</div></section>';
 return result||'<div class="empty-state">Нет слоёв</div>';
}
function folderToggle(g){return `<button type="button" class="folder-toggle" data-folder-toggle="${g.id}" aria-expanded="${!g.collapsed}" aria-label="${g.collapsed?'Развернуть':'Свернуть'} группу" title="${g.collapsed?'Развернуть':'Свернуть'}">${uiIcon(g.collapsed?'chevronRight':'chevronDown')}</button>`}
function compactLayerIcon(e){
 return uiIcon(Object.hasOwn(iconPaths,e.type)?e.type:'rect');
}
function layerHTML(mobile=false){if(mobile)return mobileLayerHTML();
 const compact=document.body.classList.contains('compact-layers');
 return renderLayerTree(row=>{
 const group=row.kind==='group',e=row.e,g=group?groupInfo(row.groupId):null;
 const selected=group?(app.selectedGroupIds||[]).includes(row.groupId):app.selectedIds.includes(row.id);
 const maskBase=!group&&findClipBase(app.doc,e);
 const effectiveVisible=group?groupEffectiveVisible(g):isLayerVisible(e);
 const effectiveLocked=group?groupEffectiveLocked(g):isLayerLocked(e);
 const icon=group?uiIcon('folder'):compact?compactLayerIcon(e):e.type==='text'?textLayerIcon:
  `<img draggable="false" src="${layerThumbnail(e)}" alt="">`;
 return `<div class="${mobile?'mobile-layer':'layer'} layer-sort ${selected?'selected active':''} ${group?'group-row':''} ${e?.clipped?'clipped-row':''} ${!effectiveVisible?'tree-hidden':''} ${effectiveLocked?'tree-locked':''}" style="--depth:${row.depth}" data-layer="${group?'':row.id}" data-sort="${group?row.groupId:row.id}" ${group?`data-group-id="${row.groupId}"`:''} draggable="false">
  ${!group&&e.clipped&&maskBase?`<span class="clip-tag" title="Обтравочная маска">↳</span>`:''}
  ${group?folderToggle(g):''}
  <span class="layer-symbol layer-thumb ${group?'folder-icon':''} ${!compact&&e?.type==='text'?'text-layer-thumb':''} ${!group&&app.maskEditId!==e.id&&selected?'layer-image-active':''}" ${!group?`data-select-layer-thumb="${e.id}" title="Редактировать содержимое слоя"`:``}>${icon}</span>${!group&&e.layerMaskSrc?`<span class="layer-mask-link" title="Связь слоя и маски">♧</span><button type="button" class="layer-mask-thumb ${app.maskEditId===e.id?'active':''}" data-select-mask="${e.id}" title="Выбрать маску · правый клик — действия с маской" aria-label="Выбрать маску слоя"><img src="${e.layerMaskSrc}" alt="Маска"></button>`:''}
  ${mobile?`<span class="mobile-drag-handle" title="Перетащить слой" aria-label="Перетащить слой">⠿</span>`:''}<span class="layer-name" data-rename="${group?g.id:e.id}" title="${html(group?g.name:e.name)} · Двойной клик — переименовать">${html(group?g.name:e.name)}</span>
  <span class="layer-actions">${!group&&e?.type==='text'?`<button type="button" class="layer-title-button ${e.isTitleLayer?'active':''}" data-title-toggle="${e.id}" aria-pressed="${e.isTitleLayer?'true':'false'}" title="Использовать как заголовок карточки" aria-label="Использовать как заголовок карточки">H1</button>${e.isTitleLayer&&app.doc.type==='card'&&app.doc.hasCustomName?`<button type="button" class="layer-title-button" data-reset-autoname="true" title="Вернуть автоматическое название карточки" aria-label="Вернуть автоматическое название карточки">↻</button>`:''}`:''}<button type="button" data-layeract="lock" data-kind="${group?'group':'layer'}" data-id="${group?g.id:e.id}" title="${effectiveLocked?'Разблокировать':'Заблокировать'} ${group?'группу':'слой'}" aria-label="${effectiveLocked?'Разблокировать':'Заблокировать'} ${group?'группу':'слой'}">${uiIcon(effectiveLocked?'lock':'unlock')}</button><button type="button" data-layeract="visibility" data-kind="${group?'group':'layer'}" data-id="${group?g.id:e.id}" title="${effectiveVisible?'Скрыть':'Показать'} ${group?'группу':'слой'}" aria-label="${effectiveVisible?'Скрыть':'Показать'} ${group?'группу':'слой'}">${uiIcon(effectiveVisible?'eye':'eyeOff')}</button></span>
  ${!group&&findClipBase(app.doc,e)?`<span class="layer-clip-hit" data-clip-layer="${e.id}" title="Alt+клик — ${e.clipped?'снять':'создать'} обтравочную маску"></span>`:''}
 </div>`})}

// v0.40: Mobile rows use the same layerRows / group entities as desktop.
const mobileLayerChoice=new Set();let mobileLayerMulti=false;
function mobileLayerKey(row){return row.kind==='group'?'g:'+row.groupId:'l:'+row.id}
function mobileLayerHTML(){return renderLayerTree(row=>{
 const group=row.kind==='group',g=group?groupInfo(row.groupId):null,e=row.e;
 const id=group?row.groupId:row.id,key=mobileLayerKey(row);
 const selected=mobileLayerMulti?mobileLayerChoice.has(key):(group?(app.selectedGroupIds||[]).includes(id):app.selectedIds.includes(id));
 const shown=group?groupEffectiveVisible(g):isLayerVisible(e),locked=group?groupEffectiveLocked(g):isLayerLocked(e);
 const ancestors=ancestorGroups(group?g.parentId:e.groupId);
 const inheritedHidden=ancestors.some(parent=>parent.visible===false),inheritedLock=ancestors.some(parent=>parent.locked===true);
 const action=(key,state,icon,actionLabel,unavailable)=>{
  const label=unavailable||(key==='visibility'?'Видимость':'Блокировка');
  return `<button type="button" data-layeract="${key}" data-kind="${group?'group':'layer'}" data-id="${id}" aria-pressed="${state}" aria-label="${label}" title="${unavailable||actionLabel}" ${unavailable?'disabled':''}>${uiIcon(icon)}</button>`;
 };
 const icon=group?uiIcon('folder'):e.type==='text'?textLayerIcon:`<img draggable="false" src="${layerThumbnail(e)}" alt="">`;
 return `<div class="mobile-layer layer-sort ${selected?'selected active':''} ${group?'group-row':''} ${locked?'tree-locked':''} ${!shown?'tree-hidden':''}" data-sort="${id}" ${group?`data-group-id="${id}"`:`data-layer="${id}"`} style="--depth:${row.depth}" draggable="false">
 ${mobileLayerMulti?`<input class="mobile-layer-check" type="checkbox" data-mobile-select="${key}" ${selected?'checked':''} aria-label="Выбрать ${html(group?g.name:e.name)}">`:''}${group?folderToggle(g):''}
 <span class="layer-symbol layer-thumb ${group?'folder-icon':''} ${e?.type==='text'?'text-layer-thumb':''}">${icon}</span>
 ${!mobileLayerMulti?'<span class="mobile-drag-handle" aria-label="Перетащить слой" title="Перетащить слой">⠿</span>':''}
 <span class="layer-name" data-rename="${id}">${html(group?g.name:e.name)}</span>
 ${!mobileLayerMulti?`<span class="layer-actions">
 ${action('visibility',shown,shown?'eye':'eyeOff',shown?'Скрыть':'Показать',inheritedHidden?'Скрыто родительской группой':'')}
 ${action('lock',locked,locked?'lock':'mobileUnlock',locked?'Разблокировать':'Заблокировать',inheritedLock?'Заблокировано родительской группой':'')}
 <button type="button" class="mobile-layer-more" data-mobile-layer-menu="${key}" title="Действия со слоем" aria-label="Действия со слоем">⋯</button></span>`:''}
 </div>`})}
function mobileSelectionUI(){const choose=$('#mobileLayersSelect'),bar=$('#mobileLayerMultiActions');if(!choose||!bar)return;
 choose.classList.toggle('active',mobileLayerMulti);choose.textContent=mobileLayerMulti?'Готово':'Выбрать';bar.classList.toggle('hidden',!mobileLayerMulti);
 if(!mobileLayerMulti)return;
 const n=mobileLayerChoice.size;bar.innerHTML=`<span class="mobile-selected-counter">${n} выбрано</span><button type="button" data-multi-action="all">Все</button><button type="button" data-multi-action="clear">Снять</button><button type="button" data-multi-action="group" ${n<2?'disabled':''}>Группа</button><button type="button" data-multi-action="ungroup" ${![...mobileLayerChoice].some(x=>x.startsWith('g:'))?'disabled':''}>Разгрупп.</button>`;
}
function closeMobileLayerMenu(){const menu=$('#mobileLayerActionMenu');if(menu){menu.classList.add('hidden');menu.dataset.key=''}}
function mobileGroupSelection(){const groups=[...mobileLayerChoice].filter(k=>k.startsWith('g:')).map(k=>k.slice(2));const ids=[...mobileLayerChoice].filter(k=>k.startsWith('l:')).map(k=>k.slice(2));
 // Never accidentally include unrelated siblings via automatic group expansion.
 const all=[...ids,...groups.flatMap(id=>groupMembers(id).map(e=>e.id))];setSelected([...new Set(all)],true);app.selectedGroupIds=groups;app.focusGroupId=groups.length===1?groups[0]:null;return {groups,ids};
}
function exitMobileLayerMulti(){mobileLayerMulti=false;mobileLayerChoice.clear();closeMobileLayerMenu();mobileSelectionUI();renderMobileLayers()}
function deleteLayerOrGroup(key){if(blockMobileRichTextAction())return;const group=key.startsWith('g:'),id=key.slice(2);
 if(group){const g=groupInfo(id);if(!g)return;if(protectedGroup(id))return rejectLocked();const members=groupMembers(id);if(members.length&&!confirm(`Удалить группу «${g.name}» и ${members.length} вложенных слоёв?`))return;
  const nested=new Set(groupDescendantIds(id));nested.add(id);app.doc.elements=app.doc.elements.filter(e=>!e.groupId||!nested.has(e.groupId));app.doc.groups=app.doc.groups.filter(g=>!nested.has(g.id));setSelected([]);commit('Удаление группы');}
 else{if(!app.doc.elements.some(e=>e.id===id))return;setSelected([id],true);deleteElement()}
 mobileLayerChoice.delete(key);closeMobileLayerMenu();refreshLayers();refreshInspector();mobileSelectionUI();}
function openMobileLayerMenu(key,trigger){const menu=$('#mobileLayerActionMenu');if(!menu)return;const group=key.startsWith('g:'),id=key.slice(2),g=group?groupInfo(id):null,e=group?null:app.doc.elements.find(e=>e.id===id);if(!g&&!e)return;
 if(!menu.classList.contains('hidden')&&menu.dataset.key===key){closeMobileLayerMenu();return}
 menu.dataset.key=key;
 const blocked=group?protectedGroup(id):isLayerLocked(e);
 const opts=[];if(!group&&e.type==='text')opts.push(['title',e.isTitleLayer?'Убрать статус заголовка':'Сделать заголовком','heading']);
 if(!group)opts.push(['mask',e.layerMaskSrc?'Редактировать маску':'Создать маску','mask']);
 if(e?.layerMaskSrc&&!isLayerLocked(e))opts.push(['removeMask','Удалить маску','trash']);
 if(group)opts.push(['ungroup','Разгруппировать','layers']);
 opts.push(['rename','Переименовать','edit']);
 if(mobileLayerChoice.size>1)opts.push(['group','Сгруппировать выбранные','folder']);
 opts.push(['delete','Удалить','trash']);
 menu.innerHTML=opts.map(([act,title,icon])=>`<button type="button" data-mobile-layer-action="${act}" data-mobile-target="${key}" ${blocked?'disabled title="Сначала снимите блокировку"':''} ${act==='delete'?'class="danger"':''}>${uiIcon(icon)}<span>${title}</span></button>`).join('');
 menu.classList.remove('hidden');menu.style.visibility='hidden';
 const r=trigger.getBoundingClientRect(),height=menu.offsetHeight,width=menu.offsetWidth;
 menu.style.left=Math.max(8,Math.min(innerWidth-width-8,r.right-width))+'px';
 menu.style.top=(r.bottom+height+8<innerHeight? r.bottom+4 : Math.max(8,r.top-height-4))+'px';menu.style.visibility='';}
function mobileLayerAction(key,action){const group=key.startsWith('g:'),id=key.slice(2),e=app.doc.elements.find(e=>e.id===id);closeMobileLayerMenu();
 if(group?protectedGroup(id):isLayerLocked(e))return rejectLocked();
 if(action==='delete'){deleteLayerOrGroup(key);return}
 if(action==='rename'){const row=[...$('#mobileLayerList').querySelectorAll('.layer-sort')].find(x=>x.dataset.sort===id);const el=row?.querySelector('[data-rename]');if(el)renameLayerFromName(el);return}
 if(action==='title'&&e?.type==='text'){setTitleLayer(e,!e.isTitleLayer);return}
 if(action==='mask'&&e){addLayerMask(id);refreshLayers();return}
 if(action==='removeMask'&&e&&!isLayerLocked(e)){removeLayerMask(id);refreshMobileTools();return}
 if(action==='ungroup'&&group){setSelected(groupMembers(id).map(x=>x.id),true);app.selectedGroupIds=[id];app.focusGroupId=id;ungroupSelected();refreshLayers();return}
 if(action==='group'){mobileGroupSelection();if(groupSelected())exitMobileLayerMulti();return}
}
function onMobileMultiAction(action){if(action==='all'){for(const row of layerRows())mobileLayerChoice.add(mobileLayerKey(row));renderMobileLayers();return}
 if(action==='clear'){mobileLayerChoice.clear();renderMobileLayers();return}
 if(action==='group'){if(mobileLayerChoice.size<2)return;mobileGroupSelection();if(groupSelected())exitMobileLayerMulti();else renderMobileLayers();return}
 if(action==='ungroup'){const ids=[...mobileLayerChoice].filter(k=>k.startsWith('g:')).map(k=>k.slice(2));if(!ids.length)return;const layers=[...new Set(ids.flatMap(id=>groupMembers(id).map(e=>e.id)))];setSelected(layers,true);app.selectedGroupIds=ids;app.focusGroupId=ids.length===1?ids[0]:null;ungroupSelected();exitMobileLayerMulti()}
}
function active(){return app.doc?.elements.find(e=>e.id===app.selected)||null}
function picked(){return app.doc?.elements.filter(e=>app.selectedIds.includes(e.id))||[]}
function setSelected(ids,isolated=false){if(blockMobileRichTextAction())return;if(app.inkDraft&&(app.maskEditId||!ids.includes(app.inkDraft.targetId)))inkCancel();if(app.editingId&&(ids.length!==1||ids[0]!==app.editingId))closeInlineText();cancelRegionEffects();if(app.maskEditId&&!ids.includes(app.maskEditId))app.maskEditId=null;app.selectedGroupIds=[];app.focusGroupId=null;app.groupIsolation=isolated?(ids[0]||null):null;const docEls=app.doc?.elements||[];const next=expandSelection([...new Set(ids)].filter(id=>docEls.some(e=>e.id===id)),isolated);if((app.cropMode||app.cropSession)&&(next.length!==1||next[0]!==app.cropSession?.elementId))exitCrop(false);app.selectedIds=next;app.selected=app.selectedIds.length===1?app.selectedIds[0]:null;app.guides=[];refreshLayers();refreshInspector();refreshMobileTools();paint()}
const iconPaths={reset:'M4 11a8 8 0 1 1 2.5 6 M4 5v6h6',plus:'M12 5v14 M5 12h14',typography:'M7 9l-4 4 4 4 M11 9l-4 4 4 4 M13 9l4 4-4 4 M17 9l4 4-4 4 M17 2v4 M15 4h4',textFit:'M8 3H3v5 M16 3h5v5 M3 16v5h5 M21 16v5h-5 M8 8h8 M12 8v8',text:'M4 5h16 M12 5v15 M8 20h8',image:'M3 4h18v16H3z M6 16l5-5 4 3 3-4 3 4 M8 9h.01',rect:'M4 5h16v14H4z',circle:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',triangle:'M12 3 22 21H2z',star:'M12 2 15 9l8 .4-6 5 2 8-7-4.5L5 22l2-8-6-5 8-.4z',hexagon:'M7 3h10l5 9-5 9H7l-5-9z',parallelogram:'M8 4h13l-5 16H3z',edit:'M4 20h4L19 9l-4-4L4 16z M14 6l4 4',font:'M3 19 10 4l7 15 M6 13h9 M18 5h4 M20 5v14',size:'M4 6h16 M12 6v14 M8 20h8',color:'M12 3a9 9 0 1 0 9 9c0-2-2-2-3-1s-3 0-2-2S16 3 12 3z M7 10h.01 M11 7h.01 M16 8h.01',align:'M4 6h16 M4 10h10 M4 14h16 M4 18h10',spacing:'M4 4v16 M20 4v16 M8 9h8 M8 15h8',opacity:'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M12 2a10 10 0 0 1 0 20z',crop:'M7 3v14a3 3 0 0 0 3 3h11 M3 7h14a3 3 0 0 1 3 3v11',replace:'M4 6h16v13H4z M4 15l5-5 4 4 3-3 4 5 M8 9h.01',stroke:'M3 12h18 M12 3v18',round:'M3 21V10a7 7 0 0 1 7-7h11',layers:'M4 7l8-4 8 4-8 4z M4 12l8 4 8-4 M4 17l8 4 8-4',duplicate:'M8 7h12v14H8z M4 17V3h13',delete:'M4 7h16 M9 7V4h6v3 M7 7l1 14h8l1-14',back:'M19 12H5m7-7-7 7 7 7',position:'M12 2v20 M2 12h20 M8 6l4-4 4 4 M8 18l4 4 4-4',more:'M5 12h.01 M12 12h.01 M19 12h.01',fill:'M5 14 13 4l7 7-8 8-7-5z M4 21h17',settings:'M5 6h14 M5 12h14 M5 18h14',eye:'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6 M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',eyeOff:'M3 3l18 18 M10 6c6-2 11 6 11 6s-2 4-5 5 M8 18C4 17 2 12 2 12s1-2 3-4',lock:'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4',unlock:'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0',alignLeft:'M4 4v16 M7 7h13 M7 12h9 M7 17h13',alignCenter:'M12 3v18 M4 7h16 M7 12h10 M4 17h16',alignJustify:'M4 5h16 M4 10h16 M4 15h16 M4 20h16',alignRight:'M20 4v16 M4 7h13 M8 12h9 M4 17h13',alignTop:'M3 4h18 M7 7v13 M12 7v9 M17 7v13',alignMiddle:'M3 12h18 M7 4v16 M12 7v10 M17 4v16',alignBottom:'M3 20h18 M7 4v13 M12 8v9 M17 4v13'};
iconPaths.path='M4 17 10 5 20 15 4 17 M2 15h4v4H2z M8 3h4v4H8z M18 13h4v4h-4z';
iconPaths.folder='M3 8V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8h18';
iconPaths.chevronRight='M9 6l6 6-6 6';
iconPaths.chevronDown='M6 9l6 6 6-6';
iconPaths.trash='M4 7h16 M9 4h6 M6 7l1 14h10l1-14 M10 11v7 M14 11v7';
iconPaths.heading='M4 5v14 M4 12h12 M16 5v14';
iconPaths.mask='M3 4h18v16H3z M3 20L21 4';
iconPaths.blur='M12 2a6 6 0 0 1 6 6c0 5-8 9-8 12 M6 20c0-6 3-8 6-11';
iconPaths.sun='M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5.5 5.5l2 2 M16.5 16.5l2 2 M18.5 5.5l-2 2 M7.5 16.5l-2 2 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8';
iconPaths.grid='M3 3h6v6H3z M15 3h6v6h-6z M3 15h6v6H3z M15 15h6v6h-6z';
iconPaths.search='M21 21l-6-6 M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14';
iconPaths.plus='M12 5v14 M5 12h14';
iconPaths.sliders='M4 7h4 M12 7h8 M4 17h8 M16 17h4 M8 4v6 M16 14v6';
iconPaths.fit='M8 3H3v5 M16 3h5v5 M3 16v5h5 M21 16v5h-5';
iconPaths.pipette='M2 22l1-5L15 3a3 3 0 0 1 4 4L7 21z M14 5l5 5 M5 17l2 2 M11 7l6 6';
iconPaths.mobilePipette='m3 21 1-1m6-12 6 6M4 20v-3l7-8m-7 11h3l8-7m-3-3 5.5-6.5a2.12 2.12 0 0 1 3 3L14 12';
iconPaths.mobileFont='M4 19 12 4l8 15 M7.5 13h9 M2 19h5 M17 19h5';
iconPaths.mobileSize='M2 19 8 5l6 14 M4.5 13h7 M19 4v16 M16 7l3-3 3 3 M16 17l3 3 3-3';
iconPaths.mobileFormat='M3 15V4h4a2.75 2.75 0 0 1 0 5.5H3m4 0a2.75 2.75 0 0 1 0 5.5H3 M15 4h6 M14 15h6 M19 4l-3 11 M3 20h18';
iconPaths.mobileSpacing='M3 5v14 M21 5v14 M7 12h10 M10 9l-3 3 3 3 M14 9l3 3-3 3';
iconPaths.mobileStroke='M3 19 9 5h4l6 14h-4l-1.6-4h-5L7 19z M10 12h2l-1-3z';
iconPaths.mobileEffects='m12 2 1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8L12 2z M19 15v6 M16 18h6';
iconPaths.mobileUnlock='M5 11h14v10H5z M9 11V7a5 5 0 0 1 10 0';
iconPaths.exchange='M3 7h18l-4-4 M21 17H3l4 4';
iconPaths.code='M8 4H7a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h1 M16 4h1a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-1';
iconPaths.archive='M3 4h18v5H3z M5 9v11h14V9 M10 13h4';
const exportSymbolCodepoints={image:'&#xe3f4;',exchange:'&#xe6b8;',code:'&#xe86f;',archive:'&#xe149;'};
for(const button of document.querySelectorAll('.document-export-actions [data-icon]')){
 const glyph=exportSymbolCodepoints[button.dataset.icon];
 if(glyph){const label=button.textContent;button.innerHTML='<span class="ds-symbol" aria-hidden="true">'+glyph+'</span><span class="export-label"></span>';button.querySelector('.export-label').textContent=label;}
}
function uiIcon(name){return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${iconPaths[name]||iconPaths.more}"/></svg>`}
function refreshMobileTools(){if(mobileV36Small()){mobileV36RefreshTools();return}
 const has=app.selectedIds.length>0;$('#mobileContext').classList.toggle('hidden',!has);$('#mobilePrimary').classList.toggle('hidden',has);updateQuickBubble();
}
function renderMobilePane(){const root=$('#inspectorContent'),es=picked(),e=es[0],d=app.doc,mode=app.mobilePane;
 const fopts=fontFamilies().map(n=>[n,n]);
 let content='';const title={document:'Холст',font:'Шрифт',size:'Размер текста',color:'Цвет',align:'Выравнивание',spacing:'Интервал',opacity:'Прозрачн.',stroke:'Обводка',round:'Скругление',position:'Положение',settings:'Настройки',more:'Дополнительно',fit:'Размещение фото',fill:'Фото внутри фигуры',effects:'Эффекты'}[mode]||'Свойства';
 if(mode==='document'||!e){content=`${numField('Ширина холста','_docWidth',d.width)}${numField('Высота холста','_docHeight',d.height)}${colorField('Фон','_docBackground',d.background)}${cardReleaseSection(d)}`}
 else if(mode==='effects')content=fxInspectorContent(e);
 else if(mode==='font')content=`${fontSelectControl(e)}${selectField('Начертание','fontVariant',chosenVariant(e),fontVariants(e.fontFamily))}<button class="linebtn" data-action="fonts">+ Загрузить шрифт</button>`;
 else if(mode==='size')content=`${numField('Размер в px','fontSize',e.fontSize,{min:1})}<div class="mobile-presets">${[24,36,48,64,96,128].map(n=>`<button data-mobile-size="${n}">${n}</button>`).join('')}</div>`;
 else if(mode==='color')content=`${colorField('Цвет',e.type==='text'?'textColor':'fill',e.type==='text'?e.textColor:e.fill)}${e.type==='text'?'':selectField('Тип заливки','fillType',e.fillType,[['solid','Сплошная'],['gradient','Градиент'],['image','Фото']])}`;
 else if(mode==='align')content=`${selectField('Выравнивание','textAlign',e.textAlign,[['left','По левому краю'],['center','По центру'],['right','По правому краю']])}`;
 else if(mode==='spacing')content=`${numField('Межстрочный интервал','lineHeight',e.lineHeight,{min:.5,max:4,step:.05})}${numField('Межбуквенное расстояние','letterSpacing',e.letterSpacing||0,{min:-20,max:100,step:.5})}`;
 else if(mode==='opacity')content=`${sliderField('Непрозрачность %','opacity',e.opacity,0,100,1)}`;
 else if(mode==='stroke')content=`${colorField('Цвет обводки','stroke',e.stroke)}${numField('Толщина обводки','strokeWidth',e.strokeWidth,{min:0,max:500})}`;
 else if(mode==='round')content=`${sliderField('Радиус углов','corner',e.corner||0,0,Math.min(e.w,e.h)/2,1)}`;
 else if((mode==='more'||mode==='fit')&&e.fillType==='image')content=imageModeControls(e);
 else if(mode==='position')content=`<div class="cols2">${numField('X','x',e.x)}${numField('Y','y',e.y)}</div><div class="cols2">${numField('Ширина','w',e.w,{min:1})}${numField('Высота','h',e.h,{min:1})}</div>${numField('Поворот','rotation',e.rotation)}`;
 else if(mode==='fill')content=`<button class="linebtn wide" data-action="image">▧ Выбрать фото для заливки</button><div class="hint">Изображение будет помещено внутрь фигуры с маской.</div>`;
 else content=`${e?selectField('Режим наложения','blendMode',e.blendMode||'normal',BLEND_OPTIONS):''}<div class="mobile-extra"><button data-action="duplicate">⧉ Копировать</button><button data-action="group">▣ ${isOneGroup()?'Разгруппировать':'Сгруппировать'}</button><button data-action="lock">♙ Заблокировать</button><button data-action="delete">⌫ Удалить</button></div>`;
 root.innerHTML=`<div class="mobile-inspector-title">${title}</div>${content}`;
}
// Only a byte-matching confirmed input may establish a display-equivalence key.
// Normalization below prepares memory; it must not rewrite an old stored record.
function setDoc(d){if(blockMobileRichTextAction())return;mobileTextFinishGesture();const stored=app.docs.find(rec=>rec.id===d.id),fromStorage=app.db&&stored&&JSON.stringify(stored)===JSON.stringify(d);mobileLayerChoice.clear();mobileLayerMulti=false;closeMobileLayerMenu();app.maskEditId=null;inkStop();ensureDocumentSlides(d);applySlideToRoot(d,d.activeSlideIndex);app.handTool=false;app.spaceDown=false;if(!d.projectId)d.projectId=app.currentProjectId;if(d.projectId&&d.projectId!==app.currentProjectId&&!useProjectId(d.projectId))useProjectId(null);app.penDraft=null;app.penEditId=null;app.penNode=-1;app.penTool=false;app.marqueeTool=false;app.insertTool=null;toolDockState();$('#penHint').classList.add('hidden');$('#stageScroller').classList.remove('pen-mode');ensureGroupData(d);app.doc=d;boundaryRememberDoc(d);app.pixelSelection=null;app.pixelDraft=null;app.polyDraft=null;app.selectedGroupIds=[];app.focusGroupId=null;app.selected=null;app.selectedIds=[];app.guides=[];app.cropMode=false;app.cropSession=null;app.cropBefore=null;app.cropHover=null;$('#cropPreview').style.cursor='';$('#cropPreview').style.display='none';$('#cropActions').classList.add('hidden');$('.stage-column').classList.remove('crop-active');$('#stageViewport').style.padding='';app.lastZoom=null;app.editingId=null;app.mobileLayersOpen=false;$('#mobileLayersSheet').classList.remove('open');hideInspector();resetHistory();renderDocumentTabs();$('#sizeLabel').textContent=`${d.width} × ${d.height} px`;refreshLayers();refreshInspector();refreshMobileTools();fitCanvas();renderSlideStrip();const state=saveState(d.id);if((fromStorage||state.cloud)&&!state.pending&&!state.error){state.saved=JSON.stringify(d);refreshSaveStatus()}else saveSoon()}
function layerSelectionForHistory(){return {ids:[...app.selectedIds],groups:[...(app.selectedGroupIds||[])],focus:app.focusGroupId||null,isolation:app.groupIsolation||null}}
function rememberLayerSelection(){if(app.history[app.historyIndex]){const state=JSON.parse(app.history[app.historyIndex]);state.layerSelection=layerSelectionForHistory();app.history[app.historyIndex]=JSON.stringify(state)}}
function restoreLayerSelection(state){const ids=new Set(app.doc.elements.map(e=>e.id)),groups=new Set(app.doc.groups.map(g=>g.id));app.selectedIds=(state?.ids||[]).filter(id=>ids.has(id));app.selected=app.selectedIds.length===1?app.selectedIds[0]:null;app.selectedGroupIds=(state?.groups||[]).filter(id=>groups.has(id));app.focusGroupId=groups.has(state?.focus)?state.focus:null;app.groupIsolation=ids.has(state?.isolation)?state.isolation:null}
function snapshot(){syncCurrentSlide();const d=cropConfirmedDocument(app.doc);return JSON.stringify({hasCustomName:!!d.hasCustomName,title:d.title,width:d.width,height:d.height,background:d.background,backgroundAlpha:d.backgroundAlpha??100,palette:d.palette||[],rulers:d.rulers||[],groups:d.groups||[],elements:d.elements,slides:d.slides,activeSlideIndex:d.activeSlideIndex,selection:encodeSelectionForHistory(),layerSelection:layerSelectionForHistory()})}
function describeChange(before,after){try{const a=JSON.parse(before),b=JSON.parse(after);if(JSON.stringify(a.selection)!==JSON.stringify(b.selection))return 'Изменение выделения';if(a.title!==b.title)return 'Переименование документа';if(a.width!==b.width||a.height!==b.height)return 'Изменение размеров холста';if(a.background!==b.background||a.backgroundAlpha!==b.backgroundAlpha)return 'Изменение фона холста';if(JSON.stringify(a.palette||[])!==JSON.stringify(b.palette||[]))return 'Изменение палитры';if((a.slides?.length||0)!==(b.slides?.length||0))return (b.slides?.length||0)>(a.slides?.length||0)?'Добавление холста':'Удаление холста';if((a.groups?.length||0)!==(b.groups?.length||0))return (b.groups?.length||0)>(a.groups?.length||0)?'Группировка слоёв':'Разгруппировка слоёв';if(JSON.stringify(a.groups)!==JSON.stringify(b.groups))return 'Изменение состояния группы';if((a.rulers?.length||0)!==(b.rulers?.length||0))return 'Изменение направляющих';if(a.elements.length!==b.elements.length)return b.elements.length>a.elements.length?'Добавление объекта':'Удаление объекта';const aa=new Map(a.elements.map(e=>[e.id,e]));for(const e of b.elements){const prev=aa.get(e.id);if(!prev)return 'Замена слоя';if(prev.text!==e.text)return 'Изменение текста';if(prev.name!==e.name)return 'Переименование слоя';if(prev.x!==e.x||prev.y!==e.y)return 'Перемещение слоя';if(prev.w!==e.w||prev.h!==e.h||prev.rotation!==e.rotation)return 'Трансформация слоя';if(JSON.stringify(prev.effects)!==JSON.stringify(e.effects))return 'Изменение эффектов';if(prev.fill!==e.fill||prev.fillType!==e.fillType||prev.opacity!==e.opacity||prev.stroke!==e.stroke||prev.strokeWidth!==e.strokeWidth)return 'Изменение оформления';if(prev.fontFamily!==e.fontFamily||prev.fontSize!==e.fontSize||prev.fontWeight!==e.fontWeight)return 'Изменение типографики';}if(a.elements.some((e,i)=>e.id!==b.elements[i]?.id))return 'Изменение порядка слоёв';if(JSON.stringify(a.slides)!==JSON.stringify(b.slides))return 'Изменение холста серии';return 'Изменение свойств';}catch{return 'Изменение макета'}}
function resetHistory(){if(!app.doc)return;const initial=snapshot();app.historyBase=initial;app.historyPreviewOriginal=false;app.history=[initial];app.historyNames=['Исходное состояние'];app.historyIndex=0;updateHistoryButtons()}
// Existing property controls join the active inline session; its finalizer releases ownership before committing.
function commit(label){if(!app.doc)return;if((app.cropMode||app.cropSession)&&!activeCropTarget())exitCrop(false,{commitChange:false});if(app.editingId&&(app.inlineSession||mobileV36Small())){recordInlineSession();const e=app.doc.elements.find(x=>x.id===app.editingId),edit=$('#inlineText');if(e&&edit.value!==e.text){edit.value=e.text;restoreInlineCaret(false)}positionInlineText();paint();return;}boundarySyncDoc(app.doc);syncCurrentSlide();syncAutoCardTitle();const state=snapshot(),previous=app.history[app.historyIndex];if(previous!==state){app.history=app.history.slice(0,app.historyIndex+1);app.historyNames=(app.historyNames||[]).slice(0,app.historyIndex+1);app.history.push(state);app.historyNames.push(typeof label==='string'?label:describeChange(previous,state));if(app.history.length>51){const n=app.history.length-51;app.history.splice(1,n);app.historyNames.splice(1,n);}app.historyIndex=app.history.length-1;app.historyPreviewOriginal=false}updateHistoryButtons();const save=saveState(app.doc.id),key=JSON.stringify(app.doc);if(key!==save.saved&&key!==save.pending?.key)app.doc.updatedAt=Date.now();saveSoon();paint();renderSlideStrip()}
function applyHistorySnapshot(doc,value){
 const {selection,layerSelection,...state}=JSON.parse(value);
 if(!state.slides){delete doc.slides;delete doc.activeSlideIndex}
 Object.assign(doc,state);
 return {selection,layerSelection};
}
function endHistoryPreview(){
 const preview=app.historyPreviewOriginal;
 if(preview)historyGo(preview.index,true);
}
function historyGo(index,restorePreview=false){if(blockMobileRichTextAction())return;mobileTextPaint.cancel();closeListStylePanel();closeUnderlinePanel();inkCancel();if(app.editingId)closeInlineText();if(app.penDraft){toast('Сначала завершите работу пером');return}if(!Number.isInteger(index)||index<0||index>=app.history.length||index===app.historyIndex)return;if(app.cropMode||app.cropSession)exitCrop(false);const {activeSlideIndex:oldSlide,width:oldWidth,height:oldHeight}=app.doc;
 const preview=app.historyPreviewOriginal;
 if(index===0&&app.saveTimer&&!hasPointerPreview())void flushSave();
 // Preview replaces the live model. Preserve the exact working bytes, including
 // optional fields not represented by history, for unload and emergency recovery.
 const working=index===0&&app.history.length>1 ? {index:app.historyIndex,value:snapshot(),key:JSON.stringify(app.doc)} : false;
 const owner=mobileTextPanelOwner;
 const followLayerPanel=['format','paint','spacing','position','effects'].includes(mobileV36State.tool)&&owner?.doc===app.doc&&
  owner.element===active()&&!owner.session;
 app.historyIndex=index;const {selection:storedSelection,layerSelection:storedLayers}=applyHistorySnapshot(app.doc,restorePreview?preview.value:app.history[index]);boundaryRememberDoc(app.doc);ensureGroupData(app.doc);ensureDocumentSlides(app.doc);app.selectedGroupIds=[];app.focusGroupId=null;app.selectedIds=[];app.selected=null;app.guides=app.doc.rulers||[];restoreSelectionFromHistory(storedSelection);restoreLayerSelection(storedLayers);
 // Undo/Redo replaces layer objects. A current layer panel can follow the
 // same layer on the same slide without reusing any native selection.
 const restoreMobilePanel=followLayerPanel&&oldSlide===app.doc.activeSlideIndex&&(owner.element?.id??null)===app.selected&&
  (mobileV36State.tool!=='position'||mobileV36State.positionSelection===mobileV36PositionSelection());
 if(restoreMobilePanel)mobileTextPanelOwner={...owner,element:active()};
 if(oldSlide!==app.doc.activeSlideIndex||oldWidth!==app.doc.width||oldHeight!==app.doc.height){$('#sizeLabel').textContent=`${app.doc.width} × ${app.doc.height} px`;applyZoom()}updateHistoryButtons();renderDocumentTabs();refreshLayers();refreshInspector();refreshMobileTools();
 if(restoreMobilePanel){
  mobileV36SyncTextStyle();
  if(mobileV36State.tool==='position')mobileV36SyncPositionControls();
  if(mobileV36State.tool==='effects')mobileV36RefreshEffectHistory();
 }
 paint();renderSlideStrip();app.historyPreviewOriginal=working;if(app.historyPreviewOriginal){clearTimeout(app.saveTimer);app.saveTimer=null;refreshSaveStatus()}else saveSoon()}
function undo(dir){if(app.mobileRichText){app.mobileRichText.view.travel(dir);return}mobileTextPaint.cancel();closeListStylePanel();cancelUnderlineGesture();mobileTextFinishGesture();if(app.wysiwyg){app.wysiwyg.travel(dir);return}if(app.inlineSession?.formatted){inlineHistoryGo(dir);return}if(app.editingId)closeInlineText();if(app.penDraft){penDraftHistory(dir);return}historyGo(app.historyIndex+dir)}
function renderHistoryList(){const root=$('#historyEntries');if(!root)return;root.innerHTML=(app.history||[]).map((_,i)=>`<button type="button" class="history-entry ${i===app.historyIndex?'active':''}" data-history-index="${i}" ${i===app.historyIndex?'aria-current="step"':''}><span class="history-step">${i===0?'●':i}</span><span>${html(app.historyNames?.[i]||'Изменение макета')}</span></button>`).join('');const current=root.querySelector('.history-entry.active');if(current&&!$('#historyPopover').classList.contains('hidden'))current.scrollIntoView({block:'nearest'})}
function updateHistoryButtons(){if(app.inlineSession?.formatted){$('#undoBtn').disabled=app.inlineSession.index===0;$('#redoBtn').disabled=app.inlineSession.index===app.inlineSession.states.length-1;return}const draft=app.penDraft;$('#undoBtn').disabled=draft?!draft.undoStack?.length:app.historyIndex===0;$('#redoBtn').disabled=draft?!draft.redoStack?.length:app.historyIndex===app.history.length-1;renderHistoryList()}
// Revisions describe edits; snapshots describe writes; app.docs contains confirmed records.
const documentSaves=new Map();
let removingDocuments=null;
function removalTargets(id,projectId){
 return removingDocuments?.projectId===projectId&&removingDocuments?.ids.has(cloudTab(id)?.docId||id);
}
function cloudTab(id=app.doc?.id){return documentSaves.get(id)?.cloud}
function editorFonts(){const fonts=cloudTab()?.fonts,cloudLoaded=cloudLibraryHost.fontsUI?.loadedFonts?.();
 if(!fonts?.length&&!cloudLoaded?.length)return app.fonts;
 const seen=new Set(),out=[];
 for(const f of [...(fonts||[]),...app.fonts,...(cloudLoaded||[])]){if(f&&!seen.has(f.id)){seen.add(f.id);out.push(f)}}
 return out}
function stopDocumentWrites(state){
 state.generation++;
 state.controller?.abort();
 state.pending=null;
}
function saveState(id){if(!documentSaves.has(id))documentSaves.set(id,{revision:0,sequence:0,confirmed:0,generation:0,controller:null,pending:null,saved:null,error:null});return documentSaves.get(id)}
function hasLocalChanges(state,doc){
 return !!state.pending||state.saved!==JSON.stringify(mobileTextGesture?mobileTextConfirmedDocument(doc):doc);
}
function refreshTabSaveIndicators(changed){
 // Do not rerender tabs, move focus, or serialize dormant documents on input.
 const failed=new Set(documentTabSession.tabs.filter(tab=>documentSaves.get(tab.id)?.error).map(tab=>tab.id));
 for(const row of document.querySelectorAll('#documentTabsScroll [data-tab-id],#documentTabsMenuList [data-mobile-tab-id]')){
  const error=failed.has(row.dataset.tabId||row.dataset.mobileTabId);
  if(row.hasAttribute('data-save-error')===error)continue;
  row.toggleAttribute('data-save-error',error);
  const icon=row.querySelector('.document-tab-type,[data-mobile-tab-activate]>span:first-child');
  if(error){
   icon.dataset.original=icon.textContent;
   icon.textContent='!';
   row.setAttribute('aria-description','Ошибка сохранения');
  }else{
   icon.textContent=icon.dataset.original;
   row.removeAttribute('aria-description');
  }
 }
 const tab=liveDocumentTab(),state=tab&&documentSaves.get(tab.id);
 const status=$('#mobileSaveStatus');
 let text='';
 if(tab&&!state?.cloud&&app.doc===tab.doc){
  const saved=state?.confirmedTime?'На устройстве · '+state.confirmedTime:'На устройстве';
  text=!app.db?'Хранение недоступно':state?.error?'Ошибка сохранения':app.historyPreviewOriginal?'Предпросмотр':
   (changed??hasLocalChanges(state,tab.doc))?'Сохраняем…':saved;
 }
 if(failed.size&&!failed.has(tab?.id))text='Ошибок: '+failed.size+(text?' · '+text:'');
 status.toggleAttribute('data-error',failed.size>0||!!tab&&!app.db);
 if(status.textContent!==text)status.textContent=text;
}
function refreshSaveStatus(){
 const state=app.doc&&saveState(app.doc.id),cloud=state?.cloud;
 const changed=!!state&&hasLocalChanges(state,app.doc);
 if(typeof document!=='undefined')refreshTabSaveIndicators(changed);
 if(typeof cloudLibraryHost!=='undefined'&&cloudLibraryHost.indicate){
  const editing=documentTabSession.activeId!=='home'&&app.doc;
  cloudLibraryHost.indicate(editing?cloud:null,(editing&&state?.error)||!app.db,!!editing&&changed,editing,!!app.historyPreviewOriginal);
 }
 // A cloud export targets that session only. Local project copies include
 // other failed local tabs from the same project, never a cloud original.
 const emergency=!!app.doc&&(!app.db||!!state.error||(!cloud&&documentTabSession.tabs.some(tab=>{
  const other=documentSaves.get(tab.id);
  return tab.doc.projectId===app.doc.projectId&&!other?.cloud&&other?.error;
 })));
 const retry=$('#retryLocalSave');
 retry?.classList?.toggle('hidden',!app.db||!!cloud||!state?.error);
 if(retry)retry.disabled=!!state?.pending;
 $('#emergencyExportBtn')?.classList?.toggle('hidden',!emergency);
 $('#saveStatus')?.closest?.('.stage-status')?.classList?.toggle('has-emergency',emergency);
 if(!app.doc)return;
 if(app.historyPreviewOriginal){$('#saveStatus').textContent='Исходное состояние · предпросмотр';return}
 if(cloud)return;
 $('#saveStatus').textContent=!app.db?'Хранение недоступно · сохранение не подтверждено':state.error?'Ошибка сохранения · не закрывай приложение':!changed?'Сохранено на этом устройстве':'Сохраняем…';
}
async function writeLocalDocument(rec,signal){
 const local=()=>dbOp('docs','readwrite',s=>s.put(rec),signal);
 if(typeof cloudLibraryHost==='undefined'||!cloudLibraryHost.storage||!workspaceInstances.writable()||replacementSealed)return local();
 if(!app.projects.some(p=>p.id===rec.projectId))await ensureProject(rec.projectId);
 return workspaceBarrier.track(cloudLibraryHost.storage.write(rec,signal,local),{store:'docs',write:true});
}
function confirmDocument(rec){const i=app.docs.findIndex(x=>x.id===rec.id);if(i<0)app.docs.push(rec);else app.docs[i]=rec}
// One FIFO per document, including work waiting before dbOp creates a transaction.
// saved is the equivalent display snapshot of the last confirmed record; never
// derive it from a pending request. app.docs retains the actual confirmed bytes.
async function saveDocumentSnapshot(rec){
 // A queued record owns its bytes before any await, including dormant crop tabs.
 rec=cropConfirmedDocument(rec);
 if(mobileTextGesture&&rec.id===mobileTextGesture.doc.id)rec=mobileTextConfirmedDocument(rec);
 if(replacementSealed||removalTargets(rec.id,rec.projectId)||rec.projectId===deletingProjectId||deletedProjectIds.has(rec.projectId))return false;
 const state=saveState(rec.id),key=JSON.stringify(rec);
 if(state.pending?.key===key)return state.pending.promise;
 if(!state.pending&&state.saved===key){state.error=null;if(app.doc?.id===rec.id)refreshSaveStatus();return true}
 const previous=state.pending,sequence=++state.sequence,pending={key,promise:null};
 const generation=state.generation;
 state.pending=pending;
 pending.promise=(async()=>{
  try{
   if(previous)await previous.promise;
   // Recheck after the queue: a workspace replacement / deletion may have begun.
   if(replacementSealed||removalTargets(rec.id,rec.projectId)||rec.projectId===deletingProjectId||deletedProjectIds.has(rec.projectId)||documentSaves.get(rec.id)!==state||state.generation!==generation)return false;
   let confirmedWrite=false;
   if(state.saved!==key){
    const controller=new AbortController();
    state.controller=controller;
    if(state.cloud)await state.cloud.write(rec,controller.signal);
    else{
     await writeLocalDocument(rec,controller.signal);
     confirmDocument(rec);
    }
    if(typeof cloudLibraryHost!=='undefined'&&cloudLibraryHost.storage)await cloudLibraryHost.storage.editorTitle(rec,state.cloud,state.saved);
    state.saved=key;state.confirmed=sequence;confirmedWrite=true;
    state.confirmedTime=new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
   }
   state.error=null;
   if(confirmedWrite&&typeof homeVisible==='function'&&homeVisible()){
    if(!$('#homeWorkspacePane')?.classList?.contains('hidden'))renderLibrary();
    if(!$('#homeExportPane')?.classList?.contains('hidden'))renderHomeExport();
   }
   return true;
  }catch(error){
   if(state.generation===generation){
    state.error=error;
    if(error?.name==='QuotaExceededError'||/storage quota|quota exceeded/i.test(error?.message||''))
     toast('Недостаточно места. Не закрывай вкладку. Скачай .kartodoc и очисти кэш в настройках.');
   }
   return false
  }
  finally{
   if(state.pending===pending)state.pending=null;
   if(app.doc?.id===rec.id||!state.cloud)refreshSaveStatus();
   else if(state.error)toast('Не удалось записать «'+rec.title+'». Вернись во вкладку и скачай правки.');
  }
 })();
 // The workspace barrier must include queued snapshots, not just issued IDB work.
 workspaceBarrier.track(pending.promise,{store:'docs',write:true});
 return pending.promise;
}
async function flushSaveResult(){
 if(replacementSealed)return 'context';
 clearTimeout(app.saveTimer);app.saveTimer=null;
 const doc=app.doc;
 if(!doc)return 'saved';
 if(app.historyPreviewOriginal)return 'history';
 if(app.cropMode)return 'crop';
 const db=app.db,state=saveState(doc.id);
 if(db&&!state.pending&&state.saved===JSON.stringify(doc)){state.error=null;refreshSaveStatus();return 'saved'}
 boundarySyncDoc(doc);syncCurrentSlide(doc);syncAutoCardTitle(doc);
 const rec=mobileTextConfirmedDocument(doc),key=JSON.stringify(rec);
 const ok=await saveDocumentSnapshot(rec);
 if(app.doc!==doc||app.db!==db||replacementSealed)return 'context';
 if(app.historyPreviewOriginal)return 'history';
 if(app.cropMode)return 'crop';
 if(!ok)return state.error||!db?'write':'context';
 if(state.pending||state.saved!==key||JSON.stringify(mobileTextConfirmedDocument(doc))!==key)return 'changed';
 return 'saved';
}
// Boolean barrier for existing callers. Import uses the same barrier with a
// bounded retry and retains the reason so it can guide recovery.
async function flushSave({onResult}={}){
 const result=await flushSaveResult();
 if(onResult)onResult(result);
 else if(result==='history')toast('Выйди из предпросмотра истории перед этим действием');
 else if(result==='crop')toast(unfinishedCropMessage(findUnfinishedCropTab(),'сохранить документ'));
 return result==='saved';
}
function hasPointerPreview(){
 return !!(app.drag||app.maskDraft||app.inkDraft||app.cropMode);
}
function saveSoon(){
 if(replacementSealed||!app.doc||app.historyPreviewOriginal)return;
 const doc=app.doc,state=saveState(doc.id);
 state.revision++;
 refreshSaveStatus();
 clearTimeout(app.saveTimer);
 // The previous edit's debounce may expire while the next gesture has only
 // temporarily changed the model. A cancellation must not persist that pose.
 function saveWhenSettled(){
  // Entering crop flushes the prior edit. Every exit schedules the settled
  // model again, so unrelated commits survive an expired crop debounce.
  if(app.doc!==doc||replacementSealed||app.historyPreviewOriginal||app.cropMode)return;
  if(hasPointerPreview()){app.saveTimer=setTimeout(saveWhenSettled,420);return}
  return flushSave();
 }
 app.saveTimer=setTimeout(saveWhenSettled,420);
}
function add(type){inkStop();closeToolPopovers();app.handTool=false;app.spaceDown=false;$('#stageScroller').classList.remove('hand-mode');toolDockState();if(app.penTool)setPenMode(false);if(app.marqueeTool||app.insertTool)activateMove();if(!app.doc)return;if(type==='image'){app.pendingImage={kind:'new'};$('#imageInput').click();return}const e=defaultElement(type);app.doc.elements.push(e);app.selected=e.id;app.selectedIds=[e.id];commit();refreshLayers();refreshInspector();refreshMobileTools()}

function newRasterLayer({selectLayer=true,commitNow=true,aboveSelection=true}={}){
 if(!app.doc)return null;
 const d=app.doc,cv=document.createElement('canvas');cv.width=d.width;cv.height=d.height;
 const src=cv.toDataURL('image/png');rememberRaster(src,cv);
 const layer={id:uid(),type:'raster',name:'Слой с рисунком',x:0,y:0,w:d.width,h:d.height,rotation:0,opacity:100,visible:true,locked:false,fillType:'none',fillOpacity:100,fill:'#ffffff',stroke:'#000000',strokeWidth:0,rasterSrc:src};
 const selectedIndex=aboveSelection&&app.selected?d.elements.findIndex(e=>e.id===app.selected):-1;
 d.elements.splice(selectedIndex>=0?selectedIndex+1:d.elements.length,0,layer);
 if(selectLayer)setSelected([layer.id],true);
 if(commitNow){commit('Новый растровый слой');refreshLayers();refreshInspector()}
 return layer;
}
function fillRasterLayer(color){
 const e=active();if(!e||e.type!=='raster'||isLayerLocked(e))return;
 const cv=document.createElement('canvas');cv.width=app.doc.width;cv.height=app.doc.height;const c=cv.getContext('2d');
 const previous=rasterCache.get(e.rasterSrc)||getImage(e.rasterSrc);if(previous)c.drawImage(previous,0,0,cv.width,cv.height);
 c.fillStyle=color;if(app.pixelSelection?.mask){c.save();const filled=document.createElement('canvas');filled.width=cv.width;filled.height=cv.height;const f=filled.getContext('2d');f.fillStyle=color;f.fillRect(0,0,cv.width,cv.height);f.globalCompositeOperation='destination-in';f.drawImage(app.pixelSelection.mask,0,0);c.drawImage(filled,0,0);c.restore()}
 else c.fillRect(0,0,cv.width,cv.height);
 e.rasterFillColor=color;e.rasterSrc=cv.toDataURL('image/png');rememberRaster(e.rasterSrc,cv);commit('Заливка растрового слоя');refreshLayers();refreshInspector();
}
$('#inspector').addEventListener('click',ev=>{if(ev.target.closest('#rasterFillAction'))fillRasterLayer($('#rasterFillColor')?.value||'#7457ed')});
$('#newPaintLayerBtn').onclick=()=>newRasterLayer();
$('#mobileNewPaintLayerBtn').onclick=()=>newRasterLayer();
function currentPaintLayer(){
 const selected=active();if(app.maskEditId)return null;
 if(selected&&!isLayerLocked(selected)&&selected.type==='raster')return selected;
 if(selected&&!isLayerLocked(selected)&&(selected.type==='image'||selected.fillType==='image')&&selected.imageSrc){
  if(!getImage(selected.imageSrc)){toast('Изображение ещё загружается — повтори мазок через мгновение');return null}
  // Flatten displayed image into its existing layer once; subsequent brush strokes edit the same pixels.
  const d=app.doc,cv=document.createElement('canvas');cv.width=d.width;cv.height=d.height;paintElement(cv.getContext('2d'),selected);
  const src=cv.toDataURL('image/png');rememberRaster(src,cv);
  Object.assign(selected,{type:'raster',x:0,y:0,w:d.width,h:d.height,rotation:0,opacity:100,flipX:false,flipY:false,fillType:'none',strokeWidth:0,imageSrc:'',rasterSrc:src});
  refreshLayers();return selected;
 }
 return newRasterLayer({commitNow:false});
}
function select(id,toggle=false,isolated=false){if(toggle){const ids=[...app.selectedIds],e=app.doc.elements.find(x=>x.id===id),group=e?.groupId&&!isolated?groupMembers(e.groupId).map(x=>x.id):[id];const all=group.every(x=>ids.includes(x));if(all)for(const gid of group){const n=ids.indexOf(gid);if(n>=0)ids.splice(n,1)}else for(const gid of group)if(!ids.includes(gid))ids.push(gid);setSelected(ids,isolated)}else setSelected(id?[id]:[],isolated)}
function duplicateElement(){const elements=picked().filter(e=>!isLayerLocked(e));if(!elements.length)return;const ids=appendCanvasGraph(selectedCanvasGraph(elements),Math.round(app.doc.width*.025),' — копия');setSelected(ids,true);commit();refreshLayers();refreshInspector()}
function deleteElement(){if(blockMobileRichTextAction())return;if(!app.selectedIds.length)return;const deletable=new Set(picked().filter(e=>!isLayerLocked(e)).map(e=>e.id));if(!deletable.size)return rejectLocked();rememberLayerSelection();app.doc.elements=app.doc.elements.filter(e=>!deletable.has(e.id));setSelected([]);commit('Удаление слоя');refreshLayers();refreshInspector()}

function moveLayer(dir){const e=active();if(!e||isLayerLocked(e))return;const index=app.doc.elements.findIndex(x=>x.id===e.id),to=index+dir;if(to<0||to>=app.doc.elements.length)return;const other=app.doc.elements[to];app.doc.elements[to]=e;app.doc.elements[index]=other;commit();refreshLayers();renderMobileLayers()}
// Reveal only on a new single selection or when opening Layers. Collapsed
// folders are document data. Scroll to the nearest visible ancestor in that case.
function revealSelectedLayer(root){
 if(app.selectedIds.length!==1||!root.clientHeight||mobileLayerMulti)return;
 const e=active();if(!e)return;
 const rows=new Map([...root.querySelectorAll('.layer-sort')].map(row=>[row.dataset.sort,row]));
 const row=rows.get(e.id)||ancestorGroups(e.groupId).map(group=>rows.get(group.id)).find(Boolean);
 if(!row)return;
 const r=row.getBoundingClientRect(),box=root.getBoundingClientRect();
 if(r.top<box.top)root.scrollTop+=r.top-box.top;
 else if(r.bottom>box.bottom)root.scrollTop+=r.bottom-box.bottom;
}
function refreshLayers(){const box=$('#layers');if(!app.doc)return;
 canvas.setAttribute('aria-label',active()?'Холст. Выбран слой '+active().name:'Холст. Выбрано слоёв: '+app.selectedIds.length);
 if(app.mobileLayersOpen)mobileLayerPendingScroll=$('#mobileLayerList').scrollTop;
 $('#layerCount').textContent=app.doc.elements.length;box.innerHTML=layerHTML(false);
 if(app.mobileLayersOpen)renderMobileLayers();
}
const numField=(label,key,v,{min=-100000,max=100000,step=1}={})=>`<label>${label}<input data-key="${key}" type="number" value="${fmt(v)}" min="${min}" max="${max}" step="${step}"></label>`;
const colorField=(label,key,v)=>`<label>${label}<span class="color-control"><input data-key="${key}" type="color" value="${html(v||'#ffffff')}"><input data-hex="${key}" type="text" spellcheck="false" maxlength="7" value="${html(v||'#ffffff')}" placeholder="#RRGGBB"></span></label>`;
const sliderField=(label,key,v,min,max,step=1)=>`<label>${label} <span class="range-value">${fmt(v)}</span><input data-key="${key}" type="range" value="${v}" min="${min}" max="${max}" step="${step}"></label>`;
const selectField=(label,key,v,opts)=>`<label>${label}<select data-key="${key}">${opts.map(([key,txt])=>`<option value="${html(key)}" ${String(v)===String(key)?'selected':''}>${html(txt)}</option>`).join('')}</select></label>`;

const inspectorSectionsStorageKey='kartochnaya-ui-inspector-sections-v1';
const collapsedInspectorSections=(()=>{
 try{
  const stored=JSON.parse(localStorage.getItem(inspectorSectionsStorageKey));
  return new Set(Array.isArray(stored)?stored.filter(title=>typeof title==='string'):[]);
 }catch{return new Set()}
})();
const propertySection=(title,inside,icon='settings')=>{
 if(mobileV36Small())return `<section class="ins-section"><div class="ins-section-head">${uiIcon(icon)}<strong>${title}</strong></div><div class="ins-section-body">${inside}</div></section>`;
 const expanded=!collapsedInspectorSections.has(title);
 return `<section class="ins-section${expanded?'':' ins-section-collapsed'}"><button type="button" class="ins-section-head ins-section-toggle" data-ins-section="${html(title)}" aria-expanded="${expanded}">${uiIcon(icon)}<strong>${title}</strong><span class="ins-section-arrow" aria-hidden="true"></span></button><div class="ins-section-body"${expanded?'':' hidden'}>${inside}</div></section>`;
};
for(const type of ['keydown','keyup'])$('#inspector').addEventListener(type,ev=>{
 if(ev.target.closest('button[data-ins-section],#documentExport summary,#documentExport button')&&['Enter',' '].includes(ev.key)&&!mobileV36Small())ev.stopPropagation();
});
$('#inspector').addEventListener('click',ev=>{
 const button=ev.target.closest('button[data-ins-section]');
 if(!button||mobileV36Small())return;
 const expanded=button.getAttribute('aria-expanded')!=='true',section=button.closest('.ins-section');
 button.setAttribute('aria-expanded',String(expanded));
 section.classList.toggle('ins-section-collapsed',!expanded);
 section.querySelector('.ins-section-body').hidden=!expanded;
 if(expanded)collapsedInspectorSections.delete(button.dataset.insSection);
 else {collapsedInspectorSections.add(button.dataset.insSection);if(button.dataset.insSection==='Эффекты'){fxCloseMenu();fxClosePopover()}}
 try{localStorage.setItem(inspectorSectionsStorageKey,JSON.stringify([...collapsedInspectorSections]))}catch{}
});
const compactNum=(hint,key,val,opts={})=>`<label class="compact-field" title="${hint}"><span class="field-glyph">${hint}</span><input data-key="${key}" type="number" value="${fmt(val??0)}" min="${opts.min??-100000}" max="${opts.max??100000}" step="${opts.step??1}" aria-label="${hint}"></label>`;
const textAlignmentValues={left:'left',hcenter:'center',right:'right',justify:'justify',top:'top',vcenter:'middle',bottom:'bottom'};
function textAlignmentPressed(action){
 const key=['left','hcenter','right','justify'].includes(action)?'textAlign':'verticalAlign';
 const layers=picked().filter(e=>e.type==='text');
 return layers.length>0&&layers.every(e=>(e[key]||(key==='textAlign'?'left':'top'))===textAlignmentValues[action]);
}
function syncTextAlignmentButtons(){
 document.querySelectorAll('[data-align-scope="text"] [data-align]').forEach(b=>b.setAttribute('aria-pressed',String(textAlignmentPressed(b.dataset.align))));
}
const alignBar=(which='all',renderIcon=uiIcon)=>`<div class="alignbar" data-align-scope="${which}">${[['left','alignLeft','По левому краю'],['hcenter','alignCenter','По центру горизонтали'],['right','alignRight','По правому краю'],...(which==='text'?[['justify','alignJustify','По ширине']]:[]),['top','alignTop','По верхнему краю'],['vcenter','alignMiddle','По центру вертикали'],['bottom','alignBottom','По нижнему краю']].filter((a,i)=>which==='all'||(which==='text'?true:i<3)).map(([key,icon,title],i)=>`<button type="button" class="align-icon" data-align="${key}" title="${title}" aria-label="${title}"${which==='text'?` aria-pressed="${textAlignmentPressed(key)}"`:''}>${renderIcon(icon,key)}</button>`).join('')}</div>`;
const fillRow=(label,key,value,kind='solid')=>`<button type="button" class="fill-row" data-fill-open="${key}"><span class="fill-preview" style="background:${kind==='gradient'?`linear-gradient(90deg,${html(active()?.fill||'#888')},${html(active()?.fill2||'#ccc')})`:kind==='image'?'repeating-conic-gradient(#999 0 25%,#555 0 50%) 0 / 12px 12px':kind==='none'?'linear-gradient(135deg,transparent 45%,#ed5a70 46%,#ed5a70 54%,transparent 55%)':html(value||'#ffffff')}"></span><span class="fill-label">${label}</span><span class="fill-value">${kind==='image'?'Изображение':kind==='gradient'?(active()?.gradientMode==='radial'?'Радиальный':'Линейный'):kind==='none'?'Без заливки':String(value||'#ffffff').toUpperCase()}</span>${uiIcon('settings')}</button>`;
function imageModeControls(e){
 return `<div class="image-fit-modes"><label>Размещение фото<select data-key="imageFit" aria-label="Режим заполнения изображения"><option value="fill" ${(!e.imageFit||e.imageFit==='fill')?'selected':''}>Fill · Заполнить</option><option value="fit" ${e.imageFit==='fit'?'selected':''}>Fit · Целиком</option><option value="crop" ${e.imageFit==='crop'?'selected':''}>Crop · Вручную</option></select></label><div class="action-row"><button type="button" class="linebtn" data-action="toggleCrop">${uiIcon('crop')} Кадрировать</button><button type="button" class="linebtn" data-action="image">${uiIcon('image')} Заменить</button></div><div class="ins-caption">Fit показывает фото целиком без обрезки. Fill заполняет рамку. Crop позволяет двигать, менять размер и поворачивать изображение внутри рамки.</div></div>`;
}
function setImageFit(e,mode){
 if(!e||e.fillType!=='image'||!['fill','fit','crop'].includes(mode))return;
 if(mode==='crop'&&e.imageFit==='fit'){
  const im=getImage(e.imageSrc);if(im){const min=Math.min(e.w/im.naturalWidth,e.h/im.naturalHeight),max=Math.max(e.w/im.naturalWidth,e.h/im.naturalHeight);e.cropZoom=min/max;}
  e.cropX=0;e.cropY=0;
 } else if(mode==='fit'||mode==='fill'){
  e.cropZoom=1;e.cropX=0;e.cropY=0;e.cropRotation=0;delete e.cropFlipX;delete e.cropFlipY;
 }
 e.imageFit=mode;
}
// During canvas pointer drags, update the existing inspector inputs in place.
// Rebuilding the inspector here would replace controls and interfere with focus,
// delegated listeners, the numeric stepper and the single Undo commit on release.
function syncInspectorTransformDuringDrag(){
 if(!['move','resize','rotate'].includes(app.drag?.type))return;
 if(!mobileV36Small()&&(app.selectedIds.length>1||isOneGroup())){syncDesktopGeometryFields();return}
 const e=active(),panel=$('#inspector');
 if(!e||!panel)return;
 for(const key of ['x','y','w','h','rotation']){
  const input=panel.querySelector('input[data-key="'+key+'"]');
  if(!input)continue;
  const value=String(fmt(e[key]??0));
  if(input.value!==value)input.value=value;
 }
}
const cardReleaseSection=doc=>doc.type==='template'
 ?propertySection('Выпуск карточки','<button class="btn btn-primary full" data-action="makeCard">'+(cloudTab(doc.id)?'Создать карточку на устройстве':'Создать карточку из шаблона')+'</button>','duplicate'):'';
// Desktop composition only; keep mobile panes and existing property handlers intact.
const inspectorSymbol=code=>`<span class="ds-symbol" aria-hidden="true">&#x${code};</span>`;
const inspectorCommand=(action,code,label,extra='')=>`<button type="button" class="ins-command" data-ins-command="${action}" title="${label}" aria-label="${label}" ${extra}>${inspectorSymbol(code)}</button>`;
// A multi-selection is resized proportionally around its visible top-left bound.
// This preserves rotations and spacing without introducing skew into the model.
function desktopGeometryValues(elements=picked()){
 if(elements.length===1&&!isOneGroup())return {...elements[0],opacity:elements[0].opacity??100};
 const b=selectionBounds(elements);if(!b)return {};
 const common=key=>elements.every(e=>(e[key]??(key==='opacity'?100:0))===(elements[0][key]??(key==='opacity'?100:0)))?(elements[0][key]??(key==='opacity'?100:0)):null;
 return {x:b.x,y:b.y,w:b.right-b.x,h:b.bottom-b.y,rotation:common('rotation'),opacity:common('opacity')};
}
const desktopGeometryLocked=elements=>elements.some(layer=>isLayerLocked(layer))||(app.selectedGroupIds||[]).some(id=>protectedGroup(id));
function desktopSelectionProjection(key,value,elements=picked()){
 const n=Number(value);if(!Number.isFinite(n)||!elements.length||desktopGeometryLocked(elements))return null;
 const b=selectionBounds(elements),axis=key==='w'?'x':'y';
 const scale=['w','h'].includes(key)?Math.max(...elements.flatMap(e=>[1/e.w,1/e.h]),Math.max(1,n)/Math.max(.000001,axis==='x'?b.right-b.x:b.bottom-b.y)):1;
 return elements.map(e=>{
  if(key==='x'||key==='y')return {...e,[key]:e[key]+n-b[key]};
  if(key==='w'||key==='h'){
   const w=e.w*scale,h=e.h*scale;
   return {...e,w,h,x:b.x+(e.x+e.w/2-b.x)*scale-w/2,y:b.y+(e.y+e.h/2-b.y)*scale-h/2};
  }
  return {...e,[key]:key==='opacity'?clamp(n,0,100):n};
 });
}
function desktopGeometryNumber(key,code,label,value,min=-100000,max=100000,selection=false,name=label){
 return `<label class="compact-field ins-geometry-field" title="${label}">${inspectorSymbol(code)}<input data-ins-geometry data-key="${key}" ${selection?'data-selection-geometry':''} type="number" value="${value===null?'':fmt(value??0)}" placeholder="Разные" min="${min}" max="${max}" step="1" data-step-amount="1" aria-label="${name}"></label>`;
}
let desktopTransformExpanded=false,desktopTypographyExpanded=false;
function desktopTypographyDetails(content){
 if(mobileV36Small())return `<details class="desktop-type-advanced" open><summary>Расширенная типографика</summary>${content}</details>`;
 return `<details class="desktop-type-advanced"${desktopTypographyExpanded?' open':''}>
 <summary>Расширенная типографика<span class="ins-section-arrow" aria-hidden="true"></span></summary>
 <div class="desktop-type-actions">${content}</div></details>`;
}
function desktopGeometrySection(es){
 const selection=es.length>1||!!isOneGroup(),v=desktopGeometryValues(es),locked=desktopGeometryLocked(es);
 const num=(key,code,label,name,min,max)=>desktopGeometryNumber(key,code,label,v[key],min,max,selection,name);
 const alignCodes={left:'e00d',hcenter:'e00f',right:'e010',top:'e00c',vcenter:'e011',bottom:'e015'};
 const align=alignBar('all',(_icon,key)=>inspectorSymbol(alignCodes[key]));
 return propertySection('Положение',`<div class="compact-grid ins-geometry-grid">${num('x','e014','Положение X','X')}${num('y','e076','Положение Y','Y')}${num('w','f730',selection?'Ширина выделения · пропорционально':'Ширина',selection?'Ширина выделения':'W',1)}${num('h','ea16',selection?'Высота выделения · пропорционально':'Высота',selection?'Высота выделения':'H',1)}${isOneGroup()?'':num('rotation','e41a','Поворот, °',selection?'Поворот, °':'↻')}${num('opacity','e91c','Непрозрачность слоя, %','Непрозрачность %',0,100)}</div>${align}<details class="ins-transform-tools" ${desktopTransformExpanded?'open':''}><summary>Преобразование</summary><div class="ins-transform-row">${inspectorCommand('flipH','e3e8','Отразить по горизонтали',locked?'disabled':'')}${inspectorCommand('flipV','e3e8','Отразить по вертикали',locked?'disabled':'')}<span class="ins-transform-divider"></span>${[['left','e5c4','влево'],['up','e5d8','вверх'],['down','e5db','вниз'],['right','e5c8','вправо']].map(([key,code,label])=>inspectorCommand('nudge-'+key,code,'Сдвинуть '+label+' · 1 px, Shift — 10 px',locked?'disabled':'')).join('')}</div>${selection?'<p class="ins-caption">Размеры выделения связаны. Пропорции и расположение слоёв сохраняются.</p>':''}</details>`);
}
function syncDesktopGeometryFields(elements=picked(),force=false){
 const values=desktopGeometryValues(elements);
 for(const field of $('#inspector').querySelectorAll('[data-ins-geometry]')){
  if(!force&&document.activeElement===field)continue;
  const value=values[field.dataset.key];field.value=value===null?'':String(fmt(value??0));
 }
}
function cancelDesktopGeometryPreview(){
 const draft=app.desktopGeometryPreview;if(!draft)return;
 app.desktopGeometryPreview=null;
 if(draft.field.isConnected){draft.field.dataset.geometryCanceled='1';draft.field.value=draft.initial}
 paint();
}
function changeDesktopSelectionGeometry(field,final){
 if(field.dataset.geometryCanceled){delete field.dataset.geometryCanceled;return}
 if(field.value.trim()===''){if(final)cancelDesktopGeometryPreview();return}
 const previous=app.desktopGeometryPreview;
 if(previous&&(previous.doc!==app.doc||previous.selection!==app.selectedIds)){cancelDesktopGeometryPreview();return}
 const originals=previous?.originals||picked().map(e=>clone(e));
 const projected=desktopSelectionProjection(field.dataset.key,field.value,originals);if(!projected)return;
 if(!final){app.desktopGeometryPreview={doc:app.doc,selection:app.selectedIds,originals,elements:projected,field,initial:previous?.initial??(desktopGeometryValues(originals)[field.dataset.key]??'')};paint();return}
 app.desktopGeometryPreview=null;
 for(const layer of projected){const target=app.doc.elements.find(e=>e.id===layer.id);if(target){const keys=['w','h'].includes(field.dataset.key)?['x','y','w','h']:[field.dataset.key];for(const key of keys)target[key]=layer[key];if(['w','h'].includes(field.dataset.key))autoFitTextFont(target,{preserveSizeBase:true})}}
 commit();syncDesktopGeometryFields(picked(),true);
}
$('#inspector').addEventListener('keydown',ev=>{
 if(ev.target.matches('textarea.ins-object-name')&&ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();ev.stopPropagation();ev.target.blur();canvas.focus({preventScroll:true});return}
 if(ev.key!=='Escape'||!ev.target.matches('[data-selection-geometry]')||!app.desktopGeometryPreview)return;
 ev.preventDefault();ev.stopImmediatePropagation();cancelDesktopGeometryPreview();ev.target.blur();syncDesktopGeometryFields();canvas.focus({preventScroll:true});
},true);
window.addEventListener('blur',cancelDesktopGeometryPreview);

function finishDesktopInspector(root,es,e,d){
 if(mobileV36Small())return;
 const group=isOneGroup()?groupInfo(app.selectedGroupIds?.[0]||es[0]?.groupId):null;
 const types={text:['Текст','e264'],image:['Фотография','e3f4'],raster:['Растр','e3ae'],path:['Векторный контур','e155'],vector:['Фигура','eb54'],rect:['Прямоугольник','eb54'],circle:['Эллипс','ef4a']};
 const [type,code]=group?['Группа','e2c7']:es.length>1?['Множественное выделение','e53b']:types[e?.type]||[e?'Фигура':'Холст','e25e'];
 root.dataset.inspectorKind=group?'group':es.length>1?'multiple':e?.type||'document';
 const title=root.querySelector('.ins-object-title');
 if(title){
  const name=group?`<input class="ins-object-name" data-ins-group-name="${html(group.id)}" aria-label="Имя группы" title="${html(group.name)}" value="${html(group.name)}" ${groupEffectiveLocked(group)?'disabled':''}>`:e?`<textarea class="ins-object-name" data-key="name" aria-label="Имя слоя" title="${html(e.name)}" rows="1">${html(e.name)}</textarea>`:`<strong class="ins-selection-name">${html(group?.name|| (es.length>1?`Выбрано ${es.length} слоя`:'Холст'))}</strong>`;
  title.innerHTML=`<span class="ins-type" title="${type}" role="img" aria-label="${type}">${inspectorSymbol(code)}</span>${name}${e?.type==='text'?inspectorCommand('edit','f097','Редактировать текст',isLayerLocked(e)?'disabled':''):''}${es.length?inspectorCommand('actions','e5d3','Действия с выделением','aria-haspopup="menu"'):''}`;
 }
 if(!es.length){
  root.innerHTML=propertySection('Холст',`<div class="compact-grid">${desktopGeometryNumber('_docWidth','f730','Ширина холста',d.width,100,5000,false,'Ширина')}${desktopGeometryNumber('_docHeight','ea16','Высота холста',d.height,100,5000,false,'Высота')}</div>${fillRow('Фон холста','_docBackground',d.background)}<button type="button" class="ins-view-action" data-ins-command="series">${inspectorSymbol('e8eb')}Холсты серии</button>`)+propertySection('Документ',`<label>Название<input data-doc="title" value="${html(d.title)}"></label>`)+(app.pixelSelection?propertySection('Эффекты',fxInspectorContent(null),'settings'):'')+cardReleaseSection(d);
 }
 if(es.length){
  const old=[...root.children].find(section=>section.querySelector('[data-ins-section="Положение и размеры"],[data-ins-section="Выравнивание"]'));
  if(old){old.insertAdjacentHTML('beforebegin',desktopGeometrySection(es));old.remove()}
  const geometry=root.querySelector('[data-ins-section="Положение"]')?.closest('.ins-section');
  const tools=geometry?.querySelector('.ins-transform-tools');
  if(tools){
   geometry.classList.add('ins-geometry-section');geometry.append(tools);
   const summary=tools.querySelector('summary');summary.innerHTML=inspectorSymbol('e429');summary.title='Преобразование';summary.setAttribute('aria-label','Преобразование');
  }
  const opacity=root.querySelector('[data-ins-section="Внешний вид"]')?.parentElement.querySelector('[data-key="opacity"]');
  opacity?.closest('label')?.remove();
  if(e&&(e.type==='rect'||e.type==='image'||e.vectorRoundable)){
   const geometry=root.querySelector('[data-ins-section="Положение"]').closest('.ins-section');
   geometry.insertAdjacentHTML('afterend',propertySection('Фигура',desktopGeometryNumber('corner','e920','Радиус',e.corner||0,0,100000,false,'◜')));
  }
  const figure=root.querySelector('[data-ins-section="Фигура"]')?.closest('.ins-section');
  const library=root.querySelector('[data-ins-section="Библиотека фигур"]')?.closest('.ins-section');
  if(figure&&library){figure.querySelector('.ins-section-body').append(...library.querySelector('.ins-section-body').children);library.remove()}
  if(desktopGeometryLocked(es))root.querySelectorAll('[data-ins-geometry],[data-align-scope=all] button').forEach(control=>control.disabled=true);
 }
 if(e?.layerMaskSrc)root.insertAdjacentHTML('beforeend',propertySection('Маска',`<button type="button" class="linebtn wide" data-ins-command="mask">${inspectorSymbol('e3be')} Редактировать маску</button>`));
 const appearance=[...root.children].find(section=>section.querySelector('[data-ins-section="Внешний вид"]'));
 if(appearance){const layer=[...root.children].find(section=>section.querySelector('[data-ins-section="Слой"]'));root.insertBefore(appearance,layer||null)}
 if(es.some(layer=>isLayerLocked(layer))){
  const status=document.createElement('div');status.className='ins-lock-status';
  status.innerHTML=`${inspectorSymbol('e899')}<span>${es.every(layer=>isLayerLocked(layer))?'Выделение заблокировано':'Есть заблокированные слои'}</span>`;
  if(e&&!groupEffectiveLocked(groupInfo(e.groupId)))status.innerHTML+=inspectorCommand('unlock','e898','Разблокировать слой');
  title?.after(status);
 }
}
$('#inspector').addEventListener('toggle',ev=>{
 const details=ev.target;if(!details.isConnected||mobileV36Small())return;
 if(details.matches('.ins-transform-tools'))desktopTransformExpanded=details.open;
 if(details.matches('.desktop-type-advanced')&&details.querySelector('.desktop-type-actions'))desktopTypographyExpanded=details.open;
},true);
$('#inspector').addEventListener('change',ev=>{const id=ev.target.dataset.insGroupName;if(!id)return;const group=groupInfo(id);if(group&&!groupEffectiveLocked(group)&&ev.target.value.trim()){group.name=ev.target.value.trim();commit();refreshLayers()}});
$('#inspector').addEventListener('click',ev=>{
 const button=ev.target.closest('[data-ins-command]');if(!button||button.disabled)return;
 const command=button.dataset.insCommand;
 if(command==='flipH'||command==='flipV'){contextAction(command);refreshInspector()}
 if(command.startsWith('nudge-')){const dir=command.slice(6),step=ev.shiftKey?10:1;for(const layer of picked().filter(e=>!isLayerLocked(e))){if(dir==='left')layer.x-=step;if(dir==='right')layer.x+=step;if(dir==='up')layer.y-=step;if(dir==='down')layer.y+=step}commit();syncDesktopGeometryFields()}
 if(command==='actions'){const r=button.getBoundingClientRect();app.contextGuide=-1;prepareLayerMenu(null,r.right,r.bottom)}
 if(command==='edit')openInlineText();
 if(command==='series'){$('#seriesSidebar').scrollIntoView({block:'nearest'});$('#seriesSidebarAdd').focus()}
 if(command==='mask'&&active())addLayerMask(active().id);
 if(command==='unlock'&&active()&&!groupEffectiveLocked(groupInfo(active().groupId))){active().locked=false;commit();refreshLayers();refreshInspector()}
});

function refreshInspector(){
 if(app.desktopGeometryPreview)cancelDesktopGeometryPreview();
 const openPicker=$('#fillPopover');if(openPicker?._uiOwner&&!desktopFillOwnerValid())closeFillPopover();
 mobileListSettings.sync();mobileTextPaint.sync();
 if(typographyOpen)queueMicrotask(syncTypographyPanel);
 if(listPanel&&!listPanel.applying&&!listOwnerValid(listPanel))closeListStylePanel();
 if(underlinePanel&&!underlineOwnerValid())closeUnderlinePanel();
 if(app.maskEditId&&app.doc?.elements.find(e=>e.id===app.maskEditId)){const el=app.doc.elements.find(e=>e.id===app.maskEditId);$('#inspectorContent').innerHTML=`<div class="ins-object-title">◩ Маска · ${html(el.name)}</div><section class="ins-section"><p class="layer-mask-edit-note">Режим маски: кисть рисует только по непрозрачности слоя. Чёрный скрывает, белый проявляет. X переключает цвет независимо от раскладки.</p><div class="layer-mask-btns"><button class="linebtn" data-mask-fill="black">Залить чёрным</button><button class="linebtn" data-mask-fill="white">Залить белым</button></div><button class="linebtn wide" data-mask-exit="1">Редактировать изображение</button></section>`;return}

 if(mobileV36Small()&&app.panelOpen&&app.mobilePane){renderMobilePane();return}
 const root=$('#inspectorContent'),es=picked(),e=active(),d=app.doc;
 const advanced=root.querySelector('.desktop-type-advanced:has(.desktop-type-actions)');
 if(advanced&&!mobileV36Small())desktopTypographyExpanded=advanced.open;
 if(!d){if(root)root.innerHTML='';return}
 if(es.length>1){
  const allText=es.every(x=>x.type==='text'),common=es[0],opts=fontFamilies().map(f=>[f,f]);
  root.innerHTML=`<div class="ins-object-title">${uiIcon('layers')} ${isOneGroup()?'Группа':`Выбрано ${es.length} слоя`}</div>${propertySection('Выравнивание',alignBar(),'align')}${allText?propertySection('Типографика',`${fontSelectControl(common)}<div class="cols2">${fontVariantField(common)}${fontSizeField(common,'Размер')}</div><div class="cols2">${lineHeightField(common)}${letterSpacingField(common)}</div>${mobileV36Small()?textDecorationControls()+alignBar('text'):desktopTypographyDetails(textDecorationControls()+alignBar('text'))}`,'font')+propertySection('Заливка',fillRow('Заливка текста','fill',common.fill,common.fillType||'solid'),'fill')+propertySection('Обводка',textStrokeControls(common),'stroke'):''}${propertySection('Эффекты',fxInspectorContent(common),'settings')}${propertySection('Действия',`<div class="action-row"><button class="linebtn" data-action="duplicate">${uiIcon('duplicate')} Копия</button><button class="linebtn" data-action="group">${uiIcon('layers')} ${isOneGroup()?'Разгруппировать':'Сгруппировать'}</button><button class="linebtn" data-action="delete">${uiIcon('delete')} Удалить</button></div>`,'more')}`;finishDesktopInspector(root,es,e,d);return;
 }
 if(!e){root.innerHTML=`<div class="ins-object-title">${uiIcon('settings')} Холст</div>${propertySection('Документ',`<label>Название<input data-doc="title" value="${html(d.title)}"></label><div class="cols2">${numField('Ширина','_docWidth',d.width,{min:100,max:5000})}${numField('Высота','_docHeight',d.height,{min:100,max:5000})}</div>`,'position')}${propertySection('Фон',fillRow('Фон холста','_docBackground',d.background),'fill')}${app.pixelSelection?propertySection('Эффекты',fxInspectorContent(null),'settings'):''}${cardReleaseSection(d)}`;finishDesktopInspector(root,es,e,d);return}
 const fontOpts=fontFamilies().map(n=>[n,n]);
 let s=`<div class="ins-object-title">${uiIcon(e.type)} <input class="ins-object-name" data-key="name" aria-label="Имя слоя" value="${html(e.name)}"></div>`;
 s+=propertySection('Положение и размеры',`${alignBar()}<div class="compact-grid">${compactNum('X','x',e.x)}${compactNum('Y','y',e.y)}${compactNum('W','w',e.w,{min:1})}${compactNum('H','h',e.h,{min:1})}${compactNum('↻','rotation',e.rotation,{step:1})}${e.type==='rect'||e.type==='image'||e.vectorRoundable?compactNum('◜','corner',e.corner||0,{min:0}):'<span class=compact-placeholder></span>'}</div><div class="ins-caption">${e.groupId?'<span class="isolated-pill">В группе · Ctrl+клик для выбора объекта</span>':''} Alt + протягивание числа — изменение значения</div>`,'position');
 s+=propertySection('Внешний вид',`<div class="cols2">${numField('Непрозрачность %','opacity',e.opacity,{min:0,max:100})}${selectField('Отражение','flipX',e.flipX?'true':'false',[['false','Обычное'],['true','По горизонтали']])}</div>${selectField('Режим наложения','blendMode',e.blendMode||'normal',BLEND_OPTIONS)}`,'opacity');
 if(e.type==='path')s+=propertySection('Векторный контур',`<div class="ins-caption">${e.pathNodes?.length||0} опорных точек · ${e.pathClosed?'Замкнутый':'Открытый'} контур</div><div class="action-row"><button class="linebtn" data-action="editPath">⌁ Редактировать узлы</button><button class="linebtn" data-action="togglePath">${e.pathClosed?'Разомкнуть':'Замкнуть'}</button><button class="linebtn" data-action="saveShape">♡ В Фигуры</button></div><div class="ins-caption">Двойной клик по контуру — узлы; по узлу — плавная/угловая точка; Alt + ручка — независимое управление. Ctrl+клик по новой точке — прямая после кривой.</div>`,'position');
 if(e.type==='raster')s+=propertySection('Растровый слой',`<label>Цвет заливки<input type="color" id="rasterFillColor" value="${html(e.rasterFillColor||'#7457ed')}"></label><button class="linebtn wide" type="button" id="rasterFillAction">Залить ${app.pixelSelection?'выделение':'растровый слой'} цветом</button><div class="ins-caption">Растровая заливка сохраняется в этом же слое. Последующие мазки кисти не создают новые слои.</div>`,'fill');
 if(e.type==='vector')s+=propertySection('Библиотека фигур','<button class="linebtn wide" data-action="saveShape">＋ Сохранить в Фигуры</button>','more');
 if(e.type==='text'){
  s+=propertySection('Типографика',`<div class="desktop-font-search-row"><input type="search" data-ui-font-search aria-label="Поиск шрифта" placeholder="Поиск шрифта"><select data-ui-font-filter aria-label="Категория шрифтов">${v41FontCategories.map(([id,name])=>'<option value="'+id+'" '+(v41DesktopFontCategory===id?'selected':'')+'>'+name+'</option>').join('')}</select></div><div class="cols2 desktop-font-family-row">${fontSelectControl(e)}${fontVariantField(e)}</div><div class="cols3 desktop-font-metrics">${fontSizeField(e)}${lineHeightField(e)}${letterSpacingField(e)}</div>${desktopTypographyDetails(textDecorationControls(e)+baselineShiftControls(e)+textCaseControls(e)+alignBar('text')+(underlineDesktop()?paragraphListControls(e):''))}`,'font');

  s+=propertySection('Заливка',fillRow('Заливка текста','fill',e.fillType==='solid'?e.textColor:e.fill,e.fillType||'solid'),'fill');
 }else{
  s+=propertySection('Заливка',fillRow('Заливка','fill',e.fill,e.fillType||'solid')+`${e.fillType==='image'?imageModeControls(e):''}`,'fill');
 }
  if(e.type==='text'&&e.textMode==='path')s+=propertySection('Текст по кривой',`${numField('Смещение начала, %','textPathOffset',e.textPathOffset||0,{min:0,max:100})}${selectField('Сторона кривой','textPathSide',e.textPathSide||'above',[['above','Над кривой'],['below','Снизу (Flip)']])}`,'align');
 s+=propertySection('Обводка',e.type==='text'?textStrokeControls(e):`${fillRow('Цвет обводки','stroke',e.stroke)}<div class="cols2">${numField('Толщина, px','strokeWidth',e.strokeWidth||0,{min:0,max:500})}${selectField('Вид','strokeStyle',e.strokeStyle||'solid',[['solid','Сплошная'],['dashed','Пунктирная'],['dotted','Точечная']])}</div>`,'stroke');
 if(e.fillType==='image'&&e.type!=='text')s+=propertySection('Кадрирование',`${sliderField('Масштаб','cropZoom',e.cropZoom,.02,20,.01)}<div class="cols2">${numField('Смещение X %','cropX',e.cropX)}${numField('Смещение Y %','cropY',e.cropY)}</div>${numField('Поворот фото','cropRotation',e.cropRotation)}`,'crop');
  s+=propertySection('Эффекты',fxInspectorContent(e),'settings');
  s+=propertySection('Слой',`<div class="action-row"><button class="linebtn" data-action="duplicate">${uiIcon('duplicate')} Копия</button><button class="linebtn" data-action="lock">${uiIcon(e.locked?'lock':'unlock')} ${e.locked?'Разблокировать':'Заблокировать'}</button><button class="linebtn" data-action="visibility">${uiIcon(e.visible?'eye':'eyeOff')} ${e.visible?'Скрыть':'Показать'}</button><button class="linebtn" data-action="delete">${uiIcon('delete')} Удалить</button></div>`,'layers');
 root.innerHTML=s;
 finishDesktopInspector(root,es,e,d);
 if(isLayerLocked(e)){
  for(const control of root.querySelectorAll('input,select,textarea,button')){
   if(control.matches('[data-ins-section],[data-ins-command=actions],[data-ins-command=unlock]')||control.dataset.action==='visibility'||control.dataset.action==='lock'&&!groupEffectiveLocked(groupInfo(e.groupId))||control.closest('summary'))continue;
   control.disabled=true;
  }
 }
}
// v0.35: all mobile editor surfaces float over the stage, never refit its zoom.
function mobileOverlayNodes(){return {layers:$('#mobileLayersSheet'),inspector:$('#rightPanel'),series:$('#mobileSeriesSheet'),shapes:$('#shapeTray'),resources:$('#assetsPopover'),selection:$('#selectionMenu'),history:$('#historyPopover')}}
function syncMobileOverlayState(){
 if(!mobileV36Small()){document.body.classList.remove('mobile-panel-visible');return}
 const e=mobileOverlayNodes();const blocking=e.layers.classList.contains('open')||e.inspector.classList.contains('open')||!e.series.classList.contains('hidden')||!e.shapes.classList.contains('hidden')||!e.resources.classList.contains('hidden');
 document.body.classList.toggle('mobile-panel-visible',blocking);
}
function closeMobileOverlays(except=''){
 if(!mobileV36Small())return;
 if(except!=='mobileProperties'&&typeof mobileV36Close==='function')mobileV36Close();
 const e=mobileOverlayNodes();
 if(except!=='layers'){restoreLayersCamera();e.layers.classList.remove('open');app.mobileLayersOpen=false;$('#mobileLayersHeaderBtn').classList.remove('on')}
 if(except!=='inspector'){e.inspector.classList.remove('open');app.panelOpen=false;app.mobilePane=''}
 if(except!=='series')e.series.classList.add('hidden');
 if(except!=='shapes'){e.shapes.classList.add('hidden');$('#dockShapes').setAttribute('aria-expanded','false')}
 if(except!=='resources')e.resources.classList.add('hidden');
 if(except!=='selection')e.selection.classList.add('hidden');
 if(except!=='history'){e.history.classList.add('hidden');$('#historyToggle').setAttribute('aria-expanded','false')}
 syncMobileOverlayState();
}
// Physically relocate the existing history controls (one set of IDs), not a cloned dock.
function relocateMobileHistory(){
 const dock=$('.history-dock'),popover=$('#historyPopover'),toolbar=$('.floating-docks');
 const parent=mobileV36Small()?$('#mobileHistorySlot'):$('#desktopHistorySlot');
 const tools=$('.desktop-dock'),toolParent=mobileV36Small()?toolbar:$('#desktopToolRail');
 if(tools.parentNode!==toolParent)toolParent.append(tools);
 if(dock.parentNode!==parent)parent.append(dock,popover);
 const ink=$('#inkPopover'),inkParent=mobileV36Small()?$('#app'):toolbar;
 if(ink.parentNode!==inkParent)inkParent.append(ink);
 const status=$('#saveStatus'),statusParent=mobileV36Small()?$('.stage-status'):$('#desktopSaveSlot');if(status.parentNode!==statusParent)statusParent.append(status);
 syncMobileOverlayState();
}

function showInspector(mode='settings'){if(mobileV36Small()&&mode!=='document'&&app.selectedIds.length&&typeof mobileV36Open==='function'){mobileV36Open(mode);return}if(mobileV36Small()){closeMobileOverlays('inspector');app.mobilePane=mode;app.panelOpen=true;$('#rightPanel').classList.add('open');refreshInspector();syncMobileOverlayState()}}
function hideInspector(){closeListStylePanel();closeUnderlinePanel();cancelRegionEffects();if(mobileV36Small()&&typeof mobileV36Close==='function')mobileV36Close();app.panelOpen=false;app.mobilePane='';$('#rightPanel').classList.remove('open');syncMobileOverlayState()}
function changeProperty(key,val,final=false){if(app.mobileRichText)return;if(rejectMobileTextTarget(key))return;if(styleInlineSelection(key,val,final)||styleInlineLayer(key,val,final))return;if(app.wysiwyg&&!fallbackInlineWysiwyg('Форматирование'))return;const d=app.doc;const e=active()||(app.selectedIds.length>1?picked()[0]:null);if(!key.startsWith('_doc')&&picked().some(layer=>isLayerLocked(layer)))return rejectLocked();if(key.startsWith('_doc')){if(key==='_docWidth'||key==='_docHeight'){const n=clamp(Number(val)||100,100,5000);d[key==='_docWidth'?'width':'height']=Math.round(n);fitCanvas()}else if(key==='_docBackground')d.background=val}else if(e){const multiText=app.selectedIds.length>1&&picked().every(x=>x.type==='text')&&['fontFamily','fontWeight','fontVariant','fontSize','textColor','textAlign','lineHeight','letterSpacing','opacity','strokeWidth','stroke','strokeStyle','strokeOpacity'].includes(key);if(key==='lineHeight'&&isLineHeight(val))e.lineHeight=val;else if(['x','y','w','h','rotation','opacity','fontSize','lineHeight','letterSpacing','strokeWidth','corner','gradientAngle','cropZoom','cropX','cropY','cropRotation','textPathOffset','fillAlpha1','fillAlpha2'].includes(key)){let n=Number(val);if(!Number.isFinite(n))return;if(key==='w'||key==='h'||key==='fontSize')n=Math.max(1,n);if(key==='opacity')n=clamp(n,0,100);if(key==='strokeWidth')n=Math.max(0,n);if(key==='cropZoom')n=clamp(n,.02,20);if(key==='fontSize'&&e.type==='text'){retainRichTextSizeBase(e);e.autoFontSize=false;document.querySelectorAll('[data-text-auto-font]').forEach(box=>box.checked=false)}e[key]=n;if(['cropZoom','cropX','cropY','cropRotation'].includes(key))e.imageFit='crop'}else if(['flipX','flipY'].includes(key))e[key]=(val==='true'||val===true);else if(key==='imageFit')setImageFit(e,val);else if(key==='fontVariant'){const [weight,style]=String(val).split(':');e.fontWeight=weight||'400';e.fontStyle=style||'normal'}else if(key==='text')setTextValue(e,val);else e[key]=val;if(e.type==='text'&&['strokeWidth','stroke'].includes(key))restoreTextRuns(e,applyTextStyle(e,0,e.text.length,{[key]:null}).textRuns);if(multiText)for(const other of picked())if(other.id!==e.id){if(key==='fontVariant'){other.fontWeight=e.fontWeight;other.fontStyle=e.fontStyle}else{if(key==='fontSize')retainRichTextSizeBase(other);other[key]=e[key]}if(['strokeWidth','stroke'].includes(key))restoreTextRuns(other,applyTextStyle(other,0,other.text.length,{[key]:null}).textRuns);if(key==='fontSize')other.autoFontSize=false}if(e.type==='text'&&['w','h','fontFamily','fontWeight','fontVariant','fontStyle','lineHeight','letterSpacing'].includes(key)){const targets=multiText?picked():[e];for(const text of targets)if(autoFitTextFont(text,{preserveSizeBase:true})&&app.editingId===text.id)positionInlineText();if(!multiText)syncTextAutoFontControls(e)}if(key==='fillType'&&e.type==='text'&&val!=='solid'&&(e.fillType==='solid'||!e.fill)){e.fill=e.textColor||'#000000'}if(key==='fillType'&&val==='gradient'){gradientGeometry(e);gradientStops(e)}if(key==='fillType'&&val==='image'&&!e.imageSrc){app.pendingImage={kind:'fill',id:e.id};$('#imageInput').click()}}else if(key==='title'||key.startsWith('doc')){d.title=val}if(key==='title')markCardNameManual(d);if(key==='title'||key==='name'){renderDocumentTabs();refreshLayers()}if(final)commit();else{paint();saveSoon()}}
function handleInspectorChange(ev,final=false){const t=ev.target;if(t.hasAttribute('data-selection-geometry')){changeDesktopSelectionGeometry(t,final);return}if(t.dataset.hex){const color=String(t.value).trim();if(/^#[0-9a-f]{6}$/i.test(color)){changeProperty(t.dataset.hex,color,final);const other=$('#inspector [data-key="'+t.dataset.hex+'"]');if(other)other.value=color}else if(final){t.value=active()?.[t.dataset.hex]||app.doc.background||'#ffffff';toast('Укажи цвет в формате #RRGGBB')}return}if(t.dataset.doc){app.doc[t.dataset.doc]=t.value;if(t.dataset.doc==='title')markCardNameManual();renderDocumentTabs();if(final)commit();else saveSoon();return}if(!t.dataset.key)return;if(['fontSize','letterSpacing','lineHeight','strokeWidth'].includes(t.dataset.key)&&String(t.value).trim()==='')return;const editedValue=t.hasAttribute('data-line-height-input')?readLineHeightInput(t):t.value;
 if(t.dataset.key==='fontVariant'){const fam=t.dataset.fontVariantFamily||inspectorFontFamily(active())||active()?.fontFamily||'';const [w,st]=String(editedValue).split(':');if(fam&&cloudLibraryHost.fontsUI?.needsLoad(fam,w,st)){const doc=app.doc,sel=app.selectedIds;toast('Загружаем начертание шрифта…');void cloudLibraryHost.fontsUI.ensureFamilyReady(fam,w,st).then(()=>{if(doc===app.doc&&sel===app.selectedIds&&!homeVisible()){changeProperty('fontVariant',editedValue,true);refreshInspector();if(app.editingId)restoreInlineCaret()}}).catch(err=>{toast(err?.message||'Не удалось загрузить начертание');refreshInspector()});return}}
 inspectorEditingControl=t;try{changeProperty(t.dataset.key,editedValue,final)}finally{inspectorEditingControl=null}if(final&&['lineHeight','strokeWidth','strokeStyle'].includes(t.dataset.key))syncInspectorFontFamily();if(t.type==='range')t.parentElement.querySelector('.range-value').textContent=t.value;if(t.type==='color'){const v=$('#inspector [data-hex="'+t.dataset.key+'"]');if(v)v.value=t.value;}if(final&&(['fillType','fontFamily','fontVariant','imageFit'].includes(t.dataset.key))){refreshInspector();if(t.dataset.key==='fontVariant'&&app.editingId)restoreInlineCaret()}}
bindLineHeightControl($('#inspector'));
$('#inspector').addEventListener('change',e=>{if(e.target.dataset.clipCheckbox){const elem=app.doc.elements.find(x=>x.id===e.target.dataset.clipCheckbox);if(elem){elem.clipped=!e.target.checked;toggleClip(elem.id)}refreshInspector()}});
$('#inspector').addEventListener('change',ev=>{if(ev.target.matches('[data-text-auto-font]'))setTextAutoFont(ev.target.checked)});
$('#inspector').addEventListener('input',e=>handleInspectorChange(e,false));$('#inspector').addEventListener('change',e=>handleInspectorChange(e,true));$('#inspector').addEventListener('click',e=>{const b=e.target.closest('[data-align]');if(b){alignPicked(b.dataset.align,b.closest('[data-align-scope]')?.dataset.alignScope);return}const sw=e.target.closest('[data-fill-open]');if(sw){openFillPopover(sw.dataset.fillOpen,sw);return}});

// v0.15: menu hover previews change only the viewport, never the saved document.
function clearFontPreview(){if(app.fontPreview){app.fontPreview=null;paint()}}
function previewFont(family){if(isSystemFont(family))return;const es=picked().filter(e=>e.type==='text');if(!es.length)return;const ids=es.map(e=>e.id);const [weight,style]=regularVariant(family).split(':');app.fontPreview={family,weight,style,ids};paint()}
async function applyFontFamily(family){if(rejectMobileTextTarget('fontFamily'))return;const es=picked().filter(e=>e.type==='text');if(!es.length)return;clearFontPreview();const [weight,style]=regularVariant(family).split(':');
 if(isSystemFont(family)){
  const doc=app.doc,selected=app.selectedIds;
  await prepareSystemFace(family,weight,style,true);
  if(doc!==app.doc||selected!==app.selectedIds||homeVisible())return;
 }else if(cloudLibraryHost.fontsUI?.needsLoad(family,weight,style)){
  const doc=app.doc,selected=app.selectedIds;
  toast('Загружаем шрифт…');
  try{await cloudLibraryHost.fontsUI.ensureFamilyReady(family,weight,style)}
  catch(err){toast(err?.message||'Не удалось загрузить шрифт');return}
  if(doc!==app.doc||selected!==app.selectedIds||homeVisible())return;
 }
 if(styleInlineSelection('fontFamily',family,true)){refreshInspector();refreshMobileTools();if(!app.wysiwyg)restoreInlineCaret();return}
 if(app.wysiwyg?.applyLayerStyle({fontFamily:family,fontWeight:weight,fontStyle:style},{key:'fontFamily',final:true})){refreshInspector();refreshMobileTools();return;}
 if(app.wysiwyg&&!fallbackInlineWysiwyg('Шрифт слоя'))return;
 for(const e of es){e.fontFamily=family;e.fontWeight=weight;e.fontStyle=style;autoFitTextFont(e,{preserveSizeBase:true})}
 commit();refreshInspector();refreshMobileTools();if(app.editingId)restoreInlineCaret();toast('Шрифт: '+fontFamilyLabel(family));
}
$('#inspector').addEventListener('click',ev=>{
 const trigger=ev.target.closest('[data-font-open]');if(trigger){ev.preventDefault();const menu=trigger.parentElement.querySelector('.font-family-menu');menu?.classList.toggle('hidden');trigger.setAttribute('aria-expanded',String(!menu.classList.contains('hidden')));if(!menu.classList.contains('hidden'))v41RefreshDesktopFonts(menu);return}
 const opt=ev.target.closest('[data-font-option]');if(opt){ev.preventDefault();applyFontFamily(opt.dataset.fontOption)}
});
$('#inspector').addEventListener('change',ev=>{if(ev.target.matches('[data-font-filter]')){v41DesktopFontCategory=ev.target.value;v41RefreshDesktopFonts(ev.target.closest('.font-family-menu'));}});
$('#inspector').addEventListener('input',ev=>{if(ev.target.matches('[data-font-search]'))v41RefreshDesktopFonts(ev.target.closest('.font-family-menu'));});
$('#inspector').addEventListener('mouseover',ev=>{const opt=ev.target.closest('[data-font-option]');if(opt&&(!ev.relatedTarget||!opt.contains(ev.relatedTarget)))previewFont(opt.dataset.fontOption)});
$('#inspector').addEventListener('mouseout',ev=>{const menu=ev.target.closest('.font-family-menu');if(menu&&!menu.contains(ev.relatedTarget))clearFontPreview()});
$('#inspector').addEventListener('click',e=>{const mf=e.target.closest('[data-mask-fill]');if(mf){maskFill(mf.dataset.maskFill==='white'?'#ffffff':'#000000');return}if(e.target.closest('[data-mask-exit]')){app.maskEditId=null;inkRefreshColor();refreshLayers();refreshInspector();return}if(e.target.closest('[data-underline-open]')){openUnderlinePanel();return}const baseline=e.target.closest('[data-baseline-shift]');if(baseline){changeTextBaselineShift(baseline.dataset.baselineShift);return}const casing=e.target.closest('[data-text-case]');if(casing){changeTextCase(casing.dataset.textCase);return}const decoration=e.target.closest('[data-text-decoration]');if(decoration){toggleTextDecoration(decoration.dataset.textDecoration);return}const a=e.target.closest('[data-action]');if(!a)return;const action=a.dataset.action,e1=active();if(action==='duplicate')duplicateElement();if(action==='group')toggleGroup();if(action==='delete')deleteElement();if(action==='up')moveLayer(1);if(action==='down')moveLayer(-1);if(action==='image'){app.pendingImage={kind:'fill',id:e1.id};$('#imageInput').click()}if(action==='fonts')showDialog('fontDialog');if(action==='resetCrop'){if(app.cropMode||app.cropSession)exitCrop(false);e1.cropX=0;e1.cropY=0;e1.cropZoom=1;commit();refreshInspector()}if(action==='toggleCrop'){if(app.cropMode)exitCrop(true);else enterCrop();refreshInspector()}if(action==='lock'||action==='visibility'){e1[action==='lock'?'locked':'visible']=!e1[action==='lock'?'locked':'visible'];commit();refreshLayers();refreshInspector()}if(action==='makeCard')makeCardFrom(app.doc);if(action==='editPath'&&e1?.type==='path'){setPenMode(true,e1.id)}if(action==='togglePath'&&e1?.type==='path'){e1.pathClosed=!e1.pathClosed;commit();refreshInspector()}if(action==='saveShape')openSaveSelectedShape();if(action==='resetAutoName')resetAutoCardName();if(action==='clearGuides'){app.doc.rulers=[];commit();refreshInspector();toast('Направляющие удалены')}})
function renameLayerFromName(el){
 const id=el.dataset.rename,g=groupInfo(id),e=app.doc.elements.find(e=>e.id===id),obj=g||e;if(!obj)return;
 if(g?groupEffectiveLocked(g):isLayerLocked(e))return rejectLocked();
 const input=document.createElement('input');input.className='layer-rename-input';input.value=g?g.name:e.name;
 el.replaceWith(input);input.focus();input.select();let done=false;
 const finish=save=>{if(done)return;done=true;const val=input.value.trim();if(save&&val){if(g)g.name=val;else e.name=val;commit()}refreshLayers();refreshInspector()};
 input.addEventListener('keydown',ev=>{ev.stopPropagation();if(systemKey(ev))return;if(ev.key==='Enter'){ev.preventDefault();finish(true)}if(ev.key==='Escape'){ev.preventDefault();finish(false)}});
 input.addEventListener('blur',()=>finish(true));input.addEventListener('pointerdown',ev=>ev.stopPropagation());
}
function layerInteraction(root){
 let lastRenameDown=null,renamingUntil=0;
 // A rename double click must be consecutive: inspector, history and layer
 // controls interrupt it, even when the same name is clicked again within 540 ms.
 document.addEventListener('pointerdown',ev=>{
  if(!root.contains(ev.target)||!ev.target.closest('[data-rename]'))lastRenameDown=null;
 },true);
 root.addEventListener('pointerdown',ev=>{if(root.id==='mobileLayerList'&&(mobileLayerMulti||ev.pointerType==='touch'))return;const n=ev.target.closest('[data-rename]');if(!n)return;const id=n.dataset.rename,now=performance.now();if(lastRenameDown?.id===id&&now-lastRenameDown.time<540){ev.preventDefault();ev.stopPropagation();renamingUntil=now+600;renameLayerFromName(n);lastRenameDown=null;return}lastRenameDown={id,time:now}},true);
 root.addEventListener('dblclick',ev=>{const name=ev.target.closest('[data-rename]');if(name){ev.preventDefault();renameLayerFromName(name)}});
 root.addEventListener('click',ev=>{
   if(root.id==='mobileLayerList'){const menuButton=ev.target.closest('[data-mobile-layer-menu]');if(menuButton){ev.stopPropagation();openMobileLayerMenu(menuButton.dataset.mobileLayerMenu,menuButton);return;}if(mobileLayerMulti&&!ev.target.closest('[data-folder-toggle]')){if(ev.target.closest('button, .mobile-drag-handle'))return;const row=ev.target.closest('.layer-sort');if(row){const key=row.dataset.groupId?'g:'+row.dataset.groupId:'l:'+row.dataset.layer;if(mobileLayerChoice.has(key))mobileLayerChoice.delete(key);else mobileLayerChoice.add(key);renderMobileLayers();}return;}}
  if(ev.target.closest('.layer-rename-input')||root.querySelector('.layer-rename-input'))return;
  const folder=ev.target.closest('[data-folder-toggle]');if(folder){const g=groupInfo(folder.dataset.folderToggle);if(g){g.collapsed=!g.collapsed;commit();refreshLayers()}return}
  const clip=ev.target.closest('[data-clip-layer]');if(clip&&ev.altKey){ev.preventDefault();toggleClip(clip.dataset.clipLayer);return}
  if(ev.target.closest('[data-reset-autoname]')){ev.preventDefault();ev.stopPropagation();app.doc.hasCustomName=false;syncAutoCardTitle();commit('Возврат автоназвания');refreshLayers();refreshInspector();return}
  const toggle=ev.target.closest('[data-title-toggle]');if(toggle){
   ev.preventDefault();ev.stopPropagation();const el=app.doc?.elements.find(o=>o.id===toggle.dataset.titleToggle);if(!el||el.type!=='text'||isLayerLocked(el))return;
   setTitleLayer(el,!el.isTitleLayer);return;
  }
  const selectmask=ev.target.closest('[data-select-mask]');if(selectmask){ev.stopPropagation();const id=selectmask.dataset.selectMask;app.maskEditId=id;setSelected([id],true);inkRefreshColor();return}
  const selectlayer=ev.target.closest('[data-select-layer-thumb]');if(selectlayer){ev.stopPropagation();app.maskEditId=null;setSelected([selectlayer.dataset.selectLayerThumb],true);inkRefreshColor();return}
  const act=ev.target.closest('[data-layeract]');if(act){
   ev.preventDefault();ev.stopPropagation();if(act.disabled)return;
   const obj=act.dataset.kind==='group'?groupInfo(act.dataset.id):app.doc.elements.find(x=>x.id===act.dataset.id);
   if(!obj)return;
   const k=act.dataset.layeract==='visibility'?'visible':'locked';
   if(k==='locked'&&groupEffectiveLocked(groupInfo(act.dataset.kind==='group'?obj.parentId:obj.groupId)))return rejectLocked();
   if(k==='visible')obj.visible=obj.visible===false;else obj.locked=obj.locked!==true;
   if(k==='locked'&&obj.locked)cancelCropIfTargetLocked();
   commit(k==='visible'?(obj.visible?'Показ группы/слоя':'Скрытие группы/слоя'):(obj.locked?'Блокировка группы/слоя':'Разблокировка группы/слоя'));
   refreshLayers();refreshInspector();refreshMobileTools();return;
  }
  const row=ev.target.closest('.layer-sort');if(!row)return;
  if(row.dataset.groupId)selectGroup(row.dataset.groupId,ev.shiftKey||ev.ctrlKey||ev.metaKey||app.multiMode);
  else {const prev=ev.shiftKey||ev.ctrlKey||ev.metaKey||app.multiMode?[...(app.selectedGroupIds||[])]:[];select(row.dataset.layer,ev.shiftKey||ev.ctrlKey||ev.metaKey||app.multiMode,true);app.selectedGroupIds=prev;app.focusGroupId=prev.length===1?prev[0]:null;refreshLayers();revealLayerAboveSheet()}
 })
}
let maskMenuId=null;for(const root of [$('#layers'),$('#mobileLayerList')])root.addEventListener('contextmenu',ev=>{if(mobileV36Small()){ev.preventDefault();ev.stopPropagation();return}const thumb=ev.target.closest('[data-select-mask]');if(!thumb)return;ev.preventDefault();ev.stopPropagation();maskMenuId=thumb.dataset.selectMask;const menu=$('#maskContextMenu');menu.style.left=Math.max(8,Math.min(innerWidth-250,ev.clientX))+'px';menu.style.top=Math.max(8,Math.min(innerHeight-120,ev.clientY))+'px';menu.classList.remove('hidden');$('#maskContextEdit').focus({preventScroll:true})});
$('#maskContextEdit').onclick=()=>{if(maskMenuId&&editorSurface()){app.maskEditId=maskMenuId;setSelected([maskMenuId],true);inkRefreshColor()}$('#maskContextMenu').classList.add('hidden')};
$('#maskContextDelete').onclick=()=>{if(maskMenuId&&editorSurface())removeLayerMask(maskMenuId);$('#maskContextMenu').classList.add('hidden')};
$('#maskContextMenu').addEventListener('keydown',ev=>{
 if(systemKey(ev))return;
 if(ev.key==='Escape'){ev.preventDefault();$('#maskContextMenu').classList.add('hidden');canvas.focus({preventScroll:true})}
});
document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('#maskContextMenu'))$('#maskContextMenu').classList.add('hidden')},true);
layerInteraction($('#layers'));
// Drag layers between rows. A layer can be moved to the top by dropping below the last row.
function wireLayerReorder(root){
 let drag=null,raf=0;
 function clean(){if(drag?.holdTimer)clearTimeout(drag.holdTimer);cancelAnimationFrame(raf);raf=0;root.classList.remove('layer-reordering');root.querySelectorAll('.layer-sort').forEach(r=>r.classList.remove('sorting','sort-before','sort-after','sort-inside'));drag=null}
 function updateTarget(x,y){if(!drag)return;const rows=[...root.querySelectorAll('.layer-sort')];if(!rows.length)return;
  const area=root.getBoundingClientRect();let row=rows.find(r=>{const b=r.getBoundingClientRect();return y>=b.top&&y<=b.bottom})||(y<area.top?rows[0]:rows[rows.length-1]);
  const b=row.getBoundingClientRect();drag.target=row.dataset.sort;drag.targetGroup=row.dataset.groupId||null;
  drag.edge=row.dataset.groupId&&x>b.left+75&&y>b.top+b.height*.23&&y<b.bottom-b.height*.77?'inside':y<b.top+b.height/2?'before':'after';
  rows.forEach(r=>{r.classList.toggle('sort-before',r===row&&drag.edge==='before');r.classList.toggle('sort-after',r===row&&drag.edge==='after');r.classList.toggle('sort-inside',r===row&&drag.edge==='inside')});
 }
 function autoScroll(){if(!drag)return;if(!drag.ready||!drag.moved){raf=requestAnimationFrame(autoScroll);return}const b=root.getBoundingClientRect(),m=45;const speed=drag.y<b.top+m?-Math.min(16,(b.top+m-drag.y)*.5):drag.y>b.bottom-m?Math.min(16,(drag.y-(b.bottom-m))*.5):0;
  if(speed){root.scrollTop+=speed;updateTarget(drag.x,drag.y)}raf=requestAnimationFrame(autoScroll)}
 root.addEventListener('pointerdown',ev=>{if(ev.button!==0||ev.altKey||(root.id==='mobileLayerList'&&mobileLayerMulti)||ev.target.closest('button,input,.layer-actions,.layer-rename-input,[data-clip-layer]'))return;
  const row=ev.target.closest('.layer-sort');if(!row)return;const grip=!!ev.target.closest('.mobile-drag-handle');drag={id:row.dataset.sort,sourceGroup:row.dataset.groupId||null,pointerId:ev.pointerId,startX:ev.clientX,startY:ev.clientY,x:ev.clientX,y:ev.clientY,prevY:ev.clientY,moved:false,target:null,edge:'before',ready:ev.pointerType!=='touch'||grip,pointerType:ev.pointerType};
  // Touch gestures on a row belong to native scrolling; drag starts only on the handle.
  if(ev.pointerType==='touch'&&!grip){drag=null;return;}
  if(grip){ev.preventDefault();try{ev.target.setPointerCapture(ev.pointerId)}catch{}}
  raf=requestAnimationFrame(autoScroll);
 });
 window.addEventListener('pointermove',ev=>{if(!drag||ev.pointerId!==drag.pointerId)return;drag.x=ev.clientX;drag.y=ev.clientY;
  if(drag.pointerType==='touch'&&!drag.ready){if(Math.hypot(ev.clientX-drag.startX,ev.clientY-drag.startY)>8){drag.scrolling=true;clearTimeout(drag.holdTimer)}drag.prevY=ev.clientY;return;}
  if(!drag.moved&&Math.hypot(ev.clientX-drag.startX,ev.clientY-drag.startY)>7){drag.moved=true;root.classList.add('layer-reordering');root.querySelector(`[data-sort="${drag.id}"]`)?.classList.add('sorting')}
  if(drag.moved){updateTarget(drag.x,drag.y);ev.preventDefault()}
 },{passive:false});
 window.addEventListener('pointerup',ev=>{if(!drag||ev.pointerId!==drag.pointerId)return;const {id,target,edge,moved,sourceGroup,targetGroup,ready}=drag;clean();if(ready&&moved&&target&&editorSurface())reorderLayer(id,target,edge,sourceGroup,targetGroup)},true);
 window.addEventListener('pointercancel',ev=>{if(drag&&drag.pointerId===ev.pointerId)clean()},true);
 window.addEventListener('blur',clean);
 document.addEventListener('karto-screen-change',clean);
}
wireLayerReorder($('#layers'));wireLayerReorder($('#mobileLayerList'));

// Desktop layer sidebar width: stored locally per browser, independent from document geometry.
try{const stored=Number(localStorage.getItem('kartochnaya-layer-width'));if(stored>=190&&stored<=580)document.documentElement.style.setProperty('--layers-width',stored+'px')}catch(e){}
const layerResize=$('#layerPanelResize');
layerResize.addEventListener('pointerdown',ev=>{if(ev.button!==0)return;ev.preventDefault();layerResize.classList.add('resizing');layerResize.setPointerCapture(ev.pointerId);
 layerResize.dataset.startX=ev.clientX;layerResize.dataset.startW=$('.left-panel').getBoundingClientRect().width});
layerResize.addEventListener('pointermove',ev=>{if(!layerResize.hasPointerCapture(ev.pointerId))return;const w=clamp(Number(layerResize.dataset.startW)+ev.clientX-Number(layerResize.dataset.startX),190,580);document.documentElement.style.setProperty('--layers-width',Math.round(w)+'px')});
layerResize.addEventListener('pointerup',ev=>{layerResize.classList.remove('resizing');try{localStorage.setItem('kartochnaya-layer-width',Math.round($('.left-panel').getBoundingClientRect().width))}catch(e){};if(layerResize.hasPointerCapture(ev.pointerId))layerResize.releasePointerCapture(ev.pointerId);fitCanvas()});


// Canvas painting and selection
let imageRefreshPending=false;
const settledImageSources=new Set();
function imageSettled(src){
 settledImageSources.add(src);
 if(imageRefreshPending)return;imageRefreshPending=true;
 requestAnimationFrame(()=>{imageRefreshPending=false;app.mobileRichText?.view?.schedulePreview();paint();if(isArtboardSeries())refreshSeriesResources(settledImageSources);settledImageSources.clear();if(homeVisible())renderLibrary();if(!$('#tabPickerDialog').classList.contains('hidden'))renderTabPicker()});
}
function imageResource(src){return readImageResource(imgCache,src,()=>new Image(),imageSettled)}
function getImage(src){return imageResource(src).image}
const legacyPickerStopIds=new WeakMap();
function pickerGradientStops(e){
 const stops=readGradientStops(e);
 if(stops.every(stop=>stop.id))return stops;
 // Legacy stops need stable keys for controls and hit testing before the first edit.
 let ids=legacyPickerStopIds.get(e);
 if(!ids){ids=[];legacyPickerStopIds.set(e,ids)}
 for(const [index,stop] of stops.entries())if(!stop.id)stop.id=ids[index]||=uid();
 return stops;
}
function editPickerGradientStops(e){
 return e.gradientStops=pickerGradientStops(e);
}
function getGradientStop(stops){
 return stops.find(stop=>stop.id===$('#fillPopover').dataset.stopId)||stops[0];
}
function gradientCSS(e){
 const stops=readGradientStops(e).map(s=>`${hexAlpha(s.color,s.alpha)} ${s.pos}%`).join(',');
 return `${(e.gradientMode||'linear')==='radial'?'radial-gradient(circle at center,':'linear-gradient(90deg,'}${stops})`;
}
function gradientStopsUI(e){
 const stops=pickerGradientStops(e),current=getGradientStop(stops);
 return `<div class="cp-gradient-editor"><div class="cp-gradient-mode"><label>Тип градиента<select id="cpGradientMode"><option value="linear" ${(e.gradientMode||'linear')==='linear'?'selected':''}>↗ Линейный</option><option value="radial" ${e.gradientMode==='radial'?'selected':''}>◉ Радиальный</option></select></label><button type="button" class="cp-grad-add" data-gstop-add title="Добавить точку" aria-label="Добавить точку градиента">+</button></div>
 <div class="cp-gradient-preview" id="cpGradientPreview" aria-label="Шкала градиента: клик добавляет точку"><div class="cp-gradient-paint" style="background:${gradientCSS(e)}"></div>${stops.map(st=>`<button type="button" class="cp-gstop ${st.id===current?.id?'active':''}" data-gstop="${st.id}" title="${Math.round(st.pos)}%" style="left:${st.pos}%;--stop:${hexAlpha(st.color,st.alpha)}"></button>`).join('')}</div>
 <div class="cp-stop-top"><strong>Точки · ${stops.length}</strong><span style="color:#aeb0b8;font-size:10px">0–100%</span></div><div class="cp-stop-list">${stops.map(st=>`<div class="cp-stop-row ${st.id===current?.id?'active':''}" data-stop-row="${st.id}"><span class="stop-swatch" style="background:${hexAlpha(st.color,st.alpha)}"></span><input data-stop-position="${st.id}" type="number" min="0" max="100" step="1" value="${Math.round(st.pos)}" title="Позиция, %"><input data-stop-hex="${st.id}" value="${st.color.toUpperCase()}" aria-label="HEX точки"><input data-stop-alpha="${st.id}" type="number" min="0" max="100" value="${Math.round(st.alpha)}" title="Непрозрачность, %"><button class="stop-remove" data-gstop-remove="${st.id}" title="Удалить точку" ${stops.length<=2?'disabled':''}>×</button></div>`).join('')}</div><div class="cp-hint">Перетаскивай точки на шкале или ручки прямо на холсте. Двойной клик по линии на холсте добавляет точку. У каждого цвета своя прозрачность.</div></div>`;
}
function gradientScreenPosition(e,stop){const g=readGradientGeometry(e);return {x:g.a.x+(g.b.x-g.a.x)*stop.pos/100,y:g.a.y+(g.b.y-g.a.y)*stop.pos/100}}
function selectedGradientVisible(){return !!(active()&&active().fillType==='gradient'&&!$('#fillPopover').classList.contains('hidden')&&$('#fillPopover').dataset.key==='fill'&&!app.cropMode)}
function drawGradientOverlay(c,e){
 if(!selectedGradientVisible()||active()?.id!==e.id)return;
 const g=readGradientGeometry(e),z=1/app.zoom,stops=pickerGradientStops(e),chosen=getGradientStop(stops);c.save();c.translate(e.x+e.w/2,e.y+e.h/2);c.rotate((e.rotation||0)*Math.PI/180);c.translate(-e.w/2,-e.h/2);
 c.lineWidth=2*z;c.strokeStyle='#ffffff';c.setLineDash([5*z,3*z]);c.beginPath();c.moveTo(g.a.x,g.a.y);c.lineTo(g.b.x,g.b.y);c.stroke();c.setLineDash([]);c.lineWidth=1.8*z;c.strokeStyle='#2799ff';c.beginPath();c.moveTo(g.a.x,g.a.y);c.lineTo(g.b.x,g.b.y);c.stroke();
 if(e.gradientMode==='radial'){const r=Math.hypot(g.b.x-g.a.x,g.b.y-g.a.y);c.strokeStyle='#309aff99';c.lineWidth=1.5*z;c.beginPath();c.arc(g.a.x,g.a.y,r,0,2*Math.PI);c.stroke()}
 for(const pt of [{p:g.a,label:'Центр'},{p:g.b,label:'Край'}]){c.fillStyle='#fff';c.strokeStyle='#218df2';c.lineWidth=2*z;c.beginPath();c.arc(pt.p.x,pt.p.y,7*z,0,Math.PI*2);c.fill();c.stroke()}
 for(const st of stops){const p=gradientScreenPosition(e,st),r=st.id===chosen?.id?8:6;c.beginPath();c.arc(p.x,p.y,r*z,0,Math.PI*2);c.fillStyle=st.color;c.fill();c.strokeStyle=st.id===chosen?.id?'#168bfd':'#fff';c.lineWidth=3*z;c.stroke()}
 c.restore();
}
const GRADIENT_HIT_RADIUS=13;
function gradientHit(e,p){
 if(!e||!selectedGradientVisible())return null;
 const pt=gradientLocalPoint(e,p),g=readGradientGeometry(e),tol=GRADIENT_HIT_RADIUS/app.zoom;
 if(Math.hypot(pt.x-g.b.x,pt.y-g.b.y)<=tol)return {part:'end'};
 if(Math.hypot(pt.x-g.a.x,pt.y-g.a.y)<=tol)return {part:'start'};
 const ordered=pickerGradientStops(e),chosen=getGradientStop(ordered),stops=[chosen,...ordered.filter(stop=>stop!==chosen)];
 for(const st of stops){const sp=gradientScreenPosition(e,st);if(Math.hypot(pt.x-sp.x,pt.y-sp.y)<=tol)return {part:'stop',stopId:st.id}}
 return null;
}
function restoreGradientDrag(e,original){
 for(const key of ['gradientStops','gradientStart','gradientEnd']){
  if(Object.hasOwn(original,key))e[key]=clone(original[key]);
  else delete e[key];
 }
}
function gradientPositionOnLine(e,p){const pt=gradientLocalPoint(e,p),g=readGradientGeometry(e),vx=g.b.x-g.a.x,vy=g.b.y-g.a.y;return clamp(((pt.x-g.a.x)*vx+(pt.y-g.a.y)*vy)/Math.max(1,vx*vx+vy*vy)*100,0,100)}
function gradientLineHit(e,p){const pt=gradientLocalPoint(e,p),g=readGradientGeometry(e),vx=g.b.x-g.a.x,vy=g.b.y-g.a.y,t=clamp(((pt.x-g.a.x)*vx+(pt.y-g.a.y)*vy)/Math.max(1,vx*vx+vy*vy),0,1);return Math.hypot(pt.x-(g.a.x+vx*t),pt.y-(g.a.y+vy*t))<9/app.zoom}

function imageGeometry(e){
 const im=getImage(e.imageSrc);if(!im)return null;
 const cover=Math.max(e.w/im.naturalWidth,e.h/im.naturalHeight);
 const contain=Math.min(e.w/im.naturalWidth,e.h/im.naturalHeight);
 const mode=e.imageFit||'fill';
 // Fit uses contain and ignores legacy manual cropping offsets; Crop is freely scalable, including below 100% cover.
 const scale=mode==='fit'?contain:cover*clamp(Number(e.cropZoom??1),.02,20);
 const dw=im.naturalWidth*scale,dh=im.naturalHeight*scale;
 return {im,dw,dh,dx:(e.w-dw)/2+(mode==='fit'?0:(e.cropX||0)/100*e.w),dy:(e.h-dh)/2+(mode==='fit'?0:(e.cropY||0)/100*e.h),mode};
}
function imageInside(c,e){const g=imageGeometry(e);if(!g){c.fillStyle='#dee2ee';c.fillRect(0,0,e.w,e.h);c.strokeStyle='#b0b9cf';c.lineWidth=Math.max(e.w/90,1);c.beginPath();c.moveTo(e.w*.24,e.h*.72);c.lineTo(e.w*.48,e.h*.46);c.lineTo(e.w*.64,e.h*.62);c.lineTo(e.w*.77,e.h*.47);c.stroke();c.beginPath();c.arc(e.w*.7,e.h*.28,e.w*.06,0,Math.PI*2);c.fillStyle='#b0b9cf';c.fill();return}
const {im,dw,dh,dx,dy}=g;c.save();c.translate(dx+dw/2,dy+dh/2);c.rotate((e.cropRotation||0)*Math.PI/180);c.scale(e.cropFlipX?-1:1,e.cropFlipY?-1:1);c.drawImage(im,-dw/2,-dh/2,dw,dh);c.restore()}

function fontString(e){const preview=!pngRendering&&app.fontPreview?.ids?.includes(e.id)?app.fontPreview:null;const family=preview?.family||e.fontFamily||'Arial';const weight=preview?.weight||e.fontWeight||'400';return `${preview?.style||e.fontStyle||'normal'} ${weight} ${Math.max(1,e.fontSize||24)}px "${family.replaceAll('\"','')}"${isSystemFont(family)?', Roboto, sans-serif':''}`}
function legacyWrapLines(c,e){const content=String(e.text??'').replace(/\r/g,'');const maxW=Math.max(10,e.w);const lines=[];const spacing=e.letterSpacing||0;const measure=t=>c.measureText(t).width+Math.max(0,t.length-1)*spacing;for(const paragraph of content.split('\n')){if(paragraph===''){lines.push('');continue}let line='';for(const word of paragraph.split(/(\s+)/)){if(!word)continue;const trial=line+word;if(measure(trial)<=maxW||!line){line=trial;while(measure(line)>maxW&&line.length>1){let count=line.length-1;while(count>1&&measure(line.slice(0,count))>maxW)count--;lines.push(line.slice(0,count));line=line.slice(count)}}else{lines.push(line.trimEnd());line=word.trimStart()}}lines.push(line.trimEnd())}return lines}

// Use the native editor's CSS line breaker at document scale. Canvas, fitting and
// PNG export consume these same rows; zoom only transforms their presentation.
const textLayoutProbe=document.createElement('div');
textLayoutProbe.setAttribute('aria-hidden','true');
textLayoutProbe.style.cssText='position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;contain:layout style;white-space:pre-wrap;overflow-wrap:break-word;word-break:normal;padding:0;border:0;box-sizing:content-box;min-width:0;font-kerning:normal;tab-size:8;text-align:left';
document.body.append(textLayoutProbe);
const textLayoutCache=new Map();
document.fonts.addEventListener('loadingdone',()=>textLayoutCache.clear());
function wrapLines(c,e){
 if(e.textMode&&e.textMode!=='horizontal')return legacyWrapLines(c,e);
 const text=String(e.text??'').replace(/\r/g,''),font=fontString(e),width=Math.max(1,e.w),spacing=Number(e.letterSpacing)||0;
 const key=JSON.stringify([text,font,width,spacing,document.fonts.size]);
 if(textLayoutCache.has(key))return textLayoutCache.get(key);
 Object.assign(textLayoutProbe.style,{font,fontKerning:'normal',width:width+'px',letterSpacing:spacing+'px',lineHeight:'1.15'});
 const lines=[];
 for(const paragraph of text.split('\n')){
  if(!paragraph){lines.push('');continue}
  textLayoutProbe.textContent=paragraph;
  const node=textLayoutProbe.firstChild,range=document.createRange();
  let start=0,row=0,firstCenter=null;
  // Range geometry follows shaping, Unicode break opportunities and long-word
  // fallback exactly as the textarea does, without inserting characters in it.
  for(let i=0;i<paragraph.length;){
   const end=i+String.fromCodePoint(paragraph.codePointAt(i)).length;
   range.setStart(node,i);range.setEnd(node,end);
   const rect=range.getBoundingClientRect(),center=rect.top+rect.height/2;
   if(firstCenter===null)firstCenter=center;
   // Fallback fonts can have different ascent/descent within the same row.
   const nextRow=Math.round((center-firstCenter)/(Math.max(1,e.fontSize||24)*1.15));
   if(nextRow!==row){lines.push(paragraph.slice(start,i).trimEnd());start=i}
   row=nextRow;i=end;
  }
  lines.push(paragraph.slice(start).trimEnd());
 }
 textLayoutProbe.textContent='';
 if(textLayoutCache.size>=256)textLayoutCache.clear();
 textLayoutCache.set(key,lines);return lines;
}

// Horizontal text layout uses Canvas metrics both for exporting and auto fitting.
// Older documents omit autoFontSize and therefore keep their historical sizing.
const textFitContext=document.createElement('canvas').getContext('2d');
const richTextEngine=createRichTextLayoutEngine(document.createElement('canvas').getContext('2d'),document.fonts);
function mixedTextLayout(e){
 const preview=!pngRendering&&app.fontPreview?.ids?.includes(e.id)?app.fontPreview:null;
 return layoutHorizontalText(richTextEngine,preview?{...e,fontFamily:preview.family,fontWeight:preview.weight,fontStyle:preview.style}:e);
}
// The editable surface projects the same positioned rows as Canvas/PNG.
// Eligibility describes supported paint semantics, never a guessed CSS wrap.
function supportsWysiwygProjection(e){
 if(e.mobileGlow||e.mobileBackground)return false;
 const allowed=new Set(['textColor','fontFamily','fontWeight','fontStyle','fontSize','letterSpacing','lineHeight','bold','italic','underline','underlineDetails','strikethrough','baselineShift','textCase','strokeWidth','stroke','fillOpacity','strokeOpacity','strokeStyle']);
 if(Array.isArray(e.textRuns)&&e.textRuns.some(run=>Object.keys(run?.style||{}).some(key=>!allowed.has(key))))return false;
 try{return mixedTextLayout(e).rows.every(row=>Number.isFinite(row.baseline)&&row.height>0&&Number.isFinite(row.width));}
 catch{return false;}
}
function measuredTextWidth(c,e,line){c.save();c.fontKerning='normal';c.letterSpacing=(e.letterSpacing||0)+'px';const width=c.measureText(line).width;c.restore();return width}
function autoFitTextFont(e,{preserveSizeBase=false}={}){
 if(!e?.autoFontSize||e.type!=='text'||(e.textMode&&e.textMode!=='horizontal')||!String(e.text||'').length)return false;
 const before=e.fontSize,baseBefore=e.textRunsBaseFontSize;
 retainRichTextSizeBase(e);
 if(supportsHorizontalTextLayout(e))e.fontSize=richTextEngine.fitFontSize(e);
 else e.fontSize=legacyAutoFitTextFont(e);
 if(preserveSizeBase&&before===e.fontSize&&baseBefore!==e.textRunsBaseFontSize){
  if(baseBefore===undefined)delete e.textRunsBaseFontSize;
  else e.textRunsBaseFontSize=baseBefore;
 }
 return before!==e.fontSize;
}
function legacyAutoFitTextFont(e){
 const lh=Math.max(.5,Number(e.lineHeight)||1.15),maxW=Math.max(10,e.w)-1,maxH=Math.max(1,e.h)-1;
 const fits=size=>{
  const sample={...e,fontSize:size};
  textFitContext.font=fontString(sample);
  const lines=wrapLines(textFitContext,sample);
  return lines.length*size*lh<=maxH&&lines.every(line=>measuredTextWidth(textFitContext,sample,line)<=maxW);
 };
 let low=1,high=500;
 // A minimum of 1px is retained when the box cannot contain all the text.
 if(fits(1))while(low<high){const mid=Math.ceil((low+high)/2);if(fits(mid))low=mid;else high=mid-1}
 return low;
}
function fitTextBoxToContent(e){
 if(!e||e.type!=='text'||(e.textMode&&e.textMode!=='horizontal')||!e.text)return false;
 // Match Canvas wrapping; do not accidentally turn soft-wrapped paragraphs into
 // enormously wide single lines. Grow only if a single glyph cannot fit.
 textFitContext.font=fontString(e);
 // Size from natural rows, never from justify's expanded/hanging row.width.
 const sample=richTextEngine.displaySample(e);
 const mixed=supportsHorizontalTextLayout(e)?richTextEngine.layout(sample):null,lines=mixed?null:wrapLines(textFitContext,e);
 const naturalWidth=mixed?Math.max(12,Math.ceil(mixed.width+2)):Math.max(12,...lines.map(line=>Math.ceil(measuredTextWidth(textFitContext,e,line)+2)));
 const nextW=Math.max(12,naturalWidth+2),nextSample={...sample,w:nextW,autoFontSize:false};
 const nextH=mixed?Math.max(12,Math.ceil(richTextEngine.layout(nextSample).height+2)):Math.max(12,Math.ceil(wrapLines(textFitContext,nextSample).length*(e.fontSize||24)*(e.lineHeight||1.15)+2));
 const oldW=e.w,oldH=e.h;if(nextW===oldW&&nextH===oldH)return false;
 if(e.textAlign==='right')e.x+=oldW-nextW;
 else if(e.textAlign==='center')e.x+=Math.round((oldW-nextW)/2);
 if(e.verticalAlign==='bottom')e.y+=oldH-nextH;
 else if(e.verticalAlign==='middle')e.y+=Math.round((oldH-nextH)/2);
 if(sample!==e){retainRichTextSizeBase(e);e.fontSize=sample.fontSize}
 e.w=nextW;e.h=nextH;e.autoFontSize=false;
 return true;
}
function setTextAutoFont(enabled){
 if(app.mobileRichText)return;
 mobileTextFinishGesture();
 const e=active();if(e?.type!=='text'||isLayerLocked(e)||(e.textMode&&e.textMode!=='horizontal'))return;
 if(mobileV36Small()&&!app.wysiwyg&&app.inlineSession){
  const next={...e,autoFontSize:!!enabled};
  if(e.autoFontSize===next.autoFontSize)return;
  if(enabled)autoFitTextFont(next);
  commitMobileTextFormat(e,next,null,'Автоподбор размера текста');
  return;
 }
 if(app.wysiwyg?.applyLayerStyle({autoFontSize:!!enabled},{key:'autoFontSize',final:true})){
  syncTextAutoFontControls(e);syncListStylePanel();refreshMobileTools();return;
 }
 if(app.wysiwyg&&!fallbackInlineWysiwyg('Автоподбор размера'))return;
 e.autoFontSize=!!enabled;if(e.autoFontSize)autoFitTextFont(e);
 if(app.editingId===e.id)positionInlineText();
 commit('Автоподбор размера текста');syncTextAutoFontControls(e);refreshMobileTools();
 if(mobileV36Small()&&mobileV36State.tool==='size')mobileV36SyncTextStyle();
}

function createTextBoxFromDrag(dr){const p=dr.current||dr.start,mode=dr.mode||'horizontal';let x=Math.min(dr.start.x,p.x),y=Math.min(dr.start.y,p.y),w=Math.abs(p.x-dr.start.x),h=Math.abs(p.y-dr.start.y);
 if(w<8||h<8){w=Math.max(w,250);h=Math.max(h,110);x=dr.start.x;y=dr.start.y}
 const e=defaultElement('text');e.name='Текст';e.text='';e.x=Math.round(x);e.y=Math.round(y);e.w=Math.max(12,Math.round(w));e.h=Math.max(12,Math.round(h));e.textMode=mode;e.autoFontSize=mode==='horizontal';if(mode==='horizontal')e.lineHeight={unit:'percent',value:115};
 if(mode==='path'){e.textPathPoints=[{x:0,y:.72},{x:.25,y:.15},{x:.5,y:.15},{x:.75,y:.72},{x:1,y:.72}];e.textPathOffset=0;e.textPathSide='above'}
 app.doc.elements.push(e);setSelected([e.id],true);activateMove();commit('Создание текстового блока');refreshLayers();openInlineText();
}
// All path-text geometry uses editable cubic Bézier anchors. Legacy arrays of bare
// x/y points are adapted without changing saved documents until the first edit.
function textPathAnchors(e){
 const pts=e.textPathPoints||[];
 if(!pts.length)return [];
 return pts.map((p,i)=>{if(Number.isFinite(p.inX)&&Number.isFinite(p.outX))return p;
 const prev=pts[Math.max(0,i-1)],next=pts[Math.min(pts.length-1,i+1)];const dx=(next.x-prev.x)/6,dy=(next.y-prev.y)/6;
 return {...p,inX:p.x-dx,inY:p.y-dy,outX:p.x+dx,outY:p.y+dy};});
}
function textPathCanvas(c,e){const n=textPathAnchors(e);if(n.length<2)return;
 c.beginPath();c.moveTo(n[0].x*e.w,n[0].y*e.h);
 for(let i=1;i<n.length;i++){const a=n[i-1],b=n[i];c.bezierCurveTo(a.outX*e.w,a.outY*e.h,b.inX*e.w,b.inY*e.h,b.x*e.w,b.y*e.h)}
}
function textPathSamples(e){const nodes=textPathAnchors(e),out=[];if(nodes.length<2)return out;
 for(let i=1;i<nodes.length;i++){const a=nodes[i-1],b=nodes[i];for(let k=0;k<32;k++){const u=k/32,v=1-u;
  out.push({x:(v*v*v*a.x+3*v*v*u*a.outX+3*v*u*u*b.inX+u*u*u*b.x)*e.w,y:(v*v*v*a.y+3*v*v*u*a.outY+3*v*u*u*b.inY+u*u*u*b.y)*e.h});}}
 out.push({x:nodes.at(-1).x*e.w,y:nodes.at(-1).y*e.h});return out;
}
function paintTextOnPath(c,e){
 const samples=textPathSamples(e);if(samples.length<2)return false;
 c.save();c.font=fontString(e);c.textAlign='center';c.textBaseline='middle';c.fillStyle=hexAlpha(e.textColor||e.fill||'#000',e.fillOpacity??100);
 const lengths=[0];for(let i=1;i<samples.length;i++)lengths[i]=lengths[i-1]+Math.hypot(samples[i].x-samples[i-1].x,samples[i].y-samples[i-1].y);
 const length=lengths.at(-1)||1;let cursor=clamp(Number(e.textPathOffset||0),0,100)/100*length;
 for(const ch of String(e.text||'').replaceAll('\n',' ')){const cw=c.measureText(ch).width+(e.letterSpacing||0);const mid=cursor+cw/2;if(mid>length)break;
 let j=1;while(j<lengths.length-1&&lengths[j]<mid)j++;const a=samples[j-1],b=samples[j],dist=Math.max(.00001,lengths[j]-lengths[j-1]),u=(mid-lengths[j-1])/dist;
 const x=a.x+(b.x-a.x)*u,y=a.y+(b.y-a.y)*u,theta=Math.atan2(b.y-a.y,b.x-a.x);
 c.save();c.translate(x,y);c.rotate(theta);c.translate(0,(e.textPathSide==='below'?1:-1)*(e.fontSize||24)*.52);c.fillText(ch,0,0);c.restore();cursor+=cw}
 c.restore();return true;
}
function textPathWorld(e,node,key='anchor'){
 const x=node[key==='in'?'inX':key==='out'?'outX':'x']*e.w;
 const y=node[key==='in'?'inY':key==='out'?'outY':'y']*e.h;
 const rad=(e.rotation||0)*Math.PI/180,dx=x-e.w/2,dy=y-e.h/2;
 return {x:e.x+e.w/2+dx*Math.cos(rad)-dy*Math.sin(rad),y:e.y+e.h/2+dx*Math.sin(rad)+dy*Math.cos(rad)};
}
function drawTextPathControls(c,e){const nodes=textPathAnchors(e);if(nodes.length<2)return;
 const z=1/app.zoom;c.save();c.translate(e.x+e.w/2,e.y+e.h/2);c.rotate((e.rotation||0)*Math.PI/180);c.translate(-e.w/2,-e.h/2);
 c.strokeStyle='#3ae5c5';c.lineWidth=1.4*z;c.setLineDash([5*z,4*z]);textPathCanvas(c,e);c.stroke();c.setLineDash([]);
 for(let i=0;i<nodes.length;i++){const n=nodes[i];for(const key of ['in','out']){
 const hx=n[key==='in'?'inX':'outX']*e.w,hy=n[key==='in'?'inY':'outY']*e.h;
 c.strokeStyle='#c9afff';c.lineWidth=1*z;c.beginPath();c.moveTo(n.x*e.w,n.y*e.h);c.lineTo(hx,hy);c.stroke();
 c.fillStyle='#f4e8ff';c.beginPath();c.arc(hx,hy,4.5*z,0,Math.PI*2);c.fill()}
 c.fillStyle='#fff';c.strokeStyle='#5c36d8';c.lineWidth=2*z;c.beginPath();c.arc(n.x*e.w,n.y*e.h,5.8*z,0,Math.PI*2);c.fill();c.stroke()}
 c.restore();}
function textPathHit(e,p){const nodes=textPathAnchors(e),tol=12/app.zoom;
 for(let i=0;i<nodes.length;i++)for(const key of ['anchor','in','out']){const q=textPathWorld(e,nodes[i],key);if(Math.hypot(q.x-p.x,q.y-p.y)<tol)return {index:i,key}}
 return null;}
function textPathSetHandle(e,index,key,p){const local=toLocal(e,p),nodes=e.textPathPoints;
 if(!nodes||!nodes[index])return;
 const n=nodes[index],x=local.x/e.w,y=local.y/e.h;
 if(key==='anchor'){const dx=x-n.x,dy=y-n.y;n.x=x;n.y=y;n.inX+=dx;n.inY+=dy;n.outX+=dx;n.outY+=dy}
 else{n[key==='in'?'inX':'outX']=x;n[key==='in'?'inY':'outY']=y;
 // Regular tangent handles remain mirrored, like Photoshop smooth points.
 if(!app.altDown){const dx=x-n.x,dy=y-n.y,opp=key==='in'?'out':'in';n[opp+'X']=n.x-dx;n[opp+'Y']=n.y-dy}}
}
function finishTextPathDraft(){const dr=app.textPathDraft;app.textPathDraft=null;
 if(!dr||dr.nodes.length<2){paint();return}
 const pts=dr.nodes;
 const xs=pts.flatMap(n=>[n.x,n.inX,n.outX]),ys=pts.flatMap(n=>[n.y,n.inY,n.outY]);
 const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(20,Math.max(...xs)-x),h=Math.max(20,Math.max(...ys)-y);
 const e=defaultElement('text');e.name='Текст по кривой';e.text='';e.textMode='path';e.x=Math.round(x);e.y=Math.round(y);e.w=w;e.h=h;
 e.textPathPoints=pts.map(n=>Object.fromEntries(['x','y','inX','inY','outX','outY'].map(k=>[k,(n[k]-(k.endsWith('X')||k==='x'?x:y))/(k.endsWith('X')||k==='x'?w:h)])));
 e.textPathOffset=0;e.textPathSide='above';app.doc.elements.push(e);setSelected([e.id],true);app.insertTool=null;toolDockState();commit('Создание текста по кривой');refreshLayers();openInlineText();}
function drawTextPathDraft(c){const dr=app.textPathDraft;if(!dr?.nodes.length)return;const z=1/app.zoom;c.save();c.strokeStyle='#c8b4ff';c.lineWidth=1.4*z;c.setLineDash([5*z,3*z]);const nodes=dr.nodes;
 c.beginPath();c.moveTo(nodes[0].x,nodes[0].y);for(let i=1;i<nodes.length;i++){const a=nodes[i-1],b=nodes[i];c.bezierCurveTo(a.outX,a.outY,b.inX,b.inY,b.x,b.y)}if(dr.cursor){const a=nodes.at(-1);c.lineTo(dr.cursor.x,dr.cursor.y)}c.stroke();c.setLineDash([]);
 for(const n of nodes){for(const k of ['in','out']){const x=n[k+'X'],y=n[k+'Y'];c.beginPath();c.moveTo(n.x,n.y);c.lineTo(x,y);c.stroke();c.beginPath();c.arc(x,y,3*z,0,Math.PI*2);c.fillStyle='#d9ceff';c.fill()}c.beginPath();c.arc(n.x,n.y,5*z,0,Math.PI*2);c.fillStyle='#fff';c.fill();c.stroke()}c.restore()}

function drawTextGlyphs(c,e,method='fill'){
 if(e.textMode==='path'&&method==='fill'&&paintTextOnPath(c,e))return;
 if(e.textMode==='vertical'){c.save();c.font=fontString(e);c.textBaseline='top';c.textAlign='center';const sz=e.fontSize||24,step=sz*(e.lineHeight||1.15);let y=0;let x=sz/2;for(const ch of String(e.text||'')){if(ch==='\n'||y+step>e.h){x+=step;y=0;if(ch==='\n')continue}if(x>e.w)break;if(method==='stroke')c.strokeText(ch,x,y);else c.fillText(ch,x,y);y+=step}c.restore();return}
 if(supportsHorizontalTextLayout(e)){drawMixedTextGlyphs(c,e,method);return}
 c.save();c.font=fontString(e);c.fontKerning='normal';c.letterSpacing=(e.letterSpacing||0)+'px';c.textBaseline='top';c.textAlign=e.textAlign||'left';const lh=(e.lineHeight||1.15)*(e.fontSize||24),lines=wrapLines(c,e),blockH=lines.length*lh,offsetY=e.verticalAlign==='middle'?Math.max(0,(e.h-blockH)/2):e.verticalAlign==='bottom'?Math.max(0,e.h-blockH):0;
 c.beginPath();c.rect(-Math.max(0,e.strokeWidth||0),-Math.max(0,e.strokeWidth||0),e.w+2*Math.max(0,e.strokeWidth||0),e.h+2*Math.max(0,e.strokeWidth||0));c.clip();
 const paint=(s,x,y)=>method==='stroke'?c.strokeText(s,x,y):c.fillText(s,x,y);
 for(let i=0;i<lines.length;i++){const y=i*lh+offsetY;if(y>e.h)break;const x=e.textAlign==='center'?e.w/2:e.textAlign==='right'?e.w:0;const t=lines[i];paint(t,x,y)}c.restore();
}
function drawMixedTextGlyphs(c,e,method){paintHorizontalTextPass(c,e,mixedTextLayout(e),method)}

function paintText(c,e){
 const kind=e.fillType||'solid';
 if(kind==='solid'&&supportsHorizontalTextLayout(e)){
  paintSolidHorizontalText(c,e,mixedTextLayout(e));
  return;
 }
 if(kind!=='none'){
  if(kind==='solid'){c.fillStyle=hexAlpha(e.textColor||e.fill||'#000000',e.fillOpacity??100);drawTextGlyphs(c,e)}
  else{
   const w=Math.max(1,Math.ceil(e.w)),h=Math.max(1,Math.ceil(e.h)),mask=document.createElement('canvas');mask.width=Math.min(w,8192);mask.height=Math.min(h,8192);
   const t=mask.getContext('2d'),opacity=clamp((e.fillOpacity??100)/100,0,1);
   if(kind==='gradient'&&supportsHorizontalTextLayout(e)&&/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(e.text)){
    // Canvas can paint native color glyphs alongside gradient glyphs in the
    // same text call. A source-in mask would replace the glyphs' RGB values.
    t.fillStyle=fillPaint(t,e);drawTextGlyphs(t,e);
    c.save();c.globalAlpha*=opacity;c.drawImage(mask,0,0);c.restore();
   }else{
    t.fillStyle='#ffffff';drawTextGlyphs(t,e);
    t.globalCompositeOperation='source-in';t.globalAlpha=opacity;
    if(kind==='gradient'){t.fillStyle=fillPaint(t,e);t.fillRect(0,0,w,h)}else if(kind==='image')imageInside(t,e);
    c.drawImage(mask,0,0);
   }
  }
 }
 if(supportsHorizontalTextLayout(e)){
  const layout=mixedTextLayout(e);if(hasHorizontalTextStroke(layout))paintHorizontalTextPass(c,e,layout,'stroke');
 }else if(Number(e.strokeWidth)>0){
  c.save();c.lineWidth=Math.max(.01,Number(e.strokeWidth));c.strokeStyle=hexAlpha(e.stroke||'#000000',e.strokeOpacity??100);c.lineJoin='round';c.miterLimit=2;
  const style=e.strokeStyle||'solid';if(style==='dashed')c.setLineDash([Math.max(3,e.strokeWidth*4),Math.max(2,e.strokeWidth*2)]);if(style==='dotted'){c.setLineDash([Math.max(1,e.strokeWidth*.12),Math.max(2,e.strokeWidth*2)]);c.lineCap='round'}
  drawTextGlyphs(c,e,'stroke');c.restore();
 }
}
function paintElement(c,e){if(!e.visible)return;c.save();transformLayer(c,e);if(e.type==='text'){paintText(c,e)}else if(e.type==='raster'){const raster=rasterCache.get(e.rasterSrc)||getImage(e.rasterSrc);if(raster)c.drawImage(raster,0,0,e.w,e.h)}else if(e.inkTool==='brush'&&e.inkPoints?.length&&drawInkPath(c,e)){/* variable width vector brush */}else if(e.type==='vector'){paintVectorElement(c,e)}else paintShape(c,e,imageInside);c.restore()}

const BOUNDS_KEYS=['nw','n','ne','e','se','s','sw','w'];
function selectionBounds(es=picked()){if(!es.length)return null;const bs=es.map(boundsOf);return{x:Math.min(...bs.map(b=>b.x)),y:Math.min(...bs.map(b=>b.y)),right:Math.max(...bs.map(b=>b.right)),bottom:Math.max(...bs.map(b=>b.bottom))}}
function uiChromeColor(role){return getComputedStyle(document.documentElement).getPropertyValue('--d4-'+role).trim()}
function drawHandle(c,x,y,s=8){const z=1/app.zoom;c.fillStyle='#fff';c.strokeStyle=uiChromeColor('accent');c.lineWidth=1.5*z;c.beginPath();c.rect(x-s*z/2,y-s*z/2,s*z,s*z);c.fill();c.stroke()}
function drawLabel(c,text,x,y){const z=1/app.zoom;c.save();c.font=`${11*z}px Arial`;c.textAlign='center';c.textBaseline='middle';const w=c.measureText(text).width+12*z;c.fillStyle=uiChromeColor('accent');c.fillRect(x-w/2,y-10*z,w,20*z);c.fillStyle='#fff';c.fillText(text,x,y);c.restore()}
function cropImageRect(e){const g=imageGeometry(e);if(!g)return null;return {x:g.dx,y:g.dy,w:g.dw,h:g.dh,cx:g.dx+g.dw/2,cy:g.dy+g.dh/2}}
// The hit targets and crop overlay use the same photo-local coordinates.
// Draw controls on cropPreview, which extends outside the artboard.
function cropResizeHandles(r){return [['nw',0,0],['n',r.w/2,0],['ne',r.w,0],['e',r.w,r.h/2],['se',r.w,r.h],['s',r.w/2,r.h],['sw',0,r.h],['w',0,r.h/2]]}
function cropRotateHandles(r,z){const o=29*z;return [[r.w/2,0,r.w/2,-o],[r.w,r.h/2,r.w+o,r.h/2],[r.w/2,r.h,r.w/2,r.h+o],[0,r.h/2,-o,r.h/2]]}
function drawCropControls(c,e){
 const r=cropImageRect(e);if(!r)return;
 const z=1/app.zoom,hover=app.drag?.type?.startsWith('crop')?app.drag.type:app.cropHover;
 c.save();c.translate(e.x+e.w/2,e.y+e.h/2);c.rotate((e.rotation||0)*Math.PI/180);
 c.scale(e.flipX?-1:1,e.flipY?-1:1);
 c.translate(-e.w/2,-e.h/2);c.translate(r.cx,r.cy);
 c.rotate((e.cropRotation||0)*Math.PI/180);c.translate(-r.w/2,-r.h/2);
 c.strokeStyle='#32a0ff';c.lineWidth=2*z;c.setLineDash([7*z,5*z]);c.strokeRect(0,0,r.w,r.h);c.setLineDash([]);
 c.lineWidth=1.6*z;
 for(const [x,y,rx,ry] of cropRotateHandles(r,z)){
  c.strokeStyle='#32a0ff';c.fillStyle=hover==='cropRotate'?'#d7f2ff':'#fff';
  c.beginPath();c.moveTo(x,y);c.lineTo(rx,ry);c.stroke();
  c.beginPath();c.arc(rx,ry,6*z,0,Math.PI*2);c.fill();c.stroke();
 }
 for(const [kind,x,y] of cropResizeHandles(r)){
  const side=kind.length===2?10:8,selected=hover==='cropScale-'+kind;
  c.fillStyle=selected?'#d7f2ff':'#fff';c.strokeStyle='#32a0ff';
  c.lineWidth=1.7*z;c.beginPath();c.rect(x-side*z/2,y-side*z/2,side*z,side*z);c.fill();c.stroke();
 }
 c.restore();
}
function drawGuides(c){const z=1/app.zoom;c.save();c.lineWidth=z;c.strokeStyle='#f14b9a';c.fillStyle='#f14b9a';for(const guide of app.guides){c.beginPath();if(guide.axis==='x'){c.moveTo(guide.pos,0);c.lineTo(guide.pos,app.doc.height)}else{c.moveTo(0,guide.pos);c.lineTo(app.doc.width,guide.pos)}c.stroke()}c.restore()}
function drawMeasurements(c){if(!app.altDown||!app.selectedIds.length||app.drag)return;const a=selectionBounds(),hover=app.mouseDoc&&hitElement(app.mouseDoc),other=hover&&!app.selectedIds.includes(hover.id)?boundsOf(hover):null;const z=1/app.zoom;c.save();c.strokeStyle='#ee4fa3';c.fillStyle='#ee4fa3';c.lineWidth=z;const measure=(p1,p2,axis,labelX,labelY)=>{if(Math.abs(p2-p1)<.4)return;c.beginPath();if(axis==='x'){c.moveTo(p1,labelY);c.lineTo(p2,labelY);for(const n of [p1,p2]){c.moveTo(n,labelY-5*z);c.lineTo(n,labelY+5*z)}}else{c.moveTo(labelX,p1);c.lineTo(labelX,p2);for(const n of [p1,p2]){c.moveTo(labelX-5*z,n);c.lineTo(labelX+5*z,n)}}c.stroke();drawLabel(c,String(Math.round(Math.abs(p2-p1))),axis==='x'?(p1+p2)/2:labelX,axis==='y'?(p1+p2)/2:labelY)};
if(other){const cy=clamp((Math.max(a.y,other.y)+Math.min(a.bottom,other.bottom))/2,0,app.doc.height);const cx=clamp((Math.max(a.x,other.x)+Math.min(a.right,other.right))/2,0,app.doc.width);if(a.right<=other.x)measure(a.right,other.x,'x',0,cy);else if(other.right<=a.x)measure(other.right,a.x,'x',0,cy);if(a.bottom<=other.y)measure(a.bottom,other.y,'y',cx,0);else if(other.bottom<=a.y)measure(other.bottom,a.y,'y',cx,0)}else{const y=clamp((a.y+a.bottom)/2,10*z,app.doc.height-10*z),x=clamp((a.x+a.right)/2,10*z,app.doc.width-10*z);if(a.x>0)measure(0,a.x,'x',0,y);if(a.right<app.doc.width)measure(a.right,app.doc.width,'x',0,y);if(a.y>0)measure(0,a.y,'y',x,0);if(a.bottom<app.doc.height)measure(a.bottom,app.doc.height,'y',x,0)}c.restore()}
function hitSavedGuide(point){if(!app.showRulers)return -1;const t=5/app.zoom;return (app.doc.rulers||[]).findIndex(g=>Math.abs(g.pos-(g.axis==='x'?point.x:point.y))<=t)}
function drawSavedGuides(c){if(!app.showRulers)return;const z=1/app.zoom;c.save();c.strokeStyle='#16a3bf';c.lineWidth=1*z;c.setLineDash([5*z,3*z]);for(const guide of [...(app.doc.rulers||[]),...(app.guideDrag?[app.guideDrag]:[])]){c.beginPath();if(guide.axis==='x'){c.moveTo(guide.pos,0);c.lineTo(guide.pos,app.doc.height)}else{c.moveTo(0,guide.pos);c.lineTo(app.doc.width,guide.pos)}c.stroke()}c.restore()}

function drawGuideEdgeMeasurements(c){
 // Guides created from a ruler and existing guides moved on the canvas share
 // the same temporary overlay. Do not show it for stationary saved guides.
 if(!app.showRulers||!app.doc)return;
 const guide=app.guideDrag||(app.drag?.type==='guideMove'?app.doc.rulers?.[app.drag.index]:null);
 if(!guide||!['x','y'].includes(guide.axis)||!Number.isFinite(guide.pos))return;
 const vertical=guide.axis==='x',length=vertical?app.doc.width:app.doc.height;
 const cross=(vertical?app.doc.height:app.doc.width)/2;
 const position=clamp(guide.pos,0,length),z=1/app.zoom;
 c.save();c.lineWidth=z;c.strokeStyle='#ee4fa3';c.fillStyle='#ee4fa3';
 const segment=(from,to)=>{
  c.beginPath();
  if(vertical){
   c.moveTo(from,cross);c.lineTo(to,cross);
   for(const x of [from,to]){c.moveTo(x,cross-5*z);c.lineTo(x,cross+5*z)}
  }else{
   c.moveTo(cross,from);c.lineTo(cross,to);
   for(const y of [from,to]){c.moveTo(cross-5*z,y);c.lineTo(cross+5*z,y)}
  }
  c.stroke();
  const label=String(Math.round(Math.abs(to-from)));
  c.font=`${11*z}px Arial`;
  const half=(c.measureText(label).width+12*z)/2;
  const inset=Math.min(half,length/2);
  const center=clamp((from+to)/2,inset,length-inset);
  drawLabel(c,label,vertical?center:cross,vertical?cross:center);
 };
 segment(0,position);
 segment(position,length);
 c.restore();
}
function toggleRulers(){app.showRulers=!app.showRulers;$('#toggleRulersBtn').classList.toggle('on',app.showRulers);$('#toggleRulersBtn').setAttribute('aria-pressed',String(app.showRulers));$('#rulerTop').hidden=!app.showRulers;$('#rulerLeft').hidden=!app.showRulers;paint();renderRulers()}
function renderRulers(){if(!app.doc||!app.showRulers)return;const sc=$('#stageScroller').getBoundingClientRect(),cr=canvas.getBoundingClientRect(),top=$('#rulerTop'),left=$('#rulerLeft');const factor=devicePixelRatio||1;top.style.top=(sc.top-$('#stageScroller').parentElement.getBoundingClientRect().top)+'px';left.style.top=top.style.top;
 for(const [el,w,h] of [[top,sc.width,23],[left,23,sc.height]]){el.style.width=w+'px';el.style.height=h+'px';el.width=Math.max(1,Math.round(w*factor));el.height=Math.max(1,Math.round(h*factor))}
 for(const [el,axis] of [[top,'x'],[left,'y']]){const c=el.getContext('2d');c.setTransform(factor,0,0,factor,0,0);const length=axis==='x'?sc.width:sc.height,offset=(axis==='x'?cr.left-sc.left:cr.top-sc.top),step=app.zoom>=1?50:app.zoom>=.35?100:200;
  c.fillStyle=uiChromeColor('surface');c.fillRect(0,0,axis==='x'?sc.width:23,axis==='x'?23:sc.height);c.strokeStyle=uiChromeColor('border-strong');c.fillStyle=uiChromeColor('ink-2');c.lineWidth=1;c.font='10px system-ui';
  const docLength=axis==='x'?app.doc.width:app.doc.height;
  for(let n=0;n<=docLength;n+=step/2){const p=offset+n*app.zoom;if(p<0||p>length)continue;const big=n%step===0; c.beginPath();if(axis==='x'){c.moveTo(p,23);c.lineTo(p,big?9:16);if(big)c.fillText(String(n),p+3,10)}else{c.moveTo(23,p);c.lineTo(big?9:16,p);if(big){c.save();c.translate(2,p+4);c.rotate(-Math.PI/2);c.fillText(String(n),0,9);c.restore()}}c.stroke()}
 }
}
function installRulerControls(){
 let gesture=null;
 const cancel=()=>{if(!gesture)return;const {el,pointerId}=gesture;gesture=null;app.guideDrag=null;if(el.hasPointerCapture(pointerId))el.releasePointerCapture(pointerId);paint()};
 for(const [el,axis] of [[$('#rulerTop'),'y'],[$('#rulerLeft'),'x']]){
  const update=ev=>{if(!gesture||gesture.pointerId!==ev.pointerId||gesture.el!==el)return;const point=clientDocPoint(ev),rect=el.getBoundingClientRect();
   if(!app.guideDrag&&(axis==='y'?ev.clientY-gesture.startY>3&&ev.clientY>rect.bottom:ev.clientX-gesture.startX>3&&ev.clientX>rect.right))app.guideDrag={axis,pos:0};
   if(app.guideDrag){app.guideDrag.pos=clamp(axis==='x'?point.x:point.y,0,axis==='x'?app.doc.width:app.doc.height);paint()}
  };
  el.addEventListener('pointerdown',ev=>{if(ev.button!==0||gesture||!app.doc)return;gesture={el,pointerId:ev.pointerId,startX:ev.clientX,startY:ev.clientY};el.setPointerCapture(ev.pointerId);ev.preventDefault()});
  el.addEventListener('pointermove',update);
  el.addEventListener('pointerup',ev=>{if(!gesture||gesture.el!==el||gesture.pointerId!==ev.pointerId)return;update(ev);const guide=app.guideDrag,point=clientDocPoint(ev),pos=axis==='x'?point.x:point.y;cancel();
   if(guide&&pos>=0&&pos<=(axis==='x'?app.doc.width:app.doc.height)){app.doc.rulers??=[];app.doc.rulers.push(guide);commit();renderRulers();toast('Направляющая добавлена')}
  });
  for(const kind of ['pointercancel','lostpointercapture'])el.addEventListener(kind,ev=>{if(gesture?.el===el&&gesture.pointerId===ev.pointerId)cancel()});
 }
 window.addEventListener('keydown',ev=>{if(gesture&&!systemKey(ev)&&!modalOpen()&&ev.key==='Escape'){ev.preventDefault();ev.stopImmediatePropagation();cancel()}},{capture:true});
 window.addEventListener('blur',cancel);
 document.addEventListener('karto-screen-change',cancel);
 document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel()});
 $('#stageScroller').addEventListener('scroll',renderRulers,{passive:true});
}
installRulerControls();
// Pointer events on the translucent off-artboard preview are dispatched to the same crop tool.
for(const kind of ['pointerdown','pointermove','pointerup','pointercancel'])$('#cropPreview').addEventListener(kind,ev=>{
 if(!activeCropTarget()){if(app.cropMode)exitCrop(false,{commitChange:false});return}
 ev.preventDefault();ev.stopPropagation();
 const forwarded=new PointerEvent(kind,{bubbles:true,cancelable:true,pointerId:ev.pointerId,pointerType:ev.pointerType,isPrimary:ev.isPrimary,button:ev.button,buttons:ev.buttons,clientX:ev.clientX,clientY:ev.clientY,shiftKey:ev.shiftKey,altKey:ev.altKey,ctrlKey:ev.ctrlKey,metaKey:ev.metaKey});
 canvas.dispatchEvent(forwarded);
});
function paintCropPreview(){
 const preview=$('#cropPreview'),e=activeCropTarget();
 if(!e||e.fillType!=='image'||!e.imageSrc){preview.style.display='none';preview.width=1;preview.height=1;return}
 const g=imageGeometry(e);if(!g){preview.style.display='none';return}
 const rad=(e.rotation||0)*Math.PI/180,rot=(e.cropRotation||0)*Math.PI/180,c=Math.cos(rad),si=Math.sin(rad),cc=Math.cos(rot),ss=Math.sin(rot),cx=e.x+e.w/2,cy=e.y+e.h/2,sx=e.flipX?-1:1,sy=e.flipY?-1:1;
 const pts=[[-g.dw/2,-g.dh/2],[g.dw/2,-g.dh/2],[g.dw/2,g.dh/2],[-g.dw/2,g.dh/2]].map(([x,y])=>{const xx=(x*cc-y*ss+g.dx+g.dw/2-e.w/2)*sx,yy=(x*ss+y*cc+g.dy+g.dh/2-e.h/2)*sy;return{x:cx+xx*c-yy*si,y:cy+xx*si+yy*c}});
 const gap=38/app.zoom,minX=Math.min(...pts.map(p=>p.x))-gap,minY=Math.min(...pts.map(p=>p.y))-gap,maxX=Math.max(...pts.map(p=>p.x))+gap,maxY=Math.max(...pts.map(p=>p.y))+gap;
 const vw=(maxX-minX)*app.zoom,vh=(maxY-minY)*app.zoom;
 const viewport=$('#stageViewport'),scroll=$('#stageScroller'),oldPadding=viewport.style.padding;
 const padding=[Math.max(100,Math.ceil(-minY*app.zoom)+80),Math.max(100,Math.ceil((maxX-app.doc.width)*app.zoom)+80),Math.max(100,Math.ceil((maxY-app.doc.height)*app.zoom)+80),Math.max(100,Math.ceil(-minX*app.zoom)+80)].map(v=>Math.min(v,6000));
 const paddingCSS=padding.map(v=>v+'px').join(' ');
 if(oldPadding!==paddingCSS&&!app.drag?.type?.startsWith('crop')){const before=canvas.getBoundingClientRect();viewport.style.padding=paddingCSS;const after=canvas.getBoundingClientRect();scroll.scrollLeft+=after.left-before.left;scroll.scrollTop+=after.top-before.top;}

 const ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(19000000/Math.max(1,vw*vh)));
 preview.style.left=(minX*app.zoom)+'px';preview.style.top=(minY*app.zoom)+'px';preview.style.width=vw+'px';preview.style.height=vh+'px';preview.width=Math.max(1,Math.round(vw*ratio));preview.height=Math.max(1,Math.round(vh*ratio));
 const pc=preview.getContext('2d');pc.setTransform(app.zoom*ratio,0,0,app.zoom*ratio,-minX*app.zoom*ratio,-minY*app.zoom*ratio);
 if(e.type==='vector'&&e.vectorFillRule==='nonzero'){
  const off=document.createElement('canvas');off.width=preview.width;off.height=preview.height;
  const oc=off.getContext('2d');oc.setTransform(app.zoom*ratio,0,0,app.zoom*ratio,-minX*app.zoom*ratio,-minY*app.zoom*ratio);
  oc.save();oc.translate(cx,cy);oc.rotate(rad);oc.scale(sx,sy);oc.translate(-e.w/2,-e.h/2);
  oc.globalAlpha=.43;imageInside(oc,e);
  oc.globalCompositeOperation='destination-out';oc.globalAlpha=1;oc.fillStyle='#000';oc.fill(makeVectorPath(e),'nonzero');
  oc.restore();
  pc.save();pc.setTransform(1,0,0,1,0,0);pc.drawImage(off,0,0);pc.restore();
 }else{
  pc.save();pc.translate(cx,cy);pc.rotate(rad);pc.scale(sx,sy);pc.translate(-e.w/2,-e.h/2);
  // Even-odd hole: original shape stays fully opaque on the main canvas.
  if(e.type==='vector'){const hole=new Path2D();hole.rect(-100000,-100000,200000,200000);hole.addPath(makeVectorPath(e));pc.clip(hole,'evenodd');}
  else{pc.beginPath();pc.rect(-100000,-100000,200000,200000);pathFor(pc,e,false);pc.clip('evenodd');}
  pc.globalAlpha=.43;imageInside(pc,e);pc.restore();
 }
 // Handles and dashed photo bounds must be rendered on the same top canvas.
 drawCropControls(pc,e);
}
function findClipBase(d,e){
 const i=d.elements.indexOf(e);if(i<1)return null;
 // Photoshop clipping chains use the first non-clipped layer below, in the same folder.
 for(let k=i-1;k>=0;k--){const below=d.elements[k];if((below.groupId||null)!==(e.groupId||null))return null;
  if(!below.clipped)return below}
 return null;
}
function toggleClip(id){
 const e=app.doc.elements.find(e=>e.id===id);if(!e||isLayerLocked(e))return;
 const base=findClipBase(app.doc,e);
 if(!e.clipped&&!base){toast('Поставь слой с фотографией ПОВЕРХ слоя-маски в той же папке');return}
 e.clipped=!e.clipped;if(e.clipped)e.clipBaseId=base?.id;else delete e.clipBaseId;
 commit();refreshLayers();refreshInspector();paint();toast(e.clipped?'Маска: верхний слой ограничен прозрачностью нижнего':'Обтравочная маска снята');
}
const BLEND_OPTIONS=[['normal','Обычное'],['multiply','Умножение'],['screen','Экран'],['overlay','Перекрытие'],['darken','Затемнение'],['lighten','Осветление'],['color-dodge','Осветление основы'],['color-burn','Затемнение основы'],['hard-light','Жёсткий свет'],['soft-light','Мягкий свет'],['difference','Разница'],['exclusion','Исключение'],['hue','Цветовой тон'],['saturation','Насыщенность'],['color','Цвет'],['luminosity','Яркость']];

// v0.32 — Layer masks are opaque GRAYSCALE data, never transparency erasers.
// Storage: layerMaskSrc is a grayscale PNG of the entire document. Black -> alpha 0,
// white -> alpha 255. Old transparent mask pixels map to zero for compatibility.
const maskRenderDocuments=new WeakMap();
const layerMasks=createLayerMasks({
 createCanvas:(width,height)=>{const c=document.createElement('canvas');c.width=width;c.height=height;return c},
 readImage:imageResource
});
function maskCanvasForLayer(e,d){return e&&d?layerMasks.editable(e.layerMaskSrc,d):null}
function maskCommitCanvas(e,cv,label='Изменение маски слоя'){
 if(!e||!cv||isLayerLocked(e))return;
 e.layerMaskSrc=cv.toDataURL('image/png');layerMasks.remember(e.layerMaskSrc,app.doc,cv);
 getImage(e.layerMaskSrc);commit(label);refreshLayers();refreshInspector();paint();
}
function addLayerMask(id){const e=app.doc?.elements.find(x=>x.id===id);if(!e||isLayerLocked(e))return;
 if(!e.layerMaskSrc){const cv=document.createElement('canvas');cv.width=app.doc.width;cv.height=app.doc.height;const c=cv.getContext('2d');c.fillStyle='#ffffff';c.fillRect(0,0,cv.width,cv.height);e.layerMaskSrc=cv.toDataURL('image/png');layerMasks.remember(e.layerMaskSrc,app.doc,cv);getImage(e.layerMaskSrc);commit('Добавление маски слоя')}
 app.maskEditId=e.id;setSelected([e.id],true);inkRefreshColor();refreshLayers();refreshInspector();paint();
}
function removeLayerMask(id){const e=app.doc?.elements.find(x=>x.id===id);if(!e||isLayerLocked(e)||!e.layerMaskSrc)return;
 delete e.layerMaskSrc;
 if(app.maskEditId===id)app.maskEditId=null;if(app.maskDraft?.id===id)app.maskDraft=null;
 commit('Удаление маски слоя');refreshLayers();refreshInspector();inkRefreshColor();paint();
}
function selectionClippedMask(cv){
 if(!app.pixelSelection?.mask)return null;
 const sel=app.pixelSelection.mask;const out=document.createElement('canvas');out.width=cv.width;out.height=cv.height;
 out.getContext('2d').drawImage(sel,0,0,cv.width,cv.height);return out;
}
function maskFill(color){const e=app.doc?.elements.find(x=>x.id===app.maskEditId);if(!e||isLayerLocked(e))return;
 const cv=maskCanvasForLayer(e,app.doc);if(!cv)return;const c=cv.getContext('2d');
 const gray=(color||'#000000')==='#ffffff'?'#ffffff':'#000000';
 const sel=selectionClippedMask(cv);
 if(sel){const tmp=document.createElement('canvas');tmp.width=cv.width;tmp.height=cv.height;const t=tmp.getContext('2d');t.fillStyle=gray;t.fillRect(0,0,cv.width,cv.height);t.globalCompositeOperation='destination-in';t.drawImage(sel,0,0);c.drawImage(tmp,0,0)}
 else{c.fillStyle=gray;c.fillRect(0,0,cv.width,cv.height)}
 maskCommitCanvas(e,cv,'Заливка маски');
}
function maskBrushDot(c,x,y,s){
 const r=Math.max(.5,s.size*.5),hard=clamp((s.hardness??100)/100,0,1);
 c.globalCompositeOperation='source-over';c.globalAlpha=clamp(s.alpha/100,0,1);
 if(hard>.995){c.fillStyle=app.maskPaintColor;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill()}
 else{const grad=c.createRadialGradient(x,y,r*hard,x,y,r);grad.addColorStop(0,app.maskPaintColor);grad.addColorStop(1,app.maskPaintColor+'00');c.fillStyle=grad;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill()}
}
function maskPaintBegin(ev,p){const e=app.doc?.elements.find(x=>x.id===app.maskEditId);if(!e||isLayerLocked(e))return false;
 const cv=maskCanvasForLayer(e,app.doc);if(!cv)return false;
 app.maskDraft={id:e.id,element:e,canvas:cv,last:p,version:0};maskPaintSegment(p,p);
 canvas.setPointerCapture(ev.pointerId);paint();return true;
}
function maskPaintSegment(a,b){const m=app.maskDraft;if(!m)return;const s=app.inkSettings,c=m.canvas.getContext('2d');
 const dist=Math.hypot(b.x-a.x,b.y-a.y),spacing=Math.max(.8,s.size*.13),count=Math.max(1,Math.ceil(dist/spacing));
 c.save();for(let i=0;i<=count;i++){const t=i/count;maskBrushDot(c,a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,s)}c.restore();
 m.last=b;m.version++;
}
function maskPaintEnd(){const m=app.maskDraft;if(!m)return;app.maskDraft=null;if(!app.doc?.elements.includes(m.element))return;maskCommitCanvas(m.element,m.canvas,'Рисование по маске')}
function maskAlphaCanvas(e,d){
 const draft=app.maskDraft,model=maskRenderDocuments.get(d)||d;
 // Identity of the actual layer, not a historical ID shared by other slides.
 if(draft&&draft.id===e.id&&model.elements.includes(draft.element))return layerMasks.draft(draft.canvas,draft.version,d);
 return layerMasks.alpha(e.layerMaskSrc,d);
}
function paintMaskedBase(c,e,d){
 if(e.inkTool==='brush'&&Number(e.inkHardness??100)<100&&!e._softDone){
  const buffer=fxCanvas(d),g=buffer.getContext('2d');paintMaskedBase(g,{...e,inkHardness:100,_softDone:true},d);
  const radius=(100-Number(e.inkHardness??100))/100*Math.max(1,Number(e.strokeWidth)||1)*.30;
  c.save();c.filter=`blur(${Math.max(.01,radius).toFixed(2)}px)`;c.drawImage(buffer,0,0);c.restore();return;
 }
 if(e.erasePaths?.length||e.inkProfile==='chalk'){const off=document.createElement('canvas');off.width=d.width;off.height=d.height;const o=off.getContext('2d');
  const without={...e,erasePaths:null,inkProfile:e.inkProfile==='chalk'?'chalk-isolated':e.inkProfile};if(e.inkProfile==='chalk'){paintElement(o,e)}else paintMaskedBase(o,without,d);applyLayerEraseMask(o,e,d);c.drawImage(off,0,0);return}
 if(!e.layerMaskSrc){paintElement(c,e);return}
 const alpha=maskAlphaCanvas(e,d);if(!alpha)return;
 const off=document.createElement('canvas');off.width=d.width;off.height=d.height;const p=off.getContext('2d');paintElement(p,e);
 p.globalCompositeOperation='destination-in';p.drawImage(alpha,0,0);p.globalCompositeOperation='source-over';c.drawImage(off,0,0);
}

/* v0.14: effects use independent alpha buffers. These stay editable in JSON, and
   the same composition is used by the viewport and the PNG export. */
const FX_PRESETS=[
 ['layerBlur','Размытие слоя','blur'],['backgroundBlur','Размытие фона','layers'],['gaussianBlur','Размытие по Гауссу','blur'],['pixelate','Пикселизация','grid'],
 ['innerShadow','Внутренняя тень','circle'],['dropShadow','Внешняя тень','sun'],
 ['noise','Шум','grid'],['texture','Текстура','image'],['glass','Стекло','opacity'],
 ['textGlow','Подсветка','sun'],['textEcho','Эхо','layers'],['textBackdrop','Фон','square'],['textCombine','Совмещение','layers'],['textGlitch','Искажение','zap']
];
const FX_TYPES=Object.fromEntries(FX_PRESETS.map(([k,n])=>[k,n]));
const TEXT_FX_IDS=new Set(['textGlow','textEcho','textBackdrop','textCombine','textGlitch']);
const textFxAllowed=(type,e)=>type!=='textBackdrop'||e?.type==='text';
function textFxDefaults(type){
 const base={id:uid(),type,enabled:true,intensity:55,radius:16,color:'#a477ff',opacity:100,direction:45,distance:12,thickness:4,roundness:35,spread:12,color2:'#00f0f0'};
 if(type==='textEcho')Object.assign(base,{direction:42,distance:24,color:'#55525d',opacity:85});
 if(type==='textBackdrop')Object.assign(base,{roundness:35,spread:9,opacity:95,color:'#25104e'});
 if(type==='textCombine')Object.assign(base,{thickness:3,distance:8,direction:45,color:'#ad9cfc'});
 if(type==='textGlitch')Object.assign(base,{direction:-65,distance:8,color:'#ff00e6',color2:'#00f0f0'});
 return base;
}

const fxCanvas=(d)=>{const c=document.createElement('canvas');c.width=d.width;c.height=d.height;return c};
function fxDefault(type){if(TEXT_FX_IDS.has(type))return textFxDefaults(type);return {id:uid(),type,enabled:true,radius:type==='backgroundBlur'?25:type==='layerBlur'?24:type==='gaussianBlur'?32:12, x:5,y:6,spread:0,color:'#000000',opacity:38,size:1,...(type==='pixelate'?{blockSize:32}:{}),density:85,amount:type==='texture'?65:38,frost:55,depth:55,light:65,refraction:55,dispersion:18,surfaceOpacity:type==='glass'?18:30,seed:Math.floor(Math.random()*99999),maskSrc:null}}
function fxTarget(){return active()||picked()[0]||null}
function fxInspectorContent(e){if(regionEffectsRequest())e=null;if(!e&&app.pixelSelection)return `<div class="fx-selection-note">Эффект создаст отдельный корректируемый слой поверх композиции и будет ограничен выделенной областью.</div><button type="button" class="fx-add" data-fx-show="true" aria-expanded="false" aria-controls="fxChooser" aria-haspopup="dialog" data-fx-region="true">${uiIcon('plus')} Добавить эффект к области</button>`;
 if(!e)return '<div class="ins-caption">Выбери слой или выдели область на холсте, чтобы добавить эффект.</div>';
 const items=e.effects||[];
 return `<div class="fx-toolbar"><p>${items.length?'Эффекты применяются сверху вниз':'Добавь эффект к слою или выделению'}</p><span style="font-size:11px">${items.length}/16</span></div>
 ${app.pixelSelection?'<div class="fx-selection-note">Новый эффект применится только внутри текущего выделения.</div>':''}
 <div class="fx-list">${items.map(f=>{const key=html(f.id),name=html(FX_TYPES[f.type]||'Эффект');return `<div class="fx-card ${f.enabled===false?'fx-disabled':''}" data-fx-row="${key}"><div class="fx-card-head"><button type="button" title="Показать/скрыть эффект" aria-label="Видимость: ${name}" aria-pressed="${f.enabled!==false}" data-fx-toggle="${key}" class="${f.enabled!==false?'on':''}">${uiIcon(f.enabled!==false?'eye':'eyeOff')}</button><button type="button" class="fx-name" data-fx-open="${key}" aria-expanded="false" aria-controls="fxPopover">${name}</button><button type="button" title="Удалить эффект" aria-label="Удалить: ${name}" data-fx-remove="${key}">${uiIcon('delete')}</button><button type="button" title="Действия с эффектом" aria-label="Действия: ${name}" data-fx-menu="${key}" aria-haspopup="menu" aria-expanded="false" aria-controls="fxMenu">···</button></div></div>`}).join('')}</div>
 <button type="button" class="fx-add" data-fx-show="true" aria-expanded="false" aria-controls="fxChooser" aria-haspopup="dialog">${uiIcon('plus')}<span>Добавить эффект</span></button>`;
}
// Desktop effect surfaces are visit-local UI state, never part of a document snapshot.
let fxPopoverState=null,fxMenuState=null,fxChooserState=null,fxColorAnchor=null;
const fxSelectionKey=()=>JSON.stringify(app.selectedIds);
function fxSurfaceState(effectId){return {documentId:app.doc?.id,layerId:fxTarget()?.id,effectId,selectionKey:fxSelectionKey()}}
function fxSurfaceEffect(state){return state&&state.documentId===app.doc?.id&&state.layerId===fxTarget()?.id&&state.selectionKey===fxSelectionKey()?fxTarget()?.effects?.find(f=>f.id===state.effectId):null}
function fxSurfaceRow(state){return [...$('#inspector').querySelectorAll('[data-fx-row]')].find(row=>row.dataset.fxRow===state?.effectId)}
function fxUpdateSurfaceButtons(){
 for(const b of $('#inspector').querySelectorAll('[data-fx-show]'))b.setAttribute('aria-expanded',String(!!fxChooserState));
 for(const b of $('#inspector').querySelectorAll('[data-fx-open]'))b.setAttribute('aria-expanded',String(b.dataset.fxOpen===fxPopoverState?.effectId));
 for(const b of $('#inspector').querySelectorAll('[data-fx-menu]'))b.setAttribute('aria-expanded',String(b.dataset.fxMenu===fxMenuState?.effectId));
}
function fxCloseMenu(restoreFocus=false){if(!fxMenuState)return;const row=fxSurfaceRow(fxMenuState);fxMenuState=null;$('#fxMenu').classList.add('hidden');fxUpdateSurfaceButtons();if(restoreFocus)row?.querySelector('[data-fx-menu]')?.focus()}
function fxClosePopover(restoreFocus=false){
 if(!fxPopoverState)return;
 const row=fxSurfaceRow(fxPopoverState),p=$('#fxPopover');
 // Let the existing change handler settle an edited field before removing it.
 if(p.contains(document.activeElement))document.activeElement.blur();
 if(fxPopoverState&&$('#fillPopover').dataset.key==='_effect')closeFillPopover();
 fxPopoverState=null;p.classList.add('hidden');p.replaceChildren();fxUpdateSurfaceButtons();
 if(restoreFocus)row?.querySelector('[data-fx-open]')?.focus();
}
function fxPositionSurface(surface,state){
 const row=state?.chooser?$('#inspector [data-fx-show]'):fxSurfaceRow(state),inspector=$('#inspector');if(!row||!row.getClientRects().length)return false;
 const r=row.getBoundingClientRect(),clip=inspector.getBoundingClientRect();
 if(r.bottom<=clip.top||r.top>=clip.bottom)return false;
 const gap=8,margin=8,width=surface.offsetWidth;
 const left=clamp(r.left-width-gap,margin,Math.max(margin,innerWidth-width-margin));
 // Keep the existing canvas tools and Undo dock reachable below the surface.
 const dock=$('.floating-docks'),dockRect=dock?.getBoundingClientRect();
 let bottom=innerHeight-margin;
 if(dock?.getClientRects().length&&left<dockRect.right&&left+width>dockRect.left)bottom=Math.min(bottom,dockRect.top-gap);
 surface.style.maxHeight=Math.min(state?.chooser?400:Infinity,Math.max(0,bottom-margin))+'px';surface.style.left=left+'px';
 surface.style.top=clamp(r.top,margin,Math.max(margin,bottom-surface.offsetHeight))+'px';return true;
}
function fxSyncSurfaces(reconcile=false){
 const desktop=!mobileV36Small()&&!app.maskEditId&&!collapsedInspectorSections.has('Эффекты');
 if(fxChooserState&&(!desktop||fxChooserState.documentId!==app.doc?.id||fxChooserState.layerId!==fxTarget()?.id||fxChooserState.selectionKey!==fxSelectionKey()||!fxPositionSurface($('#fxChooser'),fxChooserState)))fxCloseChooser();
 if(fxPopoverState){const f=fxSurfaceEffect(fxPopoverState);
  if(!desktop||!f||!fxPositionSurface($('#fxPopover'),fxPopoverState))fxClosePopover();
  else {for(const field of $('#fxPopover').querySelectorAll('[data-fx-field]'))if(reconcile===true||document.activeElement!==field)field.value=f[field.dataset.fxKey]??0;
   for(const field of $('#fxPopover').querySelectorAll('input[type=color]')){const b=field.parentElement.querySelector('[data-unified-color]');if(b)b.style.background=field.value;}}
 }
 if(fxMenuState&&(!desktop||!fxSurfaceEffect(fxMenuState)||!fxPositionSurface($('#fxMenu'),fxMenuState)))fxCloseMenu();
 positionEffectColorPopover();fxUpdateSurfaceButtons();
}
function fxOpenPopover(id,toggle=true){
 fxCloseChooser();fxCloseMenu();if(toggle&&fxPopoverState?.effectId===id&&fxSurfaceEffect(fxPopoverState)){fxClosePopover();return}
 fxClosePopover();const state=fxSurfaceState(id),f=fxSurfaceEffect(state);if(!f||mobileV36Small())return;
 const section=$('#inspector [data-ins-section="Эффекты"]');if(section?.getAttribute('aria-expanded')==='false')section.click();
 fxPopoverState=state;const p=$('#fxPopover');
 p.innerHTML=`<div class="fx-popover-head"><strong id="fxPopoverTitle">${html(FX_TYPES[f.type]||'Эффект')}</strong><button type="button" data-fx-close aria-label="Закрыть настройки эффекта">×</button></div><div class="fx-details">${fxControls(f)}</div>`;
 p.classList.remove('hidden');fxSurfaceRow(state)?.scrollIntoView({block:'nearest'});fxSyncSurfaces();
 p.querySelector('[data-fx-close]')?.focus({preventScroll:true});
}
function fxOpenMenu(id){
 fxCloseChooser();
 if(fxMenuState?.effectId===id){fxCloseMenu();return}fxCloseMenu();
 const state=fxSurfaceState(id),list=fxTarget()?.effects||[],idx=list.findIndex(f=>f.id===id);if(idx<0)return;fxMenuState=state;
 const p=$('#fxMenu'),key=html(id);
 p.innerHTML=`<button type="button" role="menuitem" data-fx-move="${key}" data-dir="-1" ${idx===0?'disabled':''}>↑ Поднять эффект выше</button><button type="button" role="menuitem" data-fx-move="${key}" data-dir="1" ${idx===list.length-1?'disabled':''}>↓ Опустить эффект ниже</button>`;
 p.classList.remove('hidden');fxSyncSurfaces();p.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
}
new MutationObserver(()=>positionEffectColorPopover()).observe($('#fxPopover'),{attributes:true,attributeFilter:['style','class']});
new ResizeObserver(()=>positionEffectColorPopover()).observe($('#fillPopover'));
new MutationObserver(()=>fxSyncSurfaces(true)).observe($('#inspector'),{childList:true,subtree:true});
const fxSurfaceResizeObserver=new ResizeObserver(()=>fxSyncSurfaces());
for(const p of [$('#fxPopover'),$('#fxMenu'),$('#fxChooser')])fxSurfaceResizeObserver.observe(p);
window.addEventListener('resize',fxSyncSurfaces,{passive:true});
document.addEventListener('scroll',()=>{if(fxPopoverState||fxMenuState||fxChooserState)fxSyncSurfaces()},{capture:true,passive:true});
document.addEventListener('pointerdown',ev=>{
 if(!ev.target.closest('#fxChooser,[data-fx-show],#fxFromSelection'))fxCloseChooser();
 if(!ev.target.closest('#fxMenu,[data-fx-menu]'))fxCloseMenu();
 const picker=ev.target.closest('#fillPopover')&&$('#fillPopover').dataset.key==='_effect';
 if(!picker&&!app.pipetteArmed&&!ev.target.closest('#fxPopover,[data-fx-open],[data-fx-menu],#fxMenu'))fxClosePopover();
},true);
window.addEventListener('keydown',ev=>{
 if(systemKey(ev)||modalOpen())return;
 if(ev.key==='Escape'&&(fxMenuState||fxPopoverState||fxChooserState)){ev.preventDefault();ev.stopImmediatePropagation();if(fxColorAnchor&&!$('#fillPopover').classList.contains('hidden')){const button=fxColorAnchor.button;closeFillPopover();button?.focus({preventScroll:true})}else if(fxChooserState)fxCloseChooser(true);else if(fxMenuState)fxCloseMenu(true);else fxClosePopover(true)}
 else if(ev.target.closest('#fxMenu')&&['ArrowDown','ArrowUp','Home','End'].includes(ev.key)){
  ev.preventDefault();ev.stopImmediatePropagation();const buttons=[...$('#fxMenu').querySelectorAll('button:not(:disabled)')],i=buttons.indexOf(document.activeElement);
  buttons[ev.key==='Home'?0:ev.key==='End'?buttons.length-1:(i+(ev.key==='ArrowUp'?-1:1)+buttons.length)%buttons.length]?.focus();
 }
},true);
$('#fxPopover').addEventListener('click',ev=>{if(ev.target.closest('[data-fx-close]'))fxClosePopover(true)});
function fxControls(f){const id=html(f.id);const n=(label,key,min,max,step=1)=>`<label class="tf43-slider">${label}<span class="tf43-pair"><input data-fx-field="${id}" data-fx-key="${key}" type="range" min="${min}" max="${max}" step="${step}" value="${fmt(f[key]??0)}"><input data-fx-field="${id}" data-fx-key="${key}" type="number" min="${min}" max="${max}" step="${step}" value="${fmt(f[key]??0)}"></span></label>`;
 const color=`<label>Цвет тени<input data-fx-field="${id}" data-fx-key="color" type="color" value="${html(f.color||'#000000')}"></label>`;
 if(TEXT_FX_IDS.has(f.type)){
  const slider=(title,key,min,max,step=1)=>`<label class="tf43-slider">${title}<span class="tf43-pair"><input type="range" data-fx-field="${id}" data-fx-key="${key}" min="${min}" max="${max}" step="${step}" value="${html(f[key]??0)}"><input type="number" data-fx-field="${id}" data-fx-key="${key}" min="${min}" max="${max}" step="${step}" value="${html(f[key]??0)}"></span></label>`;
  const colour=(title,key)=>`<label class="tf43-color">${title}<input type="color" data-fx-field="${id}" data-fx-key="${key}" value="${html(f[key]||'#7857de')}"><input type="text" data-fx-field="${id}" data-fx-key="${key}" maxlength="7" value="${html(f[key]||'#7857de')}" aria-label="Цвет HEX"></label>`;
  if(f.type==='textGlow')return slider('Интенсивность, %','intensity',0,100)+slider('Радиус, px','radius',1,90)+colour('Цвет свечения','color');
  if(f.type==='textEcho')return slider('Направление, °','direction',-180,180)+slider('Смещение, px','distance',0,160)+colour('Цвет следа','color');
  if(f.type==='textBackdrop')return slider('Округлость, %','roundness',0,100)+slider('Распространение, px','spread',0,90)+slider('Непрозрачность, %','opacity',0,100)+colour('Цвет подложки','color');
  if(f.type==='textCombine')return slider('Толщина, px','thickness',0,30)+slider('Смещение, px','distance',0,100)+slider('Направление, °','direction',-180,180)+colour('Цвет контура','color');
  if(f.type==='textGlitch')return slider('Направление, °','direction',-180,180)+slider('Смещение, px','distance',0,100)+colour('Первый цвет','color')+colour('Второй цвет','color2');
 }
 if(f.type==='pixelate')return n('Размер блока, px','blockSize',2,160);
 if(f.type==='layerBlur'||f.type==='backgroundBlur'||f.type==='gaussianBlur')return n(f.type==='gaussianBlur'?'Радиус по Гауссу, px':'Радиус размытия, px','radius',0,300,.5)+(f.type==='backgroundBlur'?n('Видимость слоя, %','surfaceOpacity',0,100):'')+(f.type==='gaussianBlur'?'<p class="fx-helper">Для цензуры выдели область инструментом M, затем добавь этот эффект. Без выделения размывается весь выбранный слой.</p>':'<p class="fx-helper">Размытие фона действует на нижележащие слои.</p>');
 if(f.type==='innerShadow'||f.type==='dropShadow')return `${n('X, px','x',-500,500)}${n('Y, px','y',-500,500)}${n('Размытие, px','radius',0,150)}${n('Расширение, px','spread',0,40)}${color}${n('Непрозрачность, %','opacity',0,100)}`;
 if(f.type==='noise')return `${n('Размер зерна, px','size',1,8)}${n('Плотность, %','density',0,100)}${n('Контраст зерна, %','amount',0,100)}${n('Прозрачность, %','opacity',0,100)}<p class="fx-helper">Мелкое пиксельное зерно, по умолчанию 1 px.</p>`;
 if(f.type==='texture')return `${n('Размер неровностей','size',1,24)}${n('Сила края, %','amount',0,100)}${n('Прозрачность, %','opacity',0,100)}<p class="fx-helper">Шероховатые, состаренные края формы, как Texture в Figma.</p>`;
 if(f.type==='glass')return `${n('Матирование, %','frost',0,100)}${n('Глубина, %','depth',0,100)}${n('Свет, %','light',0,100)}${n('Преломление, %','refraction',0,100)}${n('Дисперсия, %','dispersion',0,100)}${n('Прозрачность поверхности, %','surfaceOpacity',0,100)}<p class="fx-helper">Лучше видно на прозрачной фигуре поверх контрастной фотографии.</p>`;
 return '';
}
function fxCloseChooser(restoreFocus=false){
 if(!fxChooserState)return;fxChooserState=null;app.pendingRegionEffects=null;
 $('#fxChooser').classList.add('hidden');fxUpdateSurfaceButtons();
 if(restoreFocus)$('#inspector [data-fx-show]')?.focus({preventScroll:true});
}
function fxShowChooser(region=false){
 if(fxChooserState){fxCloseChooser();return}
 if(region&&!regionEffectsRequest()){openSelectedRegionEffects();return}
 if(mobileV36Small())return;
 fxCloseMenu();fxClosePopover();
 const e=regionEffectsRequest()?null:fxTarget(),el=$('#fxChooser');
 el.innerHTML=FX_PRESETS.filter(([id])=>textFxAllowed(id,e)).map(([id,name,ico])=>`<button type="button" class="fx-choice" data-fx-add="${id}">${TEXT_FX_IDS.has(id)?`<span class="tf43-preview tf43-${id}">Ag</span>`:uiIcon(ico)} ${name}</button>`).join('');
 fxChooserState={...fxSurfaceState(null),chooser:true};
 el.classList.remove('hidden');$('#inspector [data-fx-show]')?.scrollIntoView({block:'nearest'});fxSyncSurfaces();
 el.querySelector('button')?.focus({preventScroll:true});
}
// A chooser request is transient UI state, never a document/history entry.
function regionEffectsRequest(){const r=app.pendingRegionEffects;return r&&app.doc&&r.documentId===app.doc.id&&r.historyIndex===app.historyIndex?r:null}
function cancelRegionEffects(){app.pendingRegionEffects=null;fxCloseChooser()}
function fxAdd(type){if(!FX_TYPES[type]||!app.doc)return;
 const request=regionEffectsRequest(),maskSrc=request?.maskSrc||app.pixelSelection?.mask.toDataURL('image/png');
 fxCloseChooser();
 let es=request?[]:picked();
 if(es.some(e=>isLayerLocked(e)))return rejectLocked();
 if(!es.length&&maskSrc){
  const e=defaultElement('rect');e.name='Эффект по выделению';e.x=0;e.y=0;e.w=app.doc.width;e.h=app.doc.height;e.fillType='none';e.isFxRegion=true;e.layerMaskSrc=maskSrc;
  app.doc.elements.push(e);es=[e];
 }
 if(!es.length){toast('Сначала выбери слой либо область инструментом M');return}
 const addedEffects=new Map();
 for(const e of es){e.effects||=[];if(!textFxAllowed(type,e))continue;if(TEXT_FX_IDS.has(type))e.effects=e.effects.filter(f=>!TEXT_FX_IDS.has(f.type));if(e.effects.length>=16)continue;const f=fxDefault(type);if(maskSrc)f.maskSrc=maskSrc;e.effects.push(f);addedEffects.set(e.id,f.id)}
 if(request||!picked().length){activateMove();setSelected(es.map(e=>e.id),true)}
 commit();refreshLayers();refreshInspector();const addedId=addedEffects.get(fxTarget()?.id);if(addedId)fxOpenPopover(addedId,false);toast('Добавлен эффект: '+FX_TYPES[type]);
}
function fxModify(id,callback,done){const e=fxTarget();if(isLayerLocked(e))return;const f=e?.effects?.find(x=>x.id===id);if(!f)return;callback(f);
 if(done){commit();/* Never rebuild the inspector while its numeric field is focused. */}
 else{paint();saveSoon()}
}
function fxUpdateField(field,done=false){if(!field?.dataset?.fxField)return false;
 if(field.closest('#fxPopover')&&!fxSurfaceEffect(fxPopoverState))return true;
 const siblings=[...document.querySelectorAll('[data-fx-field]')].filter(x=>x!==field&&x.dataset.fxField===field.dataset.fxField&&x.dataset.fxKey===field.dataset.fxKey);for(const other of siblings)if(other!==document.activeElement)other.value=field.value;
 fxModify(field.dataset.fxField,f=>{const k=field.dataset.fxKey;const num=(k==='color'||k==='color2')?field.value:Number(field.value);if((k==='color'||k==='color2')?(/^#[0-9a-fA-F]{6}$/.test(num)):Number.isFinite(num))f[k]=num},done);
 return true;
}
function fxSelectionMask(f,d){if(!f.maskSrc)return null;return getImage(f.maskSrc)}
function fxRegionMask(raw,e,d){if(!e.isFxRegion)return raw;const c=fxCanvas(d),g=c.getContext('2d');const m=layerMasks.read(e.layerMaskSrc,d).canvas;if(m)g.drawImage(m,0,0,d.width,d.height);return c}
function fxLimitMask(p,src,f,d){const m=fxSelectionMask(f,d);if(!m)return;const old=p.globalCompositeOperation;p.globalCompositeOperation='destination-in';p.drawImage(m,0,0,d.width,d.height);p.globalCompositeOperation=old}
function fxClipLayer(p,src){p.globalCompositeOperation='destination-in';p.drawImage(src,0,0);p.globalCompositeOperation='source-over'}
const fxPatternCache=new Map();
function fxNoisePattern(f){
 const size=Math.max(1,Math.min(8,Math.round(Number(f.size)||1))),seed=Number(f.seed)||812733;
 const density=clamp(Number(f.density??85),0,100)/100,amount=clamp(Number(f.amount??38),0,100)/100,opacity=clamp(Number(f.opacity??100),0,100)/100;
 const key=['noise',size,seed,density,amount,opacity].join('|');if(fxPatternCache.has(key))return fxPatternCache.get(key);
 const t=document.createElement('canvas');t.width=t.height=256;const ctx=t.getContext('2d');const im=ctx.createImageData(256,256);
 let r=seed|0;const random=()=>{r^=r<<13;r^=r>>>17;r^=r<<5;return(r>>>0)/4294967296};
 const alpha=Math.round(255*amount*opacity*.87);
 for(let y=0;y<256;y+=size)for(let x=0;x<256;x+=size){const visible=random()<density,light=random()>.5?255:0,shadeAlpha=visible?Math.round(alpha*(.45+random()*.55)):0;
  for(let dy=0;dy<size&&y+dy<256;dy++)for(let dx=0;dx<size&&x+dx<256;dx++){const k=((y+dy)*256+x+dx)*4;im.data[k]=im.data[k+1]=im.data[k+2]=light;im.data[k+3]=shadeAlpha}
 }
 ctx.putImageData(im,0,0);fxPatternCache.set(key,t);if(fxPatternCache.size>32)fxPatternCache.delete(fxPatternCache.keys().next().value);return t;
}
function fxTexturePattern(f){ // Fine fibrous overlay, complementary to the edge distress below.
 const key=['fiber',f.seed,f.size,f.amount,f.opacity].join('|');if(fxPatternCache.has(key))return fxPatternCache.get(key);
 const t=document.createElement('canvas');t.width=t.height=192;const c=t.getContext('2d');let r=(Number(f.seed)||7919)|0;
 const rnd=()=>{r=(Math.imul(r,1664525)+1013904223)|0;return(r>>>0)/4294967296};
 const strength=clamp((f.amount??65)*(f.opacity??100)/100,0,100)/100;
 for(let k=0;k<1250;k++){const x=rnd()*192,y=rnd()*192,length=.3+rnd()*2.6;c.strokeStyle=`rgba(${rnd()>.5?'255,255,255':'0,0,0'},${strength*(.025+rnd()*.085)})`;c.lineWidth=.35+rnd()*.3;c.beginPath();c.moveTo(x,y);c.lineTo(x+length,y+length*.2);c.stroke()}
 fxPatternCache.set(key,t);if(fxPatternCache.size>32)fxPatternCache.delete(fxPatternCache.keys().next().value);return t;
}
function fxTextureBuffer(src,f,d){
 const out=fxCanvas(d),p=out.getContext('2d',{willReadFrequently:true});p.drawImage(src,0,0);
 const im=p.getImageData(0,0,d.width,d.height),dat=im.data,original=new Uint8ClampedArray(dat),w=d.width,h=d.height;
 const strength=clamp(Number(f.amount??65),0,100)/100*clamp(Number(f.opacity??100),0,100)/100;
 const radius=Math.round(clamp(Number(f.size)||1,1,24));const seed=(Number(f.seed)||7919)|0;
 const hash=(x,y)=>{let z=(Math.imul(x,374761393)^Math.imul(y,668265263)^seed)|0;z=Math.imul(z^(z>>>13),1274126177);return((z^(z>>>16))>>>0)/4294967296};
 const offsets=[[-radius,0],[radius,0],[0,-radius],[0,radius],[-radius,-radius],[radius,radius]];
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4,a=dat[i+3];if(a<2)continue;
  let edge=false;
  for(const [ox,oy] of offsets){const xx=x+ox,yy=y+oy;if(xx<0||xx>=w||yy<0||yy>=h||original[(yy*w+xx)*4+3]<190){edge=true;break}}
  const coarse=hash(Math.floor(x/Math.max(1,radius*.8)),Math.floor(y/Math.max(1,radius*.8)));
  const fine=hash(x,y),fracture=.6*coarse+.4*fine;
  if(edge){const cut=fracture<strength*.85?(strength*(.55+fracture*.75)):strength*.12;dat[i+3]=Math.round(a*(1-cut));}
  else if(fine<strength*.065){const cut=.1+strength*.35;dat[i+3]=Math.round(a*(1-cut));}
 }
 p.putImageData(im,0,0);return out;
}
const fxBlurRatio=radius=>radius>42?Math.min(6,Math.ceil(radius/26)):1;
function fxBlurBuffer(src,r,d){
 const radius=clamp(Number(r)||0,0,300);if(radius<.05)return src;
 // Canvas filter blur implements a Gaussian-like blur; downsampling protects large mobile projects.
 // A large radius remains visibly large at any zoom rather than becoming a tiny blur in screen pixels.
 const ratio=fxBlurRatio(radius);
 const sw=Math.max(1,Math.ceil(d.width/ratio)),sh=Math.max(1,Math.ceil(d.height/ratio));
 const small=document.createElement('canvas');small.width=sw;small.height=sh;
 const sc=small.getContext('2d');sc.imageSmoothingQuality='high';sc.drawImage(src,0,0,sw,sh);
 const blurred=document.createElement('canvas');blurred.width=sw;blurred.height=sh;
 const bc=blurred.getContext('2d');bc.filter=`blur(${radius/ratio}px)`;bc.drawImage(small,0,0);bc.filter='none';
 const out=fxCanvas(d),p=out.getContext('2d');p.imageSmoothingQuality='high';p.drawImage(blurred,0,0,d.width,d.height);return out;
}
function fxPixelateBuffer(src,f,d){
 const block=Math.round(clamp(Number(f.blockSize)||32,2,160));
 // Each reduced pixel represents one document block, anchored at (0, 0).
 const cols=Math.ceil(d.width/block),rows=Math.ceil(d.height/block);
 const small=fxCanvas({width:cols,height:rows}),sc=small.getContext('2d');
 sc.drawImage(src,0,0,d.width/block,d.height/block);
 // Sample partial edge blocks separately rather than stretching the entire grid.
 const x=(cols-1)*block,y=(rows-1)*block;
 sc.clearRect(cols-1,0,1,rows);sc.drawImage(src,x,0,d.width-x,d.height,cols-1,0,1,d.height/block);
 sc.clearRect(0,rows-1,cols,1);sc.drawImage(src,0,y,d.width,d.height-y,0,rows-1,d.width/block,1);
 sc.clearRect(cols-1,rows-1,1,1);sc.drawImage(src,x,y,d.width-x,d.height-y,cols-1,rows-1,1,1);
 {
  // Normalize only the reduced block grid, never the full document pixels.
  // RGB stays unpremultiplied; the original silhouette supplies exact alpha below.
  const grid=sc.getImageData(0,0,cols,rows);for(let i=3;i<grid.data.length;i+=4)grid.data[i]=255;sc.putImageData(grid,0,0);
 }
 const out=fxCanvas(d),p=out.getContext('2d');
 p.drawImage(src,0,0);p.globalCompositeOperation='source-in';
 p.imageSmoothingEnabled=false;p.drawImage(small,0,0,cols*block,rows*block);
 p.globalCompositeOperation='source-over';return out;
}
// Replace premultiplied RGBA under the mask. Add the two weighted terms so
// antialiased edges keep their coverage instead of source-over darkening/halos.
function fxReplaceRegion(c,modified,mask,d){
 const selected=fxCanvas(d),p=selected.getContext('2d');p.drawImage(modified,0,0);
 p.globalCompositeOperation='destination-in';p.drawImage(mask,0,0,d.width,d.height);
 c.save();c.globalCompositeOperation='destination-out';c.drawImage(mask,0,0,d.width,d.height);
 c.globalCompositeOperation='lighter';c.drawImage(selected,0,0);c.restore();
}
function fxMixed(original,modified,f,d){const m=fxSelectionMask(f,d);if(!m)return modified;const out=fxCanvas(d),p=out.getContext('2d');p.drawImage(original,0,0);p.globalCompositeOperation='destination-out';p.drawImage(m,0,0,d.width,d.height);p.globalCompositeOperation='source-over';const selected=fxCanvas(d),q=selected.getContext('2d');q.drawImage(modified,0,0);fxLimitMask(q,modified,f,d);p.drawImage(selected,0,0);return out}
function fxShadowBuffer(raw,f,d,inner=false){const out=fxCanvas(d),c=out.getContext('2d'),color=f.color||'#000000',a=clamp(f.opacity??38,0,100)/100;
 // Generate colored silhouette, optionally expanding it by a few pixels.
 const silhouette=fxCanvas(d),sc=silhouette.getContext('2d'),spread=Math.round(clamp(f.spread??0,0,40));if(spread){for(let yy=-spread;yy<=spread;yy+=Math.max(1,spread/3))for(let xx=-spread;xx<=spread;xx+=Math.max(1,spread/3))if(xx*xx+yy*yy<=spread*spread)sc.drawImage(raw,xx,yy)}sc.drawImage(raw,0,0);sc.globalCompositeOperation='source-in';sc.fillStyle=color;sc.fillRect(0,0,d.width,d.height);sc.globalCompositeOperation='source-over';
 if(!inner){c.filter=`blur(${clamp(f.radius??8,0,150)}px)`;c.globalAlpha=a;c.drawImage(silhouette,Number(f.x)||0,Number(f.y)||0);c.filter='none';c.globalAlpha=1;fxLimitMask(c,raw,f,d);return out}
 // Interior shadow: opaque base silhouette minus the displaced, blurred inner core.
 c.drawImage(silhouette,0,0);c.globalCompositeOperation='destination-out';c.filter=`blur(${clamp(f.radius??8,0,150)}px)`;c.drawImage(raw,-(Number(f.x)||0),-(Number(f.y)||0));c.filter='none';c.globalCompositeOperation='destination-in';c.drawImage(raw,0,0);c.globalCompositeOperation='source-over';c.globalAlpha=a;
 const toned=fxCanvas(d),tc=toned.getContext('2d');tc.globalAlpha=a;tc.drawImage(out,0,0);fxLimitMask(tc,raw,f,d);return toned;
}

// v0.44: glyph/alpha-based text effect passes. This runs inside paintWithEffects,
// shared by editor canvas, slide thumbnails and PNG export; no extra document layers.
function tf43Tint(raw,d,color){
 const out=fxCanvas(d),g=out.getContext('2d');g.drawImage(raw,0,0);
 g.globalCompositeOperation='source-in';g.fillStyle=/^#[0-9a-fA-F]{6}$/.test(color||'')?color:'#7857de';g.fillRect(0,0,d.width,d.height);
 g.globalCompositeOperation='source-over';return out;
}
function tf43Direction(f){const angle=(Number(f.direction)||0)*Math.PI/180;return {x:Math.cos(angle),y:Math.sin(angle)};}
// High-resolution, resolution-independent union of measured line ink rectangles.
// Edges are traced once and filleted at both convex and concave corners.
function tf45UnionPath(ctx,rects,roundness){
 const xs=[...new Set(rects.flatMap(r=>[r.l,r.r]))].sort((a,b)=>a-b),ys=[...new Set(rects.flatMap(r=>[r.t,r.b]))].sort((a,b)=>a-b);
 if(xs.length<2||ys.length<2)return;
 const inside=(x,y)=>rects.some(r=>x>=r.l-1e-5&&x<=r.r+1e-5&&y>=r.t-1e-5&&y<=r.b+1e-5);
 const edges=[],add=(a,b)=>edges.push({a,b,used:false});
 for(let j=0;j<ys.length-1;j++)for(let i=0;i<xs.length-1;i++){
  const cx=(xs[i]+xs[i+1])/2,cy=(ys[j]+ys[j+1])/2;
  if(!inside(cx,cy))continue;
  if(j===0||!inside(cx,(ys[j-1]+ys[j])/2))add([xs[i],ys[j]],[xs[i+1],ys[j]]);
  if(i===xs.length-2||!inside((xs[i+1]+xs[i+2])/2,cy))add([xs[i+1],ys[j]],[xs[i+1],ys[j+1]]);
  if(j===ys.length-2||!inside(cx,(ys[j+1]+ys[j+2])/2))add([xs[i+1],ys[j+1]],[xs[i],ys[j+1]]);
  if(i===0||!inside((xs[i-1]+xs[i])/2,cy))add([xs[i],ys[j+1]],[xs[i],ys[j]]);
 }
 const key=p=>p.map(x=>x.toFixed(5)).join(',');const next=new Map();
 for(const e of edges){const k=key(e.a);if(!next.has(k))next.set(k,[]);next.get(k).push(e)}
 ctx.beginPath();
 for(const first of edges){if(first.used)continue;let e=first,pts=[];
  for(let guard=0;guard<edges.length+1&&e&&!e.used;guard++){e.used=true;pts.push(e.a);e=(next.get(key(e.b))||[]).find(x=>!x.used);}
  const clean=[];for(let i=0;i<pts.length;i++){const prev=pts[(i+pts.length-1)%pts.length],cur=pts[i],n=pts[(i+1)%pts.length];if((cur[0]-prev[0])*(n[1]-cur[1])-(cur[1]-prev[1])*(n[0]-cur[0])!==0)clean.push(cur)}
  if(clean.length<3)continue;
  const radius=Math.max(0,roundness);
  const arcs=clean.map((v,i)=>{const prev=clean[(i+clean.length-1)%clean.length],n=clean[(i+1)%clean.length];const a=Math.hypot(v[0]-prev[0],v[1]-prev[1]),b=Math.hypot(v[0]-n[0],v[1]-n[1]),r=Math.min(radius,a*.49,b*.49);return{v,pre:[v[0]+(prev[0]-v[0])*r/a,v[1]+(prev[1]-v[1])*r/a],post:[v[0]+(n[0]-v[0])*r/b,v[1]+(n[1]-v[1])*r/b]}});
  ctx.moveTo(...arcs.at(-1).post);for(const a of arcs){ctx.lineTo(...a.pre);ctx.quadraticCurveTo(...a.v,...a.post)}ctx.closePath();
 }
}
function tf43Backdrop(e,f,d,raw){
 const out=fxCanvas(d),c=out.getContext('2d');if(e.type!=='text')return out;
 if(e.textMode&&e.textMode!=='horizontal'){
  const tint=tf43Tint(raw,d,f.color||'#25104e'),spread=clamp(Number(f.spread??9),0,90);
  for(let k=0;k<24;k++){const angle=k*Math.PI/12;c.drawImage(tint,Math.cos(angle)*spread,Math.sin(angle)*spread)}c.drawImage(tint,0,0);
  c.globalCompositeOperation='destination-in';c.globalAlpha=clamp(Number(f.opacity??100)/100,0,1);c.fillRect(0,0,d.width,d.height);c.globalCompositeOperation='source-over';c.globalAlpha=1;fxLimitMask(c,raw,f,d);return out;
 }
 const pad=Math.max(0,Number(f.spread??9)),alpha=clamp(Number(f.opacity??100)/100,0,1);
 c.save();c.translate(e.x+e.w/2,e.y+e.h/2);c.rotate((e.rotation||0)*Math.PI/180);c.scale(e.flipX?-1:1,e.flipY?-1:1);c.translate(-e.w/2,-e.h/2);
 const rows=[];
 if(supportsHorizontalTextLayout(e)){
  c.textBaseline='alphabetic';c.fontKerning='normal';
  const visibleRows=[];
  for(const row of mixedTextLayout(e).rows){
   if(row.y>=e.h)break;
   const parts=[];
   for(const part of row.marker ? [row.marker,...row.fragments] : row.fragments){
    if(!part.text.trim())continue;
    c.font=richTextFont(part.style);c.letterSpacing=part.style.letterSpacing+'px';
    const ink=c.measureText(part.text);
    const top=part.y-ink.actualBoundingBoxAscent,bottom=part.y+ink.actualBoundingBoxDescent;
    if(bottom<=0||top>=e.h||bottom<=top)continue;
    parts.push({part,top,bottom});
   }
   if(!parts.length)continue;
   const first=parts[0].part,last=parts.at(-1).part;
   const top=Math.min(...parts.map(p=>p.top)),bottom=Math.min(e.h,Math.max(...parts.map(p=>p.bottom)));
   rows.push({l:first.x-pad,r:last.x+last.width+pad,t:top-pad,b:bottom+pad});
   visibleRows.push({parts,marker:row.marker,top,bottom});
  }
  if(rows.length){
   // The outer edges share one allowance for ascenders, descenders and marks.
   // Inner rows retain their measured bands and the original staircase joins.
   const first=visibleRows[0],last=visibleRows.at(-1),metrics=new Map();
   const top=tf43BackdropBody(c,first,metrics).top;
   const bottom=tf43BackdropBody(c,last,metrics).bottom;
   const allowance=Math.max(0,top-first.top,last.bottom-bottom);
   rows[0].t=Math.min(rows[0].t,top-allowance-pad);
   rows.at(-1).b=Math.max(rows.at(-1).b,Math.min(e.h,bottom+allowance)+pad);
  }
 }else{
 c.font=fontString(e);c.textBaseline='top';const lh=(e.lineHeight||1.15)*(e.fontSize||24),lines=wrapLines(c,e),blockH=lines.length*lh;
 const offsetY=e.verticalAlign==='middle'?Math.max(0,(e.h-blockH)/2):e.verticalAlign==='bottom'?Math.max(0,e.h-blockH):0;
 for(let i=0;i<lines.length;i++){
  if(i*lh+offsetY>=e.h)break;const str=lines[i];if(!str.trim())continue;
  const m=c.measureText(str),width=m.width+Math.max(0,str.length-1)*(e.letterSpacing||0);
  const x=e.textAlign==='center'?(e.w-width)/2:e.textAlign==='right'?e.w-width:0,y=i*lh+offsetY;
  // Canvas TextMetrics ascent/descent are relative to the active 'top' baseline.
  const top=y-(Number.isFinite(m.actualBoundingBoxAscent)?m.actualBoundingBoxAscent:-(e.fontSize||24)*.2);
  const bottom=y+(Number.isFinite(m.actualBoundingBoxDescent)?m.actualBoundingBoxDescent:(e.fontSize||24)*.8);
  rows.push({l:x-pad,r:x+width+pad,t:top-pad,b:bottom+pad});
 }
 }
 if(rows.length){
  // Join neighboring line bands at their midpoint to preserve one continuous staircase.
  for(let i=0;i<rows.length-1;i++)if(rows[i].b<rows[i+1].t){const mid=(rows[i].b+rows[i+1].t)/2;rows[i].b=mid;rows[i+1].t=mid}
  const minDim=Math.min(...rows.map(r=>Math.min(r.r-r.l,r.b-r.t)));
  const radius=clamp(Number(f.roundness??35),0,100)/100*Math.min(minDim/2,Math.max(4,(e.fontSize||24)*.55+pad));
  tf45UnionPath(c,rows,radius);c.globalAlpha=alpha;c.fillStyle=normalizeHex(f.color)||'#25104e';c.fill('nonzero');
 }
 c.restore();if(e.layerMaskSrc){const mask=maskAlphaCanvas(e,d);if(mask){c.globalCompositeOperation='destination-in';c.drawImage(mask,0,0);c.globalCompositeOperation='source-over'}}fxLimitMask(c,out,f,d);return out;
}
// Canvas has no cap-height or x-height fields. Flat, unaccented reference
// glyphs give both edges of the letter body for the fragment's font.
function tf43BackdropBody(c,row,cache){
 let top=Infinity,bottom=-Infinity;
 for(const {part,top:inkTop,bottom:inkBottom} of row.parts){
  if(part===row.marker)continue;
  const caps=/[\p{Lu}\p{Lt}]/u.test(part.text);
  const probe=/\p{Script=Cyrillic}/u.test(part.text)?(caps?'Н':'х'):
   /\p{Script=Latin}/u.test(part.text)?(caps?'H':'x'):
   /\p{Script=Greek}/u.test(part.text)?(caps?'Η':'ν'):'';
  let bodyTop=inkTop,bodyBottom=Math.min(row.bottom,inkBottom);
  if(probe){
   const font=richTextFont(part.style),key=font+'\n'+probe;
   let m=cache.get(key);
   if(!m){
    c.font=font;c.letterSpacing='0px';
    m=c.measureText(probe);cache.set(key,m);
   }
   if(m.actualBoundingBoxAscent+m.actualBoundingBoxDescent>0){
    bodyTop=part.y-m.actualBoundingBoxAscent;
    bodyBottom=part.y+m.actualBoundingBoxDescent;
   }
  }
  top=Math.min(top,bodyTop);bottom=Math.max(bottom,bodyBottom);
 }
 return Number.isFinite(top)?{top,bottom}:{top:row.top,bottom:row.bottom};
}
function tf43Under(raw,e,f,d){
 if(f.type==='textBackdrop')return tf43Backdrop(e,f,d,raw);
 const out=fxCanvas(d),c=out.getContext('2d'),distance=clamp(Number(f.distance??12),0,160);
 const v=tf43Direction(f),dx=v.x*distance,dy=v.y*distance;
 const color=tm=>tf43Tint(raw,d,tm),a=clamp(Number(f.opacity??100)/100,0,1);
 if(f.type==='textGlow'){
  const tint=color(f.color),intensity=clamp(Number(f.intensity??55),0,100)/100;
  const radius=clamp(Number(f.radius??16),1,90);
  c.save();c.filter=`blur(${radius}px)`;c.globalAlpha=Math.min(1,intensity*1.5)*a;c.drawImage(tint,0,0);
  // The inner halo reinforces the actual glyph contours instead of the frame bounds.
  c.filter=`blur(${Math.max(1,radius*.32)}px)`;c.globalAlpha=intensity*.5*a;c.drawImage(tint,0,0);c.restore();
 }else if(f.type==='textEcho'){
  const tint=color(f.color);const steps=Math.max(2,Math.min(12,Math.ceil(distance/5)));
  for(let i=steps;i>=1;i--){c.globalAlpha=a*(.28+.65*(i/steps));c.drawImage(tint,dx*i/steps,dy*i/steps)}c.globalAlpha=1;
 }else if(f.type==='textCombine'){
  const tint=color(f.color),stroke=clamp(Number(f.thickness??3),0,30);
  c.globalAlpha=a;
  if(stroke>0){const n=16;for(let i=0;i<n;i++){const angle=i*Math.PI*2/n;c.drawImage(tint,dx+Math.cos(angle)*stroke,dy+Math.sin(angle)*stroke)}}
  c.drawImage(tint,dx,dy);c.globalAlpha=1;
 }else if(f.type==='textGlitch'){
  const first=color(f.color||'#ff00e6'),second=color(f.color2||'#00f0f0');
  c.globalAlpha=.88*a;c.drawImage(first,-dx/2,-dy/2);c.drawImage(second,dx/2,dy/2);c.globalAlpha=1;
 }
 fxLimitMask(c,raw,f,d);return out;
}

function fxComposeLayer(raw,e,d,regionSource=false){let current=raw,under=[];
 for(const f of e.effects||[]){if(f.enabled===false||!FX_TYPES[f.type])continue;
  if(f.type==='layerBlur'||(f.type==='gaussianBlur'&&(!e.isFxRegion||regionSource))){const modified=fxBlurBuffer(current,f.radius,d);current=fxMixed(current,modified,f,d)}
  else if(f.type==='pixelate'){const modified=fxPixelateBuffer(current,f,d);const mask=fxSelectionMask(f,d);if(mask){const mixed=fxCanvas(d),p=mixed.getContext('2d');p.drawImage(current,0,0);fxReplaceRegion(p,modified,mask,d);current=mixed}else current=modified}
  else if(f.type==='noise'){const modified=fxCanvas(d),p=modified.getContext('2d');p.drawImage(current,0,0);p.fillStyle=p.createPattern(fxNoisePattern(f),'repeat');p.globalCompositeOperation='source-atop';p.fillRect(0,0,d.width,d.height);p.globalCompositeOperation='source-over';current=fxMixed(current,modified,f,d)}
  else if(f.type==='texture'){const modified=fxTextureBuffer(current,f,d);current=fxMixed(current,modified,f,d)}
  else if(f.type==='innerShadow'){const sh=fxShadowBuffer(current,f,d,true),modified=fxCanvas(d),p=modified.getContext('2d');p.drawImage(current,0,0);p.drawImage(sh,0,0);current=fxMixed(current,modified,f,d)}
  else if(f.type==='dropShadow')under.push(fxShadowBuffer(current,f,d,false));
  else if(TEXT_FX_IDS.has(f.type))under.push(tf43Under(current,e,f,d));
 }
 return {current,under};
}
function fxBackgroundEffect(c,raw,e,d){
 const f=(e.effects||[]).find(f=>f.enabled!==false&&(['backgroundBlur','glass'].includes(f.type)||(e.isFxRegion&&f.type==='gaussianBlur')));
 if(!f)return null;
 // Paints backdrop *behind* layer, never on top of foreground with opaque coverage.
 const backdrop=fxCanvas(d),bc=backdrop.getContext('2d');bc.drawImage(c.canvas,0,0,d.width,d.height);
 const blurRadius=f.type==='glass'?3+clamp(f.frost??55,0,100)*.58:clamp(f.radius??25,0,300);
 const blurred=fxBlurBuffer(backdrop,blurRadius,d),alpha=fxRegionMask(raw,e,d),region=fxCanvas(d),p=region.getContext('2d');p.drawImage(blurred,0,0);fxClipLayer(p,alpha);fxLimitMask(p,alpha,f,d);c.drawImage(region,0,0);
 if(f.type==='glass'){
  // Stronger translucent tint plus refracted backdrop offsets and a clearly visible edge highlight.
  const gloss=fxCanvas(d),g=gloss.getContext('2d');
  const shift=Math.max(1,Math.round(clamp(f.refraction??55,0,100)*.085));
  g.globalAlpha=.28;
  g.drawImage(blurred,shift,-shift);g.globalAlpha=.18;g.drawImage(blurred,-shift,shift);g.globalAlpha=1;
  fxClipLayer(g,alpha);fxLimitMask(g,alpha,f,d);c.drawImage(gloss,0,0);
  const sheen=fxCanvas(d),sc=sheen.getContext('2d');sc.fillStyle=`rgba(230,240,255,${.10+clamp(f.light??65,0,100)*.002})`;sc.fillRect(0,0,d.width,d.height);fxClipLayer(sc,alpha);fxLimitMask(sc,alpha,f,d);c.drawImage(sheen,0,0);
  if(!e.isFxRegion){c.save();c.translate(e.x+e.w/2,e.y+e.h/2);c.rotate((e.rotation||0)*Math.PI/180);c.translate(-e.w/2,-e.h/2);
   pathFor(c,e);c.lineWidth=Math.max(2,Math.min(18,(f.depth??55)*.16));c.strokeStyle=`rgba(255,255,255,${.32+clamp(f.light??65,0,100)*.005})`;c.stroke();
   pathFor(c,e);c.lineWidth=Math.max(1,Math.min(7,(f.depth??55)*.05));c.strokeStyle=`rgba(36,50,78,${.10+clamp(f.depth??55,0,100)*.002})`;c.stroke();
   const dispers=clamp(f.dispersion??18,0,100)/100;
   if(dispers>0){const shift=dispers*5;c.lineWidth=Math.max(1,(f.depth??55)*.03);
    c.save();c.translate(-shift,0);pathFor(c,e);c.strokeStyle=`rgba(245,54,110,${.36*dispers})`;c.stroke();c.restore();
    c.save();c.translate(shift,0);pathFor(c,e);c.strokeStyle=`rgba(38,200,255,${.36*dispers})`;c.stroke();c.restore();}
   c.restore()}
 }
 return f;
}
const blurPreviews=createPreviewSurfaces(mobileMediaQuery.matches?28*1024**2:80*1024**2);
const inactiveBlurPreviews=createPreviewSurfaces(mobileMediaQuery.matches?8*1024**2:16*1024**2);
function releaseBlurPreviews(){blurPreviews.clear();inactiveBlurPreviews.clear()}
let blurPreviewDocument;
function paintBlurPreview(c,e,d,list,scope){
 const effect=list[0];
 if(list.length!==1||!['layerBlur','gaussianBlur'].includes(effect.type)||effect.maskSrc||
    e.layerMaskSrc||e.isFxRegion||e.clipped||e.erasePaths?.length||e.inkTool||
    !['circle','rect'].includes(e.type)||!['solid','gradient','none'].includes(e.fillType??'solid')||
    e.blendMode&&e.blendMode!=='source-over'&&!BLEND_OPTIONS.some(([mode])=>mode===e.blendMode))return false;
 const radius=clamp(Number(effect.radius)||0,0,300),ratio=fxBlurRatio(radius);
 if(radius<.05)return false;
 const width=Math.ceil(d.width/ratio),height=Math.ceil(d.height/ratio);
 const sx=width/d.width,sy=height/d.height;
 const bounds=boundsOf(e);
 // Include the complete finite blur kernel, antialiasing and the stroke miter.
 // The crop is aligned to the original document's blur sampling grid.
 const pad=radius*5+Math.max(0,Number(e.strokeWidth)||0)*8+ratio*4;
 const left=Math.max(0,Math.floor((bounds.x-pad)*sx)),top=Math.max(0,Math.floor((bounds.y-pad)*sy));
 const right=Math.min(width,Math.ceil((bounds.right+pad)*sx)),bottom=Math.min(height,Math.ceil((bounds.bottom+pad)*sy));
 const w=right-left,h=bottom-top;
 if(!Number.isFinite(w)||!Number.isFinite(h)||w<=0||h<=0||w*h>8000000)return false;
 // Only fields consumed by transformLayer, pathFor and paintShape belong
 // here. A solid shape can retain an unrelated original image or exchange metadata.
 const signature=JSON.stringify([
  d.width,d.height,radius,e.type,e.x,e.y,e.w,e.h,e.rotation,e.opacity,e.visible,e.flipX,e.flipY,e.corner,e.quadraticCorners,
  e.fillType,e.fill,e.fillOpacity,e.fill2,e.fillAlpha1,e.fillAlpha2,e.gradientMode,e.gradientAngle,e.gradientStops,e.gradientStart,e.gradientEnd,
  e.stroke,e.strokeWidth,e.strokeOpacity,e.strokeStyle,e.strokeCap,e.strokeJoin,e.strokeDashProfile,
 ]);
 const activeScope=app.doc?.slides?.[app.doc.activeSlideIndex]?.id||app.doc?.id;
 const cache=scope===activeScope?blurPreviews:inactiveBlurPreviews;
 const surface=cache.read(JSON.stringify([scope,e.id]),signature,()=>{
  const base=fxCanvas({width:w,height:h}),source=base.getContext('2d');
  // Export uses the original document-pixel pass with its exact sampling.
  source.setTransform(sx,0,0,sy,-left,-top);
  paintElement(source,e);
  const target=fxCanvas({width:w,height:h}),filter=target.getContext('2d');
  filter.filter=`blur(${radius/ratio}px)`;
  filter.drawImage(base,0,0);
  base.width=base.height=0;
  return target;
 });
 c.save();c.imageSmoothingQuality='high';c.drawImage(surface,left/sx,top/sy,w/sx,h/sy);c.restore();
 return true;
}
function paintWithEffects(c,e,d,previewScope){if(e.layerMaskSrc&&!maskAlphaCanvas(e,d))return;const list=(e.effects||[]).filter(f=>f.enabled!==false&&FX_TYPES[f.type]);if(!list.length){paintMaskedBase(c,e,d);return}
 if(previewScope&&paintBlurPreview(c,e,d,list,previewScope))return;
 const raw=fxCanvas(d),p=raw.getContext('2d');
 if(e.isFxRegion&&list.some(f=>f.type==='pixelate')){
  const area=maskAlphaCanvas(e,d);if(!area)return;
  // Read the uncut composition; selection coverage is applied once, after the stack.
  p.drawImage(c.canvas,0,0,d.width,d.height);
  const layer={...e,effects:list.map(f=>f.maskSrc===e.layerMaskSrc?{...f,maskSrc:null}:f)};
  const background=layer.effects.filter(f=>['backgroundBlur','glass'].includes(f.type));
  if(background.length){const shape=fxCanvas(d),g=shape.getContext('2d');g.drawImage(raw,0,0);fxClipLayer(g,area);fxBackgroundEffect(p,shape,{...layer,isFxRegion:false,effects:background},d)}
  const {current,under}=fxComposeLayer(raw,layer,d,true);
  let result=current;if(under.length){result=fxCanvas(d);const r=result.getContext('2d');for(const sh of under)r.drawImage(sh,0,0);r.drawImage(current,0,0)}
  fxReplaceRegion(c,result,area,d);return;
 }
 if(e.isFxRegion){p.drawImage(c.canvas,0,0,d.width,d.height);const area=layerMasks.read(e.layerMaskSrc,d).canvas;if(!area)return;{p.globalCompositeOperation='destination-in';p.drawImage(area,0,0,d.width,d.height);p.globalCompositeOperation='source-over'}}
 else paintMaskedBase(p,e,d);
 const {current,under}=fxComposeLayer(raw,e,d);
 const backdropEffect=fxBackgroundEffect(c,raw,e,d);
 for(const sh of under)c.drawImage(sh,0,0);
 if(!e.isFxRegion||list.some(f=>!['backgroundBlur','glass','gaussianBlur'].includes(f.type))){
  c.save();if(backdropEffect)c.globalAlpha=clamp(backdropEffect.surfaceOpacity??(backdropEffect.type==='glass'?18:30),0,100)/100;
  c.drawImage(current,0,0);c.restore();
 }
}


function bindFxEvents(root){
 for(const type of ['keydown','keyup'])root.addEventListener(type,ev=>{
  if(['Enter',' '].includes(ev.key)&&ev.target.closest('[data-fx-open],[data-fx-menu],[data-fx-toggle],[data-fx-remove],#fxChooser button,#fxMenu button,#fxPopover button'))ev.stopPropagation();
 });
 root.addEventListener('click',ev=>{
 const b=ev.target.closest('[data-fx-show],[data-fx-add],[data-fx-remove],[data-fx-toggle],[data-fx-open],[data-fx-menu],[data-fx-move]');if(!b||b.disabled)return;ev.stopPropagation();ev.preventDefault();
 if(b.hasAttribute('data-fx-show')){fxShowChooser(b.hasAttribute('data-fx-region'));return}
 if(b.dataset.fxAdd){fxAdd(b.dataset.fxAdd);return}
 if(b.dataset.fxOpen){fxOpenPopover(b.dataset.fxOpen);return}
 if(b.dataset.fxMenu){fxOpenMenu(b.dataset.fxMenu);return}
 const id=b.dataset.fxRemove||b.dataset.fxToggle||b.dataset.fxMove,e=fxTarget(),list=e?.effects||[],idx=list.findIndex(f=>f.id===id);if(idx<0)return;
 fxCloseMenu();
 if(b.dataset.fxRemove){if(fxPopoverState?.effectId===id)fxClosePopover();list.splice(idx,1)}
 else if(b.dataset.fxToggle)list[idx].enabled=!list[idx].enabled;
 else if(b.dataset.fxMove){const next=clamp(idx+Number(b.dataset.dir),0,list.length-1);if(next===idx)return;[list[idx],list[next]]=[list[next],list[idx]]}
 commit();refreshInspector();fxSyncSurfaces();
 });
 root.addEventListener('input',ev=>fxUpdateField(ev.target,false));
 root.addEventListener('change',ev=>fxUpdateField(ev.target,true));
}
for(const root of [$('#inspector'),$('#fxPopover'),$('#fxMenu'),$('#fxChooser')])bindFxEvents(root);
function openSelectedRegionEffects(){
 if(!app.pixelSelection){toast('Сначала выдели область');return}
 const request={documentId:app.doc.id,historyIndex:app.historyIndex,maskSrc:app.pixelSelection.mask.toDataURL('image/png')};
 app.pendingRegionEffects=request;
 if(mobileV36Small()){
  mobileV36Open('effects',true);
 }else{
  refreshInspector();showInspector('effects');
  fxShowChooser(true);
 }
}
$('#fxFromSelection').addEventListener('click',ev=>{ev.preventDefault();ev.stopPropagation();openSelectedRegionEffects()});

function paintStack(c,d,previewScope){
 let off=null,mask=null,offc=null,maskc=null;
 for(const e of d.elements){if(!isLayerVisible(e,d))continue;
  c.save();c.globalCompositeOperation=e.blendMode||'source-over';
  const base=e.clipped?findClipBase(d,e):null;
  if(base){
   if(!off){off=document.createElement('canvas');mask=document.createElement('canvas');off.width=mask.width=d.width;off.height=mask.height=d.height;offc=off.getContext('2d');maskc=mask.getContext('2d')}
   offc.setTransform(1,0,0,1,0,0);offc.clearRect(0,0,d.width,d.height);offc.globalCompositeOperation='source-over';offc.globalAlpha=1;paintWithEffects(offc,e,d);
   maskc.setTransform(1,0,0,1,0,0);maskc.clearRect(0,0,d.width,d.height);maskc.globalCompositeOperation='source-over';maskc.globalAlpha=1;if(isLayerVisible(base,d))paintMaskedBase(maskc,base,d);
   offc.globalCompositeOperation='destination-in';offc.globalAlpha=1;offc.drawImage(mask,0,0);offc.globalCompositeOperation='source-over';
   c.drawImage(off,0,0);
  }else paintWithEffects(c,e,d,previewScope);
  c.restore();
 }
}
const selectionNames={rect:'Прямоугольник',ellipse:'Эллипс',lasso:'Лассо',polygon:'Прямолинейное лассо',magic:'Волшебная палочка'};
function selectionPath(c,shape){
 if(!shape)return;
 if(shape.kind==='rect'){const r=shape.rect;c.rect(r.x,r.y,r.w,r.h)}
 else if(shape.kind==='ellipse'){const r=shape.rect;c.ellipse(r.x+r.w/2,r.y+r.h/2,Math.max(.5,r.w/2),Math.max(.5,r.h/2),0,0,Math.PI*2)}
 else if((shape.kind==='lasso'||shape.kind==='polygon')&&shape.points?.length){c.moveTo(shape.points[0].x,shape.points[0].y);for(const pt of shape.points.slice(1))c.lineTo(pt.x,pt.y);c.closePath()}
}
function shapeFromDrag(dr){const a=dr.start,p=dr.current||a;let b=p;
 if((app.marqueeKind==='rect'||app.marqueeKind==='ellipse')&&dr.constrain){const side=Math.max(Math.abs(p.x-a.x),Math.abs(p.y-a.y));b={x:a.x+Math.sign(p.x-a.x||1)*side,y:a.y+Math.sign(p.y-a.y||1)*side}}
 return {kind:app.marqueeKind,rect:{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)},points:dr.points};}
function makeSelectionCanvas(shape){const t=document.createElement('canvas');t.width=app.doc.width;t.height=app.doc.height;const g=t.getContext('2d');g.fillStyle='#fff';g.beginPath();selectionPath(g,shape);g.fill();return t}

// All selection kinds use the same 8-bit, document-sized mask. Bitmap selection is not a layer.
function encodeSelectionForHistory(){const v=app.pixelSelection;if(!v||!app.doc)return null;const bytes=new Uint8Array(Math.ceil(v.data.length/8));for(let i=0;i<v.data.length;i++)if(v.data[i])bytes[i>>3]|=1<<(i&7);let base64='';for(let i=0;i<bytes.length;i+=16384){base64+=String.fromCharCode(...bytes.subarray(i,i+16384))}return {width:app.doc.width,height:app.doc.height,slide:app.doc.type==='card'?app.doc.activeSlideIndex:0,bits:btoa(base64)};}
function restoreSelectionFromHistory(state){app.pixelSelection=null;app.pixelDraft=null;app.polyDraft=null;app.selectionTargetId=null;
 if(!state||state.width!==app.doc.width||state.height!==app.doc.height||(state.slide||0)!==(app.doc.activeSlideIndex||0)){updateSelectionToolbar();return}
 try{const packed=atob(state.bits),bits=new Uint8Array(state.width*state.height);for(let i=0;i<bits.length;i++)bits[i]=((packed.charCodeAt(i>>3)>>(i&7))&1)?255:0;selectionSet(bits)}catch(err){console.warn('Не удалось восстановить выделение',err);app.pixelSelection=null}updateSelectionToolbar();}
function selectionBoundsFromBits(bits,w,h){let minX=w,minY=h,maxX=-1,maxY=-1,count=0;
 for(let y=0;y<h;y++){const off=y*w;for(let x=0;x<w;x++){if(!bits[off+x])continue;count++;if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y}}
 return count?{x:minX,y:minY,w:maxX-minX+1,h:maxY-minY+1,count}:null;
}
function selectionBitsFromCanvas(mask){const {width:w,height:h}=mask,rgba=mask.getContext('2d',{willReadFrequently:true}).getImageData(0,0,w,h).data,bits=new Uint8Array(w*h);for(let i=0;i<bits.length;i++)bits[i]=rgba[i*4+3]>=128?255:0;return bits}
function canvasFromSelectionBits(bits,w,h){const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;const c=canvas.getContext('2d');const id=c.createImageData(w,h);for(let i=0;i<bits.length;i++)if(bits[i]){let n=i*4;id.data[n]=id.data[n+1]=id.data[n+2]=id.data[n+3]=255}c.putImageData(id,0,0);return canvas}
function selectionEdges(bits,w,h,max=14000){const edge=[];const stride=w*h>1700000?3:2;for(let y=0;y<h;y+=stride)for(let x=0;x<w;x+=stride){const i=y*w+x;if(!bits[i])continue;if(!x||!y||x===w-1||y===h-1||!bits[i-1]||!bits[i+1]||!bits[i-w]||!bits[i+w]){edge.push({x,y});if(edge.length>=max)return edge}}return edge}
function selectionSet(bits,point=null){const w=app.doc.width,h=app.doc.height,bounds=selectionBoundsFromBits(bits,w,h);if(!bounds){app.pixelSelection=null;updateSelectionToolbar();paint();return}
 const mask=canvasFromSelectionBits(bits,w,h);app.pixelSelection={shape:{kind:'mask'},data:bits,mask,bounds,edge:selectionEdges(bits,w,h)};if(point)app.selectionTargetId=active()?.id||hitElement(point)?.id||null;updateSelectionToolbar();paint();}
function selectionCombine(incoming,mode,point=null,label=null){const prev=app.pixelSelection?.data;if(mode==='subtract'&&!prev)return;if(mode==='replace'||!prev||prev.length!==incoming.length){selectionSet(incoming,point);commit(label||'Выделение области');return}const output=new Uint8Array(incoming.length);for(let i=0;i<output.length;i++)output[i]=mode==='add'?(prev[i]|incoming[i]):(prev[i]&&!incoming[i]?255:0);selectionSet(output,point);commit(label||(mode==='add'?'Добавление к выделению':'Вычитание из выделения'))}
function selectionModeFromEvent(ev){return ev.altKey?'subtract':ev.shiftKey?'add':'replace'}
function finishPixelSelection(dr){const shape=shapeFromDrag(dr);if(shape.kind!=='lasso'&&(shape.rect.w<2||shape.rect.h<2))return;if(shape.kind==='lasso'&&shape.points.length<3)return;
 selectionCombine(selectionBitsFromCanvas(makeSelectionCanvas(shape)),dr.mode||'replace',dr.start,dr.mode==='add'?'Добавление к выделению':dr.mode==='subtract'?'Вычитание из выделения':'Выделение области');toast(dr.mode==='add'?'Область добавлена к выделению':dr.mode==='subtract'?'Область вычтена из выделения':'Область выделена');}
function clearPixelSelection(){const changed=!!app.pixelSelection;app.pixelSelection=null;app.pixelDraft=null;app.polyDraft=null;updateSelectionToolbar();if(changed)commit('Снятие выделения');else paint()}
function updateSelectionToolbar(){const t=$('#selectionToolbar');if(!t)return;t.classList.toggle('hidden',mobileV36Small()?(!app.marqueeTool||app.mobileSelectionMenuDismissed):(!app.marqueeTool&&!app.pixelSelection));$('#selectionKindLabel').textContent=selectionNames[app.marqueeKind];$('#maskFromSelection').disabled=!app.pixelSelection;$('#fxFromSelection').disabled=!app.pixelSelection;$('#magicToleranceControls').classList.toggle('hidden',app.marqueeKind!=='magic'||!app.marqueeTool);$('#selectionHint').textContent=app.altDown?'− Вычесть':(app.shiftSelectionDown?'+ Добавить':'Shift + / Alt −')}
function selectionHandleAt(p){const b=app.pixelSelection?.bounds;if(!b)return null;const pad=9/app.zoom;for(const [id,x,y] of [['nw',b.x,b.y],['n',b.x+b.w/2,b.y],['ne',b.x+b.w,b.y],['e',b.x+b.w,b.y+b.h/2],['se',b.x+b.w,b.y+b.h],['s',b.x+b.w/2,b.y+b.h],['sw',b.x,b.y+b.h],['w',b.x,b.y+b.h/2]]){if(Math.abs(p.x-x)<pad&&Math.abs(p.y-y)<pad)return id}return null}
function selectionContains(p){const v=app.pixelSelection,b=v?.bounds;if(!b||p.x<b.x||p.y<b.y||p.x>=b.x+b.w||p.y>=b.y+b.h)return false;let x=Math.floor(p.x),y=Math.floor(p.y);return !!v.data[y*app.doc.width+x]}
function transformedSelectionBounds(dr,p){const b=dr.origBounds,dx=p.x-dr.start.x,dy=p.y-dr.start.y;if(dr.type==='selectionMove')return{x:Math.round(b.x+dx),y:Math.round(b.y+dy),w:b.w,h:b.h};let left=b.x,top=b.y,right=b.x+b.w,bottom=b.y+b.h,k=dr.handle;
 if(k.includes('w'))left=Math.min(right-2,left+dx);if(k.includes('e'))right=Math.max(left+2,right+dx);if(k.includes('n'))top=Math.min(bottom-2,top+dy);if(k.includes('s'))bottom=Math.max(top+2,bottom+dy);
 return{x:Math.round(left),y:Math.round(top),w:Math.round(right-left),h:Math.round(bottom-top)};}
function selectionApplyTransform(dr){const b=dr.origBounds,target=dr.previewBounds||b;if(target.x===b.x&&target.y===b.y&&target.w===b.w&&target.h===b.h)return;
 const tmp=document.createElement('canvas');tmp.width=app.doc.width;tmp.height=app.doc.height;const context=tmp.getContext('2d');context.imageSmoothingEnabled=false;context.drawImage(dr.origMask,b.x,b.y,b.w,b.h,target.x,target.y,target.w,target.h);selectionSet(selectionBitsFromCanvas(tmp));commit('Трансформация выделения');}
function drawPixelSelectionOverlay(c){const sel=app.pixelSelection,dr=app.drag,preview=dr&&(dr.type==='selectionMove'||dr.type==='selectionResize')?dr:null,draft=dr?.type==='pixelSelect'?shapeFromDrag(dr):null,z=1/app.zoom;
 if(sel){const b=preview?.previewBounds||sel.bounds;c.save();if(preview){c.globalAlpha=.19;c.drawImage(preview.origMask,sel.bounds.x,sel.bounds.y,sel.bounds.w,sel.bounds.h,b.x,b.y,b.w,b.h);c.globalAlpha=1;}else{c.globalAlpha=.14;c.drawImage(sel.mask,0,0);c.globalAlpha=1;}
 if(!preview&&sel.edge?.length){c.fillStyle='#fdfbff';for(const p of sel.edge)c.fillRect(p.x,p.y,Math.max(1,z),Math.max(1,z));}
 c.lineWidth=1.5*z;c.setLineDash([6*z,4*z]);c.strokeStyle='#ad94ff';c.strokeRect(b.x,b.y,b.w,b.h);c.setLineDash([]);c.fillStyle='#fff';c.strokeStyle=uiChromeColor('accent');c.lineWidth=1.2*z;
 for(const [x,y] of [[b.x,b.y],[b.x+b.w/2,b.y],[b.x+b.w,b.y],[b.x+b.w,b.y+b.h/2],[b.x+b.w,b.y+b.h],[b.x+b.w/2,b.y+b.h],[b.x,b.y+b.h],[b.x,b.y+b.h/2]]){c.fillRect(x-4*z,y-4*z,8*z,8*z);c.strokeRect(x-4*z,y-4*z,8*z,8*z)}c.restore()}
 drawPolygonDraft(c);if(draft){c.save();c.lineWidth=1.5*z;c.strokeStyle='#a78bff';c.fillStyle='rgba(120,92,240,.16)';c.setLineDash([5*z,4*z]);c.beginPath();selectionPath(c,draft);c.fill();c.stroke();c.restore()}
}
function makeMagicSelection(p,mode='replace'){
 const d=app.doc,w=d.width,h=d.height,pointX=Math.floor(p.x),pointY=Math.floor(p.y);if(pointX<0||pointY<0||pointX>=w||pointY>=h)return;
 const t=document.createElement('canvas');t.width=w;t.height=h;const c=t.getContext('2d',{willReadFrequently:true});paintDocument(c,d,false);
 let imageData;try{imageData=c.getImageData(0,0,w,h)}catch(e){toast('Недоступен анализ пикселей');return}
 const px=imageData.data,seed=(pointY*w+pointX)*4,target=px.slice(seed,seed+4),tol=app.magicTolerance??32;
 // Maximum per-channel distance is 255, so 0 means an exact match and 255 includes any RGB color.
 const check=i=>{const k=i*4;return Math.max(Math.abs(px[k]-target[0]),Math.abs(px[k+1]-target[1]),Math.abs(px[k+2]-target[2]),Math.abs(px[k+3]-target[3]))<=tol};
 const bits=new Uint8Array(w*h),contiguous=$('#magicContiguous').checked;
 if(contiguous){const seen=new Uint8Array(w*h),queue=new Int32Array(w*h);let head=0,tail=0,at=pointY*w+pointX;queue[tail++]=at;seen[at]=1;
 while(head<tail){const i=queue[head++];bits[i]=255;const x=i%w,y=(i/w)|0;for(const v of [x>0?i-1:-1,x<w-1?i+1:-1,y>0?i-w:-1,y<h-1?i+w:-1])if(v>=0&&!seen[v]){seen[v]=1;if(check(v))queue[tail++]=v}}
 }else for(let i=0;i<w*h;i++)if(check(i))bits[i]=255;
 selectionCombine(bits,mode,p,mode==='add'?'Добавление к выделению':mode==='subtract'?'Вычитание из выделения':'Выделение волшебной палочкой');toast('Волшебная палочка · допуск '+tol);
}
function setMagicTolerance(v){const value=Math.round(Math.max(0,Math.min(255,Number(v)||0)));app.magicTolerance=value;for(const el of ['magicTolerance','magicToleranceSlider','magicToleranceNumber','magicToleranceMenuSlider']){const inp=$('#'+el);if(inp&&inp.value!==String(value))inp.value=String(value)}}
for(const id of ['magicTolerance','magicToleranceSlider','magicToleranceNumber','magicToleranceMenuSlider'])$('#'+id)?.addEventListener('input',ev=>setMagicTolerance(ev.target.value));
function applySelectionMask(){if(!app.pixelSelection){toast('Сначала выдели область');return}
 const e=active()||app.doc.elements.find(x=>x.id===app.selectionTargetId);
 if(!e){toast('Выбери слой в левой панели, затем нажми «Маска слоя»');return}
 if(isLayerLocked(e))return rejectLocked();
 e.layerMaskSrc=app.pixelSelection.mask.toDataURL('image/png');commit();refreshLayers();refreshInspector();paint();toast('Область применена как маска к слою «'+e.name+'»');
}

const selectionResizeCursors={nw:'nwse-resize',se:'nwse-resize',ne:'nesw-resize',sw:'nesw-resize',n:'ns-resize',s:'ns-resize',e:'ew-resize',w:'ew-resize'};
function selectionModifierCursor(ev={}){const sym=ev.altKey?'−':ev.shiftKey?'+':'';if(!sym)return 'crosshair';const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><path d="M10 1v20M1 11h20" stroke="#11101b" stroke-width="3"/><path d="M10 1v20M1 11h20" stroke="white" stroke-width="1.5"/><rect x="17" y="16" width="14" height="14" rx="3" fill="#32244d" stroke="white"/><text x="24" y="27" text-anchor="middle" fill="white" font-size="15" font-family="Arial">${sym}</text></svg>`;return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 10 11, crosshair`}
function updateSelectionCursor(ev={}){if(!app.marqueeTool)return;const p=app.mouseDoc,mod=!!(ev.shiftKey||ev.altKey);const handle=p&&!mod&&!app.polyDraft&&app.marqueeKind!=='magic'?selectionHandleAt(p):null;
 const close=app.polyDraft&&app.polyDraft.points.length>=3&&p&&Math.hypot(p.x-app.polyDraft.points[0].x,p.y-app.polyDraft.points[0].y)<=11/app.zoom;
 canvas.style.cursor=handle?selectionResizeCursors[handle]:(!mod&&p&&selectionContains(p)&&!app.polyDraft?'move':close?'pointer':selectionModifierCursor(ev));}
function updateSelectionConstraint(ev){const dr=app.drag;if(dr?.type==='pixelSelect'&&['rect','ellipse'].includes(app.marqueeKind)){if(dr.shiftAddedAtStart&&!ev.shiftKey)dr.shiftWasReleased=true;dr.constrain=!!(ev.shiftKey&&(!dr.shiftAddedAtStart||dr.shiftWasReleased));paint()}}
for(const kind of ['keydown','keyup'])window.addEventListener(kind,ev=>{if(!app.marqueeTool||!editorKey(ev)||ownsInput(ev.target))return;if(ev.key==='Shift'||ev.key==='Alt'){app.shiftSelectionDown=ev.shiftKey;app.altDown=ev.altKey;updateSelectionConstraint(ev);updateSelectionCursor(ev);updateSelectionToolbar()}},true);
function finishPolygonSelection(){const draft=app.polyDraft;if(!draft)return;if(draft.points.length>=3){const shape={kind:'polygon',points:draft.points,rect:{x:0,y:0,w:0,h:0}};app.polyDraft=null;selectionCombine(selectionBitsFromCanvas(makeSelectionCanvas(shape)),draft.mode,draft.points[0],draft.mode==='add'?'Добавление к выделению':draft.mode==='subtract'?'Вычитание из выделения':'Выделение прямолинейным лассо');toast('Контур прямолинейного лассо замкнут')}else{app.polyDraft=null;paint()}updateSelectionCursor();}
function polygonPointerDown(ev,p){let draft=app.polyDraft;if(!draft){draft={points:[{x:p.x,y:p.y}],cursor:p,mode:selectionModeFromEvent(ev)};if(draft.mode==='add'&&!app.pixelSelection)draft.mode='replace';app.polyDraft=draft;paint();return}
 const first=draft.points[0];if(draft.points.length>=3&&Math.hypot(p.x-first.x,p.y-first.y)<=11/app.zoom){finishPolygonSelection();return}const last=draft.points.at(-1);if(Math.hypot(p.x-last.x,p.y-last.y)>1/app.zoom)draft.points.push({x:p.x,y:p.y});draft.cursor=p;paint()}
function drawPolygonDraft(c){const dr=app.polyDraft;if(!dr?.points.length)return;const z=1/app.zoom;const pts=dr.points;c.save();c.strokeStyle='#d8cbff';c.fillStyle='#ffffff';c.lineWidth=1.6*z;c.setLineDash([6*z,4*z]);c.beginPath();c.moveTo(pts[0].x,pts[0].y);for(const p of pts.slice(1))c.lineTo(p.x,p.y);if(dr.cursor)c.lineTo(dr.cursor.x,dr.cursor.y);c.stroke();c.setLineDash([]);for(const p of pts){c.beginPath();c.arc(p.x,p.y,3.6*z,0,Math.PI*2);c.fill();c.stroke()};if(pts.length>=3&&dr.cursor&&Math.hypot(dr.cursor.x-pts[0].x,dr.cursor.y-pts[0].y)<11*z){c.strokeStyle='#6decba';c.beginPath();c.arc(pts[0].x,pts[0].y,9*z,0,Math.PI*2);c.stroke()}c.restore()}

function setSelectionKind(kind){if(!['rect','ellipse','lasso','polygon','magic'].includes(kind))return;app.polyDraft=null;app.marqueeKind=kind;setMarqueeMode(true);$('#selectionMenu').classList.add('hidden');syncMobileOverlayState();updateSelectionToolbar()}
$('#selectKindBtn').onclick=()=>{const m=$('#selectionMenu');const open=m.classList.contains('hidden');if(open)openToolPopover('selection');m.classList.toggle('hidden',!open)};
$('#dockMarquee').addEventListener('contextmenu',ev=>{ev.preventDefault();setMarqueeMode(true);openToolPopover('selection');$('#selectionMenu').classList.remove('hidden')});
$('#selectionMenu').addEventListener('click',ev=>{const b=ev.target.closest('[data-select-kind]');if(b)setSelectionKind(b.dataset.selectKind)});
$('#maskFromSelection').onclick=applySelectionMask;$('#clearPixelSelection').onclick=clearPixelSelection;

function paintDocument(c,d,withSelection=false,previewScope=null){const model=d;
 if(withSelection&&app.scrub?.doc===model&&app.scrub.preview){
  const {layer,preview,previewElements}=app.scrub;
  d={...model,elements:previewElements?model.elements.map(e=>previewElements.find(p=>p.id===e.id)||e):model.elements.map(e=>e===layer?preview:e)};
 }
 if(withSelection&&app.desktopGeometryPreview?.doc===model&&app.desktopGeometryPreview.selection===app.selectedIds){const elements=app.desktopGeometryPreview.elements;d={...model,elements:model.elements.map(e=>elements.find(p=>p.id===e.id)||e)}}
 d=boundaryRenderDoc(d);
 if(!pngRendering)for(const e of d.elements)if(e.type==='text'){
  if(isSystemFont(e.fontFamily))void prepareSystemFace(e.fontFamily,e.fontWeight,e.fontStyle,withSelection);
  for(const run of e.textRuns||[])if(isSystemFont(run.style?.fontFamily)||isSystemFont(e.fontFamily)&&!run.style?.fontFamily){
   const style=resolveRichTextStyle(e,run.style);
   void prepareSystemFace(style.fontFamily,style.fontWeight,style.fontStyle,withSelection);
  }
 }
 if(withSelection){
  if(blurPreviewDocument!==model.id){releaseBlurPreviews();blurPreviewDocument=model.id}
  previewScope=model.slides?.[model.activeSlideIndex]?.id||model.id;
 }
 const stylePanel=listPanel??underlinePanel;
 if(withSelection&&stylePanel?.doc===model&&!stylePanel.session&&stylePanel.draft){
  const {element,draft}=stylePanel;
  d={...d,elements:d.elements.map(e=>e.id===element.id?draft:e)};
 }
 const mobilePaintPreview=withSelection&&model===app.doc?mobileTextPaint.preview():null;
 const showFormattedText=withSelection&&app.editingId&&$('#inlineText').classList.contains('mp-paint-projection');
 if(mobilePaintPreview)d={...d,elements:d.elements.map(e=>e.id===mobilePaintPreview.id?mobilePaintPreview:e)};
 const stack=withSelection&&app.editingId&&!showFormattedText?{...d,elements:d.elements.filter(e=>e.id!==app.editingId||e.textMode==='boundary')}:d;maskRenderDocuments.set(stack,model);c.save();
 // Regional pixelation must sample native document pixels, even in a scaled preview.
 const t=c.getTransform(),nativeRegion=(t.a!==1||t.d!==1||t.b!==0||t.c!==0)&&stack.elements.some(e=>e.isFxRegion&&isLayerVisible(e,stack)&&(e.effects||[]).some(f=>f.type==='pixelate'&&f.enabled!==false));
 if(nativeRegion){const native=fxCanvas(d);paintDocument(native.getContext('2d'),stack,false,previewScope);c.drawImage(native,0,0)}
 else{paintCardBackground(c,d);paintStack(c,stack,previewScope)}if(withSelection){drawSavedGuides(c);drawGuideEdgeMeasurements(c);drawGuides(c);drawPixelSelectionOverlay(c);
const chosen=app.marqueeTool?[]:picked().map(e=>d.elements.find(x=>x.id===e.id)||e).filter(e=>!e.isFxRegion&&isLayerVisible(e));if(chosen.length===1){const e=chosen[0],z=1/app.zoom;c.save();c.translate(e.x+e.w/2,e.y+e.h/2);c.rotate((e.rotation||0)*Math.PI/180);c.translate(-e.w/2,-e.h/2);c.lineWidth=2*z;c.strokeStyle=app.cropMode?'#f5934c':uiChromeColor('accent');c.strokeRect(0,0,e.w,e.h);if(!isLayerLocked(e)&&!app.cropMode&&app.penEditId!==e.id){for(const [key,x,y] of handleCoords(e))drawHandle(c,x,y,key.length===2?9:7);for(const [hx,hy,ex,ey] of rotateHandles(e)){c.beginPath();c.moveTo(hx,hy);c.lineTo(ex,ey);c.stroke();c.beginPath();c.arc(ex,ey,6*z,0,Math.PI*2);c.fillStyle='white';c.fill();c.stroke()}}c.restore();drawGradientOverlay(c,e);if(e.type==='text'&&e.textMode==='path')drawTextPathControls(c,e)}else if(chosen.length>1){const b=selectionBounds(chosen),z=1/app.zoom;c.save();c.strokeStyle=uiChromeColor('accent');c.lineWidth=2*z;c.strokeRect(b.x,b.y,b.right-b.x,b.bottom-b.y);if(chosen.some(e=>!isLayerLocked(e)))for(const [x,y] of [[b.x,b.y],[b.right,b.y],[b.right,b.bottom],[b.x,b.bottom]])drawHandle(c,x,y);c.restore()}drawMeasurements(c);drawMobileNudgeMeasurements(c);penOverlay(c);drawTextPathDraft(c)}c.restore()}
function paint(){if(!app.doc)return;if(app.inkTool)inkMoveCursor(lastInkPointer);ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);const ratio=app.renderScale||1;ctx.setTransform(app.zoom*ratio,0,0,app.zoom*ratio,0,0);paintDocument(ctx,app.doc,true);if(app.drag?.type==='newText'){const a=app.drag.start,b=app.drag.current||a;ctx.save();ctx.lineWidth=1/app.zoom;ctx.setLineDash([5/app.zoom,3/app.zoom]);ctx.strokeStyle='#ab8aff';ctx.fillStyle='#9a73ee22';ctx.fillRect(Math.min(a.x,b.x),Math.min(a.y,b.y),Math.abs(a.x-b.x),Math.abs(a.y-b.y));ctx.strokeRect(Math.min(a.x,b.x),Math.min(a.y,b.y),Math.abs(a.x-b.x),Math.abs(a.y-b.y));ctx.restore()}scheduleInkPreview();ctx.restore();paintCropPreview();updateQuickBubble()}
// Keep the edge-to-edge nudge strip anchored to the mobile dock. If it would
// overlap the selection's floating actions, reposition the bubble instead.
function mobileNudgeAvoidBubble(bubble){
 const panel=$('#mobileNudge');
 if(!panel||panel.classList.contains('hidden'))return;
 const a=bubble.getBoundingClientRect(),b=panel.getBoundingClientRect(),gap=8;
 if(a.right+gap<=b.left||b.right+gap<=a.left||a.bottom+gap<=b.top||b.bottom+gap<=a.top)return;
 const stage=$('#stageScroller').getBoundingClientRect(),vv=window.visualViewport;
 const minTop=Math.max(stage.top,vv?.offsetTop||0)+gap;
 const above=b.top-a.height-gap;
 if(above>=minTop)bubble.style.top=above+'px';
 else bubble.classList.add('hidden'); // The strip is stable on narrow viewports.
}
// Hide floating actions while a finger/stylus/mouse is working on the mobile
// canvas. Tracking pointer IDs handles ordinary drags and multi-touch without
// changing document selection, drag ownership or undo history.
const quickBubbleCanvasPointers=new Set();
function updateQuickBubble(){mobileNudgeSync();const bubble=$('#quickBubble');if(!bubble)return;
 if(!app.doc||homeVisible()||$('#app').classList.contains('hidden')){bubble.classList.add('hidden');return}
 const selected=picked();const onMobile=mobileV36Small();
 const show=onMobile&&!app.inkTool&&!app.penTool&&!quickBubbleCanvasPointers.size&&!app.mobileLayersOpen&&selected.length>0&&!app.cropMode&&!app.editingId&&!$('#stageScroller').classList.contains('drag-over');
 bubble.classList.toggle('hidden',!show);if(!show)return;
 bubble.querySelector('[data-quick="edit"]').classList.toggle('hidden',active()?.type!=='text');
 bubble.querySelector('[data-quick="group"]').classList.toggle('hidden',selected.length<2||!!isOneGroup());
 bubble.querySelector('[data-quick="ungroup"]').classList.toggle('hidden',!isOneGroup());
 bubble.querySelector('[data-quick="multi"]').classList.toggle('active',app.multiMode);
 const lock=bubble.querySelector('[data-quick="lock"]');lock.innerHTML=uiIcon(selected.every(e=>isLayerLocked(e))?'unlock':'lock');lock.title=selected.every(e=>isLayerLocked(e))?'Разблокировать':'Заблокировать';
 // Selection is painted on canvas: map its rotated bounds through the actual DOMRect.
 const box=selectionBounds(),cr=canvas.getBoundingClientRect();
 const sx=cr.width/app.doc.width,sy=cr.height/app.doc.height;
 const selection=new DOMRect(cr.left+box.x*sx,cr.top+box.y*sy,(box.right-box.x)*sx,(box.bottom-box.y)*sy);
 const stage=$('#stageScroller').getBoundingClientRect(),vv=window.visualViewport;
 const toolbar=$('#mobileToolbars').getBoundingClientRect(),gap=8;
 const left=Math.max(stage.left,vv?.offsetLeft||0)+gap;
 const right=Math.min(stage.right,(vv?.offsetLeft||0)+(vv?.width||innerWidth))-gap;
 const top=Math.max(stage.top,vv?.offsetTop||0)+gap;
 const strip=$('#mobileNudge');
 const stripTop=strip&&!strip.classList.contains('hidden')?strip.getBoundingClientRect().top:Infinity;
 const bottom=Math.min(stage.bottom,(vv?.offsetTop||0)+(vv?.height||innerHeight),toolbar.height?toolbar.top:Infinity,stripTop)-gap;
 const {width,height}=bubble.getBoundingClientRect();
 if(!width||!height)return; // A conflicting panel may hide the bubble via CSS.
 if(right-left<width||bottom-top<height){bubble.classList.add('hidden');return}
 const x=clamp(selection.left+selection.width/2-width/2,left,right-width);
 const above=selection.top-gap-height,below=selection.bottom+gap;
 let y=above;
 if(above<top||above+height>bottom){
  if(below>=top&&below+height<=bottom)y=below;
  else{
   // Neither side fits: compare safe edge/side positions by overlap, then proximity.
   const candidates=[];
   for(const px of [x,left,right-width,clamp(selection.left-gap-width,left,right-width),clamp(selection.right+gap,left,right-width)])
    for(const py of [clamp(above,top,bottom-height),clamp(below,top,bottom-height)]){
     const overlap=Math.max(0,Math.min(px+width,selection.right)-Math.max(px,selection.left))*Math.max(0,Math.min(py+height,selection.bottom)-Math.max(py,selection.top));
     candidates.push({x:px,y:py,overlap,distance:Math.hypot(px-x,py-above)});
    }
   candidates.sort((a,b)=>a.overlap-b.overlap||a.distance-b.distance);
   bubble.style.left=candidates[0].x+'px';bubble.style.top=candidates[0].y+'px';mobileNudgeAvoidBubble(bubble);return;
  }
 }
 bubble.style.left=x+'px';bubble.style.top=y+'px';mobileNudgeAvoidBubble(bubble);
}
// Keep the shared desktop/Android textarea and sparse formatting in one model.
function setTextValue(e,value,hint){const next=updateText(e,value,hint);e.text=next.text;if(next.textRuns)e.textRuns=next.textRuns;else delete e.textRuns;if(next.paragraphRuns)e.paragraphRuns=next.paragraphRuns;else delete e.paragraphRuns}
function restoreTextRuns(e,runs){if(runs!==undefined)e.textRuns=clone(runs);else delete e.textRuns}
function startInlineWysiwyg(e){
 const host=$('#inlineWysiwyg');app.inlineSession.wysiwyg=true;app.inlineSession.formatted=true;
 app.wysiwyg=createWysiwygSession({host,element:e,history:app.inlineSession,compatible:supportsWysiwygProjection,layout:layer=>mixedTextLayout(layer),fit:autoFitTextFont,viewport:()=>({width:app.doc.width,height:app.doc.height}),
  available:family=>!v41FontUnavailable(family),
  onChange(){
   // Do not interrupt a focused numeric field or an active color/font picker.
   syncTextAutoFontControls(e);syncTypographyPanel();
   positionInlineText();syncAutoCardTitle();rememberInlineCaret();syncTextAlignmentButtons();refreshSaveStatus();updateHistoryButtons();paint();
   if(underlinePanel&&underlineOwnerValid())syncUnderlinePanel();
  },
  onFallback(selection,reason){finishWysiwygFallback(selection,reason);},
  onRecovery(){ closeListStylePanel();closeUnderlinePanel();syncTypographyPanel();syncBaselineShiftControls();syncTextCaseControls();syncParagraphListControls();$('#wysiwygRecovery').classList.remove('hidden');$('#wysiwygRecoveryMessage').textContent='Ввод не подтверждён и не сохранён. При использовании IME завершите композицию. Скопируйте нужный текст перед восстановлением.';}
 });
 // project() already owns the initial end caret. A delayed initialization must
 // never overwrite a selection the user established before the next frame.
 requestAnimationFrame(()=>{if(app.editingId===e.id&&app.wysiwyg&&document.activeElement!==host)app.wysiwyg.focus();});
}
function finishWysiwygFallback(c,reason){
 closeListStylePanel();closeUnderlinePanel();
 const session=app.wysiwyg;if(!session)return;app.wysiwyg=null;session.dispose();
 const e=app.doc.elements.find(x=>x.id===app.editingId),editor=$('#inlineText');editor.value=e.text;
 app.inlineSession.formatted=true;app.inlineCaret={start:Math.min(c.anchor,c.focus),end:Math.max(c.anchor,c.focus),direction:c.anchor>c.focus?'backward':'forward'};
 // A formatting control may own focus while the WYSIWYG layer hands off.
 // Do not steal focus from a live HEX/numeric field halfway through input.
 syncUnderlineTrigger();syncTypographyPanel();
 const keepPanelFocus=!!document.activeElement?.closest(inlineFormattingRoots);
 editor.classList.remove('hidden');positionInlineText();restoreInlineCaret(!keepPanelFocus);
 toast('Обычное текстовое поле: '+reason+'. Оформление диапазонов видно после завершения редактирования.');
}
function fallbackInlineWysiwyg(reason){return !app.wysiwyg||app.wysiwyg.requestFallback(reason);}
function preserveWysiwygRecovery(session){
 // Keep the actual unconfirmed host, including an ongoing composition, away
 // from the canonical model. A later editor session gets a fresh empty host.
 session.preserve();const host=$('#inlineWysiwyg'),replacement=host.cloneNode(false);replacement.contentEditable='plaintext-only';replacement.classList.add('hidden');host.after(replacement);
 host.removeAttribute('id');host.style.cssText='position:relative;width:100%;height:100px;transform:none';
 const panel=document.createElement('div');panel.className='wysiwyg-recovery archived';
 const label=document.createElement('p');label.textContent='Редактирование завершено. Сохранён только подтверждённый текст. Неподтверждённый ввод доступен здесь для копирования.';
 const button=document.createElement('button');button.textContent='Закрыть восстановление';button.onclick=()=>{if(session.composing)return;session.dispose();panel.remove();};
 panel.append(label,host,button);document.body.append(panel);
}
$('#wysiwygRecover').onclick=()=>{if(app.wysiwyg?.recover())$('#wysiwygRecovery').classList.add('hidden');};
// Panels may own focus while the session retains a confirmed text range.
// Controls outside changeProperty still hand off before mutating the layer.
function routeWysiwygPanelAction(ev){
 if(!app.wysiwyg||!ev.target.closest(inlineFormattingRoots+',#fxPopover,#fxMenu,#fxChooser'))return;
 if(ev.target.closest('#documentExport,[data-line-height-unit],[data-line-height-reset]'))return;
 if(ev.target.closest('[data-baseline-shift],[data-text-case],.paragraph-list-controls,[data-ins-section="Типографика"],.desktop-type-advanced>summary,[data-underline-open],[data-typography-open],#typographyPanel,#underlinePanel,#listStylePanel,#fillPopover[data-key=_underline],#fillPopover[data-key=_listMarker]'))return;
 // Capture-phase synchronization must not rewrite a newly edited input/select
 // before its own bubble-phase changeProperty handler reads the new value.
 // The selection was already preserved at pointerdown/focusout; the formatting
 // callback reads the canonical session selection itself.
 if(['input','change'].includes(ev.type)&&ev.target.closest('[data-key],[data-hex]'))return;
 rememberInlineCaret();
 // Custom numeric steppers are proxy controls for their data-key inputs.
 // Preserve the WYSIWYG range; their click handler emits input/change on
 // the underlying number field. They must not enter the generic fallback.
 if(ev.target.closest('[data-align=left],[data-align=hcenter],[data-align=right],[data-align=justify],[data-align=top],[data-align=vcenter],[data-align=bottom]'))return;
 if(ev.target.closest('[data-key],[data-hex],[data-fill-open],[data-text-decoration],[data-text-auto-font],[data-font-open],[data-font-option],.font-family-menu,.k-num-step,#fontDialog,#fillPopover,#undoBtn,#redoBtn'))return;
 if(ev.target.closest('button,input,select,[data-align]')&&!fallbackInlineWysiwyg('Форматирование')){ev.preventDefault();ev.stopImmediatePropagation();}
}
// Capture input/change as well: a keyboard-activated control need not have a
// pointerdown, and separate tools must hand off before their mutation callback.
for(const type of ['pointerdown','click','input','change'])document.addEventListener(type,routeWysiwygPanelAction,true);
$('#canvasHost').addEventListener('focusout',ev=>{if(ev.target.id!=='inlineWysiwyg')return;if(!app.wysiwyg||ev.relatedTarget?.closest('#wysiwygRecovery,#undoBtn,#redoBtn,.zoom-control'))return;if(ev.relatedTarget?.closest(inlineFormattingRoots)||(!ev.relatedTarget&&app.inlineToolPointer))return;closeInlineText();});
$('#canvasHost').addEventListener('keydown',ev=>{if(systemKey(ev)||ev.target.id!=='inlineWysiwyg'||!app.wysiwyg)return;
 if(ev.key==='Escape'){ev.preventDefault();ev.stopPropagation();closeInlineText(true);canvas.focus();}
 if((ev.ctrlKey||ev.metaKey)&&ev.key==='Enter'){ev.preventDefault();closeInlineText();}
});
function richTextLayerFallback(e){
 if(!isLayerVisible(e))return 'слой скрыт';
 return mobileRichTextFallback(e,layer=>{
  const styles=[resolveRichTextStyle(layer),...richTextSpans(layer).map(span=>span.style)];
  const faces=[...document.fonts];
  return styles.every(style=>mobileRichFontReady(style.fontFamily,style.fontWeight,style.fontStyle,faces));
 },mobileRichEffectSupported);
}
function mobileRichFontReady(family,weight,style,faces){
 const custom=selectCustomFont({family,weight,style},editorFonts());
 if(isSystemFont(family)&&!custom)return systemFonts.status(family,weight,style);
 if(family.toLowerCase()==='roboto'&&(!custom||custom.weight!==String(weight)||custom.style!==style))
  return isBundledRobotoReady(family,style,faces);
 if(!custom)return builtinFonts.some(name=>name.toLowerCase()===family.toLowerCase());
 return faces.some(face=>face.status==='loaded'&&face.family.replaceAll('"','').toLowerCase()===family.toLowerCase()&&
  face.weight===custom.weight&&face.style===custom.style);
}
function mobileRichFontVariants(family){
 if(v41FontUnavailable(family))return [];
 if(isSystemFont(family))return fontVariants(family);
 const faces=[...document.fonts];
 const ready=fontVariants(family).filter(([id])=>{
  const [weight,style]=id.split(':');
  return mobileRichFontReady(family,weight,style,faces);
 });
 if(ready.length)return ready;
 return cloudLibraryHost.fontsUI?.isAvailable(family)?cloudLibraryHost.fontsUI.cloudVariants(family):[];
}
function ownsMobileRichText(owner){
 return app.mobileRichText===owner&&!owner.invalidated&&app.doc===owner.doc&&
  app.doc.activeSlideIndex===owner.slide&&app.doc.slides?.[owner.slide]===owner.slideRecord&&
  active()===owner.element&&!isLayerLocked(owner.element);
}
function startMobileRichText(element){
 if(zipWorkspaceBusy||replacementFrozen||projectOperation){toast('Дождитесь завершения операции с документами');return}
 closeEditorTransientUI();
 const doc=app.doc,slide=doc.activeSlideIndex;
 const stage=$('#stageScroller');
 const owner={doc,slide,slideRecord:doc.slides?.[slide],element,
  layer:{value:clone(element),history:createInlineHistory(element)},scrollLeft:stage.scrollLeft,scrollTop:stage.scrollTop,
 };
 const owns=()=>ownsMobileRichText(owner);
 const layers=doc.elements.filter(e=>e.type==='text'&&isLayerVisible(e)).map(e=>({
  id:e.id,name:e.name||'Текст',current:e===element,locked:isLayerLocked(e),fallback:!!richTextLayerFallback(e),
 }));
 app.mobileRichText=owner;
 try{
  owner.view=openMobileRichTextView({
   layer:owner.layer,card:doc,title:doc.title||'Форматированный редактор',layers,owns,
   prepare(value,action,key){
    if(action==='input'||['autoFontSize','fontFamily','fontVariant','bold','italic','letterSpacing','lineHeight','textAlign','baselineShift','textCase'].includes(key))
     autoFitTextFont(value,{preserveSizeBase:action!=='input'&&key!=='autoFontSize'});
   },
   fonts:{variants:family=>mobileRichFontVariants(family).map(([id])=>id),regular(family){
    const regular=regularVariant(family), available=mobileRichFontVariants(family);
    return available.some(([id])=>id===regular)?regular:available[0][0];
   }},
   mountFormatting:mountMobileRichFormatting,
   hasTextProjection(value){
    const config=normalizeTypography(value.typography);
    if(!typographyCount(config)&&effectiveTextCase(value)==='original')return false;
    const projected=mixedTextLayout(value).caseProjection;
    return !!projected&&projected.text!==value.text;
   },
   paint(context,value){
    const preview={...doc,elements:doc.elements.map(e=>e===element?value:e)};
    const wasPNG=pngRendering;
    pngRendering=true;
    try{paintDocument(context,preview,false)}finally{pngRendering=wasPNG}
   },
   selectLayer(id){
    if(!finishMobileRichText())return;
    setSelected([id],true);
    openInlineText();
   },
   finish:finishMobileRichText,viewportChanged:v41KeyboardViewport,
  });
 }catch(error){
  app.mobileRichText=null;
  throw error;
 }
 rearmBackGuard();
 void preparePNGCanvas(doc,app.fonts).then(()=>{
  if(owns())owner.view.schedulePreview();
 }).catch(()=>{if(owns())owner.view.schedulePreview()});
}
function finishMobileRichText(cancel=false){
 const owner=app.mobileRichText;
 if(!owner)return true;
 const {element,layer,view}=owner;
 const initial=layer.history.states[0].element;
 if(!cancel){
  if(!ownsMobileRichText(owner)||JSON.stringify(element)!==JSON.stringify(initial)){
   owner.invalidated=true;
   view.invalidate();
   return false;
  }
  if(!view.check())return false;
 }
 app.mobileRichText=null;
 view.dispose();
 if(!cancel&&JSON.stringify(layer.value)!==JSON.stringify(initial)){
  publishInlineTextHistory(element,layer.history,layer.value,true);
  refreshLayers();refreshInspector();refreshMobileTools();
 }
 const stage=$('#stageScroller');
 stage.scrollLeft=owner.scrollLeft;stage.scrollTop=owner.scrollTop;
 v41KeyboardViewport();
 return true;
}
function publishInlineTextHistory(element,session,final,groupInput){
 const steps=session.states.slice(1,session.index+1);
 for(let i=0;i<steps.length;i++){
  const state=steps[i],next=steps[i+1];
  if(groupInput&&state.action==='input'&&next?.action==='input')continue;
  restoreInlineElement(element,state.element);
  commit(state.action==='style'||state.action==='color'?'Форматирование текста':'Изменение текста');
 }
 restoreInlineElement(element,final);
}

function openInlineText(){const e=active();if(!e||e.type!=='text'||isLayerLocked(e))return;if(app.mobileRichText){if(app.mobileRichText.element===e)app.mobileRichText.view.focus();return}if(app.editingId===e.id){resumeTextInputWithFocus();return;}if(app.editingId)closeInlineText();
 if(mobileRichTextSupported()&&mobileTextEditorMode()==='rich'){
  const reason=richTextLayerFallback(e);
  if(!reason){startMobileRichText(e);return}
  toast('Классический редактор: '+reason);
 }
 hideInspector();if(app.mobileLayersOpen)toggleMobileLayers(false);app.editingId=e.id;app.editorBefore=e.text;app.editorRunsBefore=e.textRuns===undefined?undefined:clone(e.textRuns);app.editorParagraphRunsBefore=e.paragraphRuns===undefined?undefined:clone(e.paragraphRuns);app.inlineRichHistory=e.textRuns||e.paragraphRuns?createTextEditHistory(e):null;app.inlineInputSelection=null;app.editorFontSizeBefore=e.fontSize;app.inlineModelBefore=JSON.stringify({elements:app.doc.elements,groups:app.doc.groups});app.inlineCaret=null;mobileTextSession=mobileV36Small()?{doc:app.doc,element:e,text:e.text,revision:0,caret:null,composing:false,formatting:false}:null;const live=eligibleWysiwyg(e,isLayerLocked(e),family=>!v41FontUnavailable(family),supportsWysiwygProjection);app.inlineSession=(!e.textMode||e.textMode==='horizontal')&&!e.mobileArcRadius&&(e.textAlign!=='justify'||live||mobileV36Small())?createInlineHistory(e):null;if(app.inlineSession&&e.paragraphRuns?.length)app.inlineSession.formatted=true;app.editorTitleBefore=app.doc.title;const editor=$('#inlineText');editor.readOnly=false;editor.removeAttribute('inputmode');editor.style.setProperty('--v41-text-color',e.textColor||e.fill||'#f3f2fc');editor.value=e.text;if(live){startInlineWysiwyg(e);positionInlineText();syncTypographyPanel();syncParagraphListControls();syncListStylePanel();paint();updateQuickBubble();return;}syncUnderlineTrigger();syncTypographyPanel();editor.classList.remove('hidden');positionInlineText();requestAnimationFrame(positionInlineText);paint();updateQuickBubble();requestAnimationFrame(()=>{if(app.editingId!==e.id||mobileTextSession?.formatting)return;
 // A user or Playwright may already have focused the editor and selected text
 // for replacement. Never collapse that selection in this deferred open frame.
 if(document.activeElement!==editor){editor.focus();editor.setSelectionRange(editor.value.length,editor.value.length)}
 v41KeyboardViewport();requestAnimationFrame(revealInlineText)})}
function positionInlineText(){const e=app.doc?.elements.find(x=>x.id===app.editingId),editor=$('#inlineText');if(!e)return;editor.style.setProperty('--v41-text-color',e.textColor||e.fill||'#f3f2fc');const host=$('#canvasHost'),hostRect=host.getBoundingClientRect(),canvasRect=canvas.getBoundingClientRect();const parent=editor.offsetParent||host,pr=parent.getBoundingClientRect();const px=(canvasRect.left-pr.left)+(e.x*app.zoom),py=(canvasRect.top-pr.top)+(e.y*app.zoom);editor.style.left=px+'px';editor.style.top=py+'px';editor.style.width=e.w*app.zoom+'px';editor.style.height=Math.max(24,e.h*app.zoom)+'px';editor.style.font=fontString(e).replace(String(e.fontSize||24)+'px',String((e.fontSize||24)*app.zoom)+'px');editor.style.fontFamily='"'+(e.fontFamily||'Arial')+'"';editor.style.fontWeight=e.fontWeight||'400';editor.style.fontSize=e.fontSize*app.zoom+'px';editor.style.lineHeight=cssLineHeight(resolveRichTextStyle(e).lineHeight,resolveRichTextStyle(e).fontSize);editor.style.letterSpacing=(e.letterSpacing||0)*app.zoom+'px';editor.style.color=e.textColor||'#000';editor.style.textAlign=e.textAlign||'left';editor.style.writingMode=e.textMode==='vertical'?'vertical-lr':'horizontal-tb';editor.style.textOrientation=e.textMode==='vertical'?'upright':'mixed';editor.style.whiteSpace='pre-wrap';editor.style.overflowWrap=e.autoFontSize&&supportsHorizontalTextLayout(e)?'normal':'';editor.style.transform=e.textMode==='vertical'?'none':'rotate('+(e.rotation||0)+'deg)';editor.classList.toggle('vertical-wysiwyg',e.textMode==='vertical');
 if(!e.textMode||e.textMode==='horizontal'){
  editor.style.width=Math.max(1,e.w)+'px';editor.style.height=Math.max(1,e.h)+'px';
  editor.style.minWidth='0';editor.style.minHeight='0';
  const display=editor.classList.contains('hidden')?e:richTextEngine.displaySample(e);
  editor.style.font=fontString(display);editor.style.fontKerning='normal';
  editor.style.lineHeight=e.lineHeight==='auto'?'normal':String(e.lineHeight||1.15);editor.style.letterSpacing=(e.letterSpacing||0)+'px';
  editor.style.transformOrigin='0 0';
  // Translate around the layer centre before applying rotation and document zoom.
  const angle=(e.rotation||0)*Math.PI/180,dx=e.w/2,dy=e.h/2;
  editor.style.transform=`scale(${app.zoom}) translate(${dx-dx*Math.cos(angle)+dy*Math.sin(angle)}px,${dy-dx*Math.sin(angle)-dy*Math.cos(angle)}px) rotate(${e.rotation||0}deg)`;
 }else{editor.style.minWidth='';editor.style.minHeight='';editor.style.transformOrigin=''}
 if(app.wysiwyg){const surface=$('#inlineWysiwyg');for(const key of ['left','top','width','height','transform','transformOrigin'])surface.style[key]=editor.style[key];app.wysiwyg.syncOverlay(app.zoom*(app.renderScale||1));}
}
function closeInlineText(cancel=false){
 if(app.mobileRichText)return finishMobileRichText(cancel);
 if(!app.editingId)return;
 mobileListSettings.cancel();mobileTextPaint.cancel();
 closeListStylePanel();closeUnderlinePanel();
 if(cancel)mobileTextCancelGesture();
 // A numeric property input may own the IME; settle its change while the session still owns history.
 const focused=document.activeElement;if(focused?.closest('#mobilePropertyUI,#inspector,#fillPopover')&&focused.matches('input,textarea,select'))focused.blur();
 if(cancel)mobileTextCancelGesture();else mobileTextFinishGesture();
 mobileV36FinishInteraction();
 const editor=$('#inlineText'),e=app.doc?.elements.find(x=>x.id===app.editingId),before=app.editorBefore,titleBefore=app.editorTitleBefore;
 const wysiwyg=app.wysiwyg;const session=app.inlineSession;if(session&&!wysiwyg)recordInlineSession();
 if(wysiwyg){wysiwyg.finishPreview();app.wysiwyg=null;if(!wysiwyg.clean())preserveWysiwygRecovery(wysiwyg);else wysiwyg.dispose();$('#wysiwygRecovery').classList.add('hidden');}
 if(e){if(cancel&&session){restoreInlineElement(e,session.states[0].element)}else if(cancel){e.text=before;restoreTextRuns(e,app.editorRunsBefore);if(app.editorParagraphRunsBefore)e.paragraphRuns=app.editorParagraphRunsBefore;else delete e.paragraphRuns}else if(!wysiwyg&&editor.value!==String(e.text).replace(/\r\n?/g,'\n'))setTextValue(e,editor.value);if(cancel&&Number.isFinite(app.editorFontSizeBefore))e.fontSize=app.editorFontSizeBefore;}
 const changed=JSON.stringify({elements:app.doc.elements,groups:app.doc.groups})!==app.inlineModelBefore;
 // Release ownership before hiding/blurring: every exit path may safely call us again.
 if(app.editingId&&mobileV36Small())mobileV36State.userViewAdjusted=true;
 app.editingId=null;mobileTextSession=null;app.inlineSession=null;app.inlineToolPointer=false;app.editorBefore=null;app.editorRunsBefore=null;app.editorParagraphRunsBefore=null;app.inlineRichHistory=null;app.inlineInputSelection=null;app.editorFontSizeBefore=null;app.editorTitleBefore=null;app.inlineModelBefore=null;app.inlineCaret=null;
 editor.classList.add('hidden');editor.classList.remove('vertical-wysiwyg');
 editor.blur();editor.readOnly=false;editor.removeAttribute('inputmode');v41KeyboardViewport();
 if(cancel||!changed){app.doc.title=titleBefore;renderDocumentTabs()}else syncAutoCardTitle();
 if(!cancel&&changed){
  // Publish each settled action through the existing document history only once.
  if(session?.formatted){
   publishInlineTextHistory(e,session,clone(e),session.wysiwyg);
  }
  commit('Изменение текста');
 }else{paint();updateHistoryButtons();}
 if(mobileV36State.tool==='paint')mobileV36Close();
 refreshInspector();mobileV36SyncSelectionLabel();mobileV36SyncTypographyControls();updateQuickBubble();
}
for(const type of ['compositionstart','compositionend'])$('#inlineText').addEventListener(type,()=>{if(type==='compositionstart'){mobileTextCancelGesture(false);mobileTextPaint.cancel();}if(mobileTextSession)mobileTextSession.composing=type==='compositionstart';mobileListSettings.sync();mobileTextPaint.sync()});
$('#inlineText').addEventListener('beforeinput',ev=>{mobileTextCancelGesture(false);mobileListSettings.cancel();mobileTextPaint.cancel();if(app.inlineSession?.formatted&&['historyUndo','historyRedo'].includes(ev.inputType)){ev.preventDefault();inlineHistoryGo(ev.inputType==='historyUndo'?-1:1);return}recordInlineSession();let start=ev.target.selectionStart,end=ev.target.selectionEnd;if(start===end){if(ev.inputType==='deleteContentBackward')start=Math.max(0,start-1);if(ev.inputType==='deleteContentForward')end=Math.min(ev.target.value.length,end+1)}app.inlineInputSelection={start,end}});
$('#inlineText').addEventListener('input',ev=>{mobileTextCancelGesture(false);const e=app.doc?.elements.find(x=>x.id===app.editingId);if(e){if(app.inlineRichHistory&&!app.inlineSession?.formatted){const result=editTextWithHistory(e,app.inlineRichHistory,ev.target.value,{selection:app.inlineInputSelection,inputType:ev.inputType});app.inlineRichHistory=result.history;e.text=result.element.text;restoreTextRuns(e,result.element.textRuns);if(result.element.paragraphRuns)e.paragraphRuns=result.element.paragraphRuns;else delete e.paragraphRuns}else setTextValue(e,ev.target.value,app.inlineInputSelection);app.inlineInputSelection=null;confirmMobileTextRevision(e);if(autoFitTextFont(e))positionInlineText();syncAutoCardTitle();rememberInlineCaret();recordInlineSession(ev.inputType);refreshSaveStatus();paint()}});
$('#inlineText').addEventListener('blur',ev=>{
 if(!app.editingId)return;
 // blur has already moved document.activeElement; capture only while input owns the selection.
 rememberInlineCaret(true);
 if(app.inlineToolPointer||ev.relatedTarget?.closest(inlineFormattingRoots+',.zoom-control'))return;
 // Android Back may dismiss only the IME. Keep the session and its visible exit.
 if(mobileV36Small()&&(!ev.relatedTarget||ev.relatedTarget.closest('#documentTabsMenu,#documentTabsMenuToggle,#rightPanel,#mobileToolbars,#mobilePropertyUI,#stageScroller,#zoomInBtn,#zoomOutBtn,#zoomLabel')))return;
 closeInlineText();
});
$('#inlineText').addEventListener('keydown',ev=>{if(systemKey(ev)||!app.editingId)return;if(app.inlineSession?.formatted&&(ev.ctrlKey||ev.metaKey)&&['z','y'].includes(ev.key.toLowerCase())){ev.preventDefault();ev.stopPropagation();inlineHistoryGo(ev.key.toLowerCase()==='y'||ev.shiftKey?1:-1);return}if(ev.key==='Escape'){ev.preventDefault();ev.stopPropagation();closeInlineText(!mobileV36Small());canvas.focus()}if((ev.ctrlKey||ev.metaKey)&&ev.key==='Enter'){ev.preventDefault();closeInlineText()}});
// Formatting tools may take focus (including Android numeric inputs) without
// releasing the textarea session. Inputs/selects keep native focus behavior.
const inlineFormattingRoots='#inspector,#typographyPanel,#underlinePanel,#listStylePanel,#fillPopover,#fontDialog,#mobileToolbars,#mobilePropertyUI,#undoBtn,#redoBtn';
function restoreInlineElement(e,value){for(const key of Object.keys(e))delete e[key];Object.assign(e,clone(value))}
function recordInlineSession(inputType){
 if(mobileTextGesture)return;
 const e=app.doc?.elements.find(x=>x.id===app.editingId),session=app.inlineSession;if(!session||!e)return;
 // Before the first formatting action, keep the browser's grouped undo branch.
 const dir=!session.formatted&&(inputType==='historyUndo'?-1:inputType==='historyRedo'?1:0);
 if(dir)for(let i=session.index+dir;i>=0&&i<session.states.length;i+=dir){if(session.states[i].element.text===e.text){session.index=i;return}}
 recordInlineHistory(session,e,app.inlineCaret);
 if(session.formatted)updateHistoryButtons();
}
function inlineHistoryGo(dir){
 mobileTextFinishGesture();
 if(app.wysiwyg){app.wysiwyg.travel(dir);return;}
 const session=app.inlineSession,e=app.doc?.elements.find(x=>x.id===app.editingId);if(!session||!e)return;
 recordInlineSession();const state=moveInlineHistory(session,dir);if(!state)return;
 restoreInlineElement(e,state.element);$('#inlineText').value=e.text;app.inlineCaret=state.caret;if(mobileTextSession){if(mobileTextSession.text!==e.text){mobileTextSession.text=e.text;mobileTextSession.revision++}mobileTextSession.caret=state.caret&&{...state.caret}}restoreInlineCaret();
 positionInlineText();syncAutoCardTitle();refreshInspector();refreshMobileTools();mobileV36SyncTextStyle();
 if(mobileV36State.tool==='position')mobileV36SyncPositionControls();
 if(mobileV36State.tool==='effects')mobileV36RefreshEffectHistory();
 updateHistoryButtons();paint();if(mobileV36Small()&&!app.wysiwyg)saveSoon();
}
// One range gesture owns all previews. Canonical runs are temporary during the
// gesture so Canvas can paint them. History and every save entry see only the
// confirmed snapshot until finish; no storage schema or second text model.
let mobileTextGesture=null;
const mobileTextGestureKeys=new Set(['fontSize','letterSpacing','lineHeight','strokeWidth','textColor','stroke','opacity']);
function mobileTextConfirmedDocument(doc){
 const rec=clone(doc),g=mobileTextGesture;if(!g||doc.id!==g.doc.id)return rec;
 const restore=list=>{const e=list?.find(e=>e.id===g.element.id);if(e)for(const key of g.fields){if(Object.hasOwn(g.before,key))e[key]=clone(g.before[key]);else delete e[key]}};
 restore(rec.elements);if(rec.slides)restore(rec.slides[g.slideIndex]?.elements);
 return rec;
}
function mobileTextGestureValid(g){
 if(app.doc!==g.doc||active()!==g.element||app.inlineSession!==g.session||mobileTextSession!==g.owner||g.owner.revision!==g.target.revision)return false;
 const t=mobileTextTarget(g.key);
 return t.kind===g.target.kind&&(t.kind==='layer'||t.kind==='range'&&t.start===g.target.start&&t.end===g.target.end&&t.direction===g.target.direction);
}
function mobileTextCancelGesture(restoreSelection=true){
 const g=mobileTextGesture;if(!g)return;mobileTextGesture=null;
 if(g.control){g.control.dataset.mpAborted='1';g.control.dataset.mpCanceled='1'}
 if(typeof mobileV36Interaction!=='undefined'&&mobileV36Interaction?.textRange)mobileV36Interaction.canceled=true;
 // Only restore fields owned by previews; a newly locked flag stays locked.
 for(const key of g.fields){if(Object.hasOwn(g.before,key))g.element[key]=clone(g.before[key]);else delete g.element[key]}
 g.session.formatted=g.formatted;g.session.pendingStyle=null;
 if(app.doc===g.doc){syncCurrentSlide();positionInlineText();if(restoreSelection)restoreInlineCaret(false);updateHistoryButtons();paint()}
}
function mobileTextFinishGesture(){
 const g=mobileTextGesture;if(!g)return;
 if(!mobileTextGestureValid(g)){mobileTextCancelGesture();return}
 mobileTextGesture=null;g.session.pendingStyle=null;
 if(JSON.stringify(g.before)!==JSON.stringify(g.element)){
  g.session.formatted=true;app.inlineCaret=clone(g.caret);
  recordInlineSession();saveSoon();
 }else g.session.formatted=g.formatted;
 updateHistoryButtons();mobileV36SyncTextStyle();
}
function mobileTextBeginGesture(key,target,control=document.activeElement){
 if(mobileTextGesture)return;
 recordInlineSession();const e=active(),session=app.inlineSession;
 session.states[session.index].caret=clone(app.inlineCaret);
 mobileTextGesture={key,control:control?.matches?.('[data-mp-key],[data-mp-hue],[data-mp-hex],[data-mp-plane]')?control:null,doc:app.doc,element:e,owner:mobileTextSession,session,target:Object.freeze({...target}),caret:target.kind==='range'?{start:target.start,end:target.end,direction:target.direction}:clone(app.inlineCaret),before:clone(e),initial:mobileTextStyle(e,target,key),formatted:session.formatted,fields:new Set(),slideIndex:app.doc.activeSlideIndex};
}
function mobileTextPreviewGesture(key,value,final,target){
 let patch;
 if(key==='textColor'||key==='stroke'){
  if(!/^#[0-9a-fA-F]{6}$/.test(value)){if(final)mobileTextCancelGesture();return true}
  patch={[key]:value};
 }else if(key==='lineHeight'&&isLineHeight(value)){
  patch={lineHeight:value};
 }else{
  const n=Number(value),limits={fontSize:[1,100000],letterSpacing:[-Infinity,Infinity],lineHeight:[.05,Infinity],strokeWidth:[0,120],opacity:[0,100]}[key];
  if(String(value).trim()===''||!Number.isFinite(n)||n<limits[0]||n>limits[1]){if(final)mobileTextCancelGesture();return true}
  patch={[key]:n};
 }
 if(mobileTextGesture&&mobileTextGesture.key!==key)mobileTextFinishGesture();
 mobileTextBeginGesture(key,target);
 const g=mobileTextGesture;
 if(!mobileTextGestureValid(g)){mobileTextCancelGesture();return true}
 try{
  const base=g.before;
  if(key==='opacity'){
   if((base.opacity??100)!==patch.opacity){g.fields.add(key);g.element.opacity=patch.opacity;}
   else if(g.fields.has(key)){if(Object.hasOwn(base,key))g.element.opacity=base.opacity;else delete g.element.opacity;}
   paint();if(final)mobileTextFinishGesture();return true;
  }
  if(key==='fontSize')patch.fontSize*= (base.textRunsBaseFontSize||base.fontSize)/base.fontSize;
  const unchanged=g.initial.kind==='value'&&(key==='lineHeight'?sameLineHeight(g.initial.value,patch[key]):
   g.initial.value===(['textColor','stroke'].includes(key)?value.toLowerCase():Number(value)))&&!(key==='fontSize'&&base.autoFontSize);
  const next=unchanged?base:applyTextStyle(base,g.target.start,g.target.end,patch);
  // Calculate every preview from the origin; no normalization/auto-fit drift.
  const result=clone(base);
  if(JSON.stringify(next.textRuns)!==JSON.stringify(base.textRuns)||key==='fontSize'&&base.autoFontSize){
   restoreTextRuns(result,next.textRuns);if(key==='fontSize')result.autoFontSize=false;
   retainRichTextSizeBase(result);if(!['stroke','strokeWidth'].includes(key))autoFitTextFont(result);
  }
  for(const field of new Set([...Object.keys(base),...Object.keys(result)])){
   if(JSON.stringify(base[field])!==JSON.stringify(result[field]))g.fields.add(field);
  }
  for(const field of g.fields){if(Object.hasOwn(result,field))g.element[field]=clone(result[field]);else delete g.element[field]}
  positionInlineText();restoreInlineCaret(false);paint();
  if(final)mobileTextFinishGesture();
 }catch(error){mobileTextCancelGesture();toast('Изменение отменено: не удалось безопасно применить стиль.');}
 return true;
}
function mobileV36SyncTextStyle(){
 if(mobileTextGesture||!mobileV36Small()||!mobileV36State.tool||mobilePanelElement()?.type!=='text')return;
 mobileV36SyncSelectionLabel();
 mobileListSettings.sync();mobileTextPaint.sync();
 const listButton=mobileV36.querySelector('[data-mp-format=listSettings]');
 if(listButton)listButton.disabled=!mobileListSettingsTarget()?.modes.length;
 for(const input of mobileV36.querySelectorAll('[data-mp-key]')){
  const key=input.dataset.mpKey;if(!mobileRangeKeys.has(key)||input===document.activeElement)continue;
  const state=mobileV36Style(key),value=state.kind==='value'?state.value:'';
  input.dataset.styleState=state.kind;input.placeholder=state.kind==='mixed'?'Разные':state.kind==='unsupported'?'Недоступно':'';
  input.disabled=state.kind==='unsupported';input.title=state.reason||'';
  if(input.hasAttribute('data-line-height-input')){syncLineHeightControl(input,state.kind==='mixed'?null:value);input.disabled||=state.kind==='unsupported';continue}
  if(input.type==='range'){input.value=input.dataset.mpSizeScale?mobileV36SizePosition(value===''?24:value):value===''?input.min:value;input.setAttribute('aria-valuetext',state.kind==='mixed'?'Разные':String(value))}
  else input.value=value;
 }
 if(mobileV36State.tool==='color'&&mobileV36State.sub==='colorEdit'&&!mobileV36State.fxColor&&mobileV36State.colorTab!=='gradient'&&!mobileRichFormatting){
  const state=mobileV36Style('textColor'),hex=mobileV36.querySelector('[data-mp-hex]');
  if(hex&&hex!==document.activeElement){
   hex.value=state.kind==='value'?state.value:'';hex.placeholder=state.kind==='mixed'?'Разные':'';
   const title=mobileV36.querySelector('.mp-head strong');if(title&&!mobileV36.querySelector('.mp-text-color-editor'))title.textContent=state.kind==='mixed'?'Разные':hex.value;
   if(state.kind==='value'){
    mobileV36InitColor();const plane=mobileV36.querySelector('[data-mp-plane]'),cursor=mobileV36.querySelector('.mp-color-cursor'),hue=mobileV36.querySelector('[data-mp-hue]'),swatch=mobileV36.querySelector('[data-mp-preview]');
    if(plane)plane.style.background=`hsl(${mobileV36State.hue} 100% 50%)`;if(cursor){cursor.style.left=mobileV36State.sat*100+'%';cursor.style.top=(1-mobileV36State.value)*100+'%'}if(hue)hue.value=mobileV36State.hue;if(swatch)swatch.style.background=state.value;
   }
  }
 }
 for(const button of mobileV36.querySelectorAll('[data-mp-format]')){
  const key={strike:'strikethrough'}[button.dataset.mpFormat]||button.dataset.mpFormat;
  if(key==='bullet'||key==='number'){
   const {pressed,disabled,label}=mobileListControl(mobilePanelElement(),key);
   button.setAttribute('aria-pressed',String(pressed));button.setAttribute('aria-label',label);button.title=label;
   button.classList.toggle('active',pressed===true);button.classList.toggle('mixed',pressed==='mixed');button.disabled=disabled;
   continue;
  }
  if(['left','center','right','justify'].includes(key)){
   const state=mobileRichFormatting?mobileV36Style('textAlign'):{value:active().textAlign||'left',kind:isLayerLocked(active())?'unsupported':'value'},pressed=state.value===key;
   button.setAttribute('aria-pressed',String(pressed));button.classList.toggle('active',pressed);button.disabled=state.kind==='unsupported';
   continue;
  }
  if(!['bold','italic','underline','strikethrough'].includes(key))continue;
  const state=mobileV36Style(key),pressed=!mobileRichFormatting&&['underline','strikethrough'].includes(key)?textDecorationState(key):state.kind==='mixed'?'mixed':state.kind==='value'&&state.value===true;
  button.setAttribute('aria-pressed',String(pressed));button.classList.toggle('active',pressed===true);button.classList.toggle('mixed',pressed==='mixed');
  button.disabled=state.kind==='unsupported';button.title=state.reason||button.getAttribute('aria-label');
  const mixed=button.querySelector('.decoration-mixed');if(mixed)mixed.textContent=pressed==='mixed'?'Разные':'';
 }
 const resets=mobileV36.querySelectorAll('[data-mp-spacing-reset]');
 if(resets.length){
  const defaults=resolveRichTextStyle({});
  for(const button of resets){
   const key=button.dataset.mpSpacingReset,state=mobileV36Style(key);
   const initial=key==='lineHeight'?resetLineHeight(state.value):defaults[key];
   button.disabled=state.kind==='unsupported'||state.value===initial;
  }
 }
 for(const button of mobileV36.querySelectorAll('[data-mp-valign]')){
  const pressed=(mobilePanelElement().verticalAlign||'top')===button.dataset.mpValign;
  button.setAttribute('aria-pressed',String(pressed));button.classList.toggle('active',pressed);button.disabled=isLayerLocked(mobilePanelElement());
 }
 const opacity=Number(mobilePanelElement().opacity??100);
 for(const field of mobileV36.querySelectorAll('[data-mp-key=opacity]')){
  if(field!==document.activeElement)field.value=opacity;
  field.disabled=isLayerLocked(mobilePanelElement());
  if(field.type==='range')field.setAttribute('aria-valuetext',opacity+'%');
 }
 const auto=mobileV36.querySelector('.mp-auto-font input');
 if(auto){auto.checked=!!mobilePanelElement().autoFontSize;auto.disabled=isLayerLocked(mobilePanelElement())}
 const fillScope=mobileV36.querySelector('[data-mp-fill-alpha-scope]');
 if(fillScope){
  const state=mobileV36Style('fillOpacity'),target=mobilePanelTarget();
  fillScope.textContent=state.reason||(target.kind==='range'?'Выделение':'Вся заливка слоя')+(state.kind==='mixed'?' · Разные':'');
 }
 mobileV36SyncTypographyControls();
 const underlineSettings=mobileV36.querySelector('[data-mp-format=underlineSettings]');
 if(mobileRichFormatting&&underlineSettings){
  const {reason}=mobileUnderlineColorState(mobilePanelElement());
  underlineSettings.disabled=!!reason;
  underlineSettings.title=reason||underlineSettings.getAttribute('aria-label');
 }
 if(mobileV36State.tool==='color'&&!(mobileRichFormatting&&mobileV36State.sub==='colorEdit')){
  const state=mobileV36Style('textColor');
  for(const button of mobileV36.querySelectorAll('[data-mp-swatch]')){
   const pressed=(mobilePanelElement().fillType||'solid')==='solid'&&state.value===button.dataset.mpSwatch.toLowerCase();
   button.classList.toggle('active',pressed);button.setAttribute('aria-pressed',String(pressed));button.disabled=state.kind==='unsupported'&&mobileV36State.colorTab!=='gradient';
  }
 }
 const fonts=mobileV36.querySelectorAll('[data-mp-font]');
 const family=fonts.length?mobileV36Style('fontFamily'):null;
 for(const button of fonts){
  const pressed=family.value===button.dataset.mpFont;
  button.classList.toggle('active',pressed);button.setAttribute('aria-pressed',String(pressed));
  button.disabled=family.kind==='unsupported'||mobilePanelFontUnavailable(button.dataset.mpFont);
 }
 const fontStatus=mobileV36.querySelector('[data-mp-font-state]');
 if(fontStatus){
  const variant=mobileV36Style('fontVariant');
  fontStatus.textContent=variant.reason||(family?.kind==='mixed'||variant.kind==='mixed'?'Разные':'');
  fontStatus.hidden=!fontStatus.textContent;
  for(const button of mobileV36.querySelectorAll('[data-mp-variant]')){
   const pressed=variant.value===button.dataset.mpVariant;
   button.classList.toggle('active',pressed);button.setAttribute('aria-pressed',String(pressed));
   button.disabled=variant.kind==='unsupported'||!!mobileRichFormatting&&family?.value!==mobileV36State.fontVariantFamily;
  }
 }
}
function mobileV36Style(key){return mobileTextStyle(mobilePanelElement(),mobilePanelTarget(key),key)}
function mobileV36StyleValue(key,fallback=''){const state=mobileV36Style(key);return state.kind==='value'?state.value:fallback}
function mobileV36StyleAttributes(key){const state=mobileV36Style(key);return `data-style-state="${state.kind}" ${state.kind==='unsupported'?'placeholder="Недоступно"':state.kind==='mixed'?'placeholder="Разные"':''}`}
// Native mobile selection belongs to one document, element and editing lifetime.
// These references/revisions are transient; never part of a document snapshot.
let mobileTextSession=null,mobileTextPanelOwner=null;
const mobileRangeKeys=new Set(['fontFamily','fontVariant','fontWeight','fontStyle','bold','italic','fontSize','textColor','letterSpacing','lineHeight','underline','strikethrough','strokeWidth','stroke','fillOpacity','strokeOpacity','strokeStyle','textCase','baselineShift']);
function rememberMobileTextTarget(capture=false){
 if(!mobileV36Small()||app.wysiwyg||!mobileTextSession)return;
 const owner=mobileTextSession,e=active(),editor=$('#inlineText');
 if(owner.doc!==app.doc||owner.element!==e||app.editingId!==e?.id||owner.formatting||(document.activeElement!==editor&&capture!==true))return;
 // Only confirmed native input/history may establish a new text revision.
 if(editor.value!==e.text)return;
 if(owner.text!==e.text)return;
 owner.caret=app.inlineCaret&&{...app.inlineCaret};
}
function confirmMobileTextRevision(e){
 const owner=mobileTextSession;
 if(owner&&owner.doc===app.doc&&owner.element===e&&owner.text!==e.text){owner.text=e.text;owner.revision++}
}
function mobileTextTarget(key,allowLocked=false){
 if(app.mobileRichText)return {kind:'unsupported',reason:'Используйте команды форматированного редактора.'};
 const e=active(),owner=mobileTextSession,list=key==='bullet'||key==='number'||key==='listSettings';
 const typography=key==='typography',character=key==='textCase'||key==='baselineShift';
 const unsupported=reason=>({kind:'unsupported',reason});
 if(!e)return unsupported('Слой больше не выбран. Откройте панель заново.');
 if(!allowLocked&&isLayerLocked(e))return unsupported('Слой заблокирован.');
 if(list&&!supportsParagraphLists(e))return unsupported('Списки доступны для горизонтального текста.');
 if(key==='listSettings'&&(app.selectedIds.length!==1||app.maskEditId))
  return unsupported('Выберите один незаблокированный слой горизонтального текста.');
 if((character||typography)&&(e.type!=='text'||app.selectedIds.length!==1||app.maskEditId||
    !supportsHorizontalTextLayout(e)||e.rotation||e.textPathId||e.flipX||e.flipY))
  return unsupported('Выберите один незаблокированный слой горизонтального текста без поворота, отражения или контура.');
 if(mobileTextPanelOwner&&(mobileTextPanelOwner.doc!==app.doc||mobileTextPanelOwner.slide!==app.doc.activeSlideIndex||mobileTextPanelOwner.element!==e||mobileTextPanelOwner.session!==owner||mobileTextPanelOwner.revision!==(owner?.revision||0)))return unsupported('Цель форматирования устарела. Откройте панель заново.');
 if(app.editingId){
  if(!owner||owner.doc!==app.doc||owner.element!==e||app.editingId!==e.id)return unsupported('Сессия редактирования изменилась. Выделите текст заново.');
  if(owner.text!==e.text||$('#inlineText').value!==e.text)return unsupported('Текст изменился. Откройте редактирование заново.');
  if(owner.composing)return unsupported('Завершите ввод текста перед форматированием.');
  if((character||typography)&&!app.inlineSession)return unsupported('В этом режиме форматирование текста недоступно.');
 }
 const editor=$('#inlineText'),revision=owner?.revision||0,c=app.editingId&&!owner?.formatting&&document.activeElement===editor?{start:editor.selectionStart,end:editor.selectionEnd,direction:editor.selectionDirection}:owner?.caret;
 if(list&&app.editingId){
  if(!app.inlineSession||!c||!Number.isInteger(c.start)||!Number.isInteger(c.end)||c.start<0||c.end>e.text.length||c.end<c.start)return unsupported('Выделение устарело. Выделите текст заново.');
  return {kind:'paragraph',elementId:e.id,revision,...c};
 }
 const layer={kind:'layer',elementId:e.id,revision};
 if(!app.editingId||!mobileRangeKeys.has(key)&&!typography)return layer;
 if(!c)return unsupported('Выделение не подтверждено. Выделите текст заново.');
 if(!Number.isInteger(c.start)||!Number.isInteger(c.end)||c.start<0||c.end>e.text.length||c.end<c.start)return unsupported('Выделение устарело. Выделите текст заново.');
 if(c.start===c.end)return layer;
 if(key==='textColor'&&(e.fillType||'solid')!=='solid')
  return unsupported('Цвет выделения доступен при сплошной заливке. Снимите выделение для смены заливки слоя.');
 if(!app.inlineSession||!supportsHorizontalTextLayout(e)||e.mobileArcRadius||['strokeOpacity','strokeStyle'].includes(key))return unsupported('Форматирование выделенного диапазона недоступно в текущем режиме. Снимите выделение для изменения всего слоя.');
 // Refuse partial graphemes rather than silently extending UTF-16 offsets.
 if(typeof Intl.Segmenter!=='function')return unsupported('Безопасное форматирование выделения недоступно в этом браузере.');
 const graphemes=new Intl.Segmenter('ru',{granularity:'grapheme'}).segment(e.text);
 if(![c.start,c.end].every(offset=>offset===e.text.length||graphemes.containing(offset)?.index===offset))
  return unsupported('Выделите символ целиком, включая emoji и составные символы.');
 if(typography)return layer;
 return {kind:'range',elementId:e.id,revision,...c};
}
function rejectMobileTextTarget(key,allowLocked=false){
 if(!mobileV36Small()||app.wysiwyg||!active()&&!mobileTextSession&&!mobileTextPanelOwner?.element)return false;
 const target=mobileTextTarget(key,allowLocked);if(target.kind!=='unsupported')return false;
 if(typeof mobileTextCancelGesture==='function')mobileTextCancelGesture();toast(target.reason);return true;
}
function inlineStyleRange(){
 if(!app.inlineSession)return null;
 if(app.wysiwyg||document.activeElement===$('#inlineText'))rememberInlineCaret();
 const c=app.inlineCaret;return c&&c.end>c.start?c:null;
}
function textDecorationState(key){
 if(mobileV36Small()&&!app.wysiwyg&&active()?.type==='text'){const target=mobileTextTarget(key);if(target.kind==='range'){const state=mobileV36Style(key);return state.kind==='value'?state.value:state.kind==='mixed'?'mixed':false}if(target.kind==='unsupported')return false}
 const es=picked().filter(e=>e.type==='text'),c=es.length===1&&es[0].id===app.editingId?app.inlineCaret:null;
 const values=es.flatMap(e=>richTextSpans(e).filter(p=>!c||c.start===c.end||p.start<c.end&&p.end>c.start).map(p=>p.style[key]));
 if(!values.length)return es.length?!!resolveRichTextStyle(es[0])[key]:false;
 return values.every(v=>v===values[0])?values[0]:'mixed';
}
function decorationButton(key,mobile=false){
 const mixed=mobile?'Разные':'Mixed';
 const state=textDecorationState(key),label=key==='underline'?'Подчёркивание':'Зачёркивание',letter=key==='underline'?'<u>U</u>':'<s>S</s>';
 return `<button type="button" class="${mobile?'mp-choice mp-format-btn':'linebtn text-decoration-btn'} ${state===true?'active':''} ${state==='mixed'?'mixed':''}" data-text-decoration="${key}" ${mobile?`data-mp-format="${key==='underline'?'underline':'strike'}"`:''} aria-label="${label}" aria-pressed="${state}" title="${label}${state==='mixed'?' · Mixed':''}">${letter}<span class="decoration-mixed" aria-hidden="true">${state==='mixed'?mixed:''}</span></button>`;
}
function syncTextAutoFontControls(e){
 const toggle=$('#inspector [data-text-auto-font]');
 if(toggle)toggle.checked=!!e.autoFontSize;
 if(e.autoFontSize){
  const size=$('#inspector [data-key=fontSize]');
  if(size&&document.activeElement!==size)size.value=String(e.fontSize);
 }
}
function textDecorationControls(e){
 const enabled=canOpenUnderline();
 const trigger=underlineDesktop()?`<button type="button" class="linebtn underline-settings" data-underline-open aria-label="Настройки подчёркивания" aria-haspopup="dialog" aria-expanded="${!!underlinePanel}" aria-controls="underlinePanel" ${enabled?'':'disabled'} title="${enabled?'Настройки подчёркивания':underlineUnavailable}">${uiIcon('chevronDown')}</button>`:'';
 const label='Автоподбор размера текста под рамку';
 const auto=e?`<label class="linebtn text-auto-font" title="${label}"><input type="checkbox" data-text-auto-font aria-label="${label}" ${e.autoFontSize?'checked':''} ${!supportsHorizontalTextLayout(e)||isLayerLocked(e)?'disabled':''}>${uiIcon('textFit')}</label>`:'';
 return `<div class="action-row text-decoration-controls">${decorationButton('underline')}${trigger}${decorationButton('strikethrough')}${auto}${textTypographyButton(e)}</div>`;
}
const typographyTitle='Автоматическая типографика';
const typographyUnavailable='Выберите один незаблокированный слой горизонтального текста. При восстановлении ввода завершите редактирование.';
const typographyPanel=$('#typographyPanel'),typographyControls=$('#typographyControls');
const typographyTrigger=()=>$('#inspector [data-typography-open]');
let typographyOpen=false,typographyOwner=null,typographyGesture=null;
const typographyLabels={
 quotes:['Кавычки-ёлочки','"текст" → «текст»'],
 nestedQuotes:['Вложенные кавычки','«Он сказал “да”» → «Он сказал „да“»'],
 emDash:['Длинное тире','слово -- слово → слово — слово'],
 minus:['Математический минус','-25 → −25'],
 multiply:['Знак умножения','1080 х 1920 → 1080 × 1920'],
 marks:['Авторские символы','(c) (r) (tm) → © ® ™'],
 fractions:['Типографские дроби','1/2 → ½, 7/12 → ⁷⁄₁₂'],
 nbsp:['Неразрывные пробелы','10 кг → 10\u00a0кг'],
 timeColon:['Время через двоеточие','9.30 → 9:30','Отдельное число вроде 3.14 тоже отображается как время'],
};
const typographyGroupLabels={
 shortWords:'Предлоги и союзы',particles:'Частицы',units:'Числа с единицами, валютой и %',
 initials:'Инициалы',dates:'Даты и сокращения',designations:'Номера и обозначения',dash:'Перед тире',
};
const typographyRuleRows=Object.entries(typographyLabels).map(([key,[label,example,hint]])=>
 `<label class="typography-rule"${hint?' title="'+html(hint)+'"':''}><input type="checkbox" data-typography-rule="${key}"><span>${label}<small aria-hidden="true">${html(example)}</small></span></label>`
).join('');
const typographyGroupRows=Object.entries(typographyGroupLabels).map(([key,label])=>
 `<label class="typography-rule"><input type="checkbox" data-typography-nbsp="${key}"><span>${label}</span></label>`
).join('');
$('#typographyRules').innerHTML=typographyRuleRows;
$('#typographyNbspRules').innerHTML=typographyGroupRows;

function typographyTarget(e){
 if(!underlineDesktop()||homeVisible()||e?.type!=='text'||e!==active()||app.selectedIds.length!==1||
    app.maskEditId||!supportsHorizontalTextLayout(e)||e.textPathId||isLayerLocked(e))return false;
 if(!app.editingId)return !app.wysiwyg;
 return app.editingId===e.id&&app.wysiwyg?.owns(e)&&app.wysiwyg.clean();
}
function typographyCount(config){
 return config?.enabled?Object.values(config.rules).filter(Boolean).length:0;
}
function textTypographyButton(e){
 if(!underlineDesktop())return '';
 const count=typographyCount(normalizeTypography(e?.typography));
 return `<button type="button" class="linebtn typography-trigger${count?' active':''}" data-typography-open
 aria-label="${typographyTitle}" aria-haspopup="dialog" aria-expanded="${typographyOpen}" aria-controls="typographyPanel"
 title="${typographyTitle} · Активных правил: ${count}" ${typographyTarget(e)?'':'disabled'}>${uiIcon('typography')}</button>`;
}
function positionTypographyPanel(){
 if(!typographyOpen)return;
 const inspector=$('#rightPanel').getBoundingClientRect(),trigger=typographyTrigger()?.getBoundingClientRect();
 const stage=$('.stage-toolbar')?.getBoundingClientRect();
 const neighbour=(listPanel?listPanelNode:underlinePanel?underlinePanelNode:null)?.getBoundingClientRect();
 const left=neighbour?.left>typographyPanel.offsetWidth+20?neighbour.left:inspector.left;
 positionInspectorSurface(typographyPanel,{left},trigger?.top??inspector.top+48,Math.max(55,(stage?.bottom??0)+8));
}
function syncTypographyPanel(){
 const e=active(),valid=!!typographyTarget(e),trigger=typographyTrigger();
 const config=normalizeTypography(e?.typography),count=typographyCount(config);
 if(trigger){
  trigger.disabled=!valid;
  trigger.classList.toggle('active',count>0);
  trigger.title=valid?`${typographyTitle} · Активных правил: ${count}`:typographyUnavailable;
  trigger.setAttribute('aria-expanded',String(typographyOpen));
 }
 if(!typographyOpen)return;
 if(!valid)typographyOwner=null;
 else if(typographyOwner?.doc!==app.doc||typographyOwner.element!==e||typographyOwner.session!==app.wysiwyg)
  typographyOwner={doc:app.doc,element:e,session:app.wysiwyg};
 const target=$('#typographyTarget'),label=valid?`Весь слой · ${e.name||'Текст'}`:typographyUnavailable;
 if(target.textContent!==label)target.textContent=label;
 typographyControls.disabled=!valid;
 syncTypographyFields(typographyPanel,config,valid);
 positionTypographyPanel();
}
function syncTypographyFields(root,config,valid){
 root.querySelector('[data-typography-master]').checked=config?.enabled===true&&valid;
 for(const input of root.querySelectorAll('[data-typography-rule]'))
  input.checked=valid&&(config?.rules??typographyDefaults)[input.dataset.typographyRule];
 for(const input of root.querySelectorAll('[data-typography-nbsp]'))
  input.checked=valid&&(config?.nbspRules??nbspDefaults)[input.dataset.typographyNbsp];
}
function openTypographyPanel(){
 if(!typographyTarget(active()))return;
 typographyOpen=true;typographyPanel.classList.remove('hidden');syncTypographyPanel();
 $('[data-typography-master]').focus({preventScroll:true});
}
function closeTypographyPanel(){
 const hadFocus=typographyPanel.contains(document.activeElement);
 typographyOpen=false;typographyOwner=null;typographyGesture=null;typographyPanel.classList.add('hidden');
 syncTypographyPanel();
 if(hadFocus){
  const trigger=typographyTrigger();
  if(trigger&&!trigger.disabled)trigger.focus({preventScroll:true});
  else canvas.focus({preventScroll:true});
 }
}
function changedTypography(value,field){
 const current=normalizeTypography(value)??normalizeTypography({enabled:false});
 const next=structuredClone(current);
 if(field.hasAttribute('data-typography-master'))next.enabled=field.checked;
 else if(Object.hasOwn(next.rules,field.dataset.typographyRule))next.rules[field.dataset.typographyRule]=field.checked;
 else if(Object.hasOwn(next.nbspRules,field.dataset.typographyNbsp))next.nbspRules[field.dataset.typographyNbsp]=field.checked;
 else if(field.hasAttribute('data-typography-reset')){
  next.rules={...typographyDefaults};next.nbspRules={...nbspDefaults};
 }
 return JSON.stringify(current)===JSON.stringify(next)?null:next;
}
function changeTypography(field){
 const owner=typographyOwner,gesture=typographyGesture;
 typographyGesture=null;
 if(!owner||owner.doc!==app.doc||owner.session!==app.wysiwyg||!typographyTarget(owner.element)||
    gesture?.field===field&&gesture.owner!==owner){syncTypographyPanel();return;}
 const e=owner.element,next=changedTypography(e.typography,field);
 if(next){
  if(owner.session){
   owner.session.applyLayerStyle({typography:next},{key:'typography',final:true});
  }else{
   e.typography=next;
   commit('Автоматическая типографика');
  }
 }
 syncTypographyPanel();
}
typographyPanel.addEventListener('pointerdown',ev=>{
 const field=ev.target.closest('input,button')??ev.target.closest('label')?.control;
 if(field)typographyGesture={field,owner:typographyOwner};
});
typographyPanel.addEventListener('pointercancel',()=>{typographyGesture=null;});
typographyPanel.addEventListener('keydown',()=>{typographyGesture=null;});
typographyPanel.addEventListener('change',ev=>changeTypography(ev.target));
typographyPanel.addEventListener('click',ev=>{
 const button=ev.target.closest('button');
 if(button?.hasAttribute('data-typography-close'))closeTypographyPanel();
 if(button?.hasAttribute('data-typography-reset'))changeTypography(button);
});
$('#inspector').addEventListener('click',ev=>{
 if(ev.target.closest('[data-typography-open]'))openTypographyPanel();
});
$('#inspector').addEventListener('scroll',positionTypographyPanel,{passive:true});
typographyPanel.querySelector('details').addEventListener('toggle',positionTypographyPanel);
window.addEventListener('resize',syncTypographyPanel);
window.addEventListener('keydown',ev=>{
 if(systemKey(ev)||modalOpen()||!typographyOpen||ev.key!=='Escape'||ev.isComposing||app.wysiwyg?.composing||
    ev.target.closest?.('#listStylePanel,#underlinePanel,#fillPopover'))return;
 ev.preventDefault();ev.stopImmediatePropagation();closeTypographyPanel();
},true);

let underlinePanel=null;
const underlineStyles={solid:'Сплошное',dotted:'Точечное',wavy:'Волнистое'};
const underlinePanelNode=$('#underlinePanel');
const underlineTrigger=()=>$('#inspector [data-underline-open]');
const underlineUnavailable='Доступно для одного незаблокированного горизонтального текста со сплошной заливкой и при поддерживаемом редактировании';
function syncUnderlineTrigger(){
 const trigger=underlineTrigger();if(!trigger)return;
 trigger.disabled=!canOpenUnderline();
 trigger.title=trigger.disabled?underlineUnavailable:trigger.getAttribute('aria-label');
}
for(const field of underlinePanelNode.querySelectorAll('input')){
 const {min,max,step}=underlineLimits[field.dataset.underlineNumber||field.dataset.underlineRange];
 Object.assign(field,{min,max,step});
}
function underlineDesktop(){return !(mobileV36Small()||matchMedia('(pointer:coarse)').matches)&&!/Android|iPhone|iPad/i.test(navigator.userAgent);}
function canOpenUnderline(e=active()){
 return underlineDesktop()&&!!e&&e.type==='text'&&!isLayerLocked(e)&&supportsHorizontalTextLayout(e)&&
  (!e.fillType||e.fillType==='solid')&&(!app.editingId||app.editingId===e.id&&!!app.wysiwyg);
}
function underlineTarget(){
 const e=active(),session=app.wysiwyg;
 if(!canOpenUnderline(e))return null;
 let selection=null;
 if(session){
  if(!session.clean())return null;
  try{selection=session.rememberSelection();}catch{return null;}
  const segments=new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(e.text);
  if([selection.anchor,selection.focus].some(offset=>offset!==e.text.length&&segments.containing(offset)?.index!==offset))return null;
 }
 return {doc:app.doc,element:e,text:e.text,session,selection};
}
function underlineOwnerValid(){
 if(!underlinePanel||!canOpenUnderline()||underlinePanel.doc!==app.doc||underlinePanel.element!==active()||
    underlinePanel.session!==app.wysiwyg||underlinePanel.text!==active().text)return false;
 if(!underlinePanel.session)return true;
 if(!underlinePanel.session.clean())return false;
 try{
  const {anchor,focus}=underlinePanel.session.rememberSelection();
  return anchor===underlinePanel.selection.anchor&&focus===underlinePanel.selection.focus;
 }catch{return false;}
}
function underlineRange(owner){
 const {anchor,focus}=owner.selection||{};
 return anchor!==focus?{start:Math.min(anchor,focus),end:Math.max(anchor,focus)}:null;
}
function underlineStylesAt(owner,e){
 const range=underlineRange(owner);
 const spans=richTextSpans(e).filter(p=>!range||p.start<range.end&&p.end>range.start);
 return spans.length?spans.map(p=>p.style):[resolveRichTextStyle(e)];
}
const sameUnderlineValue=values=>values.every(v=>v===values[0])?values[0]:'mixed';
function underlineState(owner,e=owner.draft||owner.element){
 const styles=underlineStylesAt(owner,e),value=(s,key)=>s.underlineDetails?.[key]??underlineDefaults[key];
 const state={styles,enabled:sameUnderlineValue(styles.map(s=>s.underline))};
 for(const key of Object.keys(underlineDefaults))state[key]=sameUnderlineValue(styles.map(s=>value(s,key)));
 state.inkColor=sameUnderlineValue(styles.map(s=>value(s,'color')==='inherit'?s.textColor:value(s,'color')));
 state.inkOpacity=sameUnderlineValue(styles.map(s=>value(s,'opacity')==='inherit'?s.fillOpacity:value(s,'opacity')));
 return state;
}
function positionUnderlinePanel(){
 if(!underlinePanel)return;
 const b=underlineTrigger()?.getBoundingClientRect();
 if(!b){closeUnderlinePanel();return;}
 const bounds=$('#rightPanel').getBoundingClientRect(),p=underlinePanelNode;
 positionInspectorSurface(p,bounds, b.top);positionTypographyPanel();
}
function positionInspectorSurface(p,anchor,top,minTop=55){
 const margin=12,gap=8,width=p.offsetWidth,dock=$('.floating-docks').getBoundingClientRect();
 const x=clamp(anchor.left-width-gap,margin,Math.max(margin,innerWidth-width-margin));
 const bottom=x<dock.right&&x+width>dock.left&&dock.height?Math.min(dock.top-gap,innerHeight-margin):innerHeight-margin;
 p.style.maxHeight=Math.max(0,Math.min(bottom-minTop,720))+'px';
 p.style.left=x+'px';p.style.top=clamp(top,minTop,Math.max(minTop,bottom-p.offsetHeight))+'px';
}
function paintUnderlineSample(state){
 const canvas=$('#underlineSample');
 const distinct=new Map();
 for(const s of state.styles){
  const key=JSON.stringify([s.underline,s.underlineDetails,s.textColor,s.fillOpacity]);
  if(!distinct.has(key))distinct.set(key,s);
  if(distinct.size===3)break;
 }
 const samples=[...distinct.values()],text=samples.length===1?'Пример текста':samples.map(()=> 'Аа').join('   ');
 const sample={text,w:270,h:256,fontFamily:'Arial',fontSize:28,textAlign:'center',verticalAlign:'middle',fillType:'solid',
  textRuns:samples.map((s,i)=>({start:i*5,end:i*5+(samples.length===1?text.length:2),style:{
   underline:s.underline,underlineDetails:s.underlineDetails,textColor:s.textColor,fillOpacity:s.fillOpacity,
  }}))};
 const density=window.devicePixelRatio||1,c=canvas.getContext('2d');
 const height=152;canvas.width=sample.w*density;canvas.height=height*density;c.scale(density,density);
 const layout=richTextEngine.layout(sample);
 // Center the combined glyph and decoration ink in the sample.
 const baseline=layout.rows[0].baseline;
 const edges=layout.rows[0].decorations.filter(d=>d.width>0&&d.fillOpacity!==0);
 const top=Math.min(baseline-28,...edges.map(d=>d.y-(d.style==='wavy'?d.height*.75:0)));
 const bottom=Math.max(baseline+6,...edges.map(d=>d.y+d.height*(d.style==='wavy'?1.75:1)));
 c.translate(0,(height-top-bottom)/2);
 paintHorizontalTextPass(c,sample,layout);
}
function syncUnderlinePanel(){
 if(!underlinePanel)return;
 const p=underlinePanelNode,state=underlineState(underlinePanel);
 const pressed=(el,value)=>{el.setAttribute('aria-pressed',String(value));el.classList.toggle('active',value===true);el.classList.toggle('mixed',value==='mixed');};
 const toggle=p.querySelector('[data-underline-toggle]');
 toggle.textContent=state.enabled==='mixed'?'Включить · Mixed':'Подчёркивание';
 pressed(toggle,state.enabled);
 for(const button of p.querySelectorAll('[data-underline-style]')){
  const style=button.dataset.underlineStyle;
  pressed(button,state.style==='mixed'?'mixed':state.style===style);
  button.title=underlineStyles[style]+(state.style==='mixed'?' · Mixed':'');
 }
 for(const key of ['thickness','offset']){
  const value=state[key],number=p.querySelector(`[data-underline-number="${key}"]`),slider=p.querySelector(`[data-underline-range="${key}"]`);
  pressed(p.querySelector(`[data-underline-auto="${key}"]`),value==='mixed'?'mixed':value==='auto');
  number.placeholder=value==='mixed'?'Mixed':value==='auto'?'Auto':'';
  if(document.activeElement!==number||!underlinePanel.draft)number.value=typeof value==='number'?value:'';
  const size=state.styles[0].fontSize;
  if(typeof value==='number'||document.activeElement!==slider)slider.value=typeof value==='number'?value:key==='thickness'?Math.max(1,size/19):size*.1;
  slider.setAttribute('aria-valuetext',typeof value==='number'?`${value} px`:value==='mixed'?'Mixed':'Auto');
 }
 pressed(p.querySelector('[data-underline-inherit=color]'),state.color==='mixed'?'mixed':state.color==='inherit');
 const color=p.querySelector('[data-underline-color]');
 color.querySelector('span').style.background=state.inkColor==='mixed'?'':state.inkColor;
 color.querySelector('b').textContent=state.color==='mixed'?'Mixed':state.color==='inherit'?'Цвет текста':state.color.toUpperCase();
 const alpha=p.querySelector('[data-underline-inherit=opacity]');
 pressed(alpha,state.opacity==='mixed'?'mixed':state.opacity==='inherit');
 alpha.textContent='Как у текста'+(state.opacity==='mixed'?' · Mixed':'');
 const opacity=p.querySelector('[data-underline-opacity]');
 opacity.textContent=state.opacity==='mixed'||state.inkOpacity==='mixed'?'Mixed':`${state.inkOpacity}%`;
 const sampleKey=JSON.stringify(state.styles.map(s=>[s.underline,s.underlineDetails,s.textColor,s.fillOpacity]));
 if(underlinePanel.sampleKey!==sampleKey){underlinePanel.sampleKey=sampleKey;paintUnderlineSample(state);}
}
function cancelUnderlineGesture(){
 if(underlinePanel){
  underlinePanel.gestureEpoch++;
  underlinePanel.cancelSlider?.();
 }
 cancelUnderlinePreview();
}
function cancelUnderlinePreview(){
 const owner=underlinePanel;
 if(!owner?.draft)return;
 owner.draft=null;owner.session?.cancelUnderlinePreview();
 if(!owner.session)paint();
 syncUnderlinePanel();
}
function closeUnderlinePanel(restoreFocus=false){
 const owner=underlinePanel;
 if(!owner)return;
 underlinePanel=null;
 owner.session?.cancelUnderlinePreview();
 if($('#fillPopover').dataset.key==='_underline')closeFillPopover();
 underlinePanelNode.classList.add('hidden');underlineTrigger()?.setAttribute('aria-expanded','false');positionTypographyPanel();
 if(owner.draft&&!owner.session)paint();
 if(restoreFocus)underlineTrigger()?.focus({preventScroll:true});
}
function openUnderlinePanel(){
 if(underlinePanel){closeUnderlinePanel(true);return;}
 const owner=underlineTarget();if(!owner)return;
 closeFillPopover();
 underlinePanel={...owner,draft:null,gestureEpoch:0};
 underlineTrigger()?.setAttribute('aria-expanded','true');
 underlinePanelNode.classList.remove('hidden');syncUnderlinePanel();positionUnderlinePanel();
 underlinePanelNode.querySelector('[data-underline-toggle]').focus({preventScroll:true});
}
function changeUnderline(key,value,final=true){
 if(!underlineOwnerValid()){closeUnderlinePanel();return;}
 const owner=underlinePanel,element=owner.element;
 if(owner.draft&&owner.key!==key)cancelUnderlineGesture();
 const range=underlineRange(owner),state=underlineState(owner,element),base=resolveRichTextStyle(element);
 const patch={};
 const field=key==='underline'?'enabled':key;
 if(state[field]!==value||!range&&(key==='underline'?base.underline:base.underlineDetails?.[key]??underlineDefaults[key])!==value){
  if(key==='underline')patch.underline=value;
  else patch.underlineDetails={[key]:value};
 }
 if(key==='style'&&(state.enabled!==true||!range&&!base.underline))patch.underline=true;
 if(!Object.keys(patch).length){cancelUnderlinePreview();return;}
 const next=range?applyTextStyle(element,range.start,range.end,patch,{preserveOverrides:true}):applyLayerUnderlineStyle(element,patch);
 if(owner.session){
  if(!owner.session.applyUnderlineStyle(next,{key,selection:owner.selection,final})){closeUnderlinePanel();return;}
 }else if(final){
  owner.draft=null;
  restoreInlineElement(element,next);commit('Подчёркивание');
 }
 owner.draft=final?null:next;owner.key=final?null:key;
 if(!final&&!owner.session)paint();
 syncUnderlinePanel();syncTextDecorationButtons();
}
function underlineNumeric(key,field,final){
 if(!field.value.trim()||!Number.isFinite(field.valueAsNumber)){
  if(final){
   if(underlinePanel?.draft)cancelUnderlinePreview();
   else syncUnderlinePanel();
  }
  return;
 }
 const {min,max}=underlineLimits[key];
 changeUnderline(key,clamp(field.valueAsNumber,min,max),final);
}
function previewSliderEvents(root,selector,owner,cancelPreview,commitDeferredChange){
 let pointer=null,field=null,blocked=null,deferredChange=false;
 const cancel=()=>{if(pointer!==null){blocked=field;pointer=null;}};
 root.addEventListener('pointerdown',ev=>{
  if(!ev.target.matches(selector)||ev.button!==0)return;
  blocked=null;deferredChange=false;pointer=ev.pointerId;field=ev.target;
  const panel=owner();if(panel)panel.cancelSlider=cancel;
 });
 root.addEventListener('keydown',ev=>{if(ev.target.matches(selector))blocked=null;});
 document.addEventListener('pointerup',ev=>{
  if(ev.pointerId!==pointer)return;
  pointer=null;
  if(deferredChange)commitDeferredChange(field);
 },true);
 for(const type of ['pointercancel','lostpointercapture'])root.addEventListener(type,ev=>{
  if(ev.pointerId!==pointer)return;
  cancel();cancelPreview();
 });
 return (input,final=false)=>{
  if(blocked===input)return true;
  // A native range can emit change on blur before its pointer is released.
  if(commitDeferredChange&&final&&pointer!==null&&input===field){deferredChange=true;return true;}
  return false;
 };
}
const underlineSliderCanceled=previewSliderEvents(underlinePanelNode,'[data-underline-range]',()=>underlinePanel,cancelUnderlineGesture);
underlinePanelNode.addEventListener('input',ev=>{
 const field=ev.target,key=field.dataset.underlineRange||field.dataset.underlineNumber;
 if(key&&!underlineSliderCanceled(field))underlineNumeric(key,field,false);
});
underlinePanelNode.addEventListener('change',ev=>{
 const field=ev.target,key=field.dataset.underlineRange||field.dataset.underlineNumber;
 if(key&&underlinePanel&&!underlineSliderCanceled(field))underlineNumeric(key,field,true);
});
underlinePanelNode.addEventListener('keydown',ev=>{
 if(!systemKey(ev)&&ev.key==='Enter'&&ev.target.dataset.underlineNumber)confirmFieldChange(ev);
});
underlinePanelNode.addEventListener('click',ev=>{
 const button=ev.target.closest('button');if(!button||!underlinePanel)return;
 const {underlineStyle,underlineAuto,underlineInherit}=button.dataset;
 if(button.hasAttribute('data-underline-close'))closeUnderlinePanel(true);
 else if(button.hasAttribute('data-underline-toggle'))changeUnderline('underline',underlineState(underlinePanel).enabled!==true);
 else if(underlineStyle)changeUnderline('style',underlineStyle);
 else if(underlineAuto)changeUnderline(underlineAuto,'auto');
 else if(underlineInherit)changeUnderline(underlineInherit,'inherit');
 else if(button.hasAttribute('data-underline-color')||button.hasAttribute('data-underline-opacity')){
  cancelUnderlineGesture();openFillPopover('_underline',button);
  if(!$('#fillPopover').classList.contains('hidden')&&button.hasAttribute('data-underline-opacity'))$('#cpAlphaInput')?.focus({preventScroll:true});
 }
});
document.addEventListener('compositionstart',ev=>{if(ev.target.id==='inlineWysiwyg'&&underlinePanel)closeUnderlinePanel();},true);
window.addEventListener('resize',()=>{positionUnderlinePanel();if(currentPickerKey()==='_underline')repositionFillPopover();});
document.addEventListener('pointerdown',ev=>{
 if(underlinePanel&&!ev.target.closest('#underlinePanel,[data-underline-open],#fillPopover,#typographyPanel,[data-typography-open]'))closeUnderlinePanel();
},true);
window.addEventListener('keydown',ev=>{
 if(systemKey(ev)||modalOpen()||ev.key!=='Escape'||!underlinePanel||ev.isComposing)return;
 ev.preventDefault();ev.stopImmediatePropagation();
 if(!$('#fillPopover').classList.contains('hidden')&&$('#fillPopover').dataset.key==='_underline'){
  closeFillPopover();underlinePanelNode.querySelector('[data-underline-color]').focus({preventScroll:true});
 }else closeUnderlinePanel(true);
},true);

const baselineShiftOptions=[
 ['normal','X2','Обычное положение'],['sub','X₂','Нижний индекс'],['super','X²','Верхний индекс'],
];
function canChangeCharacterStyle(e,validate=false){
 if(!underlineDesktop()||e?.type!=='text'||app.selectedIds.length!==1||isLayerLocked(e))return false;
 if(app.editingId){
  if(app.editingId!==e.id||!app.wysiwyg?.owns(e)||!app.wysiwyg.clean())return false;
  if(!validate)return true;
 }
 return eligibleWysiwyg(e,false,family=>!v41FontUnavailable(family),supportsWysiwygProjection);
}
function baselineShiftState(e,range=app.editingId===e.id?app.inlineCaret:null){
 const spans=richTextSpans(e).filter(p=>!range||range.start===range.end||p.start<range.end&&p.end>range.start);
 const first=spans[0]?.style.baselineShift??resolveRichTextStyle(e).baselineShift;
 return spans.every(p=>p.style.baselineShift===first)?first:'mixed';
}
function baselineShiftControls(e){
 if(!underlineDesktop())return '';
 const enabled=canChangeCharacterStyle(e),state=enabled?baselineShiftState(e):null;
 return `<div class="action-row baseline-shift-controls" role="group" aria-label="Положение символов">
  ${baselineShiftOptions.map(([mode,icon,label])=>`<button type="button" class="linebtn" data-baseline-shift="${mode}" aria-label="${label}" title="${label}" aria-pressed="${mode===state}" ${enabled?'':'disabled'}><span aria-hidden="true">${icon}</span></button>`).join('')}
  <span data-baseline-shift-mixed role="status">${state==='mixed'?'Mixed':''}</span>
 </div>`;
}
function syncBaselineShiftControls(){
 const root=$('#inspector .baseline-shift-controls');if(!root)return;
 const e=active(),enabled=canChangeCharacterStyle(e),state=enabled?baselineShiftState(e):null;
 for(const button of root.querySelectorAll('[data-baseline-shift]')){
  button.disabled=!enabled;button.setAttribute('aria-pressed',String(button.dataset.baselineShift===state));
 }
 const mixed=root.querySelector('[data-baseline-shift-mixed]'),label=state==='mixed'?'Mixed':'';
 if(mixed.textContent!==label)mixed.textContent=label;
}
function changeTextBaselineShift(value){
 const e=active();
 if(!isBaselineShift(value)||!canChangeCharacterStyle(e,true))return;
 if(app.editingId){
  if(app.wysiwyg.changeBaselineShift(value))app.wysiwyg.focus();
  return;
 }
 const next=applyBaselineShift(e,value);
 if(next===e)return;
 if(next.autoFontSize)autoFitTextFont(next,{preserveSizeBase:true});
 restoreInlineElement(e,next);commit('Положение символов');syncInspectorFontFamily();
}

const textCaseOptions={
 original:['Aa','Исходный регистр'],upper:['AA','Верхний регистр'],lower:['aa','Нижний регистр'],
 title:['Ab Cd','Каждое слово с заглавной'],sentence:['Ab. Cd.','Каждое предложение с заглавной'],
};
function textCaseState(e){
 const selection=app.editingId===e.id?app.inlineCaret:null;
 return effectiveTextCase(e,selection&&selection.start<selection.end?selection:null);
}
function textCaseControls(e){
 if(!underlineDesktop())return '';
 const enabled=canChangeCharacterStyle(e),state=enabled?textCaseState(e):null;
 return `<div class="action-row text-case-controls" role="group" aria-label="Регистр текста">
  ${textCaseValues.map(mode=>{const [icon,label]=textCaseOptions[mode];return `<button type="button" class="linebtn" data-text-case="${mode}" aria-label="${label}" title="${label}" aria-pressed="${mode===state}" ${enabled?'':'disabled'}><span aria-hidden="true">${icon}</span></button>`}).join('')}
  <span data-text-case-mixed role="status">${state==='mixed'?'Mixed':''}</span>
 </div>`;
}
function syncTextCaseControls(){
 const root=$('#inspector .text-case-controls');if(!root)return;
 const e=active(),enabled=canChangeCharacterStyle(e),state=enabled?textCaseState(e):null;
 for(const button of root.querySelectorAll('[data-text-case]')){
  button.disabled=!enabled;button.setAttribute('aria-pressed',String(button.dataset.textCase===state));
 }
 const mixed=root.querySelector('[data-text-case-mixed]'),label=state==='mixed'?'Mixed':'';
 if(mixed.textContent!==label)mixed.textContent=label;
}
function changeTextCase(value){
 const e=active();
 if(!isTextCase(value)||!canChangeCharacterStyle(e,true))return;
 closeUnderlinePanel();
 if(app.editingId){
  if(app.wysiwyg.changeTextCase(value))app.wysiwyg.focus();
  return;
 }
 const next=applyTextCase(e,value);
 if(next===e)return;
 if(next.autoFontSize)autoFitTextFont(next,{preserveSizeBase:true});
 restoreInlineElement(e,next);commit('Регистр текста');syncInspectorFontFamily();
}

const paragraphListKinds = [
 ['none','Без списка','<path d="M5 10h14"/>'],
 ['bullet','Маркеры','<path d="M10 5h11m-11 5h11m-11 5h11"/><circle cx="4" cy="5" r="1"/><circle cx="4" cy="10" r="1"/><circle cx="4" cy="15" r="1"/>'],
 ['ordered','Нумерация','<path d="m3 3 2-1v4M3 9c0-2 4-2 3 0l-3 3h3m-3 2h3l-2 2c3-1 3 3-1 2m7-14h11m-11 6h11m-11 6h11"/>'],
];
const listPanelNode=$('#listStylePanel'),listPanelBody=listPanelNode.querySelector('.list-style-body');
const listSettingsLabel='Настроить существующий список';
const listSettingsIcon='<svg viewBox="0 0 24 20" aria-hidden="true" focusable="false"><path d="M4 5h4m4 0h8M4 10h9m4 0h3M4 15h4m4 0h8"/><circle cx="10" cy="5" r="2"/><circle cx="15" cy="10" r="2"/><circle cx="10" cy="15" r="2"/></svg>';
const listPanelTrigger=owner=>$(owner.existingModes?'#inspector [data-list-settings]':'#inspector [data-list-kind="'+owner.mode+'"]');
const listPanelControls={};
let listPanel=null;

function supportsParagraphLists(e){
 return e?.type==='text'&&supportsHorizontalTextLayout(e)&&!e.textPathId;
}
function canEditParagraphLists(e){
 return supportsParagraphLists(e)&&app.selectedIds.length===1&&!isLayerLocked(e)&&
  (!app.editingId||app.wysiwyg?.owns(e)&&app.wysiwyg.clean());
}
function paragraphListInspectorState(e){
 if(!canEditParagraphLists(e)||app.editingId&&!app.inlineCaret)return null;
 return paragraphListState(e,app.editingId?app.inlineCaret:null);
}
function paragraphListControls(e){
 const state=paragraphListInspectorState(e);
 return `<div class="paragraph-list-controls" role="group" aria-label="Тип списка">
  ${paragraphListKinds.map(([kind,label,icon])=>`<button type="button" class="linebtn list-kind-button"
   data-list-kind="${kind}" aria-label="${label}" title="${label}" aria-pressed="${state?.listKind==='mixed'?'mixed':state?.listKind===kind}"
   ${kind==='none'?'':`aria-haspopup="dialog" aria-controls="listStylePanel" aria-expanded="${!listPanel?.existingModes&&listPanel?.mode===kind}"`}
   ${state?'':'disabled'}><svg viewBox="0 0 24 20" aria-hidden="true" focusable="false">${icon}</svg></button>`).join('')}
  <button type="button" class="linebtn list-kind-button" data-list-settings aria-label="${listSettingsLabel}" title="${listSettingsLabel}"
   aria-haspopup="dialog" aria-controls="listStylePanel" aria-expanded="${!!listPanel?.existingModes}"
   ${state&&state.listKind!=='none'?'':'disabled'}>${listSettingsIcon}</button>
  <span data-list-mixed role="status">${state?.listKind==='mixed'?'Mixed':''}</span>
 </div>`;
}
function syncParagraphListControls(){
 if(listPanel&&!listPanel.applying&&!listOwnerValid(listPanel))closeListStylePanel();
 const root=$('#inspector .paragraph-list-controls');if(!root)return;
 const state=paragraphListInspectorState(active());
 for(const button of root.querySelectorAll('[data-list-kind]')){
  const kind=button.dataset.listKind;
  button.disabled=!state;
  button.setAttribute('aria-pressed',state?.listKind==='mixed'?'mixed':String(state?.listKind===kind));
  if(kind!=='none')button.setAttribute('aria-expanded',String(!listPanel?.existingModes&&listPanel?.mode===kind));
 }
 const settings=root.querySelector('[data-list-settings]');
 settings.disabled=!state||state.listKind==='none';
 settings.setAttribute('aria-expanded',String(!!listPanel?.existingModes));
 const mixed=root.querySelector('[data-list-mixed]'),label=state?.listKind==='mixed'?'Mixed':'';
 if(mixed.textContent!==label)mixed.textContent=label;
}
function captureListOwner(){
 const element=active(),session=app.wysiwyg;
 if(!underlineDesktop()||!canEditParagraphLists(element)||!app.doc||app.maskEditId)return null;
 let selection=null;
 try{if(session)selection=session.rememberSelection();}catch{return null;}
 const range=selection&&{start:Math.min(selection.anchor,selection.focus),end:Math.max(selection.anchor,selection.focus)};
 return {doc:app.doc,slide:app.doc.activeSlideIndex,element,session,selection,range,revision:JSON.stringify(element),gestureEpoch:0};
}
function listOwnerValid(owner){
 if(!owner)return false;
 const sameLayer=owner.doc===app.doc&&owner.slide===app.doc?.activeSlideIndex&&owner.element===active();
 const stale=sameLayer&&owner.revision!==JSON.stringify(owner.element);
 // The panel is persistent UI, not an editing-session modal. On entry/exit
 // from WYSIWYG or when choosing another layer, bind it to a fresh confirmed
 // target; never use the previous layer's saved UTF-16 range.
 if((!sameLayer||owner.session!==app.wysiwyg||stale)&&owner===listPanel){
  if(owner.draft)return false; // Preview must be canceled before retargeting.
  const next=captureListOwner();
  if(!next)return false;
  const modes=['bullet','ordered'].filter(kind=>
   paragraphListState(next.element,next.range,{onlyKind:kind}));
  Object.assign(owner,next,{
   mode:modes.includes(owner.mode)?owner.mode:modes[0]??owner.mode,
   existingModes:modes,
   gestureEpoch:owner.gestureEpoch+1,
  });
 }
 if(owner.doc!==app.doc||owner.slide!==app.doc?.activeSlideIndex||owner.element!==active()||
    owner.session!==app.wysiwyg||!canEditParagraphLists(owner.element)||app.maskEditId||
    !underlineDesktop()||owner.revision!==JSON.stringify(owner.element))return false;
 if(!owner.session)return !app.editingId;
 try{
  const {anchor,focus}=owner.session.rememberSelection();
  if(anchor!==owner.selection.anchor||focus!==owner.selection.focus){
   if(owner!==listPanel)return false;
   if(owner.draft)return false; // Do not silently commit a drag to another paragraph.
   owner.selection={anchor,focus};
   owner.range={start:Math.min(anchor,focus),end:Math.max(anchor,focus)};
   owner.existingModes=['bullet','ordered'].filter(kind=>
    paragraphListState(owner.element,owner.range,{onlyKind:kind}));
   if(owner.existingModes.length&&!owner.existingModes.includes(owner.mode))
    owner.mode=owner.existingModes[0];
  }
  return true;
 }catch{return false;}
}
const listPresets=listPanelNode.querySelector('[data-list-presets]');
listPresets.innerHTML=listMarkerGroups.map(({label,markers})=>`<fieldset><legend>${label}</legend><div class="list-marker-grid" data-list-grid>
 ${markers.map(([marker,name])=>`<button type="button" class="linebtn" data-list-marker="${marker}" aria-label="${name}" title="${name}">${marker}</button>`).join('')}
 </div></fieldset>`).join('');
const listMarkerInput=listPanelNode.querySelector('[data-list-marker-input]');
const listMarkerPreview=listPanelNode.querySelector('[data-list-marker-preview]');
const listMarkerMessage=listPanelNode.querySelector('[data-list-marker-message]');
const listMarkerAdd=listPanelNode.querySelector('[data-list-marker-add]');
const listMarkerApply=listPanelNode.querySelector('[data-list-marker-apply]');
const listLibraryGrid=listPanelNode.querySelector('[data-list-library]');
const listLibraryStatus=listPanelNode.querySelector('[data-list-library-status]');
const listUnsavedMarker=listPanelNode.querySelector('[data-list-unsaved-marker]');
let listMarkerLibrary=[],listMarkerLibraryPending=null;
const listLibraryMessages={added:'Маркер сохранён.',removed:'Маркер удалён из галереи.',duplicate:'Этот маркер уже есть в галерее.',
 full:'Галерея заполнена. Удалите один из своих маркеров.',missing:'Маркер уже удалён из галереи.'};

function listMarkerFeedback(node,message='',error=false){
 if(node.textContent!==message)node.textContent=message;
 node.hidden=!message;
 node.dataset.error=String(error);
}
function customListMarkerState(marker){
 const valid=validateListMarker(marker);
 const invalid=!!marker&&!valid;
 const duplicate=valid&&(isBuiltinListMarker(marker)||listMarkerLibrary.includes(marker));
 const full=listMarkerLibrary.length>=listMarkerLibraryLimit;
 let message='';
 if(invalid)message=marker.length>listMarkerMaxLength?
  'Маркер слишком длинный. Вставьте один символ или эмодзи.':
  'Вставьте один видимый символ или эмодзи без пробелов и переносов.';
 else if(duplicate)message='Этот маркер уже есть в галерее.';
 else if(valid&&full)message='Галерея заполнена. Удалите один из своих маркеров.';
 return {valid,invalid,duplicate,full,message};
}
function syncCustomListMarker(){
 const marker=listMarkerInput.value,{valid,invalid,duplicate,full,message}=customListMarkerState(marker);
 listMarkerFeedback(listMarkerMessage,message,invalid);
 listMarkerInput.setAttribute('aria-invalid',String(invalid));
 listMarkerPreview.textContent=valid?marker:'';
 const composing=listPanel?.markerComposing;
 listMarkerAdd.disabled=!valid||duplicate||full||listMarkerLibraryPending||!!composing;
 listMarkerApply.disabled=!valid||!!composing;
}
function renderListMarkerLibrary(markers){
 if(markers.length===listMarkerLibrary.length&&markers.every((marker,index)=>marker===listMarkerLibrary[index]))return;
 listMarkerLibrary=markers;
 listLibraryGrid.replaceChildren(...markers.map(marker=>{
  const tile=document.createElement('div');
  tile.className='list-personal-tile';
  const apply=document.createElement('button'),remove=document.createElement('button');
  for(const button of [apply,remove]){
   button.type='button';button.className='linebtn';
  }
  apply.dataset.listMarker=marker;
  apply.textContent=marker;
  apply.dir='auto';
  apply.setAttribute('aria-label','Применить маркер '+marker);
  remove.dataset.listMarkerRemove=marker;
  remove.textContent='×';
  remove.setAttribute('aria-label','Удалить маркер '+marker);
  remove.title='Удалить из «Мои маркеры»';
  tile.append(apply,remove);
  return tile;
 }));
 listLibraryGrid.hidden=!markers.length;
 listPanelNode.querySelector('[data-list-library-empty]').hidden=!!markers.length;
}
async function changeListMarkerLibrary(action,marker){
 if(!workspaceInstances.writable()||(action&&replacementSealed))throw Error('Workspace is being replaced');
 if(listMarkerLibraryPending){
  if(action)throw Error('List marker library is busy');
  await listMarkerLibraryPending;
  return;
 }
 const operation=action?updateListMarkers(app.db,action,marker):loadListMarkers(app.db);
 // Publish only the committed transaction. Workspace backups wait at this barrier.
 listMarkerLibraryPending=workspaceBarrier.track(operation);
 try{
  mobileListSettings.sync();if(listPanel)syncCustomListMarker();
  const result=await listMarkerLibraryPending;
  renderListMarkerLibrary(action?result.markers:result);
  return action?listLibraryMessages[result.status]:'';
 }finally{
  listMarkerLibraryPending=null;
  mobileListSettings.sync();
  if(listPanel&&listOwnerValid(listPanel))syncListStylePanel();
 }
}
async function refreshListMarkerLibrary(owner,action,marker,button){
 if(action&&listMarkerLibraryPending)return;
 if(action){
  if(action==='add'&&document.activeElement===button)listMarkerInput.focus({preventScroll:true});
  listMarkerFeedback(listLibraryStatus);
 }
 const removedIndex=listMarkerLibrary.indexOf(marker);
 const {doc,slide,element}=owner;
 const isCurrent=()=>listPanel===owner&&owner.doc===doc&&owner.slide===slide&&owner.element===element;
 try{
  const focused=document.activeElement===button;
  const message=await changeListMarkerLibrary(action,marker);
  const restoreFocus=action==='remove'&&isCurrent()&&focused&&document.activeElement===document.body;
  if(restoreFocus){
   const tile=listLibraryGrid.children[Math.min(removedIndex,listLibraryGrid.children.length-1)];
   (tile?.querySelector('[data-list-marker]')||listMarkerInput).focus({preventScroll:true});
  }
  if(isCurrent())listMarkerFeedback(listLibraryStatus,message);
 }catch(error){
  console.warn('Галерея маркеров:',error);
  if(isCurrent())listMarkerFeedback(listLibraryStatus,action?'Изменение галереи не сохранено.':'Не удалось прочитать галерею маркеров.',true);
 }
}
const listCounters=listPanelNode.querySelector('[data-list-counters]');
listCounters.innerHTML=listCounterStyles.map(([key,label])=>`<button type="button" class="linebtn" data-list-counter="${key}" title="${label}">${label}</button>`).join('');
for(const field of listPanelNode.querySelectorAll('[data-list-field]')){
 const key=field.dataset.listField;listPanelControls[key]=field;
 if(field.type==='number')Object.assign(field,{min:paragraphListMinimums[key]??0,max:paragraphListLimits[key],
  step:['listStart','listMarkerScale','listMarkerOpacity'].includes(key)?1:'any'});
}
const listScaleSlider=listPanelNode.querySelector('[data-list-scale-range]');
Object.assign(listScaleSlider,{min:paragraphListMinimums.listMarkerScale,max:paragraphListLimits.listMarkerScale,step:1});
const listSpacingSliders=listPanelNode.querySelectorAll('[data-list-spacing-range]');
for(const slider of listSpacingSliders){
 const key=slider.dataset.listSpacingRange;
 Object.assign(slider,{min:paragraphListMinimums[key]??0,max:Math.min(120,paragraphListLimits[key]),step:1});
}
const listColorButton=listPanelNode.querySelector('[data-list-color]');
function listPanelState(owner=listPanel){
 if(!owner)return null;
 if(!owner.applying&&!listOwnerValid(owner))
  return {...paragraphListDefaults,hasTarget:false,solid:false,emoji:false,color:'',opacity:100};
 const onlyKind=owner.existingModes?owner.mode:undefined;
 return paragraphListAppearance(owner.draft||owner.element,owner.range,owner.mode,onlyKind);
}
function paragraphListAppearance(element,range,mode,onlyKind){
 const selected=paragraphListState(element,range,{onlyKind});
 const state=selected||paragraphListDefaults,base=resolveRichTextStyle(element);
 const solid=(element.fillType||'solid')==='solid';
 const starts=new Set(paragraphRangeForSelection(element.text,range).map(p=>p.start));
 const emoji=mode==='bullet'&&normalizeParagraphRuns(element.text,element.paragraphRuns).some(({start,style})=>
  starts.has(start)&&(!onlyKind||style.listKind===onlyKind)&&isEmojiListMarker(style.listMarker));
 return {...state,hasTarget:!!selected&&state.listKind!=='none',solid,emoji,
  color:state.listMarkerColor==='inherit'?base.textColor:state.listMarkerColor,
  opacity:state.listMarkerOpacity==='inherit'?base.fillOpacity:state.listMarkerOpacity};
}
function syncListStylePanel(force=null){
 if(!listPanel)return;
 const state=listPanelState(),bullet=listPanel.mode==='bullet';
 const pressed=(button,value)=>button.setAttribute('aria-pressed',String(value));
 const match=(value,key)=>value==='mixed'?'mixed':value===key;
 listPanelNode.querySelector('[data-list-bullets]').hidden=!bullet;
 listPanelNode.querySelector('[data-list-ordered]').hidden=bullet;
 if(bullet){
  syncCustomListMarker();
  const marker=state.listMarker;
  const unsaved=marker!=='mixed'&&!isBuiltinListMarker(marker)&&!listMarkerLibrary.includes(marker);
  listUnsavedMarker.hidden=!unsaved;
  listUnsavedMarker.querySelector('bdi').textContent=unsaved?marker:'';
 }
 for(const button of listPanelNode.querySelectorAll('[data-list-mode],[data-list-marker],[data-list-counter],[data-list-reset]')){
  const {listMode,listMarker,listCounter,listReset}=button.dataset;
  if(listMode){
   pressed(button,listMode===listPanel.mode);
   button.disabled=!!listPanel.existingModes&&!listPanel.existingModes.includes(listMode);
  }
  if(listMarker){pressed(button,match(state.listMarker,listMarker));button.disabled=!state.hasTarget;}
  if(listCounter){pressed(button,match(state.listCounterStyle,listCounter));button.disabled=!state.hasTarget;}
  if(listReset){
   pressed(button,match(state[listReset],listReset==='listMarkerScale'?'auto':'inherit'));
   button.disabled=!state.hasTarget||(listReset==='listMarkerColor'?!state.solid||state.emoji:listReset==='listMarkerOpacity'&&!state.solid);
  }
 }
 for(const [key,input] of Object.entries(listPanelControls)){
  input.disabled=!state.hasTarget||(key==='listMarkerColor'?!state.solid||state.emoji:key==='listMarkerOpacity'&&!state.solid);
  if(document.activeElement===input&&input!==force)continue;
  const value=state[key],scale=key==='listMarkerScale',color=key==='listMarkerColor',opacity=key==='listMarkerOpacity';
  const effective=scale?(value===null?100:value):color?state.color:opacity?state.opacity:value;
  input.placeholder=value==='mixed'?'Mixed':(scale&&value==='auto'||key==='listStart'&&value===null)?'Auto':'';
  input.value=input.disabled||effective==='mixed'||effective==='auto'||effective===null?'':color?effective.toUpperCase():effective;
 }
 if(document.activeElement!==listScaleSlider||force===listScaleSlider)listScaleSlider.value=state.listMarkerScale==='mixed'?100:listMarkerPercent(state);
 listScaleSlider.setAttribute('aria-valuetext',state.listMarkerScale==='mixed'?'Mixed':state.listMarkerScale==='auto'?
  `Auto · ${state.listMarker==='mixed'&&bullet?'Mixed':listMarkerPercent(state)+'%'}`:`${listMarkerPercent(state)}%`);
 for(const slider of listSpacingSliders){
  const key=slider.dataset.listSpacingRange,value=state[key];
  if(document.activeElement!==slider||force===slider)slider.value=value==='mixed'?paragraphListDefaults[key]:value;
  slider.setAttribute('aria-valuetext',value==='mixed'?'Mixed':`${value} px`);
 }
 listScaleSlider.disabled=!state.hasTarget;
 for(const slider of listSpacingSliders)slider.disabled=!state.hasTarget;
 listMarkerApply.disabled ||= !state.hasTarget;
 listPanelNode.querySelector('[data-list-target-note]').hidden=state.hasTarget;
 listPanelNode.querySelector('[data-list-size-label]').textContent=bullet?'Размер маркера':'Размер номера';
 listPanelNode.querySelector('[data-list-color-label]').textContent=bullet?'Цвет маркера':'Цвет номера';
 listColorButton.disabled=!state.hasTarget||!state.solid||state.emoji;
 listColorButton.querySelector('span').style.backgroundColor=listColorButton.disabled||state.color==='mixed'?'':state.color;
 const hint=listPanelNode.querySelector('[data-list-color-hint]');
 hint.hidden=state.solid&&!state.emoji;
 hint.textContent=state.solid?'Цвет эмодзи задаёт системный шрифт. HEX доступен для монохромных маркеров.':
  'Цвет и прозрачность доступны при сплошной заливке текста.';
}
function positionListStylePanel(){
 if(!listPanel)return;
 const trigger=listPanelTrigger(listPanel);
 if(!trigger)return;
 const bounds=$('#rightPanel').getBoundingClientRect(),anchor=trigger.getBoundingClientRect();
 const stage=$('#stageScroller').getBoundingClientRect();
 // Keep the canvas center, floating docks and the stage's top toolbar
 // accessible even while the user leaves this panel open for editing.
 const minLeft=(stage.left+stage.right)/2+8;
 const left=Math.max(bounds.left,minLeft+listPanelNode.offsetWidth+8);
 positionInspectorSurface(listPanelNode,{left},anchor.top,Math.max(55,stage.top+8));positionTypographyPanel();
 if(currentPickerKey()==='_listMarker')repositionFillPopover();
}
function cancelListPreview(cancelGesture=true){
 const owner=listPanel;
 if(!owner)return;
 if(cancelGesture){owner.gestureEpoch++;owner.cancelSlider?.();}
 if(!owner.draft)return;
 owner.draft=null;owner.key=null;
 if(owner.session)owner.session.cancelParagraphPreview();
 else paint();
 syncListStylePanel(document.activeElement);
}
function closeListStylePanel(restoreFocus=false){
 const owner=listPanel;if(!owner||owner.closing)return;
 // Automatic lifecycle calls only cancel any preview. Visibility is a user
 // decision: the × button and Escape explicitly pass restoreFocus=true.
 if(!restoreFocus){if(owner.draft)cancelListPreview();else syncListStylePanel();return;}
 owner.closing=true;
 if(currentPickerKey()==='_listMarker')closeFillPopover();
 cancelListPreview();
 listPanel=null;listPanelNode.classList.add('hidden');positionTypographyPanel();
 syncParagraphListControls();
 if(restoreFocus)listPanelTrigger(owner)?.focus({preventScroll:true});
}
function changeParagraphList(owner,patch,final=true){
 if(!listOwnerValid(owner)){closeListStylePanel();return false;}
 const key=Object.keys(patch)[0],element=owner.element;
 if(owner.existingModes&&!paragraphListState(element,owner.range,{onlyKind:owner.mode}))return false;
 const geometry=!['listMarkerColor','listMarkerOpacity'].includes(key);
 if(!geometry){
  const state=listPanelState(owner);
  if(!state.solid||key==='listMarkerColor'&&state.emoji)return false;
 }
 const onlyKind=owner.existingModes?owner.mode:undefined;
 const next=applyParagraphListStyle(element,patch,owner.range,{useAutoMarkerScale:true,onlyKind});
 if(next===element){
  if(owner.key===key)cancelListPreview(false);
  return true;
 }
 if(owner.draft&&owner.key!==key)cancelListPreview();
 if(geometry&&next.autoFontSize)autoFitTextFont(next,{preserveSizeBase:true});
 owner.draft=final?null:next;owner.key=final?null:key;
 owner.applying=true;
 try{
  if(owner.session){
   if(!owner.session.applyParagraphProjection(next,{key,selection:owner.selection,final,geometry})){
    owner.session.cancelParagraphPreview();closeListStylePanel();return false;
   }
  }else if(final){
   restoreInlineElement(element,next);commit('Форматирование списка');syncInspectorFontFamily();
  }else paint();
  if(final)owner.revision=JSON.stringify(element);
 }finally{owner.applying=false;}
 syncParagraphListControls();
 syncListStylePanel();
 return true;
}
function openListMode(mode,fromInspector){
 let owner=listPanel;
 if(owner&&!listOwnerValid(owner)){closeListStylePanel();return;}
 if(!owner)owner=captureListOwner();
 if(!owner)return;
 let existingModes=owner.existingModes;
 if(mode==='settings'){
  existingModes=['bullet','ordered'].filter(onlyKind=>paragraphListState(owner.element,owner.range,{onlyKind}));
  if(!existingModes.length)return;
  mode=existingModes.includes(owner.mode)?owner.mode:existingModes[0];
 }else if(fromInspector)existingModes=null;
 else if(existingModes&&!existingModes.includes(mode))return;
 closeUnderlinePanel();
 if(owner===listPanel){
  if(currentPickerKey()==='_listMarker')closeFillPopover();
  cancelListPreview();
 }
 owner.existingModes=existingModes;
 if(!existingModes&&!changeParagraphList(owner,{listKind:mode}))return;
 if(mode==='none'){closeListStylePanel();return;}
 const switching=owner.mode!==mode;
 const opening=!listPanel;
 if(opening){
  closeFillPopover();
  listMarkerInput.value='';
  listMarkerFeedback(listLibraryStatus);
  listPanel=owner;
  listPanelNode.classList.remove('hidden');listPanelBody.scrollTop=0;
 }else if(switching){
  owner.scrollTop??={};
  owner.scrollTop[owner.mode]=listPanelBody.scrollTop;
 }
 owner.mode=mode;
 syncParagraphListControls();syncListStylePanel();
 if(mode==='bullet'&&(opening||switching))void refreshListMarkerLibrary(owner);
 if(fromInspector||switching)positionListStylePanel();
 if(switching)listPanelBody.scrollTop=owner.scrollTop?.[mode]??0;
 if(fromInspector)listPanelNode.querySelector('[data-list-mode="'+mode+'"]').focus({preventScroll:true});
}
$('#inspector').addEventListener('click',ev=>{
 const button=ev.target.closest('[data-list-kind],[data-list-settings]');
 if(button&&!button.disabled)openListMode(button.dataset.listKind??'settings',true);
});
listPanelNode.addEventListener('click',ev=>{
 const button=ev.target.closest('button');if(!button||button.disabled||!listPanel)return;
 const {listMode,listMarker,listCounter,listReset,listMarkerRemove}=button.dataset;
 const bullet=listPanel.mode==='bullet';
 if(button.hasAttribute('data-list-close'))closeListStylePanel(true);
 else if(listMode)openListMode(listMode,false);
 else if(bullet&&(listMarker||button===listMarkerApply)){
  const marker=listMarker||listMarkerInput.value;
  if(validateListMarker(marker))changeParagraphList(listPanel,{listMarker:marker});
 }else if(bullet&&(button===listMarkerAdd||listMarkerRemove)){
  if(!listOwnerValid(listPanel)){closeListStylePanel();return;}
  void refreshListMarkerLibrary(listPanel,listMarkerRemove?'remove':'add',listMarkerRemove||listMarkerInput.value,button);
 }
 else if(listCounter)changeParagraphList(listPanel,{listCounterStyle:listCounter});
 else if(listReset){
  changeParagraphList(listPanel,{[listReset]:paragraphListDefaults[listReset]??'auto'});
  syncListStylePanel(listPanelControls[listReset]);
 }else if(button===listColorButton){
  if(!listOwnerValid(listPanel)){closeListStylePanel();return;}
  cancelListPreview();openFillPopover('_listMarker',button);
  if(!$('#fillPopover').classList.contains('hidden'))$('#fillPopover [data-cp-part]')?.focus({preventScroll:true});
 }
});
function listFieldChange(input,final){
 const key=input.dataset.listField??input.dataset.listSpacingRange??(input===listScaleSlider?'listMarkerScale':null);
 if(!key||!listPanel||input.disabled)return;
 // Some native range controls continue moving the thumb after capture is lost.
 if(listSliderBlocked(input)){syncListStylePanel(input);return;}
 if(final&&listSliderBlocked(input,true))return;
 let value=input.type==='number'||input.type==='range'?input.valueAsNumber:null;
 if(key==='listMarkerColor')value=/^#[0-9a-f]{6}$/i.test(input.value.trim())?input.value.trim():null;
 if(input.checkValidity()&&(Number.isFinite(value)||typeof value==='string'||key==='listStart'&&input.value==='')){
  changeParagraphList(listPanel,{[key]:value},final);
 }else if(final&&listPanel.key===key)cancelListPreview();
 if(final)syncListStylePanel(input);
}
const listSliderSelector='[data-list-scale-range],[data-list-spacing-range]';
listPanelNode.addEventListener('pointerdown',ev=>{
 // A native range can emit input before the preceding field emits change on blur.
 if(ev.button===0&&ev.target.matches(listSliderSelector)&&document.activeElement?.matches('[data-list-field]')){
  ev.target.focus({preventScroll:true});
 }
},true);
const listSliderBlocked=previewSliderEvents(listPanelNode,listSliderSelector,()=>listPanel,cancelListPreview,input=>listFieldChange(input,true));
listPanelNode.addEventListener('input',ev=>{
 if(ev.target===listMarkerInput)syncCustomListMarker();
 else listFieldChange(ev.target,false);
});
for(const event of ['compositionstart','compositionend'])listMarkerInput.addEventListener(event,()=>{
 if(listPanel)listPanel.markerComposing=event==='compositionstart';
 syncCustomListMarker();
});
listPanelNode.addEventListener('change',ev=>listFieldChange(ev.target,true));
listPanelNode.addEventListener('keydown',ev=>{
 if(ev.key==='Enter'&&ev.target.matches('[data-list-field]')){
  if(!systemKey(ev))confirmFieldChange(ev);
  return;
 }
 const grid=ev.target.closest('[data-list-grid],[data-list-counters]');
 if(!grid||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(ev.key))return;
 const buttons=[...grid.querySelectorAll('button:not([data-list-marker-remove])')],index=buttons.indexOf(ev.target);
 if(index===-1)return;
 const columns=getComputedStyle(grid).gridTemplateColumns.split(' ').length;
 const next={ArrowLeft:index-1,ArrowRight:index+1,ArrowUp:index-columns,ArrowDown:index+columns,Home:0,End:buttons.length-1}[ev.key];
 ev.preventDefault();buttons[clamp(next,0,buttons.length-1)]?.focus();
});
$('#inspector').addEventListener('scroll',positionListStylePanel,{passive:true});
window.addEventListener('resize',()=>{
 if(listPanel&&!listOwnerValid(listPanel))closeListStylePanel();
 else positionListStylePanel();
});
document.addEventListener('compositionstart',ev=>{if(ev.target.id==='inlineWysiwyg')closeListStylePanel();},true);
// Dismiss only through the explicit close button or Escape. A click in the
// editor must be able to move the caret without closing list settings.
document.addEventListener('selectionchange',()=>{
 if(!listPanel||document.activeElement!==$('#inlineWysiwyg')||listPanel.applying)return;
 if(!listOwnerValid(listPanel)){closeListStylePanel();return;}
 syncParagraphListControls();syncListStylePanel();
},true);
window.addEventListener('keydown',ev=>{
 if(systemKey(ev)||modalOpen()||!listPanel||ev.key!=='Escape'||ev.isComposing)return;
 ev.preventDefault();ev.stopImmediatePropagation();
 if(currentPickerKey()==='_listMarker'&&!$('#fillPopover').classList.contains('hidden')){
  closeFillPopover();listColorButton.focus({preventScroll:true});
 }else closeListStylePanel(true);
},true);

function syncTextDecorationButtons(){
 for(const button of $$('[data-text-decoration]')){
  const state=textDecorationState(button.dataset.textDecoration);
  button.setAttribute('aria-pressed',String(state));button.classList.toggle('active',state===true);button.classList.toggle('mixed',state==='mixed');
  const mixed=button.querySelector('.decoration-mixed');if(mixed)mixed.textContent=state==='mixed'?'Mixed':'';
 }
}
function toggleTextDecoration(key){
 if(rejectMobileTextTarget(key))return;
 const value=textDecorationState(key)!==true;
 if(styleInlineSelection(key,value,true)){syncTextDecorationButtons();return}
 const layers=picked().filter(e=>e.type==='text'&&!isLayerLocked(e));if(!layers.length)return;
 if(app.wysiwyg){app.wysiwyg.applyLayerStyle({[key]:value},{key,final:true});syncTextDecorationButtons();return}
 if(app.inlineSession)recordInlineSession();
 for(const layer of layers){
  restoreTextRuns(layer,applyTextStyle(layer,0,layer.text.length,{[key]:null}).textRuns);
  layer[key]=value;
  // Preserve the historical painter for specialized modes without a migration.
  layer[key==='underline'?'mobileUnderline':'mobileStrike']=value;
 }
 if(app.inlineSession){app.inlineSession.formatted=true;recordInlineSession();positionInlineText();paint()}
 else commit();
 syncTextDecorationButtons();
}
function inlineSelectionStyle(){const e=active(),c=inlineStyleRange();return richTextSpans(e).find(span=>span.start<=c.start&&span.end>c.start)?.style||resolveRichTextStyle(e)}
function styleInlineLayer(key,value,final){
 if(!app.wysiwyg||!['fontSize','fontWeight','fontStyle','fontVariant','textColor','letterSpacing','lineHeight','w','h','underline','strikethrough'].includes(key))return false;
 let patch={[key]:value};
 if(['fontSize','letterSpacing','lineHeight','w','h'].includes(key)&&!(key==='lineHeight'&&isLineHeight(value))){
  const n=Number(value);if(!Number.isFinite(n)||key==='lineHeight'&&n<=0)return true;
  patch[key]=['fontSize','w','h'].includes(key)?Math.max(1,n):n;
 }
 if(key==='fontVariant'){const [weight,style]=String(value).split(':');patch={fontWeight:weight||'400',fontStyle:style||'normal'}}
 return app.wysiwyg.applyLayerStyle(patch,{key,final});
}
function styleInlineSelection(key,value,final){
 if(mobileTextGesture&&mobileTextGesture.key!==key)mobileTextFinishGesture();
 if(mobileV36Small()&&!app.wysiwyg&&mobileRangeKeys.has(key)){
  if(document.activeElement===$('#inlineText'))rememberInlineCaret();
  const target=mobileTextTarget(key);
  if(target.kind==='unsupported'){mobileTextCancelGesture();toast(target.reason);return true}
  if(target.kind==='range'){app.inlineCaret={start:target.start,end:target.end,direction:target.direction};if(mobileTextGestureKeys.has(key))return mobileTextPreviewGesture(key,value,final,target);}
 }

 if(!app.wysiwyg&&!mobileV36Small()&&app.editingId&&active()?.textAlign==='justify'&&['fontFamily','fontVariant','fontWeight','fontStyle','bold','italic','fontSize','textColor','letterSpacing','lineHeight','underline','strikethrough','strokeWidth','stroke','fillOpacity','strokeOpacity','strokeStyle'].includes(key)){
  rememberInlineCaret();const c=app.inlineCaret;
  if(c&&c.end>c.start){toast('Форматирование выделенного диапазона недоступно в текущем режиме. Снимите выделение для изменения всего слоя.');return true;}
 }

 // No selection: legacy textarea retains layer-wide stroke alpha/style.
 if(['strokeOpacity','strokeStyle'].includes(key)&&!app.wysiwyg)return false;
 if(app.wysiwyg&&['strokeWidth','stroke','fillOpacity','strokeOpacity','strokeStyle'].includes(key)&&!inlineStyleRange()){toast(key==='strokeStyle'?'Выделите фрагмент текста для изменения вида обводки':key==='fillOpacity'?'Выделите фрагмент текста для непрозрачности заливки':'Выделите фрагмент текста для обводки');return true;}
 if(!['fontFamily','fontVariant','fontWeight','fontStyle','bold','italic','fontSize','textColor','letterSpacing','lineHeight','underline','strikethrough','strokeWidth','stroke','fillOpacity','strokeOpacity','strokeStyle'].includes(key))return false;
 const c=inlineStyleRange(),e=active();if(!c||e?.id!==app.editingId)return false;
 if(key==='lineHeight'&&!supportsHorizontalTextLayout(e))return false;
 if(key==='strokeStyle'&&!['solid','dashed','dotted'].includes(value))return true;
 let patch={[key]:value};
 const session=app.inlineSession;
 if(!session.pendingStyle||session.pendingStyle.key!==key)session.pendingStyle={key,fontSize:e.fontSize,baseFontSize:e.textRunsBaseFontSize||e.fontSize};
 if(['fontSize','letterSpacing','lineHeight','strokeWidth','fillOpacity','strokeOpacity'].includes(key)&&!(key==='lineHeight'&&isLineHeight(value))){
  if(String(value).trim()==='')return true;
  const n=Number(value);if(!Number.isFinite(n)||key==='lineHeight'&&n<=0||['fillOpacity','strokeOpacity'].includes(key)&&(n<0||n>100))return true;
  patch[key]=key==='fontSize'?Math.max(1,n)*session.pendingStyle.baseFontSize/session.pendingStyle.fontSize:key==='strokeWidth'?Math.max(0,n):n;
 }
 if(key==='fontVariant'){const [weight,style]=String(value).split(':');patch={fontWeight:weight||'400',fontStyle:style||'normal',bold:null,italic:null}}
 if(key==='fontFamily'&&isSystemFont(value)){const [fontWeight,fontStyle]=regularVariant(value).split(':');Object.assign(patch,{fontWeight,fontStyle,bold:null,italic:null})}
 if(key==='fontWeight')patch.bold=null;
 if(key==='fontStyle')patch.italic=null;
 if(key==='bold')patch={fontWeight:value?'700':'400',bold:null};
 if(key==='italic')patch={fontStyle:value?'italic':'normal',italic:null};
 if(app.wysiwyg){
  if(app.wysiwyg.applyRangeStyle(patch,{key,final})){if(final)session.pendingStyle=null;return true;}
  if(!fallbackInlineWysiwyg('Стиль недоступен в WYSIWYG'))return true;
 }
 // Store the pre-action caret even when focus has already moved to a panel.
 app.inlineSession.states[app.inlineSession.index].caret=clone(c);
 const next=applyTextStyle(e,c.start,c.end,patch);
 if(mobileV36Small()&&JSON.stringify(next.textRuns)===JSON.stringify(e.textRuns)&&!(key==='fontSize'&&e.autoFontSize)){
  if(final){recordInlineSession();session.pendingStyle=null}return true;
 }
 app.inlineSession.formatted=true;
 // Formatting no longer switches rendering baselines or persists legacy mode.
 restoreTextRuns(e,next.textRuns);
 // A manual size uses the fitted scale, then opts out of fitting just like
 // the layer size field. Other fragments keep both their units and scale.
 if(key==='fontSize'){e.autoFontSize=false;document.querySelectorAll('[data-text-auto-font]').forEach(box=>box.checked=false)}
 retainRichTextSizeBase(e);if(!['underline','strikethrough','strokeWidth','stroke','fillOpacity','strokeOpacity','strokeStyle'].includes(key))autoFitTextFont(e);positionInlineText();restoreInlineCaret(false);
 if(final){recordInlineSession();session.pendingStyle=null}updateHistoryButtons();paint();return true;
}
// Ownership lasts through the native mouse/focus/click sequence, including
// touch compatibility events. The next pointer destination releases it.
let mobileContextPress=null;
document.addEventListener('pointerdown',ev=>{
 if(ev.isPrimary)mobileContextPress=null;
 if(!app.editingId)return;
 app.inlineToolPointer=!!ev.target.closest(inlineFormattingRoots);
 if(!app.inlineToolPointer)return;
 rememberInlineCaret();
 const button=ev.target.closest('#mobileContext button[data-mobile]');
 if(ev.isPrimary&&ev.pointerType==='touch'&&mobileTextSession&&button&&
    !['edit','layers','crop','replace'].includes(button.dataset.mobile)){
  // Blur moves the toolbar while the finger is still down. Keep native
  // focus and click ownership until activation, even if the viewport shifts.
  ev.preventDefault();
  mobileContextPress={button,doc:app.doc,slide:app.doc.activeSlideIndex,session:mobileTextSession};
  if(ev.isTrusted)try{button.setPointerCapture(ev.pointerId)}catch{}
  return;
 }
 pauseInlineTextInput();
},true);
document.addEventListener('mousedown',ev=>{
 if(!app.editingId||ev.button!==0||!ev.target.closest(inlineFormattingRoots))return;
 app.inlineToolPointer=true;rememberInlineCaret();
 if(document.activeElement===$('#inlineWysiwyg')&&ev.target.closest('#inspector [data-text-auto-font],#inspector .desktop-type-advanced>summary')){
  // Pointer activation keeps the native text range. Keyboard users can still tab to the disclosure.
  ev.preventDefault();return;
 }
 // Buttons can operate on the focused selection. Inputs/selects must retain
 // native focus, keyboard and text-selection behavior on desktop and Android.
 if((!mobileV36Small()&&document.activeElement===$('#inlineText')||app.wysiwyg&&(active()?.textAlign==='justify'&&ev.target.closest('[data-fill-open]')||ev.target.closest('[data-baseline-shift],[data-text-case],[data-list-kind],[data-list-settings],[data-list-marker],[data-text-decoration],[data-align=left],[data-align=hcenter],[data-align=right],[data-align=justify],[data-align=top],[data-align=vcenter],[data-align=bottom]')))&&ev.target.closest('button'))ev.preventDefault();
},true);
document.addEventListener('keydown',ev=>{
 if(ev.key!=='Escape')return;
 const gallery=ev.target.closest('[data-list-gallery][open]');if(!gallery)return;
 ev.preventDefault();ev.stopImmediatePropagation();gallery.open=false;gallery.querySelector('summary').focus();
},true);
document.addEventListener('keydown',ev=>{if(!editorKey(ev))return;if(app.editingId&&!ev.isComposing&&!mobileTextSession?.composing&&(ev.ctrlKey||ev.metaKey)&&ev.key==='Enter'&&(ev.target.closest(inlineFormattingRoots)||mobileTextSession?.formatting&&ev.target===document.body)){ev.preventDefault();ev.stopImmediatePropagation();closeInlineText();return;}if(app.inlineSession&&ev.key==='Escape'&&ev.target.id!=='zoomInput'&&!mobileV36Small()){ev.preventDefault();ev.stopImmediatePropagation();closeInlineText(true)}},true);

// Keep caret ownership when existing buttons operate on the selected text layer.
function rememberInlineCaret(capture=false){
 if(app.wysiwyg){try{const c=app.wysiwyg.rememberSelection();app.inlineCaret={start:Math.min(c.anchor,c.focus),end:Math.max(c.anchor,c.focus),direction:c.anchor>c.focus?'backward':'forward'};}catch{}syncInspectorFontFamily();return;}
 const e=$('#inlineText');
 // An explicit handoff/blur can capture without focus. Late native events from
 // an unfocused editor cannot replace the confirmed formatting snapshot.
 if(app.editingId&&!mobileTextSession?.formatting&&(document.activeElement===e||capture===true)){
  app.inlineCaret={start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection};
  rememberMobileTextTarget(capture);syncInspectorFontFamily();mobileV36SyncTextStyle();
 }
}
function restoreSelectionWithoutFocus(){
 if(app.wysiwyg||!app.editingId)return;
 const e=$('#inlineText'),c=app.inlineCaret;
 if(c){const start=Math.min(c.start,e.value.length),end=Math.min(c.end,e.value.length);if(e.selectionStart!==start||e.selectionEnd!==end||e.selectionDirection!==c.direction)e.setSelectionRange(start,end,c.direction);}
}
function enableInlineTextInput(){
 const e=active(),owner=mobileTextSession;
 if(!app.editingId||e?.id!==app.editingId||isLayerLocked(e)||owner&&(owner.doc!==app.doc||owner.element!==e))return false;
 if(owner)owner.formatting=false;
 if(mobileTextPaintTitles[mobileV36State.sub])mobileV36Close();
 const editor=$('#inlineText');editor.readOnly=false;editor.removeAttribute('inputmode');return true;
}
function resumeTextInputWithFocus(){if(app.mobileRichText){app.mobileRichText.view.focus();return}
 if(!app.editingId)return;
 if(app.wysiwyg){app.wysiwyg.focus();return;}
 if(!enableInlineTextInput())return;
 $('#inlineText').focus({preventScroll:true});restoreSelectionWithoutFocus();
}
function restoreInlineCaret(focus=!mobileV36Small()){
 // Existing desktop callers retain their focus policy. Mobile formatting,
 // including Undo, family/alignment and numeric Enter, never requests the IME.
 if(focus&&!mobileTextSession?.formatting)resumeTextInputWithFocus();else restoreSelectionWithoutFocus();
}
function pauseInlineTextInput(){
 if(!mobileV36Small()||app.wysiwyg||!app.editingId||!mobileTextSession)return;
 // Never force an unfinished IME composition to commit just to show a tool.
 if(mobileTextSession.composing)return;
 if(!mobileTextSession.formatting)rememberInlineCaret(true);
 const owner=mobileTextSession,revision=owner.revision;
 mobileTextSession.formatting=true;
 const e=$('#inlineText');e.inputMode='none';e.readOnly=true;if(document.activeElement===e)e.blur();
 // Some IMEs deliver their final input synchronously inside blur. Its text is
 // confirmed, but the pre-blur offsets are not a selection of that revision.
 if(owner.revision!==revision){owner.caret=null;app.inlineCaret=null;}
 restoreSelectionWithoutFocus();v41KeyboardViewport();
}
// A browser/IME focus notification is not an explicit request to type. Native
// input is enabled only before a real text tap or through the Edit command.
$('#inlineText').addEventListener('pointerdown',()=>{if(mobileTextSession?.formatting)enableInlineTextInput()},true);
// Keyboard navigation to a real panel field also hands off without refocusing
// the textarea. Pointer handoff normally happens earlier, before native blur.
document.addEventListener('focusin',ev=>{if(ev.target.closest(inlineFormattingRoots))pauseInlineTextInput()},true);
for(const type of ['select','keyup','input','pointerup'])$('#inlineText').addEventListener(type,rememberInlineCaret);
// Android's system handles can report only document selectionchange. Ignore
// events from panels and delayed select events after textarea blur.
document.addEventListener('selectionchange',rememberInlineCaret);
function resumeInlineTextFromButton(){if(mobileV36Small()&&!app.wysiwyg){restoreSelectionWithoutFocus();return}const focus=document.activeElement;if(app.editingId&&(focus===document.body||focus===$('#inlineText')||focus?.matches('button')))restoreInlineCaret()}
for(const root of [$('#mobileToolbars'),$('#mobilePropertyUI'),$('#zoomInBtn'),$('#zoomOutBtn'),$('#zoomLabel')])root.addEventListener('pointerdown',ev=>{
 if(app.editingId&&document.activeElement===$('#inlineText')&&mobileV36Small()&&ev.target.closest('button')){rememberInlineCaret();ev.preventDefault()}
},true);
function revealInlineText(){
 if(!app.editingId||!mobileV36Small())return;
 const edit=$(app.wysiwyg?'#inlineWysiwyg':'#inlineText');if(edit.classList.contains('boundary-inline-editor'))return;
 const stage=$('#stageScroller'),r=edit.getBoundingClientRect(),sr=stage.getBoundingClientRect(),vv=window.visualViewport;
 const top=Math.max(sr.top,vv?.offsetTop||0)+8;
 let bottom=Math.min(sr.bottom,(vv?.offsetTop||0)+(vv?.height||innerHeight),$('#mobileToolbars').getBoundingClientRect().top)-8;
 const panel=mobileV36.firstElementChild;if(panel&&mobileV36State.tool)bottom=Math.min(bottom,panel.getBoundingClientRect().top-8);
 if(bottom<=top)return;
 const left=Math.max(sr.left,vv?.offsetLeft||0)+8,right=Math.min(sr.right,(vv?.offsetLeft||0)+(vv?.width||innerWidth))-8;
 const dy=r.top<top?r.top-top:r.bottom>bottom?Math.min(r.top-top,r.bottom-bottom):0;
 const dx=r.left<left?r.left-left:r.right>right?Math.min(r.left-left,r.right-right):0;
 if(dx||dy){stage.scrollLeft+=dx;stage.scrollTop+=dy;positionInlineText()}
}
// Viewport changes include keyboard occlusion and orientation; scroll/paint cover selection and zoom.
window.addEventListener('resize',updateQuickBubble,{passive:true});
window.visualViewport?.addEventListener('resize',updateQuickBubble,{passive:true});
window.visualViewport?.addEventListener('scroll',updateQuickBubble,{passive:true});
const quickBubbleResize=new ResizeObserver(()=>updateQuickBubble());
for(const node of [$('#stageScroller'),$('#mobileToolbars')])quickBubbleResize.observe(node);
document.body.appendChild($('#quickBubble'));$('#stageScroller').addEventListener('scroll',()=>updateQuickBubble(),{passive:true});
// Selection begins before the canvas's drag handler; hide the bubble immediately
// so subsequent paint()/pointermove calls cannot float it over the moving layer.
canvas.addEventListener('pointerdown',ev=>{
 if(!mobileV36Small())return;
 quickBubbleCanvasPointers.add(ev.pointerId);
 updateQuickBubble();
},true);
// Run after canvas pointerup/cancel has finalized selection, including a tap
// without movement. Pointer capture can release outside the artboard.
function releaseQuickBubbleCanvasPointer(ev){
 if(quickBubbleCanvasPointers.delete(ev.pointerId))updateQuickBubble();
}
window.addEventListener('pointerup',releaseQuickBubbleCanvasPointer);
window.addEventListener('pointercancel',releaseQuickBubbleCanvasPointer);
canvas.addEventListener('lostpointercapture',releaseQuickBubbleCanvasPointer);
window.addEventListener('blur',()=>{
 if(!quickBubbleCanvasPointers.size)return;
 quickBubbleCanvasPointers.clear();updateQuickBubble();
});
$('#stageScroller').addEventListener('scroll',()=>{if(app.editingId)positionInlineText()},{passive:true});window.addEventListener('resize',()=>{if(app.editingId)positionInlineText()});
$('#quickBubble').addEventListener('pointerdown',ev=>ev.stopPropagation());
$('#quickBubble').addEventListener('click',ev=>{ev.stopPropagation();const a=ev.target.closest('[data-quick]');if(!a)return;const action=a.dataset.quick;if(action==='edit')openInlineText();if(action==='duplicate')duplicateElement();if(action==='delete')deleteElement();if(action==='group')groupSelected();if(action==='ungroup')ungroupSelected();if(action==='multi'){app.multiMode=!app.multiMode;updateQuickBubble();toast(app.multiMode?'Выбирай другие слои':'Множественный выбор выключен')}if(action==='lock')toggleLayerLocks()});
function fitCanvas(){if(!app.doc)return;const area=$('#stageScroller');const mobile=mobileV36Small(),gutter=mobile?8:34;const maxW=Math.max(80,area.clientWidth-gutter*2),maxH=Math.max(80,area.clientHeight-gutter*2);app.zoom=clamp(Math.min(maxW/app.doc.width,maxH/app.doc.height),.04,3);app.lastZoom=app.zoom;applyZoom();if(mobile)requestAnimationFrame(()=>{area.scrollLeft=Math.max(0,(area.scrollWidth-area.clientWidth)/2);area.scrollTop=Math.max(0,(area.scrollHeight-area.clientHeight)/2)})}
function applyZoom(anchor){const d=app.doc,ratio=Math.min(window.devicePixelRatio||1,8192/(d.width*app.zoom),8192/(d.height*app.zoom),Math.sqrt(24000000/(d.width*d.height*app.zoom*app.zoom))),stage=$('#stageScroller'),old=app.lastZoom||app.zoom;app.renderScale=ratio;const rect=canvas.getBoundingClientRect();const pointer=anchor||{x:stage.getBoundingClientRect().left+stage.clientWidth/2,y:stage.getBoundingClientRect().top+stage.clientHeight/2};const dx=(pointer.x-rect.left)/old,dy=(pointer.y-rect.top)/old;app.lastZoom=app.zoom;canvas.style.width=Math.max(1,d.width*app.zoom)+'px';canvas.style.height=Math.max(1,d.height*app.zoom)+'px';resizeStageSurface(d,ratio);$('#zoomLabel').textContent=Math.round(app.zoom*100)+'%';positionInlineText();updateQuickBubble();requestAnimationFrame(renderRulers);if(Math.abs(old-app.zoom)>.0001){const after=canvas.getBoundingClientRect();stage.scrollLeft+=(after.left+dx*app.zoom-pointer.x);stage.scrollTop+=(after.top+dy*app.zoom-pointer.y)}paint()}
function setZoom(z,anchor){if(!Number.isFinite(z))return;app.autoFit=false;if(app.editingId||mobileV36State.expanded)mobileV36State.userViewAdjusted=true;const keepText=!!app.editingId&&!anchor;if(keepText){const r=$(app.wysiwyg?'#inlineWysiwyg':'#inlineText').getBoundingClientRect();anchor={x:r.left+r.width/2,y:r.top+r.height/2}}app.zoom=clamp(z,.04,8);applyZoom(anchor);if(keepText)requestAnimationFrame(revealInlineText)}
function clientDocPoint(ev){const r=canvas.getBoundingClientRect();return {x:(ev.clientX-r.left)/app.zoom,y:(ev.clientY-r.top)/app.zoom}}
function rotateHandles(e){const z=29/app.zoom;return [[e.w/2,0,e.w/2,-z],[e.w/2,e.h,e.w/2,e.h+z],[0,e.h/2,-z,e.h/2],[e.w,e.h/2,e.w+z,e.h/2]]}
function hitHandle(e,p){if(e.isFxRegion)return null;const t=9/app.zoom,l=toLocal(e,p);if(rotateHandles(e).some(([x,y,ex,ey])=>Math.hypot(l.x-ex,l.y-ey)<12/app.zoom))return 'rotate';for(const [key,x,y] of handleCoords(e).filter(([k])=>k.length===2))if(Math.abs(l.x-x)<t&&Math.abs(l.y-y)<t)return key;if(l.x>=-t&&l.x<=e.w+t){if(Math.abs(l.y)<t)return 'n';if(Math.abs(l.y-e.h)<t)return 's'}if(l.y>=-t&&l.y<=e.h+t){if(Math.abs(l.x)<t)return 'w';if(Math.abs(l.x-e.w)<t)return 'e'}return null}
const penHitCtx=document.createElement('canvas').getContext('2d');
function hitElement(p){return [...app.doc.elements].reverse().find(e=>{if(e.isFxRegion||!isLayerVisible(e))return false;const l=toLocal(e,p);if(e.type==='vector'){try{const pth=makeVectorPath(e),vx=e.flipX?e.w-l.x:l.x,vy=e.flipY?e.h-l.y:l.y,winding=e.vectorFillRule==='nonzero'?'nonzero':'evenodd';return (e.fillType!=='none'&&penHitCtx.isPointInPath(pth,vx,vy,winding))||(Number(e.strokeWidth)>0&&(penHitCtx.lineWidth=Math.max(e.strokeWidth,12/app.zoom),penHitCtx.isPointInStroke(pth,vx,vy)))}catch(x){return l.x>=0&&l.x<=e.w&&l.y>=0&&l.y<=e.h}}if(e.type==='path'){if(l.x<-Math.max(12/app.zoom,e.strokeWidth||0)||l.y<-(12/app.zoom)||l.x>e.w+12/app.zoom||l.y>e.h+12/app.zoom)return false;pathFor(penHitCtx,e);penHitCtx.lineWidth=Math.max(10/app.zoom,e.strokeWidth||0);return (e.pathClosed&&e.fillType!=='none'&&penHitCtx.isPointInPath(l.x,l.y))||penHitCtx.isPointInStroke(l.x,l.y)}return l.x>=0&&l.x<=e.w&&l.y>=0&&l.y<=e.h})}
function snapMovement(dx,dy,originals){const bs=originals.map(boundsOf),start={x:Math.min(...bs.map(b=>b.x)),y:Math.min(...bs.map(b=>b.y)),right:Math.max(...bs.map(b=>b.right)),bottom:Math.max(...bs.map(b=>b.bottom))};const others=app.doc.elements.filter(e=>!e.isFxRegion&&e.visible&&!app.selectedIds.includes(e.id)).map(boundsOf),t=8/app.zoom;app.guides=[];const calc=(axis,delta)=>{const a=axis==='x'?[start.x,(start.x+start.right)/2,start.right]:[start.y,(start.y+start.bottom)/2,start.bottom];const anchors=axis==='x'?[0,app.doc.width/2,app.doc.width]:[0,app.doc.height/2,app.doc.height];for(const guide of app.doc.rulers||[])if(guide.axis===axis)anchors.push(guide.pos);for(const b of others)anchors.push(...(axis==='x'?[b.x,(b.x+b.right)/2,b.right]:[b.y,(b.y+b.bottom)/2,b.bottom]));let best=null;for(const v of a)for(const target of anchors){const diff=target-(v+delta);if(Math.abs(diff)<=t&&(!best||Math.abs(diff)<Math.abs(best.diff)))best={diff,pos:target}}if(best){app.guides.push({axis,pos:best.pos});return delta+best.diff}return delta};return {dx:calc('x',dx),dy:calc('y',dy)}}
function resizeElement(e,dr,p){const orig=dr.orig,st=toLocal(orig,dr.start),en=toLocal(orig,p);let dx=en.x-st.x,dy=en.y-st.y;const key=dr.handle,w=orig.w,h=orig.h;let l=0,r=w,t=0,b=h;if(key.includes('w'))l=dx;if(key.includes('e'))r=w+dx;if(key.includes('n'))t=dy;if(key.includes('s'))b=h+dy;
if(key.length===2){const sx=key.includes('e')?1:-1,sy=key.includes('s')?1:-1;const fx=sx*dx/w,fy=sy*dy/h;const f=1+(Math.abs(fx)>=Math.abs(fy)?fx:fy);const newW=Math.max(8,w*f),newH=Math.max(8,h*f);if(key.includes('w'))l=w-newW;else r=newW;if(key.includes('n'))t=h-newH;else b=newH}if(dr.altCenter){if(key.includes('e'))l=w-r;else if(key.includes('w'))r=w-l;if(key.includes('s'))t=h-b;else if(key.includes('n'))b=h-t}if(r-l<8){if(key.includes('w'))l=r-8;else r=l+8}if(b-t<8){if(key.includes('n'))t=b-8;else b=t+8}const rad=(orig.rotation||0)*Math.PI/180,dcx=(l+r-w)/2,dcy=(t+b-h)/2,cx=orig.x+w/2+dcx*Math.cos(rad)-dcy*Math.sin(rad),cy=orig.y+h/2+dcx*Math.sin(rad)+dcy*Math.cos(rad);e.w=Math.round(r-l);e.h=Math.round(b-t);e.x=Math.round(cx-e.w/2);e.y=Math.round(cy-e.h/2);autoFitTextFont(e)}
function cropFlippedLocal(e,p){
 const l=toLocal(e,p);
 return {x:e.flipX?e.w-l.x:l.x,y:e.flipY?e.h-l.y:l.y};
}
function cropHit(e,p){
 const r=cropImageRect(e);if(!r)return null;
 const q=cropLocalPoint(e,p,r),z=1/app.zoom,t=14*z;
 for(const [,,rx,ry] of cropRotateHandles(r,z))if(Math.hypot(q.x-rx,q.y-ry)<t)return 'cropRotate';
 for(const [key,x,y] of cropResizeHandles(r))if(Math.hypot(q.x-x,q.y-y)<=t)return 'cropScale-'+key;
 if(q.x>=-t&&q.x<=r.w+t){if(Math.abs(q.y)<t)return 'cropScale-n';if(Math.abs(q.y-r.h)<t)return 'cropScale-s';}
 if(q.y>=-t&&q.y<=r.h+t){if(Math.abs(q.x)<t)return 'cropScale-w';if(Math.abs(q.x-r.w)<t)return 'cropScale-e';}
 // Empty padding around the photo should not move the image.
 // The photo and the original mask area remain draggable.
 const l=cropFlippedLocal(e,p);
 return (q.x>=0&&q.x<=r.w&&q.y>=0&&q.y<=r.h)||
  (l.x>=0&&l.x<=e.w&&l.y>=0&&l.y<=e.h)?'cropMove':null;
}
function cropCursor(mode,e){
 if(mode==='cropRotate')return 'crosshair';
 if(mode==='cropMove')return 'move';
 if(!mode?.startsWith('cropScale-'))return 'default';
 const key=mode.slice('cropScale-'.length),directions={e:0,ne:-45,n:-90,nw:-135,w:180,sw:135,s:90,se:45};
 const mirrored=Boolean(e?.flipX)!==Boolean(e?.flipY);
 const localAngle=directions[key]+(e?.cropRotation||0);
 const worldAngle=(mirrored?(e?.flipX?180-localAngle:-localAngle):localAngle)+(e?.rotation||0);
 const angle=((worldAngle)%180+180)%180;
 return angle<22.5||angle>=157.5?'ew-resize':angle<67.5?'nwse-resize':angle<112.5?'ns-resize':'nesw-resize';
}
function cropLocalPoint(e,p,r){
 const l=cropFlippedLocal(e,p),a=-(e.cropRotation||0)*Math.PI/180,dx=l.x-r.cx,dy=l.y-r.cy;
 return {x:dx*Math.cos(a)-dy*Math.sin(a)+r.w/2,y:dx*Math.sin(a)+dy*Math.cos(a)+r.h/2};
}

const CROP_FIELDS=['imageFit','cropX','cropY','cropZoom','cropRotation','cropFlipX','cropFlipY'];
let cropSessionSeq=0;
function captureCropFields(e){
 const snap={};
 for(const key of CROP_FIELDS)if(Object.hasOwn(e,key))snap[key]=clone(e[key]);
 return snap;
}
function restoreCropFields(e,snap){
 if(!e||!snap)return;
 for(const key of CROP_FIELDS){
  if(Object.hasOwn(snap,key))e[key]=clone(snap[key]);
  else delete e[key];
 }
}
// The renderer may hold a draft in the live layer. History and persistence
// consume this projection, never those tentative fields. Resolve by document
// identity, not current selection, so background sessions stay isolated.
function cropSessionForDocument(doc){
 if(!doc)return null;
 if(app.doc?.id===doc.id&&app.cropSession)return app.cropSession;
 const tab=documentTabSession.tabs.find(t=>t.id===doc.id);
 return tab?.view?.cropSession||null;
}
function cropConfirmedDocument(doc){
 const session=cropSessionForDocument(doc);
 if(!session||session.docId!==doc.id)return doc;
 const confirmed=clone(doc);
 if((confirmed.activeSlideIndex??0)===session.slideIndex){
  restoreCropFields(confirmed.elements?.find(e=>e.id===session.elementId),session.before);
 }
 restoreCropFields(confirmed.slides?.[session.slideIndex]?.elements?.find(e=>e.id===session.elementId),session.before);
 return confirmed;
}
function isCropDrag(dr){
 return !!dr&&(dr.type==='cropMove'||dr.type==='cropRotate'||dr.type.startsWith('cropScale-'));
}
function cropSessionTarget(session=app.cropSession,doc=app.doc){
 if(!session||!doc||doc.id!==session.docId)return null;
 if((doc.activeSlideIndex??0)!==session.slideIndex)return null;
 return doc.elements.find(x=>x.id===session.elementId)||null;
}
function activeCropTarget(doc=app.doc){
 if(!app.cropMode)return null;
 const target=cropSessionTarget(app.cropSession,doc);
 if(!target||app.selected!==target.id||target.fillType!=='image'||!target.imageSrc||isLayerLocked(target,doc))return null;
 return target;
}
function releaseCropDrag(){
 const dr=app.drag;
 if(!isCropDrag(dr))return;
 app.drag=null; // Releasing capture must not let late events retain an owner.
 if(dr.pointerId!==undefined){
  try{if(canvas.hasPointerCapture?.(dr.pointerId))canvas.releasePointerCapture(dr.pointerId)}catch{}
  try{if($('#cropPreview')?.hasPointerCapture?.(dr.pointerId))$('#cropPreview').releasePointerCapture(dr.pointerId)}catch{}
  touchPointers.delete(dr.pointerId);
 }
 app.drag=null;
 app.guides=[];
}
function clearCropState(){
 releaseCropDrag();
 app.cropMode=false;app.cropSession=null;app.cropBefore=null;app.cropHover=null;
 const tab=liveDocumentTab();
 if(tab&&tab.doc===app.doc&&tab.view){
  tab.view.cropMode=false;tab.view.cropSession=null;tab.view.cropBefore=null;
 }
 canvas.style.cursor='default';
 $('#cropPreview').style.cursor='';
 $('#cropPreview').style.display='none';
 $('#cropActions').classList.add('hidden');
 $('.stage-column').classList.remove('crop-active');
 $('#stageViewport').style.padding='';
}
function cancelCropIfTargetLocked(){
 if(!app.cropMode&&!app.cropSession)return false;
 const target=cropSessionTarget(app.cropSession,app.doc);
 if(!target||isLayerLocked(target,app.doc)){
  exitCrop(false,{commitChange:false});
  return true;
 }
 return false;
}
function enterCrop(){const e=active();if(!e||!app.doc||isLayerLocked(e)||e.fillType!=='image'||!e.imageSrc)return;
 if(app.cropMode)exitCrop(false,{commitChange:false});
 if(app.saveTimer)void flushSave();
 const before=captureCropFields(e);
 app.cropSession={id:++cropSessionSeq,docId:app.doc.id,slideIndex:app.doc.activeSlideIndex??0,elementId:e.id,before};
 app.cropBefore=before;
 if(e.imageFit==='fit'){
   const im=getImage(e.imageSrc);
   if(im){const contain=Math.min(e.w/im.naturalWidth,e.h/im.naturalHeight),cover=Math.max(e.w/im.naturalWidth,e.h/im.naturalHeight);e.cropZoom=contain/cover;}
   e.cropX=0;e.cropY=0;
 }
 e.imageFit='crop';app.cropMode=true;app.cropHover=null;
 const tab=liveDocumentTab();
 if(tab&&tab.doc===app.doc&&tab.view){tab.view.cropMode=true;tab.view.cropSession=app.cropSession;tab.view.cropBefore=before}
 $('#cropPreview').style.cursor='default';$('#cropActions').classList.remove('hidden');$('.stage-column').classList.add('crop-active');hideInspector();paint();requestAnimationFrame(()=>{if(activeCropTarget()){centerStageCanvas();paint()}})}
function exitCrop(ok=true,{commitChange=true}={}){
 if(!app.cropMode&&!app.cropSession)return false;
 const session=app.cropSession,target=cropSessionTarget(session,app.doc);
 const canConfirm=ok&&!!target&&app.selected===target.id&&target.fillType==='image'&&!!target.imageSrc&&!isLayerLocked(target,app.doc);
 if(!canConfirm&&target&&session?.before)restoreCropFields(target,session.before);
 clearCropState();
 syncCurrentSlide();
 if(commitChange&&canConfirm)commit('Кадрирование фото');
 else saveSoon();
 refreshLayers();refreshInspector();refreshMobileTools();paint();
 return canConfirm;
}

// Pen tool: editable normalized cubic Bézier nodes. Existing drawings are still standard layers.
function penAnchor(x,y){return {x,y,inX:x,inY:y,outX:x,outY:y}}
function penWorldPoint(e,x,y){
 const lx=(e.flipX?1-x:x)*e.w,ly=(e.flipY?1-y:y)*e.h;
 const a=(e.rotation||0)*Math.PI/180,dx=lx-e.w/2,dy=ly-e.h/2;
 return {x:e.x+e.w/2+dx*Math.cos(a)-dy*Math.sin(a),y:e.y+e.h/2+dx*Math.sin(a)+dy*Math.cos(a)};
}
function penDocNodes(e){return (e.pathNodes||[]).map(n=>{
 const a=penWorldPoint(e,n.x,n.y),i=penWorldPoint(e,n.inX??n.x,n.inY??n.y),o=penWorldPoint(e,n.outX??n.x,n.outY??n.y);
 return {...a,inX:i.x,inY:i.y,outX:o.x,outY:o.y};
})}
function penLocalPoint(e,p){const l=toLocal(e,p);return {x:e.flipX?e.w-l.x:l.x,y:e.flipY?e.h-l.y:l.y}}

function penToObject(nodes,closed){
 const xs=nodes.flatMap(n=>[n.x,n.inX,n.outX]),ys=nodes.flatMap(n=>[n.y,n.inY,n.outY]);
 const minX=Math.min(...xs),minY=Math.min(...ys),maxX=Math.max(...xs),maxY=Math.max(...ys),w=Math.max(8,maxX-minX),h=Math.max(8,maxY-minY);
 const e=defaultElement('path');Object.assign(e,{x:minX,y:minY,w,h,name:closed?'Произвольная фигура':'Векторная линия',pathClosed:closed,fillType:closed?'solid':'none',fill:closed?'#ab92fb':'#ab92fb',stroke:'#6446db',strokeWidth:closed?2:5});
 e.pathNodes=nodes.map(n=>({x:(n.x-minX)/w,y:(n.y-minY)/h,inX:(n.inX-minX)/w,inY:(n.inY-minY)/h,outX:(n.outX-minX)/w,outY:(n.outY-minY)/h,smooth:!!n.smooth}));return e;
}
function reboundPath(e){ // Keep the original frame and transform. Control points may extend beyond the frame.
 for(const n of e.pathNodes||[])for(const k of ['x','y','inX','inY','outX','outY'])if(!Number.isFinite(n[k]))n[k]=n[k==='x'||k==='inX'||k==='outX'?'x':'y']||0;
}
function finishPen(closed=false){
 const draft=app.penDraft;if(!draft)return;
 app.penDraft=null;app.penHover=null;updateHistoryButtons();
 if(draft.nodes.length<2){paint();return}
 const e=penToObject(draft.nodes,closed);app.doc.elements.push(e);setSelected([e.id],true);app.penEditId=e.id;app.penNode=e.pathNodes.length-1;
 commit();refreshLayers();refreshInspector();refreshMobileTools();toast(closed?'Фигура замкнута':'Открытый контур создан');paint();
}
function penHitPoint(p,e){
 const nodes=penDocNodes(e),radius=12/app.zoom;let best=null;
 for(let i=0;i<nodes.length;i++){
  const n=nodes[i];for(const kind of ['anchor','in','out']){
   if(kind!=='anchor'&&Math.hypot(n[kind+'X']-n.x,n[kind+'Y']-n.y)<1/app.zoom)continue;
   const target=kind==='anchor'?n:{x:n[kind+'X'],y:n[kind+'Y']};const distance=Math.hypot(p.x-target.x,p.y-target.y);
   if(distance<=radius&&(!best||distance<best.distance))best={i,kind,distance};
  }
 }return best;
}
function penDraftHistory(dir){
 const draft=app.penDraft;if(!draft)return false;
 const from=dir<0?draft.undoStack:draft.redoStack,to=dir<0?draft.redoStack:draft.undoStack;
 if(!from?.length)return false;
 to.push(clone(draft.nodes));draft.nodes=from.pop();app.penNode=draft.nodes.length-1;
 updateHistoryButtons();paint();return true;
}
function penSetNodeType(e,i,toSmooth){
 const ns=e.pathNodes,n=ns[i];if(!n)return;
 if(!toSmooth){n.inX=n.outX=n.x;n.inY=n.outY=n.y;n.smooth=false;return}
 const prev=ns[i-1]||(e.pathClosed?ns[ns.length-1]:null),next=ns[i+1]||(e.pathClosed?ns[0]:null);
 let dx=(next?.x??n.x)-(prev?.x??n.x),dy=(next?.y??n.y)-(prev?.y??n.y);
 const len=Math.hypot(dx*e.w,dy*e.h);if(len<0.0001){dx=.1;dy=0}else{dx/=Math.hypot(dx,dy);dy/=Math.hypot(dx,dy)}
 const d1=prev?Math.hypot((n.x-prev.x)*e.w,(n.y-prev.y)*e.h)/3:0;
 const d2=next?Math.hypot((n.x-next.x)*e.w,(n.y-next.y)*e.h)/3:0;
 const magnitude=Math.max(12,Math.min(e.w,e.h)*.08);
 n.inX=n.x-dx*(d1||magnitude)/e.w;n.inY=n.y-dy*(d1||magnitude)/e.h;
 n.outX=n.x+dx*(d2||magnitude)/e.w;n.outY=n.y+dy*(d2||magnitude)/e.h;n.smooth=true;
}
function penToggleNode(e,index){const n=e.pathNodes[index];if(!n)return;
 const smooth=!!n.smooth||Math.hypot(n.inX-n.x,n.inY-n.y)>1e-5||Math.hypot(n.outX-n.x,n.outY-n.y)>1e-5;
 penSetNodeType(e,index,!smooth);app.penNode=index;commit();refreshInspector();paint();
 toast(smooth?'Угловая точка':'Плавная точка');
}

// v0.29: a single owner for temporary tool popovers.
function closeToolPopovers(except=''){
 const nodes={selection:'#selectionMenu',shapes:'#shapeTray',resources:'#assetsPopover',history:'#historyPopover'};
 for(const [key,sel] of Object.entries(nodes)){
  if(key===except)continue;
  const el=document.querySelector(sel);if(el)el.classList.add('hidden');
 }
 if(except!=='shapes')document.querySelector('#dockShapes')?.setAttribute('aria-expanded','false');
 if(except!=='history')document.querySelector('#historyToggle')?.setAttribute('aria-expanded','false');
}
function openToolPopover(which){if(mobileV36Small())closeMobileOverlays(which);closeToolPopovers(which);syncMobileOverlayState()}
// Close floating tool menus when interacting with the canvas, sidebars or empty space.
document.addEventListener('pointerdown',ev=>{
 if(mobileV36Small()&&ev.pointerType==='touch'&&ev.target.closest('#stageScroller'))return;
 if(!ev.target.closest('#dockText,#textModeMenu'))$('#textModeMenu').classList.add('hidden');if(ev.target.closest('#shapeTray,#selectionMenu,#assetsPopover,#historyPopover,#inkPopover,#textModeMenu'))return;if(!ev.target.closest('#dockBrush,[data-mobile=brushSettings]'))$('#inkPopover').classList.add('hidden');
 // Buttons on the dock must handle their own toggle on click, including mobile controls.
 if(ev.target.closest('#dockShapes,#mobileShapeBtn,#dockAssets,#assetsBtn,#historyToggle,#selectKindBtn,#dockMarquee,[data-mobile="shapes"],[data-mobile="assets"]'))return;
 closeToolPopovers();
});



function showBrushContext(ev){const box=$('#brushContext');box.classList.remove('hidden');const x=ev.clientX,y=ev.clientY;box.style.left=Math.max(8,Math.min(innerWidth-350,x))+'px';box.style.top=Math.max(8,Math.min(innerHeight-250,y))+'px';syncBrushContext()}
function syncBrushContext(){const st=app.inkSettings;$('#brushQuickSize').value=st.size;$('#brushQuickSizeNum').value=st.size;$('#brushQuickHardness').value=st.hardness;$('#brushQuickHardnessValue').textContent=st.hardness+'%';$('#brushQuickAlpha').value=st.alpha;$('#brushQuickAlphaValue').textContent=st.alpha+'%';const profiles=$('#brushQuickProfiles');profiles.innerHTML=INK_PROFILES.map(([id,label,path])=>`<button type="button" class="brush-quick-profile ${id===st.profile?'selected':''}" data-brush-quick-profile="${id}" title="${label}" aria-pressed="${id===st.profile}"><svg viewBox="0 0 50 18"><path d="${path}" stroke-width="${id==='marker'?7:id==='calligraphy'?5:3}"/></svg><span>${label}</span></button>`).join('')}
$('#brushContext').addEventListener('input',ev=>{const st=app.inkSettings,t=ev.target;switch(t.id){case 'brushQuickSize':case 'brushQuickSizeNum':st.size=clamp(Number(t.value)||1,1,5000);break;case 'brushQuickHardness':st.hardness=clamp(Number(t.value),0,100);break;case 'brushQuickAlpha':st.alpha=clamp(Number(t.value),0,100);break;}inkPersist();inkRefreshUI();syncBrushContext();inkMoveCursor(lastInkPointer)});
$('#brushQuickProfiles').addEventListener('click',ev=>{const btn=ev.target.closest('[data-brush-quick-profile]');if(!btn)return;app.inkSettings.profile=btn.dataset.brushQuickProfile;inkPersist();inkRefreshUI();syncBrushContext()});
document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('#brushContext'))$('#brushContext').classList.add('hidden')},true);
canvas.addEventListener('contextmenu',ev=>{if(app.inkTool==='brush'){ev.preventDefault();ev.stopPropagation();}} ,{capture:true});

let inkPopoverOpenedWithTool=false;
function toggleInkPopover(){
 inkPopoverOpenedWithTool=false;
 $('#inkPopover').classList.toggle('hidden');
}
function inkSetTool(type,{showSettings=!mobileV36Small()}={}){cancelRegionEffects();
 if(type==='brush'&&!app.maskEditId&&active()?.imageSrc&&!isLayerLocked(active())){
  toast('Мазок превратит фото в растровый слой. Чтобы сохранить исходник, создай новый слой.');
 }
 if(app.inkTool===type){toggleInkPopover();return}
 activateMove();app.inkTool=type;app.inkDraft=null;closeToolPopovers();inkRefreshUI();inkPopoverOpenedWithTool=showSettings;$('#inkPopover').classList.toggle('hidden',!showSettings);toolDockState();canvas.style.cursor='crosshair';paint();}
function inkStop(){inkCancel();if(!app.inkTool)return;document.body.classList.remove('ink-cursor-on');app.inkTool=null;app.inkDraft=null;$('#inkPopover').classList.add('hidden');$('#brushContext').classList.add('hidden');toolDockState()}
const INK_PROFILES=[['round','Smooth','M4 9 Q28 9 46 9'],['taper','Tapered','M4 9 Q24 2 46 9'],['calligraphy','Calligraphy','M4 14 L45 4'],['marker','Marker','M4 10 L45 10'],['chalk','Chalk','M4 8 L9 10 L12 7 L18 11 L23 6 L30 12 L36 8 L46 10'],['spray','Spray','M7 8h1M15 3h1M24 12h1M31 6h1M39 14h1'],['dashed','Dashed','M4 9h9 M19 9h9 M34 9h11'],['dotted','Dotted','M8 9h1 M19 9h1 M30 9h1 M41 9h1']];
function inkPersist(){try{localStorage.setItem('kartochnaya-ink-v1',JSON.stringify(app.inkSettings))}catch(_){}}
function inkRefreshColor(){const st=app.inkSettings,s=$('#inkColorSwatch'),v=$('#inkColorHex'),maskMode=!!app.maskEditId;const color=maskMode?app.maskPaintColor:st.color;if(s)s.style.background=hexAlpha(color,st.alpha);if(v)v.textContent=color.toUpperCase();if($('#inkColorTrigger'))$('#inkColorTrigger').disabled=maskMode;if($('#maskBWControls'))$('#maskBWControls').classList.toggle('hidden',!maskMode);if($('#maskBWBlack'))$('#maskBWBlack').style.borderColor=maskMode&&color==='#000000'?'#bf9bff':'#76618e';if($('#maskBWWhite'))$('#maskBWWhite').style.borderColor=maskMode&&color==='#ffffff'?'#bf9bff':'#76618e';if($('#inkAlpha'))$('#inkAlpha').value=st.alpha;if($('#inkAlphaOut'))$('#inkAlphaOut').textContent=st.alpha+'%'}
function inkRefreshUI(){const st=app.inkSettings,e=app.inkTool;$('#inkTitle').textContent=app.maskEditId?'Кисть · Маска':'Кисть';$('#maskBWControls').classList.toggle('hidden',!app.maskEditId);$('#inkSize').value=st.size;$('#inkSizeNum').value=$('#inkSize').value;$('#inkPaintSettings').classList.remove('hidden');inkRefreshColor();$('#inkHardness').value=st.hardness??100;$('#inkHardnessOut').textContent=(st.hardness??100)+'%';$('#inkSmoothing').value=st.smoothing;$('#inkSmoothOut').textContent=st.smoothing+'%';$('#inkProfile').value=st.profile;$('#inkProfiles').innerHTML=INK_PROFILES.map(([id,name,path])=>`<button type="button" class="ink-profile-btn ${id===st.profile?'selected':''}" data-ink-profile="${id}" title="${name}"><svg viewBox="0 0 50 18"><path d="${path}" stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none"/></svg>${name}</button>`).join('');}
$('#dockBrush').addEventListener('click',()=>{if(app.inkTool==='brush')toggleInkPopover();else inkSetTool('brush')});
$('#maskBWBlack').onclick=()=>{app.maskPaintColor='#000000';inkRefreshColor()};$('#maskBWWhite').onclick=()=>{app.maskPaintColor='#ffffff';inkRefreshColor()};
$('#inkClose').onclick=()=>$('#inkPopover').classList.add('hidden');
$('#inkColorTrigger').onclick=ev=>{ev.stopPropagation();openFillPopover('_ink',$('#inkColorTrigger'))};
$('#inkProfiles').addEventListener('click',ev=>{const btn=ev.target.closest('[data-ink-profile]');if(!btn)return;app.inkSettings.profile=btn.dataset.inkProfile;inkPersist();inkRefreshUI()});
for(const id of ['inkSize','inkSizeNum','inkAlpha','inkHardness','inkProfile','inkSmoothing'])$('#'+id).addEventListener('input',e=>{const st=app.inkSettings;if(e.target.id==='inkSize'||e.target.id==='inkSizeNum'){const v=clamp(Number(e.target.value)||1,1,5000);st.size=v;$('#inkSize').value=v;$('#inkSizeNum').value=v}else if(e.target.id==='inkAlpha'){st.alpha=clamp(Number(e.target.value),0,100);inkRefreshColor()}else if(e.target.id==='inkHardness'){st.hardness=clamp(Number(e.target.value),0,100);$('#inkHardnessOut').textContent=st.hardness+'%'}else if(e.target.id==='inkProfile'){st.profile=e.target.value;inkRefreshUI()}else{st.smoothing=clamp(Number(e.target.value),0,100);$('#inkSmoothOut').textContent=st.smoothing+'%'}inkPersist();inkMoveCursor(lastInkPointer)});
try{const saved=JSON.parse(localStorage.getItem('kartochnaya-ink-v1')||'null');if(saved)Object.assign(app.inkSettings,saved)}catch(_){}
// Brush cursor is drawn in screen pixels: diameter = document radius * zoom. No canvas zoom rounding.
let lastInkPointer=null;
function inkMoveCursor(ev){if(ev?.clientX!==undefined)lastInkPointer={clientX:ev.clientX,clientY:ev.clientY};if(!app.inkTool||!lastInkPointer)return;const cur=$('#inkCursor');const n=app.inkSettings.size;const dia=Math.max(1,Number(n)||1)*app.zoom;cur.style.width=dia+'px';cur.style.height=dia+'px';cur.style.left=lastInkPointer.clientX+'px';cur.style.top=lastInkPointer.clientY+'px'}
function inkCursorOn(ev){if(!app.inkTool)return;const rect=canvas.getBoundingClientRect();const inside=ev.clientX>=rect.left&&ev.clientX<=rect.right&&ev.clientY>=rect.top&&ev.clientY<=rect.bottom;document.body.classList.toggle('ink-cursor-on',inside);if(inside)inkMoveCursor(ev)}
$('#stageScroller').addEventListener('pointermove',inkCursorOn,true);
$('#stageScroller').addEventListener('pointerleave',()=>document.body.classList.remove('ink-cursor-on'),true);
function inkSmoothPoints(pts,percent){if(pts.length<3)return pts.map(p=>({...p}));const amount=clamp(percent/100,0,1);const out=[{...pts[0]}];for(let i=1;i<pts.length-1;i++){const a=pts[i-1],b=pts[i],c=pts[i+1],t=.40*amount;out.push({...b,x:b.x*(1-2*t)+(a.x+c.x)*t,y:b.y*(1-2*t)+(a.y+c.y)*t})}out.push({...pts.at(-1)});return out}
function inkToElement(draft){let pts=inkSmoothPoints(draft.points,draft.settings.smoothing);if(pts.length<2){const p=pts[0];if(!p)return null;pts=[p,{x:p.x+.2,y:p.y+.2,time:p.time+1}]}
 const nodes=pts.map((p,i)=>{const prev=pts[Math.max(0,i-1)],next=pts[Math.min(pts.length-1,i+1)],dx=(next.x-prev.x)/6,dy=(next.y-prev.y)/6;return {x:p.x,y:p.y,inX:p.x-dx,inY:p.y-dy,outX:p.x+dx,outY:p.y+dy,smooth:true}});
 const e=penToObject(nodes,false),pad=draft.settings.size/2+2;e.name='Мазок кистью';e.stroke=draft.settings.color;e.strokeOpacity=draft.settings.alpha;e.strokeWidth=draft.settings.size;e.fillType='none';e.inkProfile=draft.settings.profile;e.inkTool='brush';e.inkPoints=pts.map(p=>({x:(p.x-e.x)/e.w,y:(p.y-e.y)/e.h,time:p.time}));e.inkSmoothing=draft.settings.smoothing;e.inkHardness=draft.settings.hardness??100;
 return e}
function inkRibbonPath(e){const pts=e.inkPoints||[];if(pts.length<2)return null;const size=Number(e.strokeWidth)||1,n=pts.length,profile=e.inkProfile||'round',left=[],right=[];for(let i=0;i<n;i++){const p=pts[i],before=pts[Math.max(0,i-1)],after=pts[Math.min(n-1,i+1)],vx=(after.x-before.x)*e.w,vy=(after.y-before.y)*e.h,vl=Math.hypot(vx,vy)||1,nx=-vy/vl,ny=vx/vl,t=i/(n-1);let f=1;if(profile==='taper')f=.06+.94*Math.min(1,t*8,(1-t)*8);if(profile==='calligraphy')f=Math.max(.18,Math.abs((nx+ny)/Math.sqrt(2)));if(profile==='marker')f=.65;if(profile==='calligraphy'||profile==='taper'){const dt=Math.max(1,(p.time||0)-(before.time||0));const speed=Math.hypot((p.x-before.x)*e.w,(p.y-before.y)*e.h)/dt;f*=Math.max(.55,Math.min(1,1-speed*.012))}const radius=size*.5*f;const x=p.x*e.w,y=p.y*e.h;left.push([x+nx*radius,y+ny*radius]);right.push([x-nx*radius,y-ny*radius])}const path=new Path2D();path.moveTo(...left[0]);for(const p of left.slice(1))path.lineTo(...p);for(const p of right.reverse())path.lineTo(...p);path.closePath();return path}
function inkDetRand(seed){const v=Math.sin(seed*127.1+9.31)*43758.5453;return v-Math.floor(v)}
function drawInkPath(c,e){if(e.inkTool!=='brush'||!e.inkPoints?.length)return false;const profile=e.inkProfile||'round';
 if(profile==='round')return false;
 if(profile==='dashed'||profile==='dotted'){c.save();pathFor(c,e);c.lineWidth=e.strokeWidth;c.lineJoin='round';c.lineCap='round';c.strokeStyle=hexAlpha(e.stroke,e.strokeOpacity??100);c.setLineDash(profile==='dashed'?[e.strokeWidth*2.3,e.strokeWidth*1.25]:[.1,e.strokeWidth*1.45]);c.stroke();c.restore();return true}
 if(profile==='spray'){c.save();c.globalAlpha*=clamp((e.strokeOpacity??100)/100,0,1)*.17;c.fillStyle=e.stroke||'#ffffff';const pts=e.inkPoints,s=e.strokeWidth;for(let i=0;i<pts.length;i++){const p=pts[i];for(let k=0;k<Math.min(75,Math.ceil(s*1.8));k++){const ang=inkDetRand(i*57+k*3+1)*Math.PI*2,r=Math.sqrt(inkDetRand(i*61+k*11+2))*s*.58;c.beginPath();c.arc(p.x*e.w+Math.cos(ang)*r,p.y*e.h+Math.sin(ang)*r,Math.max(.4,s*.024),0,Math.PI*2);c.fill()}}c.restore();return true}
 const ribbon=inkRibbonPath(e);if(!ribbon)return false;
 c.save();c.globalAlpha*=clamp((e.strokeOpacity??100)/100,0,1)*(profile==='marker'?.48:1);c.fillStyle=e.stroke||'#fff';c.fill(ribbon);
 if(profile==='chalk'){c.globalCompositeOperation='destination-out';const pts=e.inkPoints,s=e.strokeWidth;c.fillStyle='#000';for(let i=0;i<pts.length;i++){const p=pts[i];for(let j=0;j<Math.min(30,Math.ceil(s));j++){const a=inkDetRand(i*43+j*3+4)*Math.PI*2,r=Math.sqrt(inkDetRand(i*49+j*5+5))*s*.54;c.globalAlpha=.22+inkDetRand(i*17+j*13)*.45;c.beginPath();c.arc(p.x*e.w+Math.cos(a)*r,p.y*e.h+Math.sin(a)*r,Math.max(.3,s*.025),0,Math.PI*2);c.fill()}}}
 c.restore();return true}
// The preview owns one display-resolution surface and one pending frame. Points
// stay in document coordinates; zoom/DPR changes resize only this same surface.
let inkPreviewFrame=0,inkPreviewPath=null,inkPreviewCount=0;
function clearInkPreview(){
 if(inkPreviewFrame)cancelAnimationFrame(inkPreviewFrame);inkPreviewFrame=0;
 inkPreviewPath=null;inkPreviewCount=0;
 const preview=$('#inkPreview');preview.classList.add('hidden');
 if(preview.width||preview.height){preview.width=0;preview.height=0}
}
function releaseInkPointer(draft,keepPointers=false){
 if(!draft)return;
 if(!keepPointers)touchPointers.delete(draft.pointerId);
 if(canvas.hasPointerCapture(draft.pointerId))canvas.releasePointerCapture(draft.pointerId);
}
function inkCancel(keepPointers=false){const draft=app.inkDraft;app.inkDraft=null;clearInkPreview();releaseInkPointer(draft,keepPointers)}
function validInkDraft(draft){return draft&&draft.document===app.doc&&draft.elements===app.doc.elements&&app.inkTool==='brush'&&!app.maskEditId&&active()===draft.target&&(!draft.target||!isLayerLocked(draft.target))}
function scheduleInkPreview(){
 if(!app.inkDraft)return;
 if(!validInkDraft(app.inkDraft)){inkCancel();return}
 if(!inkPreviewFrame)inkPreviewFrame=requestAnimationFrame(renderInkPreview);
}
function renderInkPreview(){
 inkPreviewFrame=0;
 if(!validInkDraft(app.inkDraft)){inkCancel();return}
 const preview=$('#inkPreview'),d=app.inkDraft;
 if(preview.width!==canvas.width||preview.height!==canvas.height){preview.width=canvas.width;preview.height=canvas.height}
 preview.style.width=canvas.style.width;preview.style.height=canvas.style.height;
 preview.classList.remove('hidden');
 // Extend the path only with newly received samples. Stroke it once on a clear
 // surface so crossings keep the old single-stroke alpha, including short taps.
 if(!inkPreviewPath){inkPreviewPath=new Path2D();inkPreviewPath.moveTo(d.points[0].x,d.points[0].y);inkPreviewCount=1}
 for(;inkPreviewCount<d.points.length;inkPreviewCount++){const p=d.points[inkPreviewCount];inkPreviewPath.lineTo(p.x,p.y)}
 const c=preview.getContext('2d');c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,preview.width,preview.height);
 const scale=app.zoom*(app.renderScale||1);c.setTransform(scale,0,0,scale,0,0);inkOverlay(c);
}
function inkDown(ev,p){
 if(app.inkTool!=='brush')return false;
 if(app.inkDraft)return true;
 if(app.maskEditId)return true;
 // Preview is transient. Do not flatten a photo or insert a blank raster on pointerdown.
 const target=active();if(isLayerLocked(target)){rejectLocked();return true}
 clearInkPreview();
 app.inkDraft={tool:'brush',document:app.doc,elements:app.doc.elements,pointerId:ev.pointerId,target,targetId:target?.id,settings:clone(app.inkSettings),points:[{x:p.x,y:p.y,time:performance.now()}]};
 canvas.setPointerCapture(ev.pointerId);scheduleInkPreview();return true;
}
function inkMove(ev,p){
 if(app.inkTool!=='brush')return false;inkMoveCursor(ev);
 const draft=app.inkDraft;if(!draft||draft.pointerId!==ev.pointerId)return true;
 if(!validInkDraft(draft)){inkCancel();return true}
 const samples=ev.getCoalescedEvents?.()||[],now=performance.now();
 for(const sample of samples){const point=clientDocPoint(sample);inkAppendPoint(draft,point,now-Math.max(0,ev.timeStamp-sample.timeStamp))}
 inkAppendPoint(draft,p,now);scheduleInkPreview();return true;
}
function inkAppendPoint(draft,p,time){const q=draft.points.at(-1);if(Math.hypot(q.x-p.x,q.y-p.y)>.8/app.zoom)draft.points.push({x:p.x,y:p.y,time})}
function inkEnd(){const draft=app.inkDraft;if(!draft)return false;if(!validInkDraft(draft)){inkCancel();return false}app.inkDraft=null;clearInkPreview();releaseInkPointer(draft);
 const stroke=inkToElement(draft),target=stroke&&currentPaintLayer();
 if(target&&stroke){
  const cv=document.createElement('canvas');cv.width=app.doc.width;cv.height=app.doc.height;
  const c=cv.getContext('2d');const original=rasterCache.get(target.rasterSrc)||getImage(target.rasterSrc);
  if(original)c.drawImage(original,0,0,cv.width,cv.height);
  // Render with the same brush profile / softness as a standalone ink stroke,
  // then flatten it into the active raster layer; one committed history step per stroke.
  paintMaskedBase(c,stroke,app.doc);
  target.rasterSrc=cv.toDataURL('image/png');rememberRaster(target.rasterSrc,cv);
  setSelected([target.id],true);commit('Мазок кистью');refreshLayers();refreshInspector();
 }
 paint();return true;
}
// Legacy erase masks remain supported when opening older JSON projects.
function applyLayerEraseMask(c,e,d){const live=null;const paths=[...(e.erasePaths||[]),...(live?.length?[live]:[])];if(!paths.length)return;const r=(e.rotation||0)*Math.PI/180;
 c.save();c.globalAlpha=1;c.globalCompositeOperation='destination-out';c.translate(e.x+e.w/2,e.y+e.h/2);c.rotate(r);c.scale(e.flipX?-1:1,e.flipY?-1:1);c.translate(-e.w/2,-e.h/2);c.fillStyle='#000';c.strokeStyle='#000';c.lineCap='round';c.lineJoin='round';
 for(const path of paths){if(!path?.length)continue;c.beginPath();const first=path[0];c.lineWidth=Math.max(.5,(first.r||1)*2);c.moveTo(first.x,first.y);for(const pt of path.slice(1))c.lineTo(pt.x,pt.y);if(path.length===1)c.lineTo(first.x+.001,first.y+.001);c.stroke()}
 c.restore()}
function inkOverlay(c){const d=app.inkDraft;if(!d||!inkPreviewPath)return;c.save();c.globalAlpha=(d.settings.alpha??100)/100;c.strokeStyle=d.settings.color;c.lineWidth=d.settings.size;c.lineCap='round';c.lineJoin='round';if(d.points.length===1){const p=d.points[0];c.beginPath();c.moveTo(p.x,p.y);c.lineTo(p.x+.01,p.y+.01);c.stroke()}else c.stroke(inkPreviewPath);c.restore()}
function syncDrawingTools(){
 if(!mobileV36Small()||!app.doc)return;
 const drawing=app.inkTool==='brush'?'brush':app.penTool?'pen':'';
 const root=$('#mobileContext');
 if(!drawing&&!root.dataset.drawing)return;
 if(root.dataset.drawing===drawing)return;
 root.dataset.drawing=drawing;
 mobileV36RefreshTools();
}
function finishMobileDrawing(cancel=false){
 if(app.drag||app.inkDraft||app.maskDraft)return;
 if(cancel&&app.penDraft){app.penDraft=null;app.penHover=null;updateHistoryButtons()}
 activateMove();
}
function toolDockState(){syncDrawingTools();$('#dockBrush').classList.toggle('selected',app.inkTool==='brush');
 $('#dockPen').classList.toggle('selected',app.penTool);
 $('#dockMarquee').classList.toggle('selected',app.marqueeTool);$('#selectionToolbar').classList.toggle('hidden',mobileV36Small()?(!app.marqueeTool||app.mobileSelectionMenuDismissed):(!app.marqueeTool&&!app.pixelSelection));$('#selectionKindLabel').textContent=selectionNames[app.marqueeKind]||'Прямоугольник';
 $('#dockSelect').classList.toggle('selected',!app.inkTool&&!app.penTool&&!app.marqueeTool&&!app.insertTool&&!app.handTool&&!app.spaceDown);$('#dockHand').classList.toggle('selected',!!(app.handTool||app.spaceDown));
 $('#dockText').classList.toggle('selected',app.insertTool==='text');
 $('#dockShapes').classList.toggle('selected',app.insertTool==='shape');
 $('#stageScroller').classList.toggle('marquee-mode',app.marqueeTool);
 $('#stageScroller').classList.toggle('pen-mode',app.penTool);
}
function setMarqueeMode(on){if(on&&(app.cropMode||app.cropSession))exitCrop(false);cancelRegionEffects();
 if(on)app.mobileSelectionMenuDismissed=false;else app.mobileSelectionMenuDismissed=true;
 if(on&&mobileV36Small())closeMobileOverlays('selection');
 inkStop();closeToolPopovers();app.handTool=false;app.spaceDown=false;$('#stageScroller').classList.remove('hand-mode');if(app.penTool)setPenMode(false);app.marqueeTool=on;app.insertTool=null;if(!on)app.polyDraft=null;
 toolDockState();updateSelectionToolbar();canvas.style.cursor=on?'crosshair':'default';paint();
}
function setInsertMode(type){if(app.cropMode||app.cropSession)exitCrop(false);cancelRegionEffects();
 if(type!=='text')app.textPathDraft=null;inkStop();closeToolPopovers();app.handTool=false;app.spaceDown=false;$('#stageScroller').classList.remove('hand-mode');if(app.penTool)setPenMode(false);app.marqueeTool=false;app.insertTool=type;
 toolDockState();canvas.style.cursor='crosshair';paint();
}
function activateMove(){
 if(app.cropMode||app.cropSession)exitCrop(false);
 cancelRegionEffects(); app.textPathDraft=null;inkStop();closeToolPopovers();app.handTool=false;if(app.penTool)setPenMode(false);app.marqueeTool=false;app.insertTool=null;
 app.spaceDown=false;$('#stageScroller').classList.remove('hand-mode');toolDockState();canvas.style.cursor='default';paint();
}

function showTextModeMenu(){const b=$('#dockText').getBoundingClientRect(),m=$('#textModeMenu');m.classList.toggle('hidden');m.style.left=Math.max(8,b.left-70)+'px';m.style.bottom=(innerHeight-b.top+8)+'px';m.querySelectorAll('[data-text-mode]').forEach(q=>q.classList.toggle('active',q.dataset.textMode===app.textToolMode))}
$('#dockText').addEventListener('click',e=>{e.stopPropagation();if(app.insertTool==='text'){showTextModeMenu()}else{setInsertMode('text');showTextModeMenu()}});
$('#textModeMenu').addEventListener('click',e=>{const b=e.target.closest('[data-text-mode]');if(!b)return;app.textToolMode=b.dataset.textMode;$('#textModeMenu').classList.add('hidden');setInsertMode('text')});

function createAt(type,p){const e=defaultElement(type);e.x=Math.round(p.x-e.w/2);e.y=Math.round(p.y-e.h/2);app.doc.elements.push(e);setSelected([e.id],true);commit();refreshLayers();refreshInspector();refreshMobileTools();return e}
function penFirstClose(p){const a=app.penDraft?.nodes[0];return a&&app.penDraft.nodes.length>=3&&Math.hypot(p.x-a.x,p.y-a.y)<13/app.zoom}
function penDown(ev,p){
 if(!app.penTool||app.spaceDown)return false;
 if(app.penDraft){
  if(app.penDraft.nodes.length&&penFirstClose(p)){finishPen(true);return true}
  if(ev.detail>=2){finishPen(false);return true}
  const draft=app.penDraft;
  draft.undoStack.push(clone(draft.nodes));draft.redoStack=[];
  // Ctrl forces a straight incoming segment even after a curved point.
  if(ev.ctrlKey&&draft.nodes.length){const prev=draft.nodes.at(-1);prev.outX=prev.x;prev.outY=prev.y;prev.smooth=false}
  const node=penAnchor(p.x,p.y);node.smooth=false;
  draft.nodes.push(node);
  app.drag={type:'penCreate',index:draft.nodes.length-1,start:p,changed:false,forceLine:ev.ctrlKey};
  canvas.setPointerCapture(ev.pointerId);updateHistoryButtons();paint();return true;
 }
 let element=app.doc.elements.find(x=>x.id===app.penEditId&&x.type==='path');
 if(element&&isLayerVisible(element)&&!isLayerLocked(element)){
  const target=penHitPoint(p,element);
  if(target){
   app.penNode=target.i;
      app.drag={type:'penEdit',id:element.id,index:target.i,kind:target.kind,start:p,original:clone(element.pathNodes),changed:false};
   canvas.setPointerCapture(ev.pointerId);paint();return true;
  }
 }
 const other=hitElement(p);
 if(other?.type==='path'&&!isLayerLocked(other)){setSelected([other.id],true);app.penEditId=other.id;app.penNode=-1;paint();return true}
 app.penEditId=null;app.penNode=-1;setSelected([]);
 const node=penAnchor(p.x,p.y);node.smooth=false;
 app.penDraft={nodes:[node],undoStack:[[]],redoStack:[]};
 app.drag={type:'penCreate',index:0,start:p,changed:false,forceLine:false};
 canvas.setPointerCapture(ev.pointerId);updateHistoryButtons();paint();return true;
}
function penMove(ev,p){
 if(app.drag?.type==='penCreate'){
  const dr=app.drag,n=app.penDraft?.nodes[dr.index];
  if(n){const dx=p.x-dr.start.x,dy=p.y-dr.start.y;
   if(Math.hypot(dx,dy)>2/app.zoom){
    n.outX=n.x+dx;n.outY=n.y+dy;
    if(!dr.forceLine){n.inX=n.x-dx;n.inY=n.y-dy;n.smooth=true}
    else{n.inX=n.x;n.inY=n.y;n.smooth=false}
    dr.changed=true;
   }
  }paint();return true;
 }
 if(app.drag?.type==='penEdit'){
  const dr=app.drag,e=app.doc.elements.find(v=>v.id===dr.id);if(!e)return true;
  const n=e.pathNodes[dr.index],orig=dr.original[dr.index],p0=penLocalPoint(e,dr.start),p1=penLocalPoint(e,p),dx=(p1.x-p0.x)/e.w,dy=(p1.y-p0.y)/e.h;
  if(dr.kind==='anchor'){
   for(const k of ['x','inX','outX'])n[k]=(orig[k]??orig.x)+dx;
   for(const k of ['y','inY','outY'])n[k]=(orig[k]??orig.y)+dy;
  }else{
   n[dr.kind+'X']=(orig[dr.kind+'X']??orig.x)+dx;n[dr.kind+'Y']=(orig[dr.kind+'Y']??orig.y)+dy;
   const other=dr.kind==='in'?'out':'in';
   if(ev.altKey){n.smooth=false}
   else if(orig.smooth!==false){
    // Photoshop-like smooth handles remain collinear but may have independent lengths.
    const aX=n[dr.kind+'X']-n.x,aY=n[dr.kind+'Y']-n.y;
    const oldLen=Math.hypot((orig[other+'X']-orig.x)*e.w,(orig[other+'Y']-orig.y)*e.h);
    const newLen=Math.hypot(aX*e.w,aY*e.h);
    if(newLen>1e-8){n[other+'X']=n.x-aX*oldLen/newLen;n[other+'Y']=n.y-aY*oldLen/newLen}
    n.smooth=true;
   }
  }
  dr.changed=true;paint();return true;
 }
 if(app.penTool){app.penHover=p;canvas.style.cursor='crosshair';paint();return true}return false;
}
function penOverlay(c){
 const z=1/app.zoom;
 const drawNodes=(nodes,closed)=>{
  if(!nodes.length)return;
  c.save();c.strokeStyle=uiChromeColor('accent');c.lineWidth=2*z;c.beginPath();c.moveTo(nodes[0].x,nodes[0].y);
  for(let i=1;i<nodes.length;i++){const prev=nodes[i-1],n=nodes[i];c.bezierCurveTo(prev.outX,prev.outY,n.inX,n.inY,n.x,n.y)}
  if(closed&&nodes.length>=3){const a=nodes[0],last=nodes[nodes.length-1];c.bezierCurveTo(last.outX,last.outY,a.inX,a.inY,a.x,a.y);c.closePath()}
  c.stroke();
  for(let i=0;i<nodes.length;i++){const n=nodes[i];
   c.strokeStyle='#6a54c7';c.fillStyle='#faf8ff';
   for(const k of ['in','out'])if(Math.hypot(n[k+'X']-n.x,n[k+'Y']-n.y)>1/app.zoom){c.lineWidth=1*z;c.beginPath();c.moveTo(n.x,n.y);c.lineTo(n[k+'X'],n[k+'Y']);c.stroke();c.beginPath();c.arc(n[k+'X'],n[k+'Y'],4.5*z,0,2*Math.PI);c.fill();c.stroke()}
   c.beginPath();c.rect(n.x-5*z,n.y-5*z,10*z,10*z);c.fillStyle=i===app.penNode?'#d6cafa':'#fff';c.fill();c.strokeStyle='#6349ce';c.lineWidth=2*z;c.stroke();
  }c.restore();
 };
 if(app.penDraft){drawNodes(app.penDraft.nodes,false);const n=app.penDraft.nodes.at(-1),p=app.penHover;if(n&&p){c.save();c.lineWidth=1.5*z;c.strokeStyle='#9b81e8';c.setLineDash([6*z,4*z]);c.beginPath();c.moveTo(n.x,n.y);c.lineTo(p.x,p.y);c.stroke();c.restore()}}
 else if(app.penEditId){const e=app.doc.elements.find(x=>x.id===app.penEditId);if(e?.type==='path'&&e.visible){drawNodes(penDocNodes(e),e.pathClosed)}}
}

// Hand tool: space + drag pans the stage, without selecting/moving a layer.
$('#stageScroller').addEventListener('pointerdown',ev=>{if(ev.target.closest('#inlineText,#inlineWysiwyg')||!app.spaceDown||ev.button!==0)return;const stage=$('#stageScroller');app.handDrag={x:ev.clientX,y:ev.clientY,left:stage.scrollLeft,top:stage.scrollTop,id:ev.pointerId};stage.setPointerCapture(ev.pointerId);ev.preventDefault();ev.stopPropagation()},true);
$('#stageScroller').addEventListener('pointermove',ev=>{if(!app.handDrag)return;const stage=$('#stageScroller'),a=app.handDrag;app.autoFit=false;stage.scrollLeft=a.left-(ev.clientX-a.x);stage.scrollTop=a.top-(ev.clientY-a.y);ensureStagePanRoom();ev.stopPropagation()},true);
function finishPan(ev){if(app.handDrag?.id===ev.pointerId){app.handDrag=null;ev.stopPropagation()}}
$('#stageScroller').addEventListener('pointerup',finishPan,true);$('#stageScroller').addEventListener('pointercancel',finishPan,true);
const touchPointers=new Map();
$('#stageScroller').addEventListener('pointerdown',ev=>{if(mobileV36Small()&&ev.pointerType==='touch'&&(mobileV36State?.tool||app.mobileLayersOpen))return;if(!ev.target.closest('canvas,#inlineText,#inlineWysiwyg')&&!app.cropMode){setSelected([]);hideInspector()}});
$('#layers').addEventListener('click',ev=>{if(ev.target.id==='layers')setSelected([])});
canvas.addEventListener('pointerdown',ev=>{if(!editorSurface())return;if(ev.button===2&&ev.pointerType==='mouse'&&app.inkTool==='brush'){ev.preventDefault();$('#brushContext').classList.add('hidden');if(ev.altKey){app.altBrushDrag={startX:ev.clientX,startY:ev.clientY,startSize:app.inkSettings.size,startHardness:app.inkSettings.hardness??100};canvas.setPointerCapture(ev.pointerId);$('#inkSizeBadge').classList.remove('hidden');inkMoveCursor(ev)}else showBrushContext(ev);return}if(ev.button!==0&&ev.pointerType==='mouse')return;touchPointers.set(ev.pointerId,{x:ev.clientX,y:ev.clientY});if(touchPointers.size===2){const points=[...touchPointers.values()];inkCancel(true);const mid={x:(points[0].x+points[1].x)/2,y:(points[0].y+points[1].y)/2},dist=Math.hypot(points[0].x-points[1].x,points[0].y-points[1].y);app.pinch={dist,zoom:app.zoom,mid};app.drag=null;for(const id of touchPointers.keys())try{canvas.setPointerCapture(id)}catch(e){};return}if(app.pinch)return;const p=clientDocPoint(ev),current=active();app.mouseDoc=p;if(app.inkTool==='brush'&&app.maskEditId&&maskPaintBegin(ev,p))return;if(app.inkTool&&inkDown(ev,p))return;if(penDown(ev,p))return;
if(app.marqueeTool){
 let mode=selectionModeFromEvent(ev);if(!app.pixelSelection&&mode==='add')mode='replace';
 if(app.marqueeKind==='magic'){makeMagicSelection(p,mode);return}if(app.marqueeKind==='polygon'){polygonPointerDown(ev,p);return}
 if(mode==='replace'&&app.pixelSelection){const handle=selectionHandleAt(p);if(handle){app.drag={type:'selectionResize',start:p,origBounds:{...app.pixelSelection.bounds},origMask:app.pixelSelection.mask,handle,changed:false};canvas.setPointerCapture(ev.pointerId);paint();return}
 if(selectionContains(p)){app.drag={type:'selectionMove',start:p,origBounds:{...app.pixelSelection.bounds},origMask:app.pixelSelection.mask,changed:false};canvas.setPointerCapture(ev.pointerId);paint();return}}
 const additiveAtStart=mode==='add'&&ev.shiftKey;app.drag={type:'pixelSelect',start:p,current:p,points:[p],mode,shiftAddedAtStart:additiveAtStart,shiftWasReleased:false,constrain:ev.shiftKey&&!additiveAtStart,changed:false};canvas.setPointerCapture(ev.pointerId);paint();return;
}
if(app.insertTool==='text'){
 if(app.textToolMode==='path'){
 const target=hitElement(p);
 if(target&&((target.type==='path'&&target.pathNodes?.length>1)||(target.type==='vector'&&target.vectorD))){
 const text=defaultElement('text');text.text='';text.name='Текст по контуру';text.textMode='path';text.x=target.x;text.y=target.y;text.w=target.w;text.h=target.h;
 if(target.type==='path')text.textPathPoints=target.pathNodes.map(n=>({x:n.x,y:n.y,inX:n.inX??n.x,inY:n.inY??n.y,outX:n.outX??n.x,outY:n.outY??n.y}));
 else {const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',target.vectorD);try{const len=path.getTotalLength();text.textPathPoints=Array.from({length:11},(_,i)=>{const q=path.getPointAtLength(len*i/10);return vectorPointInFrame(target.vectorViewBox,q.x,q.y)})}catch(err){text.textPathPoints=[{x:0,y:.5},{x:1,y:.5}]}}
 text.textPathOffset=0;text.textPathSide='above';app.doc.elements.push(text);setSelected([text.id],true);commit('Текст по векторному контуру');refreshLayers();openInlineText();return;
 }
 }
 if(app.textToolMode==='path'){if(!app.textPathDraft)app.textPathDraft={nodes:[],cursor:p};const dr=app.textPathDraft;const n={x:p.x,y:p.y,inX:p.x,inY:p.y,outX:p.x,outY:p.y};dr.nodes.push(n);app.drag={type:'textPathCreate',index:dr.nodes.length-1,start:p,changed:false};canvas.setPointerCapture(ev.pointerId);paint();return}
 app.drag={type:'newText',start:p,current:p,mode:app.textToolMode};canvas.setPointerCapture(ev.pointerId);paint();return}if(app.insertTool){const type=app.insertTool==='text'?'text':app.insertShape;const e=createAt(type,p);activateMove();if(type==='text')openInlineText();return}
const existingGuide=hitSavedGuide(p);if(existingGuide>=0&&!app.cropMode&&!ev.altKey){app.drag={type:'guideMove',originalPos:app.doc.rulers[existingGuide].pos,index:existingGuide,start:p,changed:false};canvas.setPointerCapture(ev.pointerId);return}if(app.cropMode){const target=activeCropTarget();if(!target){exitCrop(false,{commitChange:false});return}const kind=cropHit(target,p);if(!kind)return;app.drag={type:kind,id:target.id,docId:app.doc.id,slideIndex:app.doc.activeSlideIndex??0,cropSessionId:app.cropSession.id,pointerId:ev.pointerId,start:p,startClient:{x:ev.clientX,y:ev.clientY},orig:clone(target),changed:false,altCenter:ev.altKey};app.cropHover=kind;canvas.style.cursor=cropCursor(kind,target);$('#cropPreview').style.cursor=canvas.style.cursor;try{canvas.setPointerCapture(ev.pointerId)}catch{}return}
if(current&&!isLayerLocked(current)&&!ev.shiftKey&&selectedGradientVisible()){const gh=gradientHit(current,p);if(gh){if(gh.part==='stop')pickGradientStop(gh.stopId);app.drag={type:'gradient',orig:clone(current),id:current.id,part:gh.part,stopId:gh.stopId,start:p,changed:false};canvas.setPointerCapture(ev.pointerId);return}}
if(current?.type==='text'&&current.textMode==='path'&&!isLayerLocked(current)&&!ev.shiftKey){const nodeHit=textPathHit(current,p);if(nodeHit){const orig=clone(current);current.textPathPoints=textPathAnchors(current).map(n=>({...n}));app.drag={type:'textPathEdit',orig,id:current.id,index:nodeHit.index,key:nodeHit.key,start:p,changed:false};canvas.setPointerCapture(ev.pointerId);return}}if(current&&!isLayerLocked(current)&&!ev.shiftKey){const handle=hitHandle(current,p);if(handle){app.drag={type:handle==='rotate'?'rotate':'resize',id:current.id,start:p,handle,orig:clone(current),changed:false};canvas.setPointerCapture(ev.pointerId);return}}
const e=hitElement(p);if(!e){const already=ev.shiftKey||app.multiMode?[...app.selectedIds]:[];if(!ev.shiftKey&&!app.multiMode)setSelected([]);app.drag={type:'marquee',start:p,current:p,baseIds:already,changed:false};canvas.setPointerCapture(ev.pointerId);return}
if(app.multiMode||(ev.shiftKey&&!app.selectedIds.includes(e.id))){select(e.id,true);return}if(ev.ctrlKey||ev.metaKey)select(e.id,false,true);else if(!app.selectedIds.includes(e.id)){
 // A canvas switch between gradients keeps the tool open with a fresh owner.
 const followGradient=selectedGradientVisible()&&desktopFillOwnerValid()&&e.fillType==='gradient'&&!isLayerLocked(e);
 select(e.id);
 if(followGradient&&active()===e&&$('#fillPopover').classList.contains('hidden')){
  const opener=$('#inspector [data-fill-open="fill"]');
  if(opener)openFillPopover('fill',opener);
 }
}
revealSelectedLayer($('#layers'));const originals=picked().filter(e=>!e.isFxRegion&&!isLayerLocked(e)).map(e=>clone(e));if(!originals.length){app.drag=null;paint();return;}app.drag={type:'move',start:p,originals,changed:false,duplicatePending:ev.altKey&&!picked().some(o=>isLayerLocked(o))};canvas.setPointerCapture(ev.pointerId)});
canvas.addEventListener('pointermove',ev=>{app.mouseDoc=clientDocPoint(ev);if(touchPointers.has(ev.pointerId))touchPointers.set(ev.pointerId,{x:ev.clientX,y:ev.clientY});if(app.pinch&&touchPointers.size>=2){const pts=[...touchPointers.values()],dist=Math.hypot(pts[0].x-pts[1].x,pts[0].y-pts[1].y),mid={x:(pts[0].x+pts[1].x)/2,y:(pts[0].y+pts[1].y)/2};setZoom(app.pinch.zoom*dist/app.pinch.dist,mid);return}
if(app.altBrushDrag){const dx=ev.clientX-app.altBrushDrag.startX,dy=app.altBrushDrag.startY-ev.clientY;app.inkSettings.size=clamp(Math.round(app.altBrushDrag.startSize+dx/app.zoom*.5),1,5000);app.inkSettings.hardness=clamp(Math.round(app.altBrushDrag.startHardness+dy*.4),0,100);inkRefreshUI();inkMoveCursor(ev);const badge=$('#inkSizeBadge');badge.textContent=app.inkSettings.size+' px · '+app.inkSettings.hardness+'%';badge.style.left=ev.clientX+'px';badge.style.top=ev.clientY+'px';paint();return}if(app.maskDraft){maskPaintSegment(app.maskDraft.last,app.mouseDoc);paint();return}if(inkMove(ev,app.mouseDoc))return;if(penMove(ev,app.mouseDoc))return;if(!app.drag){if(app.marqueeTool){if(app.polyDraft){app.polyDraft.cursor=app.mouseDoc;paint()}updateSelectionCursor(ev);return}if(app.textPathDraft){app.textPathDraft.cursor=p;paint();canvas.style.cursor='crosshair';return}if(app.insertTool){canvas.style.cursor='crosshair';return}const e=active();const p=app.mouseDoc;const h=e&&!isLayerLocked(e)&&!app.cropMode?hitHandle(e,p):null;let cursor='default';if(app.cropMode){const target=activeCropTarget();if(!target){exitCrop(false,{commitChange:false});return}const mode=cropHit(target,p);cursor=cropCursor(mode,target);$('#cropPreview').style.cursor=cursor;if(app.cropHover!==mode){app.cropHover=mode;paint()}}else if(selectedGradientVisible()&&gradientHit(e,p))cursor='crosshair';else if(h==='rotate')cursor='crosshair';else if(hitSavedGuide(p)>=0)cursor=(app.doc.rulers[hitSavedGuide(p)].axis==='x'?'ew-resize':'ns-resize');else if(h){const dirs={e:0,ne:-135,n:-90,nw:-45,w:180,sw:45,s:90,se:135},angle=((dirs[h]+(e?.rotation||0))%180+180)%180;cursor=angle<22.5||angle>=157.5?'ew-resize':angle<67.5?'nesw-resize':angle<112.5?'ns-resize':'nwse-resize'}else if(hitElement(p))cursor=isLayerLocked(hitElement(p))?'default':'move';canvas.style.cursor=cursor;if(app.altDown)paint();return}
const dr=app.drag,p=app.mouseDoc,dx=p.x-dr.start.x,dy=p.y-dr.start.y,wasChanged=dr.changed;dr.changed=Math.abs(dx)+Math.abs(dy)>1;
 if(dr.type==='gradient'){
  const e=active();if(e?.id!==dr.id)return;
  if(!dr.changed){if(wasChanged){restoreGradientDrag(e,dr.orig);paint()}return}
  gradientGeometry(e);
  if(dr.part==='stop'){
   const stops=editPickerGradientStops(e),stop=stops.find(stop=>stop.id===dr.stopId);
   if(stop){
    stop.pos=Math.round(gradientPositionOnLine(e,p));
    stops.sort((a,b)=>a.pos-b.pos);
   }
  }else{
   const local=gradientLocalPoint(e,p);
   e[dr.part==='start'?'gradientStart':'gradientEnd']={x:clamp(local.x/e.w,-3,4),y:clamp(local.y/e.h,-3,4)};
  }
  paint();return;
 }
if(dr.type==='newText'){dr.current=p;paint();return}if(dr.type==='textPathCreate'){const n=app.textPathDraft?.nodes[dr.index];if(n){const dx=p.x-n.x,dy=p.y-n.y;n.outX=n.x+dx;n.outY=n.y+dy;n.inX=n.x-dx;n.inY=n.y-dy;app.textPathDraft.cursor=p;paint()}return}if(dr.type==='textPathEdit'){const e=active();if(e?.textMode==='path'){textPathSetHandle(e,dr.index,dr.key,p);paint()}return}
if(dr.type==='pixelSelect'){
 dr.current=p;updateSelectionConstraint(ev);if(app.marqueeKind==='lasso'){const q=dr.points.at(-1);if(Math.hypot(p.x-q.x,p.y-q.y)>3/app.zoom)dr.points.push(p)}paint();return;
}
if(dr.type==='selectionMove'||dr.type==='selectionResize'){dr.previewBounds=transformedSelectionBounds(dr,p);paint();return;}
if(dr.type==='guideMove'){const g=app.doc.rulers?.[dr.index];if(g){g.pos=clamp(g.axis==='x'?p.x:p.y,0,g.axis==='x'?app.doc.width:app.doc.height);paint();return}}if(dr.type==='move'){
 if(dr.duplicatePending){
  if(Math.hypot(dx,dy)*app.zoom<=3){dr.changed=false;return}
  rememberLayerSelection();
  dr.copySource={selection:[...app.selectedIds],groups:app.doc.groups.length};
  const ids=appendCanvasGraph(selectedCanvasGraph(picked(),true));
  setSelected(ids,true);
  dr.originals=picked().map(e=>clone(e));
  dr.duplicatePending=false;dr.duplicated=true;
 }
 let mx=dx,my=dy;if(ev.shiftKey){if(!dr.axis&&Math.hypot(dx,dy)>3/app.zoom)dr.axis=Math.abs(dx)>=Math.abs(dy)?'x':'y';if(dr.axis==='x')my=0;else if(dr.axis==='y')mx=0}else dr.axis=null;const snapped=snapMovement(mx,my,dr.originals);if(ev.shiftKey){if(dr.axis==='x')snapped.dy=0;else if(dr.axis==='y')snapped.dx=0}for(const orig of dr.originals){const e=app.doc.elements.find(x=>x.id===orig.id);if(e){e.x=Math.round(orig.x+snapped.dx);e.y=Math.round(orig.y+snapped.dy)}}}
else{if(isCropDrag(dr)){if(dr.pointerId!==undefined&&ev.pointerId!==undefined&&ev.pointerId!==dr.pointerId)return;const target=activeCropTarget();if(!target||target.id!==dr.id||app.doc?.id!==dr.docId||(app.doc.activeSlideIndex??0)!==dr.slideIndex||app.cropSession?.id!==dr.cropSessionId){if(app.cropMode)exitCrop(false,{commitChange:false});else{releaseCropDrag();paint();}return;}}const e=app.doc.elements.find(x=>x.id===dr.id);if(!e)return;if(dr.type==='resize'){dr.altCenter=ev.altKey;resizeElement(e,dr,p)}else if(dr.type==='rotate'){const c={x:dr.orig.x+dr.orig.w/2,y:dr.orig.y+dr.orig.h/2};let angle=(Math.atan2(p.y-c.y,p.x-c.x)-Math.atan2(dr.start.y-c.y,dr.start.x-c.x))*180/Math.PI+dr.orig.rotation;if(ev.shiftKey)angle=Math.round(angle/15)*15;e.rotation=fmt(angle)}else if(dr.type==='cropMove'){const theta=-(dr.orig.rotation||0)*Math.PI/180,sx=dr.orig.flipX?-1:1,sy=dr.orig.flipY?-1:1;const stableX=(ev.clientX-dr.startClient.x)/app.zoom,stableY=(ev.clientY-dr.startClient.y)/app.zoom;const x=stableX*Math.cos(theta)-stableY*Math.sin(theta),y=stableX*Math.sin(theta)+stableY*Math.cos(theta);e.cropX=fmt((dr.orig.cropX||0)+sx*x/e.w*100);e.cropY=fmt((dr.orig.cropY||0)+sy*y/e.h*100)}else if(dr.type.startsWith('cropScale-')){
 const r=cropImageRect(dr.orig),q=cropLocalPoint(dr.orig,p,r),a=cropLocalPoint(dr.orig,dr.start,r),side=dr.type.slice('cropScale-'.length);
 const vx=side.includes('e')?1:side.includes('w')?-1:0,vy=side.includes('s')?1:side.includes('n')?-1:0;
 const cx=r.w/2,cy=r.h/2,ax=a.x-cx,ay=a.y-cy,bx=q.x-cx,by=q.y-cy;
 let factor=1;
 if(vx&&vy){const wx=vx*r.w/2,wy=vy*r.h/2;factor=(bx*wx+by*wy)/Math.max(1,wx*wx+wy*wy)}
 else if(vx)factor=bx/(vx*r.w/2);
 else if(vy)factor=by/(vy*r.h/2);
 if(Number.isFinite(factor))e.cropZoom=clamp((dr.orig.cropZoom??1)*factor,.02,20);
}else if(dr.type==='cropRotate'){const r=cropImageRect(dr.orig),center=cropFlippedLocal(dr.orig,p),a=cropFlippedLocal(dr.orig,dr.start);let ang=(dr.orig.cropRotation||0)+(Math.atan2(center.y-r.cy,center.x-r.cx)-Math.atan2(a.y-r.cy,a.x-r.cx))*180/Math.PI;if(ev.shiftKey)ang=Math.round(ang/15)*15;e.cropRotation=fmt(ang)}}syncInspectorTransformDuringDrag();paint()});
function endDrag(ev){
 if(app.inkDraft&&ev.pointerId!==app.inkDraft.pointerId)return;
 if(isCropDrag(app.drag)){
  const dr=app.drag;
  if(ev.type==='pointerup'&&dr.pointerId!==undefined&&ev.pointerId!==undefined&&ev.pointerId!==dr.pointerId)return;
  if(ev.type==='pointercancel'){cancelCanvasGesture();return}
  touchPointers.delete(ev.pointerId);
  if(touchPointers.size<2)app.pinch=null;
  const target=activeCropTarget();
  if(!target||target.id!==dr.id||app.doc?.id!==dr.docId||(app.doc.activeSlideIndex??0)!==dr.slideIndex||app.cropSession?.id!==dr.cropSessionId){
   if(app.cropMode)exitCrop(false,{commitChange:false});
   else{releaseCropDrag();paint();}
   return;
  }
  syncCurrentSlide();app.guides=[];app.drag=null;refreshInspector();paint();return;
 }
 if(ev.type==='pointercancel'){cancelCanvasGesture();return}
 touchPointers.delete(ev.pointerId);
 if(touchPointers.size<2)app.pinch=null;
 if(app.altBrushDrag){app.altBrushDrag=null;$('#inkSizeBadge').classList.add('hidden');inkPersist();paint();return}if(app.maskDraft){maskPaintEnd();return}if(app.inkDraft){inkEnd();return}if(app.drag?.type==='textPathCreate'||app.drag?.type==='textPathEdit'){const edited=app.drag.type==='textPathEdit';app.drag=null;if(edited){commit('Редактирование кривой текста');refreshInspector()}paint();return}if(app.drag?.type==='penCreate'||app.drag?.type==='penEdit'){const changed=app.drag.type==='penEdit'&&app.drag.changed;app.drag=null;if(changed){const e=app.doc.elements.find(v=>v.id===app.penEditId);if(e)reboundPath(e);commit();refreshInspector()}else paint();return}if(app.drag?.type==='guideMove'){const p=clientDocPoint(ev),g=app.doc.rulers?.[app.drag.index];if(g&&(g.axis==='x'&&(p.x<0||p.x>app.doc.width)||g.axis==='y'&&(p.y<0||p.y>app.doc.height)))app.doc.rulers.splice(app.drag.index,1)}if(app.drag?.type==='newText'){const dr=app.drag;app.drag=null;createTextBoxFromDrag(dr);return}if(app.drag?.type==='pixelSelect'){finishPixelSelection(app.drag)}else if(app.drag?.type==='selectionMove'||app.drag?.type==='selectionResize'){selectionApplyTransform(app.drag)}else if(app.drag?.changed||app.drag?.duplicated){commit();refreshInspector();refreshLayers()}if(app.drag?.type==='gradient'&&!$('#fillPopover').classList.contains('hidden')){renderFillPopover()}app.guides=[];app.drag=null;paint()}
canvas.addEventListener('pointerup',endDrag);canvas.addEventListener('pointercancel',endDrag);
canvas.addEventListener('lostpointercapture',ev=>{if(app.inkDraft?.pointerId===ev.pointerId||isCropDrag(app.drag)&&app.drag.pointerId===ev.pointerId||touchPointers.has(ev.pointerId)&&!app.pinch)cancelCanvasGesture()});
canvas.addEventListener('dblclick',ev=>{if(app.textPathDraft){ev.preventDefault();if(app.textPathDraft.nodes.length>2){const ns=app.textPathDraft.nodes;if(Math.hypot(ns.at(-1).x-ns.at(-2).x,ns.at(-1).y-ns.at(-2).y)<8/app.zoom)ns.pop()}finishTextPathDraft();return}const p=clientDocPoint(ev);if(app.marqueeTool&&app.marqueeKind==='polygon'&&app.polyDraft){ev.preventDefault();const pts=app.polyDraft.points;if(pts.length>=2&&Math.hypot(pts.at(-1).x-pts.at(-2).x,pts.at(-1).y-pts.at(-2).y)<8/app.zoom)pts.pop();finishPolygonSelection();return}if(app.penTool){
 if(app.penDraft){const nodes=app.penDraft.nodes;
  if(nodes.length>2&&Math.hypot(nodes.at(-1).x-nodes.at(-2).x,nodes.at(-1).y-nodes.at(-2).y)<8/app.zoom)nodes.pop();
  finishPen(false);return;
 }
 const el=app.doc.elements.find(x=>x.id===app.penEditId);
 if(el?.type==='path'&&!isLayerLocked(el)){const target=penHitPoint(p,el);if(target?.kind==='anchor')penToggleNode(el,target.i)}return}
const guide=hitSavedGuide(p);if(guide>=0){app.doc.rulers.splice(guide,1);commit();toast('Направляющая удалена');return}const current=active();if(current&&!current.locked&&selectedGradientVisible()&&gradientLineHit(current,p)){editPickerGradientStops(current);const st=addGradientStop(current,gradientPositionOnLine(current,p));$('#fillPopover').dataset.stopId=st.id;commit();renderFillPopover();paint();return}const e=hitElement(p);if(e?.type==='text'&&e.id===app.selected&&!isLayerLocked(e)){const handle=hitHandle(e,p);if(handle&&handle!=='rotate'&&(!e.textMode||e.textMode==='horizontal')){ev.preventDefault();if(fitTextBoxToContent(e)){commit('Подогнать рамку под текст');refreshInspector()}return}}if(e?.type==='path'&&!app.penTool){setPenMode(true,e.id);return}if(e?.groupId&&app.groupIsolation!==e.id){select(e.id,false,true);toast('Редактирование внутри группы · Esc для выхода');return}if(e&&app.selected!==e.id)select(e.id);if(active()&&active().fillType==='image'&&active().imageSrc){enterCrop();return}if(active()?.type==='text')openInlineText()});
// Suppress browser page zoom from Ctrl/Meta+wheel throughout the app,
// including the home workspace. The canvas stage owns its own zoom below.
document.addEventListener('wheel',ev=>{
 if(!(ev.ctrlKey||ev.metaKey)||ev.target.closest('#stageScroller'))return;
 ev.preventDefault();
},{capture:true,passive:false});
$('#stageScroller').addEventListener('wheel',ev=>{
 if(ev.altKey)ev.preventDefault();
 if(ev.ctrlKey||ev.metaKey){
  ev.preventDefault();if(!app.doc)return;
  setZoom(nextZoom(app.zoom,ev.deltaY<0?1:-1),{x:ev.clientX,y:ev.clientY});
 }else if(app.cropMode){
  const target=activeCropTarget();
  if(!target){exitCrop(false,{commitChange:false});return}
  ev.preventDefault();target.cropZoom=clamp((target.cropZoom||1)*Math.exp(-ev.deltaY*.002),1,12);syncCurrentSlide();paint();
 }else if(!ev.defaultPrevented&&(ev.deltaX||ev.deltaY))app.autoFit=false;
},{passive:false});
window.addEventListener('keydown',ev=>{if(!app.cropMode||!editorKey(ev)||ownsInput(ev.target)||ev.target.closest?.('button'))return;if(ev.key==='Enter'||ev.key==='Escape'){ev.preventDefault();ev.stopImmediatePropagation();exitCrop(ev.key==='Enter')}},{capture:true});
$('#cropDoneBtn').onclick=()=>exitCrop(true);$('#cropCancelBtn').onclick=()=>exitCrop(false);
$('#zoomInBtn').onclick=()=>setZoom(nextZoom(app.zoom,1,mobileV36Small()));
$('#zoomOutBtn').onclick=()=>setZoom(nextZoom(app.zoom,-1,mobileV36Small()));
function closeZoomInput(restoreFocus=false){
 $('#zoomInput').classList.add('hidden');$('#zoomLabel').style.visibility='';$('#zoomLabel').setAttribute('aria-expanded','false');
 if(restoreFocus)$('#zoomLabel').focus({preventScroll:true});
}
$('#zoomLabel').onclick=()=>{
 if(!app.doc)return;
 const input=$('#zoomInput');input.value=Math.round(app.zoom*100);input.removeAttribute('aria-invalid');
 $('#zoomLabel').style.visibility='hidden';$('#zoomLabel').setAttribute('aria-expanded','true');
 input.classList.remove('hidden');input.focus({preventScroll:true});input.select();
};
$('#zoomInput').addEventListener('keydown',ev=>{
 ev.stopPropagation();
 if(ev.key==='Escape'){ev.preventDefault();closeZoomInput(true)}
 if(ev.key==='Enter'){
  ev.preventDefault();const zoom=parseZoomPercent(ev.target.value);
  if(zoom===null){ev.target.setAttribute('aria-invalid','true');return}
  setZoom(zoom);closeZoomInput(true);
 }
});
$('#zoomInput').addEventListener('blur',()=>closeZoomInput());
// Non-focusable canvas areas must cancel an unfinished edit too.
document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('.zoom-control'))closeZoomInput()},true);
// Ctrl/Cmd+0 fits the canvas; Ctrl/Cmd+Plus/Minus adjusts document zoom.
// Intercept browser zoom in the home workspace too, but never redirect
// text-field shortcuts or editing sessions into canvas zoom.
window.addEventListener('keydown',ev=>{
 if(!(ev.ctrlKey||ev.metaKey)||ev.altKey||ev.isComposing)return;
 const code=ev.code;
 const action=(code==='Digit0'||code==='Numpad0')?'fit'
  :(code==='Equal'||code==='NumpadAdd'||ev.key==='+')?'in'
  :(code==='Minus'||code==='NumpadSubtract'||ev.key==='-')?'out':null;
 if(!action)return;
 const handledAlready=ev.defaultPrevented;
 ev.preventDefault();ev.stopImmediatePropagation();
 if(handledAlready||!editorSurface()||!app.doc||app.editingId||app.wysiwyg||app.mobileRichText)return;
 const target=ev.target;
 if(target?.isContentEditable||target?.closest?.('input,textarea,select,[contenteditable="true"],[role="textbox"]'))return;
 if(action==='fit')fitCanvas();
 else setZoom(nextZoom(app.zoom,action==='in'?1:-1,mobileV36Small()));
},{capture:true});
async function addDroppedImages(files, { doc, slide, point }) {
 const canvasIsCurrent=()=>app.doc===doc&&doc?.activeSlideIndex===slide&&!homeVisible()&&!app.mobileRichText&&!app.editingId;
 const added=[],failed=[];
 for(const file of files){
  try{
   const photo=await compressImage(file);
   if(!canvasIsCurrent())break;
   const e=defaultElement('image');positionNewImage(e,photo,point);
   e.imageSrc=photo.src;e.name='Фото · '+file.name.slice(0,32);added.push(e);
  }catch{failed.push(file.name)}
 }
 if(!canvasIsCurrent()){toast('Холст изменился. Перетащи изображения на нужный холст ещё раз');return}
 if(added.length){doc.elements.push(...added);setSelected(added.map(e=>e.id));commit();refreshLayers()}
 const result=added.length===1?'Изображение добавлено на холст':`Добавлено на холст: ${added.length}`;
 toast(result+(failed.length?' · Не удалось открыть: '+failed.join(', '):''));
}

let seriesExportContext=null,pngExportBusy=false,pngRendering=false;
// Own the model and font metadata for the lifetime of an export. Normalization
// and active-slide synchronization operate only on this detached copy.
function pngExportContext(){
 const d=mobileTextConfirmedDocument(app.doc);ensureDocumentSlides(d);syncCurrentSlide(d);
 const project=availableProjects().find(p=>p.id===d.projectId);
 return {...pngSnapshot(d,project?.name),project};
}
function pngSnapshot(doc,projectName){
 return {doc,fonts:app.fonts.map(f=>normaliseFont({...f})),
  base:downloadStem(doc.title)+' ('+downloadStem(projectName,'Проект')+')'};
}
function figmaFontRecords(){
 return app.fonts.map(raw=>{
  const font=normaliseFont({...raw});
  if(font.exchangeStyle||typeof font.data!=='string')return font;
  try{
   const encoded=font.data.slice(font.data.indexOf(',')+1);
   const bytes=typeof Uint8Array.fromBase64==='function'?Uint8Array.fromBase64(encoded):Uint8Array.from(atob(encoded),char=>char.charCodeAt(0));
   const names=readFontMetadata(bytes.buffer);
   return {...font,exchangeStyle:names.typographicSubfamily||names.subfamily};
  }catch{return font}
 });
}
const figmaSystemFonts={families:()=>systemFonts.families(),resolveFace:(...args)=>systemFonts.resolveFace(...args),prepare:(...args)=>prepareSystemFace(...args)};
const figmaContext=()=>({db:app.db,projectId:app.currentProjectId,doc:app.doc,tab:documentTabSession.activeId,home:homeVisible()});
const exchangeStyleKey=({family,weight,style})=>JSON.stringify([family,String(weight==='normal'?400:weight==='bold'?700:weight),style]);

async function buildFigmaPackage(signal, allSlides, source, options = {}){
 const snapshot={...source};
 const activeIndex=clamp(snapshot.activeSlideIndex??0,0,(snapshot.slides?.length||1)-1);
 // The active root is authoritative. Avoid cloning its stale saved mirror.
 if(snapshot.slides)snapshot.slides=snapshot.slides.map((slide,index)=>
  allSlides&&index!==activeIndex?slide:{id:slide.id,label:slide.label});
 const doc=mobileTextConfirmedDocument(snapshot),warnings=[],baseFontRecords=figmaFontRecords(),styles=new Map();
 const extraRaw=Array.isArray(options?.extraFonts)?options.extraFonts:[];
 const tempDocumentFaces=[];
 const autoFitSlotAliases=new Map();
 let addedTempFaces=false;
 let fontRecords=baseFontRecords;
 let effectiveFontSet=document.fonts;
 try{
  if(extraRaw.length){
   const normalizedExtras=[];
   const overriddenSlots=new Set();
   const collidedKeys=new Set();
   const virtualLoaded=[];
   for(const raw of extraRaw){
    const font=normaliseFont({...raw});
    const buf=fontBuffer(font.data);
    if(!buf||!hasValidFontMagic(buf)||(isSystemFont(font.family)&&!embeddedFontPermitted(buf))){
     exchangeFail('font.invalid','/fonts',String(font.family||'').slice(0,120));
    }
    if(!font.exchangeStyle){
     try{
      const names=readFontMetadata(buf);
      font.exchangeStyle=names.typographicSubfamily||names.subfamily;
     }catch{
      exchangeFail('font.invalid','/fonts',String(font.family||'').slice(0,120));
     }
    }
    if(!font.exchangeStyle||typeof font.exchangeStyle!=='string'||!font.exchangeStyle.trim()){
     exchangeFail('font.invalid','/fonts',String(font.family||'').slice(0,120));
    }
    const slotKey=fontFaceSlotKey(font.family,font.weight,font.style);
    const weightStr=String(font.weight);
    const styleStr=font.style||'normal';
    const hasCollision=[...document.fonts].some(face=>
     face.status==='loaded'&&fontFaceSlotKey(face.family,face.weight,face.style)===slotKey);
    if(hasCollision){
     const alias=`${font.family} · C7c ${tempDocumentFaces.length}-${Math.random().toString(36).slice(2,6)}`;
     const face=new FontFace(alias,buf,{weight:weightStr,style:styleStr});
     await face.load();
     document.fonts.add(face);
     tempDocumentFaces.push(face);
     addedTempFaces=true;
     autoFitSlotAliases.set(slotKey,alias);
     collidedKeys.add(slotKey);
     virtualLoaded.push({status:'loaded',family:font.family,weight:weightStr,style:styleStr});
    }else{
     const face=new FontFace(font.family,buf,{weight:weightStr,style:styleStr});
     await face.load();
     document.fonts.add(face);
     tempDocumentFaces.push(face);
     addedTempFaces=true;
    }
    if(signal.aborted)exchangeFail('operation.cancelled','');
    overriddenSlots.add(slotKey);
    normalizedExtras.push(font);
   }
   if(addedTempFaces)richTextEngine.invalidate();
   if(normalizedExtras.length){
    fontRecords=[...normalizedExtras,...baseFontRecords.filter(f=>!overriddenSlots.has(fontFaceSlotKey(f.family,f.weight,f.style)))];
   }
   if(collidedKeys.size){
    const filtered=[...document.fonts].filter(face=>!collidedKeys.has(fontFaceSlotKey(face.family,face.weight,face.style)));
    effectiveFontSet=[...filtered,...virtualLoaded];
   }
  }
  const canvases=[[doc,'/document']];
  if(allSlides)doc.slides?.forEach((slide,index)=>{
   if(index!==activeIndex)canvases.push([slide,'/document/slides/'+index]);
  });
  for(const [canvas,path] of canvases){
   for(const [index,element] of (canvas.elements||[]).entries()){
    if(element.type!=='text')continue;
    if(element.autoFontSize&&supportsHorizontalTextLayout(element)&&!element.textPathId){
     const aliasedInput=autoFitSlotAliases.size?remapElementForAutoFitAliases(element,autoFitSlotAliases):null;
     const sample=richTextEngine.displaySample(aliasedInput||element);
     if(aliasedInput){
      const out=clone(element);
      if(sample.fontSize!==element.fontSize){
       retainRichTextSizeBase(out);
       out.fontSize=sample.fontSize;
      }
      canvas.elements[index]={...out,autoFontSize:false,exchangeAutoFit:true};
     }else{
      canvas.elements[index]={...sample,autoFontSize:false,exchangeAutoFit:true};
     }
    }
    for(const style of [resolveRichTextStyle(element),...richTextSpans(element).map(span=>span.style)]){
     const face={family:style.fontFamily,weight:style.fontWeight,style:style.fontStyle};
     styles.set(exchangeStyleKey(face),face);
    }
   }
   if(canvas.rulers?.length)warnings.push({severity:'warning',code:'snapshot.rulers',path:path+'/rulers'});
   if(canvas.palette?.length)warnings.push({severity:'warning',code:'snapshot.palette',path:path+'/palette'});
  }
  const catalog=createBrowserExchangeFonts(fontRecords,effectiveFontSet,figmaSystemFonts),faces=new Map();
  await Promise.all([...styles].map(async ([key,style])=>{faces.set(key,await catalog.nativeFace(style))}));
  if(signal.aborted)exchangeFail('operation.cancelled','');
  const result=await encodeKartochnayaSnapshotWithImages({format:'kartochnaya-v1',document:doc,fonts:fontRecords},{
   allSlides,createdAt:new Date().toISOString(),validatePixels:validateBrowserRaster,transcodeWebP:transcodeBrowserWebP,signal,
   strictFontFaces:true,resolveFontFace:face=>faces.get(exchangeStyleKey(face)),
  });
  const diagnostics=[...result.diagnostics,...warnings].map(entry=>{
   const match=/^\/document(?:\/slides\/(\d+))?\/elements\/(\d+)(?:\/|$)/.exec(entry.path);
   if(!match)return entry;
   const [,slide,index]=match,canvas=slide===undefined?doc:doc.slides?.[slide];
   const name=canvas?.elements?.[index]?.name;
   return {...entry,layerType:canvas?.elements?.[index]?.type,
    layerName:typeof name==='string'&&name.trim()?name.slice(0,320):'Слой '+(Number(index)+1)};
  });
  return {...result,diagnostics,name:exchangeDownloadName(doc.title,'kartofx')};
 }finally{
  for(const face of tempDocumentFaces)document.fonts.delete(face);
  if(addedTempFaces)richTextEngine.invalidate();
 }
}

async function saveFigmaDocuments(target,documents,initial,signal,begin){
 if(!app.projects.some(p=>p.id===target.id))await ensureProject(target.id);
 const checkCurrent=()=>{
  const context=figmaContext();
  if(signal.aborted)exchangeFail('operation.cancelled','');
  if(replacementFrozen||replacementSealed||!workspaceInstances.writable()||
     Object.keys(initial).some(key=>initial[key]!==context[key]))exchangeFail('import.context','/project');
  if(target.id===deletingProjectId||deletedProjectIds.has(target.id)||!app.projects.some(p=>p.id===target.id&&p.createdAt===target.createdAt))
   exchangeFail('import.destination','/project');
 };
 checkCurrent();
 if(projectOperation)exchangeFail('import.context','/project');
 let saved=false,reason;
 for(let attempt=0;attempt<2;attempt++){
  checkCurrent();
  if(app.mobileRichText||app.editingId||mobileTextGesture)
   exchangeFail('import.flush-editing','/document');
  saved=await flushSave({onResult:result=>{reason=result}});
  checkCurrent();
  if(saved||reason!=='changed')break;
 }
 if(reason==='changed')saveSoon();
 if(!saved)exchangeFail('import.flush-'+reason,'/document',reason==='write'&&app.doc?saveState(app.doc.id).error?.name:undefined);
 // Switching tabs starts a flush without awaiting it. Honor any outstanding
 // writes for those documents before the import opens a new transaction.
 for(const {doc} of documentTabSession.tabs){
  if(doc===app.doc)continue;
  const state=documentSaves.get(doc.id);
  if(state?.pending)await state.pending.promise;
  checkCurrent();
  if(state?.error)exchangeFail('import.flush-tab','/document',doc.title);
 }
 checkCurrent();
 if(projectOperation)exchangeFail('import.context','/project');
 if(app.mobileRichText||app.editingId||mobileTextGesture)
  exchangeFail('import.flush-editing','/document');
 const existing=new Set([...app.docs.flatMap(canvasGraphIds),...documentTabSession.tabs.flatMap(tab=>canvasGraphIds(tab.doc))]);
 if(documents.some(doc=>canvasGraphIds(doc).some(id=>existing.has(id))))
  throw new DOMException('Идентификатор уже используется','ConstraintError');
 projectOperation=true;
 try{
  begin();
  await workspaceBarrier.track(commitExchangeDocuments(app.db,target,documents,checkCurrent),{store:'docs',write:true});
 }finally{projectOperation=false}
}

const figmaExchange=installFigmaExchange({
 getProjects:availableProjects, getFonts:figmaFontRecords, getProjectId:()=>app.currentProjectId,
 getCloudSync:()=>cloudLibraryHost.storage||null,
 systemFonts:figmaSystemFonts,
 getContext:figmaContext, getReservedIds:()=>[...app.docs,...documentTabSession.tabs.map(tab=>tab.doc)].flatMap(canvasGraphIds),
 canImport:()=>!projectImportBlocked(),
 generateId:uid, createExport:buildFigmaPackage, saveDocuments:saveFigmaDocuments,
 publishDocuments:documents=>{app.docs.push(...documents);renderLibrary()},
 openDocument:doc=>openDocumentTab(doc),download:downloadBlob,report:toast,
});
const projectDrop=$('#projectFileDropZone');
const isFileDrop=event=>{
 const types=Array.from(event.dataTransfer?.types||[]);
 return types.includes('Files')&&!types.includes('application/x-kartochnaya-res-drag')&&!types.includes('application/x-kartochnaya-resource');
};
function fileDropZone(target){
 const shape=target.closest?.('#shapeTray');if(shape)return ['shape',shape,'shape-file-hover'];
 const pop=target.closest?.('#assetsPopover');if(pop)return ['resource',pop,'asset-drop-active'];
 if(homeVisible()&&app.filter==='resource'&&target.closest?.('#homeWorkspacePane,#homeMain')){
  return ['resource',$('#homeWorkspacePane')||$('#homeMain'),'asset-drop-active'];
 }
 const stage=target.closest?.('#stageScroller');if(stage)return ['canvas',stage,'drag-over'];
 return [null,target.closest?.('#uploadFontBtn'),'dragover'];
}
let dropHighlight,dropFolderHover,dropHintBanner,dropQueue=Promise.resolve();
const handledFileDrops=new WeakSet();
function updateResourceFileDropHint(zone,target){
 if(zone!=='resource'||!homeVisible()||app.filter!=='resource'){
  dropFolderHover?.classList.remove('folder-file-over');
  dropFolderHover=null;
  dropHintBanner?.remove();
  dropHintBanner=null;
  return;
 }
 const folderEl=target?.closest?.('[data-drop-folder]');
 if(dropFolderHover!==folderEl){
  dropFolderHover?.classList.remove('folder-file-over');
  dropFolderHover=folderEl||null;
  dropFolderHover?.classList.add('folder-file-over');
 }
 const pane=$('#homeWorkspacePane');
 if(pane){
  if(!dropHintBanner){
   dropHintBanner=document.createElement('div');
   dropHintBanner.id='resourceFileDropHint';
   dropHintBanner.className='resource-file-drop-hint';
   dropHintBanner.setAttribute('aria-hidden','true');
  }
  const folderName=folderEl?(folderEl.querySelector('.folder-name')?.textContent||folderEl.textContent||'папку').trim():'';
  dropHintBanner.textContent=folderEl?(folderEl.dataset.dropFolder?`Перетащите файлы для импорта в папку «${folderName}»`:'Перетащите файлы для импорта в «Все ресурсы»'):'Перетащите файлы для импорта';
  if(!dropHintBanner.isConnected)pane.append(dropHintBanner);
 }
}
function clearFileDropHighlight(){
 dropHighlight?.[0]?.classList.remove(dropHighlight[1]);dropHighlight=null;
 dropFolderHover?.classList.remove('folder-file-over');dropFolderHover=null;
 dropHintBanner?.remove();dropHintBanner=null;
 projectDrop.classList.add('hidden');
}
let jsonImportPending=false;
function projectImportBlocked(){
 if(jsonImportPending||projectOperation||zipWorkspaceBusy||replacementFrozen||replacementSealed||!workspaceInstances.writable()){
  toast('Импорт сейчас недоступен. Дождись завершения текущей операции или обнови страницу');
  return true;
 }
 return false;
}
window.addEventListener('dragover',event=>{
 if(!isFileDrop(event))return;
 event.preventDefault();
 event.dataTransfer.dropEffect='copy';
 const [zoneKind,area,highlight]=fileDropZone(event.target);
 const {items}=event.dataTransfer;
 // File names are protected until drop. An empty MIME type may be any file.
 const entries=Array.from(items||[]).filter(item=>item.kind==='file');
 const images=entries.some(item=>!item.type||item.type.startsWith('image/'))||!entries.length;
 const zone=highlight==='dragover'||(zoneKind==='resource'&&homeVisible()&&app.filter==='resource')||images?area:null;
 if(dropHighlight?.[0]!==zone){clearFileDropHighlight();dropHighlight=[zone,highlight];zone?.classList.add(highlight)}
 updateResourceFileDropHint(zone?zoneKind:null,event.target);
 projectDrop.classList.toggle('hidden',!!zone||entries.length>0&&entries.every(item=>item.type.startsWith('image/')));
},{capture:true});
window.addEventListener('dragleave',event=>{
 if(isFileDrop(event)&&(!event.relatedTarget||!dropHighlight?.[0]?.contains(event.relatedTarget)))clearFileDropHighlight();
});
window.addEventListener('dragend',clearFileDropHighlight);
window.addEventListener('drop',event=>{
 if(!isFileDrop(event))return;
 clearFileDropHighlight();event.preventDefault();event.stopImmediatePropagation();
 if(handledFileDrops.has(event.dataTransfer))return;
 handledFileDrops.add(event.dataTransfer);
 if(blockMobileRichTextAction()||projectImportBlocked())return;
 const [zone]=fileDropZone(event.target), entries=Array.from(event.dataTransfer.items||[],item=>item.webkitGetAsEntry?.());
 const folders=entries.filter(entry=>entry?.isDirectory);
 const files=Array.from(event.dataTransfer.files).filter(file=>!folders.some(folder=>folder.name===file.name&&!file.type));
 const plan=fileDropPlan(files,zone);
 const canvasTarget={doc:app.doc,slide:app.doc?.activeSlideIndex,point:zone==='canvas'?clientDocPoint(event):null};
 const importProjectId=homeExportVisible()?homeTransferProject.value:app.currentProjectId;
 const project=currentProject(),dropFolderEl=event.target.closest?.('[data-drop-folder]');
 const folderId=dropFolderEl?(dropFolderEl.dataset.dropFolder||null):(app.resourceFolderId||null);
 dropQueue=dropQueue.then(async()=>{
  const folderFonts=(await Promise.all(folders.map(folder=>traverseFontEntry(folder)))).flat().filter(isFontFile);
  if(plan.fonts.length)await importFontFiles(plan.fonts);
  if(folderFonts.length)await importFontFiles(folderFonts,true);
  if(plan.images.length||zone==='resource'&&plan.rejected.length){
   if(zone==='resource')await addProjectResources(plan.images,project,folderId,plan.rejected);
   if(zone==='canvas'&&plan.images.length)await addDroppedImages(plan.images,canvasTarget);
   if(zone==='shape'&&plan.images.length)await svgFilesToShapes(plan.images);
  }
  if(plan.rejected.length&&zone!=='resource')toast('Формат файла не поддерживается в этой области: '+plan.rejected.map(file=>file.name).join(', '));
  else if(folders.length&&!folderFonts.length)toast('В папке нет подходящих шрифтов');
  for await(const file of distinctProjectFiles(plan.projects)){
   if(/\.kartodoc$/i.test(file.name))await importNative(file,importProjectId);
   else if(/\.kartofx$/i.test(file.name))await figmaExchange.openImport(file,importProjectId);
   else if(/\.zip$/i.test(file.name)){
    await zipBackupUI.importFile(file);
    const dialog=$('#zipBackupDialog');
    if(dialog.open)await new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
   }else await importJSON(file,importProjectId);
  }
 }).catch(error=>{console.warn('Ошибка импорта файлов:',error);toast('Не удалось завершить импорт файлов')});
},{capture:true});

function openSeriesExportDialog(context=pngExportContext()){
 if(pngExportBusy){toast('PNG уже подготавливается');return}
 seriesExportContext=context;const d=context.doc;
 $('#seriesExportList').innerHTML=d.slides.map((s,i)=>`<label class="series-export-item"><input type="checkbox" data-series-export="${i}" checked><span>Холст ${i+1}</span><small>${s.width} × ${s.height}</small></label>`).join('');
 openEditorDialog($('#seriesExportDialog'),closeSeriesExportDialog,'#seriesExportCancel');$('#seriesExportConfirm').disabled=false;
}
function closeSeriesExportDialog(release=true){if(release)seriesExportContext?.dispose?.();seriesExportContext=null;closeEditorDialog($('#seriesExportDialog'))}
$('#seriesCheckAll').onclick=()=>$$('[data-series-export]').forEach(cb=>cb.checked=true);
$('#seriesCheckNone').onclick=()=>$$('[data-series-export]').forEach(cb=>cb.checked=false);
$('#seriesCheckActive').onclick=()=>$$('[data-series-export]').forEach(cb=>{cb.checked=Number(cb.dataset.seriesExport)===seriesExportContext?.doc.activeSlideIndex});
$('#seriesExportCancel').onclick=closeSeriesExportDialog;
$('#seriesExportDialog').addEventListener('pointerdown',ev=>{if(ev.target.id==='seriesExportDialog')closeSeriesExportDialog()});
function toPNGBlob(target){return new Promise((resolve,reject)=>target.toBlob(b=>b?resolve(b):reject(new Error('PNG недоступен')),'image/png'))}
async function preparePNGCanvas(d,fonts){
 const dependencies=collectCanvasResources(d,{isVisible:isLayerVisible,hasEffect:type=>!!FX_TYPES[type]});
 const rejected=Array.isArray(d.rejectedImportedFonts)?d.rejectedImportedFonts.filter(font=>typeof font?.family==='string'):[];
 await prepareCanvasResources(dependencies,{readImage:imageResource,prepareFont:font=>{
  if(isSystemFont(font.family))return prepareSystemFace(font.family,font.weight,font.style,true);
  const records=isBundledRobotoReady(font.family,font.style)?fonts.filter(record=>
   record.family?.toLowerCase()!=='roboto'||String(record.weight)===String(font.weight)&&record.style===font.style):fonts;
  // Use the same matching as Canvas preparation. A newly installed matching
  // face takes precedence over the import failure for that slot.
  if(rejected.length&&rejected.includes(selectCustomFont(font,[...records,...rejected])?.record))
   throw new Error('Шрифт не загрузился при импорте');
  return fontResources.ensure(font,records);
 }});
}
async function pngCanvasBlob(d,fonts){
 await preparePNGCanvas(d,fonts);
 const c=document.createElement('canvas');c.width=d.width;c.height=d.height;
 // Font menu hover is transient editor state, never part of the saved snapshot.
 pngRendering=true;try{paintDocument(c.getContext('2d'),d,false)}finally{pngRendering=false}
 return toPNGBlob(c);
}
async function zipOriginal_exportSeriesIndices(indices,context=pngExportContext()){
 if(pngExportBusy){toast('PNG уже подготавливается');return}
 pngExportBusy=true;
 try{
  const {doc:d,project,base,fonts}=context;let counter=Number(project?.exportCounters?.[base])||0,done=0,failure='';
  for(const i of indices){
   const page=slideAsDoc(d,i);
   if(page.width*page.height>30000000){failure='Слишком большой холст №'+(i+1);break}
   try{
    const blob=await pngCanvasBlob(page,fonts);
    downloadBlob(blob,`${base} ${counter+1}.png`);counter++;done++;
   }catch(error){failure='Ошибка экспорта холста '+(i+1)+': '+error.message;break}
  }
  if(done&&project){project.exportCounters||={};project.exportCounters[base]=counter;if(!await persistProjectForUI(project)){toast('PNG выгружены; счётчик не сохранён');return}}
  if(done)toast(`Экспортировано холстов: ${done}. ${failure||'Если браузер блокирует несколько загрузок, разреши их для приложения.'}`);
  else if(failure)toast(failure);
 }finally{pngExportBusy=false}
}
$('#seriesExportConfirm').onclick=async()=>{
 const ids=$$('[data-series-export]:checked').map(x=>Number(x.dataset.seriesExport));if(!ids.length){toast('Выбери хотя бы один холст');return}
 const context=seriesExportContext;if(!context)return;
 $('#seriesExportConfirm').disabled=true;closeSeriesExportDialog(false);
 try{await exportSeriesIndices(ids,context)}finally{context.dispose?.()}
};
function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;($('#zipBackupDialog[open]')||document.body).append(a);a.click();a.remove();const timer=setTimeout(()=>URL.revokeObjectURL(url),30000);return()=>{clearTimeout(timer);URL.revokeObjectURL(url)}}
function niceName(s){return sanitizeCardTitle(s).slice(0,100)}
async function zipOriginal_exportPNG(context=pngExportContext()){
 if(pngExportBusy){toast('PNG уже подготавливается');return}
 const {doc:d,project,base,fonts}=context;
 if(d.slides?.length>1){openSeriesExportDialog(context);return}
 if(d.width*d.height>30000000){toast('Слишком большой холст для телефона');return}
 pngExportBusy=true;
 try{
  const blob=await pngCanvasBlob(d,fonts),previous=project?.exportCounters?.[base]||0;
  downloadBlob(blob,base+(previous?' '+previous:'')+'.png');
  if(project){project.exportCounters||={};project.exportCounters[base]=previous+1;try{await persistProject(project)}catch(error){console.error(error);toast('Счётчик экспорта не сохранён')}}
 }catch(error){toast(error.message||'Ошибка экспорта PNG')}
 finally{pngExportBusy=false}
}
function referencedFontFaces(documents,include=()=>true){
 const faces=new Map();
 for(const doc of documents)for(const card of [doc,...(doc.slides||[])])for(const e of card.elements||[]){
  if(e.type!=='text')continue;
  for(const style of [resolveRichTextStyle(e),...(e.textRuns||[]).map(run=>resolveRichTextStyle(e,run.style))]){
   const {fontFamily:family,fontWeight:weight,fontStyle:styleName}=style;
   if(include(family))faces.set(exchangeStyleKey({family,weight,style:styleName}),{family,weight,style:styleName});
  }
 }
 return [...faces.values()];
}
const referencedSystemFaces=documents=>collectReferencedFontFaces(documents).filter(face=>isSystemFont(face.family));
async function prepareSystemReferences(doc){
 const ready=[];
 await Promise.all(referencedSystemFaces([doc]).map(async face=>{
  if(await prepareSystemFace(face.family,face.weight,face.style))ready.push(face);
 }));
 return ready;
}
const portableImportedFonts=()=>{const base=app.fonts.filter(font=>!isSystemFont(font.family)).map(clone);
 const extra=(cloudLibraryHost.fontsUI?.loadedFonts?.()||[]).filter(f=>!base.some(b=>b.id===f.id||b.signature&&b.signature===f.signature)).map(clone);
 return [...base,...extra];};
async function exportProjectFonts(documents,references=referencedSystemFaces(documents),format='JSON'){
 const base=format==='JSON'?portableImportedFonts():[...app.fonts.filter(font=>!isSystemFont(font.family)),...(cloudLibraryHost.fontsUI?.loadedFonts?.()||[]).filter(f=>!app.fonts.some(b=>b.id===f.id||b.signature&&b.signature===f.signature))];
 const fonts=base;
 if(!references.length)return {fonts,warning:''};
 const names=[...new Set(references.map(({family})=>fontFamilyLabel(family)))];
 if(!confirm(`Включить файлы системных шрифтов в ${format}?\n${names.join(', ')}\n\nНажми «OK», только если лицензии позволяют передать эти редактируемые файлы. «Отмена» сохранит ${format} со ссылками на шрифты.`))
  return {fonts,warning:'Системные шрифты сохранены как ссылки. На другом устройстве при отсутствии начертания используется Roboto.'};
 const missing=[];
 for(const {family,weight,style} of references){
  const saved=storedSystemFace({family,weight,style});
  try{
   const buffer=saved&&fontBuffer(saved.data);
   if(buffer&&embeddedFontPermitted(buffer)){fonts.push(clone(saved));continue}
   const result=!saved&&await systemFonts.portableBytes(family,weight,style);
   if(result){
    fonts.push({id:uid(),family,name:family,weight:Number(weight),style,source:'project-local',exchangeStyle:result.face.face,
     signature:sha256Hex(new Uint8Array(result.buffer)),data:await readDataURL(new Blob([result.buffer],{type:'application/octet-stream'}))});
    continue;
   }
  }catch(error){console.warn('Системное начертание не упаковано',error)}
  missing.push(fontFamilyLabel(family)+' '+weightLabel(weight,style));
 }
 return {fonts,warning:missing.length?'Не включены файлы: '+missing.join(', ')+'. Проверь доступ к каталогу и разрешение встраивания.':''};
}
function exportJSON(source=app.doc){
 if(!source||blockMobileRichTextAction())return;
 const document=mobileTextConfirmedDocument(source);
 syncCurrentSlide(document);
 const cloud=cloudTab(document.id);
 if(cloud){
  const payload={format:'kartochnaya-v1',...cloud.json(document),exportedAt:new Date().toISOString()};
  downloadBlob(new Blob([JSON.stringify(payload)],{type:'application/json'}),niceName(document.title)+'.json');
  return;
 }
 const references=referencedSystemFaces([document]),shapeCatalog=shapeCatalogSnapshot();
 const save=({fonts,warning})=>{
  const payload={format:'kartochnaya-v1',document,shapeCatalog,fonts,exportedAt:new Date().toISOString()};
  downloadBlob(new Blob([JSON.stringify(payload)],{type:'application/json'}),niceName(document.title)+'.json');
  if(warning)toast(warning);
 };
 if(references.length)void exportProjectFonts([document],references).then(save).catch(error=>toast('Ошибка подготовки JSON: '+error.message));
 else save({fonts:portableImportedFonts()});
}
function exportProjectDocuments(id){
 const records=new Map(projectDocs(id).map(doc=>[doc.id,clone(doc)]));
 for(const tab of documentTabSession.tabs){
  if(tab.doc.projectId!==id||cloudTab(tab.id))continue;
  const view=documentTabSession.activeId===tab.id?app:tab.view;
  const source=view.historyPreviewOriginal?JSON.parse(view.historyPreviewOriginal.key):tab.doc;
  const snapshot=mobileTextConfirmedDocument(source);
  syncCurrentSlide(snapshot);
  records.set(tab.id,snapshot);
 }
 return [...records.values()];
}
async function exportProjectBackup({projectId=app.currentProjectId,emergency=false}={}){
 if(blockMobileRichTextAction())return;
 if(emergency){if(!confirm('Аварийная копия содержит доступные данные из памяти. Полнота сохранения не гарантируется'))return}
 else if(!homeVisible()&&app.doc?.projectId===projectId&&!await flushSave())return;
 try{
 const project=availableProjects().find(entry=>entry.id===projectId);if(!project)throw Error('Выбранный проект недоступен');
 const partial=cloudLibraryHost.storage?.rows().some(r=>r.projectId===projectId&&!r.local)||
  cloudLibraryHost.resourcesUI?.hasCloudOnlyItems(projectId);
 if(!emergency&&partial&&!confirm('JSON проекта включает только локальные документы, папки и ресурсы. Облачные оригиналы и история не войдут в файл. Продолжить?'))return;
 const documents=exportProjectDocuments(projectId),projectSnapshot=clone(project),shapeCatalog=shapeCatalogSnapshot();
 const {fonts,warning}=await exportProjectFonts(documents);
 const archive={format:'kartochnaya-project-v1',version:'0.19',exportedAt:new Date().toISOString(),project:projectSnapshot,documents,shapeCatalog,fonts};
 downloadBlob(new Blob([JSON.stringify(archive)],{type:'application/json'}),niceName(project.name)+(emergency?' - аварийная копия':' - проект Карточной')+'.json');toast(warning||(emergency?'Аварийный JSON проекта подготовлен':partial?'JSON содержит только локальные данные проекта':'Файл JSON проекта подготовлен'));
 }catch(error){console.error(error);toast('Ошибка подготовки JSON: '+error.message)}
}
$('#emergencyExportBtn').onclick=()=>cloudTab()?exportNative(app.doc):exportProjectBackup({projectId:app.doc.projectId,emergency:true});
$('#retryLocalSave').onclick=()=>{
 const tab=liveDocumentTab();
 if(!tab||tab.doc!==app.doc||cloudTab()||blockMobileRichTextAction())return;
 if(hasPointerPreview()||app.penDraft){toast('Заверши правку перед сохранением');return}
 if(app.historyPreviewOriginal)endHistoryPreview();
 if(app.editingId)closeInlineText();
 void flushSave();
 refreshSaveStatus();
};
// One editor instance serializes project operations; the UI cannot change context mid-commit.
let projectOperation=false,deletingProjectId=null;
const deletedProjectIds=new Set();
function blockProjectInteraction(event){if(!workspaceInstances.writable()||(replacementFrozen&&!event.target.closest?.('#zipBackupDialog,#zipInput,#backupPreflightDialog'))||projectOperation&&!removingDocuments||zipWorkspaceBusy){event.preventDefault();event.stopImmediatePropagation()}}
for(const name of ['click','keydown','pointerdown','input','change','drop'])document.addEventListener(name,blockProjectInteraction,true);
async function importProjectBackup(payload){return importProjectSet(payload,[{project:payload.project,documents:payload.documents}],2000)}
async function prepareImportedFonts(rawFonts,documents,existing,diagnostics){
 if(rawFonts!=null&&!Array.isArray(rawFonts))throw Error('Некорректный список шрифтов');
 const records=[],faces=[],rejected=[],families=new Map();
 for(const [index,raw] of (rawFonts||[]).entries()){
  const path=`fonts[${index}]`;
  if(typeof raw?.data!=='string'){diagnostics.warnings.push({code:'font-without-data',path});continue}
  const font=normaliseFont({...clone(raw),id:uid(),source:isSystemFont(raw.family)?'project-local':'project'});
  if(isSystemFont(font.family)){
   const face=systemFonts.resolveFace(font.family,font.weight,font.style);
   if(sameFontData(font,exactFileForFace(face,existing))){
    diagnostics.info.push({code:'duplicate-font-skipped',path});continue;
   }
  }
  const key=font.family.toLowerCase();
  if(!families.has(key))families.set(key,[]);
  families.get(key).push({font,path});
 }
 const replacements=new Map();
 for(const [family,items] of families){
  const matches=existing.filter(font=>font.family.toLowerCase()===family);
  const matchesSlot=(a,b)=>a.weight===b.weight&&a.style===b.style;
  const conflict=items.find(({font})=>matches.some(stored=>matchesSlot(stored,font)&&!sameFontData(stored,font)));
  if(conflict&&isSystemFont(conflict.font.family)){
   diagnostics.warnings.push({code:'system-font-conflicting-file',path:conflict.path});
   continue;
  }
  // Use the same binary identity for files, JSON, selective ZIP and native copies.
  let alias;
  if(conflict){
   const {font}=conflict;
   const bytes=fontBuffer(font.data);
   alias=existingConflictAlias(font,items.map(item=>item.font),existing)||
    font.family+' · '+sha256Hex(bytes?new Uint8Array(bytes):new TextEncoder().encode(font.data)).slice(0,8);
  }
  if(alias)replacements.set(family,alias);
  for(const {font,path} of items){
   if(alias)font.name=font.family=alias;
   const slots=[...existing,...records].filter(stored=>stored.family.toLowerCase()===font.family.toLowerCase()&&matchesSlot(stored,font));
   if(slots.some(stored=>sameFontData(stored,font))){diagnostics.info.push({code:'duplicate-font-skipped',path});continue}
   if(slots.length){diagnostics.warnings.push({code:'font-slot-conflict',path});continue}
   try{faces.push(...await fontResources.prepare(font));records.push(font)}
   catch(error){
    console.warn('Шрифт пропущен при импорте',error);diagnostics.warnings.push({code:'unsupported-font-skipped',path});
    if(!isSystemFont(font.family)){
     const {family,name,weight,style}=font;
     rejected.push({family,name,weight,style});
    }
   }
  }
 }
 if(replacements.size)for(const doc of documents)for(const card of [doc,...(doc.slides||[])])for(const e of card.elements||[]){
  if(e.type!=='text')continue;
  for(const style of [e,...(e.textRuns||[]).map(run=>run.style).filter(Boolean)]){
   const alias=replacements.get(style.fontFamily?.toLowerCase());
   if(alias)style.fontFamily=alias;
  }
 }
 // Keep only face metadata in documents that reference the rejected fonts.
 // This survives reopening and backups without installing the damaged file.
 if(rejected.length)for(const doc of documents){
  const families=new Set(referencedFontFaces([doc]).map(font=>font.family.toLowerCase()));
  const required=rejected.filter(font=>families.has(font.family.toLowerCase())||families.has(String(font.name||'').toLowerCase()));
  if(required.length){
   const previous=Array.isArray(doc.rejectedImportedFonts)?doc.rejectedImportedFonts:[];
   doc.rejectedImportedFonts=[...new Map([...previous,...required].map(font=>[JSON.stringify(font),font])).values()];
  }
 }
 return {records,faces,replacements};
}
async function importProjectSet(payload,items,maxDocuments,zipSnapshot=null,checkActive=()=>{}){
 if(projectOperation)throw Error('Дождись завершения операции с проектами');
 projectOperation=true;
 try{
  const context={projectId:app.currentProjectId,doc:app.doc,tab:documentTabSession.activeId,home:homeVisible()};
  const plan=prepareProjectImport(items,{generateId:uid,now:Date.now(),existingProjectIds:(zipSnapshot?.projects||app.projects).map(p=>p.id),existingDocumentIds:(zipSnapshot?.docs||app.docs).map(d=>d.id),maxDocuments,maxProjects:zipSnapshot?Number.MAX_SAFE_INTEGER:500});
  const sections=payload.shapeCatalog?validateShapeCatalog(clone(payload.shapeCatalog)):null;
  if(!await flushSave())throw Error('Сохранение не подтверждено. Не закрывай приложение');
  const diagnostics=plan.diagnostics;
  const accepted=(zipSnapshot?.fonts||app.fonts).map(f=>normaliseFont(clone(f)));
  const {records:fonts,faces}=await prepareImportedFonts(payload.fonts,plan.documents,accepted,diagnostics);
  if(app.currentProjectId!==context.projectId||app.doc!==context.doc||documentTabSession.activeId!==context.tab||homeVisible()!==context.home)throw Error('Контекст изменился; повтори импорт');
  checkActive();
  const stores=['projects','docs'];if(fonts.length)stores.push('fonts');if(sections)stores.push('settings');
  await runStoreTransaction(app.db,stores,'readwrite',store=>{
   for(const project of plan.projects)store('projects').add(project);
   for(const doc of plan.documents)store('docs').add(doc);
   for(const font of fonts)store('fonts').add(font);
   if(sections)store('settings').put({key:'shapes-v1',sections});
  });
  app.projects.push(...plan.projects);app.docs.push(...plan.documents);app.fonts.push(...fonts);
  // Registration is outside IndexedDB atomicity; loading happened before the transaction.
  registerImportedFaces(faces);
  if(sections)applyShapeCatalog(sections);
  if(diagnostics.warnings.length)console.warn('Диагностика импорта',diagnostics);
  if(app.currentProjectId===context.projectId&&app.doc===context.doc&&documentTabSession.activeId===context.tab&&homeVisible()===context.home&&plan.projects.length){
   useProjectId(plan.projects[0].id);app.filter='template';
   const first=plan.documents.find(doc=>doc.projectId===plan.projects[0].id);
   if(context.home||!first)showHome('workspace');else openDocumentTab(first);
  }
  renderLibrary();toast(`Импортировано проектов: ${plan.projects.length}`+(diagnostics.warnings.length?` · предупреждений: ${diagnostics.warnings.length}`:''));
  return diagnostics;
 }finally{projectOperation=false}
}
async function zipOriginal_importJSON(file,projectId){
 try{
  const initial=figmaContext(),text=await file.text();
  let payload;
  try{payload=JSON.parse(text)}catch{throw Error('Файл JSON повреждён или содержит синтаксическую ошибку')}
  if(!payload||typeof payload!=='object')throw Error('Неверный формат JSON КАРТОЧНОЙ');
  const current=figmaContext();
  if(Object.keys(initial).some(key=>initial[key]!==current[key]))throw Error('Контекст изменился; повтори импорт');
  if(payload.format==='kartochnaya-workspace-v1'){await importWorkspaceBackup(payload);return}
  if(payload.format==='kartochnaya-project-v1'){await importProjectBackup(payload);return}
  if(projectOperation)throw Error('Дождись завершения операции с проектами');
  await ensureProject(projectId);
  const d=payload.document||payload;
  if(!Array.isArray(d.elements)||!d.width||!d.height)throw Error('Неверный формат JSON КАРТОЧНОЙ');
  if(d.width>5000||d.height>5000)throw Error('Холст больше 5000 px');
  if(payload.shapeCatalog){applyShapeCatalog(payload.shapeCatalog);await persistShapeCatalog()}
  const imp=cloneDocumentGraph(d),invalidMarkers=cleanImportedListMarkers(imp),invalidTypography=cleanImportedTypography(imp);
  const fontDiagnostics={warnings:[],info:[]};
  const {records:fonts,faces}=await prepareImportedFonts(payload.fonts,[imp],app.fonts,fontDiagnostics);
  if(fonts.length){
   await workspaceBarrier.track(runStoreTransaction(app.db,['fonts'],'readwrite',store=>{for(const font of fonts)store('fonts').add(font)}),{store:'fonts',write:true});
   app.fonts.push(...fonts);registerImportedFaces(faces);
  }
  imp.projectId=projectId;imp.title=(imp.title||'Импорт')+' (импорт)';
  imp.type=['template','card'].includes(imp.type)?imp.type:'template';imp.createdAt=Date.now();imp.updatedAt=Date.now();
  const fromHome=homeVisible();
  if(!await flushSave())throw Error('Сохранение не подтверждено. Не закрывай приложение');
  if(fromHome){
   await dbOp('docs','readwrite',s=>s.put(clone(imp)));app.docs.push(clone(imp));if(projectId!==app.currentProjectId)useProjectId(projectId);app.filter=imp.type;
   closeDialogs();showHome('workspace');
  }else{openDocumentTab(imp);closeDialogs()}
  toast(invalidMarkers||invalidTypography||fontDiagnostics.warnings.length?'Документ импортирован · часть настроек текста или шрифтов пропущена':'Документ импортирован');
 }catch(e){console.error(e);toast('Ошибка: '+e.message)}
}
async function storeNewDocument(doc){
 try{await ensureProject(doc.projectId)}catch(error){toast(error.message);return false}
 cloudLibraryHost.storage?.created(doc);try{await writeLocalDocument(clone(doc))}catch(error){toast('Документ не сохранён. Проверь доступ к хранилищу.');return false}app.docs.push(clone(doc));app.filter=doc.type;renderLibrary();toast(doc.type==='card'?'Карточка добавлена в список':'Копия добавлена в список');return true}
async function makeCardFrom(template){const fromEditor=!homeVisible()&&app.doc?.id===template.id;
 if(!await flushSave())return;const source=app.docs.find(d=>d.id===template.id)||template;
 const cloud=cloudTab(source.id);
 if(cloud){
  try{
   const target=cloud.projectId,origin=cloudLibraryHost.storage?.context;
   const packed=await cloud.export(clone(source));
   const decoded=await readDocumentFile(new Blob([packed.bytes]),nativeLimits(),checkNativeImage);
   if(app.doc?.id!==source.id||target!==app.currentProjectId||homeVisible())return;
   decoded.doc=createCardFromTemplate(decoded.doc,target);
   await importNative(null,target,{decoded,signal:new AbortController().signal,origin});
  }catch(error){toast('Не удалось создать карточку. '+error.message)}
  return;
 }
 const doc=createCardFromTemplate(source,source.projectId);
 if(!await storeNewDocument(doc))return;
 // Keep the source template open in its tab; do not unexpectedly navigate away
 // if the user switched documents during the asynchronous save.
 if(fromEditor&&!homeVisible()&&app.doc?.id===template.id)openDocumentTab(doc)}
async function duplicateDoc(source){if(!homeVisible()&&!await flushSave())return;const doc=cloneDocumentGraph(source);doc.projectId=source.projectId;doc.title=source.title+' · копия';if(doc.type==='card')doc.hasCustomName=true;doc.createdAt=doc.updatedAt=Date.now();
 ensureDocumentSlides(doc);applySlideToRoot(doc,0);
 if(!await storeNewDocument(doc))return;if(!homeVisible())toast('Копия создана. Открой её из рабочего пространства.')}
async function removeDoc(source){
 const {id:docId,projectId}=source;
 const storage=cloudLibraryHost.storage;
 if(storage&&!await storage.canDelete(projectId,docId))return;
 const discardTabs=cloudLibraryHost.deletionSnapshot(projectId,new Set([docId]));
 if(discardTabs===null)return toast('Заверши редактирование или предпросмотр документа.');
 if(!confirm(`Удалить «${source.title}» с устройства? Вкладка закроется, несохранённые правки будут потеряны. Отменить удаление нельзя.`))return;
 try{
  await cloudLibraryHost.exclusive({mode:'delete',projectId,rows:[{docId}],discardTabs},
   ()=>cloudLibraryHost.localRemoveDoc(projectId,docId,source));
 }catch(error){toast(error.userMessage?error.message:'Не удалось удалить документ. Проверь состояние копий.')}
}
function homeVisible(){return !$('#homeScreen').classList.contains('hidden')}
function showHome(section='workspace'){
 if(blockMobileRichTextAction())return;
 const returning=section==='workspace'&&liveDocumentTab()&&cloudTab();
 cloudLibraryHost.indicate?.(null);
 if(typographyOpen)queueMicrotask(syncTypographyPanel);
 closeDocumentTabsMenu();
 if(documentTabSession.activeId!=='home')captureDocumentTab();else closeEditorTransientUI();documentTabSession.activeId='home';renderDocumentTabs();
 closeDialogs();$('#app').classList.add('hidden');$('#homeScreen').classList.remove('hidden');
 document.dispatchEvent(new CustomEvent('karto-screen-change',{detail:{screen:'home'}}));
 $$('.home-nav-item').forEach(b=>{const match=b.dataset.homeNav===section;b.classList.toggle('active',match);b.setAttribute('aria-current',match?'page':'false')});
 for(const [name,id] of Object.entries({workspace:'homeWorkspacePane',fonts:'fontDialog',export:'homeExportPane',data:'homeDataPane',settings:'homeSettingsPane'}))
  $('#'+id).classList.toggle('hidden',section!==name);
 $('#homeProjectBadge').textContent=currentProject()?.name||'Проекты';
 if(section==='workspace')renderLibrary();
 if(section==='fonts')renderFonts();
 if(section==='export'){homeTransferProject.value='';renderHomeExport()}
 if(section==='settings')renderHomeSettings();
 $('#homeMain').scrollTop=0;
 if(returning) returning.returnToProject();
}
function openEditor(){closeDocumentTabsMenu();closeDialogs();$('#homeScreen').classList.add('hidden');$('#app').classList.remove('hidden');document.dispatchEvent(new CustomEvent('karto-screen-change',{detail:{screen:'editor'}}));requestAnimationFrame(()=>{if(!app.doc)return;applyZoom();paint();refreshLayers();refreshInspector();renderDocumentTabs()})}
function showDialog(id){closeDocumentTabsMenu();if(id==='libraryDialog'){showHome('workspace');return}if(id==='fontDialog'){showHome('fonts');return}if(id==='layersDialog')renderMobileLayers();closeDialogs();
 $('#shade').classList.remove('hidden');
 openEditorDialog($('#'+id),closeDialogs,id==='sizeDialog'?'#newDocTitle':'.dialog-close');
}
function closeDialogs(){const root=currentDialog()?.root;if(root?.matches('.dialog'))closeEditorDialog(root);$('#shade').classList.add('hidden')}
const libraryViews={template:'grid',card:'grid',resource:(()=>{try{return localStorage.getItem('kartochnaya-resource-view')==='list'?'list':'grid'}catch{return 'grid'}})()};
const libraryIcons={
 plus:'<path d="M12 5v14M5 12h14"/>',
 copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
 trash:'<path d="M3 6h18M9 6V4h6v2m4 0-1 14H6L5 6m4 4v7m6-7v7"/>'
};
function libraryIcon(name){return `<svg aria-hidden="true" viewBox="0 0 24 24">${libraryIcons[name]}</svg>`}
function libraryAction(name,title,act,kind='projectact',danger=false){return `<button type="button" class="card-action${danger?' danger':''}" data-${kind}="${act}" title="${html(title)}" aria-label="${html(title)}">${libraryIcon(name)}</button>`}

function resourceFolders(project=currentProject()){if(!project)return [];project.resourceFolders||=[];return project.resourceFolders}
function resourceFolderPath(folderId=app.resourceFolderId,project=currentProject()){
 const folders=resourceFolders(project),path=[];const seen=new Set();let id=folderId;while(id&&!seen.has(id)){seen.add(id);const f=folders.find(f=>f.id===id);if(!f)break;path.unshift(f);id=f.parentId||null}return path;
}
function currentResourceFolder(){return resourceFolders().find(f=>f.id===app.resourceFolderId)||null}
function folderBreadcrumbHTML(){const path=resourceFolderPath();return `<button data-folder-open="root" title="Корень библиотеки">Все ресурсы</button>`+path.map(f=>`<span>›</span><button data-folder-open="${html(f.id)}">${html(f.name)}</button>`).join('')}
function folderHTML(folder,popover=false){
 const folderIcon='<svg viewBox="0 0 64 48" aria-hidden="true"><path d="M5 13V9Q5 6 9 6H26L32 12H55Q59 12 59 17V40Q59 44 55 44H9Q5 44 5 40Z"/></svg>';
 if(popover)return `<div class="asset-folder asset-pop-folder" data-drop-folder="${html(folder.id)}"><button type="button" data-folder-open="${html(folder.id)}" class="folder-open-icon" title="Открыть папку">${folderIcon}</button><span class="assets-name folder-name" data-rename-folder="${html(folder.id)}" title="Дважды нажми для переименования">${html(folder.name)}</span></div>`;
 const project=currentProject(),descendants=folderChildren(project,folder.id);
 const direct=(project.resources||[]).filter(a=>a.folderId===folder.id&&a.src);
 const nested=(project.resources||[]).filter(a=>a.folderId!==folder.id&&descendants.has(a.folderId)&&a.src);
 const previews=[...direct,...nested].slice(0,4);
 const cells=Array.from({length:4},(_,i)=>previews[i]
  ?`<span class="folder-preview-cell"><img src="${html(previews[i].src)}" alt="" loading="lazy"></span>`
  :'<span class="folder-preview-cell folder-preview-placeholder"></span>').join('');
 const pencil='<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4l11-11a2.1 2.1 0 0 0-4-4L4 16v4z"/><path d="m13.5 6.5 4 4"/></svg>';
 const trash='<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5h18M9 3h6M5.5 6.5l1.1 14h10.8l1.1-14M10 10v7M14 10v7"/></svg>';
 return `<article class="project-card resource-folder-card" data-folder-card="${html(folder.id)}" data-drop-folder="${html(folder.id)}" data-preview-count="${previews.length}">
 <button type="button" class="resource-folder-preview" data-folder-open="${html(folder.id)}" title="Открыть папку «${html(folder.name)}»" aria-label="Открыть папку «${html(folder.name)}»">
  <span class="folder-preview-grid" aria-hidden="true">${cells}</span>
  ${previews.length?'':`<span class="folder-preview-empty" aria-hidden="true">${folderIcon}</span>`}
 </button>
 <div class="resource-folder-footer">
  <div class="folder-name" data-rename-folder="${html(folder.id)}" title="Дважды нажми для переименования">${html(folder.name)}</div>
  <div class="asset-folder-actions">
   <button type="button" aria-label="Переименовать папку" title="Переименовать папку" data-folder-rename="${html(folder.id)}">${pencil}</button>
   <button type="button" class="folder-delete" aria-label="Удалить папку" title="Удалить папку" data-folder-delete="${html(folder.id)}">${trash}</button>
  </div>
 </div></article>`;
}
function resourceMoveSelect(asset){return `<select class="resource-move" data-asset-move="${html(asset.id)}" title="Переместить в папку"><option value="" ${!asset.folderId?'selected':''}>↳ Корень</option>`+resourceFolders().map(f=>`<option value="${html(f.id)}" ${f.id===asset.folderId?'selected':''}>${'· '.repeat(resourceFolderPath(f.id).length-1)}${html(f.name)}</option>`).join('')+'</select>'}
function folderChildren(project,folderId){const folders=resourceFolders(project);const found=new Set([folderId]),queue=[folderId];for(const id of queue){for(const f of folders){if(f.parentId===id&&!found.has(f.id)){found.add(f.id);queue.push(f.id)}}}return found}
function resolveResourceProjectId(explicitProjectId=null){return explicitProjectId||currentProject()?.id||cloudLibraryHost.resourcesUI?.resolveProjectId?.(app.resourceFolderProjectId)||null}
function resolveResourceMutationProject(){const cur=currentProject();if(cur)return cur;const all=availableProjects();return all.length===1?all[0]:null}
function hasResourceFolder(projectId,folderId){if(!projectId||!folderId)return false;const local=availableProjects().find(x=>x.id===projectId);return resourceFolders(local).some(f=>f.id===folderId)||!!cloudLibraryHost.resourcesUI?.hasFolder(projectId,folderId)}
async function moveAssetToFolder(assetId,folderId,projectId=null){if(cloudLibraryHost.resourcesUI){const pid=projectId||resolveResourceMutationProject()?.id||null;if(!pid){toast('Сначала выбери проект');return}await cloudLibraryHost.resourcesUI.moveResource(pid,assetId,folderId);return}const p=currentProject(),a=p?.resources?.find(a=>a.id===assetId);if(!a)return;if(folderId&&!resourceFolders(p).some(f=>f.id===folderId))return;const next=clone(p);next.resources.find(a=>a.id===assetId).folderId=folderId||null;if(!await persistProjectForUI(next))return;Object.assign(p,next);renderLibrary();if(!$('#assetsPopover').classList.contains('hidden'))renderAssetsPopover()}
async function openResourceFolder(id,projectId=null){const pid=resolveResourceProjectId(projectId);if(id&&id!=='root'&&!hasResourceFolder(pid,id))return;app.resourceFolderId=!id||id==='root'?null:id;app.resourceFolderProjectId=pid||null;renderLibrary();if(!$('#assetsPopover').classList.contains('hidden'))renderAssetsPopover()}
async function createResourceFolder(){const p=resolveResourceMutationProject();if(!p){toast('Сначала выбери проект');return}if(cloudLibraryHost.resourcesUI){await cloudLibraryHost.resourcesUI.createFolder(p.id,app.resourceFolderId);return}const name=prompt('Название новой папки','Новая папка')?.trim();if(!name)return;const parentId=app.resourceFolderId||null;const next=clone(p);resourceFolders(next).push({id:uid(),name:name.slice(0,100),parentId,createdAt:Date.now()});if(!await persistProjectForUI(next))return;Object.assign(p,next);renderLibrary();if(!$('#assetsPopover').classList.contains('hidden'))renderAssetsPopover();toast('Папка создана')}
async function renameResourceFolder(id,projectId=null){const p=projectId?availableProjects().find(x=>x.id===projectId):resolveResourceMutationProject();if(p&&cloudLibraryHost.resourcesUI){await cloudLibraryHost.resourcesUI.renameFolder(p.id,id);return}const f=resourceFolders(p).find(x=>x.id===id);if(!f)return;const name=prompt('Название папки',f.name)?.trim();if(!name||name===f.name)return;const next=clone(p);next.resourceFolders.find(f=>f.id===id).name=name.slice(0,100);if(!await persistProjectForUI(next))return;Object.assign(p,next);renderLibrary();renderAssetsPopover()}
async function deleteResourceFolder(id,projectId=null){const p=projectId?availableProjects().find(x=>x.id===projectId):resolveResourceMutationProject();if(p&&cloudLibraryHost.resourcesUI){await cloudLibraryHost.resourcesUI.deleteFolder(p.id,id);return}const folder=resourceFolders(p).find(f=>f.id===id);if(!folder)return;
 const descendants=folderChildren(p,id),count=p.resources.filter(a=>descendants.has(a.folderId)).length;
 const destroy=confirm(`Папка «${folder.name}»: удалить вместе с содержимым (${count} ресурсов)?\nОК — безвозвратно удалить папки и ресурсы из библиотеки устройства. Изображения в документах останутся.\nОтмена — выбрать перемещение в корень.`);
 if(!destroy&&!confirm('Переместить все ресурсы этой папки (и вложенных папок) в корень и удалить папки?'))return;
 const next=clone(p);if(destroy)next.resources=next.resources.filter(a=>!descendants.has(a.folderId));else for(const a of next.resources)if(descendants.has(a.folderId))a.folderId=null;
 next.resourceFolders=next.resourceFolders.filter(f=>!descendants.has(f.id));if(!await persistProjectForUI(next))return;Object.assign(p,next);if(descendants.has(app.resourceFolderId))app.resourceFolderId=folder.parentId||null;renderLibrary();renderAssetsPopover();toast('Папка удалена')
}

function renderLibrary(){
 if(homeExportVisible())renderHomeExport();
 const p=currentProject();
 $('#libraryDialog').classList.toggle('no-local-project',!p&&!cloudLibraryHost.storage);
 $('#homeEditorBtn').disabled=!p&&!documentTabSession.tabs.length;
 if(!p&&!cloudLibraryHost.storage){
  $('#projectChooser').replaceChildren();$('#projectGrid').replaceChildren();return;
 }
 if(!p&&cloudLibraryHost.storage&&!cloudLibraryHost.resourcesUI&&app.filter==='resource')app.filter='all';
 const grid=$('#projectGrid');if(p&&!Array.isArray(p.resourceFolders))p.resourceFolders=[];const resProjectId=resolveResourceProjectId();if(app.resourceFolderId&&!hasResourceFolder(resProjectId,app.resourceFolderId)){app.resourceFolderId=null;app.resourceFolderProjectId=null;}
 const heading=$('#activeProjectName');if(heading)heading.textContent=p?.name||'';
 if(!cloudLibraryHost.storage)$('#projectChooser').innerHTML=app.projects.map(project=>`<button type="button" class="project-choice ${project.id===app.currentProjectId?'active':''}" data-switch-project="${project.id}" title="${html(project.name)}" aria-current="${project.id===app.currentProjectId?'true':'false'}"><span class="project-choice-cover">${project.cover?`<img src="${project.cover}" alt="" loading="lazy">`:`<span class="project-initial">${html(project.name.slice(0,1).toUpperCase())}</span>`}</span><span class="project-choice-name">${html(project.name)}</span></button>`).join('');
 $$('.project-tabs .tab').forEach(x=>x.classList.toggle('active',x.dataset.filter===app.filter));
 $('#docLibraryActions').classList.toggle('hidden',app.filter==='resource');
 const newCanvasTitle=app.filter==='card'?'Создать пустую карточку':'Создать пустой шаблон';
 $('#createTemplateBtn').title=newCanvasTitle;$('#createTemplateBtn').setAttribute('aria-label',newCanvasTitle);
 $('#cardListControls').classList.toggle('hidden',app.filter!=='card');
 $('#resourceControls').classList.toggle('hidden',app.filter!=='resource');
 const resource=app.filter==='resource';
 $('#resourceFabActions').classList.toggle('hidden',!resource);
 const switcher=$('#libraryViewControls');switcher.classList.remove('hidden');
 const mode=libraryViews[app.filter]||'grid';
 switcher.querySelectorAll('[data-library-view]').forEach(btn=>{const active=btn.dataset.libraryView===mode;btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',active?'true':'false')});
 grid.classList.toggle('list-view',mode==='list');
 grid.classList.toggle('resource-grid',resource);
 cloudLibraryHost.storage?.render(app.filter,mode);
 if(resource){
  if(cloudLibraryHost.resourcesUI){cloudLibraryHost.resourcesUI.renderLibrary();return}
  const folders=resourceFolders(p).filter(f=>(f.parentId||null)===(app.resourceFolderId||null));
  const resources=(p.resources||[]).filter(a=>(a.folderId||null)===(app.resourceFolderId||null));
  $('#resourceBreadcrumbs').innerHTML=folderBreadcrumbHTML();
  grid.innerHTML=folders.map(f=>folderHTML(f)).join('')+resources.map(asset=>`<article class="project-card asset-card" data-assetid="${html(asset.id)}" draggable="true"><div class="project-thumb" role="button" tabindex="0" data-assetact="insert" title="Добавить на холст"><img src="${asset.src}" alt="${html(asset.name)}" loading="lazy"></div><div class="project-title" data-rename="asset" title="Дважды нажми для переименования">${html(asset.name)}</div><div class="resource-card-footer">${resourceMoveSelect(asset)}<div class="project-controls">${libraryAction('plus','Добавить на холст','insert','assetact')}${libraryAction('trash','Удалить ресурс','remove','assetact',true)}</div></div></article>`).join('')||'<div class="empty-state">В этой папке пусто. Добавь изображения или создай папку.</div>';
  return;
 }
 if(cloudLibraryHost.storage)return;
 let docs=projectDocs().filter(d=>d.type===app.filter);
 if(app.filter==='card'){
  const query=$('#cardSearch').value.toLocaleLowerCase('ru').trim();
  docs=docs.filter(d=>d.title.toLocaleLowerCase('ru').includes(query));
  const [field,order]=$('#cardSort').value.split('-');docs.sort((a,b)=>{let v=field==='title'?a.title.localeCompare(b.title,'ru'):Number(a[field==='created'?'createdAt':'updatedAt']||0)-Number(b[field==='created'?'createdAt':'updatedAt']||0);return order==='asc'?v:-v});
 }else docs.sort((a,b)=>b.updatedAt-a.updatedAt);
 grid.innerHTML=docs.map(d=>`<article class="project-card ${d.slides?.length>1?'stack-card':''}" data-docid="${d.id}"><div class="project-thumb" data-thumb="${d.id}" data-projectact="open" role="button" tabindex="0" title="Открыть в редакторе" aria-label="Открыть ${html(d.title)}">${d.slides?.length>1?`<span class="series-count">▣ ${d.slides.length}</span>`:''}</div><div class="project-title" data-rename="doc" title="Дважды нажми для переименования">${html(d.title)}</div><div class="project-meta">${d.width} × ${d.height}<div>Создана: ${new Date(d.createdAt||d.updatedAt).toLocaleDateString('ru-RU')}</div><div>Изменена: ${new Date(d.updatedAt).toLocaleDateString('ru-RU')}</div></div><div class="project-controls">${d.type==='template'?libraryAction('plus','Создать карточку из шаблона','card'):''}${libraryAction('copy',d.type==='template'?'Дублировать шаблон':'Дублировать карточку','duplicate')}${libraryAction('trash',d.type==='template'?'Удалить шаблон':'Удалить карточку','delete','projectact',true)}</div></article>`).join('')||'<div class="empty-state">Здесь пока пусто. Создай макет или карточку.</div>';
 for(const d of docs){
  const cont=grid.querySelector(`[data-thumb="${d.id}"]`);if(!cont)continue;
  cloudLibraryHost.localCover(d,cont,mode==='list'?120:210);
 }
}
async function renameLibraryItem(label){
 if(label.querySelector('textarea'))return;
 const card=label.closest('.project-card');if(!card)return;
 const doc=card.dataset.docid?app.docs.find(d=>d.id===card.dataset.docid):null;
 const project=currentProject();const asset=card.dataset.assetid?project?.resources?.find(a=>a.id===card.dataset.assetid):null;
 const target=doc||asset;if(!target)return;
 const initial=target.name??target.title;const prevDrag=card.draggable;card.draggable=false;const textarea=document.createElement('textarea');textarea.className='project-title-edit';textarea.rows=2;textarea.maxLength=180;textarea.value=initial;label.textContent='';label.append(textarea);for(const ev of ['pointerdown','mousedown','mouseup','click','dblclick'])textarea.addEventListener(ev,e=>e.stopPropagation());textarea.addEventListener('dragstart',e=>{e.preventDefault();e.stopPropagation()});textarea.focus();textarea.select();
 let completed=false;
 async function finish(commit=true){if(completed)return;completed=true;const name=textarea.value.trim();if(commit&&name&&name!==initial){
  try{if(doc){
   if(!homeVisible()&&!await flushSave())throw Error('Сохранение не подтверждено');
   const openTab=documentTabSession.tabs.find(t=>t.id===doc.id);
   if(openTab?.view.historyPreviewOriginal)throw Error('Выйди из предпросмотра истории перед переименованием');
   const live=openTab?.doc||(app.doc?.id===doc.id?app.doc:null);
   // Read the outgoing tab's latest memory, not an older confirmed library row.
   const record=clone(live||app.docs.find(d=>d.id===doc.id)||doc);
   record.title=name;if(record.type==='card')record.hasCustomName=true;record.updatedAt=Date.now();
   // Apply the edit before awaiting: subsequent content snapshots must include it.
   if(live){live.title=name;live.updatedAt=record.updatedAt;if(live.type==='card')live.hasCustomName=true;renderDocumentTabs();if(app.doc===live)refreshSaveStatus()}
   if(!await saveDocumentSnapshot(record))throw Error('Сохранение названия не подтверждено');
  }else {asset.name=name;await persistProject(project)};toast('Название сохранено')}
  catch(err){console.error(err);toast('Не удалось сохранить название')}
 }textarea.remove();card.draggable=prevDrag;renderLibrary()}
 textarea.addEventListener('keydown',ev=>{ev.stopPropagation();if(systemKey(ev))return;if(ev.key==='Enter'&&!ev.shiftKey){ev.preventDefault();finish()}else if(ev.key==='Escape'){ev.preventDefault();finish(false)}});
 textarea.addEventListener('blur',()=>finish(),{once:true});
}


function renderAssetsPopover(){if(cloudLibraryHost.resourcesUI){cloudLibraryHost.resourcesUI.renderAssetsPopover();return}const list=$('#assetsPopoverGrid'),p=currentProject();if(!p)return;const assets=(p.resources||[]).filter(a=>(a.folderId||null)===(app.resourceFolderId||null)),folders=resourceFolders(p).filter(f=>(f.parentId||null)===(app.resourceFolderId||null));
 $('#assetsPopoverBreadcrumbs').innerHTML=folderBreadcrumbHTML();
 list.innerHTML=folders.map(f=>folderHTML(f,true)).join('')+assets.map(a=>`<div class="assets-choice" draggable="true" data-asset-pop-id="${html(a.id)}" title="Добавить на холст: ${html(a.name)}"><button type="button" data-insert-pop-id="${html(a.id)}" class="assets-preview"><img src="${html(a.src)}" alt="" loading="lazy"></button><span class="assets-name">${html(a.name)}</span>${resourceMoveSelect(a)}</div>`).join('')||'<div class="assets-empty">Папка пуста. Нажми «+», чтобы добавить изображение, или создай папку.</div>';
}
function showAssets(){const root=$('#assetsPopover');if(!root.classList.contains('hidden')){root.classList.add('hidden');return}openToolPopover('resources');root.classList.remove('hidden');renderAssetsPopover();const btn=mobileV36Small()?document.querySelector('[data-mobile="assets"]'):$('#dockAssets');if(!mobileV36Small()){const r=btn.getBoundingClientRect();root.style.left=Math.max(10,Math.min(innerWidth-root.offsetWidth-10,r.left+r.width/2-root.offsetWidth/2))+'px';root.style.bottom=Math.max(12,innerHeight-r.top+10)+'px'}else{root.style.removeProperty('left');root.style.removeProperty('bottom');syncMobileOverlayState()}}
$('#assetsPopoverClose').onclick=()=>$('#assetsPopover').classList.add('hidden');
$('#assetsPopoverAdd').onclick=()=>{if(!resolveResourceMutationProject())return toast('Сначала выбери проект');$('#resourceInput').click()};$('#assetsFolderAdd').onclick=createResourceFolder;$('#resourceNewFolder').onclick=createResourceFolder;
$('#assetsPopoverGrid').addEventListener('dblclick',ev=>{const label=ev.target.closest('[data-rename-folder]');if(label){ev.preventDefault();ev.stopPropagation();renameResourceFolder(label.dataset.renameFolder)}});
$('#assetsPopoverGrid').addEventListener('click',async ev=>{if(cloudLibraryHost.resourcesUI&&ev.target.closest('.asset-pop-folder'))return;const folder=ev.target.closest('[data-folder-open]');if(folder){await openResourceFolder(folder.dataset.folderOpen,folder.dataset.projectId||null);return}if(cloudLibraryHost.resourcesUI)return;if(ev.target.closest('select'))return;const card=ev.target.closest('[data-asset-pop-id]');if(!card)return;const a=currentProject()?.resources?.find(x=>x.id===card.dataset.assetPopId);if(!a)return;$('#assetsPopover').classList.add('hidden');await insertResourceAsset(a)});
document.addEventListener('pointerdown',ev=>{if(!$('#assetsPopover').classList.contains('hidden')&&!ev.target.closest('#assetsPopover,#dockAssets,#assetsBtn,[data-mobile="assets"]'))$('#assetsPopover').classList.add('hidden')});

async function zipOriginal_insertResourceAsset(asset){if(!asset)return;if(documentTabSession.activeId==='home'){const target=app.doc?.projectId===app.currentProjectId?app.doc:(projectDocs()[0]||newDoc());openDocumentTab(target)}if(!app.doc)return;const im=new Image();im.src=asset.src;try{await im.decode()}catch{toast('Ресурс не удалось открыть');return}
 const e=defaultElement('image');positionNewImage(e,{width:im.naturalWidth,height:im.naturalHeight});e.name=asset.name;e.imageSrc=asset.src;e.fillType='image';e.imageFit='fill';app.doc.elements.push(e);setSelected([e.id],true);commit();refreshLayers();refreshInspector();refreshMobileTools();closeDialogs();openEditor();toast('Ресурс добавлен на холст');
}
let creatingProject=false;
async function createProject(){
 if(creatingProject)return;
 creatingProject=true;
 const button=$('#createProjectBtn');button.disabled=true;
 try{
  // Existing project names are retained; choose the first free default name.
  const taken=new Set(availableProjects().map(p=>(p.name||'').trim().toLocaleLowerCase('ru')));
  let index=1;while(taken.has('проект '+index))index++;
  const name='Проект '+index;
  if(!await flushSave())return;
  const p={id:uid(),name,cover:'',resources:[],resourceFolders:[],exportCounters:{},createdAt:Date.now(),updatedAt:Date.now()};
  if(!await persistProjectForUI(p))return;
  app.projects.push(p);useProjectId(p.id);
  const doc=newDoc({title:'Новый шаблон'});cloudLibraryHost.storage?.created(doc);setDoc(doc);
  if(!await flushSave())return;
  app.filter='template';renderLibrary();toast('Проект создан');
 }finally{creatingProject=false;button.disabled=false}
}
async function switchProject(id){app.resumeAfterRestore=null;if(id===app.currentProjectId)return;useProjectId(id);app.filter='template';renderLibrary();toast('Проект переключён');}
async function zipOriginal_addProjectResources(files,p,folderId,rejectedFiles=[]){
 const allRejected=(rejectedFiles||[]).map(f=>({name:f.name,reason:'Неподдерживаемый формат файла'}));
 if(!p||(!files.length&&!allRejected.length))return;
 const prepared=[],failed=[...allRejected];
 const MAX_RES_BYTES=32*1024*1024;
 for(const file of files){
  if(!isImageFile(file)){failed.push({name:file.name,reason:'Неподдерживаемый формат файла'});continue}
  if(file.size>MAX_RES_BYTES){failed.push({name:file.name,reason:'Размер превышает 32 МБ'});continue}
  try{
   // Decode SVG only in image mode and persist the raster, as for the picker.
   const input=!file.type&&/\.svg$/i.test(file.name)?new Blob([file],{type:'image/svg+xml'}):file;
   const image=await compressImage(input);
   prepared.push({id:uid(),name:file.name,src:image.src,folderId,createdAt:Date.now(),width:image.width,height:image.height});
  }catch{failed.push({name:file.name,reason:'Не удалось декодировать изображение'})}
 }
 if(!availableProjects().some(x=>x.id===p.id)||folderId&&!hasResourceFolder(p.id,folderId)){
  toast('Проект или папка изменились. Выбери место назначения и повтори импорт');return;
 }
 const targetProject=await ensureProject(p.id).catch(()=>null);
 if(!targetProject){toast('Не удалось подготовить проект для ресурсов');return}
 if(targetProject.id===deletingProjectId||deletedProjectIds.has(targetProject.id)||replacementSealed){
  toast('Проект удаляется или уже удалён');return;
 }
 let added=0,dups=0,committedProject=null;const newlyAdded=[];
 try{
  await workspaceBarrier.track(runStoreTransaction(app.db,['projects'],'readwrite',access=>{
   const store=access('projects');
   const req=store.get(targetProject.id);
   req.onsuccess=()=>{
    const live=req.result||clone(targetProject);
    live.resources=[...(live.resources||[])];
    const existing=new Set(live.resources.filter(asset=>asset.folderId===folderId||!asset.folderId&&!folderId)
     .map(asset=>asset.name+'\n'+asset.src));
    for(const asset of prepared){
     const key=asset.name+'\n'+asset.src;
     if(existing.has(key)){dups++;continue}
     existing.add(key);live.resources.push(asset);newlyAdded.push(asset);added++;
    }
    if(added){
     live.updatedAt=Date.now();
     store.put(live);
     committedProject=live;
    }
   };
  }),{store:'projects',write:true});
 }catch(error){
  if(error?.userMessage)toast(error.message);
  else reportWriteFailure(error);
  toast('Не удалось сохранить ресурсы проекта');
  return;
 }
 if(added&&committedProject){
  Object.assign(targetProject,committedProject);
  if(targetProject===currentProject()){
   renderLibrary();
   if(!$('#assetsPopover').classList.contains('hidden'))renderAssetsPopover();
  }
  void cloudLibraryHost.resourcesUI?.onLocalResourcesAdded(committedProject.id,newlyAdded);
 }
 cloudLibraryHost.resourcesUI?.reportImportResult?.({total:files.length+allRejected.length,added,duplicates:dups,failed});
 toast(`Добавлено ресурсов: ${added}${dups?' · Дубли: '+dups:''}${failed.length?' · Не удалось открыть: '+failed.map(f=>f.name).join(', '):''}`);
}

// Folder navigation and moving assets work in both project library and editor popover.
$('#resourceBreadcrumbs').addEventListener('click',ev=>{const b=ev.target.closest('[data-folder-open]');if(b)openResourceFolder(b.dataset.folderOpen,b.dataset.projectId||null)});
$('#assetsPopoverBreadcrumbs').addEventListener('click',ev=>{const b=ev.target.closest('[data-folder-open]');if(b)openResourceFolder(b.dataset.folderOpen,b.dataset.projectId||null)});
for(const root of [$('#projectGrid'),$('#assetsPopoverGrid')]){
 root.addEventListener('change',ev=>{const sel=ev.target.closest('[data-asset-move]');if(sel)moveAssetToFolder(sel.dataset.assetMove,sel.value)});
 root.addEventListener('dragstart',ev=>{if(root.id==='projectGrid'&&cloudLibraryHost.resourcesUI)return;const asset=ev.target.closest('[data-assetid],[data-asset-pop-id]');if(!asset)return;ev.dataTransfer.setData('application/x-kartochnaya-resource',asset.dataset.assetid||asset.dataset.assetPopId);ev.dataTransfer.effectAllowed='move'});
 root.addEventListener('dragover',ev=>{if(root.id==='projectGrid'&&cloudLibraryHost.resourcesUI)return;const target=ev.target.closest('[data-drop-folder]');if(!target)return;if(ev.dataTransfer?.types?.includes('application/x-kartochnaya-resource')){ev.preventDefault();target.classList.add('folder-over')}});
 root.addEventListener('dragleave',ev=>{if(root.id==='projectGrid'&&cloudLibraryHost.resourcesUI)return;const target=ev.target.closest('[data-drop-folder]');if(target)target.classList.remove('folder-over')});
 root.addEventListener('drop',ev=>{if(root.id==='projectGrid'&&cloudLibraryHost.resourcesUI)return;const target=ev.target.closest('[data-drop-folder]');if(!target)return;const id=ev.dataTransfer.getData('application/x-kartochnaya-resource');target.classList.remove('folder-over');if(id){ev.preventDefault();ev.stopPropagation();moveAssetToFolder(id,target.dataset.dropFolder)}})
}

$('#projectGrid').addEventListener('dblclick',ev=>{if(ev.target.closest('textarea,.project-title-edit'))return;const f=ev.target.closest('[data-rename-folder]');if(f){if(cloudLibraryHost.resourcesUI)return;ev.preventDefault();ev.stopPropagation();renameResourceFolder(f.dataset.renameFolder);return}const label=ev.target.closest('.project-title[data-rename]');if(label){if(cloudLibraryHost.resourcesUI&&label.dataset.rename==='asset')return;ev.preventDefault();ev.stopPropagation();renameLibraryItem(label)}});
$('#projectGrid').addEventListener('click',async ev=>{
 if(ev.target.closest('.ws-res-folder')&&cloudLibraryHost.resourcesUI)return;
 const openFolder=ev.target.closest('[data-folder-open]');if(openFolder){await openResourceFolder(openFolder.dataset.folderOpen,openFolder.dataset.projectId||null);return}
 const renameFolder=ev.target.closest('[data-folder-rename]');if(renameFolder){await renameResourceFolder(renameFolder.dataset.folderRename);return}
 const deleteFolder=ev.target.closest('[data-folder-delete]');if(deleteFolder){await deleteResourceFolder(deleteFolder.dataset.folderDelete);return}
 if(ev.target.closest('.project-title, .project-title-edit'))return;
 const assetRow=ev.target.closest('[data-assetid]');
 if(assetRow){const act=ev.target.closest('[data-assetact]')?.dataset.assetact;if(!act)return;
  const p=currentProject(),asset=p?.resources?.find(a=>a.id===assetRow.dataset.assetid);if(!asset)return;
  if(act==='remove'){if(!confirm('Удалить ресурс «'+asset.name+'» из библиотеки на устройстве? Отменить удаление нельзя. Вставленные в документы изображения останутся.'))return;const next={...clone(p),resources:p.resources.filter(a=>a.id!==asset.id)};if(!await persistProjectForUI(next))return;Object.assign(p,next);renderLibrary();return}
  if(act==='insert')await insertResourceAsset(asset);return;
 }
 const card=ev.target.closest('[data-docid]');if(!card)return;
 const act=ev.target.closest('[data-projectact]')?.dataset.projectact;if(!act)return;
 const d=app.docs.find(doc=>doc.id===card.dataset.docid);if(!d)return;
 if(act==='delete'){await removeDoc(d);return}
 if(act==='card'){await makeCardFrom(d);return}
 if(act==='duplicate'){await duplicateDoc(d);return}
 if(act==='open')openDocumentTab(d)
});
$('#projectGrid').addEventListener('keydown',ev=>{const preview=ev.target.closest('.project-thumb[role="button"]');if(preview&&!systemKey(ev)&&!ev.repeat&&(ev.key==='Enter'||ev.key===' ')){ev.preventDefault();preview.click()}});
$('#libraryViewControls').addEventListener('click',ev=>{const btn=ev.target.closest('[data-library-view]');if(!btn)return;libraryViews[app.filter]=btn.dataset.libraryView;if(app.filter==='resource'){try{localStorage.setItem('kartochnaya-resource-view',btn.dataset.libraryView)}catch{}}renderLibrary()});

function renderFonts(){
 if(cloudLibraryHost.fontsUI){cloudLibraryHost.fontsUI.renderFonts();return}
 const term=$('#fontCatalogSearch').value.trim().toLocaleLowerCase();
 $('#fontList').innerHTML=fontFamilies().sort((a,b)=>fontFamilyLabel(a).localeCompare(fontFamilyLabel(b),'ru')).flatMap(family=>{
  const installed=app.fonts.filter(font=>font.family===family);
  const system=systemFontReference(family),label=fontFamilyLabel(family);
  const variants=(family==='Roboto'&&!installed.length?[['100–900','100–900 · Прямое и курсив']]:fontVariants(family));
  const names=variants.map(([,name])=>name).join(', ');
  if(!(label+' '+names+' '+(system?.faces.map(face=>face.postscriptName).join(' ')||'')).toLocaleLowerCase().includes(term))return [];
  const source=installed.length?(installed.some(font=>font.source?.startsWith('project'))?'Из проекта':'Из файлов'):
   system?'Системный':family==='Roboto'?'Встроенный':'Штатный';
  return `<details class="font-item font-family-installed"><summary>${html(label)} <small>${source}</small></summary>
   <small>${html(names)}</small>${installed.length?`<button type="button" class="btn btn-outline" data-remove-font="${html(family)}">Удалить загруженные файлы</button>`:''}</details>`;
 }).join('')||'<p class="muted">Шрифты не найдены.</p>';
}
const systemCatalogButton=$('#systemFontCatalog'),systemStatus=$('#systemFontStatus');
systemCatalogButton.hidden=!systemFonts.supported;
if(!systemFonts.supported)systemStatus.textContent='Браузер не предоставляет список системных шрифтов. Можно подключить доступное начертание по имени или добавить файл.';
systemCatalogButton.onclick=async()=>{
 systemCatalogButton.disabled=true;
 try{
  const count=await systemFonts.refresh();
  systemStatus.textContent=count?`Системных семейств и вариантов: ${count}. Файлы загружаются при использовании.`:'Браузер не вернул доступных системных шрифтов.';
  systemCatalogButton.textContent='Обновить системный каталог';
  systemFontWarnings.clear();renderFonts();systemFontUpdated();
 }catch(error){
  systemStatus.textContent=error.name==='NotAllowedError'||error.name==='SecurityError'?
   'Браузер не разрешил доступ к каталогу. Проверь разрешения сайта или подключи шрифт по имени или файлом.':
   'Не удалось прочитать системный каталог. Попробуй обновить его или добавь файл шрифта.';
 }finally{systemCatalogButton.disabled=false}
};
$('#systemFontAttach').onsubmit=async event=>{
 event.preventDefault();const form=event.currentTarget,data=new FormData(form),button=form.querySelector('button');
 const family=data.get('family').trim(),face=data.get('face').trim();if(!family||!face)return;
 button.disabled=true;
 try{
  const alias=await systemFonts.attach(family,face,Number(data.get('weight')),data.get('style'));
  if(!alias){systemStatus.textContent='Браузер не подтвердил доступ к этому начертанию. Проверь полное имя или добавь файл.';return}
  systemStatus.textContent='Подключено начертание: '+fontFamilyLabel(alias);
  try{localStorage.setItem('karto_manual_fonts',JSON.stringify(systemFonts.manual()))}catch{}
  renderFonts();systemFontUpdated();
 }finally{button.disabled=false}
};
$('#fontCatalogSearch').oninput=renderFonts;
$('#fontList').onclick=async event=>{
 const button=event.target.closest('[data-remove-font]');if(!button)return;
 const family=button.dataset.removeFont,removed=app.fonts.filter(font=>font.family===family);
 if(!removed.length||!confirm(`Удалить загруженные начертания «${fontFamilyLabel(family)}»? Удаление из библиотеки устройства необратимо. Документы сохранят имя шрифта, но текст может выглядеть иначе.`))return;
 button.disabled=true;
 try{
  await workspaceBarrier.track(runStoreTransaction(app.db,['fonts'],'readwrite',store=>{
   for(const font of removed)store('fonts').delete(font.id);
  }),{store:'fonts',write:true});
  app.fonts=app.fonts.filter(font=>!removed.includes(font));
  for(const font of removed)fontResources.remove(font,app.fonts);
  fontLibraryChanged();renderFonts();systemFontUpdated();
 }catch{toast('Не удалось удалить шрифт');button.disabled=false}
};
async function zipOriginal_importFontFiles(files,fromFolder=false){const list=[...files].filter(isFontFile);if(!list.length){toast('В папке нет подходящих шрифтов');return}
 const loadedFamilies=new Set(),targetDocument=app.doc,newlyAdded=[];
 let added=0,duplicates=0,failed=0;for(const file of list){try{
 const path=file.webkitRelativePath||'';const folder=file.__importFamily||(path?path.split('/')[0]:'');
 const buffer=await file.arrayBuffer(),names=readFontMetadata(buffer);
 let {family,weight,style,exchangeStyle}=fileFontMeta(file.name,names,fromFolder?folder:'');
 const data=await readDataURL(file),signature=sha256Hex(new Uint8Array(buffer));
 const sameSlot=f=>f.family.toLowerCase()===family.toLowerCase()&&f.weight===weight&&f.style===style;
 if(app.fonts.some(f=>!isSystemFont(f.family)&&sameFontData(f,{data}))){duplicates++;continue}
 if(app.fonts.some(sameSlot))family+=' · '+signature.slice(0,8);
 const filename=file.name.replace(/\.(ttf|otf|woff2?)$/i,'');
 const occupied=filename.toLowerCase()===family.toLowerCase()||app.fonts.some(f=>[f.family,f.name].some(v=>v?.toLowerCase()===filename.toLowerCase()));
 const entry={id:uid(),name:occupied||family.includes(' · ')?family:filename,family,weight,style,exchangeStyle,signature,data};
 const loaded=await fontResources.prepare(entry);
 await dbOp('fonts','readwrite',s=>s.add(entry));fontResources.register(loaded);app.fonts.push(entry);newlyAdded.push(entry);added++;
 loadedFamilies.add(family.toLowerCase());
 }catch(err){failed++;console.warn('Шрифт пропущен:',file.name,err)}}
 if(added){fontLibraryChanged();systemFontUpdated();cloudLibraryHost.fontsUI?.onLocalImported?.(newlyAdded)}
 if(loadedFamilies.size&&targetDocument&&app.doc===targetDocument&&!homeVisible()&&!app.mobileRichText){
  let changed=false;
  for(const e of app.doc.elements){
   if(e.type!=='text'||!e.autoFontSize||!e.text||isLayerLocked(e)||!supportsHorizontalTextLayout(e))continue;
   if(![e.fontFamily,...(e.textRuns||[]).map(run=>run.style?.fontFamily)].some(name=>name&&loadedFamilies.has(name.toLowerCase())))continue;
   if(app.wysiwyg?.owns(e)){
    if(app.wysiwyg.clean())app.wysiwyg.applyLayerStyle({},{key:'fontFamily',final:true});
   }else if(autoFitTextFont(e,{preserveSizeBase:true}))changed=true;
  }
  if(changed)commit('Автоподбор после загрузки шрифтов');
 }
 app.mobileRichText?.view?.schedulePreview();renderFonts();refreshInspector();paint();toast(`Загружено начертаний: ${added}${duplicates?`; пропущено дублей: ${duplicates}`:''}${failed?`; с ошибкой: ${failed}`:''}`);
}
async function readDataURL(file){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file)})}
function positionNewImage(e,photo,center){const maxW=app.doc.width*.86,maxH=app.doc.height*.86,scale=Math.min(maxW/photo.width,maxH/photo.height,1);e.w=Math.max(1,Math.round(photo.width*scale));e.h=Math.max(1,Math.round(photo.height*scale));e.x=Math.round((center?.x??app.doc.width/2)-e.w/2);e.y=Math.round((center?.y??app.doc.height/2)-e.h/2);e.cropX=0;e.cropY=0;e.cropZoom=1;e.cropRotation=0}
async function zipOriginal_compressImage(file){if(file.size>35*1024*1024)throw Error('Фото больше 35 МБ');const src=await readDataURL(file);const im=new Image();im.src=src;await im.decode();const maxDim=4096,factor=Math.min(1,maxDim/Math.max(im.naturalWidth,im.naturalHeight));const cv=document.createElement('canvas');cv.width=Math.max(1,Math.round(im.naturalWidth*factor));cv.height=Math.max(1,Math.round(im.naturalHeight*factor));const ct=cv.getContext('2d');ct.drawImage(im,0,0,cv.width,cv.height);return {src:cv.toDataURL('image/webp',.9),width:cv.width,height:cv.height}}
$('#imageInput').addEventListener('change',async ev=>{const file=ev.target.files[0];ev.target.value='';if(!file)return;try{const owner=app.doc,elements=owner.elements,request=app.pendingImage;const photo=await compressImage(file);if(owner!==app.doc||elements!==owner.elements||request!==app.pendingImage||homeVisible())return;let e;if(app.pendingImage?.kind==='new'){e=defaultElement('image');positionNewImage(e,photo);app.doc.elements.push(e);app.selected=e.id;app.selectedIds=[e.id]}else e=app.doc.elements.find(x=>x.id===app.pendingImage?.id);if(!e||isLayerLocked(e))return;const replacing=app.pendingImage?.kind==='replace'||(app.pendingImage?.kind==='fill'&&!!e.imageSrc),oldMode=e.imageFit||'fill';e.imageSrc=photo.src;e.fillType='image';e.imageFit=replacing&&oldMode==='fit'?'fit':'fill';e.cropX=0;e.cropY=0;e.cropZoom=1;e.cropRotation=0;delete e.cropFlipX;delete e.cropFlipY;e.name=e.name==='Фото'?'Фото · '+file.name.slice(0,32):e.name;app.pendingImage=null;commit();refreshLayers();refreshInspector();refreshMobileTools();if(!$('#fillPopover').classList.contains('hidden'))renderFillPopover();toast('Изображение добавлено')}catch(e){toast('Не удалось открыть изображение')}});
$('#fontInput').addEventListener('change',async ev=>{const files=[...ev.target.files];ev.target.value='';await importFontFiles(files,false)});
$('#fontFolderInput').addEventListener('change',async ev=>{const files=[...ev.target.files];ev.target.value='';await importFontFiles(files,true)});
// Global actions
$$('[data-add]').forEach(b=>b.addEventListener('click',()=>add(b.dataset.add)));
const homeTransferProject=$('#homeExportProject'),homeTransferDocument=$('#homeExportDocument');
const homeExportVisible=()=>homeVisible()&&!$('#homeExportPane').classList.contains('hidden');
function transferOptions(select,records,placeholder){
 const previous=select.value;
 select.replaceChildren(new Option(placeholder,''),...records.map(({id,name})=>new Option(name,id)));
 select.value=records.some(record=>record.id===previous)?previous:'';
 select.disabled=!records.length;
}
const remoteTransferRows=new Map();
function renderHomeTransferDocuments(){
 const projectId=homeTransferProject.value,documents=projectId?projectDocs(projectId):[];
 remoteTransferRows.clear();
 if(projectId)for(const row of cloudLibraryHost.storage?.rows()||[]){
  if(row.projectId!==projectId||row.local||!row.remote||row.conflict)continue;
  remoteTransferRows.set(row.docId,row);
  documents.push({id:row.docId,title:row.title,type:row.docType});
 }
 transferOptions(homeTransferDocument,documents.map(doc=>({
  id:doc.id,name:(doc.title||'Без названия')+(doc.type==='card'?' · Карточка':' · Шаблон'),
 })),documents.length?'Выбери документ':'Нет документов');
 updateHomeTransferActions();
}
function renderHomeExport(){
 transferOptions(homeTransferProject,availableProjects(),'Выбери проект');
 homeTransferProject.options[0].disabled=true;
 if(!homeTransferProject.value)homeTransferProject.value=app.currentProjectId;
 renderHomeTransferDocuments();
}
function updateHomeTransferActions(){
 for(const button of $$('[data-needs-document]'))button.disabled=!homeTransferDocument.value;
 for(const button of $$('[data-needs-project]'))button.disabled=!homeTransferProject.value;
 if(remoteTransferRows.has(homeTransferDocument.value))$('#homeFigmaExportBtn').disabled=true;
}
function selectedTransferDocument(){
 const id=homeTransferDocument.value,projectId=homeTransferProject.value;
 const source=documentTabSession.tabs.find(tab=>tab.id===id)?.doc||app.docs.find(doc=>doc.id===id);
 return source?.projectId===projectId?source:null;
}
function exportFigma(source){
 if(!source||blockMobileRichTextAction())return;
 const tab=documentTabSession.tabs.find(tab=>tab.id===source.id);
 if(tab&&(tab.id===documentTabSession.activeId?app.historyPreviewOriginal:tab.view.historyPreviewOriginal)){
  toast('Выйди из предпросмотра истории перед экспортом');
  return;
 }
 figmaExchange.exportFile(source);
}
homeTransferProject.onchange=renderHomeTransferDocuments;
homeTransferDocument.onchange=updateHomeTransferActions;
$('#homeFigmaExportBtn').onclick=()=>exportFigma(selectedTransferDocument());
function exportTransferDocument(format,local){
 const row=remoteTransferRows.get(homeTransferDocument.value);
 if(row&&row.projectId===homeTransferProject.value)return cloudLibraryHost.storage.exportRow(row,format);
 const doc=selectedTransferDocument();
 if(!doc)return toast('Выбери доступный документ');
 return local(doc);
}
$('#homeJsonExportBtn').onclick=()=>exportTransferDocument('json',exportJSON);
$('#homeProjectJsonExportBtn').onclick=()=>exportProjectBackup({projectId:homeTransferProject.value});
$('#projectFigmaImportBtn').onclick=()=>figmaExchange.chooseFile(homeTransferProject.value);

$('#exportBtn').onclick=()=>exportPNG();
$('#figmaExportBtn').onclick=()=>exportFigma(app.doc);
$('#documentJsonExportBtn').onclick=()=>exportJSON();
// Shared fixture entry point for tests that inspect live models during an edit.
$('#jsonExportBtn').onclick=()=>exportJSON();
const nativeLimits=()=>mobileV36Small()?MOBILE_LIMITS:DEFAULT_LIMITS;
async function nativePreview(doc){
 if(doc.width*doc.height>8000000)return null;
 try{
  await preparePNGCanvas(doc,app.fonts);
  const canvas=document.createElement('canvas');
  pngRendering=true;
  try{drawBoardCanvas(canvas,structuredClone(doc),288)}finally{pngRendering=false}
  return {ext:'png',bytes:new Uint8Array(await (await toPNGBlob(canvas)).arrayBuffer())};
 }catch{return null}
}
async function packNativeSnapshot(doc,project,limits){
 const system=referencedSystemFaces([doc]);
 const available=system.some(face=>storedSystemFace(face)||systemFonts.canRead(face.family,face.weight,face.style));
 const {fonts}=await exportProjectFonts([doc],available?system:[],'.kartodoc');
 return packDocumentPackage({doc,project,fonts,limits,shapeCatalog:shapeCatalogSnapshot(),preview:await nativePreview(doc)});
}
async function exportNative(source){
 if(!source||blockMobileRichTextAction())return;
 const tab=documentTabSession.tabs.find(t=>t.id===source.id);
 const active=tab&&tab.id===documentTabSession.activeId;
 const view=active?app:tab?.view;
 if(view?.historyPreviewOriginal||view?.cropMode||active&&(app.inkDraft||app.drag)){
  toast('Заверши правку или выйди из предпросмотра перед экспортом');return;
 }
 try{
  if(active){
   if(app.editingId)closeInlineText(false);
   cancelListPreview();cancelUnderlinePreview();
  }
  const doc=mobileTextConfirmedDocument(active?app.doc:source);
  if(tab)syncCurrentSlide(doc);
  const limits=nativeLimits(),project=app.projects.find(p=>p.id===doc.projectId);
  const result=await (cloudTab(doc.id)?.export(doc)||packNativeSnapshot(doc,project,limits));
  downloadBlob(new Blob([result.bytes],{type:PACKAGE_MIME}),result.filename);
  if(result.warnings.length)toast(result.warnings.join(' '));
 }catch(error){toast('Ошибка экспорта .kartodoc: '+error.message)}
}
async function checkNativeImage(bytes,type){
 const image=new Image(),url=URL.createObjectURL(new Blob([bytes],{type}));
 try{
  image.src=url;
  await image.decode();
  if(image.naturalWidth*image.naturalHeight>25000000)throw Error();
 }catch{throw Error('Повреждённое или неподдерживаемое изображение в .kartodoc')}
 finally{image.src='';URL.revokeObjectURL(url)}
}
async function importNative(file,projectId,cloud){
 if(projectImportBlocked()||blockMobileRichTextAction())return;
 if($('#figmaExchangeDialog').open){toast('Заверши импорт из Figma');return}
 const project=availableProjects().find(p=>p.id===projectId),home=homeVisible();
 const checkActive=()=>{
  cloud?.signal.throwIfAborted();
  if(!project||!availableProjects().includes(project)||deletingProjectId===projectId||deletedProjectIds.has(projectId)||
    replacementSealed||replacementFrozen||!workspaceInstances.writable()||homeVisible()!==home)
   throw Error('Выбранный проект недоступен. Повтори импорт');
 };
 projectOperation=true;
 try{
  await workspaceBarrier.track((async()=>{
   await ensureProject(projectId);
   checkActive();
   const decoded=cloud?.decoded||await readDocumentFile(file,nativeLimits(),checkNativeImage);
   await fontImports;
   if(!home&&!await flushSave())throw Error('Сохранение активного документа не подтверждено');
   checkActive();
   const readySystemFaces=await prepareSystemReferences(decoded.doc);
   checkActive();
   const link=cloud?.origin&&cloudLibraryHost.storage.newCardLink(cloud.origin,projectId);
   const result=await importNativeCopy(app.db,decoded,{
    readySystemFaces,journal:link?.journal,
    projectId,generateId:uid,reservedIds:app.docs.flatMap(canvasGraphIds),prepareFonts:prepareImportedFonts,
    checkActive,fallbackShapes:shapeCatalogSnapshot(),
   });
   cloud?.committed?.(result.warnings);
   app.docs.push(result.doc);
   app.fonts.push(...result.addedFonts);registerImportedFaces(result.faces);
   if(result.faces.length)await prepareSystemReferences(result.doc);
   if(result.shapeResult?.changed)applyShapeCatalog(result.shapeResult.sections);
   if(result.markersResult?.changed){renderListMarkerLibrary(result.markersResult.markers);mobileListSettings.sync()}
   link?.committed(result.doc);
   if(cloud?.committed)return;
   renderFonts();
   if(home){useProjectId(projectId);app.filter=result.doc.type;showHome('workspace')}
   else openDocumentTab(clone(result.doc));
   toast('Документ импортирован'+(result.warnings.length?' · '+result.warnings.join(' '):''));
  })());
  return true;
 }catch(error){if(cloud)throw error;toast('Ошибка импорта .kartodoc: '+error.message)}
 finally{projectOperation=false}
}
// Netlify binds the Drive account manager. Project views are resolved by the active workspace.
const cloudLibraryHost={
 unsettled(projectId,ids){
  return documentTabSession.tabs.some(tab=>{
   if(tab.doc.projectId!==projectId||ids&&!ids.has(cloudTab(tab.id)?.docId||tab.id))return false;
   const state=saveState(tab.id);
   return documentTabSession.activeId===tab.id||state.cloud||state.pending||state.error||tab.view?.historyPreviewOriginal||tab.view?.cropMode||
    state.saved!==JSON.stringify(tab.doc);
  });
 },
 deletionSnapshot(projectId,ids){
  const tabs=documentTabSession.tabs.filter(t=>t.doc.projectId===projectId&&(!ids||ids.has(t.id)));
  if(tabs.some(t=>t.id===documentTabSession.activeId||cloudTab(t.id)||t.view?.historyPreviewOriginal||t.view?.cropMode))return null;
  return JSON.stringify(tabs.map(t=>t.doc));
 },
 async exclusive({rows,resume,projectId,mode,discardTabs},action){
  const fail=message=>{throw Object.assign(Error(message),{userMessage:true})};
  if(projectOperation||zipWorkspaceBusy||!this.canWrite()||mode==='project'&&!homeVisible())fail('Дождись завершения текущей операции.');
  projectOperation=true;
  const ids=new Set(resume?.ids||rows.map(r=>r.docId));
  // Retain the exclusive instance lock and the global workspace mutation
  // gate. During a document removal only its targets are frozen for editing.
  if(mode!=='project')removingDocuments={projectId,ids};
  try{
   try{await workspaceInstances.acquire()}catch{fail('Для безопасного удаления закрой остальные окна приложения. Нужна поддержка Web Locks.')}
   await Promise.all([...documentSaves.values()].map(s=>s.pending?.promise));
   await workspaceBarrier.drain();
   const targets=mode==='project'?null:ids;
   if(discardTabs!=null?this.deletionSnapshot(projectId,targets)!==discardTabs:this.unsettled(projectId,targets))
    fail('Документ изменился. Проверь правки и повтори удаление.');
   await action();
  }finally{await workspaceInstances.release();removingDocuments=null;projectOperation=false}
 },
 async materialize(decoded,project,detach,checkActive){
  const projectId=project.projectId,now=Date.now();
  const newProject=app.projects.some(p=>p.id===projectId)?null:
   {id:projectId,name:project.name,createdAt:now,updatedAt:now,cover:project.cover||'',resources:[],resourceFolders:[],exportCounters:{}};
  await fontImports;
  const result=await importNativeCopy(app.db,decoded,{
   projectId,newProject,detach,checkActive,generateId:uid,reservedIds:app.docs.flatMap(canvasGraphIds),
   prepareFonts:prepareImportedFonts,readySystemFaces:await prepareSystemReferences(decoded.doc),fallbackShapes:shapeCatalogSnapshot(),
  });
  if(newProject)app.projects.push(newProject);
  app.docs.push(result.doc);
  app.fonts.push(...result.addedFonts);registerImportedFaces(result.faces);
  if(result.shapeResult?.changed)applyShapeCatalog(result.shapeResult.sections);
  if(result.markersResult?.changed){renderListMarkerLibrary(result.markersResult.markers);mobileListSettings.sync()}
  renderFonts();
 },
 async materializeForBackup(decoded,project,headRow,ctx,checkActive){
  const projectId=project.projectId,docId=decoded.doc.id,now=Date.now();
  if(app.docs.some(d=>d.id===docId&&d.projectId===projectId))return {skipped:true};
  const existingDoc=await runStoreRequest(app.db,'docs','readonly',s=>s.get(docId));
  if(existingDoc)return {skipped:true};
  const hasBlocker=await Promise.all(['draft','outbox','removal'].map(tag=>
   runStoreRequest(app.db,'cloud_docs','readonly',s=>s.getKey([ctx.clientId,ctx.accountId,projectId,[tag],docId]))
  ));
  if(hasBlocker.some(Boolean))return {skipped:true};
  const prevState=await runStoreRequest(app.db,'cloud_docs','readonly',s=>s.get([ctx.clientId,ctx.accountId,projectId,['state'],docId]));
  if(prevState?.value&&(prevState.value.dirty||prevState.value.pending||prevState.value.conflict||prevState.value.error))return {skipped:true};
  const newProject=app.projects.some(p=>p.id===projectId)?null:
   {id:projectId,name:project.name,createdAt:now,updatedAt:now,cover:project.cover||'',resources:[],resourceFolders:[],exportCounters:{}};
  await fontImports;
  const cleanBase=(({work,...rest})=>rest)(headRow);
  const journal=doc=>({
   clientId:ctx.clientId,accountId:ctx.accountId,projectId,docId:['state'],revisionId:doc.id,
   value:{base:cleanBase,linked:true,dirty:false,pending:null,conflict:false,error:false,
    generation:(prevState?.value?.generation||0)+1,digest:signature(doc),lastAccessedAt:now},
  });
  let result;
  try{
   result=await importNativeCopy(app.db,decoded,{
    projectId,newProject,preserveId:true,journal:prevState?undefined:journal,checkActive,generateId:uid,
    reservedIds:app.docs.filter(d=>d.id!==docId).flatMap(canvasGraphIds),
    prepareFonts:prepareImportedFonts,readySystemFaces:await prepareSystemReferences(decoded.doc),fallbackShapes:shapeCatalogSnapshot(),
   });
  }catch(error){
   if(error?.name==='ConstraintError'||/Конфликт идентификатора/.test(error?.message||''))return {skipped:true};
   throw error;
  }
  if(prevState){
   await runStoreTransaction(app.db,['cloud_docs'],'readwrite',access=>{
    access('cloud_docs').put(journal(result.doc));
   });
  }
  if(newProject)app.projects.push(newProject);
  app.docs.push(result.doc);
  app.fonts.push(...result.addedFonts);registerImportedFaces(result.faces);
  if(result.shapeResult?.changed)applyShapeCatalog(result.shapeResult.sections);
  if(result.markersResult?.changed){renderListMarkerLibrary(result.markersResult.markers);mobileListSettings.sync()}
  ctx.states?.set(JSON.stringify([projectId,result.doc.id]),journal(result.doc).value);
  renderFonts();
  return {skipped:false,doc:result.doc};
 },
 removed({plan}){
  if(plan.mode==='detach')return;
  const removed=new Set(plan.locals.map(([id])=>id));
  for(const id of removed)documentSaves.delete(id);
  app.docs=app.docs.filter(d=>!removed.has(d.id));
  documentTabSession.tabs=documentTabSession.tabs.filter(t=>!removed.has(t.id));
  if(removed.has(documentTabSession.lastDocumentId))documentTabSession.lastDocumentId=documentTabSession.tabs.at(-1)?.id||null;
  if(removed.has(app.doc?.id)){clearTimeout(app.saveTimer);app.doc=null}
  if(plan.mode==='project'){
   deletedProjectIds.add(plan.projectId);
   app.projects=app.projects.filter(p=>p.id!==plan.projectId);
   if(app.currentProjectId===plan.projectId)useProjectId(availableProjects().find(p=>p.id!==plan.projectId)?.id||null);
  }
  renderDocumentTabs();
 },
 async localRemoveDoc(projectId,docId,expected){
  await runStoreTransaction(app.db,['docs','cloud_docs','cloud_catalog'],'readwrite',store=>{
   const docs=store('docs'),request=docs.get(docId);
   request.onsuccess=()=>{
    if(request.result?.projectId!==projectId||JSON.stringify(request.result)!==JSON.stringify(expected))docs.transaction.abort();
    else docs.delete(docId);
   };
   for(const name of ['cloud_docs','cloud_catalog']){
    const keys=store(name).getAllKeys();
    keys.onsuccess=()=>{
     if(keys.result.some(([, ,p,tag,id])=>p===projectId&&(tag===docId||Array.isArray(tag)&&
       (tag[1]===docId||id===docId||tag[0]==='removal'&&!id))))docs.transaction.abort();
    };
   }
  });
  documentSaves.delete(docId);
  app.docs=app.docs.filter(d=>d.id!==docId);
  documentTabSession.tabs=documentTabSession.tabs.filter(t=>t.id!==docId);
  if(documentTabSession.lastDocumentId===docId)documentTabSession.lastDocumentId=documentTabSession.tabs.at(-1)?.id||null;
  if(app.doc?.id===docId){clearTimeout(app.saveTimer);app.doc=null}
  renderDocumentTabs();
  renderLibrary();
 },
 download:downloadBlob,
 async batchPNG(doc,index){
  const page=slideAsDoc(doc,index);
  if(page.width*page.height>30000000)throw Object.assign(Error('Слишком большой холст №'+(index+1)),{userMessage:true});
  return pngCanvasBlob(page,app.fonts);
 },
 async batchFile(format,doc,decoded,signal){
  if(format==='kartofx'){
   const result=await buildFigmaPackage(signal,true,doc);
   if(!result.ok)throw Object.assign(Error('Экспорт в Figma недоступен для этого макета. Проверь слои через экспорт документа.'),{userMessage:true});
   return new Blob([result.bytes],{type:'application/zip'});
  }
  if(format==='kartodoc'){
   const result=decoded?(decoded.bytes?decoded:await packDocumentPackage({doc,fonts:decoded.dependencies.fonts,
    shapeCatalog:shapeSections(decoded.dependencies.shapeCatalogEntries),limits:nativeLimits()})):
    await packNativeSnapshot(doc,availableProjects().find(p=>p.id===doc.projectId),nativeLimits());
   return new Blob([result.bytes],{type:PACKAGE_MIME});
  }
  const fonts=decoded?decoded.dependencies.fonts:portableImportedFonts();
  const shapeCatalog=decoded?shapeSections(decoded.dependencies.shapeCatalogEntries):shapeCatalogSnapshot();
  return new Blob([JSON.stringify({format:'kartochnaya-v1',document:doc,fonts,shapeCatalog,exportedAt:new Date().toISOString()})],{type:'application/json'});
 },
 async batchDuplicate(row,decoded,signal,origin){
  const title=(decoded?.doc||row.local).title.slice(0,170).toWellFormed()+' · копия';
  if(decoded){
   decoded.doc.title=title;
   if(decoded.doc.type==='card')decoded.doc.hasCustomName=true;
   let committed=false;
   try{
    if(!await importNative(null,row.projectId,{decoded,signal,origin,committed:()=>{committed=true}}))throw Error('Копирование недоступно');
   }catch(error){
    if(!committed)throw error;
    toast('Копия сохранена. Перезагрузи библиотеку для обновления ресурсов.');
   }
   renderFonts();
  }else{
   await ensureProject(row.projectId);
   signal.throwIfAborted();
   const doc=cloneDocumentGraph(row.local);
   doc.projectId=row.projectId;
   doc.title=title;
   if(doc.type==='card')doc.hasCustomName=true;
   doc.createdAt=doc.updatedAt=Date.now();
   cloudLibraryHost.storage.created(doc);
   await writeLocalDocument(doc,signal);
   confirmDocument(doc);
  }
  if(homeVisible())renderLibrary();
 },
 async exportSnapshot(format,source,projectName,decoded,dispose){
  const doc=clone(source);
  if(format==='figma')return exportFigma(doc);
  if(format==='json'){
   if(!decoded)return exportJSON(doc);
   const payload={format:'kartochnaya-v1',document:doc,fonts:decoded.dependencies.fonts,
    shapeCatalog:shapeSections(decoded.dependencies.shapeCatalogEntries),exportedAt:new Date().toISOString()};
   return downloadBlob(new Blob([JSON.stringify(payload)],{type:'application/json'}),niceName(doc.title)+'.json');
  }
  if(format==='native'){
   if(!decoded)return exportNative(doc);
   const packed=decoded.bytes?decoded:await packDocumentPackage({doc,fonts:decoded.dependencies.fonts,
    shapeCatalog:shapeSections(decoded.dependencies.shapeCatalogEntries),limits:nativeLimits()});
   return downloadBlob(new Blob([packed.bytes],{type:PACKAGE_MIME}),nativeFilename(doc.title));
  }
  const context={...pngSnapshot(doc,projectName),dispose};
  try{await exportPNG(context)}finally{if(seriesExportContext!==context)dispose?.()}
 },
 async renameLocal(source,title){
  if(removalTargets(source.id,source.projectId))throw Error("Удаление документа");
  const id=source.id,state=saveState(id);
  if(state.pending)await state.pending.promise;
  const live=documentTabSession.tabs.find(t=>t.id===id);
  const local=app.docs.find(d=>d.id===id&&d.projectId===source.projectId);
  if(!local||local.title!==source.title||state.pending||live?.view.historyPreviewOriginal||live?.view.cropMode||
     live&&live.doc.title!==source.title)throw Object.assign(Error('Документ изменился. Проверь название и повтори.'),{userMessage:true});
  const rec={...(live?this.tabDocSnapshot(id):local),title,updatedAt:Date.now()};
  if(rec.type==='card')rec.hasCustomName=true;
  if(!await saveDocumentSnapshot(rec))throw Object.assign(Error('Не удалось записать название.'),{userMessage:true});
  this.reflectTitle(id,title,rec);
 },
 reflectTitle(id,title,local){
  if(local)confirmDocument(local);
  if(!id)return;
  const tab=documentTabSession.tabs.find(t=>t.id===id);
  if(!tab)return;
  const state=saveState(id),active=documentTabSession.activeId===id;
  const apply=d=>{d.title=title;if(d.type==='card')d.hasCustomName=true;if(local)d.updatedAt=local.updatedAt};
  apply(tab.doc);
  if(state.saved){
   const saved=JSON.parse(state.saved);apply(saved);state.saved=JSON.stringify(saved);
  }
  // Library metadata is independent of graphic undo. History snapshots
  // begin with these two fields. Keep the remaining (large) payload intact.
  const view=active?app:tab.view;
  const rewrite=value=>value?.replace(/^\{"hasCustomName":(?:true|false),"title":"(?:[^"\\]|\\.)*"/,
   ()=>JSON.stringify({hasCustomName:!!tab.doc.hasCustomName,title}).slice(0,-1));
  if(view.history)view.history=view.history.map(rewrite);
  view.historyBase=rewrite(view.historyBase);
  if(view.historyPreviewOriginal){
   view.historyPreviewOriginal.value=rewrite(view.historyPreviewOriginal.value);
   const working=JSON.parse(view.historyPreviewOriginal.key);
   apply(working);view.historyPreviewOriginal.key=JSON.stringify(working);
  }
  if(active){
   const input=$('#inspector [data-doc="title"]');
   if(input&&input!==document.activeElement)input.value=title;
  }
  renderDocumentTabs();refreshSaveStatus();
 },
 ensureLocalProject:ensureProject,
 localDocs:()=>app.docs,projectList:()=>app.projects,localOpen:openDocumentTab,card:makeCardFrom,duplicate:duplicateDoc,delete:removeDoc,
 render:renderLibrary,refreshStatus:refreshSaveStatus,home:homeVisible,
 show:showHome,notify:toast,dismissNotice:()=>$('#toast').classList.remove('show'),rename:renameLibraryItem,
 filter:type=>{app.filter=type;renderLibrary()},
 select:id=>{if(!useProjectId(id))return toast('Выбранный проект недоступен');app.filter='all';renderLibrary()},
 activateProject:useProjectId,
 currentFilter:()=>app.filter,
 getResourceFolderId:()=>app.resourceFolderId,
 getResourceFolderProjectId:()=>app.resourceFolderProjectId,
 setResourceFolderId:(id,projectId=null)=>{app.resourceFolderId=id||null;app.resourceFolderProjectId=id?(projectId||resolveResourceProjectId()):(projectId||null)},
 openResourceFolder,
 activeTabId:()=>documentTabSession.activeId,
 async insertLoadedResource(asset){
  if(asset.projectId&&app.currentProjectId!==asset.projectId)useProjectId(asset.projectId);
  await insertResourceAsset(asset);
 },
 onLocalProjectChanged(updated){
  if(!updated)return;
  const idx=app.projects.findIndex(p=>p.id===updated.id);
  if(idx>=0)app.projects[idx]=updated;
  else app.projects.push(updated);
  if(homeVisible())renderLibrary();
  if(!$('#assetsPopover').classList.contains('hidden'))renderAssetsPopover();
 },
 async makeAssetThumb(src){
  try{
   const im=new Image();im.src=src;await im.decode();
   const maxDim=256,scale=Math.min(1,maxDim/Math.max(1,im.naturalWidth,im.naturalHeight));
   const cv=document.createElement('canvas');
   cv.width=Math.max(1,Math.round(im.naturalWidth*scale));
   cv.height=Math.max(1,Math.round(im.naturalHeight*scale));
   cv.getContext('2d').drawImage(im,0,0,cv.width,cv.height);
   const blob=await new Promise(resolve=>cv.toBlob(resolve,'image/webp',.82));
   return blob?new Uint8Array(await blob.arrayBuffer()):null;
  }catch{return null}
 },
 async prepareCloudFont(record){
  const loaded=await fontResources.prepare(record);
  fontResources.register(loaded);
  fontLibraryChanged();systemFontUpdated();
  app.mobileRichText?.view?.schedulePreview();
  refreshInspector();paint();
 },
 onLocalFontAdded(record){
  if(!record||app.fonts.some(f=>f.id===record.id))return;
  app.fonts.push(record);
  fontLibraryChanged();systemFontUpdated();renderFonts();
 },
 onLocalFontRemoved(record){
  if(!record)return;
  app.fonts=app.fonts.filter(f=>f.id!==record.id);
  fontResources.remove(record,app.fonts);
  fontLibraryChanged();systemFontUpdated();renderFonts();
 },
 async persistCloudFontLocally(record){
  if(!record)return;
  const localRecord={...clone(record),fromCloud:undefined};
  await dbOp('fonts','readwrite',s=>s.put(localRecord));
  this.onLocalFontAdded(localRecord);
 },
 baseFontFamilies,baseFontVariants,fontFamilyLabel,isSystemFont,
 isResourceOrFontBusy(item,ctx){
  if(!item)return false;
  if(zipWorkspaceBusy||ctx?.resSending?.size||ctx?.fontSending?.size)return true;
  if(item.kind==='cloud-font'){
   const loaded=(cloudLibraryHost.fontsUI?.loadedFonts?.()||[]).find(f=>f.signature===item.sha256);
   if(!loaded)return false;
   const fam=loaded.family.toLowerCase();
   const docs=[...(app.doc?[app.doc]:[]),...documentTabSession.tabs.map(t=>t.doc)];
   return docs.some(d=>[d,...(d.slides||[])].some(s=>(s.elements||[]).some(el=>el.type==='text'&&(
    (el.fontFamily||'').toLowerCase()===fam||(el.textRuns||[]).some(r=>(r.style?.fontFamily||'').toLowerCase()===fam)))));
  }
  return false;
 },
 canWrite:()=>!replacementSealed&&!replacementFrozen&&workspaceInstances.writable(),
 localCover(doc,container,size,index){
  const canvas=document.createElement('canvas'),cover=slideAsDoc(doc,index??0);
  if(index===undefined){
   canvas.width=size;canvas.height=Math.max(1,Math.round(size*cover.height/cover.width));
   const c=canvas.getContext('2d');c.scale(size/cover.width,size/cover.width);paintDocument(c,cover,false);
  }else drawBoardCanvas(canvas,cover,size);
  container.append(canvas);
 },

 open(doc,session){
  if(removalTargets(session.docId,doc.projectId)||replacementFrozen||replacementSealed||blockMobileRichTextAction()||(!homeVisible()&&$('#tabPickerDialog').classList.contains('hidden')))throw Error('Заверши текущую операцию');
  saveState(doc.id).cloud=session;
  openDocumentTab(doc);
 },
 activate:activateDocumentTab,close:closeDocumentTab,leave:()=>activateDocumentTab('home'),
 export:()=>exportNative(app.doc),
 async flush(id){
  if(documentTabSession.activeId!==id||blockMobileRichTextAction())return false;
  if(app.editingId)closeInlineText(false);
  if(app.drag||app.inkDraft||app.cropMode||app.penDraft){toast('Заверши правку перед сохранением');return false}
  return flushSave();
 },
 shapes:shapeCatalogSnapshot,fonts:()=>app.fonts,
 cover(doc,index=0){
  const {slides,...cover}=slideAsDoc(doc,index);
  return clone(cover);
 },
 async derivatives(packed,doc,adapt=cover=>cover){
  if(!packed.manifest.previewPath||!(doc.slides?.length>1))return packed;
  packed.extraPreviews=[];
  for(let i=1;i<Math.min(3,doc.slides.length);i++){
   try{packed.extraPreviews.push((await this.preview(adapt(this.cover(doc,i)),192)).bytes)}
   catch{break} // An unavailable secondary preview cannot block a save.
  }
  return packed;
 },
 async preview(cover,size=288){
  await preparePNGCanvas(cover,app.fonts);
  const canvas=document.createElement('canvas');
  pngRendering=true;
  try{drawBoardCanvas(canvas,cover,size)}finally{pngRendering=false}
  return {ext:'png',bytes:new Uint8Array(await (await toPNGBlob(canvas)).arrayBuffer())};
 },
 db:()=>app.db,limits:nativeLimits,verifyImage:checkNativeImage,
 projects:()=>availableProjects().map(({id,name})=>({id,name})),current:()=>app.currentProjectId,
 originals:()=>new Set(app.docs.map(d=>d.id)),
 documents:pid=>projectDocs(pid).map(({id,type,title,slides,projectId,width,height,updatedAt,createdAt})=>
  ({id,docType:type,title,projectId,width,height,updatedAt,createdAt,slideCount:slides?.length||1})),
 async thumbnail(item,signal){
  const source=app.docs.find(d=>d.id===item.id&&d.projectId===item.projectId);
  if(!source)return null;
  const tab=documentTabSession.tabs.find(t=>t.id===item.id);
  const doc=tab?.doc||source;
  const cover=doc.activeSlideIndex?slideAsDoc(doc,0):doc;
  const resources=collectCanvasResources(cover,{isVisible:isLayerVisible,hasEffect:type=>!!FX_TYPES[type]});
  await prepareCanvasResources(resources,{readImage:imageResource,signal,prepareFont:font=>
   isSystemFont(font.family)?prepareSystemFace(font.family,font.weight,font.style):fontResources.ensure(font,app.fonts)});
  signal.throwIfAborted();
  const canvas=document.createElement('canvas');
  drawBoardCanvas(canvas,cover,400);
  return toPNGBlob(canvas);
 },
 async pack(item,target){
  const source=app.docs.find(d=>d.id===item.id&&d.projectId===item.projectId);
  const tab=documentTabSession.tabs.find(t=>t.id===item.id);
  if(!source||tab?.view?.historyPreviewOriginal||tab?.view?.cropMode||replacementFrozen||replacementSealed)
   throw Error('Исходный документ недоступен или правка не завершена');
  const doc=mobileTextConfirmedDocument(tab?.doc||source);
  if(tab)syncCurrentSlide(doc);
  doc.projectId=target.projectId;
  return cloudLibraryHost.derivatives(await packNativeSnapshot(doc,{id:target.projectId,name:target.name},nativeLimits()),doc);
 },
 templateCard(decoded,projectId,signal,origin){
  decoded.doc=createCardFromTemplate(decoded.doc,projectId);
  return importNative(null,projectId,{decoded,signal,origin});
 },
 copy:(decoded,projectId,signal,committed)=>importNative(null,projectId,{decoded,signal,committed}),
 finishCopies(){renderFonts();renderLibrary()},
 tabSyncState(docId){
  const tab=documentTabSession.tabs.find(t=>t.id===docId);
  if(!tab)return {open:false,active:false,clean:false,hasUndoHistory:false,busyGesture:false};
  const active=documentTabSession.activeId===tab.id;
  const state=saveState(tab.id);
  const currentDoc=active?app.doc:tab.doc;
  const confirmed=active&&mobileTextGesture?mobileTextConfirmedDocument(currentDoc):currentDoc;
  const busyGesture=active&&!!(app.editingId||app.drag||app.inkDraft||app.penDraft||app.cropMode||app.historyPreviewOriginal||app.mobileRichText);
  const clean=!state.pending&&!state.error&&!busyGesture&&state.saved===JSON.stringify(confirmed);
  const hasUndoHistory=(active?app.history.length:tab.view?.history?.length||1)>1;
  return {open:true,active,clean,hasUndoHistory,busyGesture,tabId:tab.id};
 },
 tabDocSnapshot(tabId){
  const tab=documentTabSession.tabs.find(t=>t.id===tabId);
  if(!tab)return null;
  const active=documentTabSession.activeId===tab.id;
  const doc=clone(active?mobileTextConfirmedDocument(app.doc):tab.doc);
  if(active)syncCurrentSlide(doc);
  return doc;
 },
 replaceOpenDoc(tabId,newDoc,{sessionFonts}={}){
  const tab=documentTabSession.tabs.find(t=>t.id===tabId);
  if(!tab)return false;
  const active=documentTabSession.activeId===tabId;
  const next=clone(newDoc);
  next.id=tab.doc.id;
  next.projectId=tab.doc.projectId;
  ensureDocumentSlides(next);
  ensureGroupData(next);
  const maxSlide=Math.max(0,(next.slides?.length||1)-1);
  const prevSlide=active?(app.doc?.activeSlideIndex??0):(tab.doc?.activeSlideIndex??0);
  next.activeSlideIndex=Math.max(0,Math.min(prevSlide,maxSlide));
  applySlideToRoot(next,next.activeSlideIndex);
  if(sessionFonts){
   const cloud=cloudTab(tabId);
   if(cloud)cloud.fonts=sessionFonts;
  }
  const state=saveState(tabId);
  if(active)clearTimeout(app.saveTimer);
  state.saved=JSON.stringify(next);
  state.error=null;
  tab.doc=next;
  if(!state.cloud)confirmDocument(clone(next));
  if(active){
   const sc=$('#stageScroller');
   const keepZoom=app.zoom,keepLeft=sc.scrollLeft,keepTop=sc.scrollTop,keepPan={...stagePanRoom};
   app.doc=next;
   app.guides=next.rulers||[];
   app.selected=null;app.selectedIds=[];app.selectedGroupIds=[];app.focusGroupId=null;
   app.editingId=null;app.historyPreviewOriginal=false;
   boundaryRememberDoc(next);
   resetHistory();
   $('#sizeLabel').textContent=`${next.width} × ${next.height} px`;
   renderDocumentTabs();
   setStagePanRoom(keepPan);
   app.zoom=keepZoom;app.lastZoom=keepZoom;applyZoom();
   sc.scrollLeft=keepLeft;sc.scrollTop=keepTop;
   refreshLayers();refreshInspector();refreshMobileTools();renderSlideStrip();paint();renderRulers();refreshSaveStatus();
  }else{
   delete tab.view.history;
   delete tab.view.historyNames;
   delete tab.view.historyIndex;
   delete tab.view.historyBase;
   renderDocumentTabs();refreshSaveStatus();
  }
  return true;
 },
 async applyLinkedCloudUpdate(docId,decoded,headRow,scope,expectedBaseRevId,expectedDigest,{forceReplace=false,detachOnly=false,guardLocalDigest=undefined,guardTab,checkActive,deleteCloudKeys=[],signal}={}){
  await fontImports;
  const existingFonts=await runStoreRequest(app.db,'fonts','readonly',s=>s.getAll());
  existingFonts.forEach(normaliseFont);
  const docCopy=clone(headRow&&scope===this.storage?.context?this.storage.decorate(decoded,headRow).doc:decoded.doc);
  docCopy.id=docId;docCopy.projectId=headRow?.projectId||docCopy.projectId;
  ensureDocumentSlides(docCopy);
  ensureGroupData(docCopy);
  docCopy.activeSlideIndex=Math.max(0,Math.min(docCopy.activeSlideIndex??0,(docCopy.slides?.length||1)-1));
  applySlideToRoot(docCopy,docCopy.activeSlideIndex);
  const readySystemFaces=await prepareSystemReferences(docCopy);
  const selection=selectArchiveFonts(decoded.dependencies?.fonts||[],[docCopy],'needed',existingFonts,undefined,readySystemFaces);
  const diagnostics={warnings:[],info:[]};
  const {records,faces,replacements}=await prepareImportedFonts(selection.selected,[docCopy],existingFonts,diagnostics);
  if(replacements?.size)for(const canvas of [docCopy,...(docCopy.slides||[])])for(const layer of canvas.elements){
   if(layer.type!=='text')continue;
   for(const style of [layer,...(layer.textRuns||[])])for(const field of ['font','fontFamily']){
    const alias=typeof style[field]==='string'&&replacements.get(style[field].toLowerCase());
    if(alias)style[field]=alias;
   }
  }
  const deps=decoded.dependencies||{fonts:[],shapeCatalogEntries:[],listMarkers:[]};
  if(detachOnly){
   const targetProjectId=docCopy.projectId;
   const projectName=headRow?.projectName||cloudLibraryHost.storage?.context?.projects?.get(targetProjectId)?.name||'Проект';
   const newProject=app.projects.some(p=>p.id===targetProjectId)?null:
    {id:targetProjectId,name:projectName,createdAt:Date.now(),updatedAt:Date.now(),cover:scope.projects?.get(targetProjectId)?.cover||'',resources:[],resourceFolders:[],exportCounters:{}};
   const res=await importNativeCopy(app.db,{...decoded,doc:docCopy},{
    projectId:targetProjectId,newProject,
    detach:doc=>({clientId:scope.clientId,accountId:scope.accountId,projectId:doc.projectId,docId:['local'],revisionId:doc.id,epoch:''}),
    checkActive:()=>{},generateId:uid,
    reservedIds:app.docs.flatMap(canvasGraphIds),prepareFonts:prepareImportedFonts,
    readySystemFaces,fallbackShapes:shapeCatalogSnapshot(),
   });
   if(newProject)app.projects.push(newProject);
   confirmDocument(res.doc);
   app.fonts.push(...res.addedFonts);registerImportedFaces(res.faces);
   if(res.shapeResult?.changed)applyShapeCatalog(res.shapeResult.sections);
   if(res.markersResult?.changed){renderListMarkerLibrary(res.markersResult.markers);mobileListSettings.sync()}
   renderFonts();
   return res;
  }
  const result=await applyCloudUpdateToLinked(app.db,scope,docId,{
   doc:docCopy,headRow,expectedBaseRevId,expectedDigest,forceReplace,guardLocalDigest,guardTab,deleteCloudKeys,
   fontRecords:records,includeMarkers:!!deps.listMarkers?.length,
   archiveMarkersRecord:{markers:deps.listMarkers||[]},
   includeShapeCatalog:!!deps.shapeCatalogEntries?.length,
   archiveShapeSections:shapeSections(deps.shapeCatalogEntries||[]),
   fallbackShapes:shapeCatalogSnapshot(),generateId:uid,signal,
  });
  const stateMapKey=JSON.stringify([docCopy.projectId,docId]);
  const syncModelFromIdb=async(fallbackDoc=result.doc,fallbackState=result.state)=>{
   let actualDoc=fallbackDoc,actualState=fallbackState;
   try{
    const live=await readLinkedDocAndState(app.db,scope,docCopy.projectId,docId);
    if(live.doc)actualDoc=live.doc;
    if(live.state)actualState=live.state;
   }catch{}
   if(actualDoc)confirmDocument(clone(actualDoc));
   if(actualState&&scope===this.storage?.context)scope.states?.set(stateMapKey,actualState);
   return {actualDoc,actualState};
  };
  const applyCommittedDeps=()=>{
   app.fonts.push(...result.addedFonts);registerImportedFaces(faces);
   if(result.shapeResult?.changed)applyShapeCatalog(result.shapeResult.sections);
   if(result.markersResult?.changed){renderListMarkerLibrary(result.markersResult.markers);mobileListSettings.sync()}
   renderFonts();
  };
  const isContextLost=err=>!!(err?.accountChanged||err?.name==='AbortError'||signal?.aborted||scope!==this.storage?.context);
  try{
   checkActive?.();
   signal?.throwIfAborted();
   guardTab?.();
  }catch(error){
   applyCommittedDeps();
   const st=saveState(docId);
   if(isContextLost(error)){
    const {actualDoc}=await syncModelFromIdb(result.doc,result.state);
    if(!st.pending&&actualDoc)st.saved=JSON.stringify(actualDoc);
    refreshSaveStatus();
    if(homeVisible())renderLibrary();
    throw error;
   }
   if(error?.localChangedDuringRestore){
    if(st.pending)await st.pending.promise.catch(()=>{});
    try{
     checkActive?.();
     signal?.throwIfAborted();
     if(scope!==this.storage?.context)throw Object.assign(Error('Аккаунт изменился.'),{accountChanged:true,userMessage:true});
    }catch(ctxErr){
     const {actualDoc}=await syncModelFromIdb(result.doc,result.state);
     if(!st.pending&&actualDoc)st.saved=JSON.stringify(actualDoc);
     refreshSaveStatus();
     if(homeVisible())renderLibrary();
     throw ctxErr;
    }
    const liveTabDoc=this.tabDocSnapshot(docId);
    if(!liveTabDoc){
     const {actualDoc,actualState}=await syncModelFromIdb(result.doc,result.state);
     if(!st.pending&&actualDoc){st.saved=JSON.stringify(actualDoc);st.error=null;}
     refreshSaveStatus();
     if(homeVisible())renderLibrary();
     if(actualState?.generation===result.state.generation&&actualDoc&&signature(actualDoc)===result.state.digest){
      return result;
     }
     error.skipConflictMark=true;
     error.staleGeneration=true;
     throw error;
    }
    let reconciled=null;
    try{
     reconciled=await reconcilePostCommitTabConflict(app.db,scope,docId,liveTabDoc,result.state,{
      signal,checkActive,expectedDocDigest:result.state.digest,
     });
    }catch(txError){
     const {actualDoc}=await syncModelFromIdb(result.doc,result.state);
     if(!st.pending&&actualDoc)st.saved=JSON.stringify(actualDoc);
     if(isContextLost(txError)){
      refreshSaveStatus();
      throw txError;
     }
     st.error=txError;
     refreshSaveStatus();
     error.committedGeneration=result.state.generation;
     error.reconcileError=txError;
     throw error;
    }
    if(reconciled){
     confirmDocument(clone(reconciled.doc));
     if(scope===this.storage?.context)scope.states?.set(stateMapKey,reconciled.state);
     const reconciledKey=JSON.stringify(reconciled.doc);
     if(!st.pending){st.saved=reconciledKey;st.error=null;}
     const afterTabDoc=this.tabDocSnapshot(docId);
     if(afterTabDoc&&JSON.stringify(afterTabDoc)!==reconciledKey){
      if(app.doc?.id===docId)saveSoon();
      else void saveDocumentSnapshot(afterTabDoc);
     }
     refreshSaveStatus();
     error.postCommitReconciled=true;
     error.committedGeneration=reconciled.state.generation;
     throw error;
    }
    const {actualDoc}=await syncModelFromIdb(result.doc,result.state);
    if(!st.pending&&actualDoc)st.saved=JSON.stringify(actualDoc);
    st.error=error;
    refreshSaveStatus();
    error.skipConflictMark=true;
    error.staleGeneration=true;
    throw error;
   }
   throw error;
  }
  confirmDocument(clone(result.doc));
  applyCommittedDeps();
  this.replaceOpenDoc(docId,result.doc);
  if(faces.length){
   await prepareSystemReferences(result.doc);
   if(app.doc?.id===docId)paint();
  }
  return result;
 },
 async createIndependentCopy(sec,copyTitle,project,signal,journal,localOnly=false){
  const projectId=project.projectId;
  if(localOnly){
   signal?.throwIfAborted();
   await ensureProject(projectId);
   signal?.throwIfAborted();
  }
  const target=app.projects.find(p=>p.id===projectId);
  if(sec.source==='device'&&!sec.dependencies){
   const remapped=remapDocumentGraph(clone(sec.doc),uid,{reservedIds:app.docs.flatMap(canvasGraphIds)});
   remapped.projectId=projectId;
   remapped.title=copyTitle;
   remapped.createdAt=remapped.updatedAt=Date.now();
   if(target){
    await runStoreTransaction(app.db,['docs','cloud_docs'],'readwrite',access=>{
     signal?.throwIfAborted();
     access('docs').add(remapped);
     access('cloud_docs').add(journal(remapped));
    });
    confirmDocument(clone(remapped));
   }
   return {doc:remapped,local:!!target};
  }
  await fontImports;
  const decoded=clone(sec.decoded||{doc:sec.doc,dependencies:sec.dependencies,warnings:[],fontWarnings:[]});
  decoded.doc.title=copyTitle;
  decoded.doc.projectId=projectId;
  if(target){
   const result=await importNativeCopy(app.db,decoded,{
    projectId,journal,checkActive:()=>{signal?.throwIfAborted();},generateId:uid,
    reservedIds:app.docs.flatMap(canvasGraphIds),prepareFonts:prepareImportedFonts,
    readySystemFaces:await prepareSystemReferences(decoded.doc),fallbackShapes:shapeCatalogSnapshot(),
   });
   confirmDocument(result.doc);
   app.fonts.push(...result.addedFonts);registerImportedFaces(result.faces);
   if(result.faces.length)await prepareSystemReferences(result.doc);
   if(result.shapeResult?.changed)applyShapeCatalog(result.shapeResult.sections);
   if(result.markersResult?.changed){renderListMarkerLibrary(result.markersResult.markers);mobileListSettings.sync()}
   renderFonts();
   return {doc:result.doc,decoded,local:true};
  }
  const remapped=remapDocumentGraph(decoded.doc,uid,{});
  remapped.projectId=projectId;
  remapped.title=copyTitle;
  remapped.createdAt=remapped.updatedAt=Date.now();
  return {doc:remapped,decoded:{...decoded,doc:remapped},local:false};
 },
 async renderSlidePreview(doc,slideIndex=0,size=360){
  const cover=this.cover(doc,slideIndex);
  await preparePNGCanvas(cover,app.fonts);
  const canvas=document.createElement('canvas');
  pngRendering=true;
  try{drawBoardCanvas(canvas,cover,size)}finally{pngRendering=false}
  return canvas;
 },
};
let nativePickerProject;
$('#projectNativeImportBtn').onclick=()=>{
 nativePickerProject=homeTransferProject.value;
 $('#nativeInput').click();
};
$('#nativeInput').onchange=event=>{
 const file=event.target.files[0];
 event.target.value='';
 if(file)void importNative(file,nativePickerProject);
};
$('#documentNativeExportBtn').onclick=()=>exportNative(app.doc);
$('#homeNativeExportBtn').onclick=()=>exportTransferDocument('native',exportNative);
let jsonPickerProjectId;
$('#projectJsonImportBtn').onclick=()=>{
 jsonPickerProjectId=homeTransferProject.value;
 $('#jsonInput').click();
};
$('#jsonInput').onchange=e=>{
 const file=e.target.files[0],projectId=jsonPickerProjectId||app.currentProjectId;
 e.target.value='';jsonPickerProjectId=undefined;
 if(file)importJSON(file,projectId);
};
$('#jsonInput').oncancel=()=>{jsonPickerProjectId=undefined};
const fontZone=$('#uploadFontBtn');
fontZone.onclick=e=>{if(e.shiftKey)$('#fontFolderInput').click();else $('#fontInput').click()};
async function zipOriginal_traverseFontEntry(entry,prefix=''){if(entry.isFile)return new Promise(resolve=>entry.file(file=>{file.__importFamily=prefix.split('/')[0]||'';resolve([file])},()=>resolve([])));
 if(!entry.isDirectory)return [];
 const reader=entry.createReader(),all=[];
 while(true){const batch=await new Promise(resolve=>reader.readEntries(resolve,()=>resolve([])));if(!batch.length)break;all.push(...batch)}
 const lists=await Promise.all(all.map(child=>traverseFontEntry(child,prefix||entry.name)));return lists.flat();
}

$('#homeEditorBtn').onclick=()=>{
 const resume=documentTabSession.tabs.find(t=>t.id===app.resumeAfterRestore);
 if(resume)return activateDocumentTab(resume.id);
 const tabs=documentTabSession.tabs;
 const tab=tabs.find(t=>t.id===documentTabSession.lastDocumentId)||tabs.at(-1);
 if(tab)return activateDocumentTab(tab.id);
 if(app.doc?.projectId===app.currentProjectId&&!cloudTab())return openDocumentTab(app.doc);
 const doc=projectDocs()[0];
 if(doc)return openDocumentTab(doc);
 const remote=cloudLibraryHost.storage?.rows().find(r=>r.projectId===app.currentProjectId);
 if(remote)return cloudLibraryHost.storage.open(remote);
 if(currentProject())$('#createTemplateBtn').click();
};
$('#homeBrandBtn').onclick=()=>showHome('workspace');
$$('[data-home-nav]').forEach(b=>b.onclick=()=>showHome(b.dataset.homeNav));
$('#dockAssets').onclick=showAssets;$('#assetsBtn').onclick=showAssets;
$('#createProjectBtn').onclick=createProject;
$('#projectChooser').addEventListener('click',ev=>{const b=ev.target.closest('[data-switch-project]');if(b)switchProject(b.dataset.switchProject)});
$('#projectDeleteBtn').onclick=()=>deleteProject(app.currentProjectId);
$('#projectRenameBtn').onclick=()=>{const el=$('#activeProjectName');const p=currentProject();if(!p)return;const input=document.createElement('input');input.className='rename-project';input.value=p.name;el.replaceWith(input);input.focus();input.select();let finishing=false;const done=async()=>{if(finishing)return;finishing=true;const name=input.value.trim();const next={...clone(p),name:name||p.name};const ok=p===currentProject()&&name!==p.name&&await persistProjectForUI(next);if(ok)Object.assign(p,next);const heading=document.createElement('h3');heading.id='activeProjectName';heading.textContent=p.name;input.replaceWith(heading);renderDocumentTabs();renderLibrary()};input.addEventListener('keydown',ev=>{if(systemKey(ev))return;if(ev.key==='Enter'){ev.preventDefault();done()}if(ev.key==='Escape'){input.value=p.name;done()}});input.addEventListener('blur',()=>{if(input.isConnected)done()},{once:true})};
let coverTarget;
$('#projectCoverBtn').onclick=()=>{coverTarget=currentProject();$('#projectCoverInput').click()};
$('#projectCoverInput').oncancel=()=>{coverTarget=undefined};
$('#projectCoverInput').onchange=async ev=>{const p=coverTarget||currentProject(),file=ev.target.files?.[0];coverTarget=undefined;ev.target.value='';if(!file)return;try{const photo=await compressImage(file);const im=new Image();im.src=photo.src;await im.decode();const c=document.createElement('canvas');const scale=Math.min(1,360/Math.max(im.naturalWidth,im.naturalHeight));c.width=Math.round(im.naturalWidth*scale);c.height=Math.round(im.naturalHeight*scale);c.getContext('2d').drawImage(im,0,0,c.width,c.height);if(!p||p!==currentProject())throw Error('Проект изменился');
 const next={...p,cover:c.toDataURL('image/webp',.84)};await persistProject(next);Object.assign(p,next);renderLibrary()}catch(e){console.error(e);toast('Обложку не удалось загрузить')}};
$('#uploadResourcesBtn').onclick=()=>{if(!resolveResourceMutationProject())return toast('Сначала выбери проект');$('#resourceInput').click()};
$('#resourceInput').onchange=ev=>{const files=[...ev.target.files];ev.target.value='';return addProjectResources(files)};
$('#cardSearch').oninput=renderLibrary;$('#cardSort').onchange=renderLibrary;
$('#createTemplateBtn').onclick=()=>{
 const kind=app.filter==='card'?'card':'template';
 const name=kind==='card'?'Новая карточка':'Новый шаблон';
 $('#newDocTitle').value=name;
 $('#sizeDialog .dialog-header h2').textContent=kind==='card'?'Новая карточка':'Новый холст';
 $('#confirmNewDoc').textContent=kind==='card'?'Создать карточку':'Создать шаблон';
 $('#createCardFromTemplateBtn').classList.toggle('hidden',kind!=='card');
 showDialog('sizeDialog');updateCanvasPresetSelection($('#sizeDialog'));
};
$('#confirmNewDoc').onclick=async()=>{
 const width=Number($('#newDocW').value),height=Number($('#newDocH').value);
 if(!validCanvasSize($('#newDocW'),$('#newDocH')))return;
 const type=$('#workspaceKind')?.value||(app.filter==='card'?'card':'template'),defaultName=type==='card'?'Новая карточка':'Новый шаблон';
 const id=$('#workspaceDestination')?.value??app.currentProjectId;
 if(!id||!useProjectId(id))return toast('Выбери доступный проект');
 try{await ensureProject(id)}catch(e){return toast(e.message)}
 if(id!==app.currentProjectId)return toast('Проект изменился. Повтори создание');
 const d=newDoc({title:$('#newDocTitle').value||defaultName,width,height,type});
 cloudLibraryHost.storage?.created(d);
 openDocumentTab(d);
 if(cloudLibraryHost.storage)void flushSave();
};

$$('.dialog-close').forEach(x=>x.onclick=closeDialogs);$('#shade').onclick=()=>{closeDialogs();hideInspector()};
$$('.tab').forEach(t=>t.onclick=()=>{app.filter=t.dataset.filter;renderLibrary()});
$('#undoBtn').onclick=()=>undo(-1);$('#redoBtn').onclick=()=>undo(1);
$('#historyToggle').onclick=ev=>{ev.stopPropagation();const el=$('#historyPopover');const next=el.classList.contains('hidden');if(next)openToolPopover('history');const open=el.classList.toggle('hidden',!next)===false;$('#historyToggle').setAttribute('aria-expanded',String(open));if(open)renderHistoryList();else endHistoryPreview()};
$('#historyEntries').onclick=ev=>{const row=ev.target.closest('[data-history-index]');if(row)historyGo(Number(row.dataset.historyIndex))};
document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('.floating-docks,.history-dock,.history-popover')){$('#historyPopover').classList.add('hidden');$('#historyToggle').setAttribute('aria-expanded','false')}});
$('#fitBtn').onclick=fitCanvas;$('#closePanelBtn').onclick=hideInspector;
let mobileLayerPendingScroll=null;
function renderMobileLayers(){
 const root=$('#mobileLayerList');if(!root)return;
 const offset=root.scrollTop;
 const previousRow=root.querySelector('.layer-sort');
 const activeId=app.selected;
 root.innerHTML=layerHTML(true);
 root.scrollTop=Math.min(offset,Math.max(0,root.scrollHeight-root.clientHeight));
 mobileLayerPendingScroll=null;mobileSelectionUI();
}
// Store position *before* any re-render and never refresh in response to scrolling.
// Passive native scrolling needs no render or state mutation. The renderer reads scrollTop directly.

// A sheet may temporarily occlude the selected layer. Only undo our own
// vertical shift. Zooming or panning while it is open supersedes this view.
let layersCamera=null;
function restoreLayersCamera(){
 const view=layersCamera;layersCamera=null;
 const stage=$('#stageScroller');
 if(view&&app.doc===view.doc&&app.zoom===view.zoom&&Math.abs(stage.scrollTop-view.applied)<1)
  stage.scrollTop=view.top;
}
function revealLayerAboveSheet(){
 if(!mobileV36Small()||!app.mobileLayersOpen||app.editingId||app.drag||!active())return;
 const stage=$('#stageScroller'),top=stage.getBoundingClientRect().top+8;
 const bottom=$('#mobileLayersSheet').getBoundingClientRect().top-8;
 if(bottom<=top)return;
 const box=selectionBounds(),card=canvas.getBoundingClientRect(),scale=card.height/app.doc.height;
 const start=card.y+box.y*scale,end=card.y+box.bottom*scale;
 const dy=end-start>bottom-top?(start+end-top-bottom)/2:end>bottom?end-bottom:Math.min(0,start-top);
 if(Math.abs(dy)<1)return;
 const previous=stage.scrollTop;
 const original=layersCamera?.doc===app.doc&&layersCamera.applied===previous&&layersCamera.zoom===app.zoom?layersCamera.top:previous;
 stage.scrollTop+=dy;
 layersCamera={doc:app.doc,zoom:app.zoom,top:original,applied:stage.scrollTop};
}
function toggleMobileLayers(force){
 closeMobileLayerMenu();
 const flag=typeof force==='boolean'?force:!app.mobileLayersOpen;
 if(flag)closeMobileOverlays('layers');else restoreLayersCamera();
 app.mobileLayersOpen=flag;
 $('#mobileLayersSheet').classList.toggle('open',flag);
 $('#mobileLayersHeaderBtn').classList.toggle('on',flag);
 if(flag){renderMobileLayers();revealSelectedLayer($('#mobileLayerList'));revealLayerAboveSheet()}
 syncMobileOverlayState();updateQuickBubble();
}
layerInteraction($('#mobileLayerList'));
$('#inspector').addEventListener('click',ev=>{const b=ev.target.closest('[data-mobile-size]');if(!b)return;changeProperty('fontSize',b.dataset.mobileSize,true);refreshInspector()});
$('#mobileLayersSelect').onclick=()=>{mobileLayerMulti=!mobileLayerMulti;mobileLayerChoice.clear();closeMobileLayerMenu();renderMobileLayers();};
 $('#mobileLayerMultiActions').addEventListener('click',ev=>{const b=ev.target.closest('[data-multi-action]');if(b)onMobileMultiAction(b.dataset.multiAction)});
 $('#mobileLayerActionMenu').addEventListener('click',ev=>{const b=ev.target.closest('[data-mobile-layer-action]');if(b)mobileLayerAction(b.dataset.mobileTarget,b.dataset.mobileLayerAction)});
 document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('#mobileLayerActionMenu,[data-mobile-layer-menu]'))closeMobileLayerMenu()});
 $('#mobileLayersHeaderBtn').onclick=()=>toggleMobileLayers();$('#mobileLayersClose').onclick=()=>toggleMobileLayers(false);
$$('[data-pickshape]').forEach(el=>el.onclick=()=>{closeDialogs();add(el.dataset.pickshape)});
$('#mobileLayersBtn').onclick=()=>toggleMobileLayers();
$('#mobileShapeBtn').onclick=()=>showShapeTray();
$('#mobileToolbars').addEventListener('click',ev=>{const btn=ev.target.closest('[data-mobile]');if(!btn)return;const action=btn.dataset.mobile;if(action!=='marquee'&&app.marqueeTool){setMarqueeMode(false);app.mobileSelectionMenuDismissed=true;updateSelectionToolbar();}if(mobileV36Small()&&$('#mobileContext').contains(btn)){
 const press=mobileContextPress;mobileContextPress=null;
 if(ev.pointerType==='touch'&&press&&(press.button!==btn||press.doc!==app.doc||press.slide!==app.doc?.activeSlideIndex||press.session!==mobileTextSession))return;
 if(action==='finishDrawing'||action==='cancelDrawing'){finishMobileDrawing(action==='cancelDrawing');return}
 if(action==='brushSettings'){toggleInkPopover();return}
 if(action==='brush'){closeMobileOverlays();inkSetTool('brush');return}
 mobileV36Open(action);return
}if(!['shapes','assets'].includes(action))closeToolPopovers();if(action==='text')add('text');if(action==='brush'){closeMobileOverlays();inkSetTool('brush')}if(action==='image')add('image');if(action==='shapes')showShapeTray();if(action==='pen'){closeMobileOverlays();setPenMode(true)}if(action==='marquee'){if(app.marqueeTool){app.mobileSelectionMenuDismissed=!app.mobileSelectionMenuDismissed;updateSelectionToolbar();}else setMarqueeMode(true);}if(action==='layers')toggleMobileLayers();if(action==='assets')showAssets();if(['settings','font','size','color','align','spacing','opacity','stroke','round','position','more','fill','fit','effects'].includes(action))showInspector(action);if(action==='edit'){if(active()?.type==='text')openInlineText();else showInspector('settings')}if(action==='crop')enterCrop();if(action==='duplicate')duplicateElement();if(action==='delete')deleteElement();if(action==='back'){hideInspector();setSelected([])}if(action==='replace'&&active()){app.pendingImage={kind:'fill',id:active().id};$('#imageInput').click()}});
// Own context menu: mouse right-click on canvas or layer list.
function showContextMenu(x,y){const m=$('#contextMenu');m.classList.remove('hidden');const w=m.offsetWidth,h=m.offsetHeight;m.style.left=clamp(x,8,innerWidth-w-8)+'px';m.style.top=clamp(y,8,innerHeight-h-8)+'px';m.classList.toggle('menu-left',x+w+250>innerWidth)}
function hideContextMenu(){
 const menu=$('#contextMenu'),restore=menu.contains(document.activeElement);
 menu.classList.add('hidden');
 if(restore&&editorSurface())canvas.focus({preventScroll:true});
}
function focusContextItem(item){
 if(!item)return;
 for(const node of $$('#contextMenu [role=menuitem]')){
  node.tabIndex=node===item?0:-1;
  if(node.matches('.submenu-trigger'))node.setAttribute('aria-expanded',String(node.contains(item)));
 }
 item.focus({preventScroll:true});
}
function contextItems(root){
 return [...root.children].filter(el=>el.matches('[role=menuitem]')&&!el.classList.contains('hidden')&&!el.disabled);
}
const layerMenu=$('#contextMenu');
layerMenu.addEventListener('keydown',ev=>{
 if(systemKey(ev))return;
 const item=ev.target.closest('[role=menuitem]');if(!item)return;
 const root=item.parentElement,items=contextItems(root),index=items.indexOf(item);
 const submenu=item.querySelector('.context-submenu');
 if(ev.key==='Tab'){ev.preventDefault();hideContextMenu();return}
 if(!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Escape','Home','End','Enter',' '].includes(ev.key))return;
 ev.preventDefault();ev.stopPropagation();
 if(ev.key==='Escape'||ev.key==='ArrowLeft'){
  if(root!==layerMenu)focusContextItem(root.parentElement);
  else if(ev.key==='Escape')hideContextMenu();
 }else if(['ArrowRight','Enter',' '].includes(ev.key)){
  if(submenu)focusContextItem(contextItems(submenu)[0]);
  else if(ev.key!=='ArrowRight'&&!ev.repeat)item.click();
 }else focusContextItem(items[ev.key==='Home'?0:ev.key==='End'?items.length-1:(index+(ev.key==='ArrowDown'?1:-1)+items.length)%items.length]);
});
function prepareLayerMenu(layer,x,y){
 // Both Shift+F10 and right-click target the row. A group row has data-layer="".
 const groupId=layer?.dataset.groupId,id=layer?.dataset.layer;
 layerMenu.dataset.targetGroup=groupId||'';
 if(groupId){
  if(!groupInfo(groupId))return;
  selectGroup(groupId);
 }else if(id){
  const element=app.doc.elements.find(e=>e.id===id);
  if(!element)return;
  // Preserve an explicit multiselection, but do not expand a child to its parent.
  if(!app.selectedIds.includes(id)||element.groupId&&(!app.groupIsolation||app.selectedGroupIds?.length))select(id,false,true);
 }
 $('#deleteGuideAction').classList.toggle('hidden',app.contextGuide<0);
 $('#contextBoundaryText').classList.toggle('hidden',!(boundarySupported(active())||!!app.pixelSelection));
 $('#contextSaveShape').classList.toggle('hidden',!['path','vector'].includes(active()?.type));
 $('#contextReplaceImage').classList.toggle('hidden',!(active()?.type==='image'||active()?.fillType==='image'));
 $('#contextTitleLayer').classList.toggle('hidden',active()?.type!=='text');
 $('#contextCreateMask').classList.toggle('hidden',!active()||!!active().layerMaskSrc||(layer&&!layer.dataset.layer));
 $('#contextTitleLayerText').textContent=active()?.isTitleLayer?'Убрать статус заголовка':'Сделать заголовком';
 for(const item of layerMenu.querySelectorAll('[data-menu],.submenu-trigger')){
  item.setAttribute('role','menuitem');
  const submenu=item.querySelector('.context-submenu');
  if(submenu){item.setAttribute('aria-haspopup','menu');submenu.setAttribute('role','menu')}
 }
 showContextMenu(x,y);
 focusContextItem(contextItems(layerMenu)[0]);
}

function arrangeLayer(mode){const chosen=new Set(picked().filter(e=>!isLayerLocked(e)).map(e=>e.id));if(!chosen.size)return;const rest=app.doc.elements.filter(e=>!chosen.has(e.id)),a=app.doc.elements.filter(e=>chosen.has(e.id));let target=0;
 if(mode==='front')app.doc.elements=[...rest,...a];else if(mode==='back')app.doc.elements=[...a,...rest];else{let indexes=app.doc.elements.map((e,i)=>chosen.has(e.id)?i:-1).filter(i=>i>=0);const index=mode==='forward'?Math.min(app.doc.elements.length-a.length,Math.max(...indexes)+1):Math.max(0,Math.min(...indexes)-1);rest.splice(index,0,...a);app.doc.elements=rest}commit();refreshLayers()}
function alignPicked(action,scope='all'){
 const es=picked().filter(e=>!isLayerLocked(e));if(!es.length)return;
 const horizontal=['left','hcenter','right','justify'].includes(action),key=horizontal?'textAlign':'verticalAlign',value=textAlignmentValues[action];
 if(!value||action==='justify'&&scope!=='text')return;
 // Typography controls change the text inside each frame, including multi-select.
 // Geometry controls keep their existing object-alignment route.
 if(scope==='text'||es.length===1&&es[0].type==='text'){
  const texts=es.filter(e=>e.type==='text');if(!texts.length)return;
  const e=texts[0];
  if(app.wysiwyg&&e.id===app.editingId){
   if(value!=='justify'||justifyWysiwygEnabled()){
    if(!app.wysiwyg.applyLayerStyle({[key]:value},{key,final:true}))toast('Выравнивание недоступно в WYSIWYG');
    return;
   }
   if(!fallbackInlineWysiwyg('WYSIWYG для выравнивания по ширине отключён в текущем режиме'))return;
  }
  if(app.inlineSession)recordInlineSession();
  for(const text of texts){text[key]=value;if(horizontal&&supportsHorizontalTextLayout(text))autoFitTextFont(text,{preserveSizeBase:true})}
  if(app.inlineSession){app.inlineSession.formatted=true;recordInlineSession();positionInlineText();restoreInlineCaret();paint();syncTextAlignmentButtons();updateHistoryButtons();}
  else {commit();refreshInspector();}
  return;
 }
 const bounds=selectionBounds(),doc=app.doc;
 if(es.length===1){const e=es[0];if(e.fillType==='image'){const g=imageGeometry(e);if(g){const ox=Math.max(0,(g.dw-e.w)/2)/e.w*100,oy=Math.max(0,(g.dh-e.h)/2)/e.h*100;if(['left','hcenter','right'].includes(action))e.cropX={left:ox,hcenter:0,right:-ox}[action];else e.cropY={top:oy,vcenter:0,bottom:-oy}[action];commit();refreshInspector()}return}toast('Выравнивание внутри рамки доступно для текста и фото');return}for(const e of es){const B=boundsOf(e);let dx=0,dy=0;const area=es.length===1?{x:0,y:0,right:doc.width,bottom:doc.height}:bounds;
 if(action==='left')dx=area.x-B.x;if(action==='right')dx=area.right-B.right;if(action==='hcenter')dx=(area.x+area.right-B.x-B.right)/2;
 if(action==='top')dy=area.y-B.y;if(action==='bottom')dy=area.bottom-B.bottom;if(action==='vcenter')dy=(area.y+area.bottom-B.y-B.bottom)/2;
 e.x=fmt(e.x+dx);e.y=fmt(e.y+dy);
 }commit();refreshInspector()}
function contextAction(key){const es=picked();
 if(['replaceImage','titleLayer','createMask'].includes(key)&&isLayerLocked(active())){hideContextMenu();return rejectLocked()}
 if(key==='createMask'){const e=active();if(e&&!e.layerMaskSrc)addLayerMask(e.id)}else if(key==='delete-guide'){if(app.contextGuide>=0){app.doc.rulers.splice(app.contextGuide,1);app.contextGuide=-1;commit();toast('Направляющая удалена')}}else if(key==='saveShape')openSaveSelectedShape();else if(key==='replaceImage'){const e=active();if(e&&(e.type==='image'||e.fillType==='image')){app.pendingImage={kind:'replace',id:e.id};$('#imageInput').click()}}else if(key==='titleLayer'){const e=active();setTitleLayer(e,!e?.isTitleLayer)}else if(key==='copy')copyLayers();else if(key==='paste')pasteLayers();else if(key==='delete')deleteElement();else if(key==='lock')toggleLayerLocks();
 else if(['front','back','forward','backward'].includes(key))arrangeLayer(key);
 else if(['left','right','top','bottom','hcenter','vcenter'].includes(key))alignPicked(key);
 else if(key==='flipH'||key==='flipV'){const editable=es.filter(e=>!isLayerLocked(e));if(!editable.length){hideContextMenu();return rejectLocked()}for(const e of editable){e[key==='flipH'?'flipX':'flipY']=!e[key==='flipH'?'flipX':'flipY']}commit()}
 hideContextMenu()}
$('#contextMenu').addEventListener('click',ev=>{if(!editorSurface()||layerMenu.classList.contains('hidden'))return;const item=ev.target.closest('[data-menu]');if(item){
 ev.stopPropagation();
 if(item.dataset.menu==='delete'&&layerMenu.dataset.targetGroup){
  const id=layerMenu.dataset.targetGroup;
  hideContextMenu();
  if(app.focusGroupId===id)deleteLayerOrGroup('g:'+id);
  return;
 }
 contextAction(item.dataset.menu);
}});
document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('#contextMenu'))hideContextMenu()},true);
document.addEventListener('contextmenu',ev=>{if(!editorSurface()||ownsInput(ev.target)||ev.defaultPrevented)return;const layer=ev.target.closest('[data-layer]'),overCanvas=ev.target.closest('#canvas');if(!overCanvas&&!layer&&!ev.target.closest('#stageScroller'))return;ev.preventDefault();
 if(overCanvas){const p=clientDocPoint(ev),e=hitElement(p);app.contextGuide=hitSavedGuide(p);if(e&&app.contextGuide<0&&!app.selectedIds.includes(e.id))select(e.id)}else app.contextGuide=-1;
 prepareLayerMenu(layer,ev.clientX,ev.clientY);
});
// Keep provisional values out of the model. The same document can be saved
// by an earlier debounce or exported while the pointer is still down.
function endNumericScrub(apply=false){
 const a=app.scrub;if(!a)return;
 app.scrub=null;
 const field=a.field;
 field.classList.remove('scrubbing');
 if(field.hasPointerCapture(a.pointerId))field.releasePointerCapture(a.pointerId);
 if(apply&&field.isConnected&&a.doc===app.doc&&a.selection===app.selectedIds&&
    a.layer===active()&&field.value!==a.initial&&!homeVisible()){
  if(!fxUpdateField(field,true))handleInspectorChange({target:field},true);
 }else field.value=a.initial;
 if(a.preview)paint();
}
for(const type of ['pointercancel','lostpointercapture']){
 document.addEventListener(type,ev=>{if(app.scrub?.pointerId===ev.pointerId)endNumericScrub()},true);
}
window.addEventListener('blur',()=>endNumericScrub());
window.addEventListener('keydown',ev=>{
 if(!app.scrub||ev.isComposing||ev.keyCode===229||ev.defaultPrevented)return;
 if(ev.key==='Escape'){ev.preventDefault();ev.stopImmediatePropagation()}
 endNumericScrub();
},true);
function bindInspectorNumericEvents(root){
 root.addEventListener('pointerdown',ev=>{
  const field=ev.target.closest('input[type="number"]');
  if(!field||field.disabled||!ev.altKey||ev.button!==0||app.scrub)return;
  ev.preventDefault();
  const base=field.hasAttribute('data-selection-geometry')&&field.value===''?Number(picked()[0]?.[field.dataset.key]??0):Number(field.value),step=Number(field.getAttribute('data-step-amount'))||Number(field.step)||1;
  if(!Number.isFinite(base))return;
  field.setPointerCapture(ev.pointerId);
  app.scrub={field,x:ev.clientX,base,step,initial:field.value,pointerId:ev.pointerId,
   doc:app.doc,selection:app.selectedIds,layer:active()};
  field.classList.add('scrubbing');
 });
 root.addEventListener('pointermove',ev=>{
  const a=app.scrub;
  if(!a||ev.pointerId!==a.pointerId||ev.target!==a.field)return;
  if(a.doc!==app.doc||a.selection!==app.selectedIds||a.layer!==active())return endNumericScrub();
  ev.preventDefault();
  const {field,layer}=a;
  let n=a.base+Math.round((ev.clientX-a.x)/4)*a.step;
  if(field.min!=='')n=Math.max(Number(field.min),n);
  if(field.max!=='')n=Math.min(Number(field.max),n);
  field.value=fmt(n);
  // Only direct numeric properties are projected. Formatting sessions and
  // document dimensions have their own side effects and settle on release.
  if(field.hasAttribute('data-selection-geometry')){const projected=desktopSelectionProjection(field.dataset.key,field.value);if(projected){a.previewElements=projected;a.preview=true;paint()}return}
  if(!layer||isLayerLocked(layer)||app.editingId)return;
  const {key,fxField,fxKey}=field.dataset;
  if(fxField&&layer.effects){
   a.preview={...layer,effects:layer.effects.map(f=>f.id===fxField?{...f,[fxKey]:Number(field.value)}:f)};
  }else if(['x','y','w','h','rotation','opacity','strokeWidth','corner','fontSize','letterSpacing'].includes(key)){
   a.preview={...layer,[key]:Number(field.value)};
  }
  if(a.preview)paint();
 });
 root.addEventListener('pointerup',ev=>{
  if(app.scrub&&app.scrub.pointerId===ev.pointerId&&ev.target===app.scrub.field)endNumericScrub(true);
 });
 root.addEventListener('pointerup',ev=>{const el=ev.target.closest('input[type=range]');if(el){if(!fxUpdateField(el,true))handleInspectorChange({target:el},true)}},true);
}
for(const root of [$('#inspector'),$('#fxPopover')])bindInspectorNumericEvents(root);
function setPenMode(on,editId=null){cancelRegionEffects();
 inkStop();closeToolPopovers();app.handTool=false;if(on&&app.cropMode)exitCrop(true);if(!on&&app.penDraft)finishPen(false);if(on){app.marqueeTool=false;app.insertTool=null}app.penTool=on;app.penEditId=on?editId:null;app.penNode=-1;
 app.spaceDown=false;$('#stageScroller').classList.remove('hand-mode');
 toolDockState();$('#dockHand').classList.remove('selected');
 $('#penHint').classList.toggle('hidden',!on);$('#stageScroller').classList.toggle('pen-mode',on);
 if(editId)setSelected([editId],true);paint();
}
$('#dockPen').onclick=()=>setPenMode(!app.penTool);
$('#dockMarquee').onclick=()=>setMarqueeMode(!app.marqueeTool);
$('#dockSelect').onclick=activateMove;
$('#dockHand').onclick=()=>{const next=!app.handTool;activateMove();app.handTool=next;app.spaceDown=next;$('#stageScroller').classList.toggle('hand-mode',next);toolDockState();canvas.style.cursor=next?'grab':'default'};
$('#toggleRulersBtn').onclick=toggleRulers;$('#clearGuidesTop').onclick=()=>{if(!app.doc)return;app.doc.rulers=[];commit('Удаление направляющих');paint()};
// Close the active document; browsers may reserve Ctrl+W before websites receive it.
window.addEventListener('keydown',ev=>{
 if(ev.code!=='KeyW'||!(ev.ctrlKey||ev.metaKey)||ev.shiftKey||ev.altKey||ev.repeat)return;
 if(app.mobileRichText){
  const richDialog=$('#mobileRichText[open]');
  if(systemKey(ev)||!activeDocumentVisible()||app.mobileRichText.doc!==app.doc||!richDialog||
     currentDialog()||$('dialog[open]:not(#mobileRichText)'))return;
  if(ev.target!==document.body&&ev.target.closest?.('#mobileRichText')!==richDialog)return;
 }else if(!editorKey(ev)||ownsInput(ev.target)&&!ev.target.closest?.('#inlineWysiwyg,#inlineText'))return;
 ev.preventDefault();ev.stopImmediatePropagation();
 void closeDocumentTab(documentTabSession.activeId);
},{capture:true});
// An uncommitted input owns native undo, even inside a property panel.
// Committed sliders, steppers and scrubs use the document history.
const fieldDrafts=new WeakMap();
function confirmFieldChange(ev){
 ev.preventDefault();
 ev.target.dispatchEvent(new Event('change',{bubbles:true}));
}
document.addEventListener('focusin',ev=>{
 if(ev.target.matches?.('input,textarea'))fieldDrafts.set(ev.target,{value:ev.target.value,dirty:false});
},true);
document.addEventListener('input',ev=>{
 const draft=fieldDrafts.get(ev.target);
 if(draft&&ev.isTrusted)draft.dirty=true;
},true);
document.addEventListener('change',ev=>{
 if(fieldDrafts.has(ev.target))fieldDrafts.set(ev.target,{value:ev.target.value,dirty:false});
},true);
window.addEventListener('keydown',event=>{
 if(!editorKey(event)||app.drag||app.inkDraft||app.maskDraft||event.repeat)return;
 if(event.target.closest?.('#shapeTray,#assetsPopover,#historyPopover'))return;
 if(event.target.id!=='inlineWysiwyg'&&(event.target.isContentEditable||event.target.matches?.('textarea,select,input[type=search],input[data-doc]')||fieldDrafts.get(event.target)?.dirty))return;
 const target=event.target,insidePanel=!!target?.closest?.('#inspector,#rightPanel,#fxPopover,#fxMenu,#fxChooser,#fillPopover,#inkPopover,#seriesSidebar,#mobileSeriesSheet');
 if(target===listMarkerInput)return; // The draft has its own native undo history.
 const ctrl=event.ctrlKey||event.metaKey,code=event.code;
 const undoCombo=(ctrl&&code==='KeyZ')||(!ctrl&&event.altKey&&code==='KeyZ');
 const redoCombo=ctrl&&(code==='KeyY'||(code==='KeyZ'&&event.shiftKey));
 if((undoCombo||redoCombo)&&target?.closest?.('#typographyPanel,#underlinePanel,#listStylePanel,#fillPopover[data-key=_underline],#fillPopover[data-key=_listMarker]')){event.preventDefault();event.stopImmediatePropagation();undo(redoCombo||event.shiftKey?1:-1);if(underlinePanel){syncUnderlinePanel();if(currentPickerKey()==='_underline')refreshPickerVisual();}return;}
 if((undoCombo||redoCombo)&&app.wysiwyg&&target?.closest?.(inlineFormattingRoots)&&['INPUT','TEXTAREA','SELECT'].includes(target?.tagName))return;
 if((undoCombo||redoCombo)&&app.wysiwyg){event.preventDefault();event.stopImmediatePropagation();closeListStylePanel();app.wysiwyg.travel(redoCombo||event.shiftKey?1:-1);return;}
 if((undoCombo||redoCombo)&&(insidePanel||!ownsInput(target))){
  event.preventDefault();event.stopImmediatePropagation();undo(redoCombo||event.shiftKey?1:-1);
 }
}, {capture:true,passive:false});
window.addEventListener('keyup',e=>{if(editorKey(e)&&e.key==='Alt'&&!e.ctrlKey&&!e.metaKey&&!ownsInput(e.target))e.preventDefault()}, {capture:true,passive:false});
window.addEventListener('keydown',e=>{
 if(!editorKey(e))return;
 if(!mobileV36Small()&&e.key==='Escape'&&!e.repeat){
  if(!$('#fillPopover').classList.contains('hidden')){e.preventDefault();closeFillPopover(true);return}
  if(document.querySelector('#shapeTray:not(.hidden),#assetsPopover:not(.hidden),#historyPopover:not(.hidden)')){
   e.preventDefault();closeToolPopovers();canvas.focus({preventScroll:true});return;
  }
 }
 if(ownsInput(e.target)||ownsInput(document.activeElement)||app.editingId)return;
 if(document.querySelector('#shapeTray:not(.hidden),#assetsPopover:not(.hidden),#historyPopover:not(.hidden)'))return;
 if(e.repeat&&!e.key.startsWith('Arrow'))return;
 if(!mobileV36Small()&&(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10')&&(e.target===canvas||e.target===document.body||e.target.closest?.('[data-layer]'))){
  e.preventDefault();app.contextGuide=-1;
  const r=canvas.getBoundingClientRect();
  prepareLayerMenu(e.target.closest?.('[data-layer]'),r.x+r.width/2,r.y+r.height/2);
  return;
 }
 if((app.drag||app.maskDraft||app.inkDraft)&&e.key==='Escape'){
  e.preventDefault();cancelCanvasGesture();return;
 }
 if(e.target.closest?.('button,summary,[role=button]')&&[' ','Enter','ArrowLeft','ArrowUp','ArrowDown','ArrowRight'].includes(e.key))return;
 if(e.target.closest?.('[role=dialog],#mobilePropertyUI,#mobileLayersSheet,#mobileSeriesSheet,#inkPopover,#historyPopover'))return;
 if(mobileV36Small()&&(mobileV36State.tool||app.mobileLayersOpen))return;
 if(app.drag||app.maskDraft||app.inkDraft){
  const switchesTool=!e.ctrlKey&&!e.altKey&&!e.metaKey&&/^Key[VBHMTUP]$/.test(e.code);
  if(!switchesTool)return;
  cancelCanvasGesture();
 }
 if(e.key==='Alt'){if(!['INPUT','TEXTAREA','SELECT'].includes(e.target?.tagName)&&!e.target?.isContentEditable)e.preventDefault();app.altDown=true;document.body.classList.add('alt-held');paint()}
 if(app.inkTool==='brush'&&(e.code==='BracketLeft'||e.code==='BracketRight')){e.preventDefault();const sz=app.inkSettings.size,step=sz<20?1:sz<100?5:sz<400?10:sz<1200?25:50;app.inkSettings.size=clamp(sz+(e.code==='BracketRight'?step:-step),1,5000);inkRefreshUI();inkMoveCursor(lastInkPointer);inkPersist();return}if(e.code==='KeyX'&&app.maskEditId&&app.inkTool==='brush'&&!e.ctrlKey&&!e.altKey&&!e.metaKey){e.preventDefault();app.maskPaintColor=app.maskPaintColor==='#000000'?'#ffffff':'#000000';inkRefreshColor();return}
 if(e.key==='Escape'&&regionEffectsRequest()){e.preventDefault();cancelRegionEffects();if(mobileV36Small())mobileV36Close();refreshInspector();return}

 if(e.target.closest?.('.backup-dialog,[data-baseline-shift],[data-text-case],.paragraph-list-controls,[data-text-decoration],[data-text-auto-font],[data-align],[data-underline-open],[data-typography-open],#typographyPanel,#underlinePanel,#listStylePanel,#fillPopover[data-key=_underline],#fillPopover[data-key=_listMarker]'))return;
 if(e.code==='Space'){if(e.target!==document.body&&e.target!==canvas)return;e.preventDefault();closeToolPopovers();app.spaceDown=true;$('#stageScroller').classList.add('hand-mode');toolDockState();return}
 if(!e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.repeat){
  if(e.code==='KeyV'){e.preventDefault();activateMove();return}
  if(e.code==='KeyB'){e.preventDefault();inkSetTool('brush',{showSettings:true});return}
  if(e.code==='KeyH'){e.preventDefault();$('#dockHand').click();return}
  if(e.code==='KeyM'){e.preventDefault();if(e.shiftKey){const kinds=['rect','ellipse','lasso','polygon','magic'];setSelectionKind(kinds[(kinds.indexOf(app.marqueeKind)+1)%kinds.length])}else setMarqueeMode(true);return}
  if(e.code==='KeyT'){e.preventDefault();setInsertMode('text');return}
  if(e.code==='KeyU'){e.preventDefault();setInsertMode('shape');showShapeTray(true);return}
  if(e.code==='KeyP'){e.preventDefault();setPenMode(true);return}
 }

 if(app.textPathDraft){if(e.code==='Enter'){e.preventDefault();finishTextPathDraft();return}if(e.code==='Escape'){e.preventDefault();app.textPathDraft=null;paint();return}if(e.code==='Backspace'||e.code==='Delete'){e.preventDefault();app.textPathDraft.nodes.pop();if(!app.textPathDraft.nodes.length)app.textPathDraft=null;paint();return}}
  if(app.marqueeTool&&app.polyDraft){if(e.key==='Enter'){e.preventDefault();finishPolygonSelection();return}if(e.key==='Escape'){e.preventDefault();app.polyDraft=null;paint();return}if(e.key==='Backspace'||e.key==='Delete'){e.preventDefault();app.polyDraft.points.pop();if(!app.polyDraft.points.length)app.polyDraft=null;paint();return}}
 if((e.key==='Backspace'||e.key==='Delete')&&app.penDraft){e.preventDefault();penDraftHistory(-1);return}
 if(e.key==='Enter'&&app.penDraft){e.preventDefault();finishPen(false);return}
 const ctrl=e.ctrlKey||e.metaKey,k=e.code.replace(/^Key/,'').toLowerCase();
 if((ctrl||e.altKey)&&k==='z'){e.preventDefault();undo(e.shiftKey?1:-1);return}
 if(ctrl&&k==='y'){e.preventDefault();undo(1);return}
 if(ctrl&&k==='c'){e.preventDefault();copyLayers();return}
 if(ctrl&&k==='v'){e.preventDefault();pasteLayers();return}
 if(ctrl&&k==='g'){e.preventDefault();if(e.shiftKey)ungroupSelected();else toggleGroup();return}
 if(ctrl&&k==='d'){e.preventDefault();if(app.pixelSelection)clearPixelSelection();else duplicateElement();return}
 if(ctrl&&k==='h'){e.preventDefault();toggleRulers();return}
 if((e.key==='Delete'||e.key==='Backspace')&&app.penTool&&app.penEditId&&app.penNode>=0){e.preventDefault();const path=app.doc.elements.find(x=>x.id===app.penEditId);if(path?.pathNodes.length>2&&!isLayerLocked(path)){path.pathNodes.splice(app.penNode,1);app.penNode=-1;commit();refreshInspector()}return}
 if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();deleteElement();return}
 if(e.key==='Escape'&&app.pixelSelection){e.preventDefault();clearPixelSelection();return}if(e.key==='Escape'&&app.penDraft){e.preventDefault();app.penDraft=null;app.drag=null;updateHistoryButtons();paint();return}if(e.key==='Escape'&&app.penTool){e.preventDefault();setPenMode(false);return}if(e.key==='Escape'){hideContextMenu();if(app.cropMode)exitCrop(false);else if(app.groupIsolation){const el=app.doc.elements.find(x=>x.id===app.groupIsolation);setSelected(el?.groupId?groupMembers(el.groupId).map(x=>x.id):[])}else {closeDialogs();hideInspector();setSelected([])}return}
 if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)&&picked().length){e.preventDefault();const movable=picked().filter(v=>!isLayerLocked(v));if(!movable.length)return;const st=e.shiftKey?10:1;for(const el of movable){if(e.key==='ArrowLeft')el.x-=st;if(e.key==='ArrowRight')el.x+=st;if(e.key==='ArrowUp')el.y-=st;if(e.key==='ArrowDown')el.y+=st}commit();refreshInspector()}
});
window.addEventListener('keyup',e=>{
 if(e.key==='Alt'&&app.altDown){app.altDown=false;document.body.classList.remove('alt-held');paint()}
 if(e.code==='Space'&&app.spaceDown&&!app.handTool){
  app.spaceDown=false;app.handDrag=null;$('#stageScroller').classList.remove('hand-mode');toolDockState();
 }
});
window.addEventListener('blur',()=>{document.body.classList.remove('alt-held');app.altDown=false;app.spaceDown=app.handTool;app.handDrag=null;$('#stageScroller').classList.toggle('hand-mode',app.handTool);toolDockState()});
function tabNeedsSave(tab){
 const state=documentSaves.get(tab.id);
 if(!state||state.pending||state.error)return true;
 const view=documentTabSession.activeId===tab.id?app:tab.view;
 const key=view.historyPreviewOriginal?.key??JSON.stringify(view.doc||tab.doc);
 return state.saved!==key;
}
function flushOnHide(){
 // Switching tabs already flushes the outgoing document. Never replay a
 // dormant model from Home or persist a transient drag / IME preview.
 if(!liveDocumentTab()||app.editingId||hasPointerPreview()||app.historyPreviewOriginal||mobileTextGesture)return;
 void flushSave();
}
function unconfirmedTextInput(){
 if(app.mobileRichText?.view.hasDraft()||$('.wysiwyg-recovery.archived'))return true;
 if(app.wysiwyg)return !app.wysiwyg.clean();
 if(!app.editingId||app.mobileRichText)return false;
 // In the initial-history preview tabNeedsSave protects the working copy
 // behind the preview. Classic input already mirrors its draft into the
 // preview layer, so comparing the field with that layer alone misses it.
 if(app.historyPreviewOriginal&&app.inlineModelBefore!==JSON.stringify({
  elements:app.doc.elements,groups:app.doc.groups
 }))return true;
 const layer=app.doc?.elements.find(item=>item.id===app.editingId);
 return !layer||$('#inlineText').value!==String(layer.text).replace(/\r\n?/g,'\n');
}
let resizeFitFrame=0;
window.addEventListener('resize',()=>{
 cancelAnimationFrame(resizeFitFrame);
 const doc=app.doc;
 resizeFitFrame=requestAnimationFrame(()=>{
  if(!doc||app.doc!==doc||homeVisible()||app.mobileRichText||app.editingId||app.drag||app.inkDraft||app.pinch||app.cropMode)return;
  if(mobileV36State.tool){
   // Refresh the unobstructed camera before measuring the temporary sheet.
   if(app.autoFit&&!mobileV36State.userViewAdjusted){
    $('#stageScroller').style.marginBottom='';
    mobileV36State.baseView=null;
    fitCanvas({ignoreProperties:true});
   }
   mobileV36ApplyView();return;
  }
  if(app.autoFit){layersCamera=null;fitCanvas({ignoreLayers:true})}
  if(app.mobileLayersOpen)revealLayerAboveSheet();
  updateQuickBubble();
 });
});
window.addEventListener('beforeunload',event=>{
 if(app.wysiwyg?.clean())closeInlineText();
 // Check synchronously, including the debounce interval. Browser shutdown
 // may interrupt any later work, even after IDBRequest.success.
 if(unconfirmedTextInput()||documentTabSession.tabs.some(tabNeedsSave)){
  event.preventDefault();event.returnValue='';
 }
 flushOnHide();
});
document.addEventListener('visibilitychange',()=>{if(document.hidden)flushOnHide()});
window.addEventListener('pagehide',flushOnHide);
if('serviceWorker'in navigator&&location.protocol.startsWith('http'))navigator.serviceWorker.register('./sw.js').catch(()=>{});


function showShapeTray(forceOpen=false){
 const tray=$('#shapeTray'),open=!!forceOpen||tray.classList.contains('hidden');closeFillPopover();if(open)openToolPopover('shapes');
 tray.classList.toggle('hidden',!open);$('#dockShapes').setAttribute('aria-expanded',String(open));
 if(open){tray.innerHTML=`<div class="shape-cat-head"><strong>Фигуры</strong><span class="shape-count" id="shapeFoundCount">Фигуры</span><button class="shape-import-btn" id="shapeImportBtn" type="button">＋ Импорт SVG</button><button type="button" class="shape-back" id="shapeTrayClose" title="Закрыть">×</button></div><input class="shape-search" id="shapeSearch" type="search" placeholder="Поиск фигур…" autocomplete="off" aria-label="Поиск фигур"><div class="shape-sections" id="shapeSections"></div>`;
  $('#shapeSections').innerHTML=shapeSectionsHtml();$('#shapeImportBtn').onclick=()=>$('#shapeSvgInput').click();$('#shapeTrayClose').onclick=()=>{tray.classList.add('hidden');$('#dockShapes').setAttribute('aria-expanded','false')};
  $('#shapeSearch').addEventListener('input',ev=>{$('#shapeSections').innerHTML=shapeSectionsHtml(ev.target.value)});
 }
}
$('#dockShapes').onclick=()=>showShapeTray();
$('#shapeTray').addEventListener('click',async ev=>{
 try{
 const move=ev.target.closest('[data-cat-move]');if(move){const i=Number(move.dataset.catMove),j=i+Number(move.dataset.dir);if(j<0||j>=SHAPE_SECTIONS.length)return;[SHAPE_SECTIONS[i],SHAPE_SECTIONS[j]]=[SHAPE_SECTIONS[j],SHAPE_SECTIONS[i]];await persistShapeCatalog();refreshShapeTray();return}
 const group=ev.target.closest('[data-cat-remove]');if(group){const i=Number(group.dataset.catRemove),g=SHAPE_SECTIONS[i];if(!confirm(`Удалить категорию «${g.name}» и её ${g.shapes.length} фигур?`))return;SHAPE_SECTIONS.splice(i,1);SHAPE_INDEX.clear();SHAPE_SECTIONS.forEach(g=>g.shapes.forEach(s=>SHAPE_INDEX.set(s.id,s)));await persistShapeCatalog();refreshShapeTray();return}
 const del=ev.target.closest('[data-shape-remove]');if(del){const id=del.dataset.shapeRemove,group=SHAPE_SECTIONS.find(g=>g.shapes.some(s=>s.id===id)),shape=group?.shapes.find(s=>s.id===id);if(!shape||!confirm('Удалить фигуру «'+shape.name+'» из библиотеки?'))return;group.shapes=group.shapes.filter(s=>s.id!==id);SHAPE_INDEX.delete(id);await persistShapeCatalog();refreshShapeTray();return}
 }catch(err){console.warn('Изменения каталога не сохранены:',err);refreshShapeTray();toast('Изменения фигур только в памяти · сохранение не подтверждено');return}
 const b=ev.target.closest('[data-tray-shape]');if(!b)return;$('#shapeTray').classList.add('hidden');$('#dockShapes').setAttribute('aria-expanded','false');
 syncMobileOverlayState();makeVectorShape(b.dataset.trayShape)
});
$('#shapeSvgInput').onchange=async ev=>{const files=[...ev.target.files];ev.target.value='';await svgFilesToShapes(files)};

function positionEffectColorPopover(){
 if(!fxColorAnchor)return;
 const p=$('#fillPopover'),parent=$('#fxPopover');
 if(p.classList.contains('hidden'))return;
 if(fxColorAnchor.surface!==fxPopoverState||!fxSurfaceEffect(fxPopoverState)||parent.classList.contains('hidden')||p.dataset.key!=='_effect'||p.dataset.effectId!==fxPopoverState.effectId){closeFillPopover();return}
 const r=parent.getBoundingClientRect(),margin=8,gap=10,width=p.getBoundingClientRect().width;
 const maxLeft=Math.max(margin,innerWidth-width-margin),left=r.left-width-gap,right=r.right+gap;
 const candidates=[left,right].map(x=>clamp(x,margin,maxLeft));
 // Prefer a clear left side, then a clear right side. On narrow screens use
 // the viewport edge with the smallest horizontal overlap with the parent.
 const overlap=x=>Math.max(0,Math.min(x+width,r.right)-Math.max(x,r.left));
 const x=left>=margin?left:right<=maxLeft?right:candidates.sort((a,b)=>overlap(a)-overlap(b))[0];
 const dock=$('.floating-docks'),d=dock?.getBoundingClientRect();let bottom=innerHeight-margin;
 if(dock?.getClientRects().length&&x<d.right&&x+width>d.left)bottom=Math.min(bottom,d.top-gap);
 p.style.maxHeight=Math.max(0,Math.min(innerHeight*.83,780,bottom-margin))+'px';
 const height=p.getBoundingClientRect().height;
 p.style.left=x+'px';p.style.top=clamp(r.top,margin,Math.max(margin,bottom-height))+'px';
}
const scopedInkPicker=key=>key==='_underline'||key==='_listMarker';
function closeFillPopover(restoreFocus=false){const p=$('#fillPopover'),key=p.dataset.key;
 if(p.classList.contains('hidden')){if(!underlinePanel&&!listPanel)app.wysiwyg?.finishPreview();return;}
 if(scopedInkPicker(key)){
  p.classList.add('hidden');p.classList.remove('scoped-color-popover');p.style.removeProperty('max-height');
  if(key==='_underline')cancelUnderlineGesture();
  else{cancelListPreview();listColorButton.setAttribute('aria-expanded','false');}
 }else app.wysiwyg?.finishPreview();
 if(fxColorAnchor){if(p.contains(document.activeElement))document.activeElement.blur();fxColorAnchor=null;p.classList.remove('fx-color-popover');p.style.removeProperty('max-height')}
 p.classList.add('hidden');p.classList.remove('fill-in-panel');p.style.removeProperty('max-height');p._uiOwner=null;delete p.dataset.moved;document.body.append(p);if(restoreFocus){const opener=p._uiOpener?.isConnected?p._uiOpener:document.querySelector('[data-fill-open="'+key+'"]');opener?.focus({preventScroll:true})}app.pipetteArmed=false;$('#stageScroller').classList.remove('pipette-mode');if(app.doc&&!scopedInkPicker(key))paint()}
function openFillPopover(key,btn){const p=$('#fillPopover'),oldKey=p.dataset.key;
 if(!p.classList.contains('hidden')&&oldKey===key){closeFillPopover();return}
 if(fxColorAnchor||scopedInkPicker(oldKey)||scopedInkPicker(key))closeFillPopover();
 fxColorAnchor=key==='_effect'&&btn.closest('#fxPopover')?{surface:fxPopoverState,button:btn}:null;
 p.classList.toggle('fx-color-popover',!!fxColorAnchor);
 p.classList.toggle('scoped-color-popover',scopedInkPicker(key));
 p.setAttribute('aria-label',key==='_underline'?'Палитра подчёркивания':key==='_listMarker'?'Палитра списка':'Настроить заливку');
 p._uiOpener=btn;p._uiOwner={doc:app.doc,slide:app.doc?.activeSlideIndex,selection:app.selectedIds.join('|')};delete p.dataset.moved;p.dataset.key=key;if(key!=='_effect')p.dataset.effectType='';p.dataset.format='HEX';p.dataset.paletteEdit='0';p.dataset.stopId=key==='fill'&&active()?.fillType==='gradient'?pickerGradientStops(active())[0].id:'';renderFillPopover();p.classList.remove('hidden');
 refreshPickerVisual();if(scopedInkPicker(key)){if(key==='_listMarker')listColorButton.setAttribute('aria-expanded','true');repositionFillPopover();return}paint();if(fxColorAnchor){positionEffectColorPopover();return}if(positionDesktopFill())return;
 const b=btn.getBoundingClientRect();
 p.style.left=Math.max(12,b.left-375)+'px';
 p.style.top=Math.max(55,Math.min(b.top,innerHeight-p.offsetHeight-12))+'px';
}
// Desktop effects have an id in layer.effects; the older mobile glow,
// outline and background effects store their color directly on the layer.
// The mobile editor uses the same effect properties as the desktop picker.
function effectColorBinding(type,field='color',id='',e=active()){
 const effect=id?e?.effects?.find(f=>f.id===id&&(!type||f.type===type)):e?.effects?.find(f=>type&&f.type===type);
 const legacyKey=field==='color'?{glow:'mobileGlowColor',outline:'stroke',background:'mobileBackgroundColor'}[type]:null;
 return {e,effect,legacyKey,color:effect?.[field]||(legacyKey?e?.[legacyKey]:null)||null};
}
function targetFillValue(key){if(key==='_listMarker')return normalizeHex(listPanelState()?.color)||'#000000';if(key==='_underline')return normalizeHex(underlinePanel?underlineState(underlinePanel).inkColor:'')||'#000000';if(['fill','textColor','stroke'].includes(key)&&inlineStyleRange())return inlineSelectionStyle()[key==='stroke'?'stroke':'textColor'];if(key==='stroke'&&app.selectedIds.length>1)return picked()[0]?.stroke||'#000000';if(key==='_effect'){const p=$('#fillPopover');return effectColorBinding(p.dataset.effectType,p.dataset.effectField||'color',p.dataset.effectId).color||'#7857de'}if(key==='_ink')return app.inkSettings.color;const e=active();if(key==='_docBackground')return app.doc.background;if(key==='fill'&&e?.type==='text'&&(e.fillType||'solid')==='solid')return e.textColor||'#000000';return e?.[key]||'#ffffff'}
function syncTextFill(e){if(e?.type==='text'&&(e.fillType||'solid')==='solid')e.fill=e.textColor||'#000000'}
function currentPickerKey(){const p=$('#fillPopover');return p.dataset.key==='fill'&&active()?.fillType==='gradient'?'gradientStop':p.dataset.key}
function pickerAlphaKey(){const k=$('#fillPopover').dataset.key;return k==='stroke'?'strokeOpacity':'fillOpacity'}
function cpCurrentHex(){if(currentPickerKey()==='gradientStop')return getGradientStop(pickerGradientStops(active())).color;return normalizeHex(targetFillValue(currentPickerKey()))||'#ffffff'}
function pickerRangeFill(){return !!app.wysiwyg&&['fill','textColor'].includes(currentPickerKey())&&(active()?.fillType||'solid')==='solid';}
function pickerRangeAlpha(){return pickerRangeFill()||!!app.wysiwyg&&currentPickerKey()==='stroke';}
function cpCurrentAlpha(){if(currentPickerKey()==='_listMarker')return listPanelState()?.opacity??100;if(currentPickerKey()==='_underline'){if(!underlinePanel)return 100;const state=underlineState(underlinePanel);return state.opacity==='mixed'?'mixed':state.inkOpacity;}if(pickerRangeAlpha()&&inlineStyleRange()){const c=inlineStyleRange(),values=richTextSpans(active()).filter(p=>p.start<c.end&&p.end>c.start).map(p=>p.style[pickerAlphaKey()]);return values.every(v=>v===values[0])?values[0]:'mixed';}if($('#fillPopover').dataset.key==='_effect')return 100;if($('#fillPopover').dataset.key==='_ink')return app.inkSettings.alpha;if($('#fillPopover').dataset.key==='_docBackground')return app.doc.backgroundAlpha??100;if(currentPickerKey()==='gradientStop')return getGradientStop(pickerGradientStops(active())).alpha;const k=pickerAlphaKey();return Number((active()||picked()[0])?.[k]??100)}
function updatePickerColor(hex,final=false){hex=normalizeHex(hex);if(!hex)return;const k=currentPickerKey(),e=active();
 if(k==='_listMarker'){if(!$('#fillPopover').classList.contains('hidden'))changeParagraphList(listPanel,{listMarkerColor:hex},final);return}
 if(k==='_underline'){if(!$('#fillPopover').classList.contains('hidden'))changeUnderline('color',hex,final);return}
 if(['fill','textColor','stroke'].includes(k)&&styleInlineSelection(k==='stroke'?'stroke':'textColor',hex,final))return;
 if(app.wysiwyg&&!fallbackInlineWysiwyg('Цвет слоя'))return;
 if(k==='_effect'){const p=$('#fillPopover'),field=p.dataset.effectField||'color';
  const {e,effect,legacyKey}=effectColorBinding(p.dataset.effectType,field,p.dataset.effectId);
  if(effect)fxModify(effect.id,fx=>fx[field]=hex,final);
  else if(e&&legacyKey){e[legacyKey]=hex;if(final)commit();else{paint();saveSoon()}}
  else return;
  refreshPickerVisual(false);refreshColorRowOnly();syncEffectColorSwatches();return}
 if(k==='_ink'){app.inkSettings.color=hex;inkRefreshColor();inkPersist();return}
 if(k==='gradientStop'){getGradientStop(editPickerGradientStops(e)).color=hex;if(final)commit();else{paint();saveSoon()}}
 else if(k==='fill'&&e?.type==='text'&&(e.fillType||'solid')==='solid'){e.textColor=hex;e.fill=hex;if(app.selectedIds.length>1)for(const t of picked())if(t.type==='text'){t.fill=hex;t.textColor=hex}if(final)commit();else{paint();saveSoon()}}
 else if(k==='_docBackground')changeProperty(k,hex,final);
 else if(['fill','stroke','textColor','rasterFillColor','mobileBackgroundColor'].includes(k)){if(app.selectedIds.length>1){for(const o of picked()){o[k]=hex;if(k==='stroke'&&o.type==='text')restoreTextRuns(o,applyTextStyle(o,0,o.text.length,{stroke:null}).textRuns);}if(final)commit();else{paint();saveSoon()}}else changeProperty(k,hex,final)}
 if(!final)refreshColorRowOnly();else refreshInspector();
}
function updatePickerAlpha(alpha,final=false){if(String(alpha).trim()===''||!Number.isFinite(Number(alpha))){if(final&&currentPickerKey()==='_underline')cancelUnderlinePreview();
 if(final&&currentPickerKey()==='_listMarker')cancelListPreview();
 return;}if(currentPickerKey()==='_listMarker'){
 if(!$('#fillPopover').classList.contains('hidden'))changeParagraphList(listPanel,{listMarkerOpacity:clamp(Number(alpha),0,100)},final);
 return;}if(currentPickerKey()==='_underline'){if(!$('#fillPopover').classList.contains('hidden'))changeUnderline('opacity',clamp(Number(alpha),0,100),final);return;}if(pickerRangeAlpha()){styleInlineSelection(pickerAlphaKey(),clamp(Number(alpha),0,100),final);return;}if(app.wysiwyg&&!fallbackInlineWysiwyg('Непрозрачность'))return;const e=active()||(app.selectedIds.length>1?picked()[0]:null);const val=clamp(Number(alpha),0,100);if($('#fillPopover').dataset.key==='_effect')return;if($('#fillPopover').dataset.key==='_ink'){app.inkSettings.alpha=val;inkRefreshColor();inkPersist();return}if($('#fillPopover').dataset.key==='_docBackground'){app.doc.backgroundAlpha=val;if(final)commit();else{paint();saveSoon()}return}if(!e)return;
 if(currentPickerKey()==='gradientStop'){getGradientStop(editPickerGradientStops(e)).alpha=val;if(final)commit();else{paint();saveSoon()}}
 else{const k=pickerAlphaKey();if(app.selectedIds.length>1){for(const p of picked())p[k]=val;if(final)commit();else{paint();saveSoon()}}else changeProperty(k,val,final)}
 if(final)refreshInspector();
}
function syncEffectColorSwatches(){
 const p=$('#fillPopover');if(p.dataset.key!=='_effect')return;
 const id=p.dataset.effectId,field=p.dataset.effectField||'color',color=cpCurrentHex();
 for(const el of document.querySelectorAll('#inspector input[data-fx-field][data-fx-key],#fxPopover input[data-fx-field][data-fx-key]'))if(el.dataset.fxField===id&&el.dataset.fxKey===field){el.value=color;const btn=el.parentElement?.querySelector('[data-unified-color]');if(btn)btn.style.backgroundColor=color;}
 for(const el of document.querySelectorAll('#inspector [data-fx-color-id],#inspector [data-effect-color],#inspector [data-fx-color]')){
  if(el.dataset.fxColorId===id||el.dataset.effectColor===field||el.dataset.fxColor===field){
   const sw=el.querySelector('.fill-preview,.fx-color-preview,.color-swatch')||el;
   if(sw instanceof HTMLElement)sw.style.backgroundColor=color;
  }
 }
}
function refreshColorRowOnly(){const b=$('#inspector [data-fill-open="'+$('#fillPopover').dataset.key+'"]');if(!b)return;const prev=b.querySelector('.fill-preview'),val=b.querySelector('.fill-value'),col=cpCurrentHex();if(prev)prev.style.background=col;if(val)val.textContent=col.toUpperCase();syncEffectColorSwatches()}
function renderPickerChannels(){
 const p=$('#fillPopover'),fmt=p.dataset.format||'HEX',vals=cpFormatValues(cpCurrentHex(),fmt),wrap=p.querySelector('#cpChannels');
 if(!wrap)return;
 if(scopedInkPicker(p.dataset.key)&&wrap.dataset.format===fmt){
  vals.forEach((v,i)=>{const input=wrap.children[i];if(input.value!==String(v))input.value=v;});
  return;
 }
 wrap.dataset.format=fmt;
 wrap.classList.toggle('single',vals.length===1);
 wrap.innerHTML=vals.map((v,i)=>`<input data-cp-part="${i}" aria-label="${fmt} ${i+1}" value="${String(v).replaceAll('"','&quot;')}" spellcheck="false">`).join('');
}
function refreshPickerVisual(updateChannels=true){const p=$('#fillPopover');if(p.classList.contains('hidden'))return;const col=cpCurrentHex(),[h,s,v]=rgbHSV(...hexRgb(col)),square=p.querySelector('#cpSquare'),pt=p.querySelector('#cpPoint');if(square){square.style.backgroundColor=`hsl(${h},100%,50%)`;pt.style.left=s+'%';pt.style.top=(100-v)+'%'}
 const hue=p.querySelector('#cpHue');if(hue)hue.value=h;
 const alphaValue=cpCurrentAlpha();
 const alpha=p.querySelector('#cpAlpha');if(alpha){alpha.disabled=false;alpha.value=alphaValue==='mixed'?(scopedInkPicker(currentPickerKey())?50:inlineSelectionStyle()[pickerAlphaKey()]):alphaValue;alpha.setAttribute('aria-valuetext',alphaValue==='mixed'?'Mixed':String(alphaValue));alpha.style.backgroundImage=`linear-gradient(to right,transparent,${col}),repeating-conic-gradient(#999 0 25%,#555 0 50%)`;alpha.style.backgroundSize='auto,12px 12px'}
 const aInput=p.querySelector('#cpAlphaInput');if(aInput){aInput.disabled=false;aInput.placeholder=alphaValue==='mixed'?'Mixed':'';if(updateChannels||document.activeElement!==aInput)aInput.value=alphaValue==='mixed'?'':Math.round(alphaValue);}
 if(updateChannels)renderPickerChannels();syncEffectColorSwatches();if(active()?.fillType==='gradient')paint();
 if(currentPickerKey()==='gradientStop'){
  const e=active(),stops=pickerGradientStops(e),selected=getGradientStop(stops);
  const preview=p.querySelector('.cp-gradient-paint');
  if(preview)preview.style.background=gradientCSS(e);
  for(const button of p.querySelectorAll('[data-gstop]')){
   const stop=stops.find(stop=>stop.id===button.dataset.gstop);
   if(!stop)continue;
   button.style.left=stop.pos+'%';
   button.style.setProperty('--stop',hexAlpha(stop.color,stop.alpha));
   button.classList.toggle('active',stop===selected);
  }
  for(const row of p.querySelectorAll('[data-stop-row]')){
   const stop=stops.find(stop=>stop.id===row.dataset.stopRow);
   if(!stop)continue;
   row.classList.toggle('active',stop===selected);
   const swatch=row.querySelector('.stop-swatch');
   if(swatch)swatch.style.background=hexAlpha(stop.color,stop.alpha);
   const alphaInput=row.querySelector('[data-stop-alpha]');
   if(alphaInput&&document.activeElement!==alphaInput)alphaInput.value=Math.round(stop.alpha);
   const hexInput=row.querySelector('[data-stop-hex]');
   if(hexInput&&document.activeElement!==hexInput)hexInput.value=stop.color.toUpperCase();
  }
 }
}
function fillPreviewMode(k){const e=active();return k!=='fill'?'solid':e?.fillType||'solid'}
function repositionFillPopover(){const p=$('#fillPopover');if(p.classList.contains('hidden'))return;
 if(positionDesktopFill())return;
 if(p.dataset.key==='_underline'){if(underlinePanel){const r=underlinePanelNode.getBoundingClientRect();positionInspectorSurface(p,r,r.top);}return;}
 if(p.dataset.key==='_listMarker'){if(listPanel){const r=listPanelNode.getBoundingClientRect();positionInspectorSurface(p,r,r.top);}return;}
 if(fxColorAnchor){positionEffectColorPopover();return}const anchor=$('#inspector [data-fill-open="'+p.dataset.key+'"]');const y=anchor?.getBoundingClientRect()?.top??220;
 p.style.top=Math.max(54,Math.min(y,innerHeight-p.offsetHeight-12))+'px';
}
function renderFillPopover(){const p=$('#fillPopover'),key=p.dataset.key,e=active(),type=fillPreviewMode(key);
 const {savedColors,usedColors}=pickerPaletteColors();
 const managing=p.dataset.paletteEdit==='1';
 const paletteSwatch=(color,saved)=>saved&&managing
  ? `<button type="button" data-cp-remove="${color}" class="cp-swatch-remove" aria-label="Цвет ${color}: нажмите, чтобы удалить; перетащите, чтобы изменить порядок" title="Перетащить для сортировки · нажать для удаления · Shift+←/→ для перемещения" style="background:${color}"><span aria-hidden="true">×</span></button>`
  : `<button type="button" data-fill-palette="${color}" aria-label="Выбрать цвет ${color}" title="${color}" style="background:${color}"></button>`;
 const labels={_underline:'Цвет подчёркивания',_listMarker:listPanel?.mode==='ordered'?'Цвет номера':'Цвет маркера',_effect:'Цвет эффекта',_ink:'Цвет кисти / карандаша',_docBackground:'Фон холста',stroke:'Обводка',fill:'Заливка',textColor:'Цвет текста'};
 const stopPicker=type==='gradient'&&key==='fill'?gradientStopsUI(e):'';
 p.classList.toggle('cp-gradient-active',type==='gradient');p.innerHTML=`<div class="popover-head"><strong>${labels[key]||'Заливка'}</strong><button data-fill-close aria-label="Закрыть">✕</button></div><div class="cp-body">
 ${key==='stroke'||key==='_docBackground'||key==='_ink'||key==='_effect'||scopedInkPicker(key)?'':`<div class="fill-tabs">${[['solid','Цвет'],['gradient','Градиент'],['image','Фото'],['none','Без заливки']].map(([k,t])=>`<button data-fill-mode="${k}" class="${k===type?'active':''}">${t}</button>`).join('')}</div>`}
 ${stopPicker}
 ${type==='image'?`<div class="picker-box">${e&&e.fillType==='image'?imageModeControls(e):''}<button data-fill-image class="btn btn-primary">${uiIcon('image')} ${e?.imageSrc?'Заменить фото':'Выбрать фото'}</button></div><p class="cp-picker-help">Заменённое изображение автоматически вписывается целиком (Fit). Ручная кадрировка не удаляет исходное фото.</p>`:type==='none'?`<p class="cp-picker-help">Заливка отключена. Обводка остаётся видимой.</p>`:
 `<div id="cpSquare" class="cp-square" role="slider" aria-label="Насыщенность и яркость" tabindex="0"><span id="cpPoint" class="cp-point"></span></div>
 <div class="cp-slider-row">${scopedInkPicker(key)?'':`<button class="cp-eyedropper" title="Пипетка: взять цвет с холста" data-cp-eyedrop>${uiIcon('pipette')}</button>`}<div class="cp-sliders"><input id="cpHue" class="cp-hue" type="range" min="0" max="360" step="1" aria-label="Цветовой тон"><input id="cpAlpha" class="cp-alpha" type="range" min="0" max="100" step="1" aria-label="Непрозрачность"></div></div>
 <div class="cp-channels"><select id="cpFormat" aria-label="Цветовая модель">${['HEX','RGB','CSS','HSL','HSB'].map(v=>`<option ${v===p.dataset.format?'selected':''}>${v}</option>`).join('')}</select><div id="cpChannels" class="cp-channel-values"></div><label class="cp-opacity"><input id="cpAlphaInput" type="number" min="0" max="100" aria-label="Прозрачность в процентах">%</label></div>
 `}
 </div><div class="cp-palette"><div class="cp-palette-head"><span>Цвета проекта</span>${scopedInkPicker(key)?'':`<div class="cp-palette-actions"><button type="button" data-cp-manage class="cp-plus cp-manage ${managing?'active':''}" aria-label="${managing?'Завершить редактирование цветов':'Редактировать сохранённые цвета'}" aria-pressed="${managing}" title="${managing?'Готово':'Редактировать сохранённые цвета'}">${managing?'✓':uiIcon('edit')}</button><button type="button" data-cp-add class="cp-plus" title="Сохранить свой цвет" aria-label="Сохранить цвет в палитру">+</button></div>`}</div>${scopedInkPicker(key)?'':`<div class="cp-add-row"><input data-cp-savehex aria-label="HEX для добавления в палитру" value="${cpCurrentHex().toUpperCase()}"><span>HEX</span></div>`}
 <div class="cp-palette-caption">Сохранённые цвета</div><div class="cp-palette-grid cp-palette-saved">${savedColors.map(c=>paletteSwatch(c,true)).join('')||'<span class="cp-palette-empty">Пока нет сохранённых цветов</span>'}</div>
 ${usedColors.length?`<div class="cp-palette-caption cp-palette-used-caption">Цвета на карточке</div><div class="cp-palette-grid cp-palette-used">${usedColors.map(c=>paletteSwatch(c,false)).join('')}</div>`:''}</div>`;
 refreshPickerVisual();requestAnimationFrame(repositionFillPopover);
}
function setFillMode(mode){if(mode==='gradient'&&active()?.fillType==='gradient')return;if(app.wysiwyg&&!fallbackInlineWysiwyg('Тип заливки'))return;const e=active(),p=$('#fillPopover');if(!e)return;const previous=e.fillType;if(e.type==='text'&&e.fillType==='solid'&&mode!=='solid')e.fill=e.textColor||'#000000';
 e.fillType=mode;if(mode==='gradient'&&previous!=='gradient'&&!e.gradientStart){e.gradientStart={x:.5,y:.03};e.gradientEnd={x:.5,y:.97}}if(mode==='solid'&&e.type==='text'){e.textColor=normalizeHex(e.fill)||e.textColor||'#000000';e.fill=e.textColor}
 if(mode==='image'&&!e.imageSrc){app.pendingImage={kind:'fill',id:e.id};$('#imageInput').click()}
 if(mode==='gradient'){gradientGeometry(e);gradientStops(e);p.dataset.stopId=gradientStops(e)[0].id}commit();refreshInspector();renderFillPopover();paint();}
function cpParseChannels(){const p=$('#fillPopover'),format=p.dataset.format||'HEX',inputs=[...p.querySelectorAll('[data-cp-part]')].map(el=>el.value.trim());
 if(format==='HEX')return normalizeHex(inputs[0]);if(format==='CSS'){
 const raw=inputs[0];const direct=normalizeHex(raw);if(direct)return direct;
 const nums=raw.match(/rgba?\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)/i);
 if(nums)return rgbHex(+nums[1],+nums[2],+nums[3]);const temp=document.createElement('span');temp.style.color=raw;if(!temp.style.color)return null;document.body.appendChild(temp);const norm=getComputedStyle(temp).color;temp.remove();const match=norm.match(/\d+/g);return match?.length>=3?rgbHex(...match.slice(0,3).map(Number)):null;
 }
 if(inputs.length!==3||inputs.some(v=>!Number.isFinite(Number(v))))return null;const n=inputs.map(Number);return format==='RGB'?rgbHex(...n):format==='HSL'?rgbHex(...hslRGB(...n)):rgbHex(...hsvRGB(...n));}
function cpLiveColor(hex,final){updatePickerColor(hex,final);refreshPickerVisual(false);const save=$('#fillPopover [data-cp-savehex]');if(save)save.value=cpCurrentHex().toUpperCase()}

// v0.7 gradient stop editor: pointer drag for any number of stops, plus input position/alpha/hex.
let gradientBarDrag=null;
function pickGradientStop(id){const e=active(),p=$('#fillPopover');if(!e||e.fillType!=='gradient')return;p.dataset.stopId=id;refreshPickerVisual();const save=p.querySelector('[data-cp-savehex]');if(save)save.value=cpCurrentHex().toUpperCase();}
function changeGradientStop(id,key,val,final=true){
 const e=active();if(!e)return false;
 const value=key==='color'?normalizeHex(val):clamp(Number(val)||0,0,100);
 const stops=pickerGradientStops(e),stop=stops.find(stop=>stop.id===id);
 if(!stop||value===null||stop[key]===value)return false;
 stop[key]=value;
 e.gradientStops=key==='pos'?stops.sort((a,b)=>a.pos-b.pos):stops;
 if(final){commit();renderFillPopover()}else{paint();refreshPickerVisual(false);saveSoon()}
 return true;
}
$('#fillPopover').addEventListener('pointerdown',ev=>{
 const p=$('#fillPopover'),bar=ev.target.closest('#cpGradientPreview');if(!bar||ev.button!==0)return;
 const e=active();if(!e||e.fillType!=='gradient')return;
 ev.preventDefault();const rect=bar.getBoundingClientRect(),pos=clamp((ev.clientX-rect.left)/Math.max(rect.width,1)*100,0,100);
 const id=ev.target.closest('[data-gstop]')?.dataset.gstop;
 const existing=pickerGradientStops(e).find(stop=>stop.id===id);
 let stop=existing;
 if(!stop){editPickerGradientStops(e);stop=addGradientStop(e,pos);renderFillPopover()}
 p.dataset.stopId=stop.id;gradientBarDrag={pointerId:ev.pointerId,id:stop.id,changed:!existing};
 p.setPointerCapture(ev.pointerId);refreshPickerVisual();paint();
});
$('#fillPopover').addEventListener('pointermove',ev=>{
 if(!gradientBarDrag||ev.pointerId!==gradientBarDrag.pointerId)return;
 const p=$('#fillPopover'),bar=p.querySelector('#cpGradientPreview'),rect=bar?.getBoundingClientRect();if(!rect)return;
 if(changeGradientStop(gradientBarDrag.id,'pos',clamp((ev.clientX-rect.left)/Math.max(1,rect.width)*100,0,100),false))gradientBarDrag.changed=true;
 const pos=p.querySelector(`[data-stop-position="${gradientBarDrag.id}"]`);if(pos)pos.value=Math.round(getGradientStop(pickerGradientStops(active())).pos);
});
function finishGradientBarDrag(ev){if(!gradientBarDrag||ev.pointerId!==gradientBarDrag.pointerId)return;const {changed}=gradientBarDrag;gradientBarDrag=null;if(changed){commit();renderFillPopover()}}
$('#fillPopover').addEventListener('pointerup',finishGradientBarDrag);
$('#fillPopover').addEventListener('pointercancel',finishGradientBarDrag);
$('#fillPopover').addEventListener('click',ev=>{
 const p=$('#fillPopover'),e=active();if(!e||e.fillType!=='gradient')return;
 if(ev.target.closest('[data-gstop-add]')){editPickerGradientStops(e);const st=addGradientStop(e,50);p.dataset.stopId=st.id;commit();renderFillPopover();paint();return}
 const del=ev.target.closest('[data-gstop-remove]');if(del){const stops=pickerGradientStops(e);if(stops.length<=2){toast('Минимум две точки');return}e.gradientStops=stops.filter(st=>st.id!==del.dataset.gstopRemove);p.dataset.stopId=e.gradientStops[0].id;commit();renderFillPopover();paint();return}
 const row=ev.target.closest('[data-stop-row]');if(row&&!ev.target.closest('input'))pickGradientStop(row.dataset.stopRow);
});
$('#fillPopover').addEventListener('change',ev=>{
 const el=ev.target,e=active(),p=$('#fillPopover');if(!e)return;
 if(el.id==='cpGradientMode'){e.gradientMode=el.value==='radial'?'radial':'linear';if(e.gradientMode==='radial'&&!e.gradientRadialInitialized){e.gradientStart={x:.5,y:.5};e.gradientEnd={x:.8,y:.5};e.gradientRadialInitialized=true}commit();renderFillPopover();refreshInspector();return}
 for(const [attr,key] of [['data-stop-position','pos'],['data-stop-hex','color'],['data-stop-alpha','alpha']])if(el.hasAttribute(attr)){
  const id=el.getAttribute(attr);if(key==='color'&&!normalizeHex(el.value)){toast('Некорректный HEX');renderFillPopover();return}changeGradientStop(id,key,el.value,true);return;
 }
});

// Palette ordering is a document-level change, just like adding/removing a color.
// Pointer capture works for mouse, pen and touch; the actual order changes only
// on release, so an abandoned drag cannot leave a half-mutated palette.
let paletteSwatchDrag=null, suppressPaletteSwatchClick=false;
function savedPaletteColors(){return [...new Set((app.doc?.palette||[]).map(normalizeHex).filter(Boolean))]}
function pickerPaletteColors(showSavedInProject=false){
 const savedColors=savedPaletteColors().slice(0,40);
 const colors=[app.doc.background,...app.doc.elements.flatMap(e=>[e.fill,e.fill2,e.stroke,e.textColor])];
 const usedColors=[...new Set(colors.map(normalizeHex).filter(Boolean))]
  .filter(color=>showSavedInProject||!savedColors.includes(color)).slice(0,showSavedInProject?40:40-savedColors.length);
 return {savedColors,usedColors};
}
function reorderSavedPalette(color,target,after){
 const colors=savedPaletteColors(),from=colors.indexOf(color),to=colors.indexOf(target);
 if(from<0||to<0||from===to)return false;
 let insert=to+(after?1:0);colors.splice(from,1);
 if(from<insert)insert--;
 colors.splice(insert,0,color);
 if(colors.join('|')===savedPaletteColors().join('|'))return false;
 app.doc.palette=colors;commit('Порядок сохранённых цветов');renderFillPopover();return true;
}
function clearPaletteDrag(){
 const drag=paletteSwatchDrag;paletteSwatchDrag=null;
 if(!drag)return;
 drag.source.style.transform='';drag.source.classList.remove('cp-swatch-dragging');
 for(const node of $('#fillPopover').querySelectorAll('.cp-swatch-drop-before,.cp-swatch-drop-after'))
  node.classList.remove('cp-swatch-drop-before','cp-swatch-drop-after');
 try{if(drag.source.hasPointerCapture(drag.pointerId))drag.source.releasePointerCapture(drag.pointerId)}catch{}
}
$('#fillPopover').addEventListener('pointerdown',ev=>{
 const source=ev.target.closest('.cp-palette-saved [data-cp-remove]');
 if(!source||ev.button!==0||$('#fillPopover').dataset.paletteEdit!=='1'||!app.doc||app.wysiwyg)return;
 paletteSwatchDrag={source,color:source.dataset.cpRemove,pointerId:ev.pointerId,x:ev.clientX,y:ev.clientY,dragging:false,target:null,after:false};
 try{source.setPointerCapture(ev.pointerId)}catch{paletteSwatchDrag=null}
});
$('#fillPopover').addEventListener('pointermove',ev=>{
 const drag=paletteSwatchDrag;if(!drag||ev.pointerId!==drag.pointerId)return;
 const dx=ev.clientX-drag.x,dy=ev.clientY-drag.y;
 if(!drag.dragging&&Math.hypot(dx,dy)<6)return;
 if(!drag.dragging){drag.dragging=true;drag.source.classList.add('cp-swatch-dragging')}
 drag.source.style.transform=`translate(${dx}px,${dy}px)`;
 const target=document.elementFromPoint(ev.clientX,ev.clientY)?.closest('.cp-palette-saved [data-cp-remove]');
 const after=!!target&&ev.clientX>=target.getBoundingClientRect().left+target.getBoundingClientRect().width/2;
 for(const node of $('#fillPopover').querySelectorAll('.cp-swatch-drop-before,.cp-swatch-drop-after'))
  node.classList.remove('cp-swatch-drop-before','cp-swatch-drop-after');
 drag.target=target&&target!==drag.source?target.dataset.cpRemove:null;drag.after=after;
 if(drag.target)target.classList.add(after?'cp-swatch-drop-after':'cp-swatch-drop-before');
 ev.preventDefault();
});
function finishPaletteSwatchDrag(ev){
 const drag=paletteSwatchDrag;if(!drag||ev.pointerId!==drag.pointerId)return;
 const {dragging,color,target,after}=drag;
 if(dragging){suppressPaletteSwatchClick=true;setTimeout(()=>{suppressPaletteSwatchClick=false},0);}
 clearPaletteDrag();
 if(ev.type==='pointerup'&&dragging&&target)reorderSavedPalette(color,target,after);
}
$('#fillPopover').addEventListener('pointerup',finishPaletteSwatchDrag);
$('#fillPopover').addEventListener('pointercancel',finishPaletteSwatchDrag);
$('#fillPopover').addEventListener('click',ev=>{
 if(!suppressPaletteSwatchClick||!ev.target.closest('[data-cp-remove]'))return;
 suppressPaletteSwatchClick=false;ev.preventDefault();ev.stopImmediatePropagation();
},true);
$('#fillPopover').addEventListener('keydown',ev=>{
 const source=ev.target.closest('.cp-palette-saved [data-cp-remove]');
 if(!source||!ev.shiftKey||ev.ctrlKey||ev.altKey||!['ArrowLeft','ArrowRight'].includes(ev.key))return;
 ev.preventDefault();ev.stopPropagation();
 const colors=savedPaletteColors(),index=colors.indexOf(source.dataset.cpRemove),next=index+(ev.key==='ArrowLeft'?-1:1);
 if(next<0||next>=colors.length)return;
 const nextColor=colors[next];
 if(reorderSavedPalette(source.dataset.cpRemove,nextColor,ev.key==='ArrowRight'))
  $('#fillPopover').querySelector(`.cp-palette-saved [data-cp-remove="${source.dataset.cpRemove}"]`)?.focus();
});

$('#fillPopover').addEventListener('click',async ev=>{
 const p=$('#fillPopover'),b=ev.target.closest('[data-fill-mode],[data-fill-close],[data-fill-image],[data-cp-eyedrop],[data-fill-palette],[data-cp-add],[data-cp-manage],[data-cp-remove]');if(!b)return;
 if(b.hasAttribute('data-fill-close')){const key=p.dataset.key;closeFillPopover(true);if(key==='_underline')underlinePanelNode.querySelector('[data-underline-color]').focus({preventScroll:true});else if(key==='_listMarker')listColorButton.focus({preventScroll:true});else resumeInlineTextFromButton();return}
 if(b.hasAttribute('data-fill-mode')){setFillMode(b.dataset.fillMode);return}
 if(b.hasAttribute('data-cp-manage')){p.dataset.paletteEdit=p.dataset.paletteEdit==='1'?'0':'1';renderFillPopover();return}
 if((b.hasAttribute('data-fill-image')||b.hasAttribute('data-cp-add')||b.hasAttribute('data-cp-remove'))&&app.wysiwyg&&!fallbackInlineWysiwyg('Действие палитры'))return;
 if(b.hasAttribute('data-fill-image')){app.pendingImage={kind:'fill',id:active()?.id};$('#imageInput').click();return}
 if(b.hasAttribute('data-fill-palette')){cpLiveColor(b.dataset.fillPalette,true);refreshPickerVisual();if(!scopedInkPicker(p.dataset.key))resumeInlineTextFromButton();return}
 if(b.hasAttribute('data-cp-remove')){const color=normalizeHex(b.dataset.cpRemove),palette=app.doc.palette||[];
  if(!color||!palette.some(v=>normalizeHex(v)===color))return;
  app.doc.palette=palette.filter(v=>normalizeHex(v)!==color);commit('Удаление сохранённого цвета');renderFillPopover();toast('Цвет удалён из сохранённых');return}
 if(b.hasAttribute('data-cp-add')){const color=normalizeHex(p.querySelector('[data-cp-savehex]')?.value);if(!color){toast('Введите HEX, например #B08CFF');return}app.doc.palette??=[];if(!app.doc.palette.some(v=>normalizeHex(v)===color)){app.doc.palette.push(color);commit('Добавление сохранённого цвета')}renderFillPopover();toast('Цвет сохранён в палитре');return}
 if(b.hasAttribute('data-cp-eyedrop')){if('EyeDropper'in window&&window.isSecureContext){try{const result=await new EyeDropper().open();cpLiveColor(result.sRGBHex,true);refreshPickerVisual();return}catch{}}
 app.pipetteArmed=true;$('#stageScroller').classList.add('pipette-mode');toast('Пипетка: щёлкни по цвету на карточке');}
});
const pickerSliders=key=>[`[data-key="${key}"] #cpAlpha`,`[data-key="${key}"] #cpHue`].join(',');
const underlinePickerSliderCanceled=previewSliderEvents($('#fillPopover'),pickerSliders('_underline'),()=>underlinePanel,cancelUnderlineGesture);
const listPickerSliderCanceled=previewSliderEvents($('#fillPopover'),pickerSliders('_listMarker'),()=>listPanel,cancelListPreview);
const pickerSliderCanceled=field=>scopedInkPicker(currentPickerKey())&&
 (currentPickerKey()==='_underline'?underlinePickerSliderCanceled(field):listPickerSliderCanceled(field));
$('#fillPopover').addEventListener('keydown',ev=>{
 if(!scopedInkPicker(currentPickerKey())||ev.key!=='Enter')return;
 const field=ev.target;
 if(field.id==='cpAlphaInput'||field.hasAttribute('data-cp-part')){
  ev.preventDefault();field.dispatchEvent(new Event('change',{bubbles:true}));
 }
});
$('#fillPopover').addEventListener('keydown',ev=>{const field=ev.target;if(field.id==='cpAlphaInput'&&field.value===''&&pickerRangeAlpha()&&inlineStyleRange()&&['ArrowUp','ArrowDown'].includes(ev.key)){ev.preventDefault();field.value=clamp(inlineSelectionStyle()[pickerAlphaKey()]+(ev.key==='ArrowUp'?1:-1),0,100);field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));}});
$('#fillPopover').addEventListener('change',ev=>{const el=ev.target,p=$('#fillPopover');if(pickerSliderCanceled(el))return;if(el.dataset.key==='imageFit'){changeProperty('imageFit',el.value,true);refreshInspector();renderFillPopover();return;}if(el.id==='cpFormat'){p.dataset.format=el.value;renderPickerChannels()}else if(el.hasAttribute('data-cp-part')){const hex=cpParseChannels();if(hex){cpLiveColor(hex,true);refreshPickerVisual()}else{if(scopedInkPicker(currentPickerKey())){if(currentPickerKey()==='_underline')cancelUnderlineGesture();else cancelListPreview();refreshPickerVisual();}toast('Некорректное значение цвета')}}else if(el.id==='cpHue'||el.id==='cpAlpha'||el.id==='cpAlphaInput'){if(el.id==='cpHue')updatePickerColor(rgbHex(...hsvRGB(+el.value,rgbHSV(...hexRgb(cpCurrentHex()))[1],rgbHSV(...hexRgb(cpCurrentHex()))[2])),true);else updatePickerAlpha(el.value,true);refreshPickerVisual()}else if(el.dataset.key){handleInspectorChange(ev,true)}});
$('#fillPopover').addEventListener('input',ev=>{const el=ev.target;if(pickerSliderCanceled(el))return;if(el.hasAttribute('data-cp-part')&&(app.wysiwyg||scopedInkPicker(currentPickerKey()))){const hex=cpParseChannels();if(hex)cpLiveColor(hex,false)}else if(el.id==='cpHue'){const hsv=rgbHSV(...hexRgb(cpCurrentHex()));cpLiveColor(rgbHex(...hsvRGB(+el.value,hsv[1],hsv[2])),false)}else if(el.id==='cpAlpha'||el.id==='cpAlphaInput'){updatePickerAlpha(el.value,false);const a=$('#fillPopover #cpAlpha');if(a&&el!==a)a.value=el.value;const v=$('#fillPopover #cpAlphaInput');if(v&&el!==v)v.value=el.value;refreshPickerVisual(false)}else if(el.dataset.key)handleInspectorChange(ev,false)});
$('#fillPopover').addEventListener('click',ev=>{const action=ev.target.closest('[data-action]')?.dataset.action;if(!action)return;ev.preventDefault();ev.stopPropagation();if(action==='toggleCrop'){closeFillPopover();enterCrop()}else if(action==='image'){app.pendingImage={kind:'fill',id:active()?.id};$('#imageInput').click()}});
// The saturation-value square is intentionally NOT an <input type=color>: Firefox never opens a native dialog.
$('#fillPopover').addEventListener('pointerdown',ev=>{const square=ev.target.closest('#cpSquare');if(!square||ev.button!==0)return;ev.preventDefault();square.setPointerCapture(ev.pointerId);
 const picker=ev.currentTarget,fillOwner=picker._uiOwner,key=currentPickerKey(),scoped=scopedInkPicker(key);
 const getOwner=()=>key==='_listMarker'?listPanel:underlinePanel;
 const owner=getOwner(),epoch=owner?.gestureEpoch;
 const valid=()=>square.isConnected&&!picker.classList.contains('hidden')&&picker._uiOwner===fillOwner&&
  desktopFillOwnerValid()&&key===currentPickerKey()&&(!scoped||owner&&owner===getOwner()&&epoch===owner.gestureEpoch);
 const move=event=>{if(event.pointerId!==ev.pointerId||!valid())return;const bounds=square.getBoundingClientRect(),s=clamp((event.clientX-bounds.left)/bounds.width*100,0,100),v=100-clamp((event.clientY-bounds.top)/bounds.height*100,0,100),h=rgbHSV(...hexRgb(cpCurrentHex()))[0];cpLiveColor(rgbHex(...hsvRGB(h,s,v)),false);renderPickerChannels()};move(ev);
 function up(event){
  if(event.pointerId!==ev.pointerId)return;
  square.removeEventListener('pointermove',move);
  for(const type of ['pointerup','pointercancel','lostpointercapture'])square.removeEventListener(type,up);
  if(!valid())return;
  if(scoped&&event.type!=='pointerup'){if(key==='_underline')cancelUnderlineGesture();else cancelListPreview();refreshPickerVisual();return;}
  updatePickerColor(cpCurrentHex(),true);
 }
 square.addEventListener('pointermove',move);
 for(const type of ['pointerup','pointercancel','lostpointercapture'])square.addEventListener(type,up);

});
// Built-in pipette fallback also works in Firefox with file:// URLs; samples a rendered project pixel.
canvas.addEventListener('pointerdown',ev=>{if(!app.pipetteArmed)return;ev.preventDefault();ev.stopImmediatePropagation();const pos=clientDocPoint(ev),sample=document.createElement('canvas');sample.width=1;sample.height=1;const c=sample.getContext('2d',{willReadFrequently:true});c.translate(-Math.floor(pos.x),-Math.floor(pos.y));paintDocument(c,app.doc,false);try{const rgba=c.getImageData(0,0,1,1).data;cpLiveColor(rgbHex(rgba[0],rgba[1],rgba[2]),true);refreshPickerVisual()}catch{toast('Не удалось получить пиксель')}app.pipetteArmed=false;$('#stageScroller').classList.remove('pipette-mode')},true);
document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('#shapeTray,#dockShapes')){$('#shapeTray').classList.add('hidden');$('#dockShapes').setAttribute('aria-expanded','false')}if(!app.pipetteArmed&&!ev.target.closest('#fillPopover,[data-fill-open],[data-underline-color],[data-underline-opacity],[data-list-color],#inkColorTrigger')&&!(selectedGradientVisible()&&ev.target.closest('#canvas,#canvasHost,#stageScroller')))closeFillPopover()},true);

// v0.20: unified stage with several artboards and docked slide navigation.
const ARTBOARD_GAP=105, ARTBOARD_MARGIN=74;
const seriesBoards=new Map(),seriesPreviewVisibility=new WeakMap(),visibleSeriesPreviews=new Set();
let seriesPreviewDocument,seriesLayout=[],seriesPreviewFrame;
const seriesPreviewObserver=new IntersectionObserver(changes=>{
 for(const change of changes){
  const job=seriesPreviewVisibility.get(change.target);if(!job)continue;
  if(change.isIntersecting)visibleSeriesPreviews.add(job);
  else{
   visibleSeriesPreviews.delete(job);
   if(job.kind==='board')releaseSeriesCanvas(job.target.querySelector('canvas'));
  }
 }
 scheduleSeriesPreviews();
});
function releaseSeriesCanvas(surface){
 if(!surface)return;
 surface.width=surface.height=0;
 surface.remove();
}
function resetSeriesPreviews(){
 seriesPreviewObserver.disconnect();visibleSeriesPreviews.clear();
 for(const entry of seriesBoards.values()){
  for(const target of entry.canvasTargets)releaseSeriesCanvas(target.querySelector('canvas'));
  entry.board.remove();entry.desktop.remove();entry.mobile.remove();
 }
 seriesBoards.clear();seriesLayout=[];seriesPreviewDocument=null;
}
function refreshSeriesResources(sources){
 for(const entry of seriesBoards.values()){
  if(sources&&!entry.slide.elements.some(e=>sources.has(e.imageSrc)||sources.has(e.rasterSrc)||sources.has(e.layerMaskSrc)||e.effects?.some(f=>sources.has(f.maskSrc))))continue;
  for(const target of entry.canvasTargets)releaseSeriesCanvas(target.querySelector('canvas'));
 }
 scheduleSeriesPreviews();
}
document.fonts.addEventListener('loadingdone',()=>refreshSeriesResources());
function observeSeriesPreview(entry,target,kind){
 const job={entry,target,kind};
 entry.jobs.push(job);entry.canvasTargets.push(target);
 seriesPreviewVisibility.set(target,job);seriesPreviewObserver.observe(target);
}
function scheduleSeriesPreviews(){
 if(seriesPreviewFrame===undefined)seriesPreviewFrame=requestAnimationFrame(paintNextSeriesPreview);
}
function paintNextSeriesPreview(){
 seriesPreviewFrame=undefined;
 const d=app.doc;
 if(!d||d!==seriesPreviewDocument||homeVisible())return;
 // Only one background paint per frame, with visible artboards ahead of thumbnails.
 const pending=[...visibleSeriesPreviews].filter(({target})=>!target.querySelector('canvas'));
 const job=pending.find(job=>job.kind==='board')||pending[0];
 if(!job)return;
 const {entry,target,kind}=job;
 const index=d.slides.indexOf(entry.slide);
 if(index<0)return;
 const canvas=document.createElement('canvas'),sd=slideAsDoc(d,index);
 try{
  if(kind==='board')drawBoardCanvas(canvas,sd,640,entry.slide.id);
  else{
   const other=entry.canvasTargets.find(node=>node!==target&&node.classList.contains('series-mini')&&node.querySelector('canvas'))?.querySelector('canvas');
   if(other){canvas.width=other.width;canvas.height=other.height;canvas.getContext('2d').drawImage(other,0,0)}
   else drawBoardCanvas(canvas,sd,120,entry.slide.id);
  }
  target.prepend(canvas);
 }catch(error){visibleSeriesPreviews.delete(job);releaseSeriesCanvas(canvas);console.warn('Preview error',error)}
 if(pending.length>1)scheduleSeriesPreviews();
}
function isArtboardSeries(){return hasSlides(app.doc)}
function seriesSceneDimensions(z=app.zoom){const d=app.doc;const slides=d?.slides||[];const gap=Math.max(38,ARTBOARD_GAP*z);const widths=slides.map(s=>s.width*z);const height=Math.max(0,...slides.map(s=>s.height*z));const content=widths.reduce((a,b)=>a+b,0)+gap*Math.max(0,slides.length-1);return {gap,widths,height,content,sceneW:content+2*ARTBOARD_MARGIN,sceneH:height+160};}
function seriesLocations(z=app.zoom){const d=app.doc,geometry=seriesSceneDimensions(z),list=[];let x=ARTBOARD_MARGIN;for(let i=0;i<d.slides.length;i++){const slide=d.slides[i];list.push({x,y:80,w:slide.width*z,h:slide.height*z,index:i});x+=slide.width*z+geometry.gap}return {list,geometry}}
function drawBoardCanvas(canvasEl,sd,maxSide=640,previewScope=null){
 const scale=Math.min(1,maxSide/Math.max(1,sd.width,sd.height));
 canvasEl.width=Math.max(1,Math.round(sd.width*scale));canvasEl.height=Math.max(1,Math.round(sd.height*scale));
 const c=canvasEl.getContext('2d');c.setTransform(canvasEl.width/sd.width,0,0,canvasEl.height/sd.height,0,0);
 paintDocument(c,sd,false,previewScope);
}
function redrawSeriesWorkspace(){
 const d=app.doc,viewport=$('#stageViewport'),siblings=$('#artboardSiblings'),host=$('#canvasHost');
 let activeLabel=host.querySelector('.series-active-label');
 if(!isArtboardSeries()){
  viewport.classList.remove('multi-artboard');resetSeriesPreviews();siblings.replaceChildren();
  Object.assign(host.style,{left:'',top:'',width:'',height:''});activeLabel?.remove();return;
 }
 if(seriesPreviewDocument!==d){resetSeriesPreviews();seriesPreviewDocument=d}
 const {list,geometry}=seriesLocations();viewport.classList.add('multi-artboard');
 viewport.style.width=Math.max(geometry.sceneW,$('#stageScroller').clientWidth)+'px';
 viewport.style.height=Math.max(geometry.sceneH,$('#stageScroller').clientHeight)+'px';
 const positions=({x,y,w,h})=>({left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
 Object.assign(host.style,positions(list[d.activeSlideIndex]));
 if(!activeLabel){activeLabel=document.createElement('span');activeLabel.className='series-active-label';host.append(activeLabel)}
 const indices=new Map(d.slides.map((slide,index)=>[slide.id,index]));
 for(const [id,entry] of seriesBoards)if(!indices.has(id)){
  for(const job of entry.jobs){seriesPreviewObserver.unobserve(job.target);visibleSeriesPreviews.delete(job);seriesPreviewVisibility.delete(job.target)}
  for(const target of entry.canvasTargets)releaseSeriesCanvas(target.querySelector('canvas'));
  entry.board.remove();entry.desktop.remove();entry.mobile.remove();seriesBoards.delete(id);
 }
 const sameLayout=seriesLayout.length===d.slides.length&&seriesLayout.every((id,index)=>id===d.slides[index].id);
 for(const slide of d.slides){
  const index=indices.get(slide.id),active=index===d.activeSlideIndex;
  const name=slide.label||`Холст ${index+1}`,caption=`${name} · ${slide.width} × ${slide.height}`;
  let entry=seriesBoards.get(slide.id);
  if(!entry){
   const board=document.createElement('div'),label=document.createElement('div');
   board.className='series-board';label.className='series-board-label';board.append(label);
   const desktop=document.createElement('div');desktop.className='series-sidebar-row';
   desktop.innerHTML='<button type="button" class="series-switch"><span class="series-mini"><span class="series-slide-num" aria-hidden="true"></span></span><small class="series-slide-size"></small></button><select class="series-actions"><option value="">⋯</option><option value="duplicate">Дублировать</option><option value="earlier">Переместить раньше</option><option value="later">Переместить позже</option><option value="delete">Удалить</option></select>';
   const mobile=document.createElement('div');mobile.className='series-sidebar-row';
   mobile.innerHTML='<button type="button" class="series-switch"><span class="series-mini"></span><span class="series-sidebar-info"><strong></strong><small></small></span></button><select class="series-actions"><option value="">⋯</option><option value="duplicate">Дублировать</option><option value="earlier">Переместить раньше</option><option value="later">Переместить позже</option><option value="delete">Удалить</option></select>';
   entry={board,label,desktop,mobile,jobs:[],canvasTargets:[]};seriesBoards.set(slide.id,entry);
   observeSeriesPreview(entry,board,'board');
   for(const row of [desktop,mobile])observeSeriesPreview(entry,row.querySelector('.series-mini'),'thumbnail');
  }
  if(!sameLayout){
   $('#seriesSidebarList').append(entry.desktop);$('#mobileSeriesList').append(entry.mobile);
  }
  const spec=[slide.width,slide.height,slide.background,slide.backgroundAlpha,slide.elements,slide.groups];
  if(!entry.spec||spec.some((value,field)=>value!==entry.spec[field])){
   for(const target of entry.canvasTargets)releaseSeriesCanvas(target.querySelector('canvas'));
   entry.spec=spec;
  }
  entry.slide=slide;
  if(active){
   seriesPreviewObserver.unobserve(entry.board);entry.board.remove();
   releaseSeriesCanvas(entry.board.querySelector('canvas'));visibleSeriesPreviews.delete(entry.jobs[0]);
   activeLabel.textContent=name;
  }else{
   if(!entry.board.isConnected){siblings.append(entry.board);seriesPreviewObserver.observe(entry.board)}
   Object.assign(entry.board.style,positions(list[index]));
  }
  if(entry.index!==index||entry.caption!==caption||entry.count!==d.slides.length){
   entry.index=index;entry.caption=caption;entry.count=d.slides.length;
   entry.board.dataset.boardIndex=String(index);entry.label.textContent=name;
   const desktopSwitcher=entry.desktop.querySelector('.series-switch');
   desktopSwitcher.dataset.sideSlide=String(index);desktopSwitcher.title=caption;desktopSwitcher.setAttribute('aria-label',caption);
   entry.desktop.querySelector('.series-slide-num').textContent=String(index+1);
   entry.desktop.querySelector('.series-slide-size').textContent=`${slide.width}×${slide.height}`;
   const mobileSwitcher=entry.mobile.querySelector('.series-switch');
   mobileSwitcher.dataset.sideSlide=String(index);mobileSwitcher.title=caption;
   entry.mobile.querySelector('strong').textContent=name;
   entry.mobile.querySelector('small').textContent=`${slide.width} × ${slide.height}`;
   for(const row of [entry.desktop,entry.mobile]){
    const actions=row.querySelector('.series-actions');
    actions.dataset.slideActions=String(index);
    actions.setAttribute('aria-label',`Действия с холстом ${index+1}`);
    actions.querySelector('[value=earlier]').disabled=index===0;
    actions.querySelector('[value=later]').disabled=index===d.slides.length-1;
    actions.querySelector('[value=delete]').disabled=d.slides.length===1;
   }
  }
  entry.desktop.classList.toggle('active',active);entry.mobile.classList.toggle('active',active);
 }
 seriesLayout=d.slides.map(slide=>slide.id);
 scheduleSeriesPreviews();
}
function renderSlideStrip(){
 const d=app.doc;
 $('#seriesSidebar').classList.toggle('hidden',!d);$('#mobileSeriesToggle').classList.toggle('hidden',!d);
 $('#seriesSidebarList').classList.toggle('hidden',!hasSlides(d));
 let single=$('#seriesSinglePreview');
 if(!single){single=document.createElement('button');single.id='seriesSinglePreview';single.type='button';single.className='series-single-preview';single.setAttribute('aria-label','Текущий холст');single.innerHTML='<canvas aria-hidden="true"></canvas><span>1</span>';single.onclick=()=>fitCanvas();$('#seriesSidebar').append(single)}
 single.hidden=!d||hasSlides(d);
 if(d&&!hasSlides(d))drawBoardCanvas(single.querySelector('canvas'),d,180);
 if(d)$('#seriesSidebarCount').textContent=String(d.slides?.length||1);
 else $('#mobileSeriesSheet').classList.add('hidden');
 redrawSeriesWorkspace();
}
function seriesFocus(index,behavior='smooth'){
 if(!isArtboardSeries()||index!==app.doc.activeSlideIndex)return;
 centerStageCanvas(canvasFitRegion(),behavior);
}
function finishSlideEditing(){
 mobileTextFinishGesture();
 if(app.editingId)closeInlineText();
 inkCancel();
 if(app.cropMode)exitCrop(true);
 syncCurrentSlide();
}
function activateSeriesSlide(index){
 const d=app.doc;
 applySlideToRoot(d,index);
 app.penDraft=null;app.penEditId=null;app.penNode=-1;app.pixelSelection=null;app.pixelDraft=null;app.polyDraft=null;
 $('#sizeLabel').textContent=`${d.width} × ${d.height} px`;
 setSelected([],true);
 updateHistoryButtons();
}
function changeSlide(index,scrollToBoard=false){
 if(blockMobileRichTextAction()||!isArtboardSeries())return;
 const d=app.doc;
 if(!d.slides[index])return;
 const changed=index!==d.activeSlideIndex;
 const st=changed?saveState(d.id):null;
 const cleanCloudView=!!(changed&&st?.cloud&&!st.pending&&!st.error&&app.history.length<=1&&
  st.saved===JSON.stringify(mobileTextConfirmedDocument(d)));
 if(changed){
  finishSlideEditing();
  activateSeriesSlide(index);
  if(cleanCloudView)st.saved=JSON.stringify(mobileTextConfirmedDocument(d));
 }
 // Retain shared zoom and pan across artboards.
 applyZoom();renderSlideStrip();if(scrollToBoard)seriesFocus(index);if(changed&&!cleanCloudView)saveSoon();
}
// Extend the scrollable workspace on demand. Space/hand dragging, trackpads and
// touch scrolling can move every artboard completely out of view without hitting
// a fixed canvas-edge boundary. No document coordinates or export pixels change.
const stagePanRoom={top:0,right:0,bottom:0,left:0};
let stagePanAdjusting=false,ambientHand=null;
function setStagePanRoom(margins){
 const stage=$('#stageScroller'),viewport=$('#stageViewport');
 const before=canvas.getBoundingClientRect(),oldLeft=stage.scrollLeft,oldTop=stage.scrollTop;
 Object.assign(stagePanRoom,margins);
 // Inline important is needed because series layout uses margin:0!important.
 viewport.style.setProperty('margin',stagePanRoom.top+'px '+stagePanRoom.right+'px '+stagePanRoom.bottom+'px '+stagePanRoom.left+'px','important');
 const after=canvas.getBoundingClientRect();
 stage.scrollLeft=oldLeft+after.left-before.left;
 stage.scrollTop=oldTop+after.top-before.top;
 // Drag offsets are absolute scroll positions. Rebase them when the room grows
 // to avoid a jump on the next pointermove.
 const dx=stage.scrollLeft-oldLeft,dy=stage.scrollTop-oldTop;
 if(app.handDrag){app.handDrag.left+=dx;app.handDrag.top+=dy}
 if(ambientHand){ambientHand.left+=dx;ambientHand.top+=dy}
}
function resetStagePanRoom(){
 const stage=$('#stageScroller');
 if(!stage.clientWidth||!stage.clientHeight)return;
 stagePanAdjusting=true;
 try{
  const x=Math.ceil(stage.clientWidth*2),y=Math.ceil(stage.clientHeight*2);
  setStagePanRoom({left:x,right:x,top:y,bottom:y});
 }finally{stagePanAdjusting=false}
}
function ensureStagePanRoom(){
 const stage=$('#stageScroller');
 if(!app.doc||stagePanAdjusting||!stage.clientWidth||!stage.clientHeight)return;
 const x=stage.clientWidth,y=stage.clientHeight,room={...stagePanRoom};
 if(stage.scrollLeft<x)room.left+=Math.ceil(x*2);
 if(stage.scrollWidth-stage.clientWidth-stage.scrollLeft<x)room.right+=Math.ceil(x*2);
 if(stage.scrollTop<y)room.top+=Math.ceil(y*2);
 if(stage.scrollHeight-stage.clientHeight-stage.scrollTop<y)room.bottom+=Math.ceil(y*2);
 if(Object.keys(room).every(side=>room[side]===stagePanRoom[side]))return;
 stagePanAdjusting=true;
 try{setStagePanRoom(room)}finally{stagePanAdjusting=false}
}
// Use client dimensions after pan margins establish the scrollbars. Rulers
// overlay the client box. The series caption sits above the active canvas.
function canvasFitRegion({ignoreLayers=false,ignoreProperties=false}={}){
 const stage=$('#stageScroller'),bounds=stage.getBoundingClientRect(),mobile=mobileV36Small();
 const ruler=$('#rulerLeft').getBoundingClientRect().width;
 let left=bounds.left+ruler,right=bounds.left+stage.clientWidth;
 let top=bounds.top+$('#rulerTop').getBoundingClientRect().height,bottom=bounds.top+stage.clientHeight;
 const dock=$('.floating-docks').getBoundingClientRect();
 if(dock.height)bottom=Math.min(bottom,dock.top);
 if(mobile){
  const vv=window.visualViewport;
  if(vv){
   left=Math.max(left,vv.offsetLeft);right=Math.min(right,vv.offsetLeft+vv.width);
   top=Math.max(top,vv.offsetTop);bottom=Math.min(bottom,vv.offsetTop+vv.height);
  }
  for(const panel of [$('#mobileToolbars'),$('#rightPanel.open'),!ignoreLayers&&$('#mobileLayersSheet.open'),
    $('#mobileSeriesSheet:not(.hidden)'),!ignoreProperties&&mobileV36State.tool&&mobileV36.firstElementChild]){
   if(!panel)continue;
   const box=panel.getBoundingClientRect();
   if(box.height&&box.right>left&&box.left<right)bottom=Math.min(bottom,box.top);
  }
 }
 if(isArtboardSeries())top+=parseFloat(getComputedStyle(stage).getPropertyValue('--series-caption-space'));
 // Keep the existing desktop width budget (34px per side, including the ruler).
 const gutter=mobile?8:Math.max(8,34-ruler/2);
 top+=8;bottom-=mobile?8:16;
 return {x:(left+right)/2,y:(top+bottom)/2,maxWidth:right-left-2*gutter,maxHeight:bottom-top};
}
function centerStageCanvas(target=null,behavior='instant'){
 const stage=$('#stageScroller'),a=stage.getBoundingClientRect(),b=canvas.getBoundingClientRect();
 const centerX=target?.x??a.left+stage.clientWidth/2;
 const centerY=target?.y??a.top+stage.clientHeight/2;
 stage.scrollTo({left:stage.scrollLeft+b.left+b.width/2-centerX,
  top:stage.scrollTop+b.top+b.height/2-centerY,behavior});
 ensureStagePanRoom();
}
function fitCanvas(options){
 const d=app.doc;
 if(!d)return;
 if(!isArtboardSeries()){
  const viewport=$('#stageViewport');
  viewport.classList.remove('multi-artboard');
  viewport.style.width=viewport.style.height='';
  Object.assign($('#canvasHost').style,{left:'',top:'',width:'',height:''});
 }
 resetStagePanRoom();
 const region=canvasFitRegion(options);
 app.autoFit=true;
 app.zoom=clamp(Math.min(region.maxWidth/d.width,region.maxHeight/d.height),.04,3);
 app.lastZoom=app.zoom;
 applyZoom();
 centerStageCanvas(region);
}
function resizeStageSurface(d,ratio){
 const width=Math.max(1,Math.round(d.width*app.zoom*ratio)),height=Math.max(1,Math.round(d.height*app.zoom*ratio));
 if(canvas.width!==width)canvas.width=width;
 if(canvas.height!==height)canvas.height=height;
}
function applyZoom(anchor){if(!app.doc)return;const d=app.doc,stage=$('#stageScroller'),old=app.lastZoom||app.zoom;
 if(isArtboardSeries()){ensureDocumentSlides(d);const r=stage.getBoundingClientRect();const target=anchor||{x:r.left+stage.clientWidth/2,y:r.top+stage.clientHeight/2};const screenX=target.x-r.left,screenY=target.y-r.top;const worldX=(stage.scrollLeft+screenX-stagePanRoom.left-ARTBOARD_MARGIN)/old,worldY=(stage.scrollTop+screenY-stagePanRoom.top-80)/old;
 const ratio=Math.min(devicePixelRatio||1,8192/(d.width*app.zoom),8192/(d.height*app.zoom),Math.sqrt(23000000/(d.width*d.height*app.zoom*app.zoom)));app.renderScale=ratio;canvas.style.width=Math.max(1,d.width*app.zoom)+'px';canvas.style.height=Math.max(1,d.height*app.zoom)+'px';resizeStageSurface(d,ratio);app.lastZoom=app.zoom;
 $('#zoomLabel').textContent=Math.round(app.zoom*100)+'%';redrawSeriesWorkspace();positionInlineText();renderRulers();stage.scrollLeft=stagePanRoom.left+ARTBOARD_MARGIN+worldX*app.zoom-screenX;stage.scrollTop=stagePanRoom.top+80+worldY*app.zoom-screenY;ensureStagePanRoom();paint();scheduleGradientPickerPlacement();return;}
 const ratio=Math.min(devicePixelRatio||1,8192/(d.width*app.zoom),8192/(d.height*app.zoom),Math.sqrt(24000000/(d.width*d.height*app.zoom*app.zoom))),rect=canvas.getBoundingClientRect(),pointer=anchor||{x:stage.getBoundingClientRect().left+stage.clientWidth/2,y:stage.getBoundingClientRect().top+stage.clientHeight/2};app.renderScale=ratio;const dx=(pointer.x-rect.left)/old,dy=(pointer.y-rect.top)/old;app.lastZoom=app.zoom;canvas.style.width=Math.max(1,d.width*app.zoom)+'px';canvas.style.height=Math.max(1,d.height*app.zoom)+'px';resizeStageSurface(d,ratio);$('#zoomLabel').textContent=Math.round(app.zoom*100)+'%';positionInlineText();updateQuickBubble();requestAnimationFrame(renderRulers);if(Math.abs(old-app.zoom)>.0001){const after=canvas.getBoundingClientRect();stage.scrollLeft+=(after.left+dx*app.zoom-pointer.x);stage.scrollTop+=(after.top+dy*app.zoom-pointer.y)}ensureStagePanRoom();paint();scheduleGradientPickerPlacement()}

// Presets set width and height atomically; manually typed dimensions remain unrestricted.
function clearSizeError(field){
 const message=document.getElementById(field.id+'Error');
 if(message){message.remove();field.removeAttribute('aria-describedby');field.removeAttribute('aria-invalid')}
}
function validCanvasSize(width,height){
 for(const field of [width,height]){
  clearSizeError(field);
  if(field.valueAsNumber>=100&&field.valueAsNumber<=5000)continue;
  const message=document.createElement('span');
  message.id=field.id+'Error';message.textContent='Укажите размер от 100 до 5000 px';
  message.setAttribute('role','alert');field.after(message);
  field.setAttribute('aria-invalid','true');field.setAttribute('aria-describedby',message.id);
  field.focus();field.select();return false;
 }
 return true;
}
for(const field of $$('#newDocW,#newDocH,#seriesNewWidth,#seriesNewHeight')){
 field.addEventListener('input',()=>clearSizeError(field));
}
function applyCanvasPreset(container,code){
 const series=container.id==='seriesCreateDialog';
 const width=document.getElementById(series?'seriesNewWidth':'newDocW');
 const height=document.getElementById(series?'seriesNewHeight':'newDocH');
 const dims=code==='current'?[app.doc?.width||1080,app.doc?.height||1350]:code.split('x').map(Number);
 if(!Number.isFinite(dims[0])||!Number.isFinite(dims[1]))return;
 width.value=String(dims[0]);height.value=String(dims[1]);
 updateCanvasPresetSelection(container);
 width.dispatchEvent(new Event('input',{bubbles:true}));height.dispatchEvent(new Event('input',{bubbles:true}));
}
function updateCanvasPresetSelection(container){
 const series=container.id==='seriesCreateDialog';
 const w=Number(document.getElementById(series?'seriesNewWidth':'newDocW').value);
 const h=Number(document.getElementById(series?'seriesNewHeight':'newDocH').value);
 container.querySelectorAll('[data-preset-size]').forEach(btn=>{
  const code=btn.dataset.presetSize;
  const pair=code==='current'?[app.doc?.width||1080,app.doc?.height||1350]:code.split('x').map(Number);
  btn.classList.toggle('selected',w===pair[0]&&h===pair[1]);
 });
}
for(const id of ['seriesCreateDialog','sizeDialog']){
 const modal=document.getElementById(id);
 modal.addEventListener('click',e=>{const btn=e.target.closest('[data-preset-size]');if(btn)applyCanvasPreset(modal,btn.dataset.presetSize)});
 modal.addEventListener('input',e=>{if(e.target.matches('input[type=number]'))updateCanvasPresetSelection(modal)});
}

function openSeriesCreator(){
 if(!app.doc||blockMobileRichTextAction())return;
 const d=app.doc;
 clearSizeError($('#seriesNewWidth'));clearSizeError($('#seriesNewHeight'));
 $('#seriesNewWidth').value=d.width;$('#seriesNewHeight').value=d.height;
 $('#seriesNewColor').value=/^#[0-9a-f]{6}$/i.test(d.background)?d.background:'#ffffff';
 $('#seriesDuplicateActive').classList.toggle('hidden',hasSlides(d));
 const root=$('#seriesTemplateGrid'),templates=projectDocs().filter(doc=>doc.type==='template');
 root.replaceChildren();
 if(!templates.length)root.innerHTML='<p>В этом проекте пока нет шаблонов.</p>';
 for(const template of templates){
  const button=document.createElement('button'),canvas=document.createElement('canvas');
  button.className='series-template-item';button.type='button';button.dataset.seriesTemplate=template.id;
  const count=template.slides?.length||1;
  button.innerHTML=`<strong>${html(template.title)}</strong><small>${count>1?count+' холстов':template.width+' × '+template.height+' px'}</small>`;
  button.prepend(canvas);root.append(button);
  try{drawBoardCanvas(canvas,slideAsDoc(template,0))}catch(error){console.warn(error)}
 }
 openEditorDialog($('#seriesCreateDialog'),closeSeriesCreator,'#seriesCreateClose');
 updateCanvasPresetSelection($('#seriesCreateDialog'));
}
function closeSeriesCreator(){closeEditorDialog($('#seriesCreateDialog'))}
function prepareSeriesEdit(){
 if(!app.doc||blockMobileRichTextAction())return false;
 if(app.historyPreviewOriginal){toast('Выйди из предпросмотра истории');return false}
 finishSlideEditing();
 return true;
}
function copySeriesSlides(slides){
 const reserved=new Set(canvasGraphIds(app.doc));
 return slides.map(slide=>{
  const copied=remapCanvasGraph(slide,uid,{reservedIds:reserved});
  copied.id=uid();copied.createdAt=Date.now();
  for(const id of canvasGraphIds(copied))reserved.add(id);
  return copied;
 });
}
function insertSeriesSlides(index,slides,label){
 const d=app.doc;
 d.slides.splice(index,0,...slides);
 closeSeriesCreator();
 activateSeriesSlide(index);
 commit(label);
 fitCanvas();
}
function addBlankSeries(){
 const w=Number($('#seriesNewWidth').value),h=Number($('#seriesNewHeight').value);
 if(!validCanvasSize($('#seriesNewWidth'),$('#seriesNewHeight')))return;
 if(!prepareSeriesEdit())return;
 const d=app.doc;
 const blank=newDoc({width:Math.round(w),height:Math.round(h)});
 blank.background=$('#seriesNewColor').value;
 ensureDocumentSlides(d,true);
 insertSeriesSlides(d.slides.length,[makeSlideFromDoc(blank)],'Добавление холста');
}
function addTemplateSeries(id){
 const template=projectDocs().find(x=>x.id===id&&x.type==='template');
 if(!template||!prepareSeriesEdit())return;
 const d=app.doc,source=template.id===d.id?d:template;
 const slides=copySeriesSlides(hasSlides(source)?source.slides:[makeSlideFromDoc(source)]);
 ensureDocumentSlides(d,true);
 insertSeriesSlides(d.slides.length,slides,'Добавление из шаблона');
}
function duplicateSeriesSlide(index){
 if(!prepareSeriesEdit())return;
 const d=app.doc;
 ensureDocumentSlides(d,true);
 const slide=d.slides[index];
 if(slide)insertSeriesSlides(index+1,copySeriesSlides([slide]),'Дублирование холста');
}
function editSeriesOrder(index,action){
 const d=app.doc,slide=d?.slides?.[index];
 if(!slide)return;
 const remove=action==='delete',target=index+(action==='earlier'?-1:1);
 if(remove?d.slides.length<=1:!d.slides[target])return;
 if(remove&&!confirm(`Удалить холст ${index+1} из серии?`))return;
 if(!prepareSeriesEdit())return;
 const active=d.slides[d.activeSlideIndex];
 d.slides.splice(index,1);
 if(!remove)d.slides.splice(target,0,slide);
 if(remove&&active===slide)activateSeriesSlide(Math.min(index,d.slides.length-1));
 else d.activeSlideIndex=d.slides.indexOf(active);
 commit(remove?'Удаление холста':'Перемещение холста');
 applyZoom();seriesFocus(d.activeSlideIndex);
}
$('#seriesSidebarAdd').addEventListener('click',openSeriesCreator);
$('#seriesCreateClose').addEventListener('click',closeSeriesCreator);
$('#seriesCreateDialog').addEventListener('pointerdown',ev=>{if(ev.target.id==='seriesCreateDialog')closeSeriesCreator()});
$('#seriesCreateBlank').addEventListener('click',addBlankSeries);
$('#seriesDuplicateActive').addEventListener('click',()=>duplicateSeriesSlide(0));
$('#seriesTemplateGrid').addEventListener('click',ev=>{const b=ev.target.closest('[data-series-template]');if(b)addTemplateSeries(b.dataset.seriesTemplate)});
$('#mobileSeriesToggle').addEventListener('click',()=>{const willOpen=$('#mobileSeriesSheet').classList.contains('hidden');if(willOpen)closeMobileOverlays('series');$('#mobileSeriesSheet').classList.toggle('hidden',!willOpen);syncMobileOverlayState()});
$('#mobileSeriesClose').addEventListener('click',()=>{$('#mobileSeriesSheet').classList.add('hidden');syncMobileOverlayState()});
$('#mobileSeriesAdd').addEventListener('click',()=>{$('#mobileSeriesSheet').classList.add('hidden');syncMobileOverlayState();openSeriesCreator()});
for(const list of [$('#seriesSidebarList'),$('#mobileSeriesList')]){
 list.addEventListener('click',event=>{
  const row=event.target.closest('[data-side-slide]');
  if(!row)return;
  $('#mobileSeriesSheet').classList.add('hidden');syncMobileOverlayState();
  changeSlide(Number(row.dataset.sideSlide),true);
 });
 list.addEventListener('change',event=>{
  const select=event.target.closest('[data-slide-actions]');
  if(!select)return;
  const index=Number(select.dataset.slideActions),action=select.value;
  select.value='';
  if(action==='duplicate')duplicateSeriesSlide(index);
  else if(action)editSeriesOrder(index,action);
 });
}
$('#artboardSiblings').addEventListener('pointerdown',ev=>{const b=ev.target.closest('[data-board-index]');if(!b||app.handTool||app.spaceDown)return;ev.preventDefault();ev.stopPropagation();const index=Number(b.dataset.boardIndex),rect=b.getBoundingClientRect(),p={x:(ev.clientX-rect.left)/app.zoom,y:(ev.clientY-rect.top)/app.zoom};changeSlide(index,false);const hit=hitElement(p);if(hit)setSelected([hit.id],true);else setSelected([]);});

const uiThemeStorageKey='kartochnaya-ui-theme-v1';
const uiAccentStorageKey='kartochnaya-ui-accent-v1';
const uiThemes=new Set(['dark','light','system']);
const uiAccents=new Set(['indigo','teal','rose','blue']);
function uiAppearance(){
 let theme='dark',accent='indigo';
 try{
  const savedTheme=localStorage.getItem(uiThemeStorageKey),savedAccent=localStorage.getItem(uiAccentStorageKey);
  if(uiThemes.has(savedTheme))theme=savedTheme;
  if(uiAccents.has(savedAccent))accent=savedAccent;
 }catch{}
 return {theme,accent};
}
function applyUiAppearance(){
 const {theme,accent}=uiAppearance();
 if(theme==='system')document.documentElement.removeAttribute('data-d4-theme');
 else document.documentElement.dataset.d4Theme=theme;
 document.documentElement.dataset.d4Accent=accent;
 const dark=theme==='dark'||(theme==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);
 document.querySelector('meta[name="theme-color"]')?.setAttribute('content',dark?'#22232b':'#ffffff');
 if(app.doc){paint();renderRulers()}
}
applyUiAppearance();
window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change',()=>{if(uiAppearance().theme==='system')applyUiAppearance()});
function uiAppearanceControls(){
 const {theme,accent}=uiAppearance();
 const themes=[['dark','Тёмная','&#xe51c;'],['light','Светлая','&#xe518;'],['system','Системная','&#xe8b8;']];
 const accents=[['indigo','Ирис','#7457ed'],['teal','Хвоя','#006d65'],['rose','Рубин','#b73559'],['blue','Синий','#2759c6']];
 const themeButtons=themes.map(([id,label,glyph])=>'<button type="button" aria-pressed="'+(theme===id)+'" data-ui-theme="'+id+'"><span class="ds-symbol" aria-hidden="true">'+glyph+'</span> '+label+'</button>').join('');
 const accentButtons=accents.map(([id,label,swatch])=>'<button type="button" class="ds-button ds-accent-choice" aria-pressed="'+(accent===id)+'" data-ui-accent="'+id+'"><span class="ds-accent-swatch" style="--swatch:'+swatch+'" aria-hidden="true"></span>'+label+(accent===id?'<span class="ds-symbol" aria-hidden="true">&#xe668;</span>':'')+'</button>').join('');
 return '<section class="home-tool-card ds-settings-row" aria-label="Оформление интерфейса">'+
  '<h2 class="ds-section-title">Оформление интерфейса</h2>'+
  '<div><span class="ds-setting-label" id="uiThemeLabel">Тема</span><div class="ds-segment" role="group" aria-labelledby="uiThemeLabel">'+themeButtons+'</div></div>'+
  '<div><span class="ds-setting-label" id="uiAccentLabel">Акцент</span><div class="ds-accent-grid" role="group" aria-labelledby="uiAccentLabel">'+accentButtons+'</div></div>'+
  '<div><span class="ds-setting-label">Расширенные свойства</span><div class="ds-segment" role="group" aria-label="Режим расширенных свойств"><button type="button" data-ui-fill-mode="panel" aria-pressed="'+(desktopFillMode()==='panel')+'">В панели</button><button type="button" data-ui-fill-mode="float" aria-pressed="'+(desktopFillMode()==='float')+'">Плавающее окно</button></div></div>'+'<p>Тема и акцент относятся только к интерфейсу. Цвета документов сохраняются.</p></section>';
}
function saveUiAppearance(event){
 const choice=event.target.closest('button[data-ui-theme],button[data-ui-accent]');
 if(!choice||!event.currentTarget.contains(choice))return;
 const key=choice.dataset.uiTheme?uiThemeStorageKey:uiAccentStorageKey;
 const value=choice.dataset.uiTheme||choice.dataset.uiAccent;
 if(!(choice.dataset.uiTheme?uiThemes:uiAccents).has(value))return;
 try{localStorage.setItem(key,value);applyUiAppearance();renderHomeSettings();document.querySelector("#homeSettingsContent [data-ui-"+(choice.dataset.uiTheme?"theme":"accent")+"=\""+value+"\"]")?.focus({preventScroll:true});}
 catch{choice.closest('.home-tool-card').querySelector('p').textContent='Не удалось сохранить оформление в браузере.';}
}
$('#homeSettingsContent').addEventListener('click',saveUiAppearance);

function renderHomeSettings(){
 const body=$('#homeSettingsContent');
 const supported=mobileRichTextSupported(),enabled=supported&&mobileTextEditorMode()==='rich';
 const richLabel=mobileTextEditorDefault==='classic'?'Форматированный (экспериментальный)':'Форматированный';
 body.innerHTML=`<fieldset class="home-tool-card"><legend>Мобильный редактор текста</legend>
  <label><input type="radio" name="mobile-text-editor" value="classic" ${enabled?'':'checked'}> Классический</label>
  <small>Редактирование текста непосредственно на холсте.</small>
  <label><input type="radio" name="mobile-text-editor" value="rich" ${enabled?'checked':''}> ${richLabel}</label>
  <small>Живое оформление текста с масштабируемым предпросмотром карточки.</small>
  <p role="status">${!supported?'Форматированный редактор доступен в поддерживаемых браузерах Android.':enabled?'Выбран форматированный редактор.':'Выбран классический редактор.'}</p>
  </fieldset><section class="home-tool-card"><h2>О сборке</h2><p id="editorBuildInfo"></p></section>`;
 body.insertAdjacentHTML('afterbegin',uiAppearanceControls());
 body.querySelector('fieldset').disabled=!supported;
 const sha=typeof __KARTOCHNAYA_EDITOR_SHA__==='undefined'?'local/unknown':__KARTOCHNAYA_EDITOR_SHA__;
 const type=typeof __KARTOCHNAYA_EDITOR_TYPE__==='undefined'?'Исходники':__KARTOCHNAYA_EDITOR_TYPE__;
 const info=$('#editorBuildInfo');
 info.textContent=`КАРТОЧНАЯ v0.45 · ${sha==='local/unknown'?sha:sha.slice(0,8)} · ${type}`;
 if(sha!=='local/unknown'){
  const full=document.createElement('small');
  full.className='home-build-sha';full.textContent=sha;info.after(full);
 }
}

function saveMobileTextEditorPreference(event){
 const choice=event.target;
 if(choice.name!=='mobile-text-editor'||!mobileRichTextSupported())return;
 try{
  // Clicking the checked default is also an explicit choice.
  if(localStorage.getItem(mobileRichTextPreference)!==choice.value)localStorage.setItem(mobileRichTextPreference,choice.value);
  choice.closest('fieldset').querySelector('[role=status]').textContent=choice.value==='rich'?'Выбран форматированный редактор.':'Выбран классический редактор.';
 }catch{
  renderHomeSettings();
  $('#homeSettingsContent [role=status]').textContent='Не удалось сохранить настройку в браузере.';
 }
}
for(const type of ['click','change'])$('#homeSettingsContent').addEventListener(type,saveMobileTextEditorPreference);

// v0.33: one resident editor renderer, independent live document contexts.
// The Canvas and its event handlers never unmount; only the bound document/session changes.
const documentTabSession={activeId:'home',lastDocumentId:null,tabs:[]};
const DOCUMENT_TAB_FIELDS=['selected','selectedIds','selectedGroupIds','focusGroupId','groupIsolation','autoFit','zoom','lastZoom','renderScale','history','historyNames','historyIndex','historyBase','historyPreviewOriginal','pixelSelection','pixelDraft','polyDraft','selectionTargetId','guides','showRulers','handTool','penTool','penDraft','penEditId','penNode','marqueeTool','marqueeKind','magicTolerance','insertTool','insertShape','inkTool','inkSettings','maskEditId','maskPaintColor','textToolMode','textDraft','textPathDraft','cropMode','cropBefore','cropSession','multiMode','panelOpen','mobilePane','mobileLayersOpen','resourceFolderId','resourceFolderProjectId','filter'];
function liveDocumentTab(){return documentTabSession.tabs.find(t=>t.id===documentTabSession.activeId)||null}
function tabHasUnfinishedCrop(tab){
 if(!tab)return false;
 if(documentTabSession.activeId===tab.id&&app.doc===tab.doc)return !!app.cropMode;
 return !!tab.view?.cropMode;
}
function findUnfinishedCropTab(){
 const activeTab=liveDocumentTab();
 if(activeTab&&app.doc===activeTab.doc&&app.cropMode)return activeTab;
 for(const tab of documentTabSession.tabs)if(tabHasUnfinishedCrop(tab))return tab;
 if(app.cropMode&&app.doc)return {id:app.doc.id,doc:app.doc,view:app};
 return null;
}
function unfinishedCropMessage(tab,action='выполнить это действие'){
 const title=tab?.doc?.title?.trim()||'Без названия';
 return `Завершите или отмените кадрирование во вкладке «${title}», прежде чем ${action}.`;
}
// These surfaces belong to the current editor visit, not a saved document view.
function closeEditorTransientUI(){
 closeDesktopExport();
 hideContextMenu();maskMenuId=null;$('#maskContextMenu').classList.add('hidden');
 cancelCanvasGesture();
 app.altDown=false;app.shiftSelectionDown=false;app.spaceDown=app.handTool;
 document.body.classList.remove('alt-held');
 mobileNudgeClearMeasurements();$('#mobileNudge')?.classList.add('hidden');fxCloseMenu();fxClosePopover();cancelRegionEffects();closeListStylePanel();
 mobileV36Close(); // F-06 settles actual changes and releases owned pointers/timers.
 closeMobileOverlays('mobileProperties');closeToolPopovers();closeMobileLayerMenu();
 if(!$('#fillPopover').classList.contains('hidden')||app.pipetteArmed)closeFillPopover();
 boundaryPanelOpen=false;$('#boundaryFloatingPanel')?.classList.add('hidden');
 for(const id of ['quickBubble','inkPopover','textModeMenu'])$('#'+id).classList.add('hidden');
 document.body.classList.remove('ink-cursor-on');
}
function captureDocumentTab({save=true}={}){
 if(blockMobileRichTextAction())return;
 const tab=liveDocumentTab();if(!tab||app.doc?.id!==tab.id)return;
 endNumericScrub();
 // Finish an active inline text editor before transferring its document context.
 if(app.editingId)closeInlineText(false);
 if(app.inkDraft)inkEnd();
 closeEditorTransientUI();
 syncCurrentSlide(app.doc);
 tab.doc=app.doc;tab.view={};
 for(const field of DOCUMENT_TAB_FIELDS)tab.view[field]=app[field];
 const sc=$('#stageScroller');tab.view.scrollLeft=sc.scrollLeft;tab.view.scrollTop=sc.scrollTop;tab.view.stagePanRoom={...stagePanRoom};
 tab.view.cursor=canvas.style.cursor;tab.view.cropPanelVisible=!$('#cropActions').classList.contains('hidden');
 // A pending debounce belongs to the old document and must not save another tab.
 clearTimeout(app.saveTimer);app.saveTimer=null;
 if(save&&!app.cropMode)void flushSave();
}
function restoreDocumentTab(tab){
 mobileTextFinishGesture();
  mobileLayerChoice.clear();mobileLayerMulti=false;closeMobileLayerMenu();mobileSelectionUI();
 app.doc=tab.doc;
 if(app.currentProjectId!==tab.doc.projectId&&!useProjectId(tab.doc.projectId))useProjectId(null);
 const view=tab.view;
 for(const field of DOCUMENT_TAB_FIELDS)if(Object.hasOwn(view,field))app[field]=view[field];
 if(!Object.hasOwn(view,'cropSession'))app.cropSession=null;
 app.drag=null;app.scrub=null;app.handDrag=null;app.spaceDown=false;app.editingId=null;
 app.guides=app.doc.rulers||[];
 app.lastZoom=app.zoom; // Do not apply the previous document's zoom anchor.
 ensureGroupData(app.doc);
 if(!Object.hasOwn(view,'history'))resetHistory();
 $('#sizeLabel').textContent=`${app.doc.width} × ${app.doc.height} px`;
 $('#rulerTop').hidden=!app.showRulers;$('#rulerLeft').hidden=!app.showRulers;
 $('#toggleRulersBtn').classList.toggle('on',!!app.showRulers);
 $('#stageScroller').classList.toggle('hand-mode',!!app.handTool);
 $('#stageScroller').classList.toggle('pen-mode',!!app.penTool);
 $('.stage-column').classList.toggle('crop-active',!!app.cropMode);
 $('#cropActions').classList.toggle('hidden',!app.cropMode);
 if(app.cropMode&&!activeCropTarget())exitCrop(false,{commitChange:false});
 $('#mobileLayersSheet').classList.toggle('open',!!app.mobileLayersOpen);
 $('#mobileLayersHeaderBtn').classList.toggle('on',!!app.mobileLayersOpen);
 $('#rightPanel').classList.toggle('open',!!app.panelOpen);
 $('#inlineText').classList.add('hidden');
 canvas.style.cursor=view.cursor||'default';
 toolDockState();updateSelectionToolbar();updateHistoryButtons();
 document.body.classList.toggle('ink-cursor-on',app.inkTool==='brush');
 if(app.inkTool==='brush')inkRefreshUI();
 renderDocumentTabs();
 openEditor();refreshSaveStatus();
 requestAnimationFrame(()=>{
  if(documentTabSession.activeId!==tab.id)return;
  if(app.autoFit){
   refreshLayers();refreshInspector();refreshMobileTools();renderSlideStrip();fitCanvas();return;
  }
  if(view.stagePanRoom)setStagePanRoom(view.stagePanRoom);
  applyZoom();
  const sc=$('#stageScroller');sc.scrollLeft=view.scrollLeft||0;sc.scrollTop=view.scrollTop||0;
  refreshLayers();refreshInspector();refreshMobileTools();renderSlideStrip();paint();renderRulers();
  requestAnimationFrame(()=>{if(documentTabSession.activeId===tab.id){sc.scrollLeft=view.scrollLeft||0;sc.scrollTop=view.scrollTop||0;}});
 });
}
function ensureActiveTabOnScreen(){
 const list=$('#documentTabsScroll');if(!list)return;
 const active=list.querySelector('.document-tab.active');if(!active)return;
 const last=list.querySelector('.document-tab:last-of-type'),plus=$('#documentTabsPlus');
 const target=active;
 const r=target.getBoundingClientRect(),p=list.getBoundingClientRect();
 if(r.right>p.right)list.scrollLeft+=r.right-p.right;
 else if(r.left<p.left)list.scrollLeft+=r.left-p.left;
}
window.addEventListener('resize',()=>requestAnimationFrame(ensureActiveTabOnScreen));
function tabSymbol(doc){return doc.type==='card'?'▣':'▧'}
function renderDocumentTabs(){
 const home=$('#documentTabsHome'),list=$('#documentTabsScroll');if(!home||!list)return;
 home.classList.toggle('active',documentTabSession.activeId==='home');
 home.setAttribute('aria-current',documentTabSession.activeId==='home'?'page':'false');
 $('#documentTabs')?.classList.toggle('is-home-view',documentTabSession.activeId==='home');
 const oldScroll=list.scrollLeft,focused=document.activeElement;
 const focusedTab=focused?.closest('#documentTabsScroll [data-tab-id]');
 list.innerHTML=documentTabSession.tabs.map(tab=>{
  const doc=tab.doc,active=tab.id===documentTabSession.activeId;
  const project=cloudTab(doc.id)?.project||app.projects.find(p=>p.id===doc.projectId);
  return `<div class="document-tab ${active?'active':''}" role="tab" aria-selected="${active}" data-tab-id="${html(tab.id)}" tabindex="${active?'0':'-1'}" title="${html((project?.name||'Проект')+' · '+doc.title)}"><span class="document-tab-type" aria-hidden="true">${tabSymbol(doc)}</span><span class="document-tab-label">${html(doc.title||'Без названия')}</span><span class="document-tab-close" role="button" tabindex="0" aria-label="Закрыть ${html(doc.title||'документ')}" title="Закрыть вкладку">×</span></div>`;
 }).join('');
 list.scrollLeft=oldScroll;
 if(focusedTab){
  const restored=list.querySelector(`[data-tab-id="${CSS.escape(focusedTab.dataset.tabId)}"]`);
  (focused.classList.contains('document-tab-close')?restored?.querySelector('.document-tab-close'):restored)?.focus({preventScroll:true});
 }
 renderMobileDocumentTabs();
 requestAnimationFrame(ensureActiveTabOnScreen);
}
function openDocumentTab(source){
 if(blockMobileRichTextAction()||!source||removalTargets(source.id,source.projectId))return;
 const existing=documentTabSession.tabs.find(t=>t.id===source.id);
 if(existing){activateDocumentTab(existing.id);return}
 if(documentTabSession.activeId!=='home')captureDocumentTab();
 documentTabSession.activeId=source.id;documentTabSession.lastDocumentId=source.id;
 // setDoc provides the full initialization only for an actually NEW session.
 setDoc(clone(source));
 const tab={id:app.doc.id,doc:app.doc,view:{}};
 documentTabSession.tabs.push(tab);
 renderDocumentTabs();openEditor();refreshSaveStatus();
 requestAnimationFrame(()=>{if(documentTabSession.activeId===tab.id){fitCanvas();captureInitialDocumentTabView(tab);}});
}
function captureInitialDocumentTabView(tab){
 if(documentTabSession.activeId!==tab.id||app.doc?.id!==tab.id)return;
 for(const field of DOCUMENT_TAB_FIELDS)tab.view[field]=app[field];
 const sc=$('#stageScroller');tab.view.scrollLeft=sc.scrollLeft;tab.view.scrollTop=sc.scrollTop;tab.view.stagePanRoom={...stagePanRoom};tab.view.cursor=canvas.style.cursor;
}
function activateDocumentTab(id){
 if(blockMobileRichTextAction())return;
 if(id==='home'){
  showHome('workspace');return;
 }
 const tab=documentTabSession.tabs.find(t=>t.id===id);if(!tab||removalTargets(id,tab.doc.projectId))return;
 if(documentTabSession.activeId===id){if(homeVisible())openEditor();return}
 const focusTab=$('#documentTabsScroll').contains(document.activeElement);
 if(documentTabSession.activeId!=='home')captureDocumentTab();
 documentTabSession.activeId=id;documentTabSession.lastDocumentId=id;
 restoreDocumentTab(tab);renderDocumentTabs();
 if(focusTab)$('#documentTabsScroll [aria-selected=true]')?.focus({preventScroll:true});
}
const DOCUMENT_CLOSE_TIMEOUT=6000;
let closingDocument=false;
function closeDocumentChoice(title,reason){
 const dialog=$('#documentCloseDialog');
 $('#documentCloseMessage').textContent=reason+' «'+title+'».';
 dialog.returnValue='cancel';
 dialog.showModal();
 return new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue),{once:true}));
}
function prepareDocumentClose(tab){
 // Closing a crop tab is an explicit completion, just like closing it active.
 // Bind its owner for the finalizer, then restore the caller's screen before
 // awaiting storage. A background close must not navigate away from Home/B.
 if(tabHasUnfinishedCrop(tab)&&documentTabSession.activeId!==tab.id){
  const previousId=documentTabSession.activeId;
  const homeSection=$('.home-nav-item.active')?.dataset.homeNav||'workspace';
  activateDocumentTab(tab.id);
  if(documentTabSession.activeId!==tab.id)return null;
  try{return prepareDocumentClose(tab)}
  finally{if(previousId==='home')showHome(homeSection);else activateDocumentTab(previousId)}
 }
 if(documentTabSession.activeId!==tab.id){
  const preview=tab.view.historyPreviewOriginal;
  return preview?JSON.parse(preview.key):tab.doc;
 }
 if(app.mobileRichText&&!finishMobileRichText())return null;
 if(app.editingId)closeInlineText();
 endHistoryPreview();
 if(app.maskDraft)maskPaintEnd();
 if(app.inkDraft)inkEnd();
 if(app.drag)endDrag({type:'pointerup',clientX:NaN,clientY:NaN});
 if(app.penDraft)finishPen();
 if(app.cropMode)exitCrop();
 captureDocumentTab({save:false});
 if(!cloudTab(tab.id)||saveState(tab.id).saved!==JSON.stringify(tab.doc)){
  boundarySyncDoc(tab.doc);syncCurrentSlide(tab.doc);syncAutoCardTitle(tab.doc);
 }
 return tab.doc;
}
async function closeDocumentTab(id){
 const tab=documentTabSession.tabs.find(t=>t.id===id);if(!tab)return true;
 if(closingDocument)return false;
 closingDocument=true;
 try{
  const state=saveState(id);
  for(;;){
   const working=prepareDocumentClose(tab);
   let reason='Не удалось завершить ввод в документе';
   if(working){
    const rec=clone(working),key=JSON.stringify(rec);
    let timer;
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve('timeout'),DOCUMENT_CLOSE_TIMEOUT)});
    const result=await Promise.race([saveDocumentSnapshot(rec),timeout]);
    clearTimeout(timer);
    if(result==='timeout'){
     stopDocumentWrites(state);
     state.error=new Error('Время ожидания сохранения истекло');
     if(app.doc?.id===id)refreshSaveStatus();
    }
    const current=prepareDocumentClose(tab);
    if(result===true&&current){
     if(JSON.stringify(current)===key)break;
     continue;
    }
    reason=result==='timeout'?'Истекло время ожидания сохранения документа':'Не удалось подтвердить сохранение документа';
   }
   const choice=await closeDocumentChoice(tab.doc.title,reason);
   if(choice==='retry')continue;
   if(choice!=='discard')return false;
   if(documentTabSession.activeId===id&&app.mobileRichText)finishMobileRichText(true);
   if(app.doc?.id===id){clearTimeout(app.saveTimer);app.saveTimer=null}
   stopDocumentWrites(state);
   state.error=null;
   break;
  }
  const now=documentTabSession.tabs.indexOf(tab);
  if(now<0)return true;
  documentTabSession.tabs.splice(now,1);
  const cloud=state.cloud;
  if(cloud){documentSaves.delete(id);cloud.close()}
  if(blurPreviewDocument===id){releaseBlurPreviews();blurPreviewDocument=undefined;resetSeriesPreviews()}
  if(documentTabSession.lastDocumentId===id)documentTabSession.lastDocumentId=documentTabSession.tabs.at(-1)?.id||null;
  if(documentTabSession.activeId===id){
   const next=documentTabSession.tabs[now]||documentTabSession.tabs[now-1];
   documentTabSession.activeId='home';app.doc=null;
   if(cloud){showHome('workspace');cloud.returnToProject()}
   else if(next)activateDocumentTab(next.id);else showHome('workspace');
  }else if(app.doc?.id===id){app.doc=null;}
  renderDocumentTabs();refreshSaveStatus();return true;
 }finally{closingDocument=false}
}
// Mobile is another view of the resident tab session; document lifecycle stays shared.
function closeDocumentTabsMenu(restoreFocus=false){
 const menu=$('#documentTabsMenu'),toggle=$('#documentTabsMenuToggle');
 if(!menu||menu.classList.contains('hidden'))return;
 const ownedFocus=menu.contains(document.activeElement);
 menu.classList.add('hidden');toggle.setAttribute('aria-expanded','false');
 if((restoreFocus||ownedFocus)&&document.activeElement!==$('#inlineText'))toggle.focus();
}
function renderMobileDocumentTabs(){
 const tab=liveDocumentTab(),toggle=$('#documentTabsMenuToggle');
 $('#documentTabsMenuExport').classList.toggle('hidden',!tab||!mobileV36Small());
 $('#documentTabsMenuLabel').textContent=tab?(tab.doc.title||'Без названия'):'Документы'+(documentTabSession.tabs.length?' · '+documentTabSession.tabs.length:'');
 $('#documentTabsMenuType').textContent=tab?tabSymbol(tab.doc):'';
 toggle.setAttribute('aria-label','Открытые документы: '+$('#documentTabsMenuLabel').textContent);
 toggle.title=$('#documentTabsMenuLabel').textContent;
 const list=$('#documentTabsMenuList');
 const focused=document.activeElement?.closest('[data-mobile-tab-id]');
 const focusId=focused?.dataset.mobileTabId,wasClose=document.activeElement?.matches('[data-mobile-tab-close]');
 list.innerHTML=documentTabSession.tabs.map(t=>{
  const active=t.id===documentTabSession.activeId,title=html(t.doc.title||'Без названия');
  return `<li data-mobile-tab-id="${html(t.id)}" class="${active?'active':''}"><button type="button" data-mobile-tab-activate aria-current="${active?'page':'false'}"><span aria-hidden="true">${tabSymbol(t.doc)}</span><span class="document-tabs-menu-title">${title}</span>${active?'<span aria-hidden="true">✓</span>':''}</button><button type="button" data-mobile-tab-close aria-label="Закрыть ${title}">×</button></li>`;
 }).join('')||'<li class="document-tabs-menu-empty">Нет открытых документов</li>';
 refreshTabSaveIndicators();
 if(focusId){const row=[...list.children].find(r=>r.dataset.mobileTabId===focusId)||list.firstElementChild;row?.querySelector(wasClose?'[data-mobile-tab-close]':'button')?.focus();if(!documentTabSession.tabs.length)toggle.focus()}
}
function openDocumentTabsMenu(){
 if(!mobileV36Small())return;
 // Only visibility changes here: no capture, commit or document save.
 renderMobileDocumentTabs();
 $('#documentTabsMenu').classList.remove('hidden');
 $('#documentTabsMenuToggle').setAttribute('aria-expanded','true');
 const r=$('#documentTabsMenuToggle').getBoundingClientRect();
 $('#documentTabsMenu').style.top=r.bottom+'px';
 $('#documentTabsMenu').style.maxHeight=Math.max(0,(window.visualViewport?.height||innerHeight)-r.bottom-8)+'px';
}
// Browsing the switcher must not blur/finalize an active inline text edit.
for(const id of ['documentTabsMenuToggle','documentTabsMenuClose','documentTabsMenuSettings','documentTabsMenuExport'])$('#'+id).addEventListener('pointerdown',ev=>{if(app.editingId)ev.preventDefault()});
$('#documentTabsMenuToggle').onclick=()=>$('#documentTabsMenu').classList.contains('hidden')?openDocumentTabsMenu():closeDocumentTabsMenu(true);
$('#documentTabsMenuToggle').addEventListener('keydown',ev=>{if(!systemKey(ev)&&ev.key==='ArrowDown'){ev.preventDefault();ev.stopPropagation();openDocumentTabsMenu();$('#documentTabsMenuList button')?.focus()}});
$('#documentTabsMenuClose').onclick=()=>closeDocumentTabsMenu(true);
$('#documentTabsMenuSettings').onclick=()=>{
 if(blockMobileRichTextAction())return;
 if(app.editingId){toast('Заверши текущую правку, чтобы открыть настройки');return}
 showHome('settings');
 $('#homeSettingsTitle').focus();
};
$('#documentTabsMenuAdd').onclick=()=>{closeDocumentTabsMenu(true);openTabPicker()};
$('#documentTabsMenuExport').onclick=()=>{
 if(!mobileV36Small()||blockMobileRichTextAction())return;
 closeDocumentTabsMenu(true);showInspector('document');
 $('#documentExport').open=true;$('#documentExport').scrollIntoView({block:'nearest'});
};
$('#documentTabsMenuList').onclick=async ev=>{
 const row=ev.target.closest('[data-mobile-tab-id]');if(!row)return;
 if(ev.target.closest('[data-mobile-tab-close]')){await closeDocumentTab(row.dataset.mobileTabId);return}
 if(ev.target.closest('[data-mobile-tab-activate]')){closeDocumentTabsMenu(true);activateDocumentTab(row.dataset.mobileTabId)}
};
document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('#documentTabsMenu,#documentTabsMenuToggle'))closeDocumentTabsMenu()},true);
document.addEventListener('focusin',ev=>{if(!ev.target.closest('#documentTabsMenu,#documentTabsMenuToggle'))closeDocumentTabsMenu()},true);
document.addEventListener('keydown',ev=>{
 if(!systemKey(ev)&&!modalOpen()&&ev.key==='Escape'&&!$('#documentTabsMenu').classList.contains('hidden')){ev.preventDefault();ev.stopImmediatePropagation();closeDocumentTabsMenu(true)}
},true);
window.addEventListener('resize',()=>closeDocumentTabsMenu());
window.visualViewport?.addEventListener('resize',()=>closeDocumentTabsMenu());
let v41TabGesture=null;
$('#documentTabsScroll').addEventListener('pointerdown',ev=>{if(ev.pointerType==='touch')v41TabGesture={id:ev.pointerId,x:ev.clientX,y:ev.clientY,moved:false};},{passive:true});
$('#documentTabsScroll').addEventListener('pointermove',ev=>{if(v41TabGesture?.id===ev.pointerId&&Math.abs(ev.clientX-v41TabGesture.x)>9)v41TabGesture.moved=true;},{passive:true});
$('#documentTabsScroll').addEventListener('click',ev=>{
 if(v41TabGesture?.moved){v41TabGesture=null;ev.preventDefault();return;}v41TabGesture=null;
 const item=ev.target.closest('[data-tab-id]');if(!item)return;
 if(ev.target.closest('.document-tab-close'))closeDocumentTab(item.dataset.tabId);
 else {
  activateDocumentTab(item.dataset.tabId);
  $('#documentTabsScroll [aria-selected=true]')?.focus({preventScroll:true});
 }
});
$('#documentTabsScroll').addEventListener('keydown',ev=>{
 if(systemKey(ev)||ev.repeat||ev.key!=='Enter'&&ev.key!==' ')return;
 const item=ev.target.closest('[data-tab-id]');if(!item)return;
 ev.preventDefault();if(ev.target.closest('.document-tab-close'))closeDocumentTab(item.dataset.tabId);else activateDocumentTab(item.dataset.tabId);
});
$('#documentTabsScroll').addEventListener('wheel',ev=>{
 const root=$('#documentTabsScroll');if(root.scrollWidth<=root.clientWidth||!ev.deltaY)return;
 ev.preventDefault();root.scrollLeft+=ev.deltaY;
},{passive:false});
$('#documentTabsHome').onclick=()=>activateDocumentTab('home');
$('#documentTabsPlus').onclick=openTabPicker;

// v0.34: project-first tab picker. Browsing the dialog never changes the active editor.
const tabPicker={step:'projects',projectId:null,category:'template',fromHomeCard:false};
$('#createCardFromTemplateBtn').onclick=()=>{
 if(($('#workspaceKind')?.value||app.filter)!=='card')return;
 tabPicker.step='cardSource';tabPicker.projectId=$('#workspaceDestination')?.value||app.currentProjectId;
 tabPicker.category='template';tabPicker.fromHomeCard=true;
 showDialog('tabPickerDialog');renderTabPicker();
};
function tabPickerDocuments(projectId,type){
 const docs=new Map();
 for(const row of cloudLibraryHost.storage?.rows()||[]){
  if(row.projectId!==projectId||row.docType!==type||row.local||row.conflict||row.contentPending||row.titleState?.conflict)continue;
  docs.set(row.docId,{id:row.docId,title:row.title,width:row.width,height:row.height,updatedAt:row.updatedAt,cloudRow:row});
 }
 for(const doc of projectDocs(projectId))if(doc.type===type)docs.set(doc.id,doc);
 for(const tab of documentTabSession.tabs)if(!cloudTab(tab.id)&&tab.doc.projectId===projectId&&tab.doc.type===type)docs.set(tab.id,tab.doc);
 return [...docs.values()].sort((a,b)=>Number(b.updatedAt||0)-Number(a.updatedAt||0));
}
function openTabPicker(){
 tabPicker.step='projects';tabPicker.projectId=null;tabPicker.category='template';tabPicker.fromHomeCard=false;
 showDialog('tabPickerDialog');renderTabPicker();
}
function tabPickerImagePreviews(){
 const root=$('#tabPickerGrid');
 const previewType=tabPicker.step==='cardSource'?'template':tabPicker.category;
 const docs=new Map(tabPickerDocuments(tabPicker.projectId,previewType).map(d=>[d.id,d]));
 for(const node of root.querySelectorAll('[data-tab-picker-preview]')){
  const doc=docs.get(node.dataset.tabPickerPreview);
  if(!doc)continue;
  if(doc.cloudRow){node.textContent=doc.cloudRow.device?'На устройстве':'Google Drive';continue}
  try{
   const thumb=document.createElement('canvas');thumb.width=174;thumb.height=Math.max(1,Math.round(174*doc.height/doc.width));
   const ctx=thumb.getContext('2d');ctx.scale(174/doc.width,174/doc.width);
   paintDocument(ctx,slideAsDoc(doc,0),false);
   node.appendChild(thumb);
  }catch(err){console.warn('Не удалось отобразить превью',err)}
 }
}
function renderTabPicker(){
 const grid=$('#tabPickerGrid'),p=availableProjects().find(p=>p.id===tabPicker.projectId);
 const first=tabPicker.step==='projects',category=tabPicker.category;
 $('#tabPickerBack').classList.toggle('hidden',first);
 $('#tabPickerSections').classList.toggle('hidden',first||tabPicker.step==='cardSource');
 $('#tabPickerCreateRow').classList.toggle('hidden',first||tabPicker.step==='cardSource');
 $('#tabPickerNewProjectForm').classList.toggle('hidden',!first);
 if(first){
  $('#tabPickerEyebrow').textContent='ОТКРЫТЬ В НОВОЙ ВКЛАДКЕ';$('#tabPickerTitle').textContent='Выбери проект';
  $('#tabPickerHint').textContent='Выбери проект, чтобы открыть шаблон или карточку';
  const counts=new Map();
  for(const row of cloudLibraryHost.storage?.rows()||app.docs)counts.set(row.projectId,(counts.get(row.projectId)||0)+1);
  grid.innerHTML=availableProjects().map(project=>`<button type="button" class="tab-picker-item" data-tab-picker-project="${html(project.id)}"><span class="tab-picker-cover">${project.cover?`<img src="${html(project.cover)}" alt="">`:'▧'}</span><span class="tab-picker-name">${html(project.name)}</span><span class="tab-picker-meta">${counts.get(project.id)||0} макетов</span></button>`).join('')||'<div class="tab-picker-empty">Пока нет проектов. Создай первый проект ниже.</div>';
  return;
 }
 const projectName=p?.name||'Проект';
 $('#tabPickerEyebrow').textContent=projectName;
 if(tabPicker.step==='cardSource'){
  $('#tabPickerTitle').textContent=tabPicker.fromHomeCard?'Из шаблона':'Основа новой карточки';
  $('#tabPickerHint').textContent=tabPicker.fromHomeCard?'Выбери шаблон текущего проекта для новой карточки':'Начни с чистого холста или создай карточку на основе готового шаблона';
  const templates=tabPickerDocuments(tabPicker.projectId,'template');
  const blank=tabPicker.fromHomeCard?'':`<button class="tab-picker-item" type="button" data-tab-picker-new-blank-card><span class="tab-picker-cover">＋</span><span class="tab-picker-name">Чистый холст</span><span class="tab-picker-meta">1080 × 1350 px</span></button>`;
  grid.innerHTML=blank+templates.map(d=>`<button type="button" class="tab-picker-item" data-tab-picker-from-template="${html(d.id)}"><span class="tab-picker-cover" data-tab-picker-preview="${html(d.id)}"></span><span class="tab-picker-name">${html(d.title)}</span><span class="tab-picker-meta">На основе шаблона · ${d.width} × ${d.height}</span></button>`).join('')+(tabPicker.fromHomeCard&&!templates.length?'<div class="tab-picker-empty">В этом проекте пока нет шаблонов.</div>':'');
  requestAnimationFrame(tabPickerImagePreviews);return;
 }
 $('#tabPickerTitle').textContent='Выбери макет';
 $('#tabPickerHint').textContent='Нажми на макет, чтобы открыть его во вкладке. Уже открытый макет станет активным.';
 $$('#tabPickerSections [data-tab-picker-category]').forEach(btn=>{const selected=btn.dataset.tabPickerCategory===category;btn.classList.toggle('active',selected);btn.setAttribute('aria-pressed',String(selected))});
 $('#tabPickerCreateRow').innerHTML=`<button type="button" class="picker-action" data-tab-picker-create="${category}">+ ${category==='card'?'Новая карточка':'Новый шаблон'}</button><span class="tab-picker-selected">${html(projectName)} · ${category==='card'?'Карточки проекта':'Шаблоны проекта'}</span>`;
 const docs=tabPickerDocuments(tabPicker.projectId,category);
 grid.innerHTML=docs.map(d=>`<button type="button" class="tab-picker-item" data-tab-picker-doc="${html(d.id)}"><span class="tab-picker-cover" data-tab-picker-preview="${html(d.id)}"></span><span class="tab-picker-name">${html(d.title)}</span><span class="tab-picker-meta">${d.width} × ${d.height}</span><span class="tab-picker-date">Изменена: ${new Date(d.updatedAt||d.createdAt||Date.now()).toLocaleDateString('ru-RU')}</span></button>`).join('')||`<div class="tab-picker-empty">${category==='card'?'В этом проекте пока нет карточек.':'В этом проекте пока нет шаблонов.'}</div>`;
 requestAnimationFrame(tabPickerImagePreviews);
}
function createCardFromTemplate(template,projectId){
 const doc=cloneDocumentGraph(template);doc.projectId=projectId;doc.type='card';doc.hasCustomName=false;doc.title=template.title+' · карточка';doc.createdAt=doc.updatedAt=Date.now();
 ensureDocumentSlides(doc);applySlideToRoot(doc,0);syncAutoCardTitle(doc);return doc;
}
async function tabPickerLaunch(doc){
 if(!doc)return;
 if(doc.cloudRow)return cloudLibraryHost.storage.open(doc.cloudRow);
 try{await ensureProject(doc.projectId)}catch(e){return toast(e.message)}
 if(!app.docs.some(d=>d.id===doc.id))cloudLibraryHost.storage?.created(doc);
 closeDialogs();openDocumentTab(doc);
 // Persist immediately; creation should not depend on the autosave timer.
 if(app.doc?.id===doc.id){
  if(editorSurface())canvas.focus({preventScroll:true});
  await flushSave();
 }
}
$('#tabPickerDialog').addEventListener('keydown',ev=>{if(!systemKey(ev)&&ev.key==='Escape'){ev.preventDefault();ev.stopPropagation();closeDialogs()}});
$('#tabPickerBack').onclick=()=>{
 if(tabPicker.step==='cardSource'&&tabPicker.fromHomeCard){
  tabPicker.fromHomeCard=false;showDialog('sizeDialog');return;
 }
 if(tabPicker.step==='cardSource'){tabPicker.step='documents';tabPicker.category='card'}
 else{tabPicker.step='projects';tabPicker.projectId=null}
 renderTabPicker();
};
$('#tabPickerSections').onclick=ev=>{const b=ev.target.closest('[data-tab-picker-category]');if(!b)return;tabPicker.category=b.dataset.tabPickerCategory;renderTabPicker()};
$('#tabPickerNewProjectForm').onsubmit=async ev=>{
 ev.preventDefault();const input=$('#tabPickerNewProjectName'),name=input.value.trim();if(!name){input.focus();return}
 const p={id:uid(),name,cover:'',resources:[],resourceFolders:[],exportCounters:{},createdAt:Date.now(),updatedAt:Date.now()};
 try{await persistProject(p);app.projects.push(p);input.value='';tabPicker.projectId=p.id;tabPicker.category='template';tabPicker.step='documents';renderTabPicker();toast('Проект создан')}
 catch(err){console.error(err);toast('Не удалось создать проект')}
};
$('#tabPickerGrid').onclick=async ev=>{
 const b=ev.target.closest('button');if(!b)return;
 if(b.dataset.tabPickerProject){tabPicker.projectId=b.dataset.tabPickerProject;tabPicker.category='template';tabPicker.step='documents';renderTabPicker();return}
 if(b.dataset.tabPickerDoc){const doc=tabPickerDocuments(tabPicker.projectId,tabPicker.category).find(d=>d.id===b.dataset.tabPickerDoc);await tabPickerLaunch(doc);return}
 if(b.hasAttribute('data-tab-picker-new-blank-card')){
  const doc=newDoc({title:'Новая карточка',type:'card',width:1080,height:1350});doc.projectId=tabPicker.projectId;await tabPickerLaunch(doc);return;
 }
 if(b.dataset.tabPickerFromTemplate){const template=tabPickerDocuments(tabPicker.projectId,'template').find(d=>d.id===b.dataset.tabPickerFromTemplate);if(template?.cloudRow){
  await cloudLibraryHost.storage.fromTemplate(template.cloudRow);
  return;
 }if(template)await tabPickerLaunch(createCardFromTemplate(template,tabPicker.projectId));}
};
$('#tabPickerCreateRow').onclick=async ev=>{
 const b=ev.target.closest('[data-tab-picker-create]');if(!b)return;
 if(b.dataset.tabPickerCreate==='card'){tabPicker.step='cardSource';renderTabPicker();return}
 const doc=newDoc({title:'Новый шаблон',type:'template',width:1080,height:1350});doc.projectId=tabPicker.projectId;
 await tabPickerLaunch(doc);
};

async function init(){
 await workspaceInstances.ready;
 app.db=await openDB();
 await loadAll();
 if(app.docs.length===0&&(newWorkspace||!app.db)){
  const sample=exampleDoc();sample.projectId=app.currentProjectId;
  if(await startupWrite('docs',sample))confirmDocument(clone(sample));
  setDoc(sample);
 }else{
  // setDoc(newDoc()) schedules an autosave. Keep intentionally empty projects empty.
  const docs=projectDocs().sort((a,b)=>b.updatedAt-a.updatedAt);
  if(docs.length)setDoc(clone(docs[0]));
 }
 if(!app.db)toast('Локальное хранилище недоступно: невозможно подтвердить сохранение. Не закрывай приложение');
 showHome('workspace');showWorkspaceRestoreResult();
 document.dispatchEvent(new Event('karto-workspace-ready'));
}
$$('.tool[data-add]').forEach(t=>{const ico=t.querySelector('.tool-ico');if(ico)ico.innerHTML=uiIcon(t.dataset.add)});
init();
// Browser/OS may reserve BrowserBack/BrowserForward before dispatching events to a page.
// When delivered, consume once per press; auxclick is suppressed as well to avoid browser navigation.

const sideHeld=new Set();
function sideButtonFromEvent(ev){
 if(ev.button===3||ev.button===4)return ev.button;
 // Mouse events sometimes report a button bitmask without a usable button code.
 if((ev.buttons&8)!==0)return 3;
 if((ev.buttons&16)!==0)return 4;
 return -1;
}
function interceptSideButton(ev){
 const btn=sideButtonFromEvent(ev);if(btn<0)return;
 if(ev.cancelable)ev.preventDefault();ev.stopImmediatePropagation();
 // Only press events perform the action. No duplicate calls from pointerdown + mousedown.
 if(ev.type==='mousedown'||ev.type==='pointerdown'){
  if(!sideHeld.has(btn)){
   sideHeld.add(btn);
   if(editorSurface()&&!ownsInput(ev.target)&&!app.drag&&!app.inkDraft&&!app.maskDraft)undo(btn===3?-1:1);
  }
 }else if(ev.type==='mouseup')sideHeld.delete(btn);
}
for(const evt of ['pointerdown','mousedown','mouseup','auxclick'])
 window.addEventListener(evt,interceptSideButton,{capture:true,passive:false});
window.addEventListener('blur',()=>sideHeld.clear());
// Browser navigation initiated by physical mouse buttons can bypass JavaScript event delivery.
// Keep one same-document guard state so a browser Back transition can undo without leaving the editor.
const NAV_GUARD='__kartochnaya_back_guard_v22';
function rearmBackGuard(){if((app.mobileRichText||mobileV36Small())&&!mobileBackPending())return;try{if(!history.state?.[NAV_GUARD])history.pushState({...(history.state||{}),[NAV_GUARD]:true},'',location.href)}catch(err){}}
window.addEventListener('popstate',ev=>{
 if(app.mobileRichText||mobileV36Small()){if(!ev.state?.[NAV_GUARD]){mobileBack();rearmBackGuard()}return}
 if(!editorSurface()||app.drag||app.inkDraft||app.maskDraft)return;
 if(ev.state?.[NAV_GUARD])return;
 undo(-1);
 rearmBackGuard();
});
requestAnimationFrame(rearmBackGuard);

// Project-scoped removal and multi-project backup.
async function deleteProject(id){
 if(projectOperation)return;
 const project=app.projects.find(p=>p.id===id);if(!project)return;
 if(cloudLibraryHost.storage&&!await cloudLibraryHost.storage.canDelete(id))return;
 if(projectOperation||!app.projects.includes(project))return;
 if(!confirm(`Удалить проект «${project.name}» и все его ${projectDocs(id).length} документов, ресурсы и настройки?\n\nВкладки проекта закроются, несохранённые правки будут потеряны. Это действие нельзя отменить. ZIP-копии сохранятся.`))return;
 projectOperation=true;
 try{
  if(cloudLibraryHost.deletionSnapshot(id)===null){toast('Заверши редактирование или предпросмотр документа.');return}
  await workspaceInstances.acquire();
  if(cloudLibraryHost.storage&&!await cloudLibraryHost.storage.canDelete(id))return;
  // Stop new saves of this project, then drain snapshots already issued by this instance.
  deletingProjectId=id;
  if(app.doc?.projectId===id){clearTimeout(app.saveTimer);app.saveTimer=null}
  await Promise.all([...documentSaves.values()].map(state=>state.pending?.promise));
  await runStoreTransaction(app.db,['projects','docs'],'readwrite',store=>{
   const projects=store('projects');projects.delete(id);
   const request=store('docs').openCursor();request.onsuccess=()=>{const cursor=request.result;if(!cursor)return;if(cursor.value.projectId===id)cursor.delete();cursor.continue()};
  });
  deletedProjectIds.add(id);
  app.docs=app.docs.filter(d=>d.projectId!==id);app.projects=app.projects.filter(p=>p.id!==id);
  const removed=new Set(documentTabSession.tabs.filter(t=>t.doc.projectId===id).map(t=>t.id));
  for(const docId of removed)documentSaves.delete(docId);
  documentTabSession.tabs=documentTabSession.tabs.filter(t=>!removed.has(t.id));
  if(removed.has(documentTabSession.lastDocumentId))documentTabSession.lastDocumentId=documentTabSession.tabs.at(-1)?.id||null;
  if(removed.has(documentTabSession.activeId))documentTabSession.activeId='home';
  if(app.doc?.projectId===id)app.doc=null;
  if(app.currentProjectId===id){useProjectId(availableProjects().at(0)?.id||null);showHome('workspace')}
  renderDocumentTabs();renderLibrary();toast('Проект удалён');
 }catch(error){console.error(error);toast('Не удалось удалить проект; данные сохранены')}
 finally{await workspaceInstances.release();deletingProjectId=null;projectOperation=false}
}
async function importWorkspaceBackup(payload){return importProjectSet(payload,payload.projects,5000)}


// Touch long press must not show the desktop right-click menu on mobile.
document.addEventListener('contextmenu',ev=>{if(mobileV36Small()){ev.preventDefault();ev.stopImmediatePropagation()}},true);
// v0.35 viewport-specific toolbar relocation; only the fixed overlay changes.

mobileMediaQuery.addEventListener?.('change',()=>{relocateMobileHistory();if(app.doc)refreshMobileTools();if(!mobileMediaQuery.matches){if(app.mobileLayersOpen)toggleMobileLayers(false);mobileV36Close();document.body.classList.remove('mobile-panel-visible')}});
relocateMobileHistory();
// Menu handlers already own visibility; track it for CSS so the selection tray does not obscure open sheets.
const mobileOverlayObserver=new MutationObserver(changes=>{
 syncMobileOverlayState();
 if(changes.some(({target})=>['mobileLayersSheet','rightPanel'].includes(target.id)?target.classList.contains('open'):!target.classList.contains('hidden')))closeDocumentTabsMenu();
});
for(const el of Object.values(mobileOverlayNodes()))mobileOverlayObserver.observe(el,{attributes:true,attributeFilter:['class']});

// v0.36 · two-tier mobile properties. The desktop inspector remains untouched.
const mobileV36State={elementId:null,tool:null,expanded:false,sub:'',query:'',tab:'sort',colorTab:'solid',effectId:null,fxColor:null,
  baseView:null,openDoc:null,aspectLock:true,palette:[],photoPalette:[],hue:265,sat:0.75,value:0.95,activeStop:0,picking:false};
const mobileV36=$('#mobilePropertyUI');
const richFormattingTools = {
 font:{icon:'mobileFont',label:'Шрифт'},
 size:{icon:'mobileSize',label:'Размер'},
 color:{icon:'color',label:'Цвет'},
 format:{icon:'mobileFormat',label:'Формат',expanded:true},
 spacing:{icon:'mobileSpacing',label:'Интервалы',expanded:true},
 stroke:{icon:'mobileStroke',label:'Обводка',expanded:true,sub:'strokeSettings'},
 opacity:{icon:'opacity',label:'Прозрачность',expanded:true},
 effects:{icon:'mobileEffects',label:'Эффекты',expanded:true},
};
let mobileRichFormatting = null;
const mobilePanelTarget = key => mobileRichFormatting ? mobileRichFormatting.session.formatTarget(false) : mobileTextTarget(key);
const mobilePanelElement = () => mobileRichFormatting ? mobileRichFormatting.session.displayValue() : active();

function mountMobileRichFormatting({root,toolbar,canvas,session,listen,owns,notify,open,showPreview,flushViewport}){
 const home=mobileV36.parentNode, next=mobileV36.nextSibling;
 toolbar.before(mobileV36);
 const strip=document.createElement('div');
 strip.className='rich-tool-strip';
 strip.dataset.richScroll='';
 toolbar.prepend(strip);
 const buttons=Object.entries(richFormattingTools).map(([tool,{icon,label,expanded,sub}])=>{
  const button=document.createElement('button');
  button.type='button';
  button.dataset.richTool=tool;
  button.innerHTML=uiIcon(icon);
  button.title=label;
  button.setAttribute('aria-label',button.title);
  button.setAttribute('aria-controls',mobileV36.id);
  strip.append(button);
  listen(button,'click',()=>{
   if(!owns()||session.phase!=='confirmed')return;
   const toggled=mobileV36State.tool===tool;
   close();
   if(toggled)return;
   open();
   mobileV36SetTool(tool);
   mobileV36State.expanded=!!expanded;
   mobileV36State.sub=sub||'';
   const item=button.getBoundingClientRect(),viewport=strip.getBoundingClientRect();
   strip.scrollLeft+=item.left<viewport.left?item.left-viewport.left:Math.max(0,item.right-viewport.right);
   mobileV36Render();
  });
  return button;
 });
 let sampleTarget = null;
 const blurField = () => {
  const field=document.activeElement;
  if(mobileV36.contains(field)&&field.matches('input:not([type=range])')){
   field.blur();
   return true;
  }
  return false;
 };
 const close = () => {
  blurField();
  if(root.hasAttribute('data-picking'))notify('');
  sampleTarget=null;
  root.removeAttribute('data-picking');
  if(mobileV36State.tool)mobileV36Close();
  sync();
 };
 function pick(list){
  const ticket=session.formatTarget();
  if(ticket.kind==='unsupported')return;
  sampleTarget={ticket,color:list?{list}:mobileV36RichColorTarget()};
  showPreview();
  root.setAttribute('data-picking','');
  notify('Пипетка: коснитесь цвета на карточке.');
 }
 listen(root.querySelector('#preview-viewport'),'pointerdown',event=>{
  if(!sampleTarget||!owns()||event.button!==0)return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const {ticket, color}=sampleTarget;
  const box=canvas.getBoundingClientRect();
  sampleTarget=null;
  root.removeAttribute('data-picking');
  const x=Math.floor((event.clientX-box.left)*canvas.width/box.width);
  const y=Math.floor((event.clientY-box.top)*canvas.height/box.height);
  if(x>=0&&y>=0&&x<canvas.width&&y<canvas.height){
   const [r,g,b,a]=canvas.getContext('2d').getImageData(x,y,1,1).data;
   if(a>=10){
    const applied=mobileV36ApplyRichColor(color,rgbHex(r,g,b),ticket);
    if(applied)mobileV36SyncRichAppearance();
    notify(applied?'':'Выделение изменилось. Нажмите «Пипетка» ещё раз.');
    return;
   }
  }
  notify('Коснитесь непрозрачного участка карточки.');
 },true);
 function sync(){
  const disabled=!owns()||session.phase!=='confirmed';
  mobileV36.inert=disabled;
  for(const button of buttons){
   button.disabled=disabled;
   button.setAttribute('aria-expanded',String(button.dataset.richTool===mobileV36State.tool));
  }
  if(!mobileV36Interaction?.richTarget){
   mobileV36SyncTextStyle();
   mobileV36SyncRichAppearance();
  }
 }
 const adapter={session,pick,sync,blurField,flushViewport,history:mobileV36RichHistory,
  hasPointer:()=>!!mobileV36Interaction||mobileTextPaint.hasPointer()||mobileListSettings.hasPointer(),
  close,
  resize:mobileFontHeight,
  back(imeVisible){
   if(!mobileV36State.tool)return false;
   if(sampleTarget){sampleTarget=null;root.removeAttribute('data-picking');notify('');return true}
   if(blurField()&&imeVisible)return true;
   if(mobileV36State.sub||mobileV36State.tool==='effects'||mobileV36State.expanded&&['font','color'].includes(mobileV36State.tool))mobileV36Back();
   else close();
   return true;
  },
  dispose(){
   close();
   mobileRichFormatting=null;
   mobileV36.inert=false;
   home.insertBefore(mobileV36,next);
  },
 };
 mobileRichFormatting=adapter;
 return adapter;
}


// The resident arrows share the property panel's pointer ownership and history.
const mobileNudge=document.createElement('div');
mobileNudge.id='mobileNudge';mobileNudge.className='hidden';mobileNudge.setAttribute('role','group');mobileNudge.setAttribute('aria-label','Точное перемещение');
function mobileNudgeButtons(){return [['left','←','влево'],['up','↑','вверх'],['down','↓','вниз'],['right','→','вправо']].map(([id,text,label])=>`<button type="button" data-mp-nudge="${id}" aria-label="Сдвинуть ${label}">${text}</button>`).join('')}
mobileNudge.innerHTML=mobileNudgeButtons();document.body.appendChild(mobileNudge);
let mobileNudgeMeasureDoc=null,mobileNudgeMeasureTimer=null;
function mobileNudgeClearMeasurements(){clearTimeout(mobileNudgeMeasureTimer);mobileNudgeMeasureTimer=null;mobileNudgeMeasureDoc=null}
function mobileNudgeSync(){
 const panel=$('#mobileNudge');if(!panel)return;
 const blockers=['mobilePropertyUI','mobileLayersSheet','rightPanel','mobileSeriesSheet','shapeTray','assetsPopover','selectionMenu','historyPopover','mobileLayerActionMenu','fillPopover','boundaryFloatingPanel','inkPopover','textModeMenu','documentTabsMenu','shade'];
 const blocked=blockers.some(id=>{const el=$('#'+id);return el&&el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'&&getComputedStyle(el).display!=='none'&&(id!=='mobilePropertyUI'||el.children.length)});
 const show=!app.mobileRichText&&!app.inkTool&&!app.penTool&&mobileV36Small()&&app.doc&&!homeVisible()&&!$('#app').classList.contains('hidden')&&picked().some(e=>isLayerVisible(e)&&!e.isFxRegion)&&!app.cropMode&&!app.editingId&&!blocked;
 panel.classList.toggle('hidden',!show);
 if(show&&!panel.children.length)panel.innerHTML=mobileNudgeButtons();
 if(!show){if(mobileV36Interaction?.target.closest('#mobileNudge'))mobileV36FinishInteraction();panel.replaceChildren();if(mobileNudgeMeasureDoc){mobileNudgeClearMeasurements();if(app.doc)requestAnimationFrame(paint)}return}
 const vv=window.visualViewport,toolbar=$('#mobileToolbars').getBoundingClientRect();
 // An edge-to-edge resident control, flush with the mobile dock. VisualViewport
 // coordinates keep it aligned while browser UI expands/collapses.
 panel.style.left=(vv?.offsetLeft||0)+'px';
 panel.style.width=(vv?.width||innerWidth)+'px';
 panel.style.top=(Math.min(toolbar.top,(vv?.offsetTop||0)+(vv?.height||innerHeight))-panel.getBoundingClientRect().height)+'px';
 panel.querySelectorAll('button').forEach(b=>b.disabled=!picked().some(e=>!isLayerLocked(e)));
}
const mobileNudgeObserver=new MutationObserver(()=>updateQuickBubble());
for(const id of ['app','homeScreen','mobilePropertyUI','mobileLayersSheet','rightPanel','mobileSeriesSheet','shapeTray','assetsPopover','selectionMenu','historyPopover','mobileLayerActionMenu','fillPopover','boundaryFloatingPanel','inkPopover','textModeMenu','documentTabsMenu','shade']){
 const el=$('#'+id);if(el)mobileNudgeObserver.observe(el,{attributes:true,attributeFilter:['class'],childList:id==='mobilePropertyUI'});
}
// Browser chrome and the on-screen keyboard can change VisualViewport without
// changing classes on the editor. Keep the full-width strip docked in that case.
window.addEventListener('resize',mobileNudgeSync,{passive:true});
window.visualViewport?.addEventListener('resize',mobileNudgeSync,{passive:true});
window.visualViewport?.addEventListener('scroll',mobileNudgeSync,{passive:true});
new ResizeObserver(mobileNudgeSync).observe($('#mobileToolbars'));
function drawMobileNudgeMeasurements(c){
 if(mobileNudgeMeasureDoc!==app.doc?.id||!mobileV36Small()||!app.selectedIds.length)return;
 const selected=picked().filter(e=>!e.isFxRegion&&isLayerVisible(e)),a=selectionBounds(selected);if(!a)return;
 const candidates=app.doc.elements.filter(e=>!app.selectedIds.includes(e.id)&&!e.isFxRegion&&isLayerVisible(e)).map(boundsOf);
 const z=1/app.zoom,cx=(a.x+a.right)/2,cy=(a.y+a.bottom)/2;
 const horizontal=candidates.filter(b=>b.y<a.bottom&&b.bottom>a.y),vertical=candidates.filter(b=>b.x<a.right&&b.right>a.x);
 const left=horizontal.filter(b=>b.right<=a.x).sort((a,b)=>b.right-a.right)[0];
 const right=horizontal.filter(b=>b.x>=a.right).sort((a,b)=>a.x-b.x)[0];
 const up=vertical.filter(b=>b.bottom<=a.y).sort((a,b)=>b.bottom-a.bottom)[0];
 const down=vertical.filter(b=>b.y>=a.bottom).sort((a,b)=>a.y-b.y)[0];
 const overlap=(lo,hi,blo,bhi)=>(Math.max(lo,blo)+Math.min(hi,bhi))/2;
 const hy=b=>b?overlap(a.y,a.bottom,b.y,b.bottom):cy,vx=b=>b?overlap(a.x,a.right,b.x,b.right):cx;
 const lines=[[[left?.right??0,hy(left)],[a.x,hy(left)]],[[a.right,hy(right)],[right?.x??app.doc.width,hy(right)]],[[vx(up),up?.bottom??0],[vx(up),a.y]],[[vx(down),a.bottom],[vx(down),down?.y??app.doc.height]]];
 c.save();c.strokeStyle='#ee4fa3';c.lineWidth=z;
 for(const [[x1,y1],[x2,y2]] of lines){const horizontal=y1===y2;c.beginPath();c.moveTo(x1,y1);c.lineTo(x2,y2);for(const [x,y] of [[x1,y1],[x2,y2]]){c.moveTo(x-(horizontal?0:4*z),y-(horizontal?4*z:0));c.lineTo(x+(horizontal?0:4*z),y+(horizontal?4*z:0))}c.stroke();drawLabel(c,String(Math.round(Math.hypot(x2-x1,y2-y1))), (x1+x2)/2,(y1+y2)/2)}
 c.restore();
}

const mobileV36Text=()=>active()?.type==='text';
const mobileV36Icons={edit:'✎',font:'Ff',size:'aA',color:'A̲',format:'B≡',paint:'A̰',spacing:'↕T',effects:'✧',opacity:'◐',layers:'▤',position:'▦',more:'•••',fit:'▣',crop:'▧',replace:'▤',stroke:'▱',round:'◜',settings:'⚙'};
const mobileV36Label={brush:'Кисть',finishDrawing:'Готово',cancelDrawing:'Отмена',brushSettings:'Настройки кисти',edit:'Править',font:'Шрифт',size:'Размер',color:'Цвет',format:'Формат',paint:'Оформл.',spacing:'Интервал',effects:'Эффекты',opacity:'Прозрачн.',layers:'Слои',position:'Расположение',more:'Ещё',fit:'Размещение',crop:'Обрезка',replace:'Заменить',stroke:'Обводка',round:'Скругление',settings:'Свойства'};
const mobileV36OrderText=['edit','font','size','color','format','spacing','paint','effects','position','layers','more'];
const mobileV36OrderOther=['color','opacity','effects','layers','position','more'];
const mobileV36Escape=s=>html(String(s??''));
function mobileV36RefreshTools(){
 const drawing=app.inkTool==='brush'?'brush':app.penTool?'pen':'';
 const has=app.selectedIds.length>0||!!drawing;
 if(mobileV36State.tool&&(mobileV36State.elementId!==app.selected||
    mobileV36State.tool==='position'&&mobileV36State.positionSelection!==mobileV36PositionSelection()))mobileV36Close();
 const kind=mobileV36Text()?'text':active()?.type==='image'||(active()?.fillType==='image'&&active()?.imageSrc)?'image':has?'shape':'none';
 $('#mobileContext').classList.toggle('hidden',!has);$('#mobilePrimary').classList.toggle('hidden',has);
 let order=kind==='text'?mobileV36OrderText:kind==='image'?['replace','crop','effects','opacity','layers','position','more']:kind==='shape'?['color','stroke','effects','opacity','layers','position','more']:[];
 if(drawing==='brush')order=['finishDrawing','brushSettings'];
 else if(drawing==='pen')order=['finishDrawing','cancelDrawing'];
 else if((app.maskEditId||active()?.type==='raster')&&!isLayerLocked(active()))order.unshift('brush');
 const context=$('#mobileContext'),orderKey=order.join(' ');
 context.dataset.drawing=drawing;
 context.classList.toggle('mp-text-context',kind==='text');
 if(context.dataset.toolOrder!==orderKey){
  context.dataset.toolOrder=orderKey;
  context.innerHTML=order.map(key=>{
   const label=key==='position'&&kind==='text'?'Слой':mobileV36Label[key];
   const name=key==='paint'?'Оформление текста':label;
   return `<button type="button" data-mobile="${key}" title="${name}" aria-label="${name}"><span class="mp-action-symbol" aria-hidden="true">${mobileV36Icons[key]||({finishDrawing:'✓',cancelDrawing:'×',brushSettings:'⚙',brush:'✎'})[key]||'⌁'}</span><span>${label}</span></button>`;
  }).join('');
  context.scrollLeft=0;
 }
 for(const button of context.children)button.classList.toggle('mobile-active',button.dataset.mobile===mobileV36State.tool);
 $$('#mobilePrimary button').forEach(b=>{const key=b.dataset.mobile;const k={text:'font',image:'replace',shapes:'fill',layers:'layers',settings:'settings'}[key]||'more';const ico=b.querySelector('b');if(ico)ico.innerHTML=uiIcon(k)});
 if(!has&&mobileV36State.tool)mobileV36Close();
 const bubble=$('#quickBubble');bubble.dataset.mobileV36='true';if(!bubble.querySelector('[data-quick=more]'))bubble.insertAdjacentHTML('beforeend','<button type="button" data-quick="more" aria-label="Ещё">•••</button>');
 updateQuickBubble();
}
function mobileV36ResetView(){
 const area=$('#stageScroller'),column=area.closest('.stage-column');
 column.style.paddingBottom='';area.style.marginBottom='';
 const prior=mobileV36State.baseView;mobileV36State.baseView=null;
 if(app.editingId||mobileV36State.userViewAdjusted){mobileV36State.userViewAdjusted=false;paint();return}
 if(prior&&app.doc?.id===prior.docId){app.zoom=prior.zoom;app.lastZoom=prior.zoom;applyZoom();
  requestAnimationFrame(()=>{area.scrollLeft=prior.left;area.scrollTop=prior.top;paint()})}
}
function mobileV36ApplyView(){
 if(mobileRichFormatting||!mobileV36Small()||!app.doc)return;
 const area=$('#stageScroller'),column=area.closest('.stage-column'),sheet=mobileV36.querySelector('.mp-sheet')||(app.editingId?mobileV36.querySelector('.mp-pill'):null);
 if(!sheet){mobileV36ResetView();return}
 if(!mobileV36State.baseView)mobileV36State.baseView={docId:app.doc.id,zoom:app.zoom,left:area.scrollLeft,top:area.scrollTop};
 const base=mobileV36State.baseView;
 if(mobileV36Text()&&(mobileV36State.tool!=='effects'||app.editingId)){
  // Reserve space on the scroller, so the existing toolbar stays at the bottom.
  // Column padding would lift the toolbar underneath the property sheet.
  column.style.paddingBottom='';
  const toolbar=$('#mobileToolbars').getBoundingClientRect(),sheetRect=sheet.getBoundingClientRect();
  const covered=Math.max(sheetRect.height,toolbar.top-sheetRect.top);
  const available=Math.max(0,column.getBoundingClientRect().bottom-area.getBoundingClientRect().top-toolbar.height);
  // Reserving more than the stage can give would push the toolbar below the
  // sheet in a short viewport. Let the sheet cover the remainder instead.
  area.style.setProperty('margin-bottom',Math.min(Math.ceil(covered),Math.floor(available))+'px','important');
  mobileV36State.userViewAdjusted=true;
  requestAnimationFrame(()=>{syncMobileToolbarAnchor();positionInlineText();revealInlineText();paint()});return;
 }
 // Keep the bottom toolbar in its normal flow position. Padding on the entire stage column moves the
 // toolbar itself above the sheet, leaving the fixed sheet at the old dock
 // position and making the controls overlap.
 const sheetRect=sheet.getBoundingClientRect(),toolbar=$('#mobileToolbars').getBoundingClientRect();
 const sideSheet=sheet.classList.contains('mp-effect-color-editor')&&
  matchMedia('(min-width:600px) and (max-width:900px) and (max-height:460px) and (orientation:landscape) and (pointer:coarse)').matches;
 let covered=sideSheet?0:Math.max(0,toolbar.top-sheetRect.top);
 if(mobileV36State.tool==='effects'&&covered){
  const {paddingTop,paddingBottom}=getComputedStyle(area);
  const available=column.getBoundingClientRect().bottom-area.getBoundingClientRect().top-toolbar.height;
  covered=clamp(covered,0,Math.max(0,Math.floor(available-parseFloat(paddingTop)-parseFloat(paddingBottom))));
 }
 column.style.paddingBottom='';
 area.style.setProperty('margin-bottom',Math.ceil(covered)+'px','important');
 requestAnimationFrame(()=>{
  if(!mobileV36State.expanded||mobileV36State.baseView!==base||app.doc?.id!==base.docId)return;
  if(mobileV36State.tool==='effects')syncMobileToolbarAnchor();
  if(app.editingId||mobileV36State.userViewAdjusted){if(app.editingId)mobileV36State.userViewAdjusted=true;positionInlineText();revealInlineText();paint();return}
  const w=Math.max(80,area.clientWidth-16),h=Math.max(90,area.clientHeight-16);
  const proposed=Math.max(.04,Math.min(base.zoom,w/app.doc.width,h/app.doc.height));
  app.zoom=proposed;app.lastZoom=proposed;applyZoom();
  if(isArtboardSeries())seriesFocus(app.doc.activeSlideIndex||0);
  else centerStageCanvas();
  paint();
 });
}
function mobileV36Close(){
 if(mobileRichFormatting){
  mobileV36FinishInteraction(undefined,true);
  mobileListSettings.unmount();mobileTextPaint.unmount();
  mobileV36State.tool=null;
  mobileV36.className='';mobileV36.replaceChildren();
  return;
 }
 mobileV36State.picking=false;
 mobileListSettings.unmount();mobileTextPaint.unmount();editorPaintProjection(false);
 mobileTextFinishGesture();
 cancelRegionEffects(); mobileV36FinishInteraction();
 mobileV36State.fontTall=false;mobileV36State.fontSearch=false;
 mobileV36State.tool=null;mobileV36State.elementId=null;mobileTextPanelOwner=null;mobileV36State.expanded=false;mobileV36State.sub='';mobileV36State.query='';mobileV36State.fxColor=null;
 mobileV36.className='';mobileV36.innerHTML='';mobileV36ResetView();
 $$('#mobileContext button').forEach(b=>b.classList.remove('mobile-active'));
 if(app.editingId)requestAnimationFrame(()=>{positionInlineText();revealInlineText()});
}
function openMobileImageModes(){
 const e=active();if(!e||e.fillType!=='image'||!e.imageSrc){toast('У изображения нет заполнения');return}
 closeMobileOverlays('mobileProperties');
 mobileV36State.tool='imageModes';mobileV36State.elementId=e.id;mobileV36State.expanded=true;
 mobileV36.innerHTML=mobileV36Sheet('Заполнение изображения',`<div class="mp-grid three mobile-image-modes">
  ${[['fit','Fit','Подогнать'],['fill','Fill','Заполнить'],['crop','Crop','Обрезать']].map(([mode,name,desc])=>`<button type="button" class="mp-choice ${e.imageFit===mode?'active':''}" data-mp-image-mode="${mode}" title="${desc}">${name}</button>`).join('')}
 </div>`);
 mobileV36.className='mp-open';mobileV36ApplyView();
}
mobileV36.addEventListener('click',ev=>{const b=ev.target.closest('[data-mp-image-mode]');if(!b)return;
 ev.stopImmediatePropagation();const e=active();if(!e)return;const mode=b.dataset.mpImageMode;
 if(mode==='crop'){mobileV36Close();enterCrop();return}
 if(e.imageFit!==mode){e.imageFit=mode;e.cropX=0;e.cropY=0;e.cropZoom=1;e.cropRotation=0;delete e.cropFlipX;delete e.cropFlipY;commit('Режим заполнения '+mode);refreshInspector();}
 mobileV36Close();paint();
},true);
function mobileV36Open(tool,expanded){
 if(blockMobileRichTextAction())return;
 mobileTextFinishGesture();
 if(!mobileV36Small()||!app.doc||(!app.selectedIds.length&&!(tool==='effects'&&regionEffectsRequest())))return;
 mobileV36FinishInteraction();
 if(tool==='layers'){mobileV36Close();toggleMobileLayers();return}
 if(!['more','position'].includes(tool)&&active()?.type!=='text'&&picked().some(e=>isLayerLocked(e)))return rejectLocked();
 if(tool==='edit'){mobileV36Close();if(active()?.type==='text')openInlineText();else showInspector('settings');return}
 if(tool==='replace'){mobileV36Close();if(active()){app.pendingImage={kind:'fill',id:active().id};$('#imageInput').click()}return}
 if(tool==='crop'){mobileV36Close();openMobileImageModes();return}
 if(mobileTextSession?.composing){toast('Завершите ввод текста перед форматированием.');return}
 if(mobileV36State.tool===tool&&expanded===undefined){mobileV36Close();return}
 closeMobileOverlays('mobileProperties');closeToolPopovers();
 mobileV36SetTool(tool);
 if(tool==='position')mobileV36State.positionSelection=mobileV36PositionSelection();
 rememberInlineCaret();pauseInlineTextInput();mobileTextPanelOwner={doc:app.doc,slide:app.doc.activeSlideIndex,element:active(),session:mobileTextSession,revision:mobileTextSession?.revision||0};
 mobileV36State.expanded=expanded===undefined?!['font','size','color','opacity'].includes(tool):!!expanded;
 mobileV36Render();
}
function mobileV36SetTool(tool){
 if(mobileV36State.tool!==tool){mobileV36State.picking=false;mobileV36State.fxColor=null;mobileV36State.colorTab='solid';mobileV36State.activeStop=0;mobileV36State.richStop=null;mobileV36State.fontVariantFamily=null;mobileV36State.colorBodyScroll=0;mobileV36State.effectScroll=0;mobileV36State.fontTall=false;mobileV36State.fontSearch=false;mobileV36State.userViewAdjusted=false;mobileV36State.sub='';mobileV36State.query='';mobileV36State.effectId=null;mobileV36State.tab=tool==='position'?'sort':'solid'}
 mobileV36State.tool=tool;mobileV36State.elementId=app.selected;
}
function mobileV36Expand(){mobileV36State.expanded=true;mobileV36Render()}
function mobileV36Back(){
 mobileListSettings.cancel();
 mobileTextFinishGesture();
 const s=mobileV36State;
 if(s.picking){s.picking=false;mobileV36Render();return}
 if(mobileRichFormatting&&s.tool==='color'&&s.colorTab==='gradient'&&s.sub==='colorEdit'){s.sub='gradientSettings';mobileV36Render();return}
 if(mobileRichFormatting&&s.sub==='gradientSettings'){s.sub='';s.colorTab='solid';mobileV36Render();return}
 if(s.tool==='format'&&s.sub==='listSettings'&&mobileListSettings.back())return;
 if(mobileTextPaintTitles[s.sub]&&mobileTextPaint.back())return;
 if(mobileRichFormatting&&['strokeColor','underlineColor'].includes(s.sub)){
  s.sub=s.sub==='strokeColor'?'strokeSettings':'underlineSettings';mobileV36Render();
  mobileV36.querySelector('[data-mp-paint-color]')?.focus({preventScroll:true});
  return;
 }
 if(['format','paint'].includes(s.tool)&&s.sub){s.sub='';mobileV36Render()}
 else if(s.sub==='colorEdit'){
  const fx=s.fxColor;
  s.sub=fx?'effectSettings':'';s.fxColor=null;s.colorTab='solid';s.expanded=!s.colorFromPill;mobileV36Render();
  if(fx){
   const settings=mobileV36.querySelector('.mp-effect-settings .mp-body');
   if(settings)settings.scrollTop=s.effectSettingsScroll;
   settings?.querySelector(`[data-mp-fx-pick][data-mp-color-key="${fx.key}"]`)?.focus({preventScroll:true});
  }
  const body=mobileV36.querySelector('.mp-text-palette .mp-body');if(body)body.scrollTop=s.colorBodyScroll;
 }
 else if(s.sub==='effectSettings'){s.sub='';mobileV36Render()}
 else if(s.expanded&&['font','color'].includes(s.tool)){s.expanded=false;s.sub='';mobileV36Render()}
 else mobileV36Close();
}
function rejectMobilePanelTarget(key,allowLocked=false){
 if(!mobileRichFormatting)return rejectMobileTextTarget(key,allowLocked);
 return mobilePanelTarget(key).kind==='unsupported';
}
function mobileV36Property(key,val,done=false){
 if(mobileRichFormatting){
  const ticket=mobileV36Interaction?.richTarget;
  mobileRichFormatting.session.format(key,val,ticket,!!ticket);
  return;
 }
 if(!active()||rejectMobileTextTarget(key))return;
 if(key==='opacity'&&mobileV36Text()&&app.inlineSession){mobileTextPreviewGesture(key,val,done,mobileTextTarget(key));return}
 changeProperty(key,val,done);
}
function mobileV36Commit(){commit();refreshLayers()}
function mobileV36FontChip(f){return `<button class="mp-font-chip" data-mp-font="${mobileV36Escape(f)}" style="font-family:${mobileV36Escape(JSON.stringify(f))}">${mobileV36Escape(fontFamilyLabel(f))}</button>`}
function mobileV36Colors(){const vals=[];const add=c=>{if(typeof c==='string'&&/^#[0-9a-fA-F]{6}$/.test(c)&&!vals.some(v=>v.toLowerCase()===c.toLowerCase()))vals.push(c)};
 (app.doc?.elements||[]).forEach(e=>{add(e.textColor);add(e.fill);add(e.fill2);add(e.stroke);(e.gradientStops||[]).forEach(s=>add(s.color))});
 (app.doc?.palette||[]).forEach(p=>add(typeof p==='string'?p:p.color));
 if(!vals.length) ['#000000','#ffffff','#7857de','#d4fc15'].forEach(add);
 return vals.slice(0,40)
}
function mobileV36ColorKey(){return mobileV36Text()?'textColor':'fill'}
function mobileV36Swatch(c,compact=false,current,marker=false){
 const e=mobilePanelElement(),color=current??(e?.type==='text'?'':e?.[mobileV36ColorKey()]||'#000000');
 const hex=mobileV36Escape(c),pressed=color.toLowerCase()===c.toLowerCase();
 const binding=marker?`data-mp-list-key="listMarkerColor" data-mp-list-value="${hex}"`:`data-mp-swatch="${hex}"`;
 const ring=mobileRichFormatting&&compact?`;--mp-swatch-ring:${relativeLuminance(c)>.179?'#000':'#fff'}`:'';
 return `<button type="button" class="mp-swatch ${pressed?'active':''}" ${binding} title="${hex}" aria-label="${hex}" ${mobileRichFormatting?`aria-pressed="${pressed}"`:''}
  ${compact?`style="--mp-swatch-color:${hex}${ring}"><span class="mp-color-glyph" aria-hidden="true"></span>`:`style="background:${hex}">`}</button>`;
}
function mobileV36Stepper(key,val,min,max,step){return `<div class="mp-stepper"><button data-mp-step="${key}" data-dir="-1" title="Уменьшить">−</button><input data-mp-key="${key}" aria-label="${key==='fontSize'?'Размер, px':'Прозрачность, %'}" enterkeyhint="done" type="number" inputmode="decimal" value="${val}" ${mobileRangeKeys.has(key)?mobileV36StyleAttributes(key):''} min="${min}" max="${max}" step="${step}"><button data-mp-step="${key}" data-dir="1" title="Увеличить">+</button></div>`}
function mobileV36SizePosition(value){value=clamp(value,1,500);return value<=100?(value-1)*4:396+(value-100)*.25}
function mobileV36SizeValue(position){return Math.round(position<=396?1+position/4:100+(position-396)*4)}
function mobileV36Slider(key,val,min,max,step,label=mobileV36Label[key]||key){if(key==='fontSize')return `<input data-mp-key="fontSize" data-mp-size-scale="1" type="range" min="0" max="496" step="1" value="${mobileV36SizePosition(Number(val)||24)}" aria-label="Размер" aria-valuetext="${val===''?'Разные':val+' px'}" ${mobileV36StyleAttributes(key)}>`;return `<input data-mp-key="${key}" type="range" min="${min}" max="${max}" step="${step}" value="${val}" aria-label="${label}" ${mobileRangeKeys.has(key)?mobileV36StyleAttributes(key):''} aria-valuetext="${val===''?'Разные':val}">`}
function mobileV36Pill(content,className=''){return `<div class="mp-pill ${className}">${content}</div>`}
function mobileV36Sheet(title,content,opts={}){return `<section class="mp-sheet ${opts.className||(title==='Шрифт'?'mp-font-sheet':title==='Формат'?'mp-format-sheet':title==='Расположение'?'mp-position-sheet':title==='Интервалы'?'mp-spacing-sheet':title==='Обводка'?'mp-stroke-sheet':(opts.colorEditor?'mp-color-editor':''))}" role="dialog" aria-label="${mobileV36Escape(title)}"><div class="mp-grab"></div><div class="mp-head">${opts.back?'<button data-mp-action="back" aria-label="Назад">←</button>':'<span aria-hidden="true"></span>'}<strong>${mobileV36Escape(title)}</strong><button data-mp-action="done" aria-label="Готово">✓</button></div><div class="mp-body">${content}</div></section>`}
function mobileV36Tabs(options,selected){return `<div class="mp-tabs">${options.map(([id,label])=>`<button data-mp-tab="${id}" class="${id===selected?'active':''}" aria-pressed="${id===selected}">${label}</button>`).join('')}</div>`}
// Height gestures are confined to the font sheet handle and never reserve canvas space.
function mobileFontHeight(){
 const sheet=mobileV36.querySelector('.mp-font-sheet');if(!sheet)return;
 if(mobileRichFormatting){
  sheet.style.setProperty('--font-height','min(300px, calc(var(--rich-sheet-height) + 32px))');
 }else{
  const vv=window.visualViewport,top=vv?.offsetTop||0;
  const bottom=Math.min(sheet.parentElement.getBoundingClientRect().bottom,(vv?.offsetTop||0)+(vv?.height||innerHeight));
  sheet.style.transform=`translateY(-${Math.max(0,sheet.parentElement.getBoundingClientRect().bottom-bottom)}px)`;
  const header=$('.stage-toolbar').getBoundingClientRect().bottom||top;
  const available=Math.max(0,bottom-Math.max(top,header)-8);
  sheet.style.setProperty('--font-height',Math.min((vv?.height||innerHeight)*.78,available)+'px');
 }
 sheet.classList.toggle('mp-font-tall',!!mobileV36State.fontTall);
 const grab=sheet.querySelector('.mp-grab');grab.setAttribute('role','button');grab.setAttribute('tabindex','0');grab.setAttribute('aria-label','Раскрыть или свернуть список шрифтов');grab.setAttribute('aria-expanded',String(!!mobileV36State.fontTall));
}
let mobileFontGesture=null;
mobileV36.addEventListener('pointerdown',ev=>{const grab=ev.target.closest('.mp-font-sheet .mp-grab');if(!grab)return;ev.preventDefault();ev.stopPropagation();grab.setPointerCapture(ev.pointerId);mobileFontGesture={id:ev.pointerId,y:ev.clientY};});
mobileV36.addEventListener('pointerup',ev=>{if(!mobileFontGesture||mobileFontGesture.id!==ev.pointerId)return;const delta=ev.clientY-mobileFontGesture.y;mobileFontGesture=null;ev.preventDefault();ev.stopPropagation();if(Math.abs(delta)<8)mobileV36State.fontTall=!mobileV36State.fontTall;else if(Math.abs(delta)>=32)mobileV36State.fontTall=delta<0;mobileFontHeight();});
mobileV36.addEventListener('pointercancel',()=>{mobileFontGesture=null;});
mobileV36.addEventListener('keydown',ev=>{if(ev.target.matches('.mp-font-sheet .mp-grab')&&['Enter',' '].includes(ev.key)){ev.preventDefault();mobileV36State.fontTall=!mobileV36State.fontTall;mobileFontHeight();}});
window.visualViewport?.addEventListener('resize',mobileFontHeight);
window.visualViewport?.addEventListener('scroll',mobileFontHeight);
window.addEventListener('resize',mobileFontHeight);
function mobilePanelFontVariants(family){
 return mobileRichFormatting?mobileRichFontVariants(family):fontVariants(family);
}
function mobilePanelFontUnavailable(family){
 return mobileRichFormatting?!mobileRichFontVariants(family).length:v41FontUnavailable(family);
}
function mobileV36FontRows(category,filter){
 const family=mobileV36StyleValue('fontFamily');
 return v41FontsByCategory(category).filter(name=>fontFamilyLabel(name).toLowerCase().includes(filter)).map(name=>{
  const unavailable=mobilePanelFontUnavailable(name);
  const cloudStatus=cloudLibraryHost.fontsUI?.statusFor(name);
  const tag=fontCloudTags[cloudStatus];
  const variants=!unavailable&&mobileV36State.fontVariantFamily===name?mobilePanelFontVariants(name):[];
  return `<button class="mp-font-row ${family===name?'active':''}" data-mp-font="${mobileV36Escape(name)}"><span><strong class="mp-previewfont" style="font-family:${mobileV36Escape(JSON.stringify(name))}">${mobileV36Escape(fontFamilyLabel(name))}</strong></span>${unavailable?'<span class="mp-font-indicator">Недоступен</span>':tag?`<span class="mp-font-indicator mp-font-cloud-tag">${tag}</span>`:`<span class="mp-font-indicator" aria-hidden="true">${family===name?'✓':'›'}</span>`}</button>${variants.length?`<div class="mp-variant-inline">${variants.map(([id,label])=>`<button data-mp-variant="${mobileV36Escape(id)}">${mobileV36Escape(label)}</button>`).join('')}</div>`:''}`;
 }).join('')||'<div class="mp-dim">В этой категории нет шрифтов</div>';
}
function mobileV36FontPanel(){
 const category=mobileV36State.fontCategory||'all',filter=mobileV36State.query.toLowerCase().trim();
 return mobileV36Sheet('Шрифт',`<div class="mp-text-status" data-mp-font-state role="status" hidden></div><div class="mp-source mp-font-categories">${mobileV36State.fontSearch?`<input data-mp-search="font" type="search" aria-label="Поиск шрифта" placeholder="Поиск шрифта…" value="${mobileV36Escape(mobileV36State.query)}"><button data-mp-action="fontSearchClose" aria-label="Закрыть поиск">×</button>`:`<select data-mp-font-category="1" aria-label="Категория шрифтов">${v41FontCategories.map(([id,label])=>`<option value="${id}" ${category===id?'selected':''}>${label}</option>`).join('')}</select><button data-mp-action="fontSearch" aria-label="Поиск шрифта">${uiIcon('search')}</button>`}${mobileRichFormatting?'':`<button data-mp-action="fontImport" aria-label="Загрузить шрифт">+</button>`}</div><div class="mp-font-scroll" data-mp-font-scope="${mobileV36Escape(JSON.stringify([category,filter]))}">${mobileV36FontRows(category,filter)}</div>`,{back:true})
}
const mobileV36ColorPresets=['#000000','#232323','#545454','#858585','#bababa','#ffffff','#ff4545','#ff849d','#ff76a8','#ad77ef','#7956eb','#4720ce','#0086c3','#04bce2','#69deed','#a4e8f2','#006b64','#16b38b','#46d47e','#b3ea2f','#d4fc15','#f3e43c','#ffbb43','#fa823b'];
const mobileGradientDirections=[['0','↕','Вертикальный'],['90','↔','Горизонтальный'],['45','⤡','Диагональ ↗'],['135','⤢','Диагональ ↘'],['radial','◉','Радиальный']];
const mobileGradientRangeReason='Градиент · Весь слой. Снимите выделение для настройки заливки.';
const mobileGradientStops=e=>readGradientStops(e).map((stop,index)=>({...stop,key:stop.id||'legacy:'+e.id+':'+index}));
function mobileRichGradientStop(e){
 const stops=mobileGradientStops(e);
 return stops.find(stop=>stop.key===mobileV36State.richStop)||stops[0];
}
function setMobileGradientDirection(e,direction){
 if(direction==='radial')e.gradientMode='radial';
 else{e.gradientMode='linear';e.gradientAngle=Number(direction);delete e.gradientStart;delete e.gradientEnd}
 gradientGeometry(e);
}
function setMobileGradientPreset(e,fill,fill2){
 Object.assign(e,{fill,fill2,fillType:'gradient',gradientStops:[{pos:0,color:fill,alpha:100},{pos:100,color:fill2,alpha:100}]});
 setMobileGradientDirection(e,'90');
 gradientStops(e);
 return e;
}
function mobileV36GradientField(label,key,value,{min=0,max=100,step=1,id=''}={}){
 const attrs=`data-mp-gradient-field="${key}" data-mp-stop-id="${html(id)}" min="${min}" max="${max}" value="${value}"`;
 return `<div class="mp-text-number"><label for="mp-gradient-${key}">${label}</label>
  <input type="range" ${attrs} step="${step}" aria-label="${label}, ползунок">
  <input id="mp-gradient-${key}" type="number" ${attrs} step="any" inputmode="decimal" enterkeyhint="done"></div>`;
}
function mobileV36GradientPanel(){
 const e=mobilePanelElement(),target=mobilePanelTarget(),enabled=e.fillType==='gradient',stop=mobileRichGradientStop(e),stops=mobileGradientStops(e);
 const {a,b}=readGradientGeometry(e);
 const position=(p,axis)=>Number((100*p[axis]/(axis==='x'?e.w:e.h)).toFixed(2));
 const geometry=[['startX','Начало X, %',a,'x'],['startY','Начало Y, %',a,'y'],['endX','Конец X, %',b,'x'],['endY','Конец Y, %',b,'y']];
 return mobileV36Sheet('Заливка текста',`<p data-mp-gradient-scope class="mp-text-status" role="status">${target.kind==='range'?mobileGradientRangeReason:'Весь слой'}</p>
  <fieldset data-mp-gradient-controls ${target.kind!=='layer'?'disabled':''}>
  <div class="mp-tabs"><button type="button" data-mp-fill-mode="solid" aria-pressed="${!enabled}">Сплошная</button>
   <button type="button" data-mp-fill-mode="gradient" aria-pressed="${enabled}">Градиент</button></div>
  ${enabled?`<div class="mp-gradient-directions" role="group" aria-label="Направление градиента">
   ${mobileGradientDirections.map(([key,glyph,label])=>`<button type="button" class="mp-choice" data-mp-gradient-style="${key}" aria-label="${label}" aria-pressed="${e.gradientMode==='radial'?key==='radial':Number(key)===(e.gradientAngle??90)}">${glyph}</button>`).join('')}</div>
  <div class="mp-gradient-track" aria-label="Точки градиента">
   <div class="mp-gradient-track-paint" style="background:${gradientCSS({...e,gradientMode:'linear'})}"></div>
   ${stops.map((entry,index)=>`<button type="button" class="cp-gstop" data-mp-gradient-stop="${html(entry.key)}" aria-label="Точка ${index+1}" aria-pressed="${entry.key===stop.key}" style="left:${entry.pos}%;--stop:${hexAlpha(entry.color,entry.alpha)}"></button>`).join('')}</div>
  <div class="mp-line mp-gradient-actions">
   <select data-mp-gradient-select aria-label="Выбрать точку градиента">${stops.map((entry,index)=>
    `<option value="${html(entry.key)}" ${entry.key===stop.key?'selected':''}>Точка ${index+1}</option>`).join('')}</select>
   <button type="button" class="mp-choice" data-mp-action="stopColor">Цвет точки</button>
   <button type="button" class="mp-choice" data-mp-action="addStop" aria-label="Добавить точку градиента" ${stops.length>=12?'disabled':''}>${uiIcon('plus')}</button>
   <button type="button" class="mp-choice" data-mp-action="removeStop" aria-label="Удалить точку градиента" ${stops.length<=2?'disabled':''}>${uiIcon('delete')}</button></div>
  ${mobileV36GradientField('Позиция точки, %','pos',stop.pos,{id:stop.key})}
  ${mobileV36GradientField('Непрозрачность точки, %','alpha',stop.alpha,{id:stop.key})}
  ${mobileV36NumericRow('Непрозрачность заливки, %','fillOpacity',e.fillOpacity??100,[0,100,1])}
  <details><summary>Координаты градиента</summary>
   ${geometry.map(([key,label,p,axis])=>mobileV36GradientField(label,key,position(p,axis),{min:-300,max:400,step:.1})).join('')}</details>`:''}</fieldset>`,
  {back:true,className:'mp-text-compact mp-gradient-settings'});
}
function mobileV36ModifyGradient(update,ticket,preview=false){
 return mobileRichFormatting.session.formatModel((e,target)=>{
  if(target.kind!=='layer')return null;
  return update(e);
 },ticket,preview);
}
function mobileV36UpdateGradientStop(e,id,key,value){
 if(e.fillType!=='gradient')return null;
 const stops=mobileGradientStops(e),stop=stops.find(entry=>entry.key===id);
 if(!stop)return null;
 // Legacy stops can be addressed by their read-only sorted position until
 // the first stop edit gives them IDs. Preserve the selected instance on crossing.
 if(!stop.id){
  e.gradientStops=stops.map(({key,...entry})=>({...entry,id:entry.id||key}));
 }
 const stored=gradientStops(e).find(entry=>entry.id===(stop.id||stop.key));
 if(key==='remove')e.gradientStops=e.gradientStops.filter(entry=>entry!==stored);
 else stored[key]=value;
 return e;
}
function mobileV36RichColorTarget(){
 const s=mobileV36State;
 if(s.fxColor)return {effect:{...s.fxColor}};
 if(s.sub==='strokeColor')return {stroke:true};
 if(s.sub==='underlineColor')return {underline:true};
 if(s.tool==='color'&&s.colorTab==='gradient'&&s.sub==='colorEdit')return {stop:mobileRichGradientStop(mobilePanelElement()).key};
 return {};
}
function mobileV36ApplyRichColor(binding,color,ticket,preview=false){
 if(!/^#[\da-f]{6}$/i.test(color))return false;
 color=color.toLowerCase();
 if(binding.list)return applyRichListSetting(ticket,binding.list,'listMarkerColor',color);
 if(binding.effect)return mobileV36ChangeRichEffect(binding.effect,color,ticket,preview);
 if(binding.stroke)return mobileRichFormatting.session.format('stroke',color,ticket,preview);
 if(binding.underline){
  if(mobileV36State.sub!=='underlineColor')return false;
  return applyRichTextPaint('underlineSettings','underlineColor',color,ticket,preview);
 }
 if(binding.stop)return mobileV36ModifyGradient(e=>mobileV36UpdateGradientStop(e,binding.stop,'color',color),ticket,preview);
 if(mobileRichFormatting.session.confirmedValue().fillType==='gradient')return false;
 return mobileRichFormatting.session.format('textColor',color,ticket,preview);
}
function mobileV36ColorPalettes(hex,includePhotos=false,marker=false,presets=includePhotos||marker){
 const {savedColors,usedColors}=pickerPaletteColors(true);
 const rich=!!mobileRichFormatting;
 const palette=(label,colors)=>colors.length?`<section><div class="mp-subtitle">${label}</div>
  <div class="mp-swatches" role="group" aria-label="${label}" ${rich?'data-rich-scroll':''}>${colors.map(c=>mobileV36Swatch(c,rich,hex,marker)).join('')}</div></section>`:'';
 return `<div class="${rich?'mp-rich-color-palettes':'mp-effect-palettes'}">
  ${palette('Цвета проекта',usedColors)}${palette('Сохранённые цвета',savedColors)}
  ${rich&&includePhotos?palette('Цвета с фото',mobileV36PhotoColors()):''}${rich&&presets?palette('Готовые цвета',mobileV36ColorPresets):''}</div>`;
}

function mobileV36ColorPanel(){if(mobileV36State.sub==='gradientSettings')return mobileV36GradientPanel();
 if(mobileV36State.sub==='colorEdit')return mobileV36ColorEditor();
 if(mobileV36Text())return mobileV36TextPalette();
 const photocolors=mobileV36PhotoColors();
 return mobileV36Sheet('Цвет текста',`<input data-mp-search="color" type="search" placeholder="Поиск цвета или #HEX" value="${mobileV36Escape(mobileV36State.query)}"><div class="mp-subtitle">Цвета в этом дизайне</div><div class="mp-swatches" style="flex-wrap:wrap;overflow:visible">${mobileV36Colors().filter(c=>!mobileV36State.query||c.toLowerCase().includes(mobileV36State.query.toLowerCase())).map(c=>mobileV36Swatch(c)).join('')}</div><div class="mp-subtitle">Цвета с фото</div><div class="mp-swatches" style="flex-wrap:wrap;overflow:visible">${photocolors.length?photocolors.map(c=>mobileV36Swatch(c)).join(''):'<span class="mp-dim">Нет загруженных фото для извлечения оттенков</span>'}</div><div class="mp-subtitle">Готовые цвета</div><div class="mp-swatches" style="flex-wrap:wrap;overflow:visible">${mobileV36ColorPresets.map(c=>mobileV36Swatch(c)).join('')}</div><div class="mp-subtitle">Градиенты</div><div class="mp-horizontal">${[['#7956eb','#48bcef'],['#f36b9a','#facb48'],['#74e2dd','#1663c9'],['#f8f4f5','#554c6b']].map(([a,b])=>`<button class="mp-gradient-chip" data-mp-gradient="${a},${b}" style="background:linear-gradient(110deg,${a},${b})"></button>`).join('')}</div><button data-mp-action="colorEdit" class="mp-btn-wide">✚ Настроить свой цвет / градиент</button>`,{back:true})}
function mobileV36TextPalette(){
 const rich=!!mobileRichFormatting;
 const {savedColors,usedColors}=rich?pickerPaletteColors():{};
 const photos=mobileV36PhotoColors(),state=mobileV36Style('textColor'),gradient=mobilePanelElement().fillType==='gradient';
 const swatches=(label,values)=>values.length?`<div class="mp-subtitle">${label}</div><div class="mp-swatches" role="group" aria-label="${label}" ${rich?'data-rich-scroll':''}>${values.map(c=>mobileV36Swatch(c,rich)).join('')}</div>`:'';
 const palettes=(rich?swatches('Сохранённые цвета',savedColors)+swatches('Цвета проекта',usedColors):swatches('Цвета дизайна',mobileV36Colors()))+
  swatches('Цвета с фото',photos)+swatches('Готовые цвета',mobileV36ColorPresets);
 return mobileV36Sheet('Цвет текста',`
 <button type="button" class="mp-btn-wide" data-mp-action="colorEdit">${rich?(gradient?'Настроить градиент':'Свой цвет'):'Свой цвет или градиент'}</button>
 ${rich&&!gradient?`<button type="button" class="mp-btn-wide" data-mp-action="gradientSettings">Заливка и градиент · Весь слой</button>`:''}
 ${state.reason?`<div class="mp-text-status" role="status">${mobileV36Escape(state.reason)}</div>`:''}
 ${rich?`<div class="mp-rich-color-palettes">${palettes}</div>`:palettes}
 <div class="mp-subtitle">Градиенты · Весь слой</div><div class="mp-horizontal" role="group" aria-label="Градиенты · Весь слой">${[['#7956eb','#48bcef'],['#f36b9a','#facb48'],['#74e2dd','#1663c9'],['#f8f4f5','#554c6b']].map(([a,b])=>`<button class="mp-gradient-chip" data-mp-gradient="${a},${b}" ${rich&&mobilePanelTarget().kind!=='layer'?'disabled':''} aria-label="Градиент ${a} → ${b} · Весь слой" style="background:linear-gradient(110deg,${a},${b})"></button>`).join('')}</div>`,{back:true,className:'mp-text-compact mp-text-palette'});
}
function mobileV36HexToHSV(hex){const n=parseInt(hex.replace('#',''),16),r=(n>>16)/255,g=((n>>8)&255)/255,b=(n&255)/255;const mx=Math.max(r,g,b),mn=Math.min(r,g,b),diff=mx-mn;let h=0;if(diff){if(mx===r)h=((g-b)/diff)%6;else if(mx===g)h=(b-r)/diff+2;else h=(r-g)/diff+4;h=(h*60+360)%360}return [h,mx?diff/mx:0,mx]}
function mobileV36HSVToHex(h,s,v){const c=v*s,x=c*(1-Math.abs((h/60)%2-1)),m=v-c;let [r,g,b]=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];return '#'+[r+m,g+m,b+m].map(z=>Math.round(z*255).toString(16).padStart(2,'0')).join('').toUpperCase()}
function mobileV36InitColor(){
 const s=mobileV36State,e=mobilePanelElement(),fx=s.fxColor;
 const color=fx?effectColorBinding(fx.type,fx.key,fx.id,e).color:
  mobileRichFormatting&&s.colorTab==='gradient'&&e?.type==='text'?mobileRichGradientStop(e).color:
  s.colorTab==='gradient'&&e?.type==='text'?(e.gradientStops?.[s.activeStop]?.color||(s.activeStop?e.fill2:e.fill)):
  s.sub==='strokeColor'?mobileV36StyleValue('stroke'):
  s.sub==='underlineColor'?mobileUnderlineColorState(e).value:
  e?.type==='text'?mobileV36StyleValue('textColor'):e?.[mobileV36ColorKey()];
 [s.hue,s.sat,s.value]=mobileV36HexToHSV(color||'#7857DE');
}
function mobileUnderlineColorState(element){
 const target=mobilePanelTarget();
 if(target.kind==='unsupported')return {reason:target.reason};
 const paint=mobileTextPaintState('underlineSettings',{element,range:target.kind==='range'?target:null});
 if(paint.reason)return {reason:paint.reason};
 const state=paint.state,value=state.underlineColorEffective;
 return {kind:state.underlineColor==='mixed'||value==='mixed'?'mixed':'value',value:value==='mixed'?null:value,
  inkOpacity:state.underlineOpacityEffective};
}
function mobileV36ColorEditor(){
 const state=mobileV36State,e=mobilePanelElement(),underline=state.sub==='underlineColor';
 const hex=mobileV36HSVToHex(state.hue,state.sat,state.value),gradient=!state.fxColor&&state.colorTab==='gradient';
 const styleState=underline?mobileUnderlineColorState(e):
  !gradient&&!state.fxColor&&e.type==='text'?mobileV36Style(state.sub==='strokeColor'?'stroke':'textColor'):null;
 const mixed=styleState?.kind==='mixed',unavailable=styleState?.reason,textEditor=!state.fxColor&&e.type==='text';
 const color=gradient&&!mobileRichFormatting?`<div class="mp-subtitle">Цвета градиента</div><div class="mp-line">${(e.gradientStops?.length?e.gradientStops:[{pos:0,color:e.fill||'#7857de'},{pos:100,color:e.fill2||'#2c4fea'}]).map((s,i)=>`<button class="mp-swatch ${state.activeStop===i?'active':''}" data-mp-stop="${i}" aria-label="Точка ${i+1} · ${s.color}" style="background:${s.color}"></button>`).join('')}<button class="mp-circle" data-mp-action="addStop">+</button></div><div class="mp-subtitle">Стиль</div><div class="mp-horizontal">${mobileGradientDirections.map(([v,label])=>`<button class="mp-gradient-chip ${(v==='radial'?e.gradientMode==='radial':e.gradientAngle===Number(v))?'active':''}" data-mp-gradient-style="${v}" style="font-size:23px;color:white;text-shadow:0 1px 4px #222;background:${v==='radial'?`radial-gradient(circle,${e.fill||'#7857de'},${e.fill2||'#bcb9fe'})`:`linear-gradient(${Number(v)}deg,${e.fill||'#7857de'},${e.fill2||'#bcb9fe'})`}">${label}</button>`).join('')}</div>`:'';
 const fields=mobileColorFields({
   plane:'data-mp-plane="1"',hue:'data-mp-hue="1"',hex:'data-mp-hex="1"',preview:'data-mp-preview="1"',sampleByHue:!!mobileRichFormatting
 },[state.hue,state.sat,state.value],mixed?'':hex,mixed?'Разные':'#RRGGBB',
 `<button type="button" class="mp-circle mp-eyedropper" data-mp-action="eyedropper" aria-label="Пипетка" title="Пипетка">${uiIcon('mobilePipette')}</button>`);
 if(mobileRichFormatting){
  const stroke=state.sub==='strokeColor';
  const opacity=state.fxColor?mobileEffectOpacity(state.fxColor):null;
  const title=state.fxColor?(state.fxColor.key==='color2'?'Второй цвет эффекта':'Цвет эффекта'):
   gradient?'Цвет точки градиента':stroke?'Цвет обводки':underline?'Цвет подчёркивания':'Свой цвет';
  let alpha='',scope='';
  if(state.fxColor){
   scope='<p class="mp-text-status">Весь слой</p>';
   if(opacity){
    const attrs=`data-mp-effect-alpha data-mp-effect-type="${state.fxColor.type}" data-mp-effect-id="${html(state.fxColor.id||'')}" min="0" max="100" value="${opacity.target[opacity.key]??100}"`;
    alpha=`<div class="mp-text-number mp-effect-color-alpha">
     <label for="mp-effect-color-alpha">Непрозрачность, %</label><input type="range" aria-label="Непрозрачность, ползунок" ${attrs} step="1">
     <input id="mp-effect-color-alpha" type="number" ${attrs} step="any" inputmode="decimal" enterkeyhint="done"></div>`;
   }
  }else if(gradient){
   const stop=mobileRichGradientStop(e);
   scope='<p data-mp-gradient-scope class="mp-text-status" role="status">Весь слой</p>';
   alpha=mobileV36GradientField('Непрозрачность точки, %','alpha',stop.alpha,{id:stop.key});
  }else if(underline){
   scope='<p class="mp-text-status" data-mp-underline-color-scope role="status"></p>';
   alpha=mobileTextPaintUnderlineOpacity();
  }else{
   const key=stroke?'strokeOpacity':'fillOpacity';
   alpha=mobileV36NumericRow('Непрозрачность, %',key,mobileV36StyleValue(key),[0,100,1]);
   if(stroke)scope=`<p class="mp-text-status" data-mp-stroke-color-scope role="status"></p>`;
  }
  const picker=`<div class="mp-rich-color-fields">${fields}</div>${alpha}${mobileV36ColorPalettes(styleState?.kind==='mixed'?'':hex,gradient,false,gradient||underline)}`;
  return mobileV36Sheet(title,scope+(styleState?.reason?`<p class="mp-text-status" role="status">${html(styleState.reason)}</p>`:
   gradient?`<fieldset data-mp-gradient-controls>${picker}</fieldset>`:picker),
   {back:true,className:'mp-text-compact mp-rich-color-editor'});
 }
 if(state.fxColor){
  const opacity=mobileEffectOpacity(state.fxColor),value=opacity?.target[opacity.key]??100;
  const attrs=`data-mp-effect-alpha data-mp-effect-type="${state.fxColor.type}" data-mp-effect-id="${html(state.fxColor.id||'')}" min="0" max="100" value="${value}"`;
  const alpha=opacity?`<label class="mp-effect-alpha"><span>Непрозрачность</span><input type="range" ${attrs} step="1"><output>${value}%</output></label>`:'';
  return mobileV36Sheet('Свой цвет',`<div><div class="mp-text-color-fields">${fields}</div>${alpha}</div>
   ${mobileV36ColorPalettes(hex)}`,{back:true,className:'mp-text-compact mp-effect-color-editor'});
 }
 if(!textEditor)return mobileV36Sheet(gradient?'Редактор градиента':hex,fields+color+mobileV36Tabs([['solid','Цвет'],['gradient','Градиент']],state.colorTab),{back:true,colorEditor:true});
 const tabs=mobileV36Tabs([['solid','Цвет'],['gradient','Градиент · Весь слой']],state.colorTab);
 return mobileV36Sheet(gradient?'Редактор градиента':'Свой цвет',`${tabs}
 ${unavailable?`<div class="mp-text-status" role="status">${mobileV36Escape(unavailable)}</div>`:`<div class="mp-text-color-fields">${fields}</div>`}
 ${color}`,{back:true,className:'mp-text-compact mp-text-color-editor'});
}
function mobileV36PhotoColors(){const colors=[];try{
 for(const e of app.doc.elements.filter(x=>(x.type==='image'||x.imageSrc)&&x.imageSrc).slice(0,5)){
  const im=getImage(e.imageSrc);if(!im||!im.complete||!im.naturalWidth)continue;
  const c=document.createElement('canvas');c.width=24;c.height=24;const g=c.getContext('2d',{willReadFrequently:true});g.drawImage(im,0,0,24,24);const d=g.getImageData(0,0,24,24).data;
  for(let i=0;i<d.length;i+=72){if(d[i+3]<230)continue;const r=Math.round(d[i]/32)*32,gg=Math.round(d[i+1]/32)*32,b=Math.round(d[i+2]/32)*32;const hex='#'+[r,gg,b].map(n=>Math.min(255,n).toString(16).padStart(2,'0')).join('');if(!colors.includes(hex))colors.push(hex)}
 } }catch(e){console.warn('Фото-палитра недоступна',e)}return colors.slice(0,16)}
function mobileV36ApplyColor(c,final=true){if(mobileRichFormatting){
 const interaction=mobileV36Interaction;
 return mobileV36ApplyRichColor(interaction?.color??mobileV36RichColorTarget(),c,interaction?.richTarget,!!interaction?.richTarget);
 }if(!/^#[0-9a-fA-F]{6}$/.test(c)){if(final)mobileTextCancelGesture();return}const e=active();if(!e||rejectMobileTextTarget(mobileV36State.fxColor||mobileV36State.colorTab==='gradient'?'fill':'textColor'))return;
 if(!mobileV36State.fxColor&&mobileV36State.colorTab!=='gradient'&&styleInlineSelection('textColor',c,final)){mobileV36State.hue=mobileV36HexToHSV(c)[0];return}
 if(mobileV36State.fxColor){
  const target=mobileV36State.fxColor,{effect,legacyKey}=effectColorBinding(target.type,target.key,target.id);
  const owner=target.id?(effect?.id===target.id?effect:null):(legacyKey?e:null);
  if(!owner)return;
  const key=target.id?target.key:legacyKey,color=normalizeHex(c);
  if(normalizeHex(owner[key])!==color)owner[key]=color;
  if(final)mobileV36CommitEffect('Цвет эффекта');else{paint();saveSoon()}
  return;
 }
 else if(mobileV36State.sub==='colorEdit'&&mobileV36State.colorTab==='gradient'){
  e.fillType='gradient';e.gradientMode=e.gradientMode||'linear';e.gradientStops||=[{pos:0,color:e.fill||c,alpha:100},{pos:100,color:e.fill2||c,alpha:100}];gradientStops(e);gradientGeometry(e);
  const at=Math.min(e.gradientStops.length-1,mobileV36State.activeStop);e.gradientStops[at].color=normalizeHex(c);if(at===0)e.fill=c;if(at===e.gradientStops.length-1)e.fill2=c;
  if(final)mobileV36Commit();else{paint();saveSoon()}
 }else{e.fillType='solid';if(e.type==='text')e.fill=c;mobileV36Property(mobileV36ColorKey(),c,final)}
 mobileV36State.hue=mobileV36HexToHSV(c)[0];
}
// v0.37 · symbols retain accessibility labels without occupying vertical space.
function mobileV37AlignIcon(kind){
 const offsets={left:[3,3,3],center:[5,3,5],right:[7,3,7],justify:[3,3,3]}[kind]||[3,3,3];
 const lens=kind==='justify'?[18,18,18]:[18,14,18];
 return `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${offsets.map((x,i)=>`<path d="M${x} ${6+i*6}h${lens[i]}"/>`).join('')}</svg>`;
}
function mobileV37LayerIcon(kind){
 const paths={
  forward:'M12 19V5 M7 10l5-5 5 5',backward:'M12 5v14 M7 14l5 5 5-5',
  front:'M5 3h14 M12 21V7 M7 12l5-5 5 5',back:'M5 21h14 M12 3v14 M7 12l5 5 5-5',
  aleft:'M4 4v16 M4 7h12v4H4 M4 14h8v4H4',aright:'M20 4v16 M20 7H8v4h12 M20 14h-8v4h8',
  atop:'M4 4h16 M7 4v12h4V4 M14 4v8h4V4',abottom:'M4 20h16 M7 20V8h4v12 M14 20v-8h4v8',
  ahcenter:'M12 3v18 M5 7h14v4H5z M8 14h8v4H8z',avcenter:'M3 12h18 M7 5h4v14H7z M14 8h4v8h-4z',
 };
 return `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[kind]}"/></svg>`;
}
const mobileLayerOrderLabels={forward:'Вперёд',backward:'Назад',front:'Спереди',back:'Сзади'};
const mobileLayerOrderNames={forward:'На один уровень вперёд',backward:'На один уровень назад',front:'На передний план',back:'На задний план'};
const mobileLayerAlignLabels={atop:'По верхнему краю',aleft:'По левому краю',ahcenter:'По центру (гориз.)',avcenter:'По центру (вертик.)',abottom:'По нижнему краю',aright:'По правому краю'};
function mobileV36PositionSelection(){
 return JSON.stringify([app.selectedIds,app.selectedGroupIds||[]]);
}
function mobileV36PositionPlan(){
 const elements=picked(),groupIds=app.selectedGroupIds||[];
 if(!elements.length||elements.some(element=>isLayerLocked(element)))
  return {reason:elements.length?'Выбор содержит заблокированные слои':'Выберите слой или непустую группу'};
 const box=selectionBounds(elements),{width,height}=app.doc;
 const offsets={aleft:[-box.x,0],aright:[width-box.right,0],ahcenter:[(width-box.x-box.right)/2,0],
  atop:[0,-box.y],abottom:[0,height-box.bottom],avcenter:[0,(height-box.y-box.bottom)/2]};
 const group=groupIds.length===1?groupInfo(groupIds[0]):null;
 const singleGroup=group&&groupMembers(group.id).length===elements.length&&elements.every(e=>groupAncestor(e.groupId,group.id));
 const source=singleGroup?{id:group.id,groupId:group.id,parent:group.parentId||null}:
  !groupIds.length&&elements.length===1?{id:elements[0].id,groupId:null,parent:elements[0].groupId||null}:null;
 if(!source)return {elements,offsets};
 // Use the same bottom-to-top sibling blocks as the layer tree and drag reorder.
 const siblings=layerRows().filter(row=>row.score>=0&&(row.kind==='group'?(groupInfo(row.groupId).parentId||null)===(source.parent):(row.e.groupId||null)===(source.parent)));
 const index=siblings.findIndex(row=>(row.groupId||row.id)===source.id);
 const order=index<0?{}:{
  forward:siblings[index-1],backward:siblings[index+1],
  front:index>0?siblings[0]:null,back:index<siblings.length-1?siblings.at(-1):null,
 };
 return {elements,offsets,source,order};
}
function mobileV36ArrangeUnavailable(plan,key){
 if(plan.reason)return plan.reason;
 if(key in mobileLayerOrderLabels)return !plan.source?'Выберите один слой или целую группу':
  !plan.order[key]?(key==='forward'||key==='front'?'Уже вверху своего уровня':'Уже внизу своего уровня'):'';
 return plan.offsets[key].every(delta=>Math.abs(delta)<1e-6)?'Уже выровнено':'';
}
function mobileV36SyncPositionControls(){
 const buttons=mobileV36.querySelectorAll('[data-mp-arrange]');
 if(!buttons.length)return;
 const plan=mobileV36PositionPlan();
 for(const button of buttons){
  const key=button.dataset.mpArrange,reason=mobileV36ArrangeUnavailable(plan,key);
  button.disabled=!!reason;
  button.title=reason||button.getAttribute('aria-label');
 }
}
function mobileV36PositionPanel(){
 const e=active(),text=e?.type==='text',tab=mobileV36State.tab;
 const buttons=labels=>Object.entries(labels).map(([key,label])=>
  `<button type="button" class="mp-choice mp-arrange" data-mp-arrange="${key}" aria-label="${mobileLayerOrderNames[key]||label}">${mobileV37LayerIcon(key)}<span>${label}</span></button>`).join('');
 const tabs=mobileV36Tabs([['sort',text?'Слой':'Сортировка'],['align','Выровнять'],...(e?[['advanced','Геометрия']]:[])],tab);
 let content='';
 if(tab==='sort'){
  const opacity=text?mobileV36NumericRow('Прозрачность, %','opacity',e.opacity??100,[0,100,1]):'';
  content=`${opacity}<div class="mp-grid mp-order-actions">${buttons(mobileLayerOrderLabels)}</div>`;
 }
 if(tab==='align')content=`<div class="mp-grid two">${buttons(mobileLayerAlignLabels)}</div>`;
 if(tab==='advanced'&&e)content=`<div class="mp-grid three">${[['Ширина','w',e.w],['Высота','h',e.h],['Соотношение','aspect',0],['X','x',e.x],['Y','y',e.y],['Повернуть, °','rotation',e.rotation||0]].map(([label,key,val])=>key==='aspect'?`<label class="mp-field">Соотношение<button class="mp-ratio ${mobileV36State.aspectLock?'active':''}" data-mp-action="aspect">${mobileV36State.aspectLock?'🔒':'🔓'}</button></label>`:`<label class="mp-field">${label}<input type="number" data-mp-key="${key}" value="${Math.round(val*10)/10}" step="1" inputmode="decimal"></label>`).join('')}</div>`;
 const status=mobileV36PositionPlan().reason;
 return mobileV36Sheet(text?'Слой':e?'Расположение':app.selectedGroupIds?.length===1?'Группа':'Слои',
  `${tabs}${status?`<p class="mp-text-status">${status}</p>`:''}${content}`,{className:'mp-position-sheet mp-text-compact'});
}
function mobileV36SyncTypographyControls(){
 if(mobileV36State.tool!=='format')return;
 const e=mobilePanelElement(),sub=mobileV36State.sub;
 if(!sub||sub==='textCase'){
  const target=mobilePanelTarget('textCase'),valid=target.kind!=='unsupported';
  const mode=valid?effectiveTextCase(e,target.kind==='range'?target:null):null;
  const trigger=mobileV36.querySelector('[data-mp-format=case]');
  if(trigger){
   trigger.disabled=!valid;
   trigger.classList.toggle('active',valid&&mode!=='original'&&mode!=='mixed');
   trigger.title=target.reason||'Регистр текста · '+(textCaseOptions[mode]?.[1]||'Разные');
   trigger.setAttribute('aria-description',valid?(textCaseOptions[mode]?.[1]||'Разные'):target.reason);
   trigger.querySelector('.decoration-mixed').textContent=mode==='mixed'?'Разные':'';
   trigger.classList.toggle('mixed',mode==='mixed');
  }
  const mixed=mobileV36.querySelector('[data-mp-case-mixed]');
  if(mixed)mixed.textContent=mode==='mixed'?'Разные':'';
  for(const button of mobileV36.querySelectorAll('[data-mp-text-case]')){
   button.disabled=!valid;
   button.title=target.reason||'';
   button.setAttribute('aria-pressed',String(button.dataset.mpTextCase===mode));
  }
 }
 if(!sub){
  const target=mobilePanelTarget('baselineShift'),valid=target.kind!=='unsupported';
  const mode=valid?baselineShiftState(e,target.kind==='range'?target:null):null;
  const mixed=mobileV36.querySelector('[data-mp-baseline-mixed]');
  if(mixed)mixed.textContent=mode==='mixed'?'Индексы · Разные':'';
  for(const button of mobileV36.querySelectorAll('[data-mp-baseline-shift]')){
   button.disabled=!valid;
   button.title=target.reason||button.getAttribute('aria-label');
   button.setAttribute('aria-pressed',String(button.dataset.mpBaselineShift===mode));
  }
 }
 const typography=mobileV36.querySelector('[data-mp-format=typography],.mp-typography-panel fieldset');
 if(!typography)return;
 const target=mobilePanelTarget('typography');
 const valid=mobileRichFormatting?target.kind!=='unsupported':target.kind==='layer';
 const config=normalizeTypography(e?.typography),count=typographyCount(config);
 typography.disabled=!valid;
 if(sub==='typography'){
  syncTypographyFields(typography,config,valid);
  const label=mobileV36.querySelector('[data-mp-typography-count]');
  if(label&&label.textContent!=='Активных правил: '+count)label.textContent='Активных правил: '+count;
 }else{
  typography.classList.toggle('active',count>0);
  typography.title=target.reason||`${typographyTitle} · Активных правил: ${count}`;
  typography.setAttribute('aria-description',target.reason||`Активных правил: ${count}`);
 }
}
function mobileV36ApplyTypography(key,value){
 if(mobileRichFormatting){
  const session=mobileRichFormatting.session;
  const sub={baselineShift:'',textCase:'textCase',typography:'typography'}[key];
  if(mobileV36State.tool!=='format'||mobileV36State.sub!==sub)return;
  session.suspendInput();
  if(key!=='typography')session.format(key,value);
  else session.formatModel(base=>{
   const typography=changedTypography(base.typography,value);
   if(!typography)return null;
   base.typography=typography;
   if(base.autoFontSize)autoFitTextFont(base,{preserveSizeBase:true});
   return base;
  });
  mobileV36SyncTypographyControls();
  return;
 }
 if(!mobileV36Small()||app.wysiwyg||!mobileTextPanelOwner||mobileV36State.tool!=='format')return;
 // Resolve again after the native handoff and any pending preview.
 pauseInlineTextInput();
 const target=mobileTextTarget(key);
 if(target.kind==='unsupported'){toast(target.reason);mobileV36SyncTextStyle();return;}
 const e=active(),range=target.kind==='range'?target:null;
 let next,label;
 if(key==='typography'){
  const typography=changedTypography(e.typography,value);
  if(!typography)return;
  next={...e,typography};label=typographyTitle;
 }else if(key==='baselineShift'){
  if(baselineShiftState(e,range)===value)return;
  next=applyBaselineShift(e,value,range);label='Положение символов';
 }else{
  next=applyTextCase(e,value,range);label='Регистр текста';
 }
 if(next===e)return;
 if(key!=='typography'&&next.autoFontSize)autoFitTextFont(next,{preserveSizeBase:true});
 commitMobileTextFormat(e,next,range,label);
}
function commitMobileTextFormat(e,next,range,label){
 const session=app.inlineSession;
 if(session){
  if(range)app.inlineCaret={start:range.start,end:range.end,direction:range.direction};
  recordInlineSession();
  session.states[session.index].caret=clone(app.inlineCaret);
  session.formatted=true;
 }else rememberLayerSelection();
 restoreInlineElement(e,next);
 commit(label);
 if(session)saveSoon();
 restoreSelectionWithoutFocus();
 mobileV36SyncTextStyle();
}
function mobileV36CasePanel(){
 return mobileV36Sheet('Регистр текста',`<div class="mp-format-target"><span class="mp-text-selection" data-mp-format-target role="status"></span><span data-mp-case-mixed role="status"></span></div>
 ${mobileRichFormatting?'<p class="mp-projection-note">Регистр меняется на карточке. В поле остаётся исходный текст.</p>':''}
 <div class="mp-case-options" role="group" aria-label="Режимы регистра">
 ${textCaseValues.map(mode=>{
  const [sample,label]=textCaseOptions[mode];
  return `<button type="button" data-mp-text-case="${mode}"><span aria-hidden="true">${sample}</span>${label}</button>`;
 }).join('')}
 </div>`,{back:true,className:'mp-case-panel'});
}
function mobileV36TypographyPanel(){
 return mobileV36Sheet(typographyTitle,`<p class="mp-text-selection" role="status">Весь слой</p>
 ${mobileRichFormatting?'<p class="mp-projection-note">Правила применяются на карточке. В поле остаётся исходный текст.</p>':''}
 <fieldset aria-label="Настройки слоя">
  <label class="typography-rule typography-master"><input type="checkbox" data-typography-master><span>Включить типографику</span></label>
  ${mobileRichFormatting?'<p class="mp-projection-note" data-mp-typography-count role="status"></p>':''}
  <div role="group" aria-label="Правила">${typographyRuleRows}</div>
  <details><summary>Группы неразрывных пробелов</summary>${typographyGroupRows}</details>
  <button type="button" data-typography-reset>По умолчанию</button>
 </fieldset>`,{back:true,className:'mp-typography-panel'});
}
function mobileListControl(e,key){
 const target=mobilePanelTarget(key);
 const name=key==='bullet'?'Маркированный список':'Нумерованный список';
 if(target.kind==='unsupported')return {pressed:false,disabled:true,label:name+' · '+target.reason};
 const range=mobileRichFormatting?richListRange(target):target.kind==='paragraph'?target:null;
 const kind=mobileListKind(e,range);
 return {pressed:kind==='mixed'?'mixed':kind===(key==='bullet'?'bullet':'ordered'),disabled:false,
  label:name+' · '+(range?'Абзацы':'Весь слой')};
}
function richListRange({start,end,selection}){
 return {start,end,direction:start===end?'none':selection.anchor>selection.focus?'backward':'forward'};
}
function mobileListKind(element,range){
 return range&&range.start===range.end?effectiveParagraphStyleAt(element,range.start).listKind:paragraphListState(element,range).listKind;
}
function mobileListSettingsTarget(mode){
 const session=mobileRichFormatting?.session,owner=mobileTextPanelOwner;
 if(mobileV36State.tool!=='format')return null;
 if(!session&&(!mobileV36Small()||app.wysiwyg||!owner||owner.doc!==app.doc||owner.slide!==app.doc.activeSlideIndex||
    mobileV36State.sub==='listSettings'&&app.editingId&&!mobileTextSession?.formatting))return null;
 const target=session?session.formatTarget(false):mobileTextTarget('listSettings');
 if(target.kind==='unsupported')return null;
 const element=session?session.confirmedValue():active(),range=session?richListRange(target):target.kind==='paragraph'?target:null;
 const result={owner:session?target.owner:owner,element,range,revision:target.revision,ticket:session?target:null,mode};
 if(mode){
  const state=paragraphListAppearance(element,range,mode,mode);
  return state.hasTarget?{...result,state}:null;
 }
 const modes=['bullet','ordered'].filter(onlyKind=>paragraphListState(element,range,{onlyKind}));
 const mixed=paragraphListState(element,range).listKind==='mixed';
 let label=range?'Абзацы':'Весь слой';
 if(range){
  const [paragraph]=paragraphRangeForSelection(element.text,range);
  const excerpt=mobileTextExcerpt(element.text,range.start===range.end?paragraph:range);
  if(excerpt)label+=' · «'+excerpt+'»';
 }
 if(mixed)label='Разные · '+label;
 return {...result,modes,label};
}
function applyRichListSetting(ticket,mode,key,value,preview=false){
 const session=mobileRichFormatting?.session;
 if(!session)return false;
 return session.formatModel((base,ticket)=>{
  const range=richListRange(ticket);
  if(key==='listMarkerColor'||key==='listMarkerOpacity'){
   const state=paragraphListAppearance(base,range,mode,mode);
   if(!state.hasTarget||!state.solid||key==='listMarkerColor'&&state.emoji)return null;
  }
  const next=applyParagraphListStyle(base,{[key]:value},range,{onlyKind:mode,useAutoMarkerScale:!!mode});
  if(next!==base&&next.autoFontSize&&key!=='listMarkerColor'&&key!=='listMarkerOpacity')
   autoFitTextFont(next,{preserveSizeBase:true});
  return next;
 },ticket,preview);
}
const mobileListSettings=createMobileListSettings(mobileV36,{
 readTarget:mobileListSettingsTarget,
 apply(target,mode,key,value,ticket){
  if(target.ticket)return applyRichListSetting(ticket??target.ticket,mode,key,value,!!ticket);
  const {element,range}=target;
  const next=applyParagraphListStyle(element,{[key]:value},range,{onlyKind:mode,useAutoMarkerScale:true});
  if(next===element)return;
  if(next.autoFontSize&&key!=='listMarkerColor'&&key!=='listMarkerOpacity')autoFitTextFont(next,{preserveSizeBase:true});
  commitMobileTextFormat(element,next,range,'Форматирование списка');
 },
 beginEdit:()=>mobileRichFormatting?.session.beginFormat(),
 endEdit(ticket,cancel){mobileRichFormatting?.session.endFormat(ticket,cancel);mobileRichFormatting?.flushViewport()},
 pickColor:target=>mobileRichFormatting?.pick(target.mode),
 library:{state:()=>({markers:listMarkerLibrary,pending:!!listMarkerLibraryPending}),change:changeListMarkerLibrary},
 validateMarkerInput:customListMarkerState,
 previewSliderEvents,
 colorToHSV:mobileV36HexToHSV,
 hsvToColor:mobileV36HSVToHex,
 resizeStage:mobileV36ApplyView,
});
function editorPaintProjection(show){
 $('#inlineText').classList.toggle('mp-paint-projection',show);
}
function mobileTextPaintTarget(tool){
 const session=mobileRichFormatting?.session;
 if(session){
  const {tool:panel,sub}=mobileV36State;
  const stroke=tool==='strokeSettings'&&panel==='stroke'&&sub===tool;
  const underline=tool==='underlineSettings'&&panel==='format'&&(sub===tool||sub==='underlineColor');
  if(!stroke&&!underline)return null;
  const target=session.formatTarget(false);
  if(target.kind==='unsupported')return {reason:target.reason};
  const element=session.confirmedValue(),range=target.kind==='range'?target:null;
  return mobileTextPaintState(tool, {owner:target.owner,element,range,ticket:target,revision:target.revision,
   label:range?'Выделено: «'+mobileTextExcerpt(element.text,range)+'»':'Весь слой'});
 }
 const owner=mobileTextPanelOwner,element=active();
 if(!owner||owner.doc!==app.doc||owner.slide!==app.doc.activeSlideIndex||!mobileV36Small()||app.wysiwyg||mobileV36State.tool!=='paint'||mobileV36State.sub!==tool||
    element?.type!=='text'||app.selectedIds.length!==1||app.maskEditId||
    (app.editingId&&!mobileTextSession?.formatting))return null;
 const key={underlineSettings:'underline',strokeSettings:'strokeWidth',fillSettings:'fillOpacity'}[tool];
 const target=mobileTextTarget(key);
 if(target.kind==='unsupported')return {reason:target.reason};
 const range=target.kind==='range'?target:null;
 const label=range?'Выделено: «'+mobileTextExcerpt(element.text,range)+'»':'Весь слой';
 const result={owner,element,range,label,revision:JSON.stringify(element)};
 if(app.editingId&&!app.inlineSession)
  return {...result,reason:'Завершите ввод текста, чтобы изменить оформление всего слоя.'};
 return mobileTextPaintState(tool,result);
}
function mobileTextPaintState(tool,result){
 const {element,range}=result,fill=element.fillType||'solid';
 if(tool==='underlineSettings'&&(fill!=='solid'||!supportsHorizontalTextLayout(element)))
  return {...result,reason:'Настройки подчёркивания доступны для горизонтального текста со сплошной заливкой.'};
 if(tool==='strokeSettings'&&element.textMode==='path')
  return {...result,reason:'Обводка текста по кривой недоступна.'};
 if(tool==='fillSettings'&&fill==='none')return {...result,reason:'У текста нет заливки.'};
 if(tool==='fillSettings'&&range&&fill!=='solid')
  return {...result,reason:'Прозрачность градиентной и растровой заливки доступна только для всего слоя. Снимите выделение.'};
 const scope={selection:range?{anchor:range.selection?.anchor??range.start,focus:range.selection?.focus??range.end}:null};
 if(tool==='underlineSettings'){
  const {enabled,style,thickness,offset,color,opacity,inkColor,inkOpacity}=underlineState(scope,element);
  return {...result,state:{
   underline:enabled,underlineStyle:style,underlineThickness:thickness,underlineOffset:offset,
   underlineColor:color,underlineOpacity:opacity,
   underlineColorEffective:inkColor,underlineOpacityEffective:inkOpacity,
  }};
 }
 const styles=supportsHorizontalTextLayout(element)?underlineStylesAt(scope,element):[resolveRichTextStyle(element)];
 const same=sameUnderlineValue;
 if(tool==='strokeSettings'){
  result.state={strokeEnabled:same(styles.map(style=>style.strokeWidth>0))};
  for(const key of ['stroke','strokeWidth','strokeStyle','strokeOpacity'])result.state[key]=same(styles.map(style=>style[key]));
  if(result.state.stroke!=='mixed')result.state.strokeEffective=result.state.stroke;
 }else{
  result.state={fillOpacity:fill==='solid'?same(styles.map(style=>style.fillOpacity)):element.fillOpacity??100};
  result.hint=fill==='solid'?'Непрозрачность символов.':'Непрозрачность всей заливки, включая её градиент или изображение.';
 }
 return result;
}
function changeMobileTextPaint({element,range,state},key,value){
 const base=resolveRichTextStyle(element);
 if(key==='strokeEnabled'){
  if(state.strokeEnabled===value&&(range||(base.strokeWidth>0)===value))return element;
  key='strokeWidth';value=value?(typeof state.strokeWidth==='number'&&state.strokeWidth>0?state.strokeWidth:2):0;
 }
 if(key==='underline'||key.startsWith('underline')){
  const detail=key.slice(9).toLowerCase();
  const patch=key==='underline'?{underline:value}:{underlineDetails:{[detail]:value}};
  if(detail==='style'&&(state.underline!==true||!range&&!base.underline))patch.underline=true;
  const baseValue=detail?(base.underlineDetails?.[detail]??underlineDefaults[detail]):base.underline;
  if(state[key]===value&&(range||baseValue===value)&&(key==='underline'||!patch.underline))return element;
  return range?applyTextStyle(element,range.start,range.end,patch,{preserveOverrides:true}):applyLayerUnderlineStyle(element,patch);
 }
 if(state[key]===value&&(range||base[key]===value))return element;
 if(range)return applyTextStyle(element,range.start,range.end,{[key]:value},{preserveOverrides:true});
 const next=!supportsHorizontalTextLayout(element)||key==='fillOpacity'&&(element.fillType||'solid')!=='solid'
  ? {...element}
  : applyTextStyle(element,0,element.text.length,{[key]:null},{preserveOverrides:true});
 return {...next,[key]:value};
}
function applyRichTextPaint(tool,key,value,ticket,preview=false){
 return mobileRichFormatting.session.formatModel((element,target)=>{
  const range=target.kind==='range'?target:null;
  const state=mobileTextPaintState(tool,{element,range});
  if(state.reason)return null;
  const next=value===undefined?element:changeMobileTextPaint(state,key,value);
  // Underline differences can affect which typographic replacements cross a run boundary.
  if(next!==element&&tool==='underlineSettings'&&next.autoFontSize)
   autoFitTextFont(next,{preserveSizeBase:true});
  return next;
 },ticket,preview);
}
const mobileTextPaint=createMobileTextPaint(mobileV36,{
 readTarget:mobileTextPaintTarget,
 beginEdit:()=>mobileRichFormatting?.session.beginFormat(),
 endEdit(ticket,cancel){mobileRichFormatting?.session.endFormat(ticket,cancel);mobileRichFormatting?.flushViewport()},
 apply(target,key,value,final,ticket){
  if(mobileRichFormatting){
   const tool=mobileV36State.sub==='underlineColor'?'underlineSettings':mobileV36State.sub;
   applyRichTextPaint(tool,key,value,ticket??target.ticket,!!ticket);
   return null;
  }
  const next=changeMobileTextPaint(target,key,value);
  if(next===target.element||JSON.stringify(next)===target.revision)return null;
  if(final)commitMobileTextFormat(target.element,next,target.range,mobileTextPaintTitles[mobileV36State.sub]);
  return next;
 },
 previewSliderEvents,
 colorToHSV:mobileV36HexToHSV,
 hsvToColor:mobileV36HSVToHex,
 repaint(){if(!mobileRichFormatting)paint()},
 resizeStage:mobileV36ApplyView,
});
function richFormatLetters(text){
 return `<svg viewBox="0 0 24 24" aria-hidden="true"><text x="12" y="18" text-anchor="middle" fill="currentColor" stroke="none" font-size="17">${text}</text></svg>`;
}
function mobileV36FormatPanel(){const e=mobilePanelElement(),rich=!!mobileRichFormatting;
 const btn=(key,content,on,description,disabled=false)=>`<button class="mp-choice mp-format-btn ${on===true?'active':''} ${on==='mixed'?'mixed':''}" aria-pressed="${on}" data-mp-format="${key}" title="${description}" aria-label="${description}" ${disabled?'disabled':''}>${content}</button>`;
 const align=(key,label,on)=>btn(key,mobileV37AlignIcon(key),on,label+' · Весь слой');
 const caseButton=`<button type="button" class="mp-choice mp-format-btn" data-mp-format="case" aria-label="Регистр текста" aria-haspopup="dialog">${rich?richFormatLetters('Aa'): 'Aa'}<span class="decoration-mixed" aria-hidden="true"></span></button>`;
 return mobileV36Sheet('Формат',`<div class="mp-format-target"><span class="mp-text-selection" data-mp-format-target role="status"></span><span data-mp-baseline-mixed role="status"></span></div>
 <div class="mp-format-layout"><div class="mp-grid five mp-format-styles">
 ${btn('bold','<b>B</b>',(mobileV36Style('bold').kind==='mixed'?'mixed':mobileV36StyleValue('bold',false)),'Жирный')}
 ${btn('italic','<i>I</i>',(mobileV36Style('italic').kind==='mixed'?'mixed':mobileV36StyleValue('italic',false)),'Курсив')}
 ${decorationButton('underline',true)}
 ${decorationButton('strikethrough',true)}
 ${rich?`<button type="button" class="mp-choice mp-format-btn" data-mp-format="underlineSettings" aria-label="Настройки подчёркивания" aria-haspopup="dialog">
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4v5a4 4 0 0 0 8 0V4M3 17h11m3-8 3 3 3-3"/></svg></button>`:caseButton}
 </div><div class="mp-grid ${rich?'five':'four'}" role="group" aria-label="Индексы и типографика">
 ${baselineShiftOptions.map(([mode,icon,label])=>`<button type="button" class="mp-choice mp-format-btn" data-mp-baseline-shift="${mode}" aria-label="${label}">${rich?richFormatLetters(icon):icon}</button>`).join('')}
 ${rich?caseButton:''}
 <button type="button" class="mp-choice mp-format-btn" data-mp-format="typography" aria-label="${typographyTitle}" aria-haspopup="dialog">${uiIcon('typography')}</button>
 </div>${rich?'<div class="mp-format-paragraph">':''}<div class="mp-format-align" role="group" aria-label="Выравнивание">
 ${align('left','По левому краю',e.textAlign==='left')}
 ${align('center','По центру',e.textAlign==='center')}
 ${align('right','По правому краю',e.textAlign==='right')}
 ${align('justify','По ширине',e.textAlign==='justify')}
 </div><div class="mp-grid three mp-format-lists" role="group" aria-label="Списки">
 ${['bullet','number'].map(key=>{
  const {pressed,disabled,label}=mobileListControl(e,key);
  const icon=rich?`<svg viewBox="0 0 24 20" aria-hidden="true" focusable="false">${paragraphListKinds[key==='bullet'?1:2][2]}</svg>`:
   key==='bullet'?'<span aria-hidden="true">•≡</span>':'<span aria-hidden="true">1≡</span>';
  return btn(key,icon,pressed,label,disabled);
 }).join('')}
 <button type="button" class="mp-choice mp-format-btn" data-mp-format="listSettings" aria-label="${listSettingsLabel}"
  title="${listSettingsLabel}" aria-haspopup="dialog" ${mobileListSettingsTarget()?.modes.length?'':'disabled'}>${listSettingsIcon}</button>
 </div>${rich?'</div>':''}</div>`)
}
function mobileV36PaintMenu(){
 return mobileV36Sheet('Оформление текста',`<div class="mp-grid three mp-paint-entries" role="group" aria-label="Оформление текста">
 ${Object.entries(mobileTextPaintTitles).map(([key,label])=>`<button type="button" class="mp-choice" data-mp-format="${key}" aria-label="${label}${key==='underlineSettings'?' · настройки':''}" aria-haspopup="dialog">${{underlineSettings:'Подчёркивание',strokeSettings:'Обводка',fillSettings:'Прозр. заливки'}[key]}</button>`).join('')}

 </div>`,{className:'mp-text-compact mp-paint-menu'});
}
function mobileV36NumericRow(label,key,value,[min,max,step],[numberMin,numberMax]=[min,max],resetLabel=''){
 const id='mp-number-'+key;
 return `<div class="mp-text-number">
  <label for="${id}">${label}</label>${mobileV36Slider(key,value,min,max,step,label)}
  <input id="${id}" type="number" data-mp-key="${key}" value="${value}" ${mobileRangeKeys.has(key)?mobileV36StyleAttributes(key):''} ${Number.isFinite(numberMin)?'min="'+numberMin+'"':''} ${Number.isFinite(numberMax)?'max="'+numberMax+'"':''} step="any" inputmode="decimal" enterkeyhint="done">
  ${resetLabel?`<button type="button" class="mp-spacing-reset" data-mp-spacing-reset="${key}" title="${resetLabel}" aria-label="${resetLabel}">${uiIcon('reset')}</button>`:''}
 </div>`;
}
function mobileV36LineHeightRow(){
 const state=mobileV36Style('lineHeight'),value=state.value,unit=lineHeightUnit(value),legacy=unit==='legacy';
 const exact=lineHeightDisplay(value),attributes=`data-mp-key="lineHeight" data-line-height-input value="${exact}" ${mobileV36StyleAttributes('lineHeight')} ${unit==='auto'?'disabled':''}`;
 return `<div class="mp-text-number mp-line-height-control line-height-control">
  <div><label for="mp-number-lineHeight">Интерлиньяж</label>${lineHeightUnitSelect(unit)}</div>
  <input type="range" aria-label="Интерлиньяж, ползунок" ${attributes} min="${legacy?.5:lineHeightMinimum}" max="${legacy?4:unit==='px'?160:400}" step="${legacy?.05:'any'}">
  <input id="mp-number-lineHeight" type="number" ${attributes} min="${legacy?.05:lineHeightMinimum}" ${legacy?'':'max="'+(lineHeightLimits[unit]??lineHeightLimits.percent)+'"'} step="any" inputmode="decimal" enterkeyhint="done">
  <button type="button" class="mp-spacing-reset" data-mp-spacing-reset="lineHeight" title="Сбросить интерлиньяж" aria-label="Сбросить интерлиньяж">${uiIcon('reset')}</button>
 </div>`;
}
function mobileV36RichOpacityPanel(){
 const e=mobilePanelElement();
 return mobileV36Sheet('Прозрачность',`
 <p class="mp-text-status" data-mp-fill-alpha-scope role="status"></p>
 ${mobileV36NumericRow('Непрозрачность заливки текста','fillOpacity',mobileV36StyleValue('fillOpacity'),[0,100,1])}
 <p class="mp-text-status">Весь слой · Включая эффекты</p>
 ${mobileV36NumericRow('Непрозрачность всего слоя','opacity',e.opacity??100,[0,100,1])}
 `,{className:'mp-text-compact mp-opacity-panel'});
}
function mobileV36ResetSpacing(key){
 const value=key==='lineHeight'?resetLineHeight(mobileV36Style(key).value):resolveRichTextStyle({})[key];
 if(mobileRichFormatting){mobileV36Property(key,value,true);return}
 const target=mobileTextTarget(key),e=active();
 if(target.kind==='unsupported'||mobileTextStyle(e,target,key).value===value)return;
 if(target.kind==='range')mobileV36Property(key,value,true);
 else{
  const next={...e,[key]:value};
  if(next.autoFontSize)autoFitTextFont(next,{preserveSizeBase:true});
  commitMobileTextFormat(e,next,null,key==='lineHeight'?'Сброс интерлиньяжа':'Сброс трекинга');
 }
 mobileV36SyncTextStyle();
}
function mobileV36SpacingPanel(){
 const e=mobilePanelElement();
 return mobileV36Sheet('Интервалы',`
 ${mobileV36NumericRow('Трекинг, px','letterSpacing',mobileV36StyleValue('letterSpacing'),[-20,100,.5],[-Infinity,Infinity],'Сбросить трекинг')}
 ${supportsHorizontalTextLayout(e)?mobileV36LineHeightRow():mobileV36NumericRow('Интерлиньяж','lineHeight',mobileV36StyleValue('lineHeight'),[.5,4,.05],[.05,Infinity],'Сбросить интерлиньяж')}
 <div class="mp-text-number mp-vertical-align"><span>По высоте<small>Весь слой</small></span><div class="mp-format-align" role="group" aria-label="Выравнивание по высоте · Весь слой">
 ${[['top','По верху'],['middle','По центру'],['bottom','По низу']].map(([id,label])=>`<button class="mp-choice mp-format-btn" data-mp-valign="${id}" title="${label}" aria-label="${label}" aria-pressed="${(e.verticalAlign||'top')===id}"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="1" stroke-opacity=".4"/><path d="${id==='top'?'M7 7h10M7 10h10':id==='middle'?'M7 10h10M7 13h10':'M7 14h10M7 17h10'}"/></svg></button>`).join('')}
 </div></div>`,{className:'mp-spacing-sheet mp-text-compact'});
}
function mobileV36StrokePanel(){const e=active(),color=e.type==='text'?mobileV36StyleValue('stroke'):e.stroke||'#7857de';return mobileV36Sheet('Обводка',`<div class="mp-field">Толщина обводки<div class="mp-line">${mobileV36Slider('strokeWidth',mobileV36StyleValue('strokeWidth'),0,120,1)}<input type="number" data-mp-key="strokeWidth" value="${mobileV36StyleValue('strokeWidth')}" ${mobileV36StyleAttributes('strokeWidth')} min="0" max="120"></div></div><div class="mp-subtitle">Цвет обводки</div><div class="mp-swatches" style="flex-wrap:wrap;overflow:visible">${[color,...mobileV36Colors()].filter((v,i,a)=>v&&a.indexOf(v)===i).slice(0,18).map(c=>`<button class="mp-swatch ${c===color?'active':''}" data-mp-stroke-color="${c}" style="background:${c}" title="${c}"></button>`).join('')}</div>`)}
const mobileEffectOptions=[
 ['none','Без эффекта','Без эффекта'],['dropShadow','Падающая тень','Тень'],['innerShadow','Внутренняя тень','Внутр. тень'],
 ['glow','Подсветка / Неон','Неон'],['outline','Контур','Контур'],['background','Фон-плашка','Плашка'],
 ['curve','Изогнуть по дуге','Дуга'],['gaussianBlur','Размытие по Гауссу','Гаусс'],
 ['pixelate','Пикселизация','Пиксели'],['noise','Шум','Шум'],['textGlow','Подсветка текста','Подсветка'],
 ['textEcho','Эхо','Эхо'],['textBackdrop','Фон текста','Фон'],['textCombine','Совмещение','Совмещение'],['textGlitch','Искажение','Искажение'],
];
const mobileLegacyEffects={glow:'mobileGlow',outline:'strokeWidth',background:'mobileBackground',curve:'mobileArcRadius'};
const mobileEffectParameters={
 textGlow:[['Интенсивность','intensity',0,100],['Радиус','radius',1,90]],
 textBackdrop:[['Округлость','roundness',0,100],['Распространение','spread',0,90],['Непрозрачность','opacity',0,100]],
 textCombine:[['Толщина','thickness',0,30],['Смещение','distance',0,100],['Направление','direction',-180,180]],
 outline:[['Толщина контура','strokeWidth',0,70]],
 glow:[['Свечение, px','mobileGlow',0,90]],
 background:[['Отступ, px','mobileBackgroundPadding',0,80]],
 curve:[['Радиус изгиба','mobileArcRadius',-250,250]],
 pixelate:[['Размер блока, px','blockSize',2,160]],
 noise:[['Плотность','density',0,100],['Сила','amount',0,100]],
};
const mobileShadowParameters=[['Смещение X','x',-200,200],['Смещение Y','y',-200,200],['Размытие','radius',0,150],['Непрозрачность','opacity',0,100]];
const mobileEchoParameters=[['Направление','direction',-180,180],['Смещение','distance',0,160]];
const mobileExtraEffectOptions=[
 ['layerBlur','Размытие слоя','Размытие'],['backgroundBlur','Размытие фона','Разм. фона'],
 ['texture','Текстура','Текстура'],['glass','Стекло','Стекло'],
];
const mobileEffectOpacityRow=['Непрозрачность, %','opacity',0,100];
function mobileRichEffectSupported(effect,layer){
 return typeof effect?.id==='string'&&!!effect.id&&Object.hasOwn(FX_TYPES,effect.type)&&textFxAllowed(effect.type,layer)&&
  layer.effects.filter(entry=>entry.id===effect.id).length===1;
}
function mobileEffectRows(type,rich=false){
 if(rich){
  if(type==='innerShadow'||type==='dropShadow')return [
   ['Смещение X','x',-500,500],['Смещение Y','y',-500,500],['Размытие','radius',0,150],
   ['Расширение, px','spread',0,40],mobileEffectOpacityRow,
  ];
  if(type==='noise')return [['Размер зерна, px','size',1,8],...mobileEffectParameters.noise,mobileEffectOpacityRow];
  if(type==='texture')return [['Размер неровностей','size',1,24],['Сила края, %','amount',0,100],mobileEffectOpacityRow];
  if(type==='glass')return [['Матирование','frost',0,100],['Глубина','depth',0,100],['Свет','light',0,100],
   ['Преломление','refraction',0,100],['Дисперсия','dispersion',0,100],['Прозрачность поверхности','surfaceOpacity',0,100]];
  if(type==='backgroundBlur')return [['Радиус, px','radius',0,300,.5],['Видимость слоя, %','surfaceOpacity',0,100]];
  if(type==='gaussianBlur'||type==='layerBlur')return [['Размытие, px','radius',0,300,.5]];
  if(type==='textGlitch')return [mobileEchoParameters[0],['Смещение','distance',0,100]];
 }
 return mobileEffectParameters[type]||(type==='innerShadow'||type==='dropShadow'?mobileShadowParameters:TEXT_FX_IDS.has(type)?mobileEchoParameters:[['Размытие, px','radius',0,300]]);
}
function mobileV36RichEffectInstance(e,type,id){
 if(id)return e.effects?.find(effect=>effect.id===id&&effect.type===type&&mobileRichEffectSupported(effect,e));
 if(['glow','background'].includes(type))return e;
 return null;
}
function mobileV36ChangeRichEffect(binding,value,ticket,preview=false){
 return mobileRichFormatting.session.formatModel(e=>{
  const {type,key,id}=binding,instance=mobileV36RichEffectInstance(e,type,id);
  if(!instance)return null;
  if(key==='color'||key==='color2'){
   const field=id?key:effectColorBinding(type,key,'',e).legacyKey;
   if(!field||key==='color2'&&type!=='textGlitch')return null;
   instance[field]=value;
  }else if(key==='toggle'&&id)instance.enabled=instance.enabled===false;
  else if(['remove','toggle'].includes(key)){
   if(id)e.effects=e.effects.filter(effect=>effect!==instance);
   else e[mobileLegacyEffects[type]]=type==='glow'?0:false;
  }else if(key==='reset'){
   if(id){
    const defaults=fxDefault(type);
    const keys=[...mobileEffectRows(type,true).map(([,name])=>name),'color','color2','opacity'];
    for(const name of keys)if(Object.hasOwn(defaults,name))instance[name]=defaults[name];
   }else setMobileLegacyEffect(e,type,true);
  }else if(mobileEffectRows(type,true).some(([,name])=>name===key)||key==='opacity'&&TEXT_FX_IDS.has(type)){
   instance[key]=value;
  }else return null;
  return e;
 },ticket,preview);
}
function setMobileLegacyEffect(e,type,reset=false){
 if(type==='glow'){e.mobileGlow=22;e.mobileGlowColor=!reset&&e.mobileGlowColor||'#7857de'}
 else if(type==='outline'){e.strokeWidth=3;e.stroke=e.stroke||'#7857de'}
 else if(type==='background'){e.mobileBackground=true;e.mobileBackgroundColor=!reset&&e.mobileBackgroundColor||'#7857de';e.mobileBackgroundPadding=reset?8:e.mobileBackgroundPadding??8}
 else if(type==='curve')e.mobileArcRadius=65;
}
function addMobileEffect(e,effect){
 const list=e.effects||[];
 const remaining=TEXT_FX_IDS.has(effect.type)?list.filter(entry=>!TEXT_FX_IDS.has(entry.type)):list;
 if(remaining.length>=16)return false;
 e.effects=[...remaining,effect];
 return true;
}
function mobileV36OpenRichEffect(type,id='',add=false){
 const s=mobileV36State,session=mobileRichFormatting.session,e=session.confirmedValue();
 if(type==='none'){
  session.formatModel(next=>({...next,effects:[],mobileGlow:0,mobileBackground:false}));
  s.sub='';s.effectInstance=null;mobileV36Render();return;
 }
 if(!mobileEffectOptions.concat(mobileExtraEffectOptions).some(([key])=>key===type)||['curve','outline'].includes(type))return;
 const existing=id?mobileV36RichEffectInstance(e,type,id):e.effects?.find(effect=>effect.type===type&&mobileRichEffectSupported(effect,e));
 if(id&&!existing)return;
 const legacy=['glow','background'].includes(type);
 if(legacy&&!mobileV36EffectActive(e,type)){
  if(!session.formatModel(next=>{setMobileLegacyEffect(next,type);return next}))return;
 }else if(!legacy&&(add||!existing)){
  const effect=fxDefault(type);
  if(!session.formatModel(next=>addMobileEffect(next,effect)?next:null))return;
  id=effect.id;
 }else id=existing?.id||'';
 s.effectId=type;s.effectInstance=id;s.sub='effectSettings';
 mobileV36Render();
}

function mobileEffectOpacity({type,key,id}){
 const {e,effect}=effectColorBinding(type,key,id,mobilePanelElement());
 if(effect&&effect.id===id&&(TEXT_FX_IDS.has(type)||type==='dropShadow'||type==='innerShadow'))return {target:effect,key:'opacity'};
 if(e&&type==='outline'&&!id)return {target:e,key:'strokeOpacity'};
 return null;
}
function mobileV36EffectActive(e,type){
 return type in mobileLegacyEffects?Boolean(e[mobileLegacyEffects[type]]):e.effects?.some(f=>f.type===type&&f.enabled!==false);
}
function mobileV36RefreshEffectHistory(){
 const s=mobileV36State;
 if(s.fxColor){
  const {type,key,id}=s.fxColor,e=active(),{effect}=effectColorBinding(type,key,id);
  if(!e||!mobileV36EffectActive(e,type)||id&&effect?.id!==id){
   s.sub='';s.fxColor=null;
  }else mobileV36InitColor();
 }
 mobileV36Render();
}
function mobileV36EffectPanel(){
 const rich=!!mobileRichFormatting,request=rich?null:regionEffectsRequest(),e=request?{}:mobilePanelElement(),s=mobileV36State;
 const options=(rich?mobileEffectOptions.concat(mobileExtraEffectOptions):mobileEffectOptions).filter(([type])=>
  textFxAllowed(type,e)&&(e.type!=='text'||type!=='outline')&&(!rich||type!=='curve')&&(!request||FX_TYPES[type]));
 const scope=request||e.isFxRegion?'Область выделения':'Весь слой';
 const selected=options.find(([type])=>type===s.effectId);
 const instance=rich&&selected?mobileV36RichEffectInstance(e,s.effectId,s.effectInstance):null;
 if(s.sub==='effectSettings'&&selected&&(rich?instance&& (s.effectInstance||mobileV36EffectActive(e,s.effectId)):mobileV36EffectActive(e,s.effectId))){
  const [type,title]=selected;
  const fx=rich?(s.effectInstance?instance:null):(e.effects||[]).find(f=>f.type===type&&f.enabled!==false);
  const rows=mobileEffectRows(type,rich);
  const fields=rows.map(([label,key,min,max,step=1])=>{
   const id='mp-fx-'+key, value=fx?.[key]??e[key]??0;
   const attrs=`min="${min}" max="${max}" value="${value}" data-mp-effect-type="${type}" data-mp-effect-key="${key}" data-mp-effect-id="${html(fx?.id||'')}"`;
   return `<div class="mp-text-number"><label for="${id}">${label}</label><input type="range" aria-label="${label}, ползунок" ${attrs} step="${step}"><input id="${id}" type="number" ${attrs} step="${rich?'any':1}" inputmode="decimal" enterkeyhint="done"></div>`;
  }).join('');
  const hasColor=TEXT_FX_IDS.has(type)||['dropShadow','innerShadow','glow','outline','background'].includes(type);
  const keys=type==='textGlitch'?['color','color2']:hasColor?['color']:[];
  const colors=keys.map((key,i)=>{
   const label=i?'Второй цвет':'Цвет эффекта';
   const color=effectColorBinding(type,key,fx?.id,e).color||(i?'#00f0f0':'#7857de');
   return `<div class="mp-effect-color-row"><span>${label}</span>
    <button type="button" class="mp-fx-picker" data-mp-fx-pick="${type}" data-mp-effect-id="${html(fx?.id||'')}" data-mp-color-key="${key}" aria-haspopup="dialog" aria-label="Редактор цвета эффекта · ${label}"><span class="mp-fx-sample" style="background:${color}"></span><span>${color.toUpperCase()}</span></button>
   </div>`;
  }).join('');
  const control=(key,label,icon)=>`<button type="button" class="mp-choice" data-mp-fx-command="${key}" data-mp-effect-type="${type}" data-mp-effect-id="${html(fx?.id||'')}" aria-label="${label}" title="${label}">${uiIcon(icon)}</button>`;
  const actions=rich?`<div class="mp-line mp-fx-actions">${control('reset','Сбросить параметры','reset')}
   ${fx?control('toggle',fx.enabled===false?'Включить эффект':'Отключить эффект',fx.enabled===false?'eyeOff':'eye'):''}
   ${control('remove','Удалить эффект','delete')}
   ${fx&&!TEXT_FX_IDS.has(type)&&e.effects.length<16?control('add','Добавить ещё один эффект','plus'):''}</div>`:'';
  return mobileV36Sheet(title,`<p class="mp-text-status">${scope}${rich?' · Эффект виден на карточке':''}</p>${actions}${fields}${colors}`,{back:true,className:'mp-text-compact mp-effect-settings'});
 }
 s.sub='';
 const hasEffect=!!(e.effects?.length||e.mobileGlow||e.mobileBackground||e.mobileArcRadius||e.type!=='text'&&e.strokeWidth);
 const cards=options.map(([type,title,label])=>{
  const on=type==='none'?!hasEffect:!!mobileV36EffectActive(e,type);
  const disabled=isLayerLocked(e)||type==='none'&&on||!on&&type in FX_TYPES&&!TEXT_FX_IDS.has(type)&&e.effects?.length>=16;
  return `<button type="button" class="mp-effect-choice" data-mp-effect="${type}" aria-pressed="${on}" aria-label="${title}${type==='none'?'':on?' · Настроить':' · Применить и настроить'}" ${disabled?'disabled':''}>
   <span class="mp-effect-example ${TEXT_FX_IDS.has(type)?`tf43-preview tf43-${type}`:''}" aria-hidden="true">${type==='pixelate'?uiIcon('grid'):'Ag'}</span>
   <span>${label}</span>${on&&type!=='none'?'<span class="mp-effect-active" aria-hidden="true">✓</span>':''}
  </button>`;
 }).join('');
 const instances=rich?(e.effects||[]).filter(f=>mobileRichEffectSupported(f,e)):[];
 const stack=instances.length?`<div class="mp-line mp-effect-stack" role="group" aria-label="Эффекты слоя">${instances.map((f,index)=>
  `<button type="button" class="mp-choice" data-mp-effect-instance="${html(f.id)}" data-mp-effect-type="${f.type}" aria-label="${html(FX_TYPES[f.type])} ${index+1}${f.enabled===false?' · отключён':''}">${html(FX_TYPES[f.type])} ${index+1}${f.enabled===false?' · выкл.':''}</button>`).join('')}</div>`:'';
 return mobileV36Sheet('Эффекты',`<p class="mp-text-status">${scope}</p>${stack}<div class="mp-effect-grid">${cards}</div>`,{back:rich,className:'mp-text-compact mp-effect-catalog'});
}
function mobileV36MorePanel(){
 const e=active(),elements=picked(),a=(id,label)=>`<button data-mp-more="${id}" class="mp-btn-wide">${label}</button>`;
 // Batch actions use the full selection; single-layer controls need active().
 const actions=`<div class="mp-grid three">${[['copy','⧉ Копировать'],['paste','▣ Вставить'],['delete','× Удалить']].map(([id,label])=>`<button class="mp-choice" data-mp-more="${id}">${label}</button>`).join('')}</div><div class="mp-subtitle">Действия со слоем</div>`;
 const batch=`${a('lock',elements.every(x=>x.locked)?'Разблокировать слой':'Заблокировать слой')}${a('group',isOneGroup()?'Разгруппировать':'Сгруппировать')}`;
 if(!e)return mobileV36Sheet('Ещё',actions+batch);
 return mobileV36Sheet('Ещё',`${actions}${e.type==='text'?a('title',`${e.isTitleLayer?'✓ ':''}Сделать заголовком карточки (H1)`):''}${batch}${e.type==='text'?`<div class="mp-subtitle">Режим текста</div><div class="mp-grid three">${[['horizontal','Горизонт.'],['vertical','Вертикал.']].map(([id,label])=>`<button class="mp-choice ${e.textMode===id?'active':''}" data-mp-textmode="${id}">${label}</button>`).join('')}</div>`:''}<div class="mp-subtitle">Режим наложения</div><div class="mp-grid two">${BLEND_OPTIONS.map(([id,label])=>`<button class="mp-choice ${e.blendMode===id?'active':''}" data-mp-blend="${id}">${mobileV36Escape(label)}</button>`).join('')}</div>${['path','vector'].includes(e.type)?a('saveShape','Сохранить фигуру в библиотеку'):''}`)
}
// Native Android may hide its highlight after blur. Describe the confirmed
// UTF-16 target, never guessed Canvas geometry or a second selection engine.
function mobileV36SyncSelectionLabel(){
 let label=mobileV36.querySelector('[data-mobile-text-selection]');
 const formatTarget=mobileV36.querySelector('[data-mp-format-target]');
 const key=mobileV36State.sub==='textCase'?'textCase':'bold';
 const rangeTool=['font','size','format','spacing'].includes(mobileV36State.tool)||mobileV36State.tool==='color'&&mobileV36State.colorTab!=='gradient'&&mobileV36State.sub!=='gradientSettings';
 const target=rangeTool&&(mobileRichFormatting||app.editingId&&!app.wysiwyg)?mobilePanelTarget(mobileV36State.tool==='color'?'textColor':key):null;
 if(formatTarget){
  formatTarget.toggleAttribute('data-mobile-text-selection',target?.kind==='range');
  if(target?.kind!=='range'){
   formatTarget.textContent=target?.reason||'Весь слой';formatTarget.title=target?.reason||'';return;
  }
  formatTarget.title='';label=formatTarget;
 }else if(target?.kind!=='range'||(['typography','listSettings'].includes(mobileV36State.sub)||mobileTextPaintTitles[mobileV36State.sub])){label?.remove();return;}
 const host=mobileV36.querySelector('.mp-body,.mp-pill');if(!host)return;
 if(!label){label=document.createElement('div');label.dataset.mobileTextSelection='';label.className='mp-text-selection';label.setAttribute('role','status');host.prepend(label);}
 label.textContent='Выделено: «'+mobileTextExcerpt(mobilePanelElement().text,target)+'»';
}
function mobileTextExcerpt(source,{start,end}){
 const text=source.slice(start,Math.min(end,start+256)).replace(/\s+/g,' ');
 const parts=Array.from(new Intl.Segmenter('ru',{granularity:'grapheme'}).segment(text),part=>part.segment);
 return parts.slice(0,40).join('')+(parts.length>40||end-start>256?'…':'');
}
function mobileV36Render(){
 if(mobileTextGesture)return;
 mobileV36FinishInteraction(undefined,!!mobileRichFormatting);
 const s=mobileV36State,t=s.tool,e=(!mobileRichFormatting&&t==='effects'&&regionEffectsRequest()?{}:mobilePanelElement())||(['more','position'].includes(t)?picked()[0]:null);
 if(!mobileV36Small()||!t||!app.doc||!e){mobileV36Close();return}
 const listSettings=t==='format'&&s.sub==='listSettings';
 if(listSettings&&mobileV36.querySelector('.mp-list-settings')){mobileListSettings.sync();return}
 const paintTitle=(t==='paint'||mobileRichFormatting&&['stroke','format'].includes(t))&&mobileTextPaintTitles[s.sub];
 if(paintTitle&&mobileV36.querySelector('.mp-paint-settings')){mobileTextPaint.sync();return}
 mobileListSettings.unmount();mobileTextPaint.unmount();editorPaintProjection(false);
 let content='';
 if(!s.expanded){
  if(t==='font')content=mobileV36Pill(`<div class="mp-horizontal">${fontFamilies().slice(0,40).map(mobileV36FontChip).join('')}</div><button class="mp-expand" data-mp-action="expand" aria-label="Шрифты и начертания">↑</button>`);
  if(t==='size'||t==='opacity'){const key=t==='size'?'fontSize':'opacity',val=(t==='size'?mobileV36StyleValue(key):e[key])??100,min=t==='size'?1:0,max=t==='size'?100000:100;content=mobileV36Pill(`${mobileV36Slider(key,val,min,max,1)}${mobileV36Stepper(key,val,min,max,1)}${t==='size'&&e.type==='text'&&supportsHorizontalTextLayout(e)?`<label class="mp-auto-font" title="Подбирать размер под рамку"><input type="checkbox" aria-label="Автоподбор размера · Весь слой" data-text-auto-font ${e.autoFontSize?'checked':''}><span>Авто<small>Слой</small></span></label>`:''}`)}
  if(t==='color')content=mobileV36Pill(`<button class="mp-circle mp-rainbow" data-mp-action="colorEdit" aria-label="${mobileRichFormatting?(e.fillType==='gradient'?'Настроить градиент':'Свой цвет'):'Свой цвет или градиент'}"><span class="mp-color-glyph">${uiIcon('plus')}</span></button><div class="mp-swatches" ${mobileRichFormatting?'data-rich-scroll':''}>${mobileV36Colors().map(color=>mobileV36Swatch(color,true)).join('')}</div><button class="mp-expand" data-mp-action="expand" aria-label="Палитра"><span class="mp-color-glyph">${uiIcon('chevronDown')}</span></button>`,'mp-color-pill');
 }else{
  if(t==='font')content=mobileV36FontPanel();
  else if(t==='color')content=mobileV36ColorPanel();
  else if(mobileRichFormatting&&t==='opacity')content=mobileV36RichOpacityPanel();
  else if(mobileRichFormatting&&['strokeColor','underlineColor'].includes(s.sub))content=mobileV36ColorEditor();
  else if(paintTitle)content=mobileV36Sheet(paintTitle,mobileTextPaintContent(s.sub,!!mobileRichFormatting),
   {back:!mobileRichFormatting||t==='format',className:'mp-paint-settings'});
  else if(t==='paint')content=mobileV36PaintMenu();
  else if(t==='format'){
   if(listSettings)content=mobileV36Sheet('Настройки списка',mobileListSettingsContent(mobileRichFormatting?{
    eyedropper:`<button type="button" class="mp-circle mp-eyedropper" data-mp-list-eyedropper aria-label="Пипетка">${uiIcon('mobilePipette')}</button>`,
    palettes:mobileV36ColorPalettes('',false,true),
   }:null),{back:true,className:'mp-list-settings'});
   else content=s.sub==='textCase'?mobileV36CasePanel():s.sub==='typography'?mobileV36TypographyPanel():mobileV36FormatPanel();
  }
  else if(t==='spacing')content=mobileV36SpacingPanel();
   else if(t==='effects')content=s.sub==='colorEdit'?mobileV36ColorEditor():mobileV36EffectPanel();
   else if(t==='stroke')content=mobileV36StrokePanel();
  else if(t==='position')content=mobileV36PositionPanel();
  else if(t==='more')content=mobileV36MorePanel();
  else if(t==='size'||t==='opacity'){s.expanded=false;return mobileV36Render()}
  else content=mobileV36Sheet(mobileV36Label[t]||'Свойства',`<div class="mp-field">Прозрачность${mobileV36Slider('opacity',e.opacity??100,0,100,1)}</div><div class="mp-subtitle">Дополнительные параметры доступны в разделе «Ещё»</div>`);
 }
 if(!content){s.expanded=true;return mobileV36Render()}
 // Rebuilding the mobile sheet replaces its scroll element. Preserve the
 // user's place for font/variant changes, but reset for new search results
 // or a different category (a different list of rows).
 const previousFontList=mobileV36.querySelector('.mp-font-scroll');
 const previousFontScroll=previousFontList?{scope:previousFontList.dataset.mpFontScope,top:previousFontList.scrollTop}:null;
 const priorEffectList=t==='effects'&&mobileV36.querySelector('.mp-effect-catalog .mp-body');
 if(priorEffectList)s.effectScroll=priorEffectList.scrollTop;
 const previousTypography=mobileV36.querySelector('.mp-typography-panel .mp-body');
 const typographyScroll=previousTypography?.scrollTop;
 const typographyGroupsOpen=previousTypography?.querySelector('details').open;
 mobileV36.innerHTML=content;mobileV36.className='mp-open';mobileV36SyncSelectionLabel();
 if(listSettings)mobileListSettings.mount(mobileV36.firstElementChild);
 if(paintTitle||s.sub==='underlineColor'){
  mobileTextPaint.mount(mobileV36.firstElementChild,s.sub==='underlineColor'?'underlineSettings':s.sub);
  if(!mobileRichFormatting)editorPaintProjection(!!app.editingId&&supportsHorizontalTextLayout(e)&&mobileTextSession?.formatting===true);
 }
 if(e.type==='text'){
  mobileV36SyncTextStyle();
  if(isLayerLocked(e)){
   const status=document.createElement('div');status.className='mp-text-status';status.setAttribute('role','status');status.textContent='Слой заблокирован';
   mobileV36.querySelector('.mp-body,.mp-pill')?.prepend(status);
  }
 }
 const effectList=t==='effects'&&mobileV36.querySelector('.mp-effect-catalog .mp-body');
 if(effectList)effectList.scrollTop=s.effectScroll;
 if(t==='position')mobileV36SyncPositionControls();
 const nextTypography=mobileV36.querySelector('.mp-typography-panel .mp-body');
 if(previousTypography&&nextTypography){
  nextTypography.querySelector('details').open=typographyGroupsOpen;nextTypography.scrollTop=typographyScroll;
 }
 document.querySelectorAll('#mobileContext button').forEach(b=>b.classList.toggle('mobile-active',b.dataset.mobile===t));
 mobileFontHeight();
 const nextFontList=mobileV36.querySelector('.mp-font-scroll');
 if(previousFontScroll&&nextFontList?.dataset.mpFontScope===previousFontScroll.scope)nextFontList.scrollTop=previousFontScroll.top;
 if(mobileRichFormatting){mobileRichFormatting.sync();mobileFontHeight();return}
 if(s.expanded||app.editingId)mobileV36ApplyView();else mobileV36ResetView();
 if(app.editingId){positionInlineText();requestAnimationFrame(revealInlineText)}
}
function mobileV36AlignText(key,value){
 if(mobileRichFormatting){mobileV36Property(key,value,true);return}
 if(rejectMobileTextTarget(key))return;
 const e=active(),current=e[key]||(key==='textAlign'?'left':'top');
 if(current===value)return;
 const next={...e,[key]:value};
 if(key==='textAlign'&&next.autoFontSize)autoFitTextFont(next,{preserveSizeBase:true});
 commitMobileTextFormat(e,next,null,'Выравнивание текста');
}
function mobileV36ArrangeLayer(key){
 const owner=mobileTextPanelOwner;
 if(!owner||owner.doc!==app.doc||owner.slide!==app.doc.activeSlideIndex||
    mobileV36State.positionSelection!==mobileV36PositionSelection())return;
 const plan=mobileV36PositionPlan();
 if(mobileV36ArrangeUnavailable(plan,key))return;
 if(key in mobileLayerOrderLabels){
  const target=plan.order[key],towardsFront=key==='forward'||key==='front';
  // Inline history owns one text element. Publish any pending text before
  // recording a change to the order of the document's element array.
  if(app.editingId){
   closeInlineText();
   mobileTextPanelOwner={...owner,session:null,revision:0};
  }
  rememberLayerSelection();
  reorderLayer(plan.source.id,target.groupId||target.id,towardsFront?'before':'after',plan.source.groupId,target.groupId);
 }else{
  const [dx,dy]=plan.offsets[key], label='Выравнивание слоя';
  if(app.inlineSession&&plan.elements.length===1){
   const [e]=plan.elements;
   commitMobileTextFormat(e,{...e,x:e.x+dx,y:e.y+dy},null,label);
  }else{
   rememberLayerSelection();
   for(const e of plan.elements){e.x+=dx;e.y+=dy}
   commit(label);
   refreshLayers();
  }
 }
 mobileV36SyncPositionControls();
}
function mobileV36Format(key){
 if(mobileRichFormatting){
  if(['case','typography','underlineSettings'].includes(key)){
   if(key==='underlineSettings'&&mobileUnderlineColorState(mobilePanelElement()).reason)return;
   mobileV36State.sub=key==='case'?'textCase':key;
   mobileV36Render();return;
  }
  if(key==='listSettings'){
   if(!mobileListSettingsTarget()?.modes.length)return;
   mobileV36State.sub=key;mobileV36Render();return;
  }
  if(key==='bullet'||key==='number'){
   const session=mobileRichFormatting.session,ticket=session.formatTarget();
   if(ticket.kind==='unsupported')return;
   const kind=key==='bullet'?'bullet':'ordered';
   const selected=mobileListKind(session.confirmedValue(),richListRange(ticket));
   applyRichListSetting(ticket,undefined,'listKind',selected===kind?'none':kind);
   return;
  }
  if(mobileV36State.tool==='paint'&&['strokeSettings','fillSettings'].includes(key)){
   mobileV36State.sub=key;mobileV36Render();return;
  }
  const property={left:'textAlign',center:'textAlign',right:'textAlign',justify:'textAlign',strike:'strikethrough'}[key]||key;
  if(['textAlign','bold','italic','underline','strikethrough'].includes(property))
   mobileV36Property(property,property==='textAlign'?key:undefined,true);
  return;
 }
 const e=active();if(!e||rejectMobileTextTarget(key))return;
 if(mobileTextPaintTitles[key]){
  pauseInlineTextInput();
  mobileV36State.sub=key;mobileV36Render();return;
 }
 if(key==='listSettings'){
  pauseInlineTextInput();
  if(!mobileListSettingsTarget()?.modes.length)return;
  mobileV36State.sub=key;mobileV36Render();return;
 }
 if(['bold','italic'].includes(key)&&mobileTextTarget(key).kind==='range'){const state=mobileV36Style(key),value=state.kind!=='value'||state.value!==true;styleInlineSelection(key,value,true);mobileV36SyncTextStyle();resumeInlineTextFromButton();return}
 if(key==='bold'||key==='italic'){
  const next=key==='bold'?{...e,fontWeight:Number(e.fontWeight)>=600?'400':'700'}:{...e,fontStyle:e.fontStyle==='italic'?'normal':'italic'};
  commitMobileTextFormat(e,next,null,key==='bold'?'Жирность':'Курсив');return;
 }
 if(key==='underline'||key==='strike'){toggleTextDecoration(key==='underline'?'underline':'strikethrough');mobileV36SyncTextStyle();resumeInlineTextFromButton();return}
 if(key==='case'||key==='typography'){
  const sub=key==='case'?'textCase':'typography';
  pauseInlineTextInput();
  if(rejectMobileTextTarget(sub))return;
  mobileV36State.sub=sub;mobileV36Render();return;
 }
 if(['left','right','center','justify'].includes(key)){mobileV36AlignText('textAlign',key);return}
 if(key==='bullet'||key==='number'){
  mobileTextFinishGesture();
  const target=mobileTextTarget(key);
  if(target.kind==='unsupported')return;
  const range=target.kind==='paragraph'?target:null;
  const kind=key==='bullet'?'bullet':'ordered';
  const next=applyParagraphListStyle(e,{listKind:paragraphListState(e,range).listKind===kind?'none':kind},range);
  if(next!==e){
   recordInlineSession();
   if(next.autoFontSize)autoFitTextFont(next,{preserveSizeBase:true});
   restoreInlineElement(e,next);
   if(app.inlineSession){app.inlineSession.formatted=true;saveSoon();}
   mobileV36Commit();
  }
  mobileV36SyncTextStyle();
 }
}
function mobileV36CommitEffect(label){
 if(app.mobileRichText)return;
 if(app.inlineSession){
  const session=app.inlineSession,e=active();
  if(!e||JSON.stringify(session.states[session.index].element)===JSON.stringify(e))return;
  session.formatted=true;
  commit(label);saveSoon();
 }else{
  rememberLayerSelection();commit(label);
 }
}
function mobileV36ApplyEffect(type){
 if(mobileRichFormatting)return mobileV36OpenRichEffect(type);
 if(app.mobileRichText)return;
 if(regionEffectsRequest()){
  if(!FX_TYPES[type])return;
  fxAdd(type);mobileV36Open('effects',true);
 }else{
  const e=active();
  if(!e||isLayerLocked(e))return;
  if(type==='none'){
   e.effects=[];e.mobileGlow=0;e.mobileBackground=false;e.mobileArcRadius=0;
   if(e.type!=='text')e.strokeWidth=0;
   mobileV36CommitEffect('Удаление эффектов');
  }else if(!mobileV36EffectActive(e,type)){
   if(Object.hasOwn(mobileLegacyEffects,type))setMobileLegacyEffect(e,type);
   else if(FX_TYPES[type]){
    const effect=fxDefault(type);
    if(app.pixelSelection)effect.maskSrc=app.pixelSelection.mask.toDataURL('image/png');
    if(!addMobileEffect(e,effect))return;
   }
   mobileV36CommitEffect('Применение эффекта');
  }
 }
 mobileV36State.effectId=type==='none'?null:type;
 mobileV36State.sub=type==='none'?'':'effectSettings';
 mobileV36Render();
}
function mobileV36SyncColorFields(editingField, mixed=false){
 const {hue,sat,value}=mobileV36State,hex=mobileV36HSVToHex(hue,sat,value);
 const plane=mobileV36.querySelector('[data-mp-plane]');if(!plane)return;
 const cursor=plane.firstElementChild;
 plane.style.background=`hsl(${hue} 100% 50%)`;
 cursor.style.left=sat*100+'%';cursor.style.top=(1-value)*100+'%';
 mobileV36.querySelector('[data-mp-hue]').value=Math.min(359,Math.round(hue));
 const field=mobileV36.querySelector('[data-mp-hex]');
 if(field!==editingField){
  const solid=mobileRichFormatting&&mobileV36State.tool==='color'&&mobileV36State.colorTab==='solid';
  field.value=mixed?'':solid?hex.toLowerCase():hex;
 }
 if(mobileRichFormatting)field.placeholder=mixed?'Разные':'#RRGGBB';
 for(const swatch of mobileV36.querySelectorAll('[data-mp-swatch]')){
  const pressed=!mixed&&swatch.dataset.mpSwatch.toUpperCase()===hex;
  swatch.classList.toggle('active',pressed);
  if(mobileRichFormatting)swatch.setAttribute('aria-pressed',String(pressed));
 }
 const sample=mobileV36.querySelector('[data-mp-preview]');
 sample.style.background=hex;
 if(mobileRichFormatting)sample.dataset.styleState=mixed?'mixed':'value';
}
// The colour-plane handler updates the actual layer, rather than an independent preview.
function mobileV36UpdatePlane(ev){const rect=ev.currentTarget.getBoundingClientRect();mobileV36State.sat=clamp((ev.clientX-rect.left)/rect.width,0,1);mobileV36State.value=1-clamp((ev.clientY-rect.top)/rect.height,0,1);
 const hex=mobileV36HSVToHex(mobileV36State.hue,mobileV36State.sat,mobileV36State.value);mobileV36ApplyColor(hex,false);
 if(mobileRichFormatting||mobileV36State.fxColor){mobileV36SyncColorFields();return}
 const cursor=mobileV36.querySelector('.mp-color-cursor');if(cursor){cursor.style.left=(mobileV36State.sat*100)+'%';cursor.style.top=((1-mobileV36State.value)*100)+'%'}
 const v=mobileV36.querySelector('[data-mp-hex]'),p=mobileV36.querySelector('[data-mp-preview]');if(v)v.value=hex;if(p)p.style.background=hex;
}
// A property gesture owns its pointer until it ends or its panel is replaced.
// Legacy tools retain their preview on pointercancel. Text ranges settle through
// their owned transaction; compare model data for the remaining mobile tools.
const mobileAppearanceField='[data-mp-gradient-field],[data-mp-effect-key],[data-mp-effect-alpha]';
const mobileRichExactField='input[type=number][data-mp-key],input[data-mp-hex]';
const mobileRichFieldTickets=new WeakMap();
function mobileV36EffectFieldBinding(field){
 const {mpEffectType:type,mpEffectId:id,mpEffectKey:key}=field.dataset;
 return {type,id,key:field.hasAttribute('data-mp-effect-alpha')?'opacity':key};
}
function mobileV36SetAppearanceField(field,ticket,preview=false){
 if(!numericEditValid(field))return false;
 const value=field.valueAsNumber,{mpGradientField:key,mpStopId:id}=field.dataset;
 if(!key)return mobileV36ChangeRichEffect(mobileV36EffectFieldBinding(field),value,ticket,preview);
 return mobileV36ModifyGradient(e=>{
  if(e.fillType!=='gradient')return null;
  if(id)return mobileV36UpdateGradientStop(e,id,key,value);
  gradientGeometry(e);
  const point=key.startsWith('start')?e.gradientStart:e.gradientEnd;
  point[key.endsWith('X')?'x':'y']=value/100;
  return e;
 },ticket,preview);
}
function mobileV36MoveGradientStop(event){
 const interaction=mobileV36Interaction;
 if(interaction?.type!=='gradientStop'||interaction.pointerId!==event.pointerId)return;
 if(!interaction.moved&&Math.abs(event.clientX-interaction.startX)<3)return;
 interaction.moved=true;
 const {left,width}=interaction.target.closest('.mp-gradient-track').getBoundingClientRect();
 const position=clamp(Math.round(100*(event.clientX-left)/width),0,100);
 mobileV36ModifyGradient(e=>mobileV36UpdateGradientStop(e,interaction.stop,'pos',position),interaction.richTarget,true);
 mobileV36SyncRichAppearance(true);
}
function mobileV36SyncRichAppearance(preview=false){
 if(!mobileRichFormatting)return;
 const e=mobilePanelElement(),s=mobileV36State,target=mobilePanelTarget();
 const scope=mobileV36.querySelector('[data-mp-gradient-scope]');
 if(scope)scope.textContent=target.kind==='range'?mobileGradientRangeReason:target.reason||'Весь слой';
 const controls=mobileV36.querySelector('[data-mp-gradient-controls]');
 if(controls)controls.disabled=target.kind!=='layer';
 const stops=controls&&e.fillType==='gradient'?mobileGradientStops(e):[];
 const track=mobileV36.querySelector('.mp-gradient-track-paint');
 if(track)track.style.background=gradientCSS({...e,gradientMode:'linear'});
 for(const button of mobileV36.querySelectorAll('[data-mp-gradient-stop]')){
  const stop=stops.find(entry=>entry.key===button.dataset.mpGradientStop);
  if(!stop)continue;
  button.style.left=stop.pos+'%';
  button.style.setProperty('--stop',hexAlpha(stop.color,stop.alpha));
 }
 for(const button of mobileV36.querySelectorAll('[data-mp-gradient]'))button.disabled=target.kind!=='layer';
 for(const field of mobileV36.querySelectorAll(mobileAppearanceField)){
  if(field===document.activeElement&&field.type==='number'||preview&&field===mobileV36Interaction?.target)continue;
  const {mpGradientField:key,mpStopId:id}=field.dataset;
  let next;
  if(id)next=stops.find(entry=>entry.key===id)?.[key];
  else if(key){
   const {a,b}=readGradientGeometry(e),point=key.startsWith('start')?a:b;
   next=key.endsWith('X')?point.x/e.w:point.y/e.h;
   next=Number((100*next).toFixed(2));
  }else{
   const {type,key,id}=mobileV36EffectFieldBinding(field);
   next=mobileV36RichEffectInstance(e,type,id)?.[key]??(field.hasAttribute('data-mp-effect-alpha')?100:0);
  }
  if(next!==undefined)field.value=next;
  if(field.nextElementSibling?.tagName==='OUTPUT')field.nextElementSibling.value=field.value+'%';
 }
 const strokeScope=mobileV36.querySelector('[data-mp-stroke-color-scope]');
 const underlineScope=mobileV36.querySelector('[data-mp-underline-color-scope]');
 for(const scope of [strokeScope,underlineScope].filter(Boolean))
  scope.textContent=target.reason||(target.kind==='range'?'Выделение':'Весь слой');
 const hex=mobileV36.querySelector('[data-mp-hex]');
 if(hex&&hex!==document.activeElement&&!preview){
  const solid=s.tool==='color'&&s.colorTab!=='gradient';
  const state=solid?mobileV36Style('textColor'):strokeScope?mobileV36Style('stroke'):underlineScope?mobileUnderlineColorState(e):null;
  mobileV36InitColor();
  mobileV36SyncColorFields(undefined,state?.kind==='mixed');
  if(solid||underlineScope){
   const alpha=solid?mobileV36StyleValue('fillOpacity',100):state.inkOpacity;
   mobileV36.querySelector('[data-mp-preview]').style.opacity=typeof alpha==='number'?alpha/100:1;
  }
 }
}
function mobileV36RichHistory(){
 const s=mobileV36State;
 if(s.tool==='effects'||s.tool==='color'&&(s.sub==='gradientSettings'||s.colorTab==='gradient')){
  if(s.fxColor&&(!mobileV36RichEffectInstance(mobilePanelElement(),s.fxColor.type,s.fxColor.id)||!s.fxColor.id&&!mobileV36EffectActive(mobilePanelElement(),s.fxColor.type))){
   s.fxColor=null;s.sub='effectSettings';
  }
  if(s.colorTab==='gradient'&&s.sub==='colorEdit'&&mobilePanelElement().fillType!=='gradient')s.sub='gradientSettings';
  mobileV36InitColor();mobileV36Render();
 }
}
function mobileV36RichAppearanceClick(button){
 const s=mobileV36State,{mpAction:action,mpGradient:palette,mpFillMode:mode,mpGradientStyle:direction,mpGradientStop:stop,
  mpEffectInstance:instance,mpEffectType:type,mpEffectId:id,mpFxCommand:command}=button.dataset;
 if(action==='strokeColor'||action==='underlineColor'){
  s.sub=action;mobileV36InitColor();mobileV36Render();return true;
 }
 if(instance){mobileV36OpenRichEffect(type,instance);return true}
 if(command){
  if(command==='add')mobileV36OpenRichEffect(type,'',true);
  else if(mobileV36ChangeRichEffect({type,id,key:command})){
   if(command==='remove')s.sub='';
   mobileV36Render();
  }
  return true;
 }
 if(action==='gradientSettings'||action==='colorEdit'&&s.tool==='color'&&mobilePanelElement().fillType==='gradient'){
  s.sub='gradientSettings';s.colorTab='gradient';s.expanded=true;mobileV36Render();return true;
 }
 if(!mode&&!palette&&!direction&&!stop&&!['addStop','removeStop','stopColor'].includes(action))return false;
 if(button.matches(':disabled')||mobilePanelTarget().kind!=='layer')return true;
 const element=mobilePanelElement(),current=mobileRichGradientStop(element);
 if(stop)s.richStop=stop;
 else if(action==='stopColor'){s.sub='colorEdit';s.colorTab='gradient';mobileV36InitColor()}
 else if(mode)mobileV36ModifyGradient(e=>{
  if((e.fillType||'solid')===mode)return e;
  e.fillType=mode;
  if(mode==='gradient'){
   e.fill=e.textColor||e.fill||'#000000';gradientGeometry(e);gradientStops(e);
  }else e.fill=e.textColor=normalizeHex(e.fill)||e.textColor||'#000000';
  return e;
 });
 else if(palette){
  const [fill,fill2]=palette.split(',');
  mobileV36ModifyGradient(e=>setMobileGradientPreset(e,fill,fill2));
  s.sub='gradientSettings';s.colorTab='gradient';s.richStop=null;
 }else if(direction)mobileV36ModifyGradient(e=>{setMobileGradientDirection(e,direction);return e});
 else if(action==='addStop'&&mobileGradientStops(element).length<12){
  let added;
  mobileV36ModifyGradient(e=>{added=addGradientStop(e,50);return e});
  s.richStop=added?.id;
 }else if(action==='removeStop'&&mobileGradientStops(element).length>2){
  mobileV36ModifyGradient(e=>mobileV36UpdateGradientStop(e,current.key,'remove'));
  s.richStop=null;
 }
 mobileV36Render();
 return true;
}

let mobileV36NudgeTimer=null,mobileV36Interaction=null;
function mobileV36InteractionModel(){return JSON.stringify({elements:app.doc?.elements,groups:app.doc?.groups})}
function mobileV36BeginInteraction(type,ev,target){
 if(mobileV36Interaction)return false;
 if(mobileRichFormatting){
  const interaction={type,pointerId:ev.pointerId,target,color:mobileV36RichColorTarget()};
  mobileV36Interaction=interaction;
  mobileRichFormatting.blurField();
  const richTarget=mobileRichFormatting.session.beginFormat();
  if(!richTarget){
   mobileV36Interaction=null;
   mobileRichFormatting.flushViewport();
   return false;
  }
  interaction.richTarget=richTarget;
  try{target.setPointerCapture(ev.pointerId)}catch{}
  return true;
 }
 const key=target.dataset.mpKey||'textColor',textRange=type==='textRange'||type==='plane'&&!mobileV36State.fxColor&&mobileV36State.colorTab!=='gradient'&&mobileTextTarget(key).kind==='range';
 if(textRange)mobileTextBeginGesture(key,mobileTextTarget(key),target);
 mobileV36Interaction={type,pointerId:ev.pointerId,target,documentId:app.doc.id,before:mobileV36InteractionModel(),textRange};
 try{target.setPointerCapture(ev.pointerId)}catch{}
 return true;
}
function mobileV36FinishInteraction(ev,cancel=false){
 const interaction=mobileV36Interaction;
 if(!interaction||(ev&&ev.pointerId!==interaction.pointerId))return;
 if(ev?.type==='lostpointercapture'&&ev.target!==interaction.target)return;
 // Clear ownership before release/commit; lostcapture and repeated cancel are inert.
 mobileV36Interaction=null;
 if(interaction.type==='nudge'){
  clearTimeout(mobileV36NudgeTimer);mobileV36NudgeTimer=null;
  mobileNudgeMeasureTimer=setTimeout(()=>{mobileNudgeClearMeasurements();if(app.doc)paint()},850);
 }
 try{if(interaction.target.hasPointerCapture(interaction.pointerId))interaction.target.releasePointerCapture(interaction.pointerId)}catch{}
 if(interaction.richTarget){
  const canceled=cancel||ev?.type==='pointercancel'||ev?.type==='lostpointercapture';
  if(canceled||interaction.target.matches(mobileAppearanceField))interaction.target.dataset.mpAborted='1';
  if(ev)mobileRichFormatting?.session.suspendInput();
  mobileRichFormatting?.session.endFormat(interaction.richTarget,canceled);
  mobileRichFormatting?.flushViewport();
  mobileRichFormatting?.sync();
  if(interaction.type==='gradientStop'&&interaction.moved&&!canceled&&mobileRichFormatting){
   mobileV36State.richStop=interaction.stop;mobileV36Render();
  }
  return;
 }
 if(interaction.textRange)mobileTextFinishGesture();
 else if(app.doc?.id===interaction.documentId&&interaction.before!==mobileV36InteractionModel()){
  if(interaction.type==='plane'&&mobileV36State.fxColor)mobileV36CommitEffect('Цвет эффекта');
  else mobileV36Commit();
 }
}
function mobileV36Nudge(dir,step=1){
 const shift={left:[-1,0],right:[1,0],up:[0,-1],down:[0,1]}[dir],elements=picked().filter(x=>!isLayerLocked(x));
 if(!shift||!elements.length)return false;
 for(const e of elements){e.x+=shift[0]*step;e.y+=shift[1]*step}
 clearTimeout(mobileNudgeMeasureTimer);mobileNudgeMeasureDoc=app.doc.id;
 paint();saveSoon();return true;
}
function mobileV36EndNudge(){if(mobileV36Interaction?.type==='nudge')mobileV36FinishInteraction()}
function mobileV36StartNudge(ev){
 const arrow=ev.target.closest('[data-mp-nudge]');if(!arrow)return false;
 ev.preventDefault();if(ev.button!==0||arrow.disabled||!mobileV36BeginInteraction('nudge',ev,arrow))return true;
 const owner=mobileV36Interaction,started=performance.now();
 const repeat=()=>{
  if(mobileV36Interaction!==owner)return;
  const progress=clamp((performance.now()-started-350)/2400,0,1);
  if(!mobileV36Nudge(arrow.dataset.mpNudge,1+Math.floor(3*progress))){mobileV36FinishInteraction();return}
  mobileV36NudgeTimer=setTimeout(repeat,100-60*progress);
 };
 if(mobileV36Nudge(arrow.dataset.mpNudge))mobileV36NudgeTimer=setTimeout(repeat,350);
 return true;
}
for(const root of [mobileV36,mobileNudge]){
 for(const type of ['contextmenu','selectstart','dragstart'])root.addEventListener(type,ev=>{if(ev.target.closest?.('[data-mp-nudge]'))ev.preventDefault()});
 root.addEventListener('click',ev=>{const arrow=ev.target.closest('[data-mp-nudge]');if(!arrow||!ev.isTrusted||ev.detail!==0||arrow.disabled)return;ev.preventDefault();if(mobileV36Interaction)return;if(mobileV36Nudge(arrow.dataset.mpNudge)){mobileV36Commit();mobileNudgeMeasureTimer=setTimeout(()=>{mobileNudgeClearMeasurements();paint()},850)}});
}
mobileNudge.addEventListener('pointerdown',mobileV36StartNudge);
window.addEventListener('blur',()=>{mobileV36FinishInteraction(undefined,true);mobileTextFinishGesture()});
document.addEventListener('visibilitychange',()=>{if(document.hidden){mobileV36FinishInteraction(undefined,true);mobileTextFinishGesture()}});
mobileV36.addEventListener('pointerdown',ev=>{
 if(!mobileRichFormatting&&mobileV36StartNudge(ev))return;
 mobileRichFormatting?.session.remember();
 const field=ev.target.closest('[data-mp-key],[data-mp-hue],[data-mp-hex],'+mobileAppearanceField);if(field){delete field.dataset.mpAborted;delete field.dataset.mpCanceled}
 const stop=mobileRichFormatting&&ev.target.closest('[data-mp-gradient-stop]');
 if(stop&&ev.button===0&&!stop.matches(':disabled')&&mobilePanelTarget().kind==='layer'){
  ev.preventDefault();
  if(mobileV36BeginInteraction('gradientStop',ev,stop))Object.assign(mobileV36Interaction,{startX:ev.clientX,stop:stop.dataset.mpGradientStop});
  return;
 }
 const appearance=mobileRichFormatting&&ev.target.matches('input[type=range]')&&ev.target.matches(mobileAppearanceField);
 const range=appearance?ev.target:ev.target.closest('input[type=range][data-mp-key],input[data-mp-hue]');
 if(range&&(mobileRichFormatting||!range.dataset.mpHue||!mobileV36State.fxColor&&mobileV36State.colorTab!=='gradient')&&(mobileRichFormatting||mobileTextTarget(range.dataset.mpKey||'textColor').kind==='range'||range.dataset.mpKey==='opacity'&&mobileV36Text()&&app.inlineSession))mobileV36BeginInteraction('textRange',ev,range);
 const plane=ev.target.closest('[data-mp-plane]');
 if(plane){ev.preventDefault();if(mobileV36BeginInteraction('plane',ev,plane))mobileV36UpdatePlane({clientX:ev.clientX,clientY:ev.clientY,currentTarget:plane})}
});
mobileV36.addEventListener('pointermove',ev=>{
 const interaction=mobileV36Interaction;
 mobileV36MoveGradientStop(ev);
 if(interaction?.type==='plane'&&!interaction.canceled&&interaction.pointerId===ev.pointerId)mobileV36UpdatePlane({clientX:ev.clientX,clientY:ev.clientY,currentTarget:interaction.target});
});
// A matching release still finishes if capture was unavailable or the target moved.
for(const type of ['pointerup','pointercancel','lostpointercapture'])window.addEventListener(type,mobileV36FinishInteraction,true);
mobileV36.addEventListener('click',async ev=>{
 const b=ev.target.closest('button');if(!b||b.dataset.mpNudge)return;
 if(b.closest(':is(.mp-list-settings,.mp-paint-settings) .mp-body')&&!['strokeColor','underlineColor'].includes(b.dataset.mpAction))return;
 if(mobileRichFormatting&&(!mobileV36.contains(b)||!mobileV36State.tool||![
  'mpAction','mpFont','mpVariant','mpSwatch','mpFormat','mpValign','mpSpacingReset','mpStep','mpGradient','mpFillMode',
  'mpGradientStyle','mpGradientStop','mpEffect','mpEffectInstance','mpFxCommand','mpFxPick',
  'mpBaselineShift','mpTextCase','typographyReset',
 ].some(key=>key in b.dataset)))return;
 if(!['done','back','expand','fontSearch','fontSearchClose','fontImport','colorEdit','aspect'].includes(b.dataset.mpAction)&&!(b.dataset.mpTab&&mobileV36State.tool==='position')&&rejectMobilePanelTarget('panel',['lock','copy'].includes(b.dataset.mpMore)))return;
 mobileV36FinishInteraction(undefined,!!mobileRichFormatting);mobileTextFinishGesture();
 const systemFamily=b.dataset.mpFont||(b.dataset.mpVariant&&mobileV36Style('fontFamily').value);
 if(isSystemFont(systemFamily)){
  const [weight,style]=(b.dataset.mpVariant||regularVariant(systemFamily)).split(':');
  const target=mobilePanelElement(),session=mobileRichFormatting;
  await prepareSystemFace(systemFamily,weight,style,true);
  if(mobilePanelElement()!==target||mobileRichFormatting!==session||!b.isConnected)return;
 }
 if(mobileRichFormatting&&mobileV36RichAppearanceClick(b))return;
 if(b.dataset.mpAction){const action=b.dataset.mpAction;
  if(action==='done'){if(mobileRichFormatting){mobileRichFormatting.close();return}mobileV36Close();resumeInlineTextFromButton();return}
  if(action==='back'){if(mobileRichFormatting)mobileRichFormatting.back();else mobileV36Back();return}
  if(action==='expand'){mobileV36Expand();return}
  if(action==='fontSearch'||action==='fontSearchClose'){mobileV36State.fontSearch=action==='fontSearch';mobileV36Render();if(mobileV36State.fontSearch||!mobileRichFormatting)mobileV36.querySelector(mobileV36State.fontSearch?'[data-mp-search=font]':'[data-mp-font-category]')?.focus();return}
  if(mobileRichFormatting&&!['colorEdit','eyedropper'].includes(action))return;
  if(action==='fontImport'){$('#fontInput').click();return}
  if(action==='colorEdit'){
   const s=mobileV36State;s.colorFromPill=!s.expanded&&mobileV36Text();
   s.colorBodyScroll=mobileV36.querySelector('.mp-text-palette .mp-body')?.scrollTop||0;
   if(mobileV36Text()&&s.tool==='color'){
    s.colorTab=!mobileRichFormatting&&active().fillType==='gradient'&&mobileTextTarget('bold').kind==='layer'?'gradient':'solid';
    s.activeStop=0;
   }
   s.sub='colorEdit';s.expanded=true;mobileV36InitColor();mobileV36Render();return;
  }
  if(action==='aspect'){mobileV36State.aspectLock=!mobileV36State.aspectLock;mobileV36Render();return}
  if(action==='addStop'){const e=active();if(e.gradientStops?.length>=12){toast('Максимум 12 точек');return}e.fillType='gradient';e.gradientStops||=[{pos:0,color:e.fill||'#7857de',alpha:100},{pos:100,color:e.fill2||'#ffffff',alpha:100}];gradientStops(e);gradientGeometry(e);const stop={id:uid(),pos:50,color:mobileV36HSVToHex(mobileV36State.hue,mobileV36State.sat,mobileV36State.value),alpha:100};e.gradientStops.push(stop);gradientStops(e);mobileV36State.activeStop=e.gradientStops.indexOf(stop);mobileV36Commit();mobileV36Render();return}
  if(action==='eyedropper'){if(mobileRichFormatting){mobileRichFormatting.pick();return}mobileV36State.picking=true;mobileV36.className='';mobileV36.innerHTML='';mobileV36ResetView();toast('Пипетка: коснись нужного цвета на холсте');return}
 }
 if(b.dataset.mpFont&&mobileRichFormatting){
  const f=b.dataset.mpFont,same=mobileV36StyleValue('fontFamily')===f;
  const [w,st]=regularVariant(f).split(':');
  if(cloudLibraryHost.fontsUI?.needsLoad(f,w,st)){
   const target=mobilePanelElement(),session=mobileRichFormatting,statusEl=mobileV36.querySelector('[data-mp-font-state]');
   if(statusEl){statusEl.hidden=false;statusEl.textContent='Загружаем шрифт…';}
   try{await cloudLibraryHost.fontsUI.ensureFamilyReady(f,w,st)}
   catch(err){if(statusEl&&statusEl.isConnected){statusEl.hidden=false;statusEl.textContent=err?.message||'Не удалось загрузить шрифт'}toast(err?.message||'Не удалось загрузить шрифт');return}
   if(mobilePanelElement()!==target||mobileRichFormatting!==session||!b.isConnected)return;
   if(statusEl&&statusEl.isConnected){statusEl.hidden=true;statusEl.textContent='';}
  }
  if(!same)mobileV36Property('fontFamily',f,true);
  mobileV36State.fontVariantFamily=same&&mobileV36State.fontVariantFamily===f?null:f;
  mobileV36Render();return;
 }
 if(b.dataset.mpFont){const f=b.dataset.mpFont,same=active()?.fontFamily===f;if(v41FontUnavailable(f)){toast('Шрифт недоступен на этом устройстве');return}
  const [w,st]=regularVariant(f).split(':');
  if(cloudLibraryHost.fontsUI?.needsLoad(f,w,st)){
   const target=mobilePanelElement(),statusEl=mobileV36.querySelector('[data-mp-font-state]');
   if(statusEl){statusEl.hidden=false;statusEl.textContent='Загружаем шрифт…';}
   try{await cloudLibraryHost.fontsUI.ensureFamilyReady(f,w,st)}
   catch(err){if(statusEl&&statusEl.isConnected){statusEl.hidden=false;statusEl.textContent=err?.message||'Не удалось загрузить шрифт'}toast(err?.message||'Не удалось загрузить шрифт');return}
   if(mobilePanelElement()!==target||!b.isConnected)return;
   if(statusEl&&statusEl.isConnected){statusEl.hidden=true;statusEl.textContent='';}
  }
  if(!same||mobileTextTarget('fontFamily').kind!=='layer')await applyFontFamily(f);mobileV36State.fontVariantFamily=(same&&mobileV36State.fontVariantFamily===f)?null:f;mobileV36Render();resumeInlineTextFromButton();return}
 if(b.dataset.mpVariant){
  const fam=mobileV36State.fontVariantFamily||mobileV36StyleValue('fontFamily')||active()?.fontFamily||'';
  const [w,st]=String(b.dataset.mpVariant).split(':');
  if(fam&&cloudLibraryHost.fontsUI?.needsLoad(fam,w,st)){
   const target=mobilePanelElement(),session=mobileRichFormatting,statusEl=mobileV36.querySelector('[data-mp-font-state]');
   if(statusEl){statusEl.hidden=false;statusEl.textContent='Загружаем начертание…';}
   try{await cloudLibraryHost.fontsUI.ensureFamilyReady(fam,w,st)}
   catch(err){if(statusEl&&statusEl.isConnected){statusEl.hidden=false;statusEl.textContent=err?.message||'Не удалось загрузить начертание'}toast(err?.message||'Не удалось загрузить начертание');return}
   if(mobilePanelElement()!==target||mobileRichFormatting!==session||!b.isConnected)return;
  }
  mobileV36Property('fontVariant',b.dataset.mpVariant,true);mobileV36SyncTextStyle();resumeInlineTextFromButton();return;
 }
 if(b.dataset.mpSwatch){
  if(mobileV36State.tool==='color'&&!mobileRichFormatting)mobileV36State.colorTab='solid';
  mobileV36ApplyColor(b.dataset.mpSwatch,true);
  if(mobileRichFormatting){mobileV36SyncRichAppearance();return}
  if(mobileV36State.fxColor){mobileV36InitColor();mobileV36SyncColorFields();return}
  if(mobileV36Text())mobileV36SyncTextStyle();else mobileV36Render();
  resumeInlineTextFromButton();return;
 }
 if(b.dataset.mpStrokeColor){mobileV36Property('stroke',b.dataset.mpStrokeColor,true);mobileV36Render();return}
 if(b.dataset.mpGradient){
  const e=active(),[fill,fill2]=b.dataset.mpGradient.split(',');
  const next=setMobileGradientPreset({...e},fill,fill2);
  if(e.type==='text')commitMobileTextFormat(e,next,null,'Градиент текста');
  else {restoreInlineElement(e,next);mobileV36Commit()}
  mobileV36Render();return;
 }
 if(b.dataset.mpGradientStyle){
  const e=active(),next={...e,fillType:'gradient'};
  if(e.gradientStops)next.gradientStops=clone(e.gradientStops);
  setMobileGradientDirection(next,b.dataset.mpGradientStyle);gradientStops(next);
  if(e.type==='text')commitMobileTextFormat(e,next,null,'Направление градиента');
  else {restoreInlineElement(e,next);mobileV36Commit()}
  mobileV36Render();return;
 }
 if(b.dataset.mpStop){mobileV36State.activeStop=Number(b.dataset.mpStop);const stop=active().gradientStops?.[mobileV36State.activeStop];if(stop){[mobileV36State.hue,mobileV36State.sat,mobileV36State.value]=mobileV36HexToHSV(stop.color)}mobileV36Render();return}
 if(b.dataset.mpTab){if(mobileV36State.tool==='color'&&mobileV36State.sub==='colorEdit'){mobileV36State.colorTab=b.dataset.mpTab;const e=active();
  if(e.type==='text'){mobileV36State.activeStop=0;mobileV36InitColor();mobileV36Render();return}
  e.fillType=mobileV36State.colorTab==='gradient'?'gradient':'solid';if(e.fillType==='gradient'&&!e.gradientStops)e.gradientStops=[{pos:0,color:e.fill||'#7857de',alpha:100},{pos:100,color:e.fill2||'#78b0ef',alpha:100}];if(e.fillType==='gradient'){gradientStops(e);gradientGeometry(e)}mobileV36Commit()}
  else mobileV36State.tab=b.dataset.mpTab;mobileV36Render();return}
 if(b.dataset.mpFormat){mobileV36Format(b.dataset.mpFormat);return}
 if(b.dataset.mpBaselineShift){mobileV36ApplyTypography('baselineShift',b.dataset.mpBaselineShift);return}
 if(b.dataset.mpTextCase){mobileV36ApplyTypography('textCase',b.dataset.mpTextCase);return}
 if(b.hasAttribute('data-typography-reset')){mobileV36ApplyTypography('typography',b);return}
 if(b.dataset.mpSpacingReset){mobileV36ResetSpacing(b.dataset.mpSpacingReset);return}
 if(b.dataset.mpValign){mobileV36AlignText('verticalAlign',b.dataset.mpValign);return}
 if(b.dataset.mpArrange){if(!b.disabled)mobileV36ArrangeLayer(b.dataset.mpArrange);return}
 if(b.dataset.mpFxPick){mobileV36State.effectSettingsScroll=b.closest('.mp-body').scrollTop;mobileV36State.colorFromPill=false;mobileV36State.fxColor={type:b.dataset.mpFxPick,key:b.dataset.mpColorKey||'color',id:b.dataset.mpEffectId};mobileV36State.colorTab='solid';mobileV36State.sub='colorEdit';mobileV36State.expanded=true;mobileV36InitColor();mobileV36Render();return}
 if(b.dataset.mpEffect){if(!b.disabled)mobileV36ApplyEffect(b.dataset.mpEffect);return}
 if(b.dataset.mpMore){const id=b.dataset.mpMore;if(id==='copy')copyLayers();if(id==='paste')pasteLayers();if(id==='delete'){deleteElement();mobileV36Close();return}if(id==='lock')contextAction('lock');if(id==='group'){if(isOneGroup())ungroupSelected();else groupSelected()};if(id==='title')setTitleLayer(active(),true);if(id==='saveShape')openSaveSelectedShape();mobileV36Render();return}
 if(b.dataset.mpTextmode){const mode=b.dataset.mpTextmode,e=active();if(mode==='path'&&(!e.textPathPoints||e.textPathPoints.length<2)){e.textPathPoints=[{x:0,y:.72},{x:.25,y:.15},{x:.5,y:.15},{x:.75,y:.72},{x:1,y:.72}];e.textPathOffset=0;e.textPathSide='above'}mobileV36Property('textMode',mode,true);mobileV36Render();return}
 if(b.dataset.mpBlend){mobileV36Property('blendMode',b.dataset.mpBlend,true);mobileV36Render();return}
 if(b.dataset.mpStep){const k=b.dataset.mpStep,step=Number(b.closest('.mp-stepper').querySelector('[data-mp-key]').step)||1;const input=b.closest('.mp-stepper').querySelector('input'),value=mobileRangeKeys.has(k)?mobileV36StyleValue(k,k==='fontSize'?24:0):mobilePanelElement()?.[k];const n=Number(value||0)+Number(b.dataset.dir)*step;mobileV36Property(k,clamp(n,Number(input.min),Number(input.max)),true);mobileV36SyncTextStyle();if(!mobileV36Text())mobileV36Render();resumeInlineTextFromButton();return}
});
mobileV36.addEventListener('input',ev=>{
 const t=ev.target;if(t.closest('.mp-list-settings')||t.dataset.mpAborted||rejectMobilePanelTarget('panel'))return;
 if(t.dataset.mpSearch==='font'){
  const list=mobileV36.querySelector('.mp-font-scroll'),category=mobileV36State.fontCategory||'all',filter=t.value.toLowerCase().trim();
  mobileV36State.query=t.value;list.innerHTML=mobileV36FontRows(category,filter);
  list.dataset.mpFontScope=JSON.stringify([category,filter]);list.scrollTop=0;mobileV36SyncTextStyle();return;
 }
 if(mobileRichFormatting&&t.matches('input:not([type=range])'))return;
 if(mobileRichFormatting&&t.matches(mobileAppearanceField)){
  const ticket=mobileV36Interaction?.richTarget;
  if(ticket){mobileV36SetAppearanceField(t,ticket,true);mobileV36SyncRichAppearance(true)}
  return;
 }
 if(t.dataset.mpSearch){mobileV36State.query=t.value;const pos=t.selectionStart;mobileV36Render();const field=mobileV36.querySelector('[data-mp-search]');if(field){field.focus();field.setSelectionRange(pos,pos)}return}
 if(t.dataset.mpHue){mobileV36State.hue=Number(t.value);const hex=mobileV36HSVToHex(mobileV36State.hue,mobileV36State.sat,mobileV36State.value);if(!mobileRichFormatting||mobileV36Interaction?.richTarget)mobileV36ApplyColor(hex,false);if(mobileRichFormatting||mobileV36State.fxColor){mobileV36SyncColorFields();return}const plane=mobileV36.querySelector('[data-mp-plane]');if(plane)plane.style.background=`hsl(${mobileV36State.hue} 100% 50%)`;const field=mobileV36.querySelector('[data-mp-hex]');if(field)field.value=hex;const sw=mobileV36.querySelector('[data-mp-preview]');if(sw)sw.style.background=hex;return}
 if(t.dataset.mpHex){
  if(/^#[0-9a-fA-F]{6}$/.test(t.value)){mobileV36ApplyColor(t.value,false);mobileV36InitColor();if(mobileV36State.fxColor)mobileV36SyncColorFields(t)}
  return;
 }
 if(t.hasAttribute('data-mp-effect-alpha')&&mobileV36State.fxColor){
  const opacity=mobileEffectOpacity(mobileV36State.fxColor);
  if(!opacity)return;
  opacity.target[opacity.key]=t.valueAsNumber;
  t.nextElementSibling.value=t.value+'%';paint();saveSoon();return;
 }
 if(t.dataset.mpEffectKey){const e=active(),f=e.effects?.find(x=>x.type===t.dataset.mpEffectType&&x.enabled!==false);if(f)f[t.dataset.mpEffectKey]=Number(t.value);else e[t.dataset.mpEffectKey]=Number(t.value);paint();saveSoon();const sibling=[...mobileV36.querySelectorAll(`[data-mp-effect-key="${t.dataset.mpEffectKey}"]`)].find(x=>x!==t);if(sibling)sibling.value=t.value;return}
 if(t.dataset.mpKey){const key=t.dataset.mpKey;if(mobileV36State.aspectLock&&['w','h'].includes(key)&&!t.dataset.mpAspectStart){t.dataset.mpAspectStart=JSON.stringify({w:active().w,h:active().h})}const value=t.hasAttribute('data-line-height-input')?readLineHeightInput(t):t.dataset.mpSizeScale?mobileV36SizeValue(Number(t.value)):t.value;if(!mobileRichFormatting||mobileV36Interaction?.richTarget)mobileV36Property(key,value,false);const displayed=t.hasAttribute('data-line-height-input')?t.value:value;t.setAttribute('aria-valuetext',String(displayed));const sibling=[...mobileV36.querySelectorAll(`[data-mp-key="${key}"]`)].find(x=>x!==t);if(sibling){sibling.value=sibling.dataset.mpSizeScale?mobileV36SizePosition(Number(value)):displayed;sibling.dataset.styleState='value'}return}
});
bindLineHeightControl(mobileV36,true);
mobileV36.addEventListener('change',ev=>{const t=ev.target;
 if(t.closest('.mp-list-settings'))return;
 if(t.matches('[data-typography-master],[data-typography-rule],[data-typography-nbsp]')){
  if(mobileRichFormatting&&!mobileV36.contains(t))return;
  mobileV36FinishInteraction();mobileTextFinishGesture();mobileV36ApplyTypography('typography',t);return;
 }
 if(t.dataset.mpCanceled||t.dataset.mpAborted){delete t.dataset.mpCanceled;return}if(rejectMobilePanelTarget('panel'))return;
 if(t.matches('[data-text-auto-font]')){
  if(mobileRichFormatting){mobileRichFormatting.session.suspendInput();mobileV36Property('autoFontSize',t.checked,true)}
  else setTextAutoFont(t.checked);
  mobileV36SyncTextStyle();return;
 }
 if(mobileRichFormatting&&t.matches('[data-mp-gradient-select]')){
  if(mobilePanelTarget().kind==='layer'){
   mobileV36State.richStop=t.value;mobileV36Render();
  }
  return;
 }
 if(mobileRichFormatting&&t.matches(mobileAppearanceField+','+mobileRichExactField)){
  const exact=mobileRichFieldTickets.get(t);
  const ticket=t.type==='range'?mobileV36Interaction?.richTarget:exact?.ticket;
  if(t.type!=='range'&&!ticket)return;
  if(t.matches(mobileAppearanceField))mobileV36SetAppearanceField(t,ticket,!!mobileV36Interaction?.richTarget);
  else if(t.dataset.mpHex)mobileV36ApplyRichColor(exact.color,t.value,ticket);
  else mobileRichFormatting.session.format(t.dataset.mpKey,t.hasAttribute('data-line-height-input')?readLineHeightInput(t):t.value,ticket);
  queueMicrotask(()=>mobileRichFormatting?.sync());
  return;
 }
 if(t.matches('[data-mp-font-category]')){mobileV36State.fontCategory=t.value;mobileV36Render();mobileV36.querySelector('[data-mp-font-category]')?.focus();return}
 if(t.dataset.mpHue||t.dataset.mpHex){
  if(mobileRichFormatting&&t.dataset.mpHex&&!/^#[\da-f]{6}$/i.test(t.value)){
   t.value=mobileV36StyleValue('textColor');return;
  }
  const {hue,sat,value,fxColor}=mobileV36State;
  const color=t.dataset.mpHex?(fxColor?normalizeHex(t.value)||mobileV36HSVToHex(hue,sat,value):t.value):mobileV36HSVToHex(hue,sat,value);
  mobileV36ApplyColor(color,true);
  if(fxColor){if(t.dataset.mpHex)mobileV36InitColor();mobileV36SyncColorFields()}
  else if(!mobileV36.querySelector('.mp-text-color-editor'))requestAnimationFrame(()=>mobileV36Render());
  else if(mobileV36State.colorTab==='gradient'){
   const index=mobileV36State.activeStop,stop=active()?.gradientStops?.[index],button=mobileV36.querySelector(`[data-mp-stop="${index}"]`);
   if(stop&&button){button.style.backgroundColor=stop.color;button.setAttribute('aria-label',`Точка ${index+1} · ${stop.color}`)}
   if(t.dataset.mpHex&&stop)t.value=stop.color;
  }else queueMicrotask(mobileV36SyncTextStyle);
  return;
 }
 if(t.hasAttribute('data-mp-effect-alpha')||t.dataset.mpEffectKey){mobileV36CommitEffect('Параметры эффекта');return}
 if(t.dataset.mpKey){const e=active(),k=t.dataset.mpKey;let n=Number(t.value);if(mobileV36State.aspectLock&&['w','h'].includes(k)){let before;try{before=JSON.parse(t.dataset.mpAspectStart)}catch{before=null}if(before){const factor=n/Math.max(1,before[k]),other=k==='w'?'h':'w';e[other]=Math.max(1,Math.round(before[other]*factor*100)/100)}}mobileV36Property(k,t.hasAttribute('data-line-height-input')?readLineHeightInput(t):t.dataset.mpSizeScale?mobileV36SizeValue(Number(t.value)):t.value,true);if(['w','h','x','y','rotation'].includes(k))requestAnimationFrame(()=>mobileV36Render());else if(mobileV36Text())mobileV36SyncTextStyle();return}
});
mobileV36.addEventListener('focusin',ev=>{
 const field=ev.target;
 if(field.dataset){delete field.dataset.mpAborted;delete field.dataset.mpCanceled}
 if(mobileRichFormatting&&field.type!=='range'&&field.matches(mobileAppearanceField+','+mobileRichExactField))
  mobileRichFieldTickets.set(field,{ticket:mobileRichFormatting.session.formatTarget(),
   color:field.dataset.mpHex?mobileV36RichColorTarget():null});
});
mobileV36.addEventListener('focusout',ev=>{
 if(ev.target.matches('[data-mp-key],[data-mp-hex]')){
  mobileTextFinishGesture();
  if(mobileV36Text())queueMicrotask(mobileV36SyncTextStyle);
 }
});
mobileV36.addEventListener('keydown',ev=>{
 if(ev.isComposing)return;
 if(mobileRichFormatting&&ev.target.matches(mobileAppearanceField+','+mobileRichExactField)){
  if(ev.key==='Escape'){
   ev.preventDefault();ev.stopPropagation();ev.target.dataset.mpCanceled='1';ev.target.blur();mobileRichFormatting.sync();return;
  }
  if(ev.key==='Enter'&&ev.target.type!=='range'){ev.preventDefault();ev.stopPropagation();ev.target.blur();return}
  if(ev.target.type==='range')delete ev.target.dataset.mpAborted;
 }
 if(ev.target.matches('[data-mp-size-scale]')&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(ev.key)){ev.preventDefault();const delta=['ArrowRight','ArrowUp'].includes(ev.key)?1:-1,value=clamp(Number(mobileV36StyleValue('fontSize',24))+delta,1,500);ev.target.value=mobileV36SizePosition(value);ev.target.dispatchEvent(new Event('input',{bubbles:true}));ev.target.dispatchEvent(new Event('change',{bubbles:true}));return}
 if(ev.key==='Escape'&&ev.target.matches('[data-mp-key],[data-mp-hex]')){mobileTextCancelGesture();ev.preventDefault();ev.stopPropagation();mobileV36Render();return}
 if(ev.key==='Enter'&&ev.target.matches('[data-mp-hex]')){
  ev.preventDefault();
  if(!mobileV36.querySelector('.mp-text-color-editor'))ev.target.dispatchEvent(new Event('change',{bubbles:true}));
  ev.target.blur();if(!mobileV36State.fxColor)resumeInlineTextFromButton();
 }
 if(ev.key==='Enter'&&ev.target.matches('[data-mp-search]')){ev.preventDefault();ev.target.blur();restoreSelectionWithoutFocus()}
},true);
// Numeric property edits use native change-on-blur to finalize their existing
// inspector/effect/mobile history transaction. Enter also releases focus so
// the next arrow key moves the selected layer rather than stepping the input.
const numericEditLastValue=new WeakMap();
// Step mismatch is intentional: manual numeric values may be fractional even when slider/arrow steps are whole numbers.
// Manual size controls step by 1px from the current (possibly fractional)
 // value. Auto-fit still uses its own independent 0.1px search grid.
function stepInspectorFontSize(field,direction){
 const layer=active()||picked()[0];
 if(!layer||field.disabled||field.readOnly)return false;
 const base=Number.isFinite(field.valueAsNumber)?field.valueAsNumber:
  (inlineStyleRange()?inlineSelectionStyle():richTextSpans(layer)[0]?.style||resolveRichTextStyle(layer)).fontSize;
 if(!Number.isFinite(base))return false;
 const next=clamp(base+direction,Number(field.min)||1,Number(field.max)||100000);
 field.value=String(Number(next.toFixed(8)));
 return true;
}
const numericEditValid=field=>field.value.trim()!==''&&Number.isFinite(field.valueAsNumber)&&!field.validity.badInput&&!field.validity.rangeUnderflow&&!field.validity.rangeOverflow;
for(const root of [$('#inspector'),$('#fxPopover'),$('#fxMenu'),$('#fxChooser'),mobileV36]){
 root.addEventListener('focusin',ev=>{const field=ev.target;if(field.matches?.('input[type="number"]:not([data-mp-list-field],[data-mp-paint-field])'))numericEditLastValue.set(field,field.value)});
 root.addEventListener('input',ev=>{
  const field=ev.target;if(!field.matches?.('input[type="number"]:not([data-mp-list-field],[data-mp-paint-field])'))return;
  // Empty/partial/out-of-range values must not reach Number('') => 0 in the
  // existing live input handlers. Keep the last accepted live value instead.
  if(!numericEditValid(field)){ev.stopPropagation();return}
  numericEditLastValue.set(field,field.value);
 },true);
 root.addEventListener('change',ev=>{
  const field=ev.target;if(!field.matches?.('input[type="number"]:not([data-mp-list-field],[data-mp-paint-field])'))return;
  if(!numericEditValid(field)){
   if(mobileRichFormatting&&mobileV36.contains(field)){ev.stopImmediatePropagation();queueMicrotask(()=>mobileRichFormatting?.sync());return}
   if(field.closest('#mobilePropertyUI')&&mobileTextGestureKeys.has(field.dataset.mpKey)){mobileTextCancelGesture();field.value=field.dataset.mpKey==='opacity'?(active()?.opacity??100):mobileV36StyleValue(field.dataset.mpKey);ev.stopImmediatePropagation();return}
   field.value=numericEditLastValue.get(field)??'';
   // An effective run value is not necessarily the layer default. Rejecting
   // invalid leading input must not write that displayed value to the layer.
   if(field.dataset.key==='lineHeight'){ev.stopImmediatePropagation();return}
  }else numericEditLastValue.set(field,field.value);
 },true);
 root.addEventListener('keydown',ev=>{
  const field=ev.target;
  if(systemKey(ev)||!field.matches?.('input[type="number"]:not([data-mp-list-field],[data-mp-paint-field])'))return;
  const draft=fieldDrafts.get(field);
  if(root.id==='inspector'&&ev.key==='Escape'&&draft?.dirty&&draft.value!==''){
   ev.preventDefault();ev.stopPropagation();
   field.value=draft.value;
   field.dispatchEvent(new Event('input',{bubbles:true}));
   field.blur();
   if(app.editingId)restoreInlineCaret();else canvas.focus({preventScroll:true});
   return;
  }
  if(field.dataset.key==='fontSize'&&field.hasAttribute('data-step-amount')&&['ArrowUp','ArrowDown'].includes(ev.key)){
   ev.preventDefault();ev.stopPropagation();
   const previous=field.value;
   if(stepInspectorFontSize(field,ev.key==='ArrowUp'?1:-1)&&field.value!==previous){
    field.dispatchEvent(new Event('input',{bubbles:true}));
    if(field.isConnected)field.dispatchEvent(new Event('change',{bubbles:true}));
   }
   return;
  }
  if(field.hasAttribute('data-line-height-input')&&field.step==='any'&&['ArrowUp','ArrowDown'].includes(ev.key)){
   ev.preventDefault();
   const n=Number(field.value||100)+(ev.key==='ArrowUp'?1:-1);
   field.value=clamp(n,lineHeightMinimum,Number(field.max));
   field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));return;
  }
  if(field.dataset.key==='lineHeight'&&['ArrowUp','ArrowDown'].includes(ev.key)&&field.value===''&&active()?.type==='text'){
   ev.preventDefault();ev.stopPropagation();
   const base=inlineStyleRange()?inlineSelectionStyle().lineHeight:resolveRichTextStyle(active()).lineHeight;
   field.value=String(Number(Math.max(Number(field.min)||.05,(base==='auto'?1.15:base)+(ev.key==='ArrowUp'?1:-1)*(Number(field.step)||.05)).toFixed(8)));
   field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));return;
  }
  if(ev.key!=='Enter')return;
  if(field.closest('#mobilePropertyUI')&&mobileTextGestureKeys.has(field.dataset.mpKey)&&!numericEditValid(field)){mobileTextCancelGesture();ev.preventDefault();ev.stopPropagation();field.dataset.mpCanceled='1';field.value=field.dataset.mpKey==='opacity'?(active()?.opacity??100):mobileV36StyleValue(field.dataset.mpKey);field.blur();if(app.editingId)restoreInlineCaret();return}
  ev.preventDefault();ev.stopPropagation();
  if(!numericEditValid(field)&&field.dataset.key!=='lineHeight')field.value=numericEditLastValue.get(field)??'';
  // Invalid leading must reach the rejecting change guard before restoration.
  // blur produces the same one change event as leaving the field by mouse.
  field.blur();
  if(app.editingId)restoreInlineCaret();else if(!mobileV36Small()&&app.doc&&documentTabSession.activeId!=='home')canvas.focus({preventScroll:true});
 },true);
}
// Unified compact steppers for number fields rendered in the desktop UI.
// Keep the original input, min/max/step and its delegated input/change handlers.
function enhanceNumericField(field){
 if(field.closest('.k-num-wrap,#mobilePropertyUI')||field.hasAttribute('data-no-stepper'))return;
 const wrap=document.createElement('span');wrap.className='k-num-wrap';
 field.before(wrap);wrap.appendChild(field);
 const label=(field.getAttribute('aria-label')||field.title||field.closest('label')?.textContent||'значение').trim().slice(0,70);
 const controls=document.createElement('span');controls.className='k-num-steps';
 for(const [direction,title,path] of [['up','Увеличить','M4 8l4-4 4 4'],['down','Уменьшить','M4 4l4 4 4-4']]){
  const button=document.createElement('button');button.type='button';
  button.className='k-num-step';button.dataset.numDirection=direction;
  button.setAttribute('aria-label',title+' '+label);button.title=title+' '+label;
  button.innerHTML='<svg aria-hidden="true" viewBox="0 0 16 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+path+'"/></svg>';
  controls.appendChild(button);
 }
 wrap.appendChild(controls);
}
function enhanceNumericFields(node){
 if(node.nodeType!==1)return;
 if(node.matches('input[type="number"]'))enhanceNumericField(node);
 node.querySelectorAll('input[type="number"]').forEach(enhanceNumericField);
}
const numericControlsObserver=new MutationObserver(records=>{
 for(const record of records)for(const node of record.addedNodes)enhanceNumericFields(node);
});
numericControlsObserver.observe(document.body,{childList:true,subtree:true});
enhanceNumericFields(document.body);
document.addEventListener('pointerdown',ev=>{
 if(ev.pointerType==='mouse'&&ev.button===0&&ev.target.closest('.k-num-step'))ev.preventDefault();
},true);
document.addEventListener('click',ev=>{
 const button=ev.target.closest('.k-num-step');if(!button)return;
 ev.preventDefault();ev.stopPropagation();
 const field=button.closest('.k-num-wrap')?.querySelector('input[type="number"]');
 if(!field||field.disabled||field.readOnly)return;
 const previous=field.value;
 try{
  // Mixed range typography starts at the effective first character, not empty -> 0.
  // Add the step directly so a fractional origin is not snapped to a grid.
  if(field.dataset.key==='fontSize'&&field.hasAttribute('data-step-amount')){
   if(!stepInspectorFontSize(field,button.dataset.numDirection==='up'?1:-1))return;
  }else if(field.id==='cpAlphaInput'&&pickerRangeAlpha()&&inlineStyleRange()){
   const base=Number.isFinite(field.valueAsNumber)?field.valueAsNumber:inlineSelectionStyle()[pickerAlphaKey()];
   field.value=String(clamp(base+(button.dataset.numDirection==='up'?1:-1)*(Number(field.step)||1),0,100));
  }else if((field.dataset.key==='letterSpacing'&&inlineStyleRange())||(field.dataset.key==='lineHeight'&&active()?.type==='text')||(field.dataset.key==='strokeWidth'&&(active()||picked()[0])?.type==='text')){
   const style=inlineStyleRange()?inlineSelectionStyle():field.dataset.key==='strokeWidth'?(richTextSpans(active()||picked()[0])[0]?.style||resolveRichTextStyle(active()||picked()[0])):resolveRichTextStyle(active());
   const base=Number.isFinite(field.valueAsNumber)?field.valueAsNumber:style[field.dataset.key],step=Number(field.step)||.5;
   let next=base+(button.dataset.numDirection==='up'?step:-step);
   if(field.min!=='')next=Math.max(next,Number(field.min));
   field.value=String(Number(next.toFixed(8)));
  }else if(button.dataset.numDirection==='up')field.stepUp();
  else field.stepDown();
 }catch{
  // step="any" does not support the native stepping methods.
  const step=Number(field.getAttribute('data-step-amount'))||1;
  const base=Number.isFinite(field.valueAsNumber)?field.valueAsNumber:0;
  let next=base+(button.dataset.numDirection==='up'?step:-step);
  if(field.min!=='')next=Math.max(next,Number(field.min));
  if(field.max!=='')next=Math.min(next,Number(field.max));
  field.value=String(Number(next.toFixed(8)));
 }
 if(previous===field.value)return;
 field.dispatchEvent(new Event('input',{bubbles:true}));
 // Keep native edit transactions: one finalized change per button click.
 if(field.isConnected)field.dispatchEvent(new Event('change',{bubbles:true}));
},true);
// Trigger mobile toolbox actions before the legacy bubble handler handles "more".
$('#quickBubble').addEventListener('click',ev=>{if(mobileV36Small()&&ev.target.closest('[data-quick=more]')){ev.stopImmediatePropagation();mobileV36Open('more',true)}},true);
$('#mobileConfirm').onclick=()=>{if(app.editingId){closeInlineText();return}if(mobileV36State.tool)mobileV36Back();else setSelected([])};
// One same-document sentinel is shared with the desktop guard, and armed only
// while mobile UI owns Back. Once all levels are closed, navigation is not rearmed.
let mobileImeVisible=false,mobileViewportMaxHeight=innerHeight;
function mobileTopPanel(){
 if(currentDialog())return currentDialog().cancel;
 if(!$('#documentTabsMenu').classList.contains('hidden'))return ()=>closeDocumentTabsMenu(true);
 if(mobileV36State.tool)return ()=>mobileV36Back();
 if(app.mobileLayersOpen)return ()=>toggleMobileLayers(false);
 if($('#rightPanel').classList.contains('open'))return ()=>hideInspector();
 const overlay=Object.entries(mobileOverlayNodes()).find(([key,el])=>!['layers','inspector'].includes(key)&&!el.classList.contains('hidden'));
 if(overlay)return ()=>{overlay[1].classList.add('hidden');syncMobileOverlayState()};
 for(const id of ['textModeMenu','mobileLayerActionMenu']){const el=$('#'+id);if(el&&!el.classList.contains('hidden'))return ()=>el.classList.add('hidden')};
 if(app.marqueeTool&&!app.mobileSelectionMenuDismissed)return ()=>{app.mobileSelectionMenuDismissed=true;updateSelectionToolbar()};
 if(app.penTool)return ()=>finishMobileDrawing(true);
 if(app.inkTool&&!inkPopoverOpenedWithTool&&!$('#inkPopover').classList.contains('hidden'))return ()=>$('#inkPopover').classList.add('hidden');
 if(app.inkTool)return ()=>inkStop();
 if(!$('#inkPopover').classList.contains('hidden'))return ()=>{inkStop();$('#inkPopover').classList.add('hidden')};
 if(!$('#fillPopover').classList.contains('hidden'))return ()=>closeFillPopover();
 return null;
}
function mobileBackPending(){return !homeVisible()&&(!!app.mobileRichText||mobileImeVisible||!!app.editingId||!!mobileTopPanel()||!!app.selectedIds.length)}
function mobileBack(){
 if(app.mobileRichText){app.mobileRichText.view.back(mobileImeVisible);v41KeyboardViewport();return true}
 mobileTextFinishGesture();
 if(homeVisible())return false;
 if(mobileImeVisible){mobileTextPaint.cancel();mobileImeVisible=false;const focused=document.activeElement;if(focused?.matches('input,textarea,select'))focused.blur();return true}
 const panel=mobileTopPanel();
 if(panel&&(!$('#documentTabsMenu').classList.contains('hidden')||$$('.dialog:not(.hidden)').length)){panel();return true}
 if(panel&&(['colorEdit','effectSettings'].includes(mobileV36State.sub)||mobileV36State.tool==='paint'||mobileV36State.tool==='format'&&mobileV36State.sub)){panel();return true}
 if(app.editingId)closeInlineText();
 if(panel){panel();return true}
 if(app.selectedIds.length){setSelected([]);return true}
 return false;
}
window.addEventListener('keydown',ev=>{
 if(systemKey(ev)||(!app.mobileRichText&&modalOpen()))return;
 if(ev.key==='Escape'&&(mobileTextPaint.escape(ev.target)||mobileListSettings.escape(ev.target))){ev.preventDefault();ev.stopImmediatePropagation();return}
 if(ev.key==='Escape'&&ev.target.closest('#mobilePropertyUI')&&ev.target.matches('[data-mp-key],[data-mp-hex]')){mobileV36FinishInteraction(undefined,true);mobileTextCancelGesture();ev.preventDefault();ev.stopImmediatePropagation();ev.target.dataset.mpCanceled='1';ev.target.blur();mobileV36SyncTextStyle();return}
 if(ev.target.id==='zoomInput'||(!app.mobileRichText&&!mobileV36Small())||!['Escape','BrowserBack','GoBack'].includes(ev.key))return;
 if(mobileBack()){ev.preventDefault();ev.stopImmediatePropagation()}
},true);
const mobileBackObserver=new MutationObserver(()=>{if(mobileV36Small())rearmBackGuard()});
for(const root of [$('#app'),$('#shade'),$('#mobilePropertyUI'),$('#documentTabsMenu')])mobileBackObserver.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['class']});
// Draw mobile-only text enhancements through the same Canvas path used for PNG export.
const mobileV36BaseDrawText=drawTextGlyphs;
drawTextGlyphs=function(c,e,method='fill'){
 if(supportsHorizontalTextLayout(e))return mobileV36BaseDrawText(c,e,method);
 if(e.type==='text'&&e.mobileArcRadius&&e.textMode!=='path'){
  c.save();c.font=fontString(e);c.textBaseline='middle';c.textAlign='center';
  const source=String(e.text||'').split('\n')[0],r=Math.max(70,Math.abs(e.mobileArcRadius)*3),dir=Math.sign(e.mobileArcRadius)||1;
  const widths=[...source].map(ch=>c.measureText(ch).width),len=widths.reduce((a,b)=>a+b,0),start=-len/(2*r),center=e.w/2;
  let offset=0;for(let i=0;i<source.length;i++){const angle=start+(offset+widths[i]/2)/r;const y=dir*r*(1-Math.cos(angle));c.save();c.translate(center+r*Math.sin(angle),e.h/2+y);c.rotate(dir*angle);if(method==='stroke')c.strokeText(source[i],0,0);else c.fillText(source[i],0,0);c.restore();offset+=widths[i]}c.restore();return
 }
 mobileV36BaseDrawText(c,e,method);
 const decorations=resolveRichTextStyle(e);
 if(method!=='fill'||(!decorations.underline&&!decorations.strikethrough)||e.textMode==='vertical'||e.textMode==='path')return;
 c.save();c.font=fontString(e);const lines=wrapLines(c,e),lh=(e.lineHeight||1.15)*(e.fontSize||24),linew=Math.max(1,e.fontSize/19);
 c.strokeStyle=c.fillStyle;c.lineWidth=linew;
 lines.forEach((line,i)=>{const w=Math.min(e.w,c.measureText(line).width+Math.max(0,line.length-1)*(e.letterSpacing||0));const x=e.textAlign==='center'?(e.w-w)/2:e.textAlign==='right'?e.w-w:0;const y=i*lh+e.fontSize*.8;for(const offset of [decorations.underline?e.fontSize*.1:null,decorations.strikethrough?-e.fontSize*.31:null])if(offset!==null){c.beginPath();c.moveTo(x,y+offset);c.lineTo(x+w,y+offset);c.stroke()}});c.restore();
};
const mobileV36BasePaintText=paintText;
paintText=function(c,e){
 if(e.mobileBackground){c.save();c.fillStyle=e.mobileBackgroundColor||'#7857de';const p=Number(e.mobileBackgroundPadding)||0;c.fillRect(-p,-p,e.w+p*2,e.h+p*2);c.restore()}
 c.save();if(e.mobileGlow){c.shadowBlur=Number(e.mobileGlow)||15;c.shadowColor=e.mobileGlowColor||'#7857de'}
 mobileV36BasePaintText(c,e);c.restore();
};

// v0.40: unified mobile gesture router is installed below.
// v0.40: a dismissed selection toolbar leaves the pixel selection intact.
document.addEventListener('pointerdown',ev=>{
 if(!mobileV36Small()||!app.marqueeTool)return;
 if(ev.target.closest('#selectionToolbar,#selectionMenu,[data-mobile="marquee"],#dockMarquee,#canvasHost,#canvas'))return;
 if(ev.target.closest('#mobileToolbars,#mobilePropertyUI,#mobileLayersSheet'))return;
 app.mobileSelectionMenuDismissed=true;updateSelectionToolbar();$('#selectionMenu').classList.add('hidden');
},true);
// Canvas-based eyedropper works in Android where EyeDropper API is not available.
$('#stageScroller').addEventListener('pointerdown',ev=>{
 if(!mobileV36State.picking)return;
 ev.preventDefault();ev.stopPropagation();ev.stopImmediatePropagation();
 mobileV36State.picking=false;
 try{const p=clientDocPoint(ev),x=Math.round(p.x),y=Math.round(p.y),d=app.doc;
  if(x<0||y<0||x>=d.width||y>=d.height){toast('Нажми на холст, а не на фон');mobileV36Render();return}
  const buffer=document.createElement('canvas');buffer.width=d.width;buffer.height=d.height;
  const c=buffer.getContext('2d',{willReadFrequently:true});paintDocument(c,d,false);
  const [r,g,b,a]=c.getImageData(x,y,1,1).data;
  if(a<10){toast('Этот участок прозрачный');mobileV36Render();return}
  const hex='#'+[r,g,b].map(n=>n.toString(16).padStart(2,'0')).join('').toUpperCase();
  mobileV36ApplyColor(hex,true);mobileV36InitColor();mobileV36Render();
 }catch(e){console.warn('Пипетка',e);toast('Не удалось взять цвет с холста');mobileV36Render()}
},true);




// Actual position of the toolbar (not its nominal CSS height) anchors every compact drawer.
function syncMobileToolbarAnchor(){if(!mobileV36Small())return;const toolbar=$('#mobileToolbars');if(!toolbar)return;
 const top=toolbar.getBoundingClientRect().top;
 const height=Math.max(0,window.innerHeight-top);
 document.documentElement.style.setProperty('--mobile-toolbar-anchor',height+'px');
 // Bottom sheets are fixed in the visual viewport on mobile browsers; the
 // browser's collapsing address bar can make innerHeight larger than its
 // visible height. Keep the shape drawer aligned to the visible toolbar.
 const vv=window.visualViewport;
 const visualBottom=(vv?.offsetTop||0)+(vv?.height||window.innerHeight);
 document.documentElement.style.setProperty('--mobile-visual-toolbar-anchor',Math.max(0,visualBottom-top)+'px');
}
new ResizeObserver(syncMobileToolbarAnchor).observe($('#mobileToolbars'));
window.addEventListener('resize',syncMobileToolbarAnchor,{passive:true});
window.visualViewport?.addEventListener('resize',syncMobileToolbarAnchor,{passive:true});
syncMobileToolbarAnchor();
// Universal two-finger handling precedes canvas tools in capture phase.
const v39Touches=new Map(),v39Stage=$('#stageScroller');let v39Gesture=null,v39Consumed=new Set(),v39Pending=null,v39InlineClick=false;
function v39FlushPending(){
 if(!v39Pending)return;
 const pending=v39Pending;v39Pending=null;clearTimeout(pending.timer);
 if(v39Touches.size>1||v39Consumed.has(pending.id))return;
 const target=pending.target?.isConnected?pending.target:v39Stage;
 target.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,composed:true,
  pointerId:pending.id,pointerType:'touch',isPrimary:true,button:0,buttons:1,pressure:.5,
  clientX:pending.x,clientY:pending.y}));
}

function cancelCanvasGesture(){
 if(v39Pending){clearTimeout(v39Pending.timer);v39Pending=null}
 v39Touches.clear();v39Consumed.clear();v39Gesture=null;v39InlineClick=false;
 app.handDrag=null;
 if(app.drag||app.maskDraft||app.inkDraft||app.altBrushDrag||app.pinch)v39RestoreTentative();
 touchPointers.clear();
}
window.addEventListener('blur',cancelCanvasGesture);
function v39RestoreTentative(){
 const d=app.drag;
 if(d?.type==='penEdit'){
  const e=app.doc.elements.find(x=>x.id===d.id);if(e)e.pathNodes=d.original;
 }
 if(d?.type==='penCreate'&&app.penDraft){
  const draft=app.penDraft;draft.nodes=draft.undoStack.pop()||[];
  if(!draft.nodes.length)app.penDraft=null;
  updateHistoryButtons();
 }
 if(d?.type==='textPathCreate'&&app.textPathDraft){
  app.textPathDraft.nodes.pop();
  if(!app.textPathDraft.nodes.length)app.textPathDraft=null;
 }
 if(d?.type==='guideMove'&&app.doc.rulers?.[d.index])app.doc.rulers[d.index].pos=d.originalPos;
 if(d?.duplicated&&d.copySource){
  const ids=new Set(d.copySource.ids||d.originals.map(e=>e.id));
  app.doc.elements=app.doc.elements.filter(el=>!ids.has(el.id));
  app.doc.groups.splice(d.copySource.groups);
  setSelected(d.copySource.selection);
 }
 if(app.altBrushDrag)$('#inkSizeBadge').classList.add('hidden');
 if(d?.orig&&d.id){const e=app.doc.elements.find(x=>x.id===d.id);if(e){if(isCropDrag(d)){if(activeCropTarget()===e&&app.cropSession?.id===d.cropSessionId&&app.doc.id===d.docId&&(app.doc.activeSlideIndex??0)===d.slideIndex)restoreCropFields(e,d.orig)}else if(d.type==='gradient')restoreGradientDrag(e,d.orig);else Object.assign(e,d.orig)}}
 if(d?.originals)for(const orig of d.originals){const e=app.doc.elements.find(x=>x.id===orig.id);if(e)Object.assign(e,orig)}
 app.drag=null;inkCancel();app.maskDraft=null;app.altBrushDrag=null;app.pinch=null;
 if(typeof touchPointers!=='undefined')touchPointers.clear();
 if(d){app.guides=[];refreshInspector();refreshLayers()}
 paint();
}
v39Stage.addEventListener('pointerdown',ev=>{
 if(!mobileV36Small()||!ev.isTrusted||(ev.pointerType!=='touch'&&!app.editingId))return;
 if(ev.target.closest('#quickBubble,button,input,[contenteditable]')||(!app.editingId&&ev.target.closest('textarea')))return;
 v39InlineClick=false;
 const outside=!ev.target.closest('#inlineText,#inlineWysiwyg');
 v39Touches.set(ev.pointerId,{x:ev.clientX,y:ev.clientY,startX:ev.clientX,startY:ev.clientY,started:performance.now(),inlineId:app.editingId,outside,moved:false});
 // Keep inline pointers natural until release or a second finger; never replay them.
 if(app.editingId&&v39Touches.size===1){
  if(outside){ev.preventDefault();ev.stopImmediatePropagation();v39InlineClick=true;try{v39Stage.setPointerCapture(ev.pointerId)}catch{}}
  return;
 }
 if(v39Touches.size===1&&!v39Consumed.size){
  if(v39Pending)clearTimeout(v39Pending.timer);
  v39Pending={id:ev.pointerId,x:ev.clientX,y:ev.clientY,target:ev.target};
  v39Pending.timer=setTimeout(v39FlushPending,95);
  ev.preventDefault();ev.stopImmediatePropagation();return;
 }
 if(v39Pending){clearTimeout(v39Pending.timer);v39Pending=null;}

 if(v39Touches.size===2){
  if(app.editingId)v39InlineClick=true;
  v39RestoreTentative();
  const pts=[...v39Touches.values()],mx=(pts[0].x+pts[1].x)/2,my=(pts[0].y+pts[1].y)/2;
  v39Gesture={distance:Math.max(1,Math.hypot(pts[0].x-pts[1].x,pts[0].y-pts[1].y)),zoom:app.zoom,mid:{x:mx,y:my}};
  for(const id of v39Touches.keys())v39Consumed.add(id);
  ev.preventDefault();ev.stopImmediatePropagation();
  try{v39Stage.setPointerCapture(ev.pointerId)}catch{}
 }else if(v39Consumed.size){ev.preventDefault();ev.stopImmediatePropagation();}
},true);
v39Stage.addEventListener('pointermove',ev=>{
 const point=v39Touches.get(ev.pointerId);if(!point)return;
 const dx=ev.clientX-point.x,dy=ev.clientY-point.y;
 point.x=ev.clientX;point.y=ev.clientY;
 if(Math.hypot(point.x-point.startX,point.y-point.startY)>6)point.moved=true;
 if(point.inlineId&&!v39Gesture&&!v39Consumed.has(ev.pointerId)){
  if(point.outside){ev.preventDefault();ev.stopImmediatePropagation();if(point.moved){v39Stage.scrollLeft-=dx;v39Stage.scrollTop-=dy}}
  return;
 }
 if(v39Pending&&v39Pending.id===ev.pointerId&&Math.hypot(point.x-v39Pending.x,point.y-v39Pending.y)>4)v39FlushPending();
 if(!v39Gesture&&!v39Consumed.has(ev.pointerId))return;
 ev.preventDefault();ev.stopImmediatePropagation();
 if(v39Gesture&&v39Touches.size>=2){const pts=[...v39Touches.values()],x=(pts[0].x+pts[1].x)/2,y=(pts[0].y+pts[1].y)/2;
  const distance=Math.hypot(pts[0].x-pts[1].x,pts[0].y-pts[1].y);
  // Zoom is anchored at the *current* finger midpoint; changes in midpoint also pan.
  const dx=x-v39Gesture.mid.x,dy=y-v39Gesture.mid.y;
  v39Stage.scrollLeft-=dx;v39Stage.scrollTop-=dy;
  setZoom(v39Gesture.zoom*distance/v39Gesture.distance,{x,y});
  v39Gesture.mid={x,y};
  if(mobileV36State.expanded)mobileV36State.userViewAdjusted=true;
 }
},true);
for(const type of ['pointerup','pointercancel'])v39Stage.addEventListener(type,ev=>{
 const point=v39Touches.get(ev.pointerId);if(!point)return;
 if(point.inlineId&&point.outside&&!v39Consumed.has(ev.pointerId)){
  ev.preventDefault();ev.stopImmediatePropagation();
  if(type==='pointerup'&&v39Touches.size===1&&!point.moved&&performance.now()-point.started<350&&app.editingId===point.inlineId)closeInlineText();
 }
 if(v39Pending?.id===ev.pointerId){
  if(type==='pointercancel'){clearTimeout(v39Pending.timer);v39Pending=null}
  else v39FlushPending();
 }
 v39Touches.delete(ev.pointerId);
 if(v39Consumed.has(ev.pointerId)){ev.preventDefault();ev.stopImmediatePropagation();v39Consumed.delete(ev.pointerId);}
 if(v39Touches.size<2)v39Gesture=null;
},true);


for(const type of ['click','dblclick'])v39Stage.addEventListener(type,ev=>{if(v39InlineClick){ev.preventDefault();ev.stopImmediatePropagation()}},true);

// v0.41: measure the actual visual viewport while the Android IME is showing.
let inlineViewportFrame=null;
function v41KeyboardViewport(){
 const vv=window.visualViewport,typing=!!document.activeElement?.matches('input,textarea,select,#mobileRichText #source');
 if(!typing)mobileViewportMaxHeight=innerHeight;
 else if(app.mobileRichText)mobileViewportMaxHeight=Math.max(mobileViewportMaxHeight,innerHeight);
 mobileImeVisible=typing&&Math.max(innerHeight,mobileViewportMaxHeight)-((vv?.offsetTop||0)+(vv?.height||innerHeight))>100;
 const editing=!!app.editingId&&mobileV36Small(),root=document.documentElement;
 document.body.classList.toggle('karto-keyboard-open',editing);
 if(editing){const vv=window.visualViewport;
  root.style.setProperty('--v41-visual-height',(vv?.height||innerHeight)+'px');
  const bottom=(vv?.offsetTop||0)+(vv?.height||innerHeight);
  root.style.setProperty('--v41-visual-bottom',bottom+'px');
  root.style.setProperty('--v41-editor-height',Math.max(0,bottom-$('#app').getBoundingClientRect().top)+'px');
 }else{root.style.removeProperty('--v41-visual-height');root.style.removeProperty('--v41-visual-bottom');root.style.removeProperty('--v41-editor-height')}
 if(inlineViewportFrame!==null)cancelAnimationFrame(inlineViewportFrame);
 inlineViewportFrame=requestAnimationFrame(()=>{inlineViewportFrame=null;if(app.mobileRichText)return;syncMobileToolbarAnchor();if(app.editingId){positionInlineText();if(mobileV36State.tool)mobileV36ApplyView();revealInlineText()}else if(mobileV36Text()&&mobileV36State.tool)mobileV36ApplyView()});
}
window.addEventListener('resize',v41KeyboardViewport,{passive:true});
window.visualViewport?.addEventListener('resize',v41KeyboardViewport,{passive:true});
window.visualViewport?.addEventListener('scroll',v41KeyboardViewport,{passive:true});

// Opt-in, geometry-only Android IME probe. Never read document or input contents.
if(new URLSearchParams(location.search).get('debugIme')==='1'){
 const probe=document.createElement('aside');probe.id='imeDiagnostics';
 probe.setAttribute('aria-label','Диагностика IME');
 probe.innerHTML='<details><summary>IME: <span data-ime-gap>измерение</span></summary><button type="button">Скопировать диагностику</button><span data-ime-status role="status"></span><pre></pre></details>';
 document.body.appendChild(probe);
 const selectors=['body','#app','.app-body','.stage-column','#stageScroller','#mobileToolbars','#mobileContext'];
 const variables=['--document-tab-height','--v41-visual-height','--v41-editor-height','--v41-visual-bottom','--mobile-toolbar-anchor'];
 const properties=['display','position','height','min-height','max-height','flex','flex-shrink','box-sizing','padding-top','padding-bottom','margin-top','margin-bottom','bottom','overflow-y'];
 let frame=null;
 function measure(){
  const vv=window.visualViewport,root=document.documentElement,style=getComputedStyle(root);
  const bottom=(vv?.offsetTop||0)+(vv?.height||innerHeight),elements={};
  for(const selector of selectors){const el=document.querySelector(selector);if(!el)continue;
   const css=getComputedStyle(el);
   elements[selector]={rect:el.getBoundingClientRect().toJSON(),css:Object.fromEntries(properties.map(key=>[key,css.getPropertyValue(key)]))};
  }
  const bar=elements['#mobileToolbars'].rect,appRect=elements['#app'].rect;
  return {schema:1,units:'CSS px; DOMRect and visualBottom relative to layout viewport',
   viewport:{policy:document.querySelector('meta[name="viewport"]')?.content,innerHeight,clientHeight:root.clientHeight,scrollY,devicePixelRatio,
    visualViewport:vv?{height:vv.height,width:vv.width,offsetTop:vv.offsetTop,offsetLeft:vv.offsetLeft,pageTop:vv.pageTop,scale:vv.scale}:null,visualBottom:bottom},
   keyboardLayout:document.body.classList.contains('karto-keyboard-open'),
   variables:Object.fromEntries(variables.map(key=>[key,style.getPropertyValue(key).trim()])),elements,
   toolbarHeight:bar.height,gaps:{visualBottomToToolbar:bottom-bar.bottom,appBottomToToolbar:appRect.bottom-bar.bottom,visualBottomToApp:bottom-appRect.bottom},
   document:{clientHeight:root.clientHeight,scrollHeight:root.scrollHeight,bodyScrollHeight:document.body.scrollHeight}};
 }
 function update(){frame=null;const data=measure();probe.querySelector('pre').textContent=JSON.stringify(data,null,2);
  probe.querySelector('[data-ime-gap]').textContent='зазор '+data.gaps.visualBottomToToolbar.toFixed(1)+' px';
 }
 function schedule(){if(frame===null)frame=requestAnimationFrame(update)}
 // Preserve the active textarea/caret and the current IME geometry when copying.
 probe.addEventListener('pointerdown',ev=>{if(ev.target.closest('button,summary'))ev.preventDefault()});
 probe.querySelector('button').addEventListener('click',async()=>{
  const status=probe.querySelector('[data-ime-status]');
  try{await navigator.clipboard.writeText(JSON.stringify(measure(),null,2));status.textContent='Скопировано'}
  catch{status.textContent='Копирование недоступно; выделите JSON ниже'}
 });
 for(const target of [window,window.visualViewport].filter(Boolean))for(const type of ['resize','scroll'])target.addEventListener(type,schedule,{passive:true});
 window.addEventListener('orientationchange',schedule,{passive:true});
 const observer=new ResizeObserver(schedule);for(const selector of selectors)observer.observe(document.querySelector(selector));
 const mutations=new MutationObserver(schedule);mutations.observe(document.body,{attributes:true,attributeFilter:['class']});
 mutations.observe(document.documentElement,{attributes:true,attributeFilter:['style']});
 schedule();
}

// v0.44: Editable text on geometrical boundaries. Old `textMode:path` documents remain readable.
let boundaryPanelOpen=false;
const boundarySmall=()=>mobileV36Small();
const boundarySupported=e=>!!e&&e.type!=='text'&&e.type!=='raster'&&(
 ['rect','circle','ellipse','image','triangle','star','hexagon','diamond','pentagon','octagon','chevron','arrow','cross','trapezoid','heart','speech','semicircle','parallelogram','path','vector'].includes(e.type)||!!e.vectorD);
function boundaryVectorContours(src){
 const inputs=src.vectorParts?.length?src.vectorParts.map(p=>({d:p.d,matrix:p.matrix})):[{d:src.vectorD||SHAPE_INDEX.get(src.vectorId)?.d,matrix:null}];
 const pieces=[];for(const part of inputs){if(!part.d)continue;
  const subs=part.d.match(/[mM][^mM]*/g)||[part.d];
  for(const d of subs)if(d.trim())pieces.push({d,matrix:part.matrix});
 }return pieces;
}
function boundarySampleElement(src,contourIndex=0){
 if(src.type==='vector'){
  const part=boundaryVectorContours(src)[contourIndex];if(!part)return null;
  try{const p=document.createElementNS('http://www.w3.org/2000/svg','path');p.setAttribute('d',part.d);
   const length=p.getTotalLength();if(!Number.isFinite(length)||length<1)return null;
   const mat=part.matrix?new DOMMatrix(part.matrix):null;
   const count=Math.min(1400,Math.max(60,Math.ceil(length/1.7)));
   const points=Array.from({length:count+1},(_,i)=>{const q=p.getPointAtLength(length*i/count),v=mat?new DOMPoint(q.x,q.y).matrixTransform(mat):q;return vectorPointInFrame(src.vectorViewBox,v.x,v.y)});
   let closed=/[zZ]\s*$/.test(part.d.trim());
   if(Math.hypot(points[0].x-points.at(-1).x,points[0].y-points.at(-1).y)<.006)closed=true;
   return {points,closed};
  }catch(err){console.warn('Контур SVG недоступен',err);return null}
 }
 const pts=[],w=Math.max(1,src.w),h=Math.max(1,src.h);let current=null,begin=null,closed=false;
 const put=(x,y)=>{const p={x:x/w,y:y/h};if(!pts.length||Math.hypot(p.x-pts.at(-1).x,p.y-pts.at(-1).y)>1e-6)pts.push(p);current={x,y}};
 const cubic=(a,b,c,d)=>{const approx=Math.hypot(d.x-a.x,d.y-a.y)+Math.hypot(a.x-b.x,a.y-b.y)+Math.hypot(b.x-c.x,b.y-c.y)+Math.hypot(c.x-d.x,c.y-d.y);const n=Math.min(120,Math.max(12,Math.ceil(approx/7)));
  for(let i=1;i<=n;i++){const t=i/n,u=1-t;put(u*u*u*a.x+3*u*u*t*b.x+3*u*t*t*c.x+t*t*t*d.x,u*u*u*a.y+3*u*u*t*b.y+3*u*t*t*c.y+t*t*t*d.y)}};
 const l={beginPath(){pts.length=0;current=null;begin=null;closed=false},moveTo(x,y){put(x,y);begin={x,y}},lineTo(x,y){put(x,y)},bezierCurveTo(x1,y1,x2,y2,x,y){const a=current||{x:0,y:0};cubic(a,{x:x1,y:y1},{x:x2,y:y2},{x,y})},quadraticCurveTo(x1,y1,x,y){const a=current||{x:0,y:0};cubic(a,{x:a.x+2/3*(x1-a.x),y:a.y+2/3*(y1-a.y)},{x:x+2/3*(x1-x),y:y+2/3*(y1-y)},{x,y})},
  closePath(){if(begin)put(begin.x,begin.y);closed=true},rect(x,y,ww,hh){this.moveTo(x,y);this.lineTo(x+ww,y);this.lineTo(x+ww,y+hh);this.lineTo(x,y+hh);this.closePath()},
  roundRect(x,y,ww,hh,r){const rad=Math.min(ww/2,hh/2,Math.max(0,Array.isArray(r)?r[0]:r||0)),n=10;
   const arc=(cx,cy,a,b)=>{for(let i=1;i<=n;i++){const t=a+(b-a)*i/n;put(cx+rad*Math.cos(t),cy+rad*Math.sin(t))}};
   this.moveTo(x+rad,y);this.lineTo(x+ww-rad,y);arc(x+ww-rad,y+rad,-Math.PI/2,0);this.lineTo(x+ww,y+hh-rad);arc(x+ww-rad,y+hh-rad,0,Math.PI/2);this.lineTo(x+rad,y+hh);arc(x+rad,y+hh-rad,Math.PI/2,Math.PI);this.lineTo(x,y+rad);arc(x+rad,y+rad,Math.PI,Math.PI*1.5);this.closePath()},
  ellipse(cx,cy,rx,ry,rot,start,end,anticlockwise){const delta=anticlockwise?-Math.abs(end-start):end-start;const n=Math.min(720,Math.max(64,Math.ceil(Math.max(rx,ry)*Math.abs(delta)/5)));for(let i=0;i<=n;i++){const t=start+delta*i/n,px=rx*Math.cos(t),py=ry*Math.sin(t),x=cx+px*Math.cos(rot)-py*Math.sin(rot),y=cy+px*Math.sin(rot)+py*Math.cos(rot);if(i===0)this.moveTo(x,y);else put(x,y)}if(Math.abs(delta)>=Math.PI*2-.01)closed=true},
  arc(cx,cy,r,start,end,ccw){this.ellipse(cx,cy,r,r,0,start,end,ccw)}
 };
 try{pathFor(l,src)}catch(err){console.warn('Ошибка геометрии границы',err);return null}
 return pts.length>1?{points:pts,closed}:null;
}
// Trace actual raster pixel boundaries. Adjacent selected pixels share no edges.
function boundarySelectionLoops(selection,w,h){
 const bits=selection?.data,b=selection?.bounds;if(!bits||!b)return [];
 const stride=w*h>2500000?3:Math.max(1,Math.floor(Math.max(b.w,b.h)/650));
 const cw=Math.ceil(b.w/stride),ch=Math.ceil(b.h/stride);if(cw*ch>1500000){toast('Слишком большая маска выделения');return []}
 const hit=(x,y)=>x>=0&&y>=0&&x<cw&&y<ch&&!!bits[(Math.min(h-1,b.y+y*stride)|0)*w+(Math.min(w-1,b.x+x*stride)|0)];
 const edges=new Map();const key=(x,y)=>x+','+y;
 const push=(ax,ay,bx,by)=>{const k=key(ax,ay);if(!edges.has(k))edges.set(k,[]);edges.get(k).push({x:bx,y:by})};
 for(let y=0;y<ch;y++)for(let x=0;x<cw;x++)if(hit(x,y)){
  if(!hit(x,y-1))push(x,y,x+1,y);
  if(!hit(x+1,y))push(x+1,y,x+1,y+1);
  if(!hit(x,y+1))push(x+1,y+1,x,y+1);
  if(!hit(x-1,y))push(x,y+1,x,y);
 }
 const loops=[];let count=0;
 for(const [start,arr] of edges)while(arr.length){const [sx,sy]=start.split(',').map(Number),points=[{x:sx,y:sy}];let cur=arr.pop();if(!arr.length)edges.delete(start);
  while(cur&&count++<500000){points.push(cur);const k=key(cur.x,cur.y);if(k===start)break;const candidates=edges.get(k);cur=candidates?.pop();if(candidates&&!candidates.length)edges.delete(k)}
  if(points.length>=5&&key(points.at(-1).x,points.at(-1).y)===start){
   const world=points.map(p=>({x:b.x+p.x*stride,y:b.y+p.y*stride}));let area=0;for(let i=0;i<world.length-1;i++)area+=world[i].x*world[i+1].y-world[i+1].x*world[i].y;
   loops.push({points:world,closed:true,area:area/2});
  }
 }
 return loops.sort((a,b)=>Math.abs(b.area)-Math.abs(a.area));
}
function boundaryCreate(selection=false){
 if(!app.doc)return;let source=null,geom=null,frame;
 if(selection){
  const loops=boundarySelectionLoops(app.pixelSelection,app.doc.width,app.doc.height);
  if(!loops.length){toast('У выделения нет доступного контура');return}
  let index=0;if(loops.length>1){const choice=prompt(`Найдено контуров: ${loops.length} (включая отверстия). Выбери номер от 1 до ${loops.length}. По умолчанию — самый длинный.`, '1');if(choice===null)return;index=Number(choice)-1;if(!Number.isInteger(index)||index<0||index>=loops.length){toast('Некорректный номер контура');return}}
  const loop=loops[index],bounds={x:Math.min(...loop.points.map(p=>p.x)),y:Math.min(...loop.points.map(p=>p.y)),right:Math.max(...loop.points.map(p=>p.x)),bottom:Math.max(...loop.points.map(p=>p.y))};
  frame={x:bounds.x,y:bounds.y,w:Math.max(1,bounds.right-bounds.x),h:Math.max(1,bounds.bottom-bounds.y),rotation:0};
  geom={closed:true,points:loop.points.map(p=>({x:(p.x-frame.x)/frame.w,y:(p.y-frame.y)/frame.h}))};
 }else{
  source=active();if(!boundarySupported(source)){toast('Выбери фигуру, изображение или векторный путь');return}
  let selectedContour=0;if(source.type==='vector'){const n=boundaryVectorContours(source).length;if(n>1){const choice=prompt(`Фигура содержит ${n} независимых контуров. Введи номер от 1 до ${n}:`,'1');if(choice===null)return;selectedContour=Number(choice)-1;if(!Number.isInteger(selectedContour)||selectedContour<0||selectedContour>=n){toast('Некорректный номер контура');return}}}geom=boundarySampleElement(source,selectedContour);if(!geom){toast('Невозможно прочитать геометрию выбранного контура');return}source.__boundaryChosenContour=selectedContour;
  frame={x:source.x,y:source.y,w:source.w,h:source.h,rotation:source.rotation||0};
 }
 const e=defaultElement('text');e.name='Текст вдоль границ';e.text='Текст вдоль границы';e.textMode='boundary';e.x=frame.x;e.y=frame.y;e.w=frame.w;e.h=frame.h;e.rotation=frame.rotation;e.fontSize=Math.max(12,Math.round(Math.min(frame.w,frame.h)*.09));e.textColor='#161926';e.fillType='solid';
 e.pathBoundary={sourceId:source?.id||null,fallback:geom,contourIndex:source?.__boundaryChosenContour||0,sourceLast:source?{x:source.x,y:source.y,w:source.w,h:source.h,rotation:source.rotation||0}:null,position:0,side:'outside',reverse:false,mirror:false,offset:0,align:'start'};
 e.groupId=source?.groupId||null;if(source)delete source.__boundaryChosenContour;
 app.doc.elements.push(e);boundaryPanelOpen=true;setSelected([e.id],true);commit('Текст вдоль границ');refreshLayers();refreshInspector();refreshMobileTools();openInlineText();
}
// Frames belong to model editing, never to Canvas. Weak keys keep tabs/slides
// independent without serializing runtime state or copying whole documents.
const boundarySources=new WeakMap();
function boundarySourceState(src){return {frame:{x:src.x,y:src.y,w:src.w,h:src.h,rotation:src.rotation||0},signature:JSON.stringify([src.type,src.pathNodes,src.pathClosed,src.corner,src.vectorD,src.vectorId,src.vectorParts,src.vectorViewBox,src.w,src.h])}}
function boundaryRememberDoc(doc){
 const sources=new Map((doc?.elements||[]).map(e=>[e.id,e]));
 for(const e of doc?.elements||[]){const B=e.pathBoundary;if(e.type!=='text'||e.textMode!=='boundary'||!B?.sourceId){boundarySources.delete(e);continue}const src=sources.get(B.sourceId);
  boundarySources.set(e,{sourceId:B.sourceId,source:src,...(src&&src!==e&&boundarySupported(src)?boundarySourceState(src):{frame:null,signature:null})});
 }
}
function boundaryRenderElement(e,src,state=src&&boundarySourceState(src)){
 const B=e.pathBoundary;if(e.type!=='text'||!B?.sourceId||!src||src===e||!boundarySupported(src))return e;
 const old=B.sourceLast||boundarySources.get(e)?.frame||state.frame,now=state.frame;
 const changed=Object.keys(now).some(key=>now[key]!==old[key]);
 if(!changed&&B.geometrySignature===state.signature)return e;
 return {...e,...(changed?{x:e.x+now.x-old.x,y:e.y+now.y-old.y,w:Math.max(1,e.w+now.w-old.w),h:Math.max(1,e.h+now.h-old.h),rotation:(e.rotation||0)+now.rotation-old.rotation}:{}),
  pathBoundary:{...B,sourceLast:now,geometrySignature:state.signature,fallback:B.geometrySignature===state.signature?B.fallback:boundarySampleElement(src,B.contourIndex||0)||B.fallback}};
}
function boundaryRenderDoc(doc){
 if(!doc?.elements.some(e=>e.type==='text'&&e.textMode==='boundary'&&e.pathBoundary?.sourceId))return doc;
 const sources=new Map(doc.elements.map(e=>[e.id,e]));
 return {...doc,elements:doc.elements.map(e=>e.type==='text'&&e.textMode==='boundary'?boundaryRenderElement(e,sources.get(e.pathBoundary?.sourceId)):e)};
}
function boundarySyncDoc(doc){if(!doc?.elements)return;
 const sources=new Map(doc.elements.map(e=>[e.id,e]));
 for(const e of doc.elements){const B=e.pathBoundary;if(e.type!=='text'||e.textMode!=='boundary'||!B?.sourceId)continue;
  const previous=boundarySources.get(e),src=sources.get(B.sourceId);
  if(!src||src===e||!boundarySupported(src)){
   // Only an explicit removal of a previously present source breaks the link.
   if(previous?.sourceId===B.sourceId&&previous.frame){Object.assign(e,boundaryRenderElement(e,previous.source));e.pathBoundary.sourceId=null;e.pathBoundary.sourceLast=null}
   continue;
  }
  const state=boundarySourceState(src);
  if(previous?.sourceId===B.sourceId&&previous.signature===state.signature&&JSON.stringify(previous.frame)===JSON.stringify(state.frame))continue;
  Object.assign(e,boundaryRenderElement(e,src,state));
 }
 boundaryRememberDoc(doc);
}
function boundarySampleText(e){const b=e.pathBoundary,pts=b?.fallback?.points;if(!pts?.length)return null;
 const arr=pts.map(p=>({x:p.x*e.w,y:p.y*e.h}));let closed=!!b.fallback.closed;
 if(closed&&Math.hypot(arr[0].x-arr.at(-1).x,arr[0].y-arr.at(-1).y)>.01)arr.push({...arr[0]});
 if(b.reverse)arr.reverse();const dist=[0];for(let i=1;i<arr.length;i++)dist.push(dist[i-1]+Math.hypot(arr[i].x-arr[i-1].x,arr[i].y-arr[i-1].y));
 return {pts:arr,dist,total:dist.at(-1)||0,closed};
}
function boundaryGlyph(c,e,method){
 const path=boundarySampleText(e);if(!path||path.total<1)return false;
 const B=e.pathBoundary,cps=Array.from(String(e.text||'').replace(/\s*\n\s*/g,' '));c.save();c.font=fontString(e);c.textAlign='center';c.textBaseline='middle';
 const widths=cps.map(ch=>Math.max(0,c.measureText(ch).width+(e.letterSpacing||0))),textWidth=widths.reduce((a,b)=>a+b,0);
 const cap=path.total-(!path.closed?0:Math.max(2,(e.fontSize||24)*.15));
 const align=B.align==='center'?-.5:B.align==='end'?-1:0;
 let cursor=path.total*clamp(Number(B.position??0),0,100)/100+align*textWidth;
 const sampled=t=>{const len=path.total;let distance=path.closed?((t%len)+len)%len:clamp(t,0,len);
  let lo=1,hi=path.dist.length-1;while(lo<hi){const mid=(lo+hi)>>1;if(path.dist[mid]<distance)lo=mid+1;else hi=mid}const i=lo,a=path.pts[i-1],q=path.pts[i],segment=Math.max(.0001,path.dist[i]-path.dist[i-1]),k=(distance-path.dist[i-1])/segment;
  return {x:a.x+(q.x-a.x)*k,y:a.y+(q.y-a.y)*k,theta:Math.atan2(q.y-a.y,q.x-a.x)};};
 let area=0;if(path.closed){for(let i=0;i<path.pts.length-1;i++)area+=path.pts[i].x*path.pts[i+1].y-path.pts[i+1].x*path.pts[i].y}
 const side=B.side==='inside'?-1:1;
 // Clockwise paths have an outward-facing left normal in Canvas's positive-down coordinate system.
 const outward=path.closed?(area>0?-1:1):-1;
 let used=0;
 for(let i=0;i<cps.length;i++){
  const advance=widths[i],mid=cursor+advance/2;
  if(used+advance>cap+0.01||(!path.closed&&(mid<0||mid>path.total))){cursor+=advance;used+=advance;continue}
  const p=sampled(mid),normal=(Number(B.offset)||0)+side*outward*(e.fontSize||24)*.53;
  c.save();c.translate(p.x-Math.sin(p.theta)*normal,p.y+Math.cos(p.theta)*normal);c.rotate(p.theta);
  if(B.mirror)c.scale(1,-1);
  if(method==='stroke')c.strokeText(cps[i],0,0);else c.fillText(cps[i],0,0);
  c.restore();cursor+=advance;used+=advance;
 }
 c.restore();return true;
}
function boundarySet(key,value,done=true){const e=active(),b=e?.pathBoundary;if(!b)return;
 if(['position','offset'].includes(key)){const n=Number(value);if(!Number.isFinite(n))return;b[key]=key==='position'?clamp(n,0,100):clamp(n,-2500,2500)}
 else if(['reverse','mirror'].includes(key))b[key]=value===true||value==='true';
 else if(['side','align'].includes(key))b[key]=value;
 if(done){commit('Параметры текста по контуру');refreshInspector()}else{paint();saveSoon()}
}
function boundaryOverflow(e){
 const path=boundarySampleText(e);if(!path)return false;
 const c=document.createElement('canvas').getContext('2d');c.font=fontString(e);
 const characters=Array.from(String(e.text||'').replace(/\s*\n\s*/g,' '));
 const length=characters.reduce((n,ch)=>n+Math.max(0,c.measureText(ch).width+(e.letterSpacing||0)),0);
 return length>path.total-(path.closed?Math.max(2,(e.fontSize||24)*.15):0);
}
function boundaryControls(e,forMobile=false){const b=e.pathBoundary||{};
 const n=(label,key,min,max,step)=>`<label class="boundary-field">${label}<span class="boundary-number"><input type="range" data-boundary="${key}" min="${min}" max="${max}" step="${step}" value="${b[key]??0}"><input type="number" data-boundary="${key}" min="${min}" max="${max}" step="${step}" value="${b[key]??0}"></span></label>`;
 const choices=(title,key,values)=>`<label class="boundary-choice">${title}<select data-boundary="${key}">${values.map(([v,t])=>`<option value="${v}" ${b[key]===v?'selected':''}>${t}</option>`).join('')}</select></label>`;
 return `<div class="boundary-controls">${n('Положение вдоль пути, %','position',0,100,.1)}<div class="boundary-nudge"><button type="button" data-boundary-step="-1">← Влево</button><button type="button" data-boundary-step="1">Вправо →</button></div>${choices(b.fallback?.closed?'Сторона контура':'Сторона линии','side',b.fallback?.closed?[['outside','Снаружи'],['inside','Внутри']]:[['outside','Над линией'],['inside','Под линией']])}${choices('Выравнивание','align',[['start','По началу'],['center','По центру'],['end','По концу']])}${n('Отступ от контура, px','offset',-200,200,1)}<label class="boundary-check"><input type="checkbox" data-boundary="reverse" ${b.reverse?'checked':''}> Обратное направление</label><label class="boundary-check"><input type="checkbox" data-boundary="mirror" ${b.mirror?'checked':''}> Отразить текст по вертикали</label>${boundaryOverflow(e)?'<small style="color:#ffbb88">⚠ Текст длиннее контура: часть символов скрыта, содержимое сохранено</small>':''}${b.sourceId?'<small>Связан с исходной фигурой</small>':'<small>Самостоятельный контур</small>'}</div>`;
}
function boundaryRefreshPanel(){const e=active(),host=$('#boundaryFloatingPanel');if(!host)return;const visible=boundaryPanelOpen&&!!e&&e.textMode==='boundary'&&!app.editingId;host.classList.toggle('hidden',!visible);if(!visible)return;
 host.innerHTML=`<div class="boundary-panel-head"><strong>Текст вдоль границ</strong><button type="button" data-boundary-close aria-label="Скрыть настройки">✓</button></div>${boundaryControls(e,true)}`;
}
function boundaryAttachControls(root){root.addEventListener('input',ev=>{const t=ev.target;if(!t.matches('[data-boundary]'))return;const key=t.dataset.boundary;boundarySet(key,t.type==='checkbox'?t.checked:t.value,false);root.querySelectorAll(`[data-boundary="${key}"]`).forEach(other=>{if(other!==t){if(other.type==='checkbox')other.checked=t.checked;else other.value=t.value}})});
 root.addEventListener('change',ev=>{const t=ev.target;if(!t.matches('[data-boundary]'))return;boundarySet(t.dataset.boundary,t.type==='checkbox'?t.checked:t.value,true);boundaryRefreshPanel()});
 root.addEventListener('click',ev=>{const b=ev.target.closest('[data-boundary-step],[data-boundary-close]');if(!b)return;ev.stopPropagation();if(b.hasAttribute('data-boundary-close')){boundaryPanelOpen=false;root.classList.add('hidden');return}const e=active();if(!e?.pathBoundary)return;boundarySet('position',(e.pathBoundary.position||0)+Number(b.dataset.boundaryStep),true);boundaryRefreshPanel()});
}
const boundaryHost=document.createElement('div');boundaryHost.id='boundaryFloatingPanel';boundaryHost.className='boundary-floating hidden';document.body.appendChild(boundaryHost);boundaryAttachControls(boundaryHost);
const boundaryDrawTextGlyphs=drawTextGlyphs;
drawTextGlyphs=function(c,e,method='fill'){if(e.textMode==='boundary')return boundaryGlyph(c,e,method);return boundaryDrawTextGlyphs(c,e,method)};
const boundaryOpenText=openInlineText;
openInlineText=function(){const e=active();boundaryOpenText();if(e?.textMode==='boundary'){
  // A readable editing textarea, rather than an incorrect WYSIWYG linear box.
  const edit=$('#inlineText');edit.classList.add('boundary-inline-editor');edit.style.position='fixed';edit.style.left='5vw';edit.style.top='auto';edit.style.bottom=boundarySmall()?'calc(var(--mobile-toolbar-anchor,50px) + 12px)':'24px';edit.style.width='90vw';edit.style.maxWidth='520px';edit.style.height='66px';edit.style.transform='none';edit.style.writingMode='horizontal-tb';edit.style.fontSize='16px';edit.style.fontWeight='400';edit.style.zIndex='310';
  boundaryRefreshPanel();
 }};
const boundaryPositionText=positionInlineText;
positionInlineText=function(){boundaryPositionText();const e=app.doc?.elements.find(x=>x.id===app.editingId);if(e?.textMode==='boundary'){
 const edit=$('#inlineText');edit.style.position='fixed';edit.style.left='5vw';edit.style.top='auto';edit.style.bottom=boundarySmall()?'calc(var(--mobile-toolbar-anchor,50px) + 12px)':'24px';edit.style.width='90vw';edit.style.maxWidth='520px';edit.style.height='66px';edit.style.transform='none';edit.style.writingMode='horizontal-tb';edit.style.fontSize='16px';edit.style.zIndex='310';
 }};
const boundaryCloseText=closeInlineText;
closeInlineText=function(cancel=false){boundaryCloseText(cancel);$('#inlineText').classList.remove('boundary-inline-editor');boundaryRefreshPanel()};
const boundaryOldInspector=refreshInspector;
refreshInspector=function(){boundaryOldInspector();const e=active();if(e?.textMode==='boundary'){
 const root=$('#inspectorContent'),sect=document.createElement('section');sect.className='ins-section boundary-inspector';sect.innerHTML=`<h3>Текст вдоль границ</h3>${boundaryControls(e)}`;root.appendChild(sect);boundaryAttachControls(sect)
 }boundaryRefreshPanel();};
const boundaryOldSetSelected=setSelected;
setSelected=function(...args){const result=boundaryOldSetSelected(...args);if(active()?.textMode!=='boundary')boundaryPanelOpen=false;boundaryRefreshPanel();return result};
const boundaryOldMobileOpen=mobileV36Open;
mobileV36Open=function(tool,expanded){if(tool==='boundary'){
 if(!active()?.pathBoundary)return;
 mobileV36Close();closeMobileOverlays('mobileProperties');
 mobileV36State.tool='boundary';mobileV36State.expanded=true;mobileV36State.elementId=app.selected;
 mobileV36.innerHTML=mobileV36Sheet('Текст вдоль границ',boundaryControls(active(),true));mobileV36.className='mp-open';mobileV36ApplyView();return;
 }return boundaryOldMobileOpen(tool,expanded)};
boundaryAttachControls(mobileV36);
// Switch to the new boundary controls from the same mobile text ribbon.
const boundaryOldV36Refresh=mobileV36RefreshTools;
mobileV36RefreshTools=function(){const result=boundaryOldV36Refresh();const e=active(),bar=$('#mobileContext');if(app.inkTool||app.penTool)return result;
 if(e?.textMode==='boundary'&&bar&&!bar.querySelector('[data-mobile="boundary"]'))bar.insertAdjacentHTML('afterbegin','<button data-mobile="boundary"><b>⌁</b>Контур</button>');
 else if(e&&boundarySupported(e)&&bar&&!bar.querySelector('[data-boundary-create]'))bar.insertAdjacentHTML('beforeend','<button data-boundary-create="1"><b>⌁</b>Текст по границе</button>');
 return result};
const boundaryOldMobileRefresh=refreshMobileTools;
refreshMobileTools=function(...args){const result=boundaryOldMobileRefresh(...args);const e=active(),bar=$('#mobileContext');if(app.inkTool||app.penTool)return result;if(e?.textMode==='boundary'&&bar){
  const first=bar.querySelector('[data-mobile="edit"]');if(first&&!bar.querySelector('[data-mobile="boundary"]'))first.insertAdjacentHTML('afterend','<button data-mobile="boundary"><b>⌁</b>Контур</button>');
 }else if(e&&boundarySupported(e)&&bar&&!bar.querySelector('[data-boundary-create]')){bar.insertAdjacentHTML('beforeend','<button data-boundary-create="1"><b>⌁</b>Текст по границе</button>');}return result};
// Dedicated menu commands use existing layer selection and undo/redo.
const boundaryMenu=$('#contextMenu');
const boundaryAction=document.createElement('div');boundaryAction.id='contextBoundaryText';boundaryAction.className='context-item hidden';boundaryAction.dataset.menu='boundaryText';boundaryAction.textContent='⌁  Текст вдоль границ';boundaryMenu.prepend(boundaryAction);
const boundarySelectionButton=document.createElement('button');boundarySelectionButton.id='selectionBoundaryText';boundarySelectionButton.textContent='⌁ Текст вдоль границ';boundarySelectionButton.type='button';$('#selectionMenu').appendChild(boundarySelectionButton);
boundarySelectionButton.addEventListener('click',ev=>{ev.preventDefault();ev.stopPropagation();boundaryCreate(true);$('#selectionMenu').classList.add('hidden')});
const boundaryOldSelectionToolbar=updateSelectionToolbar;
updateSelectionToolbar=function(){boundaryOldSelectionToolbar();boundarySelectionButton.disabled=!app.pixelSelection};
// Stop legacy context action processing for our new action (capture phase).
boundaryMenu.addEventListener('click',ev=>{if(!editorSurface()||boundaryMenu.classList.contains('hidden'))return;if(ev.target.closest('[data-menu="boundaryText"]')){ev.stopImmediatePropagation();ev.preventDefault();hideContextMenu();boundaryCreate(!boundarySupported(active())&&!!app.pixelSelection)}},true);
// Mobile menu for shapes/selection: add an opt-in button without changing existing tools.
const boundaryMoreButton=document.createElement('button');boundaryMoreButton.type='button';boundaryMoreButton.dataset.boundaryCreate='1';boundaryMoreButton.innerHTML='<b>⌁</b>Текст по границе';
$('#mobileContext').addEventListener('click',ev=>{if(ev.target.closest('[data-boundary-create]')){ev.stopImmediatePropagation();boundaryCreate(!boundarySupported(active())&&!!app.pixelSelection)}},true);
// Ensure the new command remains accessible in the mobile More submenu, too.
const boundaryOldMobileRender=mobileV36Render;
mobileV36Render=function(){const result=boundaryOldMobileRender();if(mobileV36State.tool==='more'&&active()&&boundarySupported(active())){
 const target=mobileV36.querySelector('.mp-sheet .mp-body');if(target){const btn=document.createElement('button');btn.type='button';btn.className='mp-choice';btn.textContent='⌁ Текст вдоль границ';btn.addEventListener('click',()=>{mobileV36Close();boundaryCreate(false)});target.appendChild(btn)}
 }return result};
// Avoid old path-tool creation from the drawing toolbar; legacy objects stay renderable.
app.textToolMode=app.textToolMode==='path'?'horizontal':app.textToolMode;
// Legacy text path editor remains for pre-existing projects only.


function unifiedColorControl(el){if(!el||el.dataset.unifiedBound)return;el.dataset.unifiedBound='1';
 const btn=document.createElement('button');btn.type='button';btn.className='unified-color-button';btn.title='Открыть редактор цвета';btn.style.background=el.value||'#7857de';btn.dataset.unifiedColor='1';el.insertAdjacentElement('afterend',btn);el.style.display='none';
 btn.addEventListener('click',ev=>{ev.preventDefault();ev.stopPropagation();const fId=el.dataset.fxField,k=el.dataset.fxKey;
  if(fId){const p=$('#fillPopover');if(!p.classList.contains('hidden')&&p.dataset.key==='_effect')closeFillPopover();p.dataset.effectId=fId;p.dataset.effectType='';p.dataset.effectField=k||'color';openFillPopover('_effect',btn);return}
  if(el.dataset.key){openFillPopover(el.dataset.key,btn);return}
  if(el.id==='rasterFillColor'){openFillPopover('rasterFillColor',btn);return}
  // Existing change handlers remain the single source of truth.
  const p=$('#fillPopover');p.dataset.effectId='';p.dataset.effectField='color';openFillPopover('_effect',btn);
 });
}
const unifyColorControls=()=>document.querySelectorAll('input[type="color"]:not(#seriesNewColor)').forEach(unifiedColorControl);
new MutationObserver(()=>unifyColorControls()).observe(document.body,{subtree:true,childList:true});unifyColorControls();

// Stage 12: track asynchronous inputs without replacing tab or history algorithms.
function exportPNG(...args){if(blockMobileRichTextAction())return;return workspaceBarrier.track(zipOriginal_exportPNG(...args))}
async function importJSON(file,projectId=app.currentProjectId){
 if(projectImportBlocked())return;
 if($('#figmaExchangeDialog').open){toast('Заверши или отмени текущую операцию с Figma');return}
 jsonImportPending=true;
 try{await workspaceBarrier.track(zipOriginal_importJSON(file,projectId))}
 finally{jsonImportPending=false}
}
let fontImports=Promise.resolve();
function importFontFiles(...args){
 const pending=fontImports.then(()=>zipOriginal_importFontFiles(...args));
 fontImports=pending.catch(error=>{console.warn('Шрифты не добавлены:',error);toast('Не удалось добавить шрифты')});
 return workspaceBarrier.track(fontImports);
}
let resourceImports=Promise.resolve();
function addProjectResources(files,p=resolveResourceMutationProject(),folderId=app.resourceFolderId||null,rejectedFiles=[]){
 if(!p){if(files?.length||rejectedFiles?.length)toast('Сначала выбери проект');return Promise.resolve()}
 const pending=resourceImports.then(()=>zipOriginal_addProjectResources(files,p,folderId,rejectedFiles));
 resourceImports=pending.catch(error=>{console.warn('Ресурсы не сохранены:',error);toast('Не удалось сохранить ресурсы проекта')});
 return workspaceBarrier.track(resourceImports);
}
function insertResourceAsset(...args){return workspaceBarrier.track(zipOriginal_insertResourceAsset(...args))}
function exportSeriesIndices(...args){if(blockMobileRichTextAction())return;return workspaceBarrier.track(zipOriginal_exportSeriesIndices(...args))}
function traverseFontEntry(...args){return workspaceBarrier.track(zipOriginal_traverseFontEntry(...args))}
function compressImage(...args){return workspaceBarrier.track(zipOriginal_compressImage(...args))}
async function zipSavedSnapshot(){
 if(blockMobileRichTextAction())throw Error('Сначала завершите или отмените правку текста');
 const cropTab=findUnfinishedCropTab();
 if(cropTab)throw Error(unfinishedCropMessage(cropTab,'подготовить резервную копию'));
 if(projectOperation||zipWorkspaceBusy)throw Error('Дождись завершения операции с проектами');
 zipWorkspaceBusy=true;
 let timer,cancelled=false;
 const ensureActive=()=>{if(cancelled)throw Error('Подготовка снимка отменена после ожидания хранилища')};
 try{
  const barrier=(async()=>{
   await workspaceBarrier.drain();
   ensureActive();
   if(blockMobileRichTextAction())throw Error('Сначала завершите или отмените правку текста');
   const cropTabAfterDrain=findUnfinishedCropTab();
   if(cropTabAfterDrain)throw Error(unfinishedCropMessage(cropTabAfterDrain,'подготовить резервную копию'));
   // Finish text/raster input exactly as a normal tab switch does.
   captureDocumentTab();
   if(!await flushSave())throw Error('Сохранение активного документа не подтверждено. Не закрывай приложение');
   for(const tab of documentTabSession.tabs){
    ensureActive();
    if(tab.view.historyPreviewOriginal)throw Error('Выйди из предпросмотра истории во всех вкладках');
    if(tabHasUnfinishedCrop(tab))throw Error(unfinishedCropMessage(tab,'подготовить резервную копию'));
    const rec=clone(tab.doc);
    if(!await saveDocumentSnapshot(rec)||JSON.stringify(rec)!==JSON.stringify(tab.doc))throw Error('Сохранение вкладки не подтверждено. Не закрывай приложение');
   }
   await workspaceBarrier.drain();
  })();
  await Promise.race([barrier,new Promise((_,reject)=>{timer=setTimeout(()=>{cancelled=true;reject(Error('Сохранения не завершены за 30 секунд. Дождись хранилища и повтори. Сохранение не подтверждено'))},30000)})]);
  return await readWorkspaceSnapshot(app.db);
 }finally{cancelled=true;clearTimeout(timer);zipWorkspaceBusy=false}
}
let replaceCloudGuard=null;
const workspaceReplacement=createReplacementSession({
 db:()=>app.db,
 storage:{getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value),removeItem:key=>localStorage.removeItem(key)},
 download:downloadBlob,
 checkCloud:()=>replaceCloudGuard?.check?.(),
 begin:async()=>{
  if(replacementFrozen||projectOperation||zipWorkspaceBusy)throw Error('Дождись завершения текущей операции');
  if(documentTabSession.tabs.some(tab=>cloudTab(tab.id)))throw Error('Закрой вкладки Google Drive перед заменой рабочего пространства.');
  replacementFrozen=true;
  try{
   await workspaceInstances.acquire();
   replaceCloudGuard=cloudLibraryHost.prepareWorkspaceReplace?await cloudLibraryHost.prepareWorkspaceReplace():null;
   mobileV36EndNudge();
   if(v39Pending){clearTimeout(v39Pending.timer);v39Pending=null}
   const data=await zipSavedSnapshot();
   replacementSealed=true;
   clearTimeout(app.saveTimer);app.saveTimer=null;
   return data;
  }catch(error){
   const guard=replaceCloudGuard;replaceCloudGuard=null;
   if(guard)await guard.release().catch(()=>{});
   replacementFrozen=false;await workspaceInstances.release();throw error
  }
 },
 end:async()=>{
  if(replacementStopped)return;
  const guard=replaceCloudGuard;replaceCloudGuard=null;
  if(guard)await guard.release().catch(()=>{});
  replacementSealed=false;replacementFrozen=false;
  await workspaceInstances.release();
 },
 stop:()=>{
  replacementStopped=true;replacementSealed=true;
  clearTimeout(app.saveTimer);app.saveTimer=null;
  clearTimeout(mobileV36NudgeTimer);clearInterval(mobileV36NudgeTimer);mobileV36NudgeTimer=null;
  if(v39Pending){clearTimeout(v39Pending.timer);v39Pending=null}
  for(const state of documentSaves.values())state.cloud?.close();
  cloudLibraryHost.stopCloudForReplace?.();
  app.doc=null;documentTabSession.tabs.length=0;documentSaves.clear();
  app.db?.close();app.db=null;
 },
 reload:failures=>{
  const result={committed:true,failures};
  try{sessionStorage.setItem('kartochnaya-workspace-restored',JSON.stringify(result))}
  catch{alert(workspaceRestoreMessage(result))}
  location.reload();
 }
});
function workspaceRestoreMessage(result){return result.failures.length?'IndexedDB восстановлена. Частичное восстановление настроек: localStorage недоступен для '+result.failures.join(', ')+'. Проверь настройки после перезагрузки.':'Рабочее пространство восстановлено: транзакция IndexedDB подтверждена.'}
function showWorkspaceRestoreResult(){
 try{
  const raw=sessionStorage.getItem('kartochnaya-workspace-restored');sessionStorage.removeItem('kartochnaya-workspace-restored');
  if(!raw)return;const result=JSON.parse(raw);if(result.committed!==true||!Array.isArray(result.failures))return;
  if(result.failures.length)alert(workspaceRestoreMessage(result));else toast(workspaceRestoreMessage(result));
 }catch{}
}
const zipBackupUI=installBackupUI({
 replacement:workspaceReplacement,
 snapshot:zipSavedSnapshot,
 download:downloadBlob,
 preflightBackup:opts=>cloudLibraryHost.preflightBackup?cloudLibraryHost.preflightBackup(opts):{ok:true},
 restore:async (verified,checkActive=()=>{})=>{
  const existing=await zipSavedSnapshot();
  checkActive();
  // No asynchronous gap before importProjectSet acquires its existing lock.
  const diagnostics=await importProjectSet({fonts:verified.data.fonts},verified.data.projects.map(project=>({project,documents:verified.data.docs.filter(doc=>doc.projectId===project.id)})),Number.MAX_SAFE_INTEGER,existing,checkActive);
  renderDocumentTabs();
  return [...verified.warnings,...diagnostics.warnings.map(item=>item.code+' ('+item.path+')')];
 },
 restoreSelective:async (verified,selection,checkActive=()=>{})=>{
  const context={projectId:app.currentProjectId,doc:app.doc,tab:documentTabSession.activeId,home:homeVisible()};
  const existing=await zipSavedSnapshot();
  checkActive();
  if(projectOperation)throw Error('Дождись завершения операции с проектами');
  projectOperation=true;
  try{
   if(app.currentProjectId!==context.projectId||app.doc!==context.doc||documentTabSession.activeId!==context.tab||homeVisible()!==context.home){
    throw Error('Контекст изменился; повтори восстановление');
   }
   const plan=selectRestorePlan(verified.data,selection,{
    existingProjects:existing.projects,
    existingDocs:existing.docs,
    existingFonts:existing.fonts,
    existingSettings:existing.settings,
    builtinFonts,
   });
   if(!plan.valid)throw Error(plan.emptyReason||'Не выбрано ни одного элемента для восстановления.');
   const items=plan.projects.map(entry=>{
    const project=clone(entry.project);
    if(entry.keptResources!==undefined)project.resources=clone(entry.keptResources);
    if(entry.keptResourceFolders!==undefined)project.resourceFolders=clone(entry.keptResourceFolders);
    return {project,documents:entry.documents};
   });
   const importPlan=prepareProjectImport(items,{
    generateId:uid,
    now:Date.now(),
    existingProjectIds:existing.projects.map(p=>p.id),
    existingDocumentIds:existing.docs.map(d=>d.id),
    maxDocuments:Number.MAX_SAFE_INTEGER,
    maxProjects:Number.MAX_SAFE_INTEGER,
    remapResourceGraph:true,
    remapInternalGraph:true,
   });
   const diagnostics=importPlan.diagnostics;
   const accepted=existing.fonts.map(f=>normaliseFont(clone(f)));
   const {records:fonts,faces}=await prepareImportedFonts(plan.fonts.selected,importPlan.documents,accepted,diagnostics);
   if(app.currentProjectId!==context.projectId||app.doc!==context.doc||documentTabSession.activeId!==context.tab||homeVisible()!==context.home){
    throw Error('Контекст изменился; повтори восстановление');
   }
   checkActive();
   const txResult=await executeSelectiveRestoreTransaction(app.db,{
    projects:importPlan.projects,
    documents:importPlan.documents,
    fonts,
    includeMarkers:!!selection?.includeMarkers,
    archiveMarkersRecord:plan.markers.archiveRecord,
    includeShapeCatalog:!!selection?.includeShapeCatalog,
    archiveShapeSections:plan.shapeCatalog.archiveSections,
    generateId:uid,
    expectedFonts:existing.fonts,
    checkActive,
   });
   app.projects.push(...importPlan.projects);
   app.docs.push(...importPlan.documents);
   app.fonts.push(...txResult.addedFonts);
   registerImportedFaces(faces);
   if(txResult.shapeResult?.changed)applyShapeCatalog(txResult.shapeResult.sections);
   if(txResult.markersResult?.changed){renderListMarkerLibrary(txResult.markersResult.markers);mobileListSettings.sync();}
   renderFonts();
   renderDocumentTabs();
   if(context.home&&importPlan.projects.length){
    const firstProject=importPlan.projects[0];
    const firstDocs=importPlan.documents.filter(doc=>doc.projectId===firstProject.id);
    useProjectId(firstProject.id);
    // Restore selects the new library contents but retains the pre-restore
    // editor session until the user explicitly selects a different project.
    app.resumeAfterRestore=documentTabSession.lastDocumentId;
    app.filter=firstDocs.some(doc=>doc.type==='template')?'template':firstDocs.some(doc=>doc.type==='card')?'card':firstProject.resources?.length?'resource':'template';
    showHome('workspace');
   }else{
    renderLibrary();
   }
   const warnings=[...verified.warnings,...plan.warnings,...diagnostics.warnings.map(item=>item.code+' ('+item.path+')'),...txResult.warnings];
   toast(`Восстановлено проектов: ${importPlan.projects.length}, документов: ${importPlan.documents.length}`+(warnings.length?` · предупреждений: ${warnings.length}`:''));
   return {
    counts:{
     projects:importPlan.projects.length,
     documents:importPlan.documents.length,
     fonts:txResult.addedFonts.length,
     markersAdded:txResult.markersResult?.addedCount||0,
     shapesAdded:txResult.shapeResult?.addedCount||0,
    },
    warnings:[...new Set(warnings)],
   };
  }finally{projectOperation=false}
 }
});

$('#documentZipExportBtn').onclick=event=>{
 const projectId=app.doc?.projectId;
 const opener=mobileV36Small()?event.currentTarget:desktopExportTrigger;
 if(projectId)return zipBackupUI.openCreate({opener,projectId});
};
$('#homeZipExportBtn').onclick=event=>zipBackupUI.openCreate({opener:event.currentTarget});
$('#homeZipImportBtn').onclick=event=>zipBackupUI.openRestore(event.currentTarget);

// Property handlers also include their asynchronous image decoding.
for(const selector of ['#projectCoverInput','#resourceInput']){const node=$(selector),handler=node.onchange;node.onchange=(...args)=>workspaceBarrier.track(handler(...args))}


// Presentation preferences never enter the document model.
const layerDensityButton=$("#layerDensityToggle");
try{document.body.classList.toggle("compact-layers",localStorage.getItem("kartochnaya-ui-layer-density-v1")==="compact")}catch{}
layerDensityButton.setAttribute("aria-pressed",String(document.body.classList.contains("compact-layers")));
layerDensityButton.addEventListener("click",()=>{const compact=document.body.classList.toggle("compact-layers");layerDensityButton.setAttribute("aria-pressed",String(compact));refreshLayers();try{localStorage.setItem("kartochnaya-ui-layer-density-v1",compact?"compact":"preview")}catch{}});
new ResizeObserver(()=>{if(app.doc){renderRulers();positionInlineText();updateQuickBubble();scheduleGradientPickerPlacement()}}).observe($("#stageScroller"));


// Keep existing tool surfaces beside their rail initiator, with viewport clamping.
function positionRailSurface(surface,trigger){
 if(mobileV36Small()||surface.classList.contains('hidden'))return;
 const r=trigger.getBoundingClientRect();
 Object.assign(surface.style,{position:'fixed',transform:'none',bottom:'auto',maxHeight:(innerHeight-80)+'px'});
 surface.style.left=clamp(r.right+10,8,Math.max(8,innerWidth-surface.offsetWidth-8))+'px';
 surface.style.top=clamp(r.top,64,Math.max(64,innerHeight-surface.offsetHeight-8))+'px';
}
const railSurfaces=[['#shapeTray','#dockShapes'],['#assetsPopover','#dockAssets'],['#inkPopover','#dockBrush'],['#textModeMenu','#dockText'],['#selectionMenu','#dockMarquee']];
for(const [surface,trigger] of railSurfaces){const node=$(surface);new MutationObserver(()=>positionRailSurface(node,$(trigger))).observe(node,{attributes:true,attributeFilter:['class']})}
window.addEventListener('resize',()=>{for(const [surface,trigger] of railSurfaces)positionRailSurface($(surface),$(trigger))});


function desktopFillMode(){try{return localStorage.getItem('kartochnaya-ui-fill-mode-v1')==='panel'?'panel':'float'}catch{return 'float'}}
function desktopFillOwnerValid(){const owner=$('#fillPopover')._uiOwner;return !owner||owner.doc===app.doc&&owner.slide===app.doc?.activeSlideIndex&&owner.selection===app.selectedIds.join('|')}
function rectOverlapArea(a,b){
 return Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*
  Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
}
function placeFloatingGradientPicker(p,e,anchor){
 const gutter=8,clearance=GRADIENT_HIT_RADIUS+6;
 const scroller=$('#stageScroller'),stageRect=scroller.getBoundingClientRect(),board=canvas.getBoundingClientRect();
 const stage={left:stageRect.left+$('#rulerLeft').getBoundingClientRect().width,top:stageRect.top+$('#rulerTop').getBoundingClientRect().height,
  right:stageRect.left+scroller.clientWidth,bottom:stageRect.top+scroller.clientHeight};
 const visibleBoard={left:Math.max(stage.left,board.left),right:Math.min(stage.right,board.right),
  top:Math.max(stage.top,board.top),bottom:Math.min(stage.bottom,board.bottom)};
 const screen=point=>({x:board.left+point.x*app.zoom,y:board.top+point.y*app.zoom});
 const localPoints=readGradientGeometry(e);
 const handles=[localPoints.a,localPoints.b,...readGradientStops(e).map(stop=>gradientScreenPosition(e,stop))]
  .map(point=>screen(gradientDocPoint(e,point)))
  .map(({x,y})=>({left:x-clearance,right:x+clearance,top:y-clearance,bottom:y+clearance}))
  .filter(area=>rectOverlapArea(area,visibleBoard)>0);
 const bounds=boundsOf(e),start=screen(bounds),end=screen({x:bounds.right,y:bounds.bottom});
 const object={left:Math.max(visibleBoard.left,start.x),right:Math.min(visibleBoard.right,end.x),
  top:Math.max(visibleBoard.top,start.y),bottom:Math.min(visibleBoard.bottom,end.y)};
 const limits={left:gutter,right:innerWidth-gutter,top:Math.max(64,stage.top+gutter),bottom:Math.min(innerHeight-gutter,stage.bottom-gutter)};
 const moved=p.dataset.moved==='1';
 function choosePosition(){
  const {width,height}=p.getBoundingClientRect();
  const maxLeft=Math.max(limits.left,limits.right-width),maxTop=Math.max(limits.top,limits.bottom-height);
  const preferred={x:clamp(moved?anchor.x:anchor.x-width-10,limits.left,maxLeft),y:clamp(anchor.y,limits.top,maxTop)};
  const boxAt=(x,y)=>({left:x,right:x+width,top:y,bottom:y+height});
  if(moved&&handles.every(handle=>!rectOverlapArea(handle,boxAt(preferred.x,preferred.y))))return {...preferred,blocked:0};
  const obstacles=[object,...handles];
  const xs=new Set([preferred.x,limits.left,maxLeft,stage.left+gutter,stage.right-width-gutter,
   ...obstacles.flatMap(area=>[area.left-width,area.right])].map(x=>clamp(x,limits.left,maxLeft)));
  const ys=new Set([preferred.y,limits.top,maxTop,...obstacles.flatMap(area=>[area.top-height,area.bottom])]
   .map(y=>clamp(y,limits.top,maxTop)));
  const candidates=[];
  for(const x of xs)for(const y of ys){
   const box=boxAt(x,y);
   candidates.push({
    x,y,blocked:handles.filter(handle=>rectOverlapArea(box,handle)>0).length,
    outside:moved?0:Math.round(width*height-rectOverlapArea(box,stage)),
    covered:moved?0:Math.round(rectOverlapArea(box,object)),
    distance:Math.hypot(x-preferred.x,y-preferred.y),
   });
  }
  // Prefer a clear workspace near the opener. For a manually moved picker, keep the closest clear position.
  return candidates.sort((a,b)=>a.blocked-b.blocked||a.outside-b.outside||a.covered-b.covered||a.distance-b.distance)[0];
 }
 const availableHeight=limits.bottom-limits.top;
 p.style.maxHeight=Math.max(100,availableHeight)+'px';
 let placement=choosePosition();
 if(placement.blocked&&availableHeight>220){
  // When neither side fits, a scrollable picker can fit above or below the handles.
  p.style.maxHeight=Math.floor(availableHeight/2)+'px';
  placement=choosePosition();
 }
 p.style.left=placement.x+'px';p.style.top=placement.y+'px';
}
function positionDesktopFill(){
 const p=$('#fillPopover');
 if(mobileV36Small()||p.classList.contains('hidden')||scopedInkPicker(p.dataset.key)||fxColorAnchor)return false;
 if(!desktopFillOwnerValid()){closeFillPopover();return true}
 const panel=desktopFillMode()==='panel';p.classList.toggle('fill-in-panel',panel);
 if(panel){if(p.parentElement!==$('#rightPanel'))$('#rightPanel').append(p);p.style.left='0px';p.style.top='0px';p.style.maxHeight='100%';return true}
 if(p.parentElement!==document.body)document.body.append(p);
 if(p.dataset.moving)return true;
 const r=(p._uiOpener?.isConnected?p._uiOpener:$('#rightPanel')).getBoundingClientRect();
 const anchor=p.dataset.moved?{x:parseFloat(p.style.left),y:parseFloat(p.style.top)}:
  {x:Math.min(r.left,$('#rightPanel').getBoundingClientRect().left),y:r.top};
 if(selectedGradientVisible()){
  placeFloatingGradientPicker(p,active(),anchor);
  return true;
 }
 p.style.maxHeight=Math.max(100,innerHeight-76)+'px';
 const x=p.dataset.moved?anchor.x:anchor.x-p.offsetWidth-10;
 p.style.left=clamp(x,8,Math.max(8,innerWidth-p.offsetWidth-8))+'px';
 p.style.top=clamp(anchor.y,64,Math.max(64,innerHeight-p.offsetHeight-8))+'px';return true;
}
$('#homeSettingsContent').addEventListener('click',event=>{const b=event.target.closest('[data-ui-fill-mode]');if(!b)return;try{localStorage.setItem('kartochnaya-ui-fill-mode-v1',b.dataset.uiFillMode);closeFillPopover();renderHomeSettings();$('#homeSettingsContent [data-ui-fill-mode='+b.dataset.uiFillMode+']')?.focus()}catch{toast('Не удалось сохранить режим свойств')}});
$('#fillPopover').addEventListener('pointerdown',event=>{
 const p=event.currentTarget;if(mobileV36Small()||p.classList.contains('fill-in-panel')||!event.target.closest('.popover-head')||event.target.closest('button')||event.button!==0)return;
 event.preventDefault();const start=p.getBoundingClientRect(),x=event.clientX,y=event.clientY,owner=p._uiOwner;
 p.dataset.moving='1';p.setPointerCapture(event.pointerId);
 const move=e=>{if(e.pointerId!==event.pointerId||p._uiOwner!==owner)return;p.dataset.moved='1';p.style.left=clamp(start.left+e.clientX-x,8,Math.max(8,innerWidth-p.offsetWidth-8))+'px';p.style.top=clamp(start.top+e.clientY-y,64,Math.max(64,innerHeight-p.offsetHeight-8))+'px'};
 const end=e=>{
  if(e.pointerId!==event.pointerId)return;
  p.removeEventListener('pointermove',move);
  for(const type of ['pointerup','pointercancel','lostpointercapture'])p.removeEventListener(type,end);
  if(p.hasPointerCapture(e.pointerId))p.releasePointerCapture(e.pointerId);
  delete p.dataset.moving;
  if(p._uiOwner===owner&&selectedGradientVisible())positionDesktopFill();
 };
 p.addEventListener('pointermove',move);for(const type of ['pointerup','pointercancel','lostpointercapture'])p.addEventListener(type,end);
});
for(const type of ['pointerdown','input','change','click'])$('#fillPopover').addEventListener(type,event=>{if(!desktopFillOwnerValid()){event.stopImmediatePropagation();closeFillPopover()}},{capture:true});
window.addEventListener('resize',positionDesktopFill);
let gradientPickerPlacementFrame=0;
function scheduleGradientPickerPlacement(){
 if(gradientPickerPlacementFrame||!selectedGradientVisible()||mobileV36Small()||desktopFillMode()==='panel')return;
 gradientPickerPlacementFrame=requestAnimationFrame(()=>{
  gradientPickerPlacementFrame=0;
  if(selectedGradientVisible())positionDesktopFill();
 });
}
$('#stageScroller').addEventListener('scroll',scheduleGradientPickerPlacement,{passive:true});


const desktopExportTrigger=$('#desktopExportTrigger'),desktopExportMenu=$('#desktopExportMenu');
const exportActions=$('#documentExport .document-export-actions'),nativeExportButton=$('#documentNativeExportBtn');
function closeDesktopExport(restoreFocus=false){
 if(!$('#desktopExportMenu').matches(':popover-open'))return;
 desktopExportMenu.hidePopover();
 desktopExportTrigger.setAttribute('aria-expanded','false');
 if(restoreFocus)desktopExportTrigger.focus({preventScroll:true});
}
function placeDesktopExport(){
 const anchor=desktopExportTrigger.getBoundingClientRect();
 desktopExportMenu.style.setProperty('--export-top',`${anchor.bottom+8}px`);
 desktopExportMenu.style.right=`${Math.max(8,innerWidth-anchor.right)}px`;
}
function relocateExportActions(){
 if(mobileV36Small()){
  closeDesktopExport();
  $('#documentExport .ins-section-body').append(exportActions);
  $('#documentExport').after(nativeExportButton);
 }else desktopExportMenu.append(exportActions,nativeExportButton);
}
desktopExportTrigger.addEventListener('click',()=>{
 if(!editorSurface()||mobileV36Small())return;
 if(desktopExportMenu.matches(':popover-open')){closeDesktopExport(true);return}
 const {width,height,slides,activeSlideIndex}=app.doc;
 const canvasName=slides?.length>1?`Холст ${(activeSlideIndex??0)+1} / ${slides.length}`:'Активный холст';
 $('#desktopExportScope').textContent=`${canvasName} · ${width} × ${height} px`;
 placeDesktopExport();
 desktopExportMenu.showPopover();
 desktopExportTrigger.setAttribute('aria-expanded','true');
 $('#exportBtn').focus({preventScroll:true});
});
// Return to the top bar before a format handler opens its own confirmation.
desktopExportMenu.addEventListener('click',event=>{
 const format=event.target.closest('button');if(!format)return;
 closeDesktopExport(true);
 // ZIP and the native package have their own snapshot and draft checks.
 if(format.matches('#exportBtn,#documentJsonExportBtn,#figmaExportBtn')&&tabHasUnfinishedCrop(liveDocumentTab())){
  event.stopImmediatePropagation();
  toast(unfinishedCropMessage(liveDocumentTab(),'экспортировать документ'));
 }
},true);
for(const type of ['pointerdown','focusin'])document.addEventListener(type,event=>{
 if(!desktopExportMenu.contains(event.target)&&!desktopExportTrigger.contains(event.target))closeDesktopExport();
},true);
window.addEventListener('keydown',event=>{
 if(event.key!=='Escape'||systemKey(event)||!desktopExportMenu.matches(':popover-open'))return;
 event.preventDefault();
 event.stopImmediatePropagation();
 closeDesktopExport(true);
},true);
window.addEventListener('resize',()=>{if(desktopExportMenu.matches(':popover-open'))placeDesktopExport()});
mobileMediaQuery.addEventListener('change',relocateExportActions);
relocateExportActions();
$('#inspector').addEventListener('input',event=>{if(!event.target.matches('[data-ui-font-search]'))return;const menu=$('#inspector .font-family-menu');if(!menu)return;menu.querySelector('[data-font-search]').value=event.target.value;menu.classList.remove('hidden');$('#inspector [data-font-open]').setAttribute('aria-expanded','true');v41RefreshDesktopFonts(menu)});
$('#inspector').addEventListener('change',event=>{if(!event.target.matches('[data-ui-font-filter]'))return;v41DesktopFontCategory=event.target.value;const menu=$('#inspector .font-family-menu');menu?.classList.remove('hidden');if(menu){$('#inspector [data-font-open]').setAttribute('aria-expanded','true');v41RefreshDesktopFonts(menu)}});

})();
