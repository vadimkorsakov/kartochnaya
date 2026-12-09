import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { exchangeFontKey, planKartochnayaImport, stageKartochnayaDocuments } from '../../../src/exchange/adapters/kartochnaya-import.mjs';
import { autoLeadingPackage } from '../../../scripts/figma-round-trip/extended-fixtures.mjs';
import { exchangeDownloadName } from '../../../src/core/download-name.mjs';
import { exportPackage } from '../src/export.ts';
import { applyImport } from '../src/import.ts';
import { planImport } from '../src/preflight.ts';
import { pluginBuildInfo } from '../src/build-info.ts';
import { controller } from '../src/controller.ts';
import { WINDOW_SETTING, windowSize } from '../src/window-size.ts';
import { mockHost } from './host.mjs';

const signal = {aborted:false};

test('edited F-auto retains every UTF-16 code unit and style through export and editor import plan', async () => {
  const host = mockHost();
  const plan = await planImport(host.api, autoLeadingPackage(), signal, () => {});
  assert.deepEqual((await plan.fonts.check([], signal)).missing, []);
  applyImport(host.api, plan, '', () => true, []);
  const frame = host.api.currentPage.children.at(-1);
  const text = frame.children[0];
  const original = 'Inter 20\nInter 32';
  assert.equal(text.characters, original);
  for (const [separator, extra] of [['\n', ''], ['\u2028', '\r\n\n👩‍🚀 ❤️']]) {
    const value = original + separator + 'тестовая строка' + extra;
    text.characters = value;
    text.setRangeFontSize(9, value.length, 32);
    text.setRangeLineHeight(9, value.length, {unit:'AUTO'});
    const {bytes} = await exportPackage(host.api, [frame], signal);
    const layer = decodeExchange(bytes).value.documents[0].slides[0].nodes[0];
    assert.equal(layer.text.value, value);
    assert.ok(layer.text.runs.some(run => run.size === 32 && run.lineHeight === 'auto' &&
      layer.text.value.slice(run.start,run.end).includes('тестовая строка')));
    const editor = await planKartochnayaImport(bytes);
    const faces = new Map(editor.requiredFonts.map(font => [exchangeFontKey(font),
      {family:'Inter',weight:'400',style:'normal'}]));
    let id = 0;
    const [restored] = await stageKartochnayaDocuments(editor,{projectId:'target',faces,generateId:()=> 'qa-'+(++id)});
    assert.equal(restored.elements[0].text, value);
    assert.ok(restored.elements[0].textRuns.some(run => run.style.fontSize === 32));

  }
});

test('native Jost, Inter, unavailable styles and static fonts keep editable source', async () => {
  const regular = {family:'Jost',style:'Regular'};
  const black = {family:'Inter',style:'Black'};
  const staticFont = {family:'Arial',style:'Regular'};
  const host = mockHost({fontNames:[regular,black,staticFont]});
  const frame = host.sentinel();
  const faces = [
    {...regular,variationSettings:{wght:400}},
    {...black,variationSettings:{wght:900,slnt:0}},
    staticFont,
    {family:'Arial',style:'Extra Bold'},
    {family:'Missing QA Font',style:'Italic'},
  ];
  for (const [index,face] of faces.entries()) {
    const text=host.api.createText();
    text.name='Native '+index;
    text.fontName=face;
    text.characters='Кириллица 👩‍🚀';
    text.textAutoResize='NONE';
    frame.appendChild(text);
  }
  const before=host.stats.creates;
  const {bytes,diagnostics}=await exportPackage(host.api,[frame],signal);
  assert.deepEqual(decodeExchange(bytes).value.documents[0].slides[0].nodes.map(node=>node.text.base.font),
    faces.map(({family,style})=>({family,style})));
  assert.deepEqual(diagnostics.map(({code,layerName})=>[code,layerName]), [
    ['export.font-axes-unverified','Native 0'],['export.font-axes-unverified','Native 1'],
    ['export.font-style-missing','Native 3'],['export.font-family-missing','Native 4'],
  ]);
  assert.equal(host.stats.creates,before);
  assert.equal(host.stats.commits,0);
});

test('native frame projects unclipped overflow, fractional dimensions, fills and nested geometry', async () => {
  const host=mockHost();
  const frame=host.sentinel();
  frame.name='Фейк 18';
  frame.resize(928.25,1280);
  frame.clipsContent=false;
  const nested=host.api.createFrame();
  nested.resize(160,180);
  nested.layoutMode='VERTICAL';
  nested.clipsContent=false;
  nested.fills=[{type:'SOLID',color:{r:1,g:.5,b:0}}];
  frame.appendChild(nested);
  nested.relativeTransform=[[1,0,800.25],[0,1,8.5]];
  const shape=host.api.createRectangle();
  nested.appendChild(shape);
  shape.relativeTransform=[[1,0,10.5],[0,1,12.25]];
  const result=await exportPackage(host.api,[frame],signal);
  const [canvas]=decodeExchange(result.bytes).value.documents[0].slides;
  assert.equal(result.fileName,'Фейк 18.kartofx');
  assert.equal(canvas.width,928);
  assert.equal(canvas.height,1280);
  assert.equal(canvas.nodes[0].kind,'group');
  assert.equal(canvas.nodes[0].children[0].fill.color,'#ff8000');
  assert.deepEqual(canvas.nodes[0].children[1].transform,[[1,0,810.75],[0,1,20.75]]);
  assert.ok(result.diagnostics.some(w=>w.code==='export.canvas-overflow'));
  assert.ok(result.diagnostics.some(w=>w.code==='export.layout-snapshot'));
  frame.opacity=.75;
  await assert.rejects(exportPackage(host.api,[frame],signal),{code:'export.group-opacity',layerName:'Фейк 18'});
});

test('download names and remembered size handle invalid and Unicode values', () => {
  assert.equal(exchangeDownloadName('A.kartofx.kartofx. ','kartofx'),'A.kartofx');
  assert.equal(exchangeDownloadName('CON.png','png'),'_CON.png');
  assert.equal(exchangeDownloadName('… 👩‍🚀/ Финал','kartofx',2),'… 👩‍🚀  Финал +2.kartofx');
  assert.equal(exchangeDownloadName('\u0000 ...','png'),'КАРТОЧНАЯ.png');
  assert.equal(exchangeDownloadName('😀'.repeat(100),'kartofx',3).length,107);
  assert.deepEqual(windowSize({width:8,height:99000}),{width:360,height:950});
  assert.deepEqual(windowSize({width:'wide'}),{width:420,height:570});
});

test('future and pen shapes transfer by actual editable geometry without library registration', async () => {
  const { encodeKartochnayaSnapshot } = await import('../../../src/exchange/adapters/kartochnaya-export.mjs');
  const template = { id:'source',title:'Геометрия',type:'template',width:400,height:300,
    elements:[
      {type:'vector',id:'custom',name:'Новая SVG-фигура',vectorId:'qa-future-shape',x:10,y:15,w:110,h:100,
        vectorD:'M 0 0 L 100 0 L 85 100 L 5 80 Z M 20 20 L 30 55 L 70 30 Z',visible:true,fillType:'solid',fill:'#123456'},
      {type:'path',id:'pen',name:'Кривая Перо',x:150,y:30,w:80,h:110,rotation:12,visible:true,stroke:'#151529',
        strokeWidth:3, pathNodes:[{x:0,y:0,outX:.2,outY:.7},{x:1,y:1,inX:.8,inY:.3}]},
    ] };
  const encoded = encodeKartochnayaSnapshot(template,{createdAt:'2026-12-09T00:00:00.000Z'});
  assert.equal(encoded.ok,true,JSON.stringify(encoded.diagnostics));
  const host=mockHost();
  const plan=await planImport(host.api,encoded.bytes,signal,()=>{});
  await plan.fonts.check([],signal);
  applyImport(host.api,plan,'',()=>true,[]);
  const [frame]=host.api.currentPage.children;
  assert.equal(frame.children.length,2);
  assert.equal(frame.children[0].vectorNetwork.regions[0].loops.length,2);
  assert.equal(frame.children[1].type,'VECTOR');
  const {bytes}=await exportPackage(host.api,[frame],signal);
  const editor=await planKartochnayaImport(bytes);
  let id=0;
  const [restored]=await stageKartochnayaDocuments(editor,{projectId:'target',faces:new Map(),generateId:()=> 'geometry-'+(++id)});
  assert.equal(restored.elements[0].vectorId,undefined);
  assert.equal(restored.elements[0].type,'vector');
  assert.match(restored.elements[1].vectorD,/C /);
  assert.equal(restored.elements[1].strokeWidth,3);
  assert.equal(restored.elements[1].fillType,'none');
});


test('window presets send one resize apiece and restore the last size in a new session', async () => {
  const values = new Map();
  const storage = {
    getAsync: async key => values.get(key),
    setAsync: async (key, value) => { values.set(key, value); },
  };
  const boot = (session: string) => {
    const host = mockHost();
    const calls: number[][] = [];
    host.api.clientStorage = storage;
    host.api.ui.resize = (w, h) => { calls.push([w, h]); };
    const handle = controller(host.api, true);
    const send = body => handle({ ...body, v: 1, session, seq: 0, request: 0 });
    send({ kind: 'hello', build: pluginBuildInfo(true) });
    return { calls, send, close: () => host.emit('close') };
  };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const first = boot('a'.repeat(32));
  await tick();
  first.send({ kind: 'resize', preset: 'wide' });
  first.send({ kind: 'resize', preset: 'wide' });
  first.send({ kind: 'resize', preset: 'compact' });
  await tick();
  assert.deepEqual(first.calls, [[780, 620], [360, 440]]);
  assert.deepEqual(values.get(WINDOW_SETTING), { width: 360, height: 440 });
  first.send({ kind: 'resize-window', width: 637, height: 525, done: false, seq: 1 });
  first.send({ kind: 'resize-window', width: 631, height: 540, done: true, seq: 2 });
  first.send({ kind: 'resize-window', width: 724, height: 615, done: true, seq: 1 });
  first.send({ kind: 'resize-window', width: 0, height: 540, done: true, seq: 3 });
  await tick();
  assert.deepEqual(first.calls.slice(-2), [[637, 525], [631, 540]]);
  assert.deepEqual(values.get(WINDOW_SETTING), { width: 631, height: 540 });
  first.close();
  const reopened = boot('b'.repeat(32));
  await tick();
  assert.deepEqual(reopened.calls, [[631, 540]]);
  reopened.close();
});
