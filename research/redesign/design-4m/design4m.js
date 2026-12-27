// DESIGN-4M Isolated Mobile UI Enhancement Layer
// Preserves all core editor, rich-text, WYSIWYG, IME, Undo/Redo, and IndexedDB contracts.
(() => {
  'use strict';
  const root = document.documentElement;
  const skin = document.getElementById('skin');

  const STORE_THEME = 'theme';
  const STORE_ACCENT = 'accent';

  const ACCENTS = [
    { id: 'indigo',   label: 'Индиго',     swatch: '#5552d6' },
    { id: 'blue',     label: 'Синий',      swatch: '#1d5fd6' },
    { id: 'violet',   label: 'Фиолетовый', swatch: '#7339d6' },
    { id: 'teal',     label: 'Бирюзовый',  swatch: '#0c7a72' },
    { id: 'green',    label: 'Зелёный',    swatch: '#187a3d' },
    { id: 'amber',    label: 'Янтарный',   swatch: '#a65c00' },
    { id: 'rose',     label: 'Малиновый',  swatch: '#c21d48' },
    { id: 'graphite', label: 'Графит',     swatch: '#343949' },
  ];

  function getStore() {
    try { return window.lab_localStorage || window.localStorage; } catch { return null; }
  }
  function safeGet(key, fallback) {
    try { return getStore()?.getItem(key) || fallback; } catch { return fallback; }
  }
  function safeSet(key, val) {
    try { getStore()?.setItem(key, val); } catch {}
  }

  function applyTheme(theme) {
    const valid = ['auto', 'light', 'dark'].includes(theme) ? theme : 'auto';
    if (valid === 'auto') delete root.dataset.d4Theme;
    else root.dataset.d4Theme = valid;
    safeSet(STORE_THEME, valid);
    syncLabControls();
    return valid;
  }

  function applyAccent(accent) {
    const valid = ACCENTS.some(a => a.id === accent) ? accent : 'indigo';
    root.dataset.d4Accent = valid;
    safeSet(STORE_ACCENT, valid);
    syncLabControls();
    return valid;
  }

  function setSkinEnabled(enabled) {
    if (skin) skin.disabled = !enabled;
    root.classList.toggle('d4m-base-preview', !enabled);
    syncLabControls();
    return enabled;
  }

  function toggleSkin() {
    return setSkinEnabled(skin ? skin.disabled : true);
  }

  applyTheme(safeGet(STORE_THEME, 'auto'));
  applyAccent(safeGet(STORE_ACCENT, 'indigo'));

  // --- Block 2: Honest local-isolation indicator dot & compact series badge ---
  function initTopChrome() {
    const tabs = document.getElementById('documentTabs');
    const plus = document.getElementById('documentTabsPlus');
    if (tabs && plus && !tabs.querySelector('.d4m-local-dot')) {
      const dot = document.createElement('span');
      dot.className = 'd4m-local-dot';
      dot.title = 'Изолированное локальное хранилище (design4m_lab_v1)';
      dot.setAttribute('aria-label', dot.title);
      plus.before(dot);
    }

    const seriesBtn = document.getElementById('mobileSeriesToggle');
    if (seriesBtn) {
      const syncSeriesText = () => {
        const txt = seriesBtn.textContent || '';
        const match = txt.match(/\d+/);
        const target = match ? match[0] : '';
        if (seriesBtn.dataset.d4mCount !== target) {
          seriesBtn.dataset.d4mCount = target;
          let badge = seriesBtn.querySelector('.d4m-series-num');
          if (target) {
            if (!badge) {
              badge = document.createElement('span');
              badge.className = 'd4m-series-num';
              seriesBtn.textContent = '';
              seriesBtn.appendChild(badge);
            }
            badge.textContent = target;
          } else {
            seriesBtn.textContent = '';
          }
          seriesBtn.setAttribute('aria-label', target ? `Холсты документа: ${target}` : 'Холсты документа');
        }
      };
      syncSeriesText();
      new MutationObserver(syncSeriesText).observe(seriesBtn, { childList: true, characterData: true, subtree: true });
    }
  }

  // --- Block 3: Live Layer Count Badge ---
  function initLayersBadge() {
    const headTitle = document.querySelector('#mobileLayersSheet .mobile-layers-head strong');
    const list = document.getElementById('mobileLayerList');
    if (!headTitle || !list) return;
    const badge = document.createElement('span');
    badge.className = 'd4m-layer-count';
    badge.setAttribute('aria-label', 'Количество слоёв');
    headTitle.appendChild(badge);
    const update = () => {
      badge.textContent = String(list.querySelectorAll('.mobile-layer').length);
    };
    update();
    new MutationObserver(update).observe(list, { childList: true, subtree: true });
  }

  // --- Block 4: Restructure Export Panel into 2 clean groups (no orphan buttons!) ---
  function initExportPanel() {
    const exportBody = document.querySelector('#documentExport .ins-section-body');
    const exportBtn = document.getElementById('exportBtn');
    const figmaBtn = document.getElementById('figmaExportBtn');
    const nativeBtn = document.getElementById('documentNativeExportBtn');
    const jsonBtn = document.getElementById('documentJsonExportBtn');
    const zipBtn = document.getElementById('documentZipExportBtn');
    if (!exportBody || !exportBtn || !nativeBtn || exportBody.querySelector('.d4m-export-group')) return;

    // Clean label for native button while keeping original accessible title
    nativeBtn.textContent = '.kartodoc';
    nativeBtn.setAttribute('aria-label', 'Скачать .kartodoc · нативный исходник КАРТОЧНОЙ');

    const group1 = document.createElement('div');
    group1.className = 'd4m-export-group';
    group1.innerHTML = '<span class="d4m-export-label">Изображение и обмен</span>';
    const row2 = document.createElement('div');
    row2.className = 'd4m-export-row-2';
    row2.append(exportBtn, figmaBtn);
    group1.appendChild(row2);

    const group2 = document.createElement('div');
    group2.className = 'd4m-export-group';
    group2.innerHTML = '<span class="d4m-export-label">Исходник и архив</span>';
    const row3 = document.createElement('div');
    row3.className = 'd4m-export-row-3';
    row3.append(nativeBtn, jsonBtn, zipBtn);
    group2.appendChild(row3);

    exportBody.replaceChildren(group1, group2);

    // Compact 2-column Canvas Width & Height layout when inspector renders document mode
    const inspectorContent = document.getElementById('inspectorContent');
    if (inspectorContent) {
      const syncDocGrid = () => {
        const w = inspectorContent.querySelector('input[data-key="_docWidth"], input[name="_docWidth"], [data-doc="_docWidth"]');
        const h = inspectorContent.querySelector('input[data-key="_docHeight"], input[name="_docHeight"], [data-doc="_docHeight"]');
        const isDoc = !!(w && h && inspectorContent.querySelector('.mobile-inspector-title'));
        inspectorContent.classList.toggle('d4m-doc-mode', isDoc);
        if (isDoc) {
          w.closest('label, .field, div')?.classList.add('d4m-canvas-dim');
          h.closest('label, .field, div')?.classList.add('d4m-canvas-dim');
        }
      };
      syncDocGrid();
      new MutationObserver(syncDocGrid).observe(inspectorContent, { childList: true });
    }
  }

  // --- Block 5: Project-Centric Home Screen ("Все проекты" toggle + auto cover) ---
  function initHomeEnhancements() {
    // Crisp single-word labels in compact bottom nav (keep full aria-label!)
    const navShort = { fonts: 'Шрифты', data: 'Бэкапы' };
    Object.entries(navShort).forEach(([key, short]) => {
      const btn = document.querySelector(`#homeScreen [data-home-nav="${key}"]`);
      const span = btn?.querySelector('span');
      if (btn && span) {
        btn.setAttribute('aria-label', span.textContent.trim());
        span.textContent = short;
      }
    });

    const home = document.getElementById('homeScreen');
    const shortcuts = document.querySelector('#homeWorkspacePane .home-shortcuts');
    if (home && shortcuts && !shortcuts.querySelector('.d4m-all-projects-btn')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'd4m-all-projects-btn';
      btn.textContent = 'Все проекты';
      btn.setAttribute('aria-pressed', 'false');
      btn.onclick = () => {
        const next = home.dataset.d4mProjectsGrid === '1' ? '0' : '1';
        home.dataset.d4mProjectsGrid = next;
        btn.classList.toggle('active', next === '1');
        btn.setAttribute('aria-pressed', String(next === '1'));
        btn.textContent = next === '1' ? '← К проекту' : 'Все проекты';
      };
      shortcuts.prepend(btn);
    }

    const chooser = document.getElementById('projectChooser');
    const grid = document.getElementById('projectGrid');
    const enhanceProjectCovers = () => {
      if (!chooser) return;
      const cards = chooser.querySelectorAll('.project-choice');
      const docCards = grid ? grid.querySelectorAll('[data-docid]').length : 0;
      cards.forEach(card => {
        if (card.dataset.d4mBound !== '1') {
          card.dataset.d4mBound = '1';
          card.addEventListener('click', () => {
            if (home && home.dataset.d4mProjectsGrid === '1') {
              home.dataset.d4mProjectsGrid = '0';
              const toggle = shortcuts?.querySelector('.d4m-all-projects-btn');
              if (toggle) {
                toggle.classList.remove('active');
                toggle.setAttribute('aria-pressed', 'false');
                toggle.textContent = 'Все проекты';
              }
            }
          });
        }
        // Attach clean meta row for "All Projects" 2-column grid mode
        if (!card.querySelector('.d4m-proj-meta')) {
          const meta = document.createElement('div');
          meta.className = 'd4m-proj-meta';
          meta.innerHTML = `<span>Локально</span><span>${card.classList.contains('active') && docCards ? docCards + ' мак.' : 'Проект'}</span>`;
          card.appendChild(meta);
        } else if (card.classList.contains('active') && docCards) {
          card.querySelector('.d4m-proj-meta span:last-child').textContent = docCards + ' мак.';
        }
        // Auto-apply first document thumbnail as visual cover for active project if only initial letter shown
        if (card.classList.contains('active')) {
          const cover = card.querySelector('.project-choice-cover');
          if (cover && cover.querySelector('.project-initial') && !cover.querySelector('.d4m-auto-cover')) {
            const thumbCanvas = grid?.querySelector('.project-thumb canvas');
            const thumbImg = grid?.querySelector('.project-thumb img');
            if (thumbCanvas) {
              try {
                const img = document.createElement('img');
                img.className = 'd4m-auto-cover';
                img.src = thumbCanvas.toDataURL('image/jpeg', 0.72);
                img.alt = '';
                cover.replaceChildren(img);
              } catch {}
            } else if (thumbImg && thumbImg.src) {
              const img = document.createElement('img');
              img.className = 'd4m-auto-cover';
              img.src = thumbImg.src;
              img.alt = '';
              cover.replaceChildren(img);
            }
          }
        }
      });
    };
    if (chooser) new MutationObserver(enhanceProjectCovers).observe(chooser, { childList: true });
    if (grid) new MutationObserver(() => setTimeout(enhanceProjectCovers, 120)).observe(grid, { childList: true, subtree: true });
    setTimeout(enhanceProjectCovers, 250);
  }

  // --- Lab controls strictly in Settings + Document Tabs Menu (zero clutter on editor bar!) ---
  function syncLabControls() {
    const theme = root.dataset.d4Theme || 'auto';
    const accent = root.dataset.d4Accent || 'indigo';
    const enabled = skin ? !skin.disabled : true;
    document.querySelectorAll('[data-d4m-theme]').forEach(b => {
      const on = b.dataset.d4mTheme === theme;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('[data-d4m-accent]').forEach(b => {
      const on = b.dataset.d4mAccent === accent;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('[data-d4m-skin-toggle]').forEach(b => {
      b.textContent = enabled ? 'Оформление: DESIGN-4M' : 'Оформление: База (main)';
      b.setAttribute('aria-pressed', String(enabled));
    });
  }

  function importSyntheticPayload(payload, filename) {
    const input = document.getElementById('jsonInput');
    if (!input) return false;
    const file = new File([JSON.stringify(payload)], filename, { type: 'application/json' });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function build105LayerPayload() {
    const groups = [
      { id: 'g0', name: 'Композиция (уровень 1)', parentId: null, collapsed: false, visible: true, locked: false },
      { id: 'g1', name: 'Заголовочный блок (ур. 2)', parentId: 'g0', collapsed: false, visible: true, locked: false },
      { id: 'g2', name: 'Подпись и бейджи (ур. 3)', parentId: 'g1', collapsed: false, visible: true, locked: false },
      { id: 'g3', name: 'Декор и метки (ур. 4)', parentId: 'g2', collapsed: false, visible: true, locked: false },
    ];
    const elements = [];
    const palette = ['#5552d6', '#1d5fd6', '#0c7a72', '#d97706', '#c21d48', '#187a3d'];
    for (let i = 0; i < 105; i++) {
      const gid = i < 4 ? 'g3' : i < 10 ? 'g2' : i < 18 ? 'g1' : i < 26 ? 'g0' : null;
      const isText = i % 3 === 0;
      const base = {
        id: 'stress_' + i,
        name: isText ? `Текстовый слой №${i + 1} — длинное название для проверки` : `Фигура №${i + 1}`,
        groupId: gid,
        x: 60 + (i % 7) * 120,
        y: 80 + Math.floor(i / 7) * 80,
        w: isText ? 340 : 120,
        h: isText ? 70 : 120,
        rotation: 0,
        opacity: 100,
        visible: i !== 2,
        locked: i === 1,
        blendMode: 'normal',
      };
      if (isText) {
        Object.assign(base, {
          type: 'text', text: `Слой ${i + 1}`, fontFamily: 'Roboto', fontSize: 32,
          fontWeight: 700, textColor: '#16181f', textAlign: 'left', verticalAlign: 'top', lineHeight: 1.2,
        });
      } else {
        Object.assign(base, {
          type: 'rect', fillType: 'solid', fill: palette[i % palette.length], stroke: '#000000', strokeWidth: 0, corner: 16,
        });
      }
      elements.push(base);
    }
    return {
      format: 'kartochnaya-project-v1',
      project: { id: 'lab_stress_proj', name: 'Лаборатория DESIGN-4M', resources: [] },
      documents: [{
        id: 'lab_stress_105',
        title: 'Стресс-тест · 105 слоёв',
        type: 'template',
        width: 1080,
        height: 1350,
        background: '#f8f9fc',
        groups,
        elements,
        rulers: [],
        updatedAt: Date.now(),
        createdAt: Date.now(),
      }],
    };
  }

  function makeLabCard() {
    const card = document.createElement('section');
    card.className = 'home-tool-card d4m-lab-card';
    card.id = 'd4mLabCard';
    card.innerHTML = `
      <h2>Лаборатория DESIGN-4M</h2>
      <p>Настройки исследовательского прототипа. Все данные изолированы в <code>design4m_lab_v1</code>.</p>
      <div class="d4m-lab-themes" role="group" aria-label="Тема интерфейса">
        <button type="button" data-d4m-theme="auto">Система</button>
        <button type="button" data-d4m-theme="light">Светлая</button>
        <button type="button" data-d4m-theme="dark">Тёмная</button>
      </div>
      <div class="d4m-lab-swatches" role="group" aria-label="Акцентный цвет">
        ${ACCENTS.map(a => `<button type="button" class="d4m-lab-swatch" data-d4m-accent="${a.id}"><i style="background:${a.swatch}"></i><span>${a.label}</span></button>`).join('')}
      </div>
      <div class="d4m-lab-actions">
        <button type="button" class="d4m-lab-primary" data-d4m-skin-toggle>Оформление: DESIGN-4M</button>
        <button type="button" data-d4m-load-stress>Импорт стресс-теста (105 слоёв, 4 уровня)</button>
      </div>
    `;
    card.addEventListener('click', ev => {
      const tb = ev.target.closest('[data-d4m-theme]');
      if (tb) { applyTheme(tb.dataset.d4mTheme); return; }
      const ab = ev.target.closest('[data-d4m-accent]');
      if (ab) { applyAccent(ab.dataset.d4mAccent); return; }
      if (ev.target.closest('[data-d4m-skin-toggle]')) { toggleSkin(); return; }
      if (ev.target.closest('[data-d4m-load-stress]')) {
        importSyntheticPayload(build105LayerPayload(), 'design4m-stress-105.json');
      }
    });
    return card;
  }

  function initLabUI() {
    const settingsContent = document.getElementById('homeSettingsContent');
    if (settingsContent) {
      const ensureCard = () => {
        if (!document.getElementById('d4mLabCard')) {
          settingsContent.prepend(makeLabCard());
          syncLabControls();
        }
      };
      ensureCard();
      new MutationObserver(ensureCard).observe(settingsContent, { childList: true });
    }

    const menu = document.getElementById('documentTabsMenu');
    if (menu && !menu.querySelector('.d4m-menu-lab')) {
      const row = document.createElement('div');
      row.className = 'd4m-menu-lab';
      row.innerHTML = '<span>Лаборатория</span><button type="button" data-d4m-skin-toggle>Оформление: DESIGN-4M</button>';
      row.querySelector('button').addEventListener('pointerdown', e => e.preventDefault());
      row.querySelector('button').addEventListener('click', () => toggleSkin());
      menu.appendChild(row);
      syncLabControls();
    }
  }

  function boot() {
    initTopChrome();
    initLayersBadge();
    initExportPanel();
    initHomeEnhancements();
    initLabUI();
    syncLabControls();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.__D4M__ = {
    ACCENTS,
    getTheme: () => root.dataset.d4Theme || 'auto',
    setTheme: applyTheme,
    getAccent: () => root.dataset.d4Accent || 'indigo',
    setAccent: applyAccent,
    isSkinEnabled: () => skin ? !skin.disabled : false,
    setSkinEnabled,
    toggleSkin,
    importStress105: () => importSyntheticPayload(build105LayerPayload(), 'design4m-stress-105.json'),
  };
})();
