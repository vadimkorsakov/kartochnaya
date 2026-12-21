import { runStoreTransaction } from '../../storage/indexeddb.mjs';
import { existingCloudStores, inspectCloudStores, WORKSPACE_PREF_KEY } from '../../backup/cloud-safety.mjs';
import { keyFor } from './unified-model.mjs';

const encode = value => {
  try { return JSON.stringify(value); } catch { return String(value); }
};

function readWorkspacePref(storage) {
  try {
    const raw = storage?.getItem?.(WORKSPACE_PREF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.clientId && parsed.accountId) return parsed;
  } catch {}
  return null;
}

function formatDestinationLabel(id, manager) {
  if (id === 'yandex') return 'Яндекс Диск';
  if (typeof id === 'string' && id.startsWith('google:')) {
    const accId = id.slice(7);
    const acc = manager?.get?.(accId);
    return acc?.name ? `Google Drive · ${acc.name}` : 'Google Drive (другой аккаунт)';
  }
  return String(id);
}

function formatAccountLabel(clientId, accountId, manager) {
  const acc = manager?.get?.(accountId);
  if (acc?.name) return acc.name;
  return `Аккаунт ${String(accountId).slice(0, 8)}…`;
}

async function readLocalIds(db, host) {
  if (host?.projectList && host?.localDocs && host?.fonts) {
    const projects = host.projectList() || [];
    const docs = host.localDocs() || [];
    const fonts = host.fonts() || [];
    return {
      projectIds: new Set(projects.map(p => p.id)),
      projectResourceIds: new Map(projects.map(p => [p.id, new Set((p.resources || []).map(r => r.id))])),
      docKeys: new Set(docs.map(d => keyFor(d.projectId, d.id))),
      docIds: new Set(docs.map(d => d.id)),
      fontIds: new Set(fonts.map(f => f.id)),
      fontSigs: new Set(fonts.map(f => f.signature).filter(Boolean)),
    };
  }
  const projectIds = new Set();
  const projectResourceIds = new Map();
  const docKeys = new Set();
  const docIds = new Set();
  const fontIds = new Set();
  const fontSigs = new Set();
  if (!db) return { projectIds, projectResourceIds, docKeys, docIds, fontIds, fontSigs };
  // Read individual stores separately so we never trigger the 4-store snapshot
  // transaction predicate used by callers and tests.
  await runStoreTransaction(db, ['projects'], 'readonly', store => {
    const req = store('projects').getAll();
    req.onsuccess = () => {
      for (const p of req.result || []) {
        projectIds.add(p.id);
        projectResourceIds.set(p.id, new Set((p.resources || []).map(r => r.id)));
      }
    };
  });
  await runStoreTransaction(db, ['docs'], 'readonly', store => {
    const req = store('docs').openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      const d = c.value;
      if (d?.id) {
        docIds.add(d.id);
        docKeys.add(keyFor(d.projectId, d.id));
      }
      c.continue();
    };
  });
  await runStoreTransaction(db, ['fonts'], 'readonly', store => {
    const req = store('fonts').openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      const f = c.value;
      if (f?.id) fontIds.add(f.id);
      if (f?.signature) fontSigs.add(f.signature);
      c.continue();
    };
  });
  return { projectIds, projectResourceIds, docKeys, docIds, fontIds, fontSigs };
}

function buildSnapshotLocalIds(snapshotData) {
  const projects = snapshotData?.projects || [];
  const docs = snapshotData?.docs || [];
  const fonts = snapshotData?.fonts || [];
  return {
    projectIds: new Set(projects.map(p => p.id)),
    docKeys: new Set(docs.map(d => keyFor(d.projectId, d.id))),
    docIds: new Set(docs.map(d => d.id)),
    fontIds: new Set(fonts.map(f => f.id)),
  };
}

function buildManifestExtension(report) {
  return {
    c63BackupCoverage: {
      complete: !!report.complete,
      excludesDriveHistory: !!report.excludesDriveHistory,
      missingProjects: report.missingProjects.length,
      missingDocs: report.missingDocs.length,
      cloudDrafts: report.cloudDrafts.length,
      conflicts: report.conflicts.length,
      pendingOperations: report.pendingOperations.length,
      missingResources: report.missingResources.length,
      missingFonts: report.missingFonts.length,
      unavailableAccounts: report.unavailableAccounts.length,
      otherAccounts: report.otherAccounts.length,
    },
  };
}

export function formatExclusionLines(report) {
  const lines = [];
  if (report.unavailableAccounts.length) {
    lines.push(`Недоступные или несинхронизированные облачные аккаунты: ${report.unavailableAccounts.length} (полный состав неизвестен)`);
  }
  if (report.missingProjects.length) {
    lines.push(`Облачные проекты без локальной копии: ${report.missingProjects.length}`);
  }
  if (report.missingDocs.length) {
    lines.push(`Облачные документы без локальной копии: ${report.missingDocs.length}`);
  }
  if (report.cloudDrafts.length) {
    lines.push(`Несинхронизированные облачные черновики/outbox: ${report.cloudDrafts.length}`);
  }
  if (report.conflicts.length) {
    lines.push(`Документы с конфликтами или устаревшей локальной копией: ${report.conflicts.length}`);
  }
  if (report.pendingOperations.length) {
    lines.push(`Незавершённые облачные операции (удаление/восстановление/отправка): ${report.pendingOperations.length}`);
  }
  if (report.missingResources.length) {
    lines.push(`Нескачанные облачные ресурсы: ${report.missingResources.length}`);
  }
  if (report.missingFonts.length) {
    lines.push(`Нескачанные облачные шрифты: ${report.missingFonts.length}`);
  }
  if (report.otherAccounts.length) {
    lines.push(`Данные других облачных аккаунтов (не смешиваются без явного выбора): ${report.otherAccounts.length}`);
  }
  return lines;
}

export function formatPartialStatusSummary(report) {
  if (!report) return 'Создана неполная локальная копия.';
  const parts = [];
  if (report.unavailableAccounts?.length) parts.push(`недоступных аккаунтов: ${report.unavailableAccounts.length}`);
  if (report.missingProjects?.length) parts.push(`проектов: ${report.missingProjects.length}`);
  if (report.missingDocs?.length) parts.push(`документов: ${report.missingDocs.length}`);
  if (report.cloudDrafts?.length) parts.push(`черновиков: ${report.cloudDrafts.length}`);
  if (report.conflicts?.length) parts.push(`конфликтов: ${report.conflicts.length}`);
  if (report.pendingOperations?.length) parts.push(`незавершённых операций: ${report.pendingOperations.length}`);
  if (report.missingResources?.length) parts.push(`ресурсов: ${report.missingResources.length}`);
  if (report.missingFonts?.length) parts.push(`шрифтов: ${report.missingFonts.length}`);
  if (report.otherAccounts?.length) parts.push(`данных других аккаунтов: ${report.otherAccounts.length}`);
  const tail = parts.length ? ` (${parts.join(', ')})` : '';
  return `Создана НЕПОЛНАЯ локальная копия${tail}. История ревизий Google Drive не входит в ZIP v1.`;
}

export async function inspectBackupCompleteness({
  db,
  sync,
  host,
  manager,
  storage = globalThis.localStorage,
  selectedIds = null,
  recipients = [],
  mode = 'backup',
  preparedCoverage = null,
  projectView = null,
} = {}) {
  const ctx = sync?.context || null;
  const pref = readWorkspacePref(storage);
  const activeScope = ctx
    ? { clientId: ctx.clientId, accountId: ctx.accountId }
    : pref
      ? { clientId: pref.clientId, accountId: pref.accountId }
      : null;

  // For replace safety downloads we must NEVER reread IndexedDB (test U6 contract).
  const cloudState = preparedCoverage
    ? {
        hasCloudData: !!preparedCoverage.hasCloudData,
        counts: preparedCoverage.counts || {},
        accounts: preparedCoverage.accounts || [],
        blockers: [],
        fingerprint: 'prepared-coverage',
      }
    : db
      ? await inspectCloudStores(db)
      : { hasCloudData: false, counts: {}, accounts: [], blockers: [], fingerprint: 'no-db' };

  const hasAnyCloud = !!activeScope || cloudState.hasCloudData;
  if (!hasAnyCloud) {
    return {
      hasCloudData: false,
      complete: true,
      needsPrompt: false,
      excludesDriveHistory: false,
      missingProjects: [],
      missingDocs: [],
      cloudDrafts: [],
      conflicts: [],
      pendingOperations: [],
      missingResources: [],
      missingFonts: [],
      unavailableAccounts: [],
      otherAccounts: [],
      crossAccountTransfer: { required: false, sources: [], destinations: [] },
      fingerprint: 'empty',
      scopeEpoch: null,
      activeScope: null,
      targetProjectIds: selectedIds ? [...selectedIds] : null,
      manifestExtension: {},
    };
  }

  const localIds = preparedCoverage
    ? null
    : await readLocalIds(db, host);
  const targetSet = selectedIds ? new Set(selectedIds) : null;
  const inScopeProject = pid => !targetSet || targetSet.has(pid);

  const missingProjects = [];
  const missingDocs = [];
  const cloudDrafts = [];
  const conflicts = [];
  const pendingOperations = [];
  const missingResources = [];
  const missingFonts = [];
  const unavailableAccounts = [];
  const otherAccounts = [];
  const linkedSourceAccounts = new Set();

  // Check active workspace account availability
  if (activeScope) {
    const activeOnline = !!(
      ctx &&
      sync?.online &&
      ctx.bootstrapped &&
      !ctx.connectionError &&
      ctx.account?.session?.view?.().status === 'connected'
    );
    if (!activeOnline) {
      unavailableAccounts.push({
        clientId: activeScope.clientId,
        accountId: activeScope.accountId,
        label: formatAccountLabel(activeScope.clientId, activeScope.accountId, manager),
        reason: !ctx
          ? 'Рабочий аккаунт Google Drive не подключён'
          : !sync?.online
            ? 'Нет подключения к интернету или сеанс истёк'
            : !ctx.bootstrapped
              ? 'Каталог Google Drive ещё не синхронизирован'
              : ctx.connectionError || 'Google Drive недоступен',
      });
    }
  }

  // Classify cloud_docs blockers into drafts vs pending ops vs conflicts
  const draftDocKeys = new Set();
  for (const b of cloudState.blockers || []) {
    const isActive = !!(activeScope && b.clientId === activeScope.clientId && b.accountId === activeScope.accountId);
    if (!isActive) continue;
    if (b.projectId && typeof b.projectId === 'string' && !inScopeProject(b.projectId)) continue;
    if (b.kind === 'cloud_draft' || b.kind === 'cloud_outbox' || b.kind === 'first_upload_receipt') {
      cloudDrafts.push({
        projectId: b.projectId,
        docId: Array.isArray(b.docId) ? b.docId[1] || '' : b.docId,
        kind: b.kind,
        reason: b.reason,
      });
      if (typeof b.projectId === 'string') {
        const did = Array.isArray(b.docId) ? (b.docId[1] || b.revisionId) : b.docId;
        if (did) draftDocKeys.add(keyFor(b.projectId, did));
      }
    } else if (b.kind === 'unsynced_doc_state' || b.kind === 'pending_title') {
      conflicts.push({
        projectId: b.projectId,
        docId: b.revisionId || (Array.isArray(b.docId) ? b.docId[1] || '' : b.docId),
        kind: b.kind,
        reason: b.reason,
      });
    } else {
      pendingOperations.push({
        projectId: b.projectId,
        kind: b.kind,
        reason: b.reason,
      });
    }
  }

  // Active account cloud projects, documents, conflicts, resources, fonts
  if (ctx && activeScope && !preparedCoverage) {
    for (const p of ctx.projects.values()) {
      if (p.clientId !== activeScope.clientId || p.accountId !== activeScope.accountId) continue;
      if (p.retired || p.missingRemote || p.ambiguous) continue;
      if (!inScopeProject(p.projectId)) continue;
      linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
      if (!localIds.projectIds.has(p.projectId)) {
        missingProjects.push({
          projectId: p.projectId,
          name: p.name || p.projectId,
          project: p,
        });
      }
    }

    const activeRows = sync?.rows?.() || [];
    for (const row of activeRows) {
      if (!inScopeProject(row.projectId)) continue;
      if (row.cloud || row.linked || row.work?.linked) {
        linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
      }
      if (row.conflict || row.outdated || row.titleError) {
        if (!conflicts.some(c => c.projectId === row.projectId && c.docId === row.docId)) {
          conflicts.push({
            projectId: row.projectId,
            docId: row.docId,
            title: row.title || row.docId,
            kind: row.conflict ? 'conflict' : row.outdated ? 'outdated' : 'title_conflict',
            reason: row.conflict
              ? 'Конфликт версий документа'
              : row.outdated
                ? 'В облаке есть более новая версия'
                : 'Конфликт названия документа',
          });
        }
        continue;
      }
      if (row.cloud && !row.local) {
        const k = keyFor(row.projectId, row.docId);
        if (draftDocKeys.has(k) || row.work?.dirty || row.work?.pending) {
          if (!cloudDrafts.some(d => d.projectId === row.projectId && d.docId === row.docId)) {
            cloudDrafts.push({
              projectId: row.projectId,
              docId: row.docId,
              title: row.title || row.docId,
              kind: 'cloud_draft',
              reason: 'Несинхронизированные правки облачного документа без локального оригинала',
            });
          }
        } else if (row.remote && !row.remote.deleted && !row.remote.missingRemote && !row.remote.duplicate) {
          missingDocs.push({
            projectId: row.projectId,
            docId: row.docId,
            title: row.title || row.docId,
            row,
          });
        }
      }
    }

    const resProjectIds = new Set([
      ...(targetSet ? [...targetSet] : sync?.projects?.().map(p => p.id) || []),
      ...missingProjects.map(p => p.projectId),
    ]);
    for (const pid of resProjectIds) {
      const view = projectView ? projectView(pid) : null;
      const list = view?.resources || [];
      for (const r of list) {
        if (r.cloud && !r.local) {
          linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
          missingResources.push({ projectId: pid, resource: r });
        }
      }
      // Also catch res-state entries in ctx.resMeta if projectView didn't include cloud-only project
      if (!view && ctx.resMeta?.has(pid)) {
        const localRes = localIds.projectResourceIds.get(pid) || new Set();
        for (const [resId, st] of ctx.resMeta.get(pid)) {
          if (st?.meta && !st.meta.deleted && !localRes.has(resId)) {
            linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
            missingResources.push({ projectId: pid, resource: { id: resId, name: st.meta.name || resId, cloud: true, local: false } });
          }
        }
      }
    }

    const unifiedFonts = sync?.fonts?.listUnifiedFonts?.() || [];
    for (const f of unifiedFonts) {
      if (f.cloud && !f.local) {
        linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
        missingFonts.push(f);
      }
    }
  } else if (activeScope && !ctx && !preparedCoverage) {
    // Disconnected workspace account: check cached catalog/projects in IDB for visibility
    const cloudStores = existingCloudStores(db);
    if (cloudStores.includes('cloud_projects')) {
      await runStoreTransaction(db, ['cloud_projects'], 'readonly', store => {
        const req = store('cloud_projects').getAll();
        req.onsuccess = () => {
          for (const p of req.result || []) {
            if (p.clientId !== activeScope.clientId || p.accountId !== activeScope.accountId) continue;
            if (!p.projectId || p.retired || p.missingRemote || !inScopeProject(p.projectId)) continue;
            linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
            if (!localIds.projectIds.has(p.projectId)) {
              missingProjects.push({ projectId: p.projectId, name: p.name || p.projectId, project: p });
            }
          }
        };
      });
    }
    if (cloudStores.includes('cloud_catalog')) {
      await runStoreTransaction(db, ['cloud_catalog'], 'readonly', store => {
        const req = store('cloud_catalog').getAll();
        req.onsuccess = () => {
          for (const r of req.result || []) {
            if (r.clientId !== activeScope.clientId || r.accountId !== activeScope.accountId) continue;
            if (!r.head || r.deleted || r.missingRemote || !inScopeProject(r.projectId)) continue;
            linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
            const k = keyFor(r.projectId, r.docId);
            if (!localIds.docKeys.has(k) && !draftDocKeys.has(k) && !missingDocs.some(d => d.projectId === r.projectId && d.docId === r.docId)) {
              missingDocs.push({ projectId: r.projectId, docId: r.docId, title: r.title || r.docId, row: null });
            }
          }
        };
      });
    }
  }

  // Detect any OTHER cloud accounts present in IDB (never mix them silently!)
  for (const [cid, aid] of cloudState.accounts || []) {
    if (activeScope && cid === activeScope.clientId && aid === activeScope.accountId) continue;
    otherAccounts.push({
      clientId: cid,
      accountId: aid,
      label: formatAccountLabel(cid, aid, manager),
    });
  }

  // Cross-account transfer check: only triggers when cloud recipients are chosen
  // AND the backup scope actually contains data associated with a different source account.
  const normalizedRecipients = [...new Set((recipients || []).filter(r => typeof r === 'string' && r))];
  const sources = [...linkedSourceAccounts].map(s => JSON.parse(s));
  const foreignDestinations = [];
  if (normalizedRecipients.length && sources.length) {
    for (const dest of normalizedRecipients) {
      const sameAccount = sources.length === 1 && dest === `google:${sources[0][1]}`;
      if (!sameAccount) {
        foreignDestinations.push({
          id: dest,
          label: formatDestinationLabel(dest, manager),
        });
      }
    }
  }
  const crossAccountTransfer = {
    required: foreignDestinations.length > 0,
    sources: sources.map(([cid, aid]) => ({
      clientId: cid,
      accountId: aid,
      label: formatAccountLabel(cid, aid, manager),
    })),
    destinations: foreignDestinations,
  };

  // For safety ZIP during replace, any cached cloud data / configured account
  // means ZIP v1 does NOT include cloud drafts/history.
  const hasGap =
    unavailableAccounts.length > 0 ||
    missingProjects.length > 0 ||
    missingDocs.length > 0 ||
    cloudDrafts.length > 0 ||
    conflicts.length > 0 ||
    pendingOperations.length > 0 ||
    missingResources.length > 0 ||
    missingFonts.length > 0 ||
    otherAccounts.length > 0;

  const complete = !hasGap;
  const needsPrompt = hasGap || crossAccountTransfer.required;

  const fingerprint = encode({
    cloud: cloudState.fingerprint,
    active: activeScope ? [activeScope.clientId, activeScope.accountId, ctx?.connectionEpoch ?? null] : null,
    selected: selectedIds ? [...selectedIds].sort() : null,
    localProjects: localIds ? [...localIds.projectIds].sort() : null,
    localDocs: localIds ? [...localIds.docKeys].sort() : null,
    localFonts: localIds ? [...localIds.fontIds].sort() : null,
  });

  const report = {
    mode,
    hasCloudData: hasAnyCloud,
    complete,
    needsPrompt,
    excludesDriveHistory: true,
    missingProjects,
    missingDocs,
    cloudDrafts,
    conflicts,
    pendingOperations,
    missingResources,
    missingFonts,
    unavailableAccounts,
    otherAccounts,
    crossAccountTransfer,
    fingerprint,
    scopeEpoch: ctx?.connectionEpoch ?? null,
    activeScope,
    targetProjectIds: selectedIds ? [...selectedIds] : null,
  };
  report.manifestExtension = buildManifestExtension(report);
  return report;
}

export async function materializeMissingForBackup({ report, sync, host, signal }) {
  const ctx = sync?.context;
  const failures = [];
  const skippedLocalModified = [];
  if (!ctx || !sync?.online) {
    failures.push({ kind: 'offline', title: 'Google Drive', message: 'Нет подключения к Google Drive для скачивания недостающих данных.' });
    return { failures, skippedLocalModified };
  }
  const initialEpoch = ctx.connectionEpoch;
  const checkActive = () => {
    signal?.throwIfAborted();
    if (sync.context !== ctx || ctx.connectionEpoch !== initialEpoch || !sync.online) {
      throw Object.assign(Error('Сеанс Google Drive изменился во время скачивания.'), { code: 'session_changed' });
    }
  };

  // 1. Materialize missing cloud projects (uses IDB add — never overwrites local)
  for (const entry of report.missingProjects) {
    try {
      checkActive();
      const view = sync.projects().find(p => p.id === entry.projectId);
      if (!view) {
        if (host.projectList?.().some(p => p.id === entry.projectId)) continue;
        throw Error('Проект недоступен в текущем каталоге.');
      }
      if (host.projectList?.().some(p => p.id === entry.projectId)) continue;
      await sync.materializeProject(view);
    } catch (error) {
      if (error?.name === 'ConstraintError' || host.projectList?.().some(p => p.id === entry.projectId)) {
        skippedLocalModified.push({ kind: 'project', id: entry.projectId, title: entry.name });
      } else {
        failures.push({ kind: 'project', id: entry.projectId, title: entry.name, message: error.message || String(error) });
      }
    }
  }

  // 2. Materialize missing clean cloud-only documents (never overwrites local edits)
  for (const entry of report.missingDocs) {
    try {
      checkActive();
      if (host.localDocs?.().some(d => d.id === entry.docId && d.projectId === entry.projectId)) {
        skippedLocalModified.push({ kind: 'doc', id: entry.docId, title: entry.title });
        continue;
      }
      const row = entry.row || sync.lookup?.(entry.projectId, entry.docId);
      if (!row?.remote || row.local || row.conflict || row.work?.dirty || row.work?.pending) {
        skippedLocalModified.push({ kind: 'doc', id: entry.docId, title: entry.title });
        continue;
      }
      const project = ctx.projects.get(entry.projectId);
      if (!project) throw Error('Не найден облачный проект.');
      const decoded = await ctx.library.source(entry.projectId, entry.docId, row.remote.revisionId, { cancel: signal });
      checkActive();
      if (typeof host.materializeForBackup !== 'function') {
        throw Error('Скачивание облачных документов без локальной копии недоступно в этом режиме.');
      }
      const outcome = await host.materializeForBackup(decoded, project, row.remote, ctx, checkActive);
      if (outcome?.skipped) {
        skippedLocalModified.push({ kind: 'doc', id: entry.docId, title: entry.title });
      }
    } catch (error) {
      if (error?.name === 'AbortError' || error?.code === 'session_changed') {
        failures.push({ kind: 'doc', id: entry.docId, title: entry.title, message: error.message || 'Операция прервана' });
        break;
      }
      if (error?.code === 'local_exists') {
        skippedLocalModified.push({ kind: 'doc', id: entry.docId, title: entry.title });
      } else {
        failures.push({ kind: 'doc', id: entry.docId, title: entry.title, message: error.message || String(error) });
      }
    }
  }

  // 3. Materialize missing resources (never overwrites existing local resource)
  for (const { projectId, resource } of report.missingResources) {
    try {
      checkActive();
      await sync.resources.ensureResourceData(projectId, resource.id, { materializeLocal: true, signal });
    } catch (error) {
      failures.push({ kind: 'resource', id: resource.id, title: resource.name || resource.id, message: error.message || String(error) });
    }
  }

  // 4. Materialize missing fonts (never overwrites existing local font)
  for (const font of report.missingFonts) {
    try {
      checkActive();
      const { record } = await sync.fonts.ensureFontLoaded(font.id);
      checkActive();
      await host.persistCloudFontLocally?.(record);
    } catch (error) {
      failures.push({ kind: 'font', id: font.id, title: font.family || font.id, message: error.message || String(error) });
    }
  }

  return { failures, skippedLocalModified };
}

function createPreflightDialog() {
  let dialog = typeof document !== 'undefined' ? document.getElementById('backupPreflightDialog') : null;
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = 'backupPreflightDialog';
  dialog.className = 'backup-dialog';
  dialog.setAttribute('aria-labelledby', 'preflightTitle');
  dialog.innerHTML = `
    <header class="backup-header">
      <h2 id="preflightTitle">Проверка состава резервной копии</h2>
      <button type="button" class="backup-close" data-backup-close aria-label="Закрыть">×</button>
    </header>
    <div class="backup-content">
      <p id="preflightLead"></p>
      <p id="preflightHistoryNote" class="home-data-footnote"></p>
      <ul id="preflightExclusions"></ul>
      <div id="preflightFailures" hidden>
        <p><strong>Не удалось скачать или пропустить часть данных:</strong></p>
        <ul id="preflightFailureList"></ul>
      </div>
      <div id="preflightCrossAccount" hidden>
        <p id="preflightCrossText"></p>
        <label style="display:flex;gap:8px;align-items:flex-start;margin-top:8px">
          <input type="checkbox" id="preflightCrossConsent">
          <span>Подтверждаю передачу данных между разными облачными аккаунтами</span>
        </label>
      </div>
    </div>
    <footer class="backup-actions" style="flex-wrap:wrap">
      <button type="button" class="btn btn-outline" id="preflightCancel">Отмена</button>
      <button type="button" class="btn btn-outline" id="preflightPartial">Создать неполную копию</button>
      <button type="button" class="btn btn-primary" id="preflightDownload">Скачать недостающие данные</button>
    </footer>
  `;
  document.body.append(dialog);
  return dialog;
}

function defaultChoose(report, { canDownload, mode, failures = [], skippedLocalModified = [] }) {
  return new Promise(resolve => {
    const dialog = createPreflightDialog();
    const el = id => dialog.querySelector('#' + id);
    const title = el('preflightTitle');
    const lead = el('preflightLead');
    const historyNote = el('preflightHistoryNote');
    const list = el('preflightExclusions');
    const failBox = el('preflightFailures');
    const failList = el('preflightFailureList');
    const crossBox = el('preflightCrossAccount');
    const crossText = el('preflightCrossText');
    const crossCheck = el('preflightCrossConsent');
    const cancelBtn = el('preflightCancel');
    const partialBtn = el('preflightPartial');
    const downloadBtn = el('preflightDownload');

    title.textContent = mode === 'safety'
      ? 'Ограничения страховочного ZIP v1'
      : failures.length
        ? 'Скачивание завершено не полностью'
        : report.complete
          ? 'Подтверждение передачи между аккаунтами'
          : 'Резервная копия будет неполной';

    const lines = formatExclusionLines(report);
    lead.textContent = lines.length
      ? 'В текущий снимок ZIP v1 не попадают следующие данные:'
      : 'Локальные данные готовы, но требуется подтверждение передачи.';
    historyNote.textContent = 'ZIP v1 сохраняет актуальное состояние рабочего пространства, но не включает полную историю ревизий Google Drive.';
    list.replaceChildren(...lines.map(text => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }));
    list.hidden = !lines.length;

    const failLines = [
      ...failures.map(f => `${f.title || f.id}: ${f.message}`),
      ...skippedLocalModified.map(s => `${s.title || s.id}: сохранена существующая локальная версия (без перезаписи)`),
    ];
    failList.replaceChildren(...failLines.map(text => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }));
    failBox.hidden = !failLines.length;

    const needsConsent = !!report.crossAccountTransfer?.required;
    crossBox.hidden = !needsConsent;
    crossCheck.checked = false;
    if (needsConsent) {
      const src = report.crossAccountTransfer.sources.map(s => s.label).join(', ');
      const dst = report.crossAccountTransfer.destinations.map(d => d.label).join(', ');
      crossText.textContent = `Данные связаны с аккаунтом (${src}) и будут отправлены в другой облачный получатель (${dst}).`;
    }

    const canOfferDownload = !!(canDownload && !failures.length && (
      report.missingProjects.length ||
      report.missingDocs.length ||
      report.missingResources.length ||
      report.missingFonts.length
    ));
    downloadBtn.hidden = !canOfferDownload;
    partialBtn.textContent = report.complete ? 'Продолжить' : 'Создать неполную копию';

    const syncButtons = () => {
      const ok = !needsConsent || crossCheck.checked;
      partialBtn.disabled = !ok;
      downloadBtn.disabled = !ok;
    };
    crossCheck.onchange = syncButtons;
    syncButtons();

    let settled = false;
    const returnFocus = document.activeElement;
    const closeBtn = dialog.querySelector('[data-backup-close]');
    const onCancel = event => { event.preventDefault(); event.stopPropagation(); finish('cancel'); };
    const onClose = () => finish('cancel');
    const onEscape = event => {
      if (!dialog.open || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish('cancel');
    };
    const finish = choice => {
      if (settled) return;
      settled = true;
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onClose);
      window.removeEventListener('keydown', onEscape, true);
      if (closeBtn) closeBtn.onclick = null;
      if (dialog.open) dialog.close();
      if (!document.querySelector('.backup-dialog[open]')) {
        document.documentElement.classList.remove('backup-modal-open');
      }
      if (returnFocus?.isConnected && returnFocus.getClientRects?.().length) {
        returnFocus.focus({ preventScroll: true });
      }
      resolve({ action: choice, crossAccountConsent: crossCheck.checked });
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onClose);
    window.addEventListener('keydown', onEscape, true);
    if (closeBtn) closeBtn.onclick = () => finish('cancel');
    cancelBtn.onclick = () => finish('cancel');
    partialBtn.onclick = () => {
      if (needsConsent && !crossCheck.checked) return;
      finish(report.complete ? 'proceed' : 'partial');
    };
    downloadBtn.onclick = () => {
      if (needsConsent && !crossCheck.checked) return;
      finish('download');
    };
    if (!dialog.open) {
      dialog.showModal();
      document.documentElement.classList.add('backup-modal-open');
    }
  });
}

export function createBackupPreflight({
  getDb,
  sync,
  host,
  manager,
  storage = globalThis.localStorage,
  projectView = null,
  choose = defaultChoose,
}) {
  return async function preflightBackup({
    selectedIds = null,
    recipients = [],
    mode = 'backup',
    preparedCoverage = null,
    signal = undefined,
    entryPoint = 'local-zip',
  } = {}) {
    const db = getDb?.();
    let report = await inspectBackupCompleteness({
      db,
      sync,
      host,
      manager,
      storage,
      selectedIds,
      recipients,
      mode,
      preparedCoverage,
      projectView,
    });

    if (!report.needsPrompt) {
      return {
        ok: true,
        complete: true,
        partial: false,
        entryPoint,
        report,
        manifestExtension: report.manifestExtension,
        verifySnapshot: async snapshotData => verifySnapshotMatches(snapshotData, report, { db, sync, host, manager, storage, selectedIds, recipients, mode, preparedCoverage, projectView }),
      };
    }

    const canDownload = !!(
      mode !== 'safety' &&
      sync?.online &&
      sync?.context &&
      (
        report.missingProjects.length ||
        report.missingDocs.length ||
        report.missingResources.length ||
        report.missingFonts.length
      )
    );

    const decision = await choose(report, { canDownload, mode, failures: [], skippedLocalModified: [] });
    if (!decision || decision.action === 'cancel') {
      return {
        ok: false,
        cancelled: true,
        reason: 'Создание резервной копии отменено.',
        report,
      };
    }

    if (report.crossAccountTransfer.required && !decision.crossAccountConsent) {
      return {
        ok: false,
        reason: 'Передача данных между разными облачными аккаунтами не подтверждена.',
        report,
      };
    }

    if (decision.action === 'download') {
      const { failures, skippedLocalModified } = await materializeMissingForBackup({
        report,
        sync,
        host,
        signal,
      });
      // MANDATORY post-materialization re-verification!
      report = await inspectBackupCompleteness({
        db,
        sync,
        host,
        manager,
        storage,
        selectedIds,
        recipients,
        mode,
        preparedCoverage: null,
        projectView,
      });

      if (failures.length || skippedLocalModified.length || !report.complete) {
        const afterDecision = await choose(report, {
          canDownload: false,
          mode,
          failures,
          skippedLocalModified,
        });
        if (!afterDecision || afterDecision.action === 'cancel') {
          return {
            ok: false,
            cancelled: true,
            reason: failures.length
              ? 'Скачивание не завершено. Резервное копирование отменено.'
              : 'Создание неполной резервной копии отменено.',
            report,
            failures,
            skippedLocalModified,
          };
        }
        if (report.crossAccountTransfer.required && !afterDecision.crossAccountConsent && !decision.crossAccountConsent) {
          return {
            ok: false,
            reason: 'Передача данных между разными облачными аккаунтами не подтверждена.',
            report,
          };
        }
      }
    }

    const partial = !report.complete;
    return {
      ok: true,
      complete: !partial,
      partial,
      entryPoint,
      report,
      missingResources: report.missingResources.length,
      missingFonts: report.missingFonts.length,
      missingProjects: report.missingProjects.length,
      missingDocs: report.missingDocs.length,
      cloudDrafts: report.cloudDrafts.length,
      conflicts: report.conflicts.length,
      pendingOperations: report.pendingOperations.length,
      unavailableAccounts: report.unavailableAccounts.length,
      otherAccounts: report.otherAccounts.length,
      excludesDriveHistory: report.excludesDriveHistory,
      summary: partial ? formatPartialStatusSummary(report) : '',
      manifestExtension: report.manifestExtension,
      verifySnapshot: async snapshotData => verifySnapshotMatches(snapshotData, report, { db, sync, host, manager, storage, selectedIds, recipients, mode, preparedCoverage, projectView }),
    };
  };
}

async function verifySnapshotMatches(snapshotData, expectedReport, opts) {
  if (!expectedReport?.hasCloudData) return true;
  if (opts.preparedCoverage) return true;
  const fresh = await inspectBackupCompleteness(opts);
  if (fresh.fingerprint !== expectedReport.fingerprint) {
    throw Object.assign(
      Error('Состав данных изменился во время подготовки резервной копии. Повтори проверку перед созданием ZIP.'),
      { code: 'backup_snapshot_drift' },
    );
  }
  if (expectedReport.complete && snapshotData) {
    const snapIds = buildSnapshotLocalIds(snapshotData);
    for (const p of expectedReport.missingProjects) {
      if (!snapIds.projectIds.has(p.projectId)) {
        throw Error('В снимок ZIP не попал ожидаемый облачный проект. Повтори проверку.');
      }
    }
    for (const d of expectedReport.missingDocs) {
      if (!snapIds.docKeys.has(keyFor(d.projectId, d.docId))) {
        throw Error('В снимок ZIP не попал ожидаемый облачный документ. Повтори проверку.');
      }
    }
  }
  return true;
}
