import { analyzeProject, prepareProjectImport } from '../model/project-integrity.mjs';
import { STORES } from './archive.mjs';
import { runStoreTransaction } from '../storage/indexeddb.mjs';
import { isBuiltinListMarker, validateListMarker } from '../model/list-presets.mjs';
import { listMarkerLibraryKey, listMarkerLibraryLimit } from '../storage/list-marker-library.mjs';
import { validateShapeCatalog } from '../core/shape-catalog.mjs';
import { BUILTIN_SHAPE_SECTIONS } from '../core/builtin-shapes.mjs';
import { resolveRichTextStyle } from '../render/rich-text-layout.mjs';
import { selectCustomFont, normaliseFont, sameFontData } from '../render/font-resource.mjs';
import { fontFamilyLabel, isSystemFont, systemFontReference } from '../render/system-fonts.mjs';

export const BUILTIN_FONT_FAMILIES = Object.freeze([
  'Arial', 'Georgia', 'Verdana', 'Tahoma', 'Trebuchet MS',
  'Times New Roman', 'Impact', 'Courier New', 'Roboto', 'sans-serif',
]);

export const DEFAULT_SELECTIVE_OPTIONS = Object.freeze({
  includeTemplates: true,
  includeCards: false,
  resourcesMode: 'all',
  fontsMode: 'all',
  includeMarkers: true,
  includeShapeCatalog: true,
});

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const identity = value => typeof value === 'string' && value.length > 0;
const clone = value => JSON.parse(JSON.stringify(value));

// Fast serialized-size estimator that avoids allocating full JSON strings for
// large excluded documents when toggling restore checkboxes.
export function estimateJsonBytes(value) {
  let total = 0;
  const stack = [value];
  const seen = new Set();
  while (stack.length) {
    const item = stack.pop();
    if (item === null || item === undefined) {
      total += 4;
    } else if (typeof item === 'boolean') {
      total += item ? 4 : 5;
    } else if (typeof item === 'number') {
      total += Number.isFinite(item) ? String(item).length : 4;
    } else if (typeof item === 'string') {
      // Data URLs and IDs are ASCII; add a quick scan only for shorter strings.
      if (item.length <= 512) {
        let utf8 = 2;
        for (let i = 0; i < item.length; i++) {
          const code = item.charCodeAt(i);
          utf8 += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
        }
        total += utf8;
      } else {
        total += item.length + 2;
      }
    } else if (Array.isArray(item)) {
      if (seen.has(item)) continue;
      seen.add(item);
      total += 2 + Math.max(0, item.length - 1);
      for (let i = item.length - 1; i >= 0; i--) stack.push(item[i]);
    } else if (typeof item === 'object') {
      if (seen.has(item)) continue;
      seen.add(item);
      const keys = Object.keys(item);
      total += 2;
      let first = true;
      for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys[i], v = item[k];
        if (v === undefined) continue;
        total += k.length + 3 + (first ? 0 : 1);
        first = false;
        stack.push(v);
      }
    }
  }
  return total;
}

function normalizeWeightString(weight) {
  if (weight === 'bold') return '700';
  if (weight === 'normal' || weight === undefined || weight === null || weight === '') return '400';
  const num = Number(weight);
  return Number.isFinite(num) && num > 0 ? String(num) : String(weight);
}

function normalizeFontStyleString(style) {
  return style === 'italic' ? 'italic' : 'normal';
}

function extractArchiveShapeCatalog(data) {
  const fromSettings = (data.settings || []).find(s => s?.key === 'shapes-v1');
  let sections = null, source = 'none', parseError = null;
  if (fromSettings && Array.isArray(fromSettings.sections)) {
    sections = fromSettings.sections;
    source = 'settings';
  } else if (typeof data.preferences?.['kartochnaya-shapes-v1'] === 'string') {
    try {
      const parsed = JSON.parse(data.preferences['kartochnaya-shapes-v1']);
      if (Array.isArray(parsed)) {
        sections = parsed;
        source = 'preferences';
      } else {
        parseError = 'Каталог фигур в preferences имеет неверный формат.';
      }
    } catch {
      parseError = 'Не удалось разобрать каталог фигур из preferences архива.';
    }
  }
  if (!sections) return { source, sections: null, valid: false, error: parseError };
  try {
    const validated = validateShapeCatalog(clone(sections));
    return { source, sections: validated, valid: true, error: null };
  } catch (error) {
    return { source, sections: null, valid: false, error: error?.message || 'Каталог фигур архива повреждён.' };
  }
}

export function summarizeBackupArchive(data) {
  if (!record(data) || !Array.isArray(data.projects) || !Array.isArray(data.docs)) {
    throw new Error('Данные архива не подтверждены');
  }
  const docsByProject = new Map();
  for (const project of data.projects) docsByProject.set(project.id, []);
  for (const doc of data.docs) {
    if (docsByProject.has(doc.projectId)) docsByProject.get(doc.projectId).push(doc);
  }

  const projects = [];
  const docStats = new WeakMap();
  let totalTemplates = 0, totalTemplateSeries = 0, totalCards = 0, totalCardSeries = 0, totalUnknownDocs = 0;
  let totalDocsBytes = 0, totalResourcesBytes = 0;

  for (const project of data.projects) {
    const docs = docsByProject.get(project.id) || [];
    const templates = [], cards = [], unknownDocs = [];
    let templateSeriesCount = 0, cardSeriesCount = 0, docsBytes = 0;

    for (const doc of docs) {
      const bytes = estimateJsonBytes(doc);
      docStats.set(doc, { bytes });
      docsBytes += bytes;
      const isSeries = Array.isArray(doc.slides) && doc.slides.length > 1;
      if (doc.type === 'template') {
        templates.push(doc);
        if (isSeries) templateSeriesCount++;
      } else if (doc.type === 'card') {
        cards.push(doc);
        if (isSeries) cardSeriesCount++;
      } else {
        unknownDocs.push(doc);
      }
    }

    const resources = Array.isArray(project.resources) ? project.resources : [];
    const folders = Array.isArray(project.resourceFolders) ? project.resourceFolders : [];
    const resourcesBytes = estimateJsonBytes(resources) + estimateJsonBytes(folders);
    const projectMetaBytes = estimateJsonBytes({ ...project, resources: undefined, resourceFolders: undefined });

    totalTemplates += templates.length;
    totalTemplateSeries += templateSeriesCount;
    totalCards += cards.length;
    totalCardSeries += cardSeriesCount;
    totalUnknownDocs += unknownDocs.length;
    totalDocsBytes += docsBytes;
    totalResourcesBytes += resourcesBytes;

    projects.push({
      id: project.id,
      name: project.name || 'Проект',
      project,
      documents: docs,
      templates,
      cards,
      unknownDocs,
      templatesCount: templates.length,
      templateSeriesCount,
      cardsCount: cards.length,
      cardSeriesCount,
      unknownDocsCount: unknownDocs.length,
      resourcesCount: resources.length,
      foldersCount: folders.length,
      docsBytes,
      resourcesBytes,
      projectMetaBytes,
      totalBytes: projectMetaBytes + resourcesBytes + docsBytes,
    });
  }

  const fonts = Array.isArray(data.fonts) ? data.fonts : [];
  const fontsBytes = estimateJsonBytes(fonts);
  const markersRecord = (data.settings || []).find(s => s?.key === listMarkerLibraryKey) || null;
  const shapeCatalog = extractArchiveShapeCatalog(data);
  const totalDataBytes = totalDocsBytes + totalResourcesBytes + fontsBytes + estimateJsonBytes(data.settings || []);

  return {
    projects,
    docStats,
    counts: {
      projects: projects.length,
      templates: totalTemplates,
      templateSeries: totalTemplateSeries,
      cards: totalCards,
      cardSeries: totalCardSeries,
      unknownDocs: totalUnknownDocs,
      fonts: fonts.length,
    },
    markersRecord,
    shapeCatalog,
    bytes: {
      docs: totalDocsBytes,
      resources: totalResourcesBytes,
      fonts: fontsBytes,
      total: totalDataBytes,
    },
  };
}

function collectNestedDataImageUrls(node, out, seen) {
  if (typeof node === 'string') {
    if (node.startsWith('data:image/')) out.add(node);
    return;
  }
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const item of node) collectNestedDataImageUrls(item, out, seen);
  } else {
    for (const value of Object.values(node)) collectNestedDataImageUrls(value, out, seen);
  }
}

export function collectDocumentResourceDependencies(project, selectedDocs = []) {
  const resources = Array.isArray(project?.resources) ? project.resources : [];
  const folders = Array.isArray(project?.resourceFolders) ? project.resourceFolders : [];
  const usedUrls = new Set();
  let conservativeFallback = false;
  let fallbackReason = '';

  if (typeof project?.cover === 'string' && project.cover.startsWith('data:image/')) {
    usedUrls.add(project.cover);
  }

  const inspectCanvas = canvas => {
    if (!record(canvas) || !Array.isArray(canvas.elements)) {
      conservativeFallback = true;
      fallbackReason = 'Обнаружена нестандартная структура холста; сохранены все ресурсы проекта.';
      return;
    }
    for (const field of ['backgroundImage', 'bgSrc', 'imageSrc']) {
      if (identity(canvas[field])) usedUrls.add(canvas[field]);
    }
    for (const [key, val] of Object.entries(canvas)) {
      if (key === 'elements' || key === 'slides') continue;
      collectNestedDataImageUrls(val, usedUrls, new Set());
    }
    for (const el of canvas.elements) {
      if (!record(el)) {
        conservativeFallback = true;
        fallbackReason = 'Обнаружен нестандартный слой; сохранены все ресурсы проекта.';
        continue;
      }
      for (const field of ['imageSrc', 'rasterSrc', 'layerMaskSrc', 'maskSrc', 'bgSrc', 'backgroundImage']) {
        if (identity(el[field])) usedUrls.add(el[field]);
      }
      if (Array.isArray(el.effects)) {
        for (const fx of el.effects) {
          if (record(fx) && identity(fx.maskSrc)) usedUrls.add(fx.maskSrc);
        }
      }
      collectNestedDataImageUrls(el, usedUrls, new Set());
    }
  };

  for (const doc of selectedDocs) {
    if (!record(doc) || !['template', 'card'].includes(doc.type)) {
      conservativeFallback = true;
      fallbackReason = 'Обнаружен документ неизвестного типа; сохранены все ресурсы проекта.';
      break;
    }
    inspectCanvas(doc);
    if (Array.isArray(doc.slides)) {
      for (const slide of doc.slides) inspectCanvas(slide);
    }
    if (conservativeFallback) break;
  }

  if (conservativeFallback) {
    return {
      keptResources: resources.slice(),
      keptResourceFolders: folders.slice(),
      embeddedImageUrls: [...usedUrls].filter(url => !resources.some(r => r?.src === url)),
      excludedResourcesCount: 0,
      conservativeFallback: true,
      warning: fallbackReason,
    };
  }

  const keptResources = resources.filter(r => record(r) && identity(r.src) && usedUrls.has(r.src));
  const resourceSrcSet = new Set(resources.map(r => r?.src).filter(identity));
  const embeddedImageUrls = [...usedUrls].filter(url => !resourceSrcSet.has(url));

  const folderMap = new Map();
  for (const folder of folders) {
    if (record(folder) && identity(folder.id)) folderMap.set(folder.id, folder);
  }
  const keptFolderIds = new Set();
  for (const res of keptResources) {
    let cursor = res.folderId;
    const path = new Set();
    while (identity(cursor) && folderMap.has(cursor) && !path.has(cursor)) {
      path.add(cursor);
      keptFolderIds.add(cursor);
      cursor = folderMap.get(cursor).parentId;
    }
  }
  const keptResourceFolders = folders.filter(f => record(f) && keptFolderIds.has(f.id));

  return {
    keptResources,
    keptResourceFolders,
    embeddedImageUrls,
    excludedResourcesCount: Math.max(0, resources.length - keptResources.length),
    conservativeFallback: false,
    warning: null,
  };
}

export function collectReferencedFontFaces(documents = []) {
  const faces = new Map();
  const addStyle = (style, fallbackRaw) => {
    const family = String(style?.fontFamily || fallbackRaw?.font || 'Arial');
    const weight = normalizeWeightString(style?.fontWeight);
    const styleName = normalizeFontStyleString(style?.fontStyle);
    const key = JSON.stringify([family.toLowerCase(), weight, styleName]);
    if (!faces.has(key)) faces.set(key, { family, weight, style: styleName });
  };

  for (const doc of documents) {
    if (!record(doc)) continue;
    const canvases = [doc, ...(Array.isArray(doc.slides) ? doc.slides : [])];
    for (const canvas of canvases) {
      for (const el of Array.isArray(canvas?.elements) ? canvas.elements : []) {
        if (el?.type !== 'text') continue;
        const baseEl = !el.fontFamily && identity(el.font) ? { ...el, fontFamily: el.font } : el;
        addStyle(resolveRichTextStyle(baseEl), baseEl);
        if (Array.isArray(el.textRuns)) {
          for (const run of el.textRuns) {
            if (!record(run)) continue;
            const styleOverride = record(run.style) ? { ...run.style } : {};
            if (!styleOverride.fontFamily && identity(run.fontFamily)) styleOverride.fontFamily = run.fontFamily;
            if (!styleOverride.fontFamily && identity(run.font)) styleOverride.fontFamily = run.font;
            addStyle(resolveRichTextStyle(baseEl, styleOverride), run);
          }
        }
      }
    }
  }
  return [...faces.values()];
}

export function selectArchiveFonts(archiveFonts = [], selectedDocs = [], mode = 'all', existingFonts = [], builtinFonts = BUILTIN_FONT_FAMILIES, readySystemFaces = []) {
  const warnings = [];
  const normalizedArchive = [];
  for (const raw of Array.isArray(archiveFonts) ? archiveFonts : []) {
    if (typeof raw?.data !== 'string' || !raw.data) {
      warnings.push('В архиве найден шрифт без встроенных данных — он будет пропущен.');
      continue;
    }
    normalizedArchive.push(normaliseFont(clone(raw)));
  }

  const normalizedExisting = (Array.isArray(existingFonts) ? existingFonts : [])
    .filter(f => typeof f?.data === 'string')
    .map(f => normaliseFont(clone(f)));
  const builtinSet = new Set((builtinFonts || []).map(f => f.toLowerCase()));
  const referencedFaces = collectReferencedFontFaces(selectedDocs);

  let selected = [];
  if (mode === 'all') {
    selected = normalizedArchive;
  } else {
    const chosenSet = new Set();
    for (const ref of referencedFaces) {
      const refFamilyLower = ref.family.toLowerCase();
      for (const candidate of normalizedArchive) {
        const sameFamily = isSystemFont(ref.family) ? candidate.family === ref.family :
          candidate.family.toLowerCase() === refFamilyLower || String(candidate.name || '').toLowerCase() === refFamilyLower;
        if (sameFamily && String(candidate.weight) === String(ref.weight) && normalizeFontStyleString(candidate.style) === ref.style) {
          chosenSet.add(candidate);
        }
      }
      if (isSystemFont(ref.family)) continue;
      const fallbackSelected = selectCustomFont(ref, normalizedArchive);
      if (fallbackSelected?.record) chosenSet.add(fallbackSelected.record);
    }
    selected = normalizedArchive.filter(f => chosenSet.has(f));
  }

  const slotKey = f => JSON.stringify([f.family.toLowerCase(), normalizeWeightString(f.weight), normalizeFontStyleString(f.style)]);
  const existingSlots = new Map();
  for (const f of normalizedExisting) {
    const k = slotKey(f);
    if (!existingSlots.has(k)) existingSlots.set(k, []);
    existingSlots.get(k).push(f);
  }

  let duplicateCount = 0, newCount = 0, systemConflictCount = 0, customConflictCount = 0;
  for (const candidate of selected) {
    const matches = existingSlots.get(slotKey(candidate)) || [];
    if (matches.some(stored => sameFontData(stored, candidate))) {
      duplicateCount++;
    } else if (matches.length) {
      if (isSystemFont(candidate.family)) systemConflictCount++;
      else customConflictCount++;
    } else {
      newCount++;
    }
  }

  if (systemConflictCount > 0) {
    warnings.push(`Конфликт системных начертаний (${systemConflictCount}): локальные файлы не перезаписаны.`);
  }
  if (customConflictCount > 0) {
    warnings.push(`Конфликт начертаний (${customConflictCount}): существующие локальные шрифты сохранены; импортируемые будут добавлены с безопасным алиасом.`);
  }

  const combinedAfterImport = [...normalizedExisting, ...selected];
  const availableSystemFaces = [...combinedAfterImport, ...readySystemFaces];
  const missingFamilies = new Set();
  const missingExactFaces = [];
  for (const ref of referencedFaces) {
    const familyLower = ref.family.toLowerCase();
    if (isSystemFont(ref.family)) {
      const hasLocalOrSelected = availableSystemFaces.some(f => f.family === ref.family && String(f.weight) === String(ref.weight) && normalizeFontStyleString(f.style) === ref.style);
      if (!hasLocalOrSelected) {
        missingExactFaces.push(`${systemFontReference(ref.family) ? fontFamilyLabel(ref.family) : 'Системный шрифт'} (${ref.weight}${ref.style === 'italic' ? ' italic' : ''})`);
      }
      continue;
    }
    if (builtinSet.has(familyLower)) continue;
    const exactMatch = combinedAfterImport.some(f =>
      f.family.toLowerCase() === familyLower &&
      String(f.weight) === String(ref.weight) &&
      normalizeFontStyleString(f.style) === ref.style
    );
    if (!exactMatch) {
      const familyMatch = selectCustomFont(ref, combinedAfterImport);
      if (!familyMatch) missingFamilies.add(ref.family);
      else missingExactFaces.push(`${ref.family} ${ref.weight}${ref.style === 'italic' ? ' italic' : ''}`);
    }
  }

  if (missingFamilies.size) {
    warnings.push(`Отсутствуют шрифты, используемые в выбранных документах: ${[...missingFamilies].join(', ')}. Возможна подстановка Roboto и отличие отображения.`);
  }
  if (missingExactFaces.length) {
    warnings.push(`Не найдены точные начертания: ${[...new Set(missingExactFaces)].slice(0, 5).join(', ')}. Возможен синтез начертания или подстановка.`);
  }

  return {
    mode,
    referencedFaces,
    selected,
    totalInArchive: normalizedArchive.length,
    selectedCount: selected.length,
    newCount,
    duplicateCount,
    excludedCount: Math.max(0, normalizedArchive.length - selected.length),
    conflictCount: systemConflictCount + customConflictCount,
    warnings,
  };
}

export function mergePersonalListMarkers(existingRecord, archiveRecord) {
  const warnings = [];
  const existing = [];
  const seen = new Set();
  for (const marker of Array.isArray(existingRecord?.markers) ? existingRecord.markers : []) {
    if (validateListMarker(marker) && !isBuiltinListMarker(marker) && !seen.has(marker)) {
      seen.add(marker);
      existing.push(marker);
      if (existing.length === listMarkerLibraryLimit) break;
    }
  }

  const merged = existing.slice();
  let addedCount = 0, skippedDuplicate = 0, skippedBuiltin = 0, skippedInvalid = 0, skippedLimit = 0;

  for (const marker of Array.isArray(archiveRecord?.markers) ? archiveRecord.markers : []) {
    if (!validateListMarker(marker)) { skippedInvalid++; continue; }
    if (isBuiltinListMarker(marker)) { skippedBuiltin++; continue; }
    if (seen.has(marker)) { skippedDuplicate++; continue; }
    if (merged.length >= listMarkerLibraryLimit) { skippedLimit++; continue; }
    seen.add(marker);
    merged.push(marker);
    addedCount++;
  }

  if (skippedLimit > 0) {
    warnings.push(`Достигнут лимит личных маркеров (${listMarkerLibraryLimit}): пропущено ${skippedLimit}.`);
  }
  if (skippedInvalid > 0) {
    warnings.push(`Пропущены некорректные маркеры архива: ${skippedInvalid}.`);
  }

  return {
    markers: merged,
    existingCount: existing.length,
    addedCount,
    skippedDuplicate,
    skippedBuiltin,
    skippedInvalid,
    skippedLimit,
    changed: addedCount > 0,
    warnings,
  };
}

function shapeGeometrySignature(shape) {
  return JSON.stringify({
    d: shape.d || '',
    mode: shape.mode || '',
    lineStyle: shape.lineStyle || '',
    capStart: shape.capStart || '',
    capEnd: shape.capEnd || '',
    outlineCaps: shape.outlineCaps != null ? !!shape.outlineCaps : null,
    parts: Array.isArray(shape.parts) ? shape.parts : null,
  });
}

function remapDocumentVectorIds(documents, idRemap) {
  if (!idRemap || !idRemap.size) return;
  for (const doc of documents) {
    if (!record(doc)) continue;
    for (const canvas of [doc, ...(Array.isArray(doc.slides) ? doc.slides : [])]) {
      for (const el of Array.isArray(canvas?.elements) ? canvas.elements : []) {
        if (el?.type === 'vector' && identity(el.vectorId) && idRemap.has(el.vectorId)) {
          el.vectorId = idRemap.get(el.vectorId);
        }
      }
    }
  }
}

export function mergeShapeCatalogs(existingRecord, archiveSections, documents = [], { generateId } = {}) {
  const warnings = [];
  const idRemap = new Map();

  let baseSections;
  if (existingRecord && Object.hasOwn(existingRecord, 'sections')) {
    try {
      baseSections = validateShapeCatalog(clone(existingRecord.sections));
    } catch {
      return {
        sections: null,
        addedCount: 0,
        remappedCount: 0,
        skippedDuplicate: 0,
        skippedLimit: 0,
        changed: false,
        skippedInvalidLocal: true,
        idRemap,
        warnings: ['Локальный каталог фигур имеет неподдерживаемый формат и не был изменён.'],
      };
    }
  } else {
    baseSections = clone(BUILTIN_SHAPE_SECTIONS);
  }

  if (!Array.isArray(archiveSections)) {
    return {
      sections: baseSections,
      addedCount: 0,
      remappedCount: 0,
      skippedDuplicate: 0,
      skippedLimit: 0,
      changed: false,
      skippedInvalidLocal: false,
      idRemap,
      warnings,
    };
  }

  let validatedArchive;
  try {
    validatedArchive = validateShapeCatalog(clone(archiveSections));
  } catch {
    return {
      sections: baseSections,
      addedCount: 0,
      remappedCount: 0,
      skippedDuplicate: 0,
      skippedLimit: 0,
      changed: false,
      skippedInvalidLocal: false,
      idRemap,
      warnings: ['Каталог фигур в архиве повреждён и не применён.'],
    };
  }

  const usedIds = new Set();
  const byId = new Map();
  const byNameAndSig = new Map();
  const sectionById = new Map();
  const sectionByName = new Map();
  const legacySectionByName = new Map();

  for (const group of baseSections) {
    const groupKey = group.name.trim().toLowerCase();
    if (group.id) {
      if (!sectionById.has(group.id)) sectionById.set(group.id, group);
    } else if (!legacySectionByName.has(groupKey)) {
      legacySectionByName.set(groupKey, group);
    }
    if (!sectionByName.has(groupKey)) sectionByName.set(groupKey, group);
    for (const shape of group.shapes) {
      usedIds.add(shape.id);
      byId.set(shape.id, shape);
      const nsKey = shape.name.trim().toLowerCase() + '\n' + shapeGeometrySignature(shape);
      if (!byNameAndSig.has(nsKey)) byNameAndSig.set(nsKey, shape.id);
    }
  }

  let fallbackCounter = 1;
  const allocateShapeId = oldId => {
    if (typeof generateId === 'function') {
      for (let attempt = 0; attempt < 20; attempt++) {
        const candidate = String(generateId() || '').slice(0, 100);
        if (candidate && !usedIds.has(candidate)) {
          usedIds.add(candidate);
          return candidate;
        }
      }
    }
    const base = String(oldId || 'shape').slice(0, 80);
    let candidate = `${base}-imp-${fallbackCounter++}`;
    while (usedIds.has(candidate)) candidate = `${base}-imp-${fallbackCounter++}`;
    usedIds.add(candidate);
    return candidate.slice(0, 100);
  };

  let addedCount = 0, remappedCount = 0, skippedDuplicate = 0, skippedLimit = 0, metaChanged = false;

  for (const group of validatedArchive) {
    const groupKey = group.name.trim().toLowerCase();
    let targetGroup = null;
    if (group.id && sectionById.has(group.id)) {
      targetGroup = sectionById.get(group.id);
    } else if (!group.id) {
      targetGroup = sectionByName.get(groupKey) || null;
    } else {
      const legacyMatch = legacySectionByName.get(groupKey) || null;
      if (legacyMatch) {
        legacyMatch.id = group.id;
        legacySectionByName.delete(groupKey);
        sectionById.set(group.id, legacyMatch);
        targetGroup = legacyMatch;
        metaChanged = true;
      }
    }
    if (!targetGroup) {
      if (!group.shapes.length && !group.id) continue;
      if (baseSections.length >= 300) {
        skippedLimit += group.shapes.length;
        continue;
      }
      targetGroup = { name: group.name, shapes: [] };
      if (group.id) {
        targetGroup.id = group.id;
        sectionById.set(group.id, targetGroup);
      }
      if (group.collapsed === true) targetGroup.collapsed = true;
      baseSections.push(targetGroup);
      if (!sectionByName.has(groupKey)) sectionByName.set(groupKey, targetGroup);
      if (!group.shapes.length) addedCount++;
    }

    for (const shape of group.shapes) {
      const sig = shapeGeometrySignature(shape);
      const nsKey = shape.name.trim().toLowerCase() + '\n' + sig;
      const existingSameId = byId.get(shape.id);
      if (existingSameId) {
        if (shapeGeometrySignature(existingSameId) === sig) {
          skippedDuplicate++;
          continue;
        }
        if (byNameAndSig.has(nsKey)) {
          idRemap.set(shape.id, byNameAndSig.get(nsKey));
          skippedDuplicate++;
          continue;
        }
        if (targetGroup.shapes.length >= 1500) { skippedLimit++; continue; }
        const freshId = allocateShapeId(shape.id);
        const imported = { ...shape, id: freshId };
        targetGroup.shapes.push(imported);
        byId.set(freshId, imported);
        byNameAndSig.set(nsKey, freshId);
        idRemap.set(shape.id, freshId);
        addedCount++;
        remappedCount++;
      } else {
        if (byNameAndSig.has(nsKey)) {
          idRemap.set(shape.id, byNameAndSig.get(nsKey));
          skippedDuplicate++;
          continue;
        }
        if (targetGroup.shapes.length >= 1500) { skippedLimit++; continue; }
        const imported = { ...shape };
        usedIds.add(imported.id);
        targetGroup.shapes.push(imported);
        byId.set(imported.id, imported);
        byNameAndSig.set(nsKey, imported.id);
        addedCount++;
      }
    }
  }

  if (remappedCount > 0) {
    warnings.push(`Разрешены конфликты ID пользовательских фигур (${remappedCount}): существующие фигуры не перезаписаны.`);
  }
  if (skippedLimit > 0) {
    warnings.push(`Превышен лимит каталога фигур: пропущено ${skippedLimit}.`);
  }

  const changed = addedCount > 0 || metaChanged;
  const validatedMerged = changed ? validateShapeCatalog(baseSections) : baseSections;
  remapDocumentVectorIds(documents, idRemap);

  return {
    sections: validatedMerged,
    addedCount,
    remappedCount,
    skippedDuplicate,
    skippedLimit,
    changed,
    skippedInvalidLocal: false,
    idRemap,
    warnings,
  };
}

export function selectRestorePlan(data, selection = {}, context = {}) {
  const opts = { ...DEFAULT_SELECTIVE_OPTIONS, ...(selection || {}) };
  const summary = context.summary || summarizeBackupArchive(data);
  const existingProjects = Array.isArray(context.existingProjects) ? context.existingProjects : [];
  const existingFonts = Array.isArray(context.existingFonts) ? context.existingFonts : [];
  const existingSettings = Array.isArray(context.existingSettings) ? context.existingSettings : [];
  const builtinFonts = Array.isArray(context.builtinFonts) ? context.builtinFonts : BUILTIN_FONT_FAMILIES;

  const selectedProjectIds = new Set(Array.isArray(opts.projectIds) ? opts.projectIds : []);
  const warnings = [];

  const existingProjectNames = new Set(existingProjects.map(p => String(p?.name || '').trim().toLowerCase()).filter(Boolean));
  const selectedProjects = [];
  const selectedDocsAll = [];
  let selectedTemplatesCount = 0, selectedTemplateSeriesCount = 0;
  let selectedCardsCount = 0, selectedCardSeriesCount = 0;
  let excludedCardsCount = 0, excludedTemplatesCount = 0;
  let selectedResourcesCount = 0, selectedFoldersCount = 0, excludedResourcesCount = 0;
  let selectedBytes = 0;

  for (const entry of summary.projects) {
    if (!selectedProjectIds.has(entry.id)) {
      excludedTemplatesCount += entry.templatesCount;
      excludedCardsCount += entry.cardsCount;
      continue;
    }

    const docs = [];
    if (opts.includeTemplates) {
      docs.push(...entry.templates);
      selectedTemplatesCount += entry.templatesCount;
      selectedTemplateSeriesCount += entry.templateSeriesCount;
    } else {
      excludedTemplatesCount += entry.templatesCount;
    }
    if (opts.includeCards) {
      docs.push(...entry.cards);
      selectedCardsCount += entry.cardsCount;
      selectedCardSeriesCount += entry.cardSeriesCount;
    } else {
      excludedCardsCount += entry.cardsCount;
    }
    if (entry.unknownDocsCount > 0) {
      warnings.push(`${entry.name}: пропущено документов с неизвестным типом (${entry.unknownDocsCount}).`);
    }

    const rawResources = entry.project.resources;
    const rawFolders = entry.project.resourceFolders;
    let keptResources, keptResourceFolders, embeddedImageUrls = [];
    if (opts.resourcesMode === 'needed') {
      const deps = collectDocumentResourceDependencies(entry.project, docs);
      keptResources = rawResources === undefined ? undefined : deps.keptResources;
      keptResourceFolders = rawFolders === undefined ? undefined : deps.keptResourceFolders;
      embeddedImageUrls = deps.embeddedImageUrls;
      excludedResourcesCount += deps.excludedResourcesCount;
      if (deps.warning) warnings.push(`${entry.name}: ${deps.warning}`);
    } else {
      keptResources = rawResources === undefined ? undefined : rawResources.slice();
      keptResourceFolders = rawFolders === undefined ? undefined : rawFolders.slice();
    }

    const resCount = Array.isArray(keptResources) ? keptResources.length : 0;
    const folderCount = Array.isArray(keptResourceFolders) ? keptResourceFolders.length : 0;
    selectedResourcesCount += resCount;
    selectedFoldersCount += folderCount;

    const projectDocsBytes = docs.reduce((acc, doc) => acc + (summary.docStats.get(doc)?.bytes ?? estimateJsonBytes(doc)), 0);
    const projectResBytes = opts.resourcesMode === 'needed'
      ? (estimateJsonBytes(keptResources || []) + estimateJsonBytes(keptResourceFolders || []))
      : entry.resourcesBytes;
    selectedBytes += entry.projectMetaBytes + projectDocsBytes + projectResBytes;

    const pNameLower = entry.name.trim().toLowerCase();
    if (existingProjectNames.has(pNameLower) || existingProjectNames.has(pNameLower + ' (импорт)')) {
      warnings.push(`Проект «${entry.name}» уже существует на устройстве — будет создана новая копия с «(импорт)».`);
    }

    selectedProjects.push({
      project: entry.project,
      documents: docs,
      keptResources,
      keptResourceFolders,
      embeddedImageUrls,
    });
    selectedDocsAll.push(...docs);
  }

  const fontsPlan = selectArchiveFonts(
    data.fonts || [],
    selectedDocsAll,
    opts.fontsMode === 'needed' ? 'needed' : 'all',
    existingFonts,
    builtinFonts,
  );
  warnings.push(...fontsPlan.warnings);
  selectedBytes += estimateJsonBytes(fontsPlan.selected);

  const existingMarkersRecord = existingSettings.find(s => s?.key === listMarkerLibraryKey) || null;
  const markersPlan = opts.includeMarkers
    ? mergePersonalListMarkers(existingMarkersRecord, summary.markersRecord)
    : {
      markers: [],
      existingCount: 0,
      addedCount: 0,
      skippedDuplicate: 0,
      skippedBuiltin: 0,
      skippedInvalid: 0,
      skippedLimit: 0,
      changed: false,
      warnings: [],
    };
  if (opts.includeMarkers) warnings.push(...markersPlan.warnings);

  const existingShapesRecord = existingSettings.find(s => s?.key === 'shapes-v1') || null;
  let shapePlan;
  if (opts.includeShapeCatalog) {
    if (summary.shapeCatalog.error) {
      shapePlan = {
        sections: null,
        addedCount: 0,
        remappedCount: 0,
        skippedDuplicate: 0,
        skippedLimit: 0,
        changed: false,
        skippedInvalidLocal: false,
        idRemap: new Map(),
        warnings: [summary.shapeCatalog.error],
      };
    } else {
      shapePlan = mergeShapeCatalogs(existingShapesRecord, summary.shapeCatalog.sections, []);
    }
    warnings.push(...shapePlan.warnings);
  } else {
    shapePlan = {
      sections: null,
      addedCount: 0,
      remappedCount: 0,
      skippedDuplicate: 0,
      skippedLimit: 0,
      changed: false,
      skippedInvalidLocal: false,
      idRemap: new Map(),
      warnings: [],
    };
  }

  const globalAdditionsCount = markersPlan.addedCount + shapePlan.addedCount;
  const meaningful = selectedProjects.length > 0 || fontsPlan.newCount > 0 || globalAdditionsCount > 0;
  const emptyReason = meaningful ? '' : 'Выбери хотя бы один проект или элемент глобальных библиотек для восстановления.';
  const excludedBytes = Math.max(0, summary.bytes.total - selectedBytes);

  return {
    options: opts,
    projects: selectedProjects,
    documents: selectedDocsAll,
    fonts: fontsPlan,
    markers: {
      enabled: !!opts.includeMarkers,
      archiveRecord: summary.markersRecord,
      ...markersPlan,
    },
    shapeCatalog: {
      enabled: !!opts.includeShapeCatalog,
      source: summary.shapeCatalog.source,
      archiveSections: summary.shapeCatalog.sections,
      ...shapePlan,
    },
    counts: {
      projects: selectedProjects.length,
      templates: selectedTemplatesCount,
      templateSeries: selectedTemplateSeriesCount,
      cards: selectedCardsCount,
      cardSeries: selectedCardSeriesCount,
      excludedTemplates: excludedTemplatesCount,
      excludedCards: excludedCardsCount,
      resources: selectedResourcesCount,
      folders: selectedFoldersCount,
      excludedResources: excludedResourcesCount,
      fontsSelected: fontsPlan.selectedCount,
      fontsNew: fontsPlan.newCount,
      fontsDuplicate: fontsPlan.duplicateCount,
      fontsExcluded: fontsPlan.excludedCount,
      markersAdded: markersPlan.addedCount,
      shapesAdded: shapePlan.addedCount,
      globalAdditions: globalAdditionsCount,
    },
    estimates: {
      selectedBytes,
      excludedBytes,
      totalDataBytes: summary.bytes.total,
    },
    warnings: [...new Set(warnings)],
    valid: meaningful,
    emptyReason,
  };
}

export async function executeSelectiveRestoreTransaction(
  db,
  {
    projects = [],
    documents = [],
    fonts = [],
    includeMarkers = false,
    archiveMarkersRecord = null,
    includeShapeCatalog = false,
    archiveShapeSections = null,
    generateId,
    expectedFonts = null,
    targetProjectId = null,
    fallbackShapes = null,
    checkActive = () => {}, detach, journal,
  } = {},
) {
  let markersResult = null;
  let shapeResult = null;
  let writtenFonts = [];
  const warnings = [];
  let failure;

  try {
    await runStoreTransaction(db, detach || journal ? [...STORES,'cloud_docs'] : STORES, 'readwrite', store => {
      const tx = store('projects').transaction;
      const failTx = err => {
        failure ||= err;
        try { tx.abort(); } catch { /* already aborting */ }
      };

      const projectKeysReq = store('projects').getAllKeys();
      const docKeysReq = store('docs').getAllKeys();
      const fontsReq = store('fonts').getAll();
      const markersReq = includeMarkers && archiveMarkersRecord ? store('settings').get(listMarkerLibraryKey) : null;
      const shapesReq = includeShapeCatalog && Array.isArray(archiveShapeSections) ? store('settings').get('shapes-v1') : null;

      let remaining = 3 + (markersReq ? 1 : 0) + (shapesReq ? 1 : 0);
      let liveProjectKeys, liveDocKeys, liveFonts, liveMarkers, liveShapes;

      const finishReads = () => {
        try {
          checkActive();
          const projectKeySet = new Set(liveProjectKeys);
          if (targetProjectId !== null && (!projectKeySet.has(targetProjectId) || documents.some(doc => doc.projectId !== targetProjectId)))
            throw Error('Выбранный проект недоступен');
          const docKeySet = new Set(liveDocKeys);
          const fontKeySet = new Set(liveFonts.map(f => f?.id).filter(Boolean));

          for (const project of projects) {
            if (projectKeySet.has(project.id)) throw new Error('Конфликт идентификатора проекта; повтори восстановление.');
          }
          for (const doc of documents) {
            if (docKeySet.has(doc.id)) throw new Error('Конфликт идентификатора документа; повтори восстановление.');
          }
          for (const font of fonts) {
            if (fontKeySet.has(font.id)) throw new Error('Конфликт идентификатора шрифта; повтори восстановление.');
          }

          const addedFonts = [];
          if (fonts.length) {
            const slotOf = f => JSON.stringify([String(f.family || '').toLowerCase(), normalizeWeightString(f.weight), normalizeFontStyleString(f.style)]);
            const liveBySlot = new Map();
            for (const f of liveFonts) {
              const k = slotOf(f);
              if (!liveBySlot.has(k)) liveBySlot.set(k, []);
              liveBySlot.get(k).push(f);
            }
            for (const font of fonts) {
              const liveMatches = liveBySlot.get(slotOf(font)) || [];
              if (liveMatches.some(existing => sameFontData(existing, font))) {
                continue;
              }
              if (Array.isArray(expectedFonts) && liveMatches.some(existing => !sameFontData(existing, font))) {
                throw new Error('Локальные шрифты изменились во время импорта. Повтори восстановление.');
              }
              addedFonts.push(font);
            }
          }

          if (markersReq) {
            markersResult = mergePersonalListMarkers(liveMarkers, archiveMarkersRecord);
            warnings.push(...markersResult.warnings);
            if (markersResult.changed) {
              store('settings').put({ key: listMarkerLibraryKey, markers: markersResult.markers });
            }
          }

          if (shapesReq) {
            shapeResult = mergeShapeCatalogs(liveShapes ?? (fallbackShapes && { sections: fallbackShapes }), archiveShapeSections, documents, { generateId });
            warnings.push(...shapeResult.warnings);
            if (shapeResult.changed) {
              store('settings').put({ key: 'shapes-v1', sections: shapeResult.sections });
            }
          }

          for (const project of projects) store('projects').add(project);
          for (const doc of documents) store('docs').add(doc);
          for (const font of addedFonts) store('fonts').add(font);
          if (journal) store('cloud_docs').add(journal(documents[0]));
          if (detach) store('cloud_docs').add(detach(documents[0]));
          writtenFonts = addedFonts;
        } catch (err) {
          failTx(err);
        }
      };

      const onSuccess = setter => event => {
        setter(event.target.result);
        if (--remaining === 0) finishReads();
      };

      projectKeysReq.onsuccess = onSuccess(v => { liveProjectKeys = v; });
      docKeysReq.onsuccess = onSuccess(v => { liveDocKeys = v; });
      fontsReq.onsuccess = onSuccess(v => { liveFonts = v; });
      if (markersReq) markersReq.onsuccess = onSuccess(v => { liveMarkers = v; });
      if (shapesReq) shapesReq.onsuccess = onSuccess(v => { liveShapes = v; });
    });
  } catch (err) {
    throw failure ?? err;
  }
  if (failure) throw failure;

  return {
    markersResult,
    shapeResult,
    addedFonts: writtenFonts,
    warnings: [...new Set(warnings)],
  };
}

export function formatApproximateBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КиБ`;
  return `${(n / (1024 * 1024)).toFixed(2)} МиБ`;
}
