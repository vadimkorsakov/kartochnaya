import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { encodeKartochnayaSnapshotWithImages } from '../../src/exchange/adapters/kartochnaya-export.mjs';
import { assembleBatchParts, prepareBatchDocuments } from '../../src/editor/figma-batch-exporter.mjs';
import { inspectBatchArchive, validateBatchPackages } from '../../src/editor/figma-batch-container.mjs';
import { extractDocumentMetadata } from '../../src/editor/figma-batch-source.mjs';

const rootDir = resolve(import.meta.dirname, '../..');
const outDir = resolve(rootDir, 'integrations/figma/dist/c7b-acceptance');
await mkdir(outDir, { recursive: true });

const projectId = 'proj-c7b-acceptance';
const project = {
  id: projectId,
  name: 'C7b · Тестовый проект',
  cover: '',
  resources: [],
  resourceFolders: [],
  exportCounters: {},
  createdAt: Date.parse('2026-12-01T09:00:00.000Z'),
  updatedAt: Date.parse('2026-12-12T18:00:00.000Z'),
};

function makeAcceptanceDoc({
  id,
  title,
  type = 'card',
  createdAt,
  updatedAt,
  width = 1080,
  height = 1350,
  color = '#4e54c8',
  text = '',
  slides = null,
}) {
  const elements = [
    {
      id: `${id}-bg`,
      type: 'rect',
      name: 'Плашка',
      x: 64,
      y: 64,
      w: width - 128,
      h: height - 128,
      fill: color,
      opacity: 100,
    },
  ];
  if (text) {
    elements.push({
      id: `${id}-txt`,
      type: 'text',
      name: 'Заголовок',
      x: 110,
      y: 140,
      w: width - 220,
      h: 220,
      text,
      fontFamily: 'Roboto',
      fontWeight: '700',
      fontStyle: 'normal',
      fontSize: 64,
      color: '#ffffff',
      opacity: 100,
    });
  }
  const base = {
    id,
    projectId,
    title,
    type,
    width,
    height,
    background: '#f7f6fb',
    backgroundAlpha: 100,
    palette: [],
    rulers: [],
    elements,
    groups: [],
    createdAt,
    updatedAt,
  };
  if (slides) {
    base.activeSlideIndex = 0;
    base.slides = slides.map((s, idx) => (idx === 0
      ? { id: s.id, label: s.label }
      : {
          id: s.id,
          label: s.label,
          width: s.width ?? width,
          height: s.height ?? height,
          background: '#f7f6fb',
          backgroundAlpha: 100,
          elements: [
            {
              id: `${s.id}-bg`,
              type: 'rect',
              name: `Фон ${idx + 1}`,
              x: 48,
              y: 48,
              w: (s.width ?? width) - 96,
              h: (s.height ?? height) - 96,
              fill: s.color ?? color,
              opacity: 100,
            },
          ],
          groups: [],
        }));
  }
  return base;
}

const documents = [
  makeAcceptanceDoc({
    id: 'c7b-card-1',
    title: 'Анонс недели',
    type: 'card',
    color: '#3c58d4',
    text: 'Анонс недели',
    createdAt: Date.parse('2026-12-08T09:30:00.000Z'),
    updatedAt: Date.parse('2026-12-08T12:00:00.000Z'),
  }),
  makeAcceptanceDoc({
    id: 'c7b-card-2',
    title: 'Акция выходного дня',
    type: 'card',
    color: '#1b8a5a',
    text: 'Скидка 20%',
    createdAt: Date.parse('2026-12-11T14:00:00.000Z'),
    updatedAt: Date.parse('2026-12-11T16:15:00.000Z'),
  }),
  makeAcceptanceDoc({
    id: 'c7b-series-1',
    title: 'Карусель · 3 слайда',
    type: 'card',
    color: '#7a3ec8',
    text: 'Слайд 1',
    createdAt: Date.parse('2026-12-10T10:00:00.000Z'),
    updatedAt: Date.parse('2026-12-10T11:30:00.000Z'),
    slides: [
      { id: 'c7b-s1', label: 'Обложка', width: 1080, height: 1350 },
      { id: 'c7b-s2', label: 'Детали', width: 1080, height: 1080, color: '#2b6cb0' },
      { id: 'c7b-s3', label: 'Финал', width: 1080, height: 1350, color: '#2f855a' },
    ],
  }),
  makeAcceptanceDoc({
    id: 'c7b-tpl-1',
    title: 'Базовый шаблон поста',
    type: 'template',
    color: '#2d3748',
    text: 'Шаблон',
    createdAt: Date.parse('2026-12-03T08:00:00.000Z'),
    updatedAt: Date.parse('2026-12-03T08:00:00.000Z'),
  }),
  makeAcceptanceDoc({
    id: 'c7b-undated-1',
    title: 'Карточка без даты',
    type: 'card',
    color: '#b7791f',
    text: 'Без даты',
    createdAt: null,
    updatedAt: null,
  }),
];

const projectJson = {
  format: 'kartochnaya-project-v1',
  version: '0.19',
  exportedAt: '2026-12-13T12:00:00.000Z',
  project,
  documents,
  shapeCatalog: { categories: [] },
  fonts: [],
};
await writeFile(resolve(outDir, 'c7b-test-project.json'), JSON.stringify(projectJson, null, 2) + '\n');

const makeMemorySource = docList => ({
  async getDocumentSnapshot(_projectId, docId) {
    const found = docList.find(d => d.id === docId);
    if (!found) throw new Error(`Missing ${docId}`);
    return { snapshot: structuredClone(found), meta: extractDocumentMetadata(found) };
  },
});

async function createExport(signal, allSlides, source) {
  const res = await encodeKartochnayaSnapshotWithImages(
    { format: 'kartochnaya-v1', document: source, fonts: [] },
    { allSlides, createdAt: '2026-12-13T12:00:00.000Z', signal },
  );
  return { ...res, name: `${source.title}.kartofx` };
}

const prep1 = await prepareBatchDocuments({
  source: makeMemorySource(documents),
  project,
  selectedDocs: documents.map(extractDocumentMetadata),
  createExport,
  timeZone: 'Europe/Moscow',
});
const pack1 = assembleBatchParts({
  project,
  preparedReadyItems: prep1.readyItems,
  groupingMode: 'week',
  timeZone: 'Europe/Moscow',
  jobIdPrefix: 'c7b-accept-01',
  createdAt: '2026-12-13T12:00:00.000Z',
});
await validateBatchPackages(inspectBatchArchive(pack1.parts[0].bytes));
await writeFile(resolve(outDir, 'C7b-01-initial-export.kartobatch'), pack1.parts[0].bytes);

// Sample C7a report (complete + partial) for testing report upload
const sampleReportComplete = {
  jobId: pack1.parts[0].jobId,
  projectId: project.id,
  status: 'completed',
  elapsedMs: 420,
  counts: { imported: pack1.parts[0].documentCount, skipped: 0, failed: 0, framesCreated: pack1.parts[0].slideCount },
  documents: pack1.parts[0].manifest.documents.map((doc, idx) => ({
    docIndex: idx,
    documentId: doc.documentId,
    title: doc.title,
    revisionId: doc.revisionId,
    outcome: 'imported',
    frameCount: doc.slideCount,
    diagnostics: [],
  })),
  diagnostics: [],
  metrics: [],
};
await writeFile(resolve(outDir, 'kartochnaya-batch-c7b-accept-01.json'), JSON.stringify(sampleReportComplete, null, 2) + '\n');

// Second export with later timestamp (unchanged -> 0 duplicates in C7a)
const prep2 = await prepareBatchDocuments({
  source: makeMemorySource(documents),
  project,
  selectedDocs: documents.map(extractDocumentMetadata),
  async createExport(signal, allSlides, source) {
    const res = await encodeKartochnayaSnapshotWithImages(
      { format: 'kartochnaya-v1', document: source, fonts: [] },
      { allSlides, createdAt: '2026-12-14T09:00:00.000Z', signal },
    );
    return { ...res, name: `${source.title}.kartofx` };
  },
  timeZone: 'Europe/Moscow',
});
const pack2 = assembleBatchParts({
  project,
  preparedReadyItems: prep2.readyItems,
  groupingMode: 'week',
  timeZone: 'Europe/Moscow',
  jobIdPrefix: 'c7b-accept-02',
  createdAt: '2026-12-14T09:00:00.000Z',
});
await validateBatchPackages(inspectBatchArchive(pack2.parts[0].bytes));
await writeFile(resolve(outDir, 'C7b-02-reexport-unchanged.kartobatch'), pack2.parts[0].bytes);

// Third export with mixed revisions: c7b-card-1 edited + new card added
const updatedDocs = [
  makeAcceptanceDoc({
    id: 'c7b-card-1',
    title: 'Анонс недели (обновлён)',
    type: 'card',
    color: '#d43c67',
    text: 'Обновлённый анонс',
    createdAt: Date.parse('2026-12-08T09:30:00.000Z'),
    updatedAt: Date.parse('2026-12-14T11:00:00.000Z'),
  }),
  documents[1],
  makeAcceptanceDoc({
    id: 'c7b-card-new',
    title: 'Новая карточка после правки',
    type: 'card',
    color: '#0b7285',
    text: 'Новый дизайн',
    createdAt: Date.parse('2026-12-13T10:00:00.000Z'),
    updatedAt: Date.parse('2026-12-13T10:00:00.000Z'),
  }),
];
const prep3 = await prepareBatchDocuments({
  source: makeMemorySource(updatedDocs),
  project,
  selectedDocs: updatedDocs.map(extractDocumentMetadata),
  createExport,
  timeZone: 'Europe/Moscow',
});
const pack3 = assembleBatchParts({
  project,
  preparedReadyItems: prep3.readyItems,
  groupingMode: 'week',
  timeZone: 'Europe/Moscow',
  jobIdPrefix: 'c7b-accept-03',
  createdAt: '2026-12-14T11:05:00.000Z',
});
await validateBatchPackages(inspectBatchArchive(pack3.parts[0].bytes));
await writeFile(resolve(outDir, 'C7b-03-mixed-revisions.kartobatch'), pack3.parts[0].bytes);

console.log(`Generated C7b acceptance kit in ${outDir}`);
