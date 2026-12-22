import { selectArchiveFonts, executeSelectiveRestoreTransaction } from '../backup/selective-restore.mjs';
import { shapeSections } from '../cloud/package.mjs';
import { remapDocumentGraph } from '../model/canvas-graph.mjs';
import { normaliseFont } from '../render/font-resource.mjs';
import { runStoreRequest } from './indexeddb.mjs';

// FontFace preparation is asynchronous. Do it before opening the write
// transaction and register the returned faces only after commit.
export async function importNativeCopy(db, decoded, {
  projectId, generateId, reservedIds, prepareFonts, checkActive, fallbackShapes, readySystemFaces, detach, preserveId = false, newProject, journal,
}) {
  const { dependencies } = decoded;
  const doc = remapDocumentGraph(decoded.doc, generateId, { reservedIds });
  doc.projectId = projectId;
  if (detach || preserveId) {
    doc.id = decoded.doc.id;
    doc.createdAt = decoded.doc.createdAt;
    doc.updatedAt = decoded.doc.updatedAt;
  } else doc.createdAt = doc.updatedAt = Date.now();
  const existing = await runStoreRequest(db, 'fonts', 'readonly', store => store.getAll());
  existing.forEach(normaliseFont);
  const selection = selectArchiveFonts(dependencies.fonts, [doc], 'needed', existing, undefined, readySystemFaces);
  // The loader also registers a face by filename. Do not let an incoming
  // secondary name shadow a family already used by other documents.
  const occupied = new Set(existing.flatMap(f => [f.name, f.family]).filter(Boolean).map(s => s.toLowerCase()));
  for (const font of selection.selected) {
    if (font.name && font.name !== font.family && occupied.has(font.name.toLowerCase())) {
      selection.warnings.push('Локальное имя шрифта сохранено: ' + font.name);
      font.name = font.family;
    }
  }
  const diagnostics = { warnings: [], info: [] };
  const { records, faces, replacements } = await prepareFonts(selection.selected, [doc], existing, diagnostics);
  // C1 handles the current family fields. Older documents may also contain
  // font and direct run overrides. Only rewrite those in the imported copy.
  if (replacements?.size) for (const canvas of [doc,...(doc.slides || [])]) {
    for (const layer of canvas.elements) {
      if (layer.type !== 'text') continue;
      for (const style of [layer,...(layer.textRuns || [])]) for (const field of ['font','fontFamily']) {
        const alias = typeof style[field] === 'string' && replacements.get(style[field].toLowerCase());
        if (alias) style[field] = alias;
      }
    }
  }
  if (detach && diagnostics.warnings.length) throw Error('Не удалось перенести все шрифты. Удаление остановлено.');
  const result = await executeSelectiveRestoreTransaction(db, {
    targetProjectId: newProject ? null : projectId, projects:newProject ? [newProject] : [],
    documents: [doc], generateId, checkActive, detach, journal,
    fonts: records, expectedFonts: existing,
    includeMarkers: !!dependencies.listMarkers.length,
    archiveMarkersRecord: { markers: dependencies.listMarkers },
    includeShapeCatalog: !!dependencies.shapeCatalogEntries.length,
    archiveShapeSections: shapeSections(dependencies.shapeCatalogEntries), fallbackShapes,
  });
  // Decoder warnings describe an empty destination. Re-evaluate fonts against
  // the actual project and the browser's loaded faces.
  const sourceWarnings = decoded.warnings.filter(w => !decoded.fontWarnings?.includes(w));
  const warnings = [...new Set([...sourceWarnings, ...selection.warnings, ...result.warnings,
    ...diagnostics.warnings.map(item => 'Пропущено начертание ' + item.path + ' (' + item.code + ')')])];
  return { ...result, warnings, doc, faces };
}
