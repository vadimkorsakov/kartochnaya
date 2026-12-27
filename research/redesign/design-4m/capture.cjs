// Captures real 3-way comparison screenshots (main, design3, design4m) across all required scenarios.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = __dirname;
const mainDir = path.resolve(process.argv[2] || 'E:/Development/kartochnaya');
function resolvePlaywright() {
  try { return require('playwright'); }
  catch { return require(path.join(mainDir, 'node_modules/playwright')); }
}
const { chromium } = resolvePlaywright();

const shotsDir = path.join(dir, 'shots');
fs.mkdirSync(shotsDir, { recursive: true });
const url = p => pathToFileURL(path.resolve(dir, p)).href;
const poster = fs.readFileSync(path.join(dir, 'work/sample-poster.txt'), 'utf8');

async function snap(page, name) {
  await page.mouse.move(1, 1);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(shotsDir, name + '.jpg'), quality: 86 });
}

function buildStressPayload() {
  const groups = [
    { id: 'g0', name: 'Композиция (уровень 1)', parentId: null, collapsed: false, visible: true, locked: false },
    { id: 'g1', name: 'Заголовочный блок (ур. 2)', parentId: 'g0', collapsed: false, visible: true, locked: false },
    { id: 'g2', name: 'Подпись и бейджи (ур. 3)', parentId: 'g1', collapsed: false, visible: true, locked: false },
    { id: 'g3', name: 'Декор и метки (ур. 4)', parentId: 'g2', collapsed: false, visible: true, locked: false },
  ];
  const elements = [];
  const palette = ['#5552d6', '#1d5fd6', '#0c7a72', '#d97706', '#c21d48', '#187a3d'];
  for (let i = 0; i < 105; i++) {
    const gid = i < 4 ? 'g3' : i < 10 ? 'g2' : i < 18 ? 'g1' : i < 26 ? 'g0' : null;
    const isText = i % 3 === 0;
    elements.push({
      id: 's_' + i, name: isText ? `Текстовый слой №${i + 1}` : `Фигура №${i + 1}`,
      groupId: gid, x: 50, y: 50, w: 200, h: 80, rotation: 0, opacity: 100,
      visible: i !== 2, locked: i === 1, blendMode: 'normal',
      ...(isText
        ? { type: 'text', text: `Слой ${i + 1}`, fontFamily: 'Roboto', fontSize: 32, fontWeight: 700, textColor: '#16181f', textAlign: 'left', verticalAlign: 'top', lineHeight: 1.2 }
        : { type: 'rect', fillType: 'solid', fill: palette[i % palette.length], stroke: '#000000', strokeWidth: 0, corner: 12 }),
    });
  }
  return {
    format: 'kartochnaya-project-v1',
    project: { id: 'lab_p', name: 'Стресс-тест', resources: [] },
    documents: [{ id: 'lab_d', title: '105 слоёв · 4 уровня', type: 'template', width: 1080, height: 1350, background: '#f8f9fc', groups, elements, rulers: [], updatedAt: Date.now(), createdAt: Date.now() }],
  };
}

function buildVectorPhotoPayload() {
  return {
    format: 'kartochnaya-project-v1',
    project: { id: 'vp_p', name: 'C8.2 Вектор', resources: [] },
    documents: [{
      id: 'vp_d', title: 'Вектор с фото · C8.2', type: 'template', width: 1080, height: 1350, background: '#f8f9fc',
      groups: [],
      elements: [{
        id: 'vec_1', name: 'Замкнутый контур с фото', type: 'vector',
        x: 140, y: 210, w: 800, h: 800, rotation: 0, opacity: 100, visible: true, locked: false, blendMode: 'normal',
        fillType: 'image', imageSrc: poster, imageFit: 'fill', cropX: 0, cropY: 0, cropZoom: 1,
        stroke: '#5552d6', strokeWidth: 8, vectorFillRule: 'nonzero', vectorLine: false,
        vectorD: 'M 50 0 C 83 0 100 22 100 52 C 100 82 78 100 50 100 C 20 100 0 78 0 50 C 0 20 22 0 50 0 Z',
      }],
      rulers: [], updatedAt: Date.now(), createdAt: Date.now(),
    }],
  };
}

async function captureVariant(browser, prefix, file, theme = 'light') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, offline: true, colorScheme: theme });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  const pickLayer = async txt => {
    await page.locator('[data-mobile=layers]:visible').tap();
    await page.locator('#mobileLayerList .layer-name').filter({ hasText: txt }).first().tap();
    await page.locator('#mobileLayersClose').tap();
  };
  try {
    await page.goto(url(file));
    if (prefix === 'd4m') await page.evaluate(t => window.__D4M__.setTheme(t), theme);
    if (prefix === 'd3') await page.evaluate(t => { document.documentElement.dataset.lab = t; }, theme);
    await page.waitForTimeout(350);

    // 1. Home & selected project
    await snap(page, `${prefix}-home-${theme}`);
    if (prefix === 'd4m' && theme === 'light') {
      await page.locator('.d4m-all-projects-btn').tap();
      await snap(page, 'd4m-projects-grid');
      await page.locator('.d4m-all-projects-btn').tap();
      await page.locator('[data-home-nav=export]').tap();
      await snap(page, 'd4m-home-export');
      await page.locator('[data-home-nav=settings]').tap();
      await snap(page, 'd4m-settings-lab');
      await page.locator('[data-home-nav=workspace]').tap();
    }

    // 2. Editor without selection
    await page.locator('#homeEditorBtn').tap();
    await snap(page, `${prefix}-canvas-${theme}`);

    // 3. Export & canvas settings
    await page.locator('[data-mobile=settings]:visible').tap();
    await snap(page, `${prefix}-export-${theme}`);
    await page.locator('#closePanelBtn').tap();

    // 4. Layers panel
    await page.locator('[data-mobile=layers]:visible').tap();
    await snap(page, `${prefix}-layers-${theme}`);
    await page.locator('#mobileLayerList .layer-name').filter({ hasText: 'Заголовок' }).first().tap();
    await page.locator('#mobileLayersClose').tap();

    // 5. Text selected
    await snap(page, `${prefix}-text-${theme}`);

    if (theme === 'light') {
      // 6. Typography: Font, Format, Spacing, Color, Position
      await page.locator('#mobileContext [data-mobile=font]').tap();
      await page.locator('[data-mp-action=expand]').tap();
      await snap(page, `${prefix}-font`);
      await page.locator('#mobileContext [data-mobile=format]').tap();
      await snap(page, `${prefix}-format`);
      await page.locator('#mobileContext [data-mobile=spacing]').tap();
      await snap(page, `${prefix}-spacing`);
      await page.locator('#mobileContext [data-mobile=color]').tap();
      await page.locator('[data-mp-action=expand]').tap();
      await snap(page, `${prefix}-color`);
      await page.locator('#mobileContext [data-mobile=position]').tap();
      await snap(page, `${prefix}-position`);
      if (prefix === 'd4m') {
        await page.locator('#mobilePropertyUI .mp-tabs button').filter({ hasText: 'Геометрия' }).tap();
        await snap(page, 'd4m-geometry');
      }
      await page.locator('[data-mp-action=done]').tap();

      // 7. Shape selected
      await pickLayer('Салатовая');
      await snap(page, `${prefix}-shape`);

      // 8. Crop (image) — opens Fit/Fill/Crop sheet, then tap Crop
      await pickLayer('Скульптура');
      await page.locator('#mobileContext [data-mobile=crop]').tap();
      await page.waitForTimeout(180);
      if (await page.locator('[data-mp-image-mode="crop"]').count()) {
        await page.locator('[data-mp-image-mode="crop"]').tap();
      }
      await snap(page, `${prefix}-crop`);
      if (await page.locator('#cropCancelBtn').isVisible()) await page.locator('#cropCancelBtn').tap();

      // 9. Context menu (layer action menu)
      await page.locator('[data-mobile=layers]:visible').tap();
      await page.locator('#mobileLayerList .mobile-layer-more').first().tap();
      await snap(page, `${prefix}-menu`);
      await page.locator('#mobileLayersClose').tap({ force: true }).catch(() => {});
    }
  } finally {
    await ctx.close();
  }
}

(async () => {
  const browser = await chromium.launch();
  try {
    await captureVariant(browser, 'main', 'work/stock-main.html', 'dark');
    await captureVariant(browser, 'main', 'work/stock-main.html', 'light');
    await captureVariant(browser, 'd3', '../design-3/mobile.html', 'light');
    await captureVariant(browser, 'd3', '../design-3/mobile.html', 'dark');
    await captureVariant(browser, 'd4m', 'mobile.html', 'light');
    await captureVariant(browser, 'd4m', 'mobile.html', 'dark');

    // Deep nested 105-layer stress screenshot & C8.2 vector-with-photo crop screenshot
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, offline: true });
    const page = await ctx.newPage();
    await page.goto(url('mobile.html'));
    await page.evaluate(() => window.__D4M__.setTheme('light'));
    await page.locator('#jsonInput').setInputFiles({ name: 'stress.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(buildStressPayload())) });
    await page.waitForTimeout(450);
    const sp = page.locator('[data-switch-project="lab_p"]');
    if (await sp.count()) { await sp.tap(); await page.waitForTimeout(250); }
    const sDoc = page.locator('#projectGrid .project-card').filter({ hasText: '105 слоёв' }).locator('[data-projectact=open]').first();
    if (await sDoc.count()) await sDoc.tap(); else await page.locator('[data-docid] [data-projectact=open]').first().tap();
    await page.locator('[data-mobile=layers]:visible').tap();
    // Scroll to nested group g0..g3 and dismiss transient toast so depths 0..3 are clearly visible (F-10)
    await page.evaluate(() => {
      document.getElementById('toast')?.classList.remove('show');
      const g = document.querySelector('#mobileLayerList [data-group-id="g0"]');
      if (g) g.scrollIntoView({ block: 'start' });
    });
    await snap(page, 'd4m-layers-105');

    // C8.2 vector-with-photo
    await page.locator('#mobileLayersClose').tap();
    await page.locator('#documentTabsHome').tap();
    await page.locator('#jsonInput').setInputFiles({ name: 'vp.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(buildVectorPhotoPayload())) });
    await page.waitForTimeout(450);
    const vp = page.locator('[data-switch-project="vp_p"]');
    if (await vp.count()) { await vp.tap(); await page.waitForTimeout(250); }
    const vpDoc = page.locator('#projectGrid .project-card').filter({ hasText: 'Вектор с фото' }).locator('[data-projectact=open]').first();
    if (await vpDoc.count()) await vpDoc.tap(); else await page.locator('[data-docid] [data-projectact=open]').first().tap();
    await page.locator('[data-mobile=layers]:visible').tap();
    await page.locator('#mobileLayerList .layer-name').first().tap();
    await page.locator('#mobileLayersClose').tap();
    if (await page.locator('#mobileContext [data-mobile=crop]').count()) {
      await page.locator('#mobileContext [data-mobile=crop]').tap();
      await page.waitForTimeout(180);
      if (await page.locator('[data-mp-image-mode="crop"]').count()) {
        await page.locator('[data-mp-image-mode="crop"]').tap();
      }
    }
    await page.evaluate(() => document.getElementById('toast')?.classList.remove('show'));
    await snap(page, 'd4m-vector-crop');
    await ctx.close();

    // Android UA rich-text modal screenshot
    const actx = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, offline: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
    });
    const ap = await actx.newPage();
    const cdp = await actx.newCDPSession(ap);
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
      userAgentMetadata: { brands: [{ brand: 'Google Chrome', version: '141' }], platform: 'Android', platformVersion: '', architecture: '', model: '', mobile: true },
    });
    await ap.goto(url('mobile.html'));
    await ap.evaluate(() => window.__D4M__.setTheme('light'));
    await ap.locator('#homeEditorBtn').tap();
    await ap.locator('[data-mobile=layers]:visible').tap();
    await ap.locator('#mobileLayerList .layer-name').filter({ hasText: 'Заголовок' }).first().tap();
    await ap.locator('#mobileLayersClose').tap();
    await ap.locator('#mobileContext [data-mobile=edit]').tap();
    await ap.waitForTimeout(350);
    await snap(ap, 'd4m-rich-light');
    await ap.evaluate(() => window.__D4M__.setTheme('dark'));
    await snap(ap, 'd4m-rich-dark');
    await actx.close();

    // Multi-viewport spot checks (320x640, 360x800, 412x915, 430x932)
    for (const [w, h, theme] of [[320, 640, 'light'], [360, 800, 'dark'], [412, 915, 'light'], [430, 932, 'dark']]) {
      const mctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true, offline: true, colorScheme: theme });
      const mp = await mctx.newPage();
      await mp.goto(url('mobile.html'));
      await mp.evaluate(t => window.__D4M__.setTheme(t), theme);
      await mp.locator('#homeEditorBtn').tap();
      await mp.locator('[data-mobile=layers]:visible').tap();
      await mp.locator('#mobileLayerList .layer-name').filter({ hasText: 'Заголовок' }).first().tap();
      await mp.locator('#mobileLayersClose').tap();
      await snap(mp, `d4m-${w}x${h}-${theme}`);
      await mctx.close();
    }

    console.log('Captured shots:', fs.readdirSync(shotsDir).length);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
