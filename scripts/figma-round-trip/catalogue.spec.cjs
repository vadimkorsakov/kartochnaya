const { mkdir, readFile, writeFile } = require('node:fs/promises');
const { resolve, join } = require('node:path');
const { PNG } = require('pngjs');
const {
  test, expect, openHome, createDocument, canvasPoint, exportedDocument, exportPNG, records, openLibraryDocument, fixturePath, openDesktopExport, openAdvancedTypography,
} = require('../../tests/helpers');

const shapes = [
  { id: 'basic0', name: 'Квадрат', nodeType: 'RECTANGLE', kind: 'rect' },
  { id: 'basic1', name: 'Скруглённый квадрат', nodeType: 'VECTOR', kind: 'rect' },
  { id: 'basic2', name: 'Круг', nodeType: 'ELLIPSE', kind: 'ellipse' },
  { id: 'abstract7', name: 'Цветок с квадратным окном', nodeType: 'VECTOR', kind: 'vector' },
];

const captureEnabled = info => info.project.name === 'chromium' && process.env.KARTOFX_CAPTURE_QA === '1';

async function capture(info, name, bytes, original, returned) {
  if (!captureEnabled(info)) return;
  const root = resolve(__dirname, '../../test-results/figma-round-trip-evidence');
  await Promise.all(['fixtures', 'renders'].map(directory => mkdir(join(root, directory), { recursive: true })));
  await writeFile(join(root, 'fixtures', name + '.kartofx'), bytes);
  if (original) {
    const png = PNG.sync.write(original);
    await writeFile(join(root, 'renders', name + '-source.png'), png);
    if (returned) {
      await writeFile(join(root, 'renders', name + '-expected.png'), png);
      await writeFile(join(root, 'renders', name + '-returned.png'), PNG.sync.write(returned));
    }
  }
}

async function insert(page, id) {
  await page.locator('#dockShapes').click();
  await page.locator(`[data-tray-shape="${id}"]`).click();
  await expect(page.locator('#shapeTray')).toBeHidden();
}

async function inspectorNumber(page, key, value) {
  if (key === 'strokeWidth' && await page.locator('#inspector [data-stroke-add]').isVisible()) {
    await page.locator('#inspector [data-stroke-add]').click();
  }
  const field = page.locator(`#inspector input[data-key="${key}"]`);
  await field.fill(String(value));
  await field.press('Enter');
}

async function openExport(page) {
  await openDesktopExport(page);
  await page.locator('#figmaExportBtn').click();
}

async function downloadPackage(page) {
  await openExport(page);
  const button = page.getByRole('button', { name: 'Скачать .kartofx' });
  await expect(button).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(await download.failure()).toBeNull();
  return readFile(await download.path());
}

async function importPackage(page, bytes) {
  if (!await page.locator('#homeScreen').isVisible()) await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=export]').click();
  const [file] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#projectFigmaImportBtn').click()]);
  await file.setFiles({ name: 'return.kartofx', mimeType: 'application/zip', buffer: Buffer.from(bytes) });
  await page.getByRole('button', { name: 'Импортировать', exact: true }).click();
  await page.getByRole('button', { name: 'Открыть документ' }).click();
}

for (const shape of shapes) {
  test(`${shape.name} from the catalogue stays editable across the exchange`, async ({ page }, info) => {
    const { decodeExchange } = await import('../../src/exchange/index.mjs');
    const { mockHost } = await import('../../integrations/figma/test/host.mjs');
    const { planImport } = require('../../integrations/figma/src/preflight.ts');
    const { applyImport } = require('../../integrations/figma/src/import.ts');
    const { exportPackage } = require('../../integrations/figma/src/export.ts');
    await openHome(page);
    await createDocument(page, shape.name);
    await insert(page, shape.id);
    await inspectorNumber(page, 'w', 150);
    await inspectorNumber(page, 'rotation', 23);
    await inspectorNumber(page, 'strokeWidth', 6);
    await page.locator('[data-ins-command=actions]').click();
    await page.locator('#contextMenu [data-menu=flipH]').click();
    if (shape.id === 'basic1') await inspectorNumber(page, 'corner', 19);
    const source = await exportedDocument(page);
    expect(source.elements[0]).toMatchObject({ type: 'vector', vectorId: shape.id, w: 150, rotation: 23, flipX: true });

    // Reopen the user's saved layer before exporting, using the same UI command.
    await page.locator('#documentTabsHome').click();
    await expect(page.locator('#homeScreen')).toBeVisible();
    await expect(page.locator(`[data-docid="${source.id}"]`)).toBeVisible();
    await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
    await openHome(page);
    await openLibraryDocument(page, source.id);
    const { image: original } = await exportPNG(page);
    const bytes = await downloadPackage(page);
    const sent = decodeExchange(bytes).value;
    const [leaf] = sent.documents[0].slides[0].nodes;
    expect(sent.assets).toHaveLength(0);
    expect(leaf.w).toBeCloseTo(150, 2);
    expect(leaf).toMatchObject({ kind: shape.kind, name: shape.name, stroke: { width: 6, join: 'ROUND' } });
    expect(leaf.transform[0][0]).toBeCloseTo(-Math.cos(23 * Math.PI / 180), 12);
    expect(leaf.transform[1][0]).toBeCloseTo(-Math.sin(23 * Math.PI / 180), 12);
    if (shape.id === 'basic1') {
      expect(leaf.corner).toBeCloseTo(19 * source.elements[0].h / 150, 9);
      expect(leaf.quadraticCorners).toEqual([1, 1]);
    }
    expect((await exportedDocument(page)).elements).toEqual(source.elements);

    const { api } = mockHost();
    const signal = { aborted: false };
    const plan = await planImport(api, bytes, signal, () => {});
    expect(applyImport(api, plan, '', () => true, [])).toMatchObject({ count: 1 });
    const [frame] = api.currentPage.children;
    const [node] = frame.children;
    expect(node.type).toBe(shape.nodeType);
    expect(node.strokeJoin).toBe('ROUND');
    if (shape.kind === 'vector') {
      expect(node.vectorNetwork.regions[0].loops).toHaveLength(2);
      expect(node.vectorNetwork.regions[0].windingRule).toBe('EVENODD');
    }
    frame.name = shape.name + ' · Figma';
    const returned = await exportPackage(api, [frame], signal);
    await importPackage(page, returned.bytes);
    const { image: copy } = await exportPNG(page);
    let differentPixels = 0;
    for (let i = 0; i < original.data.length; i += 4) {
      if (Math.abs(original.data[i] - copy.data[i]) > 12) differentPixels++;
    }
    await capture(info, 'A-' + shape.id, bytes, original, copy);
    expect(differentPixels).toBeLessThan(80); // Allow antialiasing on two equivalent path implementations.

    // Change editable properties in the Figma adapter and through the editor inspector.
    node.fills = [{ type: 'SOLID', color: { r: .2, g: .4, b: .6 }, opacity: .7 }];
    node.opacity = .8;
    const editedInFigma = await exportPackage(api, [frame], signal);
    if (shape.id === 'basic1') {
      node.vectorNetwork.segments[1].tangentStart.x += 3;
      const adjusted = decodeExchange((await exportPackage(api, [frame], signal)).bytes).value.documents[0].slides[0].nodes[0];
      expect(adjusted.kind).toBe('vector');
      expect(adjusted.vector.data).toContain('C ');
      expect(adjusted.quadraticCorners).toBeUndefined();
    }
    await importPackage(page, editedInFigma.bytes);
    const imported = await exportedDocument(page);
    const [layer] = imported.elements;
    expect(layer).toMatchObject({ type: 'vector', vectorId: shape.id, fill: '#336699', fillOpacity: 70, opacity: 80, strokeJoin: 'round' });
    expect(layer.id).not.toBe(source.elements[0].id);
    await page.locator(`#layers [data-sort="${layer.id}"] .layer-name`).click();
    await inspectorNumber(page, 'w', 160);
    if (shape.id === 'basic1') await inspectorNumber(page, 'corner', 25);
    const final = decodeExchange(await downloadPackage(page)).value;
    expect(final.documents[0].slides[0].nodes[0].w).toBeCloseTo(160, 2);
    expect(final.documents[0].slides[0].nodes[0]).toMatchObject({ opacity: .8,
      fill: { color: '#336699', opacity: .7 }, ...(shape.id === 'basic1' && { quadraticCorners: [1, 1] }) });
    if (shape.id === 'basic1') {
      expect((await exportedDocument(page)).elements[0].corner).toBe(25);
      expect(final.documents[0].slides[0].nodes[0].corner).toBeCloseTo(25 * layer.h / 160, 9);
    }
    expect((await records(page, 'docs')).find(doc => doc.id === source.id).elements).toEqual(source.elements);
  });
}

test('a UI-created outlined line exports with independently declared markers', async ({ page }) => {
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  await openHome(page);
  await createDocument(page, 'Линия с контурами');
  await insert(page, 'line12');
  const bytes = await downloadPackage(page);
  const result = decodeExchange(bytes);
  expect(result.manifest.requiredCapabilities).toContain('shape.line-markers');
  expect(result.value.documents[0].slides[0].nodes[0]).toMatchObject({
    kind: 'line', markers: { start: 'square', end: 'square', outline: true },
  });
});

test('AUTO survives the product import, library reload, and re-export', async ({ page }) => {
  const { autoLeadingPackage } = await import('./extended-fixtures.mjs');
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  await openHome(page);
  await importPackage(page, autoLeadingPackage());
  const imported = await exportedDocument(page);
  expect(imported.elements[0].lineHeight).toBe('auto');
  await page.locator('#documentTabsHome').click();
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  await openHome(page);
  await page.getByRole('button', { name: 'Карточки', exact: true }).click();
  await openLibraryDocument(page, imported.id);
  const bytes = await downloadPackage(page);
  await expect(page.locator('#figmaExchangeStatus')).toContainText('КиБ');
  const { value, manifest } = decodeExchange(bytes);
  expect(manifest.requiredCapabilities).toContain('text.auto-line-height');
  const [layer] = value.documents[0].slides[0].nodes;
  expect(layer.text.base.lineHeight).toBe('auto');
  expect(layer.text.runs.some(run => run.size === 32 && run.lineHeight === 'auto')).toBe(true);
});

test('series creation waits while the template and its new card are saving', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Шаблон для карточки');
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  const activeTab = page.locator('#documentTabsScroll [aria-selected=true]');
  const templateId = await activeTab.getAttribute('data-tab-id');

  await page.evaluate(id => {
    const put = IDBObjectStore.prototype.put;
    const paused = new Set();
    const gate = window.cardSaveGate = { type: null };
    IDBObjectStore.prototype.put = function (doc, ...args) {
      const request = put.call(this, doc, ...args);
      if (this.name !== 'docs' || (doc.id !== id && doc.type !== 'card') || paused.has(doc.type)) return request;
      paused.add(doc.type);
      const transaction = this.transaction;
      const confirmWrite = transaction.oncomplete;
      // Hold the notification that the write committed until the test releases it.
      transaction.oncomplete = event => {
        gate.type = doc.type;
        gate.release = () => {
          gate.type = null;
          confirmWrite.call(transaction, event);
        };
      };
      return request;
    };
  }, templateId);

  await insert(page, 'basic2');
  await page.keyboard.press('Escape');
  const makeCard = page.locator('#inspector [data-action=makeCard]');
  const addCanvas = page.locator('#seriesSidebarAdd');
  await makeCard.click();

  let template;
  for (const phase of ['template', 'card']) {
    await expect.poll(() => page.evaluate(() => window.cardSaveGate.type)).toBe(phase);
    await expect(activeTab).toHaveAttribute('data-tab-id', templateId);
    await expect(makeCard).toBeDisabled();
    await expect(addCanvas).toBeDisabled();
    const box = await addCanvas.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator('#seriesCreateDialog')).toBeHidden();
    await expect(page.locator('#seriesSidebarCount')).toHaveText('1');
    if (phase === 'card') template = (await records(page, 'docs')).find(doc => doc.id === templateId);
    await page.evaluate(() => window.cardSaveGate.release());
  }

  await expect(activeTab).toHaveAttribute('data-doc-type', 'card');
  const cardId = await activeTab.getAttribute('data-tab-id');
  expect(cardId).not.toBe(templateId);
  await addCanvas.click();
  await page.locator('#seriesCreateBlank').click();
  await expect(page.locator('#saveStatus')).toHaveText('Сохранено на этом устройстве');
  const docs = await records(page, 'docs');
  const card = docs.find(doc => doc.id === cardId);
  expect(card).toMatchObject({ type: 'card', activeSlideIndex: 1 });
  expect(card.slides).toHaveLength(2);
  expect(card.slides[0].elements[0].vectorId).toBe('basic2');
  expect(template.type).toBe('template');
  expect(template.activeSlideIndex ?? 0).toBe(0);
  expect(template.slides?.length ?? 1).toBe(1);
  expect(template.elements[0].vectorId).toBe('basic2');
  expect(docs.find(doc => doc.id === templateId)).toEqual(template);
  await page.locator(`#documentTabsScroll [data-tab-id="${templateId}"]`).click();
  await expect(addCanvas).toBeEnabled();
  await expect(makeCard).toBeEnabled();
});

test('active card canvas round-trips a UI-created list, photo and group', async ({ page }, info) => {
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  await openHome(page);
  await page.locator('#fontInput').setInputFiles(fixturePath('fonts/NimbusSans-Regular.otf'));
  await expect.poll(async () => (await records(page, 'fonts')).length).toBe(1);
  await createDocument(page, 'Аудит обмена');
  await insert(page, 'basic2');
  await page.keyboard.press('Escape');
  await page.locator('#inspector [data-action=makeCard]').click();
  await expect(page.locator('#documentTabsScroll [aria-selected=true]')).toHaveAttribute('data-doc-type', 'card');
  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesCreateBlank').click();

  const content = 'First item\nSecond item';
  await page.keyboard.press('t');
  const start = await canvasPoint(page, 32, 36);
  const end = await canvasPoint(page, 260, 112);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await page.mouse.up();
  const textBox = page.locator('#inlineWysiwyg:visible,#inlineText:visible');
  await textBox.pressSequentially('First item');
  await textBox.press('Enter');
  await textBox.pressSequentially('Second item');
  await textBox.press('Control+Enter');
  await expect(textBox).toBeHidden();
  await page.locator('#inspector [data-font-open]').click();
  await page.locator('#inspector [data-font-option="Nimbus Sans"]').click();
  await openAdvancedTypography(page);
  await page.locator('#inspector [data-list-kind="bullet"]').click();
  // The list gallery opens after applying the standard marker.
  await page.locator('#listStylePanel').press('Escape');
  const [photo] = await Promise.all([
    page.waitForEvent('filechooser'), page.locator('.dock-tool[data-add="image"]').click(),
  ]);
  await photo.setFiles(fixturePath('sample.png'));
  const fitBtn = page.locator('#inspector [data-image-fit="fit"]');
  await fitBtn.click();
  await expect(fitBtn).toHaveAttribute('aria-pressed', 'true');
  await insert(page, 'basic0');
  const source = await exportedDocument(page);
  const [text, image, square] = source.elements;
  expect(source).toMatchObject({ type: 'card', activeSlideIndex: 1 });
  expect(source.slides[0].elements[0].vectorId).toBe('basic2');
  const starts = [0, text.text.indexOf('\n') + 1];
  expect(text).toMatchObject({ type: 'text', text: content, fontFamily: 'Nimbus Sans',
    paragraphRuns: starts.map(start => ({ start, style: { listKind: 'bullet' } })) });
  expect(image).toMatchObject({ type: 'image', imageFit: 'fit' });
  await page.locator(`#layers [data-sort="${image.id}"] .layer-name`).click({ modifiers: ['Control'] });
  await page.keyboard.press('Control+g');
  const groupRow = page.locator('#layers [data-group-id]');
  await expect(groupRow).toHaveCount(1);
  await groupRow.getByRole('button', { name: 'Заблокировать группу' }).click();
  await groupRow.getByRole('button', { name: 'Скрыть группу' }).click();
  const grouped = await exportedDocument(page);
  const outgoing = await downloadPackage(page);
  const { value } = decodeExchange(outgoing);
  expect(value.documents).toHaveLength(1);
  expect(value.documents[0].slides).toHaveLength(1);
  expect(value.documents[0].slides[0].background).toEqual({ color: source.background, opacity: 1 });
  expect(value.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'snapshot.single-canvas' })]));
  const [textNode, group] = value.documents[0].slides[0].nodes;
  expect(textNode).toMatchObject({ id: text.id, kind: 'text', text: {
    value: text.text, base: { font: { family: 'Nimbus Sans', style: 'Regular' } },
    paragraphs: starts.map(start => ({ start, list: 'UNORDERED' })),
  } });
  expect(group).toMatchObject({ id: grouped.groups[0].id, kind: 'group', locked: true, visible: false, children: [
    { id: image.id, kind: 'rect', image: { mode: 'FIT' } }, { id: square.id, kind: 'rect' },
  ] });
  expect(value.assets).toHaveLength(1);
  expect(value.assets[0]).toMatchObject({ mime: 'image/png' });
  if (captureEnabled(info)) {
    await groupRow.getByRole('button', { name: 'Показать группу' }).click();
    await insert(page, 'abstract7');
    await inspectorNumber(page, 'w', 73);
    await inspectorNumber(page, 'h', 68);
    await inspectorNumber(page, 'x', 217);
    await inspectorNumber(page, 'y', 161);
    await page.locator('#inspector [data-fill-open="fill"]').click();
    await page.locator('#fillPopover [data-fill-mode="gradient"]').click();
    await page.locator('#fillPopover [data-fill-close]').click();
    await openDesktopExport(page);
    await page.locator('#exportBtn').click();
    await page.locator('#seriesCheckNone').click();
    await page.locator('[data-series-export="1"]').check();
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.locator('#seriesExportConfirm').click(),
    ]);
    const original = PNG.sync.read(await readFile(await download.path()));
    await capture(info, 'F-ui-card', await downloadPackage(page), original);
  }
  const { mockHost } = await import('../../integrations/figma/test/host.mjs');
  const { inspectImage } = await import('../../src/exchange/images.mjs');
  const { EXCHANGE_LIMITS } = await import('../../src/exchange/index.mjs');
  const { planImport } = require('../../integrations/figma/src/preflight.ts');
  const { applyImport } = require('../../integrations/figma/src/import.ts');
  const { exportPackage } = require('../../integrations/figma/src/export.ts');
  const { api } = mockHost({ fontNames: [{ family: 'Roboto', style: 'Regular' }],
    imageDimensions: bytes => inspectImage(bytes, EXCHANGE_LIMITS, '/asset') });
  const signal = { aborted: false };
  const plan = await planImport(api, outgoing, signal, () => {});
  expect((await plan.fonts.check([], signal)).substitutions).toEqual([
    { from: { family: 'Nimbus Sans', style: 'Regular' }, to: { family: 'Roboto', style: 'Regular' } },
  ]);
  expect(applyImport(api, plan, '', () => true, [])).toMatchObject({ count: 1 });
  const [frame] = api.currentPage.children;
  const [nativeText] = frame.children;
  const body = nativeText.type === 'FRAME' ? nativeText.children[0] : nativeText;
  body.characters += ' edited';
  body.listRanges.at(-1).end = body.characters.length;
  const edited = await exportPackage(api, [frame], signal);
  await importPackage(page, edited.bytes);
  const returned = decodeExchange(await downloadPackage(page)).value;
  expect(returned.documents[0].slides[0].nodes[0].text).toMatchObject({
    value: content + ' edited', base: { font: { family: 'Roboto', style: 'Regular' } },
    paragraphs: starts.map(start => ({ start, list: 'UNORDERED' })),
  });
  const previous = (await records(page, 'docs')).find(doc => doc.id === source.id);
  expect(previous.elements[0].text).toBe(content);
  expect(previous.elements[0].fontFamily).toBe('Nimbus Sans');
});


test('a shadow added in the inspector stays editable after Figma radius, color and offset changes', async ({ page }) => {
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { mockHost } = await import('../../integrations/figma/test/host.mjs');
  const { planImport } = require('../../integrations/figma/src/preflight.ts');
  const { applyImport } = require('../../integrations/figma/src/import.ts');
  const { exportPackage } = require('../../integrations/figma/src/export.ts');
  await openHome(page);
  await createDocument(page, 'Тень из инспектора');
  await insert(page, 'basic0');
  await page.locator('#inspector [data-fx-show]').click();
  await page.locator('#fxChooser [data-fx-add="dropShadow"]').click();
  await page.locator('#fxPopover [data-fx-close]').click();
  const original = await downloadPackage(page);
  const { api } = mockHost();
  const signal = { aborted: false };
  const plan = await planImport(api, original, signal, () => {});
  expect(applyImport(api, plan, '', () => true, [])).toMatchObject({ count: 1 });
  const [frame] = api.currentPage.children;
  const [shape] = frame.children;
  shape.effects = [{ ...shape.effects[0], radius: 92, offset: { x: -30, y: 17 },
    spread: 10, color: { r: .4, g: .2, b: .6, a: .65 } }];
  const edited = await exportPackage(api, [frame], signal);
  await importPackage(page, edited.bytes);
  const imported = await exportedDocument(page);
  const [layer] = imported.elements;
  expect(layer.effects[0]).toMatchObject({ type: 'dropShadow', radius: 46, x: -30, y: 17, spread: 10, color: '#663399', opacity: 65 });
  await page.locator(`#layers [data-sort="${layer.id}"] .layer-name`).click();
  await page.locator('#inspector [data-fx-open]').click();
  const radius = page.locator('#fxPopover input[type="number"][data-fx-key="radius"]');
  await expect(radius).toHaveValue('46');
  await radius.fill('63');
  await radius.press('Tab');
  await page.locator('#fxPopover [data-fx-close]').click();
  const returned = decodeExchange(await downloadPackage(page)).value;
  expect(returned.documents[0].slides[0].nodes[0].effect).toMatchObject({ radius: 63, offset: [-30, 17], spread: 10 });
});

test('gradient stops, opacity and hole survive a compound vector round-trip', async ({ page }, info) => {
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { mockHost } = await import('../../integrations/figma/test/host.mjs');
  const { planImport } = require('../../integrations/figma/src/preflight.ts');
  const { applyImport } = require('../../integrations/figma/src/import.ts');
  const { exportPackage } = require('../../integrations/figma/src/export.ts');
  await openHome(page);
  await createDocument(page, 'Составной контур и градиент');
  await insert(page, 'abstract7');
  await inspectorNumber(page, 'w', 170);
  await inspectorNumber(page, 'rotation', 17);
  await page.locator('[data-ins-command=actions]').click();
  await page.locator('#contextMenu [data-menu=flipH]').click();
  await page.locator('#inspector [data-fill-open="fill"]').click();
  await page.locator('#fillPopover [data-fill-mode="gradient"]').click();
  await page.locator('#cpGradientMode').selectOption('radial');
  const { gradientStops } = (await exportedDocument(page)).elements[0];
  const alpha = page.locator(`[data-stop-alpha="${gradientStops[0].id}"]`);
  await alpha.fill('40');
  await alpha.press('Tab');
  await page.locator('#fillPopover [data-fill-close]').click();
  const { image: original } = await exportPNG(page);
  const bytes = await downloadPackage(page);
  const sent = decodeExchange(bytes).value.documents[0].slides[0].nodes[0];
  expect(sent).toMatchObject({ kind: 'vector', gradient: { mode: 'RADIAL' } });
  expect(sent.gradient.stops[0].opacity).toBe(.4);
  const { api } = mockHost();
  const signal = { aborted: false };
  const plan = await planImport(api, bytes, signal, () => {});
  expect(applyImport(api, plan, '', () => true, [])).toMatchObject({ count: 1 });
  const [frame] = api.currentPage.children;
  const [node] = frame.children;
  expect(node.fills[0]).toMatchObject({ type: 'GRADIENT_RADIAL' });
  const returned = await exportPackage(api, [frame], signal);
  await importPackage(page, returned.bytes);
  const { image: copy } = await exportPNG(page);
  let different = 0;
  for (let i = 0; i < original.data.length; i++) if (Math.abs(original.data[i] - copy.data[i]) > 5) different++;
  await capture(info, 'B-ui-gradient', bytes, original, copy);
  expect(different).toBeLessThan(80);
  const [layer] = (await exportedDocument(page)).elements;
  expect(layer).toMatchObject({ fillType: 'gradient', gradientMode: 'radial', vectorFillRule: 'evenodd' });
  expect(layer.gradientStops.map(({ pos, color, alpha }) => [pos, color, alpha])).toEqual(
    sent.gradient.stops.map(({ position, color, opacity }) => [position * 100, color, opacity * 100]));
  await page.locator('#layers [data-sort] .layer-name').click();
  await inspectorNumber(page, 'w', 180);
  const resized = decodeExchange(await downloadPackage(page)).value.documents[0].slides[0].nodes[0];
  expect(resized.gradient.mode).toBe('RADIAL');
  expect(resized.w).toBeCloseTo(180, 2);
});


test('stock dotted line stays a native line and keeps its current axis and stroke', async ({ page }, info) => {
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { mockHost } = await import('../../integrations/figma/test/host.mjs');
  const { planImport } = require('../../integrations/figma/src/preflight.ts');
  const { applyImport } = require('../../integrations/figma/src/import.ts');
  const { exportPackage } = require('../../integrations/figma/src/export.ts');
  await openHome(page);
  await createDocument(page, 'Точечная линия');
  await insert(page, 'line2');
  await inspectorNumber(page, 'w', 173);
  await inspectorNumber(page, 'rotation', 90);
  await inspectorNumber(page, 'strokeWidth', 6);
  const { image: original } = await exportPNG(page);
  const bytes = await downloadPackage(page);
  const { api } = mockHost();
  const signal = { aborted: false };
  const plan = await planImport(api, bytes, signal, () => {});
  expect(applyImport(api, plan, '', () => true, [])).toMatchObject({ count: 1 });
  const [frame] = api.currentPage.children;
  const [line] = frame.children;
  expect(line).toMatchObject({ type: 'LINE', height: 0, strokeCap: 'ROUND', dashPattern: [.72, 12] });
  const pkg = await exportPackage(api, [frame], signal);
  await importPackage(page, pkg.bytes);
  const { image: copy } = await exportPNG(page);
  let different = 0;
  for (let i = 0; i < original.data.length; i++) if (Math.abs(original.data[i] - copy.data[i]) > 5) different++;
  await capture(info, 'B-ui-line', bytes, original, copy);
  expect(different).toBeLessThan(80);
  const [layer] = (await exportedDocument(page)).elements;
  expect(layer).toMatchObject({ type: 'vector', vectorLine: true, vectorId: 'line2', strokeStyle: 'dotted', strokeWidth: 6 });
  await page.locator('#layers [data-sort] .layer-name').click();
  await inspectorNumber(page, 'rotation', 24);
  const edited = decodeExchange(await downloadPackage(page)).value.documents[0].slides[0].nodes[0];
  expect(edited.transform[0][0]).toBeCloseTo(Math.cos(24 * Math.PI / 180), 9);
  expect(edited.stroke).toMatchObject({ dash: 'DOTTED', dashProfile: 'VECTOR', cap: 'ROUND' });
  line.dashPattern = [7, 11, 12];
  await expect(exportPackage(api, [frame], signal)).rejects.toMatchObject({ code: 'export.stroke', detail: 'dash pattern' });
});


test('manual photo crop and original PNG pixels survive the exchange', async ({ page }, info) => {
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { mockHost } = await import('../../integrations/figma/test/host.mjs');
  const { planImport } = require('../../integrations/figma/src/preflight.ts');
  const { applyImport } = require('../../integrations/figma/src/import.ts');
  const { exportPackage } = require('../../integrations/figma/src/export.ts');
  await openHome(page);
  await createDocument(page, 'Ручное кадрирование');
  const [photo] = await Promise.all([
    page.waitForEvent('filechooser'), page.locator('.dock-tool[data-add="image"]').click(),
  ]);
  await photo.setFiles(fixturePath('sample.png'));
  const cropBtn = page.locator('#inspector [data-image-fit="crop"]');
  await cropBtn.click();
  await expect(cropBtn).toHaveAttribute('aria-pressed', 'true');
  await inspectorNumber(page, 'cropX', 11);
  await inspectorNumber(page, 'cropY', -7);
  await inspectorNumber(page, 'cropRotation', 16);
  const { image: original } = await exportPNG(page);
  const bytes = await downloadPackage(page);
  const source = decodeExchange(bytes).value;
  expect(source.requiredCapabilities).toContain('image.crop');
  const [asset] = source.assets;
  const { api } = mockHost({ imageDimensions: () => ({ width: asset.width, height: asset.height }) });
  const signal = { aborted: false };
  const plan = await planImport(api, bytes, signal, () => {});
  expect(applyImport(api, plan, '', () => true, [])).toMatchObject({ count: 1 });
  const [frame] = api.currentPage.children;
  const [node] = frame.children;
  expect(node.fills[0]).toMatchObject({ type: 'IMAGE', scaleMode: 'CROP' });
  const returned = await exportPackage(api, [frame], signal);
  expect(decodeExchange(returned.bytes).value.assets[0].id).toBe(asset.id);
  await importPackage(page, returned.bytes);
  const [layer] = (await exportedDocument(page)).elements;
  expect(layer).toMatchObject({ imageFit: 'crop' });
  expect(layer.cropX).toBeCloseTo(11, 6);
  expect(layer.cropY).toBeCloseTo(-7, 6);
  expect(layer.cropRotation).toBeCloseTo(16, 6);
  const { image: copy } = await exportPNG(page);
  let different = 0;
  for (let i = 0; i < original.data.length; i++) if (Math.abs(original.data[i] - copy.data[i]) > 12) different++;
  await capture(info, 'C-ui-crop', bytes, original, copy);
  expect(different).toBeLessThan(80);
  await page.locator('#layers [data-sort] .layer-name').click();
  await inspectorNumber(page, 'cropX', -5);
  const edited = decodeExchange(await downloadPackage(page)).value;
  expect(edited.assets[0].id).toBe(asset.id);
  expect(edited.documents[0].slides[0].nodes[0].image.transform)
    .not.toEqual(source.documents[0].slides[0].nodes[0].image.transform);
});


test('whole series uses the live canvas and preserves order, dimensions and independent edits', async ({ page }, info) => {
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { mockHost } = await import('../../integrations/figma/test/host.mjs');
  const { chooseFrames } = require('../../integrations/figma/src/frame-selection.ts');
  const { planImport } = require('../../integrations/figma/src/preflight.ts');
  const { applyImport } = require('../../integrations/figma/src/import.ts');
  const { exportPackage } = require('../../integrations/figma/src/export.ts');
  await openHome(page);
  await createDocument(page, 'Серия из трёх');
  await insert(page, 'basic2');
  await page.keyboard.press('Escape');
  await page.locator('#inspector [data-action=makeCard]').click();
  for (const [width, shape] of [[420, 'abstract7'], [480, 'basic1']]) {
    await page.locator('#seriesSidebarAdd').click();
    await page.locator('#seriesCreateBlank').click();
    await inspectorNumber(page, '_docWidth', width);
    await insert(page, shape);
  }
  const input = await exportedDocument(page);
  expect(input.activeSlideIndex).toBe(2);
  await openExport(page);
  const scope = page.locator('#figmaExchangeScopeSelect');
  await expect(scope).toBeVisible();
  await scope.selectOption('series');
  await expect(page.locator('#figmaExchangeItems li')).toHaveCount(3);
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать .kartofx' }).click(),
  ]);
  const bytes = await readFile(await download.path());
  await capture(info, 'E-ui-series', bytes);
  const sent = decodeExchange(bytes).value.documents[0];
  expect(sent.slides.map(slide => slide.width)).toEqual([input.slides[0].width, 420, 480]);
  expect(sent.slides.map(slide => slide.nodes.map(node => node.kind))).toEqual([['ellipse'], ['vector'], ['rect']]);
  expect((await exportedDocument(page)).activeSlideIndex).toBe(2);

  const host = mockHost(), { api } = host;
  const sentinel = host.sentinel();
  sentinel.x = 100;
  sentinel.y = 120;
  const signal = { aborted: false };
  const plan = await planImport(api, bytes, signal, () => {});
  expect(applyImport(api, plan, '', () => true, [])).toMatchObject({ count: 3 });
  const [, first, second, third] = api.currentPage.children;
  expect(first.x).toBeGreaterThan(sentinel.x + sentinel.width);
  expect(second.x).toBeGreaterThan(first.x + first.width);
  const added = api.createFrame();
  added.name = 'Новая карточка Figma';
  added.resize(280, 300);
  second.children[0].name = 'Изменено в Figma';
  const selection = [third, added, first, second];
  expect(chooseFrames(api.currentPage, selection)).toEqual([first, second, third, added]);
  const ordered = chooseFrames(api.currentPage, selection, [second.id, first.id, added.id, third.id]);
  expect(decodeExchange((await exportPackage(api, ordered, signal)).bytes).value.documents).toHaveLength(4);
  const returned = await exportPackage(api, ordered, signal, undefined, { series: true, name: 'Четыре из Figma' });
  await capture(info, 'E-returned-series', returned.bytes);
  await importPackage(page, returned.bytes);
  const output = await exportedDocument(page);
  expect(output).toMatchObject({ title: 'Четыре из Figma', type: 'card', activeSlideIndex: 0 });
  expect(output.id).not.toBe(input.id);
  expect(output.elements).toEqual(output.slides[0].elements);
  expect(output.slides.map(slide => slide.width)).toEqual([420, input.slides[0].width, 280, 480]);
  expect(output.slides[0].elements[0].name).toBe('Изменено в Figma');
  expect(output.slides[2].label).toBe(added.name);
  expect((await records(page, 'docs')).find(doc => doc.id === input.id).slides).toEqual(input.slides);
  await page.reload();
  await expect(page.locator('#homeScreen')).toBeVisible();
  await page.getByRole('button', { name: 'Карточки', exact: true }).click();
  await openLibraryDocument(page, output.id);
  await page.locator('#seriesSidebarList [data-side-slide="2"]').click();
  await insert(page, 'basic0');
  expect((await exportedDocument(page)).elements).toHaveLength(1);
  await page.locator('#seriesSidebarList [data-side-slide="0"]').click();
  expect((await exportedDocument(page)).elements[0].name).toBe('Изменено в Figma');
});

test('all 15 exchange lines render in the current editor on both sides of the native adapter', async ({page},info) => {
  const { createdAt, lineFixture } = await import('./extended-fixtures.mjs');
  const { encodeKartochnayaSnapshot } = await import('../../src/exchange/adapters/kartochnaya-export.mjs');
  const { mockHost } = await import('../../integrations/figma/test/host.mjs');
  const { planImport } = require('../../integrations/figma/src/preflight.ts');
  const { applyImport } = require('../../integrations/figma/src/import.ts');
  const { exportPackage } = require('../../integrations/figma/src/export.ts');
  const { decodeExchange } = await import('../../src/exchange/index.mjs');
  const { bytes, ok } = encodeKartochnayaSnapshot(lineFixture,{createdAt});
  expect(ok).toBe(true);
  await openHome(page);
  await importPackage(page, bytes);
  const original=(await exportPNG(page,lineFixture.width,lineFixture.height)).image;
  const {api}=mockHost();
  const signal={aborted:false};
  const plan=await planImport(api,bytes,signal,()=>{});
  await plan.fonts.check([],signal);
  expect(applyImport(api,plan,'',()=>true,[]).count).toBe(1);
  const returned=(await exportPackage(api,api.currentPage.children,signal)).bytes;
  const nodes=decodeExchange(returned).value.documents[0].slides[0].nodes;
  expect(nodes).toHaveLength(15);
  expect(nodes.filter(node=>node.markers)).toHaveLength(12);
  await importPackage(page,returned);
  const copy=(await exportPNG(page,lineFixture.width,lineFixture.height)).image;
  let changed=0;
  for(let i=0;i<original.data.length;i+=4) if(Math.abs(original.data[i]-copy.data[i])>12)changed++;
  expect(changed).toBeLessThan(80);
  await capture(info,'QA-07-lines',bytes,original,copy);
});
