const MiB = 1024 ** 2;

export const EXCHANGE_LIMITS = Object.freeze({
  archiveBytes: 32 * MiB,
  payloadBytes: 28 * MiB,
  manifestBytes: 256 * 1024,
  documentBytes: 4 * MiB,
  jsonBytes: 8 * MiB,
  jsonDepth: 64,
  jsonValues: 400_000,
  objectKeys: 128,
  documents: 16,
  slides: 64,
  nodes: 5000,
  groupDepth: 24,
  textUnitsPerLayer: 64_000,
  textUnits: 512_000,
  runsPerLayer: 4000,
  runs: 16_000,
  metadataDepth: 8,
  metadataKeys: 64,
  metadataBytesPerObject: 2048,
  metadataBytes: 128 * 1024,
  diagnostics: 4096,
  assets: 128,
  assetBytes: 8 * MiB,
  totalAssetBytes: 20 * MiB,
  imageDimension: 8192,
  imagePixels: 16_777_216,
  totalImagePixels: 33_554_432,
  imageSections: 4096,
  imageReferences: 5000,
  referencedAssetBytes: 64 * MiB,
  referencedImagePixels: 67_108_864,
});

export class ExchangeError extends Error {
  constructor(code, path = '', detail) {
    super(code + (path ? ' at ' + path : ''));
    this.name = 'ExchangeError';
    this.diagnostic = { severity: 'error', code, path, ...(detail === undefined ? {} : { detail }) };
  }
}

export function fail(code, path, detail) {
  throw new ExchangeError(code, path, detail);
}

export const childPath = (path, key) => path + '/' + String(key).replace(/~/g, '~0').replace(/\//g, '~1');
export const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const utf8Minimum = [0, 0x80, 0x800, 0x10000];
const forbidden = key => ['__proto__', 'prototype', 'constructor'].includes(key);

export function limitsFor(overrides = {}) {
  const limits = { ...EXCHANGE_LIMITS };
  for (const [key, value] of dataEntries(overrides, '/limits', Object.keys(limits).length)) {
    if (!hasOwn(limits, key) || !Number.isSafeInteger(value) || value < 0 || value > limits[key]) {
      fail('limit.invalid', childPath('/limits', key));
    }
    limits[key] = value;
  }
  return limits;
}

export function cap(actual, max, path, name) {
  if (actual > max) fail('limit.exceeded', path, name);
}

export function warn(context, code, path, detail) {
  const { warnings, limits } = context;
  cap(warnings.length + 1, limits.diagnostics, path, 'diagnostics');
  warnings.push({ severity: 'warning', code, path, ...(detail === undefined ? {} : { detail }) });
}

export function contextFor(limits, hashStats = undefined) {
  return { limits, hashStats, warnings: [], json: { values: 0, bytes: 0 }, metadataBytes: 0 };
}

export function dataEntries(value, path, max) {
  if (value === null || typeof value !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value))) fail('value.object', path);
  const keys = Reflect.ownKeys(value);
  cap(keys.length, max, path, 'objectKeys');
  return keys.map(key => {
    if (typeof key !== 'string' || forbidden(key)) fail('value.key', path);
    if (key.length > 200) fail('value.key', path);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !hasOwn(descriptor, 'value')) {
      fail('value.property', childPath(path, key));
    }
    return [key, descriptor.value];
  });
}

export function dataArray(value, path, max, name) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) fail('value.array', path);
  const { value: length } = Object.getOwnPropertyDescriptor(value, 'length');
  cap(length, max, path, name);
  if (Reflect.ownKeys(value).length !== length + 1) fail('value.array', path);
  return Array.from({ length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (!descriptor || !descriptor.enumerable || !hasOwn(descriptor, 'value')) {
      fail('value.property', childPath(path, index));
    }
    return descriptor.value;
  });
}

const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const getter = (object, key) => Object.getOwnPropertyDescriptor(object, key).get;
const byteArrayTag = getter(typedArray, Symbol.toStringTag);
const byteArrayBuffer = getter(typedArray, 'buffer');
const byteArrayOffset = getter(typedArray, 'byteOffset');
const byteArrayLength = getter(typedArray, 'byteLength');
const bufferLength = getter(ArrayBuffer.prototype, 'byteLength');

export function byteView(value, path, max, name) {
  if (!ArrayBuffer.isView(value) || byteArrayTag.call(value) !== 'Uint8Array') fail('value.bytes', path);
  try {
    const buffer = byteArrayBuffer.call(value);
    bufferLength.call(buffer); // Ordinary ArrayBuffer only. Shared storage can change during verification.
    const length = byteArrayLength.call(value);
    cap(length, max, path, name);
    return new Uint8Array(buffer, byteArrayOffset.call(value), length);
  } catch (error) {
    if (error instanceof ExchangeError) throw error;
    fail('value.bytes', path);
  }
}

// Count UTF-8 bytes before allocating output. In JSON, also account for escapes.
export function stringBytes(value, path, json = false) {
  let bytes = json ? 2 : 0;
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = value.charCodeAt(++i);
      if (!(low >= 0xdc00 && low <= 0xdfff)) fail('text.invalid-unicode', path);
      bytes += 4;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      fail('text.invalid-unicode', path);
    } else if (json && unit < 32) {
      bytes += [8, 9, 10, 12, 13].includes(unit) ? 2 : 6;
    } else if (json && (unit === 34 || unit === 92)) {
      bytes += 2;
    } else {
      bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
    }
  }
  return bytes;
}

export function utf8Encode(value, path = '', max = Infinity, name = 'jsonBytes') {
  const size = stringBytes(value, path);
  cap(size, max, path, name);
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(value);

  const out = new Uint8Array(size);
  let offset = 0;
  for (const character of value) {
    const point = character.codePointAt(0);
    if (point < 0x80) out[offset++] = point;
    else if (point < 0x800) {
      out[offset++] = 0xc0 | (point >>> 6);
      out[offset++] = 0x80 | (point & 63);
    } else {
      if (point >= 0x10000) {
        out[offset++] = 0xf0 | (point >>> 18);
        out[offset++] = 0x80 | ((point >>> 12) & 63);
      } else {
        out[offset++] = 0xe0 | (point >>> 12);
      }
      out[offset++] = 0x80 | ((point >>> 6) & 63);
      out[offset++] = 0x80 | (point & 63);
    }
  }
  return out;
}

function utf8Decode(bytes, path) {
  if (typeof TextDecoder === 'function') {
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      fail('json.utf8', path);
    }
  }
  const chunks = [];
  let units = [];
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i++];
    let point = first;
    if (first >= 0x80) {
      const width = first >= 0xc2 && first <= 0xdf ? 1
        : first >= 0xe0 && first <= 0xef ? 2 : first >= 0xf0 && first <= 0xf4 ? 3 : 0;
      if (!width || i + width > bytes.length) fail('json.utf8', path);
      point &= 0x7f >>> (width + 1);
      for (let n = 0; n < width; n++) {
        const next = bytes[i++];
        if ((next & 0xc0) !== 0x80) fail('json.utf8', path);
        point = point * 64 + (next & 63);
      }
      if (point < utf8Minimum[width] || point > 0x10ffff ||
          (point >= 0xd800 && point <= 0xdfff)) fail('json.utf8', path);
    }
    if (point >= 0x10000) units.push(0xd800 + ((point - 0x10000) >>> 10), 0xdc00 + (point & 1023));
    else units.push(point);
    if (units.length >= 2048) {
      chunks.push(String.fromCharCode(...units));
      units = [];
    }
  }
  chunks.push(String.fromCharCode(...units));
  return chunks.join('');
}

export function snapshotJson(value, path, context, byteLimit) {
  const { json, limits } = context;
  const start = json.bytes;
  const active = new Set();
  function charge(bytes, at) {
    json.bytes += bytes;
    cap(json.bytes, limits.jsonBytes, at, 'jsonBytes');
    if (byteLimit) cap(json.bytes - start, limits[byteLimit], at, byteLimit);
  }
  function visit(item, at, depth) {
    cap(depth, limits.jsonDepth, at, 'jsonDepth');
    cap(++json.values, limits.jsonValues, at, 'jsonValues');
    if (typeof item === 'string') {
      cap(item.length, limits.jsonBytes - json.bytes, at, 'jsonBytes');
      if (byteLimit) cap(item.length, limits[byteLimit] - (json.bytes - start), at, byteLimit);
      charge(stringBytes(item, at, true), at);
      return item;
    }
    if (item === null || typeof item === 'boolean' || Number.isFinite(item)) {
      charge(JSON.stringify(item).length, at);
      return Object.is(item, -0) ? 0 : item;
    }
    if (item === undefined || typeof item !== 'object') fail('value.json', at);
    if (active.has(item)) fail('graph.cycle', at);
    active.add(item);
    if (Array.isArray(item)) {
      const array = dataArray(item, at, limits.jsonValues - json.values, 'jsonValues');
      charge(2 + Math.max(0, array.length - 1), at);
      const result = array.map((entry, index) => visit(entry, childPath(at, index), depth + 1));
      active.delete(item);
      return result;
    }
    const result = Object.create(null);
    const entries = dataEntries(item, at, limits.objectKeys);
    charge(2 + Math.max(0, entries.length - 1), at);
    for (const [key, entry] of entries) {
      const next = childPath(at, key);
      charge(stringBytes(key, next, true) + 1, next);
      result[key] = visit(entry, next, depth + 1);
    }
    active.delete(item);
    return result;
  }
  return visit(value, path, 0);
}

// A bounded JSON reader detects duplicate keys (including escaped aliases) before
// any property can be overwritten and enforces depth before descending.
export function parseJson(bytes, path, context) {
  const { limits, json } = context;
  cap(json.bytes += bytes.length, limits.jsonBytes, path, 'jsonBytes');
  const source = utf8Decode(bytes, path);
  const token = /true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
  let offset = 0;
  const whitespace = () => {
    while (source[offset] === ' ' || source[offset] === '\t' || source[offset] === '\n' || source[offset] === '\r') offset++;
  };
  function scalar(at) {
    let value;
    if (source[offset] === '"') {
      const start = offset++;
      while (offset < source.length && source[offset] !== '"') {
        if (source[offset] === '\\') offset++;
        offset++;
      }
      if (source[offset++] !== '"') fail('json.syntax', at);
      try {
        value = JSON.parse(source.slice(start, offset));
      } catch {
        fail('json.syntax', at);
      }
    } else {
      token.lastIndex = offset;
      const match = token.exec(source);
      if (!match) fail('json.syntax', at);
      offset = token.lastIndex;
      value = JSON.parse(match[0]);
    }
    if (typeof value === 'string') stringBytes(value, at);
    if (typeof value === 'number' && !Number.isFinite(value)) fail('value.json', at);
    return Object.is(value, -0) ? 0 : value;
  }
  function visit(at, depth) {
    cap(depth, limits.jsonDepth, at, 'jsonDepth');
    cap(++json.values, limits.jsonValues, at, 'jsonValues');
    whitespace();
    const first = source[offset];
    if (first !== '[' && first !== '{') return scalar(at);
    offset++;
    const array = first === '[';
    const result = array ? [] : Object.create(null);
    const end = array ? ']' : '}';
    whitespace();
    if (source[offset] === end) {
      offset++;
      return result;
    }
    let count = 0;
    for (;;) {
      if (array) result.push(visit(childPath(at, count), depth + 1));
      else {
        if (source[offset] !== '"') fail('json.syntax', at);
        const key = scalar(at);
        if (key.length > 200 || forbidden(key)) fail('value.key', at);
        const next = childPath(at, key);
        if (hasOwn(result, key)) fail('json.duplicate-key', next);
        cap(count + 1, limits.objectKeys, at, 'objectKeys');
        whitespace();
        if (source[offset++] !== ':') fail('json.syntax', next);
        result[key] = visit(next, depth + 1);
      }
      count++;
      whitespace();
      const delimiter = source[offset++];
      if (delimiter === end) return result;
      if (delimiter !== ',') fail('json.syntax', at);
      whitespace();
    }
  }
  const result = visit(path, 0);
  whitespace();
  if (offset !== source.length) fail('json.syntax', path);
  return result;
}
