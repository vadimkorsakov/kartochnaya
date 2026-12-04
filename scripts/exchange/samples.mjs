import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decodeExchange, encodeExchange, exchangeSchema, ExchangeError } from '../../src/exchange/index.mjs';
import { f0Samples, fromF0Fixture, minimalFixture } from './fixtures.mjs';
import { writeHarness } from './harness.mjs';

const directory = process.argv[2] ?? 'dist/exchange-v1';
await mkdir(directory, { recursive: true });
const save = (path, value) => writeFile(join(directory, path), JSON.stringify(value, null, 2) + '\n');
const inputs = { minimal: minimalFixture(), ...Object.fromEntries(
  Object.entries(f0Samples()).map(([name, packet]) => [name, fromF0Fixture(packet)]),
) };
const samples = {};
for (const [name, input] of Object.entries(inputs)) {
  const { bytes, manifest } = encodeExchange(input);
  const decoded = decodeExchange(bytes);
  samples[name] = {
    bytes: bytes.length, usage: decoded.usage, diagnostics: decoded.value.diagnostics, warnings: decoded.warnings,
  };
  await Promise.all([
    writeFile(join(directory, name + '.kartofx'), bytes),
    save(name + '.manifest.json', manifest),
  ]);
}
const corrupt = encodeExchange(inputs.minimal).bytes;
corrupt[30 + 'manifest.json'.length] ^= 1;
let rejected;
try {
  decodeExchange(corrupt);
} catch (error) {
  if (!(error instanceof ExchangeError)) throw error;
  rejected = error.diagnostic;
}
if (rejected?.code !== 'zip.crc') throw new Error('Expected zip.crc from negative fixture');

await Promise.all([
  writeFile(join(directory, 'invalid-crc.kartofx'), corrupt),
  save('diagnostics.json', { samples, rejected: { 'invalid-crc.kartofx': rejected } }),
  save('exchange-v1.schema.json', exchangeSchema()),
  writeHarness(directory),
]);
console.log(Object.entries(samples).map(([name, sample]) => name + ' ' + sample.bytes + ' B').join('\n'));
