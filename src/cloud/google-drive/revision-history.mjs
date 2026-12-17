import { resolveHeads } from './catalog.mjs';

const parentsOf = r => [
  r.parentRevisionId,
  ...(r.mergedRevisionIds?.length ? r.mergedRevisionIds : r.mergedRev ? [r.mergedRev] : []),
].filter(Boolean);

const compareNewest = (a, b) =>
  (b.updatedAt || 0) - (a.updatedAt || 0) ||
  (b.createdAt || 0) - (a.createdAt || 0) ||
  String(a.revisionId || '').localeCompare(String(b.revisionId || ''));

/**
 * Build an ordered, newest-first revision timeline from C5 catalog rows.
 * Uses topological child-before-parent ordering so clock skew never places a
 * parent ahead of its child, and enriches entries with rev-meta labels/flags.
 */
export function buildRevisionTimeline(catalogRows = [], { revMetaMap = new Map() } = {}) {
  const cloned = (catalogRows || [])
    .filter(r => r && !r.deleted)
    .map(r => ({ ...r }));
  if (!cloned.length) return [];

  resolveHeads(cloned);

  const byRev = new Map(cloned.map(r => [r.revisionId, r]));
  const childCount = new Map(cloned.map(r => [r.revisionId, 0]));
  for (const r of cloned) {
    for (const p of new Set(parentsOf(r))) {
      if (byRev.has(p)) childCount.set(p, (childCount.get(p) || 0) + 1);
    }
  }

  const ready = cloned.filter(r => childCount.get(r.revisionId) === 0);
  const ordered = [];
  const placed = new Set();

  while (ready.length) {
    ready.sort(compareNewest);
    const next = ready.shift();
    if (placed.has(next.revisionId)) continue;
    placed.add(next.revisionId);
    ordered.push(next);
    for (const p of new Set(parentsOf(next))) {
      if (!byRev.has(p) || placed.has(p)) continue;
      const left = (childCount.get(p) || 0) - 1;
      childCount.set(p, left);
      if (left <= 0) ready.push(byRev.get(p));
    }
  }

  if (ordered.length < cloned.length) {
    const rest = cloned.filter(r => !placed.has(r.revisionId)).sort(compareNewest);
    ordered.push(...rest);
  }

  const heads = cloned.filter(r => r.head && !r.missingRemote);
  const hasConflict = heads.length > 1 || cloned.some(r => r.conflict);
  const singleHeadId = heads.length === 1 && !hasConflict ? heads[0].revisionId : null;

  return ordered.map(r => {
    const meta = revMetaMap instanceof Map ? revMetaMap.get(r.revisionId) : null;
    return {
      ...r,
      parents: parentsOf(r),
      isHead: !!r.head,
      isCurrent: r.revisionId === singleHeadId,
      isConflictHead: !!r.head && hasConflict,
      isRestore: !!r.restoredFromRevisionId,
      isMergeResolution: (r.mergedRevisionIds?.length || 0) > 0,
      available: !r.deleted && !r.missingRemote && !r.duplicate,
      label: meta?.label || '',
      protected: !!meta?.protected,
      metaPending: !!meta?.pending,
      metaConflict: !!meta?.conflict,
      metaError: meta?.error || '',
    };
  });
}

export function paginateTimeline(items, page = 1, pageSize = 25) {
  const safePage = Math.max(1, Math.trunc(Number(page) || 1));
  const safeSize = Math.max(1, Math.trunc(Number(pageSize) || 25));
  const end = safePage * safeSize;
  return {
    items: items.slice(0, end),
    total: items.length,
    hasMore: items.length > end,
    page: safePage,
    pageSize: safeSize,
  };
}

const copyDateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });

export function defaultCopyTitle(docTitle, timestamp) {
  const base = String(docTitle || 'Документ').trim() || 'Документ';
  const dateLabel = Number.isFinite(Number(timestamp)) && Number(timestamp) > 0
    ? copyDateFormat.format(Number(timestamp))
    : copyDateFormat.format(Date.now());
  const suffix = ' — версия от ' + dateLabel;
  if (base.length + suffix.length <= 180) return base + suffix;
  const maxBase = Math.max(1, 180 - suffix.length - 1);
  return base.slice(0, maxBase).trimEnd() + '…' + suffix;
}
