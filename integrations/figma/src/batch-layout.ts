export type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type Size = {
  width: number;
  height: number;
};

export const LAYOUT_CONSTANTS = Object.freeze({
  SECTION_PAD: 64,
  SECTION_GAP_X: 160,
  SECTION_GAP_Y: 200,
  ITEM_GAP_X: 80,
  ITEM_GAP_Y: 80,
  SERIES_PAD: 40,
  SERIES_SLIDE_GAP: 32,
  MAX_ROW_WIDTH: 4200,
  COLLISION_CLEARANCE: 40,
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

/**
 * Finds the next non-overlapping slot `(localX, localY)` inside a container whose
 * coordinates are relative to the container's origin `(0, 0)` and returns the
 * minimal container dimensions required to wrap all existing children plus the new item.
 */
export function findFreeSlotInContainer(
  existingLocalChildren: readonly Rect[],
  itemSize: Size,
  maxRowWidth = LAYOUT_CONSTANTS.MAX_ROW_WIDTH,
): { localX: number; localY: number; containerWidth: number; containerHeight: number } {
  const { SECTION_PAD, ITEM_GAP_X, ITEM_GAP_Y } = LAYOUT_CONSTANTS;

  const existingRight = existingLocalChildren.reduce((m, r) => Math.max(m, r.x + r.width), 0);
  const existingBottom = existingLocalChildren.reduce((m, r) => Math.max(m, r.y + r.height), 0);

  if (!existingLocalChildren.length) {
    return {
      localX: SECTION_PAD,
      localY: SECTION_PAD,
      containerWidth: Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_W, SECTION_PAD * 2 + itemSize.width),
      containerHeight: Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_H, SECTION_PAD * 2 + itemSize.height),
    };
  }

  const candidateYs = new Set<number>([SECTION_PAD]);
  for (const r of existingLocalChildren) {
    candidateYs.add(Math.max(SECTION_PAD, Math.round(r.y)));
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
  const fallbackY = Math.round(existingBottom + ITEM_GAP_Y);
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
): SectionPlacementPlan {
  const slot = findFreeSlotInContainer(existingLocalChildren, itemSize);
  const newWidth = Math.max(sectionRect.width, slot.containerWidth);
  const newHeight = Math.max(sectionRect.height, slot.containerHeight);
  const expanded: Rect = {
    x: sectionRect.x,
    y: sectionRect.y,
    width: newWidth,
    height: newHeight,
  };

  for (const sibling of siblingRects) {
    if (rectsIntersect(expanded, sibling, LAYOUT_CONSTANTS.COLLISION_CLEARANCE)) {
      return { mode: 'continuation' };
    }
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
): Rect {
  const width = Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_W, desiredSize.width);
  const height = Math.max(LAYOUT_CONSTANTS.DEFAULT_SECTION_MIN_H, desiredSize.height);
  if (!existingSiblings.length) {
    return { x: defaultOrigin.x, y: defaultOrigin.y, width, height };
  }
  let maxBottom = defaultOrigin.y;
  for (const sibling of existingSiblings) {
    maxBottom = Math.max(maxBottom, sibling.y + sibling.height + LAYOUT_CONSTANTS.SECTION_GAP_Y);
  }
  const candidate: Rect = { x: defaultOrigin.x, y: Math.ceil(maxBottom), width, height };
  // Defensive loop in case defaultOrigin.x overlaps something far below
  while (existingSiblings.some(sibling => rectsIntersect(candidate, sibling, LAYOUT_CONSTANTS.COLLISION_CLEARANCE))) {
    candidate.y += Math.ceil(height + LAYOUT_CONSTANTS.SECTION_GAP_Y);
  }
  return candidate;
}
