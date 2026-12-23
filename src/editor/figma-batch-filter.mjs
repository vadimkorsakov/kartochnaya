import { computeCalendarKeys, computePeriodRange, detectUserTimeZone } from './figma-batch-calendar.mjs';
import { getDocumentArchiveState } from './figma-batch-history.mjs';

export const FILTER_MODES = Object.freeze({
  NEW_AND_CHANGED: 'new-and-changed',
  PERIOD: 'period',
  MANUAL: 'manual',
});

export const PERIOD_PRESETS = Object.freeze({
  TODAY: 'today',
  LAST_7_DAYS: 'last-7-days',
  CURRENT_WEEK: 'current-week',
  PREVIOUS_WEEK: 'previous-week',
  CURRENT_MONTH: 'current-month',
  CUSTOM: 'custom',
});

export function filterBatchDocuments(
  docs,
  {
    mode = FILTER_MODES.NEW_AND_CHANGED,
    includeCards = true,
    includeTemplates = false,
    dateField = 'createdAt',
    preset = PERIOD_PRESETS.LAST_7_DAYS,
    fromDate = '',
    toDate = '',
    includeUndated = mode !== FILTER_MODES.PERIOD,
    search = '',
  } = {},
  history = null,
  { now = Date.now(), timeZone = detectUserTimeZone() } = {},
) {
  const query = String(search || '').trim().toLocaleLowerCase('ru');
  const range = preset === PERIOD_PRESETS.CUSTOM
    ? { fromDate: fromDate || null, toDate: toDate || null }
    : computePeriodRange(preset, now, timeZone);

  const items = [];
  let undatedCount = 0;

  for (const doc of docs) {
    if (doc.kind === 'card') {
      if (!includeCards) continue;
    } else if (doc.kind === 'template') {
      if (!includeTemplates) continue;
    } else if (!includeCards && !includeTemplates) {
      // Unknown/incomplete catalog metadata stays visible whenever any type filter is active.
      continue;
    }

    if (query && !String(doc.title || '').toLocaleLowerCase('ru').includes(query)) {
      continue;
    }

    const createdKeys = computeCalendarKeys(doc.createdAt, timeZone);
    const updatedKeys = computeCalendarKeys(doc.updatedAt, timeZone);
    const relevantDate = dateField === 'updatedAt'
      ? (updatedKeys?.date ?? null)
      : (createdKeys?.date ?? null);
    const isUndated = !relevantDate;
    if (!createdKeys?.date) undatedCount++;

    const archiveState = getDocumentArchiveState(history, doc.projectId, doc.documentId, {
      updatedAt: doc.updatedAt,
      sourceRevisionId: doc.cloudRevisionId || null,
      sourceSha256: doc.sourceSha256 || null,
    });

    if (mode === FILTER_MODES.NEW_AND_CHANGED) {
      if (archiveState.state === 'confirmed-current') continue;
    } else if (mode === FILTER_MODES.PERIOD) {
      if (isUndated) {
        if (!includeUndated) continue;
      } else {
        if (range.fromDate && relevantDate < range.fromDate) continue;
        if (range.toDate && relevantDate > range.toDate) continue;
      }
    }

    items.push({
      ...doc,
      localCreatedDate: createdKeys?.date ?? null,
      localUpdatedDate: updatedKeys?.date ?? null,
      undated: !createdKeys?.date,
      undatedForSelectedField: isUndated,
      archiveState,
    });
  }

  items.sort((a, b) => {
    const aTime = a.updatedAt || a.createdAt || '';
    const bTime = b.updatedAt || b.createdAt || '';
    if (aTime !== bTime) return bTime.localeCompare(aTime);
    return String(a.title || '').localeCompare(String(b.title || ''), 'ru');
  });

  return {
    items,
    totalInProject: docs.length,
    undatedCount,
    dateRange: range,
  };
}

export function summarizeSelection(docs, selectedIds) {
  const selectedSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  let documentCount = 0;
  let slideCount = 0;
  let seriesCount = 0;
  let cardCount = 0;
  let templateCount = 0;
  let undatedCount = 0;

  for (const doc of docs) {
    if (!selectedSet.has(doc.documentId)) continue;
    documentCount++;
    slideCount += Number.isInteger(doc.slideCount) && doc.slideCount > 0 ? doc.slideCount : 0;
    if (doc.isSeries) seriesCount++;
    if (doc.kind === 'card') cardCount++;
    else if (doc.kind === 'template') templateCount++;
    if (!doc.createdAt) undatedCount++;
  }

  return { documentCount, slideCount, seriesCount, cardCount, templateCount, undatedCount };
}
