import assert from 'node:assert/strict';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { exchangeBundle } from '../scripts/exchange/bundle.mjs';
import { figmaFixture, fromF0Fixture } from '../scripts/exchange/fixtures.mjs';
import { encodeExchange } from '../src/exchange/index.mjs';

test('esbuild Figma target runs the same SHA, UTF-8 and IR/ZIP codec without host globals', async () => {
  const { code, metafile } = await exchangeBundle(new URL('../src/exchange/index.mjs', import.meta.url), {
    globalName: 'Exchange',
  });
  assert.ok(Object.keys(metafile.inputs).some(path => path.endsWith('@noble/hashes/sha2.js')));
  assert.deepEqual(Object.values(metafile.outputs).flatMap(output => output.imports), []);
  assert.doesNotMatch(code, /\brequire\(/);
  const bytes = encodeExchange(fromF0Fixture(figmaFixture('desktop'))).bytes;
  const sandbox = createContext();
  runInContext(code, sandbox);
  const result = runInContext(`
    for (const name of ['figma', 'document', 'Blob', 'File', 'Buffer', 'process', 'crypto', 'TextEncoder', 'TextDecoder']) {
      if (typeof globalThis[name] !== 'undefined') throw new Error(name);
    }
    const input = Uint8Array.from(${JSON.stringify([...bytes])});
    const result = Exchange.decodeExchange(input);
    ({
      bytes: Exchange.encodeExchange(result.value).bytes,
      text: result.value.documents[0].slides[0].nodes[1].children[2].text.value,
      hash: result.value.assets[0].id,
    })
  `, sandbox, { timeout: 5000 });
  assert.deepEqual(new Uint8Array(result.bytes), bytes);
  assert.match(result.text, /👩‍💻.*e\u0301/s);
  assert.match(result.hash, /^[a-f0-9]{64}$/);
});
