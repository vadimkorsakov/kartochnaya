import { icon, node, kind, when } from './library-view.mjs';
import { advice } from './library-feedback.mjs';
import { prepareCloudPreviewResources } from './editor-session.mjs';

function slideNoun(n) {
  if (n % 100 >= 11 && n % 100 <= 14) return n + ' холстов';
  if (n % 10 === 1) return n + ' холст';
  if ([2, 3, 4].includes(n % 10)) return n + ' холста';
  return n + ' холстов';
}

function explanationFor(info) {
  if (info.conflictKind === 'deleted') {
    return info.projectRetired
      ? 'Этот проект удалён из Google Drive, но на устройстве сохранилась локальная копия.'
      : 'Документ был удалён в Google Drive на другом устройстве, но на этом устройстве сохранилась его версия.';
  }
  if (info.conflictKind === 'unlinked') {
    return 'На устройстве и в Google Drive оказались независимые версии одного документа. Сравни превью и выбери, как их сохранить.';
  }
  if (info.versions.length > 2) {
    return 'Документ изменился сразу в нескольких местах до завершения синхронизации. Сравни все версии и выбери основную или сохрани каждую отдельно.';
  }
  return 'Документ изменился на разных устройствах до завершения синхронизации. Сравни макеты и выбери нужную версию или сохрани обе.';
}

export function createConflictDialog({ sync, host }) {
  const dialog = node('dialog', null, 'ws-conflict-dialog');
  dialog.id = 'workspaceConflict';
  dialog.setAttribute('aria-labelledby', 'wsConflictTitle');
  document.body.append(dialog);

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

  async function open(row) {
    const ctx = sync.context;
    if (!ctx) return;

    const controller = new AbortController();
    const disposers = [];
    activeCleanup();
    activeCleanup = () => {
      controller.abort();
      for (const fn of disposers) {
        try { fn(); } catch {}
      }
      disposers.length = 0;
    };

    const renderLoading = () => {
      const head = node('header', null, 'ws-conflict-header');
      const titleBox = node('div');
      const h2 = node('h2', 'Конфликт версий');
      h2.id = 'wsConflictTitle';
      titleBox.append(h2, node('p', row.title || 'Без названия', 'ws-conflict-docname'));
      const closeBtn = node('button', null, 'ws-conflict-close');
      closeBtn.type = 'button';
      closeBtn.innerHTML = icon('close');
      closeBtn.setAttribute('aria-label', 'Закрыть');
      closeBtn.onclick = () => dialog.close();
      head.append(titleBox, closeBtn);
      const body = node('div', null, 'ws-conflict-loading');
      body.append(node('p', 'Загружаем версии для сравнения…'));
      dialog.replaceChildren(head, body);
    };

    renderLoading();
    if (!dialog.open) dialog.showModal();

    const loadAndRender = async (staleWarning = '') => {
      let info;
      try {
        info = await sync.inspectConflict(row, { refreshRemote: sync.online });
      } catch (error) {
        if (controller.signal.aborted) return;
        dialog.close();
        host.notify(advice(error));
        return;
      }
      if (controller.signal.aborted) return;

      const versions = info.versions;
      if (!versions.length) {
        dialog.close();
        await sync.readProject(ctx, row.projectId, false);
        host.render();
        return;
      }

      const state = {
        selectedId: versions[0].id,
        slideByVersion: new Map(versions.map(v => [v.id, 0])),
        decodedByVersion: new Map(),
        mobileTabId: versions[0].id,
        mobileCompareAll: false,
      };

      const titleSet = new Set(versions.map(v => v.title));
      const slidesSet = new Set(versions.map(v => v.slideCount));
      const dimsSet = new Set(versions.map(v => `${v.width}×${v.height}`));

      const head = node('header', null, 'ws-conflict-header');
      const titleBox = node('div');
      const h2 = node('h2', 'Конфликт версий');
      h2.id = 'wsConflictTitle';
      const subtitle = node('p', `«${info.title}»` + (info.projectName ? ` · ${info.projectName}` : ''), 'ws-conflict-docname');
      titleBox.append(h2, subtitle);
      const closeBtn = node('button', null, 'ws-conflict-close');
      closeBtn.type = 'button';
      closeBtn.innerHTML = icon('close');
      closeBtn.setAttribute('aria-label', 'Закрыть');
      closeBtn.onclick = () => { if (!busy) dialog.close(); };
      head.append(titleBox, closeBtn);

      const intro = node('p', explanationFor(info), 'ws-conflict-intro');
      const alertBox = node('div', staleWarning || '', 'ws-conflict-alert');
      alertBox.setAttribute('role', 'alert');
      alertBox.hidden = !staleWarning;

      const mobileBar = node('div', null, 'ws-conflict-mobile-bar');
      mobileBar.hidden = versions.length < 2;
      const mobileTabs = node('div', null, 'ws-conflict-tabs');
      mobileTabs.setAttribute('role', 'tablist');
      const mobileModeBtn = node('button', 'Показать все', 'ws-conflict-mode-btn');
      mobileModeBtn.type = 'button';
      mobileBar.append(mobileTabs, mobileModeBtn);

      const grid = node('div', null, 'ws-conflict-grid');
      if (versions.length > 2) grid.classList.add('ws-conflict-many');

      const impact = node('p', '', 'ws-conflict-impact');
      impact.setAttribute('role', 'status');

      const footer = node('footer', null, 'ws-conflict-footer');
      const deferBtn = node('button', 'Решить позже', 'btn btn-outline ws-conflict-defer');
      deferBtn.type = 'button';
      deferBtn.onclick = () => { if (!busy) dialog.close(); };

      const bothBtn = node('button', versions.length > 2 ? 'Сохранить все версии' : 'Сохранить обе версии', 'btn btn-outline ws-conflict-both');
      bothBtn.type = 'button';

      const reuploadBtn = node('button', 'Сохранить в облаке заново', 'btn btn-outline ws-conflict-reupload');
      reuploadBtn.type = 'button';

      const primaryBtn = node('button', '', 'btn btn-primary ws-conflict-primary');
      primaryBtn.type = 'button';

      footer.append(deferBtn, bothBtn, reuploadBtn, primaryBtn);
      dialog.replaceChildren(head, intro, alertBox, mobileBar, grid, impact, footer);

      const cards = new Map();

      async function renderVersionPreview(v, previewBox, slideNavLabel) {
        if (controller.signal.aborted) return;
        const slideIdx = state.slideByVersion.get(v.id) || 0;
        if (slideNavLabel) {
          slideNavLabel.textContent = `Холст ${slideIdx + 1} из ${v.slideCount}`;
        }
        const spinner = node('div', 'Загружаем превью…', 'ws-conflict-preview-empty');
        previewBox.replaceChildren(spinner);

        try {
          if (v.source === 'device' && v.doc) {
            const canvas = await host.renderSlidePreview(v.doc, slideIdx, 420);
            if (controller.signal.aborted) return;
            previewBox.replaceChildren(canvas);
            return;
          }

          let decoded = state.decodedByVersion.get(v.id);
          if (!decoded && v.row) {
            // Show lazy Drive thumbnail immediately while verified full package loads (or if offline).
            const thumbUrl = await ctx.library.thumbnail(
              slideIdx === 0 ? v.row : { ...v.row, thumbFileId: v.row.extraThumbs?.[slideIdx - 1] || null },
              controller.signal,
            ).then(blob => {
              if (!blob) return null;
              const url = URL.createObjectURL(blob);
              disposers.push(() => URL.revokeObjectURL(url));
              return url;
            }).catch(() => null);

            if (thumbUrl && !controller.signal.aborted) {
              const img = node('img');
              img.alt = v.title;
              img.src = thumbUrl;
              previewBox.replaceChildren(img);
            }

            if (sync.online || v.row.cached) {
              decoded = await ctx.library.source(info.projectId, info.docId, v.row.revisionId, {
                cacheOnly: !sync.online,
                cancel: controller.signal,
              }).catch(() => null);
              if (decoded && !controller.signal.aborted) {
                const cloneForPreview = {
                  doc: structuredClone(decoded.doc),
                  dependencies: decoded.dependencies,
                };
                const res = await prepareCloudPreviewResources(cloneForPreview, new Set());
                disposers.push(res.dispose);
                decoded = { ...decoded, previewDoc: cloneForPreview.doc };
                state.decodedByVersion.set(v.id, decoded);
              }
            }
          }

          if (controller.signal.aborted) return;
          if (decoded?.previewDoc) {
            const canvas = await host.renderSlidePreview(decoded.previewDoc, slideIdx, 420);
            if (controller.signal.aborted) return;
            previewBox.replaceChildren(canvas);
          } else if (!previewBox.querySelector('img')) {
            previewBox.replaceChildren(node('div', 'Превью недоступно без подключения', 'ws-conflict-preview-empty'));
          }
        } catch {
          if (!controller.signal.aborted && !previewBox.querySelector('img')) {
            previewBox.replaceChildren(node('div', 'Не удалось отрисовать превью', 'ws-conflict-preview-empty'));
          }
        }
      }

      const syncUiState = () => {
        for (const [id, entry] of cards) {
          const selected = id === state.selectedId;
          entry.card.classList.toggle('is-selected', selected);
          entry.card.setAttribute('aria-checked', String(selected));
          entry.selectBtn.textContent = selected ? 'Выбрана основной' : 'Выбрать эту версию';
          entry.selectBtn.setAttribute('aria-pressed', String(selected));
          entry.card.classList.toggle('is-mobile-hidden',
            !state.mobileCompareAll && versions.length > 1 && id !== state.mobileTabId);
        }

        for (const btn of mobileTabs.querySelectorAll('button')) {
          const active = btn.dataset.versionId === state.mobileTabId;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-selected', String(active));
        }
        mobileModeBtn.textContent = state.mobileCompareAll ? 'По одной' : 'Показать все';

        const chosen = versions.find(v => v.id === state.selectedId) || versions[0];
        if (info.conflictKind === 'deleted') {
          primaryBtn.textContent = 'Оставить только на устройстве';
          primaryBtn.disabled = busy;
          bothBtn.hidden = true;
          reuploadBtn.hidden = info.projectRetired || !sync.online;
          reuploadBtn.disabled = busy;
          impact.textContent = info.projectRetired
            ? 'Документ останется на устройстве без связи с удалённым проектом.'
            : 'Можно оставить копию на устройстве или сохранить её в Google Drive как новый файл.';
        } else {
          bothBtn.hidden = versions.length < 2 || !sync.online;
          bothBtn.disabled = busy;
          reuploadBtn.hidden = true;
          primaryBtn.disabled = busy || !sync.online;
          if (chosen.source === 'device') {
            primaryBtn.textContent = 'Оставить версию с устройства';
            impact.textContent = sync.online
              ? 'Версия с этого устройства станет основной в Google Drive. Предыдущая облачная версия сохранится в истории.'
              : 'Для завершения разрешения конфликта подключите интернет и Google Drive.';
          } else {
            primaryBtn.textContent = 'Выбрать версию из облака';
            impact.textContent = sync.online
              ? 'На устройство загрузится выбранная версия из Google Drive. Прежние изменения на устройстве сохранятся в истории облака.'
              : 'Для загрузки выбранной версии подключите интернет и Google Drive.';
          }
        }
        deferBtn.disabled = busy;
        closeBtn.disabled = busy;
      };

      for (const v of versions) {
        const tab = node('button', v.source === 'device' ? 'На устройстве' : (versions.filter(x => x.source === 'cloud').length > 1 ? v.originLabel.replace('Версия в Google Drive · ', 'Облако ') : 'В облаке'), 'ws-conflict-tab');
        tab.type = 'button';
        tab.dataset.versionId = v.id;
        tab.setAttribute('role', 'tab');
        tab.onclick = () => {
          state.mobileTabId = v.id;
          state.selectedId = v.id;
          syncUiState();
        };
        mobileTabs.append(tab);

        const card = node('article', null, 'ws-conflict-option');
        card.setAttribute('role', 'radio');
        card.tabIndex = 0;

        const badgeRow = node('div', null, 'ws-conflict-badges');
        const originBadge = node('span', v.originLabel, 'ws-conflict-origin ' + (v.source === 'device' ? 'is-device' : 'is-cloud'));
        badgeRow.append(originBadge);
        if (v.hasLocalEdits) badgeRow.append(node('span', 'Есть правки', 'ws-conflict-diff'));

        const previewBox = node('div', null, 'ws-conflict-preview');
        const slideBar = node('div', null, 'ws-conflict-slides');
        let slideLabel = null;
        if (v.slideCount > 1) {
          const prevSlide = node('button', null, 'ws-conflict-slide-btn');
          prevSlide.type = 'button';
          prevSlide.innerHTML = icon('back');
          prevSlide.setAttribute('aria-label', 'Предыдущий холст');
          slideLabel = node('span', `Холст 1 из ${v.slideCount}`);
          const nextSlide = node('button', null, 'ws-conflict-slide-btn');
          nextSlide.type = 'button';
          nextSlide.innerHTML = icon('right');
          nextSlide.setAttribute('aria-label', 'Следующий холст');
          const moveSlide = delta => e => {
            e.stopPropagation();
            const cur = state.slideByVersion.get(v.id) || 0;
            const next = (cur + delta + v.slideCount) % v.slideCount;
            state.slideByVersion.set(v.id, next);
            void renderVersionPreview(v, previewBox, slideLabel);
          };
          prevSlide.onclick = moveSlide(-1);
          nextSlide.onclick = moveSlide(1);
          slideBar.append(prevSlide, slideLabel, nextSlide);
        } else {
          slideBar.hidden = true;
        }

        const meta = node('div', null, 'ws-conflict-meta');
        const docTitle = node('strong', v.title);
        const sub = node('p', v.subtitle, 'ws-conflict-sub');
        const facts = node('ul', null, 'ws-conflict-facts');
        const timeText = when(v.updatedAt) || 'Время сохранения не указано';
        facts.append(
          node('li', `Сохранено: ${timeText}`),
          node('li', `${kind({ docType: v.docType, slideCount: v.slideCount })} · ${slideNoun(v.slideCount)}`),
          node('li', `Размер: ${v.width} × ${v.height} px`),
        );
        const diffs = node('div', null, 'ws-conflict-diffs');
        if (titleSet.size > 1) diffs.append(node('span', 'Другое название', 'ws-conflict-diff'));
        if (slidesSet.size > 1) diffs.append(node('span', slideNoun(v.slideCount), 'ws-conflict-diff'));
        if (dimsSet.size > 1) diffs.append(node('span', `${v.width} × ${v.height}`, 'ws-conflict-diff'));
        meta.append(docTitle, sub, facts, ...(diffs.childElementCount ? [diffs] : []));

        const selectBtn = node('button', '', 'btn btn-outline ws-conflict-pick');
        selectBtn.type = 'button';
        selectBtn.onclick = e => {
          e.stopPropagation();
          state.selectedId = v.id;
          state.mobileTabId = v.id;
          syncUiState();
        };

        card.onclick = () => {
          state.selectedId = v.id;
          state.mobileTabId = v.id;
          syncUiState();
        };
        card.onkeydown = e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            state.selectedId = v.id;
            state.mobileTabId = v.id;
            syncUiState();
          }
        };

        card.append(badgeRow, previewBox, slideBar, meta, selectBtn);
        grid.append(card);
        cards.set(v.id, { card, selectBtn });
        void renderVersionPreview(v, previewBox, slideLabel);
      }

      mobileModeBtn.onclick = () => {
        state.mobileCompareAll = !state.mobileCompareAll;
        syncUiState();
      };

      const executeStrategy = async strategy => {
        if (busy) return;
        busy = true;
        alertBox.hidden = true;
        syncUiState();
        const chosen = versions.find(v => v.id === state.selectedId) || versions[0];
        const prevPrimaryText = primaryBtn.textContent;
        primaryBtn.textContent = 'Применяем…';
        try {
          await sync.resolveConflict(row, {
            strategy,
            primaryVersionId: chosen.id,
            expectedHeadIds: info.expectedHeadIds,
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          dialog.close();
          host.notify(
            strategy === 'keep-both'
              ? 'Обе версии сохранены как самостоятельные документы.'
              : strategy === 'keep-device-only'
                ? 'Документ оставлен на устройстве.'
                : 'Конфликт версий разрешён.',
          );
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error?.staleConflict) {
            busy = false;
            await loadAndRender(error.message);
            return;
          }
          alertBox.textContent = advice(error);
          alertBox.hidden = false;
        } finally {
          busy = false;
          if (dialog.open) {
            primaryBtn.textContent = prevPrimaryText;
            syncUiState();
          }
        }
      };

      primaryBtn.onclick = () => {
        if (info.conflictKind === 'deleted') {
          void executeStrategy('keep-device-only');
        } else {
          const chosen = versions.find(v => v.id === state.selectedId) || versions[0];
          void executeStrategy(chosen.source === 'device' ? 'keep-local' : 'keep-cloud');
        }
      };
      bothBtn.onclick = () => void executeStrategy('keep-both');
      reuploadBtn.onclick = () => void executeStrategy('reupload-after-delete');

      syncUiState();
    };

    await loadAndRender();
  }

  return { open, dialog };
}
