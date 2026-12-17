import { sha256Hex } from '../../exchange/sha256.mjs';
import { isRevisionAncestor, resolveHeads } from './catalog.mjs';

const encoder = new TextEncoder();
const parentsOf = r => [
  r.parentRevisionId,
  ...(r.mergedRevisionIds?.length ? r.mergedRevisionIds : r.mergedRev ? [r.mergedRev] : []),
].filter(Boolean);

function serializeStops(stops = new Map(), projectStops = new Set()) {
  const docStops = {};
  if (stops instanceof Map) {
    for (const [docId, ids] of [...stops.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      docStops[docId] = [...ids].sort();
    }
  } else if (stops && typeof stops === 'object') {
    for (const [docId, ids] of Object.entries(stops).sort((a, b) => a[0].localeCompare(b[0]))) {
      docStops[docId] = [...ids].sort();
    }
  }
  return {
    stops: docStops,
    projectStops: [...(projectStops || [])].sort(),
  };
}

function canonicalEntry(row) {
  return {
    projectId: row.projectId,
    docId: row.docId,
    docType: row.docType,
    revisionId: row.revisionId,
    parentRevisionId: row.parentRevisionId || null,
    mergedRevisionIds: [...(row.mergedRevisionIds || [])],
    restoredFromRevisionId: row.restoredFromRevisionId || null,
    epoch: row.epoch || '',
    sourceFileId: row.sourceFileId,
    sourceSha256: row.sourceSha256,
    sourceSizeBytes: Number(row.sourceSizeBytes) || 0,
    thumbFileId: row.thumbFileId || null,
    extraThumbs: [...(row.extraThumbs || [])],
    width: Number(row.width) || 0,
    height: Number(row.height) || 0,
    slideCount: Number(row.slideCount) || 1,
    createdAt: Number(row.createdAt) || 0,
    updatedAt: Number(row.updatedAt) || 0,
    title: String(row.title || ''),
    titleTruncated: !!row.titleTruncated,
    deleted: !!row.deleted,
    missingRemote: !!row.missingRemote,
    duplicate: !!row.duplicate,
  };
}

function indexPayload(projectId, entries, stops, projectStops) {
  return {
    schema: 1,
    projectId,
    stops,
    projectStops,
    entries,
  };
}

/**
 * Build a verifiable, non-destructive compact archive checkpoint for a project's
 * revision graph. All source packages remain intact and resolvable.
 */
export function buildArchiveIndex(projectId, catalogRows = [], { stops, projectStops, generatedAt = Date.now() } = {}) {
  const entries = (catalogRows || [])
    .filter(r => r && r.projectId === projectId)
    .map(canonicalEntry)
    .sort((a, b) => a.docId.localeCompare(b.docId) || a.revisionId.localeCompare(b.revisionId));
  const serialized = serializeStops(stops, projectStops);
  const payload = indexPayload(projectId, entries, serialized.stops, serialized.projectStops);
  const indexSha256 = sha256Hex(encoder.encode(JSON.stringify(payload)));
  return {
    ...payload,
    generatedAt: Number(generatedAt) || Date.now(),
    entryCount: entries.length,
    indexSha256,
  };
}

export function verifyArchiveIndex(index) {
  if (!index || index.schema !== 1 || !index.projectId || !Array.isArray(index.entries) ||
      typeof index.indexSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(index.indexSha256)) {
    throw Error('Неверный формат индекса архива истории.');
  }
  const serialized = serializeStops(index.stops, index.projectStops);
  const payload = indexPayload(index.projectId, index.entries.map(canonicalEntry), serialized.stops, serialized.projectStops);
  const expected = sha256Hex(encoder.encode(JSON.stringify(payload)));
  if (expected !== index.indexSha256) {
    throw Error('Контрольная сумма индекса архива истории не совпадает.');
  }
  return true;
}

/**
 * Reconstruct catalog rows from a verified archive checkpoint plus newer
 * Changes API delta rows, then resolve active heads identically to C5.
 */
export function restoreRowsFromArchiveIndex(index, deltaRows = []) {
  verifyArchiveIndex(index);
  const byKey = new Map();
  for (const entry of index.entries) {
    const key = JSON.stringify([entry.docId, entry.revisionId]);
    byKey.set(key, {
      ...entry,
      mergedRev: entry.mergedRevisionIds?.[0] || null,
    });
  }
  for (const delta of deltaRows || []) {
    if (!delta || delta.projectId !== index.projectId) continue;
    const key = JSON.stringify([delta.docId, delta.revisionId]);
    const prior = byKey.get(key);
    if (!prior) {
      byKey.set(key, { ...canonicalEntry(delta), mergedRev: delta.mergedRevisionIds?.[0] || null });
    } else if (prior.sourceFileId !== delta.sourceFileId || prior.sourceSha256 !== delta.sourceSha256) {
      byKey.set(key, { ...prior, duplicate: true });
    } else {
      byKey.set(key, {
        ...prior,
        ...canonicalEntry(delta),
        mergedRev: delta.mergedRevisionIds?.[0] || null,
      });
    }
  }
  const rows = [...byKey.values()];
  return resolveHeads(rows);
}

/**
 * Verify graph equivalence between full catalog rows and archive-reconstructed rows:
 * identical active heads, identical conflict flags, and identical ancestry for every pair.
 */
export function verifyGraphEquivalence(fullRows = [], reconstructedRows = []) {
  const full = resolveHeads(fullRows.map(r => ({ ...r })));
  const recon = resolveHeads(reconstructedRows.map(r => ({ ...r })));

  const groupByDoc = list => {
    const map = new Map();
    for (const r of list) {
      if (!map.has(r.docId)) map.set(r.docId, []);
      map.get(r.docId).push(r);
    }
    return map;
  };
  const fullDocs = groupByDoc(full);
  const reconDocs = groupByDoc(recon);

  if (fullDocs.size !== reconDocs.size) {
    return { equivalent: false, reason: 'Количество документов не совпадает' };
  }

  for (const [docId, fRows] of fullDocs) {
    const rRows = reconDocs.get(docId);
    if (!rRows || fRows.length !== rRows.length) {
      return { equivalent: false, reason: `Количество ревизий ${docId} не совпадает` };
    }
    const fHeads = fRows.filter(r => r.head && !r.deleted && !r.missingRemote).map(r => r.revisionId).sort();
    const rHeads = rRows.filter(r => r.head && !r.deleted && !r.missingRemote).map(r => r.revisionId).sort();
    if (JSON.stringify(fHeads) !== JSON.stringify(rHeads)) {
      return { equivalent: false, reason: `Активные головы ${docId} не совпадают` };
    }
    const fConflict = fRows.some(r => r.conflict);
    const rConflict = rRows.some(r => r.conflict);
    if (fConflict !== rConflict) {
      return { equivalent: false, reason: `Статус конфликта ${docId} не совпадает` };
    }
    const ids = fRows.map(r => r.revisionId);
    for (const a of ids) {
      for (const b of ids) {
        if (a === b) continue;
        if (isRevisionAncestor(fRows, a, b) !== isRevisionAncestor(rRows, a, b)) {
          return { equivalent: false, reason: `Связь предков ${docId}: ${a} -> ${b} не совпадает` };
        }
      }
    }
  }
  return { equivalent: true };
}

/**
 * Non-destructive retention diagnostic. Evaluates potential archive-eligible
 * historical revisions while strictly protecting heads, conflicts, protected
 * rev-meta versions, active bases, pending ops, stop markers, and merge parents.
 * Never deletes any files or records.
 */
export function analyzeRetention(catalogRows = [], {
  protectedKeys = new Set(),
  activeBaseKeys = new Set(),
  pendingDocIds = new Set(),
  policy = { mode: 'keep-all', keepLast: 10, maxAgeDays: 90 },
  now = Date.now(),
} = {}) {
  const rows = (catalogRows || []).filter(r => r && !r.deleted && !r.missingRemote && !r.duplicate);
  const cloned = resolveHeads(rows.map(r => ({ ...r })));

  const byDoc = new Map();
  for (const r of cloned) {
    if (!byDoc.has(r.docId)) byDoc.set(r.docId, []);
    byDoc.get(r.docId).push(r);
  }

  let totalHistorical = 0;
  let totalHistoricalBytes = 0;
  let protectedHistorical = 0;
  let protectedHistoricalBytes = 0;
  let archivableCount = 0;
  let archivableBytes = 0;
  const archivableKeys = [];

  for (const [docId, docRows] of byDoc) {
    const docHasConflict = docRows.some(r => r.conflict || r.cycle || r.missingParent);
    const docPending = pendingDocIds.has(docId);
    const mergeParentIds = new Set();
    for (const r of docRows) {
      if ((r.mergedRevisionIds?.length || 0) > 0) {
        for (const p of parentsOf(r)) mergeParentIds.add(p);
      }
    }

    const nonHeads = docRows
      .filter(r => !r.head)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.revisionId.localeCompare(b.revisionId));

    nonHeads.forEach((r, idx) => {
      const bytes = Number(r.sourceSizeBytes) || 0;
      const revKey = JSON.stringify([r.projectId, r.docId, r.revisionId]);
      const isProtected = docHasConflict || docPending ||
        protectedKeys.has(revKey) || activeBaseKeys.has(revKey) || mergeParentIds.has(r.revisionId);

      totalHistorical++;
      totalHistoricalBytes += bytes;

      if (isProtected) {
        protectedHistorical++;
        protectedHistoricalBytes += bytes;
        return;
      }

      let eligible = false;
      if (policy.mode === 'keep-last-n') {
        const keepLast = Math.max(1, Math.trunc(Number(policy.keepLast) || 10));
        eligible = idx >= keepLast - 1;
      } else if (policy.mode === 'keep-days') {
        const days = Math.max(1, Number(policy.maxAgeDays) || 90);
        eligible = (now - (r.updatedAt || r.createdAt || 0)) > days * 86400000;
      }

      if (eligible) {
        archivableCount++;
        archivableBytes += bytes;
        archivableKeys.push(revKey);
      } else {
        protectedHistorical++;
        protectedHistoricalBytes += bytes;
      }
    });
  }

  return {
    policyMode: policy.mode || 'keep-all',
    deletionEnabled: false,
    totalHistorical,
    totalHistoricalBytes,
    protectedHistorical,
    protectedHistoricalBytes,
    archivableCount,
    archivableBytes,
    archivableKeys,
  };
}
