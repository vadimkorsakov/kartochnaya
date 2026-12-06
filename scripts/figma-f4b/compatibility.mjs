import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { f0Samples, fromF0Fixture, minimalFixture } from '../exchange/fixtures.mjs';
import { encodeKartochnayaSnapshot } from '../../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeExchange, encodeExchange, exchangeSchema } from '../../src/exchange/index.mjs';
import { createdAt, mixed } from '../figma-f4a/fixtures.mjs';
import { artifact, native } from './fixtures.mjs';

const readerSha = '8cd1110a1d2402bb72932330cbfad92fa7abedc6';
await mkdir('work', { recursive: true });
const staging = await mkdtemp('work/figma-v10-reader-');
try {
  const tree = execFileSync('git', ['archive', readerSha, 'src/exchange']);
  execFileSync('tar', ['-x', '-C', staging], { input: tree });
  const reader = await import(pathToFileURL(join(staging, 'src/exchange/index.mjs')).href);
  const fixtures = [minimalFixture(), ...Object.values(f0Samples()).map(fromF0Fixture)];
  for (const fixture of fixtures) {
    const bytes = reader.encodeExchange(fixture).bytes;
    assert.deepEqual(encodeExchange(fixture).bytes, bytes);
    assert.deepEqual(decodeExchange(bytes).value, reader.decodeExchange(bytes).value);
  }
  const ordinary = encodeKartochnayaSnapshot(mixed, { createdAt });
  assert.equal(ordinary.ok, true, JSON.stringify(ordinary.diagnostics));
  assert.deepEqual(reader.decodeExchange(ordinary.bytes).value, decodeExchange(ordinary.bytes).value);
  const result = encodeKartochnayaSnapshot(native, { createdAt });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.throws(() => reader.decodeExchange(result.bytes), error => error.diagnostic?.code === 'version.unsupported');
  assert.deepEqual(decodeExchange(result.bytes).value.version, { major: 1, minor: 1 });
  await mkdir(artifact, { recursive: true });
  for (const [name, schema] of [['1.0', reader.exchangeSchema()], ['1.1', exchangeSchema()]]) {
    await writeFile(join(artifact, 'schema-' + name + '.json'), JSON.stringify(schema, null, 2) + '\n');
  }
  console.log('Verified v1.0 byte compatibility and rejection of v1.1 by ' + readerSha);
} finally {
  await rm(staging, { recursive: true, force: true });
}
