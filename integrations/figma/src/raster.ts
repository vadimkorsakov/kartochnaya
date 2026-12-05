import { decode as decodeJpeg } from 'jpeg-js';
import { Inflate } from 'pako';
import { GateError, type Asset } from './model.ts';

const fail = (code = 'image.pixels'): never => { throw new GateError(code); };

function pngPixels({ bytes, width, height }: Asset) {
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
    else if (type === 0x65584966) fail('image.exif');
    at += size + 12;
  }
  if (length < 6) fail();
  const data = new Uint8Array(expected);
  let offset = 0, a = 1, b = 0;
  const inflater = new Inflate({ raw: true, chunkSize: 64 * 1024 }) as Inflate & { ended: boolean; strm: { avail_in: number } };
  inflater.onData = output => {
    if (!(output instanceof Uint8Array)) throw new GateError("image.pixels");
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

function jpegPixels({ bytes, width, height }: Asset) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let components = 0;
  // F2 accepts complete, single-scan baseline JPEG and rejects EXIF-bearing files.
  // The core checked segment sizes and entropy-marker framing before this pass.
  for (let at = 2; at < bytes.length;) {
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    const length = view.getUint16(at);
    if (marker === 0xe1 && length >= 8 && view.getUint32(at + 2) === 0x45786966 && view.getUint16(at + 6) === 0) {
      fail('image.exif');
    }
    if (marker === 0xc2 || marker === 0xdd) fail('image.jpeg-profile');
    if (marker === 0xc0) components = bytes[at + 7];
    if (marker === 0xda) {
      if (!components || bytes[at + 2] !== components) fail('image.jpeg-profile');
      for (let i = at + length; i < bytes.length - 2; i++) {
        if (bytes[i] !== 0xff) continue;
        if (bytes[++i] !== 0) fail('image.jpeg-profile');
      }
      break;
    }
    at += length;
  }
  let decoded;
  try {
    decoded = decodeJpeg(bytes, {
      useTArray: true, formatAsRGBA: false, tolerantDecoding: false,
      maxResolutionInMP: 9, maxMemoryUsageInMB: 160,
    });
  } catch { fail(); }
  if (!decoded || decoded.width !== width || decoded.height !== height || decoded.data.length !== width * height * 3) fail();
}

export function decodeRaster(asset: Asset) {
  if (asset.mime === 'image/png') pngPixels(asset);
  else jpegPixels(asset);
}
