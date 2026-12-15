import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { resolveHeads } from './catalog.mjs';
import { reserveRevision, saveRevision } from './documents.mjs';
import { detachLinkedLocal, signature } from './linked-local.mjs';

const docsStore = 'docs';
const cloudStore = 'cloud_docs';
const userError = (message, extra = {}) => Object.assign(Error(message), { userMessage: true, ...extra });

function acquireLock(locks, key) {
  if (!locks) throw userError('Для безопасного разрешения конфликта нужна поддержка Web Locks.');
  return new Promise((resolve, reject) => {
    const held = locks.request('karto-drive:' + JSON.stringify(key), { ifAvailable: true }, lock => {
      if (!lock) {
        reject(userError('Документ сейчас открыт или отправляется в другой вкладке. Закрой его или дождись завершения отправки.'));
        return;
      }
      return new Promise(release => resolve(() => { release(); return held; }));
    }).catch(reject);
  });
}

function sameIds(a, b) {
  const left = [...(a || [])].sort();
  const right = [...(b || [])].sort();
  return left.length === right.length && left.every((id, i) => id === right[i]);
}

function cleanBaseRow(row) {
  if (!row) return null;
  const { work, ...clean } = row;
  return clean;
}

export async function collectConflictVersions({
  db,
  scope,
  library,
  row,
  localDoc = null,
  projectName = '',
  refreshRemote = false,
}) {
  const { clientId, accountId } = scope;
  const { projectId, docId } = row;
  const keyPrefix = [clientId, accountId, projectId];
  const readCloud = (tag) => runStoreRequest(db, cloudStore, 'readonly', s => s.get([...keyPrefix, [tag], docId]));

  let catalogRows;
  let docEpoch = '';
  let projectRetired = false;
  if (refreshRemote && library.connected()) {
    const res = await library.listDocuments(projectId);
    catalogRows = res.rows.filter(r => r.docId === docId);
    docEpoch = res.epochs.get(docId) || '';
    projectRetired = !!res.retired;
  } else {
    catalogRows = (await library.readCatalog(projectId)).filter(r => r.docId === docId);
  }

  resolveHeads(catalogRows);
  const [stateRec, draftRec, liveLocal] = await Promise.all([
    readCloud('state'),
    readCloud('draft'),
    localDoc ? Promise.resolve(localDoc) : runStoreRequest(db, docsStore, 'readonly', s => s.get(docId)),
  ]);
  const workState = stateRec?.value || null;
  const draft = draftRec?.value || null;
  const activeVersions = catalogRows.filter(r => !r.deleted && !r.missingRemote);
  const heads = activeVersions
    .filter(r => r.head)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.revisionId.localeCompare(b.revisionId));
  const remoteDeleted = catalogRows.length > 0 && activeVersions.length === 0;
  if (!docEpoch) docEpoch = workState?.epoch || catalogRows.find(r => r.epoch)?.epoch || '';

  const versions = [];
  let hasLocalEdits = false;
  let deviceDoc = null;
  let deviceDependencies = null;

  if (liveLocal && liveLocal.projectId === projectId) {
    deviceDoc = liveLocal;
    hasLocalEdits = !workState?.linked || !!workState?.dirty || !!workState?.pending || signature(liveLocal) !== workState?.digest;
    versions.push({
      id: 'local',
      source: 'device',
      originLabel: 'На этом устройстве',
      subtitle: remoteDeleted
        ? 'Сохранено на устройстве (удалено в облаке)'
        : hasLocalEdits ? 'Есть несинхронизированные изменения' : 'Копия на устройстве',
      title: liveLocal.title || 'Без названия',
      updatedAt: liveLocal.updatedAt,
      createdAt: liveLocal.createdAt,
      width: liveLocal.width,
      height: liveLocal.height,
      slideCount: liveLocal.slides?.length || 1,
      docType: liveLocal.type,
      doc: liveLocal,
      dependencies: null,
      baseRevisionId: workState?.base?.revisionId || null,
      hasLocalEdits,
      isLinked: !!workState?.linked,
    });
  } else if (draft?.doc && draft.doc.id === docId && draft.doc.projectId === projectId) {
    deviceDoc = draft.doc;
    deviceDependencies = draft.dependencies || null;
    hasLocalEdits = true;
    versions.push({
      id: 'local',
      source: 'device',
      originLabel: 'На этом устройстве',
      subtitle: remoteDeleted ? 'Неотправленные изменения (удалено в облаке)' : 'Неотправленные изменения',
      title: draft.doc.title || 'Без названия',
      updatedAt: draft.doc.updatedAt,
      createdAt: draft.doc.createdAt,
      width: draft.doc.width,
      height: draft.doc.height,
      slideCount: draft.doc.slides?.length || 1,
      docType: draft.doc.type,
      doc: draft.doc,
      dependencies: deviceDependencies,
      baseRevisionId: workState?.base?.revisionId || null,
      hasLocalEdits: true,
      isLinked: false,
    });
  } else if (workState?.base?.revisionId) {
    try {
      const cached = await library.source(projectId, docId, workState.base.revisionId, { cacheOnly: true });
      if (cached && (remoteDeleted || !heads.some(h => h.revisionId === workState.base.revisionId))) {
        deviceDoc = cached.doc;
        deviceDependencies = cached.dependencies;
        versions.push({
          id: 'local',
          source: 'device',
          originLabel: 'На этом устройстве',
          subtitle: workState.pinned ? 'Закреплённая офлайн-копия' : 'Сохранённая копия на устройстве',
          title: cached.doc.title || 'Без названия',
          updatedAt: cached.doc.updatedAt,
          createdAt: cached.doc.createdAt,
          width: cached.doc.width,
          height: cached.doc.height,
          slideCount: cached.doc.slides?.length || 1,
          docType: cached.doc.type,
          doc: cached.doc,
          dependencies: cached.dependencies,
          baseRevisionId: workState.base.revisionId,
          hasLocalEdits: false,
          isLinked: false,
        });
      }
    } catch { /* No valid cached package on device; rely on remote heads. */ }
  }

  for (const [index, head] of heads.entries()) {
    versions.push({
      id: head.revisionId,
      source: 'cloud',
      originLabel: heads.length > 1 ? `Версия в Google Drive · ${index + 1}` : 'В Google Drive',
      subtitle: head.revisionId === workState?.base?.revisionId ? 'Предыдущая общая основа' : 'Сохранено в облаке',
      title: (head.title || 'Без названия') + (head.titleTruncated ? '…' : ''),
      updatedAt: head.updatedAt,
      createdAt: head.createdAt,
      width: head.width,
      height: head.height,
      slideCount: head.slideCount,
      docType: head.docType,
      row: head,
    });
  }

  const conflictKind = remoteDeleted
    ? 'deleted'
    : activeVersions.some(r => r.duplicate || r.cycle || r.missingParent)
      ? 'integrity'
      : (liveLocal && heads.length > 0 && !workState?.linked)
        ? 'unlinked'
        : 'branches';

  return {
    conflictKind,
    projectId,
    docId,
    projectName,
    title: deviceDoc?.title || heads[0]?.title || row.title || 'Без названия',
    versions,
    expectedHeadIds: heads.map(h => h.revisionId),
    remoteDeleted,
    projectRetired,
    docEpoch,
    hasLocalEdits,
    isLinked: !!workState?.linked,
  };
}

export async function resolveConflict({
  db,
  scope,
  library,
  remote,
  check,
  limits,
  verifyImage,
  locks = globalThis.navigator?.locks,
  projectId,
  docId,
  strategy,
  primaryVersionId = null,
  expectedHeadIds = [],
  packDoc,
  applyLocalDoc,
  createIndependentCopy,
  withOpenLock = null,
  signal,
}) {
  const { clientId, accountId } = scope;
  const keyPrefix = [clientId, accountId, projectId];

  const runInsideLock = async () => {
    check();
    signal?.throwIfAborted();
    const readCloud = tag => runStoreRequest(db, cloudStore, 'readonly', s => s.get([...keyPrefix, [tag], docId]), signal);
    const [stateRec, draftRec, liveLocal] = await Promise.all([
      readCloud('state'),
      readCloud('draft'),
      runStoreRequest(db, docsStore, 'readonly', s => s.get(docId), signal),
    ]);
    const workState = stateRec?.value || null;
    const draft = draftRec?.value || null;
    const isLinked = !!workState?.linked || (!!liveLocal && !draft);

    let deviceDoc = null;
    let deviceDependencies = null;
    let hasLocalEdits = false;
    if (liveLocal && liveLocal.projectId === projectId) {
      deviceDoc = liveLocal;
      hasLocalEdits = !workState?.linked || !!workState?.dirty || !!workState?.pending || signature(liveLocal) !== workState?.digest;
    } else if (draft?.doc && draft.doc.id === docId && draft.doc.projectId === projectId) {
      deviceDoc = draft.doc;
      deviceDependencies = draft.dependencies || null;
      hasLocalEdits = true;
    } else if (workState?.base?.revisionId) {
      try {
        const cached = await library.source(projectId, docId, workState.base.revisionId, { cacheOnly: true, cancel: signal });
        deviceDoc = cached.doc;
        deviceDependencies = cached.dependencies;
      } catch {}
    }

    if (strategy === 'keep-device-only') {
      if (!deviceDoc) throw userError('На устройстве нет локальной копии для сохранения.');
      let epoch = workState?.epoch || '';
      if (library.connected()) {
        try {
          const current = await library.listDocuments(projectId, signal);
          epoch = current.epochs.get(docId) || epoch;
        } catch {}
      }
      if (!liveLocal && applyLocalDoc) {
        await runStoreRequest(db, cloudStore, 'readwrite', s => s.delete([...keyPrefix, ['local'], docId]), signal);
        const deps = {
          fonts: deviceDependencies?.fonts || [],
          shapeCatalogEntries: deviceDependencies?.shapeCatalogEntries || [],
          listMarkers: deviceDependencies?.listMarkers || [],
        };
        await applyLocalDoc({ doc: deviceDoc, dependencies: deps, warnings: [] }, null, {
          forceReplace: true,
          detachOnly: true,
        });
      }
      await detachLinkedLocal(db, scope, projectId, docId, epoch, signal);
      return { strategy, projectId, docId, detached: true, doc: deviceDoc };
    }

    if (!library.connected()) throw userError('Для разрешения конфликта с облаком нужен интернет и подключение Google Drive.');

    const { rows: liveRows, invalid, epochs, retired } = await library.listDocuments(projectId, signal);
    if (invalid) throw userError('В каталоге Google Drive есть повреждённые записи. Проверь проект перед разрешением.');
    if (retired) throw userError('Проект удалён из Google Drive. Можно оставить документ только на устройстве.');

    const docRows = liveRows.filter(r => r.docId === docId);
    const activeRows = docRows.filter(r => !r.deleted && !r.missingRemote);
    const liveHeads = activeRows.filter(r => r.head);
    const docEpoch = epochs.get(docId) || workState?.epoch || '';

    if (!sameIds(liveHeads.map(h => h.revisionId), expectedHeadIds)) {
      throw userError('В Google Drive появилась новая версия, пока окно было открыто. Проверь обновлённый список версий.', { staleConflict: true });
    }

    const project = (await library.listProjects(signal)).find(p => p.projectId === projectId) ||
      (liveLocal ? await library.ensureLocalProject(projectId) : null);
    if (!project || project.ambiguous || project.missingRemote || !['cards-dir', 'templates-dir', 'thumbs-dir'].every(k => project.dirs[k])) {
      throw userError('Не удалось определить папки проекта в Google Drive.');
    }

    const uploadPacked = async packed => {
      const allocation = await remote(op => reserveRevision(op, !!packed.manifest.previewPath, packed.extraPreviews?.length), signal);
      const folderId = project.dirs[packed.manifest.docType === 'template' ? 'templates-dir' : 'cards-dir'];
      const { entry } = await remote(op => saveRevision(op, packed, {
        folderId,
        thumbnailFolderId: project.dirs['thumbs-dir'],
        allocation,
        limits,
        epoch: docEpoch,
      }), signal);
      return { entry, packed };
    };

    const verifySingleHead = async expectedEntry => {
      const checkCatalog = await library.listDocuments(projectId, signal);
      const docLive = checkCatalog.rows.filter(r => r.docId === docId && !r.deleted && !r.missingRemote);
      const headsAfter = docLive.filter(r => r.head);
      if (checkCatalog.invalid || headsAfter.length !== 1 || headsAfter[0].revisionId !== expectedEntry.revisionId) {
        throw userError('Во время сохранения в Google Drive появилась ещё одна версия. Повтори разрешение конфликта.', { staleConflict: true });
      }
      return headsAfter[0];
    };

    const commitLinkedState = async (entry, currentDoc) => {
      const cleanBase = cleanBaseRow(entry);
      const digest = signature(currentDoc);
      let nextState;
      await runStoreTransaction(db, [cloudStore], 'readwrite', access => {
        const table = access(cloudStore);
        const req = table.get([...keyPrefix, ['state'], docId]);
        req.onsuccess = () => {
          const old = req.result?.value;
          table.delete([...keyPrefix, ['draft'], docId]);
          table.delete([...keyPrefix, ['outbox'], docId]);
          table.delete([...keyPrefix, ['local'], docId]);
          nextState = {
            ...(old || {}),
            base: cleanBase,
            linked: true,
            dirty: false,
            pending: null,
            conflict: false,
            error: false,
            summary: null,
            epoch: cleanBase.epoch || docEpoch || '',
            generation: (old?.generation || 0) + 1,
            digest,
            lastAccessedAt: Date.now(),
          };
          table.put({ clientId, accountId, projectId, docId: ['state'], revisionId: docId, value: nextState });
        };
      });
      return nextState;
    };

    const commitWorkingCopyState = async (entry, packedBytes, packedSha) => {
      const cleanBase = cleanBaseRow(entry);
      let nextState;
      await runStoreTransaction(db, [cloudStore], 'readwrite', access => {
        const table = access(cloudStore);
        const req = table.get([...keyPrefix, ['state'], docId]);
        req.onsuccess = () => {
          const old = req.result?.value;
          table.delete([...keyPrefix, ['draft'], docId]);
          table.delete([...keyPrefix, ['outbox'], docId]);
          const lastAccessedAt = Date.now();
          if (packedBytes) {
            table.put({
              clientId, accountId, projectId, docId,
              revisionId: cleanBase.revisionId,
              verified: true,
              sha256: packedSha,
              bytes: packedBytes,
              byteLength: packedBytes.length,
              lastAccessedAt,
            });
          }
          nextState = {
            generation: 0,
            ...(old || {}),
            base: cleanBase,
            linked: false,
            dirty: false,
            pending: null,
            conflict: false,
            error: false,
            summary: null,
            lastAccessedAt,
          };
          table.put({ clientId, accountId, projectId, docId: ['state'], revisionId: docId, value: nextState });
        };
      });
      return nextState;
    };

    const resolveWithLocal = async () => {
      if (!deviceDoc) throw userError('Локальная версия документа недоступна.');
      const baseId = workState?.base?.revisionId;
      const parentRev = baseId && activeRows.some(r => r.revisionId === baseId) ? baseId : (liveHeads[0]?.revisionId || null);
      const mergedIds = liveHeads.map(h => h.revisionId).filter(id => id !== parentRev);
      const packed = await packDoc(
        { doc: deviceDoc, dependencies: deviceDependencies },
        parentRev,
        mergedIds,
      );
      const { entry } = await uploadPacked(packed);
      const head = await verifySingleHead(entry);
      if (isLinked) await commitLinkedState(head, deviceDoc);
      else await commitWorkingCopyState(head, packed.bytes, packed.sha256);
      return { strategy, projectId, docId, head, doc: deviceDoc, replacedLocal: false };
    };

    const resolveWithCloud = async (chosenId, { preserveUnsentLocal = true } = {}) => {
      const chosenHead = liveHeads.find(h => h.revisionId === chosenId) || liveHeads[0];
      if (!chosenHead) throw userError('Выбранная облачная версия не найдена в Google Drive.');
      const decoded = await library.source(projectId, docId, chosenHead.revisionId, { cancel: signal });

      let preservedEntry = null;
      if (preserveUnsentLocal && hasLocalEdits && deviceDoc) {
        const baseId = workState?.base?.revisionId;
        const parentRev = baseId && activeRows.some(r => r.revisionId === baseId) ? baseId : null;
        const preservedPacked = await packDoc({ doc: deviceDoc, dependencies: deviceDependencies }, parentRev, []);
        preservedEntry = (await uploadPacked(preservedPacked)).entry;
      }

      const mergedIds = [
        ...liveHeads.filter(h => h.revisionId !== chosenHead.revisionId).map(h => h.revisionId),
        ...(preservedEntry ? [preservedEntry.revisionId] : []),
      ];

      let finalHead = chosenHead;
      let finalPacked = null;
      if (mergedIds.length > 0) {
        const packedResolution = await packDoc(
          { doc: decoded.doc, dependencies: decoded.dependencies },
          chosenHead.revisionId,
          mergedIds,
        );
        const { entry } = await uploadPacked(packedResolution);
        finalHead = await verifySingleHead(entry);
        finalPacked = packedResolution;
      } else {
        finalHead = await verifySingleHead(chosenHead);
      }

      if (isLinked) {
        await applyLocalDoc(decoded, finalHead, { forceReplace: true });
      } else {
        await commitWorkingCopyState(
          finalHead,
          finalPacked ? finalPacked.bytes : decoded.bytes,
          finalPacked ? finalPacked.sha256 : decoded.packageSha256,
        );
      }
      return {
        strategy,
        projectId,
        docId,
        head: finalHead,
        decoded,
        doc: decoded.doc,
        preservedRevisionId: preservedEntry?.revisionId || null,
        replacedLocal: true,
      };
    };

    if (strategy === 'reupload-after-delete') {
      if (liveHeads.length) throw userError('В Google Drive уже есть активные версии документа. Обнови список версий.', { staleConflict: true });
      if (!deviceDoc) throw userError('На устройстве нет копии для повторной отправки.');
      const packed = await packDoc({ doc: deviceDoc, dependencies: deviceDependencies }, null, []);
      const { entry } = await uploadPacked(packed);
      const head = await verifySingleHead(entry);
      if (isLinked) await commitLinkedState(head, deviceDoc);
      else await commitWorkingCopyState(head, packed.bytes, packed.sha256);
      return { strategy, projectId, docId, head, doc: deviceDoc, replacedLocal: false };
    }

    if (strategy === 'keep-local') {
      return resolveWithLocal();
    }

    if (strategy === 'keep-cloud') {
      return resolveWithCloud(primaryVersionId, { preserveUnsentLocal: true });
    }

    if (strategy === 'keep-both') {
      const primary = primaryVersionId || (deviceDoc ? 'local' : liveHeads[0]?.revisionId);
      const secondaries = [];
      if (primary !== 'local' && deviceDoc && (hasLocalEdits || (liveLocal && !workState?.linked))) {
        secondaries.push({
          source: 'device',
          title: (deviceDoc.title || 'Без названия') + ' (копия с устройства)',
          doc: deviceDoc,
          dependencies: deviceDependencies,
        });
      }
      let cloudIdx = 1;
      for (const h of liveHeads) {
        if (h.revisionId === primary) continue;
        const decoded = await library.source(projectId, docId, h.revisionId, { cancel: signal });
        const suffix = liveHeads.length > 2 ? ` (версия из облака ${cloudIdx++})` : ' (версия из облака)';
        secondaries.push({
          source: 'cloud',
          title: (decoded.doc.title || 'Без названия') + suffix,
          decoded,
          row: h,
        });
      }

      const createdCopies = [];
      for (const sec of secondaries) {
        if (!createIndependentCopy) throw userError('Не удалось создать копию документа.');
        // Key by the immutable source, not the dialog's current set of heads.
        // Another branch may appear between attempts.
        const source = sec.row ? [sec.row.revisionId,sec.row.sourceSha256] : [signature(sec.doc)];
        const tag = ['resolution',docId,signature(source)];
        const key = [...keyPrefix,tag,''];
        const record = value => ({clientId,accountId,projectId,docId:tag,revisionId:'',value});
        const step = (await runStoreRequest(db,cloudStore,'readonly',s => s.get(key),signal))?.value || {};
        const save = value => runStoreRequest(db,cloudStore,'readwrite',s => s.put(record(value)),signal);
        if (step.entry) {
          const prior = liveRows.find(r => r.sourceFileId === step.entry.sourceFileId &&
            r.sourceSha256 === step.entry.sourceSha256 && !r.deleted && !r.missingRemote);
          if (!prior) throw userError('Не найдена сохранённая копия. Проверь версии в Drive.');
          createdCopies.push(step);
          continue;
        }
        const created = await createIndependentCopy(sec, sec.title, project, signal,{step,record,save});
        await save({entry:created.entry});
        createdCopies.push(created);
      }

      const latest = await library.listDocuments(projectId,signal);
      const copies = new Map(latest.rows.filter(r => !r.deleted && !r.missingRemote).map(r => [r.sourceFileId,r]));
      if (createdCopies.some(({entry}) => copies.get(entry.sourceFileId)?.sourceSha256 !== entry.sourceSha256))
        throw userError('Не найдена сохранённая копия. Проверь версии в Drive.');
      if (latest.invalid || latest.retired || !sameIds(expectedHeadIds,latest.rows
          .filter(r => r.docId === docId && r.head && !r.deleted && !r.missingRemote).map(r => r.revisionId)))
        throw userError('Пока создавались копии, версии изменились. Проверь список.',{staleConflict:true});
      const result = primary === 'local'
        ? await resolveWithLocal()
        : await resolveWithCloud(primary, { preserveUnsentLocal: false });
      return { ...result, createdCopies };
    }

    throw userError('Неизвестный способ разрешения конфликта.');
  };

  if (withOpenLock) return withOpenLock(runInsideLock);
  const unlock = await acquireLock(locks, [clientId, accountId, projectId, docId]);
  try {
    return await runInsideLock();
  } finally {
    await unlock();
  }
}
