const {test, expect, openHome, createDocument, importPayload} = require('./helpers');

async function series(page, sizes, activeSlideIndex, type = 'card') {
  const title = 'Fit ' + sizes.length;
  const slides = sizes.map(([width, height], i) => ({
    id: 'slide-' + i, width, height, background: '#ffffff', elements: [], groups: [],
  }));
  const home = await page.locator('#homeScreen').isVisible();
  await importPayload(page, {...slides[activeSlideIndex], id: 'fit', title, type, slides, activeSlideIndex});
  if (home) await page.locator('[data-docid]').filter({hasText:title}).locator('[data-projectact=open]').click();
  await expect(page.locator('#seriesSidebarCount')).toHaveText(String(sizes.length));
  await expect(page.locator('.series-active-label')).toHaveText('Холст ' + (activeSlideIndex + 1));
}

// Read the rendered caption, scrollbar and overlays independently of editor state.
async function assertFit(page, width, height) {
  let box;
  await expect.poll(async () => {
    const g = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector)?.getBoundingClientRect();
      const stage = document.querySelector('#stageScroller'), s = stage.getBoundingClientRect();
      const b = rect('#canvas'), dock = rect('.floating-docks'), label = rect('.series-active-label');
      const mobile = innerWidth <= 760;
      const top = s.top + rect('#rulerTop').height + 8 + (label ? b.top - label.top : 0);
      const bottom = Math.min(s.top + stage.clientHeight, dock.height ? dock.top : Infinity,
        rect('#rightPanel.open')?.top ?? Infinity, visualViewport.offsetTop + visualViewport.height) - (mobile ? 8 : 16);
      return {top, bottom, cx:s.left + (rect('#rulerLeft').width + stage.clientWidth)/2,
        available:stage.clientWidth - (mobile ? 16 : 68), board:b.toJSON()};
    });
    box = g.board;
    const zoom = Math.max(.04, Math.min(3, g.available/width, (g.bottom-g.top)/height));
    // Both dimensions must saturate the limiting fit ratio. Native scroll offsets
    // round to device pixels, including at fractional DPR.
    return Math.max(Math.abs(box.width-width*zoom), Math.abs(box.height-height*zoom),
      Math.abs(box.x+box.width/2-g.cx), Math.abs(box.y+box.height/2-(g.top+g.bottom)/2));
  }).toBeLessThan(1.1);
  return box;
}

test('single canvases fit at open and after resize, including the 4% floor', async ({page}) => {
  await openHome(page);
  for (const [w,h] of [[1080,1080],[1080,1350],[1920,1080],[1080,1920],[5000,5000]]) {
    await createDocument(page, 'Fit '+w+'×'+h, w, h);
    await assertFit(page,w,h);
    if (w !== 5000) await page.locator('#documentTabsHome').click();
  }
  // Moving stage controls from the top toolbar into bottom .stage-status reclaimed ~34px height;
  // use 320px so the 5000×5000 canvas genuinely exercises the 4% (200px) minimum zoom floor.
  await page.setViewportSize({width:1280,height:320});
  expect((await assertFit(page,5000,5000)).width).toBe(200);
});

test('same square in 1, 2, 6, 12 and 20 boards fits equally with the vertical tool rail', async ({page}) => {
  await openHome(page);
  let first;
  for (const n of [1,2,6,12,20]) {
    await series(page, Array(n).fill([1080,1080]), Math.floor(n/2));
    await page.locator('#fitBtn').click();
    const box = await assertFit(page,1080,1080);
    first ??= box;
    expect(box.width).toBeCloseTo(first.width, 2);
    expect(box.y).toBeCloseTo(first.y, 2);
    if (n === 1) {
      const rail = await page.locator('#desktopToolRail').boundingBox();
      const left = await page.locator('.left-panel').boundingBox();
      expect(rail.x).toBeCloseTo(left.x+left.width,1);
      expect(box.x).toBeGreaterThanOrEqual(rail.x+rail.width);
      await expect(page.locator('#desktopToolRail #dockSelect')).toBeVisible();
    }
  }
});

test.describe('large displays', () => {
  test.use({viewport:{width:2560,height:1440}, deviceScaleFactor:1.25});
  test('mixed template series fits first, middle and last without resetting manual zoom on switch', async ({page}) => {
    await openHome(page);
    const sizes = [[1080,1920],[1080,1080],[1920,1080]];
    await series(page,sizes,1,'template');
    await assertFit(page,...sizes[1]);
    for (const [index,percent] of [[0,175],[2,8],[1,125]]) {
      await page.locator('#zoomLabel').click();
      await page.locator('#zoomInput').fill(String(percent));
      await page.locator('#zoomInput').press('Enter');
      await page.locator('#seriesSidebar [data-side-slide="'+index+'"]').click();
      await expect(page.locator('#zoomLabel')).toHaveText(percent+'%');
      await page.locator('#stageScroller').evaluate(el => el.scrollBy(1800,1200));
      await page.keyboard.press('Control+Digit0');
      const first = await assertFit(page,...sizes[index]);
      await page.locator('#fitBtn').click();
      expect(await assertFit(page,...sizes[index])).toEqual(first);
    }
    await page.setViewportSize({width:3840,height:2160});
    await assertFit(page,1080,1080);
    const grip = await page.locator('#layerPanelResize').boundingBox();
    await page.mouse.move(grip.x+2,grip.y+50);
    await page.mouse.down();
    await page.mouse.move(grip.x+80,grip.y+50);
    await page.mouse.up();
    expect((await page.locator('#layerPanelResize').boundingBox()).x).toBeGreaterThan(grip.x);
    await assertFit(page,1080,1080);
  });
});

test('tab restore keeps the manually zoomed and panned series viewport', async ({page}) => {
  await openHome(page);
  await series(page,[[800,600],[900,900]],1);
  await page.locator('#zoomInBtn').click();
  await page.locator('#stageScroller').evaluate(el => el.scrollBy(240,190));
  const box = await page.locator('#canvas').boundingBox();
  await page.locator('#documentTabsHome').click();
  await createDocument(page,'Next');
  await page.locator('.document-tab').filter({hasText:'Fit 2'}).click();
  await expect.poll(() => page.locator('#canvas').boundingBox()).toEqual(box);
  await page.locator('#fitBtn').click();
  await assertFit(page,900,900);
});

for (const viewport of [{width:360,height:640},{width:390,height:844}]) {
  test.describe('mobile fit '+viewport.width, () => {
    test.use({viewport,hasTouch:true});
    test('respects the visible document sheet and fits again after close', async ({page}) => {
      await openHome(page);
      await series(page,[[800,600],[1080,1920]],1);
      await assertFit(page,1080,1920);
      await page.locator('#documentTabsMenuToggle').tap();
      await page.locator('#documentTabsMenuExport').tap();
      await expect(page.locator('#exportBtn')).toBeVisible();
      await page.locator('#fitBtn').tap();
      await assertFit(page,1080,1920);
      await page.locator('#closePanelBtn').tap();
      await page.locator('#fitBtn').tap();
      await assertFit(page,1080,1920);
    });
  });
}
