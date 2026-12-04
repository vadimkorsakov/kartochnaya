import { writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { validatePacket } from '../../research/figma-integration/exchange.ts';
import { decodeExchange, encodeExchange, ExchangeError } from '../../src/exchange/index.mjs';
import { f0Samples, fromF0Fixture, repeatedPngFixture } from './fixtures.mjs';

const repeatCount = 7;
function measure(operation) {
  operation();
  const times = [];
  let result;
  for (let i = 0; i < repeatCount; i++) {
    const start = performance.now();
    result = operation();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return { result, ms: Number(times[Math.floor(times.length / 2)].toFixed(2)) };
}

const sample = f0Samples();
const cases = {
  desktop: sample.desktop, native: sample.native, series: sample.series,
  '20 references, 1 PNG 960 px': repeatedPngFixture(960, 20),
  '100 references, 1 PNG 960 px': repeatedPngFixture(960, 100),
};
const report = {
  platform: process.platform, arch: process.arch, node: process.version, cpu: cpus()[0]?.model,
  repetitions: repeatCount, warmups: 1, cases: [],
};
for (const [scenario, f0] of Object.entries(cases)) {
  const { result: f0Json, ms: stringifyMs } = measure(() => JSON.stringify(f0));
  const { ms: parseValidateMs } = measure(() => validatePacket(JSON.parse(f0Json)));
  const input = fromF0Fixture(f0);
  const { result: zipped, ms: encodeMs } = measure(() => {
    try {
      return encodeExchange(input);
    } catch (error) {
      if (!(error instanceof ExchangeError) || error.diagnostic.detail !== 'referencedAssetBytes') throw error;
      return error.diagnostic;
    }
  });
  const result = zipped.bytes
    ? { sizeBytes: zipped.bytes.length, encodeMs, decodeMs: measure(() => decodeExchange(zipped.bytes)).ms }
    : { rejectMs: encodeMs, rejected: zipped };
  report.cases.push({
    scenario,
    assetCount: input.assets.length,
    rawAssetBytes: input.assets.reduce((n, asset) => n + asset.bytes.length, 0),
    f0: { sizeBytes: Buffer.byteLength(f0Json), stringifyMs, parseValidateMs },
    v1: result,
  });
}
const output = JSON.stringify(report, null, 2) + '\n';
if (process.argv[2]) await writeFile(process.argv[2], output);
console.log(output.trimEnd());
