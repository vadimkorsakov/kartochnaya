// Comprehensive verification & 3-way metrics measurement for DESIGN-4M.
// Measures identical documents/states across:
//   1. main      (work/stock-main.html)
//   2. DESIGN-4M  (../design-3/mobile.html)
//   3. DESIGN-4M (mobile.html)
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const dir = __dirname;
const mainDir = path.resolve(process.argv[2] || 'E:/Development/kartochnaya');
function resolvePlaywright() {
  try { return require('playwright'); }
  catch { return require(path.join(mainDir, 'node_modules/playwright')); }
}
const { chromium, firefox } = resolvePlaywright();

const url = p => pathToFileURL(path.resolve(dir, p)).href;
const VIEWPORTS = [
  [320, 640],
  [360, 800],
  [390, 844],
  [393, 873],
  [412, 915],
  [430, 932],
];

function buildStressPayload() {
  const groups = [
    { id: 'g0', name: 'Композиция (уровень 1)', parentId: null, collapsed: false, visible: true, locked: false },
    { id: 'g1', name: 'Заголовочный блок (ур. 2)', parentId: 'g0', collapsed: false, visible: true, locked: false },
    { id: 'g2', name: 'Подпись и бейджи (ур. 3)', parentId: 'g1', collapsed: false, visible: true, locked: false },
    { id: 'g3', name: 'Декор и метки (ур. 4)', parentId: 'g2', collapsed: false, visible: true, locked: false },
  ];
  const elements = [];
  for (let i = 0; i < 105; i++) {
    const gid = i < 4 ? 'g3' : i < 10 ? 'g2' : i < 18 ? 'g1' : i < 26 ? 'g0' : null;
    const isText = i % 3 === 0;
    elements.push({
      id: 's_' + i,
      name: isText ? `Текстовый слой №${i + 1} — длинное название` : `Фигура №${i + 1}`,
      groupId: gid, x: 50, y: 50, w: 200, h: 80, rotation: 0, opacity: 100,
      visible: i !== 2, locked: i === 1, blendMode: 'normal',
      ...(isText
        ? { type: 'text', text: `Слой ${i + 1}`, fontFamily: 'Roboto', fontSize: 32, fontWeight: 700, textColor: '#16181f', textAlign: 'left', verticalAlign: 'top', lineHeight: 1.2 }
        : { type: 'rect', fillType: 'solid', fill: '#5552d6', stroke: '#000000', strokeWidth: 0, corner: 12 }),
    });
  }
  return {
    format: 'kartochnaya-project-v1',
    project: { id: 'm_proj', name: 'Тест 105 слоёв', resources: [] },
    documents: [{ id: 'm_doc', title: 'Стресс-тест 105', type: 'template', width: 1080, height: 1350, background: '#f5f5f5', groups, elements, rulers: [], updatedAt: Date.now(), createdAt: Date.now() }],
  };
}

function buildVectorPhotoPayload(posterDataUrl) {
  return {
    format: 'kartochnaya-project-v1',
    project: { id: 'vp_proj', name: 'C8.2 Проверка', resources: [] },
    documents: [{
      id: 'vp_doc', title: 'Вектор с фото C8.2', type: 'template', width: 1080, height: 1350, background: '#ffffff',
      groups: [],
      elements: [{
        id: 'vec_photo_1', name: 'Контур с фотографией', type: 'vector',
        x: 140, y: 200, w: 800, h: 800, rotation: 0, opacity: 100, visible: true, locked: false, blendMode: 'normal',
        fillType: 'image', imageSrc: posterDataUrl, imageFit: 'fill', cropX: 0, cropY: 0, cropZoom: 1,
        stroke: '#5552d6', strokeWidth: 6, vectorFillRule: 'nonzero', vectorLine: false,
        vectorD: 'M 50 0 C 83 0 100 22 100 52 C 100 82 78 100 50 100 C 20 100 0 78 0 50 C 0 20 22 0 50 0 Z',
      }],
      rulers: [], updatedAt: Date.now(), createdAt: Date.now(),
    }],
  };
}

async function importJson(page, payload, name) {
  await page.locator('#jsonInput').setInputFiles({
    name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)),
  });
  await page.waitForTimeout(450);
}

async function records(page, store) {
  return page.evaluate(store=>new Promise((resolve,reject)=>{
    const db = indexedDB.open('design4m_lab_v1');
    db.onerror = ()=>reject(db.error);
    db.onsuccess = ()=>{
      const request = db.result.transaction(store).objectStore(store).getAll();
      request.onsuccess = ()=>resolve(request.result);
      request.onerror = ()=>reject(request.error);
      db.result.close();
    };
  }),store);
}
async function savedText(page) {
  const downloaded = page.waitForEvent('download');
  await page.locator('#jsonExportBtn').evaluate(button=>button.click());
  const doc = JSON.parse(fs.readFileSync(await (await downloaded).path(),'utf8')).document;
  return (doc.slides?.[0] || doc).elements.find(e=>e.name==='Заголовок').text;
}
async function measureVariant(browser, label, htmlPath, vp = { width: 390, height: 844 }) {
  const ctx = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true, offline: true });
  const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
  try {
    await page.goto(url(htmlPath));
    await page.waitForTimeout(300);
    // Import identical 105-layer nested tree document for exact apples-to-apples measurement
    await importJson(page, buildStressPayload(), 'stress.json');
    const sp = page.locator('[data-switch-project="m_proj"]');
    if (await sp.count()) { await sp.tap(); await page.waitForTimeout(250); }
    const sDoc = page.locator('#projectGrid .project-card').filter({ hasText: 'Стресс-тест 105' }).locator('[data-projectact=open]').first();
    if (await sDoc.count()) await sDoc.tap();
    else await page.locator('[data-docid] [data-projectact=open]').first().tap();
    await page.waitForTimeout(350);

    const shell = await page.evaluate(() => {
      const tabs = document.querySelector('#documentTabs').getBoundingClientRect();
      const stageBar = document.querySelector('.stage-toolbar').getBoundingClientRect();
      const scroller = document.querySelector('#stageScroller').getBoundingClientRect();
      const bottom = document.querySelector('#mobileToolbars').getBoundingClientRect();
      const primaryBtns = [...document.querySelectorAll('#mobilePrimary > button')].filter(b => getComputedStyle(b).display !== 'none');
      return {
        topTabsH: Math.round(tabs.height),
        stageBarH: Math.round(stageBar.height),
        topTotalH: Math.round(tabs.height + stageBar.height),
        bottomBarH: Math.round(bottom.height),
        stageH: Math.round(scroller.height),
        stageAreaPx: Math.round(scroller.width * scroller.height),
        primaryBtnMinW: Math.round(Math.min(...primaryBtns.map(b => b.getBoundingClientRect().width))),
        primaryBtnMinH: Math.round(Math.min(...primaryBtns.map(b => b.getBoundingClientRect().height))),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });

    // Open layers & measure row density + right action drift across depths 0..3
    await page.locator('[data-mobile=layers]:visible').tap();
    await page.waitForTimeout(250);
    const layers = await page.evaluate(() => {
      const list = document.querySelector('#mobileLayerList');
      const sheet = document.querySelector('#mobileLayersSheet').getBoundingClientRect();
      const listR = list.getBoundingClientRect();
      const rows = [...list.querySelectorAll('.mobile-layer')];
      const fullVisible = rows.filter(r => {
        const rr = r.getBoundingClientRect();
        return rr.top >= listR.top - 1 && rr.bottom <= listR.bottom + 1;
      }).length;
      const heights = rows.slice(0, 15).map(r => r.getBoundingClientRect().height);
      const visLefts = rows.slice(0, 30).map(r => r.querySelector('[data-layeract=visibility]')?.getBoundingClientRect().left).filter(Number.isFinite);
      const lockLefts = rows.slice(0, 30).map(r => r.querySelector('[data-layeract=lock]')?.getBoundingClientRect().left).filter(Number.isFinite);
      const moreLefts = rows.slice(0, 30).map(r => r.querySelector('.mobile-layer-more')?.getBoundingClientRect().left).filter(Number.isFinite);
      const spread = arr => arr.length ? Number((Math.max(...arr) - Math.min(...arr)).toFixed(1)) : 0;
      const btnBoxes = rows.slice(0, 5).map(r => r.querySelector('[data-layeract=visibility]')?.getBoundingClientRect()).filter(Boolean);
      return {
        sheetH: Math.round(sheet.height),
        totalRows: rows.length,
        fullVisibleRows: fullVisible,
        avgRowH: Number((heights.reduce((a, b) => a + b, 0) / heights.length).toFixed(1)),
        visibilityDriftPx: spread(visLefts),
        lockDriftPx: spread(lockLefts),
        moreDriftPx: spread(moreLefts),
        actionHitW: Math.round(btnBoxes[0]?.width || 0),
        actionHitH: Math.round(btnBoxes[0]?.height || 0),
      };
    });

    // Select text layer and measure nudge bar + context toolbar
    await page.locator('#mobileLayerList .layer-name').filter({ hasText: 'Текстовый слой' }).first().tap();
    await page.locator('#mobileLayersClose').tap();
    await page.waitForTimeout(200);
    const selected = await page.evaluate(() => {
      const nudge = document.querySelector('#mobileNudge');
      const nudgeH = nudge && !nudge.classList.contains('hidden') ? Math.round(nudge.getBoundingClientRect().height) : 0;
      const confirm = document.querySelector('#mobileConfirm').getBoundingClientRect();
      const ctxBar = document.querySelector('#mobileContext').getBoundingClientRect();
      const ctxBtns = [...document.querySelectorAll('#mobileContext > button')];
      const ctxRightOk = ctxBar.right <= confirm.left + 1;
      const order = ctxBtns.map(b => b.dataset.mobile);
      return { nudgeH, confirmW: Math.round(confirm.width), confirmH: Math.round(confirm.height), ctxRightOk, order };
    });

    // Measure home top chrome height
    await page.locator('#documentTabsHome').tap();
    await page.waitForTimeout(250);
    const home = await page.evaluate(() => {
      const tabs = document.querySelector('#documentTabs');
      const tabsH = getComputedStyle(tabs).display === 'none' ? 0 : tabs.getBoundingClientRect().height;
      const topbar = document.querySelector('.home-topbar').getBoundingClientRect().height;
      const sidebar = document.querySelector('.home-sidebar').getBoundingClientRect();
      const navAtBottom = sidebar.bottom >= innerHeight - 2 && sidebar.top > innerHeight / 2;
      return {
        homeTopChromeH: Math.round(tabsH + topbar + (navAtBottom ? 0 : sidebar.height)),
        homeBottomNavH: navAtBottom ? Math.round(sidebar.height) : 0,
      };
    });

    return { label, viewport: `${vp.width}x${vp.height}`, shell, layers, selected, home };
  } finally {
    await ctx.close();
  }
}

async function lum(rgb) {
  const m = rgb.match(/[\d.]+/g).map(Number);
  const [r, g, b] = m.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const la = 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
  const lb = 0.2126 * b[0] + 0.7152 * b[1] + 0.0722 * b[2];
  return Number(((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)).toFixed(2));
}
function parseLin(rgb) {
  return rgb.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
}

(async () => {
  const checks = { viewports: [], functional: {}, contrast: [], firefox: null, errors: [] };
  const poster = fs.readFileSync(path.join(dir, 'work/sample-poster.txt'), 'utf8');
  const browser = await chromium.launch();
  try {
    // 1. All 6 mandatory portrait viewports
    for (const [w, h] of process.env.R1_FAST ? [] : VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true, offline: true, colorScheme: w === 360 || w === 412 ? 'dark' : 'light' });
      const page = await ctx.newPage();
      const errs = [], reqs = [];
      page.on('pageerror', e => errs.push(e.message));
      page.on('request', r => { if (/^https?:/.test(r.url())) reqs.push(r.url()); });
      await page.goto(url('mobile.html'));
      await page.waitForTimeout(250);
      await page.evaluate(w=>window.__D4M__.setAccent(w===320 || w===360?'blue':w===412?'rose':w===430?'teal':'indigo'),w);
      const shot = async key => page.screenshot({path: 'shots/r1-'+w+'x'+h+'-'+key+'.jpg',quality:90});
      await shot('home');
      const homeOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      await page.locator('#homeEditorBtn').tap();
      await page.waitForTimeout(250);
      await shot('canvas');
      const controls=await page.evaluate(()=>[...document.querySelectorAll('.stage-toolbar button')].filter(b=>b.offsetWidth).map(b=>[b.id,b.offsetWidth,b.offsetHeight]));
      await page.locator('[data-mobile=settings]:visible').tap();
      await page.locator('[data-action=makeCard]').evaluate(node=>node.scrollIntoView({block:'end'}));
      const releaseIcon=await page.locator('#inspectorContent .ins-section-head svg').first().boundingBox();
      assert.equal(releaseIcon.width,20);
      await shot('release');
      await page.locator('#closePanelBtn').tap();
      await page.locator('#mobileSeriesToggle').tap();
      await page.locator('#mobileSeriesAdd').tap();
      await shot('create');
      await page.locator('#seriesCreateClose').tap();
      await page.locator('[data-mobile=shapes]:visible').tap();
      await shot('shapes');
      await page.locator('#shapeTrayClose').tap();
      const editorOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      await page.locator('[data-mobile=layers]:visible').tap();
      await shot('layers');
      const geometry=await page.evaluate(()=>{
        const rect = id=>document.querySelector(id).getBoundingClientRect();
        const primary = rect('#mobilePrimary');
        const buttons = [...document.querySelectorAll('#mobilePrimary button')].filter(e=>e.offsetWidth);
        return {height:rect('#mobileLayersSheet').height,visible:buttons.every(e=>e.getBoundingClientRect().right<=primary.right+1),minWidth:Math.min(...buttons.map(e=>e.offsetWidth))};
      });
      assert.ok(geometry.visible && geometry.minWidth>=44,JSON.stringify(geometry));
      await page.locator('#mobileLayerList .layer-name').filter({ hasText: 'Заголовок' }).first().tap();
      await page.locator('#mobileLayersClose').tap();
      await page.waitForTimeout(200);
      await shot('text');
      const textOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      const barH = await page.evaluate(() => Math.round(document.querySelector('#mobileToolbars').getBoundingClientRect().height));
      const dbs = await page.evaluate(async () => (await indexedDB.databases()).map(x => x.name));
      const lsKeys = await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]);
      assert.deepEqual(reqs, []);
      assert.deepEqual(errs, []);
      assert.deepEqual(dbs, ['design4m_lab_v1']);
      assert.ok(lsKeys.every(k => k.startsWith('design4m:')), 'Unexpected storage keys: ' + lsKeys);
      assert.equal(homeOverflow || editorOverflow || textOverflow, false, `Overflow at ${w}x${h}`);
      assert.ok(barH <= 50, `Toolbar height ${barH} > 50 at ${w}x${h}`);
      checks.viewports.push({ width: w, height: h, homeOverflow, editorOverflow, textOverflow, barH, dbs, controls, geometry, releaseIcon:releaseIcon.width, lsKeysCount: lsKeys.length, pass: true });
      await ctx.close();
    }

    // 2. Functional deep check on 390x844 (offline, text selection across skin toggle, undo/redo, series, reload, C8.2 vector photo, keyboard shrink)
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, offline: true });
      const page = await ctx.newPage();
      page.setDefaultTimeout(5000);
      const errs = []; page.on('pageerror', e => errs.push(e.message));
      await page.goto(url('mobile.html'));
      await page.locator('#homeEditorBtn').tap();
      // Create 2nd canvas (series) + reload persistence
      await page.locator('#mobileSeriesToggle').tap();
      await page.locator('#mobileSeriesAdd').tap();
      await page.locator('#seriesNewWidth').fill('720');
      await page.locator('#seriesNewHeight').fill('900');
      await page.locator('#seriesNewColor').fill('#126abc');
      await page.locator('#seriesCreateBlank').tap();
      await page.waitForTimeout(350);
      await page.locator('#mobileSeriesToggle').tap();
      const seriesCount = await page.locator('#mobileSeriesList > *').count();
      assert.ok(seriesCount >= 2, 'Expected >=2 slides');
      await page.waitForTimeout(600);
      await page.reload();
      await page.locator('#homeEditorBtn').tap();
      await page.locator('#mobileSeriesToggle').tap();
      const seriesAfterReload = await page.locator('#mobileSeriesList > *').count();
      const saved = await records(page,'docs');
      const slide = saved.find(d=>d.slides?.length===2).slides[1];
      assert.deepEqual([slide.width,slide.height,slide.background],[720,900,'#126abc']);
      await page.locator('#mobileSeriesList > *').first().tap();
      await page.waitForTimeout(200);
      await page.locator('#mobileSeriesClose').tap().catch(() => {});
      checks.functional.seriesAndReload = { before: seriesCount, after: seriesAfterReload, pass: seriesAfterReload >= 2 };

      // Inline text edit + backward selection preservation across skin toggle (D4M <-> Base)
      await page.locator('[data-mobile=layers]:visible').tap();
      await page.locator('#mobileLayerList .layer-name').filter({ hasText: 'Заголовок' }).first().tap();
      await page.locator('#mobileLayersClose').tap();
      await page.locator('#mobileContext [data-mobile=edit]').tap();
      const input = page.locator('#inlineText');
      await input.evaluate(e => { e.focus(); e.setSelectionRange(0, 4, 'backward'); e.dispatchEvent(new Event('select', { bubbles: true })); });
      await page.evaluate(() => { window.__D4M__.toggleSkin(); window.__D4M__.toggleSkin(); });
      const selState = await input.evaluate(e => [e === document.activeElement, e.selectionStart, e.selectionEnd, e.selectionDirection]);
      assert.deepEqual(selState, [true, 0, 4, 'backward']);
      // Simulated IME composition event
      await input.evaluate(e => {
        e.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        e.value = 'КОНЦЕРТ ТЕСТ';
        e.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: 'ТЕСТ' }));
        e.dispatchEvent(new CompositionEvent('compositionend', { data: 'ТЕСТ' }));
      });
      await page.locator('#mobileConfirm').tap();
      await page.waitForTimeout(200);
      checks.functional.inlineTextAndSkinToggle = { selState, pass: true };

      // Undo/Redo check
      const edited = await savedText(page);
      assert.equal(edited,'КОНЦЕРТ ТЕСТ');
      const undoEnabled = await page.locator('#undoBtn').isEnabled();
      let redoEnabled = false;
      if (undoEnabled) {
        await page.locator('#undoBtn').tap();
        await page.waitForTimeout(150);
        redoEnabled = await page.locator('#redoBtn').isEnabled();
        const undone = await savedText(page);
        assert.equal(undone,'КОНЦЕРТ ГРУППЫ');
        if (redoEnabled) await page.locator('#redoBtn').tap();
      }
      assert.equal(await savedText(page),edited);
      assert.ok(undoEnabled && redoEnabled);
      checks.functional.undoRedo = { undoEnabled, redoEnabled, pass: undoEnabled && redoEnabled };

      // Simulated keyboard resize check
      await page.setViewportSize({width:390,height:490});
      const kbOk = await page.evaluate(() => {
        const bar = document.querySelector('#mobileToolbars').getBoundingClientRect();
        return bar.height <= 50 && bar.bottom <= innerHeight + 1;
      });
      assert.ok(kbOk);
      checks.functional.keyboardBarContract = { pass: kbOk };

      await page.setViewportSize({width:390,height:844});
      // C8.2-LIVE-1 vector with photo + crop entry/exit
      await page.locator('#documentTabsHome').tap();
      await importJson(page, buildVectorPhotoPayload(poster), 'vector-photo.json');
      await page.waitForTimeout(300);
      // Open the newly imported project if chooser lists it, then open the vector doc card
      const vpProj = page.locator('[data-switch-project="vp_proj"]');
      if (await vpProj.count()) { await vpProj.tap(); await page.waitForTimeout(250); }
      const vpDoc = page.locator('#projectGrid .project-card').filter({ hasText: 'Вектор с фото' }).locator('[data-projectact=open]').first();
      if (await vpDoc.count()) await vpDoc.tap();
      else await page.locator('#projectGrid .project-card [data-projectact=open]').last().tap();
      await page.waitForTimeout(300);
      await page.locator('[data-mobile=layers]:visible').tap();
      await page.waitForTimeout(200);
      const contourLayer = page.locator('#mobileLayerList .layer-name').filter({ hasText: 'Контур' }).first();
      if (await contourLayer.count()) {
        await contourLayer.tap();
        await page.locator('#mobileLayersClose').tap();
        await page.waitForTimeout(200);
        const hasCropBtn = await page.locator('#mobileContext [data-mobile=crop]').count();
        const hasReplaceBtn = await page.locator('#mobileContext [data-mobile=replace]').count();
        if (hasCropBtn) {
          const vector = async () => (await records(page,'docs')).find(d=>d.title.includes('Вектор с фото')).elements[0];
          const before = await vector();
          await page.locator('#mobileContext [data-mobile=replace]').tap();
          await page.locator('#imageInput').setInputFiles(path.resolve(dir,'../design-2/art.jpg'));
          await page.waitForTimeout(1000);
          const changed = await vector();
          assert.ok(before.imageSrc !== changed.imageSrc);
          assert.equal(changed.vectorD,before.vectorD);
          await page.locator('#mobileContext [data-mobile=crop]').tap();
          await page.waitForTimeout(200);
          const cropModeBtn = page.locator('[data-mp-image-mode="crop"]');
          if (await cropModeBtn.count()) {
            await cropModeBtn.tap();
            await page.waitForTimeout(250);
          }
          const cropVisible = await page.locator('#cropActions:not(.hidden)').count();
          if (cropVisible) {
            const box = await page.locator('#canvas').boundingBox();
            const x = box.x + box.width/2, y = box.y + box.height/2;
            await page.mouse.move(x,y);
            await page.mouse.down();
            await page.mouse.move(x+18,y+12,{steps:5});
            await page.mouse.up();
            await page.screenshot({path:'shots/r1-vector-crop.jpg',quality:90});
            await page.locator('#cropDoneBtn').tap();
            await page.waitForTimeout(950);
            const cropped = await vector();
            assert.notDeepEqual([cropped.cropX,cropped.cropY],[changed.cropX,changed.cropY]);
            assert.equal(cropped.vectorD,before.vectorD);
            await page.reload();
            await page.locator('#homeEditorBtn').waitFor();
            const restored = await vector();
            assert.deepEqual([restored.cropX,restored.cropY,restored.vectorD],[cropped.cropX,cropped.cropY,before.vectorD]);
          }
          checks.functional.vectorPhotoC82 = { hasCropBtn: !!hasCropBtn, hasReplaceBtn: !!hasReplaceBtn, cropOpened: !!cropVisible, replacement:true, cropPersisted:true, pass: !!cropVisible && !!hasReplaceBtn };
        } else {
          checks.functional.vectorPhotoC82 = { hasCropBtn: !!hasCropBtn, hasReplaceBtn: !!hasReplaceBtn, cropOpened: false, pass: false };
        }
      } else {
        const names = await page.locator('#mobileLayerList .layer-name').allInnerTexts();
        checks.functional.vectorPhotoC82 = { foundLayers: names, pass: false, note: 'Contour layer not found after import' };
        await page.locator('#mobileLayersClose').tap();
      }

      assert.deepEqual(errs, []);
      assert.ok(checks.functional.vectorPhotoC82.pass);
      await ctx.close();
    }

    if(process.env.R1_FAST) return;
    // 3. Contrast audit: 4 accents x 2 themes
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, offline: true });
      const page = await ctx.newPage();
      await page.goto(url('mobile.html'));
      for (const theme of ['light', 'dark']) {
        await page.evaluate(t => window.__D4M__.setTheme(t), theme);
        for (const acc of require('./tokens.json').accents.map(a=>a.id)) {
          await page.evaluate(a => window.__D4M__.setAccent(a), acc);
          const cols = await page.evaluate(() => {
            const cs = getComputedStyle(document.documentElement);
            const tmp = document.createElement('div');
            const out = {};
            for (const k of ['--d4-surface', '--d4-surface-2', '--d4-surface-3', '--d4-ink', '--d4-ink-2', '--d4-ink-3', '--d4-accent', '--d4-accent-ink', '--d4-accent-fg']) {
              tmp.style.color = cs.getPropertyValue(k); document.body.appendChild(tmp);
              out[k] = getComputedStyle(tmp).color; tmp.remove();
            }
            return out;
          });
          const entry = {
            theme, accent: acc,
            inkOnSurface: contrast(parseLin(cols['--d4-ink']), parseLin(cols['--d4-surface'])),
            ink2OnSurface: contrast(parseLin(cols['--d4-ink-2']), parseLin(cols['--d4-surface'])),
            ink3OnSurface2: contrast(parseLin(cols['--d4-ink-3']), parseLin(cols['--d4-surface-2'])),
            ink3OnSurface3: contrast(parseLin(cols['--d4-ink-3']), parseLin(cols['--d4-surface-3'])),
            accentInkOnSurface: contrast(parseLin(cols['--d4-accent-ink']), parseLin(cols['--d4-surface'])),
            fgOnAccent: contrast(parseLin(cols['--d4-accent-fg']), parseLin(cols['--d4-accent'])),
          };
          entry.pass = entry.inkOnSurface >= 4.5 && entry.ink2OnSurface >= 4.5 && entry.ink3OnSurface2 >= 4.5 && entry.ink3OnSurface3 >= 4.5 && entry.accentInkOnSurface >= 4.5 && entry.fgOnAccent >= 4.5;
          checks.contrast.push(entry);
        }
      }
      await ctx.close();
    }

    // 4. Exact 3-way metrics comparison (390x844 and 360x800)
    const metrics = {
      '390x844': {
        main: await measureVariant(browser, 'main', 'work/stock-main.html', { width: 390, height: 844 }),
        design4m: await measureVariant(browser, 'design4m', 'work/original.html', { width: 390, height: 844 }),
        r1: await measureVariant(browser, 'r1', 'mobile.html', { width: 390, height: 844 }),
      },
      '360x800': {
        main: await measureVariant(browser, 'main', 'work/stock-main.html', { width: 360, height: 800 }),
        design4m: await measureVariant(browser, 'design4m', 'work/original.html', { width: 360, height: 800 }),
        r1: await measureVariant(browser, 'r1', 'mobile.html', { width: 360, height: 800 }),
      },
    };
    fs.writeFileSync(path.join(dir, 'metrics.json'), JSON.stringify(metrics, null, 2));
    console.log('METRICS 390x844:', JSON.stringify(metrics['390x844'], null, 2));
  } finally {
    await browser.close();
  }

  // 5. Firefox smoke check (if binary available)
  try {
    const fb = await firefox.launch();
    try {
      const ctx = await fb.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, offline: true });
      const page = await ctx.newPage();
      const errs = []; page.on('pageerror', e => errs.push(e.message));
      await page.goto(url('mobile.html'));
      await page.waitForTimeout(300);
      await page.locator('#homeEditorBtn').click();
      await page.waitForTimeout(300);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      const barH = await page.evaluate(() => Math.round(document.querySelector('#mobileToolbars').getBoundingClientRect().height));
      checks.firefox = { available: true, overflow: ov, barH, errors: errs, pass: !ov && barH <= 50 && errs.length === 0 };
      await ctx.close();
    } finally { await fb.close(); }
  } catch (e) {
    checks.firefox = { available: false, reason: e.message };
  }

  const scenarios = path.join(dir,'work/scenarios.json');
  if (fs.existsSync(scenarios)) checks.scenarios = JSON.parse(fs.readFileSync(scenarios,'utf8'));
  fs.writeFileSync(path.join(dir, 'checks.json'), JSON.stringify(checks, null, 2));
  console.log('CHECKS VIEWPORTS:', checks.viewports.length, 'ALL PASS:', checks.viewports.every(v => v.pass));
  console.log('CHECKS FUNCTIONAL:', JSON.stringify(checks.functional));
  console.log('CHECKS CONTRAST ALL PASS:', checks.contrast.every(c => c.pass));
  console.log('CHECKS FIREFOX:', JSON.stringify(checks.firefox));
})().catch(e => { console.error(e); process.exit(1); });
