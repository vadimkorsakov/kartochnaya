import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { zipSync, unzipSync, strToU8 } from 'fflate';
import { IDBFactory } from 'fake-indexeddb';
import { createBackup, readBackup, inspectData, STORES } from '../src/backup/archive.mjs';
import { readWorkspaceSnapshot } from '../src/backup/storage.mjs';
import { openDatabase, runStoreTransaction } from '../src/storage/indexeddb.mjs';
import { analyzeProject, prepareProjectImport } from '../src/model/project-integrity.mjs';
import { BUILTIN_SHAPE_SECTIONS } from '../src/core/builtin-shapes.mjs';
import { listMarkerLibraryKey, listMarkerLibraryLimit } from '../src/storage/list-marker-library.mjs';
import {
  summarizeBackupArchive,
  selectRestorePlan,
  collectDocumentResourceDependencies,
  collectReferencedFontFaces,
  mergePersonalListMarkers,
  mergeShapeCatalogs,
  executeSelectiveRestoreTransaction,
  estimateJsonBytes,
} from '../src/backup/selective-restore.mjs';

const dejavuBytes = await readFile(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url));
const dejavuDataUrl = 'data:font/ttf;base64,' + dejavuBytes.toString('base64');
const altFontDataUrl = 'data:font/ttf;base64,' + Buffer.concat([dejavuBytes.subarray(0, 64), Buffer.from('ALT1')]).toString('base64');
const cardFontDataUrl = 'data:font/ttf;base64,' + Buffer.concat([dejavuBytes.subarray(0, 64), Buffer.from('CARD')]).toString('base64');
const slide2FontDataUrl = 'data:font/ttf;base64,' + Buffer.concat([dejavuBytes.subarray(0, 64), Buffer.from('SLD2')]).toString('base64');

const pngA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const pngB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const pngC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
const pngUnused = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABAABJzQnCgAAAABJRU5ErkJggg==';
const pngMask = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP4DwQACfsD/Qy7W+cAAAAASUVORK5CYII=';
const pngFxMask = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP4z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==';
const pngEmbedded = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z/C/HgAGgwJ/lK3Q6wAAAABJRU5ErkJggg==';
const pngEmptyProj = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQ==';

function makeRichSnapshot() {
  const projA = {
    id: 'proj-a',
    name: 'Проект Альфа',
    cover: '',
    resourceFolders: [
      { id: 'f-l1', parentId: null, name: 'Уровень 1' },
      { id: 'f-l2', parentId: 'f-l1', name: 'Уровень 2' },
      { id: 'f-l3', parentId: 'f-l2', name: 'Уровень 3' },
      { id: 'f-other', parentId: null, name: 'Только для карточек' },
      { id: 'f-unused', parentId: null, name: 'Неиспользуемая' },
    ],
    resources: [
      { id: 'res-tpl', name: 'shared.png', folderId: 'f-l3', src: pngA },
      { id: 'res-slide2', name: 'slide2.png', folderId: 'f-l2', src: pngB },
      { id: 'res-card', name: 'card.png', folderId: 'f-other', src: pngC },
      // Same name as res-tpl, different data — must NOT be kept by name matching!
      { id: 'res-unused', name: 'shared.png', folderId: 'f-unused', src: pngUnused },
    ],
  };

  const tplSingle = {
    id: 'tpl-a1',
    projectId: 'proj-a',
    type: 'template',
    title: 'Шаблон одиночный',
    width: 1080,
    height: 1350,
    groups: [{ id: 'g-main', name: 'Основная', parentId: null }],
    elements: [
      {
        id: 'el-img', type: 'image', groupId: 'g-main',
        imageSrc: pngA, fillType: 'image', visible: false,
        layerMaskSrc: pngMask,
        effects: [{ type: 'gaussianBlur', enabled: false, maskSrc: pngFxMask }],
      },
      {
        id: 'el-embedded', type: 'image', groupId: 'g-main',
        imageSrc: pngEmbedded, fillType: 'image',
      },
      {
        id: 'el-clip-base', type: 'rect', groupId: 'g-main', x: 10, y: 10, w: 100, h: 100,
      },
      {
        id: 'el-clipped', type: 'vector', groupId: 'g-main', clipped: true, clipBaseId: 'el-clip-base',
        vectorId: 'custom-badge', vectorD: 'M 10 10 H 90 V 90 H 10 Z',
        pathBoundary: { sourceId: 'el-clip-base' },
      },
      {
        id: 'el-text-hidden', type: 'text', visible: false, text: 'Скрытый текст',
        fontFamily: 'FontTemplateOnly', fontWeight: '400', fontStyle: 'normal',
      },
    ],
  };

  const slide1 = {
    id: 's1', width: 1080, height: 1350,
    groups: [{ id: 'sg1', name: 'S1', parentId: null }],
    elements: [
      {
        id: 's1-t1', type: 'text', groupId: 'sg1', text: 'Обычный и жирный',
        fontFamily: 'Arial', fontWeight: '400', fontStyle: 'normal',
        textRuns: [{ start: 10, end: 16, style: { fontFamily: 'FontRunOnly', bold: true, italic: true } }],
      },
    ],
  };
  const slide2 = {
    id: 's2', width: 1080, height: 1080,
    groups: [],
    elements: [
      { id: 's2-img', type: 'image', imageSrc: pngB, fillType: 'image' },
      { id: 's2-txt', type: 'text', text: 'Слайд 2', fontFamily: 'FontSlide2', fontWeight: '400', fontStyle: 'normal' },
    ],
  };
  const tplSeries = {
    id: 'tpl-a2',
    projectId: 'proj-a',
    type: 'template',
    title: 'Серия шаблонов',
    width: 1080,
    height: 1350,
    activeSlideIndex: 0,
    elements: structuredClone(slide1.elements),
    groups: structuredClone(slide1.groups),
    slides: [slide1, slide2],
  };

  const cardSingle = {
    id: 'card-a1',
    projectId: 'proj-a',
    type: 'card',
    title: 'Карточка 1 (шаблон в названии)', // intentionally contains "шаблон" to test factual type check!
    width: 1080,
    height: 1350,
    elements: [
      { id: 'c1-img', type: 'image', imageSrc: pngC, fillType: 'image' },
      { id: 'c1-txt', type: 'text', text: 'Карточный текст', fontFamily: 'FontCardOnly', fontWeight: '400', fontStyle: 'normal' },
    ],
  };

  const cardSeries = {
    id: 'card-a2',
    projectId: 'proj-a',
    type: 'card',
    title: 'Серия карточек',
    width: 1080,
    height: 1350,
    activeSlideIndex: 0,
    elements: [{ id: 'cs1-t', type: 'text', text: 'S1', fontFamily: 'FontCardOnly' }],
    slides: [
      { id: 'cs-1', width: 1080, height: 1350, elements: [{ id: 'cs1-t', type: 'text', text: 'S1', fontFamily: 'FontCardOnly' }] },
      { id: 'cs-2', width: 1080, height: 1350, elements: [{ id: 'cs2-t', type: 'text', text: 'S2', fontFamily: 'FontCardOnly' }] },
    ],
  };

  const projB = { id: 'proj-b', name: 'Проект Бета', resourceFolders: [], resources: [] };
  const tplB1 = {
    id: 'tpl-b1', projectId: 'proj-b', type: 'template', title: 'Шаблон Бета',
    width: 800, height: 800, elements: [],
  };
  const cardB1 = {
    id: 'card-b1', projectId: 'proj-b', type: 'card', title: 'Карточка Бета',
    width: 800, height: 800, elements: [],
  };

  const projEmpty = {
    id: 'proj-empty',
    name: 'Пустой проект',
    resourceFolders: [{ id: 'fe-1', parentId: null, name: 'Папка пустого' }],
    resources: [{ id: 're-1', folderId: 'fe-1', name: 'empty.png', src: pngEmptyProj }],
  };

  const customShapes = [
    ...structuredClone(BUILTIN_SHAPE_SECTIONS),
    {
      name: 'Пользовательские иконки',
      shapes: [{ id: 'custom-badge', name: 'Бейдж', d: 'M 10 10 H 90 V 90 H 10 Z' }],
    },
  ];
  // Introduce a shape ID collision with builtin 'basic0' (different path!)
  customShapes[customShapes.findIndex(g => g.name === 'Основные фигуры')].shapes[0].d = 'M 15 15 H 85 V 85 H 15 Z';

  return {
    projects: [projA, projB, projEmpty],
    docs: [tplSingle, tplSeries, cardSingle, cardSeries, tplB1, cardB1],
    fonts: [
      { id: 'font-tpl', name: 'FontTemplateOnly', family: 'FontTemplateOnly', weight: 400, style: 'normal', data: dejavuDataUrl },
      { id: 'font-run', name: 'FontRunOnly-BoldItalic', family: 'FontRunOnly', weight: 700, style: 'italic', data: altFontDataUrl },
      { id: 'font-s2', name: 'FontSlide2', family: 'FontSlide2', weight: 400, style: 'normal', data: slide2FontDataUrl },
      { id: 'font-card', name: 'FontCardOnly', family: 'FontCardOnly', weight: 400, style: 'normal', data: cardFontDataUrl },
    ],
    settings: [
      { key: listMarkerLibraryKey, markers: ['•', '★', '❖', '⚑', '❖'] },
      { key: 'shapes-v1', sections: customShapes },
      { key: 'future-setting', raw: { keep: 1 } },
    ],
  };
}

const makeRichBackup = () => createBackup(makeRichSnapshot(), {
  preferences: {
    'kartochnaya-layer-width': '340',
    'kartochnaya-ink-v1': '{"size":24}',
  },
});

async function seedExistingDb() {
  const db = await openDatabase({ indexedDB: new IDBFactory() });
  const existing = {
    projects: [{ id: 'local-p', name: 'Проект Альфа', resourceFolders: [], resources: [] }],
    docs: [{ id: 'local-d', projectId: 'local-p', type: 'card', title: 'Локальная карточка', width: 320, height: 240, elements: [] }],
    fonts: [{ id: 'local-f', name: 'LocalFont', family: 'LocalFont', weight: 400, style: 'normal', data: dejavuDataUrl }],
    settings: [
      { key: listMarkerLibraryKey, markers: ['❖', '◆', '❖', '✦', '✪'] },
      { key: 'shapes-v1', sections: structuredClone(BUILTIN_SHAPE_SECTIONS) },
    ],
  };
  await runStoreTransaction(db, STORES, 'readwrite', store => {
    for (const s of STORES) for (const row of existing[s]) store(s).put(row);
  });
  return { db, existing };
}

test('summarizeBackupArchive uses factual doc.type and counts series as 1 document', async () => {
  const backup = await makeRichBackup();
  const { data } = await readBackup(backup.bytes);
  const beforeData = structuredClone(data);
  const summary = summarizeBackupArchive(data);
  assert.deepEqual(data, beforeData);

  const a = summary.projects.find(p => p.id === 'proj-a');
  assert.equal(a.templatesCount, 2);
  assert.equal(a.templateSeriesCount, 1);
  assert.equal(a.cardsCount, 2); // even though card-a1 title says "шаблон"!
  assert.equal(a.cardSeriesCount, 1);
  assert.equal(a.resourcesCount, 4);
  assert.equal(a.foldersCount, 5);

  const e = summary.projects.find(p => p.id === 'proj-empty');
  assert.equal(e.templatesCount, 0);
  assert.equal(e.cardsCount, 0);
  assert.equal(e.resourcesCount, 1);
});

test('selectRestorePlan scenarios 1-11: projects, doc types, resources, fonts, libraries, immutability', async () => {
  const backup = await makeRichBackup();
  const { data } = await readBackup(backup.bytes);
  const beforeData = structuredClone(data);
  const summary = summarizeBackupArchive(data);

  // 1. One selected project, templates only
  const p1 = selectRestorePlan(data, { projectIds: ['proj-a'], includeTemplates: true, includeCards: false }, { summary });
  assert.equal(p1.valid, true);
  assert.equal(p1.counts.projects, 1);
  assert.equal(p1.counts.templates, 2);
  assert.equal(p1.counts.templateSeries, 1);
  assert.equal(p1.counts.cards, 0);
  assert.equal(p1.counts.excludedCards, 3); // 2 in proj-a + 1 in proj-b
  assert.deepEqual(p1.documents.map(d => d.id), ['tpl-a1', 'tpl-a2']);

  // 2. Multiple projects, templates only
  const p2 = selectRestorePlan(data, { projectIds: ['proj-a', 'proj-b'], includeTemplates: true, includeCards: false }, { summary });
  assert.equal(p2.counts.projects, 2);
  assert.equal(p2.counts.templates, 3);
  assert.equal(p2.counts.cards, 0);

  // 3. Cards only (proj-a)
  const p3 = selectRestorePlan(data, { projectIds: ['proj-a'], includeTemplates: false, includeCards: true }, { summary });
  assert.deepEqual(p3.documents.map(d => d.id), ['card-a1', 'card-a2']);

  // 4. Templates + cards together
  const p4 = selectRestorePlan(data, { projectIds: ['proj-a'], includeTemplates: true, includeCards: true }, { summary });
  assert.equal(p4.documents.length, 4);

  // 5. Empty project structure without documents
  const p5 = selectRestorePlan(data, { projectIds: ['proj-empty'], includeTemplates: false, includeCards: false }, { summary });
  assert.equal(p5.valid, true);
  assert.equal(p5.counts.projects, 1);
  assert.equal(p5.counts.resources, 1);
  assert.equal(p5.counts.folders, 1);

  // 6 vs 7. Resources: 'all' vs 'needed' (hidden layers, masks, effect masks, inactive slide, 3-level ancestor folders, no name matching)
  const p6 = selectRestorePlan(data, { projectIds: ['proj-a'], includeTemplates: true, includeCards: false, resourcesMode: 'all' }, { summary });
  assert.equal(p6.counts.resources, 4);
  assert.equal(p6.counts.folders, 5);

  const p7 = selectRestorePlan(data, { projectIds: ['proj-a'], includeTemplates: true, includeCards: false, resourcesMode: 'needed' }, { summary });
  assert.deepEqual(p7.projects[0].keptResources.map(r => r.id), ['res-tpl', 'res-slide2']);
  assert.deepEqual(p7.projects[0].keptResourceFolders.map(f => f.id), ['f-l1', 'f-l2', 'f-l3']);
  assert.ok(!p7.projects[0].keptResources.some(r => r.id === 'res-unused')); // identical name 'shared.png' was NOT matched!
  assert.ok(p7.projects[0].embeddedImageUrls.includes(pngEmbedded));
  assert.ok(p7.projects[0].embeddedImageUrls.includes(pngMask));
  assert.ok(p7.projects[0].embeddedImageUrls.includes(pngFxMask));

  // 8 vs 9. Fonts: 'all' vs 'needed'
  const p8 = selectRestorePlan(data, { projectIds: ['proj-a'], includeTemplates: true, includeCards: false, fontsMode: 'all' }, { summary });
  assert.equal(p8.fonts.selectedCount, 4);
  const p9 = selectRestorePlan(data, { projectIds: ['proj-a'], includeTemplates: true, includeCards: false, fontsMode: 'needed' }, { summary });
  assert.deepEqual(p9.fonts.selected.map(f => f.family), ['FontTemplateOnly', 'FontRunOnly', 'FontSlide2']);
  assert.ok(!p9.fonts.selected.some(f => f.family === 'FontCardOnly'));

  // 10. Global libraries toggle off
  const p10 = selectRestorePlan(data, { projectIds: ['proj-a'], includeMarkers: false, includeShapeCatalog: false }, { summary });
  assert.equal(p10.counts.markersAdded, 0);
  assert.equal(p10.counts.shapesAdded, 0);

  // 11. Empty selection
  const p11 = selectRestorePlan(data, { projectIds: [], fontsMode: 'needed', includeMarkers: false, includeShapeCatalog: false }, { summary });
  assert.equal(p11.valid, false);
  assert.ok(p11.emptyReason.length > 0);

  // Source archive data never mutated
  assert.deepEqual(data, beforeData);
});

test('scenario 12: historical ZIP without resourceFolders/resources, with unknown doc.type and preferences shapes-v1', async () => {
  const histData = {
    projects: [{ id: 'hp1', name: 'Legacy' }],
    docs: [
      { id: 'hd1', projectId: 'hp1', type: 'template', width: 320, height: 240, elements: [] },
      { id: 'hd-unknown', projectId: 'hp1', width: 320, height: 240, elements: [] },
    ],
    fonts: [],
    settings: [],
  };
  const backup = await createBackup(histData, {
    preferences: {
      'kartochnaya-shapes-v1': JSON.stringify([{ name: 'Из preferences', shapes: [{ id: 'pref-1', name: 'Pref', d: 'M 0 0 H 50 V 50 Z' }] }]),
    },
  });
  const { data } = await readBackup(backup.bytes);
  const summary = summarizeBackupArchive(data);
  assert.equal(summary.shapeCatalog.source, 'preferences');
  assert.equal(summary.shapeCatalog.valid, true);

  const plan = selectRestorePlan(data, { projectIds: ['hp1'], resourcesMode: 'needed' }, { summary });
  assert.equal(plan.documents.length, 1);
  assert.equal(plan.documents[0].id, 'hd1');
  assert.ok(plan.warnings.some(w => w.includes('неизвестным типом')));
  assert.equal(plan.counts.shapesAdded, 1);
});

test('collectDocumentResourceDependencies conservative fallback when doc type or canvas is unknown', () => {
  const proj = makeRichSnapshot().projects[0];
  const res = collectDocumentResourceDependencies(proj, [{ id: 'x', width: 100, height: 100, elements: [] }]);
  assert.equal(res.conservativeFallback, true);
  assert.equal(res.keptResources.length, proj.resources.length);
  assert.equal(res.keptResourceFolders.length, proj.resourceFolders.length);
});

test('collectReferencedFontFaces captures hidden text layers, bold/italic aliases, textRuns, and all series slides', () => {
  const snap = makeRichSnapshot();
  const faces = collectReferencedFontFaces(snap.docs.filter(d => d.type === 'template'));
  assert.ok(faces.some(f => f.family === 'FontTemplateOnly' && f.weight === '400' && f.style === 'normal'));
  assert.ok(faces.some(f => f.family === 'FontRunOnly' && f.weight === '700' && f.style === 'italic'));
  assert.ok(faces.some(f => f.family === 'FontSlide2' && f.weight === '400' && f.style === 'normal'));
  assert.ok(!faces.some(f => f.family === 'FontCardOnly'));
});

test('prepareProjectImport with remapResourceGraph & remapInternalGraph isolates all IDs and preserves structure', async () => {
  const backup = await makeRichBackup();
  const { data } = await readBackup(backup.bytes);
  const plan = selectRestorePlan(data, { projectIds: ['proj-a'], includeTemplates: true, includeCards: false, resourcesMode: 'needed' });
  const items = plan.projects.map(e => ({
    project: { ...structuredClone(e.project), resources: e.keptResources, resourceFolders: e.keptResourceFolders },
    documents: e.documents,
  }));
  let seq = 0;
  const imp = prepareProjectImport(items, {
    generateId: () => `c1-id-${++seq}`,
    now: 1700000000000,
    existingProjectIds: ['local-p'],
    existingDocumentIds: ['local-d'],
    remapResourceGraph: true,
    remapInternalGraph: true,
  });

  assert.equal(imp.projects.length, 1);
  assert.equal(imp.documents.length, 2);
  const p = imp.projects[0];
  assert.notEqual(p.id, 'proj-a');
  assert.deepEqual(p.resourceFolders.map(f => f.name), ['Уровень 1', 'Уровень 2', 'Уровень 3']);
  assert.equal(p.resourceFolders[0].parentId, null);
  assert.equal(p.resourceFolders[1].parentId, p.resourceFolders[0].id);
  assert.equal(p.resourceFolders[2].parentId, p.resourceFolders[1].id);
  assert.equal(p.resources[0].folderId, p.resourceFolders[2].id);
  assert.equal(p.resources[1].folderId, p.resourceFolders[1].id);
  assert.notEqual(p.resources[0].id, 'res-tpl');
  assert.notEqual(p.resourceFolders[0].id, 'f-l1');

  const tpl = imp.documents[0];
  assert.notEqual(tpl.id, 'tpl-a1');
  assert.equal(tpl.projectId, p.id);
  assert.equal(tpl.elements[3].clipBaseId, tpl.elements[2].id);
  assert.equal(tpl.elements[3].pathBoundary.sourceId, tpl.elements[2].id);
  assert.equal(tpl.elements[0].groupId, tpl.groups[0].id);
  assert.deepEqual(analyzeProject(p, imp.documents).errors, []);
});

test('mergePersonalListMarkers deduplicates, strips builtins, and warns at limit 100', () => {
  const existing = { key: listMarkerLibraryKey, markers: Array.from({ length: 99 }, (_, i) => String.fromCodePoint(0x1f600 + i)) };
  const archive = { key: listMarkerLibraryKey, markers: ['•', '★', existing.markers[0], '❖', '⚑'] };
  const merged = mergePersonalListMarkers(existing, archive);
  assert.equal(merged.markers.length, listMarkerLibraryLimit);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.skippedBuiltin, 2);
  assert.equal(merged.skippedDuplicate, 1);
  assert.equal(merged.skippedLimit, 1);
  assert.ok(merged.warnings.some(w => w.includes('100')));
});

test('mergeShapeCatalogs resolves ID conflicts without overwriting local shapes and remaps restored doc vectorId', () => {
  const existing = { key: 'shapes-v1', sections: structuredClone(BUILTIN_SHAPE_SECTIONS) };
  const archive = [
    { name: 'Основные фигуры', shapes: [{ id: 'basic0', name: 'Изменённый квадрат', d: 'M 20 20 H 80 V 80 H 20 Z' }] },
    { name: 'Новая группа', shapes: [{ id: 'new-shape', name: 'Шестигранник', d: 'M 50 5 L 95 50 L 50 95 L 5 50 Z' }] },
  ];
  const docs = [{ id: 'd1', elements: [{ id: 'v1', type: 'vector', vectorId: 'basic0' }] }];
  let n = 0;
  const merged = mergeShapeCatalogs(existing, archive, docs, { generateId: () => `shape-${++n}` });
  assert.equal(merged.changed, true);
  assert.equal(merged.addedCount, 2);
  assert.equal(merged.remappedCount, 1);
  assert.equal(docs[0].elements[0].vectorId, 'shape-1');
  // Local basic0 must remain intact!
  const localBasic0 = merged.sections.find(s => s.name === 'Основные фигуры').shapes.find(s => s.id === 'basic0');
  assert.equal(localBasic0.d, BUILTIN_SHAPE_SECTIONS.find(s => s.name === 'Основные фигуры').shapes[0].d);
});

test('transactional commit into non-empty DB, live drift handling, and rollback on abort/QuotaExceededError', async () => {
  const { db, existing } = await seedExistingDb();
  const backup = await makeRichBackup();
  const { data } = await readBackup(backup.bytes);
  const plan = selectRestorePlan(data, {
    projectIds: ['proj-a'],
    includeTemplates: true,
    includeCards: false,
    resourcesMode: 'needed',
    fontsMode: 'needed',
    includeMarkers: true,
    includeShapeCatalog: true,
  }, {
    existingProjects: existing.projects,
    existingDocs: existing.docs,
    existingFonts: existing.fonts,
    existingSettings: existing.settings,
  });

  let seq = 0;
  const items = plan.projects.map(e => ({
    project: { ...structuredClone(e.project), resources: e.keptResources, resourceFolders: e.keptResourceFolders },
    documents: e.documents,
  }));
  const imp = prepareProjectImport(items, {
    generateId: () => `tx-${++seq}`,
    now: 1700000001000,
    existingProjectIds: existing.projects.map(p => p.id),
    existingDocumentIds: existing.docs.map(d => d.id),
    remapResourceGraph: true,
    remapInternalGraph: true,
  });

  // Simulate concurrent writer adding '❖' and '⚑' and a conflicting 'basic0' shape between preview and confirm:
  await runStoreTransaction(db, ['settings'], 'readwrite', s => {
    s('settings').put({ key: listMarkerLibraryKey, markers: ['❖', '◆', '✦', '✪', '✚'] });
  });

  const txResult = await executeSelectiveRestoreTransaction(db, {
    projects: imp.projects,
    documents: imp.documents,
    fonts: plan.fonts.selected,
    includeMarkers: true,
    archiveMarkersRecord: plan.markers.archiveRecord,
    includeShapeCatalog: true,
    archiveShapeSections: plan.shapeCatalog.archiveSections,
    generateId: () => `shape-${++seq}`,
    expectedFonts: existing.fonts,
  });

  assert.equal(txResult.markersResult.markers.includes('✚'), true);
  assert.equal(txResult.markersResult.markers.includes('⚑'), true);
  assert.equal(txResult.addedFonts.length, 3);

  const after = await readWorkspaceSnapshot(db);
  assert.equal(after.projects.length, 2);
  assert.equal(after.docs.length, 3); // 1 local card + 2 restored templates; 0 restored cards!
  assert.equal(after.docs.filter(d => d.projectId !== 'local-p' && d.type === 'card').length, 0);
  assert.deepEqual(after.projects.find(p => p.id === 'local-p'), existing.projects[0]);
  assert.deepEqual(after.docs.find(d => d.id === 'local-d'), existing.docs[0]);

  // Mid-transaction abort rollback across all 4 stores
  const beforeAbort = await readWorkspaceSnapshot(db);
  const origTx = db.transaction.bind(db);
  db.transaction = (...args) => {
    const t = origTx(...args);
    if (args[1] === 'readwrite') {
      const objStore = t.objectStore.bind(t);
      t.objectStore = name => {
        const s = objStore(name);
        if (name === 'docs') {
          const origAdd = s.add.bind(s);
          s.add = row => {
            const req = origAdd(row);
            req.addEventListener('success', () => t.abort());
            return req;
          };
        }
        return s;
      };
    }
    return t;
  };
  await assert.rejects(executeSelectiveRestoreTransaction(db, {
    projects: [{ id: 'fail-p', name: 'Fail' }],
    documents: [{ id: 'fail-d', projectId: 'fail-p', type: 'template', width: 100, height: 100, elements: [] }],
    fonts: [{ id: 'fail-f', family: 'FailFont', weight: 400, style: 'normal', data: dejavuDataUrl }],
  }));
  db.transaction = origTx;
  assert.deepEqual(await readWorkspaceSnapshot(db), beforeAbort);

  // QuotaExceededError rollback
  db.transaction = (...args) => {
    const t = origTx(...args);
    if (args[1] === 'readwrite') {
      const objStore = t.objectStore.bind(t);
      t.objectStore = name => {
        const s = objStore(name);
        if (name === 'fonts') {
          s.add = () => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); };
        }
        return s;
      };
    }
    return t;
  };
  await assert.rejects(executeSelectiveRestoreTransaction(db, {
    projects: [{ id: 'q-p', name: 'Quota' }],
    documents: [{ id: 'q-d', projectId: 'q-p', type: 'template', width: 100, height: 100, elements: [] }],
    fonts: [{ id: 'q-f', family: 'QuotaFont', weight: 400, style: 'normal', data: dejavuDataUrl }],
  }), { name: 'QuotaExceededError' });
  db.transaction = origTx;
  assert.deepEqual(await readWorkspaceSnapshot(db), beforeAbort);

  db.close();
});

test('corrupted excluded document in ZIP still fails full readBackup before selective plan', async () => {
  const backup = await makeRichBackup();
  const files = unzipSync(backup.bytes);
  const docs = JSON.parse(new TextDecoder().decode(files['data/docs.json']));
  // Corrupt a card that would have been excluded in selective restore!
  const card = docs.find(d => d.id === 'card-b1');
  card.width = 99999;
  files['data/docs.json'] = strToU8(JSON.stringify(docs));
  const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
  const { sha256 } = await import('../src/backup/archive.mjs');
  const docsEntry = manifest.files.find(f => f.path === 'data/docs.json');
  docsEntry.bytes = files['data/docs.json'].length;
  docsEntry.sha256 = await sha256(files['data/docs.json']);
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  const tampered = zipSync(files, { level: 0 });
  await assert.rejects(readBackup(tampered), /Повреждённый проект/);
});

test('estimateJsonBytes matches serialized JSON UTF-8 size closely without JSON.stringify', () => {
  const sample = makeRichSnapshot();
  const actual = Buffer.byteLength(JSON.stringify(sample), 'utf8');
  const estimated = estimateJsonBytes(sample);
  assert.ok(Math.abs(actual - estimated) / actual < 0.05, `actual=${actual}, estimated=${estimated}`);
});

test('mergeShapeCatalogs preserves empty group with explicit id, collapsed state, and group order into clean catalog', () => {
  const archiveSections = [
    { id: 'grp-custom-empty', name: 'Пустая группа', shapes: [], collapsed: true },
    { id: 'grp-icons', name: 'Значки', shapes: [{ id: 's-1', name: 'Ромб', d: 'M 50 10 L 90 50 L 50 90 L 10 50 Z' }], collapsed: true },
    ...structuredClone(BUILTIN_SHAPE_SECTIONS),
  ];
  const merged = mergeShapeCatalogs(null, archiveSections, []);
  const emptyGroup = merged.sections.find(g => g.id === 'grp-custom-empty');
  assert.ok(emptyGroup, 'empty group with explicit id must be preserved');
  assert.equal(emptyGroup.name, 'Пустая группа');
  assert.equal(emptyGroup.collapsed, true);
  assert.deepEqual(emptyGroup.shapes, []);
  const iconsGroup = merged.sections.find(g => g.id === 'grp-icons');
  assert.ok(iconsGroup);
  assert.equal(iconsGroup.collapsed, true);
  assert.ok(merged.sections.indexOf(emptyGroup) < merged.sections.indexOf(iconsGroup));
  assert.equal(merged.changed, true);
});

test('mergeShapeCatalogs keeps distinct same-name groups by id, matches renamed groups by id, and is idempotent', () => {
  const existing = {
    key: 'shapes-v1',
    sections: [
      { id: 'grp-1', name: 'Иконки (переименовано)', shapes: [{ id: 's-1', name: 'Треугольник', d: 'M 0 0 L 10 0 L 5 10 Z' }] },
      { id: 'grp-a', name: 'Избранное', shapes: [], collapsed: true },
    ],
  };
  const archive = [
    { id: 'grp-1', name: 'Иконки', shapes: [{ id: 's-2', name: 'Квадрат', d: 'M 0 0 H 10 V 10 H 0 Z' }] },
    { id: 'grp-b', name: 'Избранное', shapes: [] },
  ];
  const merged = mergeShapeCatalogs(existing, archive, []);
  assert.equal(merged.sections.length, 3, 'renamed grp-1 must NOT duplicate; distinct grp-b with same name MUST be preserved');
  assert.equal(merged.sections[0].name, 'Иконки (переименовано)');
  assert.deepEqual(merged.sections[0].shapes.map(s => s.id), ['s-1', 's-2']);
  assert.equal(merged.sections[1].id, 'grp-a');
  assert.equal(merged.sections[1].collapsed, true);
  assert.equal(merged.sections[2].id, 'grp-b');
  assert.equal(merged.sections[2].name, 'Избранное');

  const second = mergeShapeCatalogs({ key: 'shapes-v1', sections: merged.sections }, archive, []);
  assert.equal(second.changed, false);
  assert.equal(second.sections.length, 3);
});
