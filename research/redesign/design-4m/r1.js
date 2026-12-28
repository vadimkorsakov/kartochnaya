// Presentation adapters for the generated editor. Keep the original controls and event targets.
(() => {
  const $ = selector => document.querySelector(selector);
  const icon = (node, glyph, label) => {
    node.dataset.symbol = glyph;
    if (label) {
      node.setAttribute('aria-label', label);
      node.textContent = '';
    }
  };
  const clean = (node, glyph) => {
    const text = node.firstChild;
    if (text?.nodeType === Node.TEXT_NODE) text.data = text.data.replace(/^[^А-Яа-яЁёA-Za-z0-9]+/, '');
    icon(node, glyph);
  };
  const observe = (node, update, options = {childList:true, subtree:true}) => {
    update();
    new MutationObserver(update).observe(node, options);
  };
  const button = (label, glyph) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    if (glyph) icon(node, glyph);
    return node;
  };
  const menu = $('#documentTabsMenu');
  const list = $('#documentTabsMenuList');
  const count = document.createElement('span');
  count.className = 'r1-count';
  menu.querySelector('strong').append(count);
  icon($('#documentTabsMenuClose'), 'close', 'Закрыть список документов');
  clean($('#documentTabsMenuAdd'), 'add');
  icon($('#documentTabsMenuType'), 'description');
  icon($('#documentTabsMenuToggle span:last-child'), 'expand_more');
  observe(list, () => {
    count.textContent = list.querySelectorAll('[data-mobile-tab-id]').length;
    for (const row of list.querySelectorAll('li[data-mobile-tab-id]')) {
      const open = row.firstElementChild;
      icon(open.firstElementChild, 'description');
      if (row.classList.contains('active')) icon(open.lastElementChild, 'check');
      if (!row.lastElementChild.dataset.symbol) icon(row.lastElementChild,'close',row.lastElementChild.getAttribute('aria-label'));
    }
  }, {childList:true});

  const dialog = $('#seriesCreateDialog');
  const blank = dialog.querySelector('.series-create-blank');
  const templates = $('#seriesTemplateGrid').parentElement;
  const tabs = document.createElement('div');
  tabs.className = 'r1-tabs';
  const switchMode = index => {
    blank.hidden = index !== 0;
    templates.hidden = index !== 1;
    [...tabs.children].forEach((tab,i) => tab.setAttribute('aria-pressed',String(i===index)));
    tabs.parentElement.scrollTop = 0;
  };
  ['Пустой','Из шаблона'].forEach((label,i) => {
    const tab = button(label);
    tab.onclick = () => switchMode(i);
    tabs.append(tab);
  });
  blank.before(tabs);
  icon($('#seriesCreateClose'),'close','Закрыть');
  clean($('#seriesCreateBlank'),'add');
  $('#seriesCreateBlank').lastChild.data = 'Добавить';
  $('#seriesDuplicateActive').textContent = 'Дублировать';
  icon($('#seriesDuplicateActive'),'content_copy');
  const presets = [...blank.querySelectorAll('.canvas-preset')];
  const syncPreset = () => {
    const current = presets[0];
    current.classList.toggle('r1-duplicate',presets.slice(1).some(p => p.classList.contains('selected')));
  };
  observe(blank,syncPreset,{subtree:true,attributes:true,attributeFilter:['class']});
  observe(dialog,() => switchMode(0),{attributes:true,attributeFilter:['class']});

  const tray = $('#shapeTray');
  observe(tray, () => {
    for (const node of tray.querySelectorAll('button:not([data-symbol])')) {
      if (node.id === 'shapeImportBtn') clean(node,'upload');
      else if (node.title && !node.classList.contains('shape-preview-btn')) {
        const glyph = node.dataset.dir ? (node.dataset.dir==='-1'?'arrow_upward':'arrow_downward') : 'close';
        icon(node,glyph,node.title);
      }
    }
  });
  const kinds = {rect:'crop_square',ellipse:'circle',lasso:'gesture',polygon:'polyline',magic:'auto_fix_high'};
  for (const node of document.querySelectorAll('[data-select-kind]')) clean(node,kinds[node.dataset.selectKind]);
  const kind = $('#selectKindBtn');
  const label = $('#selectionKindLabel');
  kind.replaceChildren(label);
  icon(kind,'expand_more');
  for(const [id,glyph] of Object.entries({fxFromSelection:'auto_awesome',maskFromSelection:'layers',clearPixelSelection:'close'})) {
    const node = $('#'+id);
    clean(node,glyph);
    node.setAttribute('aria-label',node.textContent);
  }
  for (const node of [$('#documentTabsMenuType'),$('#documentTabsMenuToggle span:last-child')]) {
    node.style.setProperty('font-size','0','important');
  }
  const layers = $('#mobileLayersSheet');
  const expand = button('','expand_less');
  expand.id = 'r1-expand';
  const sizeLayers = expanded => {
    layers.classList.toggle('r1-expanded',expanded);
    expand.dataset.symbol = expanded ? 'unfold_less' : 'unfold_more';
    expand.setAttribute('aria-label',expanded ? 'Уменьшить панель' : 'Расширить панель');
    expand.setAttribute('aria-pressed',String(expanded));
  };
  expand.onclick = () => sizeLayers(!layers.classList.contains('r1-expanded'));
  $('#mobileLayersClose').before(expand);
  sizeLayers(false);
  clean($('#mobileNewPaintLayerBtn'),'add');
  const actions = {copy:'content_copy',paste:'content_paste',group:'group_work',lock:'lock',title:'title',saveShape:'category',delete:'delete'};
  const properties = $('#mobilePropertyUI');
  observe(properties, () => {
    const more = properties.querySelector('.mp-sheet[aria-label="Ещё"] .mp-body');
    if (!more) return;
    const locked = Boolean(more.querySelector('[role=status]')?.textContent.includes('заблокирован'));
    for (const node of more.querySelectorAll('button[data-mp-more]:not([data-mp-more=lock],[data-mp-more=copy]),[data-mp-blend],[data-mp-textmode]')) {
      if (locked) node.disabled = true;
    }
    if (!more.classList.contains('r1-more')) {
      more.classList.add('r1-more');
      const remove = more.querySelector('[data-mp-more=delete]');
      const blend = more.querySelector('[data-mp-blend]')?.parentElement;
      if (blend) {
        const modes = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'Режим наложения';
        const selected = blend.querySelector('.active');
        if (selected) {
          const value = document.createElement('span');
          value.textContent = selected.textContent;
          summary.append(value);
        }
        blend.previousElementSibling.replaceWith(modes);
        modes.append(summary,blend);
      }
      more.append(remove);
      for (const node of more.querySelectorAll('[data-mp-more]')) {
        const key = node.dataset.mpMore;
        const glyph = key==='lock' && node.textContent.startsWith('Раз') ? 'lock_open' : actions[key];
        if (key==='title' && node.textContent.startsWith('✓')) node.setAttribute('aria-pressed','true');
        clean(node,glyph);
      }
    }
    for (const node of more.querySelectorAll(':scope > button:not([data-symbol])')) {
      if (node.textContent.includes('вдоль границ')) clean(node,'polyline');
      if (locked) node.disabled = true;
    }
    if (more.lastElementChild.dataset.mpMore !== 'delete') more.append(more.querySelector('[data-mp-more=delete]'));
  });
  observe(properties, () => {
    for(const node of properties.querySelectorAll('[data-mp-image-mode]:not([data-symbol])')) {
      const mode = node.dataset.mpImageMode;
      node.textContent = node.title;
      icon(node, {fit:'fit_screen',fill:'aspect_ratio',crop:'crop'}[mode]);
    }
  });
  const assets = $('#assetsPopoverGrid');
  observe(assets, () => {
    for (const node of assets.querySelectorAll('.folder-open-icon')) icon(node,'folder');
    for (const node of assets.querySelectorAll('.assets-name')) node.title = node.textContent;
  });
  for (const [selector,glyph] of Object.entries({
    '#cropDoneBtn':'check','#inkClose':'close','#shapeSaveCancel':'close',
    '#mobileSeriesAdd':'add','#textModeMenu [data-text-mode=horizontal]':'swap_horiz',
    '#textModeMenu [data-text-mode=vertical]':'swap_vert'
  })) clean($(selector),glyph);
  $('#cropDoneBtn').textContent = 'Готово';
  for(const node of document.querySelectorAll('.dialog-close')) icon(node,'close','Закрыть');
  const selection = $('#selectionMenu');
  observe(selection, () => {
    for(const node of selection.querySelectorAll('button:not([data-symbol])')) {
      if(node.textContent.includes('вдоль границ')) clean(node,'polyline');
    }
  });
  clean($('#createProjectBtn'),'add');
  clean($('#homeEditorBtn'),'open_in_new');
  icon($('.brand-mark'),'dashboard');
  $('#fontCatalogSearch').placeholder = 'Семейство или начертание';
  const search = $('#fontCatalogSearch').parentElement;
  search.classList.add('r1-font-search');
  $('#uploadFontBtn').after(search);
  $('#uploadFontBtn strong').textContent = 'Добавить шрифт';
  icon($('.font-drop-plus'),'upload');
  $('#uploadFontBtn small').textContent = 'TTF, OTF, WOFF, WOFF2';
  const folder = button('Папка','folder_open');
  folder.className = 'r1-font-folder';
  folder.onclick = () => $('#uploadFontBtn').dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
  $('#uploadFontBtn').after(folder);
  const transfer = $('#homeExportPane');
  const formats = {homeNativeTitle:'Исходник · .kartodoc', homeFigmaTitle:'Figma · .kartofx', homeJsonTitle:'JSON',homeZipTitle:'ZIP'};
  for(const [id,title] of Object.entries(formats)) $('#'+id).textContent=title;
  for (const action of transfer.querySelectorAll('.home-shortcuts button')) {
    icon(action,action.id.includes('Import')?'upload':'download');
  }
  $('#homeDataPane .home-pane-heading p').textContent = 'Проекты, документы, изображения и шрифты в ZIP-архиве.';
  const grid = $('#projectGrid');
  $('#createProjectBtn').addEventListener('click', () => {
    const home = $('#homeScreen');
    if (home.dataset.d4mProjectsGrid === '1') $('.d4m-all-projects-btn').click();
  });
  observe(grid, () => {
    for(const node of grid.querySelectorAll('.card-action')) {
      const key = node.dataset.projectact;
      const glyph = {card:'add',duplicate:'content_copy',delete:'delete'}[key];
      if(glyph) icon(node,glyph);
    }
    for(const node of grid.querySelectorAll('.project-title')) node.setAttribute('aria-label',node.textContent);
  });
  const settings = $('#homeSettingsContent');
  observe(settings, () => {
    const lab = $('#d4mLabCard');
    if(lab && settings.lastElementChild!==lab) settings.append(lab);
  },{childList:true});
  const menuActions = {title:'title',mask:'layers',ungroup:'ungroup',rename:'edit',group:'group_work',delete:'delete'};
  const layerMenu = $('#mobileLayerActionMenu');
  observe(layerMenu, () => {
    for(const node of layerMenu.querySelectorAll('[data-mobile-layer-action]')) {
      const glyph = menuActions[node.dataset.mobileLayerAction];
      if(glyph) icon(node,glyph);
    }
  });
  const primary = $('#mobilePrimary');
  const panelMap = {layers:'#mobileLayersSheet.open',assets:'#assetsPopover:not(.hidden)',settings:'#rightPanel.open',shapes:'#shapeTray:not(.hidden)',marquee:'#selectionToolbar:not(.hidden)'};
  const syncPanels = () => {
    for (const [tool,selector] of Object.entries(panelMap)) {
      const node = primary.querySelector('[data-mobile="'+tool+'"]');
      if(node) node.classList.toggle('r1-open',Boolean($(selector)));
    }
  };
  for (const selector of Object.values(panelMap)) {
    const panel = $(selector.split(/[.:]/)[0]);
    observe(panel,syncPanels,{attributes:true,attributeFilter:['class']});
  }
})();
