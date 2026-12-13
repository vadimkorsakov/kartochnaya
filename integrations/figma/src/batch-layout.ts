export type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
  id?: string;
};

export type Size = {
  width: number;
  height: number;
};

export const LAYOUT_CONSTANTS = Object.freeze({
  SECTION_PAD: 64,
  SECTION_TOP_PAD: 88,
  SECTION_GAP_X: 160,
  SECTION_GAP_Y: 200,
  ITEM_GAP_X: 80,
  ITEM_GAP_Y: 96,
  SERIES_PAD: 40,
  SERIES_SLIDE_GAP: 32,
  MAX_ROW_WIDTH: 4200,
  COLLISION_CLEARANCE: 64,
  DEFAULT_SECTION_MIN_W: 400,
  DEFAULT_SECTION_MIN_H: 300,
});

export function rectsIntersect(a: Rect, b: Rect, clearance = 0): boolean {
  return !(
    a.x + a.width + clearance <= b.x ||
    b.x + b.width + clearance <= a.x ||
    a.y + a.height + clearance <= b.y ||
    b.y + b.height + clearance <= a.y
  );
}

export function computeSeriesLayout(slides: readonly Size[]): {
  containerWidth: number;
  containerHeight: number;
  slidePositions: { x: number; y: number }[];
} {
  const { SERIES_PAD, SERIES_SLIDE_GAP } = LAYOUT_CONSTANTS;
  let x = SERIES_PAD;
  let maxHeight = 0;
  const slidePositions: { x: number; y: number }[] = [];

  for (const slide of slides) {
    slidePositions.push({ x, y: SERIES_PAD });
    x += slide.width + SERIES_SLIDE_GAP;
    if (slide.height > maxHeight) maxHeight = slide.height;
  }

  const containerWidth = Math.max(
    SERIES_PAD * 2 + 100,
    slides.length ? x - SERIES_SLIDE_GAP + SERIES_PAD : SERIES_PAD * 2,
  );
  const containerHeight = Math.max(SERIES_PAD * 2 + 100, maxHeight + SERIES_PAD * 2);
  return { containerWidth, containerHeight, slidePositions };
}

export function computeSafeOrigin(existingRects: readonly Rect[]): { x: number; y: number } {
  if (!existingRects.length) return { x: 0, y: 0 };
  let maxBottom = 0;
  let minX = existingRects[0].x;
  for (const r of existingRects) {
    if (r.y + r.height > maxBottom) maxBottom = r.y + r.height;
    if (r.x < minX) minX = r.x;
  }
  return { x: Math.max(0, minX), y: Math.ceil(maxBottom + LAYOUT_CONSTANTS.SECTION_GAP_Y) };
}

export function canResizeSectionWithoutCollision(
  sectionRect: Rect,
  newWidth: number,
  newHeight: number,
  siblingRects: readonly Rect[],
  clearance = LAYOUT_CONSTANTS.COLLISION_CLEARANCE,
): boolean {
  const expanded: Rect = {
    x: sectionRect.x,
    y: sectionRect.y,
    width: Math.max(sectionRect.width, newWidth),
    height: Math.max(sectionRect.height, newHeight),
  };
  for (const sibling of siblingRects) {
    if (rectsIntersect(expanded, sibling, clearance)) return false;
  }
  return true;
}

export function computeWrappedSectionSize(
  currentSize: Size,
  localChildren: readonly Rect[],
  extraRect?: Rect,
  padding: number = LAYOUT_CONSTANTS.SECTION_PAD,
): Size {
  let width = currentSize.width;
  let height = currentSize.height;
  for (const child of localChildren) {
    width = Math.max(width, child.x + child.width + padding);
    height = Math.max(height, child.y + child.height + padding);
  }
  if (extraRect) {
    width = Math.max(width, extraRect.x + extraRect.width + padding);
    height = Math.max(height, extraRect.y + extraRect.height + padding);
  }
  return { width, height };
}

/**
 * Finds the next non-overlapping slot `(localX, localY)` inside a container whose
 * coordinates are relative to the container's origin `(0, 0)` and returns the
 * minimal container dimensions required to wrap all existing children plus the new item.
 */
export function findFreeSlotInContainer(
  existingLocalChildren: readonly Rect[],
  itemSize: Size,
  maxRowWidth: number = LAYOUT_CONSTANTS.MAX_ROW_WIDTH,
  topPadding: number = LAYOUT_CONSTANTS.SECTION_TOP_PAD,
): { localX: number; localY: number; containerWidth: number; containerHeight: number } {
  const { SECTION_PAD, ITEM_GAP_X, ITEM_GAP_Y } = LAYOUT_CONSTANTS;

  const existingRight = existingLocalChildren.reduce((m, r) => Math.max(m, r.x + r.width), 0);
  const existingBottom = existingLocalChildren.reduce((m, r) => Math.max(m, r.y + r.height), 0);

  if (!existingLocalChildren.length) {
    return {
      localX: SECTION_PAD,
      localY: topPadding,
      containerWidth: Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_W, SECTION_PAD * 2 + itemSize.width),
      containerHeight: Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_H, topPadding + itemSize.height + SECTION_PAD),
    };
  }

  const candidateYs = new Set<number>([topPadding]);
  for (const r of existingLocalChildren) {
    candidateYs.add(Math.max(topPadding, Math.round(r.y)));
    candidateYs.add(Math.round(r.y + r.height + ITEM_GAP_Y));
  }
  const sortedYs = [...candidateYs].sort((a, b) => a - b);

  const effectiveRowWidth = Math.max(maxRowWidth, SECTION_PAD * 2 + itemSize.width);

  for (const y of sortedYs) {
    const candidateXs = new Set<number>([SECTION_PAD]);
    for (const r of existingLocalChildren) {
      if (r.y < y + itemSize.height + ITEM_GAP_Y && r.y + r.height + ITEM_GAP_Y > y) {
        candidateXs.add(Math.round(r.x + r.width + ITEM_GAP_X));
      }
    }
    const sortedXs = [...candidateXs].sort((a, b) => a - b);
    for (const x of sortedXs) {
      if (x > SECTION_PAD && x + itemSize.width + SECTION_PAD > effectiveRowWidth) continue;
      const probe: Rect = { x, y, width: itemSize.width, height: itemSize.height };
      const collides = existingLocalChildren.some(child => rectsIntersect(probe, child, Math.min(ITEM_GAP_X, ITEM_GAP_Y) - 1));
      if (!collides) {
        return {
          localX: x,
          localY: y,
          containerWidth: Math.max(existingRight + SECTION_PAD, x + itemSize.width + SECTION_PAD),
          containerHeight: Math.max(existingBottom + SECTION_PAD, y + itemSize.height + SECTION_PAD),
        };
      }
    }
  }

  // Fallback: place cleanly below all existing children
  const fallbackY = Math.max(topPadding, Math.round(existingBottom + ITEM_GAP_Y));
  const fallbackX = SECTION_PAD;
  return {
    localX: fallbackX,
    localY: fallbackY,
    containerWidth: Math.max(existingRight + SECTION_PAD, fallbackX + itemSize.width + SECTION_PAD),
    containerHeight: Math.max(existingBottom + SECTION_PAD, fallbackY + itemSize.height + SECTION_PAD),
  };
}

export type SectionPlacementPlan =
  | {
      mode: 'append';
      localX: number;
      localY: number;
      newSectionWidth: number;
      newSectionHeight: number;
    }
  | {
      mode: 'continuation';
    };

/**
 * Plans placing an item inside an existing section. If growing the section to accommodate
 * the new item would collide with any sibling node/section on the same parent, returns
 * `continuation` so the caller can open a continuation section without touching neighbors.
 */
export function planPlacementInSection(
  sectionRect: Rect,
  existingLocalChildren: readonly Rect[],
  siblingRects: readonly Rect[],
  itemSize: Size,
  topPadding: number = LAYOUT_CONSTANTS.SECTION_TOP_PAD,
): SectionPlacementPlan {
  const slot = findFreeSlotInContainer(existingLocalChildren, itemSize, LAYOUT_CONSTANTS.MAX_ROW_WIDTH, topPadding);
  const newWidth = Math.max(sectionRect.width, slot.containerWidth);
  const newHeight = Math.max(sectionRect.height, slot.containerHeight);
  if (!canResizeSectionWithoutCollision(sectionRect, newWidth, newHeight, siblingRects)) {
    return { mode: 'continuation' };
  }

  return {
    mode: 'append',
    localX: slot.localX,
    localY: slot.localY,
    newSectionWidth: newWidth,
    newSectionHeight: newHeight,
  };
}

/**
 * Plans a guaranteed non-overlapping rectangle for a brand-new section among existing siblings.
 */
export function planNewSectionRect(
  existingSiblings: readonly Rect[],
  desiredSize: Size,
  defaultOrigin: { x: number; y: number } = { x: 0, y: 0 },
  clearance = LAYOUT_CONSTANTS.COLLISION_CLEARANCE,
): Rect {
  const width = Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_W, desiredSize.width);
  const height = Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_H, desiredSize.height);
  if (!existingSiblings.length) {
    return { x: defaultOrigin.x, y: defaultOrigin.y, width, height };
  }
  const candidate: Rect = { x: defaultOrigin.x, y: defaultOrigin.y, width, height };
  // If defaultOrigin collides with any sibling, advance below the colliding sibling(s)
  while (true) {
    let blockerBottom: number | null = null;
    for (const sibling of existingSiblings) {
      if (rectsIntersect(candidate, sibling, clearance)) {
        const nextY = Math.ceil(sibling.y + sibling.height + Math.max(LAYOUT_CONSTANTS.SECTION_GAP_Y, clearance + 1));
        if (blockerBottom === null || nextY > blockerBottom) blockerBottom = nextY;
      }
    }
    if (blockerBottom === null) return candidate;
    candidate.y = blockerBottom;
  }
}

export type NestedParentCandidate = {
  id: string;
  part: number;
  rect: Rect;
  childrenRects: Rect[];
  buckets: {
    id: string;
    part: number;
    rect: Rect;
    childrenRects: Rect[];
  }[];
};

export type NestedPlacementDecision =
  | {
      mode: 'append-bucket';
      parentId: string;
      parentSize: Size;
      bucketId: string;
      bucketSize: Size;
      itemLocalPos: { x: number; y: number };
    }
  | {
      mode: 'new-bucket-in-parent';
      parentId: string;
      parentSize: Size;
      bucketPart: number;
      bucketLocalRect: Rect;
      itemLocalPos: { x: number; y: number };
    }
  | {
      mode: 'new-parent-continuation';
      parentPart: number;
      parentRect: Rect;
      bucketPart: number;
      bucketLocalRect: Rect;
      itemLocalPos: { x: number; y: number };
    };

/**
 * Evaluates the full ancestor chain (`parentSection -> bucketSection -> item`) before any mutation,
 * ensuring neither expanding `bucketSection` nor expanding `parentSection` collides with any
 * sibling at either hierarchy level.
 */
export function planNestedPlacement(
  parentCandidates: readonly NestedParentCandidate[],
  allPageSiblings: readonly Rect[],
  itemSize: Size,
  maxExistingBucketPart: number,
  maxExistingParentPart: number,
): NestedPlacementDecision {
  const { SECTION_PAD, SECTION_TOP_PAD, DEFAULT_SECTION_MIN_W, DEFAULT_SECTION_MIN_H } = LAYOUT_CONSTANTS;
  const desiredBucketW = Math.max(DEFAULT_SECTION_MIN_W, SECTION_PAD * 2 + itemSize.width);
  const desiredBucketH = Math.max(DEFAULT_SECTION_MIN_H, SECTION_TOP_PAD + itemSize.height + SECTION_PAD);

  // Check parent candidates from latest part to earliest
  const orderedParents = [...parentCandidates].sort((a, b) => b.part - a.part);

  for (const parent of orderedParents) {
    const pageSiblingsExcludingSelf = allPageSiblings.filter(
      r => (r.id && parent.id ? r.id !== parent.id : !(r.x === parent.rect.x && r.y === parent.rect.y && r.width === parent.rect.width && r.height === parent.rect.height)),
    );
    const orderedBuckets = [...parent.buckets].sort((a, b) => b.part - a.part);

    // 1. Try appending to an existing bucket section inside this parent
    for (const bucket of orderedBuckets) {
      const bucketSiblings = parent.childrenRects.filter(
        r => (r.id && bucket.id ? r.id !== bucket.id : !(r.x === bucket.rect.x && r.y === bucket.rect.y && r.width === bucket.rect.width && r.height === bucket.rect.height)),
      );
      const bucketPlan = planPlacementInSection(bucket.rect, bucket.childrenRects, bucketSiblings, itemSize);
      if (bucketPlan.mode !== 'append') continue;

      const resizedBucketRect: Rect = {
        x: bucket.rect.x,
        y: bucket.rect.y,
        width: bucketPlan.newSectionWidth,
        height: bucketPlan.newSectionHeight,
      };
      const parentSize = computeWrappedSectionSize(
        { width: parent.rect.width, height: parent.rect.height },
        bucketSiblings,
        resizedBucketRect,
      );
      if (canResizeSectionWithoutCollision(parent.rect, parentSize.width, parentSize.height, pageSiblingsExcludingSelf)) {
        return {
          mode: 'append-bucket',
          parentId: parent.id,
          parentSize,
          bucketId: bucket.id,
          bucketSize: { width: bucketPlan.newSectionWidth, height: bucketPlan.newSectionHeight },
          itemLocalPos: { x: bucketPlan.localX, y: bucketPlan.localY },
        };
      }
    }

    // 2. Try creating a new bucket section inside this parent
    const bucketLocalRect = planNewSectionRect(
      parent.childrenRects,
      { width: desiredBucketW, height: desiredBucketH },
      { x: SECTION_PAD, y: SECTION_TOP_PAD },
    );
    const parentSize = computeWrappedSectionSize(
      { width: parent.rect.width, height: parent.rect.height },
      parent.childrenRects,
      bucketLocalRect,
    );
    if (canResizeSectionWithoutCollision(parent.rect, parentSize.width, parentSize.height, pageSiblingsExcludingSelf)) {
      return {
        mode: 'new-bucket-in-parent',
        parentId: parent.id,
        parentSize,
        bucketPart: maxExistingBucketPart + 1,
        bucketLocalRect,
        itemLocalPos: { x: SECTION_PAD, y: SECTION_TOP_PAD },
      };
    }
  }

  // 3. No existing parent section can accommodate the item without colliding on the page:
  // open a new parent continuation section (or part 1 if none exist) in a safe page area.
  const bucketLocalRect: Rect = {
    x: SECTION_PAD,
    y: SECTION_TOP_PAD,
    width: desiredBucketW,
    height: desiredBucketH,
  };
  const requiredParentSize: Size = {
    width: Math.max(DEFAULT_SECTION_MIN_W, bucketLocalRect.x + bucketLocalRect.width + SECTION_PAD),
    height: Math.max(DEFAULT_SECTION_MIN_H, bucketLocalRect.y + bucketLocalRect.height + SECTION_PAD),
  };
  const safeOrigin = computeSafeOrigin(allPageSiblings);
  const parentRect = planNewSectionRect(allPageSiblings, requiredParentSize, safeOrigin);

  return {
    mode: 'new-parent-continuation',
    parentPart: maxExistingParentPart + 1,
    parentRect,
    bucketPart: maxExistingBucketPart + 1,
    bucketLocalRect,
    itemLocalPos: { x: SECTION_PAD, y: SECTION_TOP_PAD },
  };
}
