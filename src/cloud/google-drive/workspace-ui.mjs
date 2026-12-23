import { storageSettings } from './storage-settings.mjs';
import { formatRemainingAccess } from './session.mjs';
import { installBatchActions } from './batch-actions.mjs';
import { workspaceSync } from './workspace-sync.mjs';
import { unpublished, discardableUpload, browse, labels } from './unified-model.mjs';
import { icon, node, number, preview, kind, when, distinguish } from './library-view.mjs';
import { visibleThumbnails } from './visible-thumbnails.mjs';
import { advice } from './library-feedback.mjs';
import { createConflictDialog } from './conflict-ui.mjs';
import { createHistoryDialog } from './history-ui.mjs';
import { createResourcesUI } from './resources-ui.mjs';
import { signature } from './linked-local.mjs';

const $ = selector => document.querySelector(selector);
const symbols = {outdated:'refresh',both:'synced',cloud:'cloud',local:'device',pending:'clock',busy:'refresh',error:'alert',pinned:'pin'};
const pageSize = 48;
const storageLabel = row=>row.status==='both' && !row.local ? 'Временная копия на устройстве' : labels[row.status];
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
  const conflictDialog = createConflictDialog({ sync, host });
  editor.setConflictOpener?.(row => conflictDialog.open(row));
  let project, lastLocal, images, opening, page = 0, lastQuery, lastGridKey = '', initialized = false;
  const operations = new Map();
  const multi = installBatchActions({grid,host,sync,editor,operations,details,reconnect:() => reconnect(sync.context)});
  const historyDialog = createHistoryDialog({
    sync, host, editor, multi, operations,
    openConflict: row => conflictDialog.open(row),
  });
  editor.setHistoryOpener?.(row => historyDialog.open(row));
  document.body.classList.add('unified');
  hub.querySelector('.home-pane-heading p').remove();
  hub.querySelector('.home-pane-heading .eyebrow').remove();
  hub.querySelector('.project-hub-title .eyebrow').remove();
  search.placeholder = 'Поиск по названию';
  search.setAttribute('aria-label',search.placeholder);
  $('#libraryViewControls').after($('#docLibraryActions'));
  const density = node('select');
  density.id = 'workspaceColumns';
  density.title = 'Столбцов в сетке';
  density.setAttribute('aria-label',density.title);
  $('#libraryViewControls').prepend(density);
  const preference = 'kartochnaya-library-columns';
  function preferred(key,fallback,min,max) {
    try {
      const value = Number(localStorage.getItem(key));
      if (Number.isInteger(value) && value >= min && value <= max) return value;
    } catch {}
    return fallback;
  }
  let desktop = preferred(preference,4,2,8), mobile = preferred(preference+'-small',2,1,2);
  function layout() {
    const narrow = innerWidth <= 760, width = grid.clientWidth;
    const min = narrow ? 1 : 2;
    const max = narrow ? 2 : Math.max(2,Math.min(8,Math.floor((width+12)/148)));
    if (density.length !== max-min+1 || density.options[0]?.value !== String(min))
      density.replaceChildren(...Array.from({length:max-min+1},(_,i) => new Option(String(i+min),String(i+min))));
    const count = Math.min(max,narrow ? mobile : desktop);
    density.value = count;
    grid.style.setProperty('--ws-columns',count);
  }
  density.onchange = () => {
    const narrow = innerWidth <= 760;
    if (narrow) mobile = +density.value;
    else desktop = +density.value;
    try { localStorage.setItem(preference+(narrow ? '-small' : ''),density.value); }
    catch { host.notify('Не удалось запомнить размер сетки.'); }
    layout();
  };
  new ResizeObserver(layout).observe(grid);
  window.addEventListener('resize',layout);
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
    local:'Только на устройстве',pinned:'Сохранены офлайн',pending:'Ждут отправки',attention:'Требуют внимания'}))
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
    destination.replaceChildren(...distinguish(sync.projects(),'name').map(p => new Option(p.name+(p.position ? ' · '+p.position : ''),p.id)));
    if (host.current()) destination.value = host.current();
  });
  const settings = node('section',null,'home-tool-card ws-settings');
  settings.innerHTML = '<h2>Хранение документов</h2><p role="status"></p><div class="ws-account"><select id="workspaceAccount" aria-label="Аккаунт для документов"></select></div>'+
    '<div class="ws-prewarm-row" id="workspaceGisPrewarmRow" hidden><label><input id="workspacePrewarmGis" type="checkbox"> Заранее подготавливать вход Google (один клик без фонового входа)</label><span id="workspaceGisStatus" role="status" aria-live="polite"></span><button type="button" class="btn btn-outline" id="workspaceGisRetry" hidden>Повторить</button></div>'+
    '<label><input id="workspaceAuto" type="checkbox"> Сохранять новые документы в Google Drive</label>'+
    '<label><input id="workspaceAutoResources" type="checkbox"> Сохранять новые ресурсы проектов в Google Drive</label>'+
    '<p>Сначала сохраняем на устройстве. Уже созданные документы и ресурсы можно подключить в библиотеке. Изменения синхронизируются между устройствами; при расхождении версий можно сравнить варианты.</p>';
  $('#homeSettingsContent').before(settings);
  const account = $('#workspaceAccount'), auto = $('#workspaceAuto'), autoResources = $('#workspaceAutoResources');
  const gisPrewarmRow = $('#workspaceGisPrewarmRow'), gisPrewarm = $('#workspacePrewarmGis'), gisStatus = $('#workspaceGisStatus'), gisRetry = $('#workspaceGisRetry');
  gisPrewarm.onchange = () => { void manager.setGisPrewarm?.(gisPrewarm.checked); };
  gisRetry.onclick = () => { void manager.retryGisPrewarm?.(); };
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
    const id = host.current();
    let excluded;
    try { excluded = await sync.deviceOnlyIds(id); }
    catch { host.notify('Не удалось проверить настройки хранения.'); return; }
    if (!ctx || ctx !== sync.context || id !== host.current()) return;
    const docs = sync.rows().filter(r => r.local && r.projectId === id && !r.linked && !r.remote &&
      !excluded.has(r.docId)).map(r => r.local);
    if (!docs.length) { host.notify('Для этих документов выбрано хранение на устройстве. Включи облако в меню документа.'); return; }
    if (confirm('Сохранить в Google Drive ('+ctx.account.name+') '+number(docs.length)+' из проекта «'+localName()+'» и отправлять последующие изменения?'))
      await sync.attach(docs,false);
  },'btn btn-outline');
  batch.id = 'workspaceBatch';
  const batchResources = button('cloud','Сохранить ресурсы проекта',() => {
    const id = host.current();
    if (id) void host.resourcesUI?.uploadProjectResourcesWithConfirm(id);
  },'btn btn-outline');
  batchResources.id = 'workspaceBatchResources';
  settings.append(batch,batchResources,node('h3','Независимые копии'),node('p','Переноси документы между проектами без синхронизации с оригиналами.'),opener);
  const storage = storageSettings({settings,host,sync,multi,editor,operations,update});
  sync.scheduleCache = storage.schedule;
  const localName = () => sync.projects().find(p => p.id === host.current())?.name;
  account.onchange = () => {
    if (editor.has()) {
      host.notify('Закрой вкладки Drive перед сменой аккаунта.');
      account.value = sync.context?.accountId || '';
      return;
    }
    sync.select(account.value);
  };
  auto.onchange = () => sync.select(account.value,auto.checked);
  autoResources.onchange = () => sync.setAutoResources(autoResources.checked);
  const shortcut = button('cloud','Хранение',() => host.show('settings'),'btn btn-outline ws-shortcut');
  const quickReconnect = button('user','Переподключить',() => reconnect(sync.context),'btn btn-primary ws-quick-reconnect');
  quickReconnect.id = 'workspaceQuickReconnect';
  quickReconnect.hidden = true;
  const reload = button('refresh','Обновить',() => sync.refresh(true,true),'btn btn-outline ws-refresh');
  reload.id = 'workspaceRefresh';
  $('#createProjectBtn').before(shortcut,quickReconnect,reload);
  const side = $('.home-sidebar-bottom');
  function reconnect(ctx) {
    if (ctx === sync.context) void manager.reconnect(ctx.accountId).catch(error => host.notify(advice(error)));
  }
  const removalFeedback = new Map();
  const feedbackKey = p => (p?.projectId || '')+':'+(p?.ticket || '');
  function status(rows) {
    const ctx = sync.context;
    const {authorization,targetId,authNotice,gis,clientId} = manager.view();
    const supported = location.protocol === 'https:' || (location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname));
    const auth = ctx && targetId === ctx.accountId && authorization;
    const sessionView = ctx?.account.session.view();
    const permission = ctx?.connectionCode === 'insufficient_permissions';
    const expired = sessionView?.status === 'expired';
    const expiringSoon = !!(ctx && navigator.onLine && sync.online && sessionView?.expiringSoon);
    const remText = formatRemainingAccess(sessionView?.remainingMs);
    const authActivationLost = !!(auth && auth.activationLost);
    const blocked = !!(ctx && manager.handoverBlocked?.(ctx.accountId));
    const text = !ctx ? 'Локальный режим' : !navigator.onLine ? 'Нет интернета' :
      auth?.busy ? 'Восстанавливаем подключение…' : expired ? 'Срок доступа истёк' :
      !sync.online ? 'Нужен вход в Google' : permission ? 'Недостаточно разрешений' : ctx.loading ? 'Синхронизация…' : ctx.connectionError ? 'Drive недоступен' : expiringSoon ? 'Доступ истечёт через '+remText : 'Drive подключён';
    const pending = rows.filter(r => r.pending).length, issues = rows.filter(r => r.attention).length;
    const summary = text+(ctx ? ' · '+ctx.account.name : '')+(pending ? ' · Ждут отправки — '+pending : '')+
      (issues ? ' · Требуют внимания — '+issues : '');
    side.replaceChildren(node('span',null,'home-state-dot'),document.createTextNode(' '+text),
      node('small',ctx ? ctx.account.name : 'Документы остаются на устройстве. Делай резервные копии важных проектов.'));
    settings.querySelector('[role=status]').textContent = summary+(ctx?.warning ? '. '+ctx.warning : '');
    gisPrewarmRow.hidden = !clientId || !supported;
    gisPrewarm.checked = !!gis?.enabled;
    gisStatus.textContent = gis?.enabled ? (gis.message || '') : '';
    gisRetry.hidden = !(gis?.enabled && gis.status === 'error');
    account.replaceChildren(new Option('Только на устройстве',''));
    for (const a of distinguish(manager.list(),'name'))
      account.add(new Option(a.name+(a.position ? ' · '+a.position : ''),a.id));
    account.value = ctx?.accountId || '';
    account.hidden = !manager.list().length;
    access.querySelector('span').textContent = manager.list().length ? 'Управление аккаунтами' : 'Подключить Google Drive';
    auto.checked = !!ctx?.auto;
    auto.disabled = !ctx || !sync.online && !auto.checked;
    autoResources.checked = !!ctx?.autoResources;
    autoResources.disabled = !ctx || !sync.online && !autoResources.checked;
    batch.hidden = !ctx || !rows.some(r => r.local && r.projectId === host.current() && !r.linked && !r.remote);
    batch.querySelector('span').textContent = 'Сохранить в Drive · '+localName();
    const curLocal = host.projectList().find(p => p.id === host.current());
    batchResources.hidden = !ctx || !curLocal?.resources?.length;
    batchResources.querySelector('span').textContent = 'Сохранить ресурсы · '+localName();
    shortcut.querySelector('span').textContent = ctx ? ctx.account.name : 'Хранение';
    shortcut.title = summary+' · Настройки хранения';
    shortcut.setAttribute('aria-label',shortcut.title);
    const needsReconnect = !!(ctx && navigator.onLine && (!sync.online || permission));
    quickReconnect.hidden = !(needsReconnect || expiringSoon);
    quickReconnect.disabled = !!authorization?.busy || !!ctx?.account.operation || blocked;
    quickReconnect.querySelector('span').textContent = auth?.busy ? 'Подключаем…' :
      authActivationLost ? 'Открыть Google' :
      expiringSoon && !needsReconnect ? 'Обновить доступ' : 'Переподключить';
    quickReconnect.title = ctx ? (expired ? 'Срок доступа истёк · ' : expiringSoon && !needsReconnect ? 'Доступ истечёт через '+remText+' · ' : 'Подключить · ') + ctx.account.name : 'Переподключить Google Drive';
    quickReconnect.setAttribute('aria-label',quickReconnect.title);
    reload.hidden = !sync.online;
    reload.disabled = !!ctx?.loading;
    filter.hidden = !ctx;
    notice.replaceChildren();
    const unfinished = ctx?.removals?.find(p=>p.mode !== 'delete');
    const rawErr = unfinished ? removalFeedback.get(feedbackKey(unfinished)) : null;
    const lastErr = rawErr && !(sync.online && ['auth_expired','auth_required','offline','network_error'].includes(rawErr.code))
      ? rawErr : null;
    if (unfinished && rawErr && !lastErr) removalFeedback.delete(feedbackKey(unfinished));
    const authMessage = navigator.onLine && auth && (auth.busy || auth.status === 'error' || auth.activationLost) && auth.message;
    const expiringMessage = expiringSoon && !needsReconnect ? 'Доступ к Google Drive ('+ctx.account.name+') истечёт через '+remText+'.' : '';
    const message = removing ? 'Проверяем данные и выполняем удаление…' :
      unfinished ? ('Удаление «'+unfinished.title+'» не завершено. '+(lastErr?.detail || 'Локальные данные сохранены.')) :
      [authMessage,authNotice,ctx?.warning,expiringMessage].filter(Boolean).join(' ') || (!navigator.onLine ? 'Нет сети. Можно работать с документами на устройстве.' :
      ctx && !sync.online ? 'Подключи Google Drive для синхронизации.' : ctx?.loading ? 'Обновляем список…' : '');
    notice.hidden = !message;
    if (message) {
      notice.append(node('span',message));
      if (unfinished && sync.online && !removing) {
        if (lastErr?.canDiscard) {
          notice.append(button('close','Отменить незавершённое удаление',() => void discardUnfinished(unfinished)));
        } else if (lastErr?.canReconfirm) {
          notice.append(button('refresh','Проверить и подтвердить заново',() => void reconfirmUnfinished(unfinished)));
        } else {
          notice.append(button('refresh','Продолжить удаление',() => remove({...unfinished,resume:unfinished})));
        }
      }
      if (ctx && navigator.onLine && (needsReconnect || expiringSoon)) {
        const retryLabel = authActivationLost ? 'Открыть окно Google' :
          expiringSoon && !needsReconnect ? 'Обновить доступ' : 'Восстановить подключение';
        const retry = button('user',retryLabel,() => reconnect(ctx));
        retry.disabled = !!authorization?.busy || !!ctx.account.operation || blocked;
        notice.append(retry);
      }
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
    storage.changed();
    if (reset) {
      multi.reset();
      if (!sync.projects().some(p => p.id === host.current())) host.activateProject(null);
      opening?.abort();
      menu.close();
      grid.querySelector('.project-title-edit')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
      images?.close();
      grid.replaceChildren();
      menu.replaceChildren();
      project = null;
      filter.value = 'all';
      search.value = '';
      page = 0;
      lastGridKey = '';
    }
    if (host.home()) host.render();
    else host.refreshStatus();
    if (!document.querySelector('#assetsPopover')?.classList.contains('hidden')) host.resourcesUI?.renderAssetsPopover();
    if (!document.querySelector('#fontDialog')?.classList.contains('hidden')) host.fontsUI?.renderFonts();
  }
  const resModule = createResourcesUI({ host, sync, manager, multi, editor, menu, button, grid, search, sort, filter, update });
  host.resourcesUI = resModule.resourcesUI;
  host.fontsUI = resModule.fontsUI;
  host.preflightBackup = resModule.preflightBackup;
  let workspaceReplaceActive = false;
  manager.addHandoverGuard?.((accountId, { mode = 'reconnect' } = {}) => {
    if (workspaceReplaceActive && mode === 'reconnect') return 'Подготовлена замена рабочего пространства.';
    if (sync.context?.accountId === accountId) {
      const opErr = sync.activeOperationError?.();
      if (opErr) return opErr;
      if (removing) return 'Выполняется удаление в Google Drive.';
      if (operations.size > 0) return 'Выполняется операция с документом Google Drive.';
      if (editor.hasActiveTransfer?.(accountId)) return 'Выполняется отправка документа из редактора.';
      if (storage.isRunning?.()) return 'Выполняется очистка кэша устройства.';
    }
    return null;
  });
  host.prepareWorkspaceReplace = async () => {
    if (editor.has()) throw Error('Закрой вкладки Google Drive перед заменой рабочего пространства.');
    const mgrView = manager.view();
    if (mgrView.batch || mgrView.authorization?.busy || manager.list().some(a => a.operation)) {
      throw Error('Дождись завершения операции Google Drive перед заменой рабочего пространства.');
    }
    const opError = sync.activeOperationError?.();
    if (opError) throw Error(opError);
    // Hold karto-device-cache exclusively so background LRU eviction cannot run
    // concurrently with workspace replacement.
    let releaseCacheLock = null;
    if (globalThis.navigator?.locks) {
      releaseCacheLock = await new Promise((resolve, reject) => {
        const held = globalThis.navigator.locks.request('karto-device-cache', { ifAvailable: true }, lock => {
          if (!lock) { reject(Error('Выполняется очистка кэша устройства. Дождись её завершения и повтори.')); return; }
          return new Promise(done => resolve(() => { done(); return held; }));
        }).catch(reject);
      });
    }
    const snapshotProof = () => JSON.stringify({
      clientId: manager.view().clientId,
      wsAccount: sync.context?.accountId || '',
      wsEpoch: sync.context?.connectionEpoch ?? null,
      accounts: manager.list().map(a => {
        const v = a.session.view();
        return [a.id, v.status, v.generation];
      }),
    });
    const initialProof = snapshotProof();
    const resumeSync = sync.freezeForReplace?.() || (() => {});
    workspaceReplaceActive = true;
    return {
      check() {
        if (editor.has()) throw Error('Открыта вкладка Google Drive. Подготовь замену заново.');
        const mv = manager.view();
        if (mv.batch || mv.authorization?.busy || manager.list().some(a => a.operation)) {
          throw Error('Началась операция Google Drive. Подготовь замену заново.');
        }
        const err = sync.activeOperationError?.();
        if (err) throw Error(err);
        if (snapshotProof() !== initialProof) {
          throw Error('Сеанс Google Drive изменился после подготовки. Подготовь замену заново.');
        }
      },
      async release() {
        workspaceReplaceActive = false;
        try { resumeSync(); } finally { if (releaseCacheLock) await releaseCacheLock(); }
      },
    };
  };
  host.stopCloudForReplace = () => {
    workspaceReplaceActive = false;
    sync.stopForReplace?.();
    manager.close();
  };

  async function perform(row,task,action) {
    const ctx = sync.context;
    if (!ctx || multi.active(row.key) || operations.has(row.key) || ctx.busy.has(row.key) || ctx.removingKeys?.has(row.key)) return;
    if (!row.device && !sync.online) {
      ctx.errors.set(row.key,navigator.onLine ? 'Подключи Google Drive в настройках.' : 'Для загрузки нужен интернет.');
      host.notify(ctx.errors.get(row.key));
      update();
      return;
    }
    const controller = new AbortController();
    operations.set(row.key,controller);
    if (task === 'Открываем…' || task === 'Обновляем…') {
      opening?.abort();
      opening = controller;
    }
    const epoch = ctx.connectionEpoch;
    const signal = AbortSignal.any([ctx.controller.signal,controller.signal]);
    host.dismissNotice();
    ctx.busy.set(row.key,task);
    ctx.errors.delete(row.key);
    update();
    try {
      await action(ctx,signal);
      if (!signal.aborted) await sync.readProject(ctx,row.projectId,false);
      storage.schedule();
    } catch (error) {
      if (!signal.aborted && epoch === ctx.connectionEpoch) {
        ctx.errors.set(row.key,advice(error));
        host.notify(advice(error));
      }
    } finally {
      if (opening === controller) opening = null;
      operations.delete(row.key);
      ctx.busy.delete(row.key);
      if (ctx === sync.context) update();
    }
  }
  async function exportRow(row,format) {
    const name = sync.projects().find(p => p.id === row.projectId)?.name;
    if (row.local) {
      try { await host.exportSnapshot(format,row.local,name); }
      catch (error) { host.notify(advice(error)); }
    } else if (row.busy && (row.work?.dirty || row.remote?.cached)) {
      const ctx = sync.context;
      try {
        const signal = ctx.controller.signal;
        const data = await ctx.library.exportSource(row.remote,signal,{preferDevice:true,deviceOnly:true});
        signal.throwIfAborted();
        await editor.exportCopy(format,sync.decorate(data,row.remote),name,signal);
      } catch (error) { if (ctx === sync.context) host.notify(advice(error)); }
    } else await perform(row,'Готовим экспорт…',async (ctx,signal) => {
      const data = sync.decorate(await ctx.library.exportSource(row.remote,signal,{preferDevice:true}),row.remote);
      await editor.exportCopy(format,data,name,signal);
    });
  }
  function fromTemplate(row) {
    if (row.local) return host.card(row.local);
    return perform(row,'Создаём карточку…',async (ctx,signal) => {
      const decoded = sync.decorate(await ctx.library.exportSource(row.remote,signal,{preferDevice:true}),row.remote);
      signal.throwIfAborted();
      await host.templateCard(decoded,row.projectId,signal,ctx);
    });
  }
  function open(row) {
    if (sync.context?.removingKeys?.has(row.key)) return;
    const existing = editor.sessionFor(sync.context,row.projectId,row.docId);
    if (existing) { opening?.abort(); host.activate(existing.id); return; }
    if (row.conflict && !row.local) {
      void conflictDialog.open(row);
      return;
    }
    if (row.local) {
      if (row.outdated && sync.online) {
        void perform(row,'Обновляем…',async (ctx,signal) => {
          await sync.updateOutdated(row,signal);
          const freshLocal = host.localDocs().find(d => d.id === row.docId);
          if (freshLocal && !signal.aborted) host.localOpen(freshLocal);
        });
        return;
      }
      if (row.outdated && !sync.online) {
        host.notify('Открыта версия на устройстве. В облаке есть более новая.');
      }
      opening?.abort();
      host.localOpen(row.local);
      return;
    }
    void perform(row,'Открываем…',(ctx,signal) =>
      editor.open(row.remote,ctx.projects.get(row.projectId),signal,true));
  }
  let removing = false;
  async function discardUnfinished(plan) {
    if (removing) return;
    removing = true;
    update();
    try {
      await sync.discardUnstartedRemoval(plan);
      removalFeedback.delete(feedbackKey(plan));
      host.notify('Незавершённое удаление отменено.');
    } catch (error) {
      host.notify(advice(error));
    } finally { removing = false; update(); }
  }
  async function reconfirmUnfinished(plan) {
    if (removing) return;
    let info;
    try {
      info = await sync.inspectIncompleteRemoval(plan);
    } catch (error) {
      host.notify(advice(error));
      return;
    }
    const title = node('h2','Подтвердить удаление новых файлов?');
    title.id = 'ws-question';
    const cancel = button('close','Отмена',() => deletion.close());
    const accept = button('trash','Удалить подтверждённый список',async () => {
      deletion.close();
      if (removing) return;
      removing = true;
      update();
      try {
        await sync.reconfirmRemoval(plan,info.extraFiles.map(f => f.id));
        removalFeedback.delete(feedbackKey(plan));
        if (plan.mode === 'project') { project = null; host.filter('all'); }
        host.notify(plan.mode === 'project' ? 'Проект удалён.' : 'Удаление завершено.');
      } catch (error) {
        const text = advice(error);
        const msg = 'Удаление не завершено. '+text;
        removalFeedback.set(feedbackKey(plan),{
          detail:text,code:error?.code,canDiscard:!!error?.canDiscard,canReconfirm:!!error?.canReconfirm,
        });
        host.notify(msg);
      } finally { removing = false; update(); }
    },'ws-danger');
    const actions = node('footer');
    actions.append(cancel,accept);
    deletion.replaceChildren(
      title,
      node('strong','«'+(plan.title || 'Проект')+'»'),
      node('p','После начала удаления в Google Drive появились новые файлы ('+info.extraFiles.length+'). Всего осталось файлов: '+info.files.length+'.'),
      node('p','Новые файлы не удаляются автоматически. Подтверди удаление всего оставшегося списка или нажми «Отмена».'),
      actions,
    );
    deletion.showModal();
    cancel.focus();
  }
  async function remove(options) {
    const independent = options.mode === 'project' && options.confirmedLocal;
    if (!independent && removing) return host.notify('Другое удаление ещё выполняется. Проверь список операций.');
    if (!independent) removing = true;
    const job = options.mode === 'project' || options.resume ? {
      mode:options.mode === 'project' ? 'project-delete' : 'resume-delete',
      label:(options.mode === 'project' ? 'Удаление проекта' : 'Удаление')+' · '+(options.title || 'Проект'),
      total:1,success:0,skips:[],failed:[],finished:false,stage:'Проверяем данные…',
    } : null;
    const repaintJob = job && multi.trackJob ? multi.trackJob(job) : () => {};
    update();
    try {
      await sync.remove(options);
      removalFeedback.delete(feedbackKey(options));
      if (job) { job.success = 1; job.stage = ''; job.result = 'Готово'; job.finished = true; repaintJob(); }
      if (options.mode === 'project') { project = null; host.filter('all'); }
      host.notify(options.mode === 'detach' ? 'Документ сохранён только на устройстве.' :
        options.mode === 'device' ? 'Документ остался в Google Drive.' : options.mode === 'project' ? 'Проект удалён.' : 'Документ удалён.');
    } catch (error) {
      if (error?.code && options.queued && options.resume?.ticket && ['auth_expired','auth_required','offline'].includes(error.code)) {
        if (job) {
          job.stage = 'Ожидает подключения Google Drive';
          job.result = 'Ожидает подключения Google Drive';
          job.finished = true;
          repaintJob();
        }
        host.notify('Операция поставлена в очередь и ожидает подключения Google Drive.');
        return;
      }
      const text = advice(error);
      const msg = 'Удаление не завершено. '+text;
      if (options.resume || options.mode === 'project') {
        removalFeedback.set(feedbackKey(options),{
          detail:text,code:error?.code,canDiscard:!!error?.canDiscard,canReconfirm:!!error?.canReconfirm,
        });
      }
      if (job) {
        job.failed.push({title:options.title || 'Проект',message:text});
        job.stage = '';
        job.finished = true;
        repaintJob();
      }
      host.notify(msg);
      if (error?.code === 'remote_removal_in_progress' && options.mode === 'project') {
        const latest = sync.projects().find(p => p.id === options.projectId);
        if (latest) confirmProject(latest);
      }
    } finally { if (!independent) removing = false; update(); }
  }
  async function removeDocument(row,mode) {
    const ctx = sync.context;
    const session = editor.sessionFor(ctx,row.projectId,row.docId);
    if (multi.active(row.key) || operations.has(row.key)) return host.notify('Дождись завершения операции над документом.');
    if (mode === 'delete' && (unpublished(row) || row.local && !row.cloud && !row.linked && await sync.isPurelyLocalDoc(row.projectId,row.docId))) {
      if (ctx !== sync.context) return;
      const discardTabs = host.deletionSnapshot(row.projectId,new Set([row.docId]));
      if (discardTabs === null) return host.notify('Заверши редактирование или предпросмотр документа.');
      if (!confirm('«'+row.title+'»\n\nУдалить единственный экземпляр с устройства? Облачной копии нет. Вкладка закроется, несохранённые правки будут потеряны. Отменить удаление нельзя.')) return;
      try {
        await sync.removeLocalDocument(row,discardTabs);
        host.notify('Документ удалён.');
      } catch (error) { host.notify('Удаление не завершено. '+advice(error)); }
      return;
    }
    if (row.conflict) return conflictDialog.open(row);
    const tabUnsettled = session ? !host.tabSyncState(session.id).clean : host.unsettled(row.projectId,new Set([row.docId]));
    const canDiscardLinkedTab = mode === 'delete' && row.local && !session && sync.online;
    let discardTabs;
    if (canDiscardLinkedTab && tabUnsettled) {
      discardTabs = host.deletionSnapshot(row.projectId,new Set([row.docId]));
      if (discardTabs === null) return host.notify('Заверши редактирование или предпросмотр документа.');
    }
    if ((row.pending || row.attention || row.outdated) && !(mode === 'delete' && discardableUpload(row)) ||
        tabUnsettled && discardTabs == null) {
      return host.notify('Копии различаются или отправка ещё не подтверждена. Проверь версии или экспортируй доступную копию.');
    }
    if (mode !== 'delete' && !sync.online)
      return host.notify('Для проверки оставшейся копии нужен Google Drive. Можно экспортировать документ на устройство.');
    const offlineHint = row.cloud && !sync.online ? '\n\nСейчас нет подключения к Google Drive — удаление будет поставлено в очередь до восстановления подключения.' : '';
    const what = mode === 'detach' ? 'Переместить все версии и миниатюры в корзину Google Drive? На устройстве останется редактируемый документ. Автоматическая отправка отключится для него.' :
      mode === 'device' ? 'Удалить документ с устройства, включая офлайн-копию? Документ останется в Google Drive.' :
      row.cloud ? 'Удалить документ полностью? Все версии и миниатюры попадут в корзину Google Drive. Отменить удаление в редакторе нельзя. '+
        (row.device ? 'Копия на этом устройстве будет удалена.' : 'На этом устройстве копии нет.') :
      'Удалить единственный экземпляр с устройства? Облачной копии нет. Отменить удаление нельзя.';
    const discardHint = discardTabs != null ? ' Вкладка закроется, несохранённые правки будут безвозвратно потеряны.'
      : discardableUpload(row) ? ' Неотправленные правки будут безвозвратно потеряны.' : '';
    if (!confirm('«'+row.title+'»\n\n'+what+discardHint+offlineHint+(session ? ' Открытая вкладка документа закроется.' : ''))) return;
    if (session && !await host.close(session.id)) return;
    if (ctx === sync.context && mode === 'delete') return multi.deleteOne(row, { queued: true, ...(discardTabs != null ? { discardTabs } : {}) });
    if (ctx === sync.context) void remove({mode,projectId:row.projectId,rows:[row],title:row.title,queued:true});
  }
  const deletion = node('dialog',null,'ws-confirm');
  deletion.id = 'workspaceDelete';
  deletion.setAttribute('aria-labelledby','ws-question');
  document.body.append(deletion);
  function confirmProject(selected) {
    const ctx = sync.context;
    const liveLocal = host.projectList().find(p => p.id === selected.id);
    const confirmedProject = liveLocal ? structuredClone(liveLocal) : null;
    const rows = sync.rows().filter(r => r.projectId === selected.id);
    const local = rows.filter(r => r.device).length, cloud = rows.filter(r => r.cloud).length;
    const metaId = ctx?.projects.get(selected.id)?.metaId;
    const remoteHint = ctx?.removalHints?.get(selected.id);
    const discardTabs = host.deletionSnapshot(selected.id);
    const discard = host.unsettled(selected.id) || rows.some(discardableUpload) || rows.some(unpublished);
    const blocked = ctx?.metaErrors.has(selected.id) || ctx?.projects.get(selected.id)?.metaError ||
      (discardTabs == null && host.unsettled(selected.id)) || rows.some(r => multi.active(r.key) ||
        !unpublished(r) && !discardableUpload(r) && (r.pending || r.busy || r.attention || r.outdated || r.linked && !r.cloud));
    const online = ctx?.projects.has(selected.id) || cloud;
    let confirmedLocal = false;
    const title = node('h2','Удалить проект?');
    title.id = 'ws-question';
    const cancel = button('close','Отмена',() => deletion.close());
    const accept = button('trash',remoteHint ? 'Завершить удаление' : 'Удалить проект',() => {
      deletion.close();
      if (ctx === sync.context) void remove({
        mode:'project',
        projectId:selected.id,
        confirmedLocal,discardTabs:discardTabs ?? undefined,
        localProject:confirmedProject,
        metaId,
        rows,
        title:selected.name,
        queued:true,
        ...(remoteHint ? {
          completeRemoteRemoval:true,
          expectedRemainingDocIds:remoteHint.remainingDocIds,
        } : {}),
      });
    },'ws-danger');
    accept.disabled = true;
    const warning = node('p',blocked ? 'Не удалось подтвердить состав проекта. Проверь конфликты и незавершённые операции. Доступные документы можно экспортировать.' :
      online && !sync.online ? 'Подключи Google Drive для проверки версий.' :
      remoteHint ? 'Удаление этого проекта начато на другом устройстве. В Drive осталось документов: '+remoteHint.remainingDocs+'. Проверь устройство…' :
      'Проверяем сохранённые версии и очередь отправки…',blocked ? 'ws-error' : '');
    const actions = node('footer');
    actions.append(cancel,accept);
    deletion.replaceChildren(title,node('strong','«'+selected.name+'» · '+number(remoteHint ? remoteHint.remainingDocs : rows.length)),
      node('p',host.projectList().includes(selected) ? 'На устройстве будут удалены проект, его ресурсы и документы ('+local+').' :
        local ? 'На устройстве будут удалены загруженные копии ('+local+').' : 'На устройстве копий нет.'),
      node('p',online ? 'В Google Drive ('+ctx.account.name+') проект исчезнет из библиотеки. Все версии и миниатюры ('+number(remoteHint ? remoteHint.remainingDocs : cloud)+'), название и обложка попадут в корзину. Служебные папки останутся.' : 'Облачные копии не затрагиваются.'),
      warning,actions);
    deletion.showModal();
    cancel.focus();
    if (blocked || online && !sync.online) return;
    sync.checkDeletion(selected.id,rows,confirmedProject).then(localOnly => {
      confirmedLocal = localOnly && !online && !remoteHint;
      if (ctx !== sync.context) { deletion.close(); return; }
      if (!online && !confirmedLocal) {
        warning.textContent = 'Обнаружены записи Drive. Выбери исходный аккаунт и обнови список копий.';
        return;
      }
      warning.textContent = remoteHint
        ? 'На другом устройстве остались незавершённые данные проекта ('+remoteHint.remainingDocs+'). Нажми «Завершить удаление».'
        : discard ? 'Открытые вкладки закроются. Неотправленные и несохранённые правки будут потеряны. Удаление необратимо. ZIP-копии сохранятся.'
        : 'Удаление необратимо. ZIP-копии сохранятся.';
      accept.disabled = false;
    },error => { warning.textContent = advice(error); warning.className = 'ws-error'; });
  }
  function editTitle(row,label) {
    if (label.querySelector('textarea') || !label.isConnected) return;
    const ctx = sync.context;
    if (row.conflict || row.changed || ctx?.removingKeys?.has(row.key))
      return host.notify('Сначала проверь версии документа и дождись завершения удаления.');
    const resolve = row.titleState?.conflict;
    if (resolve && !confirm('Названия изменены одновременно. На устройстве «'+row.title+'». В Drive '+row.titleState.versions.map(v=>'«'+v.title+'»').join(', ')+'. Ввести общее название?')) return;
    const input = node('textarea');
    input.className = 'project-title-edit';
    input.setAttribute('aria-label','Название документа');
    input.rows = 2;
    input.maxLength = 180;
    input.enterKeyHint = 'done';
    let original = row.title;
    let loading = !row.local && row.remote?.titleTruncated && !row.remote.fullTitle && !row.titleState?.title && !row.work?.summary;
    input.value = original;
    const hint = node('small','Получаем полное название…');
    hint.setAttribute('role','status');
    let typedEarly = false;
    input.oninput = () => { if (loading) typedEarly = true; };
    const buttons = node('div',null,'ws-name-actions');
    const cancel = button('close','Отмена',() => finish(false));
    const accept = button('check','Готово',() => finish(true),'primary');
    buttons.append(cancel,accept);
    buttons.onpointerdown = e => e.preventDefault();
    let done = false;
    if (loading) {
      accept.disabled = true;
      ctx.library.historicalTitle(row.remote,ctx.controller.signal).then(title => {
        if (ctx !== sync.context) return;
        const latest = sync.lookup(row.projectId,row.docId);
        if (latest?.remote?.sourceSha256 !== row.remote.sourceSha256 || latest.titleState?.version !== row.titleState?.version)
          throw Error();
        latest.remote.fullTitle = title;
        row.title = original = title;
        if (done || !input.isConnected) return;
        if (!typedEarly) {
          input.value = title;
          if (document.activeElement === input) input.select();
          hint.remove();
        } else hint.textContent = 'Исходное имя «'+title+'». Подтверди новое имя явно.';
        loading = false;
        accept.disabled = false;
      }).catch(() => {
        hint.textContent = sync.online ? 'Не удалось проверить полное название. Обнови каталог.' : 'Полное название недоступно без сети.';
      });
    }
    async function finish(commit,blur = false) {
      if (done || input.disabled) return;
      const title = input.value.trim();
      if (commit && loading && !blur) return;
      if (loading || typedEarly && (blur || title === row.remote.title+'…')) commit = false;
      if (commit && (!title || title.length > 180)) {
        host.notify('Введи название от 1 до 180 символов.');
        input.focus();
        return;
      }
      done = true;
      input.disabled = true;
      try {
        if (ctx === sync.context && commit && (title !== original || resolve)) await sync.rename(row,title,{resolve});
      } catch (error) { host.notify(advice(error)); }
      if (!label.isConnected) return;
      label.replaceChildren(document.createTextNode(row.title));
      lastGridKey = '';
      if (host.home()) host.render();
    }
    input.onkeydown = e => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' || e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void finish(e.key === 'Enter');
      }
    };
    input.onblur = e => { if (!buttons.contains(e.relatedTarget)) void finish(true,true); };
    label.replaceChildren(input,buttons);
    if (loading) label.append(hint);
    input.focus();
    input.select();
    buttons.scrollIntoView({block:'nearest'});
  }
  function details(row,anchor,card,exporting = false,targets = multi.targets(row)) {
    const group = targets.length > 1;
    const ctx = sync.context, r = row.remote;
    const info = node('section');
    menu.replaceChildren(info);
    const heading = node('strong',row.title);
    if (group) heading.textContent = 'Выбрано '+number(targets.length);
    heading.title = heading.textContent;
    heading.tabIndex = 0;
    heading.onclick = () => heading.classList.toggle('expanded');
    heading.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); heading.click(); } };
    info.append(heading);
    if (!group) info.append(node('p',kind(row)+' · '+row.width+' × '+row.height),
      node('p',row.failure || (row.conflict ? (row.conflictKind === 'deleted' ? 'Документ удалён в Google Drive. Сохрани копию или проверь статус.' : 'Есть конфликт версий. Сравни варианты перед выбором.') :
        row.changed ? 'Локальный документ изменён вне синхронизации.' : row.busy || storageLabel(row)),'ws-'+row.status));
    if (!group && row.pending && row.attention) info.append(node('p','Есть неотправленные правки на устройстве.'));
    if (!group) info.append(node('p','Изменён '+when(row.updatedAt)));
    const item = (symbol,text,fn,style) => {
      const b = button(symbol,text,() => { menu.close(); if (ctx === sync.context) fn(); },style);
      info.append(b);
      return b;
    };
    const divider = () => info.append(node('hr'));
    const storage = [];
    const store = (...args) => storage.push(() => item(...args));
    const eligible = (mode,format) => targets.filter(r=>!multi.reason(mode,r,format)).length;
    const label = (name,n) => n === targets.length ? name : name+' · '+n+' из '+targets.length;
    const exportMenu = () => item('save','Экспорт',() => details(row,anchor,card,true,targets),'ws-export').setAttribute('aria-label','Экспорт');
    if (exporting) {
      item('back','Назад',() => details(row,anchor,card,false,targets));
      divider();
      const save = (name,format,batchFormat = format) => {
        if (!group) return item('save',name,() => exportRow(row,format));
        const n = eligible('export',batchFormat);
        if (n) item('save',label(name,n),() => multi.exportGroup(targets,batchFormat));
      };
      if (group) info.append(node('p','ZIP · PNG включает все холсты. До 96 МБ и 2 000 файлов.'));
      save(!group && row.slideCount > 1 ? 'PNG · выбрать холсты серии' : 'PNG','png');
      save('Документ .kartodoc','native','kartodoc');
      save('Документ JSON','json');
      if (group || row.local) save(group ? 'Для Figma .kartofx' : 'Для Figma','figma','kartofx');
    } else if (group) {
      const action = (symbol,mode,style) => {
        const n = eligible(mode);
        if (n) return item(symbol,label(multi.actions[mode],n),()=>multi.ask(mode,targets),style);
      };
      action('edit','rename');
      action('copy','duplicate');
      if (eligible('export')) exportMenu();
      if (['upload','pin','unpin','detach','device'].some(mode=>eligible(mode))) divider();
      const upload = action('cloud','upload');
      if (upload) sync.preferences().then(prefs=>{
        const n = targets.filter(r=>!multi.reason('upload',r) && !prefs.get(r.projectId)?.has(r.docId)).length;
        if (!n) upload.remove();
        else upload.querySelector('span').textContent = label(multi.actions.upload,n);
      }).catch(()=>{ upload.disabled = true; });
      action('pin','pin');
      action('refresh','unpin');
      action('cloud','detach');
      action('device','device');
      if (eligible('delete')) { divider(); action('trash','delete','ws-danger'); }
    } else {
      item('edit','Переименовать',() => {
        multi.clear();
        if (!card?.isConnected) {
          page = Math.floor(multi.index(row)/pageSize);
          host.render();
          card = [...grid.querySelectorAll('.ws-card')].find(el=>el.dataset.key === row.key);
        }
        if (card) editTitle(row,card.querySelector('.project-title'));
      });
      if (row.titleError && row.titleState?.pending && !row.titleState.conflict)
        item('refresh','Повторить отправку названия',() => sync.retryTitle(row));
      if (row.conflict && !row.busy) item('alert','Разрешить конфликт',() => void conflictDialog.open(row));
      if (row.outdated && row.local && !row.busy) item('device','Открыть версию с устройства',() => {
        const live = sync.lookup(row.projectId,row.docId);
        if (!live?.local || live.busy) return host.notify('Документ изменился. Открой меню повторно.');
        host.localOpen(live.local);
        host.notify('Открыта локальная версия. В Drive есть более новая.');
      });
      if (row.outdated && sync.online && !row.busy) item('refresh','Обновить с облака',() => void perform(row,'Обновляем…',async (ctx,signal) => { await sync.updateOutdated(row,signal); }));
      if (row.busy && operations.has(row.key) && !row.local) item('close','Отменить',() => operations.get(row.key)?.abort());
      else if (row.device || sync.online) item('right','Открыть',() => open(row));
      if (ctx && (row.cloud || row.remote)) item('clock','История версий',() => void historyDialog.open(row));
      if (ctx && !sync.online && navigator.onLine) store('user','Подключить Drive',() => reconnect(ctx));
      if (row.local) {
        const act = value => host[value](row.local);
        if (row.docType === 'template') item('plus','Создать карточку',() => act('card'));
        if (row.conflict || row.outdated || row.pending || row.changed)
          info.append(node('p','Для копии и экспорта используется сохранённая версия на устройстве.'));
        item('copy','Дублировать',() => act('duplicate'));
        if (row.busy) exportMenu();
        if (ctx && !row.busy && !row.conflict && (!row.linked || row.contentPending || row.changed || ctx.errors.has(row.key))) {
          store('cloud',!row.linked || row.changed ? 'Сохранить в облаке' : 'Повторить отправку',() => {
            if (!row.linked || row.changed) {
              if (!confirm('Сохранить «'+row.title+'» в Google Drive ('+ctx.account.name+') и отправлять последующие изменения?')) return;
            }
            if (ctx === sync.context) void sync.retry(row.local);
          });
        }
        if (!ctx) store('cloud','Сохранить в облаке',() => host.show('settings'));
      } else if (!row.busy) {
        if (row.work?.dirty && (row.conflict || row.outdated || row.pending || row.changed))
          info.append(node('p','Для копии и экспорта используется черновик на устройстве.'));
        const cache = () => perform(row,'Проверяем…',async (ctx,signal) => {
          const work = editor.sessionFor(ctx,r.projectId,r.docId) || ctx.library.workingCopy(r.projectId,r.docId);
          await work.pin(r,!row.pinned,signal);
        });
        if (row.work?.dirty && sync.online && !row.conflict && !editor.owns(ctx,row))
          store('refresh','Повторить отправку',() => sync.retryDraft(row));
        if (!row.conflict && (row.device || sync.online))
          store('pin',row.pinned ? 'Разрешить автоматическую очистку' : 'Сохранить на устройстве',cache);
        if (row.docType === 'template' && !row.conflict && !row.contentPending && !row.titleState?.conflict && (r.cached || sync.online) && sync.projects().some(p => p.id === row.projectId))
          item('plus','Создать карточку',() => fromTemplate(row));
        if (!row.conflict && !row.contentPending && !row.titleState?.conflict && (r.cached || sync.online) && sync.projects().some(p => p.id === row.projectId))
          item('copy','Создать копию на устройстве',() => {
            const id = row.projectId;
            if (!confirm('Создать независимую копию в проекте «'+ctx.projects.get(id).name+'»?')) return;
            void perform(row,'Копируем…',async (ctx,signal) => {
              const decoded = sync.decorate(await ctx.library.exportSource(r,signal,{preferDevice:true}),r);
              await host.copy(decoded,id,signal,() => {});
              host.finishCopies();
            });
          });
      }
      if (row.busy && !row.local && (row.work?.dirty || r?.cached)) exportMenu();
      if (!row.busy) {
        divider();
        exportMenu();
        if (row.cloud && row.device) store('device','Удалить с устройства',() => removeDocument(row,'device'));
        if (row.cloud && row.device) store('cloud','Удалить из облака',() => removeDocument(row,'detach'));
        if (storage.length) { divider(); storage.forEach(add => add()); }
        if (row.cloud || unpublished(row) || !row.linked && !r) {
          divider();
          item('trash',row.cloud ? row.device ? 'Удалить везде' : 'Удалить из облака' : 'Удалить с устройства',
            () => removeDocument(row,'delete'),'ws-danger').dataset.projectact = 'delete';
        }
      }
    }
    item('close','Закрыть',() => {});
    menu.showModal();
    info.querySelector('button')?.focus();
    menu.scrollTop = 0;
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
    const projects = new Map(sync.projects().map(p => [p.id,p]));
    for (const p of ctx?.projects.values() || []) if (!projects.has(p.projectId))
      projects.set(p.projectId,{id:p.projectId,name:p.name,unavailable:true});
    if ((initialized && lastLocal !== host.current() && (project || type !== 'all')) || type === 'resource')
      project = host.current();
    lastLocal = host.current();
    initialized = true;
    if (!projects.has(project)) project = null;
    if (host.current() && !projects.has(host.current())) host.activateProject(null);
    const selected = projects.get(project);
    const emptyWorkspace = !projects.size && !ctx?.loading;
    hub.querySelector('.project-tabs').classList.toggle('hidden',emptyWorkspace);
    hub.querySelector('.project-hub-controls').classList.toggle('hidden',emptyWorkspace);
    hub.querySelector('.project-hub-top').classList.toggle('hidden',emptyWorkspace);
    const rows = sync.rows();
    status(rows);
    const scroll = chooser.scrollLeft;
    chooser.replaceChildren();
    const byProject = new Map();
    for (const row of rows) {
      if (!byProject.has(row.projectId)) byProject.set(row.projectId,[]);
      byProject.get(row.projectId).push(row);
    }
    for (const p of [{id:null,name:'Все проекты'},...distinguish([...projects.values()],'name')]) {
      const title = p.name+(p.position ? ' · '+p.position : '');
      const choice = button(!p.id ? 'grid' : ctx?.projects.has(p.id) ? 'cloud' : 'folder',title,() => {
        if (p.unavailable) return host.notify('Проект недоступен. Проверь папки и обнови Google Drive.');
        project = p.id;
        search.value = '';
        host.select(p.id || host.current());
      },'project-choice');
      const cover = node('span',null,'project-choice-cover');
      const caption = choice.querySelector('span');
      caption.className = 'project-choice-name';
      cover.append(choice.querySelector('svg'));
      choice.prepend(cover);
      if (p.cover) {
        const image = node('img');
        image.loading = 'lazy';
        image.alt = '';
        image.src = p.cover;
        choice.querySelector('svg').replaceWith(image);
      }
      if (p.id && ctx) {
        const docs = byProject.get(p.id) || [];
        const remote = ctx.projects.get(p.id);
        const state = remote?.ambiguous || remote?.missingRemote || docs.some(r => r.attention) ? 'error' :
          docs.some(r => r.busy || r.pending) ? 'pending' : docs.some(r => r.cloud) || remote ?
          docs.length && docs.every(r => r.cloud && r.device) ? 'both' : 'cloud' : 'local';
        const badge = node('span',null,'ws-project-badge ws-'+state);
        badge.title = state === 'cloud' ? 'Проект в Drive · '+number(docs.filter(d => d.cloud).length)+' в облаке' : labels[state];
        badge.innerHTML = icon(symbols[state]);
        choice.title += ' · '+badge.title;
        choice.append(badge);
      }
      choice.classList.toggle('active',p.id === project);
      choice.setAttribute('aria-current',String(p.id === project));
      chooser.append(choice);
    }
    chooser.scrollLeft = scroll;
    if (project !== shownProject) {
      shownProject = project;
      requestAnimationFrame(revealProject);
    }
    const heading = hub.querySelector('.project-hub-heading');
    heading.hidden = !selected;
    $('#projectRenameBtn').hidden = $('#projectCoverBtn').hidden = !!selected?.unavailable;
    const headingName = $('#activeProjectName');
    if (selected && headingName) headingName.textContent = selected.name;
    $('#projectDeleteBtn').onclick = () => selected && confirmProject(selected);
    density.hidden = mode === 'list';
    layout();
    const resource = type === 'resource';
    controls.classList.toggle('hidden',resource);
    const target = localName() || (!project && sync.projects().length ? 'Выбери проект' : '');
    if (target) {
      const create = $('#createTemplateBtn');
      if (type === 'all') create.title = 'Создать документ';
      create.title += ' · '+target;
      create.setAttribute('aria-label',create.title);
    }
    const actions = $('#docLibraryActions');
    actions.classList.toggle('hidden',resource || !target);
    hub.querySelector('[data-filter=resource]').hidden = !target;
    if (grid.querySelector('.project-title-edit') && !resource) return;
    if (resource) {
      multi.view([],{type},rows);
      lastGridKey = '';
      images?.close();
      pages.replaceChildren();
      return;
    }
    resModule.resourcesUI.clearSelection(true);
    for (const b of $('#libraryViewControls').querySelectorAll('[data-library-view]')) b.hidden = false;
    const options = {query:search.value,sort:sort.value,storage:filter.value,project,type};
    const token = JSON.stringify(options);
    if (token !== lastQuery) { page = 0; lastQuery = token; }
    const rendered = browse(rows,options);
    multi.view(rendered,options,rows);
    const total = Math.ceil(rendered.length/pageSize);
    page = Math.max(0,Math.min(page,total-1));
    const pageRows = rendered.slice(page*pageSize,(page+1)*pageSize);
    const gridKey = JSON.stringify([
      token, mode, page, total, rendered.length, emptyWorkspace, !!ctx?.loading, !!target,
      pageRows.map(r => [
        r.key, r.status, r.title, r.updatedAt, r.slideCount, r.width, r.height,
        r.busy || '', r.failure || '', r.conflict, r.outdated, r.pinned, r.pending, r.contentPending, ctx?.titleSending.has(r.key),
        r.remote?.revisionId || '', r.remote?.thumbFileId || '',
        r.local ? signature(r.local) : '',
        projects.get(r.projectId)?.name || '',
      ]),
    ]);
    if (gridKey === lastGridKey && grid.childElementCount > 0) return;
    lastGridKey = gridKey;
    const homeMain = $('#homeMain');
    const savedMainScroll = homeMain?.scrollTop || 0;
    images?.close();
    pages.replaceChildren();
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
    for (const row of pageRows) {
      const card = node('article',null,'project-card ws-card');
      card.dataset.storage = row.status;
      card.dataset.key = row.key;
      if (row.local) card.dataset.docid = row.docId;
      const frame = node('div',null,'project-thumb');
      frame.tabIndex = 0;
      frame.setAttribute('role','button');
      frame.setAttribute('aria-label','Открыть '+row.title+' · '+labels[row.status]);
      frame.dataset.projectact = 'open';
      const depth = Math.min(row.slideCount || 1,3);
      frame.onclick = e => { e.stopPropagation(); open(row); };
      if (depth > 1) frame.classList.add('ws-stack');
      for (let i=depth-1;i>=0;i--) {
        const layer = node('span',null,'ws-layer');
        layer.style.setProperty('--offset',i-(depth-1)/2);
        layer.style.setProperty('--ratio',row.width/row.height);
        frame.append(layer);
        if (row.local) host.localCover(row.local,layer,mode === 'list' || i ? 256 : 640,i);
        else if (!i) layer.append(preview(row.remote,images));
        else if (row.remote.extraThumbs?.[i-1])
          layer.append(preview({...row.remote,thumbFileId:row.remote.extraThumbs[i-1]},images));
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
      title.dataset.rename = 'doc';
      title.ondblclick = e => {
        e.stopPropagation();
        if (!e.target.closest('textarea,button')) editTitle(row,title);
      };
      const meta = node('div',null,'project-meta');
      const date = when(row.updatedAt);
      meta.title = 'Создан '+when(row.createdAt)+' · Изменён '+date;
      const label = row.conflict ? 'Конфликт' : row.status === 'error' ? 'Проверить' : row.status === 'pending' ? ctx?.titleSending.has(row.key) ? 'Отправляем' : 'Ожидает' :
        row.status === 'outdated' ? 'Обновить' : row.status === 'cloud' ? 'В облаке' : row.status === 'pinned' ? 'Офлайн' : row.status === 'both' && !row.local ? 'Временно' : date.split(',')[0];
      const badge = node('span',null,'ws-status ws-'+row.status);
      badge.innerHTML = icon(symbols[row.status]);
      badge.append(document.createTextNode(label));
      badge.title = row.failure || (row.conflict ? 'Есть конфликт версий. Нажми для сравнения.' : storageLabel(row));
      badge.setAttribute('aria-label',badge.title);
      if (row.conflict) {
        badge.style.cursor = 'pointer';
        badge.onclick = e => { e.stopPropagation(); void conflictDialog.open(row); };
      }
      const more = button('more','Действия · '+row.title,() => details(row,more,card),'ws-more');
      more.setAttribute('aria-haspopup','dialog');
      const projectName = projects.get(row.projectId)?.name;
      meta.append(badge,node('span',project ? row.width+' × '+row.height : projectName,'ws-project'));
      if (mode === 'list') {
        badge.lastChild.textContent = ['local','both'].includes(row.status) ? badge.title : label;
        meta.append(node('span',date+' · '+row.width+' × '+row.height,'ws-dimensions'));
        if (project) meta.querySelector('.ws-project').remove();
      }
      card.append(frame,title,meta,more);
      card.oncontextmenu = e => { e.preventDefault(); details(row,more,card); };
      fragment.append(card);
    }
    if (!rendered.length) {
      const empty = node('div',null,'empty-state');
      empty.append(node('strong',ctx?.loading ? 'Загружаем список…' : emptyWorkspace ? 'Пока нет проектов' : 'Здесь пока нет документов'));
      if (!emptyWorkspace && (search.value || filter.value !== 'all')) empty.append(button('refresh','Сбросить фильтры',() => {
        search.value = ''; filter.value = 'all'; host.filter('all');
      }));
      else if (!ctx?.loading) {
        if (target) empty.append(node('p','Нажми «+», чтобы создать документ.'));
        else empty.append(button('plus','Создать проект',() => $('#createProjectBtn').click(),'btn btn-primary'));
      }
      fragment.append(empty);
    }
    grid.replaceChildren(fragment);
    multi.paint();
    if (homeMain && savedMainScroll) homeMain.scrollTop = savedMainScroll;
  }
  document.addEventListener('karto-screen-change',() => {
    opening?.abort();
  });
  host.storage = Object.assign(sync,{render,open,fromTemplate,exportRow,openConflict:row => conflictDialog.open(row)});
  document.addEventListener('karto-workspace-ready',() => host.filter('all'),{once:true});
  return sync;
}
