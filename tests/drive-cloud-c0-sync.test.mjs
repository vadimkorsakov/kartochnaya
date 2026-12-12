import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SYNC_STATES,
  createDocumentSyncEntry,
  transitionSyncState,
  canEvictLocalCopy,
} from '../research/drive-cloud-c0/sync-model.mjs';

test('sync model covers all 10 required states and clean lifecycle transitions', () => {
  assert.deepEqual(SYNC_STATES, [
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

  let s = createDocumentSyncEntry({ docId: 'd1', projectId: 'p1' });
  assert.equal(s.syncState, 'remote-only');

  s = transitionSyncState(s, { type: 'DOWNLOAD_START' });
  assert.equal(s.syncState, 'downloading');

  s = transitionSyncState(s, { type: 'DOWNLOAD_OK', sha256: 'sha-1', revisionId: 'rev-1' });
  assert.equal(s.syncState, 'cached');

  s = transitionSyncState(s, { type: 'LOCAL_EDIT', localSha256: 'sha-2' });
  assert.equal(s.syncState, 'dirty');

  s = transitionSyncState(s, { type: 'UPLOAD_START' });
  assert.equal(s.syncState, 'pending-upload');
  assert.equal(s.hasUnconfirmedRevision, true);

  s = transitionSyncState(s, { type: 'UPLOAD_OK', sha256: 'sha-2', revisionId: 'rev-2' });
  assert.equal(s.syncState, 'synced');
  assert.equal(s.hasUnconfirmedRevision, false);

  s = transitionSyncState(s, { type: 'PIN' });
  assert.equal(s.syncState, 'pinned-offline');

  s = transitionSyncState(s, { type: 'UNPIN' });
  assert.equal(s.syncState, 'synced');

  s = transitionSyncState(s, { type: 'REMOTE_CONFLICT', heads: ['rev-2', 'rev-2b'] });
  assert.equal(s.syncState, 'conflict');

  s = transitionSyncState(s, { type: 'CONFLICT_RESOLVED', revisionId: 'rev-3', sha256: 'sha-3' });
  assert.equal(s.syncState, 'synced');

  s = transitionSyncState(s, { type: 'REMOTE_MISSING' });
  assert.equal(s.syncState, 'missing-remote');

  s = transitionSyncState(s, { type: 'REMOTE_RESTORED', revisionId: 'rev-3', sha256: 'sha-3' });
  assert.equal(s.syncState, 'synced');

  s = transitionSyncState(s, { type: 'DOWNLOAD_START' });
  s = transitionSyncState(s, { type: 'DOWNLOAD_FAIL', error: 'network' });
  assert.equal(s.syncState, 'error');
});

test('eviction guard strictly forbids deleting dirty, unconfirmed, conflicted, pinned, active-tab, or shared-resource copies', () => {
  const synced = createDocumentSyncEntry({
    docId: 'd1',
    projectId: 'p1',
    syncState: 'synced',
    localSha256: 'sha-ok',
    remoteConfirmedSha256: 'sha-ok',
    localRevisionId: 'rev-1',
    remoteRevisionId: 'rev-1',
  });

  // Allowed only when strictly clean
  assert.deepEqual(canEvictLocalCopy(synced), { allowed: true, reasons: [] });
  const evicted = transitionSyncState(synced, { type: 'EVICT' });
  assert.equal(evicted.syncState, 'remote-only');
  assert.equal(evicted.localSha256, null);

  // Blocked cases
  for (const [label, entry, guard] of [
    ['dirty', { ...synced, syncState: 'dirty' }, {}],
    ['pending-upload', { ...synced, syncState: 'pending-upload', hasUnconfirmedRevision: true }, {}],
    ['conflict', { ...synced, syncState: 'conflict' }, {}],
    ['pinned-offline', { ...synced, syncState: 'pinned-offline', pinned: true }, {}],
    ['unconfirmed-revision', { ...synced, hasUnconfirmedRevision: true }, {}],
    ['sha-mismatch', { ...synced, localSha256: 'sha-other' }, {}],
    ['open-in-active-tab', synced, { isOpenInActiveTab: true }],
    ['shared-resource-in-use', synced, { sharedResourceRefCount: 2 }],
    ['missing-remote', { ...synced, syncState: 'missing-remote' }, {}],
    ['error', { ...synced, syncState: 'error' }, {}],
  ]) {
    const check = canEvictLocalCopy(entry, guard);
    assert.equal(check.allowed, false, `${label}: eviction must be blocked`);
    assert.throws(() => transitionSyncState(entry, { type: 'EVICT', guard }), /запрещена/);
  }
});
