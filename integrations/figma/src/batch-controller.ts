import type { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { applyImport, type ImportPlacement } from './import.ts';
import {
  computeSafeOrigin,
  computeSeriesLayout,
  LAYOUT_CONSTANTS,
  planNewSectionRect,
  planPlacementInSection,
  type Rect,
} from './batch-layout.ts';
import {
  checkProjectBinding,
  classifyBatchDocuments,
  indexManagedPage,
  parseBatchNodeMeta,
  writeBatchNodeMeta,
  writeProjectBinding,
  type ReimportPolicy,
} from './batch-metadata.ts';
import { asDiagnostic, GateError, type AbortSignal, type Diagnostic } from './model.ts';
import { planImport, writable, type Progress } from './preflight.ts';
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
};

function nodeRect(node: SceneNode): Rect | null {
  const bounds = ('absoluteBoundingBox' in node ? node.absoluteBoundingBox : null) ??
    ('absoluteRenderBounds' in node ? node.absoluteRenderBounds : null);
  if (bounds) return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  if ('x' in node && 'y' in node && 'width' in node && 'height' in node) {
    return { x: node.x, y: node.y, width: node.width, height: node.height };
  }
  return null;
}

function localChildRects(container: PageNode | SectionNode): Rect[] {
  const out: Rect[] = [];
  for (const child of container.children) {
    if (child.removed) continue;
    if ('x' in child && 'y' in child && 'width' in child && 'height' in child) {
      out.push({ x: child.x, y: child.y, width: child.width, height: child.height });
    }
  }
  return out;
}

function siblingRectsOnParent(parent: PageNode | SectionNode, excludeNodeId?: string): Rect[] {
  const out: Rect[] = [];
  for (const child of parent.children) {
    if (child.removed || child.id === excludeNodeId) continue;
    if ('x' in child && 'y' in child && 'width' in child && 'height' in child) {
      out.push({ x: child.x, y: child.y, width: child.width, height: child.height });
    }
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
    const meta = parseBatchNodeMeta(child.getPluginData('kartochnaya-batch-v1'));
    if (meta && meta.t === 'section' && meta.p === projectId && meta.k === bucketKey) {
      matches.push({ node: child, part: meta.n });
    }
  }
  matches.sort((a, b) => a.part - b.part);
  return matches;
}

export function inspectBatchState(
  api: PluginAPI,
  msg: BatchInspectCommand,
): Extract<EventBody, { kind: 'batch-preview' }> {
  const bindingCheck = checkProjectBinding(api.root, msg.project);
  const index = indexManagedPage(api.currentPage, msg.project.id);
  const items = classifyBatchDocuments(msg.documents, index, msg.policy);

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
    counts,
    items,
  };
}

export function createBatchSession(api: PluginAPI, msg: BatchBeginCommand): BatchSession {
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

function expandSectionToWrapChildren(section: SectionNode, padding = LAYOUT_CONSTANTS.SECTION_PAD): void {
  const children = localChildRects(section);
  if (!children.length) return;
  let maxRight = section.width;
  let maxBottom = section.height;
  for (const child of children) {
    maxRight = Math.max(maxRight, child.x + child.width + padding);
    maxBottom = Math.max(maxBottom, child.y + child.height + padding);
  }
  if (maxRight > section.width || maxBottom > section.height) {
    section.resizeWithoutConstraints(maxRight, maxBottom);
  }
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
  const previousParentSizes: { section: SectionNode; width: number; height: number }[] = [];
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

    // Re-check page index at execution time for idempotency & revision labeling
    const pageIndex = indexManagedPage(api.currentPage, session.project.id);
    const [decision] = classifyBatchDocuments(
      [{
        documentId: docMeta.documentId,
        revisionId: docMeta.revisionId,
        contentFingerprint: docMeta.contentFingerprint,
      }],
      pageIndex,
      session.policy,
    );

    const plan = await planImport(api, bytes, signal, progress, hashStats);
    if (!isCurrent()) throw new GateError('operation.context');

    const fontStart = Date.now();
    progress('fonts', 0, 1);
    const fontCheck = await plan.fonts.check([], signal);
    if (!isCurrent()) throw new GateError('operation.context');

    docMetrics.push(...plan.metrics, { name: 'font-ms', value: Date.now() - fontStart }, { name: 'font-loads', value: plan.fonts.loads });

    if (fontCheck.missing.length > 0) {
      throw new GateError(
        'batch.font-missing',
        '/documents/' + docMeta.docIndex,
        fontCheck.missing.map(m => `${m.face.family} / ${m.face.style}`).join(', '),
      );
    }

    const docDiagnostics = [...plan.diagnostics, ...fontCheck.diagnostics];
    const hasWarnings = docDiagnostics.length > 0;
    if (hasWarnings && !docMeta.acceptWarnings) {
      throw new GateError('batch.warnings-unconfirmed', '/documents/' + docMeta.docIndex);
    }

    const innerDoc = plan.documents[0];
    if (!innerDoc || !innerDoc.slides.length) {
      throw new GateError('batch.empty-document', '/documents/' + docMeta.docIndex);
    }

    // Determine target parent container (optional parent year/month section -> bucket section)
    let bucketParent: PageNode | SectionNode = api.currentPage;
    let parentSection: SectionNode | undefined;

    if (docMeta.parentKey && docMeta.parentLabel) {
      const existingParents = findManagedSections(api.currentPage, session.project.id, docMeta.parentKey);
      if (existingParents.length) {
        parentSection = existingParents[existingParents.length - 1].node;
      } else {
        const siblings = siblingRectsOnParent(api.currentPage);
        const safeOrigin = computeSafeOrigin(siblings);
        const newRect = planNewSectionRect(
          siblings,
          { width: LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_W, height: LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_H },
          safeOrigin,
        );
        parentSection = createSectionOnParent(
          api,
          api.currentPage,
          session.project.id,
          docMeta.parentKey,
          docMeta.parentLabel,
          1,
          newRect,
          createdSections,
        );
      }
      bucketParent = parentSection;
    }

    // Compute exact bounding box required by this document (single frame or series section)
    const isSeries = innerDoc.slides.length > 1;
    const seriesLayout = isSeries
      ? computeSeriesLayout(innerDoc.slides.map(s => ({ width: s.width, height: s.height })))
      : null;

    const itemSize = seriesLayout
      ? { width: seriesLayout.containerWidth, height: seriesLayout.containerHeight }
      : { width: innerDoc.slides[0].width, height: innerDoc.slides[0].height };

    // Resolve or create bucket section (supporting continuation if expansion would collide)
    const existingBuckets = findManagedSections(bucketParent, session.project.id, docMeta.bucketKey);
    let bucketSection: SectionNode;
    let placementX: number;
    let placementY: number;

    if (existingBuckets.length) {
      const candidate = existingBuckets[existingBuckets.length - 1];
      const siblings = siblingRectsOnParent(bucketParent, candidate.node.id);
      const children = localChildRects(candidate.node);
      const sectionRect: Rect = {
        x: candidate.node.x,
        y: candidate.node.y,
        width: candidate.node.width,
        height: candidate.node.height,
      };
      const placementPlan = planPlacementInSection(sectionRect, children, siblings, itemSize);
      if (placementPlan.mode === 'append') {
        bucketSection = candidate.node;
        previousParentSizes.push({
          section: bucketSection,
          width: bucketSection.width,
          height: bucketSection.height,
        });
        bucketSection.resizeWithoutConstraints(placementPlan.newSectionWidth, placementPlan.newSectionHeight);
        placementX = placementPlan.localX;
        placementY = placementPlan.localY;
      } else {
        const nextPart = candidate.part + 1;
        const contWidth = Math.max(
          LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_W,
          LAYOUT_CONSTANTS.SECTION_PAD * 2 + itemSize.width,
        );
        const contHeight = Math.max(
          LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_H,
          LAYOUT_CONSTANTS.SECTION_PAD * 2 + itemSize.height,
        );
        const allSiblings = siblingRectsOnParent(bucketParent);
        const defaultOrigin = bucketParent === api.currentPage
          ? computeSafeOrigin(allSiblings)
          : { x: LAYOUT_CONSTANTS.SECTION_PAD, y: LAYOUT_CONSTANTS.SECTION_PAD };
        const contRect = planNewSectionRect(allSiblings, { width: contWidth, height: contHeight }, defaultOrigin);
        bucketSection = createSectionOnParent(
          api,
          bucketParent,
          session.project.id,
          docMeta.bucketKey,
          docMeta.bucketLabel,
          nextPart,
          contRect,
          createdSections,
        );
        placementX = LAYOUT_CONSTANTS.SECTION_PAD;
        placementY = LAYOUT_CONSTANTS.SECTION_PAD;
      }
    } else {
      const siblings = siblingRectsOnParent(bucketParent);
      const defaultOrigin = bucketParent === api.currentPage
        ? computeSafeOrigin(siblings)
        : { x: LAYOUT_CONSTANTS.SECTION_PAD, y: LAYOUT_CONSTANTS.SECTION_PAD };
      const secWidth = Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_W, LAYOUT_CONSTANTS.SECTION_PAD * 2 + itemSize.width);
      const secHeight = Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_H, LAYOUT_CONSTANTS.SECTION_PAD * 2 + itemSize.height);
      const newRect = planNewSectionRect(siblings, { width: secWidth, height: secHeight }, defaultOrigin);
      bucketSection = createSectionOnParent(
        api,
        bucketParent,
        session.project.id,
        docMeta.bucketKey,
        docMeta.bucketLabel,
        1,
        newRect,
        createdSections,
      );
      placementX = LAYOUT_CONSTANTS.SECTION_PAD;
      placementY = LAYOUT_CONSTANTS.SECTION_PAD;
    }

    // If nested inside parentSection (e.g. Month or Year), ensure parentSection wraps bucketSection safely
    if (parentSection) {
      previousParentSizes.push({
        section: parentSection,
        width: parentSection.width,
        height: parentSection.height,
      });
      expandSectionToWrapChildren(parentSection);
    }

    const revSuffix = decision.reason === 'new-revision'
      ? ` (rev ${docMeta.revisionId.slice(0, 8)})`
      : '';

    let frameParent: SectionNode = bucketSection;
    const placements: ImportPlacement[] = [];

    if (seriesLayout) {
      const seriesSection = api.createSection();
      createdSections.push(seriesSection);
      bucketSection.appendChild(seriesSection);
      seriesSection.x = placementX;
      seriesSection.y = placementY;
      seriesSection.resizeWithoutConstraints(seriesLayout.containerWidth, seriesLayout.containerHeight);
      seriesSection.name = `${docMeta.title || innerDoc.name}${revSuffix}`;
      writeBatchNodeMeta(seriesSection, {
        s: 1,
        t: 'series',
        p: session.project.id,
        d: docMeta.documentId,
        r: docMeta.revisionId,
        f: docMeta.contentFingerprint,
      });
      frameParent = seriesSection;
      for (let i = 0; i < innerDoc.slides.length; i++) {
        const pos = seriesLayout.slidePositions[i];
        const slide = innerDoc.slides[i];
        placements.push({
          parent: frameParent,
          x: pos.x,
          y: pos.y,
          name: slide.name,
          afterCreate: frame => {
            writeBatchNodeMeta(frame, {
              s: 1,
              t: 'frame',
              p: session.project.id,
              d: docMeta.documentId,
              l: slide.id,
              i,
              c: innerDoc.slides.length,
              r: docMeta.revisionId,
              f: docMeta.contentFingerprint,
              b: docMeta.bucketKey,
            });
          },
        });
      }
    } else {
      const slide = innerDoc.slides[0];
      const frameName = revSuffix ? `${slide.name || docMeta.title}${revSuffix}` : slide.name || docMeta.title;
      placements.push({
        parent: frameParent,
        x: placementX,
        y: placementY,
        name: frameName,
        afterCreate: frame => {
          writeBatchNodeMeta(frame, {
            s: 1,
            t: 'frame',
            p: session.project.id,
            d: docMeta.documentId,
            l: slide.id,
            i: 0,
            c: 1,
            r: docMeta.revisionId,
            f: docMeta.contentFingerprint,
            b: docMeta.bucketKey,
          });
        },
      });
    }

    progress('applying', 0, plan.summary.nodes);
    const fault: Fault = docMeta.fault ?? '';
    const applyResult = applyImport(api, plan, fault, isCurrent, docMetrics, {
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
