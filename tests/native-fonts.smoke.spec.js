const { dirname, join } = require('node:path');
const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { test, expect, fixturePath, openHome, importPayload, records, savedDocument,
  openLibraryDocument, downloadBytes, exportPNG } = require('./helpers');

test.describe.configure({timeout:90000});
const entries = [[400,'normal','Book','SampleSans','Sample Sans'],[700,'normal','Bold','SampleSans-Bold','Sample Sans Bold']];
const alias = '@system:' + encodeURIComponent(JSON.stringify(['Sample Sans',entries]));
const payload = family => {
  const data = structuredClone(require('./fixtures/visual-text.json'));
  Object.assign(data.document.elements[0], {
    fontFamily: family, text:'МТС Live Холл\n26 сентября',
    textRuns:[{start:14,end:16,style:{fontWeight:'700'}}],
  });
  return data;
};

async function files() {
  // Rename DejaVu only in memory so local() cannot accidentally find an
  // installed copy. Misleading filenames must not override OpenType slots.
  return Promise.all(['DejaVuSans.ttf','DejaVuSans-Bold.ttf'].map(async (name,i) => {
    const buffer = await readFile(fixturePath('fonts/'+name));
    for (const encoding of ['ascii','utf16le']) {
      const encoded = s => encoding === 'ascii' ? Buffer.from(s) : Buffer.from(s, encoding).swap16();
      const needle = encoded('DejaVu');
      for (let at=buffer.indexOf(needle); at>=0; at=buffer.indexOf(needle,at+needle.length))
        encoded('Sample').copy(buffer,at);
    }
    return {name:i?'foo-Light.ttf':'foo-BoldItalic.ttf',mimeType:'font/ttf',buffer};
  }));
}

async function nativeImport(page, bytes) {
  await page.locator('[data-home-nav="export"]').click();
  const ids = new Set((await records(page,'docs')).map(doc=>doc.id));
  const [picker] = await Promise.all([page.waitForEvent('filechooser'),page.locator('#projectNativeImportBtn').click()]);
  await picker.setFiles({name:'source.kartodoc',mimeType:'application/octet-stream',buffer:Buffer.from(bytes)});
  await expect(page.locator('#toast')).toContainText('Документ импортирован');
  await expect(page.locator('#homeExportPane')).toBeHidden();
  return (await records(page,'docs')).find(doc=>!ids.has(doc.id));
}

async function metrics(page, family) {
  return page.evaluate(async family => {
    const ctx = document.createElement('canvas').getContext('2d');
    return Promise.all([400,700].map(async weight => {
      ctx.font = weight+' 40px "'+family+'"';
      const text='МТС Live Холл 26 сентября', width=ctx.measureText(text).width;
      const faces = await document.fonts.load(ctx.font,text);
      return {width,faces:faces.map(f=>[f.family.replaceAll('"',''),f.weight,f.style,f.status])};
    }));
  }, family);
}
async function checkFaces(page, family) {
  const measured=await metrics(page,family);
  for(const [i,weight] of ['400','700'].entries())
    expect(measured[i].faces).toEqual([[family,weight,'normal','loaded']]);
  expect(measured[0].width).not.toEqual(measured[1].width);
  return measured.map(m=>m.width);
}

test('connected catalog → native export with consent → embedded faces without a catalog', async ({page,browser}) => {
  const {unpackDocumentPackage}=await import('../src/cloud/package.mjs');
  await page.addInitScript(({entries,data})=>{
    window.catalogCalls=0;
    window.queryLocalFonts=async()=>{
      window.catalogCalls++;
      return entries.map(([, ,style,postscriptName,fullName],i)=>({
        family:'Sample Sans',style,postscriptName,fullName,
        blob:async()=>new Blob([Uint8Array.from(atob(data[i]), c=>c.charCodeAt(0))]),
      }));
    };
  },{entries,data:(await files()).map(f=>f.buffer.toString('base64'))});
  await openHome(page);
  expect(await page.evaluate(()=>window.catalogCalls)).toBe(0);
  await page.locator('[data-home-nav=fonts]').click();
  await page.locator('#systemFontCatalog').click();
  await expect(page.locator('#systemFontStatus')).toContainText('вариантов: 1');
  await importPayload(page,payload(alias));
  const doc=await savedDocument(page,'Visual fixed font (импорт)',1);
  await openLibraryDocument(page,doc.id);
  const original=await exportPNG(page);
  const widths=await checkFaces(page,alias);
  for(const consent of [false,true]) {
    page.once('dialog',dialog=>consent?dialog.accept():dialog.dismiss());
    const {bytes}=await downloadBytes(page,'#documentNativeExportBtn');
    const decoded=await unpackDocumentPackage(bytes);
    const {writeReference}=test.info().project.metadata;
    if(!consent&&writeReference){
      await mkdir(dirname(writeReference),{recursive:true});
      await writeFile(writeReference,bytes);
    }
    expect(decoded.doc.elements[0].fontFamily).toBe(alias);
    expect(decoded.dependencies.fonts.map(f=>f.weight)).toEqual(consent?[400,700]:[]);
    expect(await page.evaluate(()=>window.catalogCalls)).toBe(1);
    const target=await browser.newPage({baseURL:page.url(),acceptDownloads:true});
    try {
      await target.addInitScript(()=>{Object.defineProperty(window,'queryLocalFonts',{value:undefined})});
      await openHome(target,page.url());
      const copy=await nativeImport(target,bytes);
      expect(copy.elements[0].fontFamily).toBe(alias);
      expect(copy.elements[0].textRuns).toEqual(doc.elements[0].textRuns);
      if(!consent){
        await expect(target.locator('#toast')).toContainText('Sample Sans');
        await expect(target.locator('#toast')).not.toContainText('%5B');
        expect(await records(target,'fonts')).toHaveLength(0);
        await target.locator('#fontInput').setInputFiles(await files());
        await expect.poll(async()=> (await records(target,'fonts')).length).toBe(2);
      }
      await openLibraryDocument(target,copy.id);
      await expect.poll(async()=> (await metrics(target,alias)).map(m=>m.faces.length)).toEqual([1,1]);
      expect(await checkFaces(target,alias)).toEqual(widths);
      expect((await exportPNG(target)).image.data.equals(original.image.data)).toBe(true);
    } finally {await target.close()}
  }
});

test('manual files resolve a system reference on first render and after reload without another alias', async ({page})=>{
  const {packDocumentPackage}=await import('../src/cloud/package.mjs');
  const {readReference}=test.info().project.metadata;
  const bytes=readReference ? await readFile(readReference) : (await packDocumentPackage({doc:payload(alias).document})).bytes;
  await page.addInitScript(()=>Object.defineProperty(window,'queryLocalFonts',{value:undefined}));
  await openHome(page);
  for (let i=0;i<2;i++) {
    await page.locator('#fontInput').setInputFiles(await files());
    await expect(page.locator('#toast')).toContainText(i?'пропущено дублей: 2':'Загружено начертаний: 2');
  }
  expect((await records(page,'fonts')).map(f=>[f.family,f.weight,f.style]).sort()).toEqual(
    [['Sample Sans',400,'normal'],['Sample Sans',700,'normal']]);
  await importPayload(page,payload('Sample Sans'));
  const reference=await savedDocument(page,'Visual fixed font (импорт)',1);
  await openLibraryDocument(page,reference.id);
  const canvas=()=>page.locator('#canvas').evaluate(canvas=>canvas.toDataURL());
  const expectedCanvas=await canvas();
  const expected=await exportPNG(page);
  const widths=await checkFaces(page,'Sample Sans');
  await page.locator('#documentTabsHome').click();
  const copy=await nativeImport(page,bytes);
  await expect(page.locator('#toast')).not.toContainText('Не найдены');
  expect(copy.elements[0].fontFamily).toBe(alias);
  expect(await checkFaces(page,alias)).toEqual(widths);
  for(let i=0;i<2;i++){
    if(i)await page.reload();
    await openLibraryDocument(page,copy.id);
    await expect.poll(async()=> (await metrics(page,alias)).map(m=>m.faces.length)).toEqual([1,1]);
    expect(await checkFaces(page,alias)).toEqual(widths);
    await expect.poll(async()=> (await canvas())===expectedCanvas).toBe(true);
    expect((await exportPNG(page)).image.data.equals(expected.image.data)).toBe(true);
  }
  expect(await records(page,'fonts')).toHaveLength(2);
  // Reselect the identically labelled file as in the physical acceptance.
  await page.locator('#layers .layer-name').first().click();
  await expect(page.locator('[data-font-current]').first()).toHaveText('Sample Sans');
  await page.locator('[data-font-open]').click();
  await page.locator('[data-font-option="Sample Sans"]').click();
  const {unpackDocumentPackage}=await import('../src/cloud/package.mjs');
  const changed=await unpackDocumentPackage((await downloadBytes(page,'#documentNativeExportBtn')).bytes);
  expect(changed.doc.elements[0]).toMatchObject({fontFamily:'Sample Sans',fontWeight:'400',fontStyle:'normal',textRuns:copy.elements[0].textRuns});
  expect((await exportPNG(page)).image.data.equals(expected.image.data)).toBe(true);
});

test('one incompatible regular file keeps one stable alias across JSON, ZIP and native reimports', async ({page})=>{
  const {createBackup}=await import('../src/backup/archive.mjs');
  const {packDocumentPackage}=await import('../src/cloud/package.mjs');
  const data=payload('Sample Sans');
  const doc=data.document;
  delete doc.elements[0].textRuns;
  doc.projectId='archive';
  const file=await readFile(fixturePath('fonts/DejaVuSerif.ttf'));
  const font={id:'foreign',name:'Sample Sans',family:'Sample Sans',weight:400,style:'normal',
    data:'data:font/ttf;base64,'+file.toString('base64')};
  data.fonts=[font];
  const zip=await createBackup({projects:[{id:'archive',name:'Font conflict',resources:[]}],docs:[doc],fonts:[font],settings:[]});
  // Different Data URL header, identical bytes.
  const native=await packDocumentPackage({doc,fonts:[{...font,data:font.data.replace('font/ttf','application/octet-stream')}]});
  await openHome(page);
  await page.locator('#fontInput').setInputFiles((await files())[0]);
  await expect(page.locator('#toast')).toContainText('Загружено начертаний: 1');
  const [original]=await records(page,'fonts');
  for(let i=0;i<2;i++){
    await importPayload(page,data);
    await expect.poll(async()=> (await records(page,'docs')).filter(d=>d.title==='Visual fixed font (импорт)').length).toBe(i+1);
    await page.locator('[data-home-nav=data]').click();
    await page.locator('#zipStorage').click();
    await page.locator('#zipRestore').click();
    await page.locator('#zipInput').setInputFiles({name:'test.zip',mimeType:'application/zip',buffer:Buffer.from(zip.bytes)});
    await page.locator('[name=zipRestoreMode][value=selective]').check();
    await page.locator('#zipConfirm').click();
    await expect(page.locator('#zipStatus')).toContainText('Транзакция завершена');
    await page.locator('#zipCancel').click();
    await nativeImport(page,native.bytes);
  }
  const fonts=await records(page,'fonts');
  expect(fonts).toHaveLength(2);
  expect(fonts.find(f=>f.id===original.id)).toEqual(original);
  const added=fonts.find(f=>f.id!==original.id);
  expect(added.family).toMatch(/^Sample Sans · [a-f0-9]{8}$/);
  const copies=(await records(page,'docs')).filter(d=>d.title.startsWith(doc.title));
  expect(copies).toHaveLength(6);
  for(const copy of copies)expect(copy.elements[0].fontFamily).toBe(added.family);
});

test('folder name does not override families or introduce a false regular slot',async({page},info)=>{
  const dir=info.outputPath('SONGER');
  await mkdir(dir,{recursive:true});
  const [,bold]=await files();
  await writeFile(join(dir,'sample sans.ttf'),bold.buffer);
  await writeFile(join(dir,'another.ttf'),await readFile(fixturePath('fonts/DejaVuSerif.ttf')));
  await openHome(page);
  await page.locator('#fontFolderInput').setInputFiles(dir);
  await expect(page.locator('#toast')).toContainText('Загружено начертаний: 2');
  expect((await records(page,'fonts')).map(f=>[f.family,f.weight]).sort()).toEqual([['DejaVu Serif',400],['Sample Sans',700]]);
  expect(await page.evaluate(()=>[...document.fonts].filter(f=>f.family.replaceAll('"','').toLowerCase()==='sample sans').map(f=>f.weight))).toEqual(['700']);
});
