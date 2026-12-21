import { icon, node, when } from './library-view.mjs';
import { advice } from './library-feedback.mjs';
import { prepareCloudPreviewResources } from './editor-session.mjs';
import { defaultCopyTitle, paginateTimeline } from './revision-history.mjs';
import { validVersionLabel } from './revision-metadata.mjs';

function slideNoun(n) {
  if (n % 100 >= 11 && n % 100 <= 14) return n + ' холстов';
  if (n % 10 === 1) return n + ' холст';
  if ([2, 3, 4].includes(n % 10)) return n + ' холста';
  return n + ' холстов';
}

function versionNoun(n) {
  if (n % 100 >= 11 && n % 100 <= 14) return n + ' версий';
  if (n % 10 === 1) return n + ' версия';
  if ([2, 3, 4].includes(n % 10)) return n + ' версии';
  return n + ' версий';
}

export function createHistoryDialog({ sync, host, editor, multi, operations, openConflict }) {
  const dialog = node('dialog', null, 'ws-history-dialog');
  dialog.id = 'workspaceHistory';
  dialog.setAttribute('aria-labelledby', 'wsHistoryTitle');
  document.body.append(dialog);

  const subDialog = node('dialog', null, 'ws-confirm ws-history-subdialog');
  subDialog.id = 'workspaceHistoryConfirm';
  subDialog.setAttribute('aria-labelledby', 'wsHistorySubTitle');
  document.body.append(subDialog);

  let activeCleanup = () => {};
  let busy = false;

  dialog.addEventListener('close', () => {
    activeCleanup();
    activeCleanup = () => {};
    dialog.replaceChildren();
  });

  dialog.addEventListener('cancel', e => {
    if (busy) {
      e.preventDefault();
      return;
    }
  });

  subDialog.onkeydown = e => e.stopPropagation();

  function confirmModal(buildContent) {
    return new Promise(resolve => {
      const finish = value => {
        if (subDialog.open) subDialog.close(value);
      };
      subDialog.onclose = () => {
        const val = subDialog.returnValue;
        subDialog.replaceChildren();
        resolve(val);
      };
      buildContent(finish);
      subDialog.returnValue = '';
      subDialog.showModal();
    });
  }

  async function open(row) {
    const ctx = sync.context;
    if (!ctx || (!row.cloud && !row.remote)) {
      host.notify('История версий доступна для документов, сохранённых в Google Drive.');
      return;
    }

    const controller = new AbortController();
    const disposers = [];
    const leasedRevisions = new Set();
    let previewAbort = null;
    let compareAbort = null;

    const releaseLeases = () => {
      for (const revId of leasedRevisions) {
        sync.setHistoryBusy?.(row.projectId, row.docId, revId, false);
      }
      leasedRevisions.clear();
    };

    const trackLease = revId => {
      if (!revId || leasedRevisions.has(revId)) return;
      leasedRevisions.add(revId);
      sync.setHistoryBusy?.(row.projectId, row.docId, revId, true);
    };

    activeCleanup();
    activeCleanup = () => {
      controller.abort();
      previewAbort?.abort();
      compareAbort?.abort();
      releaseLeases();
      for (const fn of disposers) {
        try { fn(); } catch {}
      }
      disposers.length = 0;
    };

    const renderLoading = () => {
      const head = node('header', null, 'ws-history-header');
      const titleBox = node('div', null, 'ws-history-heading');
      const h2 = node('h2', 'История версий');
      h2.id = 'wsHistoryTitle';
      titleBox.append(h2, node('p', row.title || 'Без названия', 'ws-history-docname'));
      const closeBtn = node('button', null, 'ws-history-close');
      closeBtn.type = 'button';
      closeBtn.innerHTML = icon('close');
      closeBtn.setAttribute('aria-label', 'Закрыть');
      closeBtn.onclick = () => dialog.close();
      head.append(titleBox, closeBtn);
      const body = node('div', null, 'ws-history-loading');
      body.append(node('p', 'Загружаем список версий…'));
      dialog.replaceChildren(head, body);
    };

    renderLoading();
    if (!dialog.open) dialog.showModal();

    let info;
    try {
      info = await sync.inspectHistory(row);
      if (!info.timeline.length && sync.online) info = await sync.inspectHistory(row,{refreshRemote:true});
    } catch (error) {
      if (controller.signal.aborted) return;
      dialog.close();
      host.notify(advice(error));
      return;
    }
    if (controller.signal.aborted) return;
    if (ctx !== sync.context) { dialog.close(); return; }
    const closeOnSwitch = () => { if (subDialog.open) subDialog.close('cancel'); dialog.close(); };
    ctx.controller.signal.addEventListener('abort',closeOnSwitch,{once:true});
    disposers.push(()=>ctx.controller.signal.removeEventListener('abort',closeOnSwitch));

    const state = {
      info,
      filter: 'all',
      page: 1,
      pageSize: 25,
      selectedId: info.currentHead?.revisionId || info.timeline[0]?.revisionId || null,
      compareMode: false,
      compareSlide: 0,
      compareUnsavedView: false,
      mobilePane: 'preview',
      mobileCompareTarget: 'selected',
      slideByRev: new Map(),
      editingLabelFor: null,
      thumbUrls: new Map(),
      thumbQueue: [],
      thumbActive: 0,
      thumbSeen: new Set(),
      decodedCache: new Map(),
    };

    const filteredItems = () => state.filter === 'important'
      ? state.info.timeline.filter(item => item.protected)
      : state.info.timeline;

    const selectedItem = () =>
      state.info.timeline.find(item => item.revisionId === state.selectedId) ||
      filteredItems()[0] ||
      state.info.timeline[0] ||
      null;

    // Bounded-concurrency lazy thumbnail loader (zero full .kartodoc downloads).
    const enqueueThumb = (item, imgEl, fallbackEl) => {
      if (!item?.thumbFileId || item.duplicate || item.deleted) return;
      const existingUrl = state.thumbUrls.get(item.thumbFileId);
      if (existingUrl) {
        imgEl.src = existingUrl;
        imgEl.onload = () => { fallbackEl.hidden = true; imgEl.classList.add('ready'); };
        return;
      }
      if (state.thumbSeen.has(item.thumbFileId)) return;
      state.thumbSeen.add(item.thumbFileId);
      state.thumbQueue.push({ item, imgEl, fallbackEl });
      drainThumbs();
    };

    const drainThumbs = () => {
      while (state.thumbActive < 3 && state.thumbQueue.length && !controller.signal.aborted) {
        const task = state.thumbQueue.shift();
        state.thumbActive++;
        ctx.library.thumbnail(task.item, controller.signal).then(blob => {
          if (!blob || controller.signal.aborted) return;
          const url = URL.createObjectURL(blob);
          disposers.push(() => URL.revokeObjectURL(url));
          state.thumbUrls.set(task.item.thumbFileId, url);
          if (task.imgEl.isConnected) {
            task.imgEl.onload = () => { task.fallbackEl.hidden = true; task.imgEl.classList.add('ready'); };
            task.imgEl.src = url;
          }
        }).catch(() => {}).finally(() => {
          state.thumbActive--;
          drainThumbs();
        });
      }
    };

    const observer = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(entries => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const el = entry.target;
            observer.unobserve(el);
            const revId = el.dataset.revisionId;
            const item = state.info.timeline.find(t => t.revisionId === revId);
            const img = el.querySelector('img');
            const fallback = el.querySelector('.ws-history-thumb-fallback');
            if (item && img && fallback) enqueueThumb(item, img, fallback);
          }
        }, { rootMargin: '120px' })
      : null;
    if (observer) disposers.push(() => observer.disconnect());

    async function loadVersionPreviewInto(revItem, slideIdx, boxEl, abortSignal, { preferFull = false } = {}) {
      if (abortSignal.aborted) return;
      if (!revItem) {
        boxEl.replaceChildren(node('div', 'Версия недоступна', 'ws-history-preview-empty'));
        return;
      }
      if (!revItem.available) {
        boxEl.replaceChildren(node('div', revItem.duplicate
          ? 'Обнаружен дубликат этой версии. Предпросмотр отключён.'
          : 'Эта версия удалена или недоступна в Google Drive.', 'ws-history-preview-empty'));
        return;
      }
      if (slideIdx >= revItem.slideCount) {
        boxEl.replaceChildren(node('div',
          `В этой версии ${slideNoun(revItem.slideCount)}. Холст ${slideIdx + 1} отсутствует.`,
          'ws-history-preview-empty'));
        return;
      }

      const placeholder = node('div', 'Загружаем предпросмотр…', 'ws-history-preview-empty');
      boxEl.replaceChildren(placeholder);

      const thumbId = slideIdx === 0 ? revItem.thumbFileId : revItem.extraThumbs?.[slideIdx - 1] || null;
      let shownThumb = false;
      if (thumbId && !preferFull) {
        let thumbUrl = state.thumbUrls.get(thumbId);
        if (!thumbUrl) {
          const thumbEntry = { ...revItem, thumbFileId: thumbId };
          thumbUrl = await ctx.library.thumbnail(thumbEntry, abortSignal).then(blob => {
            if (!blob) return null;
            const url = URL.createObjectURL(blob);
            disposers.push(() => URL.revokeObjectURL(url));
            state.thumbUrls.set(thumbId, url);
            return url;
          }).catch(() => null);
        }
        if (thumbUrl && !abortSignal.aborted) {
          const img = node('img');
          img.alt = revItem.label || state.info.docTitle;
          img.src = thumbUrl;
          boxEl.replaceChildren(img);
          shownThumb = true;
        }
      }

      const cachedLocally = revItem.cached || revItem.historyCached || state.decodedCache.has(revItem.revisionId);
      const needsFull = preferFull || cachedLocally || !shownThumb;
      if (!needsFull) return;

      if (!cachedLocally && !sync.online) {
        if (!shownThumb) {
          boxEl.replaceChildren(node('div', 'Предпросмотр недоступен без подключения к Google Drive.', 'ws-history-preview-empty'));
        }
        return;
      }

      try {
        trackLease(revItem.revisionId);
        let entry = state.decodedCache.get(revItem.revisionId);
        if (!entry) {
          const decoded = await ctx.library.withHistoryLease(
            state.info.projectId,
            state.info.docId,
            revItem.revisionId,
            () => ctx.library.historySource(state.info.projectId, state.info.docId, revItem.revisionId, {
              cacheOnly: !sync.online && !revItem.cached && !revItem.historyCached,
              cancel: abortSignal,
            }),
            abortSignal,
          );
          if (abortSignal.aborted) return;
          const cloneForPreview = {
            doc: structuredClone(decoded.doc),
            dependencies: decoded.dependencies,
          };
          const res = await prepareCloudPreviewResources(cloneForPreview, new Set());
          disposers.push(res.dispose);
          entry = { previewDoc: cloneForPreview.doc, decoded };
          state.decodedCache.set(revItem.revisionId, entry);
        }
        if (abortSignal.aborted) return;
        const canvas = await host.renderSlidePreview(entry.previewDoc, slideIdx, 640);
        if (abortSignal.aborted) return;
        boxEl.replaceChildren(canvas);
      } catch (error) {
        if (abortSignal.aborted) return;
        if (!shownThumb) {
          const isIntegrity = /SHA-256|Повреждён|Подмена|недоступна/i.test(error?.message || '');
          boxEl.replaceChildren(node('div',
            isIntegrity ? 'Не удалось проверить целостность этой версии.' : 'Предпросмотр недоступен.',
            'ws-history-preview-empty'));
        }
      }
    }

    async function loadUnsavedPreviewInto(slideIdx, boxEl, abortSignal) {
      if (abortSignal.aborted) return;
      const liveRow = sync.lookup(state.info.projectId, state.info.docId);
      const session = editor.sessionFor?.(ctx, state.info.projectId, state.info.docId);
      let doc = host.tabDocSnapshot?.(session ? session.id : state.info.docId) || null;
      if (!doc && liveRow?.local) doc = liveRow.local;
      if (!doc) {
        boxEl.replaceChildren(node('div', 'Несохранённые правки хранятся в активной вкладке редактора.', 'ws-history-preview-empty'));
        return;
      }
      const totalSlides = doc.slides?.length || 1;
      if (slideIdx >= totalSlides) {
        boxEl.replaceChildren(node('div', `В несохранённой версии ${slideNoun(totalSlides)}. Холст ${slideIdx + 1} отсутствует.`, 'ws-history-preview-empty'));
        return;
      }
      try {
        const canvas = await host.renderSlidePreview(doc, slideIdx, 640);
        if (!abortSignal.aborted) boxEl.replaceChildren(canvas);
      } catch {
        if (!abortSignal.aborted) {
          boxEl.replaceChildren(node('div', 'Не удалось отрисовать несохранённый макет.', 'ws-history-preview-empty'));
        }
      }
    }

    function refreshAll() {
      if (controller.signal.aborted) return;
      const items = filteredItems();
      const sel = selectedItem();
      if (sel) state.selectedId = sel.revisionId;

      const head = node('header', null, 'ws-history-header');
      const titleBox = node('div', null, 'ws-history-heading');
      const h2 = node('h2', 'История версий');
      h2.id = 'wsHistoryTitle';
      const subText = `«${state.info.docTitle}»` +
        (state.info.projectName ? ` · ${state.info.projectName}` : '') +
        ` · ${versionNoun(state.info.timeline.length)}`;
      titleBox.append(h2, node('p', subText, 'ws-history-docname'));

      const headerActions = node('div', null, 'ws-history-head-actions');
      const compareBtn = node('button', state.compareMode ? 'К обычному просмотру' : 'Сравнить с текущей', 'btn btn-outline ws-history-compare-btn');
      compareBtn.type = 'button';
      compareBtn.innerHTML = icon('compare') + `<span>${state.compareMode ? 'Обычный просмотр' : 'Сравнить с текущей'}</span>`;
      compareBtn.disabled = !state.info.currentHead || state.info.timeline.length < 2;
      compareBtn.classList.toggle('is-active', state.compareMode);
      compareBtn.onclick = () => {
        state.compareMode = !state.compareMode;
        if (state.compareMode) {
          if (sel?.isCurrent && state.info.timeline.length > 1) {
            const alt = state.info.timeline.find(t => !t.isCurrent);
            if (alt) state.selectedId = alt.revisionId;
          }
          state.compareSlide = 0;
          state.mobilePane = 'compare';
        } else {
          state.mobilePane = 'preview';
        }
        refreshAll();
      };

      const closeBtn = node('button', null, 'ws-history-close');
      closeBtn.type = 'button';
      closeBtn.innerHTML = icon('close');
      closeBtn.setAttribute('aria-label', 'Закрыть');
      closeBtn.onclick = () => { if (!busy) dialog.close(); };
      headerActions.append(compareBtn, closeBtn);
      head.append(titleBox, headerActions);

      const banners = node('div', null, 'ws-history-banners');
      if (!sync.online) {
        const off = node('div', null, 'ws-history-banner is-offline');
        off.setAttribute('role', 'status');
        off.append(node('span', 'Нет подключения к Google Drive. Показаны сохранённые на устройстве сведения; старые версии без локальной копии недоступны офлайн.'));
        banners.append(off);
      }
      if (state.info.hasConflict) {
        const conf = node('div', null, 'ws-history-banner is-conflict');
        conf.setAttribute('role', 'alert');
        conf.append(node('span', 'Есть неразрешённый конфликт версий. Сначала разрешите конфликт, прежде чем восстанавливать прошлую версию.'));
        if (openConflict) {
          const resolveBtn = node('button', 'Разрешить конфликт', 'btn btn-outline');
          resolveBtn.type = 'button';
          resolveBtn.onclick = () => {
            dialog.close();
            const latestRow = sync.lookup(state.info.projectId, state.info.docId) || row;
            void openConflict(latestRow);
          };
          conf.append(resolveBtn);
        }
        banners.append(conf);
      }

      const mobileNav = node('div', null, 'ws-history-mobile-nav');
      mobileNav.setAttribute('role', 'tablist');
      for (const [paneId, paneLabel] of [
        ['list', `Список (${items.length})`],
        ['preview', 'Просмотр'],
        ['compare', 'Сравнить'],
      ]) {
        const tab = node('button', paneLabel, 'ws-history-mobile-tab');
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        const isActive = state.mobilePane === paneId;
        tab.classList.toggle('active', isActive);
        tab.setAttribute('aria-selected', String(isActive));
        if (paneId === 'compare' && (!state.info.currentHead || state.info.timeline.length < 2)) tab.disabled = true;
        tab.onclick = () => {
          state.mobilePane = paneId;
          state.compareMode = paneId === 'compare';
          if (state.compareMode && sel?.isCurrent && state.info.timeline.length > 1) {
            const alt = state.info.timeline.find(t => !t.isCurrent);
            if (alt) state.selectedId = alt.revisionId;
          }
          refreshAll();
        };
        mobileNav.append(tab);
      }

      const layout = node('div', null, 'ws-history-body');
      const stage = node('section', null, 'ws-history-stage');
      const sidebar = node('aside', null, 'ws-history-sidebar');
      stage.classList.toggle('is-mobile-hidden', state.mobilePane === 'list');
      sidebar.classList.toggle('is-mobile-hidden', state.mobilePane !== 'list');

      // Stage content: Compare mode OR Single preview mode.
      if (state.compareMode && state.info.currentHead) {
        const cur = state.info.currentHead;
        const maxSlides = Math.max(sel?.slideCount || 1, cur.slideCount || 1);
        const slideIdx = Math.max(0, Math.min(state.compareSlide, maxSlides - 1));
        state.compareSlide = slideIdx;

        const compareSwitch = node('div', null, 'ws-history-compare-mobile-switch');
        for (const [tId, tLabel] of [['selected', 'Выбранная версия'], ['current', 'Текущая версия']]) {
          const btn = node('button', tLabel, 'ws-history-tab');
          btn.type = 'button';
          btn.classList.toggle('active', state.mobileCompareTarget === tId);
          btn.onclick = () => { state.mobileCompareTarget = tId; refreshAll(); };
          compareSwitch.append(btn);
        }

        const compareGrid = node('div', null, 'ws-history-compare-grid');
        const leftPane = node('article', null, 'ws-history-compare-pane');
        leftPane.classList.toggle('is-mobile-hidden', state.mobileCompareTarget !== 'selected');
        const leftHead = node('div', null, 'ws-history-compare-pane-head');
        leftHead.append(
          node('strong', sel?.label || 'Выбранная версия'),
          node('span', sel ? when(sel.updatedAt) : ''),
        );
        const leftPreview = node('div', null, 'ws-history-preview ws-history-checker');
        leftPane.append(leftHead, leftPreview);

        const rightPane = node('article', null, 'ws-history-compare-pane');
        rightPane.classList.toggle('is-mobile-hidden', state.mobileCompareTarget !== 'current');
        const rightHead = node('div', null, 'ws-history-compare-pane-head');
        const rightTitle = node('strong', state.compareUnsavedView ? 'Несохранённые правки на устройстве' : 'Текущая подтверждённая версия');
        const rightTime = node('span', state.compareUnsavedView ? 'Ещё не отправлено в Google Drive' : when(cur.updatedAt));
        rightHead.append(rightTitle, rightTime);

        if (state.info.hasUnsavedEdits) {
          const unsavedSwitch = node('div', null, 'ws-history-unsaved-toggle');
          const cloudOpt = node('button', 'В облаке', 'ws-history-chip-btn');
          cloudOpt.type = 'button';
          cloudOpt.classList.toggle('active', !state.compareUnsavedView);
          cloudOpt.onclick = () => { state.compareUnsavedView = false; refreshAll(); };
          const localOpt = node('button', 'Правки в редакторе', 'ws-history-chip-btn');
          localOpt.type = 'button';
          localOpt.classList.toggle('active', state.compareUnsavedView);
          localOpt.onclick = () => { state.compareUnsavedView = true; refreshAll(); };
          unsavedSwitch.append(cloudOpt, localOpt);
          rightHead.append(unsavedSwitch);
        }

        const rightPreview = node('div', null, 'ws-history-preview ws-history-checker');
        rightPane.append(rightHead, rightPreview);
        compareGrid.append(leftPane, rightPane);

        const slideBar = node('div', null, 'ws-history-slides');
        slideBar.hidden = maxSlides <= 1;
        if (maxSlides > 1) {
          const prev = node('button', null, 'ws-history-slide-btn');
          prev.type = 'button';
          prev.innerHTML = icon('back');
          prev.setAttribute('aria-label', 'Предыдущий холст');
          prev.disabled = slideIdx <= 0;
          prev.onclick = () => { state.compareSlide = Math.max(0, slideIdx - 1); refreshAll(); };
          const label = node('span', `Холст ${slideIdx + 1} из ${maxSlides}`);
          const next = node('button', null, 'ws-history-slide-btn');
          next.type = 'button';
          next.innerHTML = icon('right');
          next.setAttribute('aria-label', 'Следующий холст');
          next.disabled = slideIdx >= maxSlides - 1;
          next.onclick = () => { state.compareSlide = Math.min(maxSlides - 1, slideIdx + 1); refreshAll(); };
          slideBar.append(prev, label, next);
        }

        stage.append(compareSwitch, compareGrid, slideBar);

        compareAbort?.abort();
        compareAbort = new AbortController();
        const cmpSig = AbortSignal.any([controller.signal, compareAbort.signal]);
        void loadVersionPreviewInto(sel, slideIdx, leftPreview, cmpSig, { preferFull: true });
        if (state.compareUnsavedView) {
          void loadUnsavedPreviewInto(slideIdx, rightPreview, cmpSig);
        } else {
          void loadVersionPreviewInto(cur, slideIdx, rightPreview, cmpSig, { preferFull: true });
        }
      } else {
        const previewBox = node('div', null, 'ws-history-preview ws-history-checker');
        const slideIdx = sel ? Math.max(0, Math.min(state.slideByRev.get(sel.revisionId) || 0, (sel.slideCount || 1) - 1)) : 0;

        const slideBar = node('div', null, 'ws-history-slides');
        slideBar.hidden = !sel || sel.slideCount <= 1;
        if (sel && sel.slideCount > 1) {
          const prev = node('button', null, 'ws-history-slide-btn');
          prev.type = 'button';
          prev.innerHTML = icon('back');
          prev.setAttribute('aria-label', 'Предыдущий холст');
          prev.disabled = slideIdx <= 0;
          prev.onclick = () => { state.slideByRev.set(sel.revisionId, Math.max(0, slideIdx - 1)); refreshAll(); };
          const label = node('span', `Холст ${slideIdx + 1} из ${sel.slideCount}`);
          const next = node('button', null, 'ws-history-slide-btn');
          next.type = 'button';
          next.innerHTML = icon('right');
          next.setAttribute('aria-label', 'Следующий холст');
          next.disabled = slideIdx >= sel.slideCount - 1;
          next.onclick = () => { state.slideByRev.set(sel.revisionId, Math.min(sel.slideCount - 1, slideIdx + 1)); refreshAll(); };
          slideBar.append(prev, label, next);
        }

        stage.append(previewBox, slideBar);
        previewAbort?.abort();
        previewAbort = new AbortController();
        const pSig = AbortSignal.any([controller.signal, previewAbort.signal]);
        void loadVersionPreviewInto(sel, slideIdx, previewBox, pSig, { preferFull: slideIdx > 2 });
      }

      // Details & actions bar for selected version.
      if (sel) {
        const infoBar = node('div', null, 'ws-history-details');
        const badges = node('div', null, 'ws-history-badges');
        if (sel.isCurrent) badges.append(node('span', 'Текущая', 'ws-history-badge is-current'));
        if (sel.isConflictHead) badges.append(node('span', 'Конфликтная ветвь', 'ws-history-badge is-warn'));
        if (sel.protected) badges.append(node('span', 'Важная', 'ws-history-badge is-protected'));
        if (sel.isRestore) badges.append(node('span', 'Восстановление', 'ws-history-badge is-restore'));
        if (sel.isMergeResolution) badges.append(node('span', 'Разрешение конфликта', 'ws-history-badge is-merge'));
        if (sel.cached || sel.historyCached) badges.append(node('span', 'На устройстве', 'ws-history-badge is-cached'));
        if (!sel.available) badges.append(node('span', 'Недоступна', 'ws-history-badge is-warn'));

        const metaRow = node('div', null, 'ws-history-meta-row');
        const titleLabel = sel.label ? node('strong', sel.label, 'ws-history-version-name') : node('strong', `Версия от ${when(sel.updatedAt)}`, 'ws-history-version-name');
        const facts = node('p', `${when(sel.updatedAt)} · ${sel.width} × ${sel.height} px · ${slideNoun(sel.slideCount)}`, 'ws-history-facts');
        metaRow.append(titleLabel, facts);

        if (state.editingLabelFor === sel.revisionId) {
          const editForm = node('form', null, 'ws-history-label-form');
          const input = node('input');
          input.type = 'text';
          input.maxLength = 120;
          input.value = sel.label || '';
          input.placeholder = 'Например, До правок заказчика';
          input.setAttribute('aria-label', 'Название версии');
          const saveLbl = node('button', 'Сохранить', 'btn btn-primary');
          saveLbl.type = 'submit';
          const clearLbl = node('button', 'Очистить', 'btn btn-outline');
          clearLbl.type = 'button';
          clearLbl.hidden = !sel.label;
          clearLbl.onclick = async () => {
            try {
              await sync.updateRevisionMeta(sel, { label: '' });
              sel.label = '';
              state.editingLabelFor = null;
              refreshAll();
            } catch (error) { host.notify(advice(error)); }
          };
          const cancelLbl = node('button', 'Отмена', 'btn btn-outline');
          cancelLbl.type = 'button';
          cancelLbl.onclick = () => { state.editingLabelFor = null; refreshAll(); };
          editForm.onsubmit = async e => {
            e.preventDefault();
            const val = input.value.trim();
            if (!validVersionLabel(val)) {
              host.notify('Название версии не должно превышать 120 символов.');
              return;
            }
            try {
              await sync.updateRevisionMeta(sel, { label: val });
              sel.label = val;
              state.editingLabelFor = null;
              refreshAll();
            } catch (error) { host.notify(advice(error)); }
          };
          editForm.append(input, saveLbl, clearLbl, cancelLbl);
          infoBar.append(badges, metaRow, editForm);
          queueMicrotask(() => { input.focus(); input.select(); });
        } else {
          infoBar.append(badges, metaRow);
        }

        const actions = node('div', null, 'ws-history-actions');

        const restoreBtn = node('button', 'Восстановить версию', 'btn btn-primary');
        restoreBtn.type = 'button';
        restoreBtn.disabled = busy || sel.isCurrent || !sel.available || state.info.hasConflict || !sync.online;
        restoreBtn.onclick = () => void handleRestore(sel);

        const copyBtn = node('button', 'Создать копию', 'btn btn-outline');
        copyBtn.type = 'button';
        copyBtn.disabled = busy || !sel.available || (!sync.online && !sel.cached && !sel.historyCached);
        copyBtn.onclick = () => void handleCopy(sel);

        const nameBtn = node('button', sel.label ? 'Изменить имя' : 'Назвать версию', 'btn btn-outline');
        nameBtn.type = 'button';
        nameBtn.disabled = busy || !sel.available;
        nameBtn.onclick = () => {
          state.editingLabelFor = sel.revisionId;
          refreshAll();
        };

        const protectBtn = node('button', sel.protected ? 'Снять защиту' : 'Защитить версию', 'btn btn-outline');
        protectBtn.type = 'button';
        protectBtn.innerHTML = icon('shield') + `<span>${sel.protected ? 'Снять защиту' : 'Защитить версию'}</span>`;
        protectBtn.classList.toggle('is-protected', sel.protected);
        protectBtn.disabled = busy || !sel.available;
        protectBtn.onclick = async () => {
          try {
            const next = !sel.protected;
            await sync.updateRevisionMeta(sel, { protected: next });
            sel.protected = next;
            host.notify(next ? 'Версия отмечена как важная.' : 'Защита версии снята.');
            refreshAll();
          } catch (error) { host.notify(advice(error)); }
        };

        actions.append(restoreBtn, copyBtn, nameBtn, protectBtn);
        const protectNote = node('p',
          sel.protected
            ? 'Защищённая важная версия будет сохранена при будущих правилах очистки истории. Сейчас в Google Drive хранится вся история.'
            : 'Вы можете назвать версию или защитить её как важную (для будущих правил хранения; сейчас хранится вся история).',
          'ws-history-protect-note');
        infoBar.append(actions, protectNote);
        stage.append(infoBar);
      }

      // Sidebar: filter tabs + paginated version list.
      const importantCount = state.info.timeline.filter(t => t.protected).length;
      const filterBar = node('div', null, 'ws-history-filters');
      for (const [fId, fLabel] of [['all', `Все (${state.info.timeline.length})`], ['important', `Важные (${importantCount})`]]) {
        const fBtn = node('button', fLabel, 'ws-history-filter-btn');
        fBtn.type = 'button';
        fBtn.classList.toggle('active', state.filter === fId);
        fBtn.onclick = () => {
          state.filter = fId;
          state.page = 1;
          const nextList = filteredItems();
          if (nextList.length && !nextList.some(x => x.revisionId === state.selectedId)) {
            state.selectedId = nextList[0].revisionId;
          }
          refreshAll();
        };
        filterBar.append(fBtn);
      }

      const listEl = node('div', null, 'ws-history-list');
      listEl.setAttribute('role', 'listbox');
      listEl.setAttribute('aria-label', 'Список версий документа');
      const paged = paginateTimeline(items, state.page, state.pageSize);

      if (!paged.items.length) {
        listEl.append(node('p', state.filter === 'important' ? 'Важных защищённых версий пока нет.' : 'История версий пуста.', 'ws-history-empty'));
      }

      for (const item of paged.items) {
        const rowBtn = node('button', null, 'ws-history-item');
        rowBtn.type = 'button';
        rowBtn.dataset.revisionId = item.revisionId;
        rowBtn.setAttribute('role', 'option');
        const isSelected = sel?.revisionId === item.revisionId;
        rowBtn.setAttribute('aria-selected', String(isSelected));
        rowBtn.classList.toggle('is-selected', isSelected);
        rowBtn.classList.toggle('is-current', item.isCurrent);
        rowBtn.classList.toggle('is-unavailable', !item.available);

        const thumbWrap = node('span', null, 'ws-history-thumb');
        const fallback = node('span', null, 'ws-history-thumb-fallback');
        fallback.innerHTML = icon(item.slideCount > 1 ? 'series' : item.docType);
        const img = node('img');
        img.alt = '';
        thumbWrap.append(fallback, img);

        const textWrap = node('span', null, 'ws-history-item-text');
        const primaryLine = node('strong', item.label || when(item.updatedAt));
        const secondaryParts = [];
        if (item.label) secondaryParts.push(when(item.updatedAt));
        secondaryParts.push(slideNoun(item.slideCount));
        if (item.isCurrent) secondaryParts.push('Текущая');
        else if (item.isRestore) secondaryParts.push('Восстановление');
        else if (item.isMergeResolution) secondaryParts.push('Слияние');
        if (item.protected) secondaryParts.push('Важная');
        if (!item.available) secondaryParts.push('Недоступна');
        const secondaryLine = node('small', secondaryParts.join(' · '));
        textWrap.append(primaryLine, secondaryLine);

        rowBtn.append(thumbWrap, textWrap);
        rowBtn.onclick = () => {
          state.selectedId = item.revisionId;
          state.editingLabelFor = null;
          if (innerWidth <= 760 && state.mobilePane === 'list') {
            state.mobilePane = state.compareMode ? 'compare' : 'preview';
          }
          refreshAll();
        };
        rowBtn.onkeydown = e => {
          if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
          e.preventDefault();
          const idx = paged.items.findIndex(x => x.revisionId === item.revisionId);
          const nextIdx = idx + (e.key === 'ArrowDown' ? 1 : -1);
          if (nextIdx >= 0 && nextIdx < paged.items.length) {
            state.selectedId = paged.items[nextIdx].revisionId;
            refreshAll();
            listEl.querySelector(`[data-revision-id="${CSS.escape(state.selectedId)}"]`)?.focus();
          }
        };

        listEl.append(rowBtn);
        if (observer) observer.observe(rowBtn);
        else enqueueThumb(item, img, fallback);
      }

      if (paged.hasMore) {
        const moreBtn = node('button', `Показать ещё (${paged.total - paged.items.length})`, 'btn btn-outline ws-history-more');
        moreBtn.type = 'button';
        moreBtn.onclick = () => {
          state.page++;
          refreshAll();
        };
        listEl.append(moreBtn);
      }

      listEl.onscroll = () => {
        if (paged.hasMore && listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 100) {
          state.page++;
          refreshAll();
        }
      };

      sidebar.append(filterBar, listEl);
      layout.append(stage, sidebar);
      dialog.replaceChildren(head, banners, mobileNav, layout);
    }

    async function handleRestore(target) {
      if (busy) return;
      // The write re-reads Drive under the document lock. Don't hold the
      // confirmation dialog behind a redundant remote catalog scan.
      const latestInfo = await sync.inspectHistory(row, { flushTab: true }).catch(() => null);
      if (controller.signal.aborted || ctx !== sync.context) return;
      if (!latestInfo) return host.notify('Не удалось проверить текущие правки. Открой историю повторно.');
      state.info = latestInfo;
      if (latestInfo.hasConflict) {
        refreshAll();
        host.notify('Сначала разрешите конфликт версий документа.');
        return;
      }
      if (!latestInfo.currentHead || latestInfo.currentHead.revisionId === target.revisionId) {
        refreshAll();
        return;
      }

      const choice = await confirmModal(finish => {
        const h2 = node('h2', latestInfo.hasUnsavedEdits ? 'Есть несохранённые изменения' : 'Восстановить эту версию?');
        h2.id = 'wsHistorySubTitle';
        const desc1 = node('p', latestInfo.hasUnsavedEdits
          ? `У документа «${latestInfo.docTitle}» есть несинхронизированные правки на устройстве. Можно сохранить правки отдельной версией или создать копию выбранной версии.`
          : `Документ «${latestInfo.docTitle}» получит новую актуальную версию с макетом от ${when(target.updatedAt)}.`);
        const desc2 = node('p', 'Все предыдущие версии останутся в истории. Текущее название документа сохранится.');
        const footer = node('footer');
        const cancelBtn = node('button', 'Отмена', 'btn btn-outline');
        cancelBtn.type = 'button';
        cancelBtn.onclick = () => finish('cancel');

        if (latestInfo.hasUnsavedEdits) {
          const copyBtn = node('button', 'Создать копию версии', 'btn btn-outline');
          copyBtn.type = 'button';
          copyBtn.onclick = () => finish('copy');
          const saveAndRestoreBtn = node('button', 'Сохранить текущие и восстановить', 'btn btn-primary');
          saveAndRestoreBtn.type = 'button';
          saveAndRestoreBtn.onclick = () => finish('save-restore');
          footer.append(cancelBtn, copyBtn, saveAndRestoreBtn);
          if (latestInfo.discardEdits) {
            desc1.textContent += ' При восстановлении без сохранения текущие правки на устройстве будут безвозвратно потеряны.';
            const discard = node('button','Восстановить без сохранения','btn btn-outline ws-danger');
            discard.type = 'button';
            discard.onclick = () => finish('discard');
            footer.append(discard);
          }
        } else {
          const confirmBtn = node('button', 'Восстановить версию', 'btn btn-primary');
          confirmBtn.type = 'button';
          confirmBtn.onclick = () => finish('restore');
          footer.append(cancelBtn, confirmBtn);
        }
        subDialog.replaceChildren(h2, desc1, desc2, footer);
      });

      if (choice === 'copy') {
        void handleCopy(target);
        return;
      }
      if (!['restore','save-restore','discard'].includes(choice) || ctx !== sync.context) return;

      const liveRow = sync.lookup(state.info.projectId, state.info.docId) || row;
      if (operations.has(liveRow.key) || multi.active(liveRow.key)) {
        host.notify('Для этого документа уже выполняется другая операция.');
        return;
      }

      const opController = new AbortController();
      operations.set(liveRow.key, opController);
      const job = {
        mode: 'history-restore',
        label: `Восстановление «${state.info.docTitle}»`,
        total: 1,
        success: 0,
        skips: [],
        failed: [],
        stage: 'Получение версии',
        result: '',
      };
      const updateJob = multi.trackJob ? multi.trackJob(job) : () => {};
      ctx.busy.set(liveRow.key, 'Восстанавливаем версию…');
      host.render?.();

      dialog.close();
      const jobSignal = AbortSignal.any([ctx.controller.signal, opController.signal]);
      try {
        await sync.restoreRevision(liveRow, {
          targetRevisionId: target.revisionId,
          expectedHeadId: latestInfo.currentHead.revisionId,
          preserveTitle: latestInfo.docTitle,
          preserveHasCustomName: latestInfo.hasCustomName,
          saveCurrentFirst: choice === 'save-restore',
          discardEdits: choice === 'discard' ? latestInfo.discardEdits : null,
          onStage: stageText => {
            job.stage = stageText;
            updateJob();
          },
          signal: jobSignal,
        });
        job.success = 1;
        job.result = 'Восстановлена новая актуальная версия. Прежняя история сохранена.';
        host.notify(`Восстановлена версия «${state.info.docTitle}» от ${when(target.updatedAt)}.`);
      } catch (error) {
        job.failed.push({ title: state.info.docTitle, message: advice(error), partial: true });
        host.notify(advice(error));
      } finally {
        job.finished = true;
        updateJob();
        operations.delete(liveRow.key);
        ctx.busy.delete(liveRow.key);
        if (ctx === sync.context) {
          host.render?.();
          host.refreshStatus?.();
        }
      }
    }

    async function handleCopy(target) {
      if (busy) return;
      const suggested = defaultCopyTitle(state.info.docTitle, target.updatedAt);
      let enteredTitle = suggested;

      const choice = await confirmModal(finish => {
        const h2 = node('h2', 'Создать независимую копию');
        h2.id = 'wsHistorySubTitle';
        const desc = node('p', `Копия будет создана в проекте «${state.info.projectName}» как самостоятельный документ. Исходный документ и его история не изменятся.`);
        const label = node('label', 'Название нового документа');
        const input = node('input');
        input.type = 'text';
        input.maxLength = 180;
        input.required = true;
        input.value = suggested;
        label.append(input);
        const footer = node('footer');
        const cancelBtn = node('button', 'Отмена', 'btn btn-outline');
        cancelBtn.type = 'button';
        cancelBtn.onclick = () => finish('cancel');
        const okBtn = node('button', 'Создать копию', 'btn btn-primary');
        okBtn.type = 'button';
        okBtn.onclick = () => {
          const val = input.value.trim();
          if (!val || val.length > 180) {
            host.notify('Введите название от 1 до 180 символов.');
            input.focus();
            return;
          }
          enteredTitle = val;
          finish('copy');
        };
        footer.append(cancelBtn);
        if (ctx.auto && sync.online) {
          const local = node('button','Только на устройстве','btn btn-outline');
          local.type = 'button';
          local.onclick = () => {
            if (!input.reportValidity() || !input.value.trim()) return;
            enteredTitle = input.value.trim();
            finish('local');
          };
          footer.append(local);
        }
        footer.append(okBtn);
        subDialog.replaceChildren(h2, desc, label, footer);
        queueMicrotask(() => { input.focus(); input.select(); });
      });

      if (!['copy','local'].includes(choice) || ctx !== sync.context || controller.signal.aborted) return;

      const liveRow = sync.lookup(state.info.projectId, state.info.docId) || row;
      const job = {
        mode: 'history-copy',
        label: `Копия «${enteredTitle}»`,
        total: 1,
        success: 0,
        skips: [],
        failed: [],
        stage: 'Получение версии',
        result: '',
      };
      const updateJob = multi.trackJob ? multi.trackJob(job) : () => {};

      dialog.close();
      try {
        const res = await sync.copyRevision(liveRow, {
          targetRevisionId: target.revisionId,
          copyTitle: enteredTitle,
          localOnly: choice === 'local' || !sync.online,
          onStage: stageText => {
            job.stage = stageText;
            updateJob();
          },
          signal: ctx.controller.signal,
        });
        job.success = 1;
        job.result = res.entry ? 'Копия создана и сохранена в Google Drive.' : 'Копия создана в проекте на устройстве.';
        host.notify(`Создана независимая копия «${enteredTitle}».`);
      } catch (error) {
        job.failed.push({ title: enteredTitle, message: advice(error), partial: true });
        host.notify(advice(error));
      } finally {
        job.finished = true;
        updateJob();
        if (ctx === sync.context) {
          host.render?.();
          host.refreshStatus?.();
        }
      }
    }

    refreshAll();
    if (sync.online) {
      // Keep the cached timeline interactive, including offline copies.
      void sync.inspectHistory(row,{refreshRemote:true}).then(latest => {
        if (controller.signal.aborted || ctx !== sync.context || subDialog.open || state.editingLabelFor) return;
        if (state.selectedId === info.currentHead?.revisionId) state.selectedId = latest.currentHead?.revisionId;
        state.info = latest;
        refreshAll();
      }).catch(error => {
        if (!controller.signal.aborted && ctx === sync.context) host.notify('История с устройства. '+advice(error));
      });
    }
  }

  return { open };
}
