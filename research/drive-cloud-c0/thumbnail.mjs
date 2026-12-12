import { sha256Hex, crc32 } from './package.mjs';

export const THUMBNAIL_LIMITS = Object.freeze({
  maxBytes: 512 * 1024,
  maxWidth: 320,
  maxHeight: 480,
  allowedMimes: ['image/webp', 'image/png', 'image/jpeg'],
});

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function hexToRgba(hex, alpha = 255) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return [245, 246, 250, alpha];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha];
}

// Pure-JS deterministic PNG generator (stored zlib deflate blocks) for Node and
// headless verification without Canvas or external image libraries.
export function createSyntheticPng({ width = 120, height = 150, bgHex = '#ffffff', accentHex = '#5f43b2', barHex = '#1f2329' } = {}) {
  const w = Math.max(8, Math.min(320, Math.round(width)));
  const h = Math.max(8, Math.min(480, Math.round(height)));
  const bg = hexToRgba(bgHex, 255);
  const accent = hexToRgba(accentHex, 255);
  const bar = hexToRgba(barHex, 255);

  const rowStride = 1 + w * 4;
  const raw = new Uint8Array(rowStride * h);
  for (let y = 0; y < h; y++) {
    const rowAt = y * rowStride;
    raw[rowAt] = 0;
    for (let x = 0; x < w; x++) {
      let color = bg;
      if (y >= Math.floor(h * 0.12) && y <= Math.floor(h * 0.45) && x >= Math.floor(w * 0.12) && x <= Math.floor(w * 0.88)) {
        color = accent;
      } else if (y >= Math.floor(h * 0.56) && y <= Math.floor(h * 0.66) && x >= Math.floor(w * 0.12) && x <= Math.floor(w * 0.72)) {
        color = bar;
      }
      const p = rowAt + 1 + x * 4;
      raw[p] = color[0];
      raw[p + 1] = color[1];
      raw[p + 2] = color[2];
      raw[p + 3] = color[3];
    }
  }

  const maxBlock = 65535;
  const blocks = Math.ceil(raw.length / maxBlock);
  const zlib = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  let pos = 2;
  for (let offset = 0; offset < raw.length; offset += maxBlock) {
    const len = Math.min(maxBlock, raw.length - offset);
    const final = offset + len >= raw.length ? 1 : 0;
    zlib[pos++] = final;
    zlib[pos++] = len & 0xff;
    zlib[pos++] = (len >>> 8) & 0xff;
    const nlen = len ^ 0xffff;
    zlib[pos++] = nlen & 0xff;
    zlib[pos++] = (nlen >>> 8) & 0xff;
    zlib.set(raw.subarray(offset, offset + len), pos);
    pos += len;
  }
  new DataView(zlib.buffer).setUint32(pos, adler32(raw), false);

  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w, false);
  iv.setUint32(4, h, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', zlib);
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let at = 0;
  for (const part of [sig, c1, c2, c3]) { png.set(part, at); at += part.length; }
  return png;
}

export async function createDocumentThumbnail(doc, { width = 210, preferWebp = true } = {}) {
  const docWidth = Math.max(1, Number(doc?.width) || 1080);
  const docHeight = Math.max(1, Number(doc?.height) || 1350);
  const targetWidth = Math.max(16, Math.min(THUMBNAIL_LIMITS.maxWidth, Math.round(width)));
  const targetHeight = Math.max(16, Math.min(THUMBNAIL_LIMITS.maxHeight, Math.round(targetWidth * docHeight / docWidth)));

  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = doc?.background || '#ffffff';
      ctx.fillRect(0, 0, targetWidth, targetHeight);
      const sx = targetWidth / docWidth;
      const sy = targetHeight / docHeight;
      for (const el of doc?.elements || []) {
        if (el?.visible === false) continue;
        const x = Number(el.x || 0) * sx;
        const y = Number(el.y || 0) * sy;
        const w = Math.max(2, Number(el.w || 40) * sx);
        const h = Math.max(2, Number(el.h || 20) * sy);
        ctx.save();
        ctx.globalAlpha = Math.max(0.05, Math.min(1, Number(el.opacity ?? 100) / 100));
        ctx.fillStyle = el.type === 'text' ? (el.textColor || '#14171c') : (el.fill || '#6546b8');
        ctx.fillRect(x, y, w, h);
        ctx.restore();
      }
      const mime = preferWebp ? 'image/webp' : 'image/png';
      const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, 0.82));
      if (blob) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const actualMime = blob.type || mime;
        const ext = actualMime === 'image/webp' ? 'webp' : actualMime === 'image/jpeg' ? 'jpg' : 'png';
        return { bytes, mime: actualMime, ext, width: targetWidth, height: targetHeight, sha256: await sha256Hex(bytes) };
      }
    }
  }

  const firstShape = (doc?.elements || []).find(e => e.type !== 'text' && e.fill);
  const firstText = (doc?.elements || []).find(e => e.type === 'text' && e.textColor);
  const bytes = createSyntheticPng({
    width: targetWidth,
    height: targetHeight,
    bgHex: doc?.background || '#ffffff',
    accentHex: firstShape?.fill || '#6546b8',
    barHex: firstText?.textColor || '#161920',
  });
  return { bytes, mime: 'image/png', ext: 'png', width: targetWidth, height: targetHeight, sha256: await sha256Hex(bytes) };
}

function hasMagicHeader(bytes, mime) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return false;
  if (mime === 'image/png') {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mime === 'image/webp') {
    return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  }
  if (mime === 'image/jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  return false;
}

export async function validateThumbnail(bytes, { mime = 'image/png', expectedSha256 = null, limits = THUMBNAIL_LIMITS } = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > limits.maxBytes) {
    throw Error('Размер миниатюры превышает лимит или файл пуст');
  }
  if (!limits.allowedMimes.includes(mime) || !hasMagicHeader(bytes, mime)) {
    throw Error('Недопустимый формат миниатюры');
  }
  const actualSha = await sha256Hex(bytes);
  if (expectedSha256 && actualSha !== expectedSha256) {
    throw Error('SHA-256 миниатюры не совпадает');
  }
  return { ok: true, bytes, mime, sha256: actualSha };
}
