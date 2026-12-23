import { installWorkspace } from './workspace-ui.mjs';
import { formatRemainingAccess } from './session.mjs';
import { installDriveEditor } from './editor-session.mjs';
import { modal } from '../../backup/dialog.mjs';
import { nativeFilename, PACKAGE_MIME } from '../package.mjs';
import { createCloudLibrary } from './library.mjs';
import { gallery } from './library-gallery.mjs';
import { workspace, node, icon, choice, when, kind, problem, unavailable, label, distinguish, number } from './library-view.mjs';
import { advice, copyReport, showReport } from './library-feedback.mjs';

export function installLibrary({ manager, host, manage, download, refreshUi = () => {} }) {
  const opener = node('button','Перенести документы','btn btn-outline');
  opener.insertAdjacentHTML('afterbegin',icon('cloud'));
  opener.id = 'cloudLibraryOpen';
  opener.type = 'button';
  const dialog = node('dialog');
  dialog.id = 'cloudLibrary';
  dialog.setAttribute('aria-labelledby','cloudHeading');
  dialog.innerHTML = workspace;
  document.body.append(dialog);
  const shell = modal(dialog,{opener,close:() => task?.batch ? task.abort() : dialog.close()});
  const ui = id => dialog.querySelector('#cloud'+id);
  const root = dialog.querySelector('.backup-content');
  const progress = dialog.querySelector('progress');
  const panel = ui('Panel').querySelector('div');
  const reports = new Map();
  let context, task, accountId, pickerKey, screen, previous, localProject, fromDevice;
  manager.addHandoverGuard?.(id => (context?.account.id === id && task) ? 'Выполняется операция переноса документов Google Drive.' : null);
  const docs = gallery({ui,root,host,inspect,upload:() => switchMode(true),clearNotice:() => {
    if (!task) message('');
  }});
  const editor = installDriveEditor({manager,host,manage,
    onTransferChange: () => {
      refreshUi();
      controls();
      if (host.home?.()) host.render?.();
      else host.refreshStatus?.();
    },
    back(id,project) {
      shell.open(opener);
      if (dialog.open) bind(id,project);
    },
    refresh(id,projectId) {
      if (sync.context?.accountId === id) void sync.refresh(false);
      if (context?.account.id === id && context.project?.projectId === projectId && screen === 'Current') {
        if (task) task.rescan = true;
        else refresh();
      }
    },
  });
  const sync = installWorkspace({manager,host,manage,editor,opener});
  function message(text,error = false) {
    ui('Feedback').hidden = !text;
    ui('Feedback').classList.toggle('cl-error',error);
    ui('Message').textContent = text;
  }
  function show(name) {
    screen = name;
    for (const id of ['Accounts','Projects','New','Current','Panel']) ui(id).hidden = name !== id;
    ui('Global').hidden = !['Projects','Current'].includes(name);
    ui('Session').hidden = !context || name === 'New';
    ui('Picked').hidden = true;
    root.scrollTop = 0;
    message('');
    controls();
    ui(name).querySelector('h3')?.focus({preventScroll:true});
  }
  function reset() {
    context?.controller.abort();
    task?.abort();
    docs.close();
    context = task = previous = localProject = null;
    panel.replaceChildren();
    ui('Projects').querySelector('.cl-options').replaceChildren();
    ui('Projects').querySelector('input').oninput = null;
    ui('Accounts').querySelector('.cl-options').replaceChildren();
    ui('Account').querySelector('span').textContent = '';
    ui('Account').removeAttribute('aria-label');
    ui('Account').removeAttribute('title');
    ui('Latest').textContent = '';
    ui('Tools').classList.remove('cl-expanded');
    ui('Options').setAttribute('aria-expanded',false);
    ui('Project').textContent = ui('Fresh').textContent = '';
    ui('Name').value = '';
    ui('Session').replaceChildren();
    ui('Session').hidden = progress.hidden = true;
    showReport(ui,null);
    message('');
  }
  dialog.addEventListener('close',reset);
  opener.onclick = open;
  function open() {
    shell.open(opener);
    if (!dialog.open) return;
    const all = manager.list();
    const connected = all.filter(a => a.session.view().status === 'connected');
    const chosen = sync.context?.account || manager.get(accountId) || (connected.length === 1 ? connected[0] : all.length === 1 && all[0]);
    if (chosen) bind(chosen.id);
    else accounts();
  }
  const key = () => JSON.stringify([manager.view().clientId,manager.list().map(a => a.id)]);
  function accountName(a) {
    const same = manager.list().filter(b => b.name === a.name);
    return (a.name || 'Google-аккаунт')+(same.length > 1 ? ' · '+(same.indexOf(a)+1) : '');
  }
  function accounts() {
    reset();
    pickerKey = key();
    const all = manager.list(), page = ui('Accounts');
    page.querySelector('h3').textContent = all.length ? 'Выбери Google-аккаунт' : 'Твои проекты в Google Drive';
    page.querySelector('p').textContent = all.length ? 'Выбери аккаунт для переноса документов.' :
      'Открывай документы из облака в редакторе. Правки сохраняются на устройстве и отправляются в Drive. Копии не синхронизируются с оригиналами.';
    page.querySelector('.cl-options').replaceChildren(...all.map(a =>
      choice('user',accountName(a),a.session.view().status === 'connected' ? 'Подключён' : 'Сохранённые документы · требуется вход',() => bind(a.id))));
    ui('Manage').textContent = all.length ? 'Управление аккаунтами' : 'Подключить Google Drive';
    show('Accounts');
    if (!navigator.onLine) message('Нет интернета. Подключись к сети для входа в Google Drive.');
  }
  ui('Manage').onclick = () => {
    const before = manager.list().filter(a => a.session.view().status === 'connected');
    dialog.addEventListener('close',() => manage(opener,() => {
      const added = manager.list().find(a => !before.includes(a) && a.session.view().status === 'connected');
      if (added) accountId = added.id;
      open();
    }),{once:true});
    dialog.close();
  };
  ui('Account').onclick = accounts;
  function changed() {
    editor.changed();
    sync.changed();
    if (!dialog.open) return;
    if (pickerKey !== key() || (context && manager.get(accountId) !== context.account)) { accounts(); return; }
    if (!context) return;
    const session = context.library.connected() ? context.account.session : null;
    const restored = session && session !== context.session;
    context.session = session;
    controls();
    if (restored && ['Projects','Current'].includes(screen)) {
      if (!task) refresh();
      else if (task.reading) task.rescan = true;
    }
  }
  function warning() {
    const p = context.project;
    if (p.missingRemote) return 'Проект не найден в Google Drive. Проверь корзину или выбери другой проект.';
    if (p.ambiguous) return 'Найдено несколько папок проекта. Проверь дубликаты в Drive или выбери другой проект.';
    if (!['cards-dir','templates-dir','thumbs-dir'].every(k => p.dirs[k]))
      return 'В проекте не хватает папок. Восстанови их в Drive или выбери другой проект.';
    if (context.invalid) return 'Каталог обновлён не полностью. Повреждённых записей — '+context.invalid+'. Проверь файлы в Drive и обнови список перед отправкой.';
    return '';
  }
  function controls() {
    const online = context?.library.connected();
    const busy = !!task, writing = busy && !task.reading;
    dialog.querySelector('[data-backup-close]').disabled = !!task?.batch;
    ui('Stop').hidden = !busy;
    ui('Dismiss').hidden = busy;
    ui('Feedback').classList.toggle('cl-working',busy);
    ui('Create').disabled = ui('Refresh').disabled = busy || !online;
    ui('Account').disabled = ui('Back').disabled = writing;
    ui('New').querySelectorAll('button,input').forEach(b => b.disabled = busy);
    ui('Panel').querySelectorAll('button').forEach(b => b.disabled = busy);
    ui('From').disabled = busy;
    ui('Upload').disabled = ui('Browse').disabled = writing || (busy && !context.ready);
    if (!context) return;
    const sessionView = context.account.session.view();
    const status = sessionView.status;
    const expiringSoon = !!(online && sessionView.expiringSoon);
    const remText = formatRemainingAccess(sessionView.remainingMs);
    const session = ui('Session');
    session.hidden = (online && !expiringSoon) || screen === 'New';
    ui('Account').classList.toggle('cl-online',online);
    const {authorization,targetId,authNotice} = manager.view();
    const blocked = !!manager.handoverBlocked?.(accountId);
    const authActivationLost = !!(targetId === accountId && authorization?.activationLost);
    if (!online) {
      session.textContent = (!navigator.onLine || status === 'offline' ? 'Нет интернета.' :
        status === 'expired' ? 'Срок доступа истёк.' : 'Требуется вход в Google Drive.')+
        ' Доступны только сохранённые данные. ';
      const reconnect = node('button', authActivationLost ? 'Открыть окно Google' : 'Подключить Google Drive');
      if (targetId === accountId && authorization) session.textContent = authorization.message+' ';
      else if (authNotice) session.textContent += authNotice + ' ';
      reconnect.onclick = () => void manager.reconnect(accountId).catch(error => message(error.message,true));
      reconnect.disabled = writing || !navigator.onLine || !!authorization?.busy || !!context.account.operation || blocked;
      session.append(reconnect);
    } else if (expiringSoon) {
      session.textContent = (authActivationLost ? authorization.message : authNotice || ('Срок доступа Google Drive истечёт через '+remText+'.'))+' ';
      const reconnect = node('button', authActivationLost ? 'Открыть окно Google' : 'Обновить доступ');
      reconnect.onclick = () => void manager.reconnect(accountId).catch(error => message(error.message,true));
      reconnect.disabled = writing || !navigator.onLine || !!authorization?.busy || !!context.account.operation || blocked;
      session.append(reconnect);
    }
    if (!context.project) return;
    ui('Fresh').textContent = (context.fresh && online ? 'Google Drive · обновлено' : 'Сохранённый каталог')+
      (context.scannedAt ? ' · '+when(context.scannedAt) : '');
    const issue = warning();
    ui('Warning').textContent = issue;
    ui('Warning').hidden = !issue;
    ui('Picked').querySelector('small').textContent = !online ? 'Для отправки подключи Google Drive' :
      issue ? 'Отправка недоступна. Проверь предупреждение вверху.' : 'В облако · '+projectName(context.project);
    docs.controls(writing || (busy && !fromDevice),issue || !online || busy);
  }
  ui('Stop').onclick = () => task?.abort();
  ui('Dismiss').onclick = () => message('');
  async function run(label,action,{reading = false,failure = '',batch = false} = {}) {
    if (task || !context) return;
    const ctx = context;
    const controller = task = new AbortController();
    controller.reading = reading;
    controller.batch = batch;
    controls();
    message(label);
    try {
      await action(ctx,controller.signal);
    } catch (error) {
      if (context !== ctx) return;
      if (reading) {
        ctx.fresh = false;
        if (ctx.project && !ctx.ready) displayCatalog([],false);
      }
      message(controller.signal.aborted ? 'Операция остановлена. Обнови список перед повтором.' :
        failure+advice(error),true);
    } finally {
      if (context === ctx) {
        ui('Latest').textContent = '';
        task = null;
        progress.hidden = true;
        controls();
        if (controller.rescan) refresh();
      }
    }
  }

  function bind(id,project = null) {
    reset();
    accountId = id;
    pickerKey = key();
    const account = manager.get(id), clientId = manager.view().clientId;
    if (!account || !clientId) { accounts(); return; }
    const controller = new AbortController();
    try {
      const library = createCloudLibrary({db:host.db(),manager,accountId,signal:controller.signal,
        limits:host.limits(),verifyImage:host.verifyImage});
      context = {controller,account,library,project,session:library.connected() ? account.session : null,key:JSON.stringify([clientId,id,project?.projectId])};
    } catch { accounts(); message('Хранилище недоступно. Закрой другие вкладки «Карточной» и перезагрузи страницу.',true); return; }
    const name = accountName(account);
    ui('Account').querySelector('span').textContent = name;
    ui('Account').title = 'Сменить аккаунт · '+name;
    ui('Account').setAttribute('aria-label','Сменить Google-аккаунт, сейчас '+name);
    ui('Create').classList.toggle('cl-primary',!project);
    if (project) {
      ui('Project').textContent = projectName(project);
      context.originals = host.originals();
      show('Current');
      const local = localProjects();
      chooseSource(local.find(p => p.id === host.current()) || local[0]);
      showReport(ui,reports.get(context.key));
      switchMode(false);
      ui('Tools').hidden = ui('Count').parentElement.hidden = ui('Next').parentElement.hidden = true;
    } else {
      ui('Projects').querySelector('input').value = '';
      show('Projects');
    }
    refresh(true);
  }
  const projectName = p => (p.name === p.projectId ? 'Без названия' : p.name)+(p.position ? ' · '+p.position : '');
  const localProjects = () => distinguish(host.projects(),'name');
  function projects(list) {
    const search = ui('Projects').querySelector('input'), box = ui('Projects').querySelector('.cl-options');
    search.hidden = list.length < 6;
    if (search.hidden) search.value = '';
    const entries = distinguish(list,'name');
    search.oninput = () => {
      const needle = search.value.toLowerCase().trim();
      box.replaceChildren();
      for (const p of entries) {
        if (!p.name.toLowerCase().includes(needle)) continue;
        const title = projectName(p);
        const caption = p.ambiguous ? 'Дубликат папки' : p.missingRemote ? 'Нет в Drive' : 'Открыть проект';
        box.append(choice('folder',title,caption,() => bind(accountId,p)));
      }
      if (!box.childElementCount) {
        const blank = node('div',null,'cl-intro');
        blank.innerHTML = icon('folder');
        blank.append(node('h4',list.length ? 'Ничего не найдено' : context.fresh ? 'Пока нет облачных проектов' : 'Нет сохранённых проектов'),
          node('p',list.length ? 'Попробуй другое название.' : context.fresh ?
            'Нажми «Новый проект», чтобы добавить документы с устройства.' : 'Подключи Google Drive и обнови список.'));
        box.append(blank);
      }
    };
    search.oninput();
  }
  function displayCatalog(entries,fresh,invalid = 0) {
    Object.assign(context,{ready:true,fresh,invalid,scannedAt:fresh ? Date.now() : entries[0]?.scannedAt});
    docs.catalog(context,entries);
    controls();
  }
  async function scan(ctx,signal) {
    const {rows,invalid} = await ctx.library.listDocuments(ctx.project.projectId,signal);
    signal.throwIfAborted();
    displayCatalog(rows,true,invalid);
  }
  function refresh(initial = false) {
    return run('Обновляем каталог…',async (ctx,signal) => {
      const {library,project} = ctx;
      if (initial) {
        const cached = project ? await library.readCatalog(project.projectId) : await library.cachedProjects();
        signal.throwIfAborted();
        if (cached.length || !library.connected()) {
          if (project) displayCatalog(cached,false);
          else projects(cached);
        }
      }
      if (!library.connected()) { message(''); return; }
      if (!project || !initial) {
        const list = await library.listProjects(signal);
        signal.throwIfAborted();
        if (!project) {
          ctx.fresh = true;
          projects(list);
        } else {
          ctx.project = distinguish(list,'name').find(p => p.projectId === project.projectId) || {...project,missingRemote:true};
          ui('Project').textContent = projectName(ctx.project);
        }
      }
      if (project) await scan(ctx,signal);
      message(initial || project ? '' : 'Список проектов обновлён');
    },{reading:true,failure:'Не удалось обновить весь каталог. '});
  }
  ui('Refresh').onclick = () => refresh();
  ui('Back').onclick = () => bind(accountId);
  ui('Create').onclick = () => { show('New'); ui('Name').focus(); };
  ui('CancelNew').onclick = () => { show(context.project ? 'Current' : 'Projects'); ui('Create').focus(); };
  ui('New').onsubmit = event => {
    event.preventDefault();
    const name = ui('Name').value.trim();
    if (!name) { message('Введи название проекта.',true); ui('Name').focus(); return; }
    run('Создаём проект…',async ({library},signal) => {
      const project = await library.createProject(name,signal);
      signal.throwIfAborted();
      bind(accountId,project);
    },{failure:'Проект не создан или не подтверждён. Для повтора используй то же название. '});
  };

  function chooseSource(project) {
    localProject = project;
    ui('From').querySelector('span').textContent = project ? projectName(project) : 'Нет проектов на устройстве';
    ui('From').setAttribute('aria-label','Выбрать проект на устройстве, сейчас '+ui('From').querySelector('span').textContent);
    docs.source(project?.id);
  }
  function switchMode(local) {
    fromDevice = local;
    ui('Summary').hidden = !local || !reports.has(context.key);
    docs.mode(local);
    if (!task) message('');
    controls();
  }
  ui('Upload').onclick = () => switchMode(true);
  ui('Browse').onclick = () => switchMode(false);
  function openPanel(source,title) {
    previous = {source,scroll:root.scrollTop};
    const heading = node('h3',title);
    heading.tabIndex = -1;
    panel.replaceChildren(heading);
    show('Panel');
  }
  function back() {
    if (previous.cover) previous.source.prepend(previous.cover);
    panel.replaceChildren();
    show('Current');
    root.scrollTop = previous.scroll;
    (previous.source === ui('Send') && ui('Picked').hidden ? ui('Project') : previous.source).focus({preventScroll:true});
    previous = null;
  }
  ui('Return').onclick = back;
  dialog.addEventListener('cancel',e => {
    if (screen !== 'Panel' && screen !== 'New') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!task) {
      if (screen === 'Panel') back();
      else ui('CancelNew').click();
    }
  },true);
  function localChoices(target,selected,action) {
    const list = localProjects(), options = node('div',null,'cl-options');
    if (list.length >= 6) {
      const search = node('input'), empty = node('p','Ничего не найдено. Попробуй другое название.');
      search.type = 'search';
      search.placeholder = 'Поиск проектов';
      search.setAttribute('aria-label','Поиск проектов на устройстве');
      empty.hidden = true;
      search.oninput = () => {
        const needle = search.value.toLowerCase().trim();
        for (const [i,b] of [...options.children].entries()) b.hidden = !list[i].name.toLowerCase().includes(needle);
        empty.hidden = !!options.querySelector('button:not([hidden])');
      };
      target.append(search,empty);
    }
    for (const p of list) {
      const current = p.id === selected;
      const b = choice('folder',projectName(p),current ? 'Текущий проект' : 'На устройстве',() => action(p));
      if (current) b.setAttribute('aria-current','true');
      options.append(b);
    }
    if (!list.length) options.append(node('p','Создай проект на главной странице «Карточной», затем вернись сюда.'));
    target.append(options);
  }
  ui('From').onclick = () => {
    openPanel(ui('From'),'Проекты на устройстве');
    if (docs.selection.size) panel.append(node('p','При смене проекта выбор документов сбросится.'));
    localChoices(panel,localProject?.id,p => {
      if (p.id !== localProject?.id) { chooseSource(p); docs.mode(true); previous.scroll = 0; }
      back();
    });
  };
  function inspect(row,source) {
    openPanel(source,label(row));
    // Move the observed preview, keeping its URL, pending job and four-worker queue.
    previous.cover = source.querySelector('.cl-preview');
    const layout = node('div',null,'cl-detail'), actions = node('div');
    layout.append(previous.cover,actions);
    panel.append(layout);
    const state = node('small',null,'cl-cached');
    actions.append(node('strong',kind(row)),node('small',row.width+' × '+row.height+' · '+Math.ceil(row.sourceSizeBytes/1024)+' КБ'),
      node('small','Создан '+when(row.createdAt)+' · Изменён '+when(row.updatedAt)),state);
    if (problem(row)) actions.append(node('p',problem(row),'cl-note'));
    if (!row.cached && !row.work?.dirty && unavailable(row)) {
      actions.append(node('p','Исходник недоступен. Проверь файлы в Drive и обнови каталог.'));
      return;
    }
    const save = choice('save','Скачать файл','Сохранить архив .kartodoc в загрузки.',() => use('save'));
    const copy = choice('copy','Создать копию на устройстве','Редактировать в «Карточной» без изменений в облаке.',destination);
    const edit = choice('cloud','Открыть в редакторе',row.work?.dirty ?
      'Продолжить с правками на устройстве' : 'Изменения вернутся в этот документ',() => {
      run('Открываем документ…',async (ctx,signal) => {
        await editor.open(row,ctx.project,signal);
        dialog.close();
      });
    });
    edit.classList.add('cl-primary');
    const offline = node('button'), evict = node('button','Освободить место');
    function cacheAction(remove) {
      run('Проверяем копию…',async (ctx,signal) => {
        const work = ctx.library.workingCopy(row.projectId,row.docId);
        if (remove) {
          await work.evict(row,signal);
          row.work = null;
          row.cached = false;
        } else {
          const pin = !row.work?.pinned;
          row.work = await work.pin(row,pin,signal);
          sync.scheduleCache();
          if (pin && row.work.base.revisionId === row.revisionId) row.cached = true;
        }
        cached();
        source.querySelector('.cl-cached')?.remove();
        if (state.textContent) source.querySelector('.cl-info').append(node('small',state.textContent,'cl-cached'));
        message(remove ? 'Копия удалена с устройства. Документ остался в Drive.' :
          row.work.pinned ? 'Файл проверен и сохранён офлайн. Доступен без интернета.' : 'Копия доступна до очистки кэша.');
      });
    }
    offline.onclick = () => cacheAction(false);
    evict.onclick = () => cacheAction(true);
    const choices = node('div');
    if (row.work?.linked) {
      choices.append(save,copy);
      actions.append(node('p','Этот документ связан с оригиналом на устройстве. Для редактирования открой его в разделе «Проекты».'));
    } else choices.append(edit,save,copy,offline,evict);
    if (row.work?.dirty) {
      save.querySelector('small').textContent = 'Версия из Drive. Свои правки скачай в редакторе.';
      copy.querySelector('small').textContent = 'Независимая копия версии из Drive.';
    }
    const target = node('div');
    actions.append(choices,target);
    function cached() {
      state.textContent = row.work?.pinned ? 'Сохранён офлайн · Доступен без интернета' :
        row.cached ? 'Доступен без интернета · временный кэш' : '';
      offline.textContent = row.work?.pinned ? 'Разрешить автоматическую очистку' : 'Хранить на устройстве';
      if (!row.work?.pinned && !row.cached) offline.append(node('small','Сохранить для работы без интернета'));
      evict.hidden = !row.cached || !!row.work?.pinned || !!row.work?.dirty || !!row.work?.conflict || !!problem(row);
      offline.hidden = !!problem(row) && !row.work?.pinned;
    }
    cached();
    function destination() {
      choices.hidden = true;
      const cancel = node('button','Назад к действиям');
      cancel.onclick = () => { target.replaceChildren(); choices.hidden = false; copy.focus(); };
      const title = node('h4','В какой проект добавить копию?');
      title.tabIndex = -1;
      target.append(title,cancel);
      localChoices(target,host.current(),p => {
        const confirm = node('button','Создать копию','cl-primary');
        confirm.onclick = () => use('copy',p);
        target.replaceChildren(node('h4','Добавить в «'+projectName(p)+'»?'),
          node('p','Копия будет независимой. Документы в проекте останутся без изменений.'),cancel,confirm);
        confirm.focus();
      });
      title.focus();
    }
    function use(action,p) {
      run(action === 'copy' ? 'Готовим независимую копию…' : 'Получаем и проверяем файл…',async (ctx,signal) => {
        const decoded = await ctx.library.source(row.projectId,row.docId,row.revisionId,{cancel:signal});
        sync.scheduleCache();
        signal.throwIfAborted();
        if (!row.cached) {
          row.cached = true;
          cached();
          source.querySelector('.cl-info').append(node('small','Доступен без интернета','cl-cached'));
        }
        if (action === 'save') {
          download(new Blob([decoded.bytes],{type:PACKAGE_MIME}),nativeFilename(decoded.manifest.title));
          message('Файл проверен и передан браузеру. Проверь загрузки.');
        } else if (action === 'copy') {
          const success = await host.copy(host.storage.decorate(decoded,row),p.id,signal);
          signal.throwIfAborted();
          if (success) dialog.close();
          else message('Заверши текущую операцию в редакторе и повтори.',true);
        }
      },{failure:action === 'copy' ? 'Не удалось создать копию. ' : 'Не удалось скачать файл. '});
    }
  }

  ui('SaveReport').onclick = () => {
    const report = reports.get(context.key);
    download(new Blob([report.text()],{type:'text/plain;charset=utf-8'}),'КАРТОЧНАЯ — копирование.txt');
  };
  function copyToDevice() {
    openPanel(ui('Send'),'Создать копии на устройстве');
    const box = node('div',null,'cl-batch');
    panel.append(box);
    const total = docs.cloud.size;
    const count = node('strong','Выбрано '+number(docs.cloud.size));
    const note = node('p','Копии независимы. Изменения останутся на устройстве. Документы с тем же названием сохранятся.');
    function choose() {
      const title = node('h4','В какой проект добавить копии?');
      title.tabIndex = -1;
      box.replaceChildren(count,note,title);
      localChoices(box,null,confirm);
      title.focus();
    }
    function confirm(project) {
      const change = node('button','Изменить проект');
      change.onclick = choose;
      const line = node('div',null,'cl-line');
      line.append(node('strong',projectName(project)),change);
      const start = node('button','Создать копии','cl-primary');
      start.onclick = () => execute(project);
      box.replaceChildren(count,note,node('small','Проект на устройстве'),line,start);
      start.focus();
    }
    choose();

    function execute(project) {
      if (!project || !docs.cloud.size || task) return;
      const items = [...docs.cloud];
      const meter = node('progress'), status = node('strong'), current = node('p');
      meter.max = items.length;
      meter.setAttribute('aria-label','Создание копий');
      status.setAttribute('role','status');
      box.replaceChildren(node('h4',projectName(project)),meter,status,current);
      root.scrollTop = 0;
      run('Создаём независимые копии…',async (ctx,signal) => {
        const failed = [], warnings = [];
        let done = 0, saved = 0, reason = '';
        for (const row of items) {
          if (signal.aborted) break;
          if (!row.cached && !ctx.library.connected()) {
            failed.push(label(row)+' — подключи Google Drive, чтобы получить файл.');
            done++;
            continue;
          }
          meter.value = done;
          status.textContent = 'Готово '+done+' из '+items.length+' · Создано '+saved;
          current.textContent = 'Получаем файл · '+label(row);
          let committed = false;
          try {
            const decoded = await ctx.library.source(row.projectId,row.docId,row.revisionId,{cancel:signal});
            sync.scheduleCache();
            signal.throwIfAborted();
            row.cached = true;
            current.textContent = 'Добавляем в проект · '+label(row);
            const ok = await host.copy(host.storage.decorate(decoded,row),project.id,signal,notes => {
              // The transaction has committed. Even a later UI error must never retry this row.
              committed = true;
              docs.cloud.delete(row);
              saved++;
              if (notes.length) warnings.push(label(row)+' — проверь оформление после импорта.');
            });
            if (!ok) { reason = 'Заверши текущую операцию в редакторе и повтори.'; break; }
          } catch (error) {
            if (committed) { reason = 'Копия сохранена. Перезагрузи страницу для обновления проекта.'; break; }
            if (signal.aborted) break;
            failed.push(label(row)+' — '+advice(error));
            if (error.name === 'QuotaExceededError' || /проект недоступен/i.test(error.message)) {
              reason = error.name === 'QuotaExceededError' ? advice(error) : 'Проект недоступен. Выбери другой проект.';
              break;
            }
          }
          done++;
        }
        if (context !== ctx) return;
        if (saved) {
          host.finishCopies();
          docs.refreshLocal(localProject?.id);
        }
        docs.render();
        const left = items.length-saved-failed.length;
        const stopped = !!reason || left > 0;
        const result = node('h4',stopped ? 'Создание копий остановлено' : 'Создание копий завершено');
        result.tabIndex = -1;
        result.setAttribute('role','status');
        box.replaceChildren(result,node('p','Проект на устройстве · '+projectName(project)),
          node('strong','Создано '+saved+' из '+items.length+' · Не удалось '+failed.length+(left ? ' · Не обработано '+left : '')));
        if (reason) box.append(node('p',reason,'cl-note'));
        if (total !== items.length) box.append(node('p','Всего создано '+(total-docs.cloud.size)+' из '+total));
        if (docs.cloud.size) {
          const retry = node('button',left ? 'Повторить оставшиеся' : 'Повторить неудачные','cl-primary');
          retry.onclick = () => execute(project);
          box.append(retry,node('small','Уже созданные копии останутся без изменений.'));
        }
        const returnButton = node('button','Вернуться в каталог',docs.cloud.size ? '' : 'cl-primary');
        returnButton.onclick = back;
        box.append(returnButton);
        if (failed.length || warnings.length) {
          const list = node('ul');
          for (const text of [...failed,...warnings]) list.append(node('li',text,'cl-note'));
          box.append(list);
        }
        message('');
        result.focus();
      },{batch:true});
    }
  }

  ui('Send').onclick = () => fromDevice ? run('Проверяем каталог…',async (ctx,signal) => {
    const items = [...docs.selection], id = ctx.project.projectId;
    const report = copyReport(projectName(localProject)+' → '+projectName(ctx.project),items);
    reports.set(ctx.key,report);
    showReport(ui,null);
    progress.hidden = false;
    progress.max = items.length;
    progress.value = 0;
    const update = () => {
      if (context !== ctx) return;
      const n = report.results.size;
      progress.value = n;
      message('Обработано '+n+' из '+items.length+(items[n] ? ' · '+label(items[n]) : ' · Завершаем…'));
    };
    update();
    let error;
    try {
      await ctx.library.copy(id,items,host.pack,(item,result) => {
        report.record(item,result);
        if (context === ctx) ui('Latest').textContent = label(item)+' · '+report.results.get(item.id).label;
        update();
      },signal);
    } catch (e) { error = e; }
    report.finish(signal.aborted ? 'Обнови список перед повтором.' : error ? advice(error) :
      report.results.size < items.length ? 'Проверь подключение и свободное место.' : '',error);
    if (context !== ctx) return;
    for (const result of report.results.values()) {
      if (result.saved || result.skipped) docs.selection.delete(result.item);
    }
    ui('Latest').textContent = '';
    docs.render();
    showReport(ui,report);
    ui('Summary').scrollIntoView({block:'center'});
    ui('Summary').querySelector('summary').focus({preventScroll:true});
    progress.hidden = true;
    message('');
    ctx.fresh = false;
    if (!signal.aborted && !error && ctx.library.connected()) {
      message('Обновляем каталог…');
      await scan(ctx,signal);
      message('');
    }
  },{failure:'Не удалось обновить каталог после копирования. '}) : copyToDevice();
  return {changed};
}
