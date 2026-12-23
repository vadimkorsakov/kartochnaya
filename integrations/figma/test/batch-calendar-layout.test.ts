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
  type CalendarPageSnapshot,
} from '../src/batch-calendar-layout.ts';
import { buildBatchArchive, inspectBatchArchive } from '../src/batch-container.ts';
import { BATCH_BINDING_KEY, BATCH_NODE_KEY, parseBatchNodeMeta, type ReimportPolicy } from '../src/batch-metadata.ts';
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
    } = {},
  ) {
    const inspected = inspectBatchArchive(archiveBytes);
    const { manifest, packages } = inspected;
    const policy = opts.policy ?? 'keep-new-revision';
    const preview = await inspectCalendar(manifest, policy);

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

function assertPageGeometryValid(page: any) {
  const all = collectAllNodes(page).filter(n => n.type === 'SECTION' || n.type === 'FRAME');
  for (const node of all) {
    const bb = node.absoluteBoundingBox;
    assert.ok(isRectWithinSafeCanvas(bb), `Node ${node.type}:${node.name} outside safe canvas: ${JSON.stringify(bb)}`);
    if (node.parent && node.parent.type === 'SECTION') {
      const pb = node.parent.absoluteBoundingBox;
      assert.ok(bb.x >= pb.x - 0.01 && bb.y >= pb.y - 0.01, `Child ${node.name} extends above/left of ${node.parent.name}`);
      assert.ok(
        bb.x + bb.width <= pb.x + pb.width + 0.01 && bb.y + bb.height <= pb.y + pb.height + 0.01,
        `Child ${node.name} extends beyond right/bottom of ${node.parent.name}`,
      );
    }
  }
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      if (isAncestor(a, b) || isAncestor(b, a)) continue;
      const ab: Rect = a.absoluteBoundingBox;
      const bb: Rect = b.absoluteBoundingBox;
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

  // Earlier week W10 inside March got explicit "(дополнение)" name and diagnostic
  const w10 = mar.children.find(c => c.name.includes('2–8 марта'))!;
  assert.ok(w10);
  assert.match(w10.name, /\(дополнение\)/);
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
