import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogueFixture } from '../../../scripts/figma-round-trip/extended-fixtures.mjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { packetRecovery } from '../../../src/exchange/recovery.mjs';
import { encodeKartochnayaSnapshot } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { planKartochnayaImport } from '../../../src/exchange/adapters/kartochnaya-import.mjs';
import { planImport } from '../src/preflight.ts';
import { applyImport } from '../src/import.ts';
import { exportPackage } from '../src/export.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };
const encode = document => {
  const result = encodeKartochnayaSnapshot(document, { createdAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return result.bytes;
};
async function apply(api, input) {
  const plan = await planImport(api, input, signal, () => {});
  assert.deepEqual((await plan.fonts.check([], signal)).missing, []);
  const result = applyImport(api, plan, '', () => true, []);
  assert.equal(result.failed, undefined, JSON.stringify(result.diagnostics));
  return api.currentPage.children.at(-1);
}

test('entire built-in catalogue exercises native projection and returns independent editable semantics', async () => {
  const { api } = mockHost();
  const original = encode(catalogueFixture);
  const a = await apply(api, original);
  const b = await apply(api, original);
  const changed = a.children.find(node => node.name === 'Цветок с квадратным окном');
  changed.name = 'Edited';
  changed.fills = [{ type: 'SOLID', color: { r: .4, g: .6, b: .8 } }];
  changed.x += 14;
  changed.opacity = .8;
  const result = await exportPackage(api, [a, b], signal, undefined, { series: true });
  const [document] = decodeExchange(result.bytes).value.documents;
  assert.equal(document.slides.length, 2);
  for (const slide of document.slides) {
    assert.equal(slide.nodes.length, 130);
    assert.equal(slide.nodes.filter(node => node.markers).length, 12);
    assert.equal(slide.nodes.filter(node => packetRecovery(node).shape).length, 130);
  }
  assert.notEqual(document.slides[0].nodes[0].id, document.slides[1].nodes[0].id);
  const edited = document.slides[0].nodes.find(node => node.name === 'Edited');
  assert.equal(edited.fill.color, '#6699cc');
  assert.equal(packetRecovery(edited).shape.catalogue, 'abstract7');

  const marked = a.children.find(node => node.name === 'Стрелка в конце');
  marked.children[1].x += 10;
  changed.vectorNetwork.vertices[0].x += 1;
  const damaged = a.children.find(node => node.name === 'Круг');
  damaged.setPluginData('kartofx-recovery-v1', '{"shape":{"guard":"broken","value":{"catalogue":"basic0"}}}');
  const returned = await exportPackage(api, [a], signal);
  const nodes = decodeExchange(returned.bytes).value.documents[0].slides[0].nodes;
  assert.equal(packetRecovery(nodes.find(node => node.name === 'Edited')).shape, undefined);
  assert.equal(packetRecovery(nodes.find(node => node.name === 'Круг')).shape, undefined);
  assert.equal(nodes.find(node => node.name === 'Стрелка в конце').kind, 'group');
  await planKartochnayaImport(returned.bytes);
});

test('native text metric changes invalidate autofit independently of its position and paint', async () => {
  const { api } = mockHost({ fontNames: [{ family: 'Arial', style: 'Regular' }] });
  const frame = await apply(api, encode({
    id: 'autofit', title: 'Auto', width: 400, height: 240, type: 'card', elements: [{
      type: 'text', id: 'text', name: 'Auto', x: 10, y: 10, w: 175, h: 85, visible: true,
      text: 'Editable text', fillType: 'solid', textColor: '#171b27', fontFamily: 'Arial',
      fontSize: 24, lineHeight: 1.15, exchangeAutoFit: true,
    }],
  }));
  const [text] = frame.children;
  const recovery = async () => packetRecovery(decodeExchange((await exportPackage(api, [frame], signal)).bytes)
    .value.documents[0].slides[0].nodes[0]);
  assert.equal((await recovery()).autoFit, true);
  text.x += 30;
  text.fills = [{ type: 'SOLID', color: { r: 0, g: .2, b: .4 } }];
  assert.equal((await recovery()).autoFit, true);
  text.fontSize = 25;
  assert.equal((await recovery()).autoFit, undefined);
});

test('preserves special typography and native underline ranges without replacing source Unicode', async () => {
  const { limitations } = await import('../../../scripts/figma-f4b/fixtures.mjs');
  const { exchangeFontKey, stageKartochnayaDocuments } = await import('../../../src/exchange/adapters/kartochnaya-import.mjs');
  const { api } = mockHost({ fontNames: [{ family: 'Arial', style: 'Regular' }] });
  const doc = structuredClone(limitations.document);
  Object.assign(doc.elements[5], { text: '1/2 · 9.30 · 👩‍🚀', typography: { enabled: true, rules: { fractions: true, timeColon: true } } });
  const frame = await apply(api, encode(doc));
  const result = await exportPackage(api, [frame], signal);
  const plan = await planKartochnayaImport(result.bytes);
  const faces = new Map(plan.requiredFonts.map(font => [exchangeFontKey(font),
    { family: 'Arial', weight: '400', style: 'normal' }]));
  let id = 0;
  const [returned] = await stageKartochnayaDocuments(plan, { projectId: 'target', generateId: () => 'copy-' + ++id, faces });
  const layers = returned.elements;
  assert.equal(layers[0].paragraphRuns[0].style.listStart, 4);
  assert.equal(layers[1].paragraphRuns[0].style.listMarker, '🔹');
  assert.equal(layers[2].paragraphRuns[0].style.listIndent, 21);
  assert.equal(layers[3].paragraphRuns[0].style.listKind, 'bullet');
  assert.equal(layers[4].underlineDetails.offset, 4);
  assert.equal(layers[4].underlineDetails.thickness, 2);
  assert.equal(layers[5].text, doc.elements[5].text);
  assert.equal(layers[5].typography.rules.fractions, true);
  assert.equal(layers[5].textRuns[0].style.baselineShift, 'sub');
});

test('native resizing and mixed AUTO leading return semantic text and preserve compatible effect stacks', async () => {
  const { api } = mockHost({ fontNames: [{ family: 'Arial', style: 'Regular' }] });
  const frame = await apply(api, encode({
    id: 'advanced', title: 'Advanced', width: 400, height: 240, type: 'card', elements: [
      { type: 'text', id: 'text', name: 'Auto', x: 10, y: 10, w: 175, h: 85, visible: true,
        text: 'Auto\n\nLeading', fillType: 'solid', textColor: '#171b27', fontFamily: 'Arial', fontSize: 24, lineHeight: 'auto',
        textRuns: [{ start: 6, end: 13, style: { fontSize: 30, lineHeight: 1.15 } }] },
      { type: 'rect', id: 'shape', name: 'Effects', x: 215, y: 10, w: 120, h: 85, visible: true,
        fill: '#ab92fb', fillType: 'solid', opacity: 70, effects: [
          { type: 'dropShadow', radius: 8, x: 4, y: 6 }, { type: 'layerBlur', radius: 4 },
        ] },
    ],
  }));
  const [text, shape] = frame.children;
  assert.equal(shape.effects.length, 2);
  text.textAutoResize = 'HEIGHT';
  const exported = await exportPackage(api, [frame], signal);
  const decoded = decodeExchange(exported.bytes);
  const [textItem, shapeItem] = decoded.value.documents[0].slides[0].nodes;
  assert.equal(textItem.text.base.lineHeight, 'auto');
  assert.ok(textItem.text.runs.some(run => typeof run.lineHeight === 'object' && run.lineHeight.unit === 'percent' && Math.abs(run.lineHeight.value - 115) < 1e-9));
  assert.deepEqual(shapeItem.effects.map(effect => effect.kind), ['DROP_SHADOW', 'LAYER_BLUR']);
  assert.ok(exported.diagnostics.some(warning => warning.code === 'text.fixed-box'));
  assert.ok(decoded.manifest.requiredCapabilities.includes('text.auto-line-height'));
  assert.ok(decoded.manifest.requiredCapabilities.includes('effect.alpha-shadow'));
  assert.ok(decoded.manifest.requiredCapabilities.includes('effect.stack'));
});
