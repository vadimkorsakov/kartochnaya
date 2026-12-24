import type { BatchManifestDocument } from './batch-container.ts';
import { SERIES_FRAME, type AbortSignal } from './model.ts';

export const BATCH_BINDING_KEY = 'kartochnaya-batch-binding-v1';
export const BATCH_NODE_KEY = 'kartochnaya-batch-v1';
export const BATCH_METADATA_SCHEMA = 1;
const MAX_PLUGIN_DATA_CHARS = 1800;

export const FILE_INDEX_LIMITS = Object.freeze({
  maxPages: 50,
  maxNodes: 100_000,
});

export type ReimportPolicy = 'keep-new-revision' | 'skip-existing';

export type ProjectBinding = {
  schema: 1;
  projectId: string;
  projectName: string;
  boundAt: string;
  lastJobId?: string;
  lastImportAt?: string;
};

export type CalendarSectionRole = 'month' | 'week' | 'day' | 'undated';

export type BatchSectionMeta = {
  s: 1;
  t: 'section';
  p: string; // projectId
  k: string; // bucketKey or parentKey
  l: string; // label
  n: number; // continuation part >= 1
  r?: CalendarSectionRole; // C8.1 calendar role
  o?: string; // C8.1 sort key (e.g. '2026-01', '2026-01:12:2026-W03', '2026-01-12')
  g?: 1; // 1 if placed on primary chronological column grid
};

export type BatchSeriesSectionMeta = {
  s: 1;
  t: 'series';
  p: string; // projectId
  d: string; // documentId
  r: string; // revisionId
  f: string; // contentFingerprint
};

export type BatchFrameMeta = {
  s: 1;
  t: 'frame';
  p: string; // projectId
  d: string; // documentId
  l: string; // slideId
  i: number; // slideIndex
  c: number; // slideCount
  r: string; // revisionId
  f: string; // contentFingerprint
  b: string; // bucketKey
};

export type BatchNodeMeta = BatchSectionMeta | BatchSeriesSectionMeta | BatchFrameMeta;

export type BindingCheckResult =
  | { status: 'unbound' }
  | { status: 'matched'; binding: ProjectBinding }
  | { status: 'mismatch'; binding: ProjectBinding }
  | { status: 'corrupt'; rawLength: number };

export type ImportedRevisionRecord = {
  revisionId: string;
  contentFingerprint: string;
  slideCount: number;
  slideIds: Set<string>;
  slideIndices: Set<number>;
  slideIdByIndex: Map<number, string>;
  slideIndexById: Map<string, number>;
  inconsistent: boolean;
  frameIds: string[];
  seriesSectionIds: string[];
  pageIds: Set<string>;
  seriesPluginKey?: string;
  complete: boolean;
};

export type ManagedSectionRecord = {
  nodeId: string;
  bucketKey: string;
  part: number;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ManagedPageIndex = {
  sectionsByBucket: Map<string, ManagedSectionRecord[]>;
  documents: Map<string, ImportedRevisionRecord[]>;
  allTopLevelNodeIds: Set<string>;
  truncated: boolean;
  corruptMetaNodes: number;
};

export type DocumentIndexResult = {
  index: ManagedPageIndex;
  scope: 'document' | 'partial';
  scannedPages: number;
  totalPages: number;
  truncated: boolean;
  failedPages: number;
  corruptMetaNodes: number;
};

export type DocumentActionReason =
  | 'new'
  | 'new-revision'
  | 'incomplete-retry'
  | 'exact-duplicate'
  | 'existing-document-skipped';

export type ClassifiedBatchItem = {
  documentId: string;
  revisionId: string;
  action: 'import' | 'skip';
  reason: DocumentActionReason;
  existingRevisionCount: number;
};

export function readProjectBinding(
  root: Pick<DocumentNode, 'getPluginData'>,
): { status: 'unbound' } | { status: 'bound'; binding: ProjectBinding } | { status: 'corrupt'; rawLength: number } {
  const raw = root.getPluginData(BATCH_BINDING_KEY);
  if (!raw) return { status: 'unbound' };
  try {
    const parsed = JSON.parse(raw) as Partial<ProjectBinding>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schema !== 1 ||
      typeof parsed.projectId !== 'string' ||
      !parsed.projectId ||
      typeof parsed.projectName !== 'string'
    ) {
      return { status: 'corrupt', rawLength: raw.length };
    }
    return {
      status: 'bound',
      binding: {
        schema: 1,
        projectId: parsed.projectId,
        projectName: parsed.projectName,
        boundAt: typeof parsed.boundAt === 'string' ? parsed.boundAt : '',
        ...(typeof parsed.lastJobId === 'string' ? { lastJobId: parsed.lastJobId } : {}),
        ...(typeof parsed.lastImportAt === 'string' ? { lastImportAt: parsed.lastImportAt } : {}),
      },
    };
  } catch {
    return { status: 'corrupt', rawLength: raw.length };
  }
}

export function checkProjectBinding(
  root: Pick<DocumentNode, 'getPluginData'>,
  project: { id: string; name: string },
): BindingCheckResult {
  const read = readProjectBinding(root);
  if (read.status === 'unbound') return { status: 'unbound' };
  if (read.status === 'corrupt') return { status: 'corrupt', rawLength: read.rawLength };
  if (read.binding.projectId !== project.id) {
    return { status: 'mismatch', binding: read.binding };
  }
  return { status: 'matched', binding: read.binding };
}

export function writeProjectBinding(
  root: Pick<DocumentNode, 'getPluginData' | 'setPluginData'>,
  project: { id: string; name: string },
  jobId: string,
  timestamp: string,
): ProjectBinding {
  const existing = readProjectBinding(root);
  const binding: ProjectBinding = {
    schema: 1,
    projectId: project.id,
    projectName: project.name.slice(0, 200),
    boundAt: existing.status === 'bound' && existing.binding.boundAt ? existing.binding.boundAt : timestamp,
    lastJobId: jobId.slice(0, 200),
    lastImportAt: timestamp,
  };
  const serialized = JSON.stringify(binding);
  if (serialized.length > MAX_PLUGIN_DATA_CHARS) {
    throw new Error('Project binding metadata exceeds size limit');
  }
  root.setPluginData(BATCH_BINDING_KEY, serialized);
  return binding;
}

const CALENDAR_MONTH_KEY_RE = /^cal:m:\d{4}-(0[1-9]|1[0-2])$/;
const CALENDAR_WEEK_KEY_RE = /^cal:w:\d{4}-(0[1-9]|1[0-2]):\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;
const CALENDAR_DAY_KEY_RE = /^cal:d:\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MAX_SECTION_PART = 10_000;
const MAX_SLIDE_COUNT = 64;

function isNonEmptyText(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isSha256Hex(v: unknown): v is string {
  return typeof v === 'string' && SHA256_HEX_RE.test(v);
}

function matchesCalendarRoleKey(role: CalendarSectionRole, key: string): boolean {
  if (role === 'month') return CALENDAR_MONTH_KEY_RE.test(key);
  if (role === 'week') return CALENDAR_WEEK_KEY_RE.test(key);
  if (role === 'day') return CALENDAR_DAY_KEY_RE.test(key);
  return key === 'cal:undated';
}

export function parseBatchNodeMeta(raw: string): BatchNodeMeta | null {
  if (!raw || raw.length > MAX_PLUGIN_DATA_CHARS) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BatchNodeMeta>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.s !== 1 || !isNonEmptyText(parsed.p)) {
      return null;
    }
    if (parsed.t === 'section') {
      if (
        !isNonEmptyText(parsed.k) ||
        !isNonEmptyText(parsed.l) ||
        typeof parsed.n !== 'number' ||
        !Number.isSafeInteger(parsed.n) ||
        parsed.n < 1 ||
        parsed.n > MAX_SECTION_PART
      ) {
        return null;
      }
      if (parsed.r !== undefined) {
        if (parsed.r !== 'month' && parsed.r !== 'week' && parsed.r !== 'day' && parsed.r !== 'undated') {
          return null;
        }
        if (!matchesCalendarRoleKey(parsed.r, parsed.k)) {
          return null;
        }
      } else if (parsed.k.startsWith('cal:')) {
        return null;
      }
      if (parsed.o !== undefined && !isNonEmptyText(parsed.o)) {
        return null;
      }
      if (parsed.g !== undefined && (parsed.g !== 1 || (parsed.r !== 'month' && parsed.r !== 'undated'))) {
        return null;
      }
      return parsed as BatchSectionMeta;
    }
    if (parsed.t === 'series') {
      if (!isNonEmptyText(parsed.d) || !isNonEmptyText(parsed.r) || !isSha256Hex(parsed.f)) {
        return null;
      }
      return parsed as BatchSeriesSectionMeta;
    }
    if (parsed.t === 'frame') {
      if (
        !isNonEmptyText(parsed.d) ||
        !isNonEmptyText(parsed.l) ||
        !isNonEmptyText(parsed.r) ||
        !isNonEmptyText(parsed.b) ||
        !isSha256Hex(parsed.f) ||
        typeof parsed.c !== 'number' ||
        !Number.isSafeInteger(parsed.c) ||
        parsed.c < 1 ||
        parsed.c > MAX_SLIDE_COUNT ||
        typeof parsed.i !== 'number' ||
        !Number.isSafeInteger(parsed.i) ||
        parsed.i < 0 ||
        parsed.i >= parsed.c
      ) {
        return null;
      }
      return parsed as BatchFrameMeta;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeBatchNodeMeta(node: Pick<SceneNode, 'setPluginData'>, meta: BatchNodeMeta): void {
  const serialized = JSON.stringify(meta);
  if (serialized.length > MAX_PLUGIN_DATA_CHARS) {
    throw new Error('Batch node metadata exceeds compact limit');
  }
  node.setPluginData(BATCH_NODE_KEY, serialized);
}

function readSeriesPluginKey(node: SceneNode): string | undefined {
  const raw = node.getPluginData(SERIES_FRAME);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { key?: unknown };
    return typeof parsed?.key === 'string' && parsed.key ? parsed.key : undefined;
  } catch {
    return undefined;
  }
}

type MutableRevisionBucket = {
  revisionId: string;
  contentFingerprint: string;
  slideCount: number;
  slideIds: Set<string>;
  slideIndices: Set<number>;
  slideIdByIndex: Map<number, string>;
  slideIndexById: Map<string, number>;
  inconsistent: boolean;
  frameIds: string[];
  seriesSectionIds: string[];
  pageIds: Set<string>;
  seriesPluginKey?: string;
};

function isRevisionComplete(rev: {
  inconsistent: boolean;
  slideCount: number;
  slideIds: ReadonlySet<string>;
  slideIndices: ReadonlySet<number>;
}): boolean {
  if (rev.inconsistent || rev.slideCount < 1) return false;
  if (rev.slideIds.size !== rev.slideCount || rev.slideIndices.size !== rev.slideCount) return false;
  for (let idx = 0; idx < rev.slideCount; idx++) {
    if (!rev.slideIndices.has(idx)) return false;
  }
  return true;
}

function recordSlideIdentity(
  target: {
    slideCount: number;
    slideIds: Set<string>;
    slideIndices: Set<number>;
    slideIdByIndex: Map<number, string>;
    slideIndexById: Map<string, number>;
    inconsistent: boolean;
  },
  slideCount: number,
  slideIndex: number,
  slideId: string,
): boolean {
  let conflict = false;
  if (slideCount > 0) {
    if (target.slideCount === 0) {
      target.slideCount = slideCount;
    } else if (target.slideCount !== slideCount) {
      target.inconsistent = true;
      conflict = true;
    }
  }
  const existingId = target.slideIdByIndex.get(slideIndex);
  if (existingId !== undefined && existingId !== slideId) {
    target.inconsistent = true;
    conflict = true;
  } else {
    target.slideIdByIndex.set(slideIndex, slideId);
  }
  const existingIndex = target.slideIndexById.get(slideId);
  if (existingIndex !== undefined && existingIndex !== slideIndex) {
    target.inconsistent = true;
    conflict = true;
  } else {
    target.slideIndexById.set(slideId, slideIndex);
  }
  target.slideIds.add(slideId);
  target.slideIndices.add(slideIndex);
  return conflict;
}

function scanPageInto(
  page: PageNode,
  projectId: string,
  collectSections: boolean,
  sectionsByBucket: Map<string, ManagedSectionRecord[]>,
  groupedRevisions: Map<string, Map<string, MutableRevisionBucket>>,
  state: { visitedNodes: number; maxNodes: number; truncated: boolean; corruptMetaNodes: number },
): void {
  const ensureRev = (docId: string, revId: string, fp: string, slideCount: number): MutableRevisionBucket => {
    let docRevs = groupedRevisions.get(docId);
    if (!docRevs) {
      docRevs = new Map();
      groupedRevisions.set(docId, docRevs);
    }
    const revKey = `${revId}\u0000${fp}`;
    let rev = docRevs.get(revKey);
    if (!rev) {
      rev = {
        revisionId: revId,
        contentFingerprint: fp,
        slideCount,
        slideIds: new Set(),
        slideIndices: new Set(),
        slideIdByIndex: new Map(),
        slideIndexById: new Map(),
        inconsistent: false,
        frameIds: [],
        seriesSectionIds: [],
        pageIds: new Set(),
      };
      docRevs.set(revKey, rev);
    }
    return rev;
  };

  const stack: SceneNode[] = [...page.children];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.removed) continue;
    state.visitedNodes++;
    if (state.visitedNodes > state.maxNodes) {
      state.truncated = true;
      return;
    }

    const rawMeta = node.getPluginData(BATCH_NODE_KEY);
    const meta = rawMeta ? parseBatchNodeMeta(rawMeta) : null;
    if (rawMeta && !meta) {
      state.corruptMetaNodes++;
    }
    if (meta && meta.p === projectId) {
      if (meta.t === 'section') {
        if (node.type !== 'SECTION') {
          state.corruptMetaNodes++;
        } else if (collectSections) {
          const list = sectionsByBucket.get(meta.k) ?? [];
          list.push({
            nodeId: node.id,
            bucketKey: meta.k,
            part: meta.n,
            label: meta.l,
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height,
          });
          list.sort((a, b) => a.part - b.part);
          sectionsByBucket.set(meta.k, list);
        }
      } else if (meta.t === 'series') {
        if (node.type !== 'SECTION') {
          state.corruptMetaNodes++;
        } else if (collectSections) {
          const rev = ensureRev(meta.d, meta.r, meta.f, 0);
          rev.seriesSectionIds.push(node.id);
        }
      } else if (meta.t === 'frame') {
        if (node.type !== 'FRAME') {
          state.corruptMetaNodes++;
        } else {
          const rev = ensureRev(meta.d, meta.r, meta.f, 0);
          if (recordSlideIdentity(rev, meta.c, meta.i, meta.l)) {
            state.corruptMetaNodes++;
          }
          rev.frameIds.push(node.id);
          rev.pageIds.add(page.id);
          if (!rev.seriesPluginKey) {
            const key = readSeriesPluginKey(node);
            if (key) rev.seriesPluginKey = key;
          }
        }
      }
    }

    if ('children' in node && Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i] as SceneNode);
      }
    }
  }
}

function finalizeGroupedRevisions(
  groupedRevisions: Map<string, Map<string, MutableRevisionBucket>>,
): Map<string, ImportedRevisionRecord[]> {
  const documents = new Map<string, ImportedRevisionRecord[]>();
  for (const [docId, revMap] of groupedRevisions) {
    const records: ImportedRevisionRecord[] = [];
    for (const rev of revMap.values()) {
      records.push({
        ...rev,
        complete: isRevisionComplete(rev),
      });
    }
    documents.set(docId, records);
  }
  return documents;
}

/**
 * Recursively indexes managed sections and frames across the whole page, so manually
 * moved or renamed frames are still recognized by their `pluginData` identity.
 */
export function indexManagedPage(page: PageNode, projectId: string): ManagedPageIndex {
  const sectionsByBucket = new Map<string, ManagedSectionRecord[]>();
  const groupedRevisions = new Map<string, Map<string, MutableRevisionBucket>>();
  const allTopLevelNodeIds = new Set(page.children.map(child => child.id));
  const state = { visitedNodes: 0, maxNodes: FILE_INDEX_LIMITS.maxNodes, truncated: false, corruptMetaNodes: 0 };

  scanPageInto(page, projectId, true, sectionsByBucket, groupedRevisions, state);

  return {
    sectionsByBucket,
    documents: finalizeGroupedRevisions(groupedRevisions),
    allTopLevelNodeIds,
    truncated: state.truncated,
    corruptMetaNodes: state.corruptMetaNodes,
  };
}

/**
 * Scans all pages of the Figma document using public `dynamic-page` API (`page.loadAsync()`)
 * without switching `api.currentPage`. Layout sections are indexed strictly from `api.currentPage`,
 * while document/slide identity spans all scanned pages.
 */
export async function indexManagedDocument(
  api: Pick<PluginAPI, 'root' | 'currentPage'>,
  projectId: string,
  signal?: AbortSignal,
  limits: { maxPages?: number; maxNodes?: number } = {},
): Promise<DocumentIndexResult> {
  const maxPages = limits.maxPages ?? FILE_INDEX_LIMITS.maxPages;
  const maxNodes = limits.maxNodes ?? FILE_INDEX_LIMITS.maxNodes;
  const currentPage = api.currentPage;
  const pages = api.root && Array.isArray(api.root.children) ? [...api.root.children] : [currentPage];
  const totalPages = pages.length;

  const sectionsByBucket = new Map<string, ManagedSectionRecord[]>();
  const groupedRevisions = new Map<string, Map<string, MutableRevisionBucket>>();
  const allTopLevelNodeIds = new Set(currentPage.children.map(child => child.id));
  const state = { visitedNodes: 0, maxNodes, truncated: false, corruptMetaNodes: 0 };

  let scannedPages = 0;
  let failedPages = 0;

  // Always index currentPage first
  scanPageInto(currentPage, projectId, true, sectionsByBucket, groupedRevisions, state);
  scannedPages++;

  for (const page of pages) {
    if (page === currentPage || page.id === currentPage.id) continue;
    if (signal?.aborted) break;
    if (scannedPages >= maxPages || state.truncated) {
      state.truncated = true;
      break;
    }
    try {
      if (typeof page.loadAsync === 'function') {
        await page.loadAsync();
      }
      if (signal?.aborted) break;
      scanPageInto(page, projectId, false, sectionsByBucket, groupedRevisions, state);
      scannedPages++;
    } catch {
      failedPages++;
    }
  }

  const completeCoverage = !state.truncated && failedPages === 0 && scannedPages >= totalPages && state.corruptMetaNodes === 0;
  return {
    index: {
      sectionsByBucket,
      documents: finalizeGroupedRevisions(groupedRevisions),
      allTopLevelNodeIds,
      truncated: state.truncated,
      corruptMetaNodes: state.corruptMetaNodes,
    },
    scope: completeCoverage ? 'document' : 'partial',
    scannedPages,
    totalPages,
    truncated: state.truncated,
    failedPages,
    corruptMetaNodes: state.corruptMetaNodes,
  };
}

/**
 * Scans ONLY non-current pages so a batch session can cache cross-page identity once and
 * cheaply merge it with live `indexManagedPage(api.currentPage, ...)` on each document.
 */
export async function scanNonCurrentPages(
  api: Pick<PluginAPI, 'root' | 'currentPage'>,
  projectId: string,
  signal?: AbortSignal,
  limits: { maxPages?: number; maxNodes?: number } = {},
): Promise<{
  documents: Map<string, ImportedRevisionRecord[]>;
  scope: 'document' | 'partial';
  scannedPages: number;
  totalPages: number;
  failedPages: number;
  truncated: boolean;
  corruptMetaNodes: number;
}> {
  const maxPages = limits.maxPages ?? FILE_INDEX_LIMITS.maxPages;
  const maxNodes = limits.maxNodes ?? FILE_INDEX_LIMITS.maxNodes;
  const currentPage = api.currentPage;
  const pages = api.root && Array.isArray(api.root.children) ? [...api.root.children] : [currentPage];
  const totalPages = pages.length;

  const dummySections = new Map<string, ManagedSectionRecord[]>();
  const groupedRevisions = new Map<string, Map<string, MutableRevisionBucket>>();
  const state = { visitedNodes: 0, maxNodes, truncated: false, corruptMetaNodes: 0 };
  let scannedPages = 1; // counting currentPage
  let failedPages = 0;

  for (const page of pages) {
    if (page === currentPage || page.id === currentPage.id) continue;
    if (signal?.aborted) break;
    if (scannedPages >= maxPages || state.truncated) {
      state.truncated = true;
      break;
    }
    try {
      if (typeof page.loadAsync === 'function') {
        await page.loadAsync();
      }
      if (signal?.aborted) break;
      scanPageInto(page, projectId, false, dummySections, groupedRevisions, state);
      scannedPages++;
    } catch {
      failedPages++;
    }
  }

  const completeCoverage = !state.truncated && failedPages === 0 && scannedPages >= totalPages && state.corruptMetaNodes === 0;
  return {
    documents: finalizeGroupedRevisions(groupedRevisions),
    scope: completeCoverage ? 'document' : 'partial',
    scannedPages,
    totalPages,
    failedPages,
    truncated: state.truncated,
    corruptMetaNodes: state.corruptMetaNodes,
  };
}

/**
 * Synchronously scans already-loaded non-current pages and reports any unloaded pages
 * so callers can load only what is missing and re-scan synchronously right before mutation.
 */
export function scanNonCurrentPagesSync(
  api: Pick<PluginAPI, 'root' | 'currentPage'>,
  projectId: string,
  limits: { maxPages?: number; maxNodes?: number } = {},
): {
  documents: Map<string, ImportedRevisionRecord[]>;
  unloadedPages: PageNode[];
  scannedPages: number;
  totalPages: number;
  truncated: boolean;
  corruptMetaNodes: number;
} {
  const maxPages = limits.maxPages ?? FILE_INDEX_LIMITS.maxPages;
  const maxNodes = limits.maxNodes ?? FILE_INDEX_LIMITS.maxNodes;
  const currentPage = api.currentPage;
  const pages = api.root && Array.isArray(api.root.children) ? [...api.root.children] : [currentPage];
  const totalPages = pages.length;

  const dummySections = new Map<string, ManagedSectionRecord[]>();
  const groupedRevisions = new Map<string, Map<string, MutableRevisionBucket>>();
  const unloadedPages: PageNode[] = [];
  const state = { visitedNodes: 0, maxNodes, truncated: false, corruptMetaNodes: 0 };
  let scannedPages = 1; // counting currentPage

  for (const page of pages) {
    if (page === currentPage || page.id === currentPage.id) continue;
    if (scannedPages >= maxPages || state.truncated) {
      state.truncated = true;
      break;
    }
    try {
      // Touch children getter synchronously; throws under dynamic-page if unloaded
      void page.children;
    } catch {
      unloadedPages.push(page);
      continue;
    }
    scanPageInto(page, projectId, false, dummySections, groupedRevisions, state);
    scannedPages++;
  }

  return {
    documents: finalizeGroupedRevisions(groupedRevisions),
    unloadedPages,
    scannedPages,
    totalPages,
    truncated: state.truncated,
    corruptMetaNodes: state.corruptMetaNodes,
  };
}

export function mergeManagedIndices(
  currentPageIndex: ManagedPageIndex,
  otherPagesDocuments: ReadonlyMap<string, ImportedRevisionRecord[]>,
): ManagedPageIndex {
  if (!otherPagesDocuments.size) return currentPageIndex;
  const mergedDocs = new Map<string, ImportedRevisionRecord[]>();
  let crossPageConflicts = 0;

  const cloneRev = (r: ImportedRevisionRecord): ImportedRevisionRecord => ({
    revisionId: r.revisionId,
    contentFingerprint: r.contentFingerprint,
    slideCount: r.slideCount,
    slideIds: new Set(r.slideIds),
    slideIndices: new Set(r.slideIndices),
    slideIdByIndex: new Map(r.slideIdByIndex),
    slideIndexById: new Map(r.slideIndexById),
    inconsistent: r.inconsistent,
    frameIds: [...r.frameIds],
    seriesSectionIds: [...r.seriesSectionIds],
    pageIds: new Set(r.pageIds),
    seriesPluginKey: r.seriesPluginKey,
    complete: r.complete,
  });

  for (const [docId, revs] of currentPageIndex.documents) {
    mergedDocs.set(docId, revs.map(cloneRev));
  }

  for (const [docId, otherRevs] of otherPagesDocuments) {
    const existingList = mergedDocs.get(docId);
    if (!existingList) {
      mergedDocs.set(docId, otherRevs.map(cloneRev));
      continue;
    }
    for (const other of otherRevs) {
      const target = existingList.find(
        r => r.contentFingerprint === other.contentFingerprint && r.revisionId === other.revisionId,
      );
      if (!target) {
        existingList.push(cloneRev(other));
      } else {
        if (other.inconsistent) target.inconsistent = true;
        if (target.slideCount > 0 && other.slideCount > 0 && target.slideCount !== other.slideCount) {
          target.inconsistent = true;
          crossPageConflicts++;
        } else if (target.slideCount === 0 && other.slideCount > 0) {
          target.slideCount = other.slideCount;
        }
        for (const [idx, id] of other.slideIdByIndex) {
          if (recordSlideIdentity(target, other.slideCount, idx, id)) {
            crossPageConflicts++;
          }
        }
        for (const id of other.slideIds) target.slideIds.add(id);
        for (const idx of other.slideIndices) target.slideIndices.add(idx);
        for (const fid of other.frameIds) target.frameIds.push(fid);
        for (const pid of other.pageIds) target.pageIds.add(pid);
        if (!target.seriesPluginKey && other.seriesPluginKey) target.seriesPluginKey = other.seriesPluginKey;
        target.complete = isRevisionComplete(target);
      }
    }
  }

  return {
    sectionsByBucket: currentPageIndex.sectionsByBucket,
    documents: mergedDocs,
    allTopLevelNodeIds: currentPageIndex.allTopLevelNodeIds,
    truncated: currentPageIndex.truncated,
    corruptMetaNodes: currentPageIndex.corruptMetaNodes + crossPageConflicts,
  };
}

/**
 * Detects contradictory slide identity among ALL records of one documentId + contentFingerprint,
 * regardless of revisionId or page: conflicting slideCount, the same index mapped to different
 * slide ids, or the same slide id at different indices. Consistent partial revisions are not a
 * conflict. Calendar mode treats a conflict as ambiguous identity and fails closed.
 */
export function hasFingerprintIdentityConflict(
  index: ManagedPageIndex,
  documentId: string,
  contentFingerprint: string,
): boolean {
  const records = (index.documents.get(documentId) ?? []).filter(r => r.contentFingerprint === contentFingerprint);
  const agg = {
    slideCount: 0,
    slideIds: new Set<string>(),
    slideIndices: new Set<number>(),
    slideIdByIndex: new Map<number, string>(),
    slideIndexById: new Map<string, number>(),
    inconsistent: false,
  };
  let conflict = false;
  for (const r of records) {
    if (r.inconsistent) conflict = true;
    for (const [idx, id] of r.slideIdByIndex) {
      if (recordSlideIdentity(agg, r.slideCount, idx, id)) conflict = true;
    }
  }
  return conflict;
}

export function classifyBatchDocuments(
  docs: readonly Pick<BatchManifestDocument, 'documentId' | 'revisionId' | 'contentFingerprint'>[],
  index: ManagedPageIndex,
  policy: ReimportPolicy,
): ClassifiedBatchItem[] {
  const seenInBatch = new Set<string>();
  return docs.map(doc => {
    const prior = index.documents.get(doc.documentId) ?? [];
    // Also merge across revisionIds if the same contentFingerprint was split across partial saves/pages
    const byFingerprint = new Map<string, {
      slideIds: Set<string>;
      slideIndices: Set<number>;
      slideIdByIndex: Map<number, string>;
      slideIndexById: Map<string, number>;
      slideCount: number;
      inconsistent: boolean;
      complete: boolean;
    }>();
    for (const r of prior) {
      let agg = byFingerprint.get(r.contentFingerprint);
      if (!agg) {
        agg = {
          slideIds: new Set(),
          slideIndices: new Set(),
          slideIdByIndex: new Map(),
          slideIndexById: new Map(),
          slideCount: r.slideCount,
          inconsistent: r.inconsistent,
          complete: false,
        };
        byFingerprint.set(r.contentFingerprint, agg);
      } else {
        if (r.inconsistent) agg.inconsistent = true;
        if (agg.slideCount > 0 && r.slideCount > 0 && agg.slideCount !== r.slideCount) {
          agg.inconsistent = true;
        } else if (agg.slideCount === 0 && r.slideCount > 0) {
          agg.slideCount = r.slideCount;
        }
      }
      for (const [idx, id] of r.slideIdByIndex) {
        recordSlideIdentity(agg, r.slideCount, idx, id);
      }
      for (const s of r.slideIds) agg.slideIds.add(s);
      for (const i of r.slideIndices) agg.slideIndices.add(i);
      agg.complete = isRevisionComplete(agg);
    }

    const completePriorCount = prior.filter(r => r.complete).length;
    const matchingAgg = byFingerprint.get(doc.contentFingerprint);

    const fingerprintKey = `${doc.documentId}\u0000${doc.contentFingerprint}`;
    if (seenInBatch.has(fingerprintKey)) {
      return {
        documentId: doc.documentId,
        revisionId: doc.revisionId,
        action: 'skip',
        reason: 'exact-duplicate',
        existingRevisionCount: completePriorCount,
      };
    }

    if (matchingAgg?.complete) {
      return {
        documentId: doc.documentId,
        revisionId: doc.revisionId,
        action: 'skip',
        reason: 'exact-duplicate',
        existingRevisionCount: completePriorCount,
      };
    }

    if (policy === 'skip-existing' && completePriorCount > 0) {
      return {
        documentId: doc.documentId,
        revisionId: doc.revisionId,
        action: 'skip',
        reason: 'existing-document-skipped',
        existingRevisionCount: completePriorCount,
      };
    }

    seenInBatch.add(fingerprintKey);
    const hasIncomplete = Boolean(matchingAgg && !matchingAgg.complete);
    const reason: DocumentActionReason = hasIncomplete
      ? 'incomplete-retry'
      : completePriorCount > 0
        ? 'new-revision'
        : 'new';

    return {
      documentId: doc.documentId,
      revisionId: doc.revisionId,
      action: 'import',
      reason,
      existingRevisionCount: completePriorCount,
    };
  });
}
