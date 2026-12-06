import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { GateError } from './model.ts';
import { tick } from './preflight.ts';
import { SHA_BENCHMARK_TIMEOUT_MS } from './protocol.ts';
import { sha256 as fastSha256 } from './sha256-fast.ts';

const MiB = 1_048_576;
const RUNS = 3;
const ABC_SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

export function shaBenchmarkInput(size: number) {
  const bytes = new Uint8Array(size);
  let word = 0x4b415254;
  for (let at = 0; at < size; at += 4) {
    word ^= word << 13;
    word ^= word >>> 17;
    word ^= word << 5;
    bytes[at] = word;
    bytes[at + 1] = word >>> 8;
    bytes[at + 2] = word >>> 16;
    bytes[at + 3] = word >>> 24;
  }
  return bytes;
}

export const shaBenchmarkImplementations = [
  { name: 'fast-sha256 1.3.0', hash: fastSha256 },
  { name: '@noble/hashes 2.0.1', hash: nobleSha256 },
];

export async function runShaBenchmark(size: number, checkpoint: () => void, progress: (done: number, total: number) => void) {
  const deadline = Date.now() + SHA_BENCHMARK_TIMEOUT_MS;
  const check = () => {
    checkpoint();
    if (Date.now() >= deadline) throw new GateError('operation.timeout');
  };
  const highResolution = typeof performance !== 'undefined' && typeof performance.now === 'function';
  const now = highResolution ? () => performance.now() : Date.now;
  const abc = new Uint8Array([97, 98, 99]);
  for (const { name, hash } of shaBenchmarkImplementations) {
    if (bytesToHex(hash(abc)) !== ABC_SHA) throw new GateError('dev.sha256-mismatch', '', name);
  }
  const total = shaBenchmarkImplementations.length * RUNS;
  progress(0, total);
  await tick();
  check();
  const bytes = shaBenchmarkInput(size);
  const samples = shaBenchmarkImplementations.map(() => [] as number[]);
  let digest: string | undefined;
  let done = 0;
  for (let run = 0; run < RUNS; run++) {
    for (let slot = 0; slot < shaBenchmarkImplementations.length; slot++) {
      const index = (run + slot) % shaBenchmarkImplementations.length;
      const { name, hash } = shaBenchmarkImplementations[index];
      await tick();
      check();
      const started = now();
      const hex = bytesToHex(hash(bytes));
      samples[index].push(Math.max(0, now() - started));
      digest ??= hex;
      if (hex !== digest) throw new GateError('dev.sha256-mismatch', '', name);
      progress(++done, total);
    }
  }
  // Give a queued cancel/close a chance to run before publishing the report.
  await tick();
  check();
  const fmt = (n: number) => n.toFixed(2);
  return [
    `SHA-256 · Figma plugin main · ${size / MiB} МиБ`,
    `Байты ${size} | Прогоны ${RUNS} | Часы ${highResolution ? 'performance.now' : 'Date.now'}`,
    `Web Crypto=${typeof crypto !== 'undefined' && typeof crypto?.subtle?.digest === 'function' ? 'present' : 'absent'} | WebAssembly=${typeof WebAssembly} | Worker=${typeof Worker}`,
    `SHA-256 ${digest} · совпал во всех прогонах`,
    ...shaBenchmarkImplementations.map(({ name }, index) => {
      const times = samples[index];
      const [min, median, max] = [...times].sort((a, b) => a - b);
      const rate = median > 0 ? fmt(size / MiB * 1000 / median) + ' МиБ/с' : 'ниже разрешения таймера';
      return `${name} | медиана ${fmt(median)} мс | min/max ${fmt(min)}/${fmt(max)} мс | ${rate} | [${times.map(fmt).join(', ')}] мс`;
    }),
  ].join('\n');
}
