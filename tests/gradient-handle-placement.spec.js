const {
  test, expect, openHome, importPayload, exportedDocument, canvasPoint, records, openLibraryDocument,
} = require('./helpers');

const width = 1000;
const height = 650;
const palette = '#fillPopover';
const fill = '#inspector [data-fill-open="fill"]';
const stops = [
  { id: 'left', pos: 0, color: '#b52840', alpha: 100 },
  { id: 'middle', pos: 50, color: '#bd8b28', alpha: 85 },
  { id: 'right', pos: 100, color: '#164e9b', alpha: 100 },
];
const cases = [
  { viewport: { width: 1920, height: 1080 }, zoom: 115, x: 700, y: 380, rotation: 0 },
  { viewport: { width: 1280, height: 720 }, zoom: 55, x: 690, y: 350, rotation: -12 },
  { viewport: { width: 1024, height: 768 }, zoom: 40, x: 560, y: 290, rotation: 24 },
];

async function setZoom(page, zoom) {
  await page.locator('#zoomLabel').click();
  await page.locator('#zoomInput').fill(String(zoom));
  await page.locator('#zoomInput').press('Enter');
  await expect(page.locator('#zoomLabel')).toHaveText(zoom + '%');
}

async function screenPoint(page, element, point) {
  const x = (point.x - 0.5) * element.w, y = (point.y - 0.5) * element.h;
  const angle = element.rotation * Math.PI / 180;
  return canvasPoint(page,
    element.x + element.w / 2 + x * Math.cos(angle) - y * Math.sin(angle),
    element.y + element.h / 2 + x * Math.sin(angle) + y * Math.cos(angle), width, height);
}

async function observePoint(page, point) {
  return page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y);
    const rect = id => document.getElementById(id).getBoundingClientRect().toJSON();
    return { point: { x, y }, target: target?.id || target?.className,
      inPicker: !!target?.closest('#fillPopover'), palette: rect('fillPopover'),
      square: rect('cpSquare'), stage: rect('stageScroller') };
  }, point);
}

const layer = (page, id) => page.locator(`#layers [data-layer="${id}"] .layer-name`);

for (const fixture of cases) {
  const modes = ['float', 'panel'].flatMap(mode => ['linear', 'radial'].map(gradientMode => [mode, gradientMode]));
  for (const [mode, gradientMode] of modes) {
    const label = `${fixture.viewport.width}×${fixture.viewport.height} ${mode} ${gradientMode}`;
    test(`gradient handles receive pointer events at ${label}`, async ({ page }, info) => {
      await page.setViewportSize(fixture.viewport);
      await page.addInitScript(preference => {
        localStorage.setItem('kartochnaya-ui-fill-mode-v1', preference);
        window.gradientPointerTargets = [];
        document.addEventListener('pointerdown', event => {
          window.gradientPointerTargets.push({
            id: event.target.id, inPicker: !!event.target.closest('#fillPopover'),
            trusted: event.isTrusted, x: event.clientX, y: event.clientY,
          });
        }, true);
      }, mode);
      await openHome(page);
      const gradient = {
        id: 'target', type: 'rect', name: 'Target gradient', x: fixture.x, y: fixture.y, rotation: fixture.rotation, w: 200, h: 100,
        visible: true, fillType: 'gradient', fill: stops[0].color, fill2: stops[2].color,
        gradientMode, gradientStart: { x: 0.1, y: 0.5 },
        gradientEnd: { x: 0.9, y: 0.5 }, gradientStops: stops,
      };
      const neighbor = { ...gradient, id: 'neighbor', name: 'Other gradient', x: 150, y: 170, rotation: 0 };
      const title = 'Gradient pointer placement';
      await importPayload(page, {
        format: 'kartochnaya-project-v1',
        project: { id: 'handle-project', name: title, resources: [], resourceFolders: [] },
        documents: [{ id: 'handle-doc', projectId: 'handle-project', title, type: 'template',
          width, height, background: '#ffffff', elements: [neighbor, gradient], groups: [] }],
      });
      const stored = async () => (await records(page, 'docs')).find(doc => doc.title === title);
      await expect.poll(async () => (await stored())?.id).toBeTruthy();
      const id = (await stored()).id;
      await openLibraryDocument(page, id);
      await setZoom(page, fixture.zoom);
      await layer(page, 'target').click();
      await page.locator(fill).click();
      await expect(page.locator(`${palette} [data-stop-row]`)).toHaveCount(3);
      if (mode === 'panel') await expect(page.locator(palette)).toHaveClass(/fill-in-panel/);

      const points = [gradient.gradientStart, { x: 0.5, y: 0.5 }, gradient.gradientEnd];
      const coordinates = await Promise.all(points.map(point => screenPoint(page, gradient, point)));
      const observations = await Promise.all(coordinates.map(point => observePoint(page, point)));
      await info.attach('handle geometry', { body: JSON.stringify(observations, null, 2), contentType: 'application/json' });
      if (fixture.viewport.width === 1920 && mode === 'float' && gradientMode === 'linear') {
        const inspector = await page.locator('#rightPanel').boundingBox();
        expect(observations[0].palette.right).toBeLessThanOrEqual(inspector.x);
        await page.screenshot({ path: info.outputPath('gradient-placement.png') });
      }

      const before = (await exportedDocument(page)).elements;
      const start = coordinates.at(-1), end = { x: start.x - 22, y: start.y + 13 };
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 6 });
      await page.mouse.up();
      const pointerTarget = await page.evaluate(() => window.gradientPointerTargets.at(-1));
      await info.attach('received pointerdown', { body: JSON.stringify(pointerTarget), contentType: 'application/json' });
      expect.soft(observations.map(item => item.target), 'all visible handle centers hit the canvas').toEqual(['canvas', 'canvas', 'canvas']);
      expect.soft(pointerTarget).toMatchObject({ id: 'canvas', inPicker: false, trusted: true });
      const after = (await exportedDocument(page)).elements;
      const changed = after.find(element => element.id === gradient.id);
      expect.soft(changed.gradientStops, 'the endpoint drag leaves every color and alpha intact').toEqual(stops);
      const angle = gradient.rotation * Math.PI / 180, zoom = fixture.zoom / 100;
      const dx = (end.x - start.x) / zoom, dy = (end.y - start.y) / zoom;
      expect(changed.gradientEnd.x).toBeCloseTo(gradient.gradientEnd.x + (dx * Math.cos(angle) + dy * Math.sin(angle)) / gradient.w, 1);
      expect(changed.gradientEnd.y).toBeCloseTo(gradient.gradientEnd.y + (dy * Math.cos(angle) - dx * Math.sin(angle)) / gradient.h, 1);
      expect(changed.gradientStart).toEqual(gradient.gradientStart);

      await page.locator('#undoBtn').click();
      expect((await exportedDocument(page)).elements).toEqual(before);
      await page.locator('#redoBtn').click();
      expect((await exportedDocument(page)).elements).toEqual(after);

      await layer(page, 'neighbor').click();
      await expect(page.locator(palette)).toBeHidden();
      await page.locator(fill).click();
      await expect(page.locator(`${palette} [data-stop-row]`)).toHaveCount(3);
      expect((await exportedDocument(page)).elements).toEqual(after);
      if (mode === 'float') {
        const beforeMove = await page.locator(palette).boundingBox();
        const header = await page.locator(`${palette} .popover-head`).boundingBox();
        await page.mouse.move(header.x + 65, header.y + 16);
        await page.mouse.down();
        await page.mouse.move(header.x + 105, header.y + 32, { steps: 5 });
        await page.mouse.up();
        expect((await page.locator(palette).boundingBox()).x).toBeGreaterThan(beforeMove.x + 15);
      }

      if (mode === 'float' && fixture.viewport.width === 1920 && gradientMode === 'linear') {
        const handle = await screenPoint(page, neighbor, neighbor.gradientEnd);
        await page.mouse.move(handle.x, handle.y);
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -180);
        await page.keyboard.up('Control');
        await expect(page.locator('#zoomLabel')).not.toHaveText(fixture.zoom + '%');
        await expect.poll(async () => (await observePoint(page, await screenPoint(page, neighbor, neighbor.gradientEnd))).target).toBe('canvas');
      }

      await expect.poll(async () => (await stored()).elements).toEqual(after);
      await page.reload();
      await openLibraryDocument(page, id);
      expect((await exportedDocument(page)).elements).toEqual(after);
    });
  }
}
