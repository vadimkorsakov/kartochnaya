import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { encodeKartochnayaSnapshot } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { createdAt, mixed, missing } from '../../../scripts/figma-f4a/fixtures.mjs';
import { exportPackage } from '../src/export.ts';
import { applyImport } from '../src/import.ts';
import { planImport } from '../src/preflight.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };
const encode = source => {
  const result = encodeKartochnayaSnapshot(source, { createdAt });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return result.bytes;
};
const fonts = [
  { family: 'Arial', style: 'Regular' }, { family: 'Arial', style: 'Bold' },
  { family: 'Times New Roman', style: 'Italic' },
];

test('F4a projects text natively after all effective faces load and exports live edits', async () => {
  const host = mockHost({ fontNames: fonts });
  const plan = await planImport(host.api, encode(mixed), signal, () => {});
  assert.deepEqual((await plan.fonts.check([], signal)).missing, []);
  assert.deepEqual(host.stats.loads, fonts);
  assert.equal(host.stats.creates, 0);
  host.faults.load = () => { throw new Error('font load after preflight'); };
  const applied = applyImport(host.api, plan, '', () => true, []);
  assert.equal(applied.count, 1);
  const [frame] = host.api.currentPage.children;
  const [, plain, formatted, reflected, overflow, empty] = frame.children;
  const original = mixed.document.elements[2];
  assert.equal(formatted.type, 'TEXT');
  assert.equal(formatted.characters, original.text);
  assert.equal(formatted.textAutoResize, 'NONE');
  assert.deepEqual([formatted.width, formatted.height], [180, 148]);
  assert.equal(formatted.textAlignHorizontal, 'JUSTIFIED');
  assert.equal(formatted.textAlignVertical, 'CENTER');
  assert.deepEqual(formatted.runs[1].lineHeight, { unit: 'PERCENT', value: 150 });
  assert.deepEqual(formatted.runs[2].letterSpacing, { unit: 'PIXELS', value: -.5 });
  assert.equal(formatted.runs[0].textDecoration, 'UNDERLINE');
  assert.equal(formatted.runs[1].fontName.family, 'Times New Roman');
  assert.equal(reflected.relativeTransform[0][0] < 0, true);
  assert.equal(reflected.locked, true);
  assert.equal(overflow.height, 35);
  assert.equal(empty.visible, false);

  plain.characters = 'Новое 👩‍💻\n';
  plain.fontSize = 31;
  plain.x += 8;
  formatted.runs[0].fills[0].opacity = .25;
  const { bytes } = await exportPackage(host.api, [frame], signal);
  const [, newPlain, newFormatted] = decodeExchange(bytes).value.documents[0].slides[0].nodes;
  assert.equal(newPlain.text.value, 'Новое 👩‍💻\n');
  assert.equal(newPlain.text.base.size, 31);
  assert.equal(newPlain.transform[0][2], plain.x);
  assert.equal(newFormatted.text.runs[0].fill.opacity, .25);
  assert.equal(newFormatted.text.runs[2].font.family, 'Times New Roman');
  assert.equal(newFormatted.text.value, original.text);
  assert.deepEqual(host.stats.loads, fonts);
});

test('F4a requires an explicit substitute for the missing face and rolls back a failed range write', async () => {
  const host = mockHost({ fontNames: fonts });
  const sentinel = host.sentinel();
  const plan = await planImport(host.api, encode(missing), signal, () => {});
  const review = await plan.fonts.check([], signal);
  const from = { family: 'Courier New', style: 'Bold' };
  assert.deepEqual(review.missing, [{ face: from, reason: 'family' }]);
  assert.equal(host.stats.creates, 0);
  assert.deepEqual((await plan.fonts.check([{ from, to: fonts[1] }], signal)).missing, []);
  assert.equal(applyImport(host.api, plan, '', () => true, []).count, 1);
  const [, frame] = host.api.currentPage.children;
  assert.deepEqual(frame.children[0].fontName, fonts[1]);
  const next = await planImport(host.api, encode(mixed), signal, () => {});
  await next.fonts.check([], signal);
  host.faults.textRange = true;
  const failure = applyImport(host.api, next, '', () => true, []);
  assert.equal(failure.failed, true);
  assert.deepEqual(failure.diagnostics.map(item => item.code), ['projection.host-error', 'rollback.complete']);
  assert.deepEqual(host.api.currentPage.children, [sentinel, frame]);
  assert.equal(host.stats.commits, 1);
});
