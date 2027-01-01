const { test, expect, openHome, records, addShape, createDocument } = require('./helpers');
const { join } = require('node:path');

async function mockSession(page,drive) {
  await page.addInitScript(() => localStorage.setItem('kartochnaya-google-drive-client-id','c3.apps.googleusercontent.com'));
  await page.route('https://accounts.google.com/gsi/client',route => route.fulfill({
    contentType:'text/javascript',
    body:`window.google={accounts:{oauth2:{initTokenClient(c){return {requestAccessToken(){
      c.callback({access_token:'test-memory-value',scope:c.scope,expires_in:3600})
    }}}}}}`,
  }));
  await page.route('https://www.googleapis.com/**',async route => {
    const req = route.request();
    if (req.url().includes('/about?')) return route.fulfill({json:{user:drive.identity || {permissionId:'c3-user',displayName:'C3'}}});
    const res = await drive.request(req.url(),{method:req.method(),body:req.postDataBuffer()});
    const headers = {...Object.fromEntries(res.headers),'Access-Control-Expose-Headers':'Location, Range'};
    await route.fulfill({status:res.status,headers,body:Buffer.from(await res.arrayBuffer())});
  });
  await openHome(page);
}

async function connect(page,drive) {
  await mockSession(page,drive);
  await page.click('[data-home-nav=settings]');
  await page.click('#cloudLibraryOpen');
  await page.click('#cloudManage');
  await page.click('#driveAdd');
  await expect(page.locator('#driveConnect')).toHaveText('Подключить Google Drive');
  await page.click('#driveConnect');
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.click('#googleDriveDialog [data-backup-close]');
  await expect(page.locator('#cloudProjects')).toBeVisible();
  await expect(page.locator('#cloudStop')).toBeHidden();
  await expect(page.locator('#cloudAccount')).toContainText('C3');
}

async function newProject(page) {
  await expect(page.locator('#cloudProjects')).toContainText('Пока нет облачных проектов');
  await page.click('#cloudCreate');
  await page.fill('#cloudName','C3 demo');
  await page.click('#cloudNew .cl-primary');
  await expect(page.locator('#cloudProject')).toHaveText('C3 demo');
  await expect(page.locator('#cloudRows')).toContainText('пока пусто');
  await page.click('#cloudUpload');
}

async function demo(page) {
  await page.click('#cloudLibrary [data-backup-close]');
  await page.locator('#jsonInput').setInputFiles(join(__dirname,'../docs/drive-cloud-storage/c3-demo.json'));
  await expect(page.locator('#activeProjectName')).toContainText('Проверка переноса');
}

test('C3: explicit upload and repeat, second mobile device, lazy media, offline native download and independent copy',async ({page,browser})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await demo(page);
  const before = await records(page,'docs');
  await page.click('[data-home-nav=settings]');
  await page.click('#cloudLibraryOpen');
  await newProject(page);
  await page.click('#cloudAll');
  await expect(page.locator('#cloudRows img.ready')).toHaveCount(3);
  await expect(page.locator('#cloudPicked')).toContainText('Выбрано 3 документа');
  await expect(page.locator('#cloudPicked')).toContainText('C3 demo');
  await page.click('#cloudNone');
  await expect(page.locator('#cloudSend')).toBeDisabled();
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 3');
  await page.click('#cloudSummary summary');
  await expect(page.locator('#cloudReport')).toContainText('Скопировано');
  await expect(page.locator('#cloudReport')).not.toContainText(/\w{8}-\w{4}-\w{4}/);
  await page.click('#cloudBrowse');
  await expect(page.locator('#cloudRows article')).toHaveCount(3);
  const size = drive.files.size;
  await page.click('#cloudUpload');
  await expect(page.locator('#cloudRows .cl-note')).toHaveCount(3);
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Пропущено 3');
  await page.click('#cloudSummary summary');
  await expect(page.locator('#cloudReport')).toContainText('Пропущен');
  await expect(page.locator('#cloudStop')).toBeHidden();
  expect(drive.files.size).toBe(size);
  expect(await records(page,'docs')).toEqual(before);
  const phone = await browser.newPage({viewport:{width:360,height:720},hasTouch:true,isMobile:browser.browserType().name()==='chromium',baseURL:test.info().project.use.baseURL});
  try {
    await connect(phone,drive);
    const local = await records(phone,'docs');
    await phone.click('#cloudProjects .cl-choice');
    await expect(phone.locator('#cloudRows article')).toHaveCount(3);
    await phone.click('#cloudOptions');
    await phone.click('[data-type="card"]');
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
    await card.locator('button').click();
    const detail = phone.locator('#cloudPanel');
    await expect(detail).toContainText('архив .kartodoc');
    await expect(detail).toContainText('Редактировать в «Карточной»');
    expect(media()).toHaveLength(0);
    await detail.getByText('Сохранить для работы без интернета').click();
    await expect(card).toContainText('Доступен без интернета');
    expect(media()).toHaveLength(1);
    expect(await records(phone,'docs')).toEqual(local);
    await phone.context().setOffline(true);
    await expect(phone.locator('#cloudSession')).toContainText('интернет');
    await phone.click('#cloudLibrary [data-backup-close]');
    await phone.click('[data-home-nav=settings]');
    await phone.click('#cloudLibraryOpen');
    await phone.click('#cloudProjects .cl-choice');
    await expect(phone.locator('#cloudFresh')).toContainText('Сохранённый каталог');
    await phone.fill('#cloudQuery','трёх');
    await expect(card).toContainText('Доступен без интернета');
    const download = phone.waitForEvent('download');
    await card.locator('button').click();
    await detail.getByText('Скачать файл').click();
    expect((await download).suggestedFilename()).toMatch(/\.kartodoc$/);
    await detail.getByText('Создать копию на устройстве').click();
    await detail.locator('.cl-options button').first().click();
    await detail.getByRole('button',{name:'Создать копию',exact:true}).click();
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
  await page.click('#cloudBrowse');
  const projectId = [...drive.files.values()].find(f=>f.appProperties.kind==='project-root').appProperties.projId;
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
    await expect(page.locator('#cloudCount')).toContainText(size+' документов',{timeout:45000});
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
    await page.locator('#cloudPanel').getByText(cache==='warm'?'Скачать файл':'Сохранить для работы без интернета').click();
    if (download) await download;
    await expect(page.locator('#cloudMessage')).toContainText('Файл проверен');
    await page.click('#cloudReturn');
    const sourceMs = Date.now()-start;
    expect(sources()).toBe(cache==='warm'?0:1);
    console.log(JSON.stringify({size,cache,...result,lists:lists.length,bytes:lists.reduce((n,c)=>n+c.bytes,0),
      thumbs:thumbs.length,sources:sources(),sourceMs}));
  }
  await page.click('#cloudAll');
  await expect(page.locator('#cloudPicked')).toContainText('Выбрано '+size);
  await page.click('#cloudNext');
  await expect(page.locator('#cloudRows article')).toHaveCount(24);
  await expect(page.locator('#cloudRows :checked')).toHaveCount(24);
  await page.click('#cloudNone');
  await expect(page.locator('#cloudRows :checked')).toHaveCount(0);
  await page.fill('#cloudQuery','Card '+(size-1));
  await expect(page.locator('#cloudRows article')).toHaveCount(1);
  await page.click('#cloudType [data-type="series"]');
  await expect(page.locator('#cloudRows')).toContainText('Ничего не найдено');
  expect(drive.calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(0);
});

test('C3.1: 320px, choose source visually, series filter, touch and keyboard selection across filters',async ({page})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await page.setViewportSize({width:320,height:640});
  await connect(page,drive);
  await demo(page);
  await page.click('[data-home-nav=settings]');
  await page.click('#cloudLibraryOpen');
  await newProject(page);
  await page.click('#cloudFrom');
  await page.locator('#cloudPanel .cl-choice').filter({hasText:'Проверка переноса'}).click();
  await expect(page.locator('#cloudRows img.ready')).toHaveCount(3);
  const pictures = await page.locator('#cloudRows img').evaluateAll(imgs=>imgs.map(i => [i.src,i.naturalWidth]));
  expect(new Set(pictures.map(([src])=>src)).size).toBe(3);
  expect(pictures.every(([,w])=>w>100)).toBe(true);
  await page.click('#cloudOptions');
  await page.click('#cloudType [data-type="series"]');
  const tile = page.locator('#cloudRows button');
  await expect(tile).toHaveCount(1);
  await tile.press('Space');
  await expect(tile).toHaveAttribute('aria-pressed','true');
  await page.click('#cloudType [data-type="template"]');
  await tile.click();
  await expect(page.locator('#cloudPicked')).toContainText('Выбрано 2 документа');
  await page.click('#cloudType [data-type=""]');
  await page.click('#cloudAll');
  await expect(page.locator('#cloudPicked')).toContainText('Выбрано 3 документа');
  await expect(page.locator('#cloudSend')).toBeInViewport();
  await page.click('#cloudNone');
  await expect(page.locator('#cloudPicked')).toBeHidden();
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 3');
  await page.click('#cloudSummary summary');
  await expect(page.locator('#cloudSummary li')).toHaveCount(3);
  for (const width of [320,360,600,768,1024,1280]) {
    await page.setViewportSize({width,height:640});
    expect(await page.locator('#cloudLibrary').evaluate(d=>{
      const scrolls = [...d.querySelectorAll('*')].filter(el=>el.clientHeight &&
        el.scrollHeight>el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY));
      return d.scrollWidth<=d.clientWidth && scrolls.length===1 && scrolls[0].matches('.backup-content')
        && scrolls[0].scrollWidth<=scrolls[0].clientWidth;
    }),String(width)).toBe(true);
  }
  expect(drive.calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(0);
});

test('C3.1: partial upload, progress, readable result, raw report and safe retry of only the remaining item',async ({page})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await demo(page);
  await page.click('[data-home-nav=settings]');
  await page.click('#cloudLibraryOpen');
  await newProject(page);
  let interrupted = false, uncertain;
  drive.fault = (c,q) => {
    // Both the upload response and its reconciliation have unexpected identities.
    if (c.method==='GET' && c.id===uncertain) return Response.json({id:'another-file'});
    if (c.method==='PUT' && drive.media.size===2 && !interrupted) {
      interrupted = true;
      uncertain = q.get('upload_id');
      return Response.json({id:'unexpected-response'});
    }
  };
  await page.click('#cloudAll');
  const pending = Promise.withResolvers();
  await page.route('**/upload/drive/**',async route=>{
    if (route.request().method()==='PUT') await pending.promise;
    await route.fallback();
  });
  await page.click('#cloudSend');
  try {
    await expect(page.locator('#cloudMessage')).toContainText(/Обработано 0 из 3 · .+/);
    await expect(page.locator('#cloudRefresh')).toBeDisabled();
    await expect(page.locator('#cloudFeedback progress')).toBeVisible();
  } finally { pending.resolve(); }
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 2');
  await expect(page.locator('#cloudSummary')).toContainText('Требуют внимания 1');
  await expect(page.locator('#cloudPicked')).toContainText('Выбрано 1 документ');
  await page.click('#cloudSummary summary');
  await expect(page.locator('#cloudSummary li')).toHaveCount(3);
  await expect(page.locator('#cloudSummary ol')).toContainText('Отправка не подтверждена');
  const download = page.waitForEvent('download');
  await page.click('#cloudSaveReport');
  const text = await require('node:fs/promises').readFile(await (await download).path(),'utf8');
  expect(text).toContain('Не подтверждён');
  expect(text).toMatch(/\[.+\] · Загружен · .+/);
  drive.fault = null;
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 1');
  await page.click('#cloudSummary summary');
  await expect(page.locator('#cloudSummary ol')).toContainText('первоначальная версия');
  await page.click('#cloudBrowse');
  await expect(page.locator('#cloudRows article')).toHaveCount(3);
});

test('C3.1: incomplete results, competing versions, duplicate, unavailable thumbnail, failed download, expiry',async ({page})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await page.clock.install();
  await connect(page,drive);
  await newProject(page);
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 1');
  const file = [...drive.files.values()].find(f=>f.appProperties.kind==='doc-rev');
  drive.media.get(file.appProperties.thumbId)[0]^=1;
  await page.click('#cloudBrowse');
  await expect(page.locator('#cloudRows')).toContainText('Нет миниатюры');
  await expect(page.locator('#cloudRows img')).toHaveCount(0);
  expect(drive.calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(0);
  drive.fault = (_,q)=>q.get('q')?.includes('doc-rev') ? Response.json({incompleteSearch:true,files:[]}) : null;
  await page.click('#cloudRefresh');
  await expect(page.locator('#cloudMessage')).toContainText('только часть списка');
  await expect(page.locator('#cloudRows article')).toHaveCount(1);
  await expect(page.locator('#cloudFresh')).toContainText('Сохранённый каталог');
  drive.fault = null;
  drive.files.set('another',{...file,id:'another',appProperties:{...file.appProperties,revId:'competing'}});
  await page.click('#cloudRefresh');
  await expect(page.locator('#cloudRows article')).toHaveCount(2);
  await expect(page.locator('#cloudRows')).toContainText('Несколько версий');
  drive.files.set('duplicate',{...file,id:'duplicate'});
  await page.click('#cloudRefresh');
  await expect(page.locator('#cloudRows')).toContainText('Дубликат версии');
  await page.locator('#cloudRows button').filter({hasText:'Дубликат версии'}).click();
  await expect(page.locator('#cloudPanel')).toContainText('Исходник недоступен');
  await page.keyboard.press('Escape');
  await expect(page.locator('#cloudRows button').filter({hasText:'Дубликат версии'})).toBeFocused();
  drive.files.delete('duplicate');
  drive.files.delete('another');
  drive.media.get(file.id)[0]^=1;
  await page.click('#cloudRefresh');
  await expect(page.locator('#cloudRows')).toContainText('Нет в Google Drive');
  await page.locator('#cloudRows button').filter({hasNotText:'Нет в Google Drive'}).click();
  await page.locator('#cloudPanel').getByText('Скачать файл').click();
  await expect(page.locator('#cloudMessage')).toContainText('Файл не прошёл проверку');
  await page.click('#cloudReturn');
  await page.clock.fastForward(3601000);
  await expect(page.locator('#cloudSession')).toContainText('Срок доступа истёк');
  await expect(page.locator('#cloudSession button')).toBeVisible();
  await expect(page.locator('#cloudRefresh')).toBeDisabled();
  await expect(page.locator('#cloudRows article')).toHaveCount(2);
});

test('C3.1: network outage preserves search and cache, quota blocks download without creating a local document',async ({page})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await page.addInitScript(()=>{
    const request = window.fetch;
    window.fetch = (...args) => window.failCatalog && String(args[0]).startsWith('https://www.googleapis.com/drive/v3/files?')
      ? Promise.reject(new TypeError('Network failure')) : request(...args);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(...args) {
      if (window.fullStorage && this.name==='cloud_docs') throw new DOMException('No space','QuotaExceededError');
      return put.apply(this,args);
    };
  });
  await connect(page,drive);
  await newProject(page);
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 1');
  await page.click('#cloudBrowse');
  const before = await records(page,'docs');
  const title = await page.locator('#cloudRows strong').innerText();
  await page.fill('#cloudQuery',title);
  await page.evaluate(()=>{window.failCatalog=true;});
  await page.click('#cloudRefresh');
  await expect(page.locator('#cloudMessage')).toContainText('Проверь интернет');
  await expect(page.locator('#cloudQuery')).toHaveValue(title);
  await expect(page.locator('#cloudRows article')).toHaveCount(1);
  await page.evaluate(()=>{window.failCatalog=false;window.fullStorage=true;});
  await page.click('#cloudRows button');
  await page.locator('#cloudPanel').getByText('Скачать файл').click();
  await expect(page.locator('#cloudMessage')).toContainText('Освободи место');
  expect(await records(page,'docs')).toEqual(before);
  await page.evaluate(()=>{window.fullStorage=false;});
  const file = page.waitForEvent('download');
  await page.locator('#cloudPanel').getByText('Скачать файл').click();
  expect((await file).suggestedFilename()).toMatch(/\.kartodoc$/);
  expect(await records(page,'docs')).toEqual(before);
});

test('C3.1: account change clears the catalog, selection, report and thumbnails',async ({page})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await newProject(page);
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 1');
  await page.click('#cloudBrowse');
  await expect(page.locator('#cloudRows img.ready')).toHaveCount(1);
  await page.click('#cloudAccount');
  await expect(page.locator('#cloudRows img')).toHaveCount(0);
  await page.click('#cloudManage');
  await expect(page.locator('#driveCreateTab')).toBeHidden();
  await page.route('https://www.googleapis.com/drive/v3/about?*',route=>
    route.fulfill({json:{user:{permissionId:'second-user',displayName:'Другой аккаунт'}}}));
  await page.click('#driveAdd');
  await expect(page.locator('#driveAccounts')).toContainText('Другой аккаунт');
  drive.files.clear();
  await page.click('#googleDriveDialog [data-backup-close]');
  await expect(page.locator('#cloudAccount')).toContainText('Другой аккаунт');
  await expect(page.locator('#cloudProjects')).toContainText('Пока нет облачных проектов');
  await expect(page.locator('#cloudPicked')).toBeHidden();
  await expect(page.locator('#cloudSummary')).toBeHidden();
  await expect(page.locator('#cloudLibrary')).not.toContainText('second-user');
});

test.describe('C3.1: touch, 320px',()=>{
  test.use({viewport:{width:320,height:640},hasTouch:true,isMobile:true});
  test('first connection is isolated from backups and returns to the library',async ({page})=>{
    await openHome(page);
    await page.tap('[data-home-nav=settings]');
    await page.tap('#cloudLibraryOpen');
    await expect(page.locator('#cloudAccounts')).toContainText('Копии не синхронизируются');
    await page.tap('#cloudManage');
    await expect(page.locator('#driveClientId')).toBeVisible();
    await expect(page.locator('#driveCreateTab')).toBeHidden();
    await page.fill('#driveClientId','c3.apps.googleusercontent.com');
    await page.tap('#driveSave');
    await expect(page.locator('#driveAdd')).toBeEnabled();
    await page.tap('#googleDriveDialog [data-backup-close]');
    await expect(page.locator('#cloudAccounts')).toBeVisible();
    await page.tap('#cloudLibrary [data-backup-close]');
    await expect(page.locator('#cloudLibraryOpen')).toBeFocused();
  });

  test('same-name documents have distinct first-board pixels and can be selected independently',async ({page})=>{
    const {mockDrive} = await import('./cloud-drive-mock.mjs');
    const drive = mockDrive();
    await connect(page,drive);
    await page.tap('#cloudLibrary [data-backup-close]');
    const demo = structuredClone(require('../docs/drive-cloud-storage/c3-demo.json'));
    for (const doc of demo.documents) doc.title = 'Коллекция';
    await page.locator('#jsonInput').setInputFiles({
      name:'project.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(demo)),
    });
    await expect(page.locator('#activeProjectName')).toContainText('Проверка переноса');
    await page.tap('[data-home-nav=settings]');
    await page.tap('#cloudLibraryOpen');
    await newProject(page);
    const cards = page.locator('#cloudRows button');
    await expect(cards.locator('strong')).toHaveText(['Коллекция','Коллекция','Коллекция']);
    await expect(cards.locator('img.ready')).toHaveCount(3);
    const distinct = await cards.locator('img').evaluateAll(images=>{
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      const ctx = canvas.getContext('2d');
      return new Set(images.map(img=>{
        ctx.clearRect(0,0,32,32);
        ctx.drawImage(img,0,0,32,32);
        return canvas.toDataURL();
      })).size;
    });
    expect(distinct).toBe(3);
    const labels = await cards.locator('.cl-kind').allTextContents();
    expect(labels.every(s=>/[1-3] из 3$/.test(s))).toBe(true);
    await cards.nth(1).tap();
    await cards.nth(2).tap();
    await expect(cards.first()).toHaveAttribute('aria-pressed','false');
    await expect(page.locator('#cloudPicked')).toContainText('Выбрано 2 документа');
    await page.tap('#cloudSend');
    await expect(page.locator('#cloudSummary')).toContainText('Скопировано 2');
    await page.tap('#cloudSummary summary');
    for (const caption of labels.slice(1)) await expect(page.locator('#cloudReport')).toContainText(caption.split(' · ').at(-1));
    await page.tap('#cloudBrowse');
    await expect(cards.locator('img.ready')).toHaveCount(2);
    expect(drive.calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(0);
  });
});

test('C3.1: search projects, keep the exact destination and explain an empty local project',async ({page})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await page.click('#cloudLibrary [data-backup-close]');
  await page.click('[data-home-nav=workspace]');
  for (let i=1;i<=5;i++) {
    await require('./helpers').createProject(page);
    await expect(page.locator('#activeProjectName')).toHaveText('Проект '+i);
  }
  // A new local project always starts with one template.
  page.once('dialog',d=>d.accept());
  await page.click('.project-card .ws-more');
  await page.click('#workspaceMenu [data-projectact="delete"]');
  await expect(page.locator('.project-card[data-docid]')).toHaveCount(0);
  await page.click('[data-home-nav=settings]');
  await page.click('#cloudLibraryOpen');
  await newProject(page);
  await expect(page.locator('#cloudRows')).toContainText('Здесь пока нет документов');
  const original = [...drive.files.values()].find(f=>f.appProperties.kind==='project-root');
  const names = ['C3 demo','Афиши','Фестиваль','Мерч','Лето','Баннеры'];
  names.forEach((name,i)=>drive.files.set('pr'+i,{...original,id:'pr'+i,name,
    appProperties:{...original.appProperties,projId:'p'+i}}));
  await page.click('#cloudBack');
  const projects = page.locator('#cloudProjects');
  await projects.locator('input').fill('demo');
  const twins = projects.locator('.cl-choice');
  await expect(twins).toHaveCount(2);
  const title = await twins.first().locator('strong').innerText();
  expect(title).toContain('1 из 2');
  await twins.first().click();
  await expect(page.locator('#cloudProject')).toHaveText(title);
  await page.click('#cloudUpload');
  await page.click('#cloudFrom');
  const panel = page.locator('#cloudPanel');
  await panel.locator('input').fill('пустой запрос');
  await expect(panel).toContainText('Ничего не найдено');
  await panel.locator('input').fill('Мой проект');
  await panel.locator('.cl-choice:visible').click();
  await page.click('#cloudAll');
  await expect(page.locator('#cloudPicked')).toContainText(title);
  expect(drive.calls.filter(c=>c.media && c.kind==='doc-rev')).toHaveLength(0);
});

async function batchFixture(page) {
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await demo(page);
  await page.click('[data-home-nav=settings]');
  await page.click('#cloudLibraryOpen');
  await newProject(page);
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 3');
  await page.click('#cloudBrowse');
  await expect(page.locator('#cloudRows input')).toHaveCount(3);
  drive.calls.length = 0;
  return drive;
}
const sources = drive => drive.calls.filter(c=>c.media && c.kind==='doc-rev');
async function batchDestination(page) {
  await page.click('#cloudSend');
  const batch = page.locator('.cl-batch');
  await expect(batch.locator('.cl-primary')).toHaveCount(0);
  await batch.getByText('Мой проект',{exact:true}).click();
  await expect(batch).toContainText('Мой проект');
  return batch;
}

test('C3.1.1: keep picks across search, filters, details and refresh, import three independent copies',async ({page})=>{
  const drive = await batchFixture(page);
  const old = await records(page,'docs');
  const checks = page.locator('#cloudRows input');
  await page.fill('#cloudQuery','трёх');
  await checks.first().press('Space');
  await page.fill('#cloudQuery','');
  await page.click('#cloudType [data-type="template"]');
  await page.click('#cloudAll');
  await page.click('#cloudType [data-type=""]');
  await page.click('#cloudRefresh');
  await expect(page.locator('#cloudStop')).toBeHidden();
  await expect(page.locator('#cloudRows :checked')).toHaveCount(2);
  await page.locator('#cloudRows button').first().click();
  await page.click('#cloudReturn');
  await expect(page.locator('#cloudPicked')).toContainText('Выбрано 2 документа');
  await page.click('#cloudNone');
  await expect(page.locator('#cloudPicked')).toBeHidden();
  await page.click('#cloudAll');
  const batch = await batchDestination(page);
  await batch.getByText('Изменить проект').click();
  await batch.locator('.cl-choice').filter({hasText:'Проверка переноса'}).click();
  expect(sources(drive)).toHaveLength(0);
  await batch.locator('.cl-primary').click();
  await expect(batch).toContainText('Создано 3 из 3 · Не удалось 0');
  expect(sources(drive)).toHaveLength(3);
  const after = await records(page,'docs');
  expect(after).toEqual(expect.arrayContaining(old));
  const copies = after.filter(d=>!old.some(o=>o.id===d.id));
  expect(copies).toHaveLength(3);
  const series = old.find(d=>d.slides?.length===3);
  expect(copies.every(d=>d.projectId===series.projectId)).toBe(true);
  expect(copies.find(d=>d.slides?.length===3).title).toBe(series.title);
  expect(copies.map(d=>d.type).sort()).toEqual(['card','card','template']);
  await page.click('#cloudReturn');
  await expect(page.locator('#cloudPicked')).toBeHidden();
});

test('C3.1.1: corrupted middle source, continue and retry just the failure',async ({page})=>{
  const drive = await batchFixture(page);
  const old = await records(page,'docs');
  drive.fault = c => {
    if (c.media && c.kind==='doc-rev' && sources(drive).length===2) return new Response(new Uint8Array([0]));
  };
  await page.click('#cloudAll');
  const batch = await batchDestination(page);
  await batch.locator('.cl-primary').click();
  await expect(batch).toContainText('Создано 2 из 3 · Не удалось 1');
  await expect(batch.locator('li')).toContainText(await page.locator('#cloudRows strong').nth(1).textContent());
  expect((await records(page,'docs')).length).toBe(old.length+2);
  await batch.getByText('Повторить неудачные').click();
  await expect(batch).toContainText('Создано 1 из 1');
  const calls = sources(drive);
  expect(calls).toHaveLength(4);
  expect(calls[3].id).toBe(calls[1].id);
  expect((await records(page,'docs')).length).toBe(old.length+3);
});

test.describe('C3.1.1: touch',()=>{
  test.use({viewport:{width:320,height:640},hasTouch:true,isMobile:true});
  test('stop after first commit, resume remaining, one cached copy offline',async ({page})=>{
    const drive = await batchFixture(page);
    const old = await records(page,'docs');
    const pending = Promise.withResolvers();
    drive.fault = c => {
      if (c.kind==='doc-rev' && c.media && sources(drive).length===2) return pending.promise;
    };
    await page.tap('#cloudAll');
    await expect(page.locator('#cloudSend')).toBeInViewport();
    const batch = await batchDestination(page);
    try {
      await batch.locator('.cl-primary').tap();
      await expect(batch).toContainText('Готово 1 из 3');
      await expect(page.locator('#cloudReturn')).toBeDisabled();
      await page.tap('#cloudStop');
      await expect(batch).toContainText('Создание копий остановлено');
      await expect(batch).toContainText('Не обработано 2');
    } finally { pending.resolve(new Response(null,{status:500})); }
    await batch.getByText('Повторить оставшиеся').tap();
    await expect(batch).toContainText('Создано 2 из 2');
    expect((await records(page,'docs')).length).toBe(old.length+3);
    await page.tap('#cloudReturn');
    await page.context().setOffline(true);
    await page.locator('#cloudRows input').first().tap();
    const requests = sources(drive).length;
    await batchDestination(page);
    await batch.locator('.cl-primary').tap();
    await expect(batch).toContainText('Создано 1 из 1');
    expect(sources(drive)).toHaveLength(requests);
    expect((await records(page,'docs')).length).toBe(old.length+4);
    expect(await page.locator('#cloudLibrary .backup-content').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  });
});

test('C3.1.1: ten namesakes, including a series, use one destination and sequential source reads',async ({page})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await page.click('#cloudLibrary [data-backup-close]');
  const data = structuredClone(require('../docs/drive-cloud-storage/c3-demo.json'));
  for (let n=0;n<7;n++) {
    const card = structuredClone(data.documents[0]);
    card.id += '-'+n;
    for (const layer of card.elements) layer.id += '-'+n;
    data.documents.push(card);
  }
  for (const d of data.documents) d.title = 'Коллекция';
  await page.locator('#jsonInput').setInputFiles({
    name:'ten.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data)),
  });
  await expect(page.locator('#activeProjectName')).toContainText('Проверка переноса');
  const before = await records(page,'docs');
  await page.click('[data-home-nav=settings]');
  await page.click('#cloudLibraryOpen');
  await newProject(page);
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 10',{timeout:20000});
  await page.click('#cloudBrowse');
  await page.click('#cloudAll');
  await expect(page.locator('#cloudPicked')).toContainText('Выбрано 10 документов');
  const batch = await batchDestination(page);
  expect(sources(drive)).toHaveLength(0);
  let outstanding = 0, peak = 0;
  drive.fault = c=>{
    if (c.media && c.kind==='doc-rev') {
      peak = Math.max(peak,++outstanding);
      return new Promise(resolve=>setTimeout(()=>{
        outstanding--;
        resolve(new Response(drive.media.get(c.id)));
      },30));
    }
  };
  await batch.locator('.cl-primary').click();
  await expect(batch).toContainText('Создано 10 из 10',{timeout:20000});
  expect(peak).toBe(1);
  expect(sources(drive)).toHaveLength(10);
  const target = (await records(page,'projects')).find(p=>p.name==='Мой проект');
  const after = await records(page,'docs');
  expect(after).toEqual(expect.arrayContaining(before));
  const added = after.filter(d=>!before.some(o=>o.id===d.id));
  expect(added).toHaveLength(10);
  expect(added.every(d=>d.projectId===target.id && d.title==='Коллекция')).toBe(true);
  await batch.getByText('Вернуться в каталог').click();
  await expect(page.locator('#cloudPicked')).toBeHidden();
});

async function observeDraftTime(page) {
  if (!process.env.C4_MEASURE) return;
  await page.addInitScript(()=>{
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(...args) {
      if (this.name==='cloud_docs' && args[0].docId?.[0]==='draft') {
        const start = performance.now();
        this.transaction.addEventListener('complete',()=>{
          window.draftMs = Math.round((performance.now()-start)*10)/10;
        },{once:true});
      }
      return put.apply(this,args);
    };
  });
}
async function editingProject(page) {
  page.setDefaultTimeout(15000);
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await demo(page);
  await page.click('[data-home-nav=settings]');
  await page.click('#cloudLibraryOpen');
  await newProject(page);
  await page.click('#cloudAll');
  await page.click('#cloudSend');
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 3');
  await page.click('#cloudBrowse');
  await expect(page.locator('#cloudRows article')).toHaveCount(3);
  return drive;
}
const revisions = drive => [...drive.files.values()].filter(f => f.appProperties.kind==='doc-rev');
const status = page => page.locator('#driveDocumentStatus');
const tile = (page,text='трёх') => page.locator('#cloudRows .cl-tile').filter({hasText:text});
async function openCloud(page,text) {
  await tile(page,text).click();
  await page.getByText('Открыть в редакторе',{exact:true}).click();
  await expect(status(page)).toBeVisible();
}
async function capture(page,name) {
  if (process.env.C4_CAPTURE) await page.screenshot({path:'work/c4/'+name+'.png',animations:'disabled'});
}
test('mobile cloud badge keeps the warning for a failed local tab visible until retry',async ({page},testInfo)=>{
  const {mockDrive}=await import('./cloud-drive-mock.mjs');
  const cloudTitle='Облачный макет';
  page.setDefaultNavigationTimeout(45_000);
  await connect(page,mockDrive());
  const library=page.locator('#cloudLibrary');
  await library.locator('[data-backup-close]').click();
  await page.locator('[data-home-nav=workspace]').click();
  await createDocument(page,cloudTitle);
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=settings]').click();
  await page.locator('#cloudLibraryOpen').click();
  await newProject(page);
  await page.locator('#cloudRows button').filter({hasText:cloudTitle}).click();
  await page.locator('#cloudSend').click();
  await expect(page.locator('#cloudSummary')).toContainText('Скопировано 1',{timeout:20_000});
  await page.locator('#cloudBrowse').click();
  await openCloud(page,cloudTitle);
  await expect(status(page)).toHaveText('Сохранено в облаке');
  const cloudTabId=await page.locator('#documentTabsScroll [aria-selected=true]').getAttribute('data-tab-id');
  expect(cloudTabId).toBeTruthy();
  await page.locator('#documentTabsHome').click();
  if(await library.isVisible())await library.locator('[data-backup-close]').click();
  await createDocument(page,'Локальный черновик');
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      if(this.name==='docs'&&args[0].title==='Локальный черновик')throw new DOMException('Quota exceeded','QuotaExceededError');
      return put.apply(this,args);
    };
    window.restoreSave=()=>{IDBObjectStore.prototype.put=put;};
  });
  await addShape(page);
  await expect(page.locator('#saveStatus')).toContainText('Ошибка сохранения');
  await page.setViewportSize({width:320,height:640});
  const toggle=page.locator('#documentTabsMenuToggle');
  const menu=page.locator('#documentTabsMenu');
  const warning=page.locator('#mobileSaveStatus');
  await toggle.click();
  const cloud=menu.locator(`[data-mobile-tab-id="${cloudTabId}"] [data-mobile-tab-activate]`);
  await cloud.click();
  await expect(status(page)).toBeInViewport({ratio:1});
  await expect(warning).toBeInViewport({ratio:1});
  await expect(warning).toHaveAttribute('data-state','error');
  await expect(toggle).toHaveAccessibleDescription('Ошибок сохранения: 1');
  await testInfo.attach('mobile-cloud-save-error',{body:await page.screenshot(),contentType:'image/png'});
  await toggle.click();
  const local=menu.locator('[data-mobile-tab-id]').filter({hasText:'Локальный черновик'});
  await expect(local).toHaveAttribute('data-save-error','');
  await local.locator('[data-mobile-tab-activate]').click();
  await page.evaluate(()=>window.restoreSave());
  await page.locator('#retryLocalSave').click();
  await expect(warning).toHaveAttribute('data-state','saved');
  await toggle.click();
  await expect(local).not.toHaveAttribute('data-save-error','');
  await cloud.click();
  await expect(status(page)).toBeVisible();
  await expect(warning).toBeHidden();
  expect((await records(page,'docs')).find(doc=>doc.title==='Локальный черновик').elements).toHaveLength(1);
});

test('C4: same identity, immutable child, new cover, warm reopen and no-op',async ({page})=>{
  await observeDraftTime(page);
  const drive = await editingProject(page);
  const local = await records(page,'docs');
  const parent = revisions(drive).find(f=>f.appProperties.title.includes('трёх')).appProperties;
  await tile(page).click();
  await expect(page.locator('#cloudPanel img')).toHaveClass(/ready/);
  await capture(page,'library');
  drive.calls.length = 0;
  let start = Date.now();
  await page.getByText('Открыть в редакторе',{exact:true}).click();
  await expect(status(page)).toHaveText('Сохранено в облаке');
  const cold = Date.now()-start;
  const media = () => drive.calls.filter(c=>c.media && c.kind==='doc-rev').length;
  const coldCalls = drive.calls.length;
  expect(media()).toBe(1);
  await page.keyboard.press('Control+s');
  expect(drive.calls).toHaveLength(coldCalls);
  await page.click('#documentTabsHome');
  await expect(page.locator('#cloudProject')).toHaveText('C3 demo');
  await expect(page.locator('#cloudStop')).toBeHidden();
  expect(revisions(drive)).toHaveLength(3);
  await tile(page).click();
  await expect(page.locator('#cloudPanel img')).toHaveClass(/ready/);
  expect(media()).toBe(1);
  drive.calls.length = 0;
  start = Date.now();
  await page.getByText('Открыть в редакторе',{exact:true}).click();
  await expect(status(page)).toHaveText('Сохранено в облаке');
  const warm = Date.now()-start, warmCalls = drive.calls.length;
  expect(media()).toBe(0);
  const count = await page.locator('#layers .layer').count();
  await addShape(page);
  await addShape(page);
  await page.click('#undoBtn');
  await expect(page.locator('#layers .layer')).toHaveCount(count+1);
  await page.click('#redoBtn');
  await expect(page.locator('#layers .layer')).toHaveCount(count+2);
  start = Date.now();
  await expect(status(page)).toHaveText('Сохранено на устройстве');
  const save = Date.now()-start;
  const draft = await page.evaluate(()=>window.draftMs);
  await status(page).click();
  await capture(page,'editor');
  drive.calls.length = 0;
  start = Date.now();
  let release, prepare;
  drive.fault = ()=>{prepare ??= Date.now()-start;};
  if (process.env.C4_CAPTURE) {
    const gate = new Promise(resolve=>{release=resolve;});
    drive.fault = c => {
      prepare ??= Date.now()-start;
      if (c.id==='generateIds') return gate.then(()=>Response.json({ids:['newDoc','newThumb','secondThumb','thirdThumb']}));
    };
  }
  await page.getByText('Сохранить сейчас',{exact:true}).click();
  if (release) {
    await expect(status(page)).toHaveText('Отправка в облако…');
    await capture(page,'sending');
    drive.fault=null;
    release();
  }
  await expect(status(page)).toHaveText('Сохранено в облаке',{timeout:15000});
  const sent = Date.now()-start;
  const child = revisions(drive).at(-1);
  expect(child.appProperties).toMatchObject({docId:parent.docId,projId:parent.projId,parentRev:parent.revId});
  expect(child.appProperties.thumbId).not.toBe(parent.thumbId);
  expect(drive.media.get(child.appProperties.thumbId).equals(drive.media.get(parent.thumbId))).toBe(false);
  expect(revisions(drive)).toHaveLength(4);
  const {unpackDocumentPackage} = await import('../src/cloud/package.mjs');
  const {doc} = await unpackDocumentPackage(new Uint8Array(drive.media.get(child.id)));
  expect(doc.slides).toHaveLength(3);
  expect(doc.elements.length).toBe(count+2);
  expect(doc.id).toBe(parent.docId);
  const bytes = drive.media.get(child.id).length + drive.media.get(child.appProperties.thumbId).length;
  const calls = drive.calls.length;
  start = Date.now();
  await page.keyboard.press('Control+s');
  const noop = Date.now()-start;
  expect(drive.calls).toHaveLength(calls);
  if (process.env.C4_MEASURE) console.log({cold,coldCalls,warm,warmCalls,save,draft,prepare,sent,noop,calls,bytes});
  await page.click('#documentTabsHome');
  await expect(page.locator('#cloudRows article')).toHaveCount(3);
  await openCloud(page);
  await expect(page.locator('#layers .layer')).toHaveCount(count+2);
  expect(revisions(drive)).toHaveLength(4);
  expect(await records(page,'docs')).toEqual(local);
});

test('C4: pinned series, real offline PWA restart, rescue from the draft and small screens',async ({page,context})=>{
  const drive = await editingProject(page);
  await tile(page).click();
  await page.getByText('Хранить на устройстве',{exact:false}).click();
  await expect(page.locator('#cloudMessage')).toContainText('сохранён офлайн');
  await page.setViewportSize({width:320,height:680});
  await capture(page,'phone-library');
  await page.getByText('Открыть в редакторе',{exact:true}).click();
  await expect(status(page)).toBeVisible();
  for (const width of [320,360,390]) {
    await page.setViewportSize({width,height:740});
    await expect(status(page)).toBeInViewport({ratio:1});
  }
  await page.setViewportSize({width:1280,height:900});
  await context.setOffline(true);
  await addShape(page);
  await expect(status(page)).toHaveText('Нет интернета');
  const count = await page.locator('#layers .layer').count();
  await page.reload();
  await page.click('[data-home-nav=settings]');
  await page.click('#cloudLibraryOpen');
  await page.click('#cloudProjects .cl-choice');
  await expect(tile(page)).toContainText('Правки на устройстве');
  await expect(tile(page)).toContainText('Сохранён офлайн');
  await openCloud(page);
  await expect(page.locator('#layers .layer')).toHaveCount(count);
  await page.setViewportSize({width:360,height:740});
  await status(page).click();
  await capture(page,'phone-offline');
  const download = page.waitForEvent('download');
  await page.getByText('Скачать свои правки .kartodoc').click();
  const {unpackDocumentPackage} = await import('../src/cloud/package.mjs');
  const {readFile} = require('node:fs/promises');
  const {doc} = await unpackDocumentPackage(new Uint8Array(await readFile(await (await download).path())));
  expect(doc.elements.length).toBe(count);
  expect(revisions(drive)).toHaveLength(3);
  await context.setOffline(false);
  await expect(status(page)).toHaveText('Войдите в Google');
  await status(page).click();
  await page.locator('#cloudActions button').first().click();
  await page.locator('#driveAccounts button').filter({hasText:/^Подключить$/}).click();
  await page.click('#driveConnect');
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.click('#googleDriveDialog [data-backup-close]');
  await expect(status(page)).toHaveText('Сохранено в облаке');
  expect(revisions(drive)).toHaveLength(4);
});

test('C4: write failure, emergency export, bounded retry, concurrent tab and conflict',async ({page,context})=>{
  await page.addInitScript(()=>{
    const request = window.fetch;
    window.fetch = (...args) => window.failAllocation && String(args[0]).includes('/files/generateIds')
      ? Promise.reject(new TypeError('Network failure')) : request(...args);
  });
  const drive = await editingProject(page);
  await openCloud(page,'Одиночная');
  const second = await context.newPage();
  await openHome(second);
  await second.click('[data-home-nav=settings]');
  await second.click('#cloudLibraryOpen');
  await second.click('#cloudProjects .cl-choice');
  await tile(second,'Одиночная').click();
  await second.getByText('Открыть в редакторе',{exact:true}).click();
  await expect(second.locator('#cloudMessage')).toContainText('другой вкладке');
  await second.close();
  await page.evaluate(()=>{
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(stores,mode,...options) {
      if (mode==='readwrite' && stores.includes('cloud_docs'))
        throw new DOMException('Full','QuotaExceededError');
      return transaction.call(this,stores,mode,...options);
    };
    window.restoreWrites = ()=>{IDBDatabase.prototype.transaction=transaction;};
  });
  await addShape(page);
  await expect(status(page)).toHaveText('Ошибка записи на устройстве');
  await status(page).click();
  const download = page.waitForEvent('download');
  await page.getByText('Скачать свои правки .kartodoc').click();
  expect((await download).suggestedFilename()).toMatch(/\.kartodoc$/);
  await page.evaluate(()=>window.restoreWrites());
  await page.evaluate(()=>{window.failAllocation=true;});
  await page.keyboard.press('Control+s');
  await expect(status(page)).toHaveText('Не удалось отправить');
  await status(page).click();
  await capture(page,'network');
  expect(revisions(drive)).toHaveLength(3);
  await page.evaluate(()=>{window.failAllocation=false;});
  await page.getByText('Повторить отправку').click();
  await expect(status(page)).toHaveText('Сохранено в облаке');
  const parent = revisions(drive).at(-1);
  drive.files.set('remote',{...parent,id:'remote',
    appProperties:{...parent.appProperties,revId:'competing',parentRev:parent.appProperties.revId}});
  await addShape(page);
  await page.keyboard.press('Control+s');
  await expect(status(page)).toHaveText('Есть другая версия');
  await status(page).click();
  await capture(page,'conflict');
  expect(revisions(drive)).toHaveLength(5);
  await page.click('#documentTabsHome');
  await expect(tile(page,'Одиночная')).toContainText('правки на устройстве');
});

test('C4: real Chromium profile restart with a pinned offline draft',async ({browser},info)=>{
  test.setTimeout(90000);
  const {mkdtemp,rm} = require('node:fs/promises');
  const profile = await mkdtemp(join(require('node:os').tmpdir(),'karto-c4-'));
  const launch = () => browser.browserType().launchPersistentContext(profile,{
    ...info.project.use.launchOptions,baseURL:info.project.use.baseURL,
  });
  const first = await launch();
  try {
    const page = first.pages()[0];
    await editingProject(page);
    await tile(page,'Шаблон карточки').click();
    await page.getByText('Хранить на устройстве').click();
    await expect(page.locator('#cloudMessage')).toContainText('сохранён офлайн');
    await page.getByText('Открыть в редакторе',{exact:true}).click();
    await expect(status(page)).toBeVisible();
    await first.setOffline(true);
    await addShape(page);
    await expect(status(page)).toHaveText('Нет интернета');
    await expect(page.locator('#layers')).toContainText('Квадрат');
  } finally { await first.close(); }
  const next = await launch();
  try {
    await next.setOffline(true);
    const page = next.pages()[0];
    await openHome(page);
    await page.click('[data-home-nav=settings]');
    await page.click('#cloudLibraryOpen');
    await page.click('#cloudProjects .cl-choice');
    await expect(tile(page,'Шаблон карточки')).toContainText('Правки на устройстве');
    await openCloud(page,'Шаблон карточки');
    await expect(page.locator('#layers')).toContainText('Квадрат');
  } finally { await next.close(); await rm(profile,{recursive:true,force:true}); }
});

test('C4: recovery after a network interruption automatically publishes one revision',async ({page,context})=>{
  const drive = await editingProject(page);
  await openCloud(page);
  await context.setOffline(true);
  await addShape(page);
  await addShape(page);
  await expect(status(page)).toHaveText('Нет интернета');
  await context.setOffline(false);
  await expect(status(page)).toHaveText('Сохранено на устройстве');
  await expect(status(page)).toHaveText('Сохранено в облаке',{timeout:24000});
  expect(revisions(drive)).toHaveLength(4);
});

if (process.env.C4_MEASURE) test('C4: heavy series browser measurements',async ({page})=>{
  test.setTimeout(120000);
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const {seriesCardFixture} = await import('../research/drive-cloud-c0/fixtures.mjs');
  const {createSyntheticPng} = await import('../research/drive-cloud-c0/thumbnail.mjs');
  const {packDocumentPackage} = await import('../src/cloud/package.mjs');
  const {saveRevision} = await import('../src/cloud/google-drive/documents.mjs');
  const drive = mockDrive();
  await observeDraftTime(page);
  await connect(page,drive);
  await newProject(page);
  const projectId = [...drive.files.values()].find(f=>f.appProperties.kind==='project-root').appProperties.projId;
  const {doc} = seriesCardFixture(projectId);
  doc.slides = Array.from({length:8},(_,i)=>{
    const slide = structuredClone(doc.slides[0]);
    slide.id+='-'+i;
    for (const e of slide.elements) e.id+='-'+i;
    const png = createSyntheticPng({width:320,height:480,bgHex:'#d8ebf'+i});
    slide.elements[0].imageSrc='data:image/png;base64,'+Buffer.from(png).toString('base64');
    return slide;
  });
  doc.elements=structuredClone(doc.slides[0].elements);
  const packed = await packDocumentPackage({doc,revisionId:'r',preview:{bytes:createSyntheticPng({width:60,height:75}),ext:'png'}});
  await saveRevision({request:drive.request,check(){}},packed,{
    folderId:'cards',thumbnailFolderId:'thumbs',allocation:{fileId:'original',thumbnailId:'thumb'},
  });
  await page.click('#cloudBrowse');
  await page.click('#cloudRefresh');
  await expect(tile(page)).toBeVisible();
  const result = {archive:packed.bytes.length};
  for (const key of ['cold','warm']) {
    await tile(page).click();
    drive.calls.length=0;
    const start = Date.now();
    await page.getByText('Открыть в редакторе',{exact:true}).click();
    await expect(status(page)).toHaveText('Сохранено в облаке');
    result[key]=[Date.now()-start,drive.calls.length,drive.calls.filter(c=>c.media).length];
    if (key==='cold') {
      await page.click('#documentTabsHome');
      await expect(page.locator('#cloudStop')).toBeHidden();
    }
  }
  await addShape(page);
  let start = Date.now();
  await expect(status(page)).toHaveText('Сохранено на устройстве');
  result.save = Date.now()-start;
  result.draft = await page.evaluate(()=>window.draftMs);
  drive.calls.length=0;
  start = Date.now();
  drive.fault = ()=>{result.prepare ??= Date.now()-start;};
  await page.keyboard.press('Control+s');
  await expect(status(page)).toHaveText('Сохранено в облаке',{timeout:45000});
  result.publish = Date.now()-start;
  result.calls = drive.calls.length;
  start = Date.now();
  await page.keyboard.press('Control+s');
  result.noop = Date.now()-start;
  expect(drive.calls).toHaveLength(result.calls);
  const child = revisions(drive).at(-1);
  result.upload = drive.media.get(child.id).length + drive.media.get(child.appProperties.thumbId).length;
  expect(revisions(drive)).toHaveLength(2);
  console.log(result);
});

test('C4: embedded faces stay in the document and verified manual eviction redownloads the head',async ({page})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const {examples} = await import('../scripts/c2/fixtures.mjs');
  const {packDocumentPackage,unpackDocumentPackage} = await import('../src/cloud/package.mjs');
  const {saveRevision} = await import('../src/cloud/google-drive/documents.mjs');
  const drive = mockDrive();
  await connect(page,drive);
  await newProject(page);
  const local = await records(page,'fonts');
  const {doc,fonts} = (await examples()).find(f=>f.name==='complex-rich-text');
  doc.title = 'Шрифт C4';
  doc.hasCustomName = true;
  doc.projectId = [...drive.files.values()].find(f=>f.appProperties.kind==='project-root').appProperties.projId;
  const packed = await packDocumentPackage({doc,fonts});
  await saveRevision({request:drive.request,check(){}},packed,{folderId:'cards',allocation:{fileId:'original'}});
  await page.click('#cloudBrowse');
  await page.click('#cloudRefresh');
  await openCloud(page,'Шрифт C4');
  const faces = () => page.evaluate(()=>[...document.fonts].filter(f=>f.family.includes('C2 Demo') && f.status==='loaded').length);
  expect(await faces()).toBeGreaterThan(0);
  await addShape(page);
  await page.keyboard.press('Control+s');
  await expect(status(page)).toHaveText('Сохранено в облаке',{timeout:15000});
  const child = revisions(drive).at(-1);
  const restored = await unpackDocumentPackage(new Uint8Array(drive.media.get(child.id)));
  expect(restored.dependencies.fonts).toEqual((await unpackDocumentPackage(packed.bytes)).dependencies.fonts);
  expect(restored.doc.elements[0].fontFamily).toBe('C2 Demo');
  // A trip home now keeps the session and its font faces. Explicit close releases them.
  await page.click('.document-tab.active .document-tab-close');
  await tile(page,'Шрифт C4').click();
  expect(await faces()).toBe(0);
  expect(await records(page,'fonts')).toEqual(local);
  await page.getByText('Освободить место',{exact:true}).click();
  await expect(page.locator('#cloudMessage')).toContainText('удалена с устройства');
  const sources = () => drive.calls.filter(c=>c.kind==='doc-rev' && c.media);
  expect(sources()).toHaveLength(1);
  await page.getByText('Открыть в редакторе',{exact:true}).click();
  await expect(status(page)).toHaveText('Сохранено в облаке');
  await expect(status(page)).toBeVisible();
  expect(sources()).toHaveLength(2);
  expect(sources()[1].id).toBe(child.id);
});

async function connectWorkspace(page,drive) {
  await mockSession(page,drive);
  await page.click('.ws-shortcut');
  await page.click('#workspaceManage');
  await page.click('#driveAdd');
  await expect(page.locator('#driveConnect')).toHaveText('Подключить Google Drive');
  await page.click('#driveConnect');
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.click('#googleDriveDialog [data-backup-close]');
  await expect(page.locator('#workspaceAccount')).toHaveValue('c3-user');
}
const workspace = page => page.click('[data-home-nav=workspace]');
const home = page => page.click('#documentTabsHome');
const card = (page,text) => page.locator('#projectGrid .ws-card').filter({hasText:text});
const action = (page,text) => page.locator('#workspaceMenu').getByRole('button',{name:text,exact:true}).click();
async function captureWorkspace(page,name) {
  if (!process.env.C41_CAPTURE) return;
  await page.mouse.move(1,1);
  await page.locator('#toast.show').waitFor({state:'hidden'});
  await page.waitForTimeout(450);
  await page.screenshot({path:join(process.env.C41_CAPTURE,name+'.png'),animations:'disabled'});
}
test('C4.1: local first, automatic root, offline edit, retry and second device in the same grid',async ({page,context,browser})=>{
  test.setTimeout(90000);
  const {createDocument} = require('./helpers');
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = (...args) => window.failAllocation && String(args[0]).includes('generateIds') ?
      Promise.resolve(new Response('{}',{status:403})) : fetch(...args);
  });
  await connectWorkspace(page,drive);
  await expect(page.locator('#workspaceAuto')).not.toBeChecked();
  await page.check('#workspaceAuto');
  await workspace(page);
  await createDocument(page,'Мастерская');
  await expect(status(page)).toHaveText('Сохранено в облаке',{timeout:15000});
  expect(revisions(drive)).toHaveLength(1);
  await context.setOffline(true);
  await addShape(page);
  await expect(status(page)).toHaveText('Нет интернета');
  await home(page);
  await expect(card(page,'Мастерская')).toHaveAttribute('data-storage','pending');
  await createDocument(page,'Выставка');
  await expect(status(page)).toHaveText('Нет интернета');
  await home(page);
  await expect(page.locator('[data-storage=pending]')).toHaveCount(2);
  await context.setOffline(false);
  await expect(page.locator('[data-storage=both]')).toHaveCount(2,{timeout:20000});
  expect(revisions(drive)).toHaveLength(3);
  await page.selectOption('#storageFilter','cloud');
  await expect(page.locator('.ws-card')).toHaveCount(2);
  await page.fill('#cardSearch','МАСТЕР');
  await expect(page.locator('.ws-card')).toHaveCount(1);
  await page.click('.ws-card .project-thumb');
  await addShape(page);
  await page.evaluate(()=>{window.failAllocation=true;});
  await page.keyboard.press('Control+s');
  await expect(status(page)).toHaveText('Не удалось отправить');
  await status(page).click();
  await captureWorkspace(page,'09-error');
  await page.evaluate(()=>{window.failAllocation=false;});
  await page.locator('#cloudActions button').first().click();
  await expect(status(page)).toHaveText('Сохранено в облаке');
  expect(revisions(drive)).toHaveLength(4);
  const phone = await browser.newPage({baseURL:test.info().project.use.baseURL,viewport:{width:360,height:740},hasTouch:true,isMobile:true});
  try {
    await connectWorkspace(phone,drive);
    await workspace(phone);
    await expect(phone.locator('[data-storage=cloud]')).toHaveCount(2);
    expect(sources(drive)).toHaveLength(0);
    const target = card(phone,'Мастерская');
    await target.locator('.project-thumb').tap();
    await expect(status(phone)).toHaveText('Сохранено в облаке');
    await expect(phone.locator('#layers .layer')).toHaveCount(2);
    await home(phone);
    await expect(target).toHaveAttribute('data-storage','both');
    await target.locator('.ws-more').tap();
    await action(phone,'Сохранить на устройстве');
    await expect(target).toHaveAttribute('data-storage','pinned');
    await target.locator('.ws-more').tap();
    await expect(phone.getByText('Освободить место',{exact:true})).toBeHidden();
    await action(phone,'Разрешить автоматическую очистку');
    await expect(target).toHaveAttribute('data-storage','both');
    await target.locator('.ws-more').tap();
    phone.once('dialog',d=>d.accept());
    await action(phone,'Удалить с устройства');
    await expect(target).toHaveAttribute('data-storage','cloud');
    expect(revisions(drive)).toHaveLength(4);
    await target.locator('.ws-more').tap();
    const reads = sources(drive).length;
    await action(phone,'Переименовать');
    await phone.fill('.project-title-edit','Мастерская · май');
    await phone.locator('.ws-name-actions .primary').tap();
    await expect(card(phone,'Мастерская · май')).toHaveAttribute('data-storage','cloud',{timeout:15000});
    expect(sources(drive)).toHaveLength(reads);
    expect(revisions(drive)).toHaveLength(4);
    expect([...drive.files.values()].filter(f=>f.appProperties.kind==='doc-meta')).toHaveLength(1);
    await target.locator('.project-thumb').tap();
    await expect(status(phone)).toBeVisible();
    await phone.setViewportSize({width:1280,height:900});
    await phone.context().setOffline(true);
    await addShape(phone);
    await expect(status(phone)).toHaveText('Нет интернета');
    await home(phone);
    await expect(target).toHaveAttribute('data-storage','pending');
    await phone.context().setOffline(false);
    await expect(target).toHaveAttribute('data-storage','both',{timeout:15000});
    expect(revisions(drive)).toHaveLength(5);
    await expect(phone.locator('.document-tab-label')).toContainText('Мастерская · май');
    await phone.locator('.document-tab-close').click();
    await phone.click('.ws-shortcut');
    await phone.selectOption('#workspaceAccount','');
    await workspace(phone);
    await expect(target).toHaveCount(0);
    await expect(phone.locator('.ws-card')).toHaveCount(1);
  } finally { await phone.close(); }
});

async function posters(page,name,offset,count,collection=false) {
  const bundle = structuredClone(require('../docs/drive-cloud-storage/c3-demo.json'));
  bundle.project.name = name;
  if (collection) bundle.project.cover = await posterCover(page,offset);
  const designs = [
    ['Летняя школа дизайна','ШКОЛА','ДИЗАЙНА','#ffe765','#222536','#fd5637'],
    ['Волна · открытие сезона','ВОЛНА','МУЗЫКА','#2039a5','#f7f5ed','#83e6f4'],
    ['Ночь в музее · афиша','МУЗЕЙ','НОЧЬ','#362445','#f2dfff','#d590ff'],
    ['Зелёный маркет','МАРКЕТ','САД','#c9eeaa','#122f28','#258358'],
    ['Форма и цвет · выставка современной графики и типографики','ФОРМА','ЦВЕТ','#fb7257','#291e2e','#ffd3b8'],
    ['Фестиваль короткого кино','КИНО','ЛЕТО','#eceae2','#233d92','#324de1'],
    ['Утро в парке','ПАРК','УТРО','#1d443f','#ffefe0','#faae58'],
    ['Студия танца · абонемент','ТАНЕЦ','РИТМ','#e4c9ff','#281a47','#7443b8'],
  ];
  const sample = bundle.documents[0];
  bundle.documents = Array.from({length:count},(_,i) => designs[(i+offset)%designs.length])
    .map(([title,a,b,background,ink,accent],i) => {
    const n = i+offset, d = structuredClone(sample);
    const [rect,txt] = d.elements;
    if (count > designs.length) title += ' · '+['Июнь','Июль','Август'][Math.floor(n/8)];
    Object.assign(d,{id:'doc-'+n,title,background,type:n%3===0?'template':'card',updatedAt:Date.UTC(2026,4,10-n)});
    const id = () => 'layer-'+n+'-'+d.elements.length;
    d.elements = [];
    function text(value,x,y,fontSize) {
      d.elements.push({...txt,id:id(),text:value,x,y,w:1020,h:fontSize*1.35,fontSize,textColor:ink,isTitleLayer:false});
    }
    text('СТУДИЯ   /   '+String(n+1).padStart(2,'0'),65,52,40);
    text(a,50,126,180);
    text(b,50,314,154);
    for (let j=0;j<6;j++) {
      const w = 860-j*115;
      d.elements.push({...rect,id:id(),x:540-w/2,y:520+j*48,w,h:640-j*94,
        rotation:(n%2?1:-1)*j*12,fillType:'solid',fill:j%2?background:accent,strokeWidth:0,corner:n%3===0?300:22});
    }
    text('2'+n%8+' '+['ИЮНЯ','ИЮЛЯ','АВГУСТА'][Math.floor(n/8)]+'    /    19:00',65,1224,52);
    if (collection) {
      if (n===4) d.title += ' · Программа мероприятий и расписание для посетителей на выходные';
      const ratio = [1,1.55,0.8,1,1.5,0.8,1,0.8][n%8];
      d.height = Math.round(d.width/ratio);
      for (const layer of d.elements) {
        const scale = d.height/1350;
        layer.y *= scale;
        layer.h *= scale;
        if (layer.fontSize) layer.fontSize *= scale;
      }
      if (n%4 !== 0 || !n) {
        d.activeSlideIndex = 0;
        d.slides = Array.from({length:n%2 ? 2 : 3},(_,j) => {
          const slide = structuredClone(d);
          slide.id = 'slide-'+n+'-'+j;
          slide.label = 'Плакат '+(j+1);
          if (j) {
            slide.background = designs[(n+j)%designs.length][3];
            for (const layer of slide.elements) layer.id += '-s'+j;
          }
          return slide;
        });
      }
    }
    return d;
  });
  await page.locator('#jsonInput').setInputFiles({name:'posters.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bundle))});
  await expect(page.locator('#activeProjectName')).toContainText(name);
  await page.click('#projectRenameBtn');
  await page.fill('.rename-project',name);
  await page.press('.rename-project','Enter');
  await expect(page.locator('#activeProjectName')).toHaveText(name);
  await page.click('[data-filter=all]');
}

test('C4.1: consent, batch, mixed gallery, slow and corrupt package, responsive keyboard menu',async ({page,browser})=>{
  test.setTimeout(120000);
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  const first = await browser.newPage({baseURL:test.info().project.use.baseURL});
  try {
    await connectWorkspace(first,drive);
    await workspace(first);
    await posters(first,'Афиши',1,5);
    expect(revisions(drive)).toHaveLength(0);
    await first.click('.ws-shortcut');
    first.once('dialog',d=>d.accept());
    await first.click('#workspaceBatch');
    await workspace(first);
    await expect(first.locator('[data-storage=both]')).toHaveCount(5,{timeout:35000});
    expect(revisions(drive)).toHaveLength(5);
    await captureWorkspace(first,'11-synced');
  } finally { await first.close(); }
  await mockSession(page,drive);
  await posters(page,'Студия',6,2);
  await require('./helpers').showProjects(page);
  await page.click('#workspaceAllDocuments');
  await captureWorkspace(page,'01-local');
  await page.click('.ws-shortcut');
  await page.click('#workspaceManage');
  await page.click('#driveAdd');
  await expect(page.locator('#driveConnect')).toHaveText('Подключить Google Drive');
  await page.click('#driveConnect');
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.click('#googleDriveDialog [data-backup-close]');
  await expect(page.locator('#workspaceAccount')).toHaveValue('c3-user');
  await captureWorkspace(page,'12-settings');
  await workspace(page);
  await expect(page.locator('[data-storage=cloud]')).toHaveCount(5);
  await expect(page.locator('.ws-card img.ready')).toHaveCount(5);
  expect(sources(drive)).toHaveLength(0);
  const pinned = card(page,'Ночь в музее'), target = card(page,'Волна');
  await pinned.locator('.ws-more').press('Enter');
  await action(page,'Сохранить на устройстве');
  await expect(pinned).toHaveAttribute('data-storage','pinned');
  await card(page,'Утро в парке').locator('.ws-more').click();
  page.once('dialog',d=>d.accept());
  await action(page,'Сохранить в облаке');
  await expect(card(page,'Утро в парке')).toHaveAttribute('data-storage','both');
  await expect(page.locator('.ws-card')).toHaveCount(8);
  await page.selectOption('#cardSort','title-asc');
  await captureWorkspace(page,'02-mixed');
  await target.locator('.ws-more').click();
  await captureWorkspace(page,'03-actions');
  await page.keyboard.press('Escape');
  await expect(target.locator('.ws-more')).toBeFocused();
  for (const width of [320,360,390]) {
    await page.setViewportSize({width,height:820});
    expect(await page.locator('#homeMain').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await expect(target.locator('.ws-more')).toBeInViewport();
  }
  await captureWorkspace(page,'05-mobile');
  await target.locator('.ws-more').click();
  await captureWorkspace(page,'06-mobile-actions');
  await action(page,'Закрыть');
  const file = revisions(drive).find(f=>f.appProperties.title.includes('Волна'));
  const original = drive.media.get(file.id);
  drive.media.set(file.id,Buffer.alloc(original.length));
  await target.locator('.project-thumb').click();
  await expect(target).toHaveAttribute('data-storage','error');
  await expect(page.locator('#app')).toBeHidden();
  drive.media.set(file.id,original);
  const request = drive.request;
  let release;
  const hold = new Promise(resolve=>{release=resolve;});
  drive.request = async (url,...args) => {
    if (url.includes(file.id+'?') && url.includes('alt=media')) await hold;
    return request(url,...args);
  };
  await target.locator('.project-thumb').dblclick();
  await expect(target).toHaveAttribute('data-storage','busy');
  await captureWorkspace(page,'10-opening');
  release();
  await expect(status(page)).toHaveText('Сохранено в облаке');
  await status(page).click();
  await captureWorkspace(page,'07-mobile-status');
  await page.context().setOffline(true);
  await expect(status(page)).toHaveText('Нет интернета');
  await captureWorkspace(page,'08-offline');
  await page.context().setOffline(false);
  await page.setViewportSize({width:1280,height:900});
  await expect(status(page)).toHaveText('Сохранено в облаке');
  await captureWorkspace(page,'04-status');
  expect(sources(drive).filter(c=>c.id===file.id)).toHaveLength(2);
});

for (const size of process.env.C41_MEASURE ? [100,1000,10000] : [100])
  test('C4.1: main grid pages '+size+' metadata rows without reading sources',async ({page})=>{
    test.setTimeout(120000);
    const {mockDrive} = await import('./cloud-drive-mock.mjs');
    const {singleCardFixture} = await import('../research/drive-cloud-c0/fixtures.mjs');
    const {createSyntheticPng} = await import('../research/drive-cloud-c0/thumbnail.mjs');
    const {packDocumentPackage} = await import('../src/cloud/package.mjs');
    const {saveRevision} = await import('../src/cloud/google-drive/documents.mjs');
    const {ensureProject} = await import('../src/cloud/google-drive/catalog.mjs');
    const drive = mockDrive(), op = {request:drive.request,check(){}};
    const projectId = 'performance';
    await ensureProject(op,[],{projectId,name:'Каталог',ids:['root','projects','main','cards','templates','thumbs']});
    const {doc} = singleCardFixture(projectId);
    const packed = await packDocumentPackage({doc,revisionId:'r',preview:{bytes:createSyntheticPng({width:60,height:75}),ext:'png'}});
    const {file,thumbnailFile} = await saveRevision(op,packed,{
      folderId:'cards',thumbnailFolderId:'thumbs',allocation:{fileId:'original',thumbnailId:'thumb'},
    });
    for (let i=1;i<size;i++) {
      const docId = 'doc-'+i, thumbId = 'thumb-'+i;
      drive.files.set(docId,{...file,id:docId,appProperties:{...file.appProperties,docId,thumbId,title:'Афиша '+i,uAt:String(doc.updatedAt-i)}});
      drive.files.set(thumbId,{...thumbnailFile,id:thumbId,appProperties:{...thumbnailFile.appProperties,docId}});
      drive.media.set(thumbId,drive.media.get('thumb'));
    }
    let started;
    const request = drive.request;
    drive.request = (...args) => { started ??= Date.now(); return request(...args); };
    await connectWorkspace(page,drive);
    await workspace(page);
    await expect(page.locator('.ws-pages')).toContainText(String(size+1)+' документ',{timeout:45000});
    const catalogMs = Date.now()-started;
    await page.selectOption('#storageFilter','cloud');
    await expect(page.locator('.ws-card')).toHaveCount(48);
    await expect(page.locator('.ws-card img.ready').first()).toBeVisible();
    await page.selectOption('#cardSort','title-desc');
    const start = Date.now();
    await page.fill('#cardSearch','Афиша '+(size-1));
    await expect(page.locator('.ws-card')).toHaveCount(1);
    const searchMs = Date.now()-start;
    await page.fill('#cardSearch','');
    await page.click('[data-library-view=list]');
    await expect(page.locator('.ws-card')).toHaveCount(48);
    expect(sources(drive)).toHaveLength(0);
    const lists = drive.calls.filter(c=>c.catalog);
    const thumbnails = drive.calls.filter(c=>c.kind==='doc-thumb'&&c.media);
    expect(thumbnails.length).toBeLessThan(size);
    console.log({size,catalogMs,searchMs,requests:lists.length,thumbnails:thumbnails.length,sources:sources(drive).length});
  });

test('C4.1: switching accounts isolates the catalog and auto setting, explicit disconnect keeps local documents',async ({page})=>{
  const {createDocument} = require('./helpers');
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const a = mockDrive(), b = mockDrive();
  await connectWorkspace(page,a);
  await page.check('#workspaceAuto');
  await workspace(page);
  await createDocument(page,'Местный выпуск');
  await expect(status(page)).toHaveText('Сохранено в облаке');
  await home(page);
  const local = await records(page,'docs');
  // Give account A a second document which does not exist on this device.
  const source = revisions(a)[0];
  a.files.set('remote',{...source,id:'remote',appProperties:{...source.appProperties,
    docId:'a-only',title:'Только первый аккаунт',thumbId:''}});
  await page.click('.ws-refresh');
  await expect(card(page,'Только первый аккаунт')).toHaveCount(1);
  await page.click('.ws-shortcut');
  a.identity = {permissionId:'b-user',displayName:'Другой аккаунт'};
  await page.click('#workspaceManage');
  await page.click('#driveAdd');
  await expect(page.locator('#driveAccounts')).toContainText('Другой аккаунт');
  await page.click('#googleDriveDialog [data-backup-close]');
  await expect(page.locator('#workspaceAccount')).toHaveValue('c3-user');
  const original = a.request;
  a.request = b.request;
  await page.selectOption('#workspaceAccount','b-user');
  await expect(page.locator('#workspaceAuto')).not.toBeChecked();
  await workspace(page);
  await expect(card(page,'Только первый аккаунт')).toHaveCount(0);
  await expect(card(page,'Местный выпуск')).toHaveAttribute('data-storage','local');
  await createDocument(page,'Проект без облака');
  await expect(status(page)).toHaveText('На устройстве');
  await home(page);
  expect(revisions(b)).toHaveLength(0);
  await page.click('.ws-shortcut');
  a.request = original;
  await page.selectOption('#workspaceAccount','c3-user');
  await expect(page.locator('#workspaceAuto')).not.toBeChecked();
  await page.click('#workspaceManage');
  await page.locator('#driveAccounts [data-account-id="c3-user"]').getByText('Отключить',{exact:true}).click();
  await page.click('#googleDriveDialog [data-backup-close]');
  await expect(page.locator('#workspaceAccount')).toHaveValue('');
  await workspace(page);
  await expect(card(page,'Только первый аккаунт')).toHaveCount(0);
  expect(await records(page,'docs')).toEqual(expect.arrayContaining(local));
  expect(revisions(a)).toHaveLength(2);
});

test('C4.1: local creation without Google, select kind, duplicate, rename and keyboard search',async ({page})=>{
  await openHome(page);
  await page.click('#createTemplateBtn');
  await page.selectOption('#workspaceKind','card');
  await page.fill('#newDocTitle','Мой каталог');
  await page.click('#confirmNewDoc');
  await expect(status(page)).toHaveText('На устройстве');
  await status(page).click();
  await expect(page.locator('#cloudActions')).toContainText('Локальный режим');
  await page.keyboard.press('Escape');
  await home(page);
  await card(page,'Мой каталог').locator('.ws-more').press('Enter');
  await action(page,'Дублировать');
  await expect(card(page,'Мой каталог')).toHaveCount(2);
  await card(page,'копия').locator('.ws-more').press('Enter');
  await action(page,'Переименовать');
  await page.fill('.project-title-edit','Летний каталог');
  await page.press('.project-title-edit','Enter');
  await expect(card(page,'Летний каталог')).toHaveCount(1);
  await page.fill('#cardSearch','летн');
  await expect(page.locator('.ws-card')).toHaveCount(1);
  await page.locator('.ws-card .project-thumb').press('Enter');
  await expect(status(page)).toHaveText('На устройстве');
  expect((await records(page,'docs')).filter(d=>d.type==='card')).toHaveLength(2);
});

test('C4.1: + Проект saves its first template and another device makes a new linked card',async ({page,browser})=>{
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connectWorkspace(page,drive);
  await page.check('#workspaceAuto');
  await workspace(page);
  await require('./helpers').createProject(page);
  const template = card(page,'Новый шаблон');
  await expect(template).toHaveAttribute('data-storage','both',{timeout:15000});
  expect(revisions(drive)).toHaveLength(1);
  const local = (await records(page,'docs')).find(d=>d.title==='Новый шаблон');
  expect(local.id).toBe(revisions(drive)[0].appProperties.docId);
  await page.reload();
  await expect(template).toHaveAttribute('data-storage','both');
  await expect(template).toHaveCount(1);
  const second = await browser.newPage({baseURL:test.info().project.use.baseURL});
  try {
    await connectWorkspace(second,drive);
    await second.check('#workspaceAuto');
    await workspace(second);
    await card(second,'Новый шаблон').locator('.ws-more').click();
    await action(second,'Создать карточку');
    await expect(second.locator('.ws-card[data-storage=both]')).toHaveCount(1,{timeout:15000});
    const fromTemplate = (await records(second,'docs')).find(d=>d.type==='card' && d.title.includes('Новый шаблон'));
    expect(fromTemplate.id).not.toBe(local.id);
    expect(revisions(drive).map(r=>r.appProperties.docId)).toEqual([local.id,fromTemplate.id]);
  } finally { await second.close(); }
});

if (process.env.C41_MEASURE) test('C4.1: dense synced gallery and mobile list',async ({page})=>{
  test.setTimeout(150000);
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connectWorkspace(page,drive);
  await workspace(page);
  await posters(page,'Летняя программа',0,24);
  await page.click('.ws-shortcut');
  page.once('dialog',d=>d.accept());
  await page.click('#workspaceBatch');
  await workspace(page);
  await expect(page.locator('[data-storage=both]')).toHaveCount(24,{timeout:100000});
  expect(revisions(drive)).toHaveLength(24);
  await page.setViewportSize({width:1440,height:1100});
  await captureWorkspace(page,'13-dense');
  await page.setViewportSize({width:360,height:740});
  await page.click('[data-library-view=list]');
  await expect(page.locator('.list-view [data-storage=both]')).toHaveCount(24);
  await captureWorkspace(page,'14-list');
  await page.click('.ws-shortcut');
  await captureWorkspace(page,'15-mobile-settings');
  expect(await page.locator('#homeMain').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
});

async function posterCover(page,index) {
  return page.evaluate(i=>{
    const canvas = document.createElement('canvas'), c = canvas.getContext('2d');
    canvas.width = canvas.height = 320;
    const [bg,ink,accent] = [
      ['#fcbc41','#91234b','#fff7cd'],['#173b9e','#72cfea','#ffe5c0'],
      ['#44304e','#dd9fff','#ffefcc'],['#c8edb4','#185848','#ffe760'],
      ['#e6544d','#241636','#ffdba2'],['#ffdbc7','#2953ad','#fffdf2'],
    ][i%6];
    c.fillStyle=bg;c.fillRect(0,0,320,320);
    c.translate(160,160);
    c.fillStyle=ink;
    for(let k=0;k<12;k++) {
      if(i%3===0) {
        c.beginPath();c.ellipse(0,-74,26,63,0,0,Math.PI*2);c.fill();
      } else if (i%3===1) c.fillRect(-18,-144,36,134);
      else {
        c.beginPath();c.arc(0,-90,35,0,Math.PI*2);c.fill();
      }
      c.rotate(Math.PI/6);
    }
    c.fillStyle=accent;c.beginPath();c.arc(0,0,i%3===2?78:50,0,Math.PI*2);c.fill();
    c.fillStyle=bg;c.beginPath();c.arc(0,0,18,0,Math.PI*2);c.fill();
    return canvas.toDataURL('image/png');
  },index);
}

async function menuAction(page,target,label,confirm=false) {
  await target.locator('.ws-more').click();
  if (confirm) page.once('dialog',d=>d.accept());
  await action(page,label);
}

test('Acceptance: responsive density, covers, stacks, list, local and series export without mutating sources',async ({page})=>{
  test.setTimeout(100000);
  page.setDefaultTimeout(10000);
  await page.setViewportSize({width:1550,height:1140});
  await openHome(page);
  await posters(page,'Афиши',1,7,true);
  const grid = page.locator('#projectGrid'), first = grid.locator('.project-card').first();
  const columns = page.locator('#workspaceColumns');
  const count = () => grid.evaluate(g=>getComputedStyle(g).gridTemplateColumns.split(' ').length);
  await expect(columns).toHaveValue('4');
  const artWidth = () => first.locator('canvas').last().evaluate(c=>c.getBoundingClientRect().width);
  const width = await artWidth();
  for (const n of [2,4,6,8]) {
    await columns.selectOption(String(n));
    expect(await count()).toBe(n);
    const sizes = await grid.locator('.ws-card').evaluateAll(cards=>cards.map(c=>c.offsetWidth));
    expect(Math.max(...sizes)-Math.min(...sizes)).toBeLessThanOrEqual(1);
    expect(await artWidth()).toBeGreaterThan(width*3/n);
    await captureWorkspace(page,'grid-'+n);
  }
  await page.reload();
  await expect(columns).toHaveValue('8');
  await page.setViewportSize({width:360,height:800});
  await expect.poll(count).toBe(2);
  await columns.selectOption('1');
  await page.setViewportSize({width:1550,height:1140});
  await expect.poll(count).toBe(8);
  await columns.selectOption('4');
  await require('./helpers').showProjects(page);
  await page.locator('#projectChooser button').filter({hasText:'Афиши'}).click();
  await expect(grid.locator('.ws-card')).toHaveCount(7);
  const target = card(page,'Волна');
  await expect(target.locator('.ws-layer canvas')).toHaveCount(2);
  await expect(card(page,'Ночь в музее').locator('.ws-layer canvas')).toHaveCount(3);
  const original = await records(page,'docs');
  await page.click('[data-library-view=list]');
  const frame = await target.locator('.project-thumb').boundingBox();
  expect(frame.width).toBeGreaterThanOrEqual(138);
  expect(frame.height).toBeGreaterThanOrEqual(111);
  await captureWorkspace(page,'list');
  await page.click('[data-library-view=grid]');
  await menuAction(page,target,'Экспорт');
  await action(page,'PNG · выбрать холсты серии');
  await expect(page.locator('#seriesExportDialog')).toBeVisible();
  const downloads = [];
  page.on('download',d=>downloads.push(d.suggestedFilename()));
  await page.click('#seriesExportConfirm');
  await expect.poll(()=>downloads.filter(f=>f.endsWith('.png')).length).toBe(2);
  const single = card(page,'Форма и цвет');
  await single.locator('.ws-more').click();
  const heading = page.locator('#workspaceMenu strong');
  expect(await heading.evaluate(h=>h.scrollHeight>h.clientHeight)).toBe(true);
  await heading.press('Enter');
  expect(await heading.evaluate(h=>h.scrollHeight<=h.clientHeight)).toBe(true);
  await action(page,'Закрыть');
  for (const [label,ext] of [['Документ .kartodoc','.kartodoc'],['Документ JSON','.json'],['PNG','.png']]) {
    await menuAction(page,single,'Экспорт');
    const pending = page.waitForEvent('download');
    await action(page,label);
    expect((await pending).suggestedFilename().endsWith(ext)).toBe(true);
  }
  await menuAction(page,single,'Экспорт');
  await action(page,'Для Figma');
  const exchange = page.waitForEvent('download');
  await page.click('#figmaExchangeConfirm');
  expect((await exchange).suggestedFilename()).toMatch(/\.kartofx$/);
  expect(await records(page,'docs')).toEqual(original);
  await expect(page.locator('#app')).toBeHidden();
  await page.click('#projectDeleteBtn');
  await expect(page.locator('#workspaceDelete')).toContainText('7 документов');
  await page.click('#workspaceDelete .ws-danger');
  await expect(grid.locator('.ws-card')).toHaveCount(1);
});

test('Acceptance: removal of original, lazy cloud series export, detach C4 with resources, explicit relink, deletion',async ({page,context})=>{
  test.setTimeout(90000);
  page.setDefaultTimeout(10000);
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await connectWorkspace(page,drive);
  await page.check('#workspaceAuto');
  await workspace(page);
  await posters(page,'Мастерская',2,1,true);
  const target = card(page,'Ночь в музее');
  await menuAction(page,target,'Сохранить в облаке',true);
  await expect(target).toHaveAttribute('data-storage','both');
  await menuAction(page,target,'Удалить с устройства',true);
  await expect(target).toHaveAttribute('data-storage','cloud',{timeout:12000});
  await expect(target.locator('img.ready')).toHaveCount(3);
  expect(sources(drive)).toHaveLength(1);
  const before = await records(page,'docs');
  const download = page.waitForEvent('download');
  await menuAction(page,target,'Экспорт');
  await action(page,'Документ .kartodoc');
  expect((await download).suggestedFilename()).toMatch(/\.kartodoc$/);
  await menuAction(page,target,'Экспорт');
  await action(page,'PNG · выбрать холсты серии');
  await expect(page.locator('[data-series-export]:checked')).toHaveCount(3);
  await page.click('#seriesCheckActive');
  const png = page.waitForEvent('download');
  await page.click('#seriesExportConfirm');
  expect((await png).suggestedFilename()).toMatch(/\.png$/);
  await expect(target).toHaveAttribute('data-storage','cloud');
  expect(await records(page,'docs')).toEqual(before);
  await menuAction(page,target,'Сохранить на устройстве');
  await expect(target).toHaveAttribute('data-storage','pinned');
  await context.setOffline(true);
  await target.locator('.project-thumb').click();
  await expect(page.locator('#app')).toBeVisible();
  await home(page);
  await context.setOffline(false);
  await expect(page.locator('.ws-refresh')).toBeEnabled();
  await menuAction(page,target,'Удалить из облака',true);
  await expect(target).toHaveAttribute('data-storage','local');
  expect((await records(page,'docs')).find(d=>d.title.includes('Ночь')).slides).toHaveLength(3);
  expect(revisions(drive).every(f=>f.trashed)).toBe(true);
  await target.locator('.project-thumb').click();
  await addShape(page);
  await home(page);
  await expect(target).toHaveAttribute('data-storage','local');
  await context.setOffline(true);
  await context.setOffline(false);
  await page.reload();
  await expect(target).toHaveAttribute('data-storage','local');
  expect(revisions(drive)).toHaveLength(1);
  await page.click('.ws-shortcut');
  await page.click('#workspaceManage');
  await page.locator('#driveAccounts button').filter({hasText:/^Подключить$/}).click();
  await page.click('#driveConnect');
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.click('#googleDriveDialog [data-backup-close]');
  await workspace(page);
  await expect(target).toHaveAttribute('data-storage','local');
  await menuAction(page,target,'Сохранить в облаке',true);
  await expect(target).toHaveAttribute('data-storage','both');
  await menuAction(page,target,'Удалить везде',true);
  await expect(target).toHaveCount(0);
  await expect.poll(()=>revisions(drive).every(f=>f.trashed)).toBe(true);
});

test('Acceptance: mixed project controls, menus, mobile and project deletion',async ({page})=>{
  test.setTimeout(110000);
  page.setDefaultTimeout(10000);
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await page.setViewportSize({width:1550,height:1140});
  await connectWorkspace(page,drive);
  await workspace(page);
  for (const [i,name] of ['Школа дизайна','Волна','Музей','Зелёный маркет · весенняя коллекция для магазина','Фестивали'].entries())
    await posters(page,name,i,1,true);
  await posters(page,'Летняя программа',5,6,true);
  const target = card(page,'Утро в парке'), other = card(page,'Фестиваль короткого кино');
  await menuAction(page,target,'Сохранить в облаке',true);
  await expect(target).toHaveAttribute('data-storage','both');
  await menuAction(page,other,'Сохранить в облаке',true);
  await expect(other).toHaveAttribute('data-storage','both');
  await menuAction(page,other,'Удалить с устройства',true);
  await expect(other).toHaveAttribute('data-storage','cloud');
  await expect(other.locator('img.ready')).toHaveCount(2);
  await require('./helpers').showProjects(page);
  expect(await page.locator('#projectChooser img').count()).toBe(6);
  expect((await page.locator('#projectChooser img').first().boundingBox()).width).toBeGreaterThanOrEqual(104);
  await captureWorkspace(page,'covers');
  await page.locator('#projectChooser .project-choice.active').click();
  for(const [doc,suffix] of [[card(page,'Студия танца'),'local'],[other,'cloud'],[target,'both']]) {
    await doc.locator('.ws-more').click();
    await captureWorkspace(page,'menu-'+suffix);
    if (doc===target) {
      await action(page,'Экспорт');
      await captureWorkspace(page,'export');
      await action(page,'Назад');
    }
    await action(page,'Закрыть');
  }
  await page.click('#projectDeleteBtn');
  await expect(page.locator('#workspaceDelete')).toContainText('6 документов');
  await expect(page.locator('#workspaceDelete .ws-danger')).toBeEnabled();
  await captureWorkspace(page,'confirm');
  await page.click('#workspaceDelete button:first-child');
  await page.setViewportSize({width:390,height:900});
  await require('./helpers').showProjects(page);
  await expect.poll(()=>page.locator('#projectChooser .active').evaluate(e=>e.getBoundingClientRect().right)).toBeLessThan(391);
  await page.locator('#projectChooser .project-choice.active').click();
  for(const width of [320,390]) {
    await page.setViewportSize({width,height:900});
    expect(await page.locator('#homeMain').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  }
  await page.locator('#homeMain').evaluate(el=>el.scrollTop=0);
  await captureWorkspace(page,'mobile');
  await target.locator('.ws-more').click();
  await captureWorkspace(page,'mobile-menu');
  await action(page,'Экспорт');
  await captureWorkspace(page,'mobile-export');
  await action(page,'Назад');
  await action(page,'Закрыть');
  await page.click('[data-library-view=list]');
  await expect(target.locator('.ws-dimensions')).toBeVisible();
  expect(await page.locator('#homeMain').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.locator('#homeMain').evaluate(el=>el.scrollTop=0);
  await captureWorkspace(page,'mobile-list');
  await page.click('#projectDeleteBtn');
  await page.click('#workspaceDelete .ws-danger');
  await expect(page.locator('#projectChooser')).not.toContainText('Летняя программа');
  expect(revisions(drive).every(f=>f.trashed)).toBe(true);
  expect((await records(page,'docs')).length).toBe(6);
});

test('Acceptance: interrupted project removal survives reload and explicit reconnection',async ({page})=>{
  test.setTimeout(80000);
  page.setDefaultTimeout(12000);
  const {mockDrive} = await import('./cloud-drive-mock.mjs');
  const drive = mockDrive();
  await page.addInitScript(()=>{
    let count = 0;
    const send = window.fetch;
    window.fetch = (...args) => window.breakTrash && args[1]?.method === 'PATCH' && ++count === 2 ?
      Promise.resolve(new Response('{}',{status:503})) : send(...args);
  });
  await connectWorkspace(page,drive);
  await workspace(page);
  await posters(page,'Архив',2,1,true);
  const target = card(page,'Ночь в музее');
  await menuAction(page,target,'Сохранить в облаке',true);
  await expect(target).toHaveAttribute('data-storage','both');
  const before = await records(page,'docs');
  await page.evaluate(()=>{window.breakTrash = true;});
  await page.click('#projectDeleteBtn');
  await page.click('#workspaceDelete .ws-danger');
  const retry = page.getByRole('button',{name:'Продолжить удаление'});
  await expect(retry).toBeVisible();
  expect(await records(page,'docs')).toEqual(before);
  expect([...drive.files.values()].filter(f=>f.trashed)).toHaveLength(1);
  await page.reload();
  await page.click('.ws-shortcut');
  await page.click('#workspaceManage');
  await page.locator('#driveAccounts button').filter({hasText:/^Подключить$/}).click();
  await page.click('#driveConnect');
  await expect(page.locator('#driveAccounts')).toContainText('Подключён');
  await page.click('#googleDriveDialog [data-backup-close]');
  await workspace(page);
  await expect(page.locator('.ws-refresh')).toBeEnabled();
  await retry.click();
  await expect(retry).toHaveCount(0);
  await require('./helpers').showProjects(page);
  await expect(page.locator('#projectChooser')).not.toContainText('Архив');
  expect([...drive.files.values()].filter(f=>f.trashed).map(f=>f.appProperties.kind).sort())
    .toEqual(['doc-rev','doc-thumb','doc-thumb','doc-thumb','project-meta']);
  expect((await records(page,'docs')).length).toBe(before.length-1);
});
