import type { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { applyImport, type ImportPlacement } from './import.ts';
import {
  canResizeSectionWithoutCollision,
  computeSafeOrigin,
  computeSeriesLayout,
  computeWrappedSectionSize,
  findFreeSlotInContainer,
  LAYOUT_CONSTANTS,
  planNestedPlacement,
  planNewSectionRect,
  planPlacementInSection,
  type NestedParentCandidate,
  type Rect,
  type Size,
} from './batch-layout.ts';
import {
  BATCH_NODE_KEY,
  checkProjectBinding,
  classifyBatchDocuments,
  indexManagedDocument,
  indexManagedPage,
  mergeManagedIndices,
  parseBatchNodeMeta,
  scanNonCurrentPages,
  writeBatchNodeMeta,
  writeProjectBinding,
  type ImportedRevisionRecord,
  type ReimportPolicy,
} from './batch-metadata.ts';
import { asDiagnostic, GateError, SERIES_FRAME, type AbortSignal, type Diagnostic } from './model.ts';
import { planImport, writable, type Plan, type Progress } from './preflight.ts';
import type { Command, EventBody, Fault, Metric } from './protocol.ts';

type BatchInspectCommand = Extract<Command, { kind: 'batch-inspect' }>;
type BatchBeginCommand = Extract<Command, { kind: 'batch-begin' }>;
type BatchDocStartCommand = Extract<Command, { kind: 'batch-doc-start' }>;

export type BatchSession = {
  jobId: string;
  pageId: string;
  project: { id: string; name: string };
  grouping: 'day' | 'week' | 'month';
  policy: ReimportPolicy;
  stopOnError: boolean;
  totalDocuments: number;
  imported: number;
  skipped: number;
  failed: number;
  framesCreated: number;
  diagnostics: Diagnostic[];
  metrics: Metric[];
  otherPagesDocuments: Map<string, ImportedRevisionRecord[]>;
  indexScope: 'document' | 'partial';
};

function nodeRect(node: SceneNode): Rect | null {
  const bounds = ('absoluteBoundingBox' in node ? node.absoluteBoundingBox : null) ??
    ('absoluteRenderBounds' in node ? node.absoluteRenderBounds : null);
  if (bounds) return { id: node.id, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  if ('x' in node && 'y' in node && 'width' in node && 'height' in node) {
    return { id: node.id, x: node.x, y: node.y, width: node.width, height: node.height };
  }
  return null;
}

function childLocalRect(node: SceneNode, parent: PageNode | SectionNode): Rect | null {
  const abs = nodeRect(node);
  if (abs) {
    if (parent.type === 'SECTION') {
      const pAbs = nodeRect(parent);
      if (pAbs) {
        return {
          id: node.id,
          x: abs.x - pAbs.x,
          y: abs.y - pAbs.y,
          width: abs.width,
          height: abs.height,
        };
      }
    }
    return abs;
  }
  if ('x' in node && 'y' in node && 'width' in node && 'height' in node) {
    return { id: node.id, x: node.x, y: node.y, width: node.width, height: node.height };
  }
  return null;
}

function localChildRects(container: PageNode | SectionNode): Rect[] {
  const out: Rect[] = [];
  for (const child of container.children) {
    if (child.removed) continue;
    const rect = childLocalRect(child, container);
    if (rect) out.push(rect);
  }
  return out;
}

function siblingRectsOnParent(parent: PageNode | SectionNode, excludeNodeId?: string): Rect[] {
  const out: Rect[] = [];
  for (const child of parent.children) {
    if (child.removed || child.id === excludeNodeId) continue;
    const rect = childLocalRect(child, parent);
    if (rect) out.push(rect);
  }
  return out;
}

function findManagedSections(
  container: PageNode | SectionNode,
  projectId: string,
  bucketKey: string,
): { node: SectionNode; part: number }[] {
  const matches: { node: SectionNode; part: number }[] = [];
  for (const child of container.children) {
    if (child.removed || child.type !== 'SECTION') continue;
    const meta = parseBatchNodeMeta(child.getPluginData(BATCH_NODE_KEY));
    if (meta && meta.t === 'section' && meta.p === projectId && meta.k === bucketKey) {
      matches.push({ node: child, part: meta.n });
    }
  }
  matches.sort((a, b) => a.part - b.part);
  return matches;
}

function findSectionById(container: PageNode | SectionNode, id: string): SectionNode | undefined {
  for (const child of container.children) {
    if (child.removed) continue;
    if (child.type === 'SECTION') {
      if (child.id === id) return child;
      const nested = findSectionById(child, id);
      if (nested) return nested;
    }
  }
  return undefined;
}

export async function inspectBatchState(
  api: PluginAPI,
  msg: BatchInspectCommand,
  signal?: AbortSignal,
): Promise<Extract<EventBody, { kind: 'batch-preview' }>> {
  const bindingCheck = checkProjectBinding(api.root, msg.project);
  const docScan = await indexManagedDocument(api, msg.project.id, signal);
  const items = classifyBatchDocuments(msg.documents, docScan.index, msg.policy);

  const counts = {
    total: items.length,
    newCount: 0,
    newRevisionCount: 0,
    retryCount: 0,
    skippedDuplicateCount: 0,
    skippedExistingCount: 0,
  };
  for (const item of items) {
    if (item.reason === 'new') counts.newCount++;
    else if (item.reason === 'new-revision') counts.newRevisionCount++;
    else if (item.reason === 'incomplete-retry') counts.retryCount++;
    else if (item.reason === 'exact-duplicate') counts.skippedDuplicateCount++;
    else if (item.reason === 'existing-document-skipped') counts.skippedExistingCount++;
  }

  return {
    kind: 'batch-preview',
    binding: {
      status: bindingCheck.status,
      boundProjectId: bindingCheck.status === 'matched' || bindingCheck.status === 'mismatch'
        ? bindingCheck.binding.projectId
        : undefined,
      boundProjectName: bindingCheck.status === 'matched' || bindingCheck.status === 'mismatch'
        ? bindingCheck.binding.projectName
        : undefined,
    },
    indexScope: docScan.scope,
    counts,
    items,
  };
}

export async function createBatchSession(
  api: PluginAPI,
  msg: BatchBeginCommand,
  signal?: AbortSignal,
): Promise<BatchSession> {
  writable(api);
  if (typeof api.createSection !== 'function') {
    throw new GateError('host.read-only');
  }
  const bindingCheck = checkProjectBinding(api.root, msg.project);
  if (bindingCheck.status === 'mismatch') {
    throw new GateError(
      'batch.project-mismatch',
      '/project',
      `${bindingCheck.binding.projectName} (${bindingCheck.binding.projectId})`,
    );
  }
  if (bindingCheck.status === 'corrupt') {
    throw new GateError('batch.binding-corrupt', '/project');
  }
  if (bindingCheck.status === 'unbound') {
    if (!msg.bindProject) {
      throw new GateError('batch.project-unbound', '/project');
    }
    writeProjectBinding(api.root, msg.project, msg.jobId, new Date().toISOString());
  }

  const otherScan = await scanNonCurrentPages(api, msg.project.id, signal);

  return {
    jobId: msg.jobId,
    pageId: api.currentPage.id,
    project: msg.project,
    grouping: msg.grouping,
    policy: msg.policy,
    stopOnError: msg.stopOnError,
    totalDocuments: msg.totalDocuments,
    imported: 0,
    skipped: 0,
    failed: 0,
    framesCreated: 0,
    diagnostics: [],
    metrics: [],
    otherPagesDocuments: otherScan.documents,
    indexScope: otherScan.scope,
  };
}

function createSectionOnParent(
  api: PluginAPI,
  parent: PageNode | SectionNode,
  projectId: string,
  bucketKey: string,
  label: string,
  part: number,
  rect: Rect,
  createdSections: SectionNode[],
): SectionNode {
  const section = api.createSection();
  createdSections.push(section);
  if (parent !== api.currentPage) {
    parent.appendChild(section);
  }
  section.name = part > 1 ? `${label} (продолжение ${part})` : label;
  section.x = rect.x;
  section.y = rect.y;
  section.resizeWithoutConstraints(rect.width, rect.height);
  writeBatchNodeMeta(section, {
    s: 1,
    t: 'section',
    p: projectId,
    k: bucketKey,
    l: label,
    n: part,
  });
  return section;
}

type ParentResizeRecord = { section: SectionNode; width: number; height: number };

function allocateItemInTargetHierarchy(
  api: PluginAPI,
  projectId: string,
  docMeta: Pick<BatchDocStartCommand, 'bucketKey' | 'bucketLabel' | 'parentKey' | 'parentLabel'>,
  itemSize: Size,
  createdSections: SectionNode[],
  previousParentSizes: ParentResizeRecord[],
): { bucketSection: SectionNode; placementX: number; placementY: number } {
  const pageSiblings = siblingRectsOnParent(api.currentPage);

  if (docMeta.parentKey && docMeta.parentLabel) {
    const existingParents = findManagedSections(api.currentPage, projectId, docMeta.parentKey);
    let maxExistingParentPart = 0;
    let maxExistingBucketPart = 0;

    const parentCandidates: NestedParentCandidate[] = [];
    for (const { node: pNode, part: pPart } of existingParents) {
      if (pPart > maxExistingParentPart) maxExistingParentPart = pPart;
      const pRect = childLocalRect(pNode, api.currentPage);
      if (!pRect) continue;
      const bucketsInParent = findManagedSections(pNode, projectId, docMeta.bucketKey);
      const bucketEntries: NestedParentCandidate['buckets'] = [];
      for (const { node: bNode, part: bPart } of bucketsInParent) {
        if (bPart > maxExistingBucketPart) maxExistingBucketPart = bPart;
        const bRect = childLocalRect(bNode, pNode);
        if (!bRect) continue;
        bucketEntries.push({
          id: bNode.id,
          part: bPart,
          rect: bRect,
          childrenRects: localChildRects(bNode),
        });
      }
      parentCandidates.push({
        id: pNode.id,
        part: pPart,
        rect: pRect,
        childrenRects: localChildRects(pNode),
        buckets: bucketEntries,
      });
    }

    // Also inspect top-level in case a bucket of this key was previously placed directly on page
    for (const b of findManagedSections(api.currentPage, projectId, docMeta.bucketKey)) {
      if (b.part > maxExistingBucketPart) maxExistingBucketPart = b.part;
    }

    const decision = planNestedPlacement(
      parentCandidates,
      pageSiblings,
      itemSize,
      maxExistingBucketPart,
      maxExistingParentPart,
    );

    if (decision.mode === 'append-bucket') {
      const parentSection = existingParents.find(p => p.node.id === decision.parentId)!.node;
      const bucketSection = findManagedSections(parentSection, projectId, docMeta.bucketKey)
        .find(b => b.node.id === decision.bucketId)!.node;
      previousParentSizes.push(
        { section: bucketSection, width: bucketSection.width, height: bucketSection.height },
        { section: parentSection, width: parentSection.width, height: parentSection.height },
      );
      bucketSection.resizeWithoutConstraints(decision.bucketSize.width, decision.bucketSize.height);
      parentSection.resizeWithoutConstraints(decision.parentSize.width, decision.parentSize.height);
      return {
        bucketSection,
        placementX: decision.itemLocalPos.x,
        placementY: decision.itemLocalPos.y,
      };
    }

    if (decision.mode === 'new-bucket-in-parent') {
      const parentSection = existingParents.find(p => p.node.id === decision.parentId)!.node;
      previousParentSizes.push({
        section: parentSection,
        width: parentSection.width,
        height: parentSection.height,
      });
      const bucketSection = createSectionOnParent(
        api,
        parentSection,
        projectId,
        docMeta.bucketKey,
        docMeta.bucketLabel,
        decision.bucketPart,
        decision.bucketLocalRect,
        createdSections,
      );
      parentSection.resizeWithoutConstraints(decision.parentSize.width, decision.parentSize.height);
      return {
        bucketSection,
        placementX: decision.itemLocalPos.x,
        placementY: decision.itemLocalPos.y,
      };
    }

    // new-parent-continuation (either first parent or safe continuation below existing page siblings)
    const parentSection = createSectionOnParent(
      api,
      api.currentPage,
      projectId,
      docMeta.parentKey,
      docMeta.parentLabel,
      decision.parentPart,
      decision.parentRect,
      createdSections,
    );
    const bucketSection = createSectionOnParent(
      api,
      parentSection,
      projectId,
      docMeta.bucketKey,
      docMeta.bucketLabel,
      decision.bucketPart,
      decision.bucketLocalRect,
      createdSections,
    );
    return {
      bucketSection,
      placementX: decision.itemLocalPos.x,
      placementY: decision.itemLocalPos.y,
    };
  }

  // 1-level hierarchy directly on api.currentPage (e.g. month or undated)
  const existingBuckets = findManagedSections(api.currentPage, projectId, docMeta.bucketKey);
  let maxPart = 0;
  for (const b of existingBuckets) {
    if (b.part > maxPart) maxPart = b.part;
  }

  for (const candidate of [...existingBuckets].reverse()) {
    const sectionRect = childLocalRect(candidate.node, api.currentPage);
    if (!sectionRect) continue;
    const siblings = siblingRectsOnParent(api.currentPage, candidate.node.id);
    const children = localChildRects(candidate.node);
    const placementPlan = planPlacementInSection(sectionRect, children, siblings, itemSize);
    if (placementPlan.mode === 'append') {
      previousParentSizes.push({
        section: candidate.node,
        width: candidate.node.width,
        height: candidate.node.height,
      });
      candidate.node.resizeWithoutConstraints(placementPlan.newSectionWidth, placementPlan.newSectionHeight);
      return {
        bucketSection: candidate.node,
        placementX: placementPlan.localX,
        placementY: placementPlan.localY,
      };
    }
  }

  const nextPart = maxPart + 1;
  const secWidth = Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_W, LAYOUT_CONSTANTS.SECTION_PAD * 2 + itemSize.width);
  const secHeight = Math.max(
    LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_H,
    LAYOUT_CONSTANTS.SECTION_TOP_PAD + itemSize.height + LAYOUT_CONSTANTS.SECTION_PAD,
  );
  const safeOrigin = computeSafeOrigin(pageSiblings);
  const newRect = planNewSectionRect(pageSiblings, { width: secWidth, height: secHeight }, safeOrigin);
  const bucketSection = createSectionOnParent(
    api,
    api.currentPage,
    projectId,
    docMeta.bucketKey,
    docMeta.bucketLabel,
    nextPart,
    newRect,
    createdSections,
  );
  return {
    bucketSection,
    placementX: LAYOUT_CONSTANTS.SECTION_PAD,
    placementY: LAYOUT_CONSTANTS.SECTION_TOP_PAD,
  };
}

function tryPlanIntoExistingSeriesSection(
  api: PluginAPI,
  seriesSection: SectionNode,
  missingSizes: readonly Size[],
  previousParentSizes: ParentResizeRecord[],
): { x: number; y: number }[] | null {
  const existingChildren = localChildRects(seriesSection);
  const simulatedChildren = [...existingChildren];
  const slots: { x: number; y: number }[] = [];

  for (const size of missingSizes) {
    const slot = findFreeSlotInContainer(
      simulatedChildren,
      size,
      LAYOUT_CONSTANTS.MAX_ROW_WIDTH,
      LAYOUT_CONSTANTS.SERIES_PAD,
    );
    slots.push({ x: slot.localX, y: slot.localY });
    simulatedChildren.push({
      x: slot.localX,
      y: slot.localY,
      width: size.width,
      height: size.height,
    });
  }

  const newSeriesSize = computeWrappedSectionSize(
    { width: seriesSection.width, height: seriesSection.height },
    simulatedChildren,
    undefined,
    LAYOUT_CONSTANTS.SERIES_PAD,
  );

  // Check ancestor chain collisions BEFORE resizing any section!
  const pendingResizes: { section: SectionNode; size: Size }[] = [];
  let childNode: SectionNode = seriesSection;
  let childNewSize: Size = newSeriesSize;

  while (childNode.parent && childNode.parent.type === 'SECTION') {
    const parentSec = childNode.parent;
    const childRectInParent = childLocalRect(childNode, parentSec);
    if (!childRectInParent) return null;

    const siblingsInParent = siblingRectsOnParent(parentSec, childNode.id);
    if (!canResizeSectionWithoutCollision(childRectInParent, childNewSize.width, childNewSize.height, siblingsInParent)) {
      return null;
    }
    pendingResizes.push({ section: childNode, size: childNewSize });

    const resizedChildRect: Rect = {
      x: childRectInParent.x,
      y: childRectInParent.y,
      width: Math.max(childRectInParent.width, childNewSize.width),
      height: Math.max(childRectInParent.height, childNewSize.height),
    };
    const nextParentSize = computeWrappedSectionSize(
      { width: parentSec.width, height: parentSec.height },
      siblingsInParent,
      resizedChildRect,
    );

    childNode = parentSec;
    childNewSize = nextParentSize;
  }

  // Topmost section on api.currentPage
  if (childNode.parent === api.currentPage) {
    const topRect = childLocalRect(childNode, api.currentPage);
    if (!topRect) return null;
    const pageSiblings = siblingRectsOnParent(api.currentPage, childNode.id);
    if (!canResizeSectionWithoutCollision(topRect, childNewSize.width, childNewSize.height, pageSiblings)) {
      return null;
    }
    pendingResizes.push({ section: childNode, size: childNewSize });
  } else {
    return null;
  }

  for (const item of pendingResizes) {
    previousParentSizes.push({
      section: item.section,
      width: item.section.width,
      height: item.section.height,
    });
    item.section.resizeWithoutConstraints(item.size.width, item.size.height);
  }
  return slots;
}

export async function applyBatchDocument(
  api: PluginAPI,
  session: BatchSession,
  docMeta: BatchDocStartCommand,
  bytes: Uint8Array,
  signal: AbortSignal,
  progress: Progress,
  hashStats?: Sha256Stats,
): Promise<{
  status: 'imported' | 'failed';
  frameCount: number;
  diagnostics: Diagnostic[];
  metrics: Metric[];
}> {
  const docMetrics: Metric[] = [];
  const createdSections: SectionNode[] = [];
  const previousParentSizes: ParentResizeRecord[] = [];
  const isCurrent = () => !signal.aborted && api.currentPage.id === session.pageId;

  const rollbackCreatedSections = () => {
    for (const sec of createdSections.reverse()) {
      try {
        if (!sec.removed && sec.children.length === 0) sec.remove();
      } catch {
        // Ignore cleanup failure on detached/removed mock or host nodes
      }
    }
    for (const prev of previousParentSizes.reverse()) {
      try {
        if (!prev.section.removed) prev.section.resizeWithoutConstraints(prev.width, prev.height);
      } catch {
        // Ignore
      }
    }
  };

  try {
    if (!isCurrent()) throw new GateError('operation.context');

    // Merge live currentPage index with file-wide cached scan from non-current pages
    const currentPageIndex = indexManagedPage(api.currentPage, session.project.id);
    const mergedIndex = mergeManagedIndices(currentPageIndex, session.otherPagesDocuments);
    const [decision] = classifyBatchDocuments(
      [{
        documentId: docMeta.documentId,
        revisionId: docMeta.revisionId,
        contentFingerprint: docMeta.contentFingerprint,
      }],
      mergedIndex,
      session.policy,
    );

    if (decision.action === 'skip') {
      return {
        status: 'imported',
        frameCount: 0,
        diagnostics: [{ code: 'batch.duplicate-skipped-at-apply', path: '/documents/' + docMeta.docIndex }],
        metrics: docMetrics,
      };
    }

    const plan = await planImport(api, bytes, signal, progress, hashStats);
    if (!isCurrent()) throw new GateError('operation.context');

    const fontStart = Date.now();
    progress('fonts', 0, 1);
    const fontCheck = await plan.fonts.check([], signal);
    if (!isCurrent()) throw new GateError('operation.context');

    docMetrics.push(
      ...plan.metrics,
      { name: 'font-ms', value: Date.now() - fontStart },
      { name: 'font-loads', value: plan.fonts.loads },
    );

    if (fontCheck.missing.length > 0) {
      throw new GateError(
        'batch.font-missing',
        '/documents/' + docMeta.docIndex,
        fontCheck.missing.map(m => `${m.face.family} / ${m.face.style}`).join(', '),
      );
    }

    const docDiagnostics: Diagnostic[] = [...plan.diagnostics, ...fontCheck.diagnostics];
    const hasWarnings = docDiagnostics.length > 0;
    if (hasWarnings && !docMeta.acceptWarnings) {
      throw new GateError('batch.warnings-unconfirmed', '/documents/' + docMeta.docIndex);
    }

    const innerDoc = plan.documents[0];
    if (!innerDoc || !innerDoc.slides.length) {
      throw new GateError('batch.empty-document', '/documents/' + docMeta.docIndex);
    }

    let slidesToImport = innerDoc.slides.map((slide, originalIndex) => ({ slide, originalIndex }));
    let survivingSeriesKey: string | undefined;
    let existingSeriesSection: SectionNode | undefined;

    if (decision.reason === 'incomplete-retry') {
      const priorRecords = (mergedIndex.documents.get(docMeta.documentId) ?? [])
        .filter(r => r.contentFingerprint === docMeta.contentFingerprint);
      const survivingSlideIds = new Set<string>();
      const localSeriesSectionIds = new Set<string>();
      for (const rec of priorRecords) {
        for (const sid of rec.slideIds) survivingSlideIds.add(sid);
        for (const secId of rec.seriesSectionIds) localSeriesSectionIds.add(secId);
        if (!survivingSeriesKey && rec.seriesPluginKey) survivingSeriesKey = rec.seriesPluginKey;
      }

      slidesToImport = slidesToImport.filter(({ slide }) => !survivingSlideIds.has(slide.id));
      if (!slidesToImport.length) {
        docDiagnostics.push({
          code: 'batch.partial-recovery-ambiguous',
          path: '/documents/' + docMeta.docIndex,
          detail: 'All slides already present across file; skipping to avoid duplicates',
        });
        return {
          status: 'imported',
          frameCount: 0,
          diagnostics: docDiagnostics,
          metrics: docMetrics,
        };
      }

      docDiagnostics.push({
        code: 'batch.partial-series-restored',
        path: '/documents/' + docMeta.docIndex,
        detail: `${slidesToImport.length}/${innerDoc.slides.length}`,
      });

      if (localSeriesSectionIds.size === 1) {
        const [secId] = localSeriesSectionIds;
        existingSeriesSection = findSectionById(api.currentPage, secId);
      }
    }

    const revSuffix = decision.reason === 'new-revision'
      ? ` (rev ${docMeta.revisionId.slice(0, 8)})`
      : '';

    const placements: ImportPlacement[] = [];
    const effectivePlan: Plan = slidesToImport.length === innerDoc.slides.length
      ? plan
      : {
          ...plan,
          documents: [{ ...innerDoc, slides: slidesToImport.map(entry => entry.slide) }],
        };

    const seriesMetaString = innerDoc.kind === 'card' && innerDoc.slides.length > 1
      ? JSON.stringify({
          key: survivingSeriesKey ?? (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)),
          name: innerDoc.name,
        })
      : '';

    const buildAfterCreate = (slide: typeof innerDoc.slides[number], originalIndex: number) => (frame: FrameNode) => {
      writeBatchNodeMeta(frame, {
        s: 1,
        t: 'frame',
        p: session.project.id,
        d: docMeta.documentId,
        l: slide.id,
        i: originalIndex,
        c: innerDoc.slides.length,
        r: docMeta.revisionId,
        f: docMeta.contentFingerprint,
        b: docMeta.bucketKey,
      });
      if (seriesMetaString && !frame.getPluginData(SERIES_FRAME)) {
        frame.setPluginData(SERIES_FRAME, seriesMetaString);
      }
    };

    // Attempt placing missing slides directly inside intact existing series section if safe
    let placedInExistingSeries = false;
    if (existingSeriesSection) {
      const missingSizes = slidesToImport.map(({ slide }) => ({ width: slide.width, height: slide.height }));
      const slots = tryPlanIntoExistingSeriesSection(api, existingSeriesSection, missingSizes, previousParentSizes);
      if (slots) {
        placedInExistingSeries = true;
        for (let i = 0; i < slidesToImport.length; i++) {
          const { slide, originalIndex } = slidesToImport[i];
          placements.push({
            parent: existingSeriesSection,
            x: slots[i].x,
            y: slots[i].y,
            name: slide.name,
            afterCreate: buildAfterCreate(slide, originalIndex),
          });
        }
      }
    }

    if (!placedInExistingSeries) {
      const useSeriesWrapper = slidesToImport.length > 1;
      const seriesLayout = useSeriesWrapper
        ? computeSeriesLayout(slidesToImport.map(({ slide }) => ({ width: slide.width, height: slide.height })))
        : null;
      const itemSize = seriesLayout
        ? { width: seriesLayout.containerWidth, height: seriesLayout.containerHeight }
        : { width: slidesToImport[0].slide.width, height: slidesToImport[0].slide.height };

      const { bucketSection, placementX, placementY } = allocateItemInTargetHierarchy(
        api,
        session.project.id,
        docMeta,
        itemSize,
        createdSections,
        previousParentSizes,
      );

      if (seriesLayout) {
        const seriesSection = api.createSection();
        createdSections.push(seriesSection);
        bucketSection.appendChild(seriesSection);
        seriesSection.x = placementX;
        seriesSection.y = placementY;
        seriesSection.resizeWithoutConstraints(seriesLayout.containerWidth, seriesLayout.containerHeight);
        const partialSuffix = decision.reason === 'incomplete-retry' ? ' (дополнение)' : '';
        seriesSection.name = `${docMeta.title || innerDoc.name}${revSuffix}${partialSuffix}`;
        writeBatchNodeMeta(seriesSection, {
          s: 1,
          t: 'series',
          p: session.project.id,
          d: docMeta.documentId,
          r: docMeta.revisionId,
          f: docMeta.contentFingerprint,
        });
        for (let i = 0; i < slidesToImport.length; i++) {
          const pos = seriesLayout.slidePositions[i];
          const { slide, originalIndex } = slidesToImport[i];
          placements.push({
            parent: seriesSection,
            x: pos.x,
            y: pos.y,
            name: slide.name,
            afterCreate: buildAfterCreate(slide, originalIndex),
          });
        }
      } else {
        const { slide, originalIndex } = slidesToImport[0];
        const frameName = revSuffix ? `${slide.name || docMeta.title}${revSuffix}` : slide.name || docMeta.title;
        placements.push({
          parent: bucketSection,
          x: placementX,
          y: placementY,
          name: frameName,
          afterCreate: buildAfterCreate(slide, originalIndex),
        });
      }
    }

    progress('applying', 0, effectivePlan.summary.nodes);
    const fault: Fault = docMeta.fault ?? '';
    const applyResult = applyImport(api, effectivePlan, fault, isCurrent, docMetrics, {
      placements,
      skipCommitUndo: true,
    });

    if (applyResult.failed) {
      rollbackCreatedSections();
      return {
        status: 'failed',
        frameCount: 0,
        diagnostics: [...docDiagnostics, ...applyResult.diagnostics],
        metrics: docMetrics,
      };
    }

    api.commitUndo();
    writeProjectBinding(api.root, session.project, session.jobId, new Date().toISOString());
    return {
      status: 'imported',
      frameCount: applyResult.count,
      diagnostics: [...docDiagnostics, ...applyResult.diagnostics],
      metrics: docMetrics,
    };
  } catch (error) {
    rollbackCreatedSections();
    return {
      status: 'failed',
      frameCount: 0,
      diagnostics: [asDiagnostic(error, 'batch.doc-failed')],
      metrics: docMetrics,
    };
  }
}

export function nodeBoundsForDebug(node: SceneNode) {
  return nodeRect(node);
}
