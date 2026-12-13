import test from 'node:test';
import assert from 'node:assert/strict';
import { createSystemFonts, embeddedFontPermitted, fontFamilyLabel, systemFontReference } from '../src/render/system-fonts.mjs';

import { fileFontMeta, exactFileForFace, existingConflictAlias, normaliseFont } from '../src/render/font-resource.mjs';
import { readFontMetadata } from '../src/render/font-metadata.mjs';
import { selectArchiveFonts } from '../src/backup/selective-restore.mjs';

function sample(flags = 0) {
  const buffer = new ArrayBuffer(40), view = new DataView(buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, 1);
  view.setUint32(12, 0x4f532f32);
  view.setUint32(20, 28);
  view.setUint32(24, 12);
  view.setUint16(36, flags);
  return buffer;
}

test('system access is explicit, catalogs are lazy and saved references resolve exact faces', async () => {
  let queries = 0, byteReads = 0, allowLocal = false;
  const set = new Set();
  const registry = createSystemFonts({
    query: async () => { queries++; return ['Regular', 'Bold'].map(style => ({
      family: 'Sample Sans', style, fullName: 'Sample Sans ' + style, postscriptName: 'SampleSans-' + style,
      blob() { byteReads++; return new Blob([sample()]); },
    })); },
    createFace: (family, source, options) => ({ async load() {
      if (typeof source === 'string' && !allowLocal) throw Error('unavailable');
      return { family, source, ...options };
    } }), fontSet: set,
  });
  assert.equal(queries, 0);
  assert.equal(await registry.refresh(), 1);
  assert.equal(byteReads, 0);
  const [alias] = registry.families();
  assert.equal(fontFamilyLabel(alias), 'Sample Sans');
  assert.deepEqual(systemFontReference(alias).faces.map(face => face.weight), [400, 700]);
  assert.equal(await registry.request(alias, 700, 'normal').completion, true);
  assert.equal(byteReads, 1);
  assert.equal(registry.request(alias, 700, 'normal').started, false);
  assert.equal(await registry.request(alias, 900, 'normal').completion, false);
  assert.equal((await registry.portableBytes(alias, 400, 'normal')).face.postscriptName, 'SampleSans-Regular');
  allowLocal = true;
  assert.ok(await registry.attach('Other Sans', 'OtherSans-Italic', 400, 'italic'));
  assert.equal(registry.manual().length, 1);
  assert.equal(set.size, 2);
});

test('unsupported access, denied permissions and failed exact local lookups remain distinguishable', async () => {
  const createFace = () => ({ async load() { throw Error('missing'); } });
  const unavailable = createSystemFonts({ createFace, fontSet: new Set() });
  assert.equal(unavailable.supported, false);
  await assert.rejects(unavailable.refresh(), { name: 'NotSupportedError' });
  assert.equal(await unavailable.attach('Missing', 'Missing Regular', 400, 'normal'), null);
  const denied = createSystemFonts({ createFace, fontSet: new Set(), query: async () => { throw new DOMException('Denied', 'NotAllowedError'); } });
  assert.equal(denied.supported, true);
  await assert.rejects(denied.refresh(), { name: 'NotAllowedError' });
});

test('portable bundles require an inspectable editable or installable embedding flag', () => {
  for (const flags of [0, 8, 0x108]) assert.equal(embeddedFontPermitted(sample(flags)), true);
  for (const flags of [2, 4, 0x200, 0x208]) assert.equal(embeddedFontPermitted(sample(flags)), false);
  assert.equal(embeddedFontPermitted(new ArrayBuffer(2)), false);
});

// Minimal name + OS/2 tables for parsing only. No proprietary outlines.
function sfnt(variant, {weight=400, italic=false, width=5, flags=0}={}) {
  const name = 'SONGER ' + variant;
  const sub = (weight===700?'Bold':'Regular') + (italic?' Italic':'');
  const ps = (name+'-'+sub).replaceAll(' ','');
  const strings = [[1,name],[2,sub],[4,name+' '+sub],[6,ps],[16,'SONGER'],[17,variant+' '+sub]];
  const bytes=Buffer.alloc(1024);
  bytes.writeUInt32BE(0x10000); bytes.writeUInt16BE(2,4);
  bytes.write('OS/2',12);bytes.writeUInt32BE(44,20);bytes.writeUInt32BE(64,24);
  bytes.writeUInt16BE(weight,48);bytes.writeUInt16BE(width,50);bytes.writeUInt16BE(flags,52);bytes.writeUInt16BE(+italic,106);
  const start=108, base=6+strings.length*12;
  bytes.write('name',28);bytes.writeUInt32BE(start,36);bytes.writeUInt32BE(bytes.length-start,40);
  bytes.writeUInt16BE(strings.length,start+2);bytes.writeUInt16BE(base,start+4);
  let length=0;
  for(const [i,[id,text]] of strings.entries()){
    const data=Buffer.from(text,'utf16le').swap16();
    [3,1,0x409,id,data.length,length].forEach((value,k)=>bytes.writeUInt16BE(value,start+6+i*12+2*k));
    data.copy(bytes,start+base+length);
    length+=data.length;
  }
  return {data:'data:font/ttf;base64,'+bytes.toString('base64'),buffer:bytes.buffer,ps,fullName:name+' '+sub};
}

test('OpenType design, weight, italic and width win over folder and misleading filename',()=>{
  for(const [variant,width] of [['Condensed',3],['Grotesque',5]])for(const weight of [400,700])for(const italic of [true,false]){
    const file=sfnt(variant,{weight,italic,width});
    const names=readFontMetadata(file.buffer);
    assert.equal(names.family,'SONGER '+variant);
    assert.equal(names.typographicFamily,'SONGER');
    assert.equal(names.postscriptName,file.ps);
    assert.equal(names.fullName,file.fullName);
    assert.equal(names.width,width);
    const meta=fileFontMeta('Unknown-LightItalic.ttf',names,'SONGER');
    assert.equal(meta.family,'SONGER '+variant);
    assert.equal(meta.weight,weight);
    assert.equal(meta.style,italic?'italic':'normal');
    const old=normaliseFont({family:'SONGER · 09250f44',weight:500,style:'italic',data:file.data});
    assert.equal(old.family,'SONGER · 09250f44');
    assert.equal(old.weight,500);
  }
  assert.equal(fileFontMeta('x.ttf',{family:'Demo',subfamily:'Regular',width:3}).family,'Demo Condensed');
  assert.deepEqual(readFontMetadata(sfnt('Test').buffer.slice(0,40)),{});
});

test('match exact system identities even behind old aliases, reject other widths, styles and ambiguous versions',async()=>{
  const file=sfnt('Condensed',{width:3});
  const face={weight:400,style:'normal',postscriptName:file.ps,fullName:file.fullName};
  const right={family:'SONGER · 12345678',data:file.data};
  const wrong={family:'SONGER Condensed',data:sfnt('Grotesque').data};
  assert.equal(exactFileForFace(face,[wrong]),undefined);
  assert.equal(exactFileForFace(face,[wrong,right]),right);
  for (const change of [{weight:700},{style:'italic'},{postscriptName:'Other'}])
    assert.equal(exactFileForFace({...face,...change},[right]),undefined);
  assert.equal(exactFileForFace(face,[right,sfnt('Condensed',{flags:2,width:3})]),undefined);
  const alias='@system:'+encodeURIComponent(JSON.stringify(['SONGER Condensed',[[400,'normal','Regular',file.ps,file.fullName]]]));
  const set=new Set();
  let records=[];
  const fonts=createSystemFonts({findFile:ref=>exactFileForFace(ref,records),fontSet:set,
    createFace:(family,source)=>({async load(){if(typeof source==='string')throw Error('missing');return {family}}})});
  assert.equal(await fonts.request(alias,400,'normal').completion,false);
  records=[right];fonts.filesChanged();
  assert.equal(await fonts.request(alias,400,'normal').completion,true);
  assert.equal([...set][0].family,alias);
  assert.ok(await fonts.portableBytes(alias,400,'normal'));
  records=[sfnt('Condensed',{flags:2,width:3})];fonts.filesChanged();
  assert.equal(set.size,0);
  assert.equal(await fonts.portableBytes(alias,400,'normal'),undefined);
});

test('system dependencies never substitute a neighbouring weight, and diagnostics decode family names',()=>{
  const family='@system:'+encodeURIComponent(JSON.stringify(['SONGER Grotesque',[[400,'normal','Regular','Test','Test Regular'],[700,'italic','Bold Italic','TestBI','Test Bold Italic']]]));
  const docs=[{elements:[],slides:[{elements:[{type:'text',visible:false,fontFamily:family,fontWeight:'400',
    textRuns:[{style:{fontWeight:'700',fontStyle:'italic'}}]}]}]}];
  const selection=selectArchiveFonts([{family,weight:500,style:'normal',data:'data:font/ttf;base64,AAAA'}],docs,'needed');
  assert.equal(selection.selected.length,0);
  assert.match(selection.warnings.join(' '),/SONGER Grotesque \(700 italic\)/);
  assert.doesNotMatch(selection.warnings.join(' '),/%5B|@system/);
});

test('system grouping keeps design names separate and groups compact bold italic labels',async()=>{
  const fonts=createSystemFonts({query:async()=>['Condensed Regular','Condensed BoldItalic','Grotesque Regular'].map(style=>({
    family:'SONGER',style,postscriptName:'Test-'+style,fullName:'Test '+style,
  }))});
  assert.equal(await fonts.refresh(),2);
  assert.deepEqual(fonts.families().map(fontFamilyLabel),['SONGER Condensed','SONGER Grotesque']);
  assert.deepEqual(systemFontReference(fonts.families()[0]).faces.map(f=>[f.weight,f.style]),[[400,'normal'],[700,'italic']]);
});

test('legacy conflict aliases are reusable only with compatible slots',()=>{
  const regular={family:'Jost',weight:400,style:'normal',data:'data:font/ttf;base64,AAAA'};
  const old={...regular,family:'Jost · 09250F44'};
  const bold={...regular,weight:700};
  assert.equal(existingConflictAlias(regular,[regular,bold],[old]),old.family);
  assert.equal(existingConflictAlias(regular,[regular,bold],[old,{...old,weight:700,data:'data:font/ttf;base64,BBBB'}]),undefined);
});
