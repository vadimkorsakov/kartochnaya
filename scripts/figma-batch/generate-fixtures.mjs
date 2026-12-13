import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { register } from 'node:module';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { encodeExchange, typographyEnvelope } from '../../src/exchange/index.mjs';
import { encodeKartochnayaSnapshot } from '../../src/exchange/adapters/kartochnaya-export.mjs';
import { crc32 } from '../../src/exchange/zip.mjs';
import { fromF0Fixture, f0Samples, minimalFixture } from '../exchange/fixtures.mjs';
import { createdAt as f4aCreatedAt } from '../figma-f4a/fixtures.mjs';
import { native as f4bNative } from '../figma-f4b/fixtures.mjs';

register(new URL('./ts-loader.mjs', import.meta.url).href);

const { buildBatchArchive, inspectBatchArchive } = await import('../../integrations/figma/src/batch-container.ts');

const rootDir = resolve(import.meta.dirname, '../..');
const outDir = resolve(rootDir, 'integrations/figma/dist/batch-fixtures');

const MAIN_PROJECT = { id: 'proj-c7a-main', name: 'КАРТОЧНАЯ · Тестовый каталог C7a' };
const OTHER_PROJECT = { id: 'proj-c7a-foreign', name: 'Сторонний проект' };

function makePng(width, height, seed = 1) {
  const img = new PNG({ width, height });
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    img.data[i] = (seed >>> 24) & 255;
    img.data[i + 1] = (seed >>> 16) & 255;
    img.data[i + 2] = (seed >>> 8) & 255;
    img.data[i + 3] = 255;
  }
  return PNG.sync.write(img, { colorType: 2 });
}

function makeJpeg(width, height) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data.set([(i * 3) % 251, (i * 5) % 239, 140, 255], i);
  }
  return Buffer.from(jpeg.encode({ data, width, height }, 85).data);
}

function makeSimpleCard({
  docId,
  title,
  kind = 'card',
  width = 420,
  height = 300,
  color = '#5f42d4',
  bg = '#ffffff',
  exportTs = '2026-03-01T10:00:00.000Z',
  slides,
}) {
  const base = minimalFixture();
  base.createdAt = exportTs;
  const doc = base.documents[0];
  doc.id = docId;
  doc.name = title;
  doc.kind = kind;
  const slideDefs = slides ?? [{ id: `${docId}-s1`, name: title, width, height, color, bg }];
  doc.slides = slideDefs.map((s, idx) => ({
    id: s.id ?? `${docId}-s${idx + 1}`,
    name: s.name ?? `${title} · ${idx + 1}`,
    width: s.width ?? width,
    height: s.height ?? height,
    background: { color: s.bg ?? bg, opacity: 1 },
    nodes: [
      {
        kind: 'rect',
        id: `${docId}-rect-${idx}`,
        name: 'Плашка',
        visible: true,
        locked: false,
        w: Math.max(40, (s.width ?? width) - 48),
        h: Math.max(40, Math.floor(((s.height ?? height) - 48) * 0.55)),
        transform: [[1, 0, 24], [0, 1, 24]],
        opacity: 1,
        corner: 12,
        fill: { color: s.color ?? color, opacity: 1 },
      },
      {
        kind: 'text',
        id: `${docId}-txt-${idx}`,
        name: 'Заголовок',
        visible: true,
        locked: false,
        w: Math.max(80, (s.width ?? width) - 48),
        h: 48,
        transform: [[1, 0, 24], [0, 1, Math.max(40, (s.height ?? height) - 80)]],
        opacity: 1,
        text: {
          value: s.label ?? title,
          base: {
            font: { family: 'Inter', style: 'Bold' },
            size: 20,
            fill: { color: '#171b27', opacity: 1 },
            lineHeight: 'auto',
            letterSpacing: 0,
            decoration: 'NONE',
          },
          runs: [],
          align: 'LEFT',
          vertical: 'CENTER',
        },
      },
    ],
  }));
  return encodeExchange(base).bytes;
}

function makeRichDocument() {
  const desktop = fromF0Fixture(f0Samples().desktop);
  const pngBytes = makePng(48, 48, 7);
  const jpegBytes = makeJpeg(64, 48);
  const pngHash = createHash('sha256').update(pngBytes).digest('hex');
  const jpegHash = createHash('sha256').update(jpegBytes).digest('hex');
  const slide = desktop.documents[0].slides[0];
  slide.nodes.push(
    {
      kind: 'rect',
      id: 'rich-png',
      name: 'Фото PNG',
      visible: true,
      locked: false,
      w: 64,
      h: 64,
      transform: [[1, 0, 20], [0, 1, 210]],
      opacity: 1,
      image: { id: pngHash, mode: 'FILL' },
    },
    {
      kind: 'rect',
      id: 'rich-jpeg',
      name: 'Фото JPEG',
      visible: true,
      locked: false,
      w: 80,
      h: 60,
      transform: [[1, 0, 100], [0, 1, 210]],
      opacity: 1,
      image: { id: jpegHash, mode: 'FIT' },
    },
    {
      kind: 'rect',
      id: 'rich-grad',
      name: 'Градиент',
      visible: true,
      locked: false,
      w: 120,
      h: 60,
      transform: [[1, 0, 200], [0, 1, 210]],
      opacity: 1,
      gradient: {
        mode: 'LINEAR',
        start: [0, 0],
        end: [1, 1],
        opacity: 1,
        stops: [
          { position: 0, color: '#5f42d4', opacity: 1 },
          { position: 1, color: '#ec5743', opacity: 1 },
        ],
      },
    },
  );
  desktop.assets.push({ bytes: pngBytes }, { bytes: jpegBytes });
  Object.assign(desktop, typographyEnvelope(desktop.documents, [...desktop.requiredCapabilities, 'raster.png', 'raster.jpeg']));
  return encodeExchange(desktop).bytes;
}

function makeCorruptNestedZip(validArchiveBytes) {
  const inspected = inspectBatchArchive(validArchiveBytes);
  const doc = inspected.manifest.documents[0];
  const brokenKartofx = new Uint8Array(inspected.packages.get(doc.packagePath));
  brokenKartofx[45] ^= 0x5a;
  const manifest = {
    ...inspected.manifest,
    jobId: 'job-corrupt-nested',
    documents: [{
      ...doc,
      packageSha256: createHash('sha256').update(brokenKartofx).digest('hex'),
    }],
  };
  const enc = new TextEncoder();
  const entries = [
    ['batch-manifest.json', enc.encode(JSON.stringify(manifest))],
    [doc.packagePath, brokenKartofx],
  ];
  let localBytes = 0;
  let centralBytes = 0;
  const prepared = entries.map(([name, data]) => {
    const nb = enc.encode(name);
    localBytes += 30 + nb.length + data.length;
    centralBytes += 46 + nb.length;
    return { nb, data, crc: crc32(data) };
  });
  const out = new Uint8Array(localBytes + centralBytes + 22);
  const view = new DataView(out.buffer);
  let local = 0;
  let central = localBytes;
  for (const { nb, data, crc } of prepared) {
    view.setUint32(local, 0x04034b50, true);
    view.setUint16(local + 4, 20, true);
    view.setUint16(local + 12, 0x0021, true);
    view.setUint32(local + 14, crc, true);
    view.setUint32(local + 18, data.length, true);
    view.setUint32(local + 22, data.length, true);
    view.setUint16(local + 26, nb.length, true);
    out.set(nb, local + 30);
    out.set(data, local + 30 + nb.length);
    view.setUint32(central, 0x02014b50, true);
    view.setUint16(central + 4, 20, true);
    view.setUint16(central + 6, 20, true);
    view.setUint16(central + 14, 0x0021, true);
    view.setUint32(central + 16, crc, true);
    view.setUint32(central + 20, data.length, true);
    view.setUint32(central + 24, data.length, true);
    view.setUint16(central + 28, nb.length, true);
    view.setUint32(central + 42, local, true);
    out.set(nb, central + 46);
    local += 30 + nb.length + data.length;
    central += 46 + nb.length;
  }
  view.setUint32(central, 0x06054b50, true);
  view.setUint16(central + 8, entries.length, true);
  view.setUint16(central + 10, entries.length, true);
  view.setUint32(central + 12, centralBytes, true);
  view.setUint32(central + 16, localBytes, true);
  return out;
}

await mkdir(outDir, { recursive: true });

const aDocs = Array.from({ length: 6 }, (_, i) => {
  const w = 360 + (i % 3) * 80;
  const h = 260 + (i % 2) * 100;
  return {
    documentId: `doc-a-${i + 1}`,
    title: `Карточка A${i + 1}`,
    createdAt: `2026-03-10T${String(9 + i).padStart(2, '0')}:15:00+03:00`,
    revisionId: 'rev-a-1',
    kartofxBytes: makeSimpleCard({
      docId: `doc-a-${i + 1}`,
      title: `Карточка A${i + 1}`,
      width: w,
      height: h,
      color: ['#5f42d4', '#ec5743', '#2a8c6c', '#c97b18', '#3366cc', '#8f3ab8'][i],
    }),
  };
});

const aBuilt = buildBatchArchive({
  jobId: 'job-a-same-day',
  project: MAIN_PROJECT,
  grouping: { mode: 'day', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: aDocs,
});

const bDates = [
  '2026-03-02T10:00:00+03:00', '2026-03-03T11:00:00+03:00', '2026-03-04T12:00:00+03:00', '2026-03-06T15:00:00+03:00',
  '2026-03-09T09:30:00+03:00', '2026-03-10T14:00:00+03:00', '2026-03-12T16:00:00+03:00', '2026-03-13T18:00:00+03:00',
  '2026-03-16T08:00:00+03:00', '2026-03-17T10:00:00+03:00', '2026-03-19T12:00:00+03:00', '2026-03-21T17:00:00+03:00',
];
const bBuilt = buildBatchArchive({
  jobId: 'job-b-3-weeks',
  project: MAIN_PROJECT,
  grouping: { mode: 'week', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: bDates.map((ts, i) => ({
    documentId: `doc-b-${i + 1}`,
    title: `Недельная карточка B${i + 1}`,
    createdAt: ts,
    revisionId: 'rev-b-1',
    kartofxBytes: makeSimpleCard({ docId: `doc-b-${i + 1}`, title: `Недельная B${i + 1}`, width: 380, height: 280 }),
  })),
});

const cDates = [
  { id: 'c1', title: 'Переход недели 2025-12-29 (2026-W01)', ts: '2025-12-29T12:00:00+03:00' },
  { id: 'c2', title: 'Конец года 2025-12-31', ts: '2025-12-31T22:30:00+03:00' },
  { id: 'c3', title: 'Новый год 2026-01-01', ts: '2026-01-01T01:00:00+03:00' },
  { id: 'c4', title: 'Конец февраля 2026-02-28', ts: '2026-02-28T18:00:00+03:00' },
  { id: 'c5', title: 'Начало марта 2026-03-01', ts: '2026-03-01T09:00:00+03:00' },
  { id: 'c6', title: 'Полночь UTC 2026-03-15T22:30Z (+03:00 -> 16 мар)', ts: '2026-03-15T22:30:00.000Z' },
];
const cBuilt = buildBatchArchive({
  jobId: 'job-c-months-years',
  project: MAIN_PROJECT,
  grouping: { mode: 'week', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: cDates.map(item => ({
    documentId: `doc-${item.id}`,
    title: item.title,
    createdAt: item.ts,
    revisionId: 'rev-c-1',
    kartofxBytes: makeSimpleCard({ docId: `doc-${item.id}`, title: item.title, width: 420, height: 300 }),
  })),
});

const dBuilt = buildBatchArchive({
  jobId: 'job-d-series',
  project: MAIN_PROJECT,
  grouping: { mode: 'month', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: [
    {
      documentId: 'doc-d-series-1',
      title: 'Серия разноформатная',
      createdAt: '2026-03-05T11:00:00+03:00',
      revisionId: 'rev-d-1',
      kartofxBytes: makeSimpleCard({
        docId: 'doc-d-series-1',
        title: 'Серия разноформатная',
        slides: [
          { id: 'd1-s1', name: 'Портрет', width: 320, height: 480, color: '#5f42d4' },
          { id: 'd1-s2', name: 'Квадрат', width: 480, height: 480, color: '#2a8c6c' },
          { id: 'd1-s3', name: 'Широкий баннер', width: 1200, height: 360, color: '#ec5743' },
        ],
      }),
    },
    {
      documentId: 'doc-d-series-2',
      title: 'Серия плакатов',
      kind: 'card',
      createdAt: '2026-03-06T11:00:00+03:00',
      revisionId: 'rev-d-1',
      kartofxBytes: makeSimpleCard({
        docId: 'doc-d-series-2',
        title: 'Серия плакатов',
        kind: 'card',
        slides: [
          { id: 'd2-s1', name: 'Обложка', width: 500, height: 500, color: '#3366cc' },
          { id: 'd2-s2', name: 'Высокий постер', width: 400, height: 1100, color: '#8f3ab8' },
        ],
      }),
    },
    {
      documentId: 'doc-d-tpl-1',
      title: 'Одиночный шаблон',
      kind: 'template',
      createdAt: '2026-03-06T14:00:00+03:00',
      revisionId: 'rev-d-1',
      kartofxBytes: makeSimpleCard({
        docId: 'doc-d-tpl-1',
        title: 'Одиночный шаблон',
        kind: 'template',
        width: 480,
        height: 640,
        color: '#0f766e',
      }),
    },
  ],
});

const f4bSnap = encodeKartochnayaSnapshot(f4bNative, { createdAt: f4aCreatedAt });
if (!f4bSnap.ok) throw new Error('Failed to encode f4b fixture: ' + JSON.stringify(f4bSnap.diagnostics));

const eBuilt = buildBatchArchive({
  jobId: 'job-e-rich',
  project: MAIN_PROJECT,
  grouping: { mode: 'day', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: [
    {
      documentId: 'doc-e-rich-graphics',
      title: 'Графика, градиенты и фото',
      createdAt: '2026-03-14T10:00:00+03:00',
      revisionId: 'rev-e-1',
      kartofxBytes: makeRichDocument(),
    },
    {
      documentId: 'doc-e-rich-text',
      title: 'Сложный текст и списки',
      createdAt: '2026-03-14T11:00:00+03:00',
      revisionId: 'rev-e-1',
      kartofxBytes: f4bSnap.bytes,
    },
  ],
});

const fBuilt = buildBatchArchive({
  jobId: 'job-f-reimport-unchanged',
  project: MAIN_PROJECT,
  grouping: { mode: 'day', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: aDocs.map((d, i) => ({
    ...d,
    revisionId: 'rev-f-reexported-same-content',
    kartofxBytes: makeSimpleCard({
      docId: `doc-a-${i + 1}`,
      title: `Карточка A${i + 1}`,
      width: 360 + (i % 3) * 80,
      height: 260 + (i % 2) * 100,
      color: ['#5f42d4', '#ec5743', '#2a8c6c', '#c97b18', '#3366cc', '#8f3ab8'][i],
      exportTs: '2026-04-01T12:00:00.000Z',
    }),
  })),
});

const gBuilt = buildBatchArchive({
  jobId: 'job-g-mixed-revisions',
  project: MAIN_PROJECT,
  grouping: { mode: 'day', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: [
    aDocs[0],
    aDocs[1],
    {
      documentId: 'doc-a-3',
      title: 'Карточка A3 (обновлённая)',
      createdAt: '2026-03-10T11:15:00+03:00',
      updatedAt: '2026-03-18T14:00:00+03:00',
      revisionId: 'rev-a-2',
      kartofxBytes: makeSimpleCard({ docId: 'doc-a-3', title: 'Карточка A3 · Новая версия', width: 520, height: 360, color: '#00a86b' }),
    },
    {
      documentId: 'doc-a-4',
      title: 'Карточка A4 (обновлённая)',
      createdAt: '2026-03-10T12:15:00+03:00',
      updatedAt: '2026-03-18T15:00:00+03:00',
      revisionId: 'rev-a-2',
      kartofxBytes: makeSimpleCard({ docId: 'doc-a-4', title: 'Карточка A4 · Новая версия', width: 360, height: 420, color: '#111827' }),
    },
    {
      documentId: 'doc-g-new-1',
      title: 'Новая карточка G1',
      createdAt: '2026-03-10T16:00:00+03:00',
      revisionId: 'rev-g-1',
      kartofxBytes: makeSimpleCard({ docId: 'doc-g-new-1', title: 'Новая карточка G1', width: 420, height: 300, color: '#e11d48' }),
    },
    {
      documentId: 'doc-g-new-2',
      title: 'Новая карточка G2',
      createdAt: '2026-03-19T10:00:00+03:00',
      revisionId: 'rev-g-1',
      kartofxBytes: makeSimpleCard({ docId: 'doc-g-new-2', title: 'Новая карточка G2', width: 420, height: 300, color: '#0284c7' }),
    },
  ],
});

const hBuilt = buildBatchArchive({
  jobId: 'job-h-other-project',
  project: OTHER_PROJECT,
  grouping: { mode: 'day', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: [
    {
      documentId: 'doc-h-1',
      title: 'Карточка чужого проекта',
      createdAt: '2026-03-10T10:00:00+03:00',
      revisionId: 'rev-h-1',
      kartofxBytes: makeSimpleCard({ docId: 'doc-h-1', title: 'Чужой проект' }),
    },
  ],
});

const iBase = buildBatchArchive({
  jobId: 'job-i-base',
  project: MAIN_PROJECT,
  grouping: { mode: 'day' },
  documents: [aDocs[0]],
});
const iCorruptOuter = new Uint8Array(iBase.bytes);
iCorruptOuter[Math.floor(iCorruptOuter.length * 0.5)] ^= 0xff;
const iCorruptNested = makeCorruptNestedZip(iBase.bytes);

const jBuilt = buildBatchArchive({
  jobId: 'job-j-60-docs',
  project: MAIN_PROJECT,
  grouping: { mode: 'week', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: Array.from({ length: 60 }, (_, i) => {
    const day = 1 + (i % 28);
    const month = i < 30 ? '02' : '03';
    return {
      documentId: `doc-j-${i + 1}`,
      title: `Синтетика J-${i + 1}`,
      createdAt: `2026-${month}-${String(day).padStart(2, '0')}T12:00:00+03:00`,
      revisionId: 'rev-j-1',
      kartofxBytes: makeSimpleCard({
        docId: `doc-j-${i + 1}`,
        title: `J-${i + 1}`,
        width: 240 + (i % 4) * 40,
        height: 180 + (i % 3) * 40,
      }),
    };
  }),
});

const kBuilt = buildBatchArchive({
  jobId: 'job-k-missing-dates',
  project: MAIN_PROJECT,
  grouping: { mode: 'day', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: [
    {
      documentId: 'doc-k-undated-1',
      title: 'Без даты 1',
      createdAt: null,
      revisionId: 'rev-k-1',
      kartofxBytes: makeSimpleCard({ docId: 'doc-k-undated-1', title: 'Без даты 1' }),
    },
    {
      documentId: 'doc-k-undated-2',
      title: 'Без даты 2',
      createdAt: null,
      revisionId: 'rev-k-1',
      kartofxBytes: makeSimpleCard({ docId: 'doc-k-undated-2', title: 'Без даты 2' }),
    },
    {
      documentId: 'doc-k-dated-1',
      title: 'С датой',
      createdAt: '2026-03-22T12:00:00+03:00',
      revisionId: 'rev-k-1',
      kartofxBytes: makeSimpleCard({ docId: 'doc-k-dated-1', title: 'С датой' }),
    },
  ],
});

// Compact 6-doc fixture reproducing nested year->week collision pressure after A -> B -> D without importing 60 docs of J
const lCollisionDates = [
  '2026-01-27T12:00:00+03:00', // 2026-W05
  '2026-02-03T12:00:00+03:00', // 2026-W06
  '2026-02-10T12:00:00+03:00', // 2026-W07
  '2026-02-17T12:00:00+03:00', // 2026-W08
  '2026-03-10T12:00:00+03:00', // 2026-W11 (appends to existing week)
  '2026-03-24T12:00:00+03:00', // 2026-W13
];
const lBuilt = buildBatchArchive({
  jobId: 'job-l-collision-repro',
  project: MAIN_PROJECT,
  grouping: { mode: 'week', timeZone: 'Europe/Moscow', utcOffsetMinutes: 180 },
  documents: lCollisionDates.map((ts, i) => ({
    documentId: `doc-l-${i + 1}`,
    title: `Коллизия L-${i + 1}`,
    createdAt: ts,
    revisionId: 'rev-l-1',
    kartofxBytes: makeSimpleCard({
      docId: `doc-l-${i + 1}`,
      title: `Коллизия L-${i + 1}`,
      width: 440,
      height: 360,
      color: '#be123c',
    }),
  })),
});

const outputs = [
  ['A-6-cards-same-day.kartobatch', aBuilt.bytes, aBuilt.manifest],
  ['B-12-docs-3-weeks.kartobatch', bBuilt.bytes, bBuilt.manifest],
  ['C-months-and-years.kartobatch', cBuilt.bytes, cBuilt.manifest],
  ['D-series-varied-sizes.kartobatch', dBuilt.bytes, dBuilt.manifest],
  ['E-rich-content.kartobatch', eBuilt.bytes, eBuilt.manifest],
  ['F-reimport-new-export-timestamp.kartobatch', fBuilt.bytes, fBuilt.manifest],
  ['G-mixed-revisions.kartobatch', gBuilt.bytes, gBuilt.manifest],
  ['H-other-project.kartobatch', hBuilt.bytes, hBuilt.manifest],
  ['I-corrupt-container.kartobatch', iCorruptOuter, { corrupt: 'outer-crc' }],
  ['I-corrupt-nested-kartofx.kartobatch', iCorruptNested, { corrupt: 'nested-kartofx' }],
  ['J-large-60-docs.kartobatch', jBuilt.bytes, jBuilt.manifest],
  ['K-missing-dates.kartobatch', kBuilt.bytes, kBuilt.manifest],
  ['L-collision-repro.kartobatch', lBuilt.bytes, lBuilt.manifest],
];

const shaLines = [];
const summary = [];

for (const [name, bytes, meta] of outputs) {
  await writeFile(join(outDir, name), bytes);
  const sha = createHash('sha256').update(bytes).digest('hex');
  shaLines.push(`${sha}  ${name}`);
  summary.push({
    file: name,
    bytes: bytes.length,
    sha256: sha,
    documents: 'documents' in meta ? meta.documents.length : undefined,
    slides: 'documents' in meta ? meta.documents.reduce((acc, d) => acc + d.slideCount, 0) : undefined,
    projectId: 'project' in meta ? meta.project.id : undefined,
    note: 'corrupt' in meta ? meta.corrupt : undefined,
  });
}

await writeFile(join(outDir, 'SHA256SUMS.txt'), shaLines.join('\n') + '\n');
await writeFile(join(outDir, 'manifest-summary.json'), JSON.stringify({ outDir, fixtures: summary }, null, 2) + '\n');
console.log(`Generated ${outputs.length} C7a batch fixtures in ${outDir}`);
