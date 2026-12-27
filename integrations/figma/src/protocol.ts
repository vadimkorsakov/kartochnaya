import { EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
import { SHA_PURPOSES, sha256Hex, type Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { WINDOW_PRESETS } from './window-size.ts';
import { GateError } from './model.ts';
import { FIGMA_EXCHANGE_LIMITS } from '../../../src/exchange/adapters/figma-profile.mjs';

declare const __F2_DEV__: boolean;

export const VERSION = 1;
export const CHUNK = 128 * 1024;
export const MAX_BYTES = FIGMA_EXCHANGE_LIMITS.archiveBytes;
export const PNG_BYTES = 8 * 1024 ** 2;
export const IDLE_MS = 15_000;
export const PREFLIGHT_MS = 60_000;
export const LIMITS = FIGMA_EXCHANGE_LIMITS;
if (MAX_BYTES > EXCHANGE_LIMITS.archiveBytes) throw new Error('archive budget');
export const FONT_FACES = 48;
export const PROBE_SIZES = [64, 256, 1024, 4096, 5120, 8192, 10240, 16384, 24576].map(kib => kib * 1024);
export const PROBE_CHUNKS = [CHUNK, 256 * 1024, 512 * 1024, 1024 * 1024] as const;
export const SHA_BENCHMARK_SIZES = [1, 8, 24].map(mib => mib * 1024 ** 2);
export const SHA_BENCHMARK_TIMEOUT_MS = 300_000;
export type ChunkSize = typeof PROBE_CHUNKS[number];
const integer = (low: number, high: number) => (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= low && v <= high;
const length = (max: number, min = 0) => (v: unknown): v is string =>
  typeof v === 'string' && v.length >= min && v.length <= max;
const pattern = (re: RegExp) => (v: unknown): v is string => typeof v === 'string' && re.test(v);
const equal = <const T extends string | number | boolean>(...values: T[]) => (v: unknown): v is T => values.includes(v as T);
type Guard<T> = (v: unknown) => v is T;
type Type<G> = G extends Guard<infer T> ? T : never;
const optional = <T>(guard: Guard<T>): Guard<T | undefined> => (v): v is T | undefined => v === undefined || guard(v);
const array = <T>(guard: Guard<T>, max: number, min = 0): Guard<T[]> => (v): v is T[] =>
  Array.isArray(v) && v.length >= min && v.length <= max && Array.from(v).every(guard);
const object = <S extends Record<string, Guard<unknown>>>(schema: S): Guard<{ [K in keyof S]: Type<S[K]> }> =>
  (v): v is { [K in keyof S]: Type<S[K]> } => {
    if (!v || typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) return false;
    const value = v as Record<string, unknown>;
    return Object.keys(value).every(key => Object.prototype.hasOwnProperty.call(schema, key)) &&
      Object.entries(schema).every(([key, guard]) => guard(value[key]));
  };

const build = object({
  version: pattern(/^\d{1,8}\.\d{1,8}\.\d{1,8}$/),
  sha: pattern(/^(?:[a-f0-9]{40}|local\/unknown)$/),
  type: equal('qa', 'production'),
  signature: pattern(/^[a-f0-9]{64}$/),
});

const position = integer(0, MAX_BYTES);
const counter = integer(0, 1_000_000_000);
const dimension = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const positive = integer(1, MAX_BYTES);
const hash = pattern(/^[a-f0-9]{64}$/);
export const sessionId = pattern(/^[a-f0-9]{32}$/);
const probeBytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array && v.length > 0 && v.length <= PROBE_CHUNKS[PROBE_CHUNKS.length - 1] &&
  v.byteLength === v.length && v.buffer.byteLength === v.length && v.byteOffset === 0;
const bytes = (v: unknown): v is Uint8Array => probeBytes(v) && v.length <= CHUNK;
const assetSize = integer(1, EXCHANGE_LIMITS.assetBytes);
const rasterSize = integer(1, LIMITS.imageDimension);
const rasterMime = equal('image/jpeg', 'image/png', 'image/webp', 'image/gif');
const code = pattern(/^[a-z][a-z0-9.-]{0,79}$/);
const font = object({ family: length(200, 1), style: length(200, 1) });
const mapping = object({ from: font, to: font });
const missing = object({ face: font, reason: equal('family', 'style', 'load') });
const diagnostic = object({
  code, path: length(512), detail: optional(length(320)), layerName: optional(length(320)),
});
const fallbackCandidate = object({
  nodeId: length(200, 1),
  path: length(512), layerName: length(320), layerType: length(40, 1),
  code, detail: optional(length(320)), losesTextEditability: equal(true, false),
});
export type FallbackCandidate = Type<typeof fallbackCandidate>;
const summary = object({
  documents: array(object({ name: length(400), slides: array(object({
    name: length(400), width: integer(1, 8192), height: integer(1, 8192),
  }), 64) }), 16),
  nodes: integer(0, 1500), assets: integer(0, 128),
});
const frames = optional(array(object({ id: length(200, 1), name: length(200),
  width: integer(0, 1_000_000), height: integer(0, 1_000_000) }), 64));
export type FramePreview = NonNullable<Type<typeof frames>>;
const metric = object({
  name: equal('host-active-ms', 'export-read-ms', 'export-raster-ms', 'readback-ms', 'decode-ms', 'pixel-ms', 'host-image-ms', 'font-ms', 'font-loads', 'apply-ms', 'rollback-ms', 'encode-ms', 'probe-host-hash-ms', 'probe-host-append-ms', 'probe-host-slice-ms'),
  value: integer(0, 3_600_000),
});
export type Metric = Type<typeof metric>;
const hashSample = object({
  purpose: equal(...SHA_PURPOSES), calls: integer(0, 1000), bytes: counter,
  ms: integer(0, 3_600_000), repeats: integer(0, 1000),
});
const hashes = optional(array(hashSample, SHA_PURPOSES.length));
export type HashSample = Type<typeof hashSample>;
export type Mapping = Type<typeof mapping>;
export type Missing = Type<typeof missing>;
export type Summary = Type<typeof summary>;
export type Fault = '' | 'first' | 'append' | 'group' | 'commit';

const envelope = { v: equal(VERSION), session: sessionId, request: counter, seq: counter };
const message = <K extends string, S extends Record<string, Guard<unknown>>>(kind: K, schema: S) =>
  object({ ...envelope, kind: equal(kind), ...schema });
const commands = [
  message('resize', { preset: equal(...WINDOW_PRESETS.map(size => size.id)) }),
  message('resize-window', { width: integer(360, 1100), height: integer(440, 950), done: equal(true, false) }),
  message('hello', { build: optional(build) }),
  message('start', { action: equal('import', 'probe'), size: positive, sha: hash, probeChunk: optional(equal(...PROBE_CHUNKS)) }),
  message('chunk', { offset: position, bytes }),
  message('probe-chunk', { offset: position, bytes: probeBytes }),
  message('finish', {}),
  message('map', { mappings: array(mapping, FONT_FACES) }),
  message('font-search', { from: font, query: length(100) }),
  message('apply', { revision: counter, acceptWarnings: equal(true, false), fault: equal('', 'first', 'append', 'group', 'commit') }),
  message('cancel', {}),
  message('inspect', {}),
  ...(typeof __F2_DEV__ === 'undefined' || __F2_DEV__ ? [
    message('sha-benchmark', { size: equal(...SHA_BENCHMARK_SIZES) }),
    message('inspect-layer', {}),
  ] : []),
  message('export', { format: equal('kartofx', 'png'), frameIds: optional(array(length(200, 1), 64)),
    series: optional(equal(true, false)), name: optional(length(200)), fallbackConsent: optional(hash) }),
  message('raster-pull', { offset: position }),
  message('raster-result', { size: assetSize, sha: hash }),
  message('raster-chunk', { offset: position, bytes }),
  message('raster-failed', { code }),
  message('pull', { offset: position }),
  message('received', { sha: hash }),
  message('batch-inspect', {
    project: object({ id: length(200, 1), name: length(200) }),
    grouping: equal('calendar', 'day', 'week', 'month'),
    policy: equal('keep-new-revision', 'skip-existing'),
    documents: array(object({
      documentId: length(200, 1),
      revisionId: length(200, 1),
      contentFingerprint: hash,
    }), 200),
  }),
  message('batch-begin', {
    jobId: length(200, 1),
    project: object({ id: length(200, 1), name: length(200) }),
    grouping: equal('calendar', 'day', 'week', 'month'),
    policy: equal('keep-new-revision', 'skip-existing'),
    bindProject: equal(true, false),
    stopOnError: equal(true, false),
    totalDocuments: integer(1, 200),
    calendarYears: optional(array(integer(1970, 9999), 32)),
  }),
  message('batch-doc-start', {
    dayGroupSizes: optional(array(object({ width: dimension, height: dimension }), 200, 1)),
    docIndex: integer(0, 199),
    documentId: length(200, 1),
    title: length(200),
    docKind: equal('card', 'template'),
    isSeries: equal(true, false),
    revisionId: length(200, 1),
    contentFingerprint: hash,
    bucketKey: length(120, 1),
    bucketLabel: length(200, 1),
    parentKey: optional(length(120, 1)),
    parentLabel: optional(length(200, 1)),
    calendar: optional(object({
      undated: equal(true, false),
      year: optional(integer(1970, 9999)),
      month: optional(integer(1, 12)),
      day: optional(integer(1, 31)),
      dateKey: optional(length(16, 1)),
      monthKey: length(120, 1),
      monthLabel: length(120, 1),
      monthLabelWithYear: length(120, 1),
      monthSortKey: length(32, 1),
      weekKey: optional(length(120, 1)),
      weekLabel: optional(length(120, 1)),
      weekSortKey: optional(length(48, 1)),
      dayKey: optional(length(120, 1)),
      dayLabel: optional(length(32, 1)),
      daySortKey: optional(length(32, 1)),
    })),
    slideCount: integer(1, 64),
    size: positive,
    sha: hash,
    acceptWarnings: equal(true, false),
    fault: equal('', 'first', 'append', 'group', 'commit'),
  }),
  message('batch-doc-finish', {}),
  message('batch-complete', { cancelled: equal(true, false) }),
] as const;
const events = [
  message('welcome', { build, dev: equal(true, false), frames }),
  message('build-mismatch', { build }),
  message('window-size', { width: integer(360, 1100), height: integer(440, 950) }),
  message('context', { frames }),
  message('inspection', { report: length(24_000, 1) }),
  ...(typeof __F2_DEV__ === 'undefined' || __F2_DEV__ ? [
    message('sha-benchmark-progress', { done: integer(0, 6), total: integer(6, 6) }),
    message('sha-benchmark-result', { report: length(2_000, 1) }),
    message('layer-inspection', { report: length(24_000, 1) }),
  ] : []),
  message('ack', { offset: position }),
  message('progress', { phase: equal('preflight', 'pixels', 'images', 'fonts', 'applying', 'exporting'), done: counter, total: counter }),
  message('review', { revision: counter, summary, diagnostics: array(diagnostic, 224),
    metrics: array(metric, 16), hashes, missing: array(missing, FONT_FACES), substitutions: array(mapping, FONT_FACES) }),
  message('font-choices', { from: font, query: length(100), choices: array(font, 60) }),
  message('raster-offer', { size: assetSize, sha: hash, maximum: assetSize, mime: rasterMime,
    width: rasterSize, height: rasterSize }),
  message('raster-data', { offset: position, bytes }),
  message('raster-ack', { offset: position }),
  message('download', { size: positive, sha: hash, format: equal('kartofx', 'png', 'probe'), fileName: optional(length(120, 1)) }),
  message('data', { offset: position, bytes }),
  message('probe-data', { offset: position, bytes: probeBytes }),
  message('done', { count: counter, diagnostics: array(diagnostic, 224), metrics: array(metric, 16), hashes }),
  message('export-fallback', {
    consentToken: hash,
    candidates: array(fallbackCandidate, 128),
    diagnostics: array(diagnostic, 224),
    metrics: array(metric, 16),
    hashes,
  }),
  message('error', { diagnostics: array(diagnostic, 224), metrics: array(metric, 16), hashes }),
  message('batch-preview', {
    binding: object({
      status: equal('unbound', 'matched', 'mismatch', 'corrupt'),
      boundProjectId: optional(length(200)),
      boundProjectName: optional(length(200)),
    }),
    indexScope: optional(equal('document', 'partial')),
    indexDetail: optional(object({
      failedPages: integer(0, 1000),
      truncated: equal(true, false),
      corruptMetaNodes: integer(0, 100_000),
    })),
    existingCalendarYears: optional(array(integer(1970, 9999), 64)),
    counts: object({
      total: integer(0, 200),
      newCount: integer(0, 200),
      newRevisionCount: integer(0, 200),
      retryCount: integer(0, 200),
      skippedDuplicateCount: integer(0, 200),
      skippedExistingCount: integer(0, 200),
    }),
    items: array(object({
      documentId: length(200, 1),
      revisionId: length(200, 1),
      action: equal('import', 'skip'),
      reason: equal('new', 'new-revision', 'incomplete-retry', 'exact-duplicate', 'existing-document-skipped'),
      existingRevisionCount: integer(0, 1000),
    }), 200),
  }),
  message('batch-ready', {}),
  message('batch-doc-done', {
    docIndex: integer(0, 199),
    status: equal('imported', 'skipped', 'failed'),
    reason: optional(equal('new', 'new-revision', 'incomplete-retry', 'exact-duplicate', 'existing-document-skipped', 'partial-recovery-ambiguous')),
    frameCount: integer(0, 64),
    bucketLabel: length(200, 1),
    diagnostics: array(diagnostic, 224),
    metrics: array(metric, 16),
  }),
  message('batch-summary', {
    status: equal('completed', 'partial', 'cancelled', 'stopped-on-error', 'failed'),
    jobId: length(200, 1),
    projectId: length(200, 1),
    imported: integer(0, 200),
    skipped: integer(0, 200),
    failed: integer(0, 200),
    framesCreated: integer(0, 1000),
    diagnostics: array(diagnostic, 224),
    metrics: array(metric, 16),
    hashes,
  }),
] as const;
export type Command = Type<typeof commands[number]>;
export type Event = Type<typeof events[number]>;
type Body<T> = T extends unknown ? Omit<T, keyof typeof envelope> : never;
export type CommandBody = Body<Command>;
export type EventBody = Body<Event>;
export const command = (v: unknown): v is Command => commands.some(guard => guard(v));
export const event = (v: unknown): v is Event => events.some(guard => guard(v));

export class Transfer {
  readonly bytes: Uint8Array<ArrayBuffer>;
  offset = 0;

  constructor(size: number, readonly sha: string, private readonly chunkSize: ChunkSize = CHUNK) {
    if (!positive(size)) throw new GateError('transport.size');
    this.bytes = new Uint8Array(size);
  }

  append(offset: number, chunk: Uint8Array) {
    if (offset !== this.offset || !probeBytes(chunk) || chunk.length !== Math.min(this.chunkSize, this.bytes.length - offset)) {
      throw new GateError('transport.sequence');
    }
    this.bytes.set(chunk, offset);
    this.offset += chunk.length;
  }

  finish(hashStats?: Sha256Stats) {
    if (this.offset !== this.bytes.length) throw new GateError('transport.incomplete');
    if (sha256Hex(this.bytes, hashStats, 'transport-receive') !== this.sha) throw new GateError('transport.hash');
    return this.bytes;
  }
}

export function nextChunk(payload: Uint8Array, offset: number, chunkSize: ChunkSize = CHUNK) {
  if (offset < 0 || offset >= payload.length) throw new GateError('transport.sequence');
  return payload.slice(offset, offset + chunkSize);
}

export { sha256Hex };
