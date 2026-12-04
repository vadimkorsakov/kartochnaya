import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedParagraphs, listSource, native } from '../../../scripts/figma-f4b/fixtures.mjs';
import { encodeKartochnayaSnapshot } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { exportPackage } from '../src/export.ts';
import { applyImport } from '../src/import.ts';
import { planImport } from '../src/preflight.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };
const bytes = () => {
  const result = encodeKartochnayaSnapshot(native, { createdAt: '2026-12-04T00:00:00.000Z' });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return result.bytes;
};
function host() {
  return mockHost({ fontNames: ['Regular', 'Bold'].map(style => ({ family: 'Arial', style })) });
}

test('F4b creates native lists and decorations, and diagnostically exports current edits', async () => {
  const h = host();
  const plan = await planImport(h.api, bytes(), signal, () => {});
  assert.equal((await plan.fonts.check([], signal)).missing.length, 0);
  assert.equal(h.stats.creates, 0);
  h.faults.load = () => assert.fail('font load after creating a node');
  const result = applyImport(h.api, plan, '', () => true, []);
  assert.equal(result.count, 1);
  const [frame] = h.api.currentPage.children;
  const [list, deco] = frame.children;
  assert.equal(list.characters, listSource);
  assert.equal(list.listRanges.length, expectedParagraphs.length);
  assert.deepEqual(list.listRanges.map(({ start, end, listOptions }) => ({ start, end, list: listOptions.type })), expectedParagraphs);
  assert.equal(list.runs[0].fontName.style, 'Bold');
  assert.equal(deco.textDecorationStyle, 'WAVY');
  assert.equal(deco.runs[0].textDecorationStyle, 'DOTTED');
  assert.equal(deco.runs[0].textDecorationColor.value.opacity, .65);
  assert.equal(deco.runs[1].textDecorationStyle, 'SOLID');
  assert.deepEqual(deco.runs[1].textDecorationColor, { value: 'AUTO' });
  assert.equal(deco.runs[2].textDecoration, 'STRIKETHROUGH');

  list.characters += 'Новый абзац';
  list.setRangeListOptions(expectedParagraphs[0].start, expectedParagraphs[0].end, { type: 'ORDERED' });
  deco.setRangeTextDecorationStyle(5, 11, 'WAVY');
  const output = decodeExchange((await exportPackage(h.api, [frame], signal)).bytes).value;
  const [liveList, liveDeco] = output.documents[0].slides[0].nodes;
  assert.equal(liveList.text.value, listSource + 'Новый абзац');
  assert.deepEqual(liveList.text.paragraphs, [{ ...expectedParagraphs[0], list: 'ORDERED' }, ...expectedParagraphs.slice(1)]);
  assert.equal(liveDeco.text.runs.find(run => run.start === 5).underline.pattern, 'WAVY');
  assert.equal(h.stats.commits, 1);
  list.setRangeListSpacing(expectedParagraphs[0].start, expectedParagraphs[0].end, 15);
  await assert.rejects(exportPackage(h.api, [frame], signal), error => error.code === 'export.unsupported');
});

test('F4b rolls back a failed native list write after successful font preflight', async () => {
  const h = host();
  const sentinel = h.sentinel();
  const plan = await planImport(h.api, bytes(), signal, () => {});
  await plan.fonts.check([], signal);
  h.faults.textList = true;
  const result = applyImport(h.api, plan, '', () => true, []);
  assert.equal(result.failed, true);
  assert.deepEqual(result.diagnostics.map(item => item.code), ['projection.host-error', 'rollback.complete']);
  assert.deepEqual(h.api.currentPage.children, [sentinel]);
  assert.equal(h.stats.commits, 0);
});
