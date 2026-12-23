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

export function parseBatchNodeMeta(raw: string): BatchNodeMeta | null {
  if (!raw || raw.length > MAX_PLUGIN_DATA_CHARS) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BatchNodeMeta>;
    if (!parsed || typeof parsed !== 'object' || parsed.s !== 1 || typeof parsed.p !== 'string' || !parsed.p) {
      return null;
    }
    if (parsed.t === 'section' && typeof parsed.k === 'string' && typeof parsed.l === 'string' && typeof parsed.n === 'number') {
      if (parsed.r !== undefined && parsed.r !== 'month' && parsed.r !== 'week' && parsed.r !== 'day' && parsed.r !== 'undated') {
        return null;
      }
      if (parsed.o !== undefined && typeof parsed.o !== 'string') {
        return null;
      }
      if (parsed.g !== undefined && parsed.g !== 1) {
        return null;
      }
      return parsed as BatchSectionMeta;
    }
    if (parsed.t === 'series' && typeof parsed.d === 'string' && typeof parsed.r === 'string' && typeof parsed.f === 'string') {
      return parsed as BatchSeriesSectionMeta;
    }
    if (
      parsed.t === 'frame' &&
      typeof parsed.d === 'string' &&
      typeof parsed.l === 'string' &&
      typeof parsed.i === 'number' &&
      typeof parsed.c === 'number' &&
      typeof parsed.r === 'string' &&
      typeof parsed.f === 'string' &&
      typeof parsed.b === 'string'
    ) {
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
  frameIds: string[];
  seriesSectionIds: string[];
  pageIds: Set<string>;
  seriesPluginKey?: string;
};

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
      if (meta.t === 'section' && node.type === 'SECTION') {
        if (collectSections) {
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
      } else if (meta.t === 'series' && node.type === 'SECTION') {
        if (collectSections) {
          const rev = ensureRev(meta.d, meta.r, meta.f, 1);
          rev.seriesSectionIds.push(node.id);
        }
      } else if (meta.t === 'frame' && node.type === 'FRAME') {
        const rev = ensureRev(meta.d, meta.r, meta.f, meta.c);
        rev.slideCount = Math.max(rev.slideCount, meta.c);
        rev.slideIds.add(meta.l);
        rev.slideIndices.add(meta.i);
        rev.frameIds.push(node.id);
        rev.pageIds.add(page.id);
        if (!rev.seriesPluginKey) {
          const key = readSeriesPluginKey(node);
          if (key) rev.seriesPluginKey = key;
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
        complete: rev.slideIds.size >= rev.slideCount,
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

export function mergeManagedIndices(
  currentPageIndex: ManagedPageIndex,
  otherPagesDocuments: ReadonlyMap<string, ImportedRevisionRecord[]>,
): ManagedPageIndex {
  if (!otherPagesDocuments.size) return currentPageIndex;
  const mergedDocs = new Map<string, ImportedRevisionRecord[]>();

  const cloneRev = (r: ImportedRevisionRecord): ImportedRevisionRecord => ({
    revisionId: r.revisionId,
    contentFingerprint: r.contentFingerprint,
    slideCount: r.slideCount,
    slideIds: new Set(r.slideIds),
    slideIndices: new Set(r.slideIndices),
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
        target.slideCount = Math.max(target.slideCount, other.slideCount);
        for (const id of other.slideIds) target.slideIds.add(id);
        for (const idx of other.slideIndices) target.slideIndices.add(idx);
        for (const fid of other.frameIds) target.frameIds.push(fid);
        for (const pid of other.pageIds) target.pageIds.add(pid);
        if (!target.seriesPluginKey && other.seriesPluginKey) target.seriesPluginKey = other.seriesPluginKey;
        target.complete = target.slideIds.size >= target.slideCount;
      }
    }
  }

  return {
    sectionsByBucket: currentPageIndex.sectionsByBucket,
    documents: mergedDocs,
    allTopLevelNodeIds: currentPageIndex.allTopLevelNodeIds,
    truncated: currentPageIndex.truncated,
    corruptMetaNodes: currentPageIndex.corruptMetaNodes,
  };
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
    const byFingerprint = new Map<string, { slideIds: Set<string>; slideCount: number; complete: boolean }>();
    for (const r of prior) {
      let agg = byFingerprint.get(r.contentFingerprint);
      if (!agg) {
        agg = { slideIds: new Set(r.slideIds), slideCount: r.slideCount, complete: r.complete };
        byFingerprint.set(r.contentFingerprint, agg);
      } else {
        agg.slideCount = Math.max(agg.slideCount, r.slideCount);
        for (const s of r.slideIds) agg.slideIds.add(s);
        agg.complete = agg.slideIds.size >= agg.slideCount;
      }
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
