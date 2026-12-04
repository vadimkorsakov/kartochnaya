import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { decodeBytes, encodeBytes, inverse, multiply, validatePacket } from './exchange.ts';
import { fromExchange, toExchange } from './kartochnaya.mjs';
import { layer, missingFont, series, template } from './fixtures/model.mjs';
import { preflightFonts } from './plugin/adapter.ts';

const convert = (packet: unknown, reservedIds: string[] = []) => {
  let index = 0;
  return fromExchange(packet, { projectId: 'next-project', now: 1, generateId: () => 'new-' + ++index, reservedIds });
};

test('exports real document fields, normalized rich ranges, graph, resource and stacking without mutating source', () => {
  const saved = structuredClone(template);
  const packet = toExchange([template]);
  const slide = packet.documents[0].slides[0];
  assert.equal(slide.width, 420);
  assert.deepEqual(slide.background, { color: '#e8eefb', opacity: .93 });
  assert.equal(packet.assets.length, 1);
  const [background, group] = slide.nodes;
  assert.equal(background.kind, 'rect');
  assert.equal(group.kind, 'group');
  assert.deepEqual(group.children.map(n => n.name), template.elements.slice(1, 4).map(n => n.name).concat('Вложенная группа'));
  const [, image, body, nested] = group.children;
  assert.equal(image.kind, 'rect');
  assert.equal(image.meta?.clipBase, group.children[0].id);
  assert.equal(image.image?.mode, 'FIT');
  assert.equal(nested.kind, 'group');
  const second = nested.children[0];
  assert.equal(second.kind, 'rect');
  assert.equal(second.image?.id, image.image?.id);
  assert.equal(body.kind, 'text');
  assert.equal(body.text?.runs.find(r => r.start === 1)?.font.style, 'Bold');
  assert.equal(body.text?.value.slice(1, 6), '👩‍💻');
  assert.deepEqual(template, saved);
  assert.deepEqual(validatePacket(JSON.parse(JSON.stringify(packet))).packet, packet);
});

test('mirrors active slide, allocates fresh IDs, validates graph and preserves an unambiguous clipping link', () => {
  const packet = toExchange([series]);
  assert.deepEqual(packet.documents[0].slides.map(s => s.width), [320, 420]);
  const { documents: [doc], integrity } = convert(packet);
  assert.equal(doc.projectId, 'next-project');
  assert.deepEqual(doc.elements, doc.slides[0].elements);
  assert.notEqual(doc.slides[0].elements[0].id, doc.slides[1].elements[0].id);
  assert.equal(doc.elements[2].clipBaseId, doc.elements[1].id);
  assert.deepEqual(integrity.errors, []);
  assert.deepEqual(integrity.warnings, []);
  assert.throws(() => convert(packet, ['new-1']), /Конфликт/);
});

test('reads historical optional fields and reports unsupported linked boundary text on copies', () => {
  const linked = JSON.parse(readFileSync(new URL('../../tests/fixtures/linked-document.json', import.meta.url), 'utf8')).document;
  const snapshot = structuredClone(linked);
  const { documents, diagnostics } = convert(toExchange([linked]));
  assert.equal(documents[0].elements.length, 2);
  assert.ok(diagnostics.some(e => e.code === 'boundary-detached'));
  assert.ok(diagnostics.some(e => e.code === 'non-horizontal-text-approximated'));
  assert.deepEqual(linked, snapshot);
  const legacy = { id: 'legacy', title: 'Старая карточка', type: 'card', width: 100, height: 100, elements: [] };
  assert.equal(convert(toExchange([legacy])).documents[0].slides.length, 1);
});

test('preserves flat stacking of historically interleaved groups and inherited flags', () => {
  const previous = structuredClone(template);
  previous.groups[0].visible = false;
  previous.groups[0].locked = true;
  previous.elements.splice(3, 0, layer('Между группами'));
  const packet = toExchange([previous]);
  assert.ok(packet.diagnostics.some(w => w.code === 'interleaved-groups-flattened'));
  const nodes = packet.documents[0].slides[0].nodes;
  assert.deepEqual(nodes.map(n => n.id), previous.elements.map(n => n.id));
  assert.equal(nodes[1].visible, false);
  assert.equal(nodes[1].locked, true);
});

test('native edits win while independent paragraph data survives paint and geometry edits', () => {
  const packet = toExchange([template]);
  const group = packet.documents[0].slides[0].nodes[1];
  assert.equal(group.kind, 'group');
  const node = group.children[2];
  assert.equal(node.kind, 'text');
  assert.ok(node.text);
  node.text.base.fill = { color: '#ff0000', opacity: .9 };
  node.text.runs[0].fill = { color: '#ff0000', opacity: .9 };
  node.transform[0][2] = 39;
  const a = convert(packet).documents[0].elements[3];
  assert.equal(a.textColor, '#ff0000');
  assert.equal(a.x, 39);
  assert.ok(a.paragraphRuns?.length);
  assert.equal(a.autoFontSize, false);
  node.text.value = 'Изменено в Figma';
  node.text.runs = [];
  const b = convert(packet);
  assert.equal(b.documents[0].elements[3].text, 'Изменено в Figma');
  assert.equal(b.documents[0].elements[3].paragraphRuns, undefined);
  assert.ok(b.diagnostics.some(d => d.code === 'stale-text-metadata'));
});

test('copied provenance never redirects links and deleted or reordered bases detach', () => {
  const packet = toExchange([template]);
  const group = packet.documents[0].slides[0].nodes[1];
  assert.equal(group.kind, 'group');
  const base = group.children[0], image = group.children[1];
  const duplicate = { ...base, id: 'copy-of-origin' };
  group.children.push(duplicate);
  assert.equal(convert(packet).documents[0].elements[2].clipBaseId, undefined);
  group.children.pop();
  group.children.splice(0, 2, image, base);
  assert.ok(convert(packet).diagnostics.some(d => d.code === 'clip-link-detached'));
});

test('rejects invalid hashes, image references, malformed binary and unsafe graph or geometry', () => {
  const packet = toExchange([template]);
  const bad = structuredClone(packet);
  bad.assets[0].id = '0'.repeat(64);
  assert.throws(() => validatePacket(bad), /SHA-256/);
  const blank = structuredClone(packet);
  blank.assets = [];
  assert.throws(() => validatePacket(blank), /изображение/);
  const graph = structuredClone(packet);
  graph.documents[0].slides[0].nodes.push(graph.documents[0].slides[0].nodes[0]);
  assert.throws(() => validatePacket(graph), /граф/);
  const node = packet.documents[0].slides[0].nodes[0];
  assert.equal(node.kind, 'rect');
  node.transform[0][0] = NaN;
  assert.throws(() => validatePacket(packet), /слой/);
  assert.throws(() => decodeBytes('AAAA AA='), /Base64/);
  assert.throws(() => decodeBytes('Zh=='), /Base64/);
  assert.deepEqual(decodeBytes(encodeBytes(new Uint8Array([0, 255, 7, 42, 11]))), new Uint8Array([0, 255, 7, 42, 11]));
});

test('checks UTF-16 boundaries and ignores unknown content fields during conversion', () => {
  const packet = toExchange([template]);
  const group = packet.documents[0].slides[0].nodes[1];
  assert.equal(group.kind, 'group');
  const text = group.children[2];
  assert.equal(text.kind, 'text');
  assert.ok(text.text);
  Object.assign(text, JSON.parse('{"unknown":"ignored","__proto__":{"unsafe":true}}'));
  assert.equal(Object.hasOwn(convert(packet).documents[0].elements[3], 'unknown'), false);
  text.text.runs[1].start = 2;
  assert.throws(() => validatePacket(packet), /слой/);
});

test('font preflight never loads substitutions without explicit instruction', async () => {
  const loads: string[] = [];
  const api = {
    listAvailableFontsAsync: async () => [{ fontName: { family: 'Inter', style: 'Regular' } }],
    loadFontAsync: async (font: { family: string; style: string }) => loads.push(font.family + '/' + font.style),
  } as unknown as PluginAPI;
  const packet = toExchange([missingFont]);
  assert.ok((await preflightFonts(api, packet)).diagnostics.some(d => d.code === 'font-missing'));
  assert.deepEqual(loads, []);
  assert.ok((await preflightFonts(api, packet, { family: 'Inter', style: 'Regular' })).diagnostics.some(d => d.code === 'font-substituted'));
  assert.deepEqual(loads, ['Inter/Regular']);
});

test('inverts canvas-relative geometry including a reflection', () => {
  const matrix = [[0, 1, 30], [1, 0, -20]] as const;
  const result = multiply(structuredClone(matrix), inverse(structuredClone(matrix)));
  assert.deepEqual(result, [[1, 0, 0], [0, 1, 0]]);
});

test('imports the observed native Figma edit from the read-only adapter capture', () => {
  const snapshot = JSON.parse(readFileSync(new URL('./fixtures/figma-native.f0.json', import.meta.url), 'utf8'));
  const { documents: [doc], integrity } = convert(snapshot);
  const edit = doc.elements.find(node => node.name === 'Дубликат для проверки metadata');
  assert.equal(edit.text, 'Правка из Figma · 👩‍💻');
  assert.equal(edit.textColor, '#e33e47');
  assert.equal(edit.x, 52.25);
  assert.deepEqual(integrity.errors, []);
});
