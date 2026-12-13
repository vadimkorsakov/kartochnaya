import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { IDBFactory } from 'fake-indexeddb';
import { createBackup, readBackup } from '../../src/backup/archive.mjs';
import { openDatabase } from '../../src/storage/indexeddb.mjs';
import { prepareProjectImport } from '../../src/model/project-integrity.mjs';
import { BUILTIN_SHAPE_SECTIONS } from '../../src/core/builtin-shapes.mjs';
import { listMarkerLibraryKey } from '../../src/storage/list-marker-library.mjs';
import {
  summarizeBackupArchive,
  selectRestorePlan,
  executeSelectiveRestoreTransaction,
  formatApproximateBytes,
} from '../../src/backup/selective-restore.mjs';

const dejavu = await readFile(new URL('../../tests/fixtures/fonts/DejaVuSans.ttf', import.meta.url));
const fontDataA = 'data:font/ttf;base64,' + dejavu.toString('base64');
const fontDataB = 'data:font/ttf;base64,' + Buffer.concat([dejavu, Buffer.from('\0C1B')]).toString('base64');

function syntheticPngDataUrl(byteSize) {
  // Deterministic non-trivial base64 payload wrapped as data:image/png for sizing tests.
  const buf = Buffer.alloc(byteSize);
  for (let i = 0; i < buf.length; i++) buf[i] = (i * 31 + 7) & 0xff;
  return 'data:image/png;base64,' + buf.toString('base64');
}

function buildScenarioSnapshot({ projectsCount, templatesCount, cardsCount, rasterBytesPerResource = 256 }) {
  const pngUsed = syntheticPngDataUrl(rasterBytesPerResource);
  const pngSeries = syntheticPngDataUrl(rasterBytesPerResource);
  const pngCardOnly = syntheticPngDataUrl(rasterBytesPerResource);
  const pngUnused = syntheticPngDataUrl(rasterBytesPerResource);

  const projects = [];
  for (let p = 0; p < projectsCount; p++) {
    projects.push({
      id: `p-${p}`,
      name: `Проект ${p + 1}`,
      cover: '',
      resourceFolders: [
        { id: `f-${p}-1`, parentId: null, name: 'Уровень 1' },
        { id: `f-${p}-2`, parentId: `f-${p}-1`, name: 'Уровень 2' },
        { id: `f-${p}-3`, parentId: `f-${p}-2`, name: 'Уровень 3' },
        { id: `f-${p}-unused`, parentId: null, name: 'Лишняя папка' },
      ],
      resources: [
        { id: `r-${p}-used`, name: 'used.png', folderId: `f-${p}-3`, src: pngUsed },
        { id: `r-${p}-series`, name: 'series.png', folderId: `f-${p}-2`, src: pngSeries },
        { id: `r-${p}-card`, name: 'card.png', folderId: `f-${p}-unused`, src: pngCardOnly },
        { id: `r-${p}-unused`, name: 'unused.png', folderId: `f-${p}-unused`, src: pngUnused },
      ],
    });
  }

  const docs = [];
  for (let i = 0; i < templatesCount; i++) {
    const pid = projects[i % projectsCount].id;
    const isSeries = i % 3 === 0;
    const baseEl = [
      { id: `te-${i}-1`, type: 'image', imageSrc: pngUsed, fillType: 'image', x: 10, y: 10, w: 120, h: 120 },
      { id: `te-${i}-2`, type: 'text', text: `Шаблон ${i}`, fontFamily: 'MeasureTplFont', fontWeight: '400', fontStyle: 'normal', x: 20, y: 150, w: 200, h: 40 },
    ];
    if (isSeries) {
      docs.push({
        id: `tpl-${i}`,
        projectId: pid,
        type: 'template',
        title: `Серия шаблонов ${i + 1}`,
        width: 1080,
        height: 1350,
        activeSlideIndex: 0,
        elements: structuredClone(baseEl),
        slides: [
          { id: `ts-${i}-1`, width: 1080, height: 1350, elements: structuredClone(baseEl) },
          { id: `ts-${i}-2`, width: 1080, height: 1350, elements: [{ id: `ts2-${i}`, type: 'image', imageSrc: pngSeries, fillType: 'image', x: 0, y: 0, w: 300, h: 300 }] },
        ],
      });
    } else {
      docs.push({
        id: `tpl-${i}`,
        projectId: pid,
        type: 'template',
        title: `Шаблон ${i + 1}`,
        width: 1080,
        height: 1350,
        elements: baseEl,
      });
    }
  }

  for (let i = 0; i < cardsCount; i++) {
    const pid = projects[i % projectsCount].id;
    docs.push({
      id: `card-${i}`,
      projectId: pid,
      type: 'card',
      title: `Карточка ${i + 1}`,
      width: 1080,
      height: 1350,
      elements: [
        { id: `ce-${i}-1`, type: 'image', imageSrc: pngCardOnly, fillType: 'image', x: 0, y: 0, w: 400, h: 400 },
        { id: `ce-${i}-2`, type: 'text', text: `Текст карточки ${i + 1} `.repeat(4), fontFamily: 'MeasureCardFont', fontWeight: '400', fontStyle: 'normal', x: 20, y: 420, w: 400, h: 80 },
      ],
    });
  }

  return {
    projects,
    docs,
    fonts: [
      { id: 'mf-tpl', name: 'MeasureTplFont', family: 'MeasureTplFont', weight: 400, style: 'normal', data: fontDataA },
      { id: 'mf-card', name: 'MeasureCardFont', family: 'MeasureCardFont', weight: 400, style: 'normal', data: fontDataB },
    ],
    settings: [
      { key: listMarkerLibraryKey, markers: ['❖', '⚑', '✪'] },
      { key: 'shapes-v1', sections: [...structuredClone(BUILTIN_SHAPE_SECTIONS), { name: 'Measure', shapes: [{ id: 'm-1', name: 'M1', d: 'M 10 10 H 90 V 90 Z' }] }] },
    ],
  };
}

async function measureScenario(label, config) {
  const snapshot = buildScenarioSnapshot(config);
  const backup = await createBackup(snapshot);

  const tRead0 = performance.now();
  const verified = await readBackup(backup.bytes);
  const readMs = performance.now() - tRead0;

  const tSum0 = performance.now();
  const summary = summarizeBackupArchive(verified.data);
  const summarizeMs = performance.now() - tSum0;

  const tPlan0 = performance.now();
  const plan = selectRestorePlan(verified.data, {
    projectIds: ['p-0'],
    includeTemplates: true,
    includeCards: false,
    resourcesMode: 'needed',
    fontsMode: 'needed',
    includeMarkers: true,
    includeShapeCatalog: true,
  }, { summary });
  const planMs = performance.now() - tPlan0;

  const items = plan.projects.map(entry => ({
    project: { ...structuredClone(entry.project), resources: entry.keptResources, resourceFolders: entry.keptResourceFolders },
    documents: entry.documents,
  }));
  let seq = 0;
  const imp = prepareProjectImport(items, {
    generateId: () => `m-id-${++seq}`,
    now: Date.now(),
    remapResourceGraph: true,
    remapInternalGraph: true,
  });

  const db = await openDatabase({ indexedDB: new IDBFactory() });
  const tTx0 = performance.now();
  await executeSelectiveRestoreTransaction(db, {
    projects: imp.projects,
    documents: imp.documents,
    fonts: plan.fonts.selected,
    includeMarkers: true,
    archiveMarkersRecord: plan.markers.archiveRecord,
    includeShapeCatalog: true,
    archiveShapeSections: plan.shapeCatalog.archiveSections,
    generateId: () => `m-shape-${++seq}`,
  });
  const txMs = performance.now() - tTx0;
  db.close();

  return {
    label,
    zipBytes: backup.bytes.byteLength,
    archiveDocs: verified.data.docs.length,
    restoredDocs: imp.documents.length,
    excludedCards: plan.counts.excludedCards,
    selectedEstimatedBytes: plan.estimates.selectedBytes,
    excludedEstimatedBytes: plan.estimates.excludedBytes,
    readMs: Number(readMs.toFixed(2)),
    summarizeMs: Number(summarizeMs.toFixed(2)),
    planMs: Number(planMs.toFixed(2)),
    txMs: Number(txMs.toFixed(2)),
  };
}

const results = [
  await measureScenario('100 docs (5 tpl / 95 cards)', { projectsCount: 2, templatesCount: 5, cardsCount: 95, rasterBytesPerResource: 1024 }),
  await measureScenario('1000 docs (10 tpl / 990 cards)', { projectsCount: 3, templatesCount: 10, cardsCount: 990, rasterBytesPerResource: 1024 }),
  await measureScenario('Raster-heavy (3 tpl / 20 cards, 150 KiB PNGs)', { projectsCount: 2, templatesCount: 3, cardsCount: 20, rasterBytesPerResource: 150 * 1024 }),
];

console.log('C1 Selective Restore Measurements (Node.js + fake-indexeddb):');
console.log('Note: readBackup() still unpacks and verifies the entire kartochnaya-backup-v1 ZIP in memory.');
console.log('| Scenario | ZIP size | Archive docs | Restored docs | Excluded cards | Selected est. | Excluded est. | readBackup | summarize | selectRestorePlan | IDB commit (fake-idb) |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const r of results) {
  console.log(`| ${r.label} | ${formatApproximateBytes(r.zipBytes)} | ${r.archiveDocs} | ${r.restoredDocs} | ${r.excludedCards} | ${formatApproximateBytes(r.selectedEstimatedBytes)} | ${formatApproximateBytes(r.excludedEstimatedBytes)} | ${r.readMs} ms | ${r.summarizeMs} ms | ${r.planMs} ms | ${r.txMs} ms |`);
}

const outIdx = process.argv.indexOf('--json');
if (outIdx >= 0 && process.argv[outIdx + 1]) {
  const outPath = resolve(process.argv[outIdx + 1]);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify({ measuredAt: new Date().toISOString(), environment: `Node ${process.version} (${process.platform}) + fake-indexeddb`, results }, null, 2));
}
