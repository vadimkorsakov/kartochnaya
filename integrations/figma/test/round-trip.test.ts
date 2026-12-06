import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeKartochnayaSnapshotWithImages } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { exchangeFontKey, planKartochnayaImport, stageKartochnayaDocuments } from '../../../src/exchange/adapters/kartochnaya-import.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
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
  assert.ok(Math.abs(changedText.lineHeight * changedText.fontSize - text.lineHeight.value) < 1e-8);
  assert.equal(JSON.stringify(combined), prior);
});
