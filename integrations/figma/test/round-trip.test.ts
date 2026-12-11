import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeKartochnayaSnapshotWithImages } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { exchangeFontKey, planKartochnayaImport, stageKartochnayaDocuments } from '../../../src/exchange/adapters/kartochnaya-import.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { decodeExchange, EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
import { bytes, combined } from '../../../scripts/figma-f5a/fixtures.mjs';
import { exportPackage } from '../src/export.ts';
import { applyImport } from '../src/import.ts';
import { planImport } from '../src/preflight.ts';
import { decodeRaster } from '../src/raster.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };
const dimensions = bytes => inspectImage(bytes, EXCHANGE_LIMITS, '/test');
const validatePixels = asset => decodeRaster(asset);
const fonts = [
  { family: 'Arial', style: 'Regular' }, { family: 'Arial', style: 'Bold' },
  { family: 'Times New Roman', style: 'Italic' },
];

test('edited live Figma properties return through a template round-trip into an independent editor graph', async () => {
  const prior = JSON.stringify(combined);
  const local = await encodeKartochnayaSnapshotWithImages(combined, {
    createdAt: '2026-12-01T00:00:00.000Z', validatePixels,
    transcodeWebP: () => Promise.resolve(bytes('alpha.png')),
  });
  assert.equal(local.ok, true, JSON.stringify(local.diagnostics));
  const host = mockHost({ imageDimensions: dimensions, fontNames: fonts });
  const plan = await planImport(host.api, local.bytes, signal, () => {});
  assert.deepEqual((await plan.fonts.check([], signal)).missing, []);
  applyImport(host.api, plan, '', () => true, []);
  const [frame] = host.api.currentPage.children;
  assert.equal(plan.documents[0].kind, 'template');
  frame.name = 'Edited in Figma';
  const [first, second, third, image, duplicate, , ellipse] = frame.children;
  image.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: host.api.createImage(bytes('opaque.png')).hash }];
  image.relativeTransform = [[0, 1, -6.5], [1, 0, 108.25]];
  image.name = 'Replacement';
  duplicate.visible = false;
  const text = [first, second, third].find(node => node.type === 'TEXT')!;
  text.characters = 'Live 👩‍🚀 edit\n';
  text.runs = [];
  text.lineHeight = { unit: 'PIXELS', value: text.fontSize * 1.25 };
  text.letterSpacing = { unit: 'PERCENT', value: 5 };
  text.setRangeFontSize(0, 4, 30);
  text.setRangeFills(0, 4, [{ type: 'SOLID', color: { r: 0.8, g: 0, b: 0 }, opacity: 0.4 }]);
  text.name = 'Edited text';
  ellipse.locked = true;
  ellipse.name = 'Locked ellipse';
  const added = host.api.createRectangle();
  added.name = 'New rect';
  added.fills = [{ type: 'SOLID', color: { r: 0, g: 1, b: 0 }, opacity: .8 }];
  frame.appendChild(added);
  const grouped = host.api.group([ellipse, added], frame);
  grouped.name = 'New group';
  frame.insertChild(0, grouped);
  const exported = await exportPackage(host.api, [frame], signal);
  const review = await planKartochnayaImport(exported.bytes, { validatePixels });
  const faces = new Map(fonts.map(face => [exchangeFontKey(face), {
    family: face.family, weight: face.style === 'Bold' ? 700 : 400,
    style: face.style === 'Italic' ? 'italic' : 'normal',
  }]));
  let id = 0;
  const [editor] = await stageKartochnayaDocuments(review, {
    projectId: 'target-project', generateId: () => 'copy-' + ++id, faces,
  });
  assert.equal(editor.type, 'template');
  assert.equal(editor.title, 'Edited in Figma');
  assert.equal(editor.projectId, 'target-project');
  assert.equal(editor.elements[0].name, 'Locked ellipse');
  assert.equal(editor.elements[0].locked, true);
  assert.equal(editor.elements[1].fill, '#00ff00');
  const folder = editor.groups.find(group => group.name === 'New group');
  assert.equal(editor.elements[0].groupId, folder.id);
  assert.equal(editor.elements[1].groupId, folder.id);
  const changedImage = editor.elements.find(element => element.name === 'Replacement');
  assert.equal(changedImage.flipY, true);
  assert.equal(changedImage.rotation, 90);
  assert.equal(changedImage.imageFit, 'fill');
  assert.equal(changedImage.imageSrc, 'data:image/png;base64,' + bytes('opaque.png').toString('base64'));
  assert.ok(editor.elements.some(element => !element.visible));
  const changedText = editor.elements.find(element => element.name === 'Edited text');
  assert.equal(changedText.text, 'Live 👩‍🚀 edit\n');
  assert.equal(changedText.textColor, '#cc0000');
  assert.equal(changedText.fillOpacity, 40);
  assert.deepEqual(changedText.lineHeight, { unit: 'px', value: text.lineHeight.value });
  assert.equal(JSON.stringify(combined), prior);
});


test('gradient text remains editable and preserves range styles in a clipped text box', async () => {
  const local = {
    id: 'gradient-text', title: 'Gradient text', type: 'template', width: 400, height: 300,
    elements: [{
      id: 'text', type: 'text', name: 'Gradient', visible: true, x: 15, y: 25, w: 240, h: 55,
      text: 'Gradient 👩‍🚀\nSecond line', fontFamily: 'Arial', fontSize: 24, lineHeight: 1.15,
      textRuns: [{ start: 0, end: 8, style: { fontWeight: '700' } }], exchangeTextClip: true,
      fillType: 'gradient', gradientMode: 'linear', fillOpacity: 70,
      gradientStart: { x: .1, y: .2 }, gradientEnd: { x: .8, y: .9 },
      gradientStops: [{ pos: 0, color: '#6633cc', alpha: 30 }, { pos: 100, color: '#22cc55', alpha: 100 }],
    }],
  };
  const encoded = await encodeKartochnayaSnapshotWithImages(local, { createdAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(encoded.ok, true, JSON.stringify(encoded.diagnostics));
  const host = mockHost({ fontNames: fonts });
  host.faults.textNaturalHeight = () => 110;
  const native = await planImport(host.api, encoded.bytes, signal, () => {});
  assert.deepEqual((await native.fonts.check([], signal)).missing, []);
  assert.equal(applyImport(host.api, native, '', () => true, []).count, 1);
  const [frame] = host.api.currentPage.children;
  const [clip] = frame.children, [node] = clip.children;
  assert.equal(node.type, 'TEXT');
  assert.equal(node.height, 110);
  assert.equal(node.fills[0].type, 'GRADIENT_LINEAR');
  assert.equal(node.fills[0].opacity, .7);
  assert.equal(node.getRangeFontName(0, 8).style, 'Bold');
  const exported = await exportPackage(host.api, [frame], signal);
  const [leaf] = decodeExchange(exported.bytes).value.documents[0].slides[0].nodes;
  assert.equal(leaf.kind, 'text');
  assert.equal(leaf.text.value, local.elements[0].text);
  assert.ok(Math.abs(leaf.gradient.end[1] - .9) < 1e-10);
  const review = await planKartochnayaImport(exported.bytes);
  const faces = new Map(fonts.map(face => [exchangeFontKey(face), {
    family: face.family, weight: face.style === 'Bold' ? 700 : 400, style: 'normal',
  }]));
  let id = 0;
  const [editor] = await stageKartochnayaDocuments(review, {
    projectId: 'target-project', generateId: () => 'copy-' + ++id, faces,
  });
  assert.equal(editor.elements[0].fillType, 'gradient');
  assert.equal(editor.elements[0].fillOpacity, 70);
  assert.equal(editor.elements[0].gradientStops[0].alpha, 30);
  assert.equal(editor.elements[0].text, local.elements[0].text);
  node.setRangeFills(0, 8, [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]);
  await assert.rejects(() => exportPackage(host.api, [frame], signal), { code: 'export.unsupported' });
});

test('simple effect parameters round-trip through native effects without flattening shapes', async () => {
  const shape = { type: 'rect', visible: true, x: 7, y: 8, w: 56, h: 38, fillType: 'solid', fill: '#334455' };
  const doc = {
    id: 'fx', title: 'Effects', type: 'template', width: 120, height: 100,
    elements: [
      { ...shape, id: 'shadow', name: 'Shadow', effects: [{ type: 'dropShadow', radius: 4, color: '#424455', x: -3, y: 6, opacity: 37, spread: 0 }] },
      { ...shape, id: 'blur', name: 'Blur', effects: [{ type: 'layerBlur', radius: 6.5 }] },
      { ...shape, id: 'inner-shadow', name: 'Inner Shadow', effects: [{ type: 'innerShadow', radius: 0, x: -10, y: 4, opacity: 48, spread: 0 }] },
    ],
  };
  const encoded = await encodeKartochnayaSnapshotWithImages(doc, { createdAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(encoded.ok, true, JSON.stringify(encoded.diagnostics));
  const host = mockHost();
  const plan = await planImport(host.api, encoded.bytes, signal, () => {});
  assert.equal(applyImport(host.api, plan, '', () => true, []).count, 1);
  const [frame] = host.api.currentPage.children;
  const [shadow, blur, inner] = frame.children;
  assert.equal(shadow.type, 'RECTANGLE');
  assert.equal(shadow.effects[0].radius, 8);
  assert.equal(blur.effects[0].radius, 13);
  assert.deepEqual(inner.effects[0].offset, { x: 10, y: -4 });
  shadow.effects = [{ ...shadow.effects[0], radius: 92, offset: { x: 2, y: -7 },
    color: { r: 0.2, g: 0.4, b: 0.6, a: .8 }, spread: 13 }];
  blur.effects = [{ ...blur.effects[0], radius: 240 }];
  inner.effects = [{ ...inner.effects[0], radius: 36, offset: { x: -35, y: 36 } }];
  const exported = await exportPackage(host.api, [frame], signal);
  const packet = decodeExchange(exported.bytes).value;
  assert.ok(packet.requiredCapabilities.includes('effect.extended'));
  assert.ok(exported.diagnostics.some(warning => warning.code === 'effect.spread-edge' && warning.layerName === 'Shadow'));
  const review = await planKartochnayaImport(exported.bytes);
  let id = 0;
  const [editor] = await stageKartochnayaDocuments(review, { projectId: 'target', generateId: () => 'fx-' + ++id });
  assert.deepEqual(editor.elements[0].effects[0], {
    id: 'exchange-effect', enabled: true, radius: 46, opacity: 80, type: 'dropShadow', color: '#336699', x: 2, y: -7, spread: 13,
  });
  assert.equal(editor.elements[1].effects[0].radius, 120);
  assert.equal(editor.elements[2].effects[0].type, 'innerShadow');
  assert.equal(editor.elements[2].effects[0].radius, 18);
  assert.equal(editor.elements[2].effects[0].x, 35);
  assert.equal(editor.elements[2].effects[0].y, -36);
  assert.equal(review.diagnostics.filter(item => item.code === 'effect.soft-edge').length, 3);
  const repacked = await encodeKartochnayaSnapshotWithImages(editor, { createdAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(repacked.ok, true, JSON.stringify(repacked.diagnostics));
  assert.deepEqual(decodeExchange(repacked.bytes).value.documents[0].slides[0].nodes.map(node => node.effect),
    packet.documents[0].slides[0].nodes.map(node => node.effect));
  inner.effects[0].spread = 7;
  await assert.rejects(() => exportPackage(host.api, [frame], signal), { code: 'export.effect-spread', layerName: 'Inner Shadow' });
  inner.effects[0].spread = 0;
  blur.effects[0].radius = 601;
  await assert.rejects(() => exportPackage(host.api, [frame], signal), { code: 'export.effect-radius', layerName: 'Blur' });
});

test('reprojects the actual contour bounds of native polygons and stars', async () => {
  const host = mockHost();
  const frame = host.api.createFrame();
  const polygon = host.api.createRectangle(), star = host.api.createRectangle();
  Object.assign(polygon, { type: 'POLYGON', pointCount: 3, width: 160, height: 90 });
  Object.assign(star, { type: 'STAR', pointCount: 5, innerRadius: .47, width: 160, height: 90 });
  frame.appendChild(polygon);
  frame.appendChild(star);
  const pkg = await exportPackage(host.api, [frame], signal);
  const [triangle, pentagram] = decodeExchange(pkg.bytes).value.documents[0].slides[0].nodes;
  assert.equal(triangle.kind, 'vector');
  assert.ok(Math.abs(triangle.w - 138.564) < .001);
  assert.ok(Math.abs(triangle.h - 67.5) < .001);
  assert.ok(Math.abs(pentagram.w - 152.169) < .001);
  assert.ok(Math.abs(pentagram.h - 81.4058) < .001);
  assert.match(pentagram.vector.data, /L 98\.185[\d.]* 27\.889/);
  star.innerRadius = .33;
  const edited = await exportPackage(host.api, [frame], signal);
  assert.notEqual(decodeExchange(edited.bytes).value.documents[0].slides[0].nodes[1].vector.data, pentagram.vector.data);
});

test('a template series uses the published card-series path in both directions', async () => {
  const shape = { id: 'shape', type: 'rect', name: 'Poster', x: 10, y: 12, w: 80, h: 48, fillType: 'solid', fill: '#227744' };
  const canvases = [
    { id: 'cover', label: 'Cover', width: 300, height: 400, background: '#ecccee', elements: [shape] },
    { id: 'details', label: 'Details', width: 480, height: 220, background: '#aed9dd', elements: [{ ...shape, name: 'Price' }] },
  ];
  const template = { ...canvases[1], id: 'poster-template', title: 'Poster series', type: 'template', activeSlideIndex: 1, slides: canvases };
  const result = await encodeKartochnayaSnapshotWithImages(template,
    { createdAt: '2026-12-01T00:00:00.000Z', allSlides: true });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));

  const host = mockHost({ imageDimensions: dimensions, fontNames: fonts });
  const plan = await planImport(host.api, result.bytes, signal, () => {});
  assert.equal(plan.documents[0].kind, 'card');
  assert.equal(applyImport(host.api, plan, '', () => true, []).count, 2);
  const frames = host.api.currentPage.children;
  assert.deepEqual(frames.map(frame => [frame.name, frame.width, frame.height]), [['Cover', 300, 400], ['Details', 480, 220]]);
  frames[1].children[0].name = 'Updated in Figma';

  const exported = await exportPackage(host.api, frames, signal, undefined, { series: true });
  const review = await planKartochnayaImport(exported.bytes);
  let id = 0;
  const copies = await stageKartochnayaDocuments(review, {
    projectId: 'target-project', destinationType: 'template', generateId: () => 'copy-' + ++id,
  });
  assert.equal(copies.length, 1);
  const [copy] = copies;
  assert.equal(copy.title, template.title);
  assert.equal(copy.type, 'template');
  assert.deepEqual(copy.slides.map(s => [s.label, s.width, s.height, s.background, s.elements[0].name]),
    [['Cover', 300, 400, '#ecccee', 'Poster'], ['Details', 480, 220, '#aed9dd', 'Updated in Figma']]);
});
