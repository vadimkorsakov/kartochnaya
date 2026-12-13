const { test, expect, openHome, createDocument, records, downloadBytes, exportPNG, addShape, openLibraryDocument } = require('./helpers');

const transfer = page => page.locator('[data-home-nav="export"]').click();
async function importFile(page, buffer) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#projectNativeImportBtn').click()]);
  await picker.setFiles({ name: 'copy.kartodoc', mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('#toast')).toContainText('Документ импортирован');
}

test('native export to another project, reopen and compare actual PNG pixels', async ({page}) => {
  const { unpackDocumentPackage } = await import('../src/cloud/package.mjs');
  await openHome(page);
  await createDocument(page, 'Макет / декабрь');
  await addShape(page);
  const original = await exportPNG(page);
  const file = await downloadBytes(page, '#documentNativeExportBtn');
  expect(file.name).toMatch(/^[^/]+\.kartodoc$/);
  const decoded = await unpackDocumentPackage(file.bytes);
  expect(decoded.preview?.path).toBe('preview.png');
  expect(decoded.doc.elements.length).toBeGreaterThan(0);
  await page.locator('#documentTabsHome').click();
  await page.locator('#createProjectBtn').click();
  await expect(page.locator('#activeProjectName')).toHaveText('Проект 1');
  await transfer(page);
  const target = await page.locator('#homeExportProject').inputValue();
  expect(target).not.toBe(decoded.doc.projectId);
  await importFile(page, file.bytes);
  const copy = (await records(page,'docs')).find(doc => doc.projectId === target && doc.title === decoded.doc.title);
  expect(copy.id).not.toBe(decoded.doc.id);
  expect(copy.elements[0].id).not.toBe(decoded.doc.elements[0].id);
  await page.reload();
  await openLibraryDocument(page, copy.id);
  const after = await exportPNG(page);
  expect(after.image.data.equals(original.image.data)).toBe(true);
});

test.describe('mobile offline native series', () => {
  test.use({viewport:{width:360,height:640}, isMobile:true, hasTouch:true});
  test('home and editor preserve inactive artboards and type', async ({page}) => {
    const { unpackDocumentPackage } = await import('../src/cloud/package.mjs');
    await openHome(page);
    await page.context().setOffline(true);
    await createDocument(page, 'Серия');
    await page.locator('#documentTabsMenuToggle').tap();
    await page.locator('#documentTabsMenuExport').tap();
    const file = await downloadBytes(page, '#documentNativeExportBtn');
    expect((await unpackDocumentPackage(file.bytes)).doc.type).toBe('template');
    await page.locator('#closePanelBtn').tap();
    await page.locator('#documentTabsHome').tap();
    await transfer(page);
    const { seriesCardFixture } = await import('../research/drive-cloud-c0/fixtures.mjs');
    const { packDocumentPackage } = await import('../research/drive-cloud-c0/package.mjs');
    await importFile(page, Buffer.from((await packDocumentPackage(seriesCardFixture())).bytes));
    const copy = (await records(page,'docs')).find(doc => doc.type === 'card');
    await transfer(page);
    await page.locator('#homeExportDocument').selectOption(copy.id);
    const result = await unpackDocumentPackage((await downloadBytes(page,'#homeNativeExportBtn')).bytes);
    expect(result.doc).toEqual(copy);
    expect(result.doc.slides).toHaveLength(3);
  });
});

for (const name of ['complex-rich-text','raster-and-masks','non-figma-native','single-card']) {
  test('render native fixture twice through UI: '+name, async ({page}) => {
    const { readFile } = require('node:fs/promises');
    const { join } = require('node:path');
    const file = await readFile(join(__dirname,'../docs/drive-cloud-storage/c2-fixtures',name+'.kartodoc'));
    await openHome(page);
    const before = new Set((await records(page,'docs')).map(d=>d.id));
    async function importAndRender(bytes) {
      await transfer(page);
      await importFile(page,bytes);
      await expect(page.locator('#homeExportPane')).toBeHidden();
      const doc = (await records(page,'docs')).find(d=>!before.has(d.id));
      before.add(doc.id);
      await openLibraryDocument(page,doc.id);
      return (await exportPNG(page,doc.width,doc.height)).image.data;
    }
    const original = await importAndRender(file);
    const exported = await downloadBytes(page,'#documentNativeExportBtn');
    await page.locator('#documentTabsHome').click();
    const after = await importAndRender(exported.bytes);
    expect(after.equals(original)).toBe(true);
    if (name==='complex-rich-text') expect(await records(page,'fonts')).toHaveLength(2);
  });
}

test('corrupt package leaves the target unchanged and repeated import aliases only new conflicting faces', async ({page}) => {
  const { examples } = await import('../scripts/c2/fixtures.mjs');
  const { packDocumentPackage } = await import('../src/cloud/package.mjs');
  const fixture = (await examples()).find(f=>f.name==='complex-rich-text');
  const {bytes} = await packDocumentPackage(fixture);
  await openHome(page);
  await transfer(page);
  const initial = await records(page,'docs');
  const bad = Buffer.from(bytes);
  bad[54] ^= 1;
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#projectNativeImportBtn').click()]);
  await picker.setFiles({name:'bad.kartodoc',mimeType:'application/octet-stream',buffer:bad});
  await expect(page.locator('#toast')).toContainText('CRC-32');
  expect(await records(page,'docs')).toEqual(initial);
  await importFile(page,Buffer.from(bytes));
  const first = await records(page,'fonts');
  expect(first).toHaveLength(2);
  const existing = (await records(page,'docs')).find(d=>d.title===fixture.doc.title);
  fixture.fonts[0].data=fixture.fonts[1].data;
  await transfer(page);
  await importFile(page,Buffer.from((await packDocumentPackage(fixture)).bytes));
  const docs = await records(page,'docs');
  expect(docs.find(d=>d.id===existing.id)).toEqual(existing);
  const imported = docs.find(d=>d.id!==existing.id && d.title===existing.title);
  const family = imported.elements[0].fontFamily;
  expect(family).toMatch(/^C2 Demo · [a-f0-9]{8}$/);
  expect(imported.elements[0].textRuns[0].style.fontFamily).toBe(family);
  const fonts = await records(page,'fonts');
  expect(fonts.filter(f=>f.family==='C2 Demo')).toEqual(first);
  expect(fonts.filter(f=>f.family===family)).toHaveLength(2);
});

test('browser JPEG embedded in a C0 document survives native import and editor export', async ({page}) => {
  const { singleCardFixture } = await import('../research/drive-cloud-c0/fixtures.mjs');
  const { packDocumentPackage } = await import('../research/drive-cloud-c0/package.mjs');
  const { unpackDocumentPackage } = await import('../src/cloud/package.mjs');
  await openHome(page);
  const imageSrc = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#5276de';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg');
  });
  expect(imageSrc).toMatch(/^data:image\/jpeg;base64,/);
  const { doc } = singleCardFixture();
  Object.assign(doc.elements[0],{fillType:'image',imageSrc,imageFit:'fill'});
  await transfer(page);
  await importFile(page,Buffer.from((await packDocumentPackage({doc})).bytes));
  const copy = (await records(page,'docs')).find(d=>d.title===doc.title);
  await openLibraryDocument(page,copy.id);
  const { bytes } = await downloadBytes(page,'#documentNativeExportBtn');
  expect((await unpackDocumentPackage(bytes)).doc.elements[0].imageSrc).toBe(imageSrc);
});
