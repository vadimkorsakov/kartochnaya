import type { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import {
  BATCH_EXTENSION as _BATCH_EXTENSION,
  BATCH_FORMAT as _BATCH_FORMAT,
  BATCH_LIMITS as _BATCH_LIMITS,
  BATCH_VERSION as _BATCH_VERSION,
  BatchError as _BatchError,
  SUPPORTED_BATCH_CAPABILITIES as _SUPPORTED_BATCH_CAPABILITIES,
  assertValidIsoTimestamp as _assertValidIsoTimestamp,
  buildBatchArchive as _buildBatchArchive,
  computeContentFingerprint as _computeContentFingerprint,
  inspectBatchArchive as _inspectBatchArchive,
  inspectBatchZip as _inspectBatchZip,
  validateBatchPackages as _validateBatchPackages,
} from '../../../src/editor/figma-batch-container.mjs';

export const BATCH_FORMAT = _BATCH_FORMAT as 'kartochnaya-figma-batch-v1';
export const BATCH_EXTENSION = _BATCH_EXTENSION as '.kartobatch';
export const BATCH_VERSION = _BATCH_VERSION as Readonly<{ major: number; minor: number }>;
export const SUPPORTED_BATCH_CAPABILITIES = _SUPPORTED_BATCH_CAPABILITIES as Set<string>;
export const BATCH_LIMITS = _BATCH_LIMITS as Readonly<{
  archiveBytes: number;
  payloadBytes: number;
  manifestBytes: number;
  documents: number;
  totalSlides: number;
  packageBytes: number;
  jsonBytes: number;
  jsonDepth: number;
  jsonValues: number;
  objectKeys: number;
}>;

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

export interface BatchError extends Error {
  readonly code: string;
  readonly path: string;
  readonly detail?: string;
}

export const BatchError = _BatchError as unknown as {
  new (code: string, path?: string, detail?: string): BatchError;
  prototype: BatchError;
};

export const assertValidIsoTimestamp = _assertValidIsoTimestamp as (value: unknown, path: string) => string;

export const computeContentFingerprint = _computeContentFingerprint as (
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
) => string;

export const inspectBatchZip = _inspectBatchZip as (
  bytes: Uint8Array,
) => Map<string, { bytes: Uint8Array; crc: number; path: string }>;

export const inspectBatchArchive = _inspectBatchArchive as (
  bytes: Uint8Array,
  hashStats?: Sha256Stats,
) => InspectedBatch;

export const validateBatchPackages = _validateBatchPackages as (
  inspected: InspectedBatch,
  options?: {
    signal?: { aborted: boolean };
    hashStats?: Sha256Stats;
    onProgress?: (done: number, total: number) => void;
    yieldEvery?: () => Promise<void>;
  },
) => Promise<void>;

export const buildBatchArchive = _buildBatchArchive as (
  input: BatchBuildInput,
  options?: { hashStats?: Sha256Stats },
) => {
  bytes: Uint8Array<ArrayBuffer>;
  manifest: BatchManifest;
  stats: { archiveBytes: number; documentCount: number; slideCount: number; buildMs: number };
};
