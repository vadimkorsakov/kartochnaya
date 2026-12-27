import { discardableUpload, unpublished } from './unified-model.mjs';
import { batchArchive, tooLarge } from './batch-export.mjs';
import { validTitle } from './document-titles.mjs';
import { advice } from './library-feedback.mjs';
import { node, icon } from './library-view.mjs';

const actions = {
  upload:'Сохранить в облаке', pin:'Сохранить на устройстве', unpin:'Разрешить автоматическую очистку',
  detach:'Удалить из облака', device:'Удалить с устройства', delete:'Удалить полностью',
  duplicate:'Дублировать', rename:'Переименовать', export:'Экспорт',
};
const destructive = mode => ['detach','device','delete'].includes(mode);
const problem = message => Object.assign(Error(message),{userMessage:true});
const pause = () => new Promise(resolve => setTimeout(resolve,0));

export function skipReason(mode,row,{online,ctx,open,blocked,format}) {
  if (!row) return 'Документ недоступен';
  if ((row.local || row.work?.dirty && row.remote && format !== 'kartofx') && (mode === 'export' || mode === 'duplicate')) {
    if (ctx?.foreign.has(row.projectId)) return 'Другой аккаунт';
    return blocked ? 'Выполняется другая операция' : '';
  }
  if (row.conflict || row.changed || row.titleState?.conflict) return 'Проверь версии';
  if (blocked || row.busy && mode !== 'rename') return 'Выполняется другая операция';
  if (ctx?.foreign.has(row.projectId)) return 'Другой аккаунт';
  if (mode === 'rename') return !row.local && row.remote?.titleTruncated && !row.titleState?.title && !row.work?.summary && !row.remote.fullTitle ? 'В каталоге неполное название' : '';
  if (mode === 'upload') {
    if (!ctx) return 'Выбери аккаунт';
    if (row.linked && row.local && row.work?.dirty && row.failure) return '';
    if (row.linked || row.cloud) return row.pending ? 'Уже в очереди' : 'Уже в облаке';
    if (!row.local) return 'Нет исходника';
  }
  if (mode === 'unpin' && (!row.pinned || row.local || !row.cloud)) return 'Нет офлайн-копии';
  if (mode === 'pin') {
    if (row.local || row.pinned) return 'Уже на устройстве';
    if (!row.cloud || row.outdated) return 'Обнови версию';
  }
  if (destructive(mode)) {
    if (mode !== 'delete' && (!row.cloud || !row.device)) return 'Единственная копия';
    if ((row.pending || row.attention || row.outdated || row.linked && !row.cloud) &&
        !(mode === 'delete' && (discardableUpload(row) || unpublished(row)))) return 'Есть неподтверждённые изменения';
    if (open) return 'Сначала закрой документ';
    if (row.cloud && !online && !(mode === 'delete' && ctx && row.remote)) return 'Для проверки нужен Drive';
  }
  if (mode === 'export' || mode === 'duplicate') {
    if (format === 'kartofx' && !row.local) return 'Для Figma нужен локальный оригинал';
    if (row.outdated) return 'Сначала обнови документ';
  }
  if (mode === 'delete' && ctx && row.remote) return '';
  if (!row.local && !row.device && !online) return 'Нет доступа к исходнику';
  return '';
}

export function previewTitle(title,index,{mode,text,replace}) {
  switch (mode) {
    case 'prefix': return (text+title).trim();
    case 'suffix': return (title+text).trim();
    case 'replace': return text ? title.split(text).join(replace).trim() : title;
    case 'number': return (text+String(index+1).padStart(2,'0')+' · '+title).trim();
  }
}

function button(label,fn,style) {
  const b = node('button',label,style);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function picker(entries,label) {
  const select = node('select');
  select.setAttribute('aria-label',label);
  for (const [id,name] of Object.entries(entries)) select.add(new Option(name,id));
  return select;
}
const namesFor = entries => entries.map(([name,reason]) => name+' — '+reason).join('\n');
function disclosure(label,entries) {
  const details = node('details');
  details.append(node('summary',label),node('p',namesFor(entries)));
  return details;
}

const queueStateLabels = {
  queued: 'В очереди',
  'waiting-op': 'Ожидает завершения другой операции',
  'waiting-auth': 'Ожидает подключения Google Drive',
  checking: 'Проверяем версии',
  running: 'Выполняется',
  done: 'Завершено',
  'needs-confirm': 'Требуется подтверждение',
  error: 'Ошибка',
};

export function installBatchActions({grid,host,sync,editor,operations,details,reconnect}) {
  const hub = document.querySelector('#libraryDialog');
  const start = button('Выбрать',() => { selecting = true; paint(); },'ws-select');
  hub.querySelector('.project-tabs').append(start);
  const bar = node('div',null,'ws-batch');
  bar.id = 'workspaceSelection';
  bar.setAttribute('role','toolbar');
  bar.setAttribute('aria-label','Выбранные документы');
  const count = node('strong');
  count.setAttribute('aria-live','polite');
  const clear = button('×',reset);
  clear.setAttribute('aria-label','Снять выделение');
  const more = button('',() => {
    const row = visible.find(r=>selection.has(r.key));
    const card = [...grid.querySelectorAll('.ws-card')].find(el=>selection.has(el.dataset.key));
    if (row) details(visible.find(r=>r.key === card?.dataset.key) || row,more,card);
  });
  more.innerHTML = icon('more');
  more.setAttribute('aria-label','Действия с выбранными');
  bar.append(count,button('Выбрать все',all),more,clear);
  grid.before(bar);
  const dialog = node('dialog',null,'ws-confirm ws-batch-dialog');
  dialog.id = 'workspaceBatchDialog';
  dialog.setAttribute('aria-labelledby','wsBatchHeading');
  const indicator = button('',() => { center.showModal(); renderTasks(); center.scrollTop = 0; },'ws-indicator');
  indicator.id = 'workspaceTasks';
  indicator.title = 'Фоновые операции';
  indicator.innerHTML = icon('clock')+'<span></span>';
  document.querySelector('#homePwaStatus').before(indicator);
  const center = node('dialog',null,'ws-confirm ws-tasks');
  center.id = 'workspaceOperations';
  center.setAttribute('aria-label','Фоновые операции');
  const taskList = node('div');
  center.append(node('h2','Фоновые операции'),taskList,button('Свернуть',() => center.close()));
  document.body.append(dialog,center);
  for (const d of [center,dialog]) d.onkeydown = e => e.stopPropagation();

  let visible = [], selecting = false, anchor, scope, liveRows = [], missing = [];
  const selection = new Set(), jobs = [], acting = new Set();
  function paint() {
    start.hidden = selecting || !visible.length;
    bar.hidden = !selecting;
    count.textContent = 'Выбрано · '+selection.size;
    more.disabled = !selection.size;
    grid.classList.toggle('ws-selecting',selecting);
    for (const item of grid.querySelectorAll('.ws-card')) {
      const chosen = selection.has(item.dataset.key);
      item.classList.toggle('ws-chosen',chosen);
      const thumb = item.querySelector('.project-thumb');
      if (selecting) thumb.setAttribute('aria-pressed',String(chosen));
      else thumb.removeAttribute('aria-pressed');
    }
  }
  function reset() { selecting = false; anchor = null; selection.clear(); paint(); }
  function all() {
    selecting = true;
    for (const row of visible) selection.add(row.key);
    paint();
  }
  function toggle(key,range) {
    selecting = true;
    const a = visible.findIndex(r=>r.key === anchor), b = visible.findIndex(r=>r.key === key);
    if (range && a >= 0 && b >= 0) {
      for (let i=Math.min(a,b);i<=Math.max(a,b);i++) selection.add(visible[i].key);
    } else {
      if (selection.has(key)) selection.delete(key);
      else selection.add(key);
      anchor = key;
    }
    paint();
  }
  grid.addEventListener('click',e => {
    const item = e.target.closest('.ws-card');
    if (!item || e.target.closest('textarea,.ws-name-actions,.ws-more') || !selecting && !(e.ctrlKey || e.metaKey || e.shiftKey)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    toggle(item.dataset.key,e.shiftKey);
  },true);
  grid.addEventListener('dblclick',e => {
    if (selecting) { e.preventDefault(); e.stopImmediatePropagation(); }
  },true);
  document.addEventListener('keydown',e => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.target?.isContentEditable ||
        document.querySelector('dialog[open], [aria-modal=true]:not(.hidden):not(#shapeSaveShade *), #shapeSaveShade:not(.hidden)')) return;
    if (!host.home() || !hub.getClientRects().length || !visible.length || document.querySelector('dialog[open]') ||
        e.target.closest?.('input,textarea,select,[contenteditable=true],#documentTabsMenu') || !document.querySelector('#documentTabsMenu.hidden')) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyA') all();
    else if (e.key === 'Escape' && selecting) reset();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },true);

  function renderTasks() {
    const ctx = sync.context;
    const named = liveRows.filter(r => r.titleState?.pending || r.titleError).concat(missing);
    const transfers = liveRows.filter(r => r.busy || r.work?.dirty);
    const pending = ctx?.removals?.filter(p=>p.mode === 'delete' && !deleting.has(p.ticket)) || [];
    const running = pending.length + jobs.filter(j => !j.finished).length + named.length + transfers.length;
    const errors = pending.length || named.some(r => r.titleError) || transfers.some(r=>r.failure) || jobs.some(j=>j.failed.length && !j.retried);
    indicator.hidden = !running && !jobs.length;
    indicator.querySelector('span').textContent = running || (errors ? '!' : '✓');
    indicator.classList.toggle('has-errors',errors);
    indicator.setAttribute('aria-label','Фоновые операции · '+running);
    if (!center.open) return;
    const items = [];
    for (const plan of pending) {
      const item = node('article');
      item.append(node('strong',plan.title));
      const qStatus = sync.removalState?.(plan);
      const state = qStatus?.state || (plan.markerId ? (ctx.removing ? 'running' : 'interrupted') : (!sync.online ? 'waiting-auth' : 'queued'));
      if (plan.markerId) {
        if (ctx.removing) item.append(node('p','Проверяем удаление…'));
        else item.append(node('p','Удаление не завершено'),button('Продолжить удаление',async () => {
          if (ctx !== sync.context || ctx.removing) return;
          try {
            const task = sync.remove({...plan,resume:plan});
            renderTasks();
            await task;
            host.notify('Документ удалён.');
          } catch (error) { host.notify(advice(error)); }
          renderTasks();
        }));
      } else {
        const label = queueStateLabels[state] || 'В очереди';
        item.append(node('p', qStatus?.message ? `${label}: ${qStatus.message}` : label));
        if (state === 'waiting-auth' && reconnect && navigator.onLine) {
          item.append(button('Переподключить', () => reconnect()));
        }
        if (state === 'needs-confirm') {
          item.append(button('Проверить и подтвердить', async () => {
            if (ctx !== sync.context) return;
            try {
              if (!sync.online) return host.notify('Для проверки новых версий подключи Drive.');
              await sync.cancelQueuedRemoval(plan);
              await sync.refresh(true, true);
              if (ctx !== sync.context) return;
              const fresh = sync.lookup(plan.projectId, plan.ids?.[0]);
              if (!fresh) {
                host.notify('Документ больше не найден в каталоге.');
                return;
              }
              if (fresh.conflict || fresh.changed || fresh.outdated || fresh.busy || !fresh.cloud)
                return host.notify('Проверь версии в меню документа. Удаление отменено.');
              if (confirm('Удалить «'+fresh.title+'» с устройства и все версии из Drive? Неотправленные правки будут потеряны. Отменить удаление нельзя.'))
                run('delete',[fresh],{queued:true});
            } catch (error) { host.notify(advice(error)); }
            renderTasks();
          }));
        } else if (state === 'error') {
          item.append(button('Повторить', async () => {
            if (ctx !== sync.context) return;
            try {
              await sync.remove({ ...plan, resume: plan, queued: true });
              host.notify('Документ удалён.');
            } catch (error) { host.notify(advice(error)); }
            renderTasks();
          }));
        }
        if (state !== 'running' && state !== 'checking') {
          item.append(button('Отменить', async () => {
            if (ctx !== sync.context) return;
            try {
              await sync.cancelQueuedRemoval(plan);
              host.notify('Удаление из очереди отменено.');
            } catch (error) { host.notify(advice(error)); }
            renderTasks();
          }));
        }
      }
      items.push(item);
    }
    for (const job of jobs) {
      const item = node('article');
      const done = job.success + job.failed.length + job.skips.length + (job.mode === 'delete' ? job.queued : 0);
      item.append(node('strong',job.label),node('span',done+' / '+job.total));
      const progress = node('progress');
      progress.max = job.total;
      progress.value = done;
      item.append(progress,node('p',(job.cancelled?'Остановлено. ':'')+'Готово '+job.success+' · Пропущено '+job.skips.length+' · Ошибок '+job.failed.length));
      if (job.stage && !job.finished) item.append(node('p',job.stage));
      if (job.result) item.append(node('p',job.result));
      if (job.queued) item.append(node('p','Из них поставлено в очередь на устройстве · '+job.queued));
      if (job.skips.length) {
        const list = disclosure('Пропущенные документы',job.skips);
        list.open = !!job.expanded;
        list.ontoggle = () => { if (list.isConnected) job.expanded = list.open; };
        item.append(list);
      }
      if (job.failed.length) {
        const list = disclosure('Требуют внимания',job.failed.map(f => [f.title,f.message]));
        list.open = !job.collapsed;
        list.ontoggle = () => { if (list.isConnected) job.collapsed = !list.open; };
        item.append(list);
      }
      if (!job.finished && job.mode !== 'delete') item.append(button('Остановить после текущего',() => { job.cancelled = true; renderTasks(); }));
      else if (job.finished) {
        if (!job.retried && job.onRetry && job.failed.length && job.context === sync.context) item.append(button('Повторить ошибки', () => {
          center.close();
          job.retried = true;
          void job.onRetry();
        }));
        else if (!job.retried && job.failed.some(f=>!f.partial) && job.context === sync.context) item.append(button('Повторить ошибки',() => {
          center.close();
          const keys = new Set(job.failed.filter(f=>!f.partial).map(f => f.key));
          const retry = sync.rows().filter(r=>keys.has(r.key));
          if (!retry.length) return host.notify('Документы недоступны. Проверь незавершённое удаление.');
          if (destructive(job.mode) || job.mode === 'rename') {
            const filtered = retry.filter(r => visible.some(v => v.key === r.key));
            if (!filtered.length) return host.notify('Вернись к документам в библиотеке.');
            ask(job.mode,filtered);
          } else { job.retried = true; run(job.mode,retry,job.options); }
        }));
        item.append(button('Убрать',() => { jobs.splice(jobs.indexOf(job),1); renderTasks(); }));
      }
      items.push(item);
    }
    const tasks = [...named,...transfers];
    for (let i=0;i<Math.min(tasks.length,40);i++) {
      const r = tasks[i];
      const item = node('article');
      const isTitle = i < named.length;
      const detail = isTitle ? r.titleError || (ctx?.titleSending.has(r.key) ? 'Отправляем название' : 'Название в очереди') :
        r.failure || r.busy || 'Ожидает отправки';
      item.append(node('strong',r.title),node('p',!sync.online ? 'Ожидание сети или входа в Drive' : detail));
      if (isTitle && r.key && r.titleError && !r.titleState?.conflict) item.append(button('Повторить',() => sync.retryTitle(r)));
      if (!isTitle && r.failure && r.work?.dirty && !r.conflict && !r.busy && !editor.owns(ctx,r))
        item.append(button('Повторить отправку',()=>r.local ? sync.retry(r.local) : sync.retryDraft(r)));
      items.push(item);
    }
    if (named.length+transfers.length>40) items.push(node('p','Ещё в очереди · '+(named.length+transfers.length-40)));
    taskList.replaceChildren(...items);
  }

  function reason(mode,row,format) {
    const ctx = sync.context;
    const canDiscardOpen = row && mode === 'delete' && row.local && (!row.cloud || sync.online) &&
      host.deletionSnapshot?.(row.projectId,new Set([row.docId])) != null;
    const open = row && destructive(mode) && (editor.sessionFor(ctx,row.projectId,row.docId) ||
      host.tabSyncState(row.docId).open && (mode !== 'delete' || !row.local || (!host.tabSyncState(row.docId).clean && !canDiscardOpen)));
    const blocked = row && (operations.has(row.key) || acting.has(row.key) || ctx?.removingKeys?.has(row.key));
    return skipReason(mode,row,{ctx,online:sync.online,open,blocked,format});
  }
  function ask(mode,selected = visible.filter(r=>selection.has(r.key))) {
    if (!selected.length) return;
    const ctx = sync.context;
    const heading = node('h2',actions[mode]);
    heading.id = 'wsBatchHeading';
    const panel = node('div'), summary = node('div'), footer = node('footer');
    const cancel = button('Отмена',()=>dialog.close());
    const accept = button('Продолжить',submit,'primary');
    footer.append(cancel,accept);
    dialog.replaceChildren(heading,panel,summary,footer);
    const options = {};
    let excluded, preferences;
    let input, find, replace;
    if (mode === 'rename') {
      input = picker({prefix:'Добавить префикс',suffix:'Добавить суффикс',replace:'Найти и заменить',number:'Нумерация по порядку'},'Способ');
      find = node('input');
      replace = node('input');
      replace.placeholder = 'Заменить на';
      for (const field of [find,replace]) field.maxLength = 180;
      panel.append(input,find,replace);
    }
    function preview() {
      summary.replaceChildren();
      const skips = [], valid = [];
      excluded = new Map();
      let bad = false;
      if (input) {
        find.placeholder = input.value === 'replace' ? 'Найти' : input.value === 'number' ? 'Текст перед номером' : 'Текст';
        replace.hidden = input.value !== 'replace';
        options.names = new Map();
      }
      const examples = node('div',null,'ws-name-preview');
      selected.forEach((row,i) => {
        let why = reason(mode,row,options.format);
        if (!why && mode === 'upload' && preferences?.get(row.projectId)?.has(row.docId))
          why = 'Выбрано хранение только на устройстве. Включи облако в меню документа.';
        if (!why && input) {
          const title = previewTitle(row.title,i,{mode:input.value,text:find.value,replace:replace.value});
          if (!validTitle(title)) { bad = true; why = 'Нужно от 1 до 180 символов'; }
          else if (title === row.title) why = 'Без изменений';
          else options.names.set(row.key,title);
          if (examples.childElementCount < 60) {
            const pair = node('div');
            pair.append(node('span',row.title),node('strong',title || 'Пустое название'));
            examples.append(pair);
          }
        }
        if (why) { skips.push([row.title,why]); excluded.set(row.key,why); } else valid.push(row);
      });
      summary.append(node('p','Выбрано '+selected.length+' · Доступно '+valid.length+' · Пропущено '+skips.length));
      if (input) {
        summary.append(examples);
        if (selected.length > 60) summary.append(node('small','Показаны первые 60 названий.'));
      }
      if (mode === 'upload' && ctx) summary.append(node('p','Аккаунт · '+ctx.account.name+'. Последующие правки тоже будут отправляться в Drive.'));
      if ((mode === 'export' || mode === 'duplicate') && valid.some(r=>(r.local || r.work?.dirty) && (r.pending || r.conflict || r.outdated || r.changed)))
        summary.append(node('p','Для документов с локальной копией или черновиком используется сохранённая версия на устройстве.'));
      if (destructive(mode)) {
        if (mode === 'delete') {
          options.queued = true;
          if (!sync.online && valid.some(r=>r.cloud)) summary.append(node('p','Удаление из Drive будет ждать подключения.'));
          if (valid.some(r=>r.local && host.tabSyncState(r.docId).open)) summary.append(node('p','Вкладки выбранных документов закроются.'));
          if (valid.some(r=>discardableUpload(r) || unpublished(r) || r.local && host.unsettled?.(r.projectId,new Set([r.docId]))))
            summary.append(node('p','Неотправленные и несохранённые правки будут потеряны.','ws-error'));
        }
        const local = valid.filter(r=>r.device && mode !== 'detach').length;
        const cloud = valid.filter(r=>r.cloud && mode !== 'device').length;
        summary.append(node('p','Будет удалено с устройства — '+local+', из Google Drive — '+cloud+'. '+(mode === 'delete' ?
          'Удаление всех копий нельзя отменить.' : 'Вторая копия сохранится после проверки.')));
        const single = valid.filter(r=>!r.cloud || !r.device);
        if (single.length) summary.append(node('p','Единственная копия · '+single.map(r=>r.title).join(', '),'ws-error'));
        accept.className = 'ws-danger';
      }
      if (skips.length) summary.append(disclosure('Почему пропущены',skips));
      accept.textContent = actions[mode]+' · '+valid.length;
      accept.disabled = bad || !valid.length || mode === 'upload' && !preferences;
    }
    function submit() {
      if (ctx !== sync.context) { dialog.close(); return; }
      if (mode === 'delete') {
        const docDiscard = new Map();
        const projectDiscard = new Map();
        const validRows = selected.filter(r => !excluded.has(r.key));
        for (const r of validRows) {
          if (r.local && (!r.cloud || sync.online)) {
            const snap = host.deletionSnapshot?.(r.projectId, new Set([r.docId]));
            if (snap != null) docDiscard.set(r.key, snap);
          }
        }
        const remoteByProject = new Map();
        for (const r of validRows) {
          if (!(r.local && !r.remote && (!r.linked || unpublished(r)))) {
            if (!remoteByProject.has(r.projectId)) remoteByProject.set(r.projectId, []);
            remoteByProject.get(r.projectId).push(r);
          }
        }
        for (const [pid, group] of remoteByProject) {
          if (sync.online && group.some(r => r.local)) {
            const snap = host.deletionSnapshot?.(pid, new Set(group.map(r => r.docId)));
            if (snap != null) projectDiscard.set(pid, snap);
          }
        }
        options.docDiscardTabs = docDiscard;
        options.discardTabs = projectDiscard;
      }
      dialog.close();
      reset();
      void run(mode,selected,options,excluded);
    }
    panel.oninput = preview;
    preview();
    if (!dialog.open) dialog.showModal();
    if (mode === 'upload' && ctx) sync.preferences().then(result=>{
      if (!panel.isConnected || ctx !== sync.context) return;
      preferences = result;
      preview();
    },()=>summary.append(node('p','Не удалось проверить настройки хранения.','ws-error')));
  }

  const deleting = new Set();
  let queue = Promise.resolve();
  function run(mode,selected,options,excluded = new Map()) {
    const ctx = sync.context;
    const job = {mode,label:actions[mode]+(options.format ? ' · '+options.format.toUpperCase() : ''),
      context:ctx,total:selected.length,queued:0,success:0,skips:[],failed:[],options};
    if (mode==='export' || mode==='duplicate') job.readers = new Set(selected.map(r=>r.key));
    jobs.unshift(job);
    const oldest = jobs.findLastIndex(j=>j.finished && !j.failed.length);
    if (oldest >= 12) jobs.splice(oldest,1);
    renderTasks();
    const queued = !!options?.queued;
    const docDiscardFor = row => options?.docDiscardTabs instanceof Map ? options.docDiscardTabs.get(row.key)
      : (typeof options?.discardTabs === 'string' && selected.length === 1 ? options.discardTabs : undefined);
    // Never queue a device-only delete behind an unrelated Drive request.
    const deviceOnly = r => mode === 'delete' && r.local && !r.remote && (!r.linked || unpublished(r));
    const localDeletes = selected.filter(r=>!excluded.has(r.key) && deviceOnly(r));
    const remoteDeletes = mode === 'delete' ? selected.filter(r=>!excluded.has(r.key) && !deviceOnly(r)) : [];
    const registration = remoteDeletes.length && ctx && sync.stageDeletes(remoteDeletes,deleting,{queued,discardTabs:options?.discardTabs});
    const localRemoval = async () => {
      for (const row of localDeletes) {
        if (job.cancelled || ctx !== sync.context) { job.cancelled = true; break; }
        try {
          await sync.removeLocalDocument(row,docDiscardFor(row));
          job.success++;
        } catch (error) {
          job.failed.push({key:row.key,title:row.title,message:advice(error)});
        }
        renderTasks();
      }
    };
    const localDone = localRemoval();
    const localRead = job.readers && selected.every(r => r.local || r.work?.dirty || r.remote?.cached);
    const independent = localRead || mode === 'delete' && !remoteDeletes.length;
    const task = (independent ? Promise.resolve() : queue).then(async () => {
      let tickets;
      try {
        await localDone;
        tickets = await registration;
        const archive = mode === 'export' && batchArchive(host,options.format,selected,sync.projects());
        const signal = ctx?.controller.signal || new AbortController().signal;
        for (const original of selected) {
          if (job.cancelled || ctx !== sync.context || signal.aborted) { job.cancelled = true; break; }
          const {key,title} = original;
          if (excluded.has(key)) { job.skips.push([title,excluded.get(key)]); continue; }
          if (deviceOnly(original)) continue;
          if (tickets) {
            const plan = tickets.get(key);
            try {
              if (plan.error) throw plan.error;
              const result = await sync.remove({...plan,resume:plan,queued,discardTabs:docDiscardFor(original)});
              if (result === null) job.skips.push([title,'Удаление отменено']);
              else job.success++;
            } catch (error) {
              if (queued && !plan.markerId && ['auth_expired','auth_required','offline','cloud_versions_changed','plan_stale_unstarted','metadata_changed','unexpected_remote_files'].includes(error?.code)) {
                job.queued++;
              } else {
                const partial = plan.ticket && ctx.removals?.some(p=>p.ticket === plan.ticket);
                job.failed.push({key,title,partial,message:advice(error)});
              }
            } finally {
              if (plan?.ticket) deleting.delete(plan.ticket);
              renderTasks();
            }
            continue;
          }
          const row = sync.lookup(original.projectId,original.docId);
          const why = reason(mode,original,options.format) || reason(mode,row,options.format);
          if (why || mode === 'rename' && !options.names.has(key)) {
            job.skips.push([title,why || 'Без изменений']);
            continue;
          }
          acting.add(key);
          try {
            if (!host.canWrite()) throw problem('Хранилище недоступно.');
            if (mode === 'rename') {
              if (row.title !== title) throw problem('Название изменилось. Проверь предварительный просмотр.');
              await sync.rename(row,options.names.get(key),{batch:true});
            } else if (mode === 'upload') {
              if (!row.linked) await sync.attach([row.local],false);
              if (!ctx.states.get(key)?.linked) throw problem(ctx.errors.get(key) || 'Не удалось сохранить очередь.');
              if (sync.online && ctx === sync.context) {
                await sync.retry(row.local);
                if (ctx.errors.has(key)) throw problem(ctx.errors.get(key));
              }
              if (ctx.states.get(key)?.dirty) job.queued++;
            } else if (mode === 'pin' || mode === 'unpin') {
              const work = editor.sessionFor(ctx,row.projectId,row.docId) || ctx.library.workingCopy(row.projectId,row.docId);
              await work.pin(row.remote,mode === 'pin',signal);
              await sync.readProject(ctx,row.projectId,false);
            } else if (destructive(mode)) {
              if (!!row.device !== !!original.device || !!row.cloud !== !!original.cloud ||
                  row.remote?.revisionId !== original.remote?.revisionId || row.title !== title ||
                  row.local !== original.local || row.titleState?.version !== original.titleState?.version)
                throw problem('Состав копий изменился. Подтверди удаление повторно.');
              await sync.remove({mode,projectId:row.projectId,rows:[row],title,discardTabs:docDiscardFor(original)});
            } else {
              const data = !row.local && sync.decorate(await ctx.library.exportSource(row.remote,signal,{preferDevice:true}),row.remote);
              signal.throwIfAborted();
              if (archive) await archive.add(row,data,signal);
              else await host.batchDuplicate(row,data,signal,ctx);
            }
            if (mode === 'rename' && row.cloud) job.queued++;
            job.success++;
          } catch (error) {
            job.failed.push({key,title,message:advice(error)});
          } finally {
            acting.delete(key);
            renderTasks();
            if (mode === 'unpin') sync.scheduleCache();
            if ((mode === 'pin' || mode === 'unpin') && host.home()) host.render();
            await pause();
          }
        }
        if (archive && ctx === sync.context) archive.finish();
      } finally {
        if (tickets) {
          for (const plan of tickets.values()) {
            if (plan?.ticket) deleting.delete(plan.ticket);
          }
        }
      }
    }).catch(error => {
      job.failed.push({title:job.label,message:advice(error)});
    }).finally(() => {
      job.finished = true;
      delete job.readers;
      if (!job.failed.length || mode === 'rename') delete job.options;
      if (!job.failed.length) delete job.context;
      if (ctx === sync.context) {
        if (mode === 'rename' && host.home()) host.render();
        host.notify(job.label+' · Готово '+job.success+' · Пропущено '+job.skips.length+' · Ошибок '+job.failed.length);
        renderTasks();
      }
    });
    if (!independent) queue = task;
  }

  return {
    reason, ask, actions, clear:reset,
    cacheJob(job) {
      const prior = jobs.findIndex(j=>j.mode==='cache' && j.finished);
      if (prior>=0) jobs.splice(prior,1);
      jobs.unshift(job);
      renderTasks();
      return renderTasks;
    },
    trackJob(job) {
      const sameModeFinished = jobs.findIndex(j=>j.mode===job.mode && j.finished);
      if (sameModeFinished>=0 && jobs.length > 8) jobs.splice(sameModeFinished,1);
      jobs.unshift(job);
      renderTasks();
      return renderTasks;
    },
    index:row=>visible.findIndex(r=>r.key === row.key),
    deleteOne:(row,opts = {})=>run('delete',[row],opts),
    targets(row) {
      if (selection.has(row.key)) return visible.filter(r=>selection.has(r.key));
      if (selecting) reset();
      return [row];
    },
    exportGroup(selected,format) {
      const valid = selected.filter(r=>!reason('export',r,format));
      if (valid.reduce((n,r)=>n+(format === 'png' ? r.slideCount || 1 : 1),0)>2000) return host.notify(tooLarge);
      reset();
      run('export',selected,{format});
    },
    active:key => acting.has(key),
    reserved:key => acting.has(key) || jobs.some(job=>job.readers?.has(key)),
    reset() { reset(); deleting.clear(); jobs.length = 0; dialog.close(); center.close(); liveRows = []; missing = []; renderTasks(); },
    view(filtered,options,rows) {
      visible = filtered;
      liveRows = rows;
      missing = [];
      const names = sync.context?.titles;
      if (names?.size) {
        const available = new Set(rows.filter(r=>r.titleState).map(r=>r.key));
        for (const [key,intent] of names) if (intent.pending && !available.has(key))
          missing.push({title:intent.title,titleError:'Исходник недоступен. Название осталось на устройстве. Проверь каталог Drive.'});
      }
      const nextScope = JSON.stringify([options.project,options.type,options.query,options.storage]);
      const keys = new Set(visible.map(r=>r.key));
      if (nextScope !== scope || !keys.size) reset();
      else for (const key of selection) if (!keys.has(key)) selection.delete(key);
      scope = nextScope;
      paint();
      renderTasks();
    },
    paint,
  };
}
