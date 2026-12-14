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
  await expect(page.locator('#driveConnect')).toHaveText('Подключить Google Drive');
  await page.click('#driveConnect');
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
  for (let i=1;i<=5;i++) {
    await page.click('#createProjectBtn');
    await expect(page.locator('#activeProjectName')).toHaveText('Проект '+i);
  }
  // A new local project always starts with one template.
  page.once('dialog',d=>d.accept());
  await page.click('.project-card [data-projectact="delete"]');
  await expect(page.locator('.project-card[data-docid]')).toHaveCount(0);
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
