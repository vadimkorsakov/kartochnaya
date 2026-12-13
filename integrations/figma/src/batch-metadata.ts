import type { BatchManifestDocument } from './batch-container.ts';

export const BATCH_BINDING_KEY = 'kartochnaya-batch-binding-v1';
export const BATCH_NODE_KEY = 'kartochnaya-batch-v1';
export const BATCH_METADATA_SCHEMA = 1;
const MAX_PLUGIN_DATA_CHARS = 1800;

export type ReimportPolicy = 'keep-new-revision' | 'skip-existing';

export type ProjectBinding = {
  schema: 1;
  projectId: string;
  projectName: string;
  boundAt: string;
  lastJobId?: string;
  lastImportAt?: string;
};

export type BatchSectionMeta = {
  s: 1;
  t: 'section';
  p: string; // projectId
  k: string; // bucketKey or parentKey
  l: string; // label
  n: number; // continuation part >= 1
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
  frameIds: string[];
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

/**
 * Recursively indexes managed sections and frames across the whole page, so manually
 * moved or renamed frames are still recognized by their `pluginData` identity.
 */
export function indexManagedPage(page: PageNode, projectId: string): ManagedPageIndex {
  const sectionsByBucket = new Map<string, ManagedSectionRecord[]>();
  const groupedRevisions = new Map<string, Map<string, {
    revisionId: string;
    contentFingerprint: string;
    slideCount: number;
    slideIds: Set<string>;
    frameIds: string[];
  }>>();
  const allTopLevelNodeIds = new Set(page.children.map(child => child.id));

  const visit = (node: SceneNode) => {
    if (node.removed) return;
    const meta = parseBatchNodeMeta(node.getPluginData(BATCH_NODE_KEY));
    if (meta && meta.p === projectId) {
      if (meta.t === 'section' && node.type === 'SECTION') {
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
      } else if (meta.t === 'frame' && node.type === 'FRAME') {
        let docRevs = groupedRevisions.get(meta.d);
        if (!docRevs) {
          docRevs = new Map();
          groupedRevisions.set(meta.d, docRevs);
        }
        const revKey = `${meta.r}\u0000${meta.f}`;
        let rev = docRevs.get(revKey);
        if (!rev) {
          rev = {
            revisionId: meta.r,
            contentFingerprint: meta.f,
            slideCount: meta.c,
            slideIds: new Set(),
            frameIds: [],
          };
          docRevs.set(revKey, rev);
        }
        rev.slideIds.add(meta.l);
        rev.frameIds.push(node.id);
      }
    }

    if ('children' in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child as SceneNode);
      }
    }
  };

  for (const child of page.children) {
    visit(child);
  }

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

  return { sectionsByBucket, documents, allTopLevelNodeIds };
}

export function classifyBatchDocuments(
  docs: readonly Pick<BatchManifestDocument, 'documentId' | 'revisionId' | 'contentFingerprint'>[],
  index: ManagedPageIndex,
  policy: ReimportPolicy,
): ClassifiedBatchItem[] {
  const seenInBatch = new Set<string>();
  return docs.map(doc => {
    const prior = index.documents.get(doc.documentId) ?? [];
    const completePrior = prior.filter(r => r.complete);
    const matchingComplete = completePrior.find(r => r.contentFingerprint === doc.contentFingerprint);

    const fingerprintKey = `${doc.documentId}\u0000${doc.contentFingerprint}`;
    if (seenInBatch.has(fingerprintKey)) {
      return {
        documentId: doc.documentId,
        revisionId: doc.revisionId,
        action: 'skip',
        reason: 'exact-duplicate',
        existingRevisionCount: completePrior.length,
      };
    }

    if (matchingComplete) {
      return {
        documentId: doc.documentId,
        revisionId: doc.revisionId,
        action: 'skip',
        reason: 'exact-duplicate',
        existingRevisionCount: completePrior.length,
      };
    }

    if (policy === 'skip-existing' && completePrior.length > 0) {
      return {
        documentId: doc.documentId,
        revisionId: doc.revisionId,
        action: 'skip',
        reason: 'existing-document-skipped',
        existingRevisionCount: completePrior.length,
      };
    }

    seenInBatch.add(fingerprintKey);
    const hasIncomplete = prior.some(r => !r.complete && r.contentFingerprint === doc.contentFingerprint);
    const reason: DocumentActionReason = hasIncomplete
      ? 'incomplete-retry'
      : completePrior.length > 0
        ? 'new-revision'
        : 'new';

    return {
      documentId: doc.documentId,
      revisionId: doc.revisionId,
      action: 'import',
      reason,
      existingRevisionCount: completePrior.length,
    };
  });
}
