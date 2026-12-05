import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { GateError } from './model.ts';
import { tick } from './preflight.ts';
import { SHA_BENCHMARK_TIMEOUT_MS, sha256Hex } from './protocol.ts';

const MiB = 1_048_576;
const SLICE_BYTES = 262_144;
const RUNS = 3;
const ABC_SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
type Sample = { hex: string; ms: number };
type Measure = (bytes: Uint8Array<ArrayBuffer>, now: () => number, check: () => void) => Promise<Sample>;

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

function oneShot(digestHex: (bytes: Uint8Array<ArrayBuffer>) => string): Measure {
  return async (bytes, now) => {
    const start = now();
    const hex = digestHex(bytes);
    return { hex, ms: now() - start };
  };
}

async function incremental(bytes: Uint8Array<ArrayBuffer>, now: () => number, check: () => void) {
  let start = now();
  const hash = sha256.create();
  let ms = now() - start;
  try {
    for (let offset = 0; offset < bytes.length; offset += SLICE_BYTES) {
      if (offset > 0) await tick();
      check();
      start = now();
      hash.update(bytes.subarray(offset, offset + SLICE_BYTES));
      ms += now() - start;
    }
  } catch (error) {
    hash.destroy();
    throw error;
  }
  start = now();
  const hex = bytesToHex(hash.digest());
  return { hex, ms: ms + (now() - start) };
}

export async function shaBenchmarkImplementations(): Promise<{ name: string; measure: Measure }[]> {
  const [{ default: fastSha256 }, { Sha256 }] = await Promise.all([import('fast-sha256'), import('asmcrypto.js')]);
  return [
    { name: '@noble/hashes 2.0.1', measure: oneShot(sha256Hex) },
    { name: 'fast-sha256 1.3.0', measure: oneShot(bytes => bytesToHex(fastSha256(bytes))) },
    { name: 'asmcrypto.js 2.3.2', measure: oneShot(bytes => {
      const { result } = new Sha256().process(bytes).finish();
      if (!result) throw new GateError('dev.sha256-mismatch', '', 'asmcrypto.js');
      return bytesToHex(result);
    }) },
    { name: '@noble/hashes 2.0.1 · 256 КиБ', measure: incremental },
  ];
}

async function webCryptoDigest(subtle: SubtleCrypto, bytes: Uint8Array<ArrayBuffer>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      subtle.digest('SHA-256', bytes),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new GateError('operation.timeout')), ms);
      }),
    ]);
    return new Uint8Array(value);
  } finally {
    clearTimeout(timer);
  }
}

export async function runShaBenchmark(size: number, checkpoint: () => void, progress: (done: number, total: number) => void) {
  const deadline = Date.now() + SHA_BENCHMARK_TIMEOUT_MS;
  const check = () => {
    checkpoint();
    if (Date.now() >= deadline) throw new GateError('operation.timeout');
  };
  const highResolution = typeof performance !== 'undefined' && typeof performance.now === 'function';
  const now = highResolution ? () => performance.now() : Date.now;
  const abc = new Uint8Array([97, 98, 99]);
  const javascript = await shaBenchmarkImplementations();
  const candidates = [...javascript];
  const subtle = typeof crypto !== 'undefined' ? crypto?.subtle : undefined;
  let native = 'absent';
  if (typeof subtle?.digest === 'function') {
    try {
      const digest = await webCryptoDigest(subtle, abc, 5_000);
      if (bytesToHex(digest) !== ABC_SHA) throw new GateError('dev.sha256-mismatch', '', 'Web Crypto');
      native = 'verified';
      candidates.push({ name: 'Web Crypto', measure: async (bytes, now) => {
        const start = now();
        const hex = bytesToHex(await webCryptoDigest(subtle, bytes, 15_000));
        return { hex, ms: now() - start };
      } });
    } catch (error) {
      if (error instanceof GateError && error.code === 'dev.sha256-mismatch') throw error;
      native = 'unusable';
    }
  }
  check();
  for (const { name, measure } of javascript) {
    if ((await measure(abc, now, check)).hex !== ABC_SHA) throw new GateError('dev.sha256-mismatch', '', name);
  }
  const total = candidates.length * RUNS;
  progress(0, total);
  await tick();
  check();
  const bytes = shaBenchmarkInput(size);
  const samples = candidates.map(() => [] as number[]);
  let sha: string | undefined;
  let done = 0;
  for (let run = 0; run < RUNS; run++) {
    for (let slot = 0; slot < candidates.length; slot++) {
      const index = (run + slot) % candidates.length;
      const { name, measure } = candidates[index];
      await tick();
      check();
      const { hex, ms } = await measure(bytes, now, check);
      check();
      sha ??= hex;
      if (hex !== sha) throw new GateError('dev.sha256-mismatch', '', name);
      samples[index].push(Math.max(0, ms));
      progress(++done, total);
    }
  }
  // Give a queued cancel/close a chance to run before publishing the report.
  await tick();
  check();
  const fmt = (n: number) => n.toFixed(2);
  return [
    'F6.2 · SHA-256 · Figma plugin main',
    `Байты ${size} | Прогоны ${RUNS} | Часы ${highResolution ? 'performance.now' : 'Date.now'}`,
    `Web Crypto=${native} | WebAssembly=${typeof WebAssembly} | Worker=${typeof Worker}`,
    `SHA-256 ${sha} · совпал во всех прогонах`,
    ...candidates.map(({ name }, index) => {
      const times = samples[index];
      const [min, median, max] = [...times].sort((a, b) => a - b);
      const rate = median > 0 ? fmt(size / MiB * 1000 / median) + ' МиБ/с' : 'ниже разрешения таймера';
      return `${name} | медиана ${fmt(median)} мс | min/max ${fmt(min)}/${fmt(max)} мс | ${rate} | [${times.map(fmt).join(', ')}] мс`;
    }),
  ].join('\n');
}
