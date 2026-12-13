import assert from 'node:assert/strict';
import { test } from 'node:test';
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
} from '../src/batch-layout.ts';

test('computeSeriesLayout preserves exact slide proportions and order without scaling', () => {
  const layout = computeSeriesLayout([
    { width: 400, height: 300 },
    { width: 1920, height: 1080 },
    { width: 600, height: 2400 },
  ]);

  assert.equal(layout.slidePositions.length, 3);
  assert.equal(layout.slidePositions[0].x, LAYOUT_CONSTANTS.SERIES_PAD);
  assert.ok(layout.slidePositions[1].x >= layout.slidePositions[0].x + 400 + LAYOUT_CONSTANTS.SERIES_SLIDE_GAP);
  assert.ok(layout.slidePositions[2].x >= layout.slidePositions[1].x + 1920 + LAYOUT_CONSTANTS.SERIES_SLIDE_GAP);
  assert.equal(layout.containerHeight, 2400 + LAYOUT_CONSTANTS.SERIES_PAD * 2);
});

test('findFreeSlotInContainer places varied sizes and ultra-wide canvases with zero overlaps', () => {
  const placed: Rect[] = [];
  const sizes = [
    { width: 400, height: 300 },
    { width: 800, height: 1200 },
    { width: 5000, height: 600 }, // wider than MAX_ROW_WIDTH
    { width: 320, height: 240 },
    { width: 1080, height: 1080 },
  ];

  for (const size of sizes) {
    const slot = findFreeSlotInContainer(placed, size);
    const rect: Rect = { x: slot.localX, y: slot.localY, width: size.width, height: size.height };
    for (const prev of placed) {
      assert.equal(rectsIntersect(rect, prev, 1), false, 'Placed cards must not overlap');
    }
    assert.ok(slot.containerWidth >= rect.x + rect.width + LAYOUT_CONSTANTS.SECTION_PAD);
    assert.ok(slot.containerHeight >= rect.y + rect.height + LAYOUT_CONSTANTS.SECTION_PAD);
    placed.push(rect);
  }
});

test('planPlacementInSection triggers continuation instead of colliding with neighboring section or foreign node', () => {
  const section: Rect = { x: 0, y: 0, width: 600, height: 500 };
  const childInSection: Rect[] = [{ x: 64, y: 64, width: 400, height: 300 }];
  // Foreign user node sits immediately below the section
  const foreignSibling: Rect[] = [{ x: 0, y: 520, width: 800, height: 400 }];

  // Adding a large card forces height expansion beyond y=520 -> must trigger continuation!
  const plan = planPlacementInSection(section, childInSection, foreignSibling, { width: 1000, height: 600 });
  assert.equal(plan.mode, 'continuation');

  // If the sibling is far away, expanding in-place succeeds without collision
  const farSibling: Rect[] = [{ x: 0, y: 3000, width: 800, height: 400 }];
  const appendPlan = planPlacementInSection(section, childInSection, farSibling, { width: 1000, height: 600 });
  assert.equal(appendPlan.mode, 'append');
  if (appendPlan.mode === 'append') {
    assert.equal(
      rectsIntersect(
        { x: section.x, y: section.y, width: appendPlan.newSectionWidth, height: appendPlan.newSectionHeight },
        farSibling[0],
        LAYOUT_CONSTANTS.COLLISION_CLEARANCE,
      ),
      false,
    );
  }
});

test('computeSafeOrigin and planNewSectionRect avoid existing unmanaged user layers', () => {
  const userNodes: Rect[] = [
    { x: 100, y: 50, width: 500, height: 400 },
    { x: 900, y: 200, width: 300, height: 600 },
  ];
  const origin = computeSafeOrigin(userNodes);
  assert.ok(origin.y >= 800 + LAYOUT_CONSTANTS.SECTION_GAP_Y);

  const newSec = planNewSectionRect(userNodes, { width: 1200, height: 700 }, origin);
  for (const userNode of userNodes) {
    assert.equal(rectsIntersect(newSec, userNode, LAYOUT_CONSTANTS.COLLISION_CLEARANCE), false);
  }
});

test('planNestedPlacement triggers parent continuation when expanding nested section would collide on page', () => {
  const parent: NestedParentCandidate = {
    id: 'year-2026',
    part: 1,
    rect: { id: 'year-2026', x: 0, y: 600, width: 1200, height: 600 },
    childrenRects: [{ id: 'w10', x: 64, y: 88, width: 900, height: 420 }],
    buckets: [{
      id: 'w10',
      part: 1,
      rect: { id: 'w10', x: 64, y: 88, width: 900, height: 420 },
      childrenRects: [{ id: 'c1', x: 64, y: 88, width: 400, height: 260 }],
    }],
  };
  // External section sitting right below year-2026 (like "2026-03 (продолжение 2)" in Desktop QA)
  const monthCont: Rect = { id: 'month-cont', x: 0, y: 1400, width: 1400, height: 700 };
  const allPageSiblings: Rect[] = [parent.rect, monthCont];

  // 1. Horizontal expansion that keeps parent bottom above monthCont succeeds in-place
  const fitDecision = planNestedPlacement([parent], allPageSiblings, { width: 500, height: 300 }, 1, 1);
  assert.equal(fitDecision.mode, 'append-bucket');

  // 2. Adding a tall item that pushes parent bottom past y=1400 triggers parent continuation!
  const decision = planNestedPlacement([parent], allPageSiblings, { width: 500, height: 700 }, 1, 1);
  assert.equal(decision.mode, 'new-parent-continuation');
  if (decision.mode === 'new-parent-continuation') {
    assert.equal(decision.parentPart, 2);
    assert.equal(rectsIntersect(decision.parentRect, parent.rect, LAYOUT_CONSTANTS.COLLISION_CLEARANCE), false);
    assert.equal(rectsIntersect(decision.parentRect, monthCont, LAYOUT_CONSTANTS.COLLISION_CLEARANCE), false);
  }

  // Verify canResizeSectionWithoutCollision & computeWrappedSectionSize directly
  assert.equal(canResizeSectionWithoutCollision(parent.rect, 1200, 900, [monthCont]), false);
  assert.equal(canResizeSectionWithoutCollision(parent.rect, 1200, 720, [monthCont]), true);
  const wrapped = computeWrappedSectionSize({ width: 400, height: 300 }, [{ x: 64, y: 88, width: 800, height: 400 }]);
  assert.deepEqual(wrapped, { width: 800 + 64 + LAYOUT_CONSTANTS.SECTION_PAD, height: 400 + 88 + LAYOUT_CONSTANTS.SECTION_PAD });
});
