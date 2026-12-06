import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export const SHA_PURPOSES = /** @type {const} */ ([
  'asset-identity', 'encode-document', 'zip-document', 'zip-asset', 'transport-send', 'transport-receive',
]);

/** @typedef {typeof SHA_PURPOSES[number]} Purpose */
/** @typedef {{ purpose: Purpose, calls: number, bytes: number, ms: number, repeats: number }} Sample */

export class Sha256Stats {
  #seen = new Set();
  /** @type {Map<Purpose, Sample>} */
  #samples = new Map();

  snapshot() {
    return [...this.#samples.values()].map(sample => ({ ...sample }));
  }

  /** @param {Sha256Stats} stats @param {Purpose} purpose @param {number} bytes @param {string} hex @param {number} ms */
  static record(stats, purpose, bytes, hex, ms) {
    let sample = stats.#samples.get(purpose);
    if (!sample) {
      sample = { purpose, calls: 0, bytes: 0, ms: 0, repeats: 0 };
      stats.#samples.set(purpose, sample);
    }
    const key = bytes + ':' + hex;
    if (stats.#seen.has(key)) sample.repeats++;
    stats.#seen.add(key);
    sample.calls++;
    sample.bytes += bytes;
    sample.ms += ms;
  }
}

/** @param {Uint8Array} bytes @param {Sha256Stats} [stats] @param {Purpose} [purpose] */
export function sha256Hex(bytes, stats, purpose) {
  const started = stats ? Date.now() : 0;
  const hex = bytesToHex(sha256(bytes));
  if (stats && purpose) Sha256Stats.record(stats, purpose, bytes.length, hex, Math.max(0, Date.now() - started));
  return hex;
}
