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
