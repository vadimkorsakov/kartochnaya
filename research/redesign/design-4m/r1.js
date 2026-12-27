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
  // Other adapters
})();
