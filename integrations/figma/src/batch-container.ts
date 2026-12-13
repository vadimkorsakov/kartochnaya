import { decodeExchange, EXCHANGE_LIMITS, ExchangeError } from '../../../src/exchange/index.mjs';
import { FIGMA_EXCHANGE_LIMITS } from '../../../src/exchange/adapters/figma-profile.mjs';
import { parseJson, utf8Encode } from '../../../src/exchange/data.mjs';
import { crc32 } from '../../../src/exchange/zip.mjs';
import { sha256Hex, type Sha256Stats } from '../../../src/exchange/sha256.mjs';
import type { Packet } from './model.ts';

export const BATCH_FORMAT = 'kartochnaya-figma-batch-v1' as const;
export const BATCH_EXTENSION = '.kartobatch' as const;
export const BATCH_VERSION = Object.freeze({ major: 1, minor: 0 });
export const SUPPORTED_BATCH_CAPABILITIES = new Set(['batch.v1']);

const MiB = 1024 ** 2;

export const BATCH_LIMITS = Object.freeze({
  archiveBytes: 128 * MiB,
  payloadBytes: 124 * MiB,
  manifestBytes: 2 * MiB,
  documents: 200,
  totalSlides: 500,
  packageBytes: FIGMA_EXCHANGE_LIMITS.archiveBytes,
  jsonBytes: 2 * MiB,
  jsonDepth: 32,
  jsonValues: 200_000,
  objectKeys: 64,
});

export type GroupingMode = 'day' | 'week' | 'month';

export type BatchCalendarKeys = {
  date: string;
  week: string;
  month: string;
};

export type BatchSlideDescriptor = {
  slideId: string;
  name: string;
  width: number;
  height: number;
};

export type BatchManifestDocument = {
  documentId: string;
  title: string;
  kind: 'card' | 'template';
  isSeries: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  calendar?: BatchCalendarKeys;
  revisionId: string;
  contentFingerprint: string;
  slideCount: number;
  slides: BatchSlideDescriptor[];
  packagePath: string;
  packageBytes: number;
  packageSha256: string;
};

export type BatchManifest = {
  format: typeof BATCH_FORMAT;
  version: { major: number; minor: number };
  minReader: { major: number; minor: number };
  requiredCapabilities: string[];
  jobId: string;
  createdAt: string;
  producer: { id: string; version: string };
  project: { id: string; name: string };
  grouping: {
    mode: GroupingMode;
    timeZone?: string;
    utcOffsetMinutes?: number;
  };
  documents: BatchManifestDocument[];
};

export type BatchBuildDocumentInput = {
  documentId: string;
  title?: string;
  kind?: 'card' | 'template';
  createdAt: string | null;
  updatedAt?: string | null;
  calendar?: BatchCalendarKeys;
  revisionId: string;
  kartofxBytes: Uint8Array;
};

export type BatchBuildInput = {
  jobId?: string;
  createdAt?: string;
  producer?: { id: string; version: string };
  project: { id: string; name: string };
  grouping: {
    mode: GroupingMode;
    timeZone?: string;
    utcOffsetMinutes?: number;
  };
  documents: BatchBuildDocumentInput[];
  requiredCapabilities?: string[];
};

export type InspectedBatch = {
  manifest: BatchManifest;
  packages: Map<string, Uint8Array>;
};

export class BatchError extends Error {
  readonly code: string;
  readonly path: string;
  readonly detail?: string;

  constructor(code: string, path = '', detail?: string) {
    super(code + (path ? ' at ' + path : '') + (detail ? ': ' + detail : ''));
    this.name = 'BatchError';
    this.code = code;
    this.path = path;
    this.detail = detail;
  }
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const LOCAL_SIZE = 30;
const CENTRAL_SIZE = 46;
const END_SIZE = 22;
const UTF8_FLAG = 0x0800;
const DOS_EPOCH = 0x0021;

const HEX_64_RE = /^[a-f0-9]{64}$/;
const ID_RE = /^[^\u0000-\u001f\u007f]{1,200}$/;
const PACKAGE_PATH_RE = /^packages\/[a-z0-9][a-z0-9_-]{0,47}\.kartofx$/;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CALENDAR_WEEK_RE = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;
const CALENDAR_MONTH_RE = /^\d{4}-(?:0[1-9]|1[0-2])$/;

function failBatch(code: string, path = '', detail?: string): never {
  throw new BatchError(code, path, detail);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function assertNonEmptyId(value: unknown, path: string): string {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    failBatch('batch.id', path);
  }
  return value;
}

function assertString(value: unknown, path: string, min = 0, max = 400): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    failBatch('batch.string', path);
  }
  return value;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= days;
}

export function assertValidIsoTimestamp(value: unknown, path: string): string {
  if (typeof value !== 'string' || !ISO_TS_RE.test(value)) {
    failBatch('batch.date', path);
  }
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(5, 7));
  const d = Number(value.slice(8, 10));
  const hh = Number(value.slice(11, 13));
  const mm = Number(value.slice(14, 16));
  const ss = Number(value.slice(17, 19));
  if (!isValidCalendarDate(y, m, d) || hh > 23 || mm > 59 || ss > 59) {
    failBatch('batch.date', path);
  }
  if (!value.endsWith('Z')) {
    const signIndex = Math.max(value.lastIndexOf('+'), value.lastIndexOf('-'));
    const oh = Number(value.slice(signIndex + 1, signIndex + 3));
    const om = Number(value.slice(signIndex + 4, signIndex + 6));
    if (oh > 23 || om > 59) failBatch('batch.date', path);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) failBatch('batch.date', path);
  return value;
}

function assertValidCalendar(value: unknown, path: string): BatchCalendarKeys {
  if (!isPlainRecord(value)) failBatch('batch.calendar', path);
  const { date, week, month } = value;
  if (typeof date !== 'string' || !CALENDAR_DATE_RE.test(date)) failBatch('batch.calendar', path + '/date');
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  if (!isValidCalendarDate(y, m, d)) failBatch('batch.calendar', path + '/date');
  if (typeof week !== 'string' || !CALENDAR_WEEK_RE.test(week)) failBatch('batch.calendar', path + '/week');
  if (typeof month !== 'string' || !CALENDAR_MONTH_RE.test(month)) failBatch('batch.calendar', path + '/month');
  return { date, week, month };
}

function canonicalValue(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Object.is(value, -0) ? 0 : value;
  if (Array.isArray(value)) return value.map(item => canonicalValue(item));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) out[key] = canonicalValue(entry);
    }
    return out;
  }
  return null;
}

/**
 * Computes a deterministic SHA-256 fingerprint of the imported design content,
 * excluding volatile transport fields (`createdAt`, `producer`, `diagnostics`).
 */
export function computeContentFingerprint(
  decodedExchangeValue: {
    documents: {
      id: string;
      name: string;
      kind: 'card' | 'template';
      slides: {
        id: string;
        name: string;
        width: number;
        height: number;
        background?: unknown;
        nodes: unknown[];
      }[];
    }[];
    assets: { id: string; mime: string; width: number; height: number }[];
  },
  hashStats?: Sha256Stats,
): string {
  const canonicalPayload = canonicalValue({
    documents: decodedExchangeValue.documents.map(doc => ({
      kind: doc.kind,
      name: doc.name,
      slides: doc.slides.map(slide => ({
        name: slide.name,
        width: slide.width,
        height: slide.height,
        background: slide.background ?? null,
        nodes: slide.nodes,
      })),
    })),
    assets: [...decodedExchangeValue.assets]
      .map(asset => ({ id: asset.id, mime: asset.mime, width: asset.width, height: asset.height }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  });
  const encoded = utf8Encode(JSON.stringify(canonicalPayload), '/fingerprint', 16 * MiB, 'fingerprint');
  return sha256Hex(encoded, hashStats, 'encode-document');
}

function classifyBatchZipPath(path: string): 'manifest' | 'package' {
  if (path === 'batch-manifest.json') return 'manifest';
  if (PACKAGE_PATH_RE.test(path)) return 'package';
  failBatch('batch.zip-path', '/zip', path);
}

function readZipPath(bytes: Uint8Array, offset: number, length: number): string {
  if (length < 1 || length > 80) failBatch('batch.zip-path', '/zip');
  let path = '';
  for (let i = offset; i < offset + length; i++) {
    if (bytes[i] < 0x21 || bytes[i] > 0x7e) failBatch('batch.zip-path', '/zip');
    path += String.fromCharCode(bytes[i]);
  }
  return path;
}

function readZipAttributes(version: number, attributes: number, path: string): void {
  const host = version >>> 8;
  const unixMode = attributes >>> 16;
  const dos = attributes & 0xffff;
  if (
    ![0, 3].includes(host) ||
    ![10, 20].includes(version & 255) ||
    (dos & ~0x27) ||
    (host === 0 && unixMode) ||
    (unixMode && (unixMode & 0xf000) !== 0x8000)
  ) {
    failBatch('batch.zip-attributes', path);
  }
}

export function inspectBatchZip(bytes: Uint8Array): Map<string, { bytes: Uint8Array; crc: number; path: string }> {
  if (!(bytes instanceof Uint8Array) || bytes.length < END_SIZE || bytes.length > BATCH_LIMITS.archiveBytes) {
    failBatch('batch.archive-size', '/zip');
  }
  const eof = bytes.length - END_SIZE;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  if (eof < 0 || u32(eof) !== END || u16(eof + 20) !== 0) failBatch('batch.zip-end', '/zip');
  const count = u16(eof + 10);
  if (!count || count === 0xffff || u16(eof + 4) || u16(eof + 6) || u16(eof + 8) !== count) {
    failBatch('batch.zip-count', '/zip');
  }
  if (count > 1 + BATCH_LIMITS.documents) failBatch('batch.document-limit', '/zip');
  const start = u32(eof + 16);
  if (start + u32(eof + 12) !== eof) failBatch('batch.zip-directory', '/zip');

  const entries = new Map<string, { bytes: Uint8Array; crc: number; path: string }>();
  let nextLocal = 0;
  let central = start;
  let totalPayload = 0;
  let packageCount = 0;

  for (let index = 0; index < count; index++) {
    if (central + CENTRAL_SIZE > eof || u32(central) !== CENTRAL) failBatch('batch.zip-central', '/zip');
    const nameSize = u16(central + 28);
    if (central + CENTRAL_SIZE + nameSize > eof) failBatch('batch.zip-central', '/zip');
    const path = readZipPath(bytes, central + CENTRAL_SIZE, nameSize);
    const kind = classifyBatchZipPath(path);
    const address = '/' + path;
    if (entries.has(path)) failBatch('batch.zip-duplicate-path', address);
    if (index === 0 && kind !== 'manifest') failBatch('batch.zip-manifest-first', address);
    const needed = u16(central + 6);
    const flags = u16(central + 8);
    const method = u16(central + 10);
    if (method !== 0) failBatch('batch.zip-method', address);
    if (
      ![10, 20].includes(needed) ||
      (flags & ~UTF8_FLAG) ||
      u16(central + 30) ||
      u16(central + 32) ||
      u16(central + 34) ||
      (u16(central + 36) & ~1)
    ) {
      failBatch('batch.zip-flags', address);
    }
    readZipAttributes(u16(central + 4), u32(central + 38), address);

    const crc = u32(central + 16);
    const size = u32(central + 20);
    const declared = u32(central + 24);
    if (size === 0 || size !== declared || size === 0xffffffff) failBatch('batch.zip-size', address);
    const offset = u32(central + 42);
    if (offset !== nextLocal || offset + LOCAL_SIZE > start) failBatch('batch.zip-layout', address);
    if (
      u32(offset) !== LOCAL ||
      u16(offset + 4) !== needed ||
      u16(offset + 6) !== flags ||
      u16(offset + 8) !== method ||
      u32(offset + 10) !== u32(central + 12) ||
      u16(offset + 26) !== nameSize ||
      u16(offset + 28)
    ) {
      failBatch('batch.zip-local-header', address);
    }
    if (u32(offset + 14) !== crc || u32(offset + 18) !== size || u32(offset + 22) !== declared) {
      failBatch('batch.zip-header-mismatch', address);
    }
    const content = offset + LOCAL_SIZE + nameSize;
    const end = content + size;
    if (end > start) failBatch('batch.zip-layout', address);
    for (let i = 0; i < nameSize; i++) {
      if (bytes[offset + LOCAL_SIZE + i] !== bytes[central + CENTRAL_SIZE + i]) {
        failBatch('batch.zip-local-path', address);
      }
    }

    const actual = end - content;
    totalPayload += actual;
    if (totalPayload > BATCH_LIMITS.payloadBytes) failBatch('batch.payload-limit', address);
    if (kind === 'manifest') {
      if (actual > BATCH_LIMITS.manifestBytes) failBatch('batch.manifest-limit', address);
    } else {
      packageCount++;
      if (packageCount > BATCH_LIMITS.documents) failBatch('batch.document-limit', address);
      if (actual > BATCH_LIMITS.packageBytes) failBatch('batch.package-limit', address);
    }

    entries.set(path, { bytes: bytes.subarray(content, end), crc, path });
    central += CENTRAL_SIZE + nameSize;
    nextLocal = end;
  }

  if (central !== eof || nextLocal !== start) failBatch('batch.zip-layout', '/zip');
  return entries;
}

function writeBatchZip(entries: Map<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  let localBytes = 0;
  let centralBytes = 0;
  let payloadBytes = 0;
  for (const [path, bytes] of entries) {
    localBytes += LOCAL_SIZE + path.length + bytes.length;
    centralBytes += CENTRAL_SIZE + path.length;
    payloadBytes += bytes.length;
  }
  if (payloadBytes > BATCH_LIMITS.payloadBytes) failBatch('batch.payload-limit', '/zip');
  const length = localBytes + centralBytes + END_SIZE;
  if (length > BATCH_LIMITS.archiveBytes) failBatch('batch.archive-limit', '/zip');
  const output = new Uint8Array(length);
  const view = new DataView(output.buffer);
  const u16 = (at: number, value: number) => view.setUint16(at, value, true);
  const u32 = (at: number, value: number) => view.setUint32(at, value, true);
  let local = 0;
  let central = localBytes;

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

function checkedBatchEntry(
  entry: { bytes: Uint8Array; crc: number; path: string },
  expectedSha256?: string,
  hashStats?: Sha256Stats,
): Uint8Array {
  if (crc32(entry.bytes) !== entry.crc) failBatch('batch.crc', '/' + entry.path);
  if (expectedSha256 !== undefined) {
    const actual = sha256Hex(entry.bytes, hashStats, 'zip-document');
    if (actual !== expectedSha256) failBatch('batch.sha256', '/' + entry.path);
  }
  return entry.bytes;
}

function validateManifestObject(raw: unknown): BatchManifest {
  if (!isPlainRecord(raw)) failBatch('batch.manifest-object', '/manifest');
  if (raw.format !== BATCH_FORMAT) failBatch('batch.format', '/manifest/format');

  if (!isPlainRecord(raw.version) || !isPlainRecord(raw.minReader)) {
    failBatch('batch.version', '/manifest/version');
  }
  const version = {
    major: Number(raw.version.major),
    minor: Number(raw.version.minor),
  };
  const minReader = {
    major: Number(raw.minReader.major),
    minor: Number(raw.minReader.minor),
  };
  if (
    !Number.isSafeInteger(version.major) ||
    !Number.isSafeInteger(version.minor) ||
    !Number.isSafeInteger(minReader.major) ||
    !Number.isSafeInteger(minReader.minor) ||
    minReader.major !== BATCH_VERSION.major ||
    minReader.minor > BATCH_VERSION.minor ||
    version.major !== BATCH_VERSION.major
  ) {
    failBatch('batch.version-unsupported', '/manifest/minReader');
  }

  if (!Array.isArray(raw.requiredCapabilities) || raw.requiredCapabilities.length > 32) {
    failBatch('batch.capabilities', '/manifest/requiredCapabilities');
  }
  const requiredCapabilities: string[] = [];
  for (const [i, cap] of raw.requiredCapabilities.entries()) {
    if (typeof cap !== 'string' || !SUPPORTED_BATCH_CAPABILITIES.has(cap)) {
      failBatch('batch.capability-unsupported', '/manifest/requiredCapabilities/' + i, String(cap));
    }
    if (!requiredCapabilities.includes(cap)) requiredCapabilities.push(cap);
  }

  const jobId = assertNonEmptyId(raw.jobId, '/manifest/jobId');
  const createdAt = assertValidIsoTimestamp(raw.createdAt, '/manifest/createdAt');

  if (!isPlainRecord(raw.producer)) failBatch('batch.producer', '/manifest/producer');
  const producer = {
    id: assertString(raw.producer.id, '/manifest/producer/id', 1, 80),
    version: assertString(raw.producer.version, '/manifest/producer/version', 1, 80),
  };

  if (!isPlainRecord(raw.project)) failBatch('batch.project', '/manifest/project');
  const project = {
    id: assertNonEmptyId(raw.project.id, '/manifest/project/id'),
    name: assertString(raw.project.name, '/manifest/project/name', 1, 200),
  };

  if (!isPlainRecord(raw.grouping)) failBatch('batch.grouping', '/manifest/grouping');
  if (raw.grouping.mode !== 'day' && raw.grouping.mode !== 'week' && raw.grouping.mode !== 'month') {
    failBatch('batch.grouping-mode', '/manifest/grouping/mode');
  }
  const grouping: BatchManifest['grouping'] = { mode: raw.grouping.mode };
  if (raw.grouping.timeZone !== undefined) {
    grouping.timeZone = assertString(raw.grouping.timeZone, '/manifest/grouping/timeZone', 1, 100);
  }
  if (raw.grouping.utcOffsetMinutes !== undefined) {
    const offset = raw.grouping.utcOffsetMinutes;
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < -840 || offset > 840) {
      failBatch('batch.grouping-offset', '/manifest/grouping/utcOffsetMinutes');
    }
    grouping.utcOffsetMinutes = offset;
  }

  if (!Array.isArray(raw.documents) || raw.documents.length === 0 || raw.documents.length > BATCH_LIMITS.documents) {
    failBatch('batch.documents', '/manifest/documents');
  }

  const seenDocRevs = new Set<string>();
  const seenPackagePaths = new Set<string>();
  let totalSlides = 0;

  const documents: BatchManifestDocument[] = raw.documents.map((item, idx) => {
    const basePath = '/manifest/documents/' + idx;
    if (!isPlainRecord(item)) failBatch('batch.document', basePath);

    const documentId = assertNonEmptyId(item.documentId, basePath + '/documentId');
    const title = assertString(item.title, basePath + '/title', 0, 200);
    if (item.kind !== 'card' && item.kind !== 'template') failBatch('batch.document-kind', basePath + '/kind');
    if (typeof item.isSeries !== 'boolean') failBatch('batch.document-series', basePath + '/isSeries');

    const createdAtDoc = item.createdAt === null ? null : assertValidIsoTimestamp(item.createdAt, basePath + '/createdAt');
    const updatedAtDoc = item.updatedAt === null || item.updatedAt === undefined
      ? null
      : assertValidIsoTimestamp(item.updatedAt, basePath + '/updatedAt');

    const calendar = item.calendar !== undefined ? assertValidCalendar(item.calendar, basePath + '/calendar') : undefined;
    const revisionId = assertNonEmptyId(item.revisionId, basePath + '/revisionId');

    const docRevKey = documentId + '\u0000' + revisionId;
    if (seenDocRevs.has(docRevKey)) failBatch('batch.duplicate-doc-revision', basePath);
    seenDocRevs.add(docRevKey);

    if (typeof item.contentFingerprint !== 'string' || !HEX_64_RE.test(item.contentFingerprint)) {
      failBatch('batch.fingerprint', basePath + '/contentFingerprint');
    }

    if (!Array.isArray(item.slides) || item.slides.length === 0 || item.slides.length > 64) {
      failBatch('batch.slides', basePath + '/slides');
    }
    if (typeof item.slideCount !== 'number' || item.slideCount !== item.slides.length) {
      failBatch('batch.slide-count', basePath + '/slideCount');
    }
    totalSlides += item.slides.length;
    if (totalSlides > BATCH_LIMITS.totalSlides) {
      failBatch('batch.total-slides-limit', basePath + '/slides');
    }

    const seenSlideIds = new Set<string>();
    const slides: BatchSlideDescriptor[] = item.slides.map((s, si) => {
      const sp = basePath + '/slides/' + si;
      if (!isPlainRecord(s)) failBatch('batch.slide', sp);
      const slideId = assertNonEmptyId(s.slideId, sp + '/slideId');
      if (seenSlideIds.has(slideId)) failBatch('batch.duplicate-slide-id', sp + '/slideId');
      seenSlideIds.add(slideId);
      const name = assertString(s.name, sp + '/name', 0, 200);
      if (
        typeof s.width !== 'number' ||
        !Number.isSafeInteger(s.width) ||
        s.width < 1 ||
        s.width > 8192 ||
        typeof s.height !== 'number' ||
        !Number.isSafeInteger(s.height) ||
        s.height < 1 ||
        s.height > 8192
      ) {
        failBatch('batch.slide-size', sp);
      }
      return { slideId, name, width: s.width, height: s.height };
    });

    if (typeof item.packagePath !== 'string' || !PACKAGE_PATH_RE.test(item.packagePath)) {
      failBatch('batch.package-path', basePath + '/packagePath');
    }
    if (seenPackagePaths.has(item.packagePath)) {
      failBatch('batch.duplicate-package-path', basePath + '/packagePath');
    }
    seenPackagePaths.add(item.packagePath);

    if (
      typeof item.packageBytes !== 'number' ||
      !Number.isSafeInteger(item.packageBytes) ||
      item.packageBytes < 1 ||
      item.packageBytes > BATCH_LIMITS.packageBytes
    ) {
      failBatch('batch.package-bytes', basePath + '/packageBytes');
    }
    if (typeof item.packageSha256 !== 'string' || !HEX_64_RE.test(item.packageSha256)) {
      failBatch('batch.package-sha256', basePath + '/packageSha256');
    }

    return {
      documentId,
      title,
      kind: item.kind,
      isSeries: item.isSeries,
      createdAt: createdAtDoc,
      updatedAt: updatedAtDoc,
      ...(calendar ? { calendar } : {}),
      revisionId,
      contentFingerprint: item.contentFingerprint,
      slideCount: item.slideCount,
      slides,
      packagePath: item.packagePath,
      packageBytes: item.packageBytes,
      packageSha256: item.packageSha256,
    };
  });

  return {
    format: BATCH_FORMAT,
    version,
    minReader,
    requiredCapabilities,
    jobId,
    createdAt,
    producer,
    project,
    grouping,
    documents,
  };
}

export function inspectBatchArchive(bytes: Uint8Array, hashStats?: Sha256Stats): InspectedBatch {
  const entries = inspectBatchZip(bytes);
  const manifestEntry = entries.get('batch-manifest.json');
  if (!manifestEntry) failBatch('batch.manifest-missing', '/zip');
  const manifestBytes = checkedBatchEntry(manifestEntry);

  let rawManifest: unknown;
  try {
    rawManifest = parseJson(manifestBytes, '/manifest', {
      limits: { ...EXCHANGE_LIMITS, ...BATCH_LIMITS },
      json: { values: 0, bytes: 0 },
    });
  } catch (error) {
    if (error instanceof ExchangeError) {
      failBatch('batch.manifest-json', error.diagnostic.path, error.diagnostic.code);
    }
    throw error;
  }

  const manifest = validateManifestObject(rawManifest);

  if (entries.size !== 1 + manifest.documents.length) {
    failBatch('batch.entry-set-mismatch', '/manifest');
  }

  const packages = new Map<string, Uint8Array>();
  for (const [idx, doc] of manifest.documents.entries()) {
    const entry = entries.get(doc.packagePath);
    if (!entry) failBatch('batch.package-missing', '/manifest/documents/' + idx, doc.packagePath);
    if (entry.bytes.length !== doc.packageBytes) {
      failBatch('batch.package-size-mismatch', '/manifest/documents/' + idx);
    }
    const checked = checkedBatchEntry(entry, doc.packageSha256, hashStats);
    packages.set(doc.packagePath, checked);
  }

  return { manifest, packages };
}

export async function validateBatchPackages(
  inspected: InspectedBatch,
  options: {
    signal?: { aborted: boolean };
    hashStats?: Sha256Stats;
    onProgress?: (done: number, total: number) => void;
    yieldEvery?: () => Promise<void>;
  } = {},
): Promise<void> {
  const total = inspected.manifest.documents.length;
  for (let i = 0; i < total; i++) {
    if (options.signal?.aborted) failBatch('operation.cancelled');
    options.onProgress?.(i, total);
    const doc = inspected.manifest.documents[i];
    const pkgBytes = inspected.packages.get(doc.packagePath);
    if (!pkgBytes) failBatch('batch.package-missing', '/documents/' + i);

    let decoded: ReturnType<typeof decodeExchange>;
    try {
      decoded = decodeExchange(pkgBytes, { limits: FIGMA_EXCHANGE_LIMITS, hashStats: options.hashStats });
    } catch (error) {
      if (error instanceof ExchangeError) {
        failBatch('batch.nested-kartofx-invalid', '/documents/' + i + error.diagnostic.path, error.diagnostic.code);
      }
      failBatch('batch.nested-kartofx-invalid', '/documents/' + i);
    }

    const innerDocs = (decoded.value as Packet).documents;
    if (innerDocs.length !== 1) {
      failBatch('batch.nested-doc-count', '/documents/' + i, String(innerDocs.length));
    }
    const innerDoc = innerDocs[0];
    if (innerDoc.kind !== doc.kind) {
      failBatch('batch.nested-kind-mismatch', '/documents/' + i);
    }
    if (innerDoc.slides.length !== doc.slideCount) {
      failBatch('batch.nested-slides-mismatch', '/documents/' + i);
    }
    for (let s = 0; s < doc.slides.length; s++) {
      const declared = doc.slides[s];
      const actual = innerDoc.slides[s];
      if (actual.width !== declared.width || actual.height !== declared.height) {
        failBatch('batch.nested-slide-size-mismatch', '/documents/' + i + '/slides/' + s);
      }
    }
    const actualFingerprint = computeContentFingerprint(decoded.value, options.hashStats);
    if (actualFingerprint !== doc.contentFingerprint) {
      failBatch('batch.fingerprint-mismatch', '/documents/' + i);
    }
    options.onProgress?.(i + 1, total);
    if (options.yieldEvery && i + 1 < total) await options.yieldEvery();
  }
}

export function buildBatchArchive(
  input: BatchBuildInput,
  options: { hashStats?: Sha256Stats } = {},
): {
  bytes: Uint8Array<ArrayBuffer>;
  manifest: BatchManifest;
  stats: { archiveBytes: number; documentCount: number; slideCount: number; buildMs: number };
} {
  const started = Date.now();
  if (!isPlainRecord(input)) failBatch('batch.input', '/input');
  if (!isPlainRecord(input.project)) failBatch('batch.project', '/project');
  const projectId = assertNonEmptyId(input.project.id, '/project/id');
  const projectName = assertString(input.project.name, '/project/name', 1, 200);
  if (!isPlainRecord(input.grouping)) failBatch('batch.grouping', '/grouping');
  if (input.grouping.mode !== 'day' && input.grouping.mode !== 'week' && input.grouping.mode !== 'month') {
    failBatch('batch.grouping-mode', '/grouping/mode');
  }
  if (!Array.isArray(input.documents) || input.documents.length === 0 || input.documents.length > BATCH_LIMITS.documents) {
    failBatch('batch.documents', '/documents');
  }

  const jobId = input.jobId !== undefined
    ? assertNonEmptyId(input.jobId, '/jobId')
    : `batch-${Date.now().toString(36)}`;
  const createdAt = input.createdAt !== undefined
    ? assertValidIsoTimestamp(input.createdAt, '/createdAt')
    : new Date().toISOString();
  const producer = input.producer ?? { id: 'kartochnaya-batch-builder', version: '1.0.0' };

  const entries = new Map<string, Uint8Array>([['batch-manifest.json', new Uint8Array(0)]]);
  const manifestDocs: BatchManifestDocument[] = [];
  const seenDocRevs = new Set<string>();
  let totalSlides = 0;

  for (const [idx, item] of input.documents.entries()) {
    const basePath = '/documents/' + idx;
    const documentId = assertNonEmptyId(item.documentId, basePath + '/documentId');
    const revisionId = assertNonEmptyId(item.revisionId, basePath + '/revisionId');
    const docRevKey = documentId + '\u0000' + revisionId;
    if (seenDocRevs.has(docRevKey)) failBatch('batch.duplicate-doc-revision', basePath);
    seenDocRevs.add(docRevKey);

    if (!(item.kartofxBytes instanceof Uint8Array) || item.kartofxBytes.length === 0 || item.kartofxBytes.length > BATCH_LIMITS.packageBytes) {
      failBatch('batch.package-bytes', basePath + '/kartofxBytes');
    }

    const decoded = decodeExchange(item.kartofxBytes, { limits: FIGMA_EXCHANGE_LIMITS, hashStats: options.hashStats });
    const packetValue = decoded.value as Packet;
    if (packetValue.documents.length !== 1) {
      failBatch('batch.nested-doc-count', basePath, String(packetValue.documents.length));
    }
    const inner = packetValue.documents[0];
    const kind = item.kind ?? inner.kind;
    if (kind !== inner.kind) failBatch('batch.nested-kind-mismatch', basePath);

    totalSlides += inner.slides.length;
    if (totalSlides > BATCH_LIMITS.totalSlides) failBatch('batch.total-slides-limit', basePath);

    const seenSlideIds = new Set<string>();
    const slides: BatchSlideDescriptor[] = inner.slides.map((slide, sIdx) => {
      const slideId = assertNonEmptyId(slide.id, basePath + '/slides/' + sIdx + '/id');
      if (seenSlideIds.has(slideId)) failBatch('batch.duplicate-slide-id', basePath + '/slides/' + sIdx);
      seenSlideIds.add(slideId);
      return {
        slideId,
        name: String(slide.name).slice(0, 200),
        width: slide.width,
        height: slide.height,
      };
    });

    const createdDoc = item.createdAt === null ? null : assertValidIsoTimestamp(item.createdAt, basePath + '/createdAt');
    const updatedDoc = item.updatedAt === null || item.updatedAt === undefined
      ? null
      : assertValidIsoTimestamp(item.updatedAt, basePath + '/updatedAt');
    const calendar = item.calendar !== undefined ? assertValidCalendar(item.calendar, basePath + '/calendar') : undefined;

    const packagePath = 'packages/p' + String(idx + 1).padStart(4, '0') + '.kartofx';
    const packageSha256 = sha256Hex(item.kartofxBytes, options.hashStats, 'encode-document');
    const contentFingerprint = computeContentFingerprint(decoded.value, options.hashStats);

    entries.set(packagePath, item.kartofxBytes);
    manifestDocs.push({
      documentId,
      title: (item.title ?? inner.name).slice(0, 200),
      kind,
      isSeries: slides.length > 1,
      createdAt: createdDoc,
      updatedAt: updatedDoc,
      ...(calendar ? { calendar } : {}),
      revisionId,
      contentFingerprint,
      slideCount: slides.length,
      slides,
      packagePath,
      packageBytes: item.kartofxBytes.length,
      packageSha256,
    });
  }

  const manifest: BatchManifest = {
    format: BATCH_FORMAT,
    version: { ...BATCH_VERSION },
    minReader: { ...BATCH_VERSION },
    requiredCapabilities: input.requiredCapabilities ?? ['batch.v1'],
    jobId,
    createdAt,
    producer: {
      id: assertString(producer.id, '/producer/id', 1, 80),
      version: assertString(producer.version, '/producer/version', 1, 80),
    },
    project: { id: projectId, name: projectName },
    grouping: {
      mode: input.grouping.mode,
      ...(input.grouping.timeZone ? { timeZone: input.grouping.timeZone } : {}),
      ...(input.grouping.utcOffsetMinutes !== undefined ? { utcOffsetMinutes: input.grouping.utcOffsetMinutes } : {}),
    },
    documents: manifestDocs,
  };

  validateManifestObject(manifest);
  const manifestBytes = utf8Encode(JSON.stringify(manifest), '/manifest', BATCH_LIMITS.manifestBytes, 'manifestBytes');
  entries.set('batch-manifest.json', manifestBytes);
  const bytes = writeBatchZip(entries);
  return {
    bytes,
    manifest,
    stats: {
      archiveBytes: bytes.length,
      documentCount: manifestDocs.length,
      slideCount: totalSlides,
      buildMs: Math.max(0, Date.now() - started),
    },
  };
}
