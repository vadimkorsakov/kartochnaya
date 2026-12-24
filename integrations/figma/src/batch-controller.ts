import type { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { applyImport, type ImportPlacement } from './import.ts';
import type { BatchLayoutMode } from './batch-calendar.ts';
import {
  CALENDAR_LAYOUT_CONSTANTS,
  formatCalendarSectionName,
  isFiniteObstacleRect,
  isRectWithinSafeCanvas,
  planCalendarPlacement,
  type CalendarDayCandidate,
  type CalendarMonthCandidate,
  type CalendarPageSnapshot,
  type CalendarTargetSpec,
  type CalendarUndatedCandidate,
  type CalendarWeekCandidate,
} from './batch-calendar-layout.ts';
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
  rectsIntersect,
  type NestedParentCandidate,
  type Rect,
  type Size,
} from './batch-layout.ts';
import {
  BATCH_BINDING_KEY,
  BATCH_NODE_KEY,
  checkProjectBinding,
  classifyBatchDocuments,
  hasFingerprintIdentityConflict,
  indexManagedDocument,
  indexManagedPage,
  mergeManagedIndices,
  parseBatchNodeMeta,
  scanNonCurrentPages,
  scanNonCurrentPagesSync,
  writeBatchNodeMeta,
  writeProjectBinding,
  type CalendarSectionRole,
  type DocumentActionReason,
  type ImportedRevisionRecord,
  type ManagedPageIndex,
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
  grouping: BatchLayoutMode;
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
  knownPageIds: string[];
  knownCurrentPageFrameIds: Set<string>;
  otherPagesDirty: boolean;
  indexScope: 'document' | 'partial';
  indexDetail: { failedPages: number; truncated: boolean; corruptMetaNodes: number };
  calendarYears: Set<number>;
  anchorYearHint?: number;
};

const MAX_OBSTACLE_SUBTREE_NODES = 5_000;

function finiteNonNegRect(raw: { x: number; y: number; width: number; height: number } | null | undefined, id?: string): Rect | null {
  if (!raw) return null;
  const r: Rect = id ? { id, x: raw.x, y: raw.y, width: raw.width, height: raw.height } : { x: raw.x, y: raw.y, width: raw.width, height: raw.height };
  return isFiniteObstacleRect(r) ? r : null;
}

function unionRects(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return { ...(a.id ? { id: a.id } : {}), x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function nodeRect(node: SceneNode): Rect | null {
  const bb = 'absoluteBoundingBox' in node ? finiteNonNegRect(node.absoluteBoundingBox, node.id) : null;
  if (bb) return bb;
  const rb = 'absoluteRenderBounds' in node ? finiteNonNegRect(node.absoluteRenderBounds, node.id) : null;
  if (rb) return rb;
  if ('x' in node && 'y' in node && 'width' in node && 'height' in node) {
    return finiteNonNegRect({ x: node.x, y: node.y, width: node.width, height: node.height }, node.id);
  }
  return null;
}

function nodeOwnObstacleRect(node: SceneNode): Rect | null {
  const bb = 'absoluteBoundingBox' in node ? finiteNonNegRect(node.absoluteBoundingBox, node.id) : null;
  const rb = 'absoluteRenderBounds' in node ? finiteNonNegRect(node.absoluteRenderBounds, node.id) : null;
  let rect = unionRects(bb, rb);
  if (!rect && 'x' in node && 'y' in node && 'width' in node && 'height' in node) {
    rect = finiteNonNegRect({ x: node.x, y: node.y, width: node.width, height: node.height }, node.id);
  }
  if (!rect) return null;

  const hasVisibleStroke =
    node.type === 'LINE' ||
    ('strokes' in node && Array.isArray(node.strokes) && node.strokes.some(s => s && s.visible !== false));
  if (hasVisibleStroke && 'strokeWeight' in node && typeof node.strokeWeight === 'number' && Number.isFinite(node.strokeWeight) && node.strokeWeight > 0) {
    const align = 'strokeAlign' in node ? node.strokeAlign : 'CENTER';
    const base = bb ?? rect;
    const isZeroAxis = base.width === 0 || base.height === 0;
    const pad = align === 'OUTSIDE'
      ? node.strokeWeight
      : align === 'INSIDE' && !isZeroAxis
        ? 0
        : node.strokeWeight / 2;
    if (pad > 0) {
      rect = unionRects(rect, {
        id: node.id,
        x: base.x - pad,
        y: base.y - pad,
        width: base.width + pad * 2,
        height: base.height + pad * 2,
      });
    }
  }
  return rect;
}

/**
 * Computes conservative absolute obstacle bounds for a node, including zero-thickness
 * LINE strokes, render bounds, and protruding visible descendants of unclipped containers
 * (SECTION, GROUP, or FRAME with clipsContent === false). Returns null when bounds cannot
 * be safely determined so callers can fail closed rather than risking overlaps.
 */
function nodeObstacleRect(node: SceneNode): Rect | null {
  let rect = nodeOwnObstacleRect(node);
  if (!rect) return null;

  const clips = 'clipsContent' in node && node.clipsContent === true;
  if (!clips && 'children' in node && Array.isArray(node.children)) {
    const stack: SceneNode[] = [...node.children];
    let visited = 0;
    while (stack.length) {
      const child = stack.pop()!;
      if (child.removed || ('visible' in child && child.visible === false)) continue;
      visited++;
      if (visited > MAX_OBSTACLE_SUBTREE_NODES) return null;
      const childRect = nodeOwnObstacleRect(child);
      if (!childRect) return null;
      rect = unionRects(rect, childRect);
      const childClips = 'clipsContent' in child && child.clipsContent === true;
      if (!childClips && 'children' in child && Array.isArray(child.children)) {
        for (let i = child.children.length - 1; i >= 0; i--) {
          stack.push(child.children[i] as SceneNode);
        }
      }
    }
  }
  return rect;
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
    return finiteNonNegRect({ x: node.x, y: node.y, width: node.width, height: node.height }, node.id);
  }
  return null;
}

function childLocalObstacleRect(node: SceneNode, parent: PageNode | SectionNode): Rect | null {
  const abs = nodeObstacleRect(node);
  if (!abs) return null;
  if (parent.type === 'SECTION') {
    const pAbs = nodeRect(parent);
    if (!pAbs) return null;
    return {
      id: node.id,
      x: abs.x - pAbs.x,
      y: abs.y - pAbs.y,
      width: abs.width,
      height: abs.height,
    };
  }
  return abs;
}

function localChildObstacleRects(container: PageNode | SectionNode): { rects: Rect[]; hasUnknown: boolean } {
  const rects: Rect[] = [];
  let hasUnknown = false;
  for (const child of container.children) {
    if (child.removed || ('visible' in child && child.visible === false)) continue;
    const rect = childLocalObstacleRect(child, container);
    if (!rect) hasUnknown = true;
    else rects.push(rect);
  }
  return { rects, hasUnknown };
}

function siblingObstacleRectsOnParent(
  parent: PageNode | SectionNode,
  excludeNodeId?: string,
): { rects: Rect[]; hasUnknown: boolean } {
  const rects: Rect[] = [];
  let hasUnknown = false;
  for (const child of parent.children) {
    if (child.removed || child.id === excludeNodeId || ('visible' in child && child.visible === false)) continue;
    const rect = childLocalObstacleRect(child, parent);
    if (!rect) hasUnknown = true;
    else rects.push(rect);
  }
  return { rects, hasUnknown };
}

function collectFrameIds(index: ManagedPageIndex): Set<string> {
  const ids = new Set<string>();
  for (const revs of index.documents.values()) {
    for (const r of revs) {
      for (const fid of r.frameIds) ids.add(fid);
    }
  }
  return ids;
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

function parseCalendarMonthKey(key: string): { year: number; month: number } | null {
  const match = /^cal:m:(\d{4})-(0[1-9]|1[0-2])$/.exec(key);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]) };
}

function collectExistingCalendarYears(page: PageNode, projectId: string): number[] {
  const years = new Set<number>();
  for (const child of page.children) {
    if (child.removed || child.type !== 'SECTION') continue;
    const meta = parseBatchNodeMeta(child.getPluginData(BATCH_NODE_KEY));
    if (!meta || meta.t !== 'section' || meta.p !== projectId) continue;
    const ym = parseCalendarMonthKey(meta.k);
    if (ym) years.add(ym.year);
  }
  return [...years].sort((a, b) => a - b);
}

function pickAnchorYearHint(years: readonly number[] | undefined): number | undefined {
  if (!years || !years.length) return undefined;
  const counts = new Map<number, number>();
  for (const y of years) {
    if (Number.isInteger(y) && y >= 1970 && y <= 9999) {
      counts.set(y, (counts.get(y) ?? 0) + 1);
    }
  }
  let bestYear: number | undefined;
  let bestCount = -1;
  for (const [year, count] of counts) {
    if (count > bestCount || (count === bestCount && (bestYear === undefined || year < bestYear))) {
      bestYear = year;
      bestCount = count;
    }
  }
  return bestYear;
}

export async function inspectBatchState(
  api: PluginAPI,
  msg: BatchInspectCommand,
  signal?: AbortSignal,
): Promise<Extract<EventBody, { kind: 'batch-preview' }>> {
  const bindingCheck = checkProjectBinding(api.root, msg.project);
  const docScan = await indexManagedDocument(api, msg.project.id, signal);
  const items = classifyBatchDocuments(msg.documents, docScan.index, msg.policy);
  const existingCalendarYears = collectExistingCalendarYears(api.currentPage, msg.project.id).slice(0, 64);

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
    indexDetail: {
      failedPages: docScan.failedPages,
      truncated: docScan.truncated,
      corruptMetaNodes: docScan.corruptMetaNodes,
    },
    existingCalendarYears,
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

  const currentPageIndex = indexManagedPage(api.currentPage, msg.project.id);
  const otherScan = await scanNonCurrentPages(api, msg.project.id, signal);
  const totalCorrupt = currentPageIndex.corruptMetaNodes + otherScan.corruptMetaNodes;
  const isTruncated = currentPageIndex.truncated || otherScan.truncated;
  const indexScope: 'document' | 'partial' =
    otherScan.scope === 'document' && !isTruncated && totalCorrupt === 0 ? 'document' : 'partial';
  const diagnostics: Diagnostic[] = [];

  if (msg.grouping === 'calendar') {
    if (totalCorrupt > 0) {
      throw new GateError('batch.identity-ambiguous', '/document', `corrupt=${totalCorrupt}`);
    }
    if (indexScope === 'partial') {
      throw new GateError(
        'batch.index-incomplete',
        '/document',
        `failedPages=${otherScan.failedPages}, truncated=${isTruncated}`,
      );
    }
  } else {
    if (totalCorrupt > 0) {
      diagnostics.push({ code: 'batch.identity-ambiguous', path: '/document', detail: `corrupt=${totalCorrupt}` });
    }
    if (indexScope === 'partial') {
      diagnostics.push({
        code: 'batch.index-partial',
        path: '/document',
        detail: `failedPages=${otherScan.failedPages}, truncated=${isTruncated}`,
      });
    }
  }

  if (bindingCheck.status === 'unbound') {
    if (!msg.bindProject) {
      throw new GateError('batch.project-unbound', '/project');
    }
    writeProjectBinding(api.root, msg.project, msg.jobId, new Date().toISOString());
  }

  const existingYears = collectExistingCalendarYears(api.currentPage, msg.project.id);
  const calendarYears = new Set<number>(existingYears);
  for (const y of msg.calendarYears ?? []) {
    calendarYears.add(y);
  }
  const anchorYearHint = pickAnchorYearHint(msg.calendarYears) ?? pickAnchorYearHint(existingYears);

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
    diagnostics,
    metrics: [],
    otherPagesDocuments: otherScan.documents,
    knownPageIds: api.root && Array.isArray(api.root.children) ? api.root.children.map(p => p.id) : [api.currentPage.id],
    knownCurrentPageFrameIds: collectFrameIds(currentPageIndex),
    otherPagesDirty: false,
    indexScope,
    indexDetail: {
      failedPages: otherScan.failedPages,
      truncated: isTruncated,
      corruptMetaNodes: totalCorrupt,
    },
    calendarYears,
    anchorYearHint,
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
  options?: {
    name?: string;
    role?: CalendarSectionRole;
    sortKey?: string;
    onPrimaryGrid?: boolean;
  },
): SectionNode {
  const section = api.createSection();
  createdSections.push(section);
  if (parent !== api.currentPage) {
    parent.appendChild(section);
  }
  section.name = options?.name ?? (part > 1 ? `${label} (продолжение ${part})` : label);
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
    ...(options?.role ? { r: options.role } : {}),
    ...(options?.sortKey ? { o: options.sortKey } : {}),
    ...(options?.onPrimaryGrid ? { g: 1 as const } : {}),
  });
  return section;
}

type ParentResizeRecord = { section: SectionNode; width: number; height: number };

function recordOriginalSectionSize(records: ParentResizeRecord[], section: SectionNode): void {
  if (!records.some(r => r.section === section)) {
    records.push({ section, width: section.width, height: section.height });
  }
}

function buildCalendarPageSnapshot(
  page: PageNode,
  projectId: string,
  anchorYearHint?: number,
): CalendarPageSnapshot {
  const allPageRects: Rect[] = [];
  let hasUnknownPageObstacles = false;
  const months: CalendarMonthCandidate[] = [];
  const undatedSections: CalendarUndatedCandidate[] = [];

  for (const child of page.children) {
    if (child.removed || ('visible' in child && child.visible === false)) continue;
    const obsRect = childLocalObstacleRect(child, page);
    if (!obsRect) {
      hasUnknownPageObstacles = true;
    } else {
      allPageRects.push(obsRect);
    }
    if (child.type !== 'SECTION') continue;
    const rect = childLocalRect(child, page);
    if (!rect) continue;

    const meta = parseBatchNodeMeta(child.getPluginData(BATCH_NODE_KEY));
    if (!meta || meta.t !== 'section' || meta.p !== projectId) continue;

    if (meta.k === 'cal:undated' || meta.r === 'undated') {
      const undChildren = localChildObstacleRects(child);
      undatedSections.push({
        id: child.id,
        part: meta.n,
        onPrimaryGrid: meta.g === 1,
        rect,
        childrenRects: undChildren.rects,
        hasUnknownChildBounds: undChildren.hasUnknown,
      });
      continue;
    }

    const ym = parseCalendarMonthKey(meta.k);
    if (meta.r === 'month' || ym) {
      const monthChildren = localChildObstacleRects(child);
      const weeks: CalendarWeekCandidate[] = [];
      for (const wChild of child.children) {
        if (wChild.removed || wChild.type !== 'SECTION') continue;
        const wMeta = parseBatchNodeMeta(wChild.getPluginData(BATCH_NODE_KEY));
        if (!wMeta || wMeta.t !== 'section' || wMeta.p !== projectId || (wMeta.r && wMeta.r !== 'week')) continue;
        const wRect = childLocalRect(wChild, child);
        if (!wRect) continue;

        const weekChildren = localChildObstacleRects(wChild);
        const days: CalendarDayCandidate[] = [];
        for (const dChild of wChild.children) {
          if (dChild.removed || dChild.type !== 'SECTION') continue;
          const dMeta = parseBatchNodeMeta(dChild.getPluginData(BATCH_NODE_KEY));
          if (!dMeta || dMeta.t !== 'section' || dMeta.p !== projectId || (dMeta.r && dMeta.r !== 'day')) continue;
          const dRect = childLocalRect(dChild, wChild);
          if (!dRect) continue;
          const dayChildren = localChildObstacleRects(dChild);
          days.push({
            id: dChild.id,
            key: dMeta.k,
            sortKey: dMeta.o ?? dMeta.k,
            part: dMeta.n,
            rect: dRect,
            childrenRects: dayChildren.rects,
            hasUnknownChildBounds: dayChildren.hasUnknown,
          });
        }
        weeks.push({
          id: wChild.id,
          key: wMeta.k,
          sortKey: wMeta.o ?? wMeta.k,
          part: wMeta.n,
          rect: wRect,
          childrenRects: weekChildren.rects,
          hasUnknownChildBounds: weekChildren.hasUnknown,
          days,
        });
      }
      months.push({
        id: child.id,
        key: meta.k,
        year: ym?.year ?? null,
        month: ym?.month ?? null,
        sortKey: meta.o ?? (ym ? `${String(ym.year).padStart(4, '0')}-${String(ym.month).padStart(2, '0')}` : meta.k),
        part: meta.n,
        onPrimaryGrid: meta.g === 1,
        rect,
        childrenRects: monthChildren.rects,
        hasUnknownChildBounds: monthChildren.hasUnknown,
        weeks,
      });
    }
  }

  return {
    allPageRects,
    hasUnknownPageObstacles,
    months,
    undatedSections,
    anchorYearHint,
  };
}

function allocateItemInCalendarHierarchy(
  api: PluginAPI,
  session: BatchSession,
  docMeta: BatchDocStartCommand,
  itemSize: Size,
  createdSections: SectionNode[],
  previousParentSizes: ParentResizeRecord[],
  diagnostics: Diagnostic[],
): { bucketSection: SectionNode; placementX: number; placementY: number } {
  const cal = docMeta.calendar;
  if (!cal) {
    throw new GateError('batch.calendar-missing', '/documents/' + docMeta.docIndex);
  }

  const snapshot = buildCalendarPageSnapshot(api.currentPage, session.project.id, session.anchorYearHint);
  const knownYears = new Set<number>(session.calendarYears);
  for (const m of snapshot.months) {
    if (m.year !== null) knownYears.add(m.year);
  }
  if (!cal.undated && typeof cal.year === 'number') {
    knownYears.add(cal.year);
    session.calendarYears.add(cal.year);
  }
  const useYearInMonthLabel = knownYears.size > 1;

  let target: CalendarTargetSpec;
  if (cal.undated) {
    target = {
      undated: true,
      monthKey: cal.monthKey,
      monthLabel: cal.monthLabel,
    };
  } else {
    if (
      typeof cal.year !== 'number' ||
      typeof cal.month !== 'number' ||
      !cal.weekKey ||
      !cal.weekLabel ||
      !cal.weekSortKey ||
      !cal.dayKey ||
      !cal.dayLabel ||
      !cal.daySortKey
    ) {
      throw new GateError('batch.calendar-missing', '/documents/' + docMeta.docIndex);
    }
    target = {
      undated: false,
      year: cal.year,
      month: cal.month,
      monthKey: cal.monthKey,
      monthLabel: useYearInMonthLabel ? cal.monthLabelWithYear : cal.monthLabel,
      monthSortKey: cal.monthSortKey,
      weekKey: cal.weekKey,
      weekLabel: cal.weekLabel,
      weekSortKey: cal.weekSortKey,
      dayKey: cal.dayKey,
      dayLabel: cal.dayLabel,
      daySortKey: cal.daySortKey,
    };
  }

  const plan = planCalendarPlacement(snapshot, target, itemSize);
  const docPath = '/documents/' + docMeta.docIndex;
  if (plan.mode === 'no-space') {
    throw new GateError('batch.canvas-no-space', docPath, plan.reason);
  }

  const projectId = session.project.id;

  if (plan.mode === 'append-undated') {
    const sec = findSectionById(api.currentPage, plan.sectionId)!;
    recordOriginalSectionSize(previousParentSizes, sec);
    sec.resizeWithoutConstraints(plan.sectionSize.width, plan.sectionSize.height);
    return {
      bucketSection: sec,
      placementX: plan.itemLocalPos.x,
      placementY: plan.itemLocalPos.y,
    };
  }

  if (plan.mode === 'new-undated') {
    if (plan.continuation) {
      diagnostics.push({ code: 'batch.calendar-continuation', path: docPath, detail: `${cal.monthLabel} #${plan.sectionPart}` });
    } else if (plan.usedFallback) {
      diagnostics.push({ code: 'batch.calendar-chronology-fallback', path: docPath, detail: cal.monthLabel });
    }
    const sec = createSectionOnParent(
      api,
      api.currentPage,
      projectId,
      cal.monthKey,
      cal.monthLabel,
      plan.sectionPart,
      plan.sectionRect,
      createdSections,
      {
        name: formatCalendarSectionName(cal.monthLabel, plan.sectionPart, plan.outOfOrder || plan.usedFallback),
        role: 'undated',
        sortKey: cal.monthSortKey,
        onPrimaryGrid: plan.onPrimaryGrid,
      },
    );
    return {
      bucketSection: sec,
      placementX: plan.itemLocalPos.x,
      placementY: plan.itemLocalPos.y,
    };
  }

  if (target.undated) {
    throw new GateError('batch.calendar-missing', docPath);
  }

  if (plan.mode === 'append-day') {
    const monthSec = findSectionById(api.currentPage, plan.monthId)!;
    const weekSec = findSectionById(monthSec, plan.weekId)!;
    const daySec = findSectionById(weekSec, plan.dayId)!;
    recordOriginalSectionSize(previousParentSizes, daySec);
    recordOriginalSectionSize(previousParentSizes, weekSec);
    recordOriginalSectionSize(previousParentSizes, monthSec);
    daySec.resizeWithoutConstraints(plan.daySize.width, plan.daySize.height);
    weekSec.resizeWithoutConstraints(plan.weekSize.width, plan.weekSize.height);
    monthSec.resizeWithoutConstraints(plan.monthSize.width, plan.monthSize.height);
    return {
      bucketSection: daySec,
      placementX: plan.itemLocalPos.x,
      placementY: plan.itemLocalPos.y,
    };
  }

  if (plan.mode === 'new-day-in-week') {
    if (plan.continuation) {
      diagnostics.push({ code: 'batch.calendar-continuation', path: docPath, detail: `${target.dayLabel} #${plan.dayPart}` });
    } else if (plan.outOfOrder) {
      diagnostics.push({ code: 'batch.calendar-out-of-order-placement', path: docPath, detail: target.dayLabel });
    }
    const monthSec = findSectionById(api.currentPage, plan.monthId)!;
    const weekSec = findSectionById(monthSec, plan.weekId)!;
    recordOriginalSectionSize(previousParentSizes, weekSec);
    recordOriginalSectionSize(previousParentSizes, monthSec);
    const daySec = createSectionOnParent(
      api,
      weekSec,
      projectId,
      target.dayKey,
      target.dayLabel,
      plan.dayPart,
      plan.dayLocalRect,
      createdSections,
      {
        name: formatCalendarSectionName(target.dayLabel, plan.dayPart, plan.outOfOrder),
        role: 'day',
        sortKey: target.daySortKey,
      },
    );
    weekSec.resizeWithoutConstraints(plan.weekSize.width, plan.weekSize.height);
    monthSec.resizeWithoutConstraints(plan.monthSize.width, plan.monthSize.height);
    return {
      bucketSection: daySec,
      placementX: plan.itemLocalPos.x,
      placementY: plan.itemLocalPos.y,
    };
  }

  if (plan.mode === 'new-week-in-month') {
    if (plan.continuation) {
      diagnostics.push({ code: 'batch.calendar-continuation', path: docPath, detail: `${target.weekLabel} #${plan.weekPart}` });
    } else if (plan.outOfOrder) {
      diagnostics.push({ code: 'batch.calendar-out-of-order-placement', path: docPath, detail: target.weekLabel });
    }
    const monthSec = findSectionById(api.currentPage, plan.monthId)!;
    recordOriginalSectionSize(previousParentSizes, monthSec);
    const weekSec = createSectionOnParent(
      api,
      monthSec,
      projectId,
      target.weekKey,
      target.weekLabel,
      plan.weekPart,
      plan.weekLocalRect,
      createdSections,
      {
        name: formatCalendarSectionName(target.weekLabel, plan.weekPart, plan.outOfOrder),
        role: 'week',
        sortKey: target.weekSortKey,
      },
    );
    const daySec = createSectionOnParent(
      api,
      weekSec,
      projectId,
      target.dayKey,
      target.dayLabel,
      plan.dayPart,
      plan.dayLocalRect,
      createdSections,
      {
        name: formatCalendarSectionName(target.dayLabel, plan.dayPart, false),
        role: 'day',
        sortKey: target.daySortKey,
      },
    );
    monthSec.resizeWithoutConstraints(plan.monthSize.width, plan.monthSize.height);
    return {
      bucketSection: daySec,
      placementX: plan.itemLocalPos.x,
      placementY: plan.itemLocalPos.y,
    };
  }

  // plan.mode === 'new-month'
  if (plan.continuation) {
    diagnostics.push({ code: 'batch.calendar-continuation', path: docPath, detail: `${target.monthLabel} #${plan.monthPart}` });
  } else if (plan.usedFallback) {
    diagnostics.push({ code: 'batch.calendar-chronology-fallback', path: docPath, detail: target.monthLabel });
  }
  const monthSec = createSectionOnParent(
    api,
    api.currentPage,
    projectId,
    target.monthKey,
    target.monthLabel,
    plan.monthPart,
    plan.monthRect,
    createdSections,
    {
      name: formatCalendarSectionName(target.monthLabel, plan.monthPart, plan.outOfOrder || plan.usedFallback),
      role: 'month',
      sortKey: target.monthSortKey,
      onPrimaryGrid: plan.onPrimaryGrid,
    },
  );
  const weekSec = createSectionOnParent(
    api,
    monthSec,
    projectId,
    target.weekKey,
    target.weekLabel,
    plan.weekPart,
    plan.weekLocalRect,
    createdSections,
    {
      name: formatCalendarSectionName(target.weekLabel, plan.weekPart, false),
      role: 'week',
      sortKey: target.weekSortKey,
    },
  );
  const daySec = createSectionOnParent(
    api,
    weekSec,
    projectId,
    target.dayKey,
    target.dayLabel,
    plan.dayPart,
    plan.dayLocalRect,
    createdSections,
    {
      name: formatCalendarSectionName(target.dayLabel, plan.dayPart, false),
      role: 'day',
      sortKey: target.daySortKey,
    },
  );
  return {
    bucketSection: daySec,
    placementX: plan.itemLocalPos.x,
    placementY: plan.itemLocalPos.y,
  };
}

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
      recordOriginalSectionSize(previousParentSizes, bucketSection);
      recordOriginalSectionSize(previousParentSizes, parentSection);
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
      recordOriginalSectionSize(previousParentSizes, parentSection);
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
      recordOriginalSectionSize(previousParentSizes, candidate.node);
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

function isManagedSeriesAncestor(
  node: SectionNode,
  projectId: string,
  childRole: 'series' | CalendarSectionRole,
  docMeta: BatchDocStartCommand,
  enforceCalendarBounds: boolean,
): { managed: true; role: CalendarSectionRole | 'legacy' } | { managed: false } {
  const meta = parseBatchNodeMeta(node.getPluginData(BATCH_NODE_KEY));
  if (!meta || meta.t !== 'section' || meta.p !== projectId) return { managed: false };
  if (!enforceCalendarBounds) return { managed: true, role: 'legacy' };

  const cal = docMeta.calendar;
  if (!cal) return { managed: false };
  if (childRole === 'series') {
    if (cal.undated) {
      if ((meta.r === 'undated' || meta.k === 'cal:undated') && meta.k === 'cal:undated') {
        return { managed: true, role: 'undated' };
      }
      return { managed: false };
    }
    if (meta.r === 'day' && cal.dayKey && meta.k === cal.dayKey) {
      return { managed: true, role: 'day' };
    }
    return { managed: false };
  }
  if (childRole === 'day' && meta.r === 'week' && cal.weekKey && meta.k === cal.weekKey) {
    return { managed: true, role: 'week' };
  }
  if (childRole === 'week' && meta.r === 'month' && cal.monthKey && meta.k === cal.monthKey) {
    return { managed: true, role: 'month' };
  }
  return { managed: false };
}

function ancestorPadding(role: CalendarSectionRole | 'legacy'): { padX: number; padBottom: number; minW: number; minH: number } {
  const C = CALENDAR_LAYOUT_CONSTANTS;
  if (role === 'day') return { padX: C.DAY_PAD_X, padBottom: C.DAY_BOTTOM_PAD, minW: C.DAY_MIN_W, minH: C.DAY_MIN_H };
  if (role === 'week') return { padX: C.WEEK_PAD_X, padBottom: C.WEEK_BOTTOM_PAD, minW: C.WEEK_MIN_W, minH: C.WEEK_MIN_H };
  if (role === 'month' || role === 'undated') return { padX: C.MONTH_PAD_X, padBottom: C.MONTH_BOTTOM_PAD, minW: C.MONTH_MIN_W, minH: C.MONTH_MIN_H };
  return {
    padX: LAYOUT_CONSTANTS.SECTION_PAD,
    padBottom: LAYOUT_CONSTANTS.SECTION_PAD,
    minW: LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_W,
    minH: LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_H,
  };
}

function connectsToCurrentPage(node: BaseNode | null, currentPage: PageNode): boolean {
  let cur: BaseNode | null = node;
  while (cur) {
    if (cur === currentPage) return true;
    cur = cur.parent;
  }
  return false;
}

/**
 * Checks series-local probe rects against every visible node outside the target container chain:
 * siblings of seriesSection and of each ancestor up to currentPage (including their protruding
 * descendants and render bounds via nodeObstacleRect). Only the chain containers themselves are
 * excluded. Unknown bounds or a chain not attached to currentPage fail closed.
 */
function probesClearOfExternalObstacles(
  seriesSection: SectionNode,
  localProbes: readonly Rect[],
  currentPage: PageNode,
): boolean {
  const origin = nodeRect(seriesSection);
  if (!origin) return false;
  const absProbes: Rect[] = localProbes.map(p => ({
    x: origin.x + p.x,
    y: origin.y + p.y,
    width: p.width,
    height: p.height,
  }));
  let chainNode: BaseNode = seriesSection;
  let container: BaseNode | null = seriesSection.parent;
  while (container) {
    if (!('children' in container) || !Array.isArray(container.children)) return false;
    for (const sib of container.children as readonly SceneNode[]) {
      if (sib.removed || sib.id === chainNode.id || ('visible' in sib && sib.visible === false)) continue;
      const obs = nodeObstacleRect(sib);
      if (!obs) return false;
      if (absProbes.some(p => rectsIntersect(p, obs, 0))) return false;
    }
    if (container === currentPage) return true;
    if (container.type === 'PAGE' || container.type === 'DOCUMENT') return false;
    chainNode = container;
    container = container.parent;
  }
  return false;
}

function tryPlanIntoExistingSeriesSection(
  api: PluginAPI,
  projectId: string,
  docMeta: BatchDocStartCommand,
  seriesSection: SectionNode,
  allSlides: readonly { id: string; width: number; height: number }[],
  slidesToImport: readonly { slide: { id: string; width: number; height: number }; originalIndex: number }[],
  previousParentSizes: ParentResizeRecord[],
  enforceCalendarBounds = false,
): { x: number; y: number }[] | null {
  const seriesMeta = parseBatchNodeMeta(seriesSection.getPluginData(BATCH_NODE_KEY));
  if (
    !seriesMeta ||
    seriesMeta.t !== 'series' ||
    seriesMeta.p !== projectId ||
    seriesMeta.d !== docMeta.documentId ||
    seriesMeta.f !== docMeta.contentFingerprint
  ) {
    return null;
  }

  const childrenScan = localChildObstacleRects(seriesSection);
  if (childrenScan.hasUnknown) return null;
  const occupiedRects: Rect[] = [...childrenScan.rects];

  // Collect surviving slides of this exact series inside seriesSection and verify their visual order
  const survivors: { index: number; rect: Rect }[] = [];
  for (const child of seriesSection.children) {
    if (child.removed || child.type !== 'FRAME') continue;
    const cm = parseBatchNodeMeta(child.getPluginData(BATCH_NODE_KEY));
    if (cm && cm.t === 'frame' && cm.p === projectId && cm.d === docMeta.documentId && cm.f === docMeta.contentFingerprint) {
      const r = childLocalObstacleRect(child, seriesSection);
      if (!r) return null;
      survivors.push({ index: cm.i, rect: r });
    }
  }
  survivors.sort((a, b) => a.index - b.index);
  for (let i = 1; i < survivors.length; i++) {
    if (survivors[i - 1].rect.x + survivors[i - 1].rect.width > survivors[i].rect.x + 0.01) {
      return null; // User manually reordered/overlapped survivors; do not interleave blindly
    }
  }

  const canonical = computeSeriesLayout(allSlides.map(s => ({ width: s.width, height: s.height })));
  const sameRowY = survivors.length > 0 &&
    survivors.every(s => s.rect.y >= 0 && Math.abs(s.rect.y - survivors[0].rect.y) <= 1);
  const targetY = sameRowY ? survivors[0].rect.y : LAYOUT_CONSTANTS.SERIES_PAD;

  const orderedExisting = [...survivors];
  const sortedMissing = [...slidesToImport].sort((a, b) => a.originalIndex - b.originalIndex);
  const plannedByIndex = new Map<number, { x: number; y: number }>();

  for (const entry of sortedMissing) {
    const { slide, originalIndex } = entry;
    const earlier = orderedExisting.filter(s => s.index < originalIndex);
    const later = orderedExisting.filter(s => s.index > originalIndex);
    const prev = earlier.at(-1);
    const next = later[0];
    const minX = prev ? prev.rect.x + prev.rect.width : 0;
    const maxRight = next ? next.rect.x : Number.POSITIVE_INFINITY;

    const candidatesX: number[] = [];
    if (canonical.slidePositions[originalIndex]) {
      candidatesX.push(canonical.slidePositions[originalIndex].x);
    }
    if (prev) {
      candidatesX.push(prev.rect.x + prev.rect.width + LAYOUT_CONSTANTS.SERIES_SLIDE_GAP);
    }
    if (next) {
      candidatesX.push(next.rect.x - LAYOUT_CONSTANTS.SERIES_SLIDE_GAP - slide.width);
    }
    if (prev && next) {
      const gap = next.rect.x - (prev.rect.x + prev.rect.width);
      candidatesX.push(Math.round(prev.rect.x + prev.rect.width + (gap - slide.width) / 2));
    }

    const uniqueXs = [...new Set(candidatesX.map(v => Math.round(v)))];
    let chosen: { x: number; y: number } | null = null;
    for (const clearance of [LAYOUT_CONSTANTS.SERIES_SLIDE_GAP, 1]) {
      for (const x of uniqueXs) {
        if (x < 0 || targetY < 0) continue;
        if (x < minX - 0.01) continue;
        if (x + slide.width > maxRight + 0.01) continue;
        const probe: Rect = { x, y: targetY, width: slide.width, height: slide.height };
        if (occupiedRects.some(obs => rectsIntersect(probe, obs, clearance - 1))) continue;
        chosen = { x, y: targetY };
        break;
      }
      if (chosen) break;
    }

    if (!chosen) return null; // Never append out-of-order after later survivors!
    const placedRect: Rect = { x: chosen.x, y: chosen.y, width: slide.width, height: slide.height };
    occupiedRects.push(placedRect);
    orderedExisting.push({ index: originalIndex, rect: placedRect });
    orderedExisting.sort((a, b) => a.index - b.index);
    plannedByIndex.set(originalIndex, chosen);
  }

  const slots = slidesToImport.map(({ originalIndex }) => plannedByIndex.get(originalIndex)!);

  // Verify the actual probe boxes of new slides against obstacles OUTSIDE seriesSection (ancestor
  // siblings and page-level nodes), even when no resize is needed.
  const newSlideRects: Rect[] = slidesToImport.map(({ slide }, i) => ({
    x: slots[i].x,
    y: slots[i].y,
    width: slide.width,
    height: slide.height,
  }));
  if (!probesClearOfExternalObstacles(seriesSection, newSlideRects, api.currentPage)) return null;

  const newSeriesSize = computeWrappedSectionSize(
    { width: seriesSection.width, height: seriesSection.height },
    occupiedRects,
    undefined,
    LAYOUT_CONSTANTS.SERIES_PAD,
  );

  // If no resize of seriesSection is needed at all, just confirm it belongs to currentPage
  if (newSeriesSize.width <= seriesSection.width && newSeriesSize.height <= seriesSection.height) {
    if (!connectsToCurrentPage(seriesSection.parent, api.currentPage)) return null;
    return slots;
  }

  // Check ancestor chain BEFORE resizing any managed section! Never resize unmanaged/foreign ancestors.
  const pendingResizes: { section: SectionNode; size: Size }[] = [];
  let childNode: SectionNode = seriesSection;
  let childNewSize: Size = newSeriesSize;
  let childRole: 'series' | CalendarSectionRole = 'series';

  while (childNode.parent && childNode.parent.type === 'SECTION') {
    const parentSec = childNode.parent;
    const childRectInParent = childLocalRect(childNode, parentSec);
    if (!childRectInParent) return null;

    const siblingsScan = siblingObstacleRectsOnParent(parentSec, childNode.id);
    if (siblingsScan.hasUnknown) return null;
    if (!canResizeSectionWithoutCollision(childRectInParent, childNewSize.width, childNewSize.height, siblingsScan.rects)) {
      return null;
    }
    pendingResizes.push({ section: childNode, size: childNewSize });

    const resizedChildRect: Rect = {
      x: childRectInParent.x,
      y: childRectInParent.y,
      width: Math.max(childRectInParent.width, childNewSize.width),
      height: Math.max(childRectInParent.height, childNewSize.height),
    };

    const ancestorCheck = isManagedSeriesAncestor(parentSec, projectId, childRole, docMeta, enforceCalendarBounds);
    if (!ancestorCheck.managed) {
      // Unmanaged / foreign / mismatched ancestor: MUST NOT resize it.
      if (
        resizedChildRect.x < 0 ||
        resizedChildRect.y < 0 ||
        resizedChildRect.x + resizedChildRect.width > parentSec.width + 0.01 ||
        resizedChildRect.y + resizedChildRect.height > parentSec.height + 0.01
      ) {
        return null;
      }
      if (!connectsToCurrentPage(parentSec.parent, api.currentPage)) return null;
      for (const item of pendingResizes) {
        recordOriginalSectionSize(previousParentSizes, item.section);
        item.section.resizeWithoutConstraints(item.size.width, item.size.height);
      }
      return slots;
    }

    const pad = ancestorPadding(ancestorCheck.role);
    let nextW = Math.max(pad.minW, parentSec.width);
    let nextH = Math.max(pad.minH, parentSec.height);
    for (const sib of siblingsScan.rects) {
      nextW = Math.max(nextW, sib.x + sib.width + pad.padX);
      nextH = Math.max(nextH, sib.y + sib.height + pad.padBottom);
    }
    nextW = Math.max(nextW, resizedChildRect.x + resizedChildRect.width + pad.padX);
    nextH = Math.max(nextH, resizedChildRect.y + resizedChildRect.height + pad.padBottom);

    if (nextW <= parentSec.width && nextH <= parentSec.height) {
      if (!connectsToCurrentPage(parentSec.parent, api.currentPage)) return null;
      for (const item of pendingResizes) {
        recordOriginalSectionSize(previousParentSizes, item.section);
        item.section.resizeWithoutConstraints(item.size.width, item.size.height);
      }
      return slots;
    }

    childNode = parentSec;
    childNewSize = { width: nextW, height: nextH };
    if (ancestorCheck.role !== 'legacy') {
      childRole = ancestorCheck.role;
    }
  }

  // Topmost managed section directly on api.currentPage
  if (childNode.parent === api.currentPage) {
    const topRect = childLocalRect(childNode, api.currentPage);
    if (!topRect) return null;
    if (enforceCalendarBounds) {
      const expanded: Rect = {
        x: topRect.x,
        y: topRect.y,
        width: Math.max(topRect.width, childNewSize.width),
        height: Math.max(topRect.height, childNewSize.height),
      };
      if (!isRectWithinSafeCanvas(expanded)) return null;
      const topMeta = parseBatchNodeMeta(childNode.getPluginData(BATCH_NODE_KEY));
      if (topMeta && topMeta.t === 'section' && topMeta.g === 1 && expanded.width > Math.max(CALENDAR_LAYOUT_CONSTANTS.MONTH_SLOT_WIDTH, topRect.width)) {
        return null;
      }
    }
    const pageSiblingsScan = siblingObstacleRectsOnParent(api.currentPage, childNode.id);
    if (pageSiblingsScan.hasUnknown) return null;
    if (!canResizeSectionWithoutCollision(topRect, childNewSize.width, childNewSize.height, pageSiblingsScan.rects)) {
      return null;
    }
    pendingResizes.push({ section: childNode, size: childNewSize });
  } else {
    return null;
  }

  for (const item of pendingResizes) {
    recordOriginalSectionSize(previousParentSizes, item.section);
    item.section.resizeWithoutConstraints(item.size.width, item.size.height);
  }
  return slots;
}

async function refreshBatchIndex(
  api: PluginAPI,
  session: BatchSession,
  signal: AbortSignal,
  forceOtherPages: boolean,
): Promise<{
  mergedIndex: ManagedPageIndex;
  indexScope: 'document' | 'partial';
  corruptMetaNodes: number;
  failedPages: number;
  truncated: boolean;
}> {
  const isCurrent = () => !signal.aborted && api.currentPage.id === session.pageId;
  if (!isCurrent()) throw new GateError('operation.context');

  const bindingCheck = checkProjectBinding(api.root, session.project);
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
    throw new GateError('batch.project-unbound', '/project');
  }

  let currentPageIndex = indexManagedPage(api.currentPage, session.project.id);
  let currentFrameIds = collectFrameIds(currentPageIndex);

  const pageIds = api.root && Array.isArray(api.root.children) ? api.root.children.map(p => p.id) : [api.currentPage.id];
  const pageIdsChanged =
    pageIds.length !== session.knownPageIds.length ||
    pageIds.some((id, idx) => id !== session.knownPageIds[idx]);
  let frameDisappeared = false;
  for (const fid of session.knownCurrentPageFrameIds) {
    if (!currentFrameIds.has(fid)) {
      frameDisappeared = true;
      break;
    }
  }

  let otherCorrupt = 0;
  let otherTruncated = false;
  let failedPages = 0;
  let stillUnloaded = 0;

  const needOtherScan = forceOtherPages || session.otherPagesDirty || pageIdsChanged || frameDisappeared;
  if (needOtherScan) {
    for (let round = 0; round < 2; round++) {
      const syncOther = scanNonCurrentPagesSync(api, session.project.id);
      if (syncOther.unloadedPages.length === 0) {
        currentPageIndex = indexManagedPage(api.currentPage, session.project.id);
        currentFrameIds = collectFrameIds(currentPageIndex);
        session.otherPagesDocuments = syncOther.documents;
        session.knownPageIds = api.root && Array.isArray(api.root.children) ? api.root.children.map(p => p.id) : [api.currentPage.id];
        session.otherPagesDirty = false;
        otherCorrupt = syncOther.corruptMetaNodes;
        otherTruncated = syncOther.truncated;
        stillUnloaded = 0;
        break;
      }

      let loadedAny = false;
      failedPages = 0;
      for (const page of syncOther.unloadedPages) {
        if (signal.aborted) throw new GateError('operation.context');
        try {
          if (typeof page.loadAsync === 'function') {
            await page.loadAsync();
            loadedAny = true;
          } else {
            failedPages++;
          }
        } catch {
          failedPages++;
        }
        if (!isCurrent()) throw new GateError('operation.context');
      }

      stillUnloaded = syncOther.unloadedPages.length;
      otherCorrupt = syncOther.corruptMetaNodes;
      otherTruncated = syncOther.truncated;
      if (!loadedAny || round === 1) {
        // Re-scan currentPage and whatever non-current pages are now loaded synchronously
        const finalSync = scanNonCurrentPagesSync(api, session.project.id);
        currentPageIndex = indexManagedPage(api.currentPage, session.project.id);
        currentFrameIds = collectFrameIds(currentPageIndex);
        session.otherPagesDocuments = finalSync.documents;
        session.knownPageIds = api.root && Array.isArray(api.root.children) ? api.root.children.map(p => p.id) : [api.currentPage.id];
        session.otherPagesDirty = finalSync.unloadedPages.length > 0;
        otherCorrupt = finalSync.corruptMetaNodes;
        otherTruncated = finalSync.truncated;
        stillUnloaded = finalSync.unloadedPages.length;
        break;
      }
    }
  }

  session.knownCurrentPageFrameIds = currentFrameIds;
  const mergedIndex = mergeManagedIndices(currentPageIndex, session.otherPagesDocuments);
  const corruptMetaNodes = mergedIndex.corruptMetaNodes + otherCorrupt;
  const truncated = currentPageIndex.truncated || otherTruncated || stillUnloaded > 0;
  const indexScope: 'document' | 'partial' =
    !truncated && failedPages === 0 && corruptMetaNodes === 0 ? 'document' : 'partial';

  return { mergedIndex, indexScope, corruptMetaNodes, failedPages, truncated };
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
  status: 'imported' | 'skipped' | 'failed';
  reason?: DocumentActionReason | 'partial-recovery-ambiguous';
  frameCount: number;
  diagnostics: Diagnostic[];
  metrics: Metric[];
}> {
  const docMetrics: Metric[] = [];
  const createdSections: SectionNode[] = [];
  const createdFrames: FrameNode[] = [];
  const previousParentSizes: ParentResizeRecord[] = [];
  const prevBindingRaw = api.root.getPluginData(BATCH_BINDING_KEY);
  const isCurrent = () => !signal.aborted && api.currentPage.id === session.pageId;

  const rollbackCreatedSections = () => {
    for (const frame of createdFrames.reverse()) {
      try {
        if (!frame.removed) frame.remove();
      } catch {
        // Ignore cleanup failure on detached/removed mock or host nodes
      }
    }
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
    try {
      if (api.root.getPluginData(BATCH_BINDING_KEY) !== prevBindingRaw) {
        api.root.setPluginData(BATCH_BINDING_KEY, prevBindingRaw);
      }
    } catch {
      // Ignore
    }
  };

  try {
    if (!isCurrent()) throw new GateError('operation.context');

    const docPath = '/documents/' + docMeta.docIndex;
    const assertCalendarIndexTrusted = (idx: Awaited<ReturnType<typeof refreshBatchIndex>>) => {
      if (session.grouping !== 'calendar') return;
      if (idx.corruptMetaNodes > 0) {
        throw new GateError('batch.identity-ambiguous', docPath, `corrupt=${idx.corruptMetaNodes}`);
      }
      if (idx.indexScope === 'partial') {
        throw new GateError(
          'batch.index-incomplete',
          docPath,
          `failedPages=${idx.failedPages}, truncated=${idx.truncated}`,
        );
      }
      if (hasFingerprintIdentityConflict(idx.mergedIndex, docMeta.documentId, docMeta.contentFingerprint)) {
        throw new GateError('batch.identity-ambiguous', docPath, 'fingerprint-identity-conflict');
      }
    };
    const classifyAgainst = (idx: Awaited<ReturnType<typeof refreshBatchIndex>>) => classifyBatchDocuments(
      [{
        documentId: docMeta.documentId,
        revisionId: docMeta.revisionId,
        contentFingerprint: docMeta.contentFingerprint,
      }],
      idx.mergedIndex,
      session.policy,
    )[0];

    // Pre-plan freshness check across current & cached/changed non-current pages
    const preIndex = await refreshBatchIndex(api, session, signal, false);
    assertCalendarIndexTrusted(preIndex);
    let preDecision = classifyAgainst(preIndex);

    // Never finalize a skip on a possibly stale cache: non-current page edits may not invalidate it.
    if (preDecision.action === 'skip' && session.grouping === 'calendar') {
      const verifiedIndex = await refreshBatchIndex(api, session, signal, true);
      if (!isCurrent()) throw new GateError('operation.context');
      assertCalendarIndexTrusted(verifiedIndex);
      preDecision = classifyAgainst(verifiedIndex);
    }

    if (preDecision.action === 'skip') {
      return {
        status: 'skipped',
        reason: preDecision.reason,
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

    // Final cross-page verification immediately after the last async barrier, before any mutation
    const freshIndex = await refreshBatchIndex(api, session, signal, true);
    if (!isCurrent()) throw new GateError('operation.context');
    assertCalendarIndexTrusted(freshIndex);
    const decision = classifyAgainst(freshIndex);
    if (decision.action === 'skip') {
      return {
        status: 'skipped',
        reason: decision.reason,
        frameCount: 0,
        diagnostics: [{ code: 'batch.duplicate-skipped-at-apply', path: '/documents/' + docMeta.docIndex }],
        metrics: docMetrics,
      };
    }
    const mergedIndex = freshIndex.mergedIndex;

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
          status: 'skipped',
          reason: 'partial-recovery-ambiguous',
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
      createdFrames.push(frame);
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

    // Attempt placing missing slides directly inside intact existing series section if safe & ordered
    let placedInExistingSeries = false;
    if (existingSeriesSection) {
      const slots = tryPlanIntoExistingSeriesSection(
        api,
        session.project.id,
        docMeta,
        existingSeriesSection,
        innerDoc.slides,
        slidesToImport,
        previousParentSizes,
        session.grouping === 'calendar',
      );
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
      const isPartialSeriesComplement = decision.reason === 'incomplete-retry' && innerDoc.slides.length > 1;
      if (isPartialSeriesComplement) {
        docDiagnostics.push({
          code: 'batch.partial-series-complement',
          path: '/documents/' + docMeta.docIndex,
          detail: `${slidesToImport.length}/${innerDoc.slides.length}`,
        });
      }
      const useSeriesWrapper = slidesToImport.length > 1 || isPartialSeriesComplement;
      const seriesLayout = useSeriesWrapper
        ? computeSeriesLayout(slidesToImport.map(({ slide }) => ({ width: slide.width, height: slide.height })))
        : null;
      const itemSize = seriesLayout
        ? { width: seriesLayout.containerWidth, height: seriesLayout.containerHeight }
        : { width: slidesToImport[0].slide.width, height: slidesToImport[0].slide.height };

      const { bucketSection, placementX, placementY } = session.grouping === 'calendar'
        ? allocateItemInCalendarHierarchy(
            api,
            session,
            docMeta,
            itemSize,
            createdSections,
            previousParentSizes,
            docDiagnostics,
          )
        : allocateItemInTargetHierarchy(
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

    if (!isCurrent()) {
      rollbackCreatedSections();
      throw new GateError('operation.context');
    }
    api.commitUndo();
    for (const frame of createdFrames) {
      if (!frame.removed) session.knownCurrentPageFrameIds.add(frame.id);
    }
    writeProjectBinding(api.root, session.project, session.jobId, new Date().toISOString());
    return {
      status: 'imported',
      reason: decision.reason,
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
