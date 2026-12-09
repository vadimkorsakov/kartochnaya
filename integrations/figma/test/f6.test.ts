import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeExchange, encodeExchange } from '../../../src/exchange/index.mjs';
import { encodeKartochnayaSnapshot } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { fixtureEnvelope } from '../../../scripts/exchange/fixtures.mjs';
import { createdAt, mixed } from '../../../scripts/figma-f4a/fixtures.mjs';
import { expectedParagraphs, listSource, native } from '../../../scripts/figma-f4b/fixtures.mjs';
import { exportPackage } from '../src/export.ts';
import { applyImport } from '../src/import.ts';
import { planImport } from '../src/preflight.ts';
import { command, nextChunk, sha256Hex, Transfer } from '../src/protocol.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };
const encode = source => {
  const result = encodeKartochnayaSnapshot(source, { createdAt });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return result.bytes;
};
async function importPlan(host, bytes) {
  const plan = await planImport(host.api, bytes, signal, () => {});
  assert.deepEqual((await plan.fonts.check([], signal)).missing, []);
  return plan;
}

test('F2-QA-01 exports variable named faces with live ranges and warns about changed or unverified axes', async () => {
  const regular = { family: 'Inter', style: 'Regular' };
  const bold = { family: 'Inter', style: 'Bold' };
  const staticFont = { family: 'Arial', style: 'Regular' };
  const namedVariations = {
    [JSON.stringify(['Inter', 'Regular'])]: { wght: 400, opsz: 14, slnt: 0 },
    [JSON.stringify(['Inter', 'Bold'])]: { wght: 700, opsz: 14, slnt: 0 },
  };
  const host = mockHost({ fontNames: [regular, bold, staticFont], namedVariations });
  const scene = host.sentinel();
  const layer = host.api.createText();
  scene.appendChild(layer);
  layer.fontName = regular;
  layer.characters = 'Мир 👩‍💻 Latin';
  layer.textAutoResize = 'NONE';
  layer.setRangeFontName(0, 3, bold);
  layer.setRangeFontName(4, 9, staticFont);
  assert.ok((await exportPackage(host.api, [scene], signal)).diagnostics.some(d => d.code === 'export.font-axes-unverified'));

  const base = { font: regular, size: 12, lineHeight: 'auto', letterSpacing: 0, decoration: 'NONE' };
  const packet = encodeExchange({ ...fixtureEnvelope(), assets: [], documents: [{
    id: 'named', name: 'Named faces', kind: 'card', slides: [{ id: 'faces', name: 'Faces', width: 300, height: 100,
      nodes: [{ id: 'text', name: 'Text', kind: 'text', w: 200, h: 60, visible: true, locked: false, opacity: 1,
        transform: [[1, 0, 3], [0, 1, 5]], text: { value: layer.characters, base, align: 'LEFT', vertical: 'TOP',
          runs: [{ ...base, font: bold, start: 0, end: 3 }, { ...base, font: staticFont, start: 4, end: 9 }] } }],
    }],
  }] }).bytes;
  const planned = await importPlan(host, packet);
  assert.equal(applyImport(host.api, planned, '', () => true, []).count, 1);
  const added = host.api.currentPage.children.at(-1);
  const before = host.stats.creates;
  const live = async () => decodeExchange((await exportPackage(host.api, [added], signal)).bytes).value.documents[0].slides[0].nodes[0].text;
  const once = await live();
  assert.deepEqual((await live()).runs, once.runs);
  assert.deepEqual(once.runs.slice(0, 3).map(run => run.font), [bold, regular, staticFont]);
  assert.equal(once.value, layer.characters);
  assert.equal(host.stats.creates, before);
  const restarted = mockHost({ fontNames: [regular, bold, staticFont], namedVariations });
  assert.ok((await exportPackage(restarted.api, [added], signal)).diagnostics.some(d => d.code === 'export.font-axes-unverified'));
  assert.equal(restarted.stats.creates, 0);

  const body = added.children[0];
  body.setRangeFontName(0, 3, { ...bold, variationSettings: { opsz: 18 } });
  assert.ok((await exportPackage(host.api, [added], signal)).diagnostics.some(d =>
    d.code === 'export.font-axes' && d.path.endsWith('/runs/0/font') && d.detail.includes('opsz=18')));
  body.setRangeFontName(0, 3, { ...bold, variationSettings: { wght: 735 } });
  assert.ok((await exportPackage(host.api, [added], signal)).diagnostics.some(d => d.code === 'export.font-axes'));
  body.setRangeFontName(0, 3, { ...bold, variationSettings: { wght: Infinity } });
  await assert.rejects(exportPackage(host.api, [added], signal), { code: 'export.font-descriptor' });
  body.setRangeFontName(0, 3, bold);
  assert.deepEqual((await live()).runs, once.runs);
});

test('F2-QA-01 exports native Inter Black in a fresh session and distinguishes verified and changed axes', async () => {
  const black = { family: 'Inter', style: 'Black' };
  const defaults = { slnt: 0, wght: 900 };
  const host = mockHost({
    fontNames: [black],
    namedVariations: { [JSON.stringify(['Inter', 'Black'])]: defaults },
  });
  const frame = host.sentinel();
  const layer = host.api.createText();
  layer.characters = 'Black';
  layer.textAutoResize = 'NONE';
  layer.fontName = black;
  frame.appendChild(layer);
  const before = host.stats.creates;
  assert.ok((await exportPackage(host.api, [frame], signal)).diagnostics.some(d =>
    d.code === 'export.font-axes-unverified' && d.detail === 'Inter / Black · slnt=0, wght=900'));
  assert.equal(host.stats.creates, before);

  const restarted = mockHost({ fontNames: [{ ...black, variationSettings: { wght: 900, slnt: 0 } }] });
  const exportLive = () => exportPackage(restarted.api, [frame], signal);
  const output = decodeExchange((await exportLive()).bytes).value;
  assert.deepEqual(output.documents[0].slides[0].nodes[0].text.base.font, black);

  const incompleteCatalog = mockHost({ fontNames: [{ ...black, variationSettings: { wght: 900 } }] });
  assert.ok((await exportPackage(incompleteCatalog.api, [frame], signal)).diagnostics.some(d => d.code === 'export.font-axes-unverified'));

  layer.fontName = { ...black, variationSettings: { slnt: -3 } };
  assert.ok((await exportLive()).diagnostics.some(d =>
    d.code === 'export.font-axes' && d.detail === 'Inter / Black · slnt=-3, wght=900'));
  assert.deepEqual(layer.fontName.variationSettings, { slnt: -3, wght: 900 });
  assert.equal(layer.characters, 'Black');
  assert.deepEqual(frame.children, [layer]);
  assert.deepEqual([restarted.stats.creates, restarted.stats.commits, restarted.stats.removes.length], [0, 0, 0]);
});

test('F2-QA-02 preserves exact bytes and rejects gaps, duplicate offsets, corrupt data and mixed profiles', () => {
  const size = 5 * 1024 ** 2 + 11;
  const source = Uint8Array.from({ length: size }, (_, i) => (i * 19 ^ i >>> 8) & 255);
  const sha = sha256Hex(source);
  const chunkSize = 512 * 1024;
  const transfer = new Transfer(size, sha, chunkSize);
  const first = nextChunk(source, 0, chunkSize);
  const header = { v: 1, session: 'a'.repeat(32), request: 1, seq: 1, offset: 0 };
  assert.equal(command({ ...header, kind: 'chunk', bytes: first }), false);
  assert.equal(command({ ...header, kind: 'probe-chunk', bytes: first }), true);
  assert.throws(() => transfer.append(chunkSize, first), { code: 'transport.sequence' });
  assert.throws(() => transfer.append(0, nextChunk(source, 0)), { code: 'transport.sequence' });
  assert.throws(() => transfer.finish(), { code: 'transport.incomplete' });
  transfer.append(0, first);
  assert.throws(() => transfer.append(0, first), { code: 'transport.sequence' });
  for (let offset = chunkSize; offset < size; offset += chunkSize) transfer.append(offset, nextChunk(source, offset, chunkSize));
  assert.deepEqual(transfer.finish(), source);
  transfer.bytes[0] ^= 1;
  assert.throws(() => transfer.finish(), { code: 'transport.hash' });
});

const textFonts = [
  { family: 'Arial', style: 'Regular' }, { family: 'Arial', style: 'Bold' }, { family: 'Times New Roman', style: 'Italic' },
];

test('F4a-QA-01/02 clamps alignment to the measured host height, clips overflow and reverses the live geometry', async () => {
  const host = mockHost({ fontNames: textFonts });
  const fixture = structuredClone(mixed);
  const original = fixture.document.elements[2];
  original.rotation = 15;
  original.flipX = true;
  original.opacity = 67;
  const immutable = structuredClone(fixture);
  host.faults.textNaturalHeight = node => node.characters === original.text ? 170 : node.height;
  host.faults.textInkWidth = node => node.characters.startsWith('One two') ? 4 : 0;
  const plan = await importPlan(host, encode(fixture));
  const result = applyImport(host.api, plan, '', () => true, []);
  assert.equal(result.count, 1, JSON.stringify(result.diagnostics));
  assert.deepEqual(fixture, immutable);
  const [frame] = host.api.currentPage.children;
  const [, plain, clipped, , horizontal] = frame.children;
  assert.equal(plain.type, 'TEXT');
  assert.equal(clipped.type, 'FRAME');
  assert.deepEqual([clipped.width, clipped.height, clipped.clipsContent, clipped.opacity], [180, 148, true, .67]);
  const [body] = clipped.children;
  assert.deepEqual([body.type, body.width, body.height, body.textAutoResize, body.textAlignVertical], ['TEXT', 180, 170, 'NONE', 'CENTER']);
  assert.deepEqual(horizontal.children.map(node => node.type), ['TEXT']);
  assert.equal(body.characters, original.text);
  assert.equal(clipped.relativeTransform[0][0] < 0, true);
  body.characters += 'Новое';
  clipped.x += 3;
  const restored = await exportPackage(host.api, [frame], signal);
  const output = decodeExchange(restored.bytes).value;
  assert.ok(output.requiredCapabilities.includes('text.clip'));
  const leaf = output.documents[0].slides[0].nodes[2];
  assert.deepEqual([leaf.kind, leaf.w, leaf.h, leaf.text.clip, leaf.text.value], ['text', 180, 148, true, body.characters]);
  assert.ok(Math.abs(leaf.transform[0][2] - clipped.x) < 0.001);
  const importedAgain = await importPlan(host, restored.bytes);
  assert.equal(applyImport(host.api, importedAgain, '', () => true, []).count, 1);
  assert.equal(host.api.currentPage.children.at(-1).children[2].children[0].characters, body.characters);
  body.x = 2;
  await assert.rejects(exportPackage(host.api, [frame], signal), { code: 'export.text-clip-structure' });
});

test('F4a-QA-02 rolls back a clipping frame and child with other layers on failure', async () => {
  const host = mockHost({ fontNames: textFonts });
  const sentinel = host.sentinel();
  host.faults.textNaturalHeight = node => node.height + 8;
  host.faults.undo = true;
  const result = applyImport(host.api, await importPlan(host, encode(mixed)), '', () => true, []);
  assert.equal(result.failed, true);
  assert.deepEqual(host.api.currentPage.children, [sentinel]);
  assert.ok(host.nodes.filter(node => node.type === 'FRAME' && node !== sentinel).every(node => node.removed));
});

test('F4b-QA-01/02 removes list bleed on the empty line and ordinary tail without rewriting UTF-16', async () => {
  const host = mockHost({ fontNames: textFonts });
  host.faults.listBleed = true;
  const result = applyImport(host.api, await importPlan(host, encode(native)), '', () => true, []);
  assert.equal(result.count, 1, JSON.stringify(result.diagnostics));
  const [frame] = host.api.currentPage.children;
  const [layer] = frame.children;
  assert.equal(layer.characters, listSource);
  const empty = listSource.indexOf('\n\n') + 1, tail = listSource.indexOf('Хвост');
  assert.equal(layer.getRangeListOptions(empty, empty + 1).type, 'NONE');
  assert.equal(layer.getRangeListOptions(tail, listSource.length - 1).type, 'NONE');
  const output = decodeExchange((await exportPackage(host.api, [frame], signal)).bytes).value;
  assert.deepEqual(output.documents[0].slides[0].nodes[0].text.paragraphs, expectedParagraphs);
});

test('F4b-QA-01/02 rolls back if the host insists on inheriting a list into plain text', async () => {
  const host = mockHost({ fontNames: textFonts });
  host.faults.listBleed = host.faults.listCannotClear = true;
  const result = applyImport(host.api, await importPlan(host, encode(native)), '', () => true, []);
  assert.deepEqual(result.diagnostics.map(item => item.code), ['projection.list', 'rollback.complete']);
  assert.deepEqual(host.api.currentPage.children, []);
});

test('F4b-QA-03 reports native marker fidelity and carries custom color, alpha and gap for recovery', async () => {
  const host = mockHost({ fontNames: textFonts });
  const plan = await importPlan(host, encode(native));
  assert.deepEqual(plan.diagnostics.map(item => item.code), ['projection.list-markers']);
  for (const extra of [{ listMarkerColor: '#dddddd' }, { listMarkerOpacity: 60 }, { listGap: 27 }, { listMarkerScale: 180 }]) {
    const changed = structuredClone(native);
    Object.assign(changed.document.elements[0].paragraphRuns[0].style, extra);
    const result = encodeKartochnayaSnapshot(changed, { createdAt });
    assert.equal(result.ok, true);
    assert.ok(result.diagnostics.some(item => item.code === 'text.paragraph-recovery'));
  }
});

test('F4b-QA-01/02 calibrates scalar list offsets while keeping runs in UTF-16', async () => {
  const host = mockHost({ fontNames: textFonts });
  host.faults.scalarList = true;
  const result = applyImport(host.api, await importPlan(host, encode(native)), '', () => true, []);
  assert.equal(result.count, 1, JSON.stringify(result.diagnostics));
  const [frame] = host.api.currentPage.children;
  const [layer] = frame.children;
  assert.equal(layer.characters, listSource);
  assert.deepEqual(layer.listRanges.filter(range => range.listOptions.type !== 'NONE').map(range =>
    ({ start: range.start, end: range.end, list: range.listOptions.type })), expectedParagraphs);
  assert.equal(layer.runs[0].start, listSource.indexOf('Маркер'));
  assert.equal(layer.runs[0].fontName.style, 'Bold');
  const output = decodeExchange((await exportPackage(host.api, [frame], signal)).bytes).value;
  assert.deepEqual(output.documents[0].slides[0].nodes[0].text.paragraphs, expectedParagraphs);
  const reopened = decodeExchange((await exportPackage({ ...host.api }, [frame], signal)).bytes).value;
  assert.deepEqual(reopened.documents[0].slides[0].nodes[0].text.paragraphs, expectedParagraphs);
});
