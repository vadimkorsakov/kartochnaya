import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedParagraphs, limitations, listSource, native } from '../scripts/figma-f4b/fixtures.mjs';
import { encodeKartochnayaSnapshot } from '../src/exchange/adapters/kartochnaya-export.mjs';
import { EXCHANGE_VERSION, TYPOGRAPHY_VERSION, decodeExchange, encodeExchange, exchangeSchema, typographyEnvelope } from '../src/exchange/index.mjs';
import { checkedPayload, inspectZip, sha256Hex, writeZip } from '../src/exchange/zip.mjs';
import { EXCHANGE_LIMITS } from '../src/exchange/data.mjs';
import { minimalFixture } from '../scripts/exchange/fixtures.mjs';

const createdAt = '2026-12-04T00:00:00.000Z';
const encode = source => encodeKartochnayaSnapshot(source, { createdAt });
const bytes = () => {
  const result = encode(native);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return result.bytes;
};
function editManifest(packet, mutate) {
  const contents = new Map([...inspectZip(packet, EXCHANGE_LIMITS)].map(([path, entry]) => [path, checkedPayload(entry)]));
  const manifest = JSON.parse(new TextDecoder().decode(contents.get('manifest.json')));
  mutate(manifest, contents);
  contents.set('manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
  return writeZip(contents, EXCHANGE_LIMITS);
}

test('F4b keeps the original UTF-16 text, native paragraph boundaries and resolved underline inheritance', () => {
  const original = structuredClone(native);
  const first = bytes();
  assert.deepEqual(bytes(), first);
  assert.deepEqual(native, original);
  const { value, manifest } = decodeExchange(first);
  assert.deepEqual(manifest.version, TYPOGRAPHY_VERSION);
  assert.deepEqual(manifest.minReader, TYPOGRAPHY_VERSION);
  assert.deepEqual(manifest.requiredCapabilities, ['text.lists', 'text.underline']);
  const [list, deco] = value.documents[0].slides[0].nodes;
  assert.equal(list.text.value, listSource);
  assert.deepEqual(list.text.paragraphs, expectedParagraphs);
  assert.deepEqual(list.text.runs.map(({ start, end }) => listSource.slice(start, end)), ['Маркер']);
  assert.deepEqual(deco.text.base.underline, { pattern: 'WAVY', color: { color: '#304bc2', opacity: .65 } });
  assert.deepEqual(deco.text.runs[0].underline, { pattern: 'DOTTED', color: { color: '#a22d36', opacity: .65 } });
  assert.equal(deco.text.runs[1].underline, undefined);
  assert.equal(deco.text.runs[2].decoration, 'STRIKETHROUGH');
  assert.deepEqual(encodeExchange(value).bytes, first);

  const plain = encodeExchange(minimalFixture());
  assert.deepEqual(plain.manifest.version, EXCHANGE_VERSION);
  assert.deepEqual(plain.manifest.minReader, EXCHANGE_VERSION);
  const schema = exchangeSchema();
  assert.equal(schema.$defs.text.properties.paragraphs.maxItems, 4000);
  assert.equal(schema.$defs.listParagraph.additionalProperties, false);
});

test('F4b rejects a version or capability mismatch on both writer and reader', () => {
  const packet = bytes();
  const invalid = [
    [manifest => { manifest.minReader.minor = 0; }, 'capability.version'],
    [manifest => { manifest.version.minor = 0; }, 'version.unsupported'],
    [manifest => { manifest.requiredCapabilities = ['text.underline']; }, 'capability.required'],
    [manifest => { manifest.requiredCapabilities = ['text.lists']; }, 'capability.required'],
  ];
  for (const [mutate, code] of invalid) {
    const value = decodeExchange(packet).value;
    mutate(value);
    assert.throws(() => encodeExchange(value), error => error.diagnostic?.code === code);
    assert.throws(() => decodeExchange(editManifest(packet, mutate)), error => error.diagnostic?.code === code);
  }
  assert.throws(() => decodeExchange(editManifest(packet, (manifest, contents) => {
    const descriptor = manifest.documents[0];
    const raw = JSON.parse(new TextDecoder().decode(contents.get(descriptor.path)));
    raw.slides[0].nodes[0].text.paragraphs[0].start++;
    const modified = new TextEncoder().encode(JSON.stringify(raw));
    contents.set(descriptor.path, modified);
    descriptor.bytes = modified.length;
    descriptor.sha256 = sha256Hex(modified);
  })), error => error.diagnostic?.code === 'text.paragraph-range');
});

test('F4b keeps custom list settings in recovery data and native underline metrics', () => {
  const result = encode(limitations);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.diagnostics.filter(item => item.code === 'text.paragraph-recovery').length, 4);
  assert.ok(result.diagnostics.some(item => item.code === 'text.baseline-recovery'));
  const [document] = decodeExchange(result.bytes).value.documents;
  assert.deepEqual(document.slides[0].nodes[4].text.base.underline, { thickness: 2, offset: 4 });
  const value = decodeExchange(bytes()).value;
  value.documents[0].slides[0].nodes[0].text.paragraphs[0].counterStart = 2;
  assert.throws(() => encodeExchange(value), error => error.diagnostic?.code === 'value.unexpected-field');
});

test('F6 explicitly gates clipping and keeps legacy packages unchanged', () => {
  const ordinary = decodeExchange(bytes()).value;
  const clipped = structuredClone(ordinary);
  const text = clipped.documents[0].slides[0].nodes[0].text;
  text.clip = true;
  Object.assign(clipped, typographyEnvelope(clipped.documents));
  const packet = encodeExchange(clipped);
  assert.deepEqual(packet.manifest.requiredCapabilities, ['text.clip', 'text.lists', 'text.underline']);
  assert.equal(decodeExchange(packet.bytes).value.documents[0].slides[0].nodes[0].text.clip, true);
  assert.throws(() => decodeExchange(editManifest(packet.bytes, manifest => {
    manifest.requiredCapabilities = manifest.requiredCapabilities.filter(capability => capability !== 'text.clip');
  })), error => error.diagnostic?.code === 'capability.required');
  assert.throws(() => encodeExchange({ ...clipped, documents: ordinary.documents }),
    error => error.diagnostic?.code === 'capability.unused');
  assert.equal(ordinary.documents[0].slides[0].nodes[0].text.clip, undefined);
  assert.deepEqual(encodeExchange(ordinary).bytes, bytes());
});
