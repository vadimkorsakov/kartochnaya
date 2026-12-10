import test from 'node:test';
import assert from 'node:assert/strict';
import { createSystemFonts, embeddedFontPermitted, fontFamilyLabel, systemFontReference } from '../src/render/system-fonts.mjs';

function sample(flags = 0) {
  const buffer = new ArrayBuffer(40), view = new DataView(buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, 1);
  view.setUint32(12, 0x4f532f32);
  view.setUint32(20, 28);
  view.setUint32(24, 12);
  view.setUint16(36, flags);
  return buffer;
}

test('system access is explicit, catalogs are lazy and saved references resolve exact faces', async () => {
  let queries = 0, byteReads = 0, allowLocal = false;
  const set = new Set();
  const registry = createSystemFonts({
    query: async () => { queries++; return ['Regular', 'Bold'].map(style => ({
      family: 'Sample Sans', style, fullName: 'Sample Sans ' + style, postscriptName: 'SampleSans-' + style,
      blob() { byteReads++; return new Blob([sample()]); },
    })); },
    createFace: (family, source, options) => ({ async load() {
      if (typeof source === 'string' && !allowLocal) throw Error('unavailable');
      return { family, source, ...options };
    } }), fontSet: set,
  });
  assert.equal(queries, 0);
  assert.equal(await registry.refresh(), 1);
  assert.equal(byteReads, 0);
  const [alias] = registry.families();
  assert.equal(fontFamilyLabel(alias), 'Sample Sans');
  assert.deepEqual(systemFontReference(alias).faces.map(face => face.weight), [400, 700]);
  assert.equal(await registry.request(alias, 700, 'normal').completion, true);
  assert.equal(byteReads, 1);
  assert.equal(registry.request(alias, 700, 'normal').started, false);
  assert.equal(await registry.request(alias, 900, 'normal').completion, false);
  assert.equal((await registry.portableBytes(alias, 400, 'normal')).face.postscriptName, 'SampleSans-Regular');
  allowLocal = true;
  assert.ok(await registry.attach('Other Sans', 'OtherSans-Italic', 400, 'italic'));
  assert.equal(registry.manual().length, 1);
  assert.equal(set.size, 2);
});

test('unsupported access, denied permissions and failed exact local lookups remain distinguishable', async () => {
  const createFace = () => ({ async load() { throw Error('missing'); } });
  const unavailable = createSystemFonts({ createFace, fontSet: new Set() });
  assert.equal(unavailable.supported, false);
  await assert.rejects(unavailable.refresh(), { name: 'NotSupportedError' });
  assert.equal(await unavailable.attach('Missing', 'Missing Regular', 400, 'normal'), null);
  const denied = createSystemFonts({ createFace, fontSet: new Set(), query: async () => { throw new DOMException('Denied', 'NotAllowedError'); } });
  assert.equal(denied.supported, true);
  await assert.rejects(denied.refresh(), { name: 'NotAllowedError' });
});

test('portable bundles require an inspectable editable or installable embedding flag', () => {
  for (const flags of [0, 8, 0x108]) assert.equal(embeddedFontPermitted(sample(flags)), true);
  for (const flags of [2, 4, 0x200, 0x208]) assert.equal(embeddedFontPermitted(sample(flags)), false);
  assert.equal(embeddedFontPermitted(new ArrayBuffer(2)), false);
});
