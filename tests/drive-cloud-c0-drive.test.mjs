import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDriveSession, DRIVE_SCOPE, driveEndpoint } from '../src/cloud/google-drive/session.mjs';
import { cloudDriveEndpoint, CHUNK_BYTES, resumableUpload } from '../research/drive-cloud-c0/transport.mjs';
import {
  createCloudDriveStore,
  CLOUD_ROOT_NAME_C0,
  encodeDocRevisionProperties,
  resolveDocumentRevisions,
  utf8ByteLength,
} from '../research/drive-cloud-c0/layout.mjs';
import { packDocumentPackage } from '../research/drive-cloud-c0/package.mjs';
import { createDocumentThumbnail } from '../research/drive-cloud-c0/thumbnail.mjs';
import { createAllFixtures, mutateFixtureForRevision2, syntheticProject } from '../research/drive-cloud-c0/fixtures.mjs';
import { createHarnessController, assertProjectEmptyForFullScenario } from '../research/drive-cloud-c0/harness-guard.mjs';
import { DEFAULT_C0_PORT, resolveC0Port } from '../research/drive-cloud-c0/serve.mjs';

const tick = () => new Promise(r => setTimeout(r, 0));
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers });
const incomplete = n => new Response(null, { status: 308, headers: n ? { Range: 'bytes=0-' + (n - 1) } : {} });
const fastRetry = { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, sleep: async () => {} };

function createMockDriveServer(options = {}) {
  const state = {
    files: new Map(),
    changes: [],
    startToken: '1',
    idSeq: 1,
    uploadSeq: 1,
    calls: [],
    mediaDownloads: [],
    pendingUploads: new Map(),
  };

  function recordChange(file, removed = false) {
    state.startToken = String(Number(state.startToken) + 1);
    state.changes.push({
      token: Number(state.startToken),
      fileId: file.id,
      removed,
      time: new Date().toISOString(),
      file: removed ? null : { ...file, _bytes: undefined },
    });
  }

  async function request(address, init = {}) {
    const url = new URL(address);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    assert.equal(headers.get('Authorization'), 'Bearer c0-mock-token');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.ok(!address.includes('c0-mock-token'));

    state.calls.push({ url, method, headers, body: init.body, signal: init.signal });
    if (options.intercept) {
      const reply = await options.intercept({ url, method, headers, init, state });
      if (reply !== undefined) return reply;
    }

    if (url.pathname.endsWith('/about')) {
      return json({ user: { permissionId: options.permissionId || 'perm-user-1', displayName: 'C0 Test User' } });
    }

    if (url.pathname === '/drive/v3/files/generateIds' && method === 'GET') {
      const count = Number(url.searchParams.get('count') || 1);
      const ids = Array.from({ length: count }, () => `drv-gen-${state.idSeq++}`);
      return json({ ids });
    }

    if (url.pathname === '/drive/v3/changes/startPageToken' && method === 'GET') {
      return json({ startPageToken: state.startToken });
    }

    if (url.pathname === '/drive/v3/changes' && method === 'GET') {
      const since = Number(url.searchParams.get('pageToken') || '0');
      const items = state.changes
        .filter(c => c.token > since)
        .map(({ fileId, removed, time, file }) => ({ fileId, removed, time, ...(file ? { file } : {}) }));
      return json({ changes: items, newStartPageToken: state.startToken });
    }

    if (url.pathname === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q') || '';
      const pageSize = Math.min(1000, Number(url.searchParams.get('pageSize') || 100));
      const offset = Number(url.searchParams.get('pageToken') || '0');
      let list = [...state.files.values()].filter(f => !f.trashed);
      if (q.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        list = list.filter(f => f.mimeType === 'application/vnd.google-apps.folder');
      }
      const kindMatch = /key='kind' and value='([^']+)'/.exec(q);
      if (kindMatch) list = list.filter(f => f.appProperties?.kind === kindMatch[1]);
      const projMatch = /key='projId' and value='([^']+)'/.exec(q);
      if (projMatch) list = list.filter(f => f.appProperties?.projId === projMatch[1]);
      const appMatch = /key='app' and value='([^']+)'/.exec(q);
      if (appMatch) list = list.filter(f => f.appProperties?.app === appMatch[1]);
      const pageLimit = options.pageLimit || pageSize;
      const slice = list.slice(offset, offset + pageLimit).map(f => ({ ...f, _bytes: undefined }));
      const nextPageToken = offset + pageLimit < list.length ? String(offset + pageLimit) : undefined;
      return json({ files: slice, ...(nextPageToken ? { nextPageToken } : {}) });
    }

    if (url.pathname === '/drive/v3/files' && method === 'POST') {
      const body = JSON.parse(init.body);
      const id = body.id || `drv-folder-${state.idSeq++}`;
      const file = {
        ...body,
        id,
        trashed: false,
        createdTime: '2026-12-12T10:00:00.000Z',
        modifiedTime: '2026-12-12T10:00:00.000Z',
        version: '1',
      };
      state.files.set(id, file);
      recordChange(file);
      return json(file);
    }

    if (url.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(init.body);
      if (meta.id && state.files.has(meta.id)) {
        return json({ error: { message: 'Already exists' } }, 409);
      }
      const sid = `sess-${state.uploadSeq++}`;
      state.pendingUploads.set(sid, {
        meta,
        size: Number(headers.get('X-Upload-Content-Length')),
        accepted: 0,
        chunks: [],
        completed: null,
      });
      return new Response(null, {
        status: 200,
        headers: { Location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${sid}` },
      });
    }

    if (url.pathname === '/upload/drive/v3/files' && method === 'PUT') {
      const sid = url.searchParams.get('upload_id');
      const up = state.pendingUploads.get(sid);
      assert.ok(up);
      const range = headers.get('Content-Range');
      if (range.startsWith('bytes */')) {
        return up.completed ? json({ id: up.completed.id }) : incomplete(up.accepted);
      }
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      assert.ok(match);
      const start = Number(match[1]);
      const end = Number(match[2]);
      assert.equal(start, up.accepted);
      up.chunks.push(new Uint8Array(init.body));
      up.accepted = end + 1;
      if (up.accepted < up.size) return incomplete(up.accepted);
      const fullBytes = new Uint8Array(up.size);
      let pos = 0;
      for (const ch of up.chunks) { fullBytes.set(ch, pos); pos += ch.length; }
      const id = up.meta.id || `drv-file-${state.idSeq++}`;
      const file = {
        ...up.meta,
        id,
        size: String(up.size),
        trashed: false,
        createdTime: '2026-12-12T10:01:00.000Z',
        modifiedTime: '2026-12-12T10:01:00.000Z',
        headRevisionId: 'head-1',
        version: '1',
        _bytes: fullBytes,
      };
      state.files.set(id, file);
      up.completed = file;
      recordChange(file);
      return json({ id: file.id }, 201);
    }

    const idMatch = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
    if (idMatch) {
      const id = idMatch[1];
      const file = state.files.get(id);
      if (!file) return json({}, 404);
      if (method === 'PATCH') {
        const patch = JSON.parse(init.body);
        Object.assign(file, patch);
        file.modifiedTime = new Date().toISOString();
        recordChange(file);
        return json({ ...file, _bytes: undefined });
      }
      if (url.searchParams.get('alt') === 'media') {
        state.mediaDownloads.push(id);
        return new Response(file._bytes, { status: 200, headers: { 'Content-Length': String(file._bytes.byteLength) } });
      }
      return json({ ...file, _bytes: undefined });
    }

    throw Error(`Unexpected request: ${method} ${url.pathname}`);
  }

  return { state, request, recordChange };
}

async function connectSession(mock, validateEndpoint = cloudDriveEndpoint) {
  let callbacks;
  const session = createDriveSession({
    supported: () => true,
    online: () => true,
    validateEndpoint,
    load: async () => ({ initTokenClient(cfg) { callbacks = cfg; return { requestAccessToken() {} }; } }),
    request: mock.request,
  });
  session.configure('c0-test.apps.googleusercontent.com');
  await session.prepare();
  session.connect();
  callbacks.callback({ scope: DRIVE_SCOPE, access_token: 'c0-mock-token', expires_in: 3600 });
  await tick();
  return session;
}

test('endpoint allowlist: default driveEndpoint stays strict while cloudDriveEndpoint allows targeted C0 endpoints and blocks DELETE/foreign hosts', () => {
  assert.throws(() => driveEndpoint('https://www.googleapis.com/drive/v3/changes', 'GET'));
  assert.throws(() => driveEndpoint('https://www.googleapis.com/drive/v3/files/abc', 'PATCH'));

  assert.ok(cloudDriveEndpoint('https://www.googleapis.com/drive/v3/files/generateIds?count=2', 'GET'));
  assert.ok(cloudDriveEndpoint('https://www.googleapis.com/drive/v3/changes/startPageToken', 'GET'));
  assert.ok(cloudDriveEndpoint('https://www.googleapis.com/drive/v3/changes?pageToken=1', 'GET'));
  assert.ok(cloudDriveEndpoint('https://www.googleapis.com/drive/v3/files/abc123', 'PATCH'));
  assert.ok(cloudDriveEndpoint('https://www.googleapis.com/drive/v3/files/abc123/revisions', 'GET'));
  assert.ok(cloudDriveEndpoint('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=u1', 'PUT'));

  assert.throws(() => cloudDriveEndpoint('https://www.googleapis.com/drive/v3/files/abc123', 'DELETE'));
  assert.throws(() => cloudDriveEndpoint('https://evil.example/drive/v3/files', 'GET'));
  assert.throws(() => cloudDriveEndpoint('http://www.googleapis.com/drive/v3/files', 'GET'));
  assert.throws(() => cloudDriveEndpoint('https://www.googleapis.com/drive/v3/files?access_token=secret', 'GET'));
  assert.throws(() => cloudDriveEndpoint('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable', 'PUT'));
});

test('appProperties budget enforces <= 30 keys and <= 124 UTF-8 bytes per pair with safe Cyrillic truncation', () => {
  const longTitle = 'Очень длинное кириллическое название карточки товара которое точно превышает лимит в сто двадцать четыре байта в UTF-8 кодировке';
  const props = encodeDocRevisionProperties({
    projectId: 'proj-1',
    docId: 'doc-1',
    docType: 'card',
    revId: 'rev-1',
    docSha: 'a'.repeat(64),
    thumbId: 'thumb-1',
    width: 1080,
    height: 1350,
    slideCount: 3,
    createdAt: 1730000000000,
    updatedAt: 1730001000000,
    title: longTitle,
  });
  assert.ok(Object.keys(props).length <= 30);
  assert.equal(props.titleTrunc, '1');
  for (const [k, v] of Object.entries(props)) {
    assert.ok(utf8ByteLength(k) + utf8ByteLength(v) <= 124, `${k} exceeds 124 bytes`);
  }
});

test('full 13-step vertical slice: isolated folder, 6 fixtures, catalog without source download, single-card restore, rev 2, and changes.list', async () => {
  const mock = createMockDriveServer({ pageLimit: 4 });
  const session = await connectSession(mock);
  const store = createCloudDriveStore({ rootName: CLOUD_ROOT_NAME_C0, retryOpts: fastRetry });
  const project = syntheticProject();
  const fixtures = createAllFixtures(project.id);

  try {
    // 1. OAuth connected with zero token exposure in view()
    assert.equal(session.view().status, 'connected');
    assert.ok(!JSON.stringify(session.view()).includes('c0-mock-token'));

    // 2. Isolated experimental folder created separately from ZIP backup folder
    const folders = await session.withDriveOperation(op => store.ensureWorkspaceFolders(op, { projectId: project.id, projectName: project.name }));
    assert.ok(folders.rootId && folders.cardsFolderId && folders.templatesFolderId && folders.thumbsFolderId);
    assert.equal(mock.state.files.get(folders.rootId).name, CLOUD_ROOT_NAME_C0);

    const startToken = await session.withDriveOperation(op => store.getChangesStartToken(op));

    // 3–5. Pack + thumbnail + upload all 6 fixtures
    for (const fx of fixtures) {
      const thumb = await createDocumentThumbnail(fx.doc);
      const packed = await packDocumentPackage({
        doc: fx.doc,
        project,
        fonts: fx.fonts,
        listMarkers: fx.listMarkers,
        shapeCatalog: fx.shapeCatalog,
        preview: thumb,
        revisionId: `rev1-${fx.name}`,
        packageId: `pkg1-${fx.name}`,
      });
      await session.withDriveOperation(op => store.uploadDocumentRevision(op, {
        projectId: project.id,
        projectName: project.name,
        packed,
        thumbnail: thumb,
      }));
    }

    // 6. Catalog browse across multiple pages WITHOUT downloading any .kartodoc media
    const downloadsBeforeCatalog = mock.state.mediaDownloads.length;
    const catalog1 = await session.withDriveOperation(op => store.listProjectCatalog(op, { projectId: project.id }));
    assert.equal(catalog1.entries.length, 6);
    assert.ok(catalog1.pageCount >= 2);
    assert.equal(mock.state.mediaDownloads.length, downloadsBeforeCatalog);

    // 7–11. Select ONLY the non-figma-native card, fetch ONLY its .kartodoc + thumb, verify exact restoration
    const targetFx = fixtures.find(f => f.name === 'non-figma-native');
    const targetEntry = catalog1.entries.find(e => e.docId === targetFx.doc.id);
    const downloadedThumb = await session.withDriveOperation(op => store.downloadThumbnail(op, targetEntry));
    assert.ok(downloadedThumb.ok);

    mock.state.mediaDownloads.length = 0;
    const restored = await session.withDriveOperation(op => store.downloadDocumentPackage(op, targetEntry));
    assert.deepEqual(mock.state.mediaDownloads, [targetEntry.sourceFileId]);
    assert.deepEqual(restored.doc, targetFx.doc);
    assert.deepEqual(restored.dependencies.listMarkers, targetFx.listMarkers);
    assert.equal(restored.dependencies.shapeCatalogEntries.length, 1);

    // 12–13. Save revision 2 and re-read catalog + changes.list
    const mutated = mutateFixtureForRevision2(targetFx, targetFx.doc.updatedAt + 5000);
    const thumb2 = await createDocumentThumbnail(mutated.doc);
    const packed2 = await packDocumentPackage({
      doc: mutated.doc,
      project,
      fonts: mutated.fonts,
      listMarkers: mutated.listMarkers,
      shapeCatalog: mutated.shapeCatalog,
      preview: thumb2,
      revisionId: 'rev2-non-figma',
      parentRevisionId: targetEntry.revisionId,
      packageId: 'pkg2-non-figma',
    });
    await session.withDriveOperation(op => store.uploadDocumentRevision(op, {
      projectId: project.id,
      projectName: project.name,
      packed: packed2,
      thumbnail: thumb2,
    }));

    const catalog2 = await session.withDriveOperation(op => store.listProjectCatalog(op, { projectId: project.id }));
    const updated = catalog2.entries.find(e => e.docId === targetFx.doc.id);
    assert.equal(updated.revisionId, 'rev2-non-figma');
    assert.equal(updated.parentRevisionId, targetEntry.revisionId);
    assert.equal(updated.conflict, false);
    assert.equal(updated.revisionCount, 2);

    const delta = await session.withDriveOperation(op => store.listCatalogChanges(op, startToken));
    assert.ok(delta.changes.some(c => c.file?.appProperties?.revId === 'rev2-non-figma'));
  } finally {
    session.disconnect();
  }
});

test('two-device / two-profile sync, manual folder rename resilience, and concurrent branch conflict detection', async () => {
  const mock = createMockDriveServer();
  const project = syntheticProject();
  const fx = createAllFixtures(project.id)[0];

  // Device A uploads rev1
  const sessionA = await connectSession(mock);
  const sessionB = await connectSession(mock);
  try {
  const storeA = createCloudDriveStore({ retryOpts: fastRetry });
  const thumb1 = await createDocumentThumbnail(fx.doc);
  const packed1 = await packDocumentPackage({ doc: fx.doc, project, preview: thumb1, revisionId: 'rev1', packageId: 'pkg1' });
  const up1 = await sessionA.withDriveOperation(op => storeA.uploadDocumentRevision(op, {
    projectId: project.id, projectName: project.name, packed: packed1, thumbnail: thumb1,
  }));

  // Simulate user renaming project folder and file in Google Drive web UI
  const projectFolder = mock.state.files.get(up1.folders.projectFolderId);
  projectFolder.name = 'Переименованная вручную папка';
  up1.packageFile.name = 'Переименованный вручную файл.kartodoc';
  mock.state.files.get(up1.packageFile.id).name = 'Переименованный вручную файл.kartodoc';

  // Device B (clean session & clean store) discovers renamed project via appProperties
  const storeB = createCloudDriveStore({ retryOpts: fastRetry });
  const catB = await sessionB.withDriveOperation(op => storeB.listProjectCatalog(op, { projectId: project.id }));
  assert.equal(catB.entries.length, 1);
  assert.equal(catB.entries[0].revisionId, 'rev1');

  // Concurrent offline edits on Device A and Device B from parent rev1
  const fxA = mutateFixtureForRevision2(fx, fx.doc.updatedAt + 1000);
  const fxB = mutateFixtureForRevision2(fx, fx.doc.updatedAt + 2000);
  fxB.doc.title = 'Правка с устройства B';

  const packedA = await packDocumentPackage({ doc: fxA.doc, project, revisionId: 'rev2-a', parentRevisionId: 'rev1', packageId: 'pkg-2a' });
  const packedB = await packDocumentPackage({ doc: fxB.doc, project, revisionId: 'rev2-b', parentRevisionId: 'rev1', packageId: 'pkg-2b' });

  await sessionA.withDriveOperation(op => storeA.uploadDocumentRevision(op, { projectId: project.id, projectName: project.name, packed: packedA }));
  await sessionB.withDriveOperation(op => storeB.uploadDocumentRevision(op, { projectId: project.id, projectName: project.name, packed: packedB }));

  const catConflict = await sessionB.withDriveOperation(op => storeB.listProjectCatalog(op, { projectId: project.id }));
  assert.equal(catConflict.entries[0].conflict, true);
  assert.deepEqual(catConflict.entries[0].heads.map(h => h.revId).sort(), ['rev2-a', 'rev2-b']);

  // Non-destructive merge resolution pointing to both parentRev and mergedRev resolves conflict
  const merged = await packDocumentPackage({ doc: fxB.doc, project, revisionId: 'rev3-merged', parentRevisionId: 'rev2-b', packageId: 'pkg-3' });
  const resolvedList = resolveDocumentRevisions([
    ...mock.state.files.values(),
    {
      id: 'drv-merged',
      name: 'merged.kartodoc',
      size: String(merged.bytes.length),
      trashed: false,
      appProperties: encodeDocRevisionProperties({
        projectId: project.id, docId: fx.doc.id, docType: 'card', revId: 'rev3-merged', parentRev: 'rev2-b', mergedRev: 'rev2-a',
        docSha: merged.sha256, width: 1080, height: 1350, slideCount: 1, createdAt: fx.doc.createdAt, updatedAt: Date.now(), title: fxB.doc.title,
      }),
    },
  ], { projectId: project.id });
  assert.equal(resolvedList.entries[0].conflict, false);
  assert.equal(resolvedList.entries[0].revisionId, 'rev3-merged');
  } finally {
    sessionA.disconnect();
    sessionB.disconnect();
  }
});

test('resumable upload handles multi-chunk (>8 MiB) interruption, 409 pre-generated ID idempotency, 429/503 retry, 401/403 errors, and stream corruption', async () => {
  // 1. Multi-chunk 9 MiB resumable upload with mid-stream drop + probe
  let droppedOnce = false;
  let probes = 0;
  const mock = createMockDriveServer({
    intercept: ({ method, headers, state }) => {
      if (method === 'PUT') {
        const range = headers.get('Content-Range');
        if (range.startsWith('bytes */')) { probes++; return undefined; }
        const up = [...state.pendingUploads.values()][0];
        if (!droppedOnce && up?.accepted === CHUNK_BYTES) {
          droppedOnce = true;
          up.accepted += 128 * 1024;
          up.chunks.push(new Uint8Array(128 * 1024));
          throw Error('network drop');
        }
      }
    },
  });
  const session = await connectSession(mock);
  let errSession;
  try {
    const bigBytes = new Uint8Array(9 * 1024 * 1024);
    bigBytes[0] = 0x50;
    bigBytes[bigBytes.length - 1] = 0x4b;

    const uploaded = await session.withDriveOperation(op => resumableUpload(op, {
      bytes: bigBytes,
      contentType: 'application/octet-stream',
      metadata: { name: 'big.kartodoc', appProperties: { revId: 'r-big' } },
      retryOpts: fastRetry,
    }));
    assert.equal(Number(uploaded.size), bigBytes.length);
    assert.equal(probes, 1);

    // 2. Idempotent 409 recovery with pre-generated Drive ID
    const idem = await session.withDriveOperation(op => resumableUpload(op, {
      bytes: bigBytes,
      contentType: 'application/octet-stream',
      metadata: { id: uploaded.id, name: 'big.kartodoc', appProperties: { revId: 'r-big' } },
      retryOpts: fastRetry,
    }));
    assert.equal(idem.id, uploaded.id);

    // 3. 429 transient rate limit retries and succeeds; 403 storageQuotaExceeded fails fast; 401 expires session
    let rateAttempts = 0;
    const errMock = createMockDriveServer({
      intercept: ({ url, method }) => {
        if (url.pathname === '/drive/v3/changes/startPageToken') {
          rateAttempts++;
          if (rateAttempts === 1) return json({}, 429, { 'Retry-After': '0' });
          return json({ startPageToken: '42' });
        }
        if (url.pathname === '/drive/v3/files' && method === 'POST') {
          return json({ error: { errors: [{ reason: 'storageQuotaExceeded' }] } }, 403);
        }
        if (url.pathname === '/drive/v3/files/bad-auth') {
          return json({}, 401);
        }
      },
    });
    errSession = await connectSession(errMock);
    const errStore = createCloudDriveStore({ retryOpts: fastRetry });
    assert.equal(await errSession.withDriveOperation(op => errStore.getChangesStartToken(op)), '42');
    assert.equal(rateAttempts, 2);

    await assert.rejects(
      errSession.withDriveOperation(op => errStore.ensureWorkspaceFolders(op, { projectId: 'p1', projectName: 'P1' })),
      { code: 'storage_quota' }
    );

    // Corrupted download SHA-256 rejected
    const badShaEntry = {
      docId: 'c0-doc-single-card',
      revisionId: 'r-big',
      sourceFileId: uploaded.id,
      sourceSizeBytes: bigBytes.length,
      sourceSha256: '0'.repeat(64),
    };
    await assert.rejects(session.withDriveOperation(op => errStore.downloadDocumentPackage(op, badShaEntry)), /SHA-256/);

    // Truncated stream rejected before restore
    const truncMock = createMockDriveServer({
      intercept: ({ url }) => url.searchParams.get('alt') === 'media'
        ? new Response(new Uint8Array(10), { status: 200 })
        : undefined,
    });
    const truncSession = await connectSession(truncMock);
    try {
      await assert.rejects(
        truncSession.withDriveOperation(op => errStore.downloadDocumentPackage(op, {
          docId: 'c0-doc-single-card',
          revisionId: 'r-big',
          sourceFileId: 'any-id',
          sourceSizeBytes: 100,
          sourceSha256: 'a'.repeat(64),
        })),
        /не полностью/
      );
    } finally {
      truncSession.disconnect();
    }

    // Trashed remote file is excluded cleanly from catalog
    const trashedMock = createMockDriveServer();
    trashedMock.state.files.set('trashed-rev', {
      id: 'trashed-rev',
      name: 'deleted.kartodoc',
      size: '100',
      trashed: true,
      appProperties: encodeDocRevisionProperties({
        projectId: 'p-trash', docId: 'd-trash', docType: 'card', revId: 'r1',
        docSha: 'b'.repeat(64), width: 100, height: 100, slideCount: 1, title: 'Deleted',
      }),
    });
    const trashSession = await connectSession(trashedMock);
    try {
      const cat = await trashSession.withDriveOperation(op => errStore.listProjectCatalog(op, { projectId: 'p-trash' }));
      assert.equal(cat.entries.length, 0);
    } finally {
      trashSession.disconnect();
    }

    // 401 expires session cleanly and aborts in-flight operation
    await assert.rejects(
      errSession.withDriveOperation(op => op.request('https://www.googleapis.com/drive/v3/files/bad-auth')),
      /прервана|истёк/
    );
    assert.equal(errSession.view().status, 'expired');
  } finally {
    session.disconnect();
    errSession?.disconnect();
  }
});

test('harness server defaults to port 4191 (avoiding Firefox ManageSieve 4190) and honors C0_PORT', () => {
  assert.equal(DEFAULT_C0_PORT, 4191);
  assert.equal(resolveC0Port({}), 4191);
  assert.equal(resolveC0Port({ C0_PORT: '' }), 4191);
  assert.equal(resolveC0Port({ C0_PORT: '4299' }), 4299);
  assert.throws(() => resolveC0Port({ C0_PORT: '0' }), /Некорректный порт/);
  assert.throws(() => resolveC0Port({ C0_PORT: 'abc' }), /Некорректный порт/);
});

test('harness guard blocks parallel runs and prevents duplicate full-scenario initialization in non-empty projects', async () => {
  const states = [];
  const ctrl = createHarnessController({ onStateChange: s => states.push(s) });
  let releaseFirst;
  const firstRun = ctrl.runExclusive('Сценарий 1', () => new Promise(resolve => { releaseFirst = resolve; }));
  assert.equal(ctrl.view().busy, true);
  assert.equal(ctrl.view().activeOperation, 'Сценарий 1');

  await assert.rejects(
    ctrl.runExclusive('Повторный запуск', async () => {}),
    { code: 'harness_busy' }
  );

  releaseFirst('ok');
  assert.equal(await firstRun, 'ok');
  assert.equal(ctrl.view().busy, false);
  assert.equal(states.some(s => s.busy === true), true);
  assert.equal(states.at(-1).busy, false);

  // Empty project passes preflight
  assert.doesNotThrow(() => assertProjectEmptyForFullScenario({ entries: [], revisionCount: 0 }, 'c0-fresh'));

  // Non-empty project on mock Drive blocks re-initialization without uploading or deleting anything
  const mock = createMockDriveServer();
  const session = await connectSession(mock);
  const store = createCloudDriveStore({ retryOpts: fastRetry });
  const project = syntheticProject();
  const fx = createAllFixtures(project.id)[0];
  try {
    const thumb = await createDocumentThumbnail(fx.doc);
    const packed = await packDocumentPackage({ doc: fx.doc, project, preview: thumb, revisionId: 'rev-init', packageId: 'pkg-init' });
    await session.withDriveOperation(op => store.uploadDocumentRevision(op, {
      projectId: project.id, projectName: project.name, packed, thumbnail: thumb,
    }));

    const filesBefore = mock.state.files.size;
    const uploadsBefore = mock.state.uploadSeq;
    const existing = await session.withDriveOperation(op => store.listProjectCatalog(op, { projectId: project.id }));
    assert.throws(
      () => assertProjectEmptyForFullScenario(existing, project.id),
      err => err.code === 'project_not_empty' && /Прочитай существующий каталог/.test(err.message) && /новый ID/.test(err.message)
    );
    assert.equal(mock.state.files.size, filesBefore);
    assert.equal(mock.state.uploadSeq, uploadsBefore);
  } finally {
    session.disconnect();
  }
});
