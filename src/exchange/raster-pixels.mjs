import { Inflate } from 'pako';
import { EXCHANGE_LIMITS, fail as exchangeFail } from './data.mjs';
import { inspectImage } from './images.mjs';
import { jpegEntropyVerifier } from './jpeg-entropy.mjs';

const fail = (code = 'image.pixels') => exchangeFail(code, '');

function pngPixels({ bytes, width, height }) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const depth = bytes[24];
  const color = bytes[25];
  const channels = [1, 0, 3, 1, 2, 0, 4][color];
  const bits = depth * channels;
  const stride = Math.max(1, Math.ceil(bits / 8));
  const subsampling = bytes[28] === 0 ? [[0, 0, 1, 1]] :
    [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
  const passes = subsampling.map(([x, y, dx, dy]) => ({
    w: Math.ceil(Math.max(0, width - x) / dx), h: Math.ceil(Math.max(0, height - y) / dy),
  })).filter(p => p.w && p.h);
  const expected = passes.reduce((sum, p) => sum + p.h * (1 + Math.ceil(p.w * bits / 8)), 0);
  const compressed = new Uint8Array(bytes.length);
  let length = 0, palette = 0;
  // The exchange core already established every chunk boundary, order and CRC.
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at);
    const type = view.getUint32(at + 4);
    if (type === 0x49444154) {
      compressed.set(bytes.subarray(at + 8, at + 8 + size), length);
      length += size;
    } else if (type === 0x504c5445) palette = size / 3;
    at += size + 12;
  }
  if (length < 6) fail();
  const data = new Uint8Array(expected);
  let offset = 0, a = 1, b = 0;
  const inflater = new Inflate({ raw: true, chunkSize: 64 * 1024 });
  inflater.onData = output => {
    if (!(output instanceof Uint8Array)) fail();
    const chunk = output;
    if (offset + chunk.length > expected) fail('image.inflate-size');
    data.set(chunk, offset);
    offset += chunk.length;
    for (const byte of chunk) {
      a += byte;
      if (a >= 65521) a -= 65521;
      b += a;
      if (b >= 65521) b -= 65521;
    }
  };
  if (!inflater.push(compressed.subarray(2, length - 4), true) || inflater.err || !inflater.ended ||
      inflater.strm.avail_in !== 0 ||
      offset !== expected || ((b * 65536 + a) >>> 0) !== new DataView(compressed.buffer).getUint32(length - 4)) fail();

  // Undo the five PNG scanline filters, independently for each Adam7 pass.
  offset = 0;
  for (const pass of passes) {
    const rowBytes = Math.ceil(pass.w * bits / 8);
    for (let row = 0; row < pass.h; row++) {
      const filter = data[offset++];
      if (filter > 4) fail();
      if (filter) for (let i = 0; i < rowBytes; i++) {
        const left = i >= stride ? data[offset + i - stride] : 0;
        const up = row ? data[offset + i - rowBytes - 1] : 0;
        const upperLeft = row && i >= stride ? data[offset + i - rowBytes - 1 - stride] : 0;
        let delta = left;
        if (filter === 2) delta = up;
        if (filter === 3) delta = (left + up) >>> 1;
        if (filter === 4) {
          const leftDistance = Math.abs(up - upperLeft);
          const upDistance = Math.abs(left - upperLeft);
          const cornerDistance = Math.abs(left + up - 2 * upperLeft);
          delta = leftDistance <= upDistance && leftDistance <= cornerDistance ? left :
            upDistance <= cornerDistance ? up : upperLeft;
        }
        data[offset + i] += delta;
      }
      if (color === 3) for (let x = 0; x < pass.w; x++) {
        const bit = x * depth;
        if (((data[offset + (bit >>> 3)] >>> (8 - depth - (bit & 7))) & ((1 << depth) - 1)) >= palette) fail();
      }
      offset += rowBytes;
    }
  }
}

export function decodeRaster(asset, { allowOrientation = false } = {}) {
  const path = '';
  const verify = asset.mime === 'image/jpeg' ? jpegEntropyVerifier(path) : undefined;
  const image = inspectImage(asset.bytes, EXCHANGE_LIMITS, path, verify);
  if (image.width !== asset.width || image.height !== asset.height || image.mime !== asset.mime) fail('image.dimensions');
  if (image.orientation && !allowOrientation) fail('image.exif');
  if (image.mime === 'image/png') pngPixels(asset);
}
