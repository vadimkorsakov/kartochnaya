import { Inflate } from 'pako';
import { cap, fail } from './data.mjs';
import { crc32 } from './zip.mjs';

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const PNG_DEPTHS = new Map([[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]]);
export function exifOrientation(bytes, path) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bad = () => fail('image.exif', path);
  if (bytes.length < 8) bad();
  const endian = view.getUint16(0), little = endian === 0x4949;
  if ((!little && endian !== 0x4d4d) || view.getUint16(2, little) !== 42) bad();
  const directory = view.getUint32(4, little);
  if (directory < 8 || directory + 2 > bytes.length) bad();
  const count = view.getUint16(directory, little);
  if (directory + 2 + 12 * count > bytes.length) bad();
  for (let i = 0, at = directory + 2; i < count; i++, at += 12) {
    if (view.getUint16(at, little) !== 0x112) continue;
    const value = view.getUint16(at + 8, little);
    if (view.getUint16(at + 2, little) !== 3 || view.getUint32(at + 4, little) !== 1 || value < 1 || value > 8) bad();
    return value;
  }
  return 1;
}

const PNG_UNSUPPORTED = new Set(['acTL', 'fcTL', 'fdAT']);
const PROFILE_METADATA_BYTES = 4 * 1024 ** 2;

function compressedMetadata(type, data, remaining, path) {
  const bad = () => fail('image.png-metadata', path, type);
  const keyword = data.indexOf(0);
  if (keyword < 1 || keyword > 79 || keyword + 2 > data.length) bad();
  let start = keyword + 2;
  if (type === 'iTXt') {
    const compressed = data[keyword + 1];
    if (compressed > 1 || data[start++] !== 0) bad();
    for (let n = 0; n < 2; n++) {
      const end = data.indexOf(0, start);
      if (end < 0) bad();
      start = end + 1;
    }
    if (!compressed) return data.length;
  } else if (data[keyword + 1] !== 0) bad();

  const inflater = new Inflate({ windowBits: 15, chunkSize: 64 * 1024 });
  let size = 0;
  let header;
  inflater.onData = chunk => {
    if (!size) header = chunk.subarray(0, 40).slice();
    size += chunk.length;
    cap(size, remaining, path, 'imageMetadataBytes');
  };
  if (!inflater.push(data.subarray(start), true) || inflater.err || !inflater.ended ||
      inflater.strm.avail_in !== 0) bad();
  if (type === 'iCCP') {
    if (size < 132 || !header || header.length < 40) bad();
    const view = new DataView(header.buffer);
    if (view.getUint32(0) !== size || view.getUint32(36) !== 0x61637370) bad();
  }
  return size;
}

function pngHeader(bytes, limits, path) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bad = () => fail('image.png-header', path);
  let offset = 8, sections = 0, width, height, depth, color;
  let palette = 0, dataSeen = false, dataEnded = false, dataBytes = 0;
  const zlibHeader = [];
  const unique = new Set();
  let orientation = 1, metadataBytes = 0;
  while (offset + 12 <= bytes.length) {
    cap(++sections, limits.imageSections, path, 'imageSections');
    const size = view.getUint32(offset);
    const start = offset + 8;
    const end = start + size;
    if (size > 0x7fffffff || end + 4 > bytes.length) bad();
    const type = String.fromCharCode(...bytes.subarray(offset + 4, start));
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) bad();
    if (crc32(bytes.subarray(offset + 4, end)) !== view.getUint32(end)) fail('image.png-crc', path);
    if ((sections === 1) !== (type === 'IHDR')) bad();
    if (['iCCP', 'eXIf', 'tRNS'].includes(type)) {
      if (unique.has(type)) bad();
      unique.add(type);
    }
    if (dataSeen && type !== 'IDAT') dataEnded = true;
    switch (type) {
      case 'IHDR':
        if (size !== 13) bad();
        width = view.getUint32(start);
        height = view.getUint32(start + 4);
        depth = bytes[start + 8];
        color = bytes[start + 9];
        if (!PNG_DEPTHS.get(color)?.includes(depth) || bytes[start + 10] || bytes[start + 11] ||
            bytes[start + 12] > 1 || !width || !height || width > 0x7fffffff || height > 0x7fffffff) bad();
        checkDimensions(width, height, limits, path);
        break;
      case 'PLTE':
        if (palette || dataSeen || color === 0 || color === 4 || !size || size % 3 || size > 768 ||
            (color === 3 && size / 3 > 2 ** depth)) bad();
        palette = size / 3;
        break;
      case 'tRNS':
        if (dataSeen || !size || (color === 0 ? size !== 2 : color === 2 ? size !== 6 : color !== 3 || size > palette)) bad();
        break;
      case 'eXIf':
        orientation = exifOrientation(bytes.subarray(start, end), path);
        break;
      case 'iCCP':
      case 'zTXt':
      case 'iTXt':
        if (type === 'iCCP' && (dataSeen || palette)) bad();
        metadataBytes += compressedMetadata(type, bytes.subarray(start, end), PROFILE_METADATA_BYTES - metadataBytes, path);
        cap(metadataBytes, PROFILE_METADATA_BYTES, path, 'imageMetadataBytes');
        break;
      case 'IDAT':
        if (dataEnded || (color === 3 && !palette)) bad();
        dataSeen = true;
        dataBytes += size;
        for (let i = start; i < end && zlibHeader.length < 2; i++) zlibHeader.push(bytes[i]);
        break;
      case 'IEND': {
        const [cmf, flg] = zlibHeader;
        if (size || end + 4 !== bytes.length || dataBytes < 6 ||
            (cmf & 15) !== 8 || cmf >>> 4 > 7 || (flg & 32) || (cmf * 256 + flg) % 31) bad();
        return { width, height, ...(orientation !== 1 && { orientation }) };
      }
      default:
        if (type[0] === type[0].toUpperCase() || PNG_UNSUPPORTED.has(type)) fail('image.png-chunk-unsupported', path, type);
    }
    offset = end + 4;
  }
  bad();
}

function checkDimensions(width, height, limits, path) {
  cap(width, limits.imageDimension, path, 'imageDimension');
  cap(height, limits.imageDimension, path, 'imageDimension');
  cap(width * height, limits.imagePixels, path, 'imagePixels');
}

function jpegFrame(bytes, view, start, end, limits, path) {
  const count = bytes[start + 5];
  const width = view.getUint16(start + 3), height = view.getUint16(start + 1);
  if (bytes[start] !== 8 || ![1, 3, 4].includes(count) || end - start !== 6 + count * 3 || !width || !height) {
    fail('image.jpeg-header', path);
  }
  checkDimensions(width, height, limits, path);
  const components = new Map();
  for (let offset = start + 6; offset < end; offset += 3) {
    const id = bytes[offset], sampling = bytes[offset + 1], quantization = bytes[offset + 2];
    const horizontal = sampling >>> 4, vertical = sampling & 15;
    if (components.has(id) || horizontal < 1 || horizontal > 4 || vertical < 1 || vertical > 4 || quantization > 3) {
      fail('image.jpeg-header', path);
    }
    components.set(id, { quantization, h: horizontal, v: vertical });
  }
  if ([...components.values()].reduce((sum, { h, v }) => sum + h * v, 0) > 10) fail('image.jpeg-header', path);
  return { width, height, components };
}

function jpegTables(bytes, start, end, marker, quantization, huffman, path) {
  const bad = () => fail('image.jpeg-header', path);
  if (start === end) bad();
  for (let offset = start; offset < end;) {
    const spec = bytes[offset++], kind = spec >>> 4, id = spec & 15;
    if (kind > 1 || id > 3) bad();
    if (marker === 0xdb) {
      const width = kind + 1;
      const tableEnd = offset + 64 * width;
      if (tableEnd > end) bad();
      for (; offset < tableEnd; offset += width) {
        if (bytes[offset] === 0 && (width === 1 || bytes[offset + 1] === 0)) bad();
      }
      quantization.add(id);
    } else {
      if (offset + 16 > end) bad();
      let codes = 0, free = 1;
      const counts = bytes.subarray(offset, offset + 16);
      for (let i = 0; i < 16; i++) {
        const n = bytes[offset++];
        codes += n;
        free = free * 2 - n;
        if (free <= 0) bad();
      }
      if (!codes || codes > 256) bad();
      if (offset + codes > end) bad();
      let firstCode = 0;
      huffman.set(spec, Array.from(counts, count => {
        const row = { firstCode, count, values: bytes.subarray(offset, offset + count) };
        firstCode = 2 * (firstCode + count);
        offset += count;
        return row;
      }));
    }
    if (offset > end) bad();
  }
}

function jpegScanHeader(bytes, start, end, frame, progressive, quantization, huffman, path) {
  const bad = () => fail('image.jpeg-header', path);
  const count = bytes[start];
  if (!frame || !count || count > frame.components.size || end - start !== 4 + 2 * count) bad();
  const first = bytes[end - 3], last = bytes[end - 2];
  const high = bytes[end - 1] >>> 4, low = bytes[end - 1] & 15;
  if (progressive) {
    if (first > last || last > 63 || (first === 0 ? last !== 0 : count !== 1) ||
        low > 13 || (high !== 0 && high !== low + 1)) bad();
  } else if (first !== 0 || last !== 63 || high || low) bad();
  const seen = new Set(), ids = [];
  for (let offset = start + 1; offset < end - 3; offset += 2) {
    const component = bytes[offset], selectors = bytes[offset + 1];
    const dc = selectors >>> 4, ac = selectors & 15;
    if (seen.has(component) || !frame.components.has(component) || !quantization.has(frame.components.get(component).quantization) ||
        dc > 3 || ac > 3 || ((first === 0 && high === 0) && !huffman.has(dc)) ||
        ((!progressive || first !== 0) && !huffman.has(16 + ac))) bad();
    if (first === 0 && high === 0) frame.scanned.add(component);
    seen.add(component);
    ids.push({ id: component, dc, ac });
  }
  return { ids, first, last, high, low };
}

function jpegEntropyEnd(bytes, offset, restart, path) {
  const start = offset;
  let nextRestart = 0;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) continue;
    const at = offset - 1;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0) continue;
    if (marker >= 0xd0 && marker <= 0xd7) {
      if (!restart || marker !== 0xd0 + nextRestart) fail('image.jpeg-header', path);
      nextRestart = (nextRestart + 1) % 8;
      continue;
    }
    if (at === start || marker === undefined) break;
    return at;
  }
  fail('image.jpeg-header', path);
}

function jpegHeader(bytes, limits, path, verifyScan) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bad = () => fail('image.jpeg-header', path);
  const quantization = new Set(), huffman = new Map(), iccParts = new Map();
  let iccTotal = 0, iccBytes = 0;
  let offset = 2, sections = 0, restart = 0, frame;
  let orientation = 1, exif = false;
  while (offset < bytes.length) {
    cap(++sections, limits.imageSections, path, 'imageSections');
    if (bytes[offset++] !== 0xff) bad();
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      if (!frame || frame.scanned.size !== frame.components.size || offset !== bytes.length) bad();
      if (iccTotal) {
        const first = iccParts.get(1);
        if (iccParts.size !== iccTotal || iccBytes < 132 || !first || first.length < 40) bad();
        const header = new DataView(first.buffer, first.byteOffset, first.byteLength);
        if (header.getUint32(0) !== iccBytes || header.getUint32(36) !== 0x61637370) bad();
      }
      return { width: frame.width, height: frame.height, ...(orientation !== 1 && { orientation }) };
    }
    if (offset + 2 > bytes.length) bad();
    const length = view.getUint16(offset);
    const start = offset + 2, end = offset + length;
    if (length < 2 || end > bytes.length) bad();
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (frame || length < 8) bad();
      frame = jpegFrame(bytes, view, start, end, limits, path);
      frame.scanned = new Set();
      frame.progressive = marker === 0xc2;
    } else if (marker === 0xc4 || marker === 0xdb) {
      jpegTables(bytes, start, end, marker, quantization, huffman, path);
    } else if (marker === 0xdd) {
      if (length !== 4) bad();
      restart = view.getUint16(start);
    } else if (marker === 0xda) {
      const scan = jpegScanHeader(bytes, start, end, frame, frame?.progressive, quantization, huffman, path);
      offset = jpegEntropyEnd(bytes, end, restart, path);
      verifyScan?.(bytes, end, offset, frame, scan, restart, huffman);
      continue;
    } else if (marker === 0xe1 && end - start >= 6 && view.getUint32(start) === 0x45786966 && view.getUint16(start + 4) === 0) {
      if (exif) bad();
      exif = true;
      orientation = exifOrientation(bytes.subarray(start + 6, end), path);
    } else if (marker === 0xe2 && end - start >= 14 &&
        String.fromCharCode(...bytes.subarray(start, start + 12)) === 'ICC_PROFILE\0') {
      const part = bytes[start + 12], total = bytes[start + 13];
      if (!part || part > total || (iccTotal && iccTotal !== total) || iccParts.has(part) || start + 14 === end) bad();
      iccTotal = total;
      iccParts.set(part, bytes.subarray(start + 14, end));
      iccBytes += end - start - 14;
      cap(iccBytes, PROFILE_METADATA_BYTES, path, 'imageMetadataBytes');
    } else if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) {
      fail('image.jpeg-marker-unsupported', path);
    }
    offset = end;
  }
  bad();
}

export function inspectImage(bytes, limits, path, verifyScan) {
  if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    return { codec: 'png', mime: 'image/png', ...pngHeader(bytes, limits, path) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return { codec: 'jpeg', mime: 'image/jpeg', ...jpegHeader(bytes, limits, path, verifyScan) };
  }
  fail('image.codec-unsupported', path);
}
