const { test, expect } = require('@playwright/test');
const { PNG } = require('pngjs');
const { openHome, importPayload, records, openLibraryDocument, exportPNG } = require('./helpers');
const fixture = require('./fixtures/canvas-graph.json');

const path = '/diagnostics/mobile-rich-text/';
const body = page => page.locator('#source');
const card = page => page.locator('#card');
const phase = (page, value) => expect(page.locator('main')).toHaveAttribute('data-phase', value);
const mode = (page, value) => expect(page.locator('main')).toHaveAttribute('data-mode', value);
const pixels = page => card(page).evaluate(canvas => canvas.toDataURL());
const value = page => body(page).evaluate(host => [...host.children].map(node => node.textContent).join('\n'));
const idle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function open(page) {
 await page.goto(path);
 await expect(body(page)).toBeHidden();
 await page.locator('#start').click();
 await expect(body(page)).toBeFocused();
 await idle(page);
}

async function select(page, anchor, focus = anchor) {
 await body(page).evaluate((host, [anchor, focus]) => {
  function locate(offset) {
   for (const paragraph of host.children) {
    if (offset > paragraph.textContent.length) {
     offset -= paragraph.textContent.length + 1;
     continue;
    }
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
     const node = walker.currentNode;
     if (offset <= node.length) return [node, offset];
     offset -= node.length;
    }
    return [paragraph, 0];
   }
   throw Error('Invalid test offset');
  }
  getSelection().setBaseAndExtent(...locate(anchor), ...locate(focus));
 }, [anchor, focus]);
}

function selection(page) {
 return body(page).evaluate(host => {
  const selection = getSelection();
  function offset(node, index) {
   let start = 0;
   for (const paragraph of host.children) {
    if (paragraph.contains(node)) {
     const range = document.createRange();
     range.setStart(paragraph, 0);
     range.setEnd(node, index);
     return start + range.toString().length;
    }
    start += paragraph.textContent.length + 1;
   }
   return null;
  }
  return [offset(selection.anchorNode, selection.anchorOffset), offset(selection.focusNode, selection.focusOffset)];
 });
}

async function layer(page, name) {
 await page.locator('#layer-button').click();
 await page.getByRole('button', { name, exact: true }).click();
}

async function paste(page, text, html = '') {
 await body(page).evaluate((host, { text, html }) => {
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', text);
  if (html) clipboardData.setData('text/html', html);
  host.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
 }, { text, html });
}

async function trace(page) {
 await page.locator('#more-button').click();
 await page.getByRole('button', { name: 'Диагностика ввода' }).click();
 const events = (await page.locator('#trace-data').inputValue()).split('\n').map(line => JSON.parse(line));
 await page.locator('#trace [data-close]').click();
 return events;
}

for (const viewport of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
 test.describe(viewport.width + 'px touch', () => {
  test.use({ viewport, hasTouch: true, isMobile: true });

  test('first tap, three modes, backward selection, formatting and resized viewport', async ({ page, context }, info) => {
   await open(page);
   const compact = await page.locator('#preview').boundingBox();
   expect(compact.height).toBeLessThan(180);
   await expect(page.locator('#outline')).toBeVisible();
   expect(await body(page).locator('span').evaluateAll(nodes => nodes.map(n => [
    getComputedStyle(n).fontFamily, getComputedStyle(n).fontSize, n.style.textDecorationLine,
   ]))).toEqual(expect.arrayContaining([
    ['Georgia', '22.037px', ''], ['Arial', '17px', 'underline'], ['Arial', '17px', 'line-through'],
   ]));
   await info.attach('combined', { body: await page.screenshot(), contentType: 'image/png' });

   await select(page, 7, 0);
   const original = await pixels(page);
   await page.locator('#bold').tap();
   await expect(body(page)).toBeFocused();
   expect(await selection(page)).toEqual([7, 0]);
   // First run is initially bold. The command toggles only the selection.
   await expect(body(page).locator('span').first()).toHaveCSS('font-weight', '400');
   await expect.poll(() => pixels(page)).not.toBe(original);
   await page.locator('#color-button').tap();
   await expect(page.locator('#colors')).toBeVisible();
   await page.locator('[data-color="#a52842"]').tap();
   await expect(body(page)).toBeFocused();
   expect(await selection(page)).toEqual([7, 0]);
   await expect(body(page).locator('span').first()).toHaveCSS('color', 'rgb(165, 40, 66)');
   await page.locator('#undo').tap();
   expect(await selection(page)).toEqual([7, 0]);
   await page.locator('#redo').tap();
   expect(await selection(page)).toEqual([7, 0]);
   await page.locator('#toggle').tap();
   await mode(page, 'text');
   await expect(card(page)).toBeHidden();
   await expect(body(page)).toBeFocused();
   await info.attach('text-only', { body: await page.screenshot(), contentType: 'image/png' });

   // CDP resize stands in for the keyboard viewport. The first touch must
   // activate the button even when blur immediately starts another resize.
   const cdp = await context.newCDPSession(page);
   const keyboardHeight = Math.round(viewport.height * .61);
   await page.evaluate(keyboardHeight => {
    const viewport = window.visualViewport;
    const fullHeight = viewport.height;
    let visibleHeight = keyboardHeight;
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => visibleHeight });
    viewport.dispatchEvent(new Event('resize'));
    document.getElementById('source').addEventListener('blur', () => {
     visibleHeight = fullHeight;
     viewport.dispatchEvent(new Event('resize'));
    }, { once: true });
    window.handoff = [];
    for (const type of ['pointerdown', 'pointerup', 'click', 'blur']) {
     document.addEventListener(type, event => {
      if (event.target.closest('#source,#full')) window.handoff.push(type);
     }, true);
    }
   }, keyboardHeight);
   expect((await body(page).boundingBox()).height).toBeGreaterThan(220);
   await page.locator('#restore-preview').tap();
   await mode(page, 'combined');
   await expect(body(page)).toBeFocused();
   const full = await page.locator('#full').boundingBox();
   const touchPoints = [{ x: full.x + full.width / 2, y: full.y + full.height / 2 }];
   await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
   await expect(body(page)).toBeFocused();
   await mode(page, 'combined');
   await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
   await mode(page, 'full');
   expect(await page.evaluate(() => window.handoff)).toEqual(['pointerdown', 'pointerup', 'click', 'blur']);
   await expect(page.locator('#back')).toBeFocused();
   await page.evaluate(() => {
    delete window.visualViewport.height;
    window.visualViewport.dispatchEvent(new Event('resize'));
   });
   // The restored viewport updates the camera via ResizeObserver. Keep the
   // original size requirement and verify the full-card fit after it settles.
   await expect.poll(async () => (await card(page).boundingBox()).height).toBeGreaterThan(compact.height * 2);
   await expect.poll(() => card(page).evaluate(canvas => {
    const viewport = document.getElementById('preview-viewport').getBoundingClientRect();
    const actual = canvas.getBoundingClientRect();
    const scale = Math.min(Math.max(1, viewport.width - 12) / canvas.width, Math.max(1, viewport.height - 12) / canvas.height);
    return Math.max(Math.abs(actual.width - canvas.width * scale), Math.abs(actual.height - canvas.height * scale),
     Math.abs(actual.left + actual.width / 2 - viewport.left - viewport.width / 2),
     Math.abs(actual.top + actual.height / 2 - viewport.top - viewport.height / 2));
   })).toBeLessThan(1);
   await info.attach('full-card', { body: await page.screenshot(), contentType: 'image/png' });

   await page.evaluate(() => history.back());
   await mode(page, 'combined');
   expect(await selection(page)).toEqual([7, 0]);
   await expect(body(page)).toBeFocused();
   await page.keyboard.insertText('Кириллица');
   expect(await value(page)).toMatch(/^Кириллица/);
   await expect(body(page).locator('span').first()).toHaveCSS('color', 'rgb(165, 40, 66)');
   await select(page, 0, 7);
   await page.locator('#full').tap();
   await page.locator('#back').tap();
   expect(await selection(page)).toEqual([0, 7]);
   await page.setViewportSize({ width: viewport.width, height: keyboardHeight });
   // setViewportSize can resolve before the lab's visualViewport resize
   // handler updates --view-height and data-short. Verify the resulting
   // layout, not the transient frame that still uses the previous height.
   // At 360px the simulated keyboard leaves 390px (short layout);
   // at 390px it leaves 515px (regular layout). Both must settle.
   await expect.poll(() => page.locator('#lab').evaluate((lab, height) => ({
    heightMatches: Math.abs(parseFloat(lab.style.getPropertyValue('--view-height')) - height) < 1,
    short: lab.hasAttribute('data-short'),
   }), keyboardHeight)).toEqual({ heightMatches: true, short: keyboardHeight < 460 });
   await expect.poll(async () => (await body(page).boundingBox()).height).toBeGreaterThan(145);
   const editorHeight = (await body(page).boundingBox()).height;
   expect(editorHeight).toBeGreaterThan(145);
   const preview = await page.locator('#preview').boundingBox();
   expect(preview.height).toBeLessThan(keyboardHeight * .4);
   const buttons = await page.locator('#preview-controls button').evaluateAll(nodes => nodes.map(node => {
    const { top, bottom, width, height } = node.getBoundingClientRect();
    return { top, bottom, width, height };
   }));
   for (const [index, button] of buttons.entries()) {
    expect(button.width).toBeGreaterThanOrEqual(36);
    expect(button.height).toBeGreaterThanOrEqual(31);
    expect(button.bottom).toBeLessThanOrEqual(preview.y + preview.height);
    if (index) expect(button.top).toBeGreaterThanOrEqual(buttons[index - 1].bottom);
   }
   expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
   await info.attach('combined-keyboard-viewport', { body: await page.screenshot(), contentType: 'image/png' });
   await select(page, 7, 0);
   for (const activeMode of ['combined', 'text']) {
    await mode(page, activeMode);
    await page.locator('#clipboard-button').tap();
    await expect(page.locator('#clipboard')).toBeVisible();
    await expect(body(page)).toBeFocused();
    expect(await selection(page)).toEqual([7, 0]);
    for (const button of await page.locator('#clipboard button').all()) {
     const hit = await button.boundingBox();
     expect(hit.width).toBeGreaterThanOrEqual(44);
     expect(hit.height).toBeGreaterThanOrEqual(44);
     expect(hit.x + hit.width).toBeLessThanOrEqual(viewport.width);
    }
    await page.locator('#clipboard-button').tap();
    await expect(page.locator('#clipboard')).toBeHidden();
    if (activeMode === 'combined') await page.locator('#toggle').tap();
   }
   await page.locator('#restore-preview').tap();
   await expect(body(page)).toBeFocused();
   await expect(body(page)).toBeFocused();
   console.log('M2.1 viewport', viewport.width, 'compact preview', compact.height, 'editor at keyboard-sized viewport', editorHeight);
  });
 });
}

test('preview camera fits layers, anchors pinch, pans and survives edits and view changes', async ({ browser }) => {
 const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
 try {
  const page = await context.newPage();
  await open(page);
  const clip = page.locator('#preview-viewport');
  const camera = () => page.locator('#artboard').evaluate(el => {
   const { a, e, f } = new DOMMatrix(getComputedStyle(el).transform);
   return [a, e, f];
  });
  const selectedInView = async () => {
   const box = await clip.boundingBox(), outline = await page.locator('#outline').boundingBox();
   expect(outline.x).toBeGreaterThanOrEqual(box.x);
   expect(outline.x + outline.width).toBeLessThanOrEqual(box.x + box.width);
   expect(outline.y).toBeGreaterThanOrEqual(box.y);
   expect(outline.y + outline.height).toBeLessThanOrEqual(box.y + box.height);
  };
  await selectedInView();
  const fitted = await camera();
  await page.locator('#zoom-in').tap();
  expect((await camera())[0]).toBeGreaterThan(fitted[0]);
  await page.locator('#zoom-out').tap();
  expect((await camera())[0]).toBeCloseTo(fitted[0], 4);
  await expect(body(page)).toBeFocused();
  const box = await clip.boundingBox();
  const cdp = await context.newCDPSession(page);
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
  const gesture = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const touch = (id, x, y) => ({ id, x, y });
  const before = await camera();
  await gesture('touchStart', [touch(1, x - 27, y), touch(2, x + 27, y)]);
  await gesture('touchMove', [touch(1, x - 54, y), touch(2, x + 54, y)]);
  await gesture('touchEnd', []);
  const pinched = await camera();
  expect(pinched[0]).toBeCloseTo(before[0] * 2, 4);
  const imageX = ([scale, dx]) => (x - box.x - dx) / scale;
  expect(imageX(pinched)).toBeCloseTo(imageX(before), 2);
  const imageY = ([scale, , dy]) => (y - box.y - dy) / scale;
  expect(imageY(pinched)).toBeCloseTo(imageY(before), 2);
  await gesture('touchStart', [touch(1, x, y)]);
  await gesture('touchMove', [touch(1, x + 27, y + 24)]);
  await gesture('touchEnd', []);
  const moved = await camera();
  expect(moved[0]).toBe(pinched[0]);
  expect(moved[2] - pinched[2]).toBeCloseTo(24, 2);
  await expect(body(page)).toBeFocused();

  await select(page, 7, 0);
  await page.locator('#bold').click();
  await expect(body(page).locator('span').first()).toHaveCSS('font-weight', '400');
  await page.keyboard.insertText('Кириллица');
  await idle(page);
  await page.locator('#undo').click();
  await page.locator('#redo').click();
  expect(await camera()).toEqual(moved);
  await page.locator('#toggle').click();
  await expect(card(page)).toBeHidden();
  await page.locator('#restore-preview').click();
  expect(await camera()).toEqual(moved);
  await select(page, 7, 0);
  await page.locator('#full').click();
  expect((await camera())[0]).toBeLessThan(moved[0]);
  await page.locator('#back').click();
  expect(await selection(page)).toEqual([7, 0]);
  expect(await camera()).toEqual(moved);
  await page.setViewportSize({ width: 360, height: 390 });
  await idle(page);
  expect((await camera())[0]).toBe(moved[0]);
  await page.setViewportSize({ width: 390, height: 844 });
  await idle(page);
  expect(await camera()).toEqual(moved);

  await layer(page, 'Пустые абзацы');
  expect((await camera())[0]).toBeGreaterThan(moved[0]);
  await selectedInView();
  await layer(page, 'Основной текст');
  expect(await camera()).toEqual(fitted);
 } finally {
  await context.close();
 }
});

async function clipboard(page, action) {
 await page.locator('#clipboard-button').click();
 await page.locator(`[data-clipboard="${action}"]`).click();
}
async function setBackground(page, background) {
 await page.locator('#more-button').click();
 await page.locator(`[data-source-background="${background}"]`).click();
}

test('copy and cut use the real system clipboard and canonical LF, with one Undo for cut', async ({ page }) => {
 await open(page);
 await layer(page, 'Пустые абзацы');
 const original = 'А\n\nБ\n', before = await pixels(page);
 await clipboard(page, 'select-all');
 expect(await selection(page)).toEqual([0, original.length]);
 await select(page, original.length, 0);
 await clipboard(page, 'copy');
 await expect(page.locator('#clipboard-feedback')).toHaveText('Скопировано');
 expect(await selection(page)).toEqual([original.length, 0]);
 expect(await value(page)).toBe(original);
 expect(await pixels(page)).toBe(before);
 await expect(page.locator('#undo')).toBeDisabled();
 await select(page, original.length);
 await page.keyboard.press('Control+v');
 expect(await value(page)).toBe(original + original);
 await page.keyboard.press('Control+z');

 await select(page, 4, 1);
 await clipboard(page, 'cut');
 await expect(page.locator('#clipboard-feedback')).toHaveText('Вырезано');
 expect(await value(page)).toBe('А\n');
 await page.keyboard.press('Control+z');
 expect(await value(page)).toBe(original);
 expect(await selection(page)).toEqual([4, 1]);
 await page.keyboard.press('Control+Shift+z');
 expect(await value(page)).toBe('А\n');
 await page.keyboard.press('Control+v');
 expect(await value(page)).toBe(original);
 // A browser exposing no Clipboard API can still service a trusted copy.
 await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
 await select(page, 1, 0);
 await clipboard(page, 'copy');
 await expect(page.locator('#clipboard-feedback')).toHaveText('Скопировано');
 await select(page, original.length);
 await page.keyboard.press('Control+v');
 expect(await value(page)).toBe(original + 'А');
});

test('clipboard reads paste plain text at caret and over a range with inherited runs', async ({ page }) => {
 await open(page);
 const original = await value(page);
 await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
  configurable: true, value: { readText: async () => '👩‍💻\r\n\r\né' },
 }));
 const text = '👩‍💻\n\né';
 await select(page, 7, 0);
 await clipboard(page, 'paste');
 await expect.poll(() => value(page)).toBe(text + original.slice(7));
 await expect(body(page).locator('span').first()).toHaveCSS('font-family', 'Georgia');
 expect(await selection(page)).toEqual([text.length, text.length]);
 await page.keyboard.press('Control+z');
 expect(await value(page)).toBe(original);
 expect(await selection(page)).toEqual([7, 0]);
 await select(page, 1);
 await clipboard(page, 'paste');
 await expect.poll(() => value(page)).toBe(original.slice(0, 1) + text + original.slice(1));
 await page.keyboard.press('Control+z');
 expect(await value(page)).toBe(original);
});

test('denied and stale clipboard commands retain confirmed text', async ({ page }) => {
 await open(page);
 const original = await value(page);
 await page.evaluate(() => {
  const denied = () => Promise.reject(new DOMException('Denied', 'NotAllowedError'));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: denied, writeText: denied } });
 });
 await select(page, 7, 0);
 await clipboard(page, 'cut');
 await expect(page.locator('#clipboard-feedback')).toContainText('Буфер недоступен');
 expect(await value(page)).toBe(original);
 expect(await selection(page)).toEqual([7, 0]);
 await clipboard(page, 'paste');
 await expect(page.locator('#clipboard-feedback')).toContainText('Вставьте через системное меню');
 expect(await value(page)).toBe(original);
 await expect(page.locator('#undo')).toBeDisabled();

 await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
  configurable: true, value: {
   readText: () => new Promise(resolve => { window.finishRead = resolve; }),
   writeText: () => new Promise(resolve => { window.finishWrite = resolve; }),
  },
 }));
 await clipboard(page, 'cut');
 await expect.poll(() => page.evaluate(() => typeof window.finishWrite)).toBe('function');
 // Change and undo restore the same text and range, with a different revision.
 await select(page, 0);
 await page.keyboard.insertText('Ввод');
 await page.keyboard.press('Control+z');
 await select(page, 7, 0);
 await page.evaluate(() => window.finishWrite());
 await expect(page.locator('#clipboard-feedback')).toContainText('Диапазон изменился');
 expect(await value(page)).toBe(original);

 await clipboard(page, 'paste');
 await expect.poll(() => page.evaluate(() => typeof window.finishRead)).toBe('function');
 await select(page, 12);
 await page.evaluate(() => { window.finishRead('Чужая позиция'); delete window.finishRead; });
 await expect(page.locator('#clipboard-feedback')).toContainText('Позиция ввода изменилась');
 expect(await value(page)).toBe(original);

 await clipboard(page, 'paste');
 await expect.poll(() => page.evaluate(() => typeof window.finishRead)).toBe('function');
 await layer(page, 'Пустые абзацы');
 await page.evaluate(() => window.finishRead('Чужой слой'));
 await idle(page);
 expect(await value(page)).toBe('А\n\nБ\n');
 await layer(page, 'Основной текст');
 expect(await value(page)).toBe(original);
});

test('native menu DOM event stays intact and a local cancellation preserves the range', async ({ page }) => {
 await open(page);
 await select(page, 7, 0);
 const [normal, cancelled] = await body(page).evaluate(host => {
  const dispatch = () => host.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  const normal = dispatch();
  host.addEventListener('contextmenu', event => event.preventDefault(), { once: true });
  return [normal, dispatch()];
 });
 expect([normal, cancelled]).toEqual([true, false]);
 expect(await selection(page)).toEqual([7, 0]);
 await expect(body(page)).toBeFocused();
});

test('background scores effective black, white and colored ink with mixed runs', async () => {
 const { chooseSourceBackground } = await import('../src/editor/mobile-rich-text/source-background.mjs');
 for (const [textColor, theme] of [['#fff', 'dark'], ['#000000', 'light'], ['#f4d45a', 'dark'], ['#442283', 'light']]) {
  expect(chooseSourceBackground({ text: 'Текст', textColor })).toBe(theme);
 }
 const blackOnWhite = { text: 'ABC DEF', textColor: '#ffffff', textRuns: [{ start: 0, end: 3, style: { textColor: '#000000' } }] };
 expect(chooseSourceBackground(blackOnWhite, 'dark')).toBe('dark');
 expect(chooseSourceBackground(blackOnWhite, 'light')).toBe('light');
 expect(chooseSourceBackground({ ...blackOnWhite, text: 'ABC D текст' })).toBe('dark');
 expect(chooseSourceBackground({ ...blackOnWhite, text: '' })).toBe('dark');
});

test('auto and manual backgrounds preserve native nodes, selection, history and pixels', async ({ page, context }, info) => {
 await page.setViewportSize({ width: 390, height: 844 });
 await open(page);
 await expect(body(page)).toHaveAttribute('data-background', 'light');
 await expect(body(page)).toHaveCSS('background-color', 'rgb(250, 247, 240)');
 const lightCaret = await body(page).evaluate(host => getComputedStyle(host).caretColor);
 await info.attach('dark-ink', { body: await page.screenshot(), contentType: 'image/png' });
 await layer(page, 'Заголовок');
 await expect(body(page)).toHaveAttribute('data-background', 'dark');
 await expect(body(page).locator('span').first()).toHaveCSS('color', 'rgb(255, 255, 255)');
 await expect(body(page)).toHaveCSS('background-color', 'rgb(32, 29, 38)');
 expect(await body(page).evaluate(host => getComputedStyle(host).caretColor)).not.toBe(lightCaret);
 await info.attach('light-ink', { body: await page.screenshot(), contentType: 'image/png' });

 const before = await pixels(page);
 await select(page, 5, 0);
 await page.evaluate(() => { window.beforeBackground = getSelection().anchorNode; });
 await setBackground(page, 'light');
 await expect(body(page)).toHaveAttribute('data-background', 'light');
 expect(await selection(page)).toEqual([5, 0]);
 expect(await page.evaluate(() => getSelection().anchorNode === window.beforeBackground)).toBe(true);
 expect(await pixels(page)).toBe(before);
 await expect(page.locator('#undo')).toBeDisabled();
 await page.locator('#full').click();
 await page.locator('#back').click();
 await expect(body(page)).toHaveAttribute('data-background', 'light');
 await setBackground(page, 'auto');
 await expect(body(page)).toHaveAttribute('data-background', 'dark');
 await clipboard(page, 'select-all');
 await page.locator('#color-button').click();
 await page.locator('[data-color="#1b1624"]').click();
 await expect(body(page)).toHaveAttribute('data-background', 'light');

 await setBackground(page, 'dark');
 await page.locator('#more-button').click();
 await select(page, 2);
 const cdp = await context.newCDPSession(page);
 await cdp.send('Input.imeSetComposition', { text: 'я', selectionStart: 1, selectionEnd: 1 });
 await phase(page, 'composing');
 await expect(page.locator('#clipboard-button')).toBeDisabled();
 await page.evaluate(() => { window.beforeBackground = getSelection().anchorNode; });
 await page.locator('[data-source-background="light"]').click();
 await phase(page, 'composing');
 await expect(body(page)).toHaveAttribute('data-background', 'light');
 expect(await page.evaluate(() => getSelection().anchorNode === window.beforeBackground)).toBe(true);
 await cdp.send('Input.insertText', { text: 'я' });
 await phase(page, 'confirmed');
 await expect(body(page)).toHaveAttribute('data-background', 'light');
 await layer(page, 'Пустые абзацы');
 await expect(body(page)).toHaveAttribute('data-background', 'light');
 await setBackground(page, 'dark');
 const darkSelection = await body(page).evaluate(host => getComputedStyle(host, '::selection').backgroundColor);
 await clipboard(page, 'select-all');
 await page.keyboard.press('Backspace');
 expect(await value(page)).toBe('');
 await expect(body(page).locator('br')).toHaveCount(1);
 await expect(body(page)).toBeFocused();
 await expect(body(page)).toHaveAttribute('data-background', 'dark');
 expect(darkSelection).toBe('rgb(102, 74, 148)');
 await page.keyboard.insertText('Текст');
 await expect(body(page)).toHaveAttribute('data-background', 'dark');
 await setBackground(page, 'auto');
 await expect(body(page)).toHaveAttribute('data-background', 'light');
});

test('structural LF, CDP IME in empty and trailing paragraphs, Enter, Backspace, selection and paste', async ({ page, context }) => {
 await open(page);
 await layer(page, 'Пустые абзацы');
 const initial = 'А\n\nБ\n';
 expect(await value(page)).toBe(initial);
 const empty = body(page).locator(':scope > div').nth(1);
 expect(await empty.evaluate(el => [...el.childNodes].map(n => n.nodeName))).toEqual(['BR']);
 const box = await empty.boundingBox();
 await page.mouse.click(box.x + 3, box.y + box.height / 2);
 expect(await selection(page)).toEqual([2, 2]);
 const cdp = await context.newCDPSession(page);
 const before = await pixels(page);
 await cdp.send('Input.imeSetComposition', { text: 'е', selectionStart: 1, selectionEnd: 1 });
 await phase(page, 'composing');
 await page.evaluate(() => { window.composingNode = getSelection().anchorNode; });
 await cdp.send('Input.imeSetComposition', { text: 'ё', selectionStart: 1, selectionEnd: 1 });
 expect(await page.evaluate(() => getSelection().anchorNode === window.composingNode)).toBe(true);
 expect(await value(page)).toBe('А\nё\nБ\n');
 expect(await pixels(page)).toBe(before);
 await cdp.send('Input.insertText', { text: 'ё' });
 await phase(page, 'confirmed');
 expect(await selection(page)).toEqual([3, 3]);
 await expect.poll(() => pixels(page)).not.toBe(before);
 await page.locator('#undo').click();
 expect(await value(page)).toBe(initial);
 expect(await selection(page)).toEqual([2, 2]);
 await page.locator('#redo').click();
 expect(await value(page)).toBe('А\nё\nБ\n');

 await select(page, 2);
 await page.keyboard.press('Backspace');
 expect(await value(page)).toBe('Аё\nБ\n');
 await page.keyboard.press('Enter');
 expect(await value(page)).toBe('А\nё\nБ\n');
 await select(page, 6);
 await cdp.send('Input.imeSetComposition', { text: 'ю', selectionStart: 1, selectionEnd: 1 });
 await cdp.send('Input.insertText', { text: 'ю' });
 await phase(page, 'confirmed');
 expect(await value(page)).toBe('А\nё\nБ\nю');

 await select(page, 4, 1);
 expect(await selection(page)).toEqual([4, 1]);
 await paste(page, '\r\n👩‍💻\r\né\r', '<img src="/index.html" onerror="alert(1)">');
 expect(await value(page)).toBe('А\n👩‍💻\né\nБ\nю');
 await expect(body(page).locator('img')).toHaveCount(0);
 await page.keyboard.press('Control+z');
 expect(await value(page)).toBe('А\nё\nБ\nю');
 expect(await selection(page)).toEqual([4, 1]);
 await page.keyboard.press('Control+Shift+z');
 expect(await value(page)).toBe('А\n👩‍💻\né\nБ\nю');
 await select(page, 7);
 await page.keyboard.press('Backspace');
 expect(await value(page)).toBe('А\n\né\nБ\nю');
 await select(page, 5);
 await page.keyboard.press('Backspace');
 expect(await value(page)).toBe('А\n\n\nБ\nю');
});

test('native commit, cancel, preview during IME and Done with a pending draft', async ({ page, context }) => {
 await open(page);
 await select(page, 7, 0);
 const start = await value(page), before = await pixels(page);
 const cdp = await context.newCDPSession(page);
 const composing = 'Тест 👩‍💻 е́';
 await cdp.send('Input.imeSetComposition', { text: composing, selectionStart: composing.length, selectionEnd: composing.length });
 await phase(page, 'composing');
 await page.evaluate(() => { window.composingNode = getSelection().anchorNode; });
 await page.locator('#zoom-in').click();
 await phase(page, 'composing');
 await expect(body(page)).toBeFocused();
 expect(await page.evaluate(() => getSelection().anchorNode === window.composingNode)).toBe(true);
 await page.locator('#full').click();
 await mode(page, 'full');
 await expect(body(page)).toBeFocused();
 expect(await pixels(page)).toBe(before);
 expect(await page.evaluate(() => getSelection().anchorNode === window.composingNode)).toBe(true);
 await cdp.send('Input.insertText', { text: composing });
 await phase(page, 'confirmed');
 await expect(page.locator('#back')).toBeFocused();
 await expect.poll(() => pixels(page)).not.toBe(before);
 await page.locator('#back').click();
 expect(await value(page)).toBe(composing + start.slice(7));
 expect(await selection(page)).toEqual([composing.length, composing.length]);
 await page.locator('#undo').click();
 expect(await value(page)).toBe(start);
 expect(await selection(page)).toEqual([7, 0]);
 await page.locator('#redo').click();

 const confirmed = await value(page);
 await cdp.send('Input.imeSetComposition', { text: 'отмена', selectionStart: 6, selectionEnd: 6 });
 await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
 await phase(page, 'confirmed');
 expect(await value(page)).toBe(confirmed);

 const confirmedCanvas = await pixels(page);
 await cdp.send('Input.imeSetComposition', { text: 'черновик', selectionStart: 8, selectionEnd: 8 });
 await phase(page, 'composing');
 await page.locator('#done').click();
 await mode(page, 'done');
 await expect(body(page)).toBeEmpty();
 expect(await pixels(page)).toBe(confirmedCanvas);
 await page.locator('#back').click();
 expect(await value(page)).toBe(confirmed);
 await page.locator('#undo').click();
 expect(await value(page)).toBe(start);
});

test('ambiguous cross-paragraph composition recovers without losing separators', async ({ page, context }) => {
 await open(page);
 await layer(page, 'Пустые абзацы');
 await select(page, 4, 1);
 const before = await pixels(page);
 const cdp = await context.newCDPSession(page);
 await cdp.send('Input.imeSetComposition', { text: 'ё', selectionStart: 1, selectionEnd: 1 });
 await phase(page, 'composing');
 await cdp.send('Input.insertText', { text: 'ё' });
 await phase(page, 'recovery');
 expect(await pixels(page)).toBe(before);
 await page.getByRole('button', { name: 'Восстановить' }).click();
 expect(await value(page)).toBe('А\n\nБ\n');
 expect(await selection(page)).toEqual([4, 1]);
 await expect(page.locator('#undo')).toBeDisabled();
 await page.keyboard.insertText('ё');
 expect(await value(page)).toBe('Аё\n');
 await page.keyboard.press('Control+z');
 expect(await value(page)).toBe('А\n\nБ\n');
});

test('explicit replacement and fail-closed native transactions', async ({ page }) => {
 await open(page);
 await select(page, 7, 0);
 const start = await value(page);
 await body(page).evaluate(host => {
  const node = host.querySelector('span').firstChild;
  const event = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertReplacementText', data: 'Авто' });
  event.getTargetRanges = () => [new StaticRange({startContainer: node, startOffset: 0, endContainer: node, endOffset: 7})];
  host.dispatchEvent(event);
 });
 expect(await value(page)).toBe('Авто' + start.slice(7));
 await phase(page, 'confirmed');
 await idle(page);
 await body(page).evaluate(host => {
  const event = new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: '!' });
  host.dispatchEvent(event);
  const sel = getSelection(), node = sel.anchorNode, off = sel.anchorOffset;
  node.insertData(off, '!');
  sel.collapse(node, off + 1);
  host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '!' }));
 });
 await phase(page, 'confirmed');
 const confirmed = await value(page);
 expect(confirmed).toBe('Авто!' + start.slice(7));
 await idle(page);
 const before = await pixels(page);

 await body(page).evaluate(host => {
  host.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  host.children[1].remove();
  host.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'разметка' }));
 });
 await phase(page, 'recovery');
 expect(await pixels(page)).toBe(before);
 await page.getByRole('button', { name: 'Восстановить' }).click();
 await phase(page, 'confirmed');
 expect(await value(page)).toBe(confirmed);
 await body(page).evaluate(host => {
  host.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertReplacementText', data: 'неоднозначно' }));
 });
 await phase(page, 'recovery');
 expect(await pixels(page)).toBe(before);
 await page.locator('#done').click();
 await mode(page, 'done');
 await page.locator('#back').click();
 expect(await value(page)).toBe(confirmed);
 await idle(page);
 const events = await trace(page);
 expect(events.filter(x => x.event === 'preview')).toHaveLength(4); // Open, two commits, reopen.
 expect(events.at(-1).history).toBe(2);
 expect(JSON.stringify(events)).not.toMatch(/разметка|Авто|неоднозначно/);
});

test('long text, soft wrap, saved scroll and resize-safe history', async ({ page }, info) => {
 await page.setViewportSize({ width: 360, height: 410 });
 await open(page);
 const suffix = (await value(page)).slice(19);
 const long = 'Длинная строка для естественного переноса и проверки переполнения. '.repeat(97);
 await select(page, 19, 0);
 await paste(page, long);
 expect(await value(page)).toBe(long + suffix);
 const native = await body(page).evaluate(host => {
  const range = document.createRange();
  range.selectNodeContents(host.firstElementChild);
  return { rows: range.getClientRects().length, height: host.scrollHeight, client: host.clientHeight };
 });
 expect(native.rows).toBeGreaterThan(20);
 expect(native.height).toBeGreaterThan(native.client);
 await select(page, 5030, 5000);
 const scroll = await body(page).evaluate(host => { host.scrollTop = 800; return host.scrollTop; });
 await page.locator('#full').click();
 await page.locator('#back').click();
 expect(await selection(page)).toEqual([5030, 5000]);
 expect(await body(page).evaluate(host => host.scrollTop)).toBe(scroll);

 // One frame per confirmed change, with timing recorded once the painter returns.
 const samples = [];
 for (const size of ['long', 'body']) {
  if (size === 'body') {
   await select(page, long.length, 0);
   await paste(page, 'Музыка после заката');
   await idle(page);
  }
  await select(page, 2);
  for (let i = 0; i < 12; i++) {
   await page.keyboard.insertText(String(i % 10));
   await idle(page);
  }
  const times = (await trace(page)).filter(e => e.event === 'preview').slice(-12);
  for (const timer of ['paintMs', 'queuedToPaintMs']) {
   const sorted = times.map(x => x[timer]).sort((a, b) => a - b);
   expect(sorted).toHaveLength(12);
   samples.push({ size, timer, p50: (sorted[5] + sorted[6]) / 2, p95: sorted[11] });
  }
 }
 console.log('M2.1 preview timing', JSON.stringify(samples));
 await info.attach('timings.json', { body: JSON.stringify(samples), contentType: 'application/json' });
});

test('published response isolates origin, network, clipboard trace and service worker cache', async ({ page }) => {
 const requests = [];
 page.on('request', request => requests.push(new URL(request.url()).pathname));
 const response = await page.goto(path);
 expect(response.headers()['content-security-policy']).toContain('sandbox allow-scripts');
 expect(response.headers()['cache-control']).toBe('no-store');
 expect(response.headers()['x-robots-tag']).toBe('noindex, nofollow');
 expect(await page.evaluate(async () => {
  const result = { origin: self.origin };
  for (const [name, probe] of Object.entries({
   idb: () => indexedDB.databases(),
   local: () => localStorage.length,
   cache: () => caches.keys(),
   worker: () => navigator.serviceWorker.getRegistrations(),
   app: () => fetch('/index.html'),
  })) {
   try { await probe(); result[name] = 'allowed'; }
   catch { result[name] = 'blocked'; }
  }
  return result;
 })).toEqual({ origin: 'null', idb: 'blocked', local: 'blocked', cache: 'blocked', worker: 'blocked', app: 'blocked' });
 await page.locator('#start').click();
 await page.keyboard.insertText('СЕКРЕТНЫЙ-МАРКЕР');
 await page.locator('#more-button').click();
 await page.getByRole('button', { name: 'Диагностика ввода' }).click();
 await page.locator('#copy').click();
 await expect(page.locator('#copy-status')).toHaveText('Скопировано');
 await expect(page.locator('#trace-data')).not.toHaveValue(/СЕКРЕТНЫЙ-МАРКЕР/);
 expect(requests).toEqual([path]);
 await page.reload();
 await expect(body(page)).toBeHidden();
 await page.locator('#start').click();
 expect(await value(page)).not.toContain('СЕКРЕТНЫЙ-МАРКЕР');
});

test('prototype Canvas pixels use the shipping PNG contract before and after edits', async ({ page, context }) => {
 const { createCard } = await import('../src/diagnostics/m21/card.mjs');
 const { applyTextStyle, replaceText } = await import('../src/model/rich-text.mjs');
 const model = createCard();
 await open(page);
 const prototypeOriginal = await pixels(page);
 await select(page, 19, 0);
 await page.locator('#bold').click();
 await page.locator('#color-button').click();
 await page.locator('[data-color="#a52842"]').click();
 await select(page, 21);
 await page.keyboard.insertText('Вставка');
 await idle(page);
 const prototypeEdited = await pixels(page);

 const doc = structuredClone(fixture.documents[0]);
 Object.assign(doc, { width: model.width, height: model.height, background: model.background, groups: [], rulers: [] });
 const app = await context.newPage();
 async function shippingPNG(elements, suffix) {
  const payload = structuredClone(fixture);
  payload.documents = [{ ...doc, id: doc.id + suffix, title: 'Афиша ' + suffix, elements }];
  await openHome(app, '/');
  await importPayload(app, payload);
  await expect(app.locator('#toast')).toContainText('Импортировано проектов');
  const stored = (await records(app, 'docs')).find(document => document.title === 'Афиша ' + suffix);
  await openLibraryDocument(app, stored.id);
  return (await exportPNG(app, model.width, model.height)).image;
 }
 const source = model.layers.map(layer => layer.value);
 const original = await shippingPNG(source, 'original');
 const edited = source.map(element => {
  if (element.id !== 'body') return element;
  const bold = applyTextStyle(element, 0, 19, { fontWeight: '400', bold: null }, { preserveOverrides: true });
  const color = applyTextStyle(bold, 0, 19, { textColor: '#a52842' }, { preserveOverrides: true });
  return replaceText(color, 21, 21, 'Вставка');
 });
 const changed = await shippingPNG(edited, 'edited');
 for (const [name, dataUrl, png] of [['original', prototypeOriginal, original], ['edited', prototypeEdited, changed]]) {
  const actual = PNG.sync.read(Buffer.from(dataUrl.split(',')[1], 'base64'));
  expect([actual.width, actual.height]).toEqual([png.width, png.height]);
  let max = 0;
  for (let i = 0; i < png.data.length; i++) max = Math.max(max, Math.abs(actual.data[i] - png.data[i]));
  console.log('M2.1 Canvas/PNG max channel delta', name, max);
  expect(max).toBeLessThanOrEqual(1);
 }
 await app.close();
});
