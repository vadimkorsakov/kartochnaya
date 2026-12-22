import { runStoreTransaction } from '../../storage/indexeddb.mjs';
import { existingCloudStores, inspectCloudStores, WORKSPACE_PREF_KEY } from '../../backup/cloud-safety.mjs';
import { keyFor } from './unified-model.mjs';

const encode = value => {
  try { return JSON.stringify(value); } catch { return String(value); }
};

function readWorkspacePrefRaw(storage) {
  try {
    const raw = storage?.getItem?.(WORKSPACE_PREF_KEY);
    return raw ?? null;
  } catch {
    return null;
  }
}

function readWorkspacePref(storage) {
  try {
    const raw = readWorkspacePrefRaw(storage);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.clientId && parsed.accountId) return parsed;
  } catch {}
  return null;
}

function resolveActiveScope(sync, storage) {
  const ctx = sync?.context || null;
  if (ctx) return { clientId: ctx.clientId, accountId: ctx.accountId };
  const pref = readWorkspacePref(storage);
  if (pref) return { clientId: pref.clientId, accountId: pref.accountId };
  return null;
}

function normalizeRecipientList(recipients) {
  return [...new Set((recipients || []).filter(r => typeof r === 'string' && r))].sort();
}

function sameScope(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.clientId === b.clientId && a.accountId === b.accountId;
}

function captureContextBinding({ activeScope, scopeEpoch, contextRef, workspacePrefRaw, recipients }) {
  return {
    activeScope: activeScope ? { clientId: activeScope.clientId, accountId: activeScope.accountId } : null,
    scopeEpoch: scopeEpoch ?? null,
    contextRef: contextRef || null,
    workspacePrefRaw: workspacePrefRaw ?? null,
    recipients: normalizeRecipientList(recipients),
  };
}

function isContextUnchanged(binding, sync, storage) {
  if (!binding) return true;
  const currentCtx = sync?.context || null;
  const currentPrefRaw = readWorkspacePrefRaw(storage);
  if (currentCtx !== binding.contextRef) return false;
  if (currentPrefRaw !== binding.workspacePrefRaw) return false;
  const currentEpoch = currentCtx?.connectionEpoch ?? null;
  if (currentEpoch !== binding.scopeEpoch) return false;
  const currentScope = resolveActiveScope(sync, storage);
  if (!sameScope(currentScope, binding.activeScope)) return false;
  return true;
}

function sessionChangedError(message = 'Активный аккаунт или сеанс Google Drive изменился во время подготовки резервной копии. Повтори проверку.') {
  return Object.assign(Error(message), { code: 'session_changed' });
}

function snapshotDriftError(message = 'Состав данных изменился во время подготовки резервной копии. Повтори проверку перед созданием ZIP.') {
  return Object.assign(Error(message), { code: 'backup_snapshot_drift' });
}

function snapshotIncompleteError(message) {
  return Object.assign(Error(message), { code: 'backup_snapshot_incomplete' });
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

function hasNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function buildResourceMap(resources) {
  const map = new Map();
  for (const r of resources || []) {
    if (!r?.id) continue;
    const srcDefined = Object.hasOwn(r, 'src') && r.src !== undefined;
    map.set(r.id, {
      id: r.id,
      srcDefined,
      hasSrc: hasNonEmptyString(r.src),
    });
  }
  return map;
}

function recordProjectResources(targetMap, resourceIdMap, projects) {
  for (const p of projects || []) {
    if (!p?.id) continue;
    const resMap = buildResourceMap(p.resources);
    targetMap.set(p.id, resMap);
    resourceIdMap.set(p.id, new Set(resMap.keys()));
  }
}

async function readLocalState(db, host) {
  const projectIds = new Set();
  const projectResources = new Map();
  const projectResourceIds = new Map();
  const docEntries = [];
  const docKeys = new Set();
  const docIds = new Set();
  const fonts = [];
  const fontIds = new Set();
  const fontSigs = new Set();

  if (host?.projectList && host?.localDocs && host?.fonts) {
    const projects = host.projectList() || [];
    const docs = host.localDocs() || [];
    const rawFonts = host.fonts() || [];
    for (const p of projects) {
      if (p?.id) projectIds.add(p.id);
    }
    recordProjectResources(projectResources, projectResourceIds, projects);
    for (const d of docs) {
      if (!d?.id) continue;
      const key = keyFor(d.projectId, d.id);
      docIds.add(d.id);
      if (!docKeys.has(key)) {
        docKeys.add(key);
        docEntries.push({ projectId: d.projectId, docId: d.id, key });
      }
    }
    for (const f of rawFonts) {
      if (!f?.id) continue;
      fontIds.add(f.id);
      if (f.signature) fontSigs.add(f.signature);
      fonts.push({
        id: f.id,
        signature: f.signature || '',
        dataDefined: Object.hasOwn(f, 'data') && f.data !== undefined,
        hasData: hasNonEmptyString(f.data),
      });
    }
    return { projectIds, projectResources, projectResourceIds, docEntries, docKeys, docIds, fonts, fontIds, fontSigs };
  }

  if (!db) {
    return { projectIds, projectResources, projectResourceIds, docEntries, docKeys, docIds, fonts, fontIds, fontSigs };
  }
  // Read individual stores separately so we never trigger the 4-store snapshot
  // transaction predicate used by callers and tests.
  await runStoreTransaction(db, ['projects'], 'readonly', store => {
    const req = store('projects').getAll();
    req.onsuccess = () => {
      const projects = req.result || [];
      for (const p of projects) {
        if (p?.id) projectIds.add(p.id);
      }
      recordProjectResources(projectResources, projectResourceIds, projects);
    };
  });
  await runStoreTransaction(db, ['docs'], 'readonly', store => {
    const req = store('docs').openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      const d = c.value;
      if (d?.id) {
        const key = keyFor(d.projectId, d.id);
        docIds.add(d.id);
        if (!docKeys.has(key)) {
          docKeys.add(key);
          docEntries.push({ projectId: d.projectId, docId: d.id, key });
        }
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
      if (f?.id) {
        fontIds.add(f.id);
        if (f.signature) fontSigs.add(f.signature);
        fonts.push({
          id: f.id,
          signature: f.signature || '',
          dataDefined: Object.hasOwn(f, 'data') && f.data !== undefined,
          hasData: hasNonEmptyString(f.data),
        });
      }
      c.continue();
    };
  });
  return { projectIds, projectResources, projectResourceIds, docEntries, docKeys, docIds, fonts, fontIds, fontSigs };
}

function buildSnapshotInventory(snapshotData, selectedIds = null) {
  const targetSet = selectedIds ? new Set(selectedIds) : null;
  const inScope = pid => !targetSet || targetSet.has(pid);
  const projectIds = new Set();
  const projectResources = new Map();
  for (const p of snapshotData?.projects || []) {
    if (!p?.id || !inScope(p.id)) continue;
    projectIds.add(p.id);
    projectResources.set(p.id, buildResourceMap(p.resources));
  }
  const docKeys = new Set();
  for (const d of snapshotData?.docs || []) {
    if (!d?.id || !inScope(d.projectId)) continue;
    docKeys.add(keyFor(d.projectId, d.id));
  }
  const fonts = [];
  const fontsById = new Map();
  const fontsBySig = new Map();
  for (const f of snapshotData?.fonts || []) {
    if (!f?.id) continue;
    const entry = {
      id: f.id,
      signature: f.signature || '',
      dataDefined: Object.hasOwn(f, 'data') && f.data !== undefined,
      hasData: hasNonEmptyString(f.data),
    };
    fonts.push(entry);
    fontsById.set(entry.id, entry);
    if (entry.signature) fontsBySig.set(entry.signature, entry);
  }
  return { projectIds, projectResources, docKeys, fonts, fontsById, fontsBySig };
}

export function buildTransferConsentKey(report) {
  if (!report?.crossAccountTransfer?.required) return null;
  const active = report.activeScope
    ? `${report.activeScope.clientId}:${report.activeScope.accountId}:${report.scopeEpoch ?? ''}`
    : 'local';
  const sources = (report.crossAccountTransfer.sources || [])
    .map(s => `${s.clientId}:${s.accountId}`)
    .sort();
  const destinations = (report.crossAccountTransfer.destinations || [])
    .map(d => d.id)
    .sort();
  return encode({ active, sources, destinations });
}

function buildExpectedPayload({
  localState,
  targetSet,
  missingProjects,
  missingDocs,
  missingResources,
  missingFonts,
  cloudDrafts,
  conflicts,
  activeCloudProjects,
  activeCloudDocs = [],
  activeCloudResources,
  activeCloudFonts,
}) {
  if (!localState) return null;
  const inScopeProject = pid => !targetSet || targetSet.has(pid);

  const missingProjectIds = new Set(missingProjects.map(p => p.projectId));
  const projectSet = new Set();
  for (const pid of localState.projectIds) {
    if (inScopeProject(pid)) projectSet.add(pid);
  }
  for (const pid of activeCloudProjects) {
    if (inScopeProject(pid) && !missingProjectIds.has(pid)) projectSet.add(pid);
  }

  const missingDocKeys = new Set(missingDocs.map(d => keyFor(d.projectId, d.docId)));
  const draftDocKeys = new Set(cloudDrafts.filter(d => d.projectId && d.docId).map(d => keyFor(d.projectId, d.docId)));
  const conflictDocKeys = new Set(conflicts.filter(c => c.projectId && c.docId).map(c => keyFor(c.projectId, c.docId)));
  const docSet = new Set();
  for (const entry of localState.docEntries) {
    if (inScopeProject(entry.projectId)) docSet.add(entry.key);
  }
  for (const entry of activeCloudDocs) {
    if (!inScopeProject(entry.projectId)) continue;
    const key = keyFor(entry.projectId, entry.docId);
    if (!missingDocKeys.has(key) && !draftDocKeys.has(key) && !conflictDocKeys.has(key)) {
      docSet.add(key);
    }
  }

  const missingResKeys = new Set(missingResources.map(r => `${r.projectId}\0${r.resource?.id || ''}`));
  const resourceMap = new Map();
  for (const [pid, resMap] of localState.projectResources) {
    if (!inScopeProject(pid)) continue;
    for (const [rid, info] of resMap) {
      resourceMap.set(`${pid}\0${rid}`, {
        projectId: pid,
        id: rid,
        requireSrc: !!info.hasSrc,
      });
    }
  }
  for (const { projectId: pid, resource: r } of activeCloudResources) {
    if (!inScopeProject(pid) || !r?.id) continue;
    const key = `${pid}\0${r.id}`;
    if (missingResKeys.has(key) || resourceMap.has(key)) continue;
    const localInfo = localState.projectResources.get(pid)?.get(r.id);
    const requireSrc = localInfo ? !!localInfo.hasSrc : hasNonEmptyString(r.local?.src);
    resourceMap.set(key, { projectId: pid, id: r.id, requireSrc });
  }

  const missingFontIds = new Set(missingFonts.map(f => f.id));
  const missingFontSigs = new Set(missingFonts.map(f => f.signature).filter(Boolean));
  const fontMap = new Map();
  const coveredFontIds = new Set();
  const coveredFontSigs = new Set();
  for (const f of localState.fonts) {
    coveredFontIds.add(f.id);
    if (f.signature) coveredFontSigs.add(f.signature);
    fontMap.set(`${f.id}\0${f.signature || ''}`, {
      id: f.id,
      signature: f.signature || '',
      requireData: !!f.hasData,
    });
  }
  for (const f of activeCloudFonts) {
    if (!f?.id) continue;
    const sig = f.signature || '';
    if (missingFontIds.has(f.id) || (sig && missingFontSigs.has(sig))) continue;
    if (coveredFontIds.has(f.id) || (sig && coveredFontSigs.has(sig))) continue;
    coveredFontIds.add(f.id);
    if (sig) coveredFontSigs.add(sig);
    fontMap.set(`${f.id}\0${sig}`, {
      id: f.id,
      signature: sig,
      requireData: hasNonEmptyString(f.local?.data),
    });
  }

  const projects = [...projectSet].sort();
  const docs = [...docSet].sort();
  const resources = [...resourceMap.values()].sort((a, b) =>
    a.projectId.localeCompare(b.projectId) || a.id.localeCompare(b.id));
  const fonts = [...fontMap.values()].sort((a, b) =>
    a.id.localeCompare(b.id) || a.signature.localeCompare(b.signature));

  return { projects, docs, resources, fonts };
}

function buildExclusionsFingerprint({
  unavailableAccounts,
  missingProjects,
  missingDocs,
  cloudDrafts,
  conflicts,
  pendingOperations,
  missingResources,
  missingFonts,
  otherAccounts,
}) {
  return {
    unavailableAccounts: unavailableAccounts.map(a => `${a.clientId}:${a.accountId}:${a.reason || ''}`).sort(),
    missingProjects: missingProjects.map(p => p.projectId).sort(),
    missingDocs: missingDocs.map(d => keyFor(d.projectId, d.docId)).sort(),
    cloudDrafts: cloudDrafts.map(d => `${d.projectId || ''}:${d.docId || ''}:${d.kind || ''}`).sort(),
    conflicts: conflicts.map(c => `${c.projectId || ''}:${c.docId || ''}:${c.kind || ''}`).sort(),
    pendingOperations: pendingOperations.map(o => `${o.projectId || ''}:${o.kind || ''}`).sort(),
    missingResources: missingResources.map(r => `${r.projectId}\0${r.resource?.id || ''}`).sort(),
    missingFonts: missingFonts.map(f => `${f.id || ''}\0${f.signature || ''}`).sort(),
    otherAccounts: otherAccounts.map(a => `${a.clientId}:${a.accountId}`).sort(),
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
  if (report.mode === 'safety' && report.hasCloudData) {
    lines.push('Страховочный ZIP v1 сохраняет только замороженный локальный снимок (без облачных данных, черновиков и истории ревизий Google Drive)');
  }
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
  if (report.mode === 'safety' && report.hasCloudData) {
    return 'Создана НЕПОЛНАЯ локальная копия (замороженный локальный снимок без облачных данных, черновиков и истории ревизий Google Drive).';
  }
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

function buildReportFingerprint({
  hasCloudData,
  complete,
  excludesDriveHistory,
  mode,
  cloudFingerprint,
  activeScope,
  scopeEpoch,
  selectedIds,
  normalizedRecipients,
  consentKey,
  localState,
  targetSet,
  exclusions,
  expectedPayload,
}) {
  const inScopeProject = pid => !targetSet || targetSet.has(pid);
  const localProjects = localState
    ? [...localState.projectIds].filter(inScopeProject).sort()
    : null;
  const localResources = localState
    ? [...localState.projectResources.entries()]
        .filter(([pid]) => inScopeProject(pid))
        .flatMap(([pid, resMap]) =>
          [...resMap.values()].map(r => `${pid}\0${r.id}\0${r.hasSrc ? 1 : 0}`))
        .sort()
    : null;
  const localDocs = localState
    ? localState.docEntries.filter(d => inScopeProject(d.projectId)).map(d => d.key).sort()
    : null;
  const localFonts = localState
    ? localState.fonts.map(f => `${f.id}\0${f.signature || ''}\0${f.hasData ? 1 : 0}`).sort()
    : null;

  return encode({
    hasCloudData: !!hasCloudData,
    complete: !!complete,
    excludesDriveHistory: !!excludesDriveHistory,
    mode,
    cloud: cloudFingerprint,
    active: activeScope ? [activeScope.clientId, activeScope.accountId, scopeEpoch ?? null] : null,
    selected: selectedIds ? [...selectedIds].sort() : null,
    recipients: normalizedRecipients,
    crossAccount: consentKey || null,
    localProjects,
    localResources,
    localDocs,
    localFonts,
    exclusions,
    expectedPayload,
  });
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
  const workspacePrefRaw = readWorkspacePrefRaw(storage);
  const pref = readWorkspacePref(storage);
  const activeScope = ctx
    ? { clientId: ctx.clientId, accountId: ctx.accountId }
    : pref
      ? { clientId: pref.clientId, accountId: pref.accountId }
      : null;
  const scopeEpoch = ctx?.connectionEpoch ?? null;
  const normalizedRecipients = normalizeRecipientList(recipients);
  const targetSet = selectedIds ? new Set(selectedIds) : null;
  const inScopeProject = pid => !targetSet || targetSet.has(pid);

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

  const hasAnyCloud = !!activeScope || cloudState.hasCloudData || !!preparedCoverage?.workspaceConfigured;

  // ALWAYS read local state (unless preparedCoverage forbids rereading IDB)
  // so pure local backups still freeze expectedPayload and verify actual ZIP contents.
  const localState = preparedCoverage
    ? null
    : await readLocalState(db, host);

  const contextBinding = captureContextBinding({
    activeScope,
    scopeEpoch,
    contextRef: ctx,
    workspacePrefRaw,
    recipients: normalizedRecipients,
  });

  if (!hasAnyCloud) {
    const emptyExclusions = buildExclusionsFingerprint({
      unavailableAccounts: [],
      missingProjects: [],
      missingDocs: [],
      cloudDrafts: [],
      conflicts: [],
      pendingOperations: [],
      missingResources: [],
      missingFonts: [],
      otherAccounts: [],
    });
    const expectedPayload = buildExpectedPayload({
      localState,
      targetSet,
      missingProjects: [],
      missingDocs: [],
      missingResources: [],
      missingFonts: [],
      cloudDrafts: [],
      conflicts: [],
      activeCloudProjects: [],
      activeCloudResources: [],
      activeCloudFonts: [],
    });
    const fingerprint = buildReportFingerprint({
      hasCloudData: false,
      complete: true,
      excludesDriveHistory: false,
      mode,
      cloudFingerprint: cloudState.fingerprint,
      activeScope: null,
      scopeEpoch: null,
      selectedIds,
      normalizedRecipients,
      consentKey: null,
      localState,
      targetSet,
      exclusions: emptyExclusions,
      expectedPayload,
    });
    return {
      mode,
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
      crossAccountTransfer: { required: false, sources: [], destinations: [], consentKey: null },
      expectedPayload,
      fingerprint,
      scopeEpoch: null,
      activeScope: null,
      targetProjectIds: selectedIds ? [...selectedIds] : null,
      manifestExtension: {},
      _contextBinding: contextBinding,
    };
  }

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
  const activeCloudProjects = new Set();
  const activeCloudDocs = [];
  const activeCloudResources = [];
  const activeCloudFonts = [];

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
      activeCloudProjects.add(p.projectId);
      if (!localState.projectIds.has(p.projectId)) {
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
      } else if (row.remote && !row.remote.deleted && !row.remote.missingRemote && !row.remote.duplicate) {
        activeCloudDocs.push({ projectId: row.projectId, docId: row.docId });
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
        if (r.cloud) {
          linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
          activeCloudResources.push({ projectId: pid, resource: r });
          if (!r.local) {
            missingResources.push({ projectId: pid, resource: r });
          }
        }
      }
      // Also catch res-state entries in ctx.resMeta if projectView didn't include cloud-only project
      if (!view && ctx.resMeta?.has(pid)) {
        const localRes = localState.projectResourceIds.get(pid) || new Set();
        for (const [resId, st] of ctx.resMeta.get(pid)) {
          if (st?.meta && !st.meta.deleted) {
            linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
            const resEntry = { id: resId, name: st.meta.name || resId, cloud: true, local: localRes.has(resId) };
            activeCloudResources.push({ projectId: pid, resource: resEntry });
            if (!localRes.has(resId)) {
              missingResources.push({ projectId: pid, resource: { id: resId, name: st.meta.name || resId, cloud: true, local: false } });
            }
          }
        }
      }
    }

    const unifiedFonts = sync?.fonts?.listUnifiedFonts?.() || [];
    for (const f of unifiedFonts) {
      if (f.cloud) {
        linkedSourceAccounts.add(JSON.stringify([activeScope.clientId, activeScope.accountId]));
        activeCloudFonts.push(f);
        if (!f.local) {
          missingFonts.push(f);
        }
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
            activeCloudProjects.add(p.projectId);
            if (!localState.projectIds.has(p.projectId)) {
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
            if (!localState.docKeys.has(k) && !draftDocKeys.has(k) && !missingDocs.some(d => d.projectId === r.projectId && d.docId === r.docId)) {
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
    consentKey: null,
  };
  const consentKey = buildTransferConsentKey({ activeScope, scopeEpoch, crossAccountTransfer });
  crossAccountTransfer.consentKey = consentKey;

  // For safety ZIP during replace, a frozen local snapshot NEVER includes
  // cloud drafts/data/history (and must not reread IDB per U6).
  const safetyIncomplete = mode === 'safety' && hasAnyCloud;
  const hasGap =
    safetyIncomplete ||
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

  const expectedPayload = buildExpectedPayload({
    localState,
    targetSet,
    missingProjects,
    missingDocs,
    missingResources,
    missingFonts,
    cloudDrafts,
    conflicts,
    activeCloudProjects,
    activeCloudDocs,
    activeCloudResources,
    activeCloudFonts,
  });
  const exclusions = buildExclusionsFingerprint({
    unavailableAccounts,
    missingProjects,
    missingDocs,
    cloudDrafts,
    conflicts,
    pendingOperations,
    missingResources,
    missingFonts,
    otherAccounts,
  });
  const fingerprint = buildReportFingerprint({
    hasCloudData: hasAnyCloud,
    complete,
    excludesDriveHistory: true,
    mode,
    cloudFingerprint: cloudState.fingerprint,
    activeScope,
    scopeEpoch,
    selectedIds,
    normalizedRecipients,
    consentKey,
    localState,
    targetSet,
    exclusions,
    expectedPayload,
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
    expectedPayload,
    fingerprint,
    scopeEpoch,
    activeScope,
    targetProjectIds: selectedIds ? [...selectedIds] : null,
    _contextBinding: contextBinding,
  };
  report.manifestExtension = buildManifestExtension(report);
  return report;
}

export async function materializeMissingForBackup({
  report,
  sync,
  host,
  signal,
  expectedBinding = null,
  storage = globalThis.localStorage,
}) {
  const failures = [];
  const skippedLocalModified = [];
  const binding = expectedBinding || report?._contextBinding || null;
  const expectedScope = binding?.activeScope || report?.activeScope || null;
  const expectedEpoch = binding ? binding.scopeEpoch : (report?.scopeEpoch !== undefined ? report.scopeEpoch : null);
  const expectedCtx = binding ? binding.contextRef : null;

  const ctx = sync?.context;
  if (!ctx || !sync?.online) {
    failures.push({ kind: 'offline', title: 'Google Drive', message: 'Нет подключения к Google Drive для скачивания недостающих данных.' });
    return { failures, skippedLocalModified, sessionChanged: false };
  }

  // Verify context identity & epoch BEFORE starting any download!
  if (
    (expectedCtx && ctx !== expectedCtx) ||
    (expectedScope && (ctx.clientId !== expectedScope.clientId || ctx.accountId !== expectedScope.accountId)) ||
    (expectedEpoch !== null && (ctx.connectionEpoch ?? null) !== expectedEpoch) ||
    (binding && !isContextUnchanged(binding, sync, storage))
  ) {
    const err = sessionChangedError('Активный аккаунт или сеанс Google Drive изменился. Повтори проверку перед скачиванием.');
    failures.push({ kind: 'session', code: err.code, title: 'Google Drive', message: err.message });
    return { failures, skippedLocalModified, sessionChanged: true };
  }

  const initialEpoch = ctx.connectionEpoch ?? null;
  const checkActive = () => {
    signal?.throwIfAborted();
    if (
      sync.context !== ctx ||
      (ctx.connectionEpoch ?? null) !== initialEpoch ||
      !sync.online ||
      (expectedScope && (ctx.clientId !== expectedScope.clientId || ctx.accountId !== expectedScope.accountId)) ||
      (binding && !isContextUnchanged(binding, sync, storage))
    ) {
      throw sessionChangedError('Сеанс Google Drive изменился во время скачивания.');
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
      checkActive();
    } catch (error) {
      if (error?.name === 'AbortError' || error?.code === 'session_changed') {
        failures.push({ kind: 'project', code: error.code, id: entry.projectId, title: entry.name, message: error.message || 'Операция прервана' });
        return { failures, skippedLocalModified, sessionChanged: error?.code === 'session_changed' };
      }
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
      checkActive();
      if (outcome?.skipped) {
        skippedLocalModified.push({ kind: 'doc', id: entry.docId, title: entry.title });
      }
    } catch (error) {
      if (error?.name === 'AbortError' || error?.code === 'session_changed') {
        failures.push({ kind: 'doc', code: error.code, id: entry.docId, title: entry.title, message: error.message || 'Операция прервана' });
        return { failures, skippedLocalModified, sessionChanged: error?.code === 'session_changed' };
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
      checkActive();
    } catch (error) {
      if (error?.name === 'AbortError' || error?.code === 'session_changed') {
        failures.push({ kind: 'resource', code: error.code, id: resource.id, title: resource.name || resource.id, message: error.message || 'Операция прервана' });
        return { failures, skippedLocalModified, sessionChanged: error?.code === 'session_changed' };
      }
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
      checkActive();
    } catch (error) {
      if (error?.name === 'AbortError' || error?.code === 'session_changed') {
        failures.push({ kind: 'font', code: error.code, id: font.id, title: font.family || font.id, message: error.message || 'Операция прервана' });
        return { failures, skippedLocalModified, sessionChanged: error?.code === 'session_changed' };
      }
      failures.push({ kind: 'font', id: font.id, title: font.family || font.id, message: error.message || String(error) });
    }
  }

  return { failures, skippedLocalModified, sessionChanged: false };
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
    const expectedConsentKey = report.crossAccountTransfer?.consentKey || null;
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
      resolve({
        action: choice,
        crossAccountConsent: crossCheck.checked,
        consentKey: crossCheck.checked ? expectedConsentKey : null,
      });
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

function isConsentValid(decision, requiredConsentKey) {
  if (requiredConsentKey === null) return true;
  if (!decision || decision.crossAccountConsent !== true) return false;
  if (decision.consentKey !== undefined && decision.consentKey !== null && decision.consentKey !== requiredConsentKey) {
    return false;
  }
  return true;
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
    const initialBinding = report._contextBinding;
    let approvedConsentKey = null;

    if (!report.needsPrompt) {
      if (!preparedCoverage && !isContextUnchanged(initialBinding, sync, storage)) {
        return {
          ok: false,
          code: 'session_changed',
          reason: 'Активный аккаунт или сеанс Google Drive изменился во время проверки. Повтори проверку перед созданием ZIP.',
          report,
        };
      }
      return {
        ok: true,
        complete: true,
        partial: false,
        entryPoint,
        report,
        manifestExtension: report.manifestExtension,
        verifySnapshot: async snapshotData => verifySnapshotMatches(
          snapshotData,
          report,
          {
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
            approvedConsentKey: null,
            initialBinding,
          },
        ),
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
    if (signal?.aborted) {
      return {
        ok: false,
        cancelled: true,
        reason: 'Создание резервной копии отменено.',
        report,
      };
    }
    if (!decision || decision.action === 'cancel') {
      return {
        ok: false,
        cancelled: true,
        reason: 'Создание резервной копии отменено.',
        report,
      };
    }

    if (!preparedCoverage && !isContextUnchanged(initialBinding, sync, storage)) {
      return {
        ok: false,
        code: 'session_changed',
        reason: 'Активный аккаунт или сеанс Google Drive изменился во время выбора. Повтори проверку перед созданием ZIP.',
        report,
      };
    }

    const initialConsentKey = buildTransferConsentKey(report);
    if (!isConsentValid(decision, initialConsentKey)) {
      return {
        ok: false,
        reason: 'Передача данных между разными облачными аккаунтами не подтверждена.',
        report,
      };
    }
    approvedConsentKey = initialConsentKey;

    if (decision.action === 'download') {
      if (!isContextUnchanged(initialBinding, sync, storage)) {
        return {
          ok: false,
          code: 'session_changed',
          reason: 'Активный аккаунт или сеанс Google Drive изменился перед скачиванием. Повтори проверку перед созданием ZIP.',
          report,
        };
      }
      const { failures, skippedLocalModified, sessionChanged } = await materializeMissingForBackup({
        report,
        sync,
        host,
        signal,
        expectedBinding: initialBinding,
        storage,
      });
      if (sessionChanged || !isContextUnchanged(initialBinding, sync, storage)) {
        return {
          ok: false,
          code: 'session_changed',
          reason: 'Активный аккаунт или сеанс Google Drive изменился во время скачивания. Повтори проверку перед созданием ZIP.',
          report,
          failures,
          skippedLocalModified,
        };
      }
      if (signal?.aborted) {
        return {
          ok: false,
          cancelled: true,
          reason: 'Скачивание прервано. Резервное копирование отменено.',
          report,
          failures,
          skippedLocalModified,
        };
      }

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

      if (
        !isContextUnchanged(initialBinding, sync, storage) ||
        !sameScope(report.activeScope, initialBinding.activeScope) ||
        (report.scopeEpoch ?? null) !== initialBinding.scopeEpoch
      ) {
        return {
          ok: false,
          code: 'session_changed',
          reason: 'Активный аккаунт или сеанс Google Drive изменился во время проверки после скачивания. Повтори проверку перед созданием ZIP.',
          report,
          failures,
          skippedLocalModified,
        };
      }

      const postConsentKey = buildTransferConsentKey(report);
      const needsNewConsent = !!(postConsentKey && postConsentKey !== approvedConsentKey);

      if (failures.length || skippedLocalModified.length || !report.complete || needsNewConsent) {
        const afterDecision = await choose(report, {
          canDownload: false,
          mode,
          failures,
          skippedLocalModified,
        });
        if (signal?.aborted) {
          return {
            ok: false,
            cancelled: true,
            reason: 'Создание резервной копии отменено.',
            report,
            failures,
            skippedLocalModified,
          };
        }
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
        if (!isContextUnchanged(initialBinding, sync, storage)) {
          return {
            ok: false,
            code: 'session_changed',
            reason: 'Активный аккаунт или сеанс Google Drive изменился во время повторного подтверждения. Повтори проверку перед созданием ZIP.',
            report,
            failures,
            skippedLocalModified,
          };
        }
        // NEVER inherit decision.crossAccountConsent on a secondary prompt!
        if (postConsentKey !== null && !isConsentValid(afterDecision, postConsentKey)) {
          return {
            ok: false,
            reason: 'Передача данных между разными облачными аккаунтами не подтверждена для актуального набора получателей.',
            report,
            failures,
            skippedLocalModified,
          };
        }
        approvedConsentKey = postConsentKey;
      }
    }

    if (!preparedCoverage && !isContextUnchanged(initialBinding, sync, storage)) {
      return {
        ok: false,
        code: 'session_changed',
        reason: 'Активный аккаунт или сеанс Google Drive изменился перед созданием ZIP. Повтори проверку.',
        report,
      };
    }

    const finalConsentKey = buildTransferConsentKey(report);
    if (finalConsentKey !== null && finalConsentKey !== approvedConsentKey) {
      return {
        ok: false,
        reason: 'Передача данных между разными облачными аккаунтами не подтверждена для актуального набора получателей.',
        report,
      };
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
      verifySnapshot: async snapshotData => verifySnapshotMatches(
        snapshotData,
        report,
        {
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
          approvedConsentKey,
          initialBinding,
        },
      ),
    };
  };
}

function assertSnapshotShape(snapshotData) {
  if (
    !snapshotData ||
    !Array.isArray(snapshotData.projects) ||
    !Array.isArray(snapshotData.docs) ||
    !Array.isArray(snapshotData.fonts)
  ) {
    throw snapshotIncompleteError('Фактический снимок ZIP неполный или повреждён. Повтори проверку.');
  }
}

function verifyExpectedPayload(snapshotData, expectedPayload, selectedIds) {
  if (!expectedPayload) return;
  const actual = buildSnapshotInventory(snapshotData, selectedIds ?? null);

  const expectedProjectSet = new Set(expectedPayload.projects);
  for (const pid of expectedPayload.projects) {
    if (!actual.projectIds.has(pid)) {
      throw snapshotIncompleteError('В снимок ZIP не попал ожидаемый проект. Повтори проверку.');
    }
  }
  for (const pid of actual.projectIds) {
    if (!expectedProjectSet.has(pid)) {
      throw snapshotDriftError();
    }
  }

  const expectedDocSet = new Set(expectedPayload.docs);
  for (const docKey of expectedPayload.docs) {
    if (!actual.docKeys.has(docKey)) {
      throw snapshotIncompleteError('В снимок ZIP не попал ожидаемый документ. Повтори проверку.');
    }
  }
  for (const docKey of actual.docKeys) {
    if (!expectedDocSet.has(docKey)) {
      throw snapshotDriftError();
    }
  }

  const expectedResourceSet = new Set();
  for (const res of expectedPayload.resources) {
    expectedResourceSet.add(`${res.projectId}\0${res.id}`);
    const actualResMap = actual.projectResources.get(res.projectId);
    const actualRes = actualResMap?.get(res.id);
    if (!actualRes) {
      throw snapshotIncompleteError('В снимок ZIP не попал ожидаемый ресурс проекта. Повтори проверку.');
    }
    if ((res.requireSrc || actualRes.srcDefined) && !actualRes.hasSrc) {
      throw snapshotIncompleteError('В снимок ZIP попал ресурс проекта без данных. Повтори проверку.');
    }
  }
  for (const [pid, resMap] of actual.projectResources) {
    for (const rid of resMap.keys()) {
      if (!expectedResourceSet.has(`${pid}\0${rid}`)) {
        throw snapshotDriftError();
      }
    }
  }

  const matchedActualFonts = new Set();
  for (const font of expectedPayload.fonts) {
    const matched = actual.fontsById.get(font.id) || (font.signature ? actual.fontsBySig.get(font.signature) : null);
    if (!matched) {
      throw snapshotIncompleteError('В снимок ZIP не попал ожидаемый шрифт. Повтори проверку.');
    }
    if ((font.requireData || matched.dataDefined) && !matched.hasData) {
      throw snapshotIncompleteError('В снимок ZIP попал шрифт без встроенных данных. Повтори проверку.');
    }
    matchedActualFonts.add(matched);
  }
  for (const font of actual.fonts) {
    if (!matchedActualFonts.has(font)) {
      throw snapshotDriftError();
    }
  }
}

async function verifySnapshotMatches(snapshotData, expectedReport, opts) {
  if (opts.preparedCoverage) {
    if (snapshotData) assertSnapshotShape(snapshotData);
    return true;
  }

  const binding = opts.initialBinding || expectedReport?._contextBinding || null;
  if (!isContextUnchanged(binding, opts.sync, opts.storage)) {
    throw sessionChangedError();
  }

  assertSnapshotShape(snapshotData);

  const fresh = await inspectBackupCompleteness({
    db: opts.db,
    sync: opts.sync,
    host: opts.host,
    manager: opts.manager,
    storage: opts.storage,
    selectedIds: opts.selectedIds,
    recipients: opts.recipients,
    mode: opts.mode,
    preparedCoverage: null,
    projectView: opts.projectView,
  });

  if (
    !isContextUnchanged(binding, opts.sync, opts.storage) ||
    !sameScope(fresh.activeScope, expectedReport?.activeScope) ||
    (fresh.scopeEpoch ?? null) !== (expectedReport?.scopeEpoch ?? null)
  ) {
    throw sessionChangedError();
  }

  const expectedConsent = opts.approvedConsentKey !== undefined
    ? opts.approvedConsentKey
    : buildTransferConsentKey(expectedReport);
  const freshConsent = buildTransferConsentKey(fresh);
  if (freshConsent !== expectedConsent) {
    throw sessionChangedError('Требуется новое подтверждение передачи между аккаунтами. Повтори проверку.');
  }

  if (
    !!fresh.hasCloudData !== !!expectedReport?.hasCloudData ||
    fresh.fingerprint !== expectedReport?.fingerprint
  ) {
    throw snapshotDriftError();
  }

  verifyExpectedPayload(snapshotData, expectedReport.expectedPayload, opts.selectedIds);
  return true;
}
