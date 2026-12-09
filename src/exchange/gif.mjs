import { cap, fail } from './data.mjs';

export function inspectStaticGif(bytes, limits, path) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bad = () => fail('image.gif-structure', path);
  const version = String.fromCharCode(...bytes.subarray(0, 6));
  if (bytes.length < 14 || (version !== 'GIF87a' && version !== 'GIF89a')) bad();
  const width = view.getUint16(6, true), height = view.getUint16(8, true);
  if (!width || !height) bad();
  cap(Math.max(width, height), limits.imageDimension, path, 'imageDimension');
  cap(width * height, limits.imagePixels, path, 'imagePixels');

  const tableSize = flags => flags & 0x80 ? 2 << (flags & 7) : 0;
  const global = tableSize(bytes[10]);
  let at = 13 + 3 * global, sections = 0, image = false, control = false;
  let transparent = -1;
  function subBlock() {
    const size = bytes[at++];
    if (size === undefined || at + size > bytes.length) bad();
    const data = bytes.subarray(at, at + size);
    at += size;
    return data;
  }
  while (at < bytes.length) {
    cap(++sections, limits.imageSections, path, 'imageSections');
    switch (bytes[at++]) {
      case 0x3b:
        if (!image || at !== bytes.length) bad();
        return { width, height };
      case 0x2c: {
        if (image) fail('image.gif-animation', path);
        if (at + 10 > bytes.length) bad();
        const x = view.getUint16(at, true), y = view.getUint16(at + 2, true);
        const w = view.getUint16(at + 4, true), h = view.getUint16(at + 6, true);
        const flags = bytes[at + 8], local = tableSize(flags), palette = local || global;
        if (!w || !h || x + w > width || y + h > height || flags & 0x18 || !palette || transparent >= palette) bad();
        at += 9 + 3 * local;
        const minimum = bytes[at++];
        if (minimum < 2 || minimum > 8 || minimum === undefined) bad();
        verifyLzw(subBlock, minimum, palette, w * h, bad);
        image = true;
        break;
      }
      case 0x21: {
        const label = bytes[at++];
        if (label === 0xf9) {
          const data = subBlock();
          if (image || control || data.length !== 4 || data[0] & 0xe2 || (data[0] >>> 2 & 7) > 3 || subBlock().length) bad();
          transparent = data[0] & 1 ? data[3] : -1;
          control = true;
        } else if (label === 0xfe || label === 0xff) {
          if (label === 0xff) {
            const id = subBlock();
            if (id.length !== 11) bad();
            const name = String.fromCharCode(...id);
            if (name === 'NETSCAPE2.0' || name === 'ANIMEXTS1.0') fail('image.gif-animation', path);
          }
          while (subBlock().length) { /* Skip bounded application and comment blocks. */ }
        } else fail('image.gif-feature', path);
        break;
      }
      default: bad();
    }
  }
  bad();
}

// A GIF LZW dictionary entry expands to a prior string plus one known palette
// index. Track the expansion lengths to verify the whole raster without rendering.
function verifyLzw(subBlock, minimum, palette, pixels, bad) {
  const clear = 1 << minimum, stop = clear + 1;
  const lengths = new Uint16Array(4096);
  lengths.fill(1, 0, Math.min(clear, palette));
  let chunk = subBlock(), cursor = 0, bits = 0, bitCount = 0;
  if (!chunk.length) bad();
  let width = minimum + 1, next = stop + 1, previous = 0, output = 0, started = false;
  for (;;) {
    while (bitCount < width) {
      if (cursor === chunk.length) {
        chunk = subBlock();
        cursor = 0;
        if (!chunk.length) bad();
      }
      bits |= chunk[cursor++] << bitCount;
      bitCount += 8;
    }
    const code = bits & ((1 << width) - 1);
    bits >>>= width;
    bitCount -= width;
    if (code === clear) {
      started = true;
      width = minimum + 1;
      next = stop + 1;
      previous = 0;
      continue;
    }
    if (!started) bad();
    if (code === stop) {
      if (output !== pixels || cursor !== chunk.length || subBlock().length) bad();
      return;
    }
    const length = code < next ? lengths[code] : code === next && previous ? previous + 1 : 0;
    if (!length || (output += length) > pixels) bad();
    if (previous && next < lengths.length) {
      lengths[next++] = previous + 1;
      if (next === 1 << width && width < 12) width++;
    }
    previous = length;
  }
}
