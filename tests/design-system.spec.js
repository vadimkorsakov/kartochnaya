const { test, expect, openHome, createDocument, addShape, exportedDocument, exportPNG } = require('./helpers');

const accentPairs = {
  indigo: { light: '#664dd2', dark: '#b4a4f7' },
  teal: { light: '#006d65', dark: '#7eb5b1' },
  rose: { light: '#b73559', dark: '#dc9eaf' },
  blue: { light: '#2759c6', dark: '#98afe4' },
};

function channels(hex) { return [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16)); }
function luminance(hex) { return channels(hex).map(value => { const x = value / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0); }
function contrast(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }
function softSurface(soft, surface) { const [r, g, b, alpha] = soft.match(/[\d.]+/g).map(Number), base = channels(surface); return '#' + [r, g, b].map((value, index) => Math.round(value * alpha + base[index] * (1 - alpha)).toString(16).padStart(2, '0')).join(''); }

test('UI-1 settings persist eight calibrated theme and accent pairs without changing document pixels', async ({ page }) => {
  const external = [];
  page.on('request', request => {
    if (new URL(request.url()).origin !== 'http://127.0.0.1:4173') external.push(request.url());
  });
  await openHome(page);
  await createDocument(page, 'Тема не меняет документ');
  await addShape(page);
  const original = await exportedDocument(page);
  const originalPng = await exportPNG(page);
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav="settings"]').click();

  for (const [theme, accents] of Object.entries({ light: Object.keys(accentPairs), dark: Object.keys(accentPairs) })) {
    await page.locator('[data-ui-theme="' + theme + '"]').click();
    for (const accent of accents) {
      await page.locator('[data-ui-accent="' + accent + '"]').click();
      await expect(page.locator('[data-ui-accent="' + accent + '"]')).toHaveAttribute('aria-pressed', 'true');
      const current = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--d4-accent').trim());
      expect(current).toBe(accentPairs[accent][theme]);
      const colors = await page.evaluate(() => { const css = getComputedStyle(document.documentElement); return Object.fromEntries(['surface','ink-2','accent','accent-ink','accent-fg','accent-soft'].map(key => [key, css.getPropertyValue('--d4-' + key).trim()])); });
      expect(contrast(colors.accent, colors.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colors['accent-fg'], colors.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colors['ink-2'], colors.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colors['accent-ink'], softSurface(colors['accent-soft'], colors.surface))).toBeGreaterThanOrEqual(4.5);
      const font = await page.locator('#homeSettingsContent').evaluate(element => getComputedStyle(element).fontFamily);
      expect(font).toContain('Kartochnaya Manrope');
    }
  }

  await page.reload();
  await page.locator('[data-home-nav="settings"]').click();
  await expect(page.locator('[data-ui-theme="dark"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-ui-accent="blue"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#homeEditorBtn').click();
  await expect(page.locator('#app')).toBeVisible();
  const after = await exportedDocument(page);
  expect(after.elements).toEqual(original.elements);
  expect({width:after.width,height:after.height,background:after.background}).toEqual({width:original.width,height:original.height,background:original.background});
  const afterPng = await exportPNG(page);
  expect(afterPng.bytes.equals(originalPng.bytes)).toBe(true);
  expect(external).toEqual([]);
});

test('UI-1 settings remain usable at 320px with keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openHome(page);
  await page.locator('[data-home-nav="settings"]').click();
  await page.locator('[data-ui-theme="light"]').focus();
  await expect(page.locator('[data-ui-theme="light"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-ui-theme="light"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-ui-theme="light"]')).toBeFocused();
  const focusOutline = await page.locator('[data-ui-theme="light"]').evaluate(element => getComputedStyle(element).outlineStyle);
  expect(focusOutline).toBe('solid');
  await page.locator('[data-ui-accent="teal"]').click();
  await expect(page.locator('[data-ui-accent="teal"]')).toHaveAttribute('aria-pressed', 'true');
  const metrics = await page.locator('#homeSettingsContent').evaluate(element => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
});

