import { workspaceSync } from './workspace-sync.mjs';
import { browse, labels } from './unified-model.mjs';
import { icon, node, number, preview, kind, when, distinguish } from './library-view.mjs';
import { visibleThumbnails } from './visible-thumbnails.mjs';
import { advice } from './library-feedback.mjs';

const $ = selector => document.querySelector(selector);
const symbols = {outdated:'refresh',both:'synced',cloud:'cloud',local:'device',pending:'clock',busy:'refresh',error:'alert',pinned:'pin'};
const pageSize = 48;
function button(symbol,label,action,style) {
  const b = node('button',null,style);
  b.type = 'button';
  b.innerHTML = icon(symbol);
  b.append(node('span',label));
  b.title = label;
  b.onclick = action;
  return b;
}

export function installWorkspace({manager,host,manage,editor,opener}) {
  const hub = $('#libraryDialog'), grid = $('#projectGrid'), chooser = $('#projectChooser');
  const controls = $('#cardListControls'), search = $('#cardSearch'), sort = $('#cardSort');
  const sync = workspaceSync(manager,host,editor,update);
  let project, lastLocal, images, operation, page = 0, lastQuery, initialized = false;
  document.body.classList.add('unified');
  hub.querySelector('.home-pane-heading p').remove();
  hub.querySelector('.home-pane-heading .eyebrow').remove();
  hub.querySelector('.project-hub-title .eyebrow').remove();
  search.placeholder = 'Поиск по названию';
  search.setAttribute('aria-label',search.placeholder);
  $('#libraryViewControls').after($('#docLibraryActions'));
  $('#homeEditorBtn').firstChild.replaceWith(node('span'));
  $('#homeEditorBtn').firstChild.innerHTML = icon('right');
  const all = node('button','Все','tab');
  all.dataset.filter = 'all';
  all.onclick = () => host.filter('all');
  hub.querySelector('.project-tabs').prepend(all);
  const filter = node('select');
  filter.id = 'storageFilter';
  filter.setAttribute('aria-label','Хранение');
  for (const [value,text] of Object.entries({all:'Хранение',device:'На устройстве',cloud:'В облаке',
    local:'Только на устройстве',pinned:'Закреплены',pending:'Ждут отправки',attention:'Требуют внимания'}))
    filter.add(new Option(text,value));
  filter.onchange = host.render;
  controls.append(filter);
  const notice = node('div',null,'ws-notice');
  notice.setAttribute('role','status');
  grid.before(notice);
  const pages = node('div',null,'ws-pages');
  grid.after(pages);

  const creation = node('div',null,'cols2');
  creation.innerHTML = '<label>Документ<select id="workspaceKind"><option value="template">Шаблон</option><option value="card">Карточка</option></select></label>'+
    '<label>В проекте<select id="workspaceDestination"></select></label>';
  $('#newDocTitle').closest('label').before(creation);
  const typePicker = $('#workspaceKind'), destination = $('#workspaceDestination');
  typePicker.onchange = () => {
    const isCard = typePicker.value === 'card', title = $('#newDocTitle');
    if (['Новый шаблон','Новая карточка'].includes(title.value))
      title.value = isCard ? 'Новая карточка' : 'Новый шаблон';
    $('#sizeDialog h2').textContent = isCard ? 'Новая карточка' : 'Новый холст';
    $('#confirmNewDoc').textContent = isCard ? 'Создать карточку' : 'Создать шаблон';
    $('#createCardFromTemplateBtn').classList.toggle('hidden',!isCard);
  };
  $('#createTemplateBtn').addEventListener('click',() => {
    typePicker.value = hub.querySelector('.tab.active')?.dataset.filter === 'card' ? 'card' : 'template';
    destination.replaceChildren(...host.projectList().map(p => new Option(p.name,p.id)));
    destination.value = host.current();
  });
  const settings = node('section',null,'home-tool-card ws-settings');
  settings.innerHTML = '<h2>Хранение документов</h2><p role="status"></p><div class="ws-account"><select id="workspaceAccount" aria-label="Аккаунт для документов"></select></div>'+
    '<label><input id="workspaceAuto" type="checkbox"> Сохранять новые документы в Google Drive</label>'+
    '<p>Сначала сохраняем на устройстве. Уже созданные документы можно подключить из меню каждой карточки. Не редактируй один документ одновременно на разных устройствах.</p>';
  $('#homeSettingsContent').before(settings);
  const account = $('#workspaceAccount'), auto = $('#workspaceAuto');
  const access = button('user','Подключить Google Drive',() => {
    const before = new Set(manager.list().filter(a => a.session.view().status === 'connected'));
    manage(access,() => {
      const added = manager.list().filter(a => !before.has(a) && a.session.view().status === 'connected');
      if (!sync.context && added.length === 1 && !editor.has()) sync.select(added[0].id);
      update();
    });
  },'btn btn-outline');
  access.id = 'workspaceManage';
  settings.querySelector('.ws-account').append(access);
  const batch = button('cloud','Сохранить документы проекта',async () => {
    const ctx = sync.context;
    const docs = sync.rows().filter(r => r.local && r.projectId === host.current() && !r.linked && !r.remote).map(r => r.local);
    if (!ctx || !docs.length) return;
    if (confirm('Сохранить в Google Drive ('+ctx.account.name+') '+number(docs.length)+' из проекта «'+localName()+'» и отправлять последующие изменения?'))
      await sync.attach(docs);
  },'btn btn-outline');
  batch.id = 'workspaceBatch';
  settings.append(batch,node('h3','Независимые копии'),node('p','Переноси документы между проектами без синхронизации с оригиналами.'),opener);
  const localName = () => host.projectList().find(p => p.id === host.current())?.name;
  account.onchange = () => {
    if (editor.has()) {
      host.notify('Закрой вкладки Drive перед сменой аккаунта.');
      account.value = sync.context?.accountId || '';
      return;
    }
    sync.select(account.value);
  };
  auto.onchange = () => sync.select(account.value,auto.checked);
  const shortcut = button('cloud','Хранение',() => host.show('settings'),'btn btn-outline ws-shortcut');
  const reload = button('refresh','Обновить',() => sync.refresh(),'btn btn-outline ws-refresh');
  $('#createProjectBtn').before(shortcut,reload);
  const side = $('.home-sidebar-bottom');
  function status(rows) {
    const ctx = sync.context;
    const text = !ctx ? 'Локальный режим' : !navigator.onLine ? 'Нет интернета' :
      !sync.online ? 'Нужен вход в Google' : 'Drive подключён';
    const pending = rows.filter(r => r.pending).length, issues = rows.filter(r => r.attention).length;
    const summary = text+(ctx ? ' · '+ctx.account.name : '')+(pending ? ' · Ждут отправки — '+pending : '')+
      (issues ? ' · Требуют внимания — '+issues : '');
    side.replaceChildren(node('span',null,'home-state-dot'),document.createTextNode(' '+text),
      node('small',ctx ? ctx.account.name : 'Документы остаются на устройстве. Делай резервные копии важных проектов.'));
    settings.querySelector('[role=status]').textContent = summary+(ctx?.warning ? '. '+ctx.warning : '');
    account.replaceChildren(new Option('Только на устройстве',''));
    for (const a of distinguish(manager.list(),'name'))
      account.add(new Option(a.name+(a.position ? ' · '+a.position : ''),a.id));
    account.value = ctx?.accountId || '';
    account.hidden = !manager.list().length;
    access.querySelector('span').textContent = manager.list().length ? 'Управление аккаунтами' : 'Подключить Google Drive';
    auto.checked = !!ctx?.auto;
    auto.disabled = !ctx || !sync.online && !auto.checked;
    batch.hidden = !ctx || !rows.some(r => r.local && r.projectId === host.current() && !r.linked && !r.remote);
    batch.querySelector('span').textContent = 'Сохранить в Drive · '+localName();
    shortcut.querySelector('span').textContent = ctx ? ctx.account.name : 'Хранение';
    shortcut.title = summary+' · Настройки хранения';
    shortcut.setAttribute('aria-label',shortcut.title);
    reload.hidden = !sync.online;
    reload.disabled = !!ctx?.loading;
    filter.hidden = !ctx;
    notice.replaceChildren();
    const message = ctx?.warning || (!navigator.onLine ? 'Нет сети. Можно работать с документами на устройстве.' :
      ctx && !sync.online ? 'Подключи Google Drive для синхронизации.' : ctx?.loading ? 'Обновляем список…' : '');
    notice.hidden = !message;
    if (message) {
      notice.append(node('span',message));
      if (navigator.onLine && !sync.online) notice.append(button('user','Войти',() => host.show('settings')));
    }
  }

  const menu = node('dialog');
  menu.id = 'workspaceMenu';
  menu.setAttribute('aria-label','Действия с документом');
  document.body.append(menu);
  menu.onclick = e => { if (e.target === menu) menu.close(); };
  menu.onkeydown = e => {
    e.stopPropagation();
    if (!['ArrowDown','ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const buttons = [...menu.querySelectorAll('button')];
    buttons[(buttons.indexOf(document.activeElement)+(e.key === 'ArrowDown' ? 1 : -1)+buttons.length)%buttons.length].focus();
  };
  function update(reset = false) {
    if (reset) {
      operation?.abort();
      menu.close();
      grid.querySelector('.project-title-edit')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
      images?.close();
      grid.replaceChildren();
      menu.replaceChildren();
      project = null;
      filter.value = 'all';
      search.value = '';
      page = 0;
    }
    if (host.home()) host.render();
    else host.refreshStatus();
  }

  async function perform(row,task,action) {
    const ctx = sync.context;
    if (!ctx || operation || ctx.busy.has(row.key)) return;
    if (!row.device && !sync.online) {
      ctx.errors.set(row.key,navigator.onLine ? 'Подключи Google Drive в настройках.' : 'Для загрузки нужен интернет.');
      update();
      return;
    }
    const controller = operation = new AbortController();
    const signal = AbortSignal.any([ctx.controller.signal,controller.signal]);
    host.dismissNotice();
    ctx.busy.set(row.key,task);
    ctx.errors.delete(row.key);
    update();
    try {
      await action(ctx,signal);
      if (!signal.aborted) await sync.readProject(ctx,row.projectId,false);
    } catch (error) {
      if (!signal.aborted) {
        ctx.errors.set(row.key,advice(error));
        host.notify(advice(error));
      }
    } finally {
      if (operation === controller) operation = null;
      ctx.busy.delete(row.key);
      if (ctx === sync.context) update();
    }
  }
  function open(row) {
    if (row.local) { operation?.abort(); host.localOpen(row.local); return; }
    void perform(row,'Открываем…',(ctx,signal) =>
      editor.open(row.remote,ctx.projects.get(row.projectId),signal,true));
  }
  function details(row,anchor,card) {
    const ctx = sync.context, r = row.remote;
    const info = node('section');
    menu.replaceChildren(info);
    info.append(node('strong',row.title),node('p',kind(row)+' · '+row.width+' × '+row.height),
      node('p',row.failure || (row.conflict ? 'Есть расхождение версий. Сохрани свои правки отдельно.' :
        row.changed ? 'Локальный документ изменён вне синхронизации.' : row.busy || labels[row.status]),'ws-'+row.status));
    if (row.pending && row.attention) info.append(node('p','Есть неотправленные правки на устройстве.'));
    info.append(node('p','Изменён '+when(row.updatedAt)));
    const item = (symbol,text,fn,style) => {
      const b = button(symbol,text,() => { menu.close(); if (ctx === sync.context) fn(); },style);
      info.append(b);
      return b;
    };
    if (row.busy && operation && !row.local) item('close','Отменить',() => operation?.abort());
    else if (row.device || sync.online) item('right','Открыть',() => open(row));
    if (ctx && !sync.online && navigator.onLine) item('user','Подключить Drive',() => host.show('settings'));
    if (row.local) {
      const act = value => host[value](row.local);
      if (row.docType === 'template') item('plus','Создать карточку',() => act('card'));
      item('edit','Переименовать',() => host.rename(card.querySelector('.project-title')));
      item('copy','Дублировать',() => act('duplicate'));
      if (ctx && !row.busy && !row.conflict && (!row.linked || row.pending || row.changed || row.failure)) {
        item('cloud',!row.linked || row.changed ? 'Сохранить в облаке' : 'Повторить отправку',() => {
          if (!row.linked || row.changed) {
            if (!confirm('Сохранить «'+row.title+'» в Google Drive ('+ctx.account.name+') и отправлять последующие изменения?')) return;
          }
          if (ctx === sync.context) void sync.retry(row.local);
        });
      }
      if (!row.linked && !r) item('trash','Удалить с устройства',() => act('delete'),'ws-error').dataset.projectact = 'delete';
    } else if (!row.busy) {
      const cache = remove => perform(row,'Проверяем…',async (ctx,signal) => {
        const work = ctx.library.workingCopy(r.projectId,r.docId);
        if (remove) await work.evict(r,signal);
        else await work.pin(r,!row.pinned,signal);
      });
      if (!row.conflict && (row.device || sync.online) && !editor.owns(ctx,row)) {
        item('edit','Переименовать',() => {
          void perform(row,'Открываем…',async (ctx,signal) => {
            const work = ctx.library.workingCopy(r.projectId,r.docId);
            let renamed = false;
            try {
              const data = await work.open(r,signal);
              if (work.state.conflict) throw Error('Конфликт версий');
              const name = prompt('Название документа',data.doc.title)?.trim().slice(0,180);
              if (!name || name === data.doc.title) return;
              data.doc.title = name;
              if (data.doc.type === 'card') data.doc.hasCustomName = true;
              data.doc.updatedAt = Date.now();
              await work.save(data,signal);
              renamed = true;
            } finally { await work.close(); }
            if (renamed && ctx === sync.context) {
              await sync.readProject(ctx,r.projectId,false);
              if (ctx === sync.context && sync.online) await sync.retryDraft(row);
            }
          });
        });
      }
      if (row.pending && sync.online && !row.conflict && !editor.owns(ctx,row))
        item('refresh','Повторить отправку',() => sync.retryDraft(row));
      if (!row.conflict && (row.device || sync.online))
        item('pin',row.pinned ? 'Снять закрепление' : 'Закрепить офлайн',() => cache(false));
      if (row.docType === 'template' && !row.conflict && !row.pending && (r.cached || sync.online) && localName())
        item('plus','Создать карточку',() => {
          const id = host.current();
          void perform(row,'Создаём карточку…',async (ctx,signal) => {
            const decoded = await ctx.library.source(r.projectId,r.docId,r.revisionId,{cancel:signal});
            await host.templateCard(decoded,id,signal,ctx);
          });
        });
      if (!row.conflict && !row.pending && (r.cached || sync.online) && localName())
        item('copy','Создать копию на устройстве',() => {
          const id = host.current();
          if (!confirm('Создать независимую копию в проекте «'+localName()+'»?')) return;
          void perform(row,'Копируем…',async (ctx,signal) => {
            const decoded = await ctx.library.source(r.projectId,r.docId,r.revisionId,{cancel:signal});
            await host.copy(decoded,id,signal,() => {});
            host.finishCopies();
          });
        });
      if (sync.online && r.cached && !row.outdated && !row.pinned && !row.pending && !row.attention)
        item('device','Освободить место',() => {
          if (confirm('Убрать копию с устройства? Документ останется в Google Drive.')) void cache(true);
        });
    }
    item('close','Закрыть',() => {});
    menu.showModal();
    const box = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8,Math.min(innerWidth-menu.offsetWidth-8,box.right-menu.offsetWidth))+'px';
    menu.style.top = Math.max(8,Math.min(innerHeight-menu.offsetHeight-8,box.bottom+4))+'px';
  }

  // Reveal the chosen project without moving the page or resetting the
  // user's horizontal scroll when unrelated uploads update the grid.
  let shownProject;
  function revealProject() {
    const active = chooser.querySelector('.active');
    if (!active || !chooser.clientWidth) return;
    const strip = chooser.getBoundingClientRect(), box = active.getBoundingClientRect();
    if (box.left < strip.left) chooser.scrollLeft += box.left-strip.left-3;
    else if (box.right > strip.right) chooser.scrollLeft += box.right-strip.right+3;
  }
  new ResizeObserver(revealProject).observe(chooser);
  function render(type,mode) {
    const ctx = sync.context;
    const locals = host.projectList();
    const projects = new Map(locals.map(p => [p.id,p]));
    for (const p of ctx?.projects.values() || []) if (!projects.has(p.projectId))
      projects.set(p.projectId,{id:p.projectId,name:p.name,remote:true});
    if ((initialized && lastLocal !== host.current() && type !== 'all') || type === 'resource') project = host.current();
    lastLocal = host.current();
    initialized = true;
    if (!projects.has(project)) project = null;
    const selected = projects.get(project);
    const rows = sync.rows();
    status(rows);
    chooser.replaceChildren();
    for (const p of [{id:null,name:'Все проекты'},...distinguish([...projects.values()],'name')]) {
      const title = p.name+(p.position ? ' · '+p.position : '');
      const choice = button(!p.id ? 'grid' : p.remote ? 'cloud' : 'folder',title,() => {
        project = p.id;
        search.value = '';
        host.select(p.remote ? null : p.id);
      },'project-choice');
      if (p.cover) {
        const image = node('img');
        image.alt = '';
        image.src = p.cover;
        choice.querySelector('svg').replaceWith(image);
      }
      choice.classList.toggle('active',p.id === project);
      choice.setAttribute('aria-current',String(p.id === project));
      chooser.append(choice);
    }
    if (project !== shownProject) {
      shownProject = project;
      requestAnimationFrame(revealProject);
    }
    const heading = hub.querySelector('.project-hub-heading');
    heading.hidden = !selected || selected.remote;
    const headingName = $('#activeProjectName');
    if (selected && headingName) headingName.textContent = selected.name;
    $('#projectDeleteBtn').hidden = rows.some(r => r.linked && r.projectId === project);
    const resource = type === 'resource';
    controls.classList.toggle('hidden',resource);
    const target = localName();
    if (target) {
      const create = $('#createTemplateBtn');
      if (type === 'all') create.title = 'Создать документ';
      create.title += ' · '+target;
      create.setAttribute('aria-label',create.title);
    }
    const actions = $('#docLibraryActions');
    actions.classList.toggle('hidden',resource || !target);
    hub.querySelector('[data-filter=resource]').hidden = !!selected?.remote || !target;
    if (grid.querySelector('.project-title-edit') && !resource) return;
    images?.close();
    pages.replaceChildren();
    if (resource) return;
    const options = {query:search.value,sort:sort.value,storage:filter.value,project,type};
    const token = JSON.stringify(options);
    if (token !== lastQuery) { page = 0; lastQuery = token; }
    const rendered = browse(rows,options);
    const total = Math.ceil(rendered.length/pageSize);
    page = Math.max(0,Math.min(page,total-1));
    const navigate = step => {
      page += step;
      host.render();
      grid.scrollIntoView({block:'start'});
      grid.querySelector('.project-thumb')?.focus({preventScroll:true});
    };
    if (total > 1) {
      const prev = button('back','Назад',() => navigate(-1)), next = button('right','Далее',() => navigate(1));
      prev.disabled = !page;
      next.disabled = page === total-1;
      pages.append(prev,node('span',page+1+' / '+total+' · '+number(rendered.length)),next);
    }
    images = ctx && visibleThumbnails($('#homeMain'),ctx.library);
    const fragment = document.createDocumentFragment();
    for (const row of rendered.slice(page*pageSize,(page+1)*pageSize)) {
      const card = node('article',null,'project-card ws-card');
      card.dataset.storage = row.status;
      if (row.local) card.dataset.docid = row.docId;
      const frame = node('div',null,'project-thumb');
      frame.tabIndex = 0;
      frame.setAttribute('role','button');
      frame.setAttribute('aria-label','Открыть '+row.title+' · '+labels[row.status]);
      frame.dataset.projectact = 'open';
      if (row.local) host.localCover(row.local,frame,mode === 'list' ? 120 : 260);
      else {
        frame.append(preview(row.remote,images));
        frame.onclick = () => open(row);
      }
      if (row.slideCount > 1) {
        const series = node('span',null,'ws-series');
        series.innerHTML = icon('series');
        series.append(document.createTextNode(String(row.slideCount)));
        frame.append(series);
      }
      if (row.busy) frame.append(node('span',row.busy,'ws-busy'));
      const title = node('div',row.title,'project-title');
      title.title = row.title;
      if (row.local) title.dataset.rename = 'doc';
      const meta = node('div',null,'project-meta');
      const date = when(row.updatedAt);
      meta.title = 'Создан '+when(row.createdAt)+' · Изменён '+date;
      const label = row.status === 'error' ? 'Проверить' : row.status === 'pending' ? 'Ожидает' :
        row.status === 'outdated' ? 'Обновить' : row.status === 'cloud' ? 'В облаке' : row.status === 'pinned' ? 'Офлайн' : date.split(',')[0];
      const badge = node('span',null,'ws-status ws-'+row.status);
      badge.innerHTML = icon(symbols[row.status]);
      badge.append(document.createTextNode(label));
      badge.title = row.failure || labels[row.status];
      badge.setAttribute('aria-label',badge.title);
      const more = button('more','Действия · '+row.title,() => details(row,more,card),'ws-more');
      more.setAttribute('aria-haspopup','dialog');
      const projectName = projects.get(row.projectId)?.name;
      meta.append(badge,node('span',project ? row.width+' × '+row.height : projectName,'ws-project'));
      card.append(frame,title,meta,more);
      card.oncontextmenu = e => { e.preventDefault(); details(row,more,card); };
      fragment.append(card);
    }
    if (!rendered.length) {
      const empty = node('div',null,'empty-state');
      empty.append(node('strong',ctx?.loading ? 'Загружаем список…' : 'Здесь пока нет документов'));
      if (search.value || filter.value !== 'all') empty.append(button('refresh','Сбросить фильтры',() => {
        search.value = ''; filter.value = 'all'; host.filter('all');
      }));
      else if (!ctx?.loading) empty.append(node('p',target ? 'Нажми «+», чтобы создать документ.' : 'Создай первый проект.'));
      fragment.append(empty);
    }
    grid.replaceChildren(fragment);
  }
  document.addEventListener('karto-screen-change',() => {
    if (host.home()) operation?.abort();
  });
  host.storage = Object.assign(sync,{render});
  document.addEventListener('karto-workspace-ready',() => host.filter('all'),{once:true});
  return sync;
}
