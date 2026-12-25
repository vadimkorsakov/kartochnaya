import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { encodeExchange } from '../../../src/exchange/index.mjs';
import { minimalFixture } from '../../../scripts/exchange/fixtures.mjs';
import { resolveCalendarBucket, resolveCalendarHierarchy } from '../src/batch-calendar.ts';
import {
  CALENDAR_LAYOUT_CONSTANTS,
  DEFAULT_SAFE_CANVAS_BOUNDS,
  findDayCardSlot,
  findSafePageRect,
  isRectWithinSafeCanvas,
  planCalendarPlacement,
  remainingDayGroupSizes,
  type CalendarPageSnapshot,
} from '../src/batch-calendar-layout.ts';
import { buildBatchArchive, inspectBatchArchive } from '../src/batch-container.ts';
import {
  BATCH_BINDING_KEY,
  BATCH_NODE_KEY,
  classifyBatchDocuments,
  indexManagedPage,
  parseBatchNodeMeta,
  type ReimportPolicy,
} from '../src/batch-metadata.ts';
import { rectsIntersect, type Rect } from '../src/batch-layout.ts';
import { pluginBuildInfo } from '../src/build-info.ts';
import { controller } from '../src/controller.ts';
import { TEMPLATE_FRAME } from '../src/model.ts';
import { CHUNK, command, event, nextChunk, sha256Hex, type CommandBody, type Event, type Fault } from '../src/protocol.ts';
import { mockHost } from './host.mjs';

const png = new Uint8Array(readFileSync(new URL('../../../tests/fixtures/sample.png', import.meta.url)));
const session = 'c'.repeat(32);

function makeCardBytes(opts: {
  id: string;
  name: string;
  kind?: 'card' | 'template';
  createdAt?: string;
  slides?: { id: string; name: string; width: number; height: number; color?: string }[];
}) {
  const base = minimalFixture();
  if (opts.createdAt) base.createdAt = opts.createdAt;
  const doc = base.documents[0];
  doc.id = opts.id;
  doc.name = opts.name;
  doc.kind = opts.kind ?? 'card';
  doc.slides = (opts.slides ?? [{ id: opts.id + '-s1', name: opts.name, width: 1080, height: 1350 }]).map(s => ({
    ...doc.slides[0],
    id: s.id,
    name: s.name,
    width: s.width,
    height: s.height,
    background: { color: s.color ?? '#ffffff', opacity: 1 },
    nodes: [{
      kind: 'rect',
      id: s.id + '-rect',
      name: 'Фон',
      visible: true,
      locked: false,
      w: Math.min(200, s.width - 20),
      h: Math.min(120, s.height - 20),
      transform: [[1, 0, 10], [0, 1, 10]],
      opacity: 1,
      fill: { color: s.color ?? '#5f42d4', opacity: 1 },
    }],
  }));
  return encodeExchange(base).bytes;
}

function toWireCalendar(h: ReturnType<typeof resolveCalendarHierarchy>) {
  return {
    undated: h.undated,
    year: h.year ?? undefined,
    month: h.month ?? undefined,
    day: h.day ?? undefined,
    dateKey: h.dateKey ?? undefined,
    monthKey: h.monthKey,
    monthLabel: h.monthLabel,
    monthLabelWithYear: h.monthLabelWithYear,
    monthSortKey: h.monthSortKey,
    weekKey: h.weekKey ?? undefined,
    weekLabel: h.weekLabel ?? undefined,
    weekSortKey: h.weekSortKey ?? undefined,
    dayKey: h.dayKey ?? undefined,
    dayLabel: h.dayLabel ?? undefined,
    daySortKey: h.daySortKey ?? undefined,
  };
}

function createHarness(existingHost?: ReturnType<typeof mockHost>) {
  const events: Event[] = [];
  const host = existingHost ?? mockHost({ imageBytes: png });
  const sendHook = (message: unknown) => {
    assert.ok(event(message), 'Invalid event: ' + JSON.stringify(message));
    events.push(message);
  };
  (host.api.ui as unknown as { postMessage: (msg: unknown) => void }).postMessage = sendHook;

  // Guard against any programmatic createPage call
  let createPageCalls = 0;
  (host.api as unknown as { createPage: () => void }).createPage = () => {
    createPageCalls++;
    throw new Error('createPage must never be called during calendar import');
  };

  const handle = controller(host.api as unknown as PluginAPI, true);
  handle({ kind: 'hello', build: pluginBuildInfo(true), v: 1, session, seq: 0, request: 0 });
  assert.equal(events.at(-1)?.kind, 'welcome');

  let req = 0;
  let seq = 0;
  let cursor = 0;
  function send(body: CommandBody) {
    const msg = { ...body, v: 1, session, request: req, seq: seq++ };
    assert.ok(command(msg), 'Invalid command: ' + JSON.stringify(msg));
    handle(msg);
  }
  function open(body: CommandBody) {
    req++;
    seq = 0;
    cursor = events.length;
    send(body);
  }
  async function wait<K extends Event['kind']>(kind: K): Promise<Extract<Event, { kind: K }>> {
    for (let i = 0; i < 3000; i++) {
      for (let idx = cursor; idx < events.length; idx++) {
        const e = events[idx];
        if (e.request !== req) continue;
        if (kind !== 'error' && e.kind === 'error') {
          assert.fail('Unexpected error: ' + JSON.stringify(e.diagnostics));
        }
        if (e.kind === kind) {
          cursor = idx + 1;
          return e as Extract<Event, { kind: K }>;
        }
      }
      await new Promise(r => setImmediate(r));
    }
    assert.fail('Missing event ' + kind + ' for req ' + req);
  }

  async function inspectCalendar(
    manifest: ReturnType<typeof buildBatchArchive>['manifest'],
    policy: ReimportPolicy = 'keep-new-revision',
  ) {
    open({
      kind: 'batch-inspect',
      project: manifest.project,
      grouping: 'calendar',
      policy,
      documents: manifest.documents.map(d => ({
        documentId: d.documentId,
        revisionId: d.revisionId,
        contentFingerprint: d.contentFingerprint,
      })),
    });
    return wait('batch-preview');
  }

  async function runCalendarBatch(
    archiveBytes: Uint8Array,
    opts: {
      bindProject?: boolean;
      policy?: ReimportPolicy;
      stopOnError?: boolean;
      faultOnDoc?: Map<number, Fault>;
      cancelAfterDoc?: number;
      switchPageAfterDoc?: number;
      expectBeginError?: boolean;
      sortByDate?: boolean;
      omitDayGroupSizes?: boolean;
      afterPreview?: (fingerprint: string) => void;
    } = {},
  ) {
    const inspected = inspectBatchArchive(archiveBytes);
    const { manifest, packages } = inspected;
    const policy = opts.policy ?? 'keep-new-revision';
    const preview = await inspectCalendar(manifest, policy);
    opts.afterPreview?.(manifest.documents[0].contentFingerprint);

    const toImport = manifest.documents
      .map((doc, idx) => ({
        doc,
        idx,
        item: preview.items[idx],
        calendar: resolveCalendarHierarchy(doc, manifest.grouping.utcOffsetMinutes),
      }))
      .filter(entry => entry.item.action === 'import');

    if (opts.sortByDate !== false) {
      toImport.sort((a, b) => a.calendar.sortKey < b.calendar.sortKey ? -1 : a.calendar.sortKey > b.calendar.sortKey ? 1 : a.idx - b.idx);
    }

    if (!toImport.length) {
      return { preview, summary: null, docOutcomes: [] as Extract<Event, { kind: 'batch-doc-done' }>[] };
    }

    const calendarYears = [...new Set(toImport.map(e => e.calendar.year).filter((y): y is number => typeof y === 'number'))];

    open({
      kind: 'batch-begin',
      jobId: manifest.jobId,
      project: manifest.project,
      grouping: 'calendar',
      policy,
      bindProject: opts.bindProject ?? true,
      stopOnError: opts.stopOnError ?? false,
      totalDocuments: toImport.length,
      calendarYears: calendarYears.length ? calendarYears : undefined,
    });

    if (opts.expectBeginError) {
      const beginErr = await wait('error');
      return { preview, summary: null, docOutcomes: [], beginErr };
    }

    await wait('batch-ready');

    const docOutcomes: Extract<Event, { kind: 'batch-doc-done' }>[] = [];
    let cancelled = false;

    for (let i = 0; i < toImport.length; i++) {
      const { doc, idx, calendar } = toImport[i];
      const bytes = packages.get(doc.packagePath)!;
      const bucket = resolveCalendarBucket(doc, 'calendar', manifest.grouping.utcOffsetMinutes);

      send({
        kind: 'batch-doc-start',
        ...(opts.omitDayGroupSizes ? {} : { dayGroupSizes: remainingDayGroupSizes(toImport, i) }),
        docIndex: idx,
        documentId: doc.documentId,
        title: doc.title,
        docKind: doc.kind,
        isSeries: doc.isSeries,
        revisionId: doc.revisionId,
        contentFingerprint: doc.contentFingerprint,
        bucketKey: bucket.bucketKey,
        bucketLabel: bucket.bucketLabel,
        parentKey: bucket.parentKey ?? undefined,
        parentLabel: bucket.parentLabel ?? undefined,
        calendar: toWireCalendar(calendar),
        slideCount: doc.slideCount,
        size: bytes.length,
        sha: sha256Hex(bytes),
        acceptWarnings: true,
        fault: opts.faultOnDoc?.get(idx) ?? '',
      });
      await wait('ack');

      for (let offset = 0; offset < bytes.length; offset += CHUNK) {
        send({ kind: 'chunk', offset, bytes: nextChunk(bytes, offset, CHUNK) });
        await wait('ack');
      }
      send({ kind: 'batch-doc-finish' });

      if (opts.switchPageAfterDoc === i) {
        host.changePage();
        const err = await wait('error');
        return { preview, summary: null, docOutcomes, abortedError: err };
      }

      const done = await wait('batch-doc-done');
      docOutcomes.push(done);

      if (done.status === 'failed' && opts.stopOnError) break;
      if (opts.cancelAfterDoc === i) {
        cancelled = true;
        break;
      }
    }

    send({ kind: 'batch-complete', cancelled });
    const summary = await wait('batch-summary');
    for (const node of collectAllNodes(host.api.currentPage)) {
      const meta = parseBatchNodeMeta(node.getPluginData(BATCH_NODE_KEY));
      if (meta?.t === 'section' && ['month', 'week', 'day', 'undated'].includes(meta.r)) {
        assert.doesNotMatch(node.name, /\((продолжение|дополнение)/);
      }
    }
    return { preview, summary, docOutcomes };
  }

  return {
    host,
    events,
    open,
    send,
    wait,
    inspectCalendar,
    runCalendarBatch,
    getCreatePageCalls: () => createPageCalls,
    close: () => host.emit('close'),
  };
}

function collectAllNodes(root: { children?: readonly any[] }): any[] {
  const out: any[] = [];
  for (const child of root.children ?? []) {
    if (child.removed) continue;
    out.push(child);
    if (child.children?.length) out.push(...collectAllNodes(child));
  }
  return out;
}

function isAncestor(ancestor: any, node: any): boolean {
  let cur = node?.parent;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

function testUnionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function testFiniteObstacleRect(r: any): Rect | null {
  if (!r) return null;
  const { x, y, width, height } = r;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 0 ||
    height < 0
  ) {
    return null;
  }
  return { x, y, width, height };
}

function testNodeObstacleRect(node: any): Rect | null {
  const bb = testFiniteObstacleRect(node.absoluteBoundingBox);
  const rb = testFiniteObstacleRect(node.absoluteRenderBounds);
  let out = testUnionRect(bb, rb);
  if (bb && Array.isArray(node.strokes) && node.strokes.some((s: any) => s && s.visible !== false)) {
    const sw = typeof node.strokeWeight === 'number' && Number.isFinite(node.strokeWeight) && node.strokeWeight > 0
      ? node.strokeWeight
      : 0;
    if (sw > 0) {
      const pad = node.strokeAlign === 'OUTSIDE' ? sw : node.strokeAlign === 'INSIDE' && bb.width > 0 && bb.height > 0 ? 0 : sw / 2;
      if (pad > 0) {
        out = testUnionRect(out, {
          x: bb.x - pad,
          y: bb.y - pad,
          width: bb.width + pad * 2,
          height: bb.height + pad * 2,
        });
      }
    }
  }
  return out;
}

function isManagedNode(node: any): boolean {
  return Boolean(parseBatchNodeMeta(node.getPluginData(BATCH_NODE_KEY)));
}

function assertPageGeometryValid(page: any) {
  const all = collectAllNodes(page).filter(n => n.visible !== false);
  for (const node of all) {
    if ((node.type === 'SECTION' || node.type === 'FRAME') && isManagedNode(node)) {
      const bb = node.absoluteBoundingBox;
      assert.ok(isRectWithinSafeCanvas(bb), `Node ${node.type}:${node.name} outside safe canvas: ${JSON.stringify(bb)}`);
    }
    if (node.parent && node.parent.type === 'SECTION' && isManagedNode(node) && isManagedNode(node.parent)) {
      const bb = node.absoluteBoundingBox;
      const pb = node.parent.absoluteBoundingBox;
      assert.ok(bb.x >= pb.x - 0.01 && bb.y >= pb.y - 0.01, `Child ${node.name} extends above/left of ${node.parent.name}`);
      assert.ok(
        bb.x + bb.width <= pb.x + pb.width + 0.01 && bb.y + bb.height <= pb.y + pb.height + 0.01,
        `Child ${node.name} extends beyond right/bottom of ${node.parent.name}`,
      );
    }
  }
  const relevant = all.filter(n =>
    n.type === 'SECTION' ||
    n.type === 'FRAME' ||
    n.type === 'LINE' ||
    n.type === 'RECTANGLE' ||
    n.type === 'VECTOR' ||
    n.type === 'TEXT' ||
    n.type === 'ELLIPSE' ||
    n.type === 'GROUP',
  );
  for (let i = 0; i < relevant.length; i++) {
    for (let j = i + 1; j < relevant.length; j++) {
      const a = relevant[i];
      const b = relevant[j];
      if (isAncestor(a, b) || isAncestor(b, a)) continue;
      // Only enforce non-overlap when at least one side is a managed node or a top-level section/frame pair
      const checkPair =
        isManagedNode(a) ||
        isManagedNode(b) ||
        (a.parent === page && b.parent === page);
      if (!checkPair) continue;
      // Ignore internal children of unmanaged containers when checking against the managed side's own ancestor
      const ab = testNodeObstacleRect(a);
      const bb = testNodeObstacleRect(b);
      if (!ab || !bb) continue;
      assert.equal(
        rectsIntersect(ab, bb, 0),
        false,
        `Overlap between ${a.type}:${a.name} (${JSON.stringify(ab)}) and ${b.type}:${b.name} (${JSON.stringify(bb)})`,
      );
    }
  }
}

function snapshotTopLevelRects(page: any): Map<string, Rect> {
  const m = new Map<string, Rect>();
  for (const c of page.children) {
    if (!c.removed) m.set(c.id, { x: c.x, y: c.y, width: c.width, height: c.height });
  }
  return m;
}

// --- Pure unit tests for batch-calendar-layout.ts ---

test('pure calendar planner: safe bounds, negative top-left origin, adversarial sizes, bounded search, no-space', () => {
  const empty: CalendarPageSnapshot = { allPageRects: [], months: [], undatedSections: [], anchorYearHint: 2026 };
  const targetJan = {
    undated: false as const,
    year: 2026,
    month: 1,
    monthKey: 'cal:m:2026-01',
    monthLabel: 'Январь',
    monthSortKey: '2026-01',
    weekKey: 'cal:w:2026-01:2026-W03',
    weekLabel: '12–18 января',
    weekSortKey: '2026-01:12:2026-W03',
    dayKey: 'cal:d:2026-01-12',
    dayLabel: '12.01.26',
    daySortKey: '2026-01-12',
  };

  // Starts in safe upper-left negative coordinates
  const p1 = planCalendarPlacement(empty, targetJan, { width: 1080, height: 1350 });
  assert.equal(p1.mode, 'new-month');
  if (p1.mode === 'new-month') {
    assert.equal(p1.monthRect.x, CALENDAR_LAYOUT_CONSTANTS.ORIGIN_X);
    assert.equal(p1.monthRect.y, CALENDAR_LAYOUT_CONSTANTS.ORIGIN_Y);
    assert.ok(p1.monthRect.x < 0 && p1.monthRect.y < 0);
    assert.ok(isRectWithinSafeCanvas(p1.monthRect));
  }

  // Only a narrow strip to the left of the obstacle is free. One card
  // fits there, but the two-card day would intersect the obstacle.
  const dense = {
    ...empty,
    bounds: { minX: -50000, maxX: -48000, minY: -54000, maxY: -53000 },
    allPageRects: [{ x: -49100, y: -54000, width: 1100, height: 1000 }],
  };
  const small = { width: 360, height: 260 };
  const single = planCalendarPlacement(dense, targetJan, small);
  assert.equal(single.mode, 'new-month');
  assert.deepEqual(planCalendarPlacement(dense, targetJan, small, [small, small]), single);
  assert.deepEqual(planCalendarPlacement(dense, targetJan, small, [small]), single);

  // Adversarial sizes: 0, negative, NaN, Infinity, oversized canvas
  for (const bad of [
    { width: 0, height: 100 },
    { width: -10, height: 100 },
    { width: Number.NaN, height: 100 },
    { width: Number.POSITIVE_INFINITY, height: 100 },
    { width: 200_000, height: 1000 },
  ]) {
    const res = planCalendarPlacement(empty, targetJan, bad);
    assert.equal(res.mode, 'no-space');
  }

  // Bounded search returns null and respects MAX_SEARCH_STEPS on a completely blocked canvas
  const fullBlock: Rect[] = [{
    x: DEFAULT_SAFE_CANVAS_BOUNDS.minX,
    y: DEFAULT_SAFE_CANVAS_BOUNDS.minY,
    width: DEFAULT_SAFE_CANVAS_BOUNDS.maxX - DEFAULT_SAFE_CANVAS_BOUNDS.minX,
    height: DEFAULT_SAFE_CANVAS_BOUNDS.maxY - DEFAULT_SAFE_CANVAS_BOUNDS.minY,
  }];
  const noSpace = findSafePageRect(fullBlock, { width: 1000, height: 1000 }, {
    preferredX: 0,
    preferredY: 0,
    maxSteps: 64,
  });
  assert.equal(noSpace.rect, null);
  assert.ok(noSpace.steps <= 64);

  // Horizontal row wrapping inside day container
  const children: Rect[] = [];
  for (let i = 0; i < 6; i++) {
    const slot = findDayCardSlot(children, { width: 1080, height: 1000 });
    const r = { x: slot.localX, y: slot.localY, width: 1080, height: 1000 };
    for (const prev of children) assert.equal(rectsIntersect(r, prev, 1), false);
    children.push(r);
  }
  assert.equal(children[0].y, children[1].y);
  assert.ok(children[5].y > children[0].y, '6th 1080px card must wrap to next row');

  // Continuation limit enforcement: 64 existing month parts that cannot grow (tightly stacked + blocker below)
  const maxedMonths = Array.from({ length: CALENDAR_LAYOUT_CONSTANTS.MAX_CONTINUATION_PARTS }, (_, i) => ({
    id: `m-${i}`,
    key: 'cal:m:2026-01',
    year: 2026,
    month: 1,
    sortKey: '2026-01',
    part: i + 1,
    onPrimaryGrid: i === 0,
    rect: { id: `m-${i}`, x: -50_000, y: -54_000 + i * 500, width: 6400, height: 480 },
    childrenRects: [{ x: 0, y: 0, width: 6400, height: 480 }],
    weeks: [],
  }));
  const maxedSnapshot: CalendarPageSnapshot = {
    allPageRects: [
      ...maxedMonths.map(m => m.rect),
      { id: 'bottom-blocker', x: -50_000, y: -54_000 + 64 * 500, width: 6400, height: 1000 },
    ],
    months: maxedMonths,
    undatedSections: [],
  };
  const maxedPlan = planCalendarPlacement(maxedSnapshot, targetJan, { width: 1080, height: 1000 });
  assert.equal(maxedPlan.mode, 'no-space');
});

// --- End-to-end mock-host tests ---

test('calendar layout: 3 months left-to-right, weeks top-to-bottom, days nested, series order, template, safe bounds, zero overlaps', async () => {
  const h = createHarness();
  const page = h.host.api.currentPage;
  const originalPageName = page.name;
  const project = { id: 'proj-cal-3m', name: 'Календарный тест' };

  const archive = buildBatchArchive({
    jobId: 'cal-job-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'j1', title: 'Янв W3-1', createdAt: '2026-01-12T10:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'j1', name: 'Янв W3-1', slides: [{ id: 'j1-s1', name: 'Янв W3-1', width: 1080, height: 1350 }] }) },
      { documentId: 'j2', title: 'Янв W3-2', createdAt: '2026-01-12T14:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'j2', name: 'Янв W3-2', slides: [{ id: 'j2-s1', name: 'Янв W3-2', width: 1080, height: 1080 }] }) },
      {
        documentId: 'j3',
        title: 'Янв Серия',
        createdAt: '2026-01-14T11:00:00+03:00',
        revisionId: 'r1',
        kartofxBytes: makeCardBytes({
          id: 'j3',
          name: 'Янв Серия',
          slides: [
            { id: 'j3-s1', name: 'S1', width: 600, height: 800 },
            { id: 'j3-s2', name: 'S2', width: 900, height: 800 },
          ],
        }),
      },
      { documentId: 'j4', title: 'Янв W4 Шаблон', createdAt: '2026-01-20T09:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'j4', name: 'Шаблон', kind: 'template', slides: [{ id: 'j4-s1', name: 'Шаблон', width: 800, height: 600 }] }) },
      { documentId: 'f1', title: 'Фев 1', createdAt: '2026-02-01T12:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'f1', name: 'Фев 1', slides: [{ id: 'f1-s1', name: 'Фев 1', width: 1080, height: 1350 }] }) },
      { documentId: 'f2', title: 'Фев 2', createdAt: '2026-02-10T12:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'f2', name: 'Фев 2', slides: [{ id: 'f2-s1', name: 'Фев 2', width: 1080, height: 1350 }] }) },
      { documentId: 'm1', title: 'Март 1', createdAt: '2026-03-05T12:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'm1', name: 'Март 1', slides: [{ id: 'm1-s1', name: 'Март 1', width: 1080, height: 1350 }] }) },
      { documentId: 'u1', title: 'Без даты 1', createdAt: null, revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'u1', name: 'Без даты 1', slides: [{ id: 'u1-s1', name: 'Без даты 1', width: 800, height: 800 }] }) },
    ],
  });

  const res = await h.runCalendarBatch(archive.bytes, { bindProject: true });
  assert.equal(res.summary?.status, 'completed');
  assert.equal(res.summary?.imported, 8);
  assert.equal(res.summary?.framesCreated, 9);
  assert.equal(h.getCreatePageCalls(), 0);
  assert.equal(h.host.api.currentPage, page);
  assert.equal(h.host.api.root.children.length, 1);
  assert.equal(page.name, originalPageName);

  assertPageGeometryValid(page);

  const months = page.children.filter(c => c.type === 'SECTION');
  const jan = months.find(m => m.name === 'Январь')!;
  const feb = months.find(m => m.name === 'Февраль')!;
  const mar = months.find(m => m.name === 'Март')!;
  const und = months.find(m => m.name === 'Без даты')!;
  assert.ok(jan && feb && mar && und);

  // Months aligned left-to-right at top-left negative coordinates
  assert.equal(jan.x, CALENDAR_LAYOUT_CONSTANTS.ORIGIN_X);
  assert.equal(jan.y, CALENDAR_LAYOUT_CONSTANTS.ORIGIN_Y);
  assert.equal(jan.y, feb.y);
  assert.equal(feb.y, mar.y);
  assert.ok(jan.x < feb.x && feb.x < mar.x && mar.x < und.x);

  // Weeks inside Jan stacked top-to-bottom
  const janWeeks = jan.children.filter(c => c.type === 'SECTION');
  assert.equal(janWeeks.length, 2);
  const w3 = janWeeks.find(w => w.name === '12–18 января')!;
  const w4 = janWeeks.find(w => w.name === '19–25 января')!;
  assert.ok(w3 && w4);
  assert.ok(w3.y < w4.y);

  // Days inside W3
  const d12 = w3.children.find(c => c.name === '12.01.26')!;
  const d14 = w3.children.find(c => c.name === '14.01.26')!;
  assert.ok(d12 && d14);
  assert.ok(d12.y < d14.y);
  assert.equal(d12.children.length, 2);
  assert.ok(d12.children[0].x < d12.children[1].x);

  // Series keeps exact order and dimensions
  const seriesSec = d14.children.find(c => c.type === 'SECTION')!;
  assert.equal(seriesSec.children.length, 2);
  assert.deepEqual(seriesSec.children.map((f: any) => [f.width, f.height]), [[600, 800], [900, 800]]);
  assert.ok(seriesSec.children[0].x < seriesSec.children[1].x);

  // Template frame keeps TEMPLATE_FRAME pluginData
  const tplFrame = collectAllNodes(w4).find(n => n.type === 'FRAME' && n.name === 'Шаблон')!;
  assert.equal(tplFrame.getPluginData(TEMPLATE_FRAME), '1');

  // Re-import same package -> 0 duplicates, 0 nodes created
  const createsBefore = h.host.stats.creates;
  const resDup = await h.runCalendarBatch(archive.bytes);
  assert.equal(resDup.preview.counts.skippedDuplicateCount, 8);
  assert.equal(resDup.summary, null);
  assert.equal(h.host.stats.creates, createsBefore);

  // Incremental append: add 3rd card to Jan 12 + new Feb week + Mar day
  const beforeTop = snapshotTopLevelRects(page);
  const archive2 = buildBatchArchive({
    jobId: 'cal-job-2',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'j5', title: 'Янв W3-3', createdAt: '2026-01-12T18:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'j5', name: 'Янв W3-3', slides: [{ id: 'j5-s1', name: 'Янв W3-3', width: 1080, height: 1080 }] }) },
      { documentId: 'f3', title: 'Фев 20', createdAt: '2026-02-20T12:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'f3', name: 'Фев 20', slides: [{ id: 'f3-s1', name: 'Фев 20', width: 1080, height: 1080 }] }) },
    ],
  });
  const res2 = await h.runCalendarBatch(archive2.bytes);
  assert.equal(res2.summary?.status, 'completed');
  assert.equal(res2.summary?.imported, 2);
  assertPageGeometryValid(page);

  // Existing month origins (x, y) MUST NOT have moved!
  assert.equal(jan.x, beforeTop.get(jan.id)!.x);
  assert.equal(jan.y, beforeTop.get(jan.id)!.y);
  assert.equal(feb.x, beforeTop.get(feb.id)!.x);
  assert.equal(mar.x, beforeTop.get(mar.id)!.x);
  assert.equal(und.x, beforeTop.get(und.id)!.x);
  assert.equal(d12.children.length, 3);
});

test('calendar layout: late/early month and week imports preserve chronology without moving existing sections', async () => {
  const h = createHarness();
  const page = h.host.api.currentPage;
  const project = { id: 'proj-early', name: 'Early Import' };

  // Batch 1: March W12
  const b1 = buildBatchArchive({
    jobId: 'e-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'mar-w12', title: 'Март W12', createdAt: '2026-03-18T12:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'mar-w12', name: 'Март W12', slides: [{ id: 'mw12-s1', name: 'MW12', width: 800, height: 600 }] }) },
    ],
  });
  await h.runCalendarBatch(b1.bytes, { bindProject: true });
  const mar = page.children.find(c => c.name === 'Март')!;
  const marOrigPos = { x: mar.x, y: mar.y };
  const w12 = mar.children.find(c => c.name === '16–22 марта')!;
  const w12OrigPos = { x: w12.x, y: w12.y };

  // Batch 2: January + earlier March week (W10)
  const b2 = buildBatchArchive({
    jobId: 'e-2',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'jan-w2', title: 'Янв W2', createdAt: '2026-01-08T12:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'jan-w2', name: 'Янв W2', slides: [{ id: 'jw2-s1', name: 'JW2', width: 800, height: 600 }] }) },
      { documentId: 'mar-w10', title: 'Март W10', createdAt: '2026-03-04T12:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'mar-w10', name: 'Март W10', slides: [{ id: 'mw10-s1', name: 'MW10', width: 800, height: 600 }] }) },
    ],
  });
  const res2 = await h.runCalendarBatch(b2.bytes);
  assert.equal(res2.summary?.status, 'completed');
  assertPageGeometryValid(page);

  const jan = page.children.find(c => c.name === 'Январь')!;
  assert.ok(jan.x < mar.x, 'January placed to the left of March');
  assert.equal(jan.y, mar.y);
  // March and W12 never moved!
  assert.equal(mar.x, marOrigPos.x);
  assert.equal(mar.y, marOrigPos.y);
  assert.equal(w12.x, w12OrigPos.x);
  assert.equal(w12.y, w12OrigPos.y);

  // Earlier week W10 keeps its date range and reports the placement diagnostic.
  const w10 = mar.children.find(c => c.name.includes('2–8 марта'))!;
  assert.ok(w10);
  assertPeriod(w10, '2–8 марта', 'week', 'cal:w:2026-03:2026-W10', 1);
  assert.ok(res2.summary!.diagnostics.some(d => d.code === 'batch.calendar-out-of-order-placement'));
});

test('calendar layout: multi-year on single page keeps months separate with year labels, leap day and Dec/Jan split', async () => {
  const h = createHarness();
  const page = h.host.api.currentPage;
  const project = { id: 'proj-multi-year', name: 'Multi Year' };

  const archive = buildBatchArchive({
    jobId: 'my-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'y24-leap', title: 'Leap', createdAt: '2024-02-29T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'y24-leap', name: 'Leap', slides: [{ id: 'l1', name: 'L1', width: 500, height: 500 }] }) },
      { documentId: 'y25-dec', title: 'Dec29', createdAt: '2025-12-29T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'y25-dec', name: 'Dec29', slides: [{ id: 'd29', name: 'D29', width: 500, height: 500 }] }) },
      { documentId: 'y26-jan', title: 'Jan02', createdAt: '2026-01-02T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'y26-jan', name: 'Jan02', slides: [{ id: 'j02', name: 'J02', width: 500, height: 500 }] }) },
      { documentId: 'y25-jan', title: 'Jan25', createdAt: '2025-01-14T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'y25-jan', name: 'Jan25', slides: [{ id: 'j25', name: 'J25', width: 500, height: 500 }] }) },
    ],
  });

  const res = await h.runCalendarBatch(archive.bytes, { bindProject: true });
  assert.equal(res.summary?.status, 'completed');
  assertPageGeometryValid(page);

  const monthNames = page.children.filter(c => c.type === 'SECTION').map(c => c.name);
  assert.ok(monthNames.some(n => n.startsWith('Февраль 2024')));
  assert.ok(monthNames.some(n => n.startsWith('Январь 2025')));
  assert.ok(monthNames.some(n => n.startsWith('Декабрь 2025')));
  assert.ok(monthNames.some(n => n.startsWith('Январь 2026')));

  const dec25 = page.children.find(c => c.name.startsWith('Декабрь 2025'))!;
  const jan26 = page.children.find(c => c.name.startsWith('Январь 2026'))!;
  assert.ok(dec25.children.some(w => w.name === '29–31 декабря'));
  assert.ok(jan26.children.some(w => w.name === '1–4 января'));
});

test('calendar layout: unmanaged sections with identical names and rotated obstacles are never captured or moved', async () => {
  const h = createHarness();
  const page = h.host.api.currentPage;
  const project = { id: 'proj-obstacles', name: 'Obstacles' };

  // Place unmanaged user section named "Январь" directly at ORIGIN_X, ORIGIN_Y!
  const fakeJan = h.host.api.createSection();
  fakeJan.name = 'Январь';
  fakeJan.x = CALENDAR_LAYOUT_CONSTANTS.ORIGIN_X;
  fakeJan.y = CALENDAR_LAYOUT_CONSTANTS.ORIGIN_Y;
  fakeJan.resizeWithoutConstraints(1200, 900);

  const fakeJanChild = h.host.api.createFrame();
  fakeJanChild.name = 'Личный макет';
  fakeJan.appendChild(fakeJanChild);
  fakeJanChild.x = 40;
  fakeJanChild.y = 40;
  fakeJanChild.resize(300, 300);

  const rotatedUserFrame = h.host.api.createFrame();
  rotatedUserFrame.name = 'Повёрнутый объект';
  rotatedUserFrame.resize(500, 300);
  rotatedUserFrame.relativeTransform = [[0, -1, CALENDAR_LAYOUT_CONSTANTS.ORIGIN_X + 2200], [1, 0, CALENDAR_LAYOUT_CONSTANTS.ORIGIN_Y + 100]];

  const archive = buildBatchArchive({
    jobId: 'obs-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'o1', title: 'O1', createdAt: '2026-01-14T10:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'o1', name: 'O1', slides: [{ id: 'o1-s1', name: 'O1', width: 900, height: 700 }] }) },
    ],
  });

  const res = await h.runCalendarBatch(archive.bytes, { bindProject: true });
  assert.equal(res.summary?.status, 'completed');
  assertPageGeometryValid(page);

  // User section untouched, NOT renamed, NOT resized, NO imported children added to it
  assert.equal(fakeJan.name, 'Январь');
  assert.equal(fakeJan.x, CALENDAR_LAYOUT_CONSTANTS.ORIGIN_X);
  assert.equal(fakeJan.y, CALENDAR_LAYOUT_CONSTANTS.ORIGIN_Y);
  assert.equal(fakeJan.width, 1200);
  assert.equal(fakeJan.height, 900);
  assert.equal(fakeJan.children.length, 1);
  assert.equal(fakeJan.children[0], fakeJanChild);

  const managedJan = page.children.find(
    c => c.type === 'SECTION' && c !== fakeJan && parseBatchNodeMeta(c.getPluginData(BATCH_NODE_KEY))?.k === 'cal:m:2026-01',
  )!;
  assert.ok(managedJan);
  assert.ok(res.summary!.diagnostics.some(d => d.code === 'batch.calendar-chronology-fallback'));
});

test('calendar layout: incomplete cross-page index and corrupt pluginData fail closed before mutation', async () => {
  const h = createHarness();
  const page1 = h.host.api.currentPage;
  const project = { id: 'proj-guard', name: 'Guard' };

  const archive = buildBatchArchive({
    jobId: 'g-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'g1', title: 'G1', createdAt: '2026-01-12T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'g1', name: 'G1', slides: [{ id: 'g1-s1', name: 'G1', width: 400, height: 300 }] }) },
    ],
  });

  // 1. Add unloaded page whose loadAsync throws -> calendar mode MUST fail closed with batch.index-incomplete
  const badPage = h.host.addPage('Broken Page', false);
  badPage.loadAsync = async () => { throw new Error('disk load error'); };
  const failLoad = await h.runCalendarBatch(archive.bytes, { expectBeginError: true });
  assert.equal(failLoad.preview.indexScope, 'partial');
  assert.equal(failLoad.preview.indexDetail?.failedPages, 1);
  assert.equal(failLoad.beginErr?.diagnostics[0].code, 'batch.index-incomplete');
  assert.equal(page1.children.length, 0);

  // Repair loadAsync, inject corrupt pluginData on a frame -> MUST fail closed with batch.identity-ambiguous
  badPage.loadAsync = async () => { badPage._setLoaded(true); };
  const corruptNode = h.host.api.createFrame();
  corruptNode.setPluginData(BATCH_NODE_KEY, '{corrupt-json');
  const failCorrupt = await h.runCalendarBatch(archive.bytes, { expectBeginError: true });
  assert.equal(failCorrupt.preview.indexScope, 'partial');
  assert.equal(failCorrupt.preview.indexDetail?.corruptMetaNodes, 1);
  assert.equal(failCorrupt.beginErr?.diagnostics[0].code, 'batch.identity-ambiguous');
  assert.equal(page1.children.length, 1); // only corruptNode itself
});

test('calendar layout: injected host failures roll back only failing doc and restore parent sizes; cancel & page switch safe', async () => {
  const h = createHarness();
  const page = h.host.api.currentPage;
  const project = { id: 'proj-rb', name: 'Rollback' };

  const d1 = makeCardBytes({ id: 'rb1', name: 'RB1', slides: [{ id: 'rb1-s1', name: 'RB1', width: 400, height: 300 }] });
  const d2 = makeCardBytes({ id: 'rb2', name: 'RB2', slides: [{ id: 'rb2-s1', name: 'RB2', width: 400, height: 300 }] });
  const d3 = makeCardBytes({ id: 'rb3', name: 'RB3', slides: [{ id: 'rb3-s1', name: 'RB3', width: 400, height: 500 }] });

  const archive1 = buildBatchArchive({
    jobId: 'rb-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'rb1', title: 'RB1', createdAt: '2026-01-12T10:00:00Z', revisionId: 'r1', kartofxBytes: d1 },
    ],
  });
  const first = await h.runCalendarBatch(archive1.bytes, { bindProject: true });
  assert.equal(first.summary?.status, 'completed');
  const jan = page.children.find(c => c.name === 'Январь')!;
  const janBefore = { w: jan.width, h: jan.height };

  // Inject commitUndo failure on doc 2 (creates new day inside existing Jan/W3, then fails AFTER applyImport!)
  h.host.faults.undo = true;
  const archive2 = buildBatchArchive({
    jobId: 'rb-2',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'rb2', title: 'RB2', createdAt: '2026-01-14T10:00:00Z', revisionId: 'r1', kartofxBytes: d2 },
    ],
  });
  const bindingBefore = h.host.api.root.getPluginData(BATCH_BINDING_KEY);
  const failedCommit = await h.runCalendarBatch(archive2.bytes);
  assert.equal(failedCommit.summary?.status, 'failed');
  assert.equal(failedCommit.summary?.imported, 0);
  assert.equal(failedCommit.summary?.failed, 1);
  // Newly created day "14.01.26" must be completely rolled back and Jan restored!
  assert.equal(collectAllNodes(page).some(n => n.name === '14.01.26'), false);
  assert.equal(jan.width, janBefore.w);
  assert.equal(jan.height, janBefore.h);
  assert.equal(h.host.api.root.getPluginData(BATCH_BINDING_KEY), bindingBefore);
  assertPageGeometryValid(page);

  // Inject applyImport 'append' failure on doc 3, while clearing undo fault
  h.host.faults.undo = false;
  const archive3 = buildBatchArchive({
    jobId: 'rb-3',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'rb2', title: 'RB2', createdAt: '2026-01-14T10:00:00Z', revisionId: 'r1', kartofxBytes: d2 },
      { documentId: 'rb3', title: 'RB3', createdAt: '2026-02-05T10:00:00Z', revisionId: 'r1', kartofxBytes: d3 },
    ],
  });
  const partialRes = await h.runCalendarBatch(archive3.bytes, { faultOnDoc: new Map([[1, 'append']]) });
  assert.equal(partialRes.summary?.status, 'partial');
  assert.equal(partialRes.summary?.imported, 1);
  assert.equal(partialRes.summary?.failed, 1);
  assert.equal(page.children.some(c => c.name === 'Февраль'), false);
  assert.equal(collectAllNodes(page).some(n => n.name === '14.01.26'), true);
  assertPageGeometryValid(page);

  // Re-run archive3 without fault: only rb3 is imported!
  const resumed = await h.runCalendarBatch(archive3.bytes);
  assert.equal(resumed.preview.counts.skippedDuplicateCount, 1);
  assert.equal(resumed.preview.counts.newCount, 1);
  assert.equal(resumed.summary?.status, 'completed');
  assert.equal(resumed.summary?.imported, 1);
  assert.equal(page.children.some(c => c.name === 'Февраль'), true);
  assertPageGeometryValid(page);

  // Manual page switch mid-batch aborts cleanly without touching the new page
  const archiveSwitch = buildBatchArchive({
    jobId: 'rb-switch',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'sw1', title: 'SW1', createdAt: '2026-03-10T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'sw1', name: 'SW1', slides: [{ id: 'sw1-s1', name: 'SW1', width: 400, height: 300 }] }) },
    ],
  });
  const sw = await h.runCalendarBatch(archiveSwitch.bytes, { switchPageAfterDoc: 0 });
  assert.equal(sw.abortedError?.diagnostics[0].code, 'operation.context');
  assert.notEqual(h.host.api.currentPage, page);
  assert.equal(h.host.api.currentPage.children.length, 0);
});

test('calendar layout: createSection and resizeWithoutConstraints failures roll back cleanly', async () => {
  const h = createHarness();
  const page = h.host.api.currentPage;
  const project = { id: 'proj-sec-fail', name: 'SecFail' };

  const origCreateSection = h.host.api.createSection;
  let sectionCount = 0;
  // Fail on the 2nd createSection (Week creation after Month created!)
  h.host.api.createSection = () => {
    sectionCount++;
    if (sectionCount === 2) throw new Error('host createSection failed');
    return origCreateSection();
  };

  const archive = buildBatchArchive({
    jobId: 'sf-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'sf1', title: 'SF1', createdAt: '2026-01-12T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'sf1', name: 'SF1', slides: [{ id: 'sf1-s1', name: 'SF1', width: 400, height: 300 }] }) },
    ],
  });

  const failedRes = await h.runCalendarBatch(archive.bytes, { bindProject: true });
  assert.equal(failedRes.summary?.status, 'failed');
  assert.equal(page.children.length, 0, 'Empty Month section must be rolled back on Week createSection failure');

  // Restore createSection, succeed, then fail resizeWithoutConstraints on next doc
  h.host.api.createSection = origCreateSection;
  const okRes = await h.runCalendarBatch(archive.bytes);
  assert.equal(okRes.summary?.status, 'completed');
  const jan = page.children.find(c => c.name === 'Январь')!;
  const origJanResize = jan.resizeWithoutConstraints.bind(jan);
  const janSize = { w: jan.width, h: jan.height };
  jan.resizeWithoutConstraints = () => { throw new Error('resize refused'); };

  const archive2 = buildBatchArchive({
    jobId: 'sf-2',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'sf2', title: 'SF2', createdAt: '2026-01-14T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'sf2', name: 'SF2', slides: [{ id: 'sf2-s1', name: 'SF2', width: 400, height: 300 }] }) },
    ],
  });
  const resizeFail = await h.runCalendarBatch(archive2.bytes);
  assert.equal(resizeFail.summary?.status, 'failed');
  assert.equal(collectAllNodes(page).some(n => n.name === '14.01.26'), false);
  assert.equal(jan.width, janSize.w);
  assert.equal(jan.height, janSize.h);
  jan.resizeWithoutConstraints = origJanResize;
  assertPageGeometryValid(page);
});

test('calendar layout: full canvas triggers explicit batch.canvas-no-space preserving prior imports', async () => {
  const h = createHarness();
  const page = h.host.api.currentPage;
  const project = { id: 'proj-full', name: 'Full' };

  const d1 = makeCardBytes({ id: 'fc1', name: 'FC1', slides: [{ id: 'fc1-s1', name: 'FC1', width: 500, height: 400 }] });
  const b1 = buildBatchArchive({
    jobId: 'fc-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'fc1', title: 'FC1', createdAt: '2026-01-12T10:00:00Z', revisionId: 'r1', kartofxBytes: d1 },
    ],
  });
  const ok = await h.runCalendarBatch(b1.bytes, { bindProject: true });
  assert.equal(ok.summary?.status, 'completed');

  // Surround the canvas so NO safe slot remains for February inside [-60000, +60000]
  const jan = page.children.find(c => c.name === 'Январь')!;
  const rightEdge = Math.ceil(jan.x + jan.width + 64);
  const bottomEdge = Math.ceil(jan.y + jan.height + 64);

  const blocker = h.host.api.createFrame();
  blocker.name = 'Giant Blocker';
  blocker.x = rightEdge;
  blocker.y = DEFAULT_SAFE_CANVAS_BOUNDS.minY;
  blocker.resize(DEFAULT_SAFE_CANVAS_BOUNDS.maxX - rightEdge, DEFAULT_SAFE_CANVAS_BOUNDS.maxY - DEFAULT_SAFE_CANVAS_BOUNDS.minY);
  const blockerLeft = h.host.api.createFrame();
  blockerLeft.name = 'Left Blocker';
  blockerLeft.x = DEFAULT_SAFE_CANVAS_BOUNDS.minX;
  blockerLeft.y = DEFAULT_SAFE_CANVAS_BOUNDS.minY;
  blockerLeft.resize(jan.x - DEFAULT_SAFE_CANVAS_BOUNDS.minX, DEFAULT_SAFE_CANVAS_BOUNDS.maxY - DEFAULT_SAFE_CANVAS_BOUNDS.minY);
  const blockerBelow = h.host.api.createFrame();
  blockerBelow.name = 'Below Blocker';
  blockerBelow.x = jan.x;
  blockerBelow.y = bottomEdge;
  blockerBelow.resize(rightEdge - jan.x, DEFAULT_SAFE_CANVAS_BOUNDS.maxY - bottomEdge);
  const blockerAbove = h.host.api.createFrame();
  blockerAbove.name = 'Above Blocker';
  blockerAbove.x = jan.x;
  blockerAbove.y = DEFAULT_SAFE_CANVAS_BOUNDS.minY;
  blockerAbove.resize(rightEdge - jan.x, jan.y - DEFAULT_SAFE_CANVAS_BOUNDS.minY);

  const d2 = makeCardBytes({ id: 'fc2', name: 'FC2', slides: [{ id: 'fc2-s1', name: 'FC2', width: 500, height: 400 }] });
  const b2 = buildBatchArchive({
    jobId: 'fc-2',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'fc2', title: 'FC2', createdAt: '2026-02-10T10:00:00Z', revisionId: 'r1', kartofxBytes: d2 },
    ],
  });
  const noSpaceRes = await h.runCalendarBatch(b2.bytes);
  assert.equal(noSpaceRes.summary?.status, 'failed');
  assert.equal(noSpaceRes.summary?.diagnostics[0].code, 'batch.canvas-no-space');
  // Prior import FC1 remains completely intact!
  assert.ok(collectAllNodes(page).some(n => n.name === 'FC1'));
});

test('calendar layout: partial-series retry restores only missing slide without duplicates or moving surviving slides', async () => {
  const h = createHarness();
  const page = h.host.api.currentPage;
  const project = { id: 'proj-cal-partial', name: 'CalPartial' };
  const seriesBytes = makeCardBytes({
    id: 'cp-ser',
    name: 'Календарная серия',
    slides: [
      { id: 'cp-1', name: 'S1', width: 400, height: 400 },
      { id: 'cp-2', name: 'S2', width: 500, height: 400 },
      { id: 'cp-3', name: 'S3', width: 450, height: 400 },
    ],
  });
  const archive = buildBatchArchive({
    jobId: 'cp-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'cp-ser', title: 'Календарная серия', createdAt: '2026-01-14T10:00:00Z', revisionId: 'r1', kartofxBytes: seriesBytes },
    ],
  });

  const first = await h.runCalendarBatch(archive.bytes, { bindProject: true });
  assert.equal(first.summary?.status, 'completed');
  assert.equal(first.summary?.framesCreated, 3);

  const frames = collectAllNodes(page).filter(n => n.type === 'FRAME');
  frames[1].remove(); // delete middle slide cp-2
  frames[0].name = 'Ручное имя S1';

  const retry = await h.runCalendarBatch(archive.bytes);
  assert.equal(retry.preview.counts.retryCount, 1);
  assert.equal(retry.summary?.framesCreated, 1);
  assert.equal(frames[0].name, 'Ручное имя S1');
  const after = collectAllNodes(page).filter(n => n.type === 'FRAME');
  assert.equal(after.length, 3);
  assert.ok(after.some(f => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'cp-2'));
  assertPageGeometryValid(page);
});

// =============================================================================
// C8.1-R1 deterministic regression tests (ChatGPT review findings 1..6)
// =============================================================================

test('P1-R1-1: moving surviving slide to another page between batch-ready and doc apply does not duplicate it', async () => {
  const h = createHarness();
  const page1 = h.host.api.currentPage;
  // Add page2 as unloaded (so mockHost keeps internal active page as page1), then mark loaded
  const page2 = h.host.addPage('Page 2', false);
  page2._setLoaded(true);

  const project = { id: 'proj-r1-1a', name: 'R1-1a' };
  const seriesBytes = makeCardBytes({
    id: 'r11-ser',
    name: 'Серия 2',
    slides: [
      { id: 'r11-s1', name: 'S1', width: 400, height: 300 },
      { id: 'r11-s2', name: 'S2', width: 400, height: 300 },
    ],
  });
  const archive = buildBatchArchive({
    jobId: 'r11-j1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'r11-ser', title: 'Серия 2', createdAt: '2026-01-12T10:00:00Z', revisionId: 'r1', kartofxBytes: seriesBytes },
    ],
  });

  // Initial import of both slides on page1
  const first = await h.runCalendarBatch(archive.bytes, { bindProject: true });
  assert.equal(first.summary?.imported, 1);
  assert.equal(first.summary?.framesCreated, 2);

  // Delete S2 so only S1 remains on page1
  const frames = collectAllNodes(page1).filter(n => n.type === 'FRAME');
  const s1 = frames.find(f => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r11-s1')!;
  const s2 = frames.find(f => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r11-s2')!;
  assert.ok(s1 && s2);
  s2.remove();

  // Start second batch session: batch-begin caches empty page2
  const inspected = inspectBatchArchive(archive.bytes);
  const { manifest, packages } = inspected;
  const doc = manifest.documents[0];
  const docBytes = packages.get(doc.packagePath)!;
  const cal = resolveCalendarHierarchy(doc, 0);
  const bucket = resolveCalendarBucket(doc, 'calendar', 0);

  h.open({
    kind: 'batch-begin',
    jobId: 'r11-j2',
    project,
    grouping: 'calendar',
    policy: 'keep-new-revision',
    bindProject: false,
    stopOnError: false,
    totalDocuments: 1,
    calendarYears: [2026],
  });
  await h.wait('batch-ready');

  // Move surviving S1 from page1 -> page2 AFTER batch-ready (currentPage.id stays page1!)
  h.host.moveToPage(s1, page2);

  h.send({
    kind: 'batch-doc-start',
    docIndex: 0,
    documentId: doc.documentId,
    title: doc.title,
    docKind: doc.kind,
    isSeries: doc.isSeries,
    revisionId: doc.revisionId,
    contentFingerprint: doc.contentFingerprint,
    bucketKey: bucket.bucketKey,
    bucketLabel: bucket.bucketLabel,
    parentKey: bucket.parentKey ?? undefined,
    parentLabel: bucket.parentLabel ?? undefined,
    calendar: toWireCalendar(cal),
    slideCount: doc.slideCount,
    size: docBytes.length,
    sha: sha256Hex(docBytes),
    acceptWarnings: true,
    fault: '',
  });
  await h.wait('ack');
  for (let offset = 0; offset < docBytes.length; offset += CHUNK) {
    h.send({ kind: 'chunk', offset, bytes: nextChunk(docBytes, offset, CHUNK) });
    await h.wait('ack');
  }
  h.send({ kind: 'batch-doc-finish' });
  const done = await h.wait('batch-doc-done');

  h.send({ kind: 'batch-complete', cancelled: false });
  await h.wait('batch-summary');

  assert.equal(done.status, 'imported');
  assert.equal(done.reason, 'incomplete-retry');
  assert.equal(done.frameCount, 1, 'Must restore only missing S2, never duplicate S1');

  const allFrames = [
    ...collectAllNodes(page1).filter(n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.d === 'r11-ser'),
    ...collectAllNodes(page2).filter(n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.d === 'r11-ser'),
  ];
  assert.equal(allFrames.length, 2, 'Total frames across both pages must be 2 (zero duplicates)');
  const slideIds = allFrames.map(f => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l).sort();
  assert.deepEqual(slideIds, ['r11-s1', 'r11-s2']);
});

test('P1-R1-1: async drift during font check re-validates all pages before mutation', async () => {
  const makeTwoPageHost = () => {
    const h = createHarness();
    const page1 = h.host.api.currentPage;
    const page2 = h.host.addPage('Page 2', false);
    page2._setLoaded(true);
    return { h, page1, page2 };
  };

  const makeTwoSlideArchive = (projectId: string, docId: string) => {
    const base = minimalFixture();
    base.createdAt = '2026-01-12T10:00:00.000Z';
    const doc = base.documents[0];
    doc.id = docId;
    doc.name = 'Async Drift';
    doc.kind = 'card';
    const fontBase = { font: { family: 'Inter', style: 'Regular' }, size: 12, lineHeight: 'auto' as const, letterSpacing: 0, decoration: 'NONE' as const };
    doc.slides = [
      { id: `${docId}-s1`, name: 'S1', width: 400, height: 300 },
      { id: `${docId}-s2`, name: 'S2', width: 400, height: 300 },
    ].map(s => ({
      ...doc.slides[0],
      id: s.id,
      name: s.name,
      width: s.width,
      height: s.height,
      background: { color: '#ffffff', opacity: 1 },
      nodes: [{
        kind: 'text',
        id: s.id + '-txt',
        name: 'Text',
        visible: true,
        locked: false,
        w: 200,
        h: 40,
        transform: [[1, 0, 10], [0, 1, 10]],
        opacity: 1,
        text: { value: 'Hi', base: fontBase, align: 'LEFT', vertical: 'TOP', runs: [] },
      }],
    }));
    const seriesBytes = encodeExchange(base).bytes;
    return buildBatchArchive({
      jobId: `j-${docId}`,
      project: { id: projectId, name: projectId },
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [
        { documentId: docId, title: 'Async Drift', createdAt: '2026-01-12T10:00:00Z', revisionId: 'r1', kartofxBytes: seriesBytes },
      ],
    });
  };

  const cloneMetaNode = (page: any, h: ReturnType<typeof createHarness>, meta: Record<string, unknown>) => {
    const f = h.host.api.createFrame();
    f.setPluginData(BATCH_NODE_KEY, JSON.stringify(meta));
    h.host.moveToPage(f, page);
    return f;
  };

  // (1) Full document appears on page2 during fonts -> skipped exact-duplicate, 0 frames created
  {
    const { h, page1, page2 } = makeTwoPageHost();
    const arch = makeTwoSlideArchive('p-drift-full', 'df1');
    const doc = arch.manifest.documents[0];
    let triggered = false;
    h.host.faults.load = async () => {
      if (triggered) return;
      triggered = true;
      cloneMetaNode(page2, h, { s: 1, t: 'frame', p: 'p-drift-full', d: doc.documentId, l: 'df1-s1', i: 0, c: 2, r: 'r1', f: doc.contentFingerprint, b: 'cal:d:2026-01-12' });
      cloneMetaNode(page2, h, { s: 1, t: 'frame', p: 'p-drift-full', d: doc.documentId, l: 'df1-s2', i: 1, c: 2, r: 'r1', f: doc.contentFingerprint, b: 'cal:d:2026-01-12' });
    };
    const res = await h.runCalendarBatch(arch.bytes, { bindProject: true });
    assert.equal(triggered, true);
    assert.equal(res.docOutcomes[0].status, 'skipped');
    assert.equal(res.docOutcomes[0].reason, 'exact-duplicate');
    assert.equal(res.docOutcomes[0].frameCount, 0);
    assert.equal(page1.children.length, 0);
  }

  // (2) One slide S1 appears on page2 during fonts -> only S2 created
  {
    const { h, page2 } = makeTwoPageHost();
    const arch = makeTwoSlideArchive('p-drift-one', 'do1');
    const doc = arch.manifest.documents[0];
    let triggered = false;
    h.host.faults.load = async () => {
      if (triggered) return;
      triggered = true;
      cloneMetaNode(page2, h, { s: 1, t: 'frame', p: 'p-drift-one', d: doc.documentId, l: 'do1-s1', i: 0, c: 2, r: 'r1', f: doc.contentFingerprint, b: 'cal:d:2026-01-12' });
    };
    const res = await h.runCalendarBatch(arch.bytes, { bindProject: true });
    assert.equal(triggered, true);
    assert.equal(res.docOutcomes[0].status, 'imported');
    assert.equal(res.docOutcomes[0].reason, 'incomplete-retry');
    assert.equal(res.docOutcomes[0].frameCount, 1);
  }

  // (3) Surviving S1 moved page1 -> page2 during fonts -> only S2 created
  {
    const { h, page1, page2 } = makeTwoPageHost();
    const arch = makeTwoSlideArchive('p-drift-move', 'dm1');
    const doc = arch.manifest.documents[0];
    const s1 = cloneMetaNode(page1, h, { s: 1, t: 'frame', p: 'p-drift-move', d: doc.documentId, l: 'dm1-s1', i: 0, c: 2, r: 'r1', f: doc.contentFingerprint, b: 'cal:d:2026-01-12' });
    let triggered = false;
    h.host.faults.load = async () => {
      if (triggered) return;
      triggered = true;
      h.host.moveToPage(s1, page2);
    };
    const res = await h.runCalendarBatch(arch.bytes, { bindProject: true });
    assert.equal(triggered, true);
    assert.equal(res.docOutcomes[0].status, 'imported');
    assert.equal(res.docOutcomes[0].reason, 'incomplete-retry');
    assert.equal(res.docOutcomes[0].frameCount, 1);
  }

  // (4) Surviving S1 deleted during fonts -> both S1 and S2 imported
  {
    const { h, page1 } = makeTwoPageHost();
    const arch = makeTwoSlideArchive('p-drift-del', 'dd1');
    const doc = arch.manifest.documents[0];
    const s1 = cloneMetaNode(page1, h, { s: 1, t: 'frame', p: 'p-drift-del', d: doc.documentId, l: 'dd1-s1', i: 0, c: 2, r: 'r1', f: doc.contentFingerprint, b: 'cal:d:2026-01-12' });
    let triggered = false;
    h.host.faults.load = async () => {
      if (triggered) return;
      triggered = true;
      s1.remove();
    };
    const res = await h.runCalendarBatch(arch.bytes, { bindProject: true });
    assert.equal(triggered, true);
    assert.equal(res.docOutcomes[0].status, 'imported');
    assert.equal(res.docOutcomes[0].reason, 'new');
    assert.equal(res.docOutcomes[0].frameCount, 2);
  }

  // (5) Corrupt metadata appears on page2 during fonts -> fail-closed batch.identity-ambiguous
  {
    const { h, page1, page2 } = makeTwoPageHost();
    const arch = makeTwoSlideArchive('p-drift-corrupt', 'dc1');
    let triggered = false;
    h.host.faults.load = async () => {
      if (triggered) return;
      triggered = true;
      const bad = h.host.api.createFrame();
      bad.setPluginData(BATCH_NODE_KEY, '{corrupt');
      h.host.moveToPage(bad, page2);
    };
    const res = await h.runCalendarBatch(arch.bytes, { bindProject: true });
    assert.equal(triggered, true);
    assert.equal(res.docOutcomes[0].status, 'failed');
    assert.equal(res.docOutcomes[0].frameCount, 0);
    assert.equal(res.docOutcomes[0].diagnostics[0].code, 'batch.identity-ambiguous');
    assert.equal(page1.children.length, 0);
  }
});

test('P1-R1-2: partial-series retry never resizes unmanaged manual ancestor section', async () => {
  const makeSetup = async (blockOriginalSlot: boolean) => {
    const h = createHarness();
    const page = h.host.api.currentPage;
    const project = { id: blockOriginalSlot ? 'proj-r1-2b' : 'proj-r1-2a', name: 'Manual Ancestor' };
    const seriesBytes = makeCardBytes({
      id: 'r12-ser',
      name: 'Серия 3',
      slides: [
        { id: 'r12-s1', name: 'S1', width: 400, height: 400 },
        { id: 'r12-s2', name: 'S2', width: 500, height: 400 },
        { id: 'r12-s3', name: 'S3', width: 450, height: 400 },
      ],
    });
    const archive = buildBatchArchive({
      jobId: 'r12-j1',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [
        { documentId: 'r12-ser', title: 'Серия 3', createdAt: '2026-01-14T10:00:00Z', revisionId: 'r1', kartofxBytes: seriesBytes },
      ],
    });
    await h.runCalendarBatch(archive.bytes, { bindProject: true });

    const seriesSec = collectAllNodes(page).find(
      n => n.type === 'SECTION' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.t === 'series',
    )!;
    assert.ok(seriesSec);
    assert.equal(seriesSec.width, 1494);
    assert.equal(seriesSec.height, 480);

    // Move managed series into a user-created unmanaged SECTION (no BATCH_NODE_KEY)
    const manual = h.host.api.createSection();
    manual.name = 'Ручная папка владельца';
    manual.x = -20_000;
    manual.y = -20_000;
    manual.resizeWithoutConstraints(1574, 560);
    manual.appendChild(seriesSec);
    seriesSec.x = 40;
    seriesSec.y = 40;

    // Delete middle slide S2
    const s2 = seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r12-s2')!;
    s2.remove();

    let manualBlocker: any;
    if (blockOriginalSlot) {
      manualBlocker = h.host.api.createRectangle();
      manualBlocker.name = 'Заметка в слоте S2';
      seriesSec.appendChild(manualBlocker);
      manualBlocker.x = 472;
      manualBlocker.y = 40;
      manualBlocker.resize(500, 400);
    }

    return { h, page, archive, manual, seriesSec, manualBlocker };
  };

  // Scenario A: original slot inside seriesSection is free -> S2 restored in place, manual & series untouched in size
  {
    const { h, archive, manual, seriesSec } = await makeSetup(false);
    const retry = await h.runCalendarBatch(archive.bytes);
    assert.equal(retry.summary?.status, 'completed');
    assert.equal(retry.summary?.framesCreated, 1);

    assert.equal(manual.width, 1574);
    assert.equal(manual.height, 560);
    assert.equal(manual.x, -20_000);
    assert.equal(manual.y, -20_000);
    assert.equal(manual.name, 'Ручная папка владельца');
    assert.equal(manual.getPluginData(BATCH_NODE_KEY), '');
    assert.equal(seriesSec.width, 1494);
    assert.equal(seriesSec.height, 480);

    const restoredS2 = seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r12-s2')!;
    assert.ok(restoredS2);
    assert.equal(restoredS2.x, 472);
  }

  // Scenario B: original slot blocked by manual note -> neither manual nor series resized, S2 placed as complement in period
  {
    const { h, page, archive, manual, seriesSec, manualBlocker } = await makeSetup(true);
    const retry = await h.runCalendarBatch(archive.bytes);
    assert.equal(retry.summary?.status, 'completed');
    assert.equal(retry.summary?.framesCreated, 1);

    assert.equal(manual.width, 1574, 'Manual section width must never change');
    assert.equal(manual.height, 560, 'Manual section height must never change');
    assert.equal(manual.x, -20_000);
    assert.equal(manual.y, -20_000);
    assert.equal(manual.name, 'Ручная папка владельца');
    assert.equal(manual.getPluginData(BATCH_NODE_KEY), '');
    assert.equal(seriesSec.width, 1494, 'Series section must not expand inside unmanaged manual ancestor');
    assert.equal(seriesSec.height, 480);
    assert.equal(manualBlocker.x, 472);

    const restoredS2 = collectAllNodes(page).find(
      n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.l === 'r12-s2',
    )!;
    assert.ok(restoredS2);
    assert.notEqual(restoredS2.parent, seriesSec);
    assert.match(restoredS2.parent.name, /\(дополнение\)/);
    assert.ok(retry.summary!.diagnostics.some(d => d.code === 'batch.partial-series-complement'));
    assertPageGeometryValid(page);
  }
});

test('P2-R1-3: restoring deleted middle slide keeps exact original S1->S2->S3 coordinates and falls back to complement when gap closed', async () => {
  // Scenario A: exact gap preserved -> S2 restored to x=472
  {
    const h = createHarness();
    const page = h.host.api.currentPage;
    const project = { id: 'proj-r1-3a', name: 'R1-3a' };
    const seriesBytes = makeCardBytes({
      id: 'r13-ser',
      name: 'Серия порядок',
      slides: [
        { id: 'r13-s1', name: 'S1', width: 400, height: 400 },
        { id: 'r13-s2', name: 'S2', width: 500, height: 400 },
        { id: 'r13-s3', name: 'S3', width: 450, height: 400 },
      ],
    });
    const archive = buildBatchArchive({
      jobId: 'r13-j1',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [
        { documentId: 'r13-ser', title: 'Серия порядок', createdAt: '2026-01-14T10:00:00Z', revisionId: 'r1', kartofxBytes: seriesBytes },
      ],
    });
    await h.runCalendarBatch(archive.bytes, { bindProject: true });

    const seriesSec = collectAllNodes(page).find(
      n => n.type === 'SECTION' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.t === 'series',
    )!;
    const origW = seriesSec.width;
    const origH = seriesSec.height;
    const s1 = seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r13-s1')!;
    const s2 = seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r13-s2')!;
    const s3 = seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r13-s3')!;
    assert.deepEqual([s1.x, s2.x, s3.x], [40, 472, 1004]);

    s2.remove();
    const retry = await h.runCalendarBatch(archive.bytes);
    assert.equal(retry.summary?.status, 'completed');
    assert.equal(retry.summary?.framesCreated, 1);

    const restoredS2 = seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r13-s2')!;
    assert.ok(restoredS2, 'S2 must be restored inside the original seriesSection');
    assert.equal(s1.x, 40);
    assert.equal(restoredS2.x, 472, 'Restored middle slide must return to exact original X=472');
    assert.equal(s3.x, 1004);
    assert.ok(s1.x < restoredS2.x && restoredS2.x < s3.x, 'Visual order must stay S1 -> S2 -> S3');
    assert.equal(seriesSec.width, origW);
    assert.equal(seriesSec.height, origH);
    assertPageGeometryValid(page);
  }

  // Scenario B: S3 manually shifted left closing gap -> S2 must NOT be appended as S1->S3->S2
  {
    const h = createHarness();
    const page = h.host.api.currentPage;
    const project = { id: 'proj-r1-3b', name: 'R1-3b' };
    const seriesBytes = makeCardBytes({
      id: 'r13b-ser',
      name: 'Серия сдвинута',
      slides: [
        { id: 'r13b-s1', name: 'S1', width: 400, height: 400 },
        { id: 'r13b-s2', name: 'S2', width: 500, height: 400 },
        { id: 'r13b-s3', name: 'S3', width: 450, height: 400 },
      ],
    });
    const archive = buildBatchArchive({
      jobId: 'r13b-j1',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [
        { documentId: 'r13b-ser', title: 'Серия сдвинута', createdAt: '2026-01-14T10:00:00Z', revisionId: 'r1', kartofxBytes: seriesBytes },
      ],
    });
    await h.runCalendarBatch(archive.bytes, { bindProject: true });

    const seriesSec = collectAllNodes(page).find(
      n => n.type === 'SECTION' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.t === 'series',
    )!;
    const s1 = seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r13b-s1')!;
    const s2 = seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r13b-s2')!;
    const s3 = seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'r13b-s3')!;
    s2.remove();
    s3.x = 500;

    const retry = await h.runCalendarBatch(archive.bytes);
    assert.equal(retry.summary?.status, 'completed');
    assert.equal(retry.summary?.framesCreated, 1);
    assert.equal(s1.x, 40);
    assert.equal(s3.x, 500);

    const restoredS2 = collectAllNodes(page).find(
      n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.l === 'r13b-s2',
    )!;
    assert.ok(restoredS2);
    assert.notEqual(restoredS2.parent, seriesSec, 'Must not append S2 out of order after S3');
    assert.match(restoredS2.parent.name, /\(дополнение\)/);
    assert.ok(retry.summary!.diagnostics.some(d => d.code === 'batch.partial-series-complement'));
    assertPageGeometryValid(page);
  }
});

test('P2-R1-4: zero-thickness LINE obstacles, protruding children of unmanaged containers, and unknown bounds are respected', async () => {
  const targetJan = {
    undated: false as const,
    year: 2026,
    month: 1,
    monthKey: 'cal:m:2026-01',
    monthLabel: 'Январь',
    monthSortKey: '2026-01',
    weekKey: 'cal:w:2026-01:2026-W03',
    weekLabel: '12–18 января',
    weekSortKey: '2026-01:12:2026-W03',
    dayKey: 'cal:d:2026-01-12',
    dayLabel: '12.01.26',
    daySortKey: '2026-01-12',
  };

  // Pure planner: vertical & horizontal zero-thickness lines block primary month slot
  for (const lineObs of [
    { x: -49_500, y: -53_800, width: 0, height: 500 },
    { x: -49_900, y: -53_800, width: 500, height: 0 },
  ]) {
    const plan = planCalendarPlacement(
      { allPageRects: [lineObs], months: [], undatedSections: [], anchorYearHint: 2026 },
      targetJan,
      { width: 800, height: 800 },
    );
    assert.equal(plan.mode, 'new-month');
    if (plan.mode === 'new-month') {
      assert.equal(rectsIntersect(plan.monthRect, lineObs, 0), false, `Month intersected line ${JSON.stringify(lineObs)}`);
      assert.equal(plan.usedFallback, true);
    }
  }

  // Mock-host: vertical LINE on page + protruding child of unmanaged unclipped FRAME
  {
    const h = createHarness();
    const page = h.host.api.currentPage;
    const project = { id: 'proj-r1-4', name: 'R1-4' };

    const vLine = h.host.api.createLine();
    vLine.name = 'Вертикальная линия';
    vLine.x = CALENDAR_LAYOUT_CONSTANTS.ORIGIN_X + 500;
    vLine.y = CALENDAR_LAYOUT_CONSTANTS.ORIGIN_Y + 200;
    vLine.resize(0, 500);
    vLine.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1 }];
    vLine.strokeWeight = 4;

    const container = h.host.api.createFrame();
    container.name = 'Необрезанный контейнер';
    container.clipsContent = false;
    container.x = CALENDAR_LAYOUT_CONSTANTS.ORIGIN_X + 100;
    container.y = CALENDAR_LAYOUT_CONSTANTS.ORIGIN_Y + 1200;
    container.resize(200, 200);
    const protruding = h.host.api.createRectangle();
    protruding.name = 'Выступающий объект';
    container.appendChild(protruding);
    protruding.x = 600;
    protruding.y = 0;
    protruding.resize(400, 400);

    const archive = buildBatchArchive({
      jobId: 'r14-j1',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [
        { documentId: 'r14-d1', title: 'D1', createdAt: '2026-01-12T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'r14-d1', name: 'D1', slides: [{ id: 'r14-s1', name: 'S1', width: 800, height: 800 }] }) },
      ],
    });
    const res = await h.runCalendarBatch(archive.bytes, { bindProject: true });
    assert.equal(res.summary?.status, 'completed');

    const month = page.children.find(c => c.type === 'SECTION' && parseBatchNodeMeta(c.getPluginData(BATCH_NODE_KEY))?.r === 'month')!;
    assert.ok(month);
    assert.equal(rectsIntersect(month.absoluteBoundingBox, vLine.absoluteBoundingBox, 0), false);
    assert.equal(rectsIntersect(month.absoluteBoundingBox, protruding.absoluteBoundingBox, 0), false);

    // Rotated LINE inside the day section must not overlap the next card imported into the same day
    const daySec = collectAllNodes(month).find(
      n => n.type === 'SECTION' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.r === 'day',
    )!;
    assert.ok(daySec);
    const dayLine = h.host.api.createLine();
    dayLine.name = 'Повёрнутая линия дня';
    daySec.appendChild(dayLine);
    dayLine.resize(0, 400);
    // Place rotated line in the free area to the right of S1 (848+64=912..1312) where S2 would normally be placed
    dayLine.relativeTransform = [[0, -1, 1320], [1, 0, 80]];
    dayLine.strokes = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 1 }];
    dayLine.strokeWeight = 4;

    const archive2 = buildBatchArchive({
      jobId: 'r14-j2',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [
        { documentId: 'r14-d2', title: 'D2', createdAt: '2026-01-12T12:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'r14-d2', name: 'D2', slides: [{ id: 'r14-s2', name: 'S2', width: 400, height: 300 }] }) },
      ],
    });
    const res2 = await h.runCalendarBatch(archive2.bytes);
    assert.equal(res2.summary?.status, 'completed');
    const card2 = collectAllNodes(daySec).find(n => n.type === 'FRAME' && n.name === 'S2')!;
    assert.ok(card2);
    assert.equal(rectsIntersect(card2.absoluteBoundingBox, dayLine.absoluteBoundingBox, 0), false);
    assertPageGeometryValid(page);
  }

  // Mock-host: unknown node bounds -> fail-closed batch.canvas-no-space
  {
    const h = createHarness();
    const project = { id: 'proj-r1-4-unk', name: 'R1-4-unk' };
    const mystery = h.host.api.createFrame();
    mystery.name = 'Unknown Bounds';
    mystery.x = Number.NaN;
    mystery.y = Number.NaN;
    Object.defineProperty(mystery, 'absoluteBoundingBox', { get: () => null });
    Object.defineProperty(mystery, 'absoluteRenderBounds', { get: () => null });

    const archive = buildBatchArchive({
      jobId: 'r14-ju',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [
        { documentId: 'r14-u1', title: 'U1', createdAt: '2026-01-12T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'r14-u1', name: 'U1', slides: [{ id: 'r14-us1', name: 'S1', width: 400, height: 300 }] }) },
      ],
    });
    const res = await h.runCalendarBatch(archive.bytes, { bindProject: true });
    assert.equal(res.summary?.status, 'failed');
    assert.equal(res.summary?.diagnostics[0].code, 'batch.canvas-no-space');
  }
});

test('P2-R1-5: strict semantic validation rejects corrupt valid-JSON pluginData and inconsistent revision records', async () => {
  const validFp = 'a'.repeat(64);
  const baseFrame = {
    s: 1,
    t: 'frame',
    p: 'proj-1',
    d: 'doc-1',
    l: 'slide-1',
    i: 0,
    c: 1,
    r: 'rev-1',
    f: validFp,
    b: 'cal:d:2026-01-12',
  };

  // Semantically invalid frame/section/series metadata MUST return null
  const invalidPayloads = [
    { ...baseFrame, i: 99, c: 0 },
    { ...baseFrame, i: -1, c: 2 },
    { ...baseFrame, i: 2, c: 2 },
    { ...baseFrame, i: 0.5, c: 2 },
    { ...baseFrame, c: 65 },
    { ...baseFrame, d: '' },
    { ...baseFrame, l: '   ' },
    { ...baseFrame, r: '' },
    { ...baseFrame, b: '' },
    { ...baseFrame, f: 'not-sha256' },
    { s: 1, t: 'section', p: 'proj-1', k: 'cal:m:2026-01', l: 'Январь', n: 0, r: 'month' },
    { s: 1, t: 'section', p: 'proj-1', k: 'cal:m:2026-01', l: 'Январь', n: 1, r: 'day' },
    { s: 1, t: 'section', p: 'proj-1', k: 'cal:m:2026-01', l: 'Январь', n: 1 }, // cal: key without role
    { s: 1, t: 'series', p: 'proj-1', d: 'doc-1', r: 'rev-1', f: 'short' },
  ];
  for (const payload of invalidPayloads) {
    assert.equal(parseBatchNodeMeta(JSON.stringify(payload)), null, `Expected rejection for ${JSON.stringify(payload)}`);
  }

  // Valid legacy C7a section (no r/o/g) and valid frame stay compatible
  assert.ok(parseBatchNodeMeta(JSON.stringify({ s: 1, t: 'section', p: 'proj-1', k: '2026-03-10', l: '10 марта', n: 1 })));
  assert.ok(parseBatchNodeMeta(JSON.stringify(baseFrame)));

  // Mock-host: valid-JSON frame with i=99, c=0 must NOT be classified as complete/exact-duplicate
  const h = createHarness();
  const page = h.host.api.currentPage;
  const project = { id: 'proj-r1-5', name: 'R1-5' };
  const badFrame = h.host.api.createFrame();
  badFrame.setPluginData(BATCH_NODE_KEY, JSON.stringify({ ...baseFrame, p: project.id, d: 'doc-bad', i: 99, c: 0 }));

  const idx = indexManagedPage(page as unknown as PageNode, project.id);
  assert.equal(idx.corruptMetaNodes, 1);
  const [cls] = classifyBatchDocuments(
    [{ documentId: 'doc-bad', revisionId: 'rev-1', contentFingerprint: validFp }],
    idx,
    'keep-new-revision',
  );
  assert.notEqual(cls.reason, 'exact-duplicate');

  // Duplicate slide index with different slideIds -> inconsistent, NOT complete, corruptMetaNodes > 0
  const h2 = createHarness();
  const page2 = h2.host.api.currentPage;
  const f1 = h2.host.api.createFrame();
  const f2 = h2.host.api.createFrame();
  f1.setPluginData(BATCH_NODE_KEY, JSON.stringify({ ...baseFrame, p: project.id, d: 'doc-inc', l: 's1', i: 0, c: 2 }));
  f2.setPluginData(BATCH_NODE_KEY, JSON.stringify({ ...baseFrame, p: project.id, d: 'doc-inc', l: 's2', i: 0, c: 2 }));
  const idx2 = indexManagedPage(page2 as unknown as PageNode, project.id);
  assert.ok(idx2.corruptMetaNodes > 0);
  const incRec = idx2.documents.get('doc-inc')?.[0];
  assert.equal(incRec?.complete, false);

  // Node type mismatch (t:'frame' on SECTION) counts as corrupt
  const h3 = createHarness();
  const secWrong = h3.host.api.createSection();
  secWrong.setPluginData(BATCH_NODE_KEY, JSON.stringify({ ...baseFrame, p: project.id, d: 'doc-type' }));
  const idx3 = indexManagedPage(h3.host.api.currentPage as unknown as PageNode, project.id);
  assert.equal(idx3.corruptMetaNodes, 1);

  // Calendar batch-begin fails closed on semantically corrupt frame
  const archive = buildBatchArchive({
    jobId: 'r15-j1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'doc-bad', title: 'Bad', createdAt: '2026-01-12T10:00:00Z', revisionId: 'rev-1', kartofxBytes: makeCardBytes({ id: 'doc-bad', name: 'Bad', slides: [{ id: 's1', name: 'S1', width: 400, height: 300 }] }) },
    ],
  });
  const failRes = await h.runCalendarBatch(archive.bytes, { expectBeginError: true });
  assert.equal(failRes.beginErr?.diagnostics[0].code, 'batch.identity-ambiguous');
});

test('P2-R1-6: chronological multi-year ordering, natural fallback month names, and bounded vertical slots', async () => {
  // Pure planner: anchorYearHint=2026, sequential 2025-01, 2025-02, 2025-03, 2026-01
  const snapshot: CalendarPageSnapshot = { allPageRects: [], months: [], undatedSections: [], anchorYearHint: 2026 };
  const placedXs = new Map<string, number>();
  for (const [year, month] of [[2025, 1], [2025, 2], [2025, 3], [2026, 1]] as const) {
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    const plan = planCalendarPlacement(snapshot, {
      undated: false,
      year,
      month,
      monthKey: `cal:m:${ym}`,
      monthLabel: ym,
      monthSortKey: ym,
      weekKey: `cal:w:${ym}:${year}-W02`,
      weekLabel: 'W',
      weekSortKey: `${ym}:01:${year}-W02`,
      dayKey: `cal:d:${ym}-01`,
      dayLabel: '01',
      daySortKey: `${ym}-01`,
    }, { width: 800, height: 800 });
    assert.equal(plan.mode, 'new-month');
    if (plan.mode === 'new-month') {
      placedXs.set(ym, plan.monthRect.x);
      snapshot.allPageRects.push({ ...plan.monthRect, id: ym });
      snapshot.months.push({
        id: ym,
        key: `cal:m:${ym}`,
        year,
        month,
        sortKey: ym,
        part: 1,
        onPrimaryGrid: plan.onPrimaryGrid,
        rect: { ...plan.monthRect, id: ym },
        childrenRects: [],
        weeks: [],
      });
    }
  }
  assert.ok(
    placedXs.get('2025-01')! < placedXs.get('2025-02')! &&
    placedXs.get('2025-02')! < placedXs.get('2025-03')! &&
    placedXs.get('2025-03')! < placedXs.get('2026-01')!,
    `Expected strictly ascending X across 2025->2026, got ${JSON.stringify([...placedXs.entries()])}`,
  );

  // Obstacle in primary column: keep the month name and report fallback.
  {
    const h = createHarness();
    const page = h.host.api.currentPage;
    const obs = h.host.api.createFrame();
    obs.name = 'Препятствие';
    obs.x = CALENDAR_LAYOUT_CONSTANTS.ORIGIN_X;
    obs.y = CALENDAR_LAYOUT_CONSTANTS.ORIGIN_Y;
    obs.resize(1200, 900);

    const arch = buildBatchArchive({
      jobId: 'r16-obs',
      project: { id: 'proj-r1-6-obs', name: 'Obs' },
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [
        { documentId: 'o1', title: 'O1', createdAt: '2026-01-12T10:00:00Z', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'o1', name: 'O1', slides: [{ id: 'os1', name: 'S1', width: 800, height: 700 }] }) },
      ],
    });
    const res = await h.runCalendarBatch(arch.bytes, { bindProject: true });
    assert.equal(res.summary?.status, 'completed');
    const month = page.children.find(c => c.type === 'SECTION' && parseBatchNodeMeta(c.getPluginData(BATCH_NODE_KEY))?.r === 'month')!;
    assert.ok(month);
    assertPeriod(month, 'Январь', 'month', 'cal:m:2026-01', 1);
    assert.ok(res.summary!.diagnostics.some(d => d.code === 'batch.calendar-chronology-fallback'));
  }

  // Ordered vertical slot: must check BOTH earlier sibling bottom AND later sibling top
  {
    const dayEarly = { id: 'd1', key: 'cal:d:2026-01-12', sortKey: '2026-01-12', part: 1, rect: { id: 'd1', x: 64, y: 500, width: 500, height: 260 }, childrenRects: [] };
    const dayLate = { id: 'd3', key: 'cal:d:2026-01-14', sortKey: '2026-01-14', part: 1, rect: { id: 'd3', x: 64, y: 832, width: 500, height: 260 }, childrenRects: [] };
    const tightWeekSnap: CalendarPageSnapshot = {
      allPageRects: [{ id: 'm1', x: -50_000, y: -54_000, width: 2000, height: 2000 }],
      undatedSections: [],
      months: [{
        id: 'm1',
        key: 'cal:m:2026-01',
        year: 2026,
        month: 1,
        sortKey: '2026-01',
        part: 1,
        onPrimaryGrid: true,
        rect: { id: 'm1', x: -50_000, y: -54_000, width: 2000, height: 2000 },
        childrenRects: [{ id: 'w1', x: 80, y: 96, width: 1200, height: 1500 }],
        weeks: [{
          id: 'w1',
          key: 'cal:w:2026-01:2026-W03',
          sortKey: '2026-01:12:2026-W03',
          part: 1,
          rect: { id: 'w1', x: 80, y: 96, width: 1200, height: 1500 },
          childrenRects: [dayEarly.rect, dayLate.rect],
          days: [dayEarly, dayLate],
        }],
      }],
    };
    const middleTarget = {
      undated: false as const,
      year: 2026,
      month: 1,
      monthKey: 'cal:m:2026-01',
      monthLabel: 'Январь',
      monthSortKey: '2026-01',
      weekKey: 'cal:w:2026-01:2026-W03',
      weekLabel: '12–18 января',
      weekSortKey: '2026-01:12:2026-W03',
      dayKey: 'cal:d:2026-01-13',
      dayLabel: '13.01.26',
      daySortKey: '2026-01-13',
    };
    const tightPlan = planCalendarPlacement(tightWeekSnap, middleTarget, { width: 300, height: 200 });
    assert.equal(tightPlan.mode, 'new-day-in-week');
    if (tightPlan.mode === 'new-day-in-week') {
      assert.equal(tightPlan.outOfOrder, true, 'Must not mark out-of-order placement above earlier sibling as ordered');
      assert.ok(tightPlan.dayLocalRect.y >= dayLate.rect.y + dayLate.rect.height);
    }

    // With genuine free gap between early (88..348) and late (900..1160), middle (h=328) fits cleanly in order:
    // 348 + 72 = 420, 420 + 328 + 72 = 820 <= 900
    const dayEarlyGap = { ...dayEarly, rect: { ...dayEarly.rect, y: 88, height: 260 } };
    const dayLateGap = { ...dayLate, rect: { ...dayLate.rect, y: 900, height: 260 } };
    const gapSnap: CalendarPageSnapshot = {
      ...tightWeekSnap,
      months: [{
        ...tightWeekSnap.months[0],
        weeks: [{
          ...tightWeekSnap.months[0].weeks[0],
          childrenRects: [dayEarlyGap.rect, dayLateGap.rect],
          days: [dayEarlyGap, dayLateGap],
        }],
      }],
    };
    const gapPlan = planCalendarPlacement(gapSnap, middleTarget, { width: 300, height: 200 });
    assert.equal(gapPlan.mode, 'new-day-in-week');
    if (gapPlan.mode === 'new-day-in-week') {
      assert.equal(gapPlan.outOfOrder, false);
      assert.ok(gapPlan.dayLocalRect.y >= dayEarlyGap.rect.y + dayEarlyGap.rect.height + CALENDAR_LAYOUT_CONSTANTS.DAY_GAP_Y);
      assert.ok(gapPlan.dayLocalRect.y + gapPlan.dayLocalRect.height + CALENDAR_LAYOUT_CONSTANTS.DAY_GAP_Y <= dayLateGap.rect.y);
    }
  }

  // Sequential multi-year mock-host imports: 2025-01..03, then 2026-01, then earlier 2024-02
  {
    const h = createHarness();
    const page = h.host.api.currentPage;
    const project = { id: 'proj-r1-6-my', name: 'MultiYearSeq' };
    const mkArch = (jobId: string, docs: { id: string; ts: string }[]) => buildBatchArchive({
      jobId,
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: docs.map(d => ({
        documentId: d.id,
        title: d.id,
        createdAt: d.ts,
        revisionId: 'r1',
        kartofxBytes: makeCardBytes({ id: d.id, name: d.id, slides: [{ id: d.id + '-s1', name: d.id, width: 600, height: 600 }] }),
      })),
    }).bytes;

    const r1 = await h.runCalendarBatch(mkArch('my-1', [
      { id: 'y25-01', ts: '2025-01-10T10:00:00Z' },
      { id: 'y25-02', ts: '2025-02-10T10:00:00Z' },
      { id: 'y25-03', ts: '2025-03-10T10:00:00Z' },
    ]), { bindProject: true });
    assert.equal(r1.summary?.status, 'completed');

    const r2 = await h.runCalendarBatch(mkArch('my-2', [
      { id: 'y26-01', ts: '2026-01-10T10:00:00Z' },
    ]));
    assert.equal(r2.summary?.status, 'completed');

    const monthsAfter2 = page.children
      .filter(c => c.type === 'SECTION' && parseBatchNodeMeta(c.getPluginData(BATCH_NODE_KEY))?.r === 'month')
      .map(c => ({ key: parseBatchNodeMeta(c.getPluginData(BATCH_NODE_KEY))!.k, x: c.x, y: c.y, name: c.name }));
    const byKey = new Map(monthsAfter2.map(m => [m.key, m]));
    assert.ok(byKey.get('cal:m:2025-01')!.x < byKey.get('cal:m:2025-02')!.x);
    assert.ok(byKey.get('cal:m:2025-02')!.x < byKey.get('cal:m:2025-03')!.x);
    assert.ok(byKey.get('cal:m:2025-03')!.x < byKey.get('cal:m:2026-01')!.x);

    const r3 = await h.runCalendarBatch(mkArch('my-3', [
      { id: 'y24-02', ts: '2024-02-10T10:00:00Z' },
    ]));
    assert.equal(r3.summary?.status, 'completed');
    const feb24 = page.children.find(
      c => c.type === 'SECTION' && parseBatchNodeMeta(c.getPluginData(BATCH_NODE_KEY))?.k === 'cal:m:2024-02',
    )!;
    assert.ok(feb24);
    assertPeriod(feb24, 'Февраль 2024', 'month', 'cal:m:2024-02', 1);
    assert.ok(r3.summary!.diagnostics.some(d => d.code === 'batch.calendar-chronology-fallback'));
    assertPageGeometryValid(page);
  }
});


test('P1-R2-1: restoring a series slide respects external obstacles on the page and ancestor sections', async () => {
  const setup = async (projectId: string) => {
    const h = createHarness();
    const page = h.host.api.currentPage;
    const project = { id: projectId, name: projectId };
    const seriesBytes = makeCardBytes({
      id: `${projectId}-ser`,
      name: 'Серия с препятствием',
      slides: [
        { id: `${projectId}-s1`, name: 'S1', width: 400, height: 400 },
        { id: `${projectId}-s2`, name: 'S2', width: 500, height: 400 },
        { id: `${projectId}-s3`, name: 'S3', width: 450, height: 400 },
      ],
    });
    const archive = buildBatchArchive({
      jobId: `${projectId}-j1`,
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [
        { documentId: `${projectId}-ser`, title: 'Серия с препятствием', createdAt: '2026-01-14T10:00:00Z', revisionId: 'r1', kartofxBytes: seriesBytes },
      ],
    });
    await h.runCalendarBatch(archive.bytes, { bindProject: true });
    const seriesSec = collectAllNodes(page).find(
      n => n.type === 'SECTION' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.t === 'series',
    )!;
    assert.equal(seriesSec.width, 1494);
    assert.equal(seriesSec.height, 480);
    const byL = (l: string) => seriesSec.children.find((f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === l)!;
    const s1 = byL(`${projectId}-s1`);
    const s3 = byL(`${projectId}-s3`);
    assert.deepEqual([s1.x, s3.x], [40, 1004]);
    byL(`${projectId}-s2`).remove();
    return { h, page, archive, seriesSec, s1, s3 };
  };

  const verify = async (
    ctx: Awaited<ReturnType<typeof setup>>,
    ext: any,
    projectId: string,
  ) => {
    const { h, page, archive, seriesSec, s1, s3 } = ctx;
    const sAbs = seriesSec.absoluteBoundingBox;
    const extAbsBefore = { ...ext.absoluteBoundingBox };
    // Precondition: external object sits inside the original S2 slot (page coords, series origin)
    assert.equal(extAbsBefore.x - sAbs.x, 500);
    assert.equal(extAbsBefore.y - sAbs.y, 100);
    assert.ok(rectsIntersect({ x: sAbs.x + 472, y: sAbs.y + 40, width: 500, height: 400 }, extAbsBefore, 0));
    const extParent = ext.parent;

    const retry = await h.runCalendarBatch(archive.bytes);
    assert.equal(retry.summary?.status, 'completed');
    assert.equal(retry.summary?.framesCreated, 1);

    const restoredS2 = collectAllNodes(page).find(
      n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.l === `${projectId}-s2`,
    )!;
    assert.ok(restoredS2);
    assert.equal(
      rectsIntersect(restoredS2.absoluteBoundingBox, ext.absoluteBoundingBox, 0),
      false,
      'Restored S2 must not overlap the external manual object',
    );
    assert.notEqual(restoredS2.parent, seriesSec);
    assert.match(restoredS2.parent.name, /\(дополнение\)/);
    assert.ok(retry.summary!.diagnostics.some(d => d.code === 'batch.partial-series-complement'));
    // Manual object, survivors and series section are untouched
    assert.equal(ext.parent, extParent);
    assert.deepEqual({ ...ext.absoluteBoundingBox }, extAbsBefore);
    assert.deepEqual([s1.x, s3.x], [40, 1004]);
    assert.equal(seriesSec.width, 1494);
    assert.equal(seriesSec.height, 480);
  };

  // (a) Manual object owned by the page
  {
    const ctx = await setup('proj-r2-1a');
    const sAbs = ctx.seriesSec.absoluteBoundingBox;
    const ext = ctx.h.host.api.createRectangle();
    ext.name = 'Ручной объект страницы';
    ext.x = sAbs.x + 500;
    ext.y = sAbs.y + 100;
    ext.resize(80, 80);
    assert.equal(ext.parent, ctx.page);
    await verify(ctx, ext, 'proj-r2-1a');
  }

  // (b) Manual object owned by an ancestor section (the day section), not by seriesSection
  {
    const ctx = await setup('proj-r2-1b');
    const daySec = ctx.seriesSec.parent;
    assert.equal(daySec.type, 'SECTION');
    const ext = ctx.h.host.api.createRectangle();
    ext.name = 'Ручной объект соседа';
    daySec.appendChild(ext);
    ext.resize(80, 80);
    const dAbs = daySec.absoluteBoundingBox;
    const sAbs = ctx.seriesSec.absoluteBoundingBox;
    ext.x = sAbs.x - dAbs.x + 500;
    ext.y = sAbs.y - dAbs.y + 100;
    await verify(ctx, ext, 'proj-r2-1b');
  }

  // (c) Control: no external obstacle -> S2 returns exactly to x=472 inside the series
  {
    const ctx = await setup('proj-r2-1c');
    const retry = await ctx.h.runCalendarBatch(ctx.archive.bytes);
    assert.equal(retry.summary?.framesCreated, 1);
    const restoredS2 = ctx.seriesSec.children.find(
      (f: any) => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'proj-r2-1c-s2',
    )!;
    assert.ok(restoredS2);
    assert.equal(restoredS2.x, 472);
  }
});

test('P1-R2-2: contradictory slide identity across revisionIds with one fingerprint fails closed before mutation', async () => {
  const run = async (projectId: string, frames: { rev: string; i: number; l: string; page: 1 | 2 }[]) => {
    const h = createHarness();
    const page1 = h.host.api.currentPage;
    const page2 = h.host.addPage('Page 2', false);
    page2._setLoaded(true);
    const docId = `${projectId}-doc`;
    const archive = buildBatchArchive({
      jobId: `${projectId}-j`,
      project: { id: projectId, name: projectId },
      grouping: { mode: 'day', utcOffsetMinutes: 0 },
      documents: [{
        documentId: docId,
        title: 'Конфликт',
        createdAt: '2026-01-12T10:00:00Z',
        revisionId: 'rev3',
        kartofxBytes: makeCardBytes({
          id: docId,
          name: 'Конфликт',
          slides: [
            { id: 'S1', name: 'S1', width: 400, height: 300 },
            { id: 'S2', name: 'S2', width: 400, height: 300 },
            { id: 'S3', name: 'S3', width: 400, height: 300 },
          ],
        }),
      }],
    });
    const fp = archive.manifest.documents[0].contentFingerprint;
    for (const fr of frames) {
      const f = h.host.api.createFrame();
      f.setPluginData(BATCH_NODE_KEY, JSON.stringify({ s: 1, t: 'frame', p: projectId, d: docId, l: fr.l, i: fr.i, c: 3, r: fr.rev, f: fp, b: 'cal:d:2026-01-12' }));
      if (fr.page === 2) h.host.moveToPage(f, page2);
    }
    const countFrames = () => [...collectAllNodes(page1), ...collectAllNodes(page2)]
      .filter(n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.d === docId).length;
    const before = countFrames();
    const res = await h.runCalendarBatch(archive.bytes, { bindProject: true });
    return { res, before, after: countFrames() };
  };

  // (a) Same page: rev1 i=0 l=S1 vs rev2 i=0 l=S2
  {
    const { res, before, after } = await run('proj-r2-2a', [
      { rev: 'rev1', i: 0, l: 'S1', page: 1 },
      { rev: 'rev2', i: 0, l: 'S2', page: 1 },
    ]);
    assert.equal(res.docOutcomes[0].status, 'failed');
    assert.equal(res.docOutcomes[0].frameCount, 0);
    assert.equal(res.docOutcomes[0].diagnostics[0].code, 'batch.identity-ambiguous');
    assert.equal(after, before, 'No slides may be added on ambiguous identity');
  }

  // (b) Across pages and revisionIds: same slide id at different indices
  {
    const { res, before, after } = await run('proj-r2-2b', [
      { rev: 'rev1', i: 0, l: 'S1', page: 1 },
      { rev: 'rev2', i: 1, l: 'S1', page: 2 },
    ]);
    assert.equal(res.docOutcomes[0].status, 'failed');
    assert.equal(res.docOutcomes[0].diagnostics[0].code, 'batch.identity-ambiguous');
    assert.equal(after, before);
  }

  // (c) Control: consistent partial revisions with one fingerprint are merged and only S3 is restored
  {
    const { res, before, after } = await run('proj-r2-2c', [
      { rev: 'rev1', i: 0, l: 'S1', page: 1 },
      { rev: 'rev2', i: 1, l: 'S2', page: 2 },
    ]);
    assert.equal(res.docOutcomes[0].status, 'imported');
    assert.equal(res.docOutcomes[0].reason, 'incomplete-retry');
    assert.equal(res.docOutcomes[0].frameCount, 1);
    assert.equal(after, before + 1);
  }
});

test('P2-R2-3: stale cached cross-page index never yields a false exact-duplicate skip', async () => {
  const h = createHarness();
  const page1 = h.host.api.currentPage;
  const page2 = h.host.addPage('Page 2', false);
  page2._setLoaded(true);
  const project = { id: 'proj-r2-3', name: 'R2-3' };
  const docId = 'r23-doc';
  const archive = buildBatchArchive({
    jobId: 'r23-j',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 0 },
    documents: [{
      documentId: docId,
      title: 'Устаревший кеш',
      createdAt: '2026-01-12T10:00:00Z',
      revisionId: 'r1',
      kartofxBytes: makeCardBytes({
        id: docId,
        name: 'Устаревший кеш',
        slides: [
          { id: 'r23-s1', name: 'S1', width: 400, height: 300 },
          { id: 'r23-s2', name: 'S2', width: 400, height: 300 },
        ],
      }),
    }],
  });
  const { manifest, packages } = inspectBatchArchive(archive.bytes);
  const doc = manifest.documents[0];
  const docBytes = packages.get(doc.packagePath)!;

  // Preview selects the document for import (nothing exists yet)
  const preview = await h.inspectCalendar(manifest);
  assert.equal(preview.items[0].action, 'import');

  // Before batch-ready the full document appears on page2
  const mkFrame = (l: string, i: number) => {
    const f = h.host.api.createFrame();
    f.setPluginData(BATCH_NODE_KEY, JSON.stringify({ s: 1, t: 'frame', p: project.id, d: docId, l, i, c: 2, r: 'r1', f: doc.contentFingerprint, b: 'cal:d:2026-01-12' }));
    h.host.moveToPage(f, page2);
    return f;
  };
  mkFrame('r23-s1', 0);
  const s2OnPage2 = mkFrame('r23-s2', 1);

  h.open({
    kind: 'batch-begin',
    jobId: manifest.jobId,
    project,
    grouping: 'calendar',
    policy: 'keep-new-revision',
    bindProject: true,
    stopOnError: false,
    totalDocuments: 1,
    calendarYears: [2026],
  });
  await h.wait('batch-ready');

  // After batch-ready S2 is deleted on the non-current page; currentPage, page list and current frames unchanged
  s2OnPage2.remove();

  const cal = resolveCalendarHierarchy(doc, 0);
  const bucket = resolveCalendarBucket(doc, 'calendar', 0);
  h.send({
    kind: 'batch-doc-start',
    docIndex: 0,
    documentId: doc.documentId,
    title: doc.title,
    docKind: doc.kind,
    isSeries: doc.isSeries,
    revisionId: doc.revisionId,
    contentFingerprint: doc.contentFingerprint,
    bucketKey: bucket.bucketKey,
    bucketLabel: bucket.bucketLabel,
    parentKey: bucket.parentKey ?? undefined,
    parentLabel: bucket.parentLabel ?? undefined,
    calendar: toWireCalendar(cal),
    slideCount: doc.slideCount,
    size: docBytes.length,
    sha: sha256Hex(docBytes),
    acceptWarnings: true,
    fault: '',
  });
  await h.wait('ack');
  for (let offset = 0; offset < docBytes.length; offset += CHUNK) {
    h.send({ kind: 'chunk', offset, bytes: nextChunk(docBytes, offset, CHUNK) });
    await h.wait('ack');
  }
  h.send({ kind: 'batch-doc-finish' });
  const done = await h.wait('batch-doc-done');
  h.send({ kind: 'batch-complete', cancelled: false });
  await h.wait('batch-summary');

  assert.equal(done.status, 'imported', 'Stale cache must not produce exact-duplicate skip');
  assert.equal(done.reason, 'incomplete-retry');
  assert.equal(done.frameCount, 1);
  const all = [...collectAllNodes(page1), ...collectAllNodes(page2)]
    .filter(n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.d === docId)
    .map(n => parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))!.l)
    .sort();
  assert.deepEqual(all, ['r23-s1', 'r23-s2']);
});

function assertPeriod(node: any, name: string, role: string, key: string, part: number) {
  assert.equal(node.name, name);
  const meta = parseBatchNodeMeta(node.getPluginData(BATCH_NODE_KEY));
  assert.equal(meta?.t, 'section');
  assert.equal(meta.r, role);
  assert.equal(meta.k, key);
  assert.equal(meta.n, part);
}

// Mirror generate-fixtures.mjs without requiring generated archives in dist.
function marchArchive(batch: 'A' | 'B' | 'C', compact = false) {
  const dates = {
    C: ['2025-12-29T12:00', '2025-12-31T22:30', '2026-01-01T01:00', '2026-02-28T18:00',
      '2026-03-01T09:00', '2026-03-15T22:30:00.000Z'],
    B: ['02T10:00', '03T11:00', '04T12:00', '06T15:00', '09T09:30', '10T14:00',
      '12T16:00', '13T18:00', '16T08:00', '17T10:00', '19T12:00', '21T17:00'].map(d => '2026-03-' + d),
    A: ['09', '10', '11', '12', '13', '14'].map(h => '2026-03-10T' + h + ':15'),
  };
  return buildBatchArchive({
    jobId: 'march-' + batch,
    project: { id: 'proj-c7a-main', name: 'March' },
    grouping: { mode: batch === 'A' ? 'day' : 'week', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
    documents: dates[batch].map((date, i) => {
      const id = batch + (i + 1);
      const width = batch === 'C' ? 420 : batch === 'B' ? 380 : 360 + (i % 3) * 80;
      const height = batch === 'C' ? 300 : batch === 'B' || compact ? 280 : 260 + (i % 2) * 100;
      return {
        documentId: id, title: id, revisionId: 'r1',
        createdAt: date.endsWith('Z') ? date : date + ':00+03:00',
        kartofxBytes: makeCardBytes({ id, name: id, slides: [{ id: id + '-s', name: id, width, height }] }),
      };
    }),
  }).bytes;
}

async function prepareMarch(multiYear = true) {
  const h = createHarness();
  const page = h.host.api.currentPage;
  if (multiYear) assert.equal((await h.runCalendarBatch(marchArchive('C'))).summary?.status, 'completed');
  assert.equal((await h.runCalendarBatch(marchArchive('B'))).summary?.status, 'completed');
  const days = () => collectAllNodes(page).filter(n => n.name === '10.03.26');
  const original = days()[0];
  assertPeriod(original, '10.03.26', 'day', 'cal:d:2026-03-10', 1);
  assert.equal(original.parent.children.find(n => n.name === '12.03.26').y, 1048);
  return { h, page, days, original };
}

test('C → B → A keeps A1–A6 together without moving any previous node', async () => {
  const { h, page, days, original } = await prepareMarch();
  for (const name of ['Декабрь 2025', 'Январь 2026']) assert.ok(page.children.some(n => n.name === name));
  const before = collectAllNodes(page).map(n => [n, n.name, n.absoluteBoundingBox.x, n.absoluteBoundingBox.y]);
  const result = await h.runCalendarBatch(marchArchive('A'));
  assert.equal(result.summary?.status, 'completed');
  assert.ok(result.summary.diagnostics.some(d => d.code === 'batch.calendar-continuation'));
  assert.equal(days().length, 2);
  assert.deepEqual(original.children.map(c => c.name), ['B6']);
  const next = days().find(n => n !== original);
  assertPeriod(next, '10.03.26', 'day', 'cal:d:2026-03-10', 2);
  assert.deepEqual(next.children.map(c => c.name), ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
  for (const [n, name, x, y] of before) {
    assert.ok(!n.removed);
    assert.deepEqual([n.name, n.absoluteBoundingBox.x, n.absoluteBoundingBox.y], [name, x, y]);
  }
  assertPageGeometryValid(page);
});

test('B → A creates a second week when March 16–22 blocks week growth', async () => {
  const { h, page, days, original } = await prepareMarch(false);
  assert.ok(original.parent.parent.children.some(n => n.name === '16–22 марта' && n.y > original.parent.y));
  assert.equal((await h.runCalendarBatch(marchArchive('A'))).summary?.status, 'completed');
  const next = days().find(n => n !== original);
  assertPeriod(next.parent, '9–15 марта', 'week', 'cal:w:2026-03:2026-W11', 2);
  assertPeriod(next, '10.03.26', 'day', 'cal:d:2026-03-10', 2);
  assert.equal(next.children.length, 6);
  assertPageGeometryValid(page);
});

test('short cards share the existing March 10 section', async () => {
  const { h, page, days, original } = await prepareMarch();
  assert.equal((await h.runCalendarBatch(marchArchive('A', true))).summary?.status, 'completed');
  assert.equal(days().length, 1);
  assert.equal(original.children.length, 7);
  assert.equal(original.height, 408);
  assertPageGeometryValid(page);
});

test('batch-doc-start without dayGroupSizes retains single-document placement', async () => {
  const { h, page, original } = await prepareMarch();
  const result = await h.runCalendarBatch(marchArchive('A'), { omitDayGroupSizes: true });
  assert.equal(result.summary?.status, 'completed');
  assert.deepEqual(original.children.map(c => c.name), ['B6', 'A1']);
  assertPageGeometryValid(page);
});

for (const index of [0, 1]) {
  test('failure on A' + (index + 1) + ' rolls back only that document', async () => {
    const { h, page, days, original } = await prepareMarch();
    const snapshot = () => collectAllNodes(page).map(n => [n.id, n.absoluteBoundingBox]);
    const before = snapshot();
    const binding = h.host.api.root.getPluginData(BATCH_BINDING_KEY);
    const result = await h.runCalendarBatch(marchArchive('A'), {
      faultOnDoc: new Map([[index, 'append']]), stopOnError: true,
    });
    assert.equal(result.docOutcomes[index].status, 'failed');
    assert.equal(days().length, index + 1);
    if (!index) {
      assert.deepEqual(snapshot(), before);
      assert.equal(h.host.api.root.getPluginData(BATCH_BINDING_KEY), binding);
    } else {
      const next = days().find(n => n !== original);
      assertPeriod(next, '10.03.26', 'day', 'cal:d:2026-03-10', 2);
      assert.deepEqual(next.children.map(c => c.name), ['A1']);
      assert.deepEqual([next.width, next.height, next.parent.width, next.parent.height], [456, 388, 584, 540]);
    }
    assertPageGeometryValid(page);
  });
}

test('batch-doc-start validates optional dayGroupSizes at the protocol boundary', () => {
  const start = {
    kind: 'batch-doc-start', v: 1, session, seq: 1, request: 1,
    docIndex: 0, documentId: 'd', title: 'D', docKind: 'card', isSeries: false,
    revisionId: 'r', contentFingerprint: 'a'.repeat(64), bucketKey: 'b', bucketLabel: 'B',
    slideCount: 1, size: 1, sha: 'b'.repeat(64), acceptWarnings: true, fault: '',
  };
  const size = { width: 0.5, height: 10 };
  assert.ok(command(start));
  assert.ok(command({ ...start, dayGroupSizes: Array(200).fill(size) }));
  for (const dayGroupSizes of [null, size, [], Array(201).fill(size), [null], [{ width: 3 }],
    ...[0, -1, Infinity, NaN, '3'].flatMap(v => [[{ ...size, width: v }], [size, { ...size, height: v }]])]) {
    assert.equal(command({ ...start, dayGroupSizes }), false);
  }
});

test('day hints include series padding and gaps, exclude other dates and completed items', () => {
  const calendar = { undated: false, dayKey: 'cal:d:2026-03-10' };
  const doc = { isSeries: false, slides: [{ width: 360, height: 260 }] };
  const series = { isSeries: true, slides: [...doc.slides, { width: 440, height: 360 }] };
  const entries = [
    { calendar, doc }, { calendar, doc }, { calendar, doc: series },
    { calendar: { ...calendar, dayKey: 'cal:d:2026-03-11' }, doc },
    { calendar: { undated: true, dayKey: null }, doc }, { doc },
  ];
  assert.deepEqual(remainingDayGroupSizes(entries, 1), [doc.slides[0], { width: 912, height: 440 }]);
  const retry = { ...entries[2], item: { reason: 'incomplete-retry' } };
  assert.equal(remainingDayGroupSizes([retry, entries[1]], 0), undefined);
  assert.deepEqual(remainingDayGroupSizes([entries[1], retry, entries[2]], 0), remainingDayGroupSizes(entries, 1));
  assert.equal(remainingDayGroupSizes(entries, 4), undefined);
  assert.equal(remainingDayGroupSizes(entries, 5), undefined);
});

const marchTarget = {
  undated: false as const, year: 2026, month: 3,
  monthKey: 'm', monthLabel: 'Март', monthSortKey: '03',
  weekKey: 'w', weekLabel: '9–15 марта', weekSortKey: '11',
  dayKey: 'd', dayLabel: '10.03.26', daySortKey: '10',
};
const card = { width: 360, height: 260 };

function occupiedMarch(count: number, parts = 1): CalendarPageSnapshot {
  const rows = Math.ceil(count / 14);
  const height = 128 + rows * 324 - 64;
  const days = Array.from({ length: parts }, (_, i) => ({
    id: 'd' + i, part: i + 1, key: 'd', sortKey: '10',
    rect: { id: 'd' + i, x: 64, y: 88 + i * (height + 72), width: 6000, height },
    childrenRects: Array.from({ length: count }, (_, j) => ({
      x: 48 + j % 14 * 424, y: 80 + Math.floor(j / 14) * 324, ...card,
    })),
  }));
  const barrier = { x: 64, y: 88 + parts * (height + 72), width: 6000, height: 100 };
  const week = { id: 'w', key: 'w', sortKey: '11', part: 1, days,
    rect: { id: 'w', x: 80, y: 96, width: 6128, height: barrier.y + 164 },
    childrenRects: [...days.map(d => d.rect), barrier] };
  const rect = { id: 'm', x: 0, y: 0, width: 6288, height: week.rect.height + 176 };
  return { allPageRects: [rect], undatedSections: [], months: [{
    id: 'm', key: 'm', sortKey: '03', part: 1, year: 2026, month: 3,
    onPrimaryGrid: true, rect, weeks: [week], childrenRects: [week.rect],
  }] };
}

for (const [label, count, parts, length] of [
  ['uniform', 0, 0, 200], ['mixed', 0, 0, 200], ['dense', 600, 1, 200], ['many', 40, 16, 3],
] as const) {
  test('shared lookahead budget: ' + label, () => {
    const snap: CalendarPageSnapshot = count ? occupiedMarch(count, parts)
      : { months: [], allPageRects: [], undatedSections: [] };
    const group = Array.from({ length }, (_, i) => ({
      ...card, height: label === 'mixed' ? 260 + i : card.height,
    }));
    const stats = { work: 0, exhausted: false };
    const plan = planCalendarPlacement(snap, marchTarget, card, group, stats);
    assert.deepEqual(stats, { work: CALENDAR_LAYOUT_CONSTANTS.MAX_GROUP_WORK, exhausted: true });
    assert.deepEqual(plan, planCalendarPlacement(snap, marchTarget, card));
    if (count) {
      assert.equal(plan.mode, 'append-day');
      const day = snap.months[0].weeks[0].days.at(-1)!;
      const placed = { ...plan.itemLocalPos, ...card };
      assert.ok(day.childrenRects.every(r => !rectsIntersect(placed, r, 63)));
      assert.ok(placed.y + placed.height <= plan.daySize.height);
    } else {
      assert.equal(plan.mode, 'new-month');
      assert.ok(isRectWithinSafeCanvas(plan.monthRect));
    }
  });
}

test('invalid lookahead tail disables the whole hint before simulation', () => {
  const snap = occupiedMarch(1);
  const single = planCalendarPlacement(snap, marchTarget, card);
  const tall = { ...card, height: 800 };
  assert.equal(single.mode, 'append-day');
  assert.equal(planCalendarPlacement(snap, marchTarget, card, [tall, card]).mode, 'append-day');
  assert.notEqual(planCalendarPlacement(snap, marchTarget, card, [card, tall]).mode, 'append-day');
  for (const tail of [0, -1, NaN, Infinity, 120_000, Number.MAX_VALUE]) {
    const stats = { work: 0, exhausted: false };
    assert.deepEqual(planCalendarPlacement(snap, marchTarget, card,
      [card, tall, { ...card, width: tail }], stats), single);
    assert.equal(stats.work, 0);
  }
  assert.deepEqual(planCalendarPlacement(snap, marchTarget, card, Array(201).fill(tall)), single);
});

function recoveryArchive(ids: string[]) {
  return buildBatchArchive({
    jobId: 'march-recovery', project: { id: 'proj-c7a-main', name: 'March' },
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: ids.map(id => ({
      documentId: id, title: id, revisionId: 'r1', createdAt: '2026-03-10T10:00:00+03:00',
      kartofxBytes: makeCardBytes({ id, name: id, slides: id === 'S'
        ? ['S1', 'S2'].map(name => ({ id: name, name, width: 1550, height: 160 }))
        : [{ id, name: id, width: 360, height: id === 'A1' ? 260 : 800 }] }),
    })),
  }).bytes;
}

test('A1 stays beside B6 while retry restores only S2 in S', async () => {
  const { h, original, page } = await prepareMarch();
  await h.runCalendarBatch(recoveryArchive(['S']));
  const series = original.children[1];
  const survivor = series.children[0];
  series.children[1].remove();
  const result = await h.runCalendarBatch(recoveryArchive(['A1', 'S']));
  assert.equal(result.preview.items[1].reason, 'incomplete-retry');
  assert.equal(result.summary?.framesCreated, 2);
  assert.equal(original.children[2]?.name, 'A1');
  assert.equal(series.children[0], survivor);
  assert.deepEqual(series.children.map(n => n.name), ['S1', 'S2']);
  assertPageGeometryValid(page);
});

test('async drift to incomplete-retry ignores stale tail for complement', async () => {
  const { h, original, page } = await prepareMarch();
  const other = h.host.addPage('Other', false);
  other._setLoaded(true);
  const result = await h.runCalendarBatch(recoveryArchive(['S', 'Tall']), {
    afterPreview(fingerprint) {
      const survivor = h.host.api.createFrame();
      survivor.setPluginData(BATCH_NODE_KEY, JSON.stringify({
        s: 1, t: 'frame', p: 'proj-c7a-main', d: 'S', l: 'S1', i: 0, c: 2,
        r: 'r1', f: fingerprint, b: 'cal:d:2026-03-10',
      }));
      h.host.moveToPage(survivor, other);
    },
  });
  assert.equal(result.preview.items[0].reason, 'new');
  assert.equal(result.docOutcomes[0].reason, 'incomplete-retry');
  assert.equal(result.docOutcomes[0].frameCount, 1);
  assert.match(original.children[1]?.name ?? '', /дополнение/);
  assert.deepEqual(original.children[1].children.map(n => n.name), ['S2']);
  assertPageGeometryValid(page);
});

test('blocked first item rejects each day before simulating the tail', () => {
  const snap = occupiedMarch(14, 16);
  const stats = { work: 0, exhausted: false };
  const plan = planCalendarPlacement(snap, marchTarget, card, Array(20).fill(card), stats);
  assert.equal(plan.mode, 'new-day-in-week');
  assert.equal(stats.exhausted, false);
  assert.ok(stats.work > 0 && stats.work < CALENDAR_LAYOUT_CONSTANTS.MAX_GROUP_WORK);
});

test('a wide 64-slide series can still use a safe off-grid month', () => {
  const series = { isSeries: true, slides: Array(64).fill(card) };
  const entry = { calendar: marchTarget, doc: series };
  const hint = remainingDayGroupSizes([entry, entry], 0)!;
  const stats = { work: 0, exhausted: false };
  const plan = planCalendarPlacement({ months: [], allPageRects: [], undatedSections: [] },
    marchTarget, hint[0], hint, stats);
  assert.equal(plan.mode, 'new-month');
  assert.equal(plan.onPrimaryGrid, false);
  assert.ok(isRectWithinSafeCanvas(plan.monthRect));
  assert.ok(stats.work > 0 && !stats.exhausted);
});
