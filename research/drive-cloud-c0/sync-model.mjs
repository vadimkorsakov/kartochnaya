export const SYNC_STATES = Object.freeze([
  'remote-only',
  'downloading',
  'cached',
  'dirty',
  'pending-upload',
  'synced',
  'pinned-offline',
  'conflict',
  'missing-remote',
  'error',
]);

export function createDocumentSyncEntry({
  docId,
  projectId,
  syncState = 'remote-only',
  pinned = false,
  localSha256 = null,
  remoteConfirmedSha256 = null,
  localRevisionId = null,
  remoteRevisionId = null,
  hasUnconfirmedRevision = false,
  conflictHeads = [],
  lastError = null,
} = {}) {
  if (!SYNC_STATES.includes(syncState)) throw Error(`Неизвестное состояние синхронизации: ${syncState}`);
  return {
    docId,
    projectId,
    syncState,
    pinned: Boolean(pinned),
    localSha256,
    remoteConfirmedSha256,
    localRevisionId,
    remoteRevisionId,
    hasUnconfirmedRevision: Boolean(hasUnconfirmedRevision),
    conflictHeads: [...conflictHeads],
    lastError,
  };
}

export function transitionSyncState(entry, event) {
  const next = { ...entry, conflictHeads: [...(entry.conflictHeads || [])] };
  switch (event?.type) {
    case 'DOWNLOAD_START':
      if (!['remote-only', 'cached', 'synced', 'pinned-offline', 'error'].includes(entry.syncState)) {
        throw Error(`Нельзя начать скачивание из состояния ${entry.syncState}`);
      }
      next.syncState = 'downloading';
      next.lastError = null;
      return next;

    case 'DOWNLOAD_OK':
      next.localSha256 = event.sha256 || next.localSha256;
      next.remoteConfirmedSha256 = event.sha256 || next.remoteConfirmedSha256;
      next.localRevisionId = event.revisionId || next.localRevisionId;
      next.remoteRevisionId = event.revisionId || next.remoteRevisionId;
      next.hasUnconfirmedRevision = false;
      next.lastError = null;
      next.syncState = next.pinned ? 'pinned-offline' : (event.markSynced ? 'synced' : 'cached');
      return next;

    case 'DOWNLOAD_FAIL':
      next.lastError = event.error || 'Ошибка скачивания';
      next.syncState = event.missingRemote ? 'missing-remote' : 'error';
      return next;

    case 'LOCAL_EDIT':
      if (['remote-only', 'downloading', 'missing-remote'].includes(entry.syncState)) {
        throw Error(`Нельзя редактировать документ без локальной копии (${entry.syncState})`);
      }
      next.localSha256 = event.localSha256 ?? next.localSha256;
      next.syncState = entry.syncState === 'conflict' ? 'conflict' : 'dirty';
      return next;

    case 'UPLOAD_START':
      if (!['dirty', 'pending-upload', 'error'].includes(entry.syncState)) {
        throw Error(`Нельзя начать отправку из состояния ${entry.syncState}`);
      }
      next.syncState = 'pending-upload';
      next.hasUnconfirmedRevision = true;
      next.lastError = null;
      return next;

    case 'UPLOAD_OK':
      next.remoteConfirmedSha256 = event.sha256;
      next.localSha256 = event.sha256;
      next.localRevisionId = event.revisionId;
      next.remoteRevisionId = event.revisionId;
      next.hasUnconfirmedRevision = false;
      next.conflictHeads = [];
      next.lastError = null;
      next.syncState = next.pinned ? 'pinned-offline' : 'synced';
      return next;

    case 'UPLOAD_FAIL':
      next.lastError = event.error || 'Ошибка отправки';
      next.hasUnconfirmedRevision = Boolean(event.unconfirmed ?? true);
      next.syncState = event.conflict ? 'conflict' : 'error';
      if (Array.isArray(event.heads)) next.conflictHeads = [...event.heads];
      return next;

    case 'PIN':
      next.pinned = true;
      if (['cached', 'synced'].includes(entry.syncState)) next.syncState = 'pinned-offline';
      return next;

    case 'UNPIN':
      next.pinned = false;
      if (entry.syncState === 'pinned-offline') {
        next.syncState = next.remoteConfirmedSha256 && next.remoteConfirmedSha256 === next.localSha256 ? 'synced' : 'cached';
      }
      return next;

    case 'REMOTE_CONFLICT':
      next.conflictHeads = [...(event.heads || [])];
      next.syncState = 'conflict';
      return next;

    case 'CONFLICT_RESOLVED':
      next.conflictHeads = [];
      next.remoteRevisionId = event.revisionId || next.remoteRevisionId;
      next.localRevisionId = event.revisionId || next.localRevisionId;
      next.remoteConfirmedSha256 = event.sha256 || next.remoteConfirmedSha256;
      next.localSha256 = event.sha256 || next.localSha256;
      next.hasUnconfirmedRevision = false;
      next.lastError = null;
      next.syncState = next.pinned ? 'pinned-offline' : 'synced';
      return next;

    case 'REMOTE_MISSING':
      next.syncState = 'missing-remote';
      return next;

    case 'REMOTE_RESTORED':
      next.remoteRevisionId = event.revisionId || next.remoteRevisionId;
      next.remoteConfirmedSha256 = event.sha256 || next.remoteConfirmedSha256;
      next.syncState = next.localSha256 === next.remoteConfirmedSha256
        ? (next.pinned ? 'pinned-offline' : 'synced')
        : 'dirty';
      return next;

    case 'EVICT': {
      const check = canEvictLocalCopy(entry, event.guard || {});
      if (!check.allowed) throw Error(`Очистка локальной копии запрещена: ${check.reasons.join(', ')}`);
      next.localSha256 = null;
      next.localRevisionId = null;
      next.syncState = 'remote-only';
      return next;
    }

    default:
      throw Error(`Неизвестное событие синхронизации: ${event?.type}`);
  }
}

export function canEvictLocalCopy(entry, { isOpenInActiveTab = false, sharedResourceRefCount = 0 } = {}) {
  const reasons = [];
  if (!entry || typeof entry !== 'object') return { allowed: false, reasons: ['invalid-entry'] };
  if (entry.syncState !== 'synced') reasons.push(`state:${entry.syncState}`);
  if (entry.pinned) reasons.push('pinned-offline');
  if (entry.hasUnconfirmedRevision) reasons.push('unconfirmed-revision');
  if (!entry.remoteConfirmedSha256 || entry.remoteConfirmedSha256 !== entry.localSha256) reasons.push('sha256-unconfirmed');
  if (isOpenInActiveTab) reasons.push('open-in-active-tab');
  if (sharedResourceRefCount > 0) reasons.push('shared-resource-in-use');
  return { allowed: reasons.length === 0, reasons };
}
