import { runStoreRequest, runStoreTransaction } from '../../storage/indexeddb.mjs';
import { resolveHeads } from './catalog.mjs';
import { reserveRevision, saveRevision } from './documents.mjs';
import { applyTitle } from './document-titles.mjs';
import { signature } from './linked-local.mjs';

const docsStore = 'docs';
const cloudStore = 'cloud_docs';
const userError = (message, extra = {}) => Object.assign(Error(message), { userMessage: true, ...extra });

function acquireLock(locks, key) {
  if (!locks) throw userError('Для безопасного восстановления нужна поддержка Web Locks.');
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

function cleanBaseRow(row) {
  if (!row) return null;
  const { work, ...clean } = row;
  return clean;
}

export async function restoreHistoricalVersion({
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
  targetRevisionId,
  expectedHeadId,
  preserveTitle = '',
  preserveHasCustomName,
  saveCurrentFirst = false,
  packDoc,
  packCurrentDoc = null,
  applyLocalDoc,
  applyOpenSession = null,
  flushCurrent = null,
  onStage = () => {},
  withOpenLock = null,
  signal,
}) {
  const { clientId, accountId } = scope;
  const keyPrefix = [clientId, accountId, projectId];
  const journalKey = [...keyPrefix, ['restore', docId], ''];

  const runInsideLock = async () => {
    check();
    signal?.throwIfAborted();
    if (!library.connected()) throw userError('Для восстановления версии нужен интернет и подключение Google Drive.');

    onStage('Получение версии');
    const readCloud = tag => runStoreRequest(db, cloudStore, 'readonly', s => s.get([...keyPrefix, [tag], docId]), signal);
    const [stateRec, draftRec, liveLocal, existingJournalRec] = await Promise.all([
      readCloud('state'),
      readCloud('draft'),
      runStoreRequest(db, docsStore, 'readonly', s => s.get(docId), signal),
      runStoreRequest(db, cloudStore, 'readonly', s => s.get(journalKey), signal),
    ]);

    const workState = stateRec?.value || null;
    const draft = draftRec?.value || null;
    const isLinked = !!workState?.linked || (!!liveLocal && liveLocal.projectId === projectId);
    const hasUnsaved = !!(
      workState?.dirty ||
      workState?.pending ||
      draft ||
      (liveLocal && liveLocal.projectId === projectId && (!workState?.linked || signature(liveLocal) !== workState?.digest))
    );

    const project = (await library.listProjects(signal)).find(p => p.projectId === projectId);
    if (!project || project.ambiguous || project.retired || project.missingRemote ||
        !['cards-dir', 'templates-dir', 'thumbs-dir'].every(k => project.dirs?.[k])) {
      throw userError('Не удалось подтвердить папки проекта в Google Drive.');
    }

    const scan1 = await library.listDocuments(projectId, signal);
    if (scan1.invalid || scan1.retired) throw userError('В каталоге Google Drive есть повреждённые записи или проект удалён.');
    const docRows1 = scan1.rows.filter(r => r.docId === docId);
    const activeRows1 = docRows1.filter(r => !r.deleted && !r.missingRemote);
    resolveHeads(activeRows1);
    const liveHeads1 = activeRows1.filter(r => r.head);
    if (liveHeads1.length !== 1 || activeRows1.some(r => r.conflict || r.duplicate || r.missingParent || r.cycle)) {
      throw userError('Сначала разреши конфликт версий этого документа.', { hasConflict: true });
    }
    let parentHead = liveHeads1[0];
    const targetRow = activeRows1.find(r => r.revisionId === targetRevisionId);
    if (!targetRow || targetRow.duplicate) {
      throw userError('Выбранная историческая версия недоступна или повреждена в Google Drive.');
    }
    const docEpoch = scan1.epochs.get(docId) || targetRow.epoch || '';
    const existingJournal = existingJournalRec?.value;
    const alreadyLanded = existingJournal &&
      existingJournal.targetRevisionId === targetRevisionId &&
      (!expectedHeadId || existingJournal.parentRevisionId === expectedHeadId) &&
      (existingJournal.epoch || '') === docEpoch &&
      (parentHead.revisionId === existingJournal.packed?.manifest?.revisionId ||
        (existingJournal.allocation?.fileId && parentHead.sourceFileId === existingJournal.allocation.fileId))
      ? parentHead
      : null;
    if (expectedHeadId && parentHead.revisionId !== expectedHeadId && !alreadyLanded) {
      throw userError('В Google Drive появилась новая версия. Обнови список и подтверди восстановление ещё раз.', { staleHistory: true });
    }
    if (parentHead.revisionId === targetRevisionId && !alreadyLanded) {
      throw userError('Эта версия уже является актуальной.');
    }

    if (hasUnsaved && !alreadyLanded) {
      if (!saveCurrentFirst) {
        throw userError('Есть несохранённые изменения на устройстве. Сначала сохрани их или создай копию.', { needsUnsavedGuard: true });
      }
      if (flushCurrent) await flushCurrent();
      const [freshStateRec, freshDraftRec, freshLocal] = await Promise.all([
        readCloud('state'),
        readCloud('draft'),
        runStoreRequest(db, docsStore, 'readonly', s => s.get(docId), signal),
      ]);
      const currentWork = freshStateRec?.value || workState;
      const currentDraft = freshDraftRec?.value || draft;
      const currentDoc = isLinked && freshLocal?.projectId === projectId ? freshLocal : currentDraft?.doc;
      if (!currentDoc || !packCurrentDoc) {
        throw userError('Не удалось сохранить текущие несинхронизированные изменения.');
      }
      if (isLinked && !currentWork?.linked) {
        throw userError('Локальная копия не связана с облаком. Разреши конфликт версий перед восстановлением.', { hasConflict: true });
      }
      const prePacked = await packCurrentDoc(
        { doc: currentDoc, dependencies: currentDraft?.dependencies || null },
        parentHead.revisionId,
        [],
      );
      const preAlloc = await remote(op => reserveRevision(op, !!prePacked.manifest.previewPath, prePacked.extraPreviews?.length), signal);
      const preFolderId = project.dirs[prePacked.manifest.docType === 'template' ? 'templates-dir' : 'cards-dir'];
      const { entry: savedCurrentEntry } = await remote(op => saveRevision(op, prePacked, {
        folderId: preFolderId,
        thumbnailFolderId: project.dirs['thumbs-dir'],
        allocation: preAlloc,
        limits,
        epoch: docEpoch,
      }), signal);
      const preVerify = await library.listDocuments(projectId, signal);
      const preLive = preVerify.rows.filter(r => r.docId === docId && !r.deleted && !r.missingRemote);
      resolveHeads(preLive);
      const preHeads = preLive.filter(r => r.head);
      if (preVerify.invalid || preHeads.length !== 1 || preHeads[0].revisionId !== savedCurrentEntry.revisionId) {
        throw userError('Во время сохранения текущих правок появилась конкурирующая версия. Открой разрешение конфликтов.', { hasConflict: true });
      }
      parentHead = preHeads[0];
      await runStoreTransaction(db, [cloudStore], 'readwrite', access => {
        const table = access(cloudStore);
        const req = table.get([...keyPrefix, ['state'], docId]);
        req.onsuccess = () => {
          const old = req.result?.value;
          if (!old) return;
          table.delete([...keyPrefix, ['draft'], docId]);
          table.delete([...keyPrefix, ['outbox'], docId]);
          table.put({
            clientId, accountId, projectId,
            docId: ['state'], revisionId: docId,
            value: {
              ...old,
              base: cleanBaseRow(parentHead),
              dirty: false,
              pending: null,
              conflict: false,
              error: false,
              ...(isLinked && { digest: signature(currentDoc) }),
              lastAccessedAt: Date.now(),
            },
          });
        };
      });
    }

    return library.withHistoryLease(projectId, docId, targetRevisionId, async () => {
      check();
      signal?.throwIfAborted();

      const decoded = await library.historySource(projectId, docId, targetRevisionId, { cancel: signal });
      onStage('Проверка содержимого');
      if (decoded.packageSha256 !== targetRow.sourceSha256 ||
          decoded.manifest.projectId !== projectId ||
          decoded.manifest.docId !== docId ||
          decoded.manifest.revisionId !== targetRevisionId) {
        throw userError('Содержимое исторической версии не прошло проверку целостности.');
      }

      onStage('Подготовка восстановления');
      const restoredDoc = structuredClone(decoded.doc);
      restoredDoc.id = docId;
      restoredDoc.projectId = projectId;
      restoredDoc.type = targetRow.docType;
      restoredDoc.createdAt = Number(parentHead.createdAt || restoredDoc.createdAt || Date.now());
      restoredDoc.updatedAt = Date.now();
      if (preserveTitle) {
        applyTitle(restoredDoc, preserveTitle);
      }
      if (preserveHasCustomName !== undefined && restoredDoc.type === 'card') {
        restoredDoc.hasCustomName = !!preserveHasCustomName;
      }

      const landed = alreadyLanded || (existingJournal &&
          existingJournal.targetRevisionId === targetRevisionId &&
          existingJournal.parentRevisionId === parentHead.revisionId &&
          (existingJournal.epoch || '') === docEpoch
        ? activeRows1.find(r =>
            r.revisionId === existingJournal.packed?.manifest?.revisionId ||
            (existingJournal.allocation?.fileId && r.sourceFileId === existingJournal.allocation.fileId))
        : null);
      if (landed) {
        onStage('Локальное сохранение');
        const restoredDecoded = {
          doc: restoredDoc,
          dependencies: decoded.dependencies,
          warnings: decoded.warnings || [],
          bytes: existingJournal.packed.bytes,
          packageSha256: existingJournal.packed.sha256,
          manifest: existingJournal.packed.manifest,
        };
        await applyRestoredLocally(landed, restoredDecoded, existingJournal.packed);
        onStage('Завершение');
        return { head: landed, doc: restoredDoc, restoredFromRevisionId: targetRevisionId, reused: true };
      }

      let packed, allocation;
      if (existingJournal &&
          existingJournal.targetRevisionId === targetRevisionId &&
          existingJournal.parentRevisionId === parentHead.revisionId &&
          (existingJournal.epoch || '') === docEpoch &&
          existingJournal.packed?.bytes &&
          existingJournal.allocation?.fileId) {
        packed = existingJournal.packed;
        allocation = existingJournal.allocation;
      } else {
        packed = await packDoc(
          { doc: restoredDoc, dependencies: decoded.dependencies },
          parentHead.revisionId,
          [],
          targetRevisionId,
        );
        allocation = await remote(op => reserveRevision(op, !!packed.manifest.previewPath, packed.extraPreviews?.length), signal);
        await runStoreRequest(db, cloudStore, 'readwrite', s => s.put({
          clientId, accountId, projectId,
          docId: ['restore', docId], revisionId: '',
          value: {
            targetRevisionId,
            parentRevisionId: parentHead.revisionId,
            epoch: docEpoch,
            packed,
            allocation,
            createdAt: Date.now(),
          },
        }), signal);
      }

      check();
      signal?.throwIfAborted();
      if (!library.connected()) throw userError('Пропало подключение к Google Drive перед отправкой.');

      onStage('Отправка в Drive');
      const folderId = project.dirs[packed.manifest.docType === 'template' ? 'templates-dir' : 'cards-dir'];
      const { entry } = await remote(op => saveRevision(op, packed, {
        folderId,
        thumbnailFolderId: project.dirs['thumbs-dir'],
        allocation,
        limits,
        epoch: docEpoch,
      }), signal);

      const postScan = await library.listDocuments(projectId, signal);
      const postLive = postScan.rows.filter(r => r.docId === docId && !r.deleted && !r.missingRemote);
      resolveHeads(postLive);
      const headsAfter = postLive.filter(r => r.head);

      if (headsAfter.length > 1) {
        await runStoreTransaction(db, [cloudStore], 'readwrite', access => {
          const table = access(cloudStore);
          table.delete(journalKey);
          const req = table.get([...keyPrefix, ['state'], docId]);
          req.onsuccess = () => {
            if (req.result?.value) {
              table.put({
                ...req.result,
                value: { ...req.result.value, conflict: true },
              });
            }
          };
        });
        throw userError('Во время восстановления на другом устройстве появилась новая версия. Открой разрешение конфликтов — обе версии сохранены.', { hasConflict: true });
      }

      if (postScan.invalid || headsAfter.length !== 1 || headsAfter[0].revisionId !== entry.revisionId) {
        throw userError('Google Drive вернул неопределённое состояние после восстановления. Повтори проверку версий.');
      }

      const newHead = headsAfter[0];
      const restoredDecoded = {
        doc: restoredDoc,
        dependencies: decoded.dependencies,
        warnings: decoded.warnings || [],
        bytes: packed.bytes,
        packageSha256: packed.sha256,
        manifest: packed.manifest,
      };

      onStage('Локальное сохранение');
      await applyRestoredLocally(newHead, restoredDecoded, packed);
      onStage('Завершение');
      return { head: newHead, doc: restoredDoc, restoredFromRevisionId: targetRevisionId };
    }, signal);

    async function applyRestoredLocally(newHead, restoredDecoded, packed) {
      const cleanBase = cleanBaseRow(newHead);
      if (isLinked) {
        await runStoreRequest(db, cloudStore, 'readwrite', s => s.delete(journalKey), signal);
        await applyLocalDoc(restoredDecoded, newHead, { forceReplace: true });
        return;
      }
      await runStoreTransaction(db, [cloudStore], 'readwrite', access => {
        const table = access(cloudStore);
        table.delete(journalKey);
        table.delete([...keyPrefix, ['draft'], docId]);
        table.delete([...keyPrefix, ['outbox'], docId]);
        const lastAccessedAt = Date.now();
        table.put({
          clientId, accountId, projectId, docId,
          revisionId: cleanBase.revisionId,
          verified: true,
          sha256: packed.sha256,
          bytes: packed.bytes,
          byteLength: packed.bytes.length,
          lastAccessedAt,
        });
        const req = table.get([...keyPrefix, ['state'], docId]);
        req.onsuccess = () => {
          const old = req.result?.value;
          table.put({
            clientId, accountId, projectId,
            docId: ['state'], revisionId: docId,
            value: {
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
            },
          });
        };
      });
      if (applyOpenSession) {
        await applyOpenSession({ head: newHead, decoded: restoredDecoded, packed });
      }
    }
  };

  if (withOpenLock) return withOpenLock(runInsideLock);
  const unlock = await acquireLock(locks, [clientId, accountId, projectId, docId]);
  try {
    return await runInsideLock();
  } finally {
    await unlock();
  }
}

export async function copyHistoricalVersion({
  db,
  scope,
  library,
  remote,
  check,
  limits,
  projectId,
  docId,
  targetRevisionId,
  copyTitle,
  autoUpload = true,
  project,
  packDoc,
  createIndependentCopy,
  onStage = () => {},
  signal,
}) {
  const { clientId, accountId } = scope;
  const keyPrefix = [clientId, accountId, projectId];
  const tag = ['history-copy', docId, targetRevisionId, signature([copyTitle])];
  const journalKey = [...keyPrefix, tag, ''];
  const makeRecord = value => ({ clientId, accountId, projectId, docId: tag, revisionId: '', value });

  return library.withHistoryLease(projectId, docId, targetRevisionId, async () => {
    check();
    signal?.throwIfAborted();
    onStage('Получение версии');

    const step = (await runStoreRequest(db, cloudStore, 'readonly', s => s.get(journalKey), signal))?.value || {};
    if (step.entry && library.connected()) {
      const scan = await library.listDocuments(projectId, signal);
      const match = scan.rows.find(r => r.sourceFileId === step.entry.sourceFileId &&
        r.sourceSha256 === step.entry.sourceSha256 && !r.deleted && !r.missingRemote);
      if (match) {
        await runStoreRequest(db, cloudStore, 'readwrite', s => s.delete(journalKey), signal).catch(() => {});
        onStage('Завершение');
        return { doc: step.created?.doc || null, entry: match, local: !!step.created?.local, reused: true };
      }
    }

    const decoded = await library.historySource(projectId, docId, targetRevisionId, {
      cacheOnly: !library.connected(),
      cancel: signal,
    });
    onStage('Проверка содержимого');
    if (decoded.manifest.projectId !== projectId || decoded.manifest.docId !== docId ||
        decoded.manifest.revisionId !== targetRevisionId) {
      throw userError('Содержимое исторической версии не прошло проверку целостности.');
    }

    onStage('Локальное сохранение');
    const sec = {
      source: 'cloud',
      decoded,
      title: copyTitle,
    };
    const saveStep = value => runStoreRequest(db, cloudStore, 'readwrite', s => s.put(makeRecord(value)), signal);

    let created;
    if (step.created?.doc) {
      created = step.created;
    } else {
      created = await createIndependentCopy(sec, copyTitle, project, signal, doc => makeRecord({ created: { doc, local: true } }));
      if (!created.local) {
        await saveStep({ created: { doc: created.doc, local: false } });
      }
    }

    const shouldUpload = library.connected() && (autoUpload || !created.local);
    let entry = null;
    if (shouldUpload) {
      onStage('Отправка в Drive');
      const targetProject = project?.dirs?.['cards-dir']
        ? project
        : (await library.listProjects(signal)).find(p => p.projectId === projectId);
      if (!targetProject || targetProject.ambiguous || targetProject.missingRemote ||
          !['cards-dir', 'templates-dir', 'thumbs-dir'].every(k => targetProject.dirs?.[k])) {
        throw userError('Копия сохранена локально, но папки проекта в Google Drive недоступны.');
      }

      const copyDoc = created.doc;
      const packed = step.packed || await packDoc(
        { doc: copyDoc, dependencies: decoded.dependencies },
        null,
        [],
      );
      const allocation = step.allocation || await remote(
        op => reserveRevision(op, !!packed.manifest.previewPath, packed.extraPreviews?.length),
        signal,
      );
      if (!step.allocation) {
        await saveStep({ created: { doc: copyDoc, local: created.local }, packed, allocation });
      }
      const folderId = targetProject.dirs[packed.manifest.docType === 'template' ? 'templates-dir' : 'cards-dir'];
      const uploaded = await remote(op => saveRevision(op, packed, {
        folderId,
        thumbnailFolderId: targetProject.dirs['thumbs-dir'],
        allocation,
        limits,
      }), signal);
      entry = uploaded.entry;

      const cleanBase = cleanBaseRow(entry);
      await runStoreTransaction(db, [cloudStore, 'cloud_catalog'], 'readwrite', access => {
        access(cloudStore).delete(journalKey);
        if (created.local) {
          access(cloudStore).put({
            clientId, accountId, projectId,
            docId: ['state'], revisionId: copyDoc.id,
            value: {
              base: cleanBase,
              linked: true,
              dirty: false,
              pending: null,
              conflict: false,
              error: false,
              generation: 1,
              digest: signature(copyDoc),
              lastAccessedAt: Date.now(),
            },
          });
        }
        access('cloud_catalog').put({
          ...entry, clientId, accountId, scannedAt: Date.now(), head: true,
        });
      });
    } else {
      await runStoreRequest(db, cloudStore, 'readwrite', s => s.delete(journalKey), signal).catch(() => {});
    }

    onStage('Завершение');
    return { doc: created.doc, entry, local: !!created.local };
  }, signal);
}
