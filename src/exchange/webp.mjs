import { cap, fail } from './data.mjs';
import { exifOrientation } from './images.mjs';

export function inspectWebP(bytes, limits, path) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = at => view.getUint32(at);
  const bad = () => fail('image.webp-structure', path);
  if (bytes.length < 20 || tag(0) !== 0x52494646 || tag(8) !== 0x57454250 ||
      view.getUint32(4, true) !== bytes.length - 8) bad();
  let width, height, canvasWidth, canvasHeight, alpha = false, alphaChunk = false, extended = false, frames = 0;
  let expectsColorProfile = false, hasColorProfile = false;
  let expectsExif = false, expectsXmp = false, hasExif = false, hasXmp = false, orientation = 1;
  for (let at = 12, sections = 0; at < bytes.length;) {
    cap(++sections, limits.imageSections, path, 'imageSections');
    if (at + 8 > bytes.length) bad();
    const type = tag(at), size = view.getUint32(at + 4, true);
    const start = at + 8, end = start + size, next = end + (size & 1);
    if (next > bytes.length || (size & 1 && bytes[end] !== 0)) bad();
    if (type === 0x414e494d || type === 0x414e4d46) fail('image.webp-animation', path);
    if (frames && type !== 0x45584946 && type !== 0x584d5020) bad();
    switch (type) {
      case 0x56503858: { // VP8X
        if (at !== 12 || size !== 10) bad();
        const flags = bytes[start];
        if (flags & 2) fail('image.webp-animation', path);
        if (flags & ~(0x04 | 0x08 | 0x10 | 0x20) || bytes[start + 1] || bytes[start + 2] || bytes[start + 3]) fail('image.webp-profile', path);
        alpha = Boolean(flags & 16);
        expectsColorProfile = Boolean(flags & 0x20);
        expectsExif = Boolean(flags & 8);
        expectsXmp = Boolean(flags & 4);
        canvasWidth = 1 + (view.getUint32(start + 3, true) >>> 8);
        canvasHeight = 1 + (view.getUint32(start + 6, true) >>> 8);
        extended = true;
        break;
      }
      case 0x49434350: // ICCP
        // Chromium's Canvas WebP encoder embeds an sRGB profile. The browser
        // uses it while decoding, then the adapter emits PNG pixels in sRGB.
        if (!expectsColorProfile || hasColorProfile || alphaChunk || size < 132 ||
            view.getUint32(start) !== size || tag(start + 36) !== 0x61637370) fail('image.webp-profile', path);
        hasColorProfile = true;
        break;
      case 0x414c5048: // ALPH
        if (!extended || !alpha || alphaChunk || size < 2 || (bytes[start] & 0xc3) > 1 || (bytes[start] & 0x30) > 0x10) bad();
        alphaChunk = true;
        break;
      case 0x56503820: // VP8 lossy key frame
        if (size < 11 || bytes[start] & 1 || bytes[start + 3] !== 0x9d ||
            bytes[start + 4] !== 1 || bytes[start + 5] !== 0x2a || alpha !== alphaChunk) bad();
        width = view.getUint16(start + 6, true);
        height = view.getUint16(start + 8, true);
        const frameTag = bytes[start] | bytes[start + 1] << 8 | bytes[start + 2] << 16;
        const partition = frameTag >>> 5;
        if ((width & 0xc000) || (height & 0xc000) || (frameTag & 0x0e) > 6 ||
            !(frameTag & 0x10) || !partition || partition > size - 10) bad();
        frames++;
        break;
      case 0x5650384c: { // VP8L lossless frame
        if (size < 6 || bytes[start] !== 0x2f || alphaChunk) bad();
        const fields = view.getUint32(start + 1, true);
        if (fields >>> 29) bad();
        width = 1 + (fields & 0x3fff);
        height = 1 + ((fields >>> 14) & 0x3fff);
        frames++;
        break;
      }
      case 0x45584946: { // EXIF
        if (!frames || !expectsExif || hasExif) bad();
        hasExif = true;
        const tiff = size >= 6 && tag(start) === 0x45786966 && view.getUint16(start + 4) === 0 ? start + 6 : start;
        orientation = exifOrientation(bytes.subarray(tiff, end), path);
        break;
      }
      case 0x584d5020: // XMP
        if (!frames || !expectsXmp || hasXmp || !size) bad();
        hasXmp = true;
        break;
      default:
        fail('image.webp-profile', path);
    }
    at = next;
  }
  if (!width || !height || frames !== 1 || hasColorProfile !== expectsColorProfile || hasExif !== expectsExif || hasXmp !== expectsXmp ||
      (extended && (width !== canvasWidth || height !== canvasHeight))) bad();
  cap(width, limits.imageDimension, path, 'imageDimension');
  cap(height, limits.imageDimension, path, 'imageDimension');
  cap(width * height, limits.imagePixels, path, 'imagePixels');
  return { width, height, ...(orientation !== 1 && { orientation }) };
}
