import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeSafeOrigin,
  computeSeriesLayout,
  findFreeSlotInContainer,
  LAYOUT_CONSTANTS,
  planNewSectionRect,
  planPlacementInSection,
  rectsIntersect,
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
