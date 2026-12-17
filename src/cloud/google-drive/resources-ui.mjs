import { icon, node, when } from './library-view.mjs';
import { advice } from './library-feedback.mjs';
import { buildUnifiedResourceView, wouldCreateFolderCycle } from './resource-metadata.mjs';
import { decodeDataUrl, readDedupStats } from './asset-blobs.mjs';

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

export function createResourcesUI({ host, sync, multi, editor, menu, button, grid, search, sort, filter, update }) {
  const thumbUrls = new Map();
  const thumbPending = new Map();
  const loadingFonts = new Map();
  const fontErrors = new Map();
  const selectedIds = new Set();
  let currentProjectId = null;
  let lastAnchorId = null;
  let visibleResources = [];
  let lastGridSignature = '';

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
    if (resetGrid) lastGridSignature = '';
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

  function resolveProjectId() {
    const cur = host.current?.();
    if (cur) return cur;
    const all = sync.projects();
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

  function requestThumbUrl(projectId, resource) {
    if (resource.local?.src) return Promise.resolve(resource.local.src);
    const thumbId = resource.thumbId || resource.cloud?.thumbId;
    if (!thumbId || !sync.context) return Promise.resolve(null);
    if (thumbUrls.has(thumbId)) return Promise.resolve(thumbUrls.get(thumbId));
    if (thumbPending.has(thumbId)) return thumbPending.get(thumbId);
    const p = sync.resources.loadThumbnailUrl(projectId, resource.id)
      .then(url => {
        if (url) thumbUrls.set(thumbId, url);
        return url;
      })
      .catch(() => null)
      .finally(() => thumbPending.delete(thumbId));
    thumbPending.set(thumbId, p);
    return p;
  }

  function hydrateThumb(img, projectId, resource) {
    if (resource.local?.src) {
      img.src = resource.local.src;
      return;
    }
    const thumbId = resource.thumbId || resource.cloud?.thumbId;
    if (thumbId && thumbUrls.has(thumbId)) {
      img.src = thumbUrls.get(thumbId);
      return;
    }
    if (!thumbId || !sync.online) return;
    void requestThumbUrl(projectId, resource).then(url => {
      if (url && img.isConnected) img.src = url;
    });
  }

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
            job.success++;
          } else if (mode === 'delete') {
            await sync.resources.deleteCompletely(projectId, [item.id]);
            job.success++;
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
    const thumbId = resource.thumbId || resource.cloud?.thumbId;
    if (thumbId && thumbUrls.has(thumbId)) img.src = thumbUrls.get(thumbId);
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
    const textarea = document.createElement('textarea');
    textarea.className = 'project-title-edit';
    textarea.rows = 2;
    textarea.maxLength = isFolder ? 100 : 180;
    textarea.value = original;
    label.textContent = '';
    label.append(textarea);
    textarea.focus();
    textarea.select();
    let done = false;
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
      host.render();
    };
    textarea.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); void finish(false); }
    });
    textarea.addEventListener('blur', () => { if (textarea.isConnected) void finish(true); }, { once: true });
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

  function showMenu(anchor, buildFn) {
    const info = node('section');
    menu.replaceChildren(info);
    const ctx = sync.context;
    const item = (symbol, text, fn, style) => {
      const b = button(symbol, text, () => {
        menu.close();
        if (ctx === sync.context) void fn();
      }, style);
      info.append(b);
      return b;
    };
    const divider = () => info.append(node('hr'));
    buildFn({ info, item, divider });
    item('close', 'Закрыть', () => {});
    menu.showModal();
    info.querySelector('button')?.focus();
    menu.scrollTop = 0;
    const box = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, box.right - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, box.bottom + 4)) + 'px';
  }

  function detailsResource(projectId, resource, anchor, card) {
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
          if (confirm(`Удалить выбранные ресурсы (${group.length}) на устройстве и в облаке? Уже созданные документы останутся нетронутыми.`)) {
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
        const label = card?.querySelector('.project-title');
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
            host.notify('Ресурс оставлен на устройстве и отвязан от облака.');
          } catch (err) { host.notify(advice(err)); }
        });
      }
      divider();
      item('trash', 'Удалить полностью', async () => {
        if (!confirm(`Удалить ресурс «${resource.name}»? Уже созданные документы останутся нетронутыми.`)) return;
        try {
          await sync.resources.deleteCompletely(projectId, [resource.id]);
          host.notify('Ресурс удалён.');
        } catch (err) { host.notify(advice(err)); }
      }, 'ws-danger');
    });
  }

  function detailsFolder(projectId, folder, anchor, card) {
    const ctx = sync.context;
    showMenu(anchor, ({ info, item, divider }) => {
      info.append(node('strong', folder.name));
      info.append(node('p', folder.error || statusTitles[folder.status] || '', `ws-${folder.status}`));
      if (folder.conflict) {
        item('alert', 'Разрешить конфликт папки', () => openResourceConflictDialog(projectId, folder, true));
      }
      item('folder', 'Открыть', () => host.openResourceFolder(folder.id));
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
    });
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
    const destroy = confirm(
      `Папка «${folder.name}»: удалить вместе с содержимым (${insideCount} ресурсов)?\nOK — удалить папку и содержимое.\nОтмена — выбрать перемещение ресурсов в корень.`,
    );
    if (!destroy && !confirm('Переместить все ресурсы этой папки (и вложенных папок) в корень и удалить папки?')) return;
    try {
      await sync.resources.deleteFolder(projectId, folder.id, { deleteContents: destroy });
      host.notify('Папка удалена.');
    } catch (err) { host.notify(advice(err)); }
  }

  function renderLibrary() {
    const projectId = resolveProjectId();
    currentProjectId = projectId;
    const controls = $('#cardListControls');
    const density = $('#workspaceColumns');
    const switcher = $('#libraryViewControls');
    if (controls) controls.classList.remove('hidden');
    if (switcher) {
      switcher.classList.remove('hidden');
      for (const b of switcher.querySelectorAll('[data-library-view]')) b.hidden = true;
    }
    if (density) density.hidden = false;

    const noteSpan = $('#resourceControls > span');
    if (noteSpan) {
      noteSpan.textContent = sync.context
        ? 'Общая библиотека ресурсов (локально и Google Drive)'
        : 'Локальная библиотека изображений этого проекта';
    }

    if (!projectId) {
      grid.replaceChildren(node('div', 'Выбери или создай проект для работы с ресурсами.', 'empty-state'));
      $('#resourceBreadcrumbs').replaceChildren();
      return;
    }

    const view = projectView(projectId);
    let activeFolderId = host.getResourceFolderId?.() || null;
    if (activeFolderId && !view.folders.some(f => f.id === activeFolderId)) {
      activeFolderId = null;
      host.setResourceFolderId?.(null);
    }

    // Breadcrumbs
    const bc = $('#resourceBreadcrumbs');
    bc.replaceChildren();
    const rootBtn = node('button', 'Все ресурсы');
    rootBtn.type = 'button';
    rootBtn.dataset.folderOpen = 'root';
    rootBtn.dataset.dropFolder = '';
    bc.append(rootBtn);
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
    for (const f of path) {
      bc.append(node('span', '›'));
      const b = node('button', f.name);
      b.type = 'button';
      b.dataset.folderOpen = f.id;
      b.dataset.dropFolder = f.id;
      bc.append(b);
    }

    const q = (search?.value || '').trim().toLocaleLowerCase('ru');
    const storageVal = filter?.value || 'all';
    const [sortField, sortOrder] = (sort?.value || 'updated-desc').split('-');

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
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));

    const resources = view.resources
      .filter(r => (q ? r.name.toLocaleLowerCase('ru').includes(q) : (r.effectiveFolderId || '') === (activeFolderId || '')))
      .filter(matchesStorage)
      .sort((a, b) => {
        const cmp = sortField === 'title'
          ? a.name.localeCompare(b.name, 'ru')
          : sortField === 'created'
            ? Number(a.createdAt || 0) - Number(b.createdAt || 0)
            : Number(a.updatedAt || 0) - Number(b.updatedAt || 0);
        return sortOrder === 'asc' ? cmp : -cmp;
      });

    visibleResources = resources;
    for (const id of [...selectedIds]) {
      if (!resources.some(r => r.id === id)) selectedIds.delete(id);
    }

    const signatureKey = JSON.stringify([
      projectId, activeFolderId || '', q, storageVal, sortField, sortOrder,
      folders.map(f => [f.id, f.name, f.status, f.treeIssue, !!f.conflict]),
      resources.map(r => [r.id, r.name, r.status, r.pinned, r.hasCached, r.treeIssue, !!r.conflict, r.thumbId, r.local?.src?.length || 0]),
    ]);
    const isResourceGrid = grid.classList.contains('resource-grid') && !grid.querySelector('[data-docid]');
    if (signatureKey === lastGridSignature && grid.childElementCount > 0 && isResourceGrid) {
      paintSelection();
      return;
    }
    lastGridSignature = signatureKey;

    const fragment = document.createDocumentFragment();

    const folderIconSvg = '<svg viewBox="0 0 64 48" aria-hidden="true"><path d="M5 13V9Q5 6 9 6H26L32 12H55Q59 12 59 17V40Q59 44 55 44H9Q5 44 5 40Z"/></svg>';
    for (const folder of folders) {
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

      const btn = node('button', null, 'resource-folder-preview');
      btn.type = 'button';
      btn.dataset.folderOpen = folder.id;
      btn.title = `Открыть папку «${folder.name}»`;
      btn.setAttribute('aria-label', btn.title);
      btn.onclick = () => host.openResourceFolder(folder.id);

      const gridPreview = node('span', null, 'folder-preview-grid');
      gridPreview.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 4; i++) {
        const cell = node('span', null, 'folder-preview-cell' + (previews[i] ? '' : ' folder-preview-placeholder'));
        if (previews[i]) {
          const img = document.createElement('img');
          img.alt = '';
          img.loading = 'lazy';
          hydrateThumb(img, projectId, previews[i]);
          cell.append(img);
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
      card.append(btn, footer, moreBtn);
      card.oncontextmenu = e => { e.preventDefault(); detailsFolder(projectId, folder, moreBtn, card); };
      fragment.append(card);
    }

    for (const res of resources) {
      const card = node('article', null, 'project-card asset-card ws-card ws-res-card');
      card.dataset.assetid = res.id;
      card.dataset.key = `${projectId}:${res.id}`;
      card.dataset.storage = res.status;
      card.draggable = true;

      const thumb = node('div', null, 'project-thumb');
      thumb.tabIndex = 0;
      thumb.setAttribute('role', 'button');
      thumb.setAttribute('aria-label', `Использовать ресурс ${res.name}`);
      const img = document.createElement('img');
      img.alt = res.name;
      img.loading = 'lazy';
      hydrateThumb(img, projectId, res);
      thumb.append(img);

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

      card.append(thumb, titleEl, meta, moreBtn);
      card.oncontextmenu = e => { e.preventDefault(); detailsResource(projectId, res, moreBtn, card); };
      fragment.append(card);
    }

    if (!folders.length && !resources.length) {
      const empty = node('div', null, 'empty-state');
      empty.append(node('strong', q || storageVal !== 'all' ? 'Ничего не найдено' : 'В этой папке пока нет ресурсов'));
      empty.append(node('p', q || storageVal !== 'all' ? 'Измени фильтр или поисковый запрос.' : 'Нажми «+», чтобы загрузить изображения, или создай папку.'));
      fragment.append(empty);
    }

    grid.replaceChildren(fragment);
    paintSelection();
  }

  function renderAssetsPopover() {
    const projectId = resolveProjectId();
    const list = $('#assetsPopoverGrid');
    const bc = $('#assetsPopoverBreadcrumbs');
    if (!list || !bc) return;
    if (!projectId) {
      bc.replaceChildren();
      list.replaceChildren(node('div', 'Выбери проект для доступа к ресурсам.', 'assets-empty'));
      return;
    }
    const view = projectView(projectId);
    let activeFolderId = host.getResourceFolderId?.() || null;
    if (activeFolderId && !view.folders.some(f => f.id === activeFolderId)) {
      activeFolderId = null;
      host.setResourceFolderId?.(null);
    }
    bc.replaceChildren();
    const rootBtn = node('button', 'Все ресурсы');
    rootBtn.type = 'button';
    rootBtn.dataset.folderOpen = 'root';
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
      bc.append(b);
    }

    const folders = view.folders
      .filter(f => (f.effectiveParentId || '') === (activeFolderId || ''))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    const resources = view.resources
      .filter(r => (r.effectiveFolderId || '') === (activeFolderId || ''))
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));

    const frag = document.createDocumentFragment();
    const folderIconSvg = '<svg viewBox="0 0 64 48" aria-hidden="true"><path d="M5 13V9Q5 6 9 6H26L32 12H55Q59 12 59 17V40Q59 44 55 44H9Q5 44 5 40Z"/></svg>';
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
      tile.append(openBtn, nameSpan);
      frag.append(tile);
    }

    for (const res of resources) {
      const choice = node('div', null, 'assets-choice');
      choice.dataset.assetPopId = res.id;
      choice.draggable = true;
      choice.title = `Добавить на холст: ${res.name}`;
      const previewBtn = node('button', null, 'assets-preview');
      previewBtn.type = 'button';
      previewBtn.dataset.insertPopId = res.id;
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      hydrateThumb(img, projectId, res);
      previewBtn.append(img);
      if (res.cloud && !res.local && !res.hasCached) {
        const badge = node('span', null, 'ws-pop-cloud-badge');
        badge.innerHTML = icon('cloud');
        badge.title = 'Загрузится из Google Drive при выборе';
        previewBtn.append(badge);
      }
      const nameSpan = node('span', res.name, 'assets-name');
      choice.append(previewBtn, nameSpan);
      choice.onclick = async ev => {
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
      frag.append(choice);
    }

    if (!folders.length && !resources.length) {
      frag.append(node('div', 'Папка пуста. Нажми «+», чтобы добавить изображение, или создай папку.', 'assets-empty'));
    }
    list.replaceChildren(frag);
  }

  // Keyboard shortcuts for resource selection
  window.addEventListener('keydown', e => {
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
              host.notify('Шрифт оставлен на устройстве и удалён из облака.');
            } catch (err) { host.notify(advice(err)); }
          }, 'btn btn-outline'));
        }
        actions.append(button('trash', 'Удалить загруженные файлы', async () => {
          if (!confirm(`Удалить загруженные начертания «${label}»? Существующие документы сохранят встроенные шрифты.`)) return;
          try {
            for (const g of group) await sync.fonts.deleteFontCompletely(g.id);
            host.notify('Шрифт удалён из библиотеки.');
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
    clearSelection,
    hasFolder(projectId, folderId) {
      if (!projectId || !folderId) return false;
      return projectView(projectId).folders.some(f => f.id === folderId);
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

  async function preflightBackup({ selectedIds = null } = {}) {
    const ctx = sync.context;
    if (!ctx) return { ok: true };
    const targetProjectIds = selectedIds ? new Set(selectedIds) : new Set(sync.projects().map(p => p.id));
    const missingResources = [];
    for (const pid of targetProjectIds) {
      const view = projectView(pid);
      for (const r of view.resources) {
        if (r.cloud && !r.local) missingResources.push({ projectId: pid, resource: r });
      }
    }
    const missingFonts = sync.fonts.listUnifiedFonts().filter(f => f.cloud && !f.local);
    if (!missingResources.length && !missingFonts.length) return { ok: true };

    const mr = missingResources.length;
    const mf = missingFonts.length;
    if (sync.online) {
      const downloadFirst = confirm(
        `В выбранную резервную копию входят нескачанные облачные данные (ресурсов: ${mr}, шрифтов: ${mf}).\n` +
        `Нажми «OK», чтобы скачать их на устройство перед созданием полного ZIP.\n` +
        `Нажми «Отмена», чтобы выбрать неполную локальную копию или прервать.`,
      );
      if (downloadFirst) {
        for (const { projectId, resource } of missingResources) {
          await sync.resources.ensureResourceData(projectId, resource.id, { materializeLocal: true });
        }
        for (const font of missingFonts) {
          const { record } = await sync.fonts.ensureFontLoaded(font.id);
          await host.persistCloudFontLocally?.(record);
        }
        return { ok: true };
      }
    }

    const partial = confirm(
      `Создать НЕПОЛНУЮ локальную резервную копию?\n` +
      `Не будут включены нескачанные облачные данные: ресурсов ${mr}, шрифтов ${mf}.` +
      (!sync.online ? '\n(Нет подключения к Google Drive для их скачивания.)' : ''),
    );
    if (!partial) {
      return { ok: false, reason: `Резервное копирование отменено: отсутствуют облачные ресурсы (${mr}) и шрифты (${mf}).` };
    }
    return { ok: true, partial: true, missingResources: mr, missingFonts: mf };
  }

  return { resourcesUI, fontsUI, preflightBackup };
}
