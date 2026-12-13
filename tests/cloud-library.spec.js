const { test, expect, openHome, records } = require('./helpers');
const { join } = require('node:path');

async function connect(page,drive) {
  await page.addInitScript(() => localStorage.setItem('kartochnaya-google-drive-client-id','c3.apps.googleusercontent.com'));
  await page.route('https://accounts.google.com/gsi/client',route => route.fulfill({
    contentType:'text/javascript',
    body:`window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(){
      c.callback({access_token:'test-memory-value',scope:c.scope,expires_in:3600})
    }}}}}}`,
  }));
  await page.route('https://www.googleapis.com/**',async route => {
    const req = route.request();
    if (req.url().includes('/about?')) return route.fulfill({json:{user:{permissionId:'c3-user',displayName:'C3'}}});
    const res = await drive.request(req.url(),{method:req.method(),body:req.postDataBuffer()});
    const headers = {...Object.fromEntries(res.headers),'Access-Control-Expose-Headers':'Location, Range'};
    await route.fulfill({status:res.status,headers,body:Buffer.from(await res.arrayBuffer())});
  });
  await openHome(page);
  await page.click('#cloudLibraryOpen');
  await page.click('#cloudManage');
  await page.click('#driveAdd');
  await expect(page.locator('#driveConnect')).toHaveText('Подключить Google Drive');
  await page.click('#driveConnect');
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.click('#googleDriveDialog [data-backup-close]');
  await expect(page.locator('#cloudMessage')).toContainText('Список обновлён');
}

async function newProject(page) {
  page.once('dialog',d=>d.accept('C3 demo'));
  await page.click('#cloudCreate');
  await expect(page.locator('#cloudMessage')).toContainText('Каталог обновлён');
  await page.click('#cloudUpload summary');
}

test('C3: explicit upload and repeat, second mobile device, lazy media, offline native download and independent copy',async ({page,browser})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await page.click('#cloudLibrary [data-backup-close]');
  await page.locator('#jsonInput').setInputFiles(join(__dirname,'../docs/drive-cloud-storage/c3-demo.json'));
  await expect(page.locator('#activeProjectName')).toContainText('Проверка переноса');
  const before = await records(page,'docs');
  await page.click('#cloudLibraryOpen');
  await newProject(page);
  await page.click('#cloudAll');
  await expect(page.locator('#cloudSend')).toContainText('3 из 3');
  await page.click('#cloudNone');
  await expect(page.locator('#cloudSend')).toBeDisabled();
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudReport')).toContainText('Загружен');
  await expect(page.locator('#cloudRows article')).toHaveCount(3);
  const size = drive.files.size;
  await page.click('#cloudSend');
  await expect(page.locator('#cloudReport')).toContainText('Пропущен');
  await expect(page.locator('#cloudStop')).toBeHidden();
  expect(drive.files.size).toBe(size);
  expect(await records(page,'docs')).toEqual(before);
  const phone = await browser.newPage({viewport:{width:360,height:720},hasTouch:true,isMobile:browser.browserType().name()==='chromium',baseURL:test.info().project.use.baseURL});
  try {
    await connect(phone,drive);
    const local = await records(phone,'docs');
    await phone.selectOption('#cloudProject',{index:1});
    await expect(phone.locator('#cloudRows article')).toHaveCount(3);
    await phone.selectOption('#cloudType','card');
    await expect(phone.locator('#cloudRows article')).toHaveCount(2);
    await phone.fill('#cloudQuery','трёх');
    await phone.click('#cloudView');
    const card = phone.locator('#cloudRows article');
    await expect(card).toHaveCount(1);
    await card.scrollIntoViewIfNeeded();
    await expect(card.locator('img')).toHaveAttribute('src',/^blob:/);
    expect(await phone.locator('#cloudLibrary .backup-content').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    const media = () => drive.calls.filter(c=>c.media && c.kind==='doc-rev');
    expect(media()).toHaveLength(0);
    await card.getByText('Загрузить исходник').click();
    await expect(card).toContainText('Исходник на устройстве');
    expect(media()).toHaveLength(1);
    expect(await records(phone,'docs')).toEqual(local);
    await phone.context().setOffline(true);
    await expect(phone.locator('#cloudSession')).toContainText('интернет');
    await phone.click('#cloudLibrary [data-backup-close]');
    await phone.click('#cloudLibraryOpen');
    await phone.selectOption('#cloudProject',{index:1});
    await expect(phone.locator('#cloudFresh')).toContainText('Сохранённый каталог');
    await phone.fill('#cloudQuery','трёх');
    await expect(card).toContainText('Исходник на устройстве');
    const download = phone.waitForEvent('download');
    await card.getByText('Скачать .kartodoc').click();
    expect((await download).suggestedFilename()).toMatch(/\.kartodoc$/);
    phone.once('dialog',d=>d.accept());
    await card.getByText('Создать локальную копию').click();
    await expect(phone.locator('#cloudLibrary')).toBeHidden();
    const copied = (await records(phone,'docs')).find(d=>d.slides?.length===3);
    expect(copied.id).not.toBe(drive.files.get(media()[0].id).appProperties.docId);
    expect(media()).toHaveLength(1);
  } finally { await phone.close(); }
});

// Metadata clones exercise layout and pagination. Only the first item is
// downloadable; its real C2 bytes and preview are used for both measurements.
const sizes = process.env.C3_MEASURE ? [100,1000,10000] : [100];
for (const size of sizes) test('C3: cold and warm catalog with '+size+' rows',async ({page})=>{
  test.setTimeout(120000);
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const {singleCardFixture} = await import('../research/drive-cloud-c0/fixtures.mjs');
  const {createSyntheticPng} = await import('../research/drive-cloud-c0/thumbnail.mjs');
  const {packDocumentPackage} = await import('../src/cloud/package.mjs');
  const {saveRevision} = await import('../src/cloud/google-drive/documents.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await newProject(page);
  await page.click('#cloudUpload summary');
  const projectId = await page.inputValue('#cloudProject');
  const {doc} = singleCardFixture(projectId);
  const packed = await packDocumentPackage({doc,revisionId:'r',preview:{bytes:createSyntheticPng({width:60,height:75}),ext:'png'}});
  const {file,thumbnailFile} = await saveRevision({request:drive.request,check(){}},packed,{
    folderId:'cards',thumbnailFolderId:'thumbs',allocation:{fileId:'original',thumbnailId:'thumb'},
  });
  for (let i=1;i<size;i++) {
    const docId = 'doc-'+i, thumbId = 'thumb-'+i;
    drive.files.set(docId,{...file,id:docId,appProperties:{...file.appProperties,docId,thumbId,title:'Card '+i,uAt:String(doc.updatedAt-i)}});
    drive.files.set(thumbId,{...thumbnailFile,id:thumbId,appProperties:{...thumbnailFile.appProperties,docId}});
    drive.media.set(thumbId,drive.media.get('thumb'));
  }
  for (const cache of ['cold','warm']) {
    drive.calls.length = 0;
    await page.evaluate(()=>{
      window.c3Start = performance.now();
      window.late = 0;
      let last = c3Start;
      window.c3Timer = setInterval(()=>{
        const now = performance.now();
        window.late = Math.max(late,now-last-20);
        last = now;
      },20);
    });
    await page.click('#cloudRefresh');
    await expect(page.locator('#cloudCount')).toContainText('записей '+size,{timeout:45000});
    await expect(page.locator('#cloudStop')).toBeHidden({timeout:45000});
    const result = await page.evaluate(()=>{
      clearInterval(c3Timer);
      return {ms:Math.round(performance.now()-c3Start),late:Math.round(late),heapMiB:Math.round(performance.memory?.usedJSHeapSize/1048576)};
    });
    const first = page.locator('#cloudRows article').first();
    await expect(first.locator('img')).toHaveAttribute('src',/^blob:/);
    await page.waitForFunction(()=>[...document.querySelectorAll('#cloudRows img')].every(img =>
      img.getBoundingClientRect().top >= document.querySelector('#cloudLibrary .backup-content').getBoundingClientRect().bottom+160 || img.src.startsWith('blob:')));
    const lists = drive.calls.filter(c=>c.catalog);
    expect(lists.length).toBe(Math.ceil(size/1000));
    const thumbs = drive.calls.filter(c=>c.kind==='doc-thumb' && c.media);
    expect(new Set(thumbs.map(c=>c.id)).size).toBe(thumbs.length);
    expect(thumbs.length).toBeLessThan(24);
    if (cache==='warm') expect(thumbs).toHaveLength(0);
    else expect(thumbs.length).toBeGreaterThan(0);
    const sources = () => drive.calls.filter(c=>c.media && c.kind==='doc-rev').length;
    expect(sources()).toBe(0);
    const start = Date.now();
    const download = cache==='warm' ? page.waitForEvent('download') : null;
    await first.locator('button').first().click();
    if (download) await download;
    await expect(page.locator('#cloudMessage')).toContainText('Проверено');
    const sourceMs = Date.now()-start;
    expect(sources()).toBe(cache==='warm'?0:1);
    console.log(JSON.stringify({size,cache,...result,lists:lists.length,bytes:lists.reduce((n,c)=>n+c.bytes,0),
      thumbs:thumbs.length,sources:sources(),sourceMs}));
  }
});
