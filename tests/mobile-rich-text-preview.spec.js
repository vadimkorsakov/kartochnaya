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
   await page.evaluate(() => { delete window.visualViewport.height; });
   expect((await card(page).boundingBox()).height).toBeGreaterThan(compact.height * 2);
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
