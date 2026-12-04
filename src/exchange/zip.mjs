import { bytesToHex } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { cap, childPath, fail } from './data.mjs';

export const sha256Hex = bytes => bytesToHex(sha256(bytes));

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const LOCAL_SIZE = 30;
const CENTRAL_SIZE = 46;
const END_SIZE = 22;
const UTF8_FLAG = 0x0800;
const DOS_EPOCH = 0x0021;

function classify(path) {
  if (path === 'manifest.json') return 'manifest';
  if (/^documents\/[a-z0-9][a-z0-9-]{0,31}\.json$/.test(path)) return 'document';
  if (/^assets\/[a-f0-9]{64}\.(?:png|jpeg)$/.test(path)) return 'asset';
  fail('zip.path', '/zip');
}

function readPath(bytes, offset, length) {
  if (length < 1 || length > 76) fail('zip.path', '/zip');
  let path = '';
  for (let i = offset; i < offset + length; i++) {
    if (bytes[i] < 0x21 || bytes[i] > 0x7e) fail('zip.path', '/zip');
    path += String.fromCharCode(bytes[i]);
  }
  return path;
}

function readAttributes(version, attributes, path) {
  const host = version >>> 8;
  const unixMode = attributes >>> 16;
  const dos = attributes & 0xffff;
  if (![0, 3].includes(host) || ![10, 20].includes(version & 255) ||
      (dos & ~0x27) || (host === 0 && unixMode) ||
      (unixMode && (unixMode & 0xf000) !== 0x8000)) fail('zip.attributes', path);
}

// Validate the complete layout before exposing a payload. STORE makes each
// validated interval the actual expanded bytes. No inflater is reachable.
export function inspectZip(bytes, limits) {
  const eof = bytes.length - END_SIZE;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = at => view.getUint16(at, true);
  const u32 = at => view.getUint32(at, true);
  if (eof < 0 || u32(eof) !== END || u16(eof + 20) !== 0) fail('zip.end', '/zip');
  const count = u16(eof + 10);
  if (!count || count === 0xffff || u16(eof + 4) || u16(eof + 6) || u16(eof + 8) !== count) fail('zip.disk-or-count', '/zip');
  cap(count, 1 + limits.documents + limits.assets, '/zip', 'entries');
  const start = u32(eof + 16);
  if (start + u32(eof + 12) !== eof) fail('zip.directory', '/zip');

  const entries = new Map();
  let nextLocal = 0;
  let central = start;
  let documentCount = 0, assetCount = 0, length = 0, jsonBytes = 0, assetBytes = 0;
  for (let index = 0; index < count; index++) {
    if (central + CENTRAL_SIZE > eof || u32(central) !== CENTRAL) fail('zip.central-header', '/zip');
    const nameSize = u16(central + 28);
    if (central + CENTRAL_SIZE + nameSize > eof) fail('zip.central-header', '/zip');
    const path = readPath(bytes, central + CENTRAL_SIZE, nameSize);
    const kind = classify(path);
    const address = childPath('/zip', path);
    if (entries.has(path)) fail('zip.duplicate-path', address);
    if (index === 0 && kind !== 'manifest') fail('zip.manifest-first', address);
    const needed = u16(central + 6);
    const flags = u16(central + 8);
    const method = u16(central + 10);
    if (method !== 0) fail('zip.method', address);
    if (![10, 20].includes(needed) || (flags & ~UTF8_FLAG) || u16(central + 30) ||
        u16(central + 32) || u16(central + 34) || (u16(central + 36) & ~1)) fail('zip.flags', address);
    readAttributes(u16(central + 4), u32(central + 38), address);

    const crc = u32(central + 16);
    const size = u32(central + 20);
    const declared = u32(central + 24);
    if (size === 0 || size !== declared || size === 0xffffffff) fail('zip.size', address);
    const offset = u32(central + 42);
    if (offset !== nextLocal || offset + LOCAL_SIZE > start) fail('zip.layout', address);
    if (u32(offset) !== LOCAL || u16(offset + 4) !== needed || u16(offset + 6) !== flags ||
        u16(offset + 8) !== method || u32(offset + 10) !== u32(central + 12) ||
        u16(offset + 26) !== nameSize || u16(offset + 28)) fail('zip.local-header', address);
    if (u32(offset + 14) !== crc || u32(offset + 18) !== size || u32(offset + 22) !== declared) {
      fail('zip.header-mismatch', address);
    }
    const content = offset + LOCAL_SIZE + nameSize;
    const end = content + size;
    if (end > start) fail('zip.layout', address);
    for (let i = 0; i < nameSize; i++) {
      if (bytes[offset + LOCAL_SIZE + i] !== bytes[central + CENTRAL_SIZE + i]) fail('zip.local-path', address);
    }

    const actual = end - content;
    cap(length += actual, limits.payloadBytes, address, 'payloadBytes');
    if (kind === 'asset') {
      cap(++assetCount, limits.assets, address, 'assets');
      cap(actual, limits.assetBytes, address, 'assetBytes');
      cap(assetBytes += actual, limits.totalAssetBytes, address, 'totalAssetBytes');
    } else {
      cap(actual, kind === 'manifest' ? limits.manifestBytes : limits.documentBytes, address, kind + 'Bytes');
      cap(jsonBytes += actual, limits.jsonBytes, address, 'jsonBytes');
      if (kind === 'document') cap(++documentCount, limits.documents, address, 'documents');
    }
    entries.set(path, { bytes: bytes.subarray(content, end), crc, address });
    central += CENTRAL_SIZE + nameSize;
    nextLocal = end;
  }
  if (central !== eof || nextLocal !== start) fail('zip.layout', '/zip');
  return entries;
}

export function checkedPayload(entry, hash) {
  if (crc32(entry.bytes) !== entry.crc) fail('zip.crc', entry.address);
  if (hash !== undefined && sha256Hex(entry.bytes) !== hash) fail('zip.sha256', entry.address);
  return entry.bytes;
}

export function writeZip(entries, limits) {
  let localBytes = 0, centralBytes = 0, payloadBytes = 0;
  for (const [path, bytes] of entries) {
    localBytes += LOCAL_SIZE + path.length + bytes.length;
    centralBytes += CENTRAL_SIZE + path.length;
    payloadBytes += bytes.length;
  }
  cap(payloadBytes, limits.payloadBytes, '/zip', 'payloadBytes');
  const length = localBytes + centralBytes + END_SIZE;
  cap(length, limits.archiveBytes, '/zip', 'archiveBytes');
  const output = new Uint8Array(length);
  const view = new DataView(output.buffer);
  const u16 = (at, value) => view.setUint16(at, value, true);
  const u32 = (at, value) => view.setUint32(at, value, true);
  let local = 0, central = localBytes;
  for (const [path, bytes] of entries) {
    const crc = crc32(bytes);
    u32(local, LOCAL);
    u16(local + 4, 20);
    u16(local + 12, DOS_EPOCH);
    u32(local + 14, crc);
    u32(local + 18, bytes.length);
    u32(local + 22, bytes.length);
    u16(local + 26, path.length);

    u32(central, CENTRAL);
    u16(central + 4, 20);
    u16(central + 6, 20);
    u16(central + 14, DOS_EPOCH);
    u32(central + 16, crc);
    u32(central + 20, bytes.length);
    u32(central + 24, bytes.length);
    u16(central + 28, path.length);
    u32(central + 42, local);

    for (let i = 0; i < path.length; i++) {
      output[local + LOCAL_SIZE + i] = output[central + CENTRAL_SIZE + i] = path.charCodeAt(i);
    }
    output.set(bytes, local + LOCAL_SIZE + path.length);
    local += LOCAL_SIZE + path.length + bytes.length;
    central += CENTRAL_SIZE + path.length;
  }
  u32(central, END);
  u16(central + 8, entries.size);
  u16(central + 10, entries.size);
  u32(central + 12, centralBytes);
  u32(central + 16, localBytes);
  return output;
}
