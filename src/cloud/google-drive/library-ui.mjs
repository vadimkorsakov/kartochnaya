import { modal } from '../../backup/dialog.mjs';
import { nativeFilename, PACKAGE_MIME } from '../package.mjs';
import { createCloudLibrary } from './library.mjs';
import { visibleThumbnails } from './visible-thumbnails.mjs';

const element = (tag,text) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
};
const button = (text,action) => {
  const node = element('button',text);
  node.type = 'button';
  node.className = 'btn btn-outline';
  node.onclick = action;
  return node;
};
const kind = (type,count) => (type === 'template' ? 'Шаблон' : 'Карточка') + (count > 1 ? ' · серия × ' + count : '');
const date = new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short'});
const pageSize = 24;

export function installLibrary({ manager, host, manage, download }) {
  const opener = button('☁ Облачные проекты',open);
  opener.id = 'cloudLibraryOpen';
  document.querySelector('#createProjectBtn').before(opener);
  document.querySelector('#homeWorkspacePane .project-hub-title .eyebrow').textContent = 'ЛОКАЛЬНЫЙ ПРОЕКТ';
  const dialog = element('dialog');
  dialog.id = 'cloudLibrary';
  dialog.setAttribute('aria-labelledby','cloudHeading');
  dialog.innerHTML = `
    <header class="backup-header"><h2 id="cloudHeading">Облачные проекты · Google Drive</h2>
      <button type="button" class="backup-close" data-backup-close aria-label="Закрыть">×</button></header>
    <div class="backup-content">
      <div class="cloud-line"><select id="cloudAccount" aria-label="Google-аккаунт"></select>
        <button id="cloudManage" class="btn btn-outline">Подключение и аккаунты</button></div>
      <p class="muted" id="cloudSession"></p>
      <div id="cloudProjects" hidden>
        <div class="cloud-line"><select id="cloudProject" aria-label="Облачный проект"></select>
          <button id="cloudRefresh" class="btn btn-outline">Обновить список</button>
          <button id="cloudCreate" class="btn btn-primary">+ Облачный проект</button></div>
        <section id="cloudCurrent" hidden>
          <p id="cloudFresh"></p>
          <details id="cloudUpload">
            <summary>Скопировать с устройства в выбранный облачный проект</summary>
            <p>Будут отправлены только выбранные документы со всеми холстами. Повтор пропускает ранее отправленные документы. Синхронизации нет.</p>
            <label>Локальный проект<select id="cloudFrom"></select></label>
            <div class="backup-toolbar"><button class="btn btn-outline" id="cloudAll">Выбрать все</button>
              <button class="btn btn-outline" id="cloudNone">Снять выбор</button></div>
            <div id="cloudChoices"></div>
            <button class="btn btn-primary" id="cloudSend"></button>
          </details>
          <pre id="cloudReport" role="log"></pre>
          <button class="btn btn-outline" id="cloudSaveReport">Сохранить отчёт</button>
          <div class="cloud-line"><input id="cloudQuery" type="search" placeholder="Поиск по названию" aria-label="Поиск по названию">
            <select id="cloudType" aria-label="Тип документа"><option value="">Все типы</option><option value="card">Карточки</option><option value="template">Шаблоны</option></select>
            <select id="cloudSort" aria-label="Сортировка"><option value="updatedAt">Изменены недавно</option><option value="createdAt">Созданы недавно</option></select>
            <button class="btn btn-outline" id="cloudView">Список</button></div>
          <details id="cloudDestination"><summary>Локальные копии · выбор проекта</summary>
            <p>Копия редактируется независимо. Изменения не попадут на Google Drive.</p>
            <label>Проект на устройстве<select id="cloudTo"></select></label></details>
          <div id="cloudRows"></div>
          <div class="backup-pagination"><button id="cloudPrev" class="btn btn-outline" aria-label="Назад">‹</button>
            <span id="cloudCount"></span><button id="cloudNext" class="btn btn-outline" aria-label="Далее">›</button></div>
        </section>
      </div>
    </div>
    <footer class="backup-actions"><button class="btn btn-outline" id="cloudStop" hidden>Отменить</button></footer>
    <p class="backup-status" id="cloudMessage" role="status"></p>`;
  document.body.append(dialog);
  const shell = modal(dialog,{opener});
  const ui = id => dialog.querySelector('#cloud'+id);
  const message = value => { ui('Message').textContent = value; };
  const root = dialog.querySelector('.backup-content');
  const reports = new Map();
  let context, task, images, rows = [], page = 0, selection = [], pickerKey;
  ui('SaveReport').onclick = () => {
    download(new Blob([ui('Report').textContent],{type:'text/plain;charset=utf-8'}),'КАРТОЧНАЯ — копирование.txt');
  };
  function reset() {
    context?.controller.abort();
    task?.abort();
    images?.close();
    context = task = images = null;
    rows = [];
    selection = [];
    ui('Choices').replaceChildren();
    ui('Prev').disabled = ui('Next').disabled = true;
    ui('Rows').replaceChildren();
    ui('Report').textContent = '';
    ui('Project').replaceChildren();
    ui('Current').hidden = ui('Stop').hidden = true;
    ui('Count').textContent = ui('Fresh').textContent = '';
    message('');
  }
  dialog.addEventListener('close',reset);
  ui('Manage').onclick = () => {
    dialog.addEventListener('close',() => manage(opener,open),{once:true});
    dialog.close();
  };
  function open() {
    shell.open();
    const local = host.projects();
    for (const id of ['From','To']) {
      ui(id).replaceChildren(...local.map(p => new Option(p.name,p.id)));
      ui(id).value = host.current();
    }
    accounts();
  }
  function accounts() {
    const previous = ui('Account').value;
    const all = manager.list();
    ui('Account').replaceChildren(...all.map(a => new Option((a.name || 'Google')+' · '+a.id,a.id)));
    if (manager.get(previous)) ui('Account').value = previous;
    else if (all.length > 1 || previous) {
      ui('Account').prepend(new Option('Выбери Google-аккаунт',''));
      ui('Account').value = '';
    }
    ui('Account').hidden = !all.length;
    ui('Upload').hidden = !host.projects().length;
    bind();
  }
  function bind(projectId = '', refresh = false) {
    reset();
    const accountId = ui('Account').value;
    const account = manager.get(accountId), clientId = manager.view().clientId;
    pickerKey = JSON.stringify([clientId,manager.list().map(a => a.id)]);
    ui('Projects').hidden = true;
    ui('Session').textContent = !account ? 'Выбери или подключи Google-аккаунт.' : account.session.view().message;
    if (!account || !clientId) return;
    const controller = new AbortController();
    try {
      const library = createCloudLibrary({db:host.db(),manager,accountId,signal:controller.signal,
        limits:host.limits(),verifyImage:host.verifyImage});
      context = {controller,library,projectId,key:JSON.stringify([clientId,accountId,projectId])};
    } catch (error) { message(error.message); return; }
    ui('Projects').hidden = false;
    ui('Project').replaceChildren(new Option('Выбери облачный проект',''));
    ui('Report').textContent = reports.get(context.key) || '';
    ui('Upload').open = false;
    ui('Query').value = ui('Type').value = '';
    run('Читаем список проектов…',async (ctx,signal) => {
      const { library } = ctx;
      const show = projects => {
        signal.throwIfAborted();
        const select = ui('Project');
        select.replaceChildren(new Option(projects.length ? 'Выбери облачный проект' : 'Нет облачных проектов',''));
        for (const p of projects) select.add(new Option(p.name+' · '+p.projectId.slice(0,8)+
          (p.missingRemote ? ' · на устройстве' : p.ambiguous ? ' · дубликат' : ''),p.projectId));
        select.value = projectId;
      };
      show(await library.cachedProjects());
      if (projectId) {
        const cached = await library.readCatalog(projectId);
        signal.throwIfAborted();
        ui('Current').hidden = false;
        if (cached.length || !library.connected()) catalog(cached,false);
      }
      if (library.connected()) {
        if (!projectId || refresh) show(await library.listProjects(signal));
        if (projectId) await scan(ctx,signal);
        else message('Список обновлён. Выбери или создай облачный проект.');
      } else message('Доступны сохранённые на устройстве данные. Для обновления подключи Google Drive.');
    });
  }
  ui('Account').onchange = () => bind();
  ui('Project').onchange = () => bind(ui('Project').value);
  ui('Refresh').onclick = () => bind(ui('Project').value,true);
  ui('Create').onclick = () => {
    const name = prompt('Название нового облачного проекта');
    if (name?.trim()) run('Создаём папки проекта…',async ({library},signal) => {
      const project = await library.createProject(name,signal);
      if (!signal.aborted) bind(project.projectId);
    });
  };
  function controls() {
    const online = context?.library.connected();
    ui('Stop').hidden = !task;
    for (const id of ['Create','Refresh','Send']) ui(id).disabled = !!task || !online;
    ui('Send').disabled ||= !selection.some(s => s.check.checked);
    for (const id of ['All','None','From']) ui(id).disabled = !!task;
    for (const s of selection) s.check.disabled = !!task;
    for (const b of ui('Rows').querySelectorAll('button')) b.disabled = !!task;
  }
  function changed() {
    if (!dialog.open) return;
    const key = JSON.stringify([manager.view().clientId,manager.list().map(a => a.id)]);
    if (pickerKey !== key) { accounts(); return; }
    const account = manager.get(ui('Account').value);
    if (!account) return;
    ui('Session').textContent = account.session.view().message;
    if (!context?.library.connected() && rows.length) ui('Fresh').textContent = 'Сохранённый каталог на устройстве';
    controls();
  }
  ui('Stop').onclick = () => task?.abort();
  async function run(label,action) {
    if (task || !context) return;
    const current = context;
    const controller = task = new AbortController();
    controls();
    message(label);
    try { await action(current,controller.signal); }
    catch (error) {
      if (context === current) message(error.name === 'QuotaExceededError' ?
        'Нет места в хранилище. Данные не удалены. Освободи место и повтори.' : error.message+' Повтори действие.');
    } finally {
      if (context === current) {
        if (controller.signal.aborted) message('Операция остановлена. Проверь отчёт и обнови список перед повтором.');
        task = null;
        controls();
      }
    }
  }

  function count() {
    const n = selection.filter(s => s.check.checked).length;
    ui('Send').textContent = 'Скопировать · ' + n + ' из ' + selection.length;
    controls();
  }
  function choices() {
    ui('Choices').replaceChildren();
    selection = host.documents(ui('From').value).map(item => {
      const label = element('label'), check = element('input');
      check.type = 'checkbox';
      check.onchange = count;
      label.append(check,element('span',kind(item.type,item.slideCount)+' · '+item.title));
      ui('Choices').append(label);
      return {item,check};
    });
    count();
  }
  ui('Upload').ontoggle = () => {
    if (ui('Upload').open && !selection.length) choices();
  };
  ui('From').onchange = choices;
  for (const name of ['All','None']) ui(name).onclick = () => {
    for (const s of selection) s.check.checked = name === 'All';
    count();
  };
  ui('Send').onclick = () => run('Проверяем каталог…',async (ctx,signal) => {
    const items = selection.filter(s => s.check.checked).map(s => s.item);
    const lines = [];
    const heading = ui('From').selectedOptions[0].text+' → '+ui('Project').selectedOptions[0].text;
    ui('Report').textContent = '';
    const report = (item,result) => {
      lines.push(item.title+' ['+item.id+'] · '+result);
      reports.set(ctx.key,heading+'\n'+lines.join('\n'));
      if (context === ctx) {
        ui('Report').textContent = reports.get(ctx.key);
        ui('Report').scrollTop = ui('Report').scrollHeight;
        message('Обработано ' + lines.length + ' из ' + items.length);
      }
    };
    await ctx.library.copy(ctx.projectId,items,host.pack,report,signal);
    signal.throwIfAborted();
    if (ctx.library.connected()) await scan(ctx,signal);
    else message('Подключение прервано. Проверь отчёт и обнови список перед повтором.');
  });

  async function scan(ctx,signal) {
    const result = await ctx.library.listDocuments(ctx.projectId,signal);
    signal.throwIfAborted();
    catalog(result.rows,true);
    message(result.invalid ? 'Повреждённых записей: '+result.invalid : 'Каталог обновлён. Исходники загружаются по выбору.');
  }
  function catalog(entries,fresh) {
    rows = entries;
    page = 0;
    ui('Fresh').textContent = (fresh ? 'Каталог обновлён' : 'Сохранённый каталог на устройстве') +
      (rows.length ? ' · '+date.format(rows[0].scannedAt) : '');
    render();
  }
  for (const name of ['Query','Type','Sort']) ui(name).oninput = () => { page = 0; render(); };
  ui('View').onclick = () => {
    ui('View').textContent = ui('Rows').classList.toggle('cloud-list') ? 'Сетка' : 'Список';
  };
  ui('Prev').onclick = () => { page--; render(); ui('Rows').scrollIntoView(); };
  ui('Next').onclick = () => { page++; render(); ui('Rows').scrollIntoView(); };
  function render() {
    images?.close();
    const grid = ui('Rows');
    grid.replaceChildren();
    if (!context) return;
    images = visibleThumbnails(root,context.library);
    const term = ui('Query').value.trim().toLowerCase(), type = ui('Type').value, order = ui('Sort').value;
    const matches = rows.filter(r => (!type || r.docType === type) && r.title.toLowerCase().includes(term));
    matches.sort((a,b) => b[order]-a[order]);
    const pages = Math.ceil(matches.length/pageSize);
    ui('Prev').disabled = page === 0;
    ui('Next').disabled = page+1 >= pages;
    ui('Count').textContent = matches.length ? (page+1)+' / '+pages+' · записей '+matches.length : '0';
    if (!matches.length) grid.append(element('p',rows.length ? 'Нет совпадений' : 'Нет документов в каталоге.'));
    for (const r of matches.slice(page*pageSize,(page+1)*pageSize)) {
      const card = element('article'), img = element('img'), info = element('div');
      img.alt = 'Без миниатюры';
      if (r.thumbFileId && !r.duplicate) images.add(img,r);
      info.append(element('strong',r.title+(r.titleTruncated ? '…' : '')),
        element('p',kind(r.docType,r.slideCount)+' · '+r.width+' × '+r.height+' · '+r.slideCount+' холст.'),
        element('p',(order === 'createdAt' ? 'Создан ' : 'Изменён ')+date.format(r[order])+' · '+Math.ceil(r.sourceSizeBytes/1024)+' КиБ'),
        element('p',(r.head ? 'Головная ревизия ' : 'Ревизия ')+r.revisionId));
      const problems = [r.conflict && 'Конфликт',r.missingParent && 'Нет родителя',r.cycle && 'Цикл',
        r.duplicate && 'Дубликат ревизии',r.deleted && 'Удалено',r.missingRemote && 'Нет в Drive'].filter(Boolean);
      if (problems.length) info.append(element('b',problems.join(' · ')));
      const state = element('p',r.cached ? 'Исходник на устройстве' : 'Нет на устройстве');
      if (r.cached) state.className = 'cloud-cached';
      info.append(state);
      const actions = element('div');
      if (r.cached) actions.append(button('Скачать .kartodoc',() => use(r,'save')),
        button('Создать локальную копию',() => use(r,'copy')));
      else if (!r.deleted && !r.missingRemote && !r.duplicate) actions.append(button('Загрузить исходник',() => use(r,'load')));
      info.append(actions);
      card.append(img,info);
      grid.append(card);
    }
    controls();
  }
  function use(row,action) {
    const to = ui('To'), projectId = to.value;
    if (action === 'copy') {
      if (!projectId) { message('Создай локальный проект на главной странице.'); return; }
      ui('Destination').open = true;
      if (!confirm('Создать независимую копию в проекте «'+to.selectedOptions[0].text+'»? Изменения не синхронизируются. Чтобы выбрать другой проект, нажми «Отмена».')) {
        to.focus();
        return;
      }
    }
    run('Проверяем исходник…',async ({library},signal) => {
      const decoded = await library.source(row.projectId,row.docId,row.revisionId,{cancel:signal});
      signal.throwIfAborted();
      row.cached = true;
      if (action === 'save') download(new Blob([decoded.bytes],{type:PACKAGE_MIME}),nativeFilename(decoded.manifest.title));
      if (action === 'copy') {
        if (await host.copy(decoded,projectId,signal)) dialog.close();
        else message('Дождись завершения текущей операции редактора.');
        return;
      }
      render();
      message('Проверено · исходник на устройстве.');
    });
  }
  return {changed};
}
