import { visibleThumbnails } from './visible-thumbnails.mjs';
import { icon, node, kind, when, number, problem, preview, distinguish, label } from './library-view.mjs';

const pageSize = 24;
const filters = () => ({page:0, term:'', type:'', order:'updatedAt', list:false});

export function gallery({ui,root,host,inspect,upload,clearNotice}) {
  const grid = ui('Rows'), query = ui('Query'), selection = new Set(), cloud = new Set();
  const selected = () => state === device ? selection : cloud;
  const types = [...ui('Type').children], pages = ui('Next').parentElement;
  let context, images, remote, device, local, rows, matches, state, existing, locked, blocked;
  function close() {
    images?.close();
    grid.replaceChildren();
    selection.clear();
    cloud.clear();
    context = images = local = state = null;
    rows = matches = [];
    existing = new Map();
    remote = filters();
    device = filters();
    ui('Picked').hidden = true;
  }
  function catalog(ctx,entries) {
    context = ctx;
    // Show one editable document, retaining anomalies and competing heads.
    rows = distinguish(entries.filter(r => r.head || r.missingRemote || r.cycle || r.duplicate || r.deleted));
    if (cloud.size) {
      // Keep only the exact revisions the user picked, even across a refresh.
      const key = r => JSON.stringify([r.docId,r.revisionId,r.sourceSha256]);
      const keys = new Set([...cloud].map(key));
      cloud.clear();
      for (const row of rows) if (keys.has(key(row))) cloud.add(row);
    }
    existing.clear();
    for (const r of rows) {
      if (!existing.has(r.docId) || problem(r)) existing.set(r.docId,r);
    }
    render();
  }
  function source(projectId) {
    selection.clear();
    device = filters();
    local = projectId ? distinguish(host.documents(projectId)) : [];
  }
  function mode(fromDevice) {
    state = fromDevice ? device : remote;
    ui('Send').innerHTML = fromDevice ? icon('cloud')+'Скопировать в облако' : icon('copy')+'Создать копии на устройстве';
    ui('Picked').querySelector('small').hidden = !fromDevice;
    ui('Source').hidden = !fromDevice;
    ui('Browse').setAttribute('aria-pressed',!fromDevice);
    ui('Upload').setAttribute('aria-pressed',fromDevice);
    query.value = state.term;
    render();
  }
  function updateSelection() {
    const selection = selected(), n = selection.size;
    ui('Picked').hidden = !n || ui('Current').hidden || locked;
    ui('Picked').querySelector('strong').textContent = 'Выбрано '+number(n);
    ui('All').disabled = locked || !matches.length || (selection.size >= matches.length && matches.every(r => selection.has(r)));
    ui('Send').disabled = !n || (state === device && blocked) || locked;
    for (const b of grid.querySelectorAll('button,input')) b.disabled = locked;
  }
  function controls(busy,reason) {
    locked = busy;
    blocked = !!reason;
    updateSelection();
  }
  function mark(button,item,value) {
    const selection = selected();
    if (value) selection.add(item);
    else selection.delete(item);
    if (state === device) button.setAttribute('aria-pressed',value);
    else {
      button.classList.toggle('cl-selected',value);
      button.parentElement.querySelector('input').checked = value;
    }
  }
  function markPage(value) {
    const start = state.page*pageSize;
    grid.querySelectorAll('.cl-tile').forEach((b,i) => mark(b,matches[start+i],value));
    updateSelection();
  }
  ui('All').onclick = () => {
    const selection = selected();
    for (const item of matches) selection.add(item);
    markPage(true);
    ui('None').focus({preventScroll:true});
    if (grid.getBoundingClientRect().top > root.clientHeight-160) ui('Tools').scrollIntoView();
  };
  ui('None').onclick = () => {
    selected().clear();
    markPage(false);
    ui('All').focus();
  };
  function render() {
    images?.close();
    grid.replaceChildren();
    if (!context) return;
    const fromDevice = state === device;
    const items = fromDevice ? local : rows;
    const {term,type,order,list} = state;
    const needle = term.trim().toLowerCase();
    matches = items.filter(r => (type === 'series' ? r.slideCount > 1 : !type || type === r.docType)
      && (!needle || r.title.toLowerCase().includes(needle)));
    matches.sort((a,b) => b[order]-a[order]);
    const total = Math.ceil(matches.length/pageSize);
    state.page = Math.min(state.page,Math.max(0,total-1));
    const page = state.page;
    pages.hidden = total < 2;
    pages.querySelector('span').textContent = (page+1)+' / '+total;
    ui('Prev').disabled = !page;
    ui('Next').disabled = page+1 >= total;
    ui('Tools').hidden = !items.length;
    ui('Hint').hidden = fromDevice || !matches.length;
    ui('Options').textContent = type ? types.find(b => b.dataset.type === type).textContent : 'Фильтры';
    ui('All').hidden = !matches.length;
    ui('All').textContent = matches.length === items.length ? 'Выбрать все' : 'Выбрать найденные';
    ui('Count').textContent = items.length ? number(matches.length) : '';
    ui('Count').parentElement.hidden = !items.length;
    for (const b of types) b.setAttribute('aria-pressed',type === b.dataset.type);
    ui('Sort').querySelector('span').textContent = order === 'createdAt' ? 'По созданию' : 'По изменению';
    ui('View').innerHTML = icon(list ? 'grid' : 'list')+(list ? 'Сетка' : 'Список');
    grid.classList.toggle('cl-list',list);
    images = visibleThumbnails(root,fromDevice ? host : context.library);
    if (!matches.length) {
      const blank = node('div',null,'cl-intro');
      blank.innerHTML = icon(items.length ? 'search' : 'folder');
      if (items.length) {
        const clear = node('button','Сбросить фильтры');
        clear.onclick = () => { query.value = state.term = state.type = ''; render(); query.focus(); };
        blank.append(node('h4','Ничего не найдено'),clear);
      } else if (fromDevice) {
        blank.append(node('h4','Здесь пока нет документов'),node('p','Выбери другой проект на устройстве или создай документ на главной странице.'));
      } else if (context.fresh) {
        const add = node('button','Выбрать с устройства','cl-primary');
        add.onclick = upload;
        blank.append(node('h4','В этом проекте пока пусто'),node('p','Скопируй сюда карточки, шаблоны и серии из «Карточной».'),add);
      } else blank.append(node('p','Нет сохранённых документов. Обнови каталог при подключении к Google Drive.'));
      grid.append(blank);
    }
    for (const r of matches.slice(page*pageSize,(page+1)*pageSize)) {
      const card = node('article'), b = node('button',null,'cl-tile'), info = node('span',null,'cl-info');
      const frame = preview(r,images,fromDevice);
      info.append(node('small',kind(r)+(r.position ? ' · '+r.position : ''),'cl-kind'),node('strong',r.title+(r.titleTruncated ? '…' : '')),
        node('small',[r.width+' × '+r.height,when(r[order])].filter(Boolean).join(' · ')));
      if (fromDevice) {
        const same = existing.get(r.id);
        if (same) info.append(node('small',problem(same) ? problem(same)+' Копирование будет пропущено.' :
          'Уже в облаке · будет пропущен','cl-note'));
        const check = node('span',null,'cl-tick');
        check.innerHTML = icon('check');
        frame.append(check);
        b.setAttribute('aria-pressed',selection.has(r));
        b.onclick = () => {
          clearNotice();
          mark(b,r,!selection.has(r));
          updateSelection();
          b.scrollIntoView({block:'nearest'});
        };
      } else {
        if (problem(r)) info.append(node('small',problem(r),'cl-note'));
        if (context.originals.has(r.docId)) info.append(node('small','Оригинал на устройстве','cl-original'));
        if (r.work?.dirty) info.append(node('small',r.work.conflict ? 'Есть другая версия · правки на устройстве' :
          r.work.error ? 'Не удалось отправить · правки на устройстве' : 'Правки на устройстве','cl-note'));
        if (r.work?.pinned || r.cached) info.append(node('small',r.work?.pinned ?
          'Сохранён офлайн · Доступен без интернета' : 'Доступен без интернета · временный кэш','cl-cached'));
        b.onclick = () => inspect(r,b);
      }
      b.append(frame,info);
      card.append(b);
      if (!fromDevice) {
        const pick = node('label',null,'cl-pick');
        const input = node('input');
        input.type = 'checkbox';
        input.setAttribute('aria-label','Выбрать '+label(r)+' · '+kind(r));
        pick.innerHTML = '<span class="cl-tick">'+icon('check')+'</span>';
        pick.prepend(input);
        card.append(pick);
        mark(b,r,cloud.has(r));
        input.onchange = () => {
          clearNotice();
          mark(b,r,input.checked);
          updateSelection();
          card.scrollIntoView({block:'nearest'});
        };
      }
      grid.append(card);
    }
    updateSelection();
  }
  function move(delta) {
    state.page += delta;
    render();
    grid.querySelector('button')?.focus({preventScroll:true});
    ui('Tools').scrollIntoView({block:'start'});
  }
  ui('Options').onclick = () => {
    const open = ui('Tools').classList.toggle('cl-expanded');
    ui('Options').setAttribute('aria-expanded',open);
  };
  ui('Next').onclick = () => move(1);
  ui('Prev').onclick = () => move(-1);
  query.oninput = () => { state.term = query.value; state.page = 0; render(); };
  for (const b of types) b.onclick = () => { state.type = b.dataset.type; state.page = 0; render(); };
  ui('View').onclick = () => { state.list = !state.list; render(); };
  ui('Sort').onclick = () => {
    state.order = state.order === 'updatedAt' ? 'createdAt' : 'updatedAt';
    state.page = 0;
    render();
  };
  close();
  return {close,catalog,mode,source,controls,render,selection,cloud,refreshLocal(pid) {
    // Preserve selected upload items by identity when new copies appear.
    const ids = new Set([...selection].map(item => item.id));
    if (pid) {
      local = distinguish(host.documents(pid));
      selection.clear();
      for (const item of local) if (ids.has(item.id)) selection.add(item);
    }
  }};
}
