import {
  canResizeSectionWithoutCollision,
  computeSeriesLayout,
  rectsIntersect,
  type Rect,
  type Size,
} from './batch-layout.ts';

export const CALENDAR_LAYOUT_CONSTANTS = Object.freeze({
  // Conservative safe canvas bounds inside Figma's finite axis limits (~-130k..+130k,
  // and safely inside historical +-65k rendering comfort bounds for SectionNode).
  CANVAS_MIN_X: -60_000,
  CANVAS_MAX_X: 60_000,
  CANVAS_MIN_Y: -60_000,
  CANVAS_MAX_Y: 60_000,

  // Upper-left starting coordinate with safety margins from canvas edges.
  ORIGIN_X: -50_000,
  ORIGIN_Y: -54_000,

  // Primary monthly column grid.
  // col -1 (Dec prev year): -56800..-50400
  // col 0..11 (Jan..Dec):   -50000..+31200
  // col 12 (Undated):       +31600..+38000
  MONTH_SLOT_WIDTH: 6_400,
  MONTH_GAP_X: 400,
  MONTH_STRIDE_X: 6_800,
  MONTH_BAND_GAP_Y: 400,

  // Container paddings, gaps and minimum sizes.
  MONTH_PAD_X: 80,
  MONTH_TOP_PAD: 96,
  MONTH_BOTTOM_PAD: 80,
  MONTH_MIN_W: 640,
  MONTH_MIN_H: 480,

  WEEK_GAP_Y: 96,
  WEEK_PAD_X: 64,
  WEEK_TOP_PAD: 88,
  WEEK_BOTTOM_PAD: 64,
  WEEK_MIN_W: 480,
  WEEK_MIN_H: 360,

  DAY_GAP_Y: 72,
  DAY_PAD_X: 48,
  DAY_TOP_PAD: 80,
  DAY_BOTTOM_PAD: 48,
  DAY_MIN_W: 360,
  DAY_MIN_H: 260,

  // Cards/series flow left-to-right inside a day section.
  // 6400 - 2 * (80 + 64 + 48) = 6016
  CARD_GAP_X: 64,
  CARD_GAP_Y: 64,
  DAY_MAX_ROW_WIDTH: 6_016,

  // Safety limits.
  COLLISION_CLEARANCE: 64,
  MAX_CONTINUATION_PARTS: 64,
  MAX_SEARCH_STEPS: 512,
  MAX_GROUP_WORK: 20_000,
});

export type CanvasBounds = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};

export const DEFAULT_SAFE_CANVAS_BOUNDS: CanvasBounds = Object.freeze({
  minX: CALENDAR_LAYOUT_CONSTANTS.CANVAS_MIN_X,
  maxX: CALENDAR_LAYOUT_CONSTANTS.CANVAS_MAX_X,
  minY: CALENDAR_LAYOUT_CONSTANTS.CANVAS_MIN_Y,
  maxY: CALENDAR_LAYOUT_CONSTANTS.CANVAS_MAX_Y,
});

export type CalendarDayCandidate = {
  id: string;
  key: string;
  sortKey: string;
  part: number;
  rect: Rect;
  childrenRects: Rect[];
  hasUnknownChildBounds?: boolean;
};

export type CalendarWeekCandidate = {
  id: string;
  key: string;
  sortKey: string;
  part: number;
  rect: Rect;
  childrenRects: Rect[];
  hasUnknownChildBounds?: boolean;
  days: CalendarDayCandidate[];
};

export type CalendarMonthCandidate = {
  id: string;
  key: string;
  year: number | null;
  month: number | null;
  sortKey: string;
  part: number;
  onPrimaryGrid: boolean;
  rect: Rect;
  childrenRects: Rect[];
  hasUnknownChildBounds?: boolean;
  weeks: CalendarWeekCandidate[];
};

export type CalendarUndatedCandidate = {
  id: string;
  part: number;
  onPrimaryGrid: boolean;
  rect: Rect;
  childrenRects: Rect[];
  hasUnknownChildBounds?: boolean;
};

export type CalendarPageSnapshot = {
  allPageRects: Rect[];
  hasUnknownPageObstacles?: boolean;
  months: CalendarMonthCandidate[];
  undatedSections: CalendarUndatedCandidate[];
  anchorYearHint?: number;
  bounds?: CanvasBounds;
};

export type CalendarTargetSpec =
  | {
      undated: true;
      monthKey: string;
      monthLabel: string;
    }
  | {
      undated: false;
      year: number;
      month: number;
      monthKey: string;
      monthLabel: string;
      monthSortKey: string;
      weekKey: string;
      weekLabel: string;
      weekSortKey: string;
      dayKey: string;
      dayLabel: string;
      daySortKey: string;
    };

export type CalendarPlacementPlan =
  | {
      mode: 'append-day';
      monthId: string;
      monthSize: Size;
      weekId: string;
      weekSize: Size;
      dayId: string;
      daySize: Size;
      itemLocalPos: { x: number; y: number };
    }
  | {
      mode: 'new-day-in-week';
      monthId: string;
      monthSize: Size;
      weekId: string;
      weekSize: Size;
      dayPart: number;
      dayLocalRect: Rect;
      itemLocalPos: { x: number; y: number };
      outOfOrder: boolean;
      continuation: boolean;
    }
  | {
      mode: 'new-week-in-month';
      monthId: string;
      monthSize: Size;
      weekPart: number;
      weekLocalRect: Rect;
      dayPart: number;
      dayLocalRect: Rect;
      itemLocalPos: { x: number; y: number };
      outOfOrder: boolean;
      continuation: boolean;
    }
  | {
      mode: 'new-month';
      monthPart: number;
      monthRect: Rect;
      onPrimaryGrid: boolean;
      weekPart: number;
      weekLocalRect: Rect;
      dayPart: number;
      dayLocalRect: Rect;
      itemLocalPos: { x: number; y: number };
      usedFallback: boolean;
      outOfOrder: boolean;
      continuation: boolean;
    }
  | {
      mode: 'append-undated';
      sectionId: string;
      sectionSize: Size;
      itemLocalPos: { x: number; y: number };
    }
  | {
      mode: 'new-undated';
      sectionPart: number;
      sectionRect: Rect;
      onPrimaryGrid: boolean;
      itemLocalPos: { x: number; y: number };
      usedFallback: boolean;
      outOfOrder: boolean;
      continuation: boolean;
    }
  | {
      mode: 'no-space';
      reason: string;
      searchSteps: number;
    };

export function isFinitePositiveSize(size: Size): boolean {
  return Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0;
}

export function isFiniteRect(rect: Rect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

/**
 * Obstacle rects allow zero width or zero height (e.g. vertical/horizontal LINE nodes)
 * while still requiring finite coordinates and non-negative dimensions.
 */
export function isFiniteObstacleRect(rect: Rect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width >= 0 &&
    rect.height >= 0
  );
}

export function isRectWithinSafeCanvas(
  rect: Rect,
  bounds: CanvasBounds = DEFAULT_SAFE_CANVAS_BOUNDS,
): boolean {
  if (!isFiniteRect(rect)) return false;
  return (
    rect.x >= bounds.minX &&
    rect.y >= bounds.minY &&
    rect.x + rect.width <= bounds.maxX &&
    rect.y + rect.height <= bounds.maxY
  );
}

export function formatCalendarSectionName(label: string): string {
  return label;
}

export function remainingDayGroupSizes(
  entries: readonly {
    item?: { reason: string };
    calendar?: { undated: boolean; dayKey: string | null };
    doc: { isSeries: boolean; slides: readonly Size[] };
  }[],
  index: number,
): Size[] | undefined {
  const calendar = entries[index].calendar;
  if (!calendar || calendar.undated || entries[index].item?.reason === 'incomplete-retry') return undefined;
  return entries.slice(index)
    .filter(entry => entry.calendar?.dayKey === calendar.dayKey && entry.item?.reason !== 'incomplete-retry')
    .map(({ doc }) => {
      if (doc.isSeries || doc.slides.length > 1) {
        const layout = computeSeriesLayout(doc.slides);
        return { width: layout.containerWidth, height: layout.containerHeight };
      }
      const { width, height } = doc.slides[0];
      return { width, height };
    });
}

/**
 * Computes required container size preserving its current dimensions while wrapping
 * all local children and an optional extra child rectangle with explicit padding.
 */
function wrapContainerSize(
  current: Size,
  existingChildren: readonly Rect[],
  extraRect: Rect | undefined,
  padX: number,
  padBottom: number,
  minW: number,
  minH: number,
): Size {
  let width = Math.max(minW, current.width);
  let height = Math.max(minH, current.height);
  for (const child of existingChildren) {
    width = Math.max(width, child.x + child.width + padX);
    height = Math.max(height, child.y + child.height + padBottom);
  }
  if (extraRect) {
    width = Math.max(width, extraRect.x + extraRect.width + padX);
    height = Math.max(height, extraRect.y + extraRect.height + padBottom);
  }
  return { width, height };
}

/**
 * Places a card or series inside a day (or undated) container in left-to-right horizontal
 * rows, wrapping cleanly to the next row when exceeding `maxRowWidth`. Never moves existing
 * children (including manually added user nodes).
 */
export function findDayCardSlot(
  existingLocalChildren: readonly Rect[],
  itemSize: Size,
  options: {
    padX?: number;
    topPad?: number;
    bottomPad?: number;
    gapX?: number;
    gapY?: number;
    minW?: number;
    minH?: number;
    maxRowWidth?: number;
    charge?: Charge;
  } = {},
): { localX: number; localY: number; containerWidth: number; containerHeight: number } {
  const C = CALENDAR_LAYOUT_CONSTANTS;
  const charge = options.charge;
  const padX = options.padX ?? C.DAY_PAD_X;
  const topPad = options.topPad ?? C.DAY_TOP_PAD;
  const bottomPad = options.bottomPad ?? C.DAY_BOTTOM_PAD;
  const gapX = options.gapX ?? C.CARD_GAP_X;
  const gapY = options.gapY ?? C.CARD_GAP_Y;
  const minW = options.minW ?? C.DAY_MIN_W;
  const minH = options.minH ?? C.DAY_MIN_H;
  const maxRowWidth = Math.max(itemSize.width, options.maxRowWidth ?? C.DAY_MAX_ROW_WIDTH);

  if (!existingLocalChildren.length) {
    charge?.();
    return {
      localX: padX,
      localY: topPad,
      containerWidth: Math.max(minW, padX * 2 + itemSize.width),
      containerHeight: Math.max(minH, topPad + itemSize.height + bottomPad),
    };
  }

  const candidateYs = new Set<number>([topPad]);
  let maxBottom = 0;
  let maxRight = 0;
  for (const r of existingLocalChildren) {
    charge?.();
    candidateYs.add(Math.max(topPad, Math.round(r.y)));
    candidateYs.add(Math.round(r.y + r.height + gapY));
    if (r.y + r.height > maxBottom) maxBottom = r.y + r.height;
    if (r.x + r.width > maxRight) maxRight = r.x + r.width;
  }
  const sortedYs = [...candidateYs].sort((a, b) => a - b);
  const rowRightLimit = padX + maxRowWidth;
  const clearance = Math.min(gapX, gapY) - 1;

  for (const y of sortedYs) {
    const candidateXs = new Set<number>([padX]);
    for (const r of existingLocalChildren) {
      charge?.();
      if (r.y < y + itemSize.height + gapY && r.y + r.height + gapY > y) {
        candidateXs.add(Math.round(r.x + r.width + gapX));
      }
    }
    const sortedXs = [...candidateXs].sort((a, b) => a - b);
    for (const x of sortedXs) {
      charge?.();
      if (x > padX && x + itemSize.width > rowRightLimit) continue;
      const probe: Rect = { x, y, width: itemSize.width, height: itemSize.height };
      if (!existingLocalChildren.some(child => {
        charge?.();
        return rectsIntersect(probe, child, clearance);
      })) {
        return {
          localX: x,
          localY: y,
          containerWidth: Math.max(minW, maxRight + padX, x + itemSize.width + padX),
          containerHeight: Math.max(minH, maxBottom + bottomPad, y + itemSize.height + bottomPad),
        };
      }
    }
  }

  const fallbackX = padX;
  const fallbackY = Math.max(topPad, Math.round(maxBottom + gapY));
  return {
    localX: fallbackX,
    localY: fallbackY,
    containerWidth: Math.max(minW, maxRight + padX, fallbackX + itemSize.width + padX),
    containerHeight: Math.max(minH, maxBottom + bottomPad, fallbackY + itemSize.height + bottomPad),
  };
}

export function resolveCalendarAnchor(
  months: readonly CalendarMonthCandidate[],
  anchorYearHint: number | undefined,
  fallbackYear: number,
  bounds: CanvasBounds = DEFAULT_SAFE_CANVAS_BOUNDS,
): { year: number; month: number; x: number; y: number } {
  const primaries = months.filter(
    m => m.part === 1 && m.onPrimaryGrid && m.year !== null && m.month !== null && isFiniteRect(m.rect),
  );
  if (primaries.length) {
    primaries.sort((a, b) => (a.year! - b.year!) || (a.month! - b.month!));
    const first = primaries[0];
    return { year: first.year!, month: first.month!, x: first.rect.x, y: first.rect.y };
  }
  const C = CALENDAR_LAYOUT_CONSTANTS;
  let chosenYear = anchorYearHint ?? fallbackYear;
  if (anchorYearHint !== undefined && fallbackYear < anchorYearHint) {
    const projectedX = C.ORIGIN_X + (fallbackYear - anchorYearHint) * 12 * C.MONTH_STRIDE_X;
    if (projectedX < bounds.minX) {
      chosenYear = fallbackYear;
    }
  }
  return {
    year: chosenYear,
    month: 1,
    x: C.ORIGIN_X,
    y: C.ORIGIN_Y,
  };
}

function bandOverlapsY(a: Rect, y: number, height: number): boolean {
  return a.y < y + height && a.y + a.height > y;
}

function monthBandBounds(
  months: readonly CalendarMonthCandidate[],
  targetSortKey: string,
  bandY: number,
  bandHeight: number,
  gapX: number,
): { minX: number; maxX: number } {
  let minX = Number.NEGATIVE_INFINITY;
  let maxX = Number.POSITIVE_INFINITY;
  for (const m of months) {
    if (!isFiniteObstacleRect(m.rect) || !bandOverlapsY(m.rect, bandY, bandHeight)) continue;
    if (m.sortKey < targetSortKey) {
      const rightEdge = Math.ceil(m.rect.x + m.rect.width + gapX);
      if (rightEdge > minX) minX = rightEdge;
    } else if (m.sortKey > targetSortKey) {
      const leftEdge = Math.floor(m.rect.x - gapX);
      if (leftEdge < maxX) maxX = leftEdge;
    }
  }
  return { minX, maxX };
}

function respectsMonthBandOrder(
  candidate: Rect,
  months: readonly CalendarMonthCandidate[],
  targetSortKey: string,
): boolean {
  for (const m of months) {
    if (!isFiniteObstacleRect(m.rect) || !bandOverlapsY(m.rect, candidate.y, candidate.height)) continue;
    if (m.sortKey < targetSortKey && m.rect.x + m.rect.width > candidate.x) return false;
    if (m.sortKey > targetSortKey && candidate.x + candidate.width > m.rect.x) return false;
  }
  return true;
}

/**
 * Bounded deterministic search for a free rectangle on the page strictly inside `bounds`.
 */
export function findSafePageRect(
  allPageRects: readonly Rect[],
  desiredSize: Size,
  options: {
    preferredX: number;
    preferredY: number;
    preferBelowExisting?: boolean;
    bounds?: CanvasBounds;
    clearance?: number;
    maxSteps?: number;
    chronologyMonths?: readonly CalendarMonthCandidate[];
    targetSortKey?: string;
    preferSameBandChronology?: boolean;
    charge?: Charge;
  },
): { rect: Rect | null; steps: number } {
  const C = CALENDAR_LAYOUT_CONSTANTS;
  const bounds = options.bounds ?? DEFAULT_SAFE_CANVAS_BOUNDS;
  const clearance = options.clearance ?? C.COLLISION_CLEARANCE;
  const maxSteps = options.maxSteps ?? C.MAX_SEARCH_STEPS;
  const charge = options.charge;
  const chronoMonths = options.chronologyMonths;
  const targetSortKey = options.targetSortKey;

  if (!isFinitePositiveSize(desiredSize)) {
    return { rect: null, steps: 0 };
  }
  if (
    desiredSize.width > bounds.maxX - bounds.minX ||
    desiredSize.height > bounds.maxY - bounds.minY
  ) {
    return { rect: null, steps: 0 };
  }

  let steps = 0;
  const seen = new Set<string>();
  const tryCandidate = (rawX: number, rawY: number, enforceOrder: boolean): Rect | null => {
    if (steps >= maxSteps) return null;
    const x = Math.round(rawX);
    const y = Math.round(rawY);
    const key = `${x},${y}`;
    if (seen.has(key)) return null;
    seen.add(key);
    steps++;
    const candidate: Rect = { x, y, width: desiredSize.width, height: desiredSize.height };
    if (!isRectWithinSafeCanvas(candidate, bounds)) return null;
    if (enforceOrder) charge?.(chronoMonths?.length ?? 0);
    if (enforceOrder && chronoMonths && targetSortKey && !respectsMonthBandOrder(candidate, chronoMonths, targetSortKey)) {
      return null;
    }
    for (const obstacle of allPageRects) {
      charge?.();
      if (isFiniteObstacleRect(obstacle) && rectsIntersect(candidate, obstacle, clearance)) {
        return null;
      }
    }
    return candidate;
  };

  charge?.(3 * allPageRects.length);
  // Compute deterministic Y bands
  const maxBottom = allPageRects.reduce(
    (m, r) => (isFiniteObstacleRect(r) ? Math.max(m, r.y + r.height) : m),
    bounds.minY,
  );
  const bandStepY = Math.max(C.MONTH_BAND_GAP_Y, Math.ceil(desiredSize.height + C.MONTH_BAND_GAP_Y));
  const belowStartY = allPageRects.length
    ? Math.ceil(maxBottom + C.MONTH_BAND_GAP_Y)
    : options.preferredY;

  const candidateYs: number[] = [];
  if (options.preferBelowExisting) {
    candidateYs.push(belowStartY, options.preferredY);
  } else {
    candidateYs.push(options.preferredY, belowStartY);
  }

  // Add Y bands immediately below each existing obstacle (sorted top-to-bottom)
  const obstacleBottoms = allPageRects
    .filter(isFiniteObstacleRect)
    .map(r => Math.ceil(r.y + r.height + C.MONTH_BAND_GAP_Y))
    .sort((a, b) => a - b);
  for (const by of obstacleBottoms) {
    if (by >= bounds.minY && by + desiredSize.height <= bounds.maxY) {
      candidateYs.push(by);
    }
  }

  // Add regular fallback rows extending downward from belowStartY
  for (let row = 1; row <= 16; row++) {
    const ry = belowStartY + row * bandStepY;
    if (ry + desiredSize.height <= bounds.maxY) candidateYs.push(ry);
  }

  // Also allow upper rows if below is congested
  for (let row = 1; row <= 4; row++) {
    const ry = C.ORIGIN_Y + row * bandStepY;
    if (ry >= bounds.minY && ry + desiredSize.height <= bounds.maxY) candidateYs.push(ry);
  }

  const uniqueYs = [...new Set(candidateYs)];
  const stepX = Math.max(C.MONTH_STRIDE_X, Math.ceil(desiredSize.width + C.MONTH_GAP_X));

  const searchPass = (enforceOrder: boolean): Rect | null => {
    for (const y of uniqueYs) {
      if (steps >= maxSteps) break;
      charge?.(1 + allPageRects.length + (enforceOrder ? chronoMonths?.length ?? 0 : 0));
      const bandLimits = enforceOrder && chronoMonths && targetSortKey
        ? monthBandBounds(chronoMonths, targetSortKey, y, desiredSize.height, C.MONTH_GAP_X)
        : null;
      const primaryXs: number[] = [];
      if (bandLimits && Number.isFinite(bandLimits.minX)) {
        primaryXs.push(bandLimits.minX);
      }
      primaryXs.push(options.preferredX, C.ORIGIN_X);
      for (let k = 1; k <= 12; k++) {
        primaryXs.push(options.preferredX + k * stepX);
        if (!bandLimits || !Number.isFinite(bandLimits.minX)) {
          primaryXs.push(options.preferredX - k * stepX);
        }
        primaryXs.push(C.ORIGIN_X + k * C.MONTH_STRIDE_X);
      }
      for (const r of allPageRects) {
        if (isFiniteObstacleRect(r)) {
          primaryXs.push(Math.ceil(r.x + r.width + C.COLLISION_CLEARANCE + 1));
        }
      }
      for (const x of primaryXs) {
        charge?.();
        if (steps >= maxSteps) break;
        if (bandLimits) {
          if (x < bandLimits.minX || x + desiredSize.width > bandLimits.maxX) continue;
        }
        const found = tryCandidate(x, y, enforceOrder);
        if (found) return found;
      }
    }
    return null;
  };

  if (chronoMonths && targetSortKey) {
    const ordered = searchPass(true);
    if (ordered) return { rect: ordered, steps };
  }
  const anySafe = searchPass(false);
  return { rect: anySafe, steps };
}

function excludeRectById(rects: readonly Rect[], id: string): Rect[] {
  return rects.filter(r => r.id !== id);
}

/**
 * Computes a vertical local placement inside a container (`Week` for `Day`, or `Month` for `Week`).
 * Prefers chronological order by searching for an existing free gap strictly above the earliest
 * later sibling without moving any existing node. Otherwise falls back below all siblings.
 */
function findOrderedVerticalSlot(
  existingSiblings: readonly { rect: Rect; sortKey: string }[],
  allChildrenRects: readonly Rect[],
  targetSortKey: string,
  desiredSize: Size,
  padX: number,
  topPad: number,
  gapY: number,
  clearance: number,
  charge?: Charge,
): { rect: Rect; outOfOrder: boolean } {
  charge?.(3 * existingSiblings.length);
  const earlierSiblings = existingSiblings.filter(s => s.sortKey < targetSortKey);
  const laterSiblings = existingSiblings
    .filter(s => s.sortKey > targetSortKey)
    .sort((a, b) => a.rect.y - b.rect.y);

  const collides = (probe: Rect) => {
    charge?.();
    return allChildrenRects.some(child => {
      charge?.();
      return isFiniteObstacleRect(child) && rectsIntersect(probe, child, clearance);
    });
  };

  const minOrderedY = earlierSiblings.length > 0
    ? Math.max(topPad, Math.ceil(Math.max(...earlierSiblings.map(s => s.rect.y + s.rect.height)) + gapY))
    : topPad;

  if (laterSiblings.length > 0) {
    const earliestLaterY = laterSiblings[0].rect.y;
    if (minOrderedY + desiredSize.height + gapY <= earliestLaterY) {
      const candidateYs: number[] = [minOrderedY];
      for (const child of allChildrenRects) {
        charge?.();
        if (isFiniteObstacleRect(child)) {
          const yBelow = Math.ceil(child.y + child.height + gapY);
          if (yBelow >= minOrderedY && yBelow + desiredSize.height + gapY <= earliestLaterY) {
            candidateYs.push(yBelow);
          }
        }
      }
      candidateYs.sort((a, b) => a - b);
      for (const y of candidateYs) {
        if (y < minOrderedY || y + desiredSize.height + gapY > earliestLaterY) continue;
        const probe: Rect = { x: padX, y, width: desiredSize.width, height: desiredSize.height };
        if (!collides(probe)) {
          return { rect: probe, outOfOrder: false };
        }
      }
    }
  }

  // Place cleanly below all existing children
  let maxBottom = 0;
  for (const child of allChildrenRects) {
    charge?.();
    if (isFiniteObstacleRect(child) && child.y + child.height > maxBottom) {
      maxBottom = child.y + child.height;
    }
  }
  const y = allChildrenRects.length ? Math.ceil(Math.max(topPad, maxBottom + gapY)) : topPad;
  const probe: Rect = { x: padX, y, width: desiredSize.width, height: desiredSize.height };
  if (!collides(probe)) {
    return { rect: probe, outOfOrder: laterSiblings.length > 0 };
  }

  // Fallback with guaranteed clearance below the lowest blocker
  let safeY = probe.y;
  for (let i = 0; i < 64; i++) {
    let nextBottom: number | null = null;
    const p: Rect = { x: padX, y: safeY, width: desiredSize.width, height: desiredSize.height };
    for (const child of allChildrenRects) {
      charge?.();
      if (isFiniteObstacleRect(child) && rectsIntersect(p, child, clearance)) {
        const b = Math.ceil(child.y + child.height + Math.max(gapY, clearance + 1));
        if (nextBottom === null || b > nextBottom) nextBottom = b;
      }
    }
    if (nextBottom === null) break;
    safeY = nextBottom;
  }
  return {
    rect: { x: padX, y: safeY, width: desiredSize.width, height: desiredSize.height },
    outOfOrder: laterSiblings.length > 0,
  };
}

type Charge = (units?: number) => void;

export type CalendarLookaheadStats = { work: number; exhausted: boolean };

function validGroup(group: readonly Size[], item: Size, bounds: CanvasBounds): boolean {
  if (!Array.isArray(group) || group.length < 2 || group.length > 200) return false;
  const maxWidth = bounds.maxX - bounds.minX;
  const maxHeight = bounds.maxY - bounds.minY;
  const fits = (size: Size) => {
    if (!size || !isFinitePositiveSize(size)) return false;
    const { month } = newContainers({
      width: size.width + 2 * CALENDAR_LAYOUT_CONSTANTS.DAY_PAD_X,
      height: size.height + CALENDAR_LAYOUT_CONSTANTS.DAY_TOP_PAD + CALENDAR_LAYOUT_CONSTANTS.DAY_BOTTOM_PAD,
    });
    return month.width <= maxWidth && month.height <= maxHeight;
  };
  if (!fits(item)) return false;
  for (const size of group) if (!fits(size)) return false;
  return true;
}

// Growth is monotone. Reject an impossible prefix before copying children or
// searching any more slots. Only the decoded first item is actually committed.
function planDay(
  children: readonly Rect[], item: Size, group: readonly Size[] | undefined,
  charge: Charge | undefined, fits: (size: Size) => boolean,
) {
  const first = findDayCardSlot(children, item, { charge });
  const current = { width: first.containerWidth, height: first.containerHeight };
  if (!fits(current)) return null;
  let last = first;
  if (group) {
    charge?.(children.length);
    const rects = [...children];
    for (let i = 1; i < group.length; i++) {
      const { width, height } = i === 1 ? item : group[i - 1];
      rects.push({ x: last.localX, y: last.localY, width, height });
      last = findDayCardSlot(rects, group[i], { charge });
      if (!fits({ width: last.containerWidth, height: last.containerHeight })) return null;
    }
  }
  return {
    position: { x: first.localX, y: first.localY },
    current,
    required: { width: last.containerWidth, height: last.containerHeight },
  };
}

function weekSize(current: Size, siblings: readonly Rect[], day: Rect): Size {
  const c = CALENDAR_LAYOUT_CONSTANTS;
  return wrapContainerSize(current, siblings, day, c.WEEK_PAD_X, c.WEEK_BOTTOM_PAD, c.WEEK_MIN_W, c.WEEK_MIN_H);
}

function monthSize(current: Size, siblings: readonly Rect[], week: Rect): Size {
  const c = CALENDAR_LAYOUT_CONSTANTS;
  return wrapContainerSize(current, siblings, week, c.MONTH_PAD_X, c.MONTH_BOTTOM_PAD, c.MONTH_MIN_W, c.MONTH_MIN_H);
}

function newContainers(day: Size) {
  const c = CALENDAR_LAYOUT_CONSTANTS;
  const empty = { width: 0, height: 0 };
  const dayRect = { x: c.WEEK_PAD_X, y: c.WEEK_TOP_PAD, ...day };
  const weekRect = { x: c.MONTH_PAD_X, y: c.MONTH_TOP_PAD, ...weekSize(empty, [], dayRect) };
  return { dayRect, weekRect, month: monthSize(empty, [], weekRect) };
}

/**
 * Pure deterministic planner for C8.1 calendar layout (`Month -> Week -> Day -> item`,
 * or `Без даты` on the same page). Evaluates all ancestor bounds, sibling collisions,
 * and safe canvas boundaries BEFORE any Figma API mutation.
 */
export function planCalendarPlacement(
  snapshot: CalendarPageSnapshot,
  target: CalendarTargetSpec,
  itemSize: Size,
  dayGroupSizes?: readonly Size[],
  stats?: CalendarLookaheadStats,
): CalendarPlacementPlan {
  const meter = stats ?? { work: 0, exhausted: false };
  meter.work = 0;
  meter.exhausted = false;
  if (!target.undated && dayGroupSizes &&
      validGroup(dayGroupSizes, itemSize, snapshot.bounds ?? DEFAULT_SAFE_CANVAS_BOUNDS)) {
    // One shared budget for all candidates. Reserve whole scans up front,
    // charge slot probes and intersection tests individually. Unwind only
    // this speculative pass on exhaustion, never mask planner errors.
    const limit = CALENDAR_LAYOUT_CONSTANTS.MAX_GROUP_WORK;
    const exhausted = new Error('Calendar lookahead budget exhausted');
    const charge: Charge = (units = 1) => {
      if (meter.work + units > limit) {
        meter.exhausted = true;
        throw exhausted;
      }
      meter.work += units;
    };
    try {
      const plan = tryPlacement(snapshot, target, itemSize, dayGroupSizes, charge);
      if (plan.mode !== 'no-space') return plan;
    } catch (error) {
      if (error !== exhausted) throw error;
    }
  }
  return tryPlacement(snapshot, target, itemSize);
}

function tryPlacement(
  snapshot: CalendarPageSnapshot,
  target: CalendarTargetSpec,
  itemSize: Size,
  group?: readonly Size[],
  charge?: Charge,
): CalendarPlacementPlan {
  const C = CALENDAR_LAYOUT_CONSTANTS;
  const bounds = snapshot.bounds ?? DEFAULT_SAFE_CANVAS_BOUNDS;
  const clearance = C.COLLISION_CLEARANCE;

  if (!isFinitePositiveSize(itemSize)) {
    return { mode: 'no-space', reason: 'Некорректные размеры элемента (NaN/Infinity/<=0).', searchSteps: 0 };
  }

  if (snapshot.hasUnknownPageObstacles) {
    return {
      mode: 'no-space',
      reason: 'На текущей странице обнаружен объект с неизвестными границами; размещение остановлено для защиты от наложений.',
      searchSteps: 0,
    };
  }

  // Undated section directly on the manually selected page
  if (target.undated) {
    const existing = [...snapshot.undatedSections].sort((a, b) => a.part - b.part);
    const maxPart = existing.reduce((m, s) => Math.max(m, s.part), 0);

    for (const sec of [...existing].reverse()) {
      if (sec.hasUnknownChildBounds) continue;
      const slot = findDayCardSlot(sec.childrenRects, itemSize, {
        padX: C.MONTH_PAD_X,
        topPad: C.MONTH_TOP_PAD,
        bottomPad: C.MONTH_BOTTOM_PAD,
        minW: C.MONTH_MIN_W,
        minH: C.MONTH_MIN_H,
        maxRowWidth: C.MONTH_SLOT_WIDTH - C.MONTH_PAD_X * 2,
      });
      const newW = Math.max(sec.rect.width, slot.containerWidth);
      const newH = Math.max(sec.rect.height, slot.containerHeight);
      if (sec.onPrimaryGrid && newW > Math.max(C.MONTH_SLOT_WIDTH, sec.rect.width)) continue;
      const expanded: Rect = { x: sec.rect.x, y: sec.rect.y, width: newW, height: newH };
      if (!isRectWithinSafeCanvas(expanded, bounds)) continue;
      const siblings = excludeRectById(snapshot.allPageRects, sec.id);
      if (!canResizeSectionWithoutCollision(sec.rect, newW, newH, siblings, clearance)) continue;
      return {
        mode: 'append-undated',
        sectionId: sec.id,
        sectionSize: { width: newW, height: newH },
        itemLocalPos: { x: slot.localX, y: slot.localY },
      };
    }

    const nextPart = maxPart + 1;
    if (nextPart > C.MAX_CONTINUATION_PARTS) {
      return { mode: 'no-space', reason: `Превышен лимит секций продолжения (${C.MAX_CONTINUATION_PARTS}) для «Без даты».`, searchSteps: 0 };
    }
    const desiredSize: Size = {
      width: Math.max(C.MONTH_MIN_W, C.MONTH_PAD_X * 2 + itemSize.width),
      height: Math.max(C.MONTH_MIN_H, C.MONTH_TOP_PAD + itemSize.height + C.MONTH_BOTTOM_PAD),
    };
    const anchor = resolveCalendarAnchor(snapshot.months, snapshot.anchorYearHint, new Date().getUTCFullYear(), bounds);
    const preferredX = anchor.x + (13 - anchor.month) * C.MONTH_STRIDE_X;
    const preferredY = anchor.y;
    const canTryPrimary = nextPart === 1 && desiredSize.width <= C.MONTH_SLOT_WIDTH;

    if (canTryPrimary) {
      const candidate: Rect = { x: preferredX, y: preferredY, width: desiredSize.width, height: desiredSize.height };
      if (
        isRectWithinSafeCanvas(candidate, bounds) &&
        !snapshot.allPageRects.some(obs => isFiniteObstacleRect(obs) && rectsIntersect(candidate, obs, clearance))
      ) {
        return {
          mode: 'new-undated',
          sectionPart: nextPart,
          sectionRect: candidate,
          onPrimaryGrid: true,
          itemLocalPos: { x: C.MONTH_PAD_X, y: C.MONTH_TOP_PAD },
          usedFallback: false,
          outOfOrder: false,
          continuation: false,
        };
      }
    }

    const search = findSafePageRect(snapshot.allPageRects, desiredSize, {
      preferredX,
      preferredY,
      preferBelowExisting: !canTryPrimary,
      bounds,
      clearance,
    });
    if (!search.rect) {
      return {
        mode: 'no-space',
        reason: 'На текущей странице недостаточно безопасного места для секции «Без даты».',
        searchSteps: search.steps,
      };
    }
    return {
      mode: 'new-undated',
      sectionPart: nextPart,
      sectionRect: search.rect,
      onPrimaryGrid: false,
      itemLocalPos: { x: C.MONTH_PAD_X, y: C.MONTH_TOP_PAD },
      usedFallback: true,
      outOfOrder: nextPart === 1,
      continuation: nextPart > 1,
    };
  }

  // Dated hierarchy: Month -> Week -> Day -> item
  charge?.(snapshot.months.length);
  const matchingMonths = snapshot.months
    .filter(m => m.key === target.monthKey)
    .sort((a, b) => a.part - b.part);

  let maxMonthPart = 0;
  let maxWeekPart = 0;
  let maxDayPart = 0;
  for (const m of matchingMonths) {
    if (m.part > maxMonthPart) maxMonthPart = m.part;
    charge?.(m.weeks.length);
    for (const w of m.weeks) {
      charge?.(w.days.length);
      if (w.key === target.weekKey && w.part > maxWeekPart) maxWeekPart = w.part;
      for (const d of w.days) {
        if (d.key === target.dayKey && d.part > maxDayPart) maxDayPart = d.part;
      }
    }
  }

  // Reserve a full traversal even if the collision helper short-circuits.
  const scan = (rects: readonly Rect[]) => {
    charge?.(rects.length);
    return rects;
  };
  const checkMonthGrowth = (m: CalendarMonthCandidate, newW: number, newH: number): boolean => {
    if (m.onPrimaryGrid && newW > Math.max(C.MONTH_SLOT_WIDTH, m.rect.width)) return false;
    const expanded: Rect = { x: m.rect.x, y: m.rect.y, width: newW, height: newH };
    if (!isRectWithinSafeCanvas(expanded, bounds)) return false;
    const siblings = excludeRectById(scan(snapshot.allPageRects), m.id);
    return canResizeSectionWithoutCollision(m.rect, newW, newH, scan(siblings), clearance);
  };

  // 1. Try appending into an existing matching Day section
  for (const m of [...matchingMonths].reverse()) {
    if (m.hasUnknownChildBounds) continue;
    charge?.(m.weeks.length);
    const matchingWeeks = m.weeks.filter(w => w.key === target.weekKey).sort((a, b) => b.part - a.part);
    for (const w of matchingWeeks) {
      if (w.hasUnknownChildBounds) continue;
      const weekSiblings = excludeRectById(scan(m.childrenRects), w.id);
      charge?.(w.days.length);
      const matchingDays = w.days.filter(d => d.key === target.dayKey).sort((a, b) => b.part - a.part);
      for (const d of matchingDays) {
        if (d.hasUnknownChildBounds) continue;
        const daySiblings = excludeRectById(scan(w.childrenRects), d.id);
        const growDay = (size: Size) => ({
          width: Math.max(d.rect.width, size.width),
          height: Math.max(d.rect.height, size.height),
        });
        const slot = planDay(d.childrenRects, itemSize, group, charge, size => {
          const fullDay = growDay(size);
          if (!canResizeSectionWithoutCollision(d.rect, fullDay.width, fullDay.height, scan(daySiblings), clearance)) return false;
          const fullWeek = weekSize(w.rect, scan(daySiblings), { ...d.rect, ...fullDay });
          if (!canResizeSectionWithoutCollision(w.rect, fullWeek.width, fullWeek.height, scan(weekSiblings), clearance)) return false;
          const fullMonth = monthSize(m.rect, scan(weekSiblings), { ...w.rect, ...fullWeek });
          return checkMonthGrowth(m, fullMonth.width, fullMonth.height);
        });
        if (!slot) continue;
        const daySize = growDay(slot.current);
        const newWeekSize = weekSize(w.rect, scan(daySiblings), { ...d.rect, ...daySize });
        return {
          mode: 'append-day',
          monthId: m.id,
          monthSize: monthSize(m.rect, scan(weekSiblings), { ...w.rect, ...newWeekSize }),
          weekId: w.id,
          weekSize: newWeekSize,
          dayId: d.id,
          daySize,
          itemLocalPos: slot.position,
        };
      }
    }
  }

  // Only simulate an empty day after exhausting existing days.
  const day = planDay([], itemSize, group, charge, size => {
    const { month } = newContainers(size);
    return month.width <= bounds.maxX - bounds.minX && month.height <= bounds.maxY - bounds.minY;
  });
  if (!day) {
    return {
      mode: 'no-space',
      reason: 'Размер карточки или серии превышает безопасную область холста Figma.',
      searchSteps: 0,
    };
  }

  const current = newContainers(day.current);
  const required = newContainers(day.required);
  const { width: minMonthW, height: minMonthH } = required.month;

  // 2. Try creating a new Day section inside an existing matching Week
  const nextDayPart = maxDayPart + 1;
  if (nextDayPart <= C.MAX_CONTINUATION_PARTS) {
    for (const m of [...matchingMonths].reverse()) {
      if (m.hasUnknownChildBounds) continue;
      charge?.(m.weeks.length);
      const matchingWeeks = m.weeks.filter(w => w.key === target.weekKey).sort((a, b) => b.part - a.part);
      for (const w of matchingWeeks) {
        if (w.hasUnknownChildBounds) continue;
        const weekSiblings = excludeRectById(scan(m.childrenRects), w.id);
        charge?.(w.days.length);
        const slot = findOrderedVerticalSlot(
          w.days.map(d => ({ rect: d.rect, sortKey: d.sortKey })),
          w.childrenRects,
          target.daySortKey,
          day.required,
          C.WEEK_PAD_X,
          C.WEEK_TOP_PAD,
          C.DAY_GAP_Y,
          clearance,
          charge,
        );
        const fullWeek = weekSize(w.rect, scan(w.childrenRects), slot.rect);
        if (!canResizeSectionWithoutCollision(w.rect, fullWeek.width, fullWeek.height, scan(weekSiblings), clearance)) continue;
        const fullMonth = monthSize(m.rect, scan(weekSiblings), { ...w.rect, ...fullWeek });
        if (!checkMonthGrowth(m, fullMonth.width, fullMonth.height)) continue;

        const dayLocalRect = { ...slot.rect, ...day.current };
        const newWeekSize = weekSize(w.rect, scan(w.childrenRects), dayLocalRect);
        return {
          mode: 'new-day-in-week',
          monthId: m.id,
          monthSize: monthSize(m.rect, scan(weekSiblings), { ...w.rect, ...newWeekSize }),
          weekId: w.id,
          weekSize: newWeekSize,
          dayPart: nextDayPart,
          dayLocalRect,
          itemLocalPos: { x: C.DAY_PAD_X, y: C.DAY_TOP_PAD },
          outOfOrder: slot.outOfOrder,
          continuation: nextDayPart > 1,
        };
      }
    }
  }

  // 3. Try creating a new Week (+ Day) inside an existing matching Month
  const nextWeekPart = maxWeekPart + 1;
  if (nextWeekPart <= C.MAX_CONTINUATION_PARTS && nextDayPart <= C.MAX_CONTINUATION_PARTS) {
    for (const m of [...matchingMonths].reverse()) {
      if (m.hasUnknownChildBounds) continue;
      charge?.(m.weeks.length);
      const slot = findOrderedVerticalSlot(
        m.weeks.map(w => ({ rect: w.rect, sortKey: w.sortKey })),
        m.childrenRects,
        target.weekSortKey,
        required.weekRect,
        C.MONTH_PAD_X,
        C.MONTH_TOP_PAD,
        C.WEEK_GAP_Y,
        clearance,
        charge,
      );
      const fullMonth = monthSize(m.rect, scan(m.childrenRects), slot.rect);
      if (!checkMonthGrowth(m, fullMonth.width, fullMonth.height)) continue;
      const weekLocalRect = { ...current.weekRect, x: slot.rect.x, y: slot.rect.y };

      return {
        mode: 'new-week-in-month',
        monthId: m.id,
        monthSize: monthSize(m.rect, scan(m.childrenRects), weekLocalRect),
        weekPart: nextWeekPart,
        weekLocalRect,
        dayPart: nextDayPart,
        dayLocalRect: current.dayRect,
        itemLocalPos: { x: C.DAY_PAD_X, y: C.DAY_TOP_PAD },
        outOfOrder: slot.outOfOrder,
        continuation: nextWeekPart > 1,
      };
    }
  }

  // 4. Create a new Month (+ Week + Day) on the manually selected page
  const nextMonthPart = maxMonthPart + 1;
  if (
    nextMonthPart > C.MAX_CONTINUATION_PARTS ||
    nextWeekPart > C.MAX_CONTINUATION_PARTS ||
    nextDayPart > C.MAX_CONTINUATION_PARTS
  ) {
    return {
      mode: 'no-space',
      reason: `Превышен лимит секций продолжения (${C.MAX_CONTINUATION_PARTS}) для периода «${target.monthLabel}».`,
      searchSteps: 0,
    };
  }

  charge?.(snapshot.months.length);
  const anchor = resolveCalendarAnchor(snapshot.months, snapshot.anchorYearHint, target.year, bounds);
  const monthDelta = (target.year - anchor.year) * 12 + (target.month - anchor.month);
  const preferredX = anchor.x + monthDelta * C.MONTH_STRIDE_X;
  const preferredY = anchor.y;
  const canTryPrimary = nextMonthPart === 1 && minMonthW <= C.MONTH_SLOT_WIDTH;

  const { weekRect: weekLocalRect, dayRect: dayLocalRect } = current;
  const itemLocalPos = { x: C.DAY_PAD_X, y: C.DAY_TOP_PAD };

  if (canTryPrimary) {
    charge?.(1 + snapshot.months.length + snapshot.allPageRects.length);
    const candidate: Rect = { x: preferredX, y: preferredY, width: minMonthW, height: minMonthH };
    if (
      isRectWithinSafeCanvas(candidate, bounds) &&
      respectsMonthBandOrder(candidate, snapshot.months, target.monthSortKey) &&
      !snapshot.allPageRects.some(obs => isFiniteObstacleRect(obs) && rectsIntersect(candidate, obs, clearance))
    ) {
      return {
        mode: 'new-month',
        monthPart: nextMonthPart,
        monthRect: { ...candidate, ...current.month },
        onPrimaryGrid: true,
        weekPart: nextWeekPart,
        weekLocalRect,
        dayPart: nextDayPart,
        dayLocalRect,
        itemLocalPos,
        usedFallback: false,
        outOfOrder: false,
        continuation: false,
      };
    }
  }

  const search = findSafePageRect(snapshot.allPageRects, { width: minMonthW, height: minMonthH }, {
    preferredX,
    preferredY,
    preferBelowExisting: !canTryPrimary,
    bounds,
    clearance,
    charge,
    chronologyMonths: nextMonthPart === 1 ? snapshot.months : undefined,
    targetSortKey: nextMonthPart === 1 ? target.monthSortKey : undefined,
  });
  if (!search.rect) {
    return {
      mode: 'no-space',
      reason: `На текущей странице недостаточно безопасного места для периода «${target.monthLabel}».`,
      searchSteps: search.steps,
    };
  }

  return {
    mode: 'new-month',
    monthPart: nextMonthPart,
    monthRect: { ...search.rect, ...current.month },
    onPrimaryGrid: false,
    weekPart: nextWeekPart,
    weekLocalRect,
    dayPart: nextDayPart,
    dayLocalRect,
    itemLocalPos,
    usedFallback: true,
    outOfOrder: nextMonthPart === 1,
    continuation: nextMonthPart > 1,
  };
}
