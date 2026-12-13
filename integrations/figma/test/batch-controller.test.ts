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
