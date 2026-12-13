import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { register } from 'node:module';
import { resolve } from 'node:path';
import { encodeExchange } from '../../src/exchange/index.mjs';
import { minimalFixture } from '../exchange/fixtures.mjs';

register(new URL('./ts-loader.mjs', import.meta.url).href);

const { buildBatchArchive, inspectBatchArchive, validateBatchPackages } = await import('../../integrations/figma/src/batch-container.ts');
const { resolveCalendarBucket } = await import('../../integrations/figma/src/batch-calendar.ts');
const { applyBatchDocument, createBatchSession } = await import('../../integrations/figma/src/batch-controller.ts');
const { mockHost } = await import('../../integrations/figma/test/host.mjs');

const rootDir = resolve(import.meta.dirname, '../..');
const png = new Uint8Array(readFileSync(resolve(rootDir, 'tests/fixtures/sample.png')));
const outPath = resolve(rootDir, 'integrations/figma/dist/c7a-measurements.json');

function makeDocBytes(i) {
  const base = minimalFixture();
  const doc = base.documents[0];
  doc.id = `bench-doc-${i}`;
  doc.name = `Бенчмарк ${i}`;
  doc.kind = 'card';
  doc.slides = [{
    id: `bench-slide-${i}`,
    name: `Слайд ${i}`,
    width: 320 + (i % 4) * 60,
    height: 240 + (i % 3) * 60,
    background: { color: '#ffffff', opacity: 1 },
    nodes: [
      {
        kind: 'rect',
        id: `rect-${i}`,
        name: 'Фон',
        visible: true,
        locked: false,
        w: 200,
        h: 120,
        transform: [[1, 0, 20], [0, 1, 20]],
        opacity: 1,
        fill: { color: '#5f42d4', opacity: 1 },
      },
      {
        kind: 'text',
        id: `txt-${i}`,
        name: 'Текст',
        visible: true,
        locked: false,
        w: 200,
        h: 40,
        transform: [[1, 0, 20], [0, 1, 150]],
        opacity: 1,
        text: {
          value: `Карточка №${i}`,
          base: {
            font: { family: 'Inter', style: 'Regular' },
            size: 16,
            fill: { color: '#171b27', opacity: 1 },
            lineHeight: 'auto',
            letterSpacing: 0,
            decoration: 'NONE',
          },
          runs: [],
          align: 'LEFT',
          vertical: 'TOP',
        },
      },
    ],
  }];
  return encodeExchange(base).bytes;
}

async function runScenario(count) {
  const docs = Array.from({ length: count }, (_, i) => ({
    documentId: `bench-doc-${i}`,
    title: `Бенчмарк ${i}`,
    createdAt: `2026-03-${String(1 + (i % 28)).padStart(2, '0')}T12:00:00+03:00`,
    revisionId: 'rev-1',
    kartofxBytes: makeDocBytes(i),
  }));

  const memStart = process.memoryUsage();
  const tBuild0 = performance.now();
  const built = buildBatchArchive({
    jobId: `bench-${count}`,
    project: { id: `proj-bench-${count}`, name: `Benchmark ${count}` },
    grouping: { mode: 'week', utcOffsetMinutes: 180 },
    documents: docs,
  });
  const buildMs = +(performance.now() - tBuild0).toFixed(2);

  const tInspect0 = performance.now();
  const inspected = inspectBatchArchive(built.bytes);
  await validateBatchPackages(inspected);
  const preflightMs = +(performance.now() - tInspect0).toFixed(2);

  const host = mockHost({ imageBytes: png });
  const session = await createBatchSession(host.api, {
    kind: 'batch-begin',
    jobId: built.manifest.jobId,
    project: built.manifest.project,
    grouping: 'week',
    policy: 'keep-new-revision',
    bindProject: true,
    stopOnError: false,
    totalDocuments: count,
  });

  const perDocMs = [];
  const tApplyAll0 = performance.now();
  for (let i = 0; i < count; i++) {
    const doc = built.manifest.documents[i];
    const pkgBytes = inspected.packages.get(doc.packagePath);
    const bucket = resolveCalendarBucket(doc, 'week', 180);
    const t0 = performance.now();
    const res = await applyBatchDocument(
      host.api,
      session,
      {
        kind: 'batch-doc-start',
        docIndex: i,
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
        size: pkgBytes.length,
        sha: doc.packageSha256,
        acceptWarnings: true,
        fault: '',
      },
      pkgBytes,
      { aborted: false },
      () => {},
    );
    if (res.status !== 'imported') throw new Error('Benchmark doc failed: ' + JSON.stringify(res.diagnostics));
    perDocMs.push(performance.now() - t0);
  }
  const totalApplyMs = +(performance.now() - tApplyAll0).toFixed(2);
  const memEnd = process.memoryUsage();

  const sorted = [...perDocMs].sort((a, b) => a - b);
  return {
    documentCount: count,
    archiveBytes: built.bytes.length,
    buildMs,
    preflightMs,
    totalApplyMs,
    perDocAvgMs: +(perDocMs.reduce((a, b) => a + b, 0) / count).toFixed(3),
    perDocMedianMs: +sorted[Math.floor(sorted.length / 2)].toFixed(3),
    perDocMaxMs: +sorted[sorted.length - 1].toFixed(3),
    createdNodes: host.stats.creates,
    heapDeltaBytes: memEnd.heapUsed - memStart.heapUsed,
    rssBytes: memEnd.rss,
  };
}

const results = [];
for (const n of [10, 50, 100]) {
  results.push(await runScenario(n));
}

const report = {
  environment: {
    runtime: process.version,
    os: process.platform,
    arch: process.arch,
    note: 'Node.js + mock Plugin API only; NOT physical Figma Desktop latency or memory.',
  },
  scenarios: results,
};

await writeFile(outPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
