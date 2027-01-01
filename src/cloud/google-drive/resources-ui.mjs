import { libraryMenu, fontSamples } from '../../editor/home-library.mjs';
import { icon, node, when } from './library-view.mjs';
import { advice } from './library-feedback.mjs';
import { buildUnifiedResourceView, compareManualOrder, computeManualReorderUpdates, wouldCreateFolderCycle } from './resource-metadata.mjs';
import { decodeDataUrl, readDedupStats } from './asset-blobs.mjs';
import { createBackupPreflight } from './backup-preflight.mjs';

const $ = s => document.querySelector(s);

const statusSymbols = {
  both: 'synced',
  cloud: 'cloud',
  cached: 'synced',
  pinned: 'pin',
  local: 'device',
  pending: 'clock',
  busy: 'refresh',
  error: 'alert',
  conflict: 'alert',
};

const statusTitles = {
  both: 'На устройстве и в облаке',
  cloud: 'Только в облаке (скачается при использовании)',
  cached: 'Временная копия на устройстве',
  pinned: 'Сохранено для работы офлайн',
  local: 'Только на устройстве',
  pending: 'Ожидает синхронизации',
  busy: 'Выполняется загрузка',
  error: 'Ошибка синхронизации',
  conflict: 'Есть конфликт версий',
};

const shortLabels = {
  both: 'В облаке',
  cloud: 'В облаке',
  cached: 'Временно',
  pinned: 'Офлайн',
  local: 'На устройстве',
  pending: 'Ожидает',
  busy: 'Загрузка…',
  error: 'Ошибка',
  conflict: 'Конфликт',
};

const formatBytes = n => {
  const v = Number(n || 0);
  const i = v < 1000 ? 0 : v < 1e6 ? 1 : v < 1e9 ? 2 : 3;
  return (v / 1000 ** i).toLocaleString('ru', { maximumFractionDigits: i ? 1 : 0 }) + ' ' + ['Б', 'КБ', 'МБ', 'ГБ'][i];
};

const weightLabel = (weight, style = 'normal') => {
  const labels = {
    100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular',
    500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black',
  };
  return (labels[Number(weight)] || String(weight)) + (style === 'italic' ? ' Italic' : '');
};

export function createResourcesUI({ host, sync, manager, multi, editor, menu, button, grid, search, sort, filter, update }) {
  const thumbUrls = new Map();
  const thumbPending = new Map();
  const thumbFailures = new Map();
  const thumbRetryTimers = new Map();
  let lastThumbScopeKey = '';
  let lastOnlineState = null;
  let folderClickTimer = null;
  const clearFolderClickTimer = () => {
    if (folderClickTimer) {
      clearTimeout(folderClickTimer);
      folderClickTimer = null;
    }
  };
  const isCoarsePointer = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const THUMB_BACKOFF_MS = [1200, 3500, 8000];
  const loadingFonts = new Map();
  const fontErrors = new Map();
  const selectedIds = new Set();
  let currentProjectId = null;
  let lastAnchorId = null;
  let visibleFolders = [];
  let visibleResources = [];
  let lastGridSignature = '';
  let inResourceTab = false;
  let lastCardSort = 'updated-desc';
  const RES_SORT_KEY = 'kartochnaya-resource-sort';
  const RES_DRAG_MIME = 'application/x-kartochnaya-res-drag';
  let lastResourceSort = (() => {
    try { return localStorage.getItem(RES_SORT_KEY) || 'updated-desc'; } catch { return 'updated-desc'; }
  })();
  let dragState = null;

  let manualSortOption = sort?.querySelector('option[value="manual"]') || null;
  if (sort && !manualSortOption) {
    manualSortOption = new Option('Вручную', 'manual');
    manualSortOption.dataset.resourceOnly = '1';
    manualSortOption.hidden = true;
    manualSortOption.disabled = true;
    sort.append(manualSortOption);
  }
  sort?.addEventListener('change', () => {
    if (host.currentFilter?.() === 'resource') {
      lastResourceSort = sort.value;
      try { localStorage.setItem(RES_SORT_KEY, lastResourceSort); } catch {}
    } else if (sort.value !== 'manual') {
      lastCardSort = sort.value;
    }
  });

  // Selection banner for resources tab
  const selBanner = node('div', null, 'ws-selection ws-res-selection');
  selBanner.hidden = true;
  const selCount = node('strong');
  const selAllBtn = button('grid', 'Выбрать все', () => {
    for (const r of visibleResources) selectedIds.add(r.id);
    paintSelection();
  });
  const selClearBtn = button('close', 'Снять выделение', () => clearSelection());
  selBanner.append(selCount, selAllBtn, selClearBtn);
  grid.before(selBanner);

  // Fullscreen preview dialog
  const previewDialog = node('dialog', null, 'ws-dialog ws-resource-preview');
  previewDialog.id = 'resourcePreviewDialog';
  previewDialog.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Escape') previewDialog.close();
  };
  document.body.append(previewDialog);

  // Move dialog
  const moveDialog = node('dialog', null, 'ws-confirm ws-resource-move');
  moveDialog.id = 'resourceMoveDialog';
  moveDialog.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Escape') moveDialog.close();
  };
  document.body.append(moveDialog);

  // Resource/folder conflict dialog
  const conflictDialog = node('dialog', null, 'ws-dialog ws-resource-conflict');
  conflictDialog.id = 'resourceConflictDialog';
  conflictDialog.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Escape') conflictDialog.close();
  };
  document.body.append(conflictDialog);

  function clearSelection(resetGrid = false) {
    selectedIds.clear();
    lastAnchorId = null;
    if (resetGrid) {
      lastGridSignature = '';
      if (inResourceTab) {
        inResourceTab = false;
        if (manualSortOption) {
          manualSortOption.hidden = true;
          manualSortOption.disabled = true;
        }
        if (sort && sort.value === 'manual') sort.value = lastCardSort || 'updated-desc';
      }
    }
    paintSelection();
  }

  function paintSelection() {
    const active = selectedIds.size > 0 && host.currentFilter?.() === 'resource';
    selBanner.hidden = !active;
    if (active) selCount.textContent = `Выбрано ресурсов: ${selectedIds.size}`;
    for (const card of grid.querySelectorAll('.asset-card[data-assetid]')) {
      const id = card.dataset.assetid;
      const picked = selectedIds.has(id);
      card.classList.toggle('is-selected', picked);
      const box = card.querySelector('.ws-res-check');
      if (box) box.checked = picked;
    }
  }

  function resolveProjectId(preferredProjectId = null) {
    const cur = host.current?.();
    if (cur) return cur;
    const all = sync.projects();
    if (!all.length) return null;
    const preferred = preferredProjectId || host.getResourceFolderProjectId?.() || null;
    if (preferred && all.some(p => p.id === preferred)) return preferred;
    return all[0]?.id || null;
  }

  function projectView(projectId) {
    const ctx = sync.context;
    const localProject = host.projectList().find(p => p.id === projectId) || null;
    const cloudFolders = ctx?.folderMeta?.get(projectId) || new Map();
    const cloudResources = ctx?.resMeta?.get(projectId) || new Map();
    const cachedAssetShas = ctx?.cachedAssetShas || new Set();
    const optOutIds = ctx?.resOptOut?.get(projectId) || new Set();
    return buildUnifiedResourceView({
      projectId,
      localProject,
      cloudFolders,
      cloudResources,
      cachedAssetShas,
      optOutIds,
    });
  }

  function thumbScopeKey() {
    return `${sync.context?.clientId || ''}:${sync.context?.accountId || ''}`;
  }

  function ensureThumbScope() {
    const scope = thumbScopeKey();
    if (scope === lastThumbScopeKey) return scope;
    lastThumbScopeKey = scope;
    thumbUrls.clear();
    thumbPending.clear();
    thumbFailures.clear();
    for (const timer of thumbRetryTimers.values()) clearTimeout(timer);
    thumbRetryTimers.clear();
    return scope;
  }

  function clearNonPermanentThumbFailures() {
    for (const [k, info] of thumbFailures) {
      if (!info.permanent) thumbFailures.delete(k);
    }
  }

  function thumbCacheKey(projectId, resource) {
    const scope = ensureThumbScope();
    const thumbId = resource.thumbId || resource.cloud?.thumbId || '';
    const assetSha = resource.assetSha || resource.cloud?.assetSha || '';
    const thumbSha = resource.thumbSha || resource.cloud?.thumbSha || '';
    return `${scope}:${projectId}:${resource.id}:${thumbId}:${assetSha}:${thumbSha}`;
  }

  function isPermanentThumbError(err) {
    if (!err) return false;
    if (err.status === 404 || err.status === 403 || err.code === 'forbidden') return true;
    const msg = String(err.message || '');
    return /не прошла проверку|SHA-256/i.test(msg);
  }

  function markThumbState(img, state) {
    if (!img) return;
    img.dataset.thumbState = state;
    const box = img.closest('.project-thumb, .folder-preview-cell, .assets-preview');
    if (!box) return;
    box.classList.toggle('is-thumb-loading', state === 'loading');
    box.classList.toggle('is-thumb-ready', state === 'ready');
    box.classList.toggle('is-thumb-error', state === 'error');
  }

  function applyThumbUrl(img, url) {
    if (!img || !url) return;
    img.onload = () => {
      if (img.naturalWidth > 0) markThumbState(img, 'ready');
      else markThumbState(img, 'error');
    };
    img.onerror = () => {
      img.removeAttribute('src');
      markThumbState(img, 'error');
    };
    img.src = url;
    if (img.complete && img.naturalWidth > 0) markThumbState(img, 'ready');
  }

  function scheduleThumbRetry(key, img, projectId, resource, delay) {
    if (thumbRetryTimers.has(key)) return;
    const scopeAtStart = thumbScopeKey();
    const timer = setTimeout(() => {
      thumbRetryTimers.delete(key);
      if (!img.isConnected || !sync.online || thumbScopeKey() !== scopeAtStart) return;
      hydrateThumb(img, projectId, resource, { eager: true });
    }, delay);
    thumbRetryTimers.set(key, timer);
  }

  function requestThumbUrl(projectId, resource, img = null) {
    if (resource.local?.src) return Promise.resolve(resource.local.src);
    if (!sync.context) return Promise.resolve(null);
    const key = thumbCacheKey(projectId, resource);
    if (thumbUrls.has(key)) return Promise.resolve(thumbUrls.get(key));
    const fail = thumbFailures.get(key);
    if (fail?.permanent) return Promise.resolve(null);
    if (fail && Date.now() < fail.nextAt) {
      if (img && fail.attempts < THUMB_BACKOFF_MS.length) {
        scheduleThumbRetry(key, img, projectId, resource, Math.max(50, fail.nextAt - Date.now()));
      }
      return Promise.resolve(null);
    }
    if (thumbPending.has(key)) return thumbPending.get(key);
    const scopeAtStart = thumbScopeKey();
    const p = sync.resources.loadThumbnailUrl(projectId, resource.id)
      .then(url => {
        if (url && thumbScopeKey() === scopeAtStart) {
          thumbUrls.set(key, url);
          thumbFailures.delete(key);
        }
        return url;
      })
      .catch(err => {
        if (thumbScopeKey() === scopeAtStart) {
          const prev = thumbFailures.get(key);
          const attempts = (prev?.attempts || 0) + 1;
          const permanent = isPermanentThumbError(err) || attempts >= THUMB_BACKOFF_MS.length;
          const delay = THUMB_BACKOFF_MS[Math.min(attempts - 1, THUMB_BACKOFF_MS.length - 1)];
          thumbFailures.set(key, {
            attempts,
            nextAt: permanent ? Infinity : Date.now() + delay,
            permanent,
          });
          if (!permanent && img && img.isConnected && sync.online) {
            scheduleThumbRetry(key, img, projectId, resource, delay);
          }
        }
        return null;
      })
      .finally(() => thumbPending.delete(key));
    thumbPending.set(key, p);
    return p;
  }

  let libraryThumbObserver = null;
  let popoverThumbObserver = null;
  const observedThumbs = new WeakMap();

  function makeThumbObserver(rootEl = null, rootMargin = '240px') {
    if (typeof IntersectionObserver !== 'function') return null;
    const obs = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = entry.target;
        const meta = observedThumbs.get(img);
        obs.unobserve(img);
        if (!meta || !img.isConnected) continue;
        observedThumbs.delete(img);
        void loadAndApplyThumb(img, meta.projectId, meta.resource);
      }
    }, { root: rootEl, rootMargin });
    return obs;
  }

  function ensureLibraryThumbObserver() {
    if (!libraryThumbObserver) libraryThumbObserver = makeThumbObserver(null, '240px');
    return libraryThumbObserver;
  }

  function ensurePopoverThumbObserver() {
    const popGrid = $('#assetsPopoverGrid');
    if (!popoverThumbObserver) popoverThumbObserver = makeThumbObserver(popGrid || null, '120px');
    return popoverThumbObserver;
  }

  function loadAndApplyThumb(img, projectId, resource) {
    return requestThumbUrl(projectId, resource, img).then(url => {
      if (!img.isConnected) return false;
      if (url) {
        applyThumbUrl(img, url);
        return true;
      }
      const key = thumbCacheKey(projectId, resource);
      const fail = thumbFailures.get(key);
      if (fail?.permanent || (!resource.thumbId && !resource.cloud?.thumbId && !resource.hasCached)) {
        markThumbState(img, 'error');
      } else if (!sync.online) {
        markThumbState(img, 'pending');
      } else {
        markThumbState(img, 'loading');
      }
      return false;
    });
  }

  function hydrateThumb(img, projectId, resource, { eager = false, observer = null, pendingList = null } = {}) {
    img._thumbMeta = { projectId, resource };
    if (resource.local?.src) {
      applyThumbUrl(img, resource.local.src);
      return;
    }
    const thumbId = resource.thumbId || resource.cloud?.thumbId;
    if (!sync.context) {
      if (thumbId || resource.hasCached) markThumbState(img, 'pending');
      else markThumbState(img, 'empty');
      return;
    }
    const key = thumbCacheKey(projectId, resource);
    if (thumbUrls.has(key)) {
      applyThumbUrl(img, thumbUrls.get(key));
      return;
    }
    if (!thumbId && !resource.hasCached) {
      markThumbState(img, 'empty');
      return;
    }
    const fail = thumbFailures.get(key);
    if (fail?.permanent) {
      markThumbState(img, 'error');
      return;
    }
    markThumbState(img, sync.online || resource.hasCached ? 'loading' : 'pending');
    if (!sync.online && !resource.hasCached) {
      // Still attempt local IDB cloud_thumbs cache once; if absent, mark pending for later rehydration
      void loadAndApplyThumb(img, projectId, resource);
      return;
    }
    if (eager || !observer) {
      void loadAndApplyThumb(img, projectId, resource);
      return;
    }
    if (pendingList) {
      pendingList.push(img);
      return;
    }
    observedThumbs.set(img, { projectId, resource });
    observer.observe(img);
  }

  function rehydratePendingThumbs(container, observer, { eagerLimit = 0 } = {}) {
    if (!container || !sync.context) return;
    let eagerCount = 0;
    const eagerTasks = [];
    for (const img of container.querySelectorAll('img[data-thumb-state="pending"], img[data-thumb-state="loading"], img[data-thumb-state="error"]')) {
      const meta = img._thumbMeta;
      if (!meta || !img.isConnected) continue;
      const key = thumbCacheKey(meta.projectId, meta.resource);
      if (thumbUrls.has(key)) {
        applyThumbUrl(img, thumbUrls.get(key));
        continue;
      }
      const fail = thumbFailures.get(key);
      if (fail?.permanent) continue;
      if (!sync.online && !meta.resource.hasCached) continue;
      if (eagerCount < eagerLimit) {
        eagerCount++;
        eagerTasks.push({ img, meta });
      } else if (observer) {
        observedThumbs.set(img, meta);
        observer.observe(img);
      } else {
        eagerTasks.push({ img, meta });
      }
    }
    if (eagerTasks.length) {
      void runThumbPool(eagerTasks, 4, ({ img, meta }) => loadAndApplyThumb(img, meta.projectId, meta.resource));
    }
  }

  async function runThumbPool(items, concurrency, fn) {
    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (idx < items.length) {
        const cur = items[idx++];
        await fn(cur).catch(() => {});
      }
    });
    await Promise.all(workers);
  }

  function installTouchTapGuard(container) {
    if (!container || container.dataset.tapGuardInstalled) return container?._tapGuard;
    container.dataset.tapGuardInstalled = '1';
    let down = null;
    let moved = false;
    let lastType = '';
    container.addEventListener('pointerdown', e => {
      lastType = e.pointerType || '';
      down = { id: e.pointerId, x: e.clientX, y: e.clientY };
      moved = false;
    }, { passive: true });
    container.addEventListener('pointermove', e => {
      if (!down || e.pointerId !== down.id) return;
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) moved = true;
    }, { passive: true });
    const resetSoon = () => {
      down = null;
      setTimeout(() => { moved = false; }, 0);
    };
    container.addEventListener('pointercancel', resetSoon, { passive: true });
    container.addEventListener('pointerup', () => { down = null; setTimeout(() => { moved = false; }, 50); }, { passive: true });
    const guard = {
      wasMoved: () => moved,
      lastPointerType: () => lastType,
    };
    container._tapGuard = guard;
    return guard;
  }

  const gridTapGuard = installTouchTapGuard(grid);

  window.addEventListener('online', () => {
    clearNonPermanentThumbFailures();
    if (grid.classList.contains('resource-grid')) {
      rehydratePendingThumbs(grid, ensureLibraryThumbObserver());
    }
    const pop = $('#assetsPopover');
    const popGrid = $('#assetsPopoverGrid');
    if (pop && !pop.classList.contains('hidden') && popGrid) {
      rehydratePendingThumbs(popGrid, ensurePopoverThumbObserver(), { eagerLimit: 12 });
    }
  });

  function resourceBadge(status, titleText, extraText = '') {
    const badge = node('span', null, `ws-status ws-${status === 'cached' ? 'both' : status}`);
    badge.innerHTML = icon(statusSymbols[status] || 'device');
    badge.append(document.createTextNode(extraText || shortLabels[status] || ''));
    badge.title = titleText || statusTitles[status] || '';
    badge.setAttribute('aria-label', badge.title);
    return badge;
  }

  function trackResourceJob(mode, label, total, onRetry = null) {
    const job = {
      mode,
      label,
      total,
      success: 0,
      skips: [],
      failed: [],
      stage: '',
      result: '',
      finished: false,
      context: sync.context,
      onRetry,
    };
    const refreshTasks = multi.trackJob(job);
    return { job, refreshTasks };
  }

  async function runBulkResourceAction(mode, projectId, items) {
    const ctx = sync.context;
    const labelsMap = {
      upload: 'Отправка ресурсов в Google Drive',
      pin: 'Сохранение ресурсов на устройстве',
      unpin: 'Разрешение автоочистки ресурсов',
      device: 'Удаление ресурсов с устройства',
      detach: 'Удаление ресурсов из облака',
      delete: 'Удаление ресурсов',
    };
    const { job, refreshTasks } = trackResourceJob(
      `res-${mode}`,
      labelsMap[mode] || 'Операция с ресурсами',
      items.length,
      () => runBulkResourceAction(mode, projectId, items),
    );
    let dedupSaved = 0;
    const beforeDedup = ctx ? await readDedupStats(host.db(), { clientId: ctx.clientId, accountId: ctx.accountId }).catch(() => null) : null;
    try {
      for (const item of items) {
        if (job.cancelled || ctx !== sync.context) { job.cancelled = true; break; }
        job.stage = item.name;
        refreshTasks();
        try {
          if (mode === 'upload') {
            if (!item.local) { job.skips.push([item.name, 'Нет на устройстве']); }
            else { await sync.resources.uploadResources(projectId, [item.id]); job.success++; }
          } else if (mode === 'pin') {
            await sync.resources.pinResources(projectId, [item.id]);
            job.success++;
          } else if (mode === 'unpin') {
            await sync.resources.unpinResources(projectId, [item.id]);
            job.success++;
          } else if (mode === 'device') {
            await sync.resources.removeFromDevice(projectId, [item.id]);
            job.success++;
          } else if (mode === 'detach') {
            await sync.resources.removeFromCloud(projectId, [item.id]);
            job.queued = (job.queued || 0) + 1;
          } else if (mode === 'delete') {
            if (await sync.resources.deleteCompletely(projectId, [item.id])) job.queued = (job.queued || 0) + 1;
            else job.success++;
          }
        } catch (err) {
          job.failed.push({ title: item.name, message: advice(err) });
        }
        refreshTasks();
      }
      if (mode === 'upload' && ctx) {
        const afterDedup = await readDedupStats(host.db(), { clientId: ctx.clientId, accountId: ctx.accountId }).catch(() => null);
        dedupSaved = Math.max(0, Number(afterDedup?.avoidedUploadBytes || 0) - Number(beforeDedup?.avoidedUploadBytes || 0));
      }
      job.result = [
        `Готово: ${job.success}`,
        job.queued ? 'ожидают подтверждения Drive — '+job.queued : '',
        job.skips.length ? `пропущено: ${job.skips.length}` : '',
        job.failed.length ? `ошибок: ${job.failed.length}` : '',
        dedupSaved > 0 ? `сэкономлено дедупликацией: ${formatBytes(dedupSaved)}` : '',
      ].filter(Boolean).join(' · ');
    } finally {
      job.finished = true;
      job.stage = '';
      refreshTasks();
      update();
    }
  }

  async function openPreview(projectId, resource) {
    previewDialog.replaceChildren(
      node('header', null, 'ws-dialog-head'),
      node('div', null, 'ws-preview-body'),
      node('footer', null, 'ws-dialog-actions'),
    );
    const head = previewDialog.querySelector('header');
    const body = previewDialog.querySelector('.ws-preview-body');
    const footer = previewDialog.querySelector('footer');
    head.append(node('h2', resource.name), button('close', 'Закрыть', () => previewDialog.close()));
    const statusP = node('p', resource.local ? 'Локальная копия' : 'Загружаем полноразмерный ресурс из Google Drive…', 'muted');
    const imgWrap = node('div', null, 'ws-preview-stage');
    const img = node('img');
    img.alt = resource.name;
    imgWrap.append(img);
    const metaP = node('p', `${resource.width || '?'} × ${resource.height || '?'} · ${resource.size ? formatBytes(resource.size) : '—'} · ${statusTitles[resource.status] || ''}`, 'muted');
    body.append(statusP, imgWrap, metaP);

    const useBtn = button('plus', 'Использовать в редакторе', async () => {
      previewDialog.close();
      await useInEditor(projectId, resource);
    }, 'btn btn-primary');
    const dlBtn = button('save', 'Скачать', async () => {
      try {
        const data = await sync.resources.ensureResourceData(projectId, resource.id);
        const decoded = decodeDataUrl(data.src);
        const blob = new Blob([decoded.bytes], { type: decoded.mime });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = resource.name || 'resource.webp';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      } catch (e) { host.notify(advice(e)); }
    }, 'btn btn-outline');
    footer.append(useBtn, dlBtn, button('close', 'Закрыть', () => previewDialog.close(), 'btn btn-outline'));
    previewDialog.showModal();

    if (resource.local?.src) {
      img.src = resource.local.src;
      statusP.textContent = `${statusTitles[resource.status] || ''}`;
      return;
    }
    const thumbKey = thumbCacheKey(projectId, resource);
    if (thumbUrls.has(thumbKey)) img.src = thumbUrls.get(thumbKey);
    try {
      const loaded = await sync.resources.ensureResourceData(projectId, resource.id);
      if (!previewDialog.open) return;
      img.src = loaded.src;
      statusP.textContent = loaded.fromLocal ? 'Локальная копия' : 'Загружено и проверено (SHA-256)';
      metaP.textContent = `${loaded.width || resource.width || '?'} × ${loaded.height || resource.height || '?'} · ${formatBytes(loaded.bytes?.byteLength || resource.size)}`;
    } catch (err) {
      if (previewDialog.open) statusP.textContent = advice(err);
    }
  }

  function openMoveDialog(projectId, { mode, items, folder = null }) {
    const view = projectView(projectId);
    const folders = view.folders;
    const isFolder = mode === 'folder' && folder;
    moveDialog.replaceChildren(
      node('h2', isFolder ? `Переместить папку «${folder.name}»` : `Переместить (${items.length})`),
      node('p', 'Выбери папку назначения:', 'muted'),
    );
    const select = node('select', null, 'ws-move-select');
    select.add(new Option('Корень библиотеки ресурсов', ''));
    const buildPath = f => {
      const parts = [];
      const seen = new Set();
      let cur = f;
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        parts.unshift(cur.name);
        cur = folders.find(x => x.id === cur.effectiveParentId);
      }
      return parts.join(' / ');
    };
    const sorted = folders.slice().sort((a, b) => buildPath(a).localeCompare(buildPath(b), 'ru'));
    for (const f of sorted) {
      if (isFolder && wouldCreateFolderCycle(folders, folder.id, f.id)) continue;
      select.add(new Option(buildPath(f), f.id));
    }
    if (isFolder) select.value = folder.effectiveParentId || '';
    else if (items.length === 1) select.value = items[0].effectiveFolderId || '';

    const footer = node('footer');
    const cancelBtn = node('button', 'Отмена');
    cancelBtn.type = 'button';
    cancelBtn.onclick = () => moveDialog.close();
    const okBtn = node('button', 'Переместить', 'primary');
    okBtn.type = 'button';
    okBtn.onclick = async () => {
      const targetId = select.value;
      moveDialog.close();
      try {
        if (isFolder) {
          await sync.resources.moveFolder(projectId, folder.id, targetId);
          host.notify('Папка перемещена.');
        } else {
          await sync.resources.moveResources(projectId, items.map(i => i.id), targetId);
          clearSelection();
          host.notify(items.length > 1 ? `Перемещено ресурсов: ${items.length}` : 'Ресурс перемещён.');
        }
      } catch (err) {
        host.notify(advice(err));
      }
    };
    footer.append(cancelBtn, okBtn);
    moveDialog.append(select, footer);
    moveDialog.showModal();
    select.focus();
  }

  function openResourceConflictDialog(projectId, entity, isFolder = false) {
    const conflict = entity.conflict;
    if (!conflict) return;
    const versions = conflict.versions || [];
    const vLocal = versions[0] || {};
    const vCloud = versions.find(v => v.id !== 'local') || versions[1] || entity.cloud || {};
    conflictDialog.replaceChildren(
      node('header', null, 'ws-dialog-head'),
      node('div', null, 'ws-conflict-body'),
      node('footer', null, 'ws-dialog-actions'),
    );
    conflictDialog.querySelector('header').append(
      node('h2', `Конфликт: ${entity.name}`),
      button('close', 'Закрыть', () => conflictDialog.close()),
    );
    const body = conflictDialog.querySelector('.ws-conflict-body');
    body.append(node('p', conflict.kind === 'delete-vs-edit'
      ? 'На одном устройстве объект был удалён, а на другом изменён или перемещён.'
      : 'Обнаружены конкурирующие изменения на разных устройствах. Выбери нужный вариант:'));

    const cards = node('div', null, 'ws-conflict-cards');
    const describe = (title, v) => {
      const box = node('article', null, 'ws-conflict-card');
      box.append(node('strong', title));
      box.append(node('p', `Название: ${v.name || '—'}`));
      if (!isFolder && v.size) box.append(node('p', `Размер: ${formatBytes(v.size)}`));
      if (v.deleted) box.append(node('p', 'Состояние: Удалён', 'ws-error'));
      else if (v.updatedAt) box.append(node('p', `Изменён: ${when(v.updatedAt)}`));
      return box;
    };
    cards.append(describe('Вариант 1 (устройство / ветка A)', vLocal), describe('Вариант 2 (облако / ветка B)', vCloud));
    body.append(cards);

    const footer = conflictDialog.querySelector('footer');
    const resolveWith = async choice => {
      conflictDialog.close();
      try {
        if (isFolder) await sync.resources.resolveFolderConflict(projectId, entity.id, choice);
        else await sync.resources.resolveResourceConflict(projectId, entity.id, choice);
        host.notify('Конфликт разрешён.');
      } catch (err) {
        host.notify(advice(err));
      }
    };
    footer.append(
      button('device', 'Оставить вариант 1', () => resolveWith('keep-local'), 'btn btn-outline'),
      button('cloud', 'Взять вариант 2', () => resolveWith('keep-cloud'), 'btn btn-outline'),
    );
    if (!isFolder && conflict.kind !== 'delete-vs-edit') {
      footer.append(button('copy', 'Сохранить оба', () => resolveWith('keep-both'), 'btn btn-primary'));
    }
    conflictDialog.showModal();
  }

  function editInlineName(entity, label, isFolder, projectId) {
    if (!label || label.querySelector('textarea')) return;
    const original = entity.name || '';
    const card = label.closest('.project-card');
    const prevDraggable = card ? card.draggable : false;
    if (card) {
      card.draggable = false;
      card.dataset.renaming = '1';
    }
    const textarea = document.createElement('textarea');
    textarea.className = 'project-title-edit';
    textarea.rows = 2;
    textarea.maxLength = isFolder ? 100 : 180;
    textarea.value = original;
    textarea.setAttribute('aria-label', isFolder ? 'Название папки' : 'Название ресурса');
    label.textContent = '';
    label.append(textarea);

    for (const evName of ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick']) {
      textarea.addEventListener(evName, e => e.stopPropagation());
    }
    textarea.addEventListener('dragstart', e => {
      e.preventDefault();
      e.stopPropagation();
    });

    let done = false;
    const restoreCard = () => {
      if (card) {
        delete card.dataset.renaming;
        card.draggable = prevDraggable;
      }
    };
    const finish = async (commit = true) => {
      if (done) return;
      done = true;
      const next = textarea.value.trim();
      if (commit && next && next !== original) {
        try {
          if (isFolder) await sync.resources.renameFolder(projectId, entity.id, next);
          else await sync.resources.renameResource(projectId, entity.id, next);
          host.notify('Название сохранено.');
        } catch (err) {
          host.notify(advice(err));
        }
      }
      textarea.remove();
      restoreCard();
      lastGridSignature = '';
      host.render();
    };
    textarea.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); void finish(false); }
    });
    textarea.addEventListener('blur', () => { if (textarea.isConnected) void finish(true); }, { once: true });
    textarea.focus();
    textarea.select();
  }

  async function useInEditor(projectId, resource) {
    try {
      if (!resource.local?.src) host.notify('Загружаем ресурс из Google Drive…');
      const data = await sync.resources.ensureResourceData(projectId, resource.id);
      await host.insertLoadedResource({
        id: resource.id,
        projectId,
        name: data.name || resource.name,
        src: data.src,
        width: data.width || resource.width,
        height: data.height || resource.height,
      });
    } catch (err) {
      host.notify(advice(err));
    }
  }

  const wsMenuSymbols = {
    plus: '\ue145',
    right: '\ue8f4',
    edit: '\uf097',
    folder: '\ue9a1',
    copy: '\ue14d',
    save: '\uf090',
    cloud: '\ue2c3',
    pin: '\uf027',
    refresh: '\ue5d5',
    device: '\ue326',
    trash: '\ue92e',
    alert: '\uf083',
    close: '\ue5cd',
  };
  function showMenu(anchor, buildFn, point = null) {
    const isDesktop = typeof matchMedia === 'undefined' || !matchMedia('(max-width:760px)').matches;
    const info = node('section');
    menu.replaceChildren(info);
    menu.classList.toggle('ws-menu-editor',!!anchor.closest('#assetsPopover'));
    menu.classList.toggle('ws-menu-desktop', isDesktop);
    const ctx = sync.context;
    const item = (symbol, text, fn, style) => {
      const b = button(symbol, text, () => {
        menu.close();
        if (ctx === sync.context) void fn();
      }, style);
      if (isDesktop && wsMenuSymbols[symbol]) {
        const glyph = document.createElement('span');
        glyph.className = 'ds-symbol';
        glyph.setAttribute('aria-hidden', 'true');
        glyph.textContent = wsMenuSymbols[symbol];
        const svg = b.querySelector('svg');
        if (svg) svg.replaceWith(glyph);
        else b.prepend(glyph);
      }
      info.append(b);
      return b;
    };
    const divider = () => info.append(node('hr'));
    buildFn({ info, item, divider, isDesktop });
    if (!isDesktop) item('close', 'Закрыть', () => {});
    menu.addEventListener('close', () => menu.classList.remove('ws-menu-desktop','ws-menu-editor'), { once: true });
    menu.showModal();
    info.querySelector('button')?.focus();
    menu.scrollTop = 0;
    const pad = 8;
    const mw = menu.offsetWidth || 236;
    const mh = menu.offsetHeight || 260;
    if (isDesktop && point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      menu.style.left = Math.max(pad, Math.min(innerWidth - mw - pad, point.x)) + 'px';
      menu.style.top = Math.max(pad, Math.min(innerHeight - mh - pad, point.y)) + 'px';
    } else {
      const box = anchor.getBoundingClientRect();
      menu.style.left = Math.max(pad, Math.min(innerWidth - mw - pad, box.right - mw)) + 'px';
      menu.style.top = Math.max(pad, Math.min(innerHeight - mh - pad, box.bottom + 4)) + 'px';
    }
  }

  function detailsResource(projectId, resource, anchor, card, point = null) {
    const group = selectedIds.has(resource.id) && selectedIds.size > 1
      ? visibleResources.filter(r => selectedIds.has(r.id))
      : [resource];
    const isGroup = group.length > 1;
    const ctx = sync.context;

    showMenu(anchor, ({ info, item, divider }) => {
      const heading = node('strong', isGroup ? `Выбрано ресурсов: ${group.length}` : resource.name);
      heading.title = heading.textContent;
      info.append(heading);
      if (!isGroup) {
        const dims = resource.width && resource.height ? `${resource.width} × ${resource.height}` : 'Изображение';
        const sizeStr = resource.size ? ` · ${formatBytes(resource.size)}` : '';
        info.append(node('p', `${dims}${sizeStr}`));
        info.append(node('p', resource.error || statusTitles[resource.status] || '', `ws-${resource.status === 'cached' ? 'both' : resource.status}`));
      }

      if (isGroup) {
        item('folder', `Переместить… (${group.length})`, () => openMoveDialog(projectId, { mode: 'resource', items: group }));
        const uploadable = group.filter(r => r.local && (!r.cloud || r.status === 'error'));
        if (ctx && uploadable.length) {
          item('cloud', `Сохранить в облаке (${uploadable.length})`, () => runBulkResourceAction('upload', projectId, uploadable));
        }
        const pinnable = group.filter(r => r.cloud && !r.pinned && !r.local);
        if (ctx && pinnable.length) {
          item('pin', `Сохранить на устройстве (${pinnable.length})`, () => runBulkResourceAction('pin', projectId, pinnable));
        }
        const unpinnable = group.filter(r => r.pinned);
        if (ctx && unpinnable.length) {
          item('refresh', `Разрешить автоочистку (${unpinnable.length})`, () => runBulkResourceAction('unpin', projectId, unpinnable));
        }
        divider();
        const onDeviceWithCloud = group.filter(r => r.local && r.cloud && r.status !== 'pending');
        if (ctx && onDeviceWithCloud.length) {
          item('device', `Удалить с устройства (${onDeviceWithCloud.length})`, () => runBulkResourceAction('device', projectId, onDeviceWithCloud));
        }
        const inCloud = group.filter(r => r.cloud);
        if (ctx && inCloud.length) {
          item('cloud', `Удалить из облака (${inCloud.length})`, () => runBulkResourceAction('detach', projectId, inCloud));
        }
        item('trash', `Удалить полностью (${group.length})`, () => {
          if (confirm(`Удалить выбранные ресурсы (${group.length}) из библиотеки на устройстве и в Drive? Отменить удаление нельзя. Документы и общие файлы сохранятся.`)) {
            void runBulkResourceAction('delete', projectId, group);
            clearSelection();
          }
        }, 'ws-danger');
        return;
      }

      if (resource.conflict) {
        item('alert', 'Разрешить конфликт', () => openResourceConflictDialog(projectId, resource, false));
      }
      if (resource.local || sync.online) {
        item('plus', 'Использовать в редакторе', () => useInEditor(projectId, resource));
        item('right', 'Просмотреть', () => openPreview(projectId, resource));
      }
      item('edit', 'Переименовать', () => {
        clearSelection();
        const label = card?.querySelector(anchor.matches('.asset-pop-more')?'.assets-name':'.project-title');
        if (label) editInlineName(resource, label, false, projectId);
      });
      item('folder', 'Переместить…', () => openMoveDialog(projectId, { mode: 'resource', items: [resource] }));
      item('copy', 'Дублировать', async () => {
        try {
          await sync.resources.duplicateResource(projectId, resource.id);
          host.notify('Ресурс дублирован.');
        } catch (err) { host.notify(advice(err)); }
      });
      if (resource.local || sync.online || resource.hasCached) {
        item('save', 'Скачать', async () => {
          try {
            const data = await sync.resources.ensureResourceData(projectId, resource.id);
            const decoded = decodeDataUrl(data.src);
            const blob = new Blob([decoded.bytes], { type: decoded.mime });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = resource.name || 'resource.webp';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          } catch (err) { host.notify(advice(err)); }
        });
      }
      divider();
      if (ctx && (!resource.cloud || resource.status === 'error')) {
        item('cloud', resource.status === 'error' ? 'Повторить отправку' : 'Сохранить в облаке', async () => {
          try {
            await sync.resources.uploadResources(projectId, [resource.id]);
            host.notify('Ресурс отправлен в Google Drive.');
          } catch (err) { host.notify(advice(err)); }
        });
      }
      if (ctx && resource.cloud && !resource.local && !resource.pinned) {
        item('pin', 'Сохранить на устройстве', async () => {
          try {
            await sync.resources.pinResources(projectId, [resource.id]);
            host.notify('Ресурс сохранён для работы офлайн.');
          } catch (err) { host.notify(advice(err)); }
        });
      }
      if (ctx && resource.pinned) {
        item('refresh', 'Разрешить автоматическую очистку', async () => {
          await sync.resources.unpinResources(projectId, [resource.id]);
          host.notify('Ресурс переведён во временный кэш.');
        });
      }
      if (ctx && resource.local && resource.cloud && resource.status !== 'pending') {
        item('device', 'Удалить с устройства', async () => {
          try {
            await sync.resources.removeFromDevice(projectId, [resource.id]);
            host.notify('Локальная копия удалена. Ресурс остаётся в Google Drive.');
          } catch (err) { host.notify(advice(err)); }
        });
      }
      if (ctx && resource.cloud) {
        item('cloud', 'Удалить из облака', async () => {
          try {
            await sync.resources.removeFromCloud(projectId, [resource.id]);
            host.notify('Локальная копия сохранена. Удаление из библиотеки Drive в очереди.');
          } catch (err) { host.notify(advice(err)); }
        });
      }
      divider();
      item('trash', 'Удалить полностью', async () => {
        if (!confirm(`Удалить ресурс «${resource.name}»? Запись исчезнет из библиотеки на устройстве и в Drive, если она там есть. Отменить удаление нельзя. Документы и общие файлы сохранятся.`)) return;
        try {
          const queued = await sync.resources.deleteCompletely(projectId, [resource.id]);
          host.notify(queued ? 'Ресурс убран с устройства. Удаление из библиотеки Drive в очереди.' : 'Ресурс удалён с устройства.');
        } catch (err) { host.notify(advice(err)); }
      }, 'ws-danger');
    }, point);
  }

  function detailsFolder(projectId, folder, anchor, card, point = null) {
    const ctx = sync.context;
    showMenu(anchor, ({ info, item, divider }) => {
      info.append(node('strong', folder.name));
      info.append(node('p', folder.error || statusTitles[folder.status] || '', `ws-${folder.status}`));
      if (folder.conflict) {
        item('alert', 'Разрешить конфликт папки', () => openResourceConflictDialog(projectId, folder, true));
      }
      item('folder', 'Открыть', () => host.openResourceFolder(folder.id, projectId));
      item('edit', 'Переименовать', () => {
        const label = card?.querySelector('.folder-name');
        if (label) editInlineName(folder, label, true, projectId);
      });
      item('folder', 'Переместить…', () => openMoveDialog(projectId, { mode: 'folder', folder }));
      if (ctx) {
        item('cloud', 'Сохранить содержимое в облаке', async () => {
          const view = projectView(projectId);
          const descendants = new Set([folder.id]);
          let ch = true;
          while (ch) {
            ch = false;
            for (const f of view.folders) {
              if (descendants.has(f.effectiveParentId) && !descendants.has(f.id)) { descendants.add(f.id); ch = true; }
            }
          }
          const inside = view.resources.filter(r => descendants.has(r.effectiveFolderId) && r.local && !r.cloud);
          if (!inside.length) { host.notify('Все ресурсы этой папки уже синхронизированы.'); return; }
          const approx = inside.reduce((n, r) => n + Math.round((r.local?.src?.length || 0) * 0.75), 0);
          if (!confirm(`Сохранить ресурсы из папки «${folder.name}» в Google Drive?\nФайлов: ${inside.length} · примерно ${formatBytes(approx)}`)) return;
          await runBulkResourceAction('upload', projectId, inside);
        });
      }
      divider();
      item('trash', 'Удалить папку', () => deleteFolderWithConfirm(projectId, folder), 'ws-danger');
    }, point);
  }

  async function deleteFolderWithConfirm(projectId, folder) {
    const view = projectView(projectId);
    const descendants = new Set([folder.id]);
    let ch = true;
    while (ch) {
      ch = false;
      for (const f of view.folders) {
        if (descendants.has(f.effectiveParentId) && !descendants.has(f.id)) { descendants.add(f.id); ch = true; }
      }
    }
    const insideCount = view.resources.filter(r => descendants.has(r.effectiveFolderId)).length;
    const ctx = sync.context;
    const dialog = node('dialog',null,'ws-confirm');
    dialog.id = 'workspaceDeleteFolder';
    const footer = node('footer');
    footer.append(button('close','Отмена',()=>dialog.close('cancel')));
    if (insideCount) footer.append(button('folder','Перенести ресурсы в корень',()=>dialog.close('move')));
    footer.append(button('trash',insideCount ? 'Удалить с содержимым' : 'Удалить папку',()=>dialog.close('delete'),'ws-danger'));
    dialog.append(node('h2','Удалить папку «'+folder.name+'»?'),
      node('p','Папок вместе с вложенными — '+descendants.size+'. Ресурсов — '+insideCount+'.'),
      node('p','Папки исчезнут из библиотеки на устройстве и в Drive, если они синхронизируются. Удаление необратимо. Документы и общие файлы сохранятся.'),footer);
    document.body.append(dialog);
    await new Promise(resolve => { dialog.onclose = resolve; dialog.showModal(); });
    dialog.remove();
    if (!['move','delete'].includes(dialog.returnValue) || ctx !== sync.context) return;
    const destroy = dialog.returnValue === 'delete';
    try {
      const expectedIds = view.resources.filter(r => descendants.has(r.effectiveFolderId)).map(r => r.id);
      const queued = await sync.resources.deleteFolder(projectId, folder.id, { deleteContents: destroy, expectedIds, expectedFolders:descendants });
      host.notify(queued ? 'Папка убрана из библиотеки. Изменения для Drive в очереди.' : 'Папка удалена.');
    } catch (err) { host.notify(advice(err)); }
  }

  function computeReorderUpdates(items, draggedIds, targetId, insertAfter) {
    return computeManualReorderUpdates(items, draggedIds, targetId, insertAfter);
  }

  async function applyManualReorder(projectId, kind, draggedIds, targetId, insertAfter) {
    const items = kind === 'folder' ? visibleFolders : visibleResources;
    const updates = computeReorderUpdates(items, draggedIds, targetId, insertAfter);
    if (!updates.length) return;
    try {
      if (kind === 'folder') await sync.resources.reorderFolders(projectId, updates);
      else await sync.resources.reorderResources(projectId, updates);
      lastGridSignature = '';
      host.render();
      if (!$('#assetsPopover')?.classList.contains('hidden')) renderAssetsPopover();
    } catch (err) {
      host.notify(advice(err));
    }
  }

  async function stepReorder(projectId, kind, itemId, delta) {
    const items = kind === 'folder' ? visibleFolders : visibleResources;
    const idx = items.findIndex(x => x.id === itemId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= items.length) return;
    const targetId = items[targetIdx].id;
    await applyManualReorder(projectId, kind, [itemId], targetId, delta > 0);
  }

  function clearInternalDropIndicators() {
    for (const el of grid.querySelectorAll('.folder-over,.folder-drop-invalid,.drop-insert-before,.drop-insert-after')) {
      el.classList.remove('folder-over', 'folder-drop-invalid', 'drop-insert-before', 'drop-insert-after');
    }
    const bc = $('#resourceBreadcrumbs');
    if (bc) {
      for (const el of bc.querySelectorAll('.folder-over,.folder-drop-invalid')) {
        el.classList.remove('folder-over', 'folder-drop-invalid');
      }
    }
  }

  function isInternalResDrag(e) {
    const types = Array.from(e.dataTransfer?.types || []);
    return !!dragState || types.includes(RES_DRAG_MIME);
  }

  function parseDragPayload(e) {
    if (dragState) return dragState;
    try {
      const raw = e.dataTransfer?.getData(RES_DRAG_MIME);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.kind === 'folder' && parsed.id) {
          return { kind: 'folder', ids: [parsed.id], projectId: currentProjectId };
        }
        if (parsed?.kind === 'resource' && Array.isArray(parsed.ids) && parsed.ids.length) {
          return { kind: 'resource', ids: parsed.ids, projectId: currentProjectId };
        }
      }
    } catch {}
    return null;
  }

  function canDropIntoFolder(projectId, state, targetFolderId) {
    if (!state) return false;
    if (state.kind === 'folder') {
      const folderId = state.ids[0];
      if (!folderId || folderId === targetFolderId) return false;
      const view = projectView(projectId);
      const cur = view.folders.find(f => f.id === folderId);
      if ((cur?.effectiveParentId || '') === (targetFolderId || '')) return false;
      return !wouldCreateFolderCycle(view.folders, folderId, targetFolderId || '');
    }
    const view = projectView(projectId);
    return state.ids.some(id => {
      const r = view.resources.find(x => x.id === id);
      return r && (r.effectiveFolderId || '') !== (targetFolderId || '');
    });
  }

  function installResourceDragAndDrop() {
    if (grid.dataset.resDndInstalled) return;
    grid.dataset.resDndInstalled = '1';
    const bc = $('#resourceBreadcrumbs');

    grid.addEventListener('dragstart', e => {
      if (host.currentFilter?.() !== 'resource') return;
      if (e.target.closest('textarea, .project-title-edit, input, select, .ws-more, .ws-res-reorder')) {
        e.preventDefault();
        return;
      }
      const resCard = e.target.closest('.ws-res-card[data-assetid]');
      const folderCard = !resCard && e.target.closest('.ws-res-folder[data-folder-card]');
      if (!resCard && !folderCard) return;
      const card = resCard || folderCard;
      if (card.dataset.renaming === '1') {
        e.preventDefault();
        return;
      }
      if (resCard) {
        const resId = resCard.dataset.assetid;
        const ids = selectedIds.has(resId) && selectedIds.size > 1
          ? visibleResources.filter(r => selectedIds.has(r.id)).map(r => r.id)
          : [resId];
        dragState = { kind: 'resource', ids, projectId: currentProjectId };
        e.dataTransfer?.setData(RES_DRAG_MIME, JSON.stringify({ kind: 'resource', ids }));
        if (ids.length === 1) e.dataTransfer?.setData('application/x-kartochnaya-resource', ids[0]);
      } else {
        const folderId = folderCard.dataset.folderCard;
        dragState = { kind: 'folder', ids: [folderId], projectId: currentProjectId };
        e.dataTransfer?.setData(RES_DRAG_MIME, JSON.stringify({ kind: 'folder', id: folderId }));
      }
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      card.classList.add('is-dragging');
    });

    grid.addEventListener('dragend', () => {
      for (const el of grid.querySelectorAll('.is-dragging')) el.classList.remove('is-dragging');
      clearInternalDropIndicators();
      dragState = null;
    });

    const handleGridDragOver = e => {
      if (host.currentFilter?.() !== 'resource' || !isInternalResDrag(e)) return;
      const state = dragState;
      if (!state) return;
      const isManual = (sort?.value === 'manual') && !(search?.value || '').trim() && (filter?.value || 'all') === 'all';
      const listMode = grid.classList.contains('list-view');
      const folderCard = e.target.closest('.ws-res-folder[data-folder-card]');
      const resCard = !folderCard && e.target.closest('.ws-res-card[data-assetid]');

      clearInternalDropIndicators();
      if (folderCard) {
        const targetId = folderCard.dataset.folderCard;
        if (state.kind === 'folder' && isManual && !state.ids.includes(targetId)) {
          const rect = folderCard.getBoundingClientRect();
          const pos = listMode ? (e.clientY - rect.top) / Math.max(1, rect.height) : (e.clientX - rect.left) / Math.max(1, rect.width);
          if (pos <= 0.25 || pos >= 0.75) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            folderCard.classList.add(pos < 0.5 ? 'drop-insert-before' : 'drop-insert-after');
            return;
          }
        }
        e.preventDefault();
        const allowed = canDropIntoFolder(currentProjectId, state, targetId);
        e.dataTransfer.dropEffect = allowed ? 'move' : 'none';
        folderCard.classList.add(allowed ? 'folder-over' : 'folder-drop-invalid');
        return;
      }

      if (resCard && isManual && state.kind === 'resource' && !state.ids.includes(resCard.dataset.assetid)) {
        const rect = resCard.getBoundingClientRect();
        const pos = listMode ? (e.clientY - rect.top) / Math.max(1, rect.height) : (e.clientX - rect.left) / Math.max(1, rect.width);
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        resCard.classList.add(pos < 0.5 ? 'drop-insert-before' : 'drop-insert-after');
      }
    };

    const handleGridDrop = async e => {
      if (host.currentFilter?.() !== 'resource' || !isInternalResDrag(e)) return;
      const state = parseDragPayload(e);
      const isManual = (sort?.value === 'manual') && !(search?.value || '').trim() && (filter?.value || 'all') === 'all';
      const listMode = grid.classList.contains('list-view');
      const folderCard = e.target.closest('.ws-res-folder[data-folder-card]');
      const resCard = !folderCard && e.target.closest('.ws-res-card[data-assetid]');
      clearInternalDropIndicators();
      dragState = null;
      if (!state) return;
      const projectId = state.projectId || currentProjectId;
      if (!projectId || (currentProjectId && projectId !== currentProjectId)) return;

      if (folderCard) {
        const targetId = folderCard.dataset.folderCard;
        if (state.kind === 'folder' && isManual && !state.ids.includes(targetId)) {
          const rect = folderCard.getBoundingClientRect();
          const pos = listMode ? (e.clientY - rect.top) / Math.max(1, rect.height) : (e.clientX - rect.left) / Math.max(1, rect.width);
          if (pos <= 0.25 || pos >= 0.75) {
            e.preventDefault();
            e.stopPropagation();
            await applyManualReorder(projectId, 'folder', state.ids, targetId, pos >= 0.75);
            return;
          }
        }
        if (!canDropIntoFolder(projectId, state, targetId)) {
          e.preventDefault();
          e.stopPropagation();
          if (state.kind === 'folder' && state.ids[0] !== targetId) {
            host.notify('Нельзя переместить папку внутрь самой себя или вложенной папки.');
          }
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        try {
          if (state.kind === 'folder') {
            await sync.resources.moveFolder(projectId, state.ids[0], targetId);
            host.notify('Папка перемещена.');
          } else {
            await sync.resources.moveResources(projectId, state.ids, targetId);
            clearSelection();
            host.notify(state.ids.length > 1 ? `Перемещено ресурсов: ${state.ids.length}` : 'Ресурс перемещён.');
          }
        } catch (err) { host.notify(advice(err)); }
        return;
      }

      if (resCard && isManual && state.kind === 'resource' && !state.ids.includes(resCard.dataset.assetid)) {
        const rect = resCard.getBoundingClientRect();
        const pos = listMode ? (e.clientY - rect.top) / Math.max(1, rect.height) : (e.clientX - rect.left) / Math.max(1, rect.width);
        e.preventDefault();
        e.stopPropagation();
        await applyManualReorder(projectId, 'resource', state.ids, resCard.dataset.assetid, pos >= 0.5);
      }
    };

    grid.addEventListener('dragover', handleGridDragOver);
    grid.addEventListener('dragleave', e => {
      if (!e.relatedTarget || !grid.contains(e.relatedTarget)) clearInternalDropIndicators();
    });
    grid.addEventListener('drop', e => { void handleGridDrop(e); });

    if (bc) {
      bc.addEventListener('dragover', e => {
        if (host.currentFilter?.() !== 'resource' || !isInternalResDrag(e)) return;
        const target = e.target.closest('[data-drop-folder]');
        clearInternalDropIndicators();
        if (!target || !dragState) return;
        const targetFolderId = target.dataset.dropFolder || '';
        const allowed = canDropIntoFolder(currentProjectId, dragState, targetFolderId);
        e.preventDefault();
        e.dataTransfer.dropEffect = allowed ? 'move' : 'none';
        target.classList.add(allowed ? 'folder-over' : 'folder-drop-invalid');
      });
      bc.addEventListener('dragleave', e => {
        if (!e.relatedTarget || !bc.contains(e.relatedTarget)) clearInternalDropIndicators();
      });
      bc.addEventListener('drop', async e => {
        if (host.currentFilter?.() !== 'resource' || !isInternalResDrag(e)) return;
        const target = e.target.closest('[data-drop-folder]');
        const state = parseDragPayload(e);
        clearInternalDropIndicators();
        dragState = null;
        if (!target || !state) return;
        const targetFolderId = target.dataset.dropFolder || '';
        const projectId = state.projectId || currentProjectId;
        if (!projectId || (currentProjectId && projectId !== currentProjectId)) return;
        if (!canDropIntoFolder(projectId, state, targetFolderId)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        try {
          if (state.kind === 'folder') {
            await sync.resources.moveFolder(projectId, state.ids[0], targetFolderId);
            host.notify('Папка перемещена.');
          } else {
            await sync.resources.moveResources(projectId, state.ids, targetFolderId);
            clearSelection();
            host.notify(state.ids.length > 1 ? `Перемещено ресурсов: ${state.ids.length}` : 'Ресурс перемещён.');
          }
        } catch (err) { host.notify(advice(err)); }
      });
    }
  }
  installResourceDragAndDrop();

  function renderLibrary() {
    if (!inResourceTab) {
      inResourceTab = true;
      if (sort) {
        if (sort.value !== 'manual') lastCardSort = sort.value;
        if (manualSortOption) {
          manualSortOption.hidden = false;
          manualSortOption.disabled = false;
        }
        if ([...sort.options].some(o => o.value === lastResourceSort)) {
          sort.value = lastResourceSort;
        }
      }
    }
    const projectId = resolveProjectId();
    currentProjectId = projectId;
    const controls = $('#cardListControls');
    const density = $('#workspaceColumns');
    const switcher = $('#libraryViewControls');
    const listMode = grid.classList.contains('list-view');
    if (controls) controls.classList.remove('hidden');
    if (switcher) {
      switcher.classList.remove('hidden');
      for (const b of switcher.querySelectorAll('[data-library-view]')) b.hidden = false;
    }
    if (density) density.hidden = listMode;

    if (!projectId) {
      grid.replaceChildren(node('div', 'Выбери или создай проект для работы с ресурсами.', 'empty-state'));
      $('#resourceBreadcrumbs').replaceChildren();
      return;
    }

    const view = projectView(projectId);
    let activeFolderId = host.getResourceFolderId?.() || null;
    if (activeFolderId && !view.folders.some(f => f.id === activeFolderId)) {
      activeFolderId = null;
      host.setResourceFolderId?.(null, projectId);
    }

    // Breadcrumbs
    const bc = $('#resourceBreadcrumbs');
    bc.replaceChildren();
    const path = [];
    const seen = new Set();
    let curId = activeFolderId;
    while (curId && !seen.has(curId)) {
      seen.add(curId);
      const f = view.folders.find(x => x.id === curId);
      if (!f) break;
      path.unshift(f);
      curId = f.effectiveParentId || null;
    }
    if (path.length) {
      const parentId = path.length > 1 ? path[path.length - 2].id : 'root';
      const upBtn = node('button', '←', 'resource-bc-up');
      upBtn.type = 'button';
      upBtn.dataset.folderOpen = parentId;
      upBtn.dataset.projectId = projectId;
      upBtn.dataset.dropFolder = parentId === 'root' ? '' : parentId;
      upBtn.title = 'На уровень выше';
      upBtn.setAttribute('aria-label', 'На уровень выше');
      bc.append(upBtn);
    }
    const rootBtn = node('button', 'Все ресурсы');
    rootBtn.type = 'button';
    rootBtn.dataset.folderOpen = 'root';
    rootBtn.dataset.projectId = projectId;
    rootBtn.dataset.dropFolder = '';
    if (!path.length) {
      rootBtn.classList.add('is-current');
      rootBtn.setAttribute('aria-current', 'page');
    }
    bc.append(rootBtn);
    for (let i = 0; i < path.length; i++) {
      const f = path[i];
      const sep = node('span', '›', 'resource-bc-sep');
      sep.setAttribute('aria-hidden', 'true');
      bc.append(sep);
      const b = node('button', f.name);
      b.type = 'button';
      b.title = f.name;
      b.dataset.folderOpen = f.id;
      b.dataset.projectId = projectId;
      b.dataset.dropFolder = f.id;
      if (i === path.length - 1) {
        b.classList.add('is-current');
        b.setAttribute('aria-current', 'page');
      }
      bc.append(b);
    }

    const q = (search?.value || '').trim().toLocaleLowerCase('ru');
    const storageVal = filter?.value || 'all';
    const rawSort = sort?.value || 'updated-desc';
    const isManualSort = rawSort === 'manual';
    const [sortField, sortOrder] = rawSort.split('-');

    const matchesStorage = item => {
      if (storageVal === 'all') return true;
      if (storageVal === 'device') return !!(item.local || item.hasCached || item.pinned);
      if (storageVal === 'cloud') return !!item.cloud;
      if (storageVal === 'local') return item.status === 'local';
      if (storageVal === 'pinned') return !!item.pinned;
      if (storageVal === 'pending') return item.status === 'pending' || item.status === 'busy';
      if (storageVal === 'attention') return item.status === 'error' || item.status === 'conflict' || !!item.treeIssue;
      return true;
    };

    const folders = view.folders
      .filter(f => (q ? f.name.toLocaleLowerCase('ru').includes(q) : (f.effectiveParentId || '') === (activeFolderId || '')))
      .filter(matchesStorage)
      .sort((a, b) => isManualSort ? compareManualOrder(a, b) : a.name.localeCompare(b.name, 'ru'));

    const resources = view.resources
      .filter(r => (q ? r.name.toLocaleLowerCase('ru').includes(q) : (r.effectiveFolderId || '') === (activeFolderId || '')))
      .filter(matchesStorage)
      .sort((a, b) => {
        if (isManualSort) return compareManualOrder(a, b);
        const cmp = sortField === 'title'
          ? a.name.localeCompare(b.name, 'ru')
          : sortField === 'created'
            ? Number(a.createdAt || 0) - Number(b.createdAt || 0)
            : Number(a.updatedAt || 0) - Number(b.updatedAt || 0);
        return sortOrder === 'asc' ? cmp : -cmp;
      });

    visibleFolders = folders;
    visibleResources = resources;
    for (const id of [...selectedIds]) {
      if (!resources.some(r => r.id === id)) selectedIds.delete(id);
    }

    const scopeNow = ensureThumbScope();
    const onlineNow = !!sync.online;
    if (onlineNow && lastOnlineState === false) {
      clearNonPermanentThumbFailures();
    }
    lastOnlineState = onlineNow;

    const signatureKey = JSON.stringify([
      projectId, activeFolderId || '', listMode, q, storageVal, rawSort, scopeNow,
      folders.map(f => [f.id, f.name, f.sortOrder, f.status, f.treeIssue, !!f.conflict]),
      resources.map(r => [r.id, r.name, r.sortOrder, r.status, r.pinned, r.hasCached, r.treeIssue, !!r.conflict, r.thumbId, r.local?.src?.length || 0]),
    ]);
    const isResourceGrid = grid.classList.contains('resource-grid') && !grid.querySelector('[data-docid]');
    if (grid.querySelector('.project-title-edit')) {
      paintSelection();
      return;
    }
    if (signatureKey === lastGridSignature && grid.childElementCount > 0 && isResourceGrid) {
      paintSelection();
      rehydratePendingThumbs(grid, ensureLibraryThumbObserver());
      return;
    }
    lastGridSignature = signatureKey;

    const libObserver = ensureLibraryThumbObserver();
    libObserver?.disconnect();
    const observeQueue = [];
    const fragment = document.createDocumentFragment();
    const allowDrag = !isCoarsePointer();

    const buildReorderBar = (kind, itemId, idx, total) => {
      if (!isManualSort || q || storageVal !== 'all' || total <= 1) return null;
      const bar = node('div', null, 'ws-res-reorder');
      const prevBtn = node('button', '←', 'ws-reorder-btn');
      prevBtn.type = 'button';
      prevBtn.disabled = idx === 0;
      prevBtn.title = 'Переместить назад';
      prevBtn.setAttribute('aria-label', 'Переместить назад');
      prevBtn.onclick = e => { e.stopPropagation(); void stepReorder(projectId, kind, itemId, -1); };
      const nextBtn = node('button', '→', 'ws-reorder-btn');
      nextBtn.type = 'button';
      nextBtn.disabled = idx === total - 1;
      nextBtn.title = 'Переместить вперёд';
      nextBtn.setAttribute('aria-label', 'Переместить вперёд');
      nextBtn.onclick = e => { e.stopPropagation(); void stepReorder(projectId, kind, itemId, 1); };
      bar.append(prevBtn, nextBtn);
      return bar;
    };

    const folderIconSvg = '<svg viewBox="0 0 48 40" aria-hidden="true"><path d="M4 11V8a4 4 0 0 1 4-4h12l4 4.5h16a4 4 0 0 1 4 4V32a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4Z"/></svg>';
    for (let fIdx = 0; fIdx < folders.length; fIdx++) {
      const folder = folders[fIdx];
      const descendants = new Set([folder.id]);
      let ch = true;
      while (ch) {
        ch = false;
        for (const f of view.folders) {
          if (descendants.has(f.effectiveParentId) && !descendants.has(f.id)) { descendants.add(f.id); ch = true; }
        }
      }
      const inside = view.resources.filter(r => descendants.has(r.effectiveFolderId));
      const previews = inside.slice(0, 4);

      const card = node('article', null, 'project-card resource-folder-card ws-res-folder');
      card.dataset.folderCard = folder.id;
      card.dataset.dropFolder = folder.id;
      card.dataset.previewCount = String(previews.length);
      card.draggable = allowDrag;

      const btn = node('button', null, 'resource-folder-preview');
      btn.type = 'button';
      btn.dataset.folderOpen = folder.id;
      btn.title = `Открыть папку «${folder.name}»`;
      btn.setAttribute('aria-label', btn.title);

      const gridPreview = node('span', null, 'folder-preview-grid');
      gridPreview.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 4; i++) {
        const cell = node('span', null, 'folder-preview-cell' + (previews[i] ? '' : ' folder-preview-placeholder'));
        if (previews[i]) {
          const img = document.createElement('img');
          img.alt = '';
          cell.append(img);
          hydrateThumb(img, projectId, previews[i], { observer: libObserver, pendingList: observeQueue });
        }
        gridPreview.append(cell);
      }
      btn.append(gridPreview);
      if (!previews.length) {
        const emptyIcon = node('span', null, 'folder-preview-empty');
        emptyIcon.innerHTML = folderIconSvg;
        btn.append(emptyIcon);
      }

      const footer = node('div', null, 'resource-folder-footer');
      const titleEl = node('div', folder.name, 'folder-name');
      titleEl.dataset.renameFolder = folder.id;
      titleEl.title = folder.name;
      titleEl.ondblclick = e => {
        e.stopPropagation();
        clearFolderClickTimer();
        editInlineName(folder, titleEl, true, projectId);
      };
      const metaRow = node('div', null, 'ws-res-folder-meta');
      metaRow.append(resourceBadge(folder.status, statusTitles[folder.status], `${inside.length} шт.`));
      if (folder.conflict) {
        metaRow.lastChild.onclick = e => { e.stopPropagation(); openResourceConflictDialog(projectId, folder, true); };
      }
      const moreBtn = button('more', `Действия · ${folder.name}`, e => {
        e.stopPropagation();
        detailsFolder(projectId, folder, moreBtn, card);
      }, 'ws-more');
      moreBtn.setAttribute('aria-haspopup', 'dialog');

      footer.append(titleEl, metaRow);
      const reorderBar = buildReorderBar('folder', folder.id, fIdx, folders.length);
      if (reorderBar) footer.append(reorderBar);
      card.append(btn, footer, moreBtn);
      card.onclick = e => {
        if (card.dataset.renaming === '1') return;
        if (gridTapGuard.wasMoved()) return;
        if (e.target.closest('.ws-more, .ws-res-reorder, .ws-status, textarea, .project-title-edit, input, select')) return;
        e.stopPropagation();
        const isTouch = gridTapGuard.lastPointerType() === 'touch' || isCoarsePointer();
        const onTitle = !!e.target.closest('.folder-name');
        if (onTitle && !isTouch) {
          if (e.detail >= 2) { clearFolderClickTimer(); return; }
          clearFolderClickTimer();
          folderClickTimer = setTimeout(() => {
            folderClickTimer = null;
            if (card.isConnected && card.dataset.renaming !== '1') {
              clearNonPermanentThumbFailures();
              void host.openResourceFolder(folder.id, projectId);
            }
          }, 220);
          return;
        }
        clearFolderClickTimer();
        clearNonPermanentThumbFailures();
        void host.openResourceFolder(folder.id, projectId);
      };
      libraryMenu(card, point => detailsFolder(projectId, folder, moreBtn, card, point));
      fragment.append(card);
    }

    for (let rIdx = 0; rIdx < resources.length; rIdx++) {
      const res = resources[rIdx];
      const card = node('article', null, 'project-card asset-card ws-card ws-res-card');
      card.dataset.assetid = res.id;
      card.dataset.key = `${projectId}:${res.id}`;
      card.dataset.storage = res.status;
      card.draggable = allowDrag;

      const thumb = node('div', null, 'project-thumb');
      thumb.tabIndex = 0;
      thumb.setAttribute('role', 'button');
      thumb.setAttribute('aria-label', `Использовать ресурс ${res.name}`);
      const img = document.createElement('img');
      img.alt = '';
      thumb.append(img);
      hydrateThumb(img, projectId, res, { observer: libObserver, pendingList: observeQueue });

      const checkWrap = node('label', null, 'ws-res-check-wrap');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.className = 'ws-res-check';
      check.checked = selectedIds.has(res.id);
      check.setAttribute('aria-label', `Выбрать ${res.name}`);
      checkWrap.onclick = e => e.stopPropagation();
      check.onchange = () => {
        if (check.checked) selectedIds.add(res.id);
        else selectedIds.delete(res.id);
        lastAnchorId = res.id;
        paintSelection();
      };
      checkWrap.append(check);
      thumb.append(checkWrap);

      if (res.status === 'busy') {
        thumb.append(node('span', 'Загрузка…', 'ws-busy'));
      }

      thumb.onclick = e => {
        if (gridTapGuard.wasMoved()) return;
        if (e.shiftKey && lastAnchorId) {
          const idxA = visibleResources.findIndex(x => x.id === lastAnchorId);
          const idxB = visibleResources.findIndex(x => x.id === res.id);
          if (idxA >= 0 && idxB >= 0) {
            const [from, to] = idxA < idxB ? [idxA, idxB] : [idxB, idxA];
            for (let i = from; i <= to; i++) selectedIds.add(visibleResources[i].id);
            paintSelection();
            return;
          }
        }
        if (e.ctrlKey || e.metaKey || selectedIds.size > 0) {
          if (selectedIds.has(res.id)) selectedIds.delete(res.id);
          else selectedIds.add(res.id);
          lastAnchorId = res.id;
          paintSelection();
          return;
        }
        void useInEditor(projectId, res);
      };

      const titleEl = node('div', res.name, 'project-title');
      titleEl.dataset.rename = 'asset';
      titleEl.title = res.name;
      titleEl.ondblclick = e => {
        e.stopPropagation();
        if (!e.target.closest('textarea')) editInlineName(res, titleEl, false, projectId);
      };

      const meta = node('div', null, 'project-meta');
      const badge = resourceBadge(res.status, res.error || statusTitles[res.status]);
      if (res.conflict) {
        badge.style.cursor = 'pointer';
        badge.onclick = e => { e.stopPropagation(); openResourceConflictDialog(projectId, res, false); };
      }
      const dimsLabel = res.width && res.height ? `${res.width} × ${res.height}` : '';
      const sizeLabel = res.size ? formatBytes(res.size) : '';
      const infoText = [dimsLabel, sizeLabel].filter(Boolean).join(' · ') || 'Изображение';
      meta.append(badge, node('span', infoText, 'ws-project'));

      const moreBtn = button('more', `Действия · ${res.name}`, e => {
        e.stopPropagation();
        detailsResource(projectId, res, moreBtn, card);
      }, 'ws-more');
      moreBtn.setAttribute('aria-haspopup', 'dialog');

      const reorderBar = buildReorderBar('resource', res.id, rIdx, resources.length);
      card.append(thumb, titleEl, meta, ...(reorderBar ? [reorderBar] : []), moreBtn);
      libraryMenu(card, point => detailsResource(projectId, res, moreBtn, card, point));
      fragment.append(card);
    }

    if (!folders.length && !resources.length) {
      const empty = node('div', null, 'empty-state');
      empty.append(node('strong', q || storageVal !== 'all' ? 'Ничего не найдено' : 'В этой папке пока нет ресурсов'));
      empty.append(node('p', q || storageVal !== 'all' ? 'Измени фильтр или поисковый запрос.' : 'Нажми «+», чтобы загрузить изображения, или создай папку.'));
      fragment.append(empty);
    }

    const homeMain = $('#homeMain');
    const savedMainScroll = homeMain?.scrollTop || 0;
    grid.replaceChildren(fragment);
    if (libObserver) {
      for (const img of observeQueue) {
        if (img._thumbMeta && img.isConnected) {
          observedThumbs.set(img, img._thumbMeta);
          libObserver.observe(img);
        }
      }
    } else if (observeQueue.length) {
      void runThumbPool(observeQueue, 4, img => loadAndApplyThumb(img, img._thumbMeta.projectId, img._thumbMeta.resource));
    }
    paintSelection();
    if (homeMain && savedMainScroll) homeMain.scrollTop = savedMainScroll;
  }

  function popoverActions(name, open) {
    const trigger = node('button', null, 'asset-pop-more');
    trigger.type = 'button';
    trigger.setAttribute('aria-label',`Действия: ${name}`);
    trigger.setAttribute('aria-haspopup','menu');
    const glyph = node('span','','ds-symbol');
    glyph.setAttribute('aria-hidden','true');
    trigger.append(glyph);
    trigger.onclick = event => {
      event.stopPropagation();
      open(trigger);
    };
    return trigger;
  }

  function renderAssetsPopover() {
    const projectId = resolveProjectId();
    const list = $('#assetsPopoverGrid');
    const bc = $('#assetsPopoverBreadcrumbs');
    if (!list || !bc) return;
    const popTapGuard = installTouchTapGuard(list);
    if (!projectId) {
      bc.replaceChildren();
      list.replaceChildren(node('div', 'Выбери проект для доступа к ресурсам.', 'assets-empty'));
      return;
    }
    ensureThumbScope();
    const view = projectView(projectId);
    let activeFolderId = host.getResourceFolderId?.() || null;
    if (activeFolderId && !view.folders.some(f => f.id === activeFolderId)) {
      activeFolderId = null;
      host.setResourceFolderId?.(null, projectId);
    }
    bc.replaceChildren();
    const rootBtn = node('button', 'Все ресурсы');
    rootBtn.type = 'button';
    rootBtn.dataset.folderOpen = 'root';
    rootBtn.dataset.projectId = projectId;
    bc.append(rootBtn);
    const path = [];
    const seen = new Set();
    let cur = activeFolderId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const f = view.folders.find(x => x.id === cur);
      if (!f) break;
      path.unshift(f);
      cur = f.effectiveParentId || null;
    }
    for (const f of path) {
      bc.append(node('span', '›'));
      const b = node('button', f.name);
      b.type = 'button';
      b.dataset.folderOpen = f.id;
      b.dataset.projectId = projectId;
      bc.append(b);
    }

    const isManualSort = lastResourceSort === 'manual';
    const folders = view.folders
      .filter(f => (f.effectiveParentId || '') === (activeFolderId || ''))
      .sort((a, b) => isManualSort ? compareManualOrder(a, b) : a.name.localeCompare(b.name, 'ru'));
    const resources = view.resources
      .filter(r => (r.effectiveFolderId || '') === (activeFolderId || ''))
      .sort((a, b) => isManualSort ? compareManualOrder(a, b) : Number(b.updatedAt || 0) - Number(a.updatedAt || 0));

    const popObserver = ensurePopoverThumbObserver();
    popObserver?.disconnect();
    const eagerTasks = [];
    const popObserveQueue = [];
    const frag = document.createDocumentFragment();
    const allowDrag = !isCoarsePointer();
    const folderIconSvg = '<svg viewBox="0 0 48 40" aria-hidden="true"><path d="M4 11V8a4 4 0 0 1 4-4h12l4 4.5h16a4 4 0 0 1 4 4V32a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4Z"/></svg>';
    for (const f of folders) {
      const tile = node('div', null, 'asset-folder asset-pop-folder');
      tile.dataset.dropFolder = f.id;
      const openBtn = node('button', null, 'folder-open-icon');
      openBtn.type = 'button';
      openBtn.dataset.folderOpen = f.id;
      openBtn.title = `Открыть папку «${f.name}»`;
      openBtn.innerHTML = folderIconSvg;
      const nameSpan = node('span', f.name, 'assets-name folder-name');
      nameSpan.dataset.renameFolder = f.id;
      tile.append(openBtn, nameSpan, popoverActions(f.name, trigger => detailsFolder(projectId, f, trigger, tile)));
      tile.onclick = e => {
        if (popTapGuard?.wasMoved()) return;
        e.stopPropagation();
        const isTouch = popTapGuard?.lastPointerType() === 'touch' || isCoarsePointer();
        if (e.target.closest('.folder-name') && !isTouch && e.detail >= 2) return;
        clearNonPermanentThumbFailures();
        void host.openResourceFolder(f.id, projectId);
      };
      tile.oncontextmenu = e => {
        e.preventDefault();
        e.stopPropagation();
        detailsFolder(projectId, f, tile, tile, { x: e.clientX, y: e.clientY });
      };
      frag.append(tile);
    }

    for (let rIdx = 0; rIdx < resources.length; rIdx++) {
      const res = resources[rIdx];
      const choice = node('div', null, 'assets-choice');
      choice.dataset.assetPopId = res.id;
      choice.draggable = allowDrag;
      choice.title = `Добавить на холст: ${res.name}`;
      const previewBtn = node('button', null, 'assets-preview');
      previewBtn.type = 'button';
      previewBtn.dataset.insertPopId = res.id;
      const img = document.createElement('img');
      img.alt = '';
      previewBtn.append(img);
      if (eagerTasks.length < 12 && !res.local?.src && (res.thumbId || res.cloud?.thumbId || res.hasCached)) {
        hydrateThumb(img, projectId, res, { pendingList: eagerTasks });
      } else {
        hydrateThumb(img, projectId, res, { observer: popObserver, pendingList: popObserveQueue });
      }
      if (res.cloud && !res.local && !res.hasCached) {
        const badge = node('span', null, 'ws-pop-cloud-badge');
        badge.innerHTML = icon('cloud');
        badge.title = 'Загрузится из Google Drive при выборе';
        previewBtn.append(badge);
      }
      const nameSpan = node('span', res.name, 'assets-name');
      choice.append(previewBtn, nameSpan, popoverActions(res.name, trigger => detailsResource(projectId, res, trigger, choice)));
      choice.onclick = async ev => {
        if (popTapGuard?.wasMoved()) return;
        if (ev.target.closest('select')) return;
        const tabAtStart = host.activeTabId?.();
        const projectAtStart = projectId;
        const accountAtStart = sync.context?.accountId || '';
        choice.classList.add('is-loading');
        previewBtn.disabled = true;
        try {
          if (!res.local?.src) host.notify('Загружаем ресурс из облака…');
          const data = await sync.resources.ensureResourceData(projectId, res.id);
          if ((sync.context?.accountId || '') !== accountAtStart ||
              (tabAtStart && host.activeTabId?.() !== tabAtStart) ||
              resolveProjectId() !== projectAtStart) {
            return;
          }
          $('#assetsPopover')?.classList.add('hidden');
          await host.insertLoadedResource({
            id: res.id,
            projectId,
            name: data.name || res.name,
            src: data.src,
            width: data.width || res.width,
            height: data.height || res.height,
          });
        } catch (err) {
          host.notify(advice(err));
        } finally {
          choice.classList.remove('is-loading');
          previewBtn.disabled = false;
        }
      };
      choice.oncontextmenu = e => {
        e.preventDefault();
        e.stopPropagation();
        detailsResource(projectId, res, choice, choice, { x: e.clientX, y: e.clientY });
      };
      frag.append(choice);
    }

    if (!folders.length && !resources.length) {
      frag.append(node('div', 'Папка пуста. Нажми «+», чтобы добавить изображение, или создай папку.', 'assets-empty'));
    }
    list.replaceChildren(frag);
    if (eagerTasks.length) {
      void runThumbPool(eagerTasks, 4, img => loadAndApplyThumb(img, img._thumbMeta.projectId, img._thumbMeta.resource));
    }
    if (popObserver) {
      for (const img of popObserveQueue) {
        if (img._thumbMeta && img.isConnected) {
          observedThumbs.set(img, img._thumbMeta);
          popObserver.observe(img);
        }
      }
    } else if (popObserveQueue.length) {
      void runThumbPool(popObserveQueue, 4, img => loadAndApplyThumb(img, img._thumbMeta.projectId, img._thumbMeta.resource));
    }
  }

  // Keyboard shortcuts for resource selection
  window.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.target?.isContentEditable ||
        document.querySelector('dialog[open], [aria-modal=true]:not(.hidden):not(#shapeSaveShade *), #shapeSaveShade:not(.hidden)')) return;
    if (host.currentFilter?.() !== 'resource' || !host.home?.()) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      if (!visibleResources.length) return;
      e.preventDefault();
      for (const r of visibleResources) selectedIds.add(r.id);
      paintSelection();
    } else if (e.key === 'Escape' && selectedIds.size) {
      e.preventDefault();
      clearSelection();
    }
  });

  // --- Unified Fonts UI ("Мои шрифты" & Editor Pickers) ---
  function installFontControls() {
    const mgmt = $('#fontDialog .font-management');
    if (!mgmt || $('#cloudFontsToolbar')) return;
    const bar = node('div', null, 'ws-cloud-fonts-bar');
    bar.id = 'cloudFontsToolbar';
    const uploadAllBtn = button('cloud', 'Сохранить шрифты в облаке', async () => {
      const ctx = sync.context;
      if (!ctx) { host.show('settings'); return; }
      const scope = await sync.fonts.estimateFontUploadScope();
      if (!scope.count) { host.notify('Все пользовательские шрифты уже синхронизированы.'); return; }
      if (!confirm(`Сохранить пользовательские шрифты в Google Drive (${ctx.account.name})?\nФайлов: ${scope.count} · примерно ${formatBytes(scope.approxBytes)}\n\nСистемные шрифты компьютера не отправляются.`)) return;
      const { job, refreshTasks } = trackResourceJob('font-upload', 'Отправка шрифтов в Google Drive', scope.count);
      try {
        const res = await sync.fonts.uploadAllLocalCustomFonts();
        job.success = res.queued;
        job.result = `Отправлено шрифтов: ${res.queued}`;
        host.notify(job.result);
      } catch (err) {
        job.failed.push({ title: 'Шрифты', message: advice(err) });
        host.notify(advice(err));
      } finally {
        job.finished = true;
        refreshTasks();
        renderFonts();
      }
    }, 'btn btn-outline');
    uploadAllBtn.id = 'cloudFontsUploadAll';
    const autoWrap = node('label', null, 'ws-auto-fonts-label');
    const autoCheck = document.createElement('input');
    autoCheck.type = 'checkbox';
    autoCheck.id = 'workspaceAutoFonts';
    autoCheck.checked = !!sync.context?.autoFonts;
    autoCheck.onchange = () => sync.setAutoFonts(autoCheck.checked);
    autoWrap.append(autoCheck, document.createTextNode(' Сохранять новые пользовательские шрифты в Google Drive'));
    bar.append(uploadAllBtn, autoWrap);
    mgmt.prepend(bar);
  }

  function unifiedByFamily() {
    const items = sync.fonts.listUnifiedFonts();
    const byFamily = new Map();
    for (const item of items) {
      const key = item.family.toLowerCase();
      if (!byFamily.has(key)) byFamily.set(key, { family: item.family, items: [] });
      byFamily.get(key).items.push(item);
    }
    return byFamily;
  }

  function renderFonts() {
    installFontControls();
    const autoEl = $('#workspaceAutoFonts');
    if (autoEl) autoEl.checked = !!sync.context?.autoFonts;
    const uploadAllBtn = $('#cloudFontsUploadAll');
    if (uploadAllBtn) uploadAllBtn.hidden = !sync.context;

    const listEl = $('#fontList');
    if (!listEl) return;
    const term = ($('#fontCatalogSearch')?.value || '').trim().toLocaleLowerCase();
    const source = $('#fontSource');
    if (!source.querySelector('[value=cloud]')) source.add(new Option('Из облака','cloud'));
    const byFamily = unifiedByFamily();
    const allFamilies = new Map();
    for (const fam of host.baseFontFamilies()) allFamilies.set(fam.toLowerCase(), fam);
    for (const [k, group] of byFamily) if (!allFamilies.has(k)) allFamilies.set(k, group.family);

    const sorted = [...allFamilies.values()].sort((a, b) =>
      host.fontFamilyLabel(a).localeCompare(host.fontFamilyLabel(b), 'ru'),
    );

    const frag = document.createDocumentFragment();
    for (const family of sorted) {
      const group = byFamily.get(family.toLowerCase())?.items || [];
      const localItems = group.filter(g => g.local);
      const cloudItems = group.filter(g => g.cloud);
      const label = host.fontFamilyLabel(family);
      const isSystem = host.isSystemFont(family);
      if (source.value !== 'all' && !(source.value === 'cloud' ? cloudItems.length : source.value === 'files' ? localItems.length : !group.length && source.value === (isSystem?'system':'builtin'))) continue;
      const variantsText = group.length
        ? group.map(g => weightLabel(g.weight, g.style)).join(', ')
        : host.baseFontVariants(family).map(([, n]) => n).join(', ');
      if (term && !(label + ' ' + variantsText).toLocaleLowerCase().includes(term)) continue;

      const details = document.createElement('details');
      details.className = 'font-item font-family-installed';
      const summary = document.createElement('summary');
      summary.append(document.createTextNode(label + ' '));
      const tag = document.createElement('small');
      const statusText = group.length
        ? (localItems.length && cloudItems.length ? 'На устройстве и в облаке'
          : cloudItems.length ? (group.some(g => g.pinned) ? 'Офлайн из облака' : group.some(g => g.cached) ? 'В кэше (облако)' : 'В облаке')
            : 'Из файлов')
        : (isSystem ? 'Системный' : family === 'Roboto' ? 'Встроенный' : 'Штатный');
      tag.textContent = statusText;
      summary.append(tag);
      details.append(summary);

      const info = document.createElement('small');
      info.textContent = variantsText;
      details.append(info);
      fontSamples(details,family,group.length ? localItems.map(g=>[g.weight+':'+g.style,weightLabel(g.weight,g.style)]) : host.baseFontVariants(family),!isSystem && (!group.length || localItems.length));

      if (group.length) {
        const actions = node('div', null, 'ws-font-actions');
        const ctx = sync.context;
        if (ctx && localItems.some(g => !g.cloud)) {
          actions.append(button('cloud', 'Сохранить в облаке', async () => {
            try {
              await sync.fonts.uploadFonts(localItems.filter(g => !g.cloud).map(g => g.id));
              host.notify('Шрифт отправлен в Google Drive.');
            } catch (err) { host.notify(advice(err)); }
          }, 'btn btn-outline'));
        }
        if (ctx && cloudItems.some(g => !g.local && !g.pinned)) {
          actions.append(button('pin', 'Сохранить на устройстве', async () => {
            try {
              for (const g of cloudItems.filter(x => !x.local && !x.pinned)) await sync.fonts.pinFont(g.id);
              host.notify('Шрифт сохранён для работы офлайн.');
            } catch (err) { host.notify(advice(err)); }
          }, 'btn btn-outline'));
        }
        if (ctx && group.some(g => g.pinned)) {
          actions.append(button('refresh', 'Разрешить автоочистку', async () => {
            for (const g of group.filter(x => x.pinned)) await sync.fonts.unpinFont(g.id);
            host.notify('Шрифт переведён во временный кэш.');
          }, 'btn btn-outline'));
        }
        if (ctx && cloudItems.length && localItems.length) {
          actions.append(button('device', 'Удалить с устройства', async () => {
            try {
              for (const g of cloudItems.filter(x => x.local)) await sync.fonts.removeFontFromDevice(g.id);
              host.notify('Локальная копия удалена. Шрифт остаётся в облаке.');
            } catch (err) { host.notify(advice(err)); }
          }, 'btn btn-outline'));
        }
        if (ctx && cloudItems.length) {
          actions.append(button('cloud', 'Удалить из облака', async () => {
            try {
              for (const g of cloudItems) await sync.fonts.removeFontFromCloud(g.id);
              host.notify('Шрифт оставлен на устройстве. Удаление из библиотеки Drive в очереди.');
            } catch (err) { host.notify(advice(err)); }
          }, 'btn btn-outline'));
        }
        actions.append(button('trash', 'Удалить загруженные файлы', async () => {
          if (!confirm(`Удалить загруженные начертания «${label}»? Удаление из библиотеки на устройстве и в Drive необратимо. Встроенные копии сохранятся. Без них текст может выглядеть иначе.`)) return;
          try {
            for (const g of group) await sync.fonts.deleteFontCompletely(g.id);
            host.notify(cloudItems.length ? 'Шрифт убран с устройства. Удаление из библиотеки Drive в очереди.' : 'Шрифт удалён из библиотеки.');
          } catch (err) { host.notify(advice(err)); }
        }, 'btn btn-outline ws-danger'));
        details.append(actions);
      }

      frag.append(details);
    }

    if (!frag.childElementCount) {
      const p = node('p', 'Шрифты не найдены.', 'muted');
      frag.append(p);
    }
    listEl.replaceChildren(frag);
  }

  const fontsUI = {
    renderFonts,
    cloudFamilies(category = 'all') {
      if (!['all', 'custom'].includes(category)) return [];
      const res = [];
      for (const group of unifiedByFamily().values()) res.push(group.family);
      return res;
    },
    isAvailable(family) {
      if (!family) return false;
      return unifiedByFamily().has(family.toLowerCase());
    },
    statusFor(family) {
      if (!family) return '';
      if (loadingFonts.has(family.toLowerCase())) return 'loading';
      if (fontErrors.has(family.toLowerCase())) return 'error';
      const group = unifiedByFamily().get(family.toLowerCase())?.items;
      if (!group?.length) return '';
      if (group.some(g => g.local && g.cloud)) return 'both';
      if (group.some(g => g.local)) return 'local';
      if (group.some(g => g.pinned)) return 'pinned';
      if (group.some(g => g.cached)) return 'cached';
      if (group.some(g => g.status === 'pending')) return 'pending';
      return 'cloud';
    },
    cloudVariants(family) {
      const group = unifiedByFamily().get(family.toLowerCase())?.items || [];
      if (!group.length) return [];
      return [...new Map(group.map(g => [`${g.weight}:${g.style}`, [`${g.weight}:${g.style}`, weightLabel(g.weight, g.style)]])).values()]
        .sort((a, b) => Number.parseInt(a[0]) - Number.parseInt(b[0]));
    },
    needsLoad(family, weight = '400', style = 'normal') {
      const group = unifiedByFamily().get(family.toLowerCase())?.items || [];
      if (!group.length) return false;
      const match = group.find(g => String(g.weight) === String(weight) && g.style === style) || group[0];
      if (!match) return false;
      if (match.local) return false;
      return !sync.context?.loadedCloudFonts?.has(match.id);
    },
    async ensureFamilyReady(family, weight = '400', style = 'normal') {
      const key = family.toLowerCase();
      const group = unifiedByFamily().get(key)?.items || [];
      if (!group.length) return null;
      const match = group.find(g => String(g.weight) === String(weight) && g.style === style) || group[0];
      if (!match || match.local) return match?.local || null;
      const cacheKey = `${key}:${match.weight}:${match.style}`;
      if (loadingFonts.has(cacheKey)) return loadingFonts.get(cacheKey);
      fontErrors.delete(key);
      const task = sync.fonts.ensureFontLoaded(match.id)
        .then(res => res.record)
        .catch(err => {
          fontErrors.set(key, advice(err));
          throw err;
        })
        .finally(() => {
          loadingFonts.delete(cacheKey);
          loadingFonts.delete(key);
        });
      loadingFonts.set(key, task);
      loadingFonts.set(cacheKey, task);
      return task;
    },
    loadedFonts() {
      return sync.fonts.loadedCloudFontRecords();
    },
    onLocalImported(entries) {
      if (!entries?.length || !sync.context?.autoFonts || !sync.online) return;
      void sync.fonts.uploadFonts(entries.map(e => e.id)).catch(() => {});
    },
  };

  const resourcesUI = {
    renderLibrary,
    renderAssetsPopover,
    resolveProjectId,
    clearSelection,
    hasCloudOnlyItems(projectId) {
      const view = projectView(projectId);
      return view.resources.some(r=>r.cloud && !r.local) || view.folders.some(f=>f.cloud && !f.local);
    },
    hasFolder(projectId, folderId) {
      const pid = projectId || resolveProjectId();
      if (!pid || !folderId) return false;
      return projectView(pid).folders.some(f => f.id === folderId);
    },
    async createFolder(projectId, parentId) {
      const name = prompt('Название новой папки', 'Новая папка')?.trim();
      if (!name) return false;
      await sync.resources.createFolder(projectId, { name, parentId: parentId || '', syncToCloud: !!sync.context?.autoResources });
      host.notify('Папка создана.');
      return true;
    },
    async renameFolder(projectId, folderId) {
      const view = projectView(projectId);
      const folder = view.folders.find(f => f.id === folderId);
      if (!folder) return false;
      const name = prompt('Название папки', folder.name)?.trim();
      if (!name || name === folder.name) return false;
      await sync.resources.renameFolder(projectId, folderId, name);
      return true;
    },
    async deleteFolder(projectId, folderId) {
      const view = projectView(projectId);
      const folder = view.folders.find(f => f.id === folderId);
      if (!folder) return false;
      await deleteFolderWithConfirm(projectId, folder);
      return true;
    },
    async moveResource(projectId, resId, targetFolderId) {
      await sync.resources.moveResources(projectId, [resId], targetFolderId || '');
    },
    async onLocalResourcesAdded(projectId, addedAssets) {
      if (!addedAssets?.length || !sync.context?.autoResources || !sync.online) return;
      await sync.resources.uploadResources(projectId, addedAssets.map(a => a.id));
    },
    reportImportResult({ total = 0, added = 0, duplicates = 0, failed = [] } = {}) {
      if (!total) return;
      const { job, refreshTasks } = trackResourceJob('res-import', 'Импорт ресурсов', total);
      job.success = added;
      if (duplicates) job.skips.push(['Дубликаты', `Пропущено: ${duplicates}`]);
      for (const f of failed) {
        job.failed.push({ title: f.name || 'Файл', message: f.reason || 'Ошибка импорта' });
      }
      job.result = [
        `Добавлено: ${added}`,
        duplicates ? `дубли: ${duplicates}` : '',
        failed.length ? `ошибок: ${failed.length}` : '',
      ].filter(Boolean).join(' · ');
      job.finished = true;
      refreshTasks();
    },
    async uploadProjectResourcesWithConfirm(projectId) {
      const ctx = sync.context;
      if (!ctx) { host.show('settings'); return; }
      const scope = await sync.resources.estimateUploadScope(projectId);
      if (!scope.count && !scope.folderCount) {
        host.notify('Все ресурсы этого проекта уже сохранены в Google Drive.');
        return;
      }
      const projName = sync.projects().find(p => p.id === projectId)?.name || 'Проект';
      if (!confirm(`Сохранить ресурсы проекта «${projName}» в Google Drive (${ctx.account.name})?\nФайлов: ${scope.count} (папок: ${scope.folderCount}) · примерно ${formatBytes(scope.approxBytes)}`)) return;
      const view = projectView(projectId);
      const items = view.resources.filter(r => r.local && (!r.cloud || r.status === 'error'));
      if (items.length) await runBulkResourceAction('upload', projectId, items);
      else await sync.resources.uploadProjectResources(projectId);
    },
  };

  const preflightBackup = createBackupPreflight({
    getDb: () => host.db(),
    sync,
    host,
    manager,
    projectView,
  });

  return { resourcesUI, fontsUI, preflightBackup };
}
