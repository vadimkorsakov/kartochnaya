import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { encodeExchange } from '../../../src/exchange/index.mjs';
import { minimalFixture } from '../../../scripts/exchange/fixtures.mjs';
import { resolveCalendarBucket } from '../src/batch-calendar.ts';
import {
  buildBatchArchive,
  inspectBatchArchive,
  type BatchManifestDocument,
  type GroupingMode,
} from '../src/batch-container.ts';
import { BATCH_BINDING_KEY, BATCH_NODE_KEY, parseBatchNodeMeta, type ReimportPolicy } from '../src/batch-metadata.ts';
import { rectsIntersect, type Rect } from '../src/batch-layout.ts';
import { pluginBuildInfo } from '../src/build-info.ts';
import { controller } from '../src/controller.ts';
import { CHUNK, command, event, nextChunk, sha256Hex, type CommandBody, type Event, type Fault } from '../src/protocol.ts';
import { mockHost } from './host.mjs';

const png = new Uint8Array(readFileSync(new URL('../../../tests/fixtures/sample.png', import.meta.url)));
const session = 'b'.repeat(32);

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
  doc.slides = (opts.slides ?? [{ id: opts.id + '-s1', name: opts.name, width: 420, height: 300 }]).map(s => ({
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

function createHarness(existingHost?: ReturnType<typeof mockHost>) {
  const events: Event[] = [];
  const host = existingHost ?? mockHost({ imageBytes: png });
  // Re-wire send on existing host or new host
  const sendHook = (message: unknown) => {
    assert.ok(event(message), 'Invalid event: ' + JSON.stringify(message));
    events.push(message);
  };
  (host.api.ui as unknown as { postMessage: (msg: unknown) => void }).postMessage = sendHook;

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
      await new Promise(r => setTimeout(r, 1));
    }
    assert.fail('Missing event ' + kind + ' for req ' + req);
  }

  async function inspectBatch(
    manifest: ReturnType<typeof buildBatchArchive>['manifest'],
    policy: ReimportPolicy = 'keep-new-revision',
    grouping: GroupingMode = manifest.grouping.mode,
  ) {
    open({
      kind: 'batch-inspect',
      project: manifest.project,
      grouping,
      policy,
      documents: manifest.documents.map(d => ({
        documentId: d.documentId,
        revisionId: d.revisionId,
        contentFingerprint: d.contentFingerprint,
      })),
    });
    return wait('batch-preview');
  }

  async function runBatch(
    archiveBytes: Uint8Array,
    opts: {
      bindProject?: boolean;
      grouping?: GroupingMode;
      policy?: ReimportPolicy;
      stopOnError?: boolean;
      faultOnDoc?: Map<number, Fault>;
      cancelAfterDoc?: number;
      switchPageAfterDoc?: number;
    } = {},
  ) {
    const inspected = inspectBatchArchive(archiveBytes);
    const { manifest, packages } = inspected;
    const grouping = opts.grouping ?? manifest.grouping.mode;
    const policy = opts.policy ?? 'keep-new-revision';
    const preview = await inspectBatch(manifest, policy, grouping);

    const toImport = manifest.documents
      .map((doc, idx) => ({ doc, idx, item: preview.items[idx] }))
      .filter(entry => entry.item.action === 'import');

    if (!toImport.length) {
      return { preview, summary: null, docOutcomes: [] as Extract<Event, { kind: 'batch-doc-done' }>[] };
    }

    open({
      kind: 'batch-begin',
      jobId: manifest.jobId,
      project: manifest.project,
      grouping,
      policy,
      bindProject: opts.bindProject ?? true,
      stopOnError: opts.stopOnError ?? false,
      totalDocuments: toImport.length,
    });
    await wait('batch-ready');

    const docOutcomes: Extract<Event, { kind: 'batch-doc-done' }>[] = [];
    let cancelled = false;

    for (let i = 0; i < toImport.length; i++) {
      const { doc, idx } = toImport[i];
      const bytes = packages.get(doc.packagePath)!;
      const bucket = resolveCalendarBucket(doc, grouping, manifest.grouping.utcOffsetMinutes);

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

  return { host, events, open, send, wait, inspectBatch, runBatch, close: () => host.emit('close') };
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

function assertNoSiblingOverlaps(container: { children: readonly any[] }) {
  const rects: Rect[] = container.children
    .filter(c => !c.removed && typeof c.x === 'number')
    .map(c => ({ x: c.x, y: c.y, width: c.width, height: c.height }));
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      assert.equal(rectsIntersect(rects[i], rects[j], 0), false, `Overlap between siblings ${i} and ${j}`);
    }
  }
  for (const child of container.children) {
    if (!child.removed && child.type === 'SECTION') {
      assertNoSiblingOverlaps(child);
    }
  }
}

function isAncestor(ancestor: any, node: any): boolean {
  let cur = node?.parent;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

function assertNoAbsoluteOverlaps(page: any) {
  assertNoSiblingOverlaps(page);
  const all = collectAllNodes(page).filter(n => n.type === 'SECTION' || n.type === 'FRAME');
  for (const child of all) {
    if (child.parent && child.parent.type === 'SECTION') {
      const cb = child.absoluteBoundingBox;
      const pb = child.parent.absoluteBoundingBox;
      assert.ok(cb.x >= pb.x - 0.01 && cb.y >= pb.y - 0.01, `Child ${child.name} extends above/left of ${child.parent.name}`);
      assert.ok(
        cb.x + cb.width <= pb.x + pb.width + 0.01 && cb.y + cb.height <= pb.y + pb.height + 0.01,
        `Child ${child.name} extends beyond right/bottom of ${child.parent.name}`,
      );
    }
  }
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      if (isAncestor(a, b) || isAncestor(b, a)) continue;
      const ab = a.absoluteBoundingBox;
      const bb = b.absoluteBoundingBox;
      assert.equal(
        rectsIntersect(ab, bb, 0),
        false,
        `Absolute overlap between ${a.type}:${a.name} (${JSON.stringify(ab)}) and ${b.type}:${b.name} (${JSON.stringify(bb)})`,
      );
    }
  }
}

test('project binding, re-import idempotency across timestamps and manual renames/moves, and new revisions', async () => {
  const h = createHarness();
  const doc1 = makeCardBytes({ id: 'd1', name: 'Карточка А', createdAt: '2026-03-01T10:00:00.000Z' });
  const doc2Series = makeCardBytes({
    id: 'd2',
    name: 'Серия Б',
    createdAt: '2026-03-01T10:00:00.000Z',
    slides: [
      { id: 's2-1', name: 'Слайд 1', width: 400, height: 300 },
      { id: 's2-2', name: 'Слайд 2', width: 800, height: 600 },
    ],
  });
  const doc3Undated = makeCardBytes({ id: 'd3', name: 'Без даты В', kind: 'template' });

  const archive1 = buildBatchArchive({
    jobId: 'job-1',
    project: { id: 'proj-1', name: 'Основной проект' },
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'd1', createdAt: '2026-03-10T10:00:00Z', revisionId: 'r1', kartofxBytes: doc1 },
      { documentId: 'd2', createdAt: '2026-03-10T12:00:00Z', revisionId: 'r1', kartofxBytes: doc2Series },
      { documentId: 'd3', createdAt: null, revisionId: 'r1', kartofxBytes: doc3Undated },
    ],
  });

  // Unbound file refuses batch-begin with bindProject=false
  h.open({
    kind: 'batch-begin',
    jobId: 'job-1',
    project: archive1.manifest.project,
    grouping: 'day',
    policy: 'keep-new-revision',
    bindProject: false,
    stopOnError: false,
    totalDocuments: 3,
  });
  const unboundErr = await h.wait('error');
  assert.equal(unboundErr.diagnostics[0].code, 'batch.project-unbound');

  // Import with bindProject=true
  const res1 = await h.runBatch(archive1.bytes, { bindProject: true });
  assert.equal(res1.summary?.status, 'completed');
  assert.equal(res1.summary?.imported, 3);
  assert.equal(res1.summary?.framesCreated, 4);
  assert.ok(h.host.api.root.getPluginData(BATCH_BINDING_KEY).includes('proj-1'));
  assertNoSiblingOverlaps(h.host.api.currentPage);

  // Verify series order & exact sizes preserved
  const allNodes = collectAllNodes(h.host.api.currentPage);
  const seriesFrames = allNodes.filter(n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.d === 'd2');
  assert.equal(seriesFrames.length, 2);
  assert.deepEqual(seriesFrames.map(f => [f.width, f.height]), [[400, 300], [800, 600]]);
  assert.ok(seriesFrames[0].x < seriesFrames[1].x);

  // Verify undated went into "Без даты"
  const undatedSec = allNodes.find(n => n.type === 'SECTION' && n.name === 'Без даты');
  assert.ok(undatedSec);

  // Manually rename & move d1 frame in Figma, and restart controller on same root/page
  const d1Frame = allNodes.find(n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.d === 'd1');
  assert.ok(d1Frame);
  d1Frame.name = 'Переименовано вручную';
  d1Frame.x += 500;
  d1Frame.y += 400;

  h.close();
  const h2 = createHarness(h.host);

  // Re-export d1, d2, d3 with DIFFERENT export timestamp (different packageSha256, identical contentFingerprint!)
  const doc1Reexported = makeCardBytes({ id: 'd1', name: 'Карточка А', createdAt: '2026-04-01T00:00:00.000Z' });
  const archive2 = buildBatchArchive({
    jobId: 'job-2',
    project: { id: 'proj-1', name: 'Основной проект' },
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'd1', createdAt: '2026-03-10T10:00:00Z', revisionId: 'r2-same-content', kartofxBytes: doc1Reexported },
      { documentId: 'd2', createdAt: '2026-03-10T12:00:00Z', revisionId: 'r1', kartofxBytes: doc2Series },
      { documentId: 'd3', createdAt: null, revisionId: 'r1', kartofxBytes: doc3Undated },
    ],
  });

  const res2 = await h2.runBatch(archive2.bytes);
  assert.equal(res2.preview.binding.status, 'matched');
  assert.equal(res2.preview.counts.skippedDuplicateCount, 3);
  assert.equal(res2.summary, null); // nothing to import
  assert.equal(d1Frame.name, 'Переименовано вручную');
  assert.equal(d1Frame.x, 564); // manual move untouched

  // Other project is blocked
  const otherArchive = buildBatchArchive({
    jobId: 'job-other',
    project: { id: 'proj-2', name: 'Чужой проект' },
    grouping: { mode: 'month' },
    documents: [{ documentId: 'x1', createdAt: '2026-03-10T10:00:00Z', revisionId: 'r1', kartofxBytes: doc1 }],
  });
  const otherPreview = await h2.inspectBatch(otherArchive.manifest);
  assert.equal(otherPreview.binding.status, 'mismatch');
  h2.open({
    kind: 'batch-begin',
    jobId: 'job-other',
    project: otherArchive.manifest.project,
    grouping: 'month',
    policy: 'keep-new-revision',
    bindProject: true,
    stopOnError: false,
    totalDocuments: 1,
  });
  const mismatchErr = await h2.wait('error');
  assert.equal(mismatchErr.diagnostics[0].code, 'batch.project-mismatch');

  // Modified revision of d1: policy skip-existing skips it; policy keep-new-revision places rev2 alongside
  const doc1Modified = makeCardBytes({
    id: 'd1',
    name: 'Карточка А',
    slides: [{ id: 'd1-s1', name: 'Карточка А v2', width: 420, height: 300, color: '#00ff00' }],
  });
  const archive3 = buildBatchArchive({
    jobId: 'job-3',
    project: { id: 'proj-1', name: 'Основной проект' },
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'd1', createdAt: '2026-03-10T10:00:00Z', revisionId: 'rev-0002', kartofxBytes: doc1Modified },
    ],
  });

  const skipPreview = await h2.inspectBatch(archive3.manifest, 'skip-existing', 'day');
  assert.equal(skipPreview.counts.skippedExistingCount, 1);

  const res3 = await h2.runBatch(archive3.bytes, { policy: 'keep-new-revision' });
  assert.equal(res3.summary?.status, 'completed');
  assert.equal(res3.summary?.imported, 1);
  const d1AllFrames = collectAllNodes(h2.host.api.currentPage).filter(
    n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.d === 'd1',
  );
  assert.equal(d1AllFrames.length, 2);
  assert.equal(d1Frame.name, 'Переименовано вручную');
  assert.ok(d1AllFrames.some(f => f.name.includes('rev rev-0002')));
});

test('foreign unmanaged nodes untouched, fault rollback per document, resume without duplicates, cancel, and page switch', async () => {
  const h = createHarness();
  // Create pre-existing unmanaged user section and frame
  const foreignSec = h.host.api.createSection();
  foreignSec.name = 'Личные заметки';
  foreignSec.x = 50;
  foreignSec.y = 50;
  foreignSec.resizeWithoutConstraints(500, 400);
  const foreignFrame = h.host.api.createFrame();
  foreignFrame.name = 'Черновик владельца';
  foreignFrame.x = 700;
  foreignFrame.y = 80;
  foreignFrame.resize(300, 300);

  const d1 = makeCardBytes({ id: 'f1', name: 'Документ 1' });
  const d2 = makeCardBytes({ id: 'f2', name: 'Документ 2' });
  const d3 = makeCardBytes({ id: 'f3', name: 'Документ 3' });

  const archive = buildBatchArchive({
    jobId: 'job-fault',
    project: { id: 'proj-safe', name: 'Safe' },
    grouping: { mode: 'week', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'f1', createdAt: '2025-12-29T10:00:00Z', revisionId: 'r1', kartofxBytes: d1 }, // 2026-W01
      { documentId: 'f2', createdAt: '2026-01-08T10:00:00Z', revisionId: 'r1', kartofxBytes: d2 }, // 2026-W02
      { documentId: 'f3', createdAt: '2026-01-15T10:00:00Z', revisionId: 'r1', kartofxBytes: d3 }, // 2026-W03
    ],
  });

  // Inject fault on doc #1 (index 1 = f2)
  const faultMap = new Map<number, Fault>([[1, 'append']]);
  const resFault = await h.runBatch(archive.bytes, { bindProject: true, faultOnDoc: faultMap });
  assert.equal(resFault.summary?.status, 'partial');
  assert.equal(resFault.summary?.imported, 2);
  assert.equal(resFault.summary?.failed, 1);

  // Foreign nodes untouched & non-overlapping
  assert.equal(foreignSec.removed, false);
  assert.equal(foreignSec.x, 50);
  assert.equal(foreignFrame.removed, false);
  assert.equal(foreignFrame.x, 700);
  assertNoSiblingOverlaps(h.host.api.currentPage);

  // Week 2026-W02 empty section should have been rolled back!
  const remainingNodes = collectAllNodes(h.host.api.currentPage);
  assert.equal(remainingNodes.some(n => n.type === 'SECTION' && n.name.includes('2026-W02')), false);
  assert.equal(remainingNodes.some(n => n.type === 'SECTION' && n.name.includes('2026-W01')), true);
  assert.equal(remainingNodes.some(n => n.type === 'SECTION' && n.name.includes('2026-W03')), true);

  // Re-run without fault: only f2 is imported, f1 & f3 are skipped!
  const resResume = await h.runBatch(archive.bytes);
  assert.equal(resResume.preview.counts.newCount, 1);
  assert.equal(resResume.preview.counts.skippedDuplicateCount, 2);
  assert.equal(resResume.summary?.status, 'completed');
  assert.equal(resResume.summary?.imported, 1);

  // Cancel after doc 0 on a new archive
  const d4 = makeCardBytes({ id: 'f4', name: 'Документ 4' });
  const d5 = makeCardBytes({ id: 'f5', name: 'Документ 5' });
  const archiveCancel = buildBatchArchive({
    jobId: 'job-cancel',
    project: { id: 'proj-safe', name: 'Safe' },
    grouping: { mode: 'month', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'f4', createdAt: '2026-02-01T10:00:00Z', revisionId: 'r1', kartofxBytes: d4 },
      { documentId: 'f5', createdAt: '2026-02-02T10:00:00Z', revisionId: 'r1', kartofxBytes: d5 },
    ],
  });
  const resCancel = await h.runBatch(archiveCancel.bytes, { cancelAfterDoc: 0 });
  assert.equal(resCancel.summary?.status, 'cancelled');
  assert.equal(resCancel.summary?.imported, 1);

  // Switching page aborts active batch cleanly without mutating the new page
  const pageBefore = h.host.api.currentPage;
  const d6 = makeCardBytes({ id: 'f6', name: 'Документ 6' });
  const archiveSwitch = buildBatchArchive({
    jobId: 'job-switch',
    project: { id: 'proj-safe', name: 'Safe' },
    grouping: { mode: 'month', utcOffsetMinutes: 0 },
    documents: [
      { documentId: 'f5', createdAt: '2026-02-02T10:00:00Z', revisionId: 'r1', kartofxBytes: d5 },
      { documentId: 'f6', createdAt: '2026-02-03T10:00:00Z', revisionId: 'r1', kartofxBytes: d6 },
    ],
  });
  const resSwitch = await h.runBatch(archiveSwitch.bytes, { switchPageAfterDoc: 0 });
  assert.equal(resSwitch.abortedError?.diagnostics[0].code, 'operation.context');
  assert.notEqual(h.host.api.currentPage, pageBefore);
  assert.equal(h.host.api.currentPage.children.length, 0);
});

test('nested section expansion blocked by external sibling or rotated obstacle creates safe continuation', async () => {
  const h = createHarness();
  const project = { id: 'proj-nested', name: 'Nested' };

  // 1. Import a week doc -> creates "2026 год" -> "2026-W10 ..."
  const b1 = buildBatchArchive({
    jobId: 'n-1',
    project,
    grouping: { mode: 'week', utcOffsetMinutes: 180 },
    documents: [
      {
        documentId: 'n-doc-1',
        createdAt: '2026-03-02T10:00:00+03:00',
        revisionId: 'r1',
        kartofxBytes: makeCardBytes({ id: 'n-doc-1', name: 'W10-1' }),
      },
    ],
  });
  await h.runBatch(b1.bytes, { bindProject: true });
  assertNoAbsoluteOverlaps(h.host.api.currentPage);

  // 2. Place a rotated unmanaged user frame right below "2026 год"
  const yearSec = h.host.api.currentPage.children.find(n => n.type === 'SECTION' && n.name === '2026 год')!;
  assert.ok(yearSec);
  const rotatedObstacle = h.host.api.createFrame();
  rotatedObstacle.name = 'Rotated User Obstacle';
  rotatedObstacle.resize(400, 200);
  // 90-degree rotation around top-left: occupies x: [0..200]? No, (x=200, y=yearBottom+40, rotated +90 deg -> x in [-0..200], y in [yearBottom+40..yearBottom+440])
  rotatedObstacle.relativeTransform = [[0, -1, 450], [1, 0, yearSec.y + yearSec.height + 80]];

  // 3. Import a second week ("2026-W11") -> growing "2026 год" would collide with rotatedObstacle -> must create "2026 год (продолжение 2)"!
  const b2 = buildBatchArchive({
    jobId: 'n-2',
    project,
    grouping: { mode: 'week', utcOffsetMinutes: 180 },
    documents: [
      {
        documentId: 'n-doc-2',
        createdAt: '2026-03-09T10:00:00+03:00',
        revisionId: 'r1',
        kartofxBytes: makeCardBytes({ id: 'n-doc-2', name: 'W11-1' }),
      },
    ],
  });
  const res2 = await h.runBatch(b2.bytes);
  assert.equal(res2.summary?.status, 'completed');
  assertNoAbsoluteOverlaps(h.host.api.currentPage);
  const contYear = h.host.api.currentPage.children.find(n => n.type === 'SECTION' && n.name === '2026 год (продолжение 2)');
  assert.ok(contYear, 'Expected continuation section "2026 год (продолжение 2)"');
  assert.ok(contYear.y >= rotatedObstacle.absoluteBoundingBox.y + rotatedObstacle.absoluteBoundingBox.height);
});

test('sequential A -> B -> C -> D -> E -> F -> G -> J -> K import in one Draft produces zero absolute overlaps', async () => {
  const h = createHarness();
  const project = { id: 'proj-seq', name: 'Seq' };

  const aDocs = Array.from({ length: 6 }, (_, i) => ({
    documentId: `seq-a-${i + 1}`,
    title: `Карточка A${i + 1}`,
    createdAt: `2026-03-10T${String(9 + i).padStart(2, '0')}:15:00+03:00`,
    revisionId: 'r1',
    kartofxBytes: makeCardBytes({
      id: `seq-a-${i + 1}`,
      name: `A${i + 1}`,
      slides: [{ id: `seq-a-${i + 1}-s1`, name: `A${i + 1}`, width: 360 + (i % 3) * 80, height: 260 + (i % 2) * 100 }],
    }),
  }));

  const seqBatches: Uint8Array[] = [
    // A: 6 cards same day (day mode)
    buildBatchArchive({ jobId: 'seq-a', project, grouping: { mode: 'day', utcOffsetMinutes: 180 }, documents: aDocs }).bytes,
    // B: 12 docs across 3 weeks (week mode)
    buildBatchArchive({
      jobId: 'seq-b',
      project,
      grouping: { mode: 'week', utcOffsetMinutes: 180 },
      documents: Array.from({ length: 12 }, (_, i) => ({
        documentId: `seq-b-${i + 1}`,
        title: `B${i + 1}`,
        createdAt: `2026-03-${String(2 + Math.floor(i / 4) * 7 + (i % 4)).padStart(2, '0')}T12:00:00+03:00`,
        revisionId: 'r1',
        kartofxBytes: makeCardBytes({ id: `seq-b-${i + 1}`, name: `B${i + 1}` }),
      })),
    }).bytes,
    // C: months and years (week mode)
    buildBatchArchive({
      jobId: 'seq-c',
      project,
      grouping: { mode: 'week', utcOffsetMinutes: 180 },
      documents: ['2025-12-29T12:00:00+03:00', '2026-01-01T12:00:00+03:00', '2026-02-28T12:00:00+03:00', '2026-03-01T12:00:00+03:00'].map((ts, i) => ({
        documentId: `seq-c-${i + 1}`,
        title: `C${i + 1}`,
        createdAt: ts,
        revisionId: 'r1',
        kartofxBytes: makeCardBytes({ id: `seq-c-${i + 1}`, name: `C${i + 1}` }),
      })),
    }).bytes,
    // D: series with varied sizes (month mode -> forces continuation of 2026-03 below 2026 год!)
    buildBatchArchive({
      jobId: 'seq-d',
      project,
      grouping: { mode: 'month', utcOffsetMinutes: 180 },
      documents: [{
        documentId: 'seq-d-1',
        title: 'Серия D',
        createdAt: '2026-03-05T11:00:00+03:00',
        revisionId: 'r1',
        kartofxBytes: makeCardBytes({
          id: 'seq-d-1',
          name: 'Серия D',
          slides: [
            { id: 'sd-1', name: 'S1', width: 320, height: 480 },
            { id: 'sd-2', name: 'S2', width: 1200, height: 360 },
          ],
        }),
      }],
    }).bytes,
    // E: day mode 2026-03-14 (expands 2026-03 continuation)
    buildBatchArchive({
      jobId: 'seq-e',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 180 },
      documents: [{
        documentId: 'seq-e-1',
        title: 'E1',
        createdAt: '2026-03-14T10:00:00+03:00',
        revisionId: 'r1',
        kartofxBytes: makeCardBytes({ id: 'seq-e-1', name: 'E1' }),
      }],
    }).bytes,
    // F: re-import A with newer timestamp (0 created)
    buildBatchArchive({
      jobId: 'seq-f',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 180 },
      documents: aDocs.map((d, i) => ({
        ...d,
        revisionId: 'r-reexport',
        kartofxBytes: makeCardBytes({
          id: `seq-a-${i + 1}`,
          name: `A${i + 1}`,
          createdAt: '2026-04-01T12:00:00.000Z',
          slides: [{ id: `seq-a-${i + 1}-s1`, name: `A${i + 1}`, width: 360 + (i % 3) * 80, height: 260 + (i % 2) * 100 }],
        }),
      })),
    }).bytes,
    // G: mixed revisions (2 unchanged + 2 new revisions + 2 new)
    buildBatchArchive({
      jobId: 'seq-g',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 180 },
      documents: [
        aDocs[0],
        aDocs[1],
        {
          documentId: 'seq-a-3',
          title: 'A3 v2',
          createdAt: '2026-03-10T11:15:00+03:00',
          revisionId: 'r2',
          kartofxBytes: makeCardBytes({ id: 'seq-a-3', name: 'A3 v2', slides: [{ id: 'seq-a-3-s1', name: 'A3 v2', width: 520, height: 360, color: '#00a86b' }] }),
        },
        {
          documentId: 'seq-g-new',
          title: 'G-new',
          createdAt: '2026-03-19T10:00:00+03:00',
          revisionId: 'r1',
          kartofxBytes: makeCardBytes({ id: 'seq-g-new', name: 'G-new' }),
        },
      ],
    }).bytes,
    // J: 60 docs across weeks in Feb & Mar 2026 (expands 2026 год heavily -> MUST NOT overlap 2026-03 (продолжение 2)!)
    buildBatchArchive({
      jobId: 'seq-j',
      project,
      grouping: { mode: 'week', utcOffsetMinutes: 180 },
      documents: Array.from({ length: 60 }, (_, i) => {
        const day = 1 + (i % 28);
        const month = i < 30 ? '02' : '03';
        return {
          documentId: `seq-j-${i + 1}`,
          title: `J-${i + 1}`,
          createdAt: `2026-${month}-${String(day).padStart(2, '0')}T12:00:00+03:00`,
          revisionId: 'r1',
          kartofxBytes: makeCardBytes({
            id: `seq-j-${i + 1}`,
            name: `J-${i + 1}`,
            slides: [{ id: `seq-j-${i + 1}-s1`, name: `J-${i + 1}`, width: 240 + (i % 4) * 40, height: 180 + (i % 3) * 40 }],
          }),
        };
      }),
    }).bytes,
    // K: undated + dated
    buildBatchArchive({
      jobId: 'seq-k',
      project,
      grouping: { mode: 'day', utcOffsetMinutes: 180 },
      documents: [
        { documentId: 'seq-k-1', title: 'Undated 1', createdAt: null, revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'seq-k-1', name: 'Undated 1' }) },
        { documentId: 'seq-k-2', title: 'Dated 1', createdAt: '2026-03-22T12:00:00+03:00', revisionId: 'r1', kartofxBytes: makeCardBytes({ id: 'seq-k-2', name: 'Dated 1' }) },
      ],
    }).bytes,
  ];

  for (const [stepIdx, bytes] of seqBatches.entries()) {
    const res = await h.runBatch(bytes, { bindProject: true });
    if (res.summary) assert.equal(res.summary.status, 'completed', `Batch step ${stepIdx} failed`);
    assertNoAbsoluteOverlaps(h.host.api.currentPage);
  }

  // Verify every single expected document frame was created and none lost/overwritten
  const allManagedFrames = collectAllNodes(h.host.api.currentPage)
    .filter(n => n.type === 'FRAME' && parseBatchNodeMeta(n.getPluginData(BATCH_NODE_KEY))?.t === 'frame');
  // 6 (A) + 12 (B) + 4 (C) + 2 (D) + 1 (E) + 0 (F) + 2 (G) + 60 (J) + 2 (K) = 89 frames
  assert.equal(allManagedFrames.length, 89);
});

test('partial series recovery restores ONLY missing slide(s) without duplicating or moving surviving slides', async () => {
  const h = createHarness();
  const project = { id: 'proj-partial', name: 'Partial' };
  const seriesBytes = makeCardBytes({
    id: 'ser-3',
    name: 'Триптих',
    slides: [
      { id: 'ser-s1', name: 'Слайд 1', width: 320, height: 320 },
      { id: 'ser-s2', name: 'Слайд 2', width: 420, height: 320 },
      { id: 'ser-s3', name: 'Слайд 3', width: 360, height: 480 },
    ],
  });
  const batch = buildBatchArchive({
    jobId: 'job-ser-1',
    project,
    grouping: { mode: 'day', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'ser-3', createdAt: '2026-03-10T12:00:00+03:00', revisionId: 'r1', kartofxBytes: seriesBytes },
    ],
  });

  const first = await h.runBatch(batch.bytes, { bindProject: true });
  assert.equal(first.summary?.imported, 1);
  assert.equal(first.summary?.framesCreated, 3);

  const framesBefore = collectAllNodes(h.host.api.currentPage).filter(n => n.type === 'FRAME');
  assert.equal(framesBefore.length, 3);
  const [f1, f2, f3] = framesBefore;
  // Delete slide 2, rename slide 1, move slide 3 manually
  f2.remove();
  f1.name = 'Ручное имя 1';
  f3.x += 20;

  // Re-import: must detect incomplete-retry and restore ONLY 1 missing slide (ser-s2)
  const retry = await h.runBatch(batch.bytes);
  assert.equal(retry.preview.counts.retryCount, 1);
  assert.equal(retry.summary?.imported, 1);
  assert.equal(retry.summary?.framesCreated, 1);
  assert.ok(retry.docOutcomes[0].diagnostics.some(d => d.code === 'batch.partial-series-restored'));

  const framesAfter = collectAllNodes(h.host.api.currentPage).filter(n => n.type === 'FRAME');
  assert.equal(framesAfter.length, 3);
  assert.equal(f1.name, 'Ручное имя 1');
  assert.ok(framesAfter.some(f => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.l === 'ser-s2'));
  assertNoAbsoluteOverlaps(h.host.api.currentPage);

  // Subsequent re-import: all 3 slides present -> 0 created
  const third = await h.runBatch(batch.bytes);
  assert.equal(third.preview.counts.skippedDuplicateCount, 1);
  assert.equal(third.summary, null);
});

test('cross-page dynamic-page idempotency skips documents moved to another unloaded page without switching currentPage', async () => {
  const h = createHarness();
  const project = { id: 'proj-pages', name: 'Pages' };
  const page1 = h.host.api.currentPage;

  const cardBytes = makeCardBytes({ id: 'p-card', name: 'Переносимая' });
  const seriesBytes = makeCardBytes({
    id: 'p-ser',
    name: 'Разделённая серия',
    slides: [
      { id: 'ps-1', name: 'S1', width: 300, height: 300 },
      { id: 'ps-2', name: 'S2', width: 300, height: 300 },
      { id: 'ps-3', name: 'S3', width: 300, height: 300 },
    ],
  });

  const archive1 = buildBatchArchive({
    jobId: 'job-p1',
    project,
    grouping: { mode: 'month', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'p-card', createdAt: '2026-03-10T10:00:00+03:00', revisionId: 'r1', kartofxBytes: cardBytes },
      { documentId: 'p-ser', createdAt: '2026-03-10T11:00:00+03:00', revisionId: 'r1', kartofxBytes: seriesBytes },
    ],
  });
  await h.runBatch(archive1.bytes, { bindProject: true });

  // Create Page 2 (initially unloaded under dynamic-page!) and move p-card + 2 slides of p-ser to Page 2, delete slide 3
  const page2 = h.host.addPage('Page 2', false);
  const allP1Frames = collectAllNodes(page1).filter(n => n.type === 'FRAME');
  const movedCard = allP1Frames.find(f => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.d === 'p-card')!;
  const serFrames = allP1Frames.filter(f => parseBatchNodeMeta(f.getPluginData(BATCH_NODE_KEY))?.d === 'p-ser');
  h.host.moveToPage(movedCard, page2);
  h.host.moveToPage(serFrames[0], page2);
  h.host.moveToPage(serFrames[1], page2);
  serFrames[2].remove(); // 1 missing slide (ps-3)

  assert.equal(h.host.api.currentPage, page1);
  const loadsBefore = h.host.stats.pageLoads;

  // Re-import archive1 + a brand-new card while currentPage is still Page 1
  const newCard = makeCardBytes({ id: 'p-new', name: 'Новая на стр.1' });
  const archive2 = buildBatchArchive({
    jobId: 'job-p2',
    project,
    grouping: { mode: 'month', utcOffsetMinutes: 180 },
    documents: [
      { documentId: 'p-card', createdAt: '2026-03-10T10:00:00+03:00', revisionId: 'r1', kartofxBytes: cardBytes },
      { documentId: 'p-ser', createdAt: '2026-03-10T11:00:00+03:00', revisionId: 'r1', kartofxBytes: seriesBytes },
      { documentId: 'p-new', createdAt: '2026-03-10T12:00:00+03:00', revisionId: 'r1', kartofxBytes: newCard },
    ],
  });

  const res2 = await h.runBatch(archive2.bytes);
  assert.equal(h.host.api.currentPage, page1); // Never switched page!
  assert.ok(h.host.stats.pageLoads > loadsBefore, 'Expected unloaded Page 2 to be loaded via loadAsync()');
  assert.equal(res2.preview.indexScope, 'document');
  assert.equal(res2.preview.counts.skippedDuplicateCount, 1); // p-card on Page 2 recognized!
  assert.equal(res2.preview.counts.retryCount, 1); // p-ser missing only ps-3!
  assert.equal(res2.preview.counts.newCount, 1); // p-new!
  assert.equal(res2.summary?.imported, 2);
  assert.equal(res2.summary?.framesCreated, 2); // Only ps-3 + p-new created on Page 1!
  assertNoAbsoluteOverlaps(page1);
});
