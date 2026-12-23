import { icon } from './library-view.mjs';
import { installLibrary } from './library-ui.mjs';
import { storageRow, modal, tabs, pager } from '../../backup/dialog.mjs';
import { CLIENT_ID_KEY, validClientId, formatRemainingAccess } from './session.mjs';
import { createDriveAccounts, ACCOUNTS_KEY, GIS_PREWARM_KEY } from './accounts.mjs';
import { MAX_CLOUD_BYTES } from './client.mjs';
import { readPreferences } from '../../backup/archive.mjs';

export function installGoogleDriveUI({ libraryHost, snapshot, download, backupUI }) {
  const grid = document.querySelector('#homeDataPane .home-data-grid');
  if (!grid) return;
  const card = storageRow({ id: 'googleDriveCard', title: 'Google Drive', description: 'Облачные ZIP-копии в нескольких аккаунтах', icon: '☁', status: 'Не настроен' });
  const mainDialog = document.createElement('dialog'); mainDialog.id = 'googleDriveDialog'; mainDialog.setAttribute('aria-labelledby', 'driveTitle');
  mainDialog.innerHTML = `
    <header class="backup-header"><h2 id="driveTitle">Google Drive</h2><button type="button" class="backup-close" data-backup-close aria-label="Закрыть">×</button></header>
    <div class="backup-tabs" role="tablist" aria-label="Google Drive">
      <button type="button" id="driveAccountsTab" data-backup-tab="accounts">Аккаунты</button>
      <button type="button" id="driveCreateTab" data-backup-tab="create">Создать копию</button>
      <button type="button" id="driveCopiesTab" data-backup-tab="copies">Облачные копии</button>
    </div>
    <div class="backup-content">
      <section id="driveAccountsPanel" data-backup-panel="accounts">
        <div class="backup-toolbar"><button type="button" class="btn btn-primary" id="driveAdd"><svg aria-hidden="true" viewBox="0 0 24 24">
          <path fill="#4285f4" d="M22.56 12.25q0-1.17-.2-2.25H12v4.26h5.92a5 5 0 0 1-2.2 3.32v2.76h3.56q3.28-3.02 3.28-8.09"/>
          <path fill="#34a853" d="M12 23q4.42 0 7.28-2.66l-3.56-2.76Q14.24 18.6 12 18.6a6.6 6.6 0 0 1-6.16-4.55H2.16v2.84A11 11 0 0 0 12 23"/>
          <path fill="#fbbc04" d="M5.84 14.05a6.6 6.6 0 0 1 0-4.1V7.11H2.16a11 11 0 0 0 0 9.78Z"/>
          <path fill="#ea4335" d="M12 5.4q2.52 0 4.21 1.65l3.15-3.15A10.6 10.6 0 0 0 12 1a11 11 0 0 0-9.84 6.11l3.68 2.84A6.6 6.6 0 0 1 12 5.4"/>
        </svg>Добавить Google-аккаунт</button><button type="button" class="btn btn-outline" id="driveConfigure">${icon('user')}<span>Настроить Client ID</span></button></div>
        <button type="button" class="btn btn-outline" id="driveConnect" hidden><svg aria-hidden="true" viewBox="0 0 24 22">
          <path fill="#00ac47" d="M0 15 8.5.5 12 6.5 7 15Z"/><path fill="#ffba00" d="M15.5.5 24 15H17L12 6.5Z"/>
          <path fill="#2684fc" d="M7 15H17L20.5 21H3.5Z"/><path fill="#00832d" d="M8.5.5H15.5L12 6.5Z"/>
          <path fill="#0066da" d="M0 15H7L3.5 21Z"/><path fill="#ea4335" d="M17 15H24L20.5 21Z"/>
        </svg><span></span></button>
        <div id="driveAccountHost"><div id="driveAccounts"></div></div>
        <div id="driveGisPrewarmRow" class="drive-prewarm-row" hidden><label><input id="drivePrewarmGis" type="checkbox"> Заранее подготавливать вход Google (подключение в один клик без фонового входа)</label><span id="driveGisState" role="status" aria-live="polite"></span><button type="button" class="btn btn-outline" id="driveGisRetry" hidden>Повторить</button></div>
        <p class="home-data-footnote">После перезагрузки подключи аккаунты повторно. Удаление из списка не удаляет файлы на Drive. Автоматической синхронизации нет.</p>
      </section>
      <section id="driveCreatePanel" data-backup-panel="create" hidden>
        <p>Выбери подключённые аккаунты. Один ZIP-снимок всего рабочего пространства будет загружен каждому из них.</p>
        <div id="driveSelectionHost"></div>
        <p class="home-data-footnote">ZIP содержит исходные данные без дополнительного шифрования. Результат загрузки показан отдельно для каждого аккаунта.</p>
      </section>
      <section id="driveCopiesPanel" data-backup-panel="copies" hidden>
        <label for="driveActiveAccount">Аккаунт</label><select id="driveActiveAccount" aria-label="Аккаунт облачных копий"></select>
        <section id="driveBackups" hidden><h3 id="driveAccountTitle"></h3>
          <div class="backup-toolbar"><button type="button" class="btn btn-primary" id="driveCreate">Создать облачную копию</button><button type="button" class="btn btn-outline" id="driveRefresh">Просмотр копий</button><button type="button" class="btn btn-outline" id="driveDisconnect">Отключить</button></div>
          <button type="button" class="btn btn-outline" id="driveNewFolder" hidden>Создать новую папку при следующей загрузке</button>
          <p id="driveProgress" role="status" aria-live="polite"></p><div id="driveList"></div>
          <section id="driveVerified" hidden><h3>Проверенная копия</h3><p id="driveArchiveSummary" style="overflow-wrap:anywhere"></p><p>Внутренние SHA-256, CRC ZIP, manifest и связи проверены.</p><p id="driveWarnings"></p><div class="backup-toolbar"><button type="button" class="btn btn-outline" id="driveSaveZip">Сохранить ZIP на устройство</button><button type="button" class="btn btn-primary" id="driveRestore">Восстановить в КАРТОЧНОЙ</button></div></section>
          <p class="home-data-footnote">После проверки копии можно сохранить ZIP на устройство или открыть восстановление прямо в КАРТОЧНОЙ.</p>
        </section>
      </section>
      <section id="driveSettings" hidden>
        <form><h3 id="driveSettingsTitle">Google OAuth Client ID</h3><p>Один публичный Web application Client ID для всех аккаунтов. Хранится в этом браузере и не включается в ZIP. Изменение отключит текущие сеансы.</p><label for="driveClientId">Client ID</label><input id="driveClientId" autocomplete="off" spellcheck="false" maxlength="512" placeholder="….apps.googleusercontent.com"><p id="driveSettingsError" role="alert"></p><div class="backup-toolbar"><button class="btn btn-outline" id="driveCancel" type="button">Отмена</button><button class="btn btn-primary" id="driveSave" type="submit">Сохранить</button></div></form>
      </section>
    </div>
    <footer class="backup-actions"><button type="button" class="btn btn-outline" id="driveAbort" hidden>Отменить операцию</button><button type="button" class="btn btn-primary" id="driveCreateSelected" hidden>Создать ZIP в выбранных аккаунтах</button></footer>
    <p id="driveStatus" class="backup-status" role="status" aria-live="polite"></p>`;
  document.body.append(mainDialog);
  const shell = modal(mainDialog, { opener: card }); card.onclick = () => shell.open(card);
  const dialog = mainDialog.querySelector('#driveSettings');
  const shortScreen = matchMedia('(max-width:760px) and (max-height:700px)').matches;
  const accountPages = pager(mainDialog.querySelector('#driveAccounts'), { size: shortScreen ? 1 : 2, label: 'Google-аккаунты' });
  const filePages = pager(mainDialog.querySelector('#driveList'), { size: shortScreen ? 1 : 3, label: 'Облачные ZIP-копии' });
  let tab = 'accounts';
  const navigation = tabs(mainDialog, value => {
    tab = value; dialog.hidden = true;
    mainDialog.querySelector(value === 'create' ? '#driveSelectionHost' : '#driveAccountHost').append(mainDialog.querySelector('#driveAccounts'), accountPages.nav);
    mainDialog.querySelector('#driveAccounts').dataset.mode = value;
  });
  const find = id => document.getElementById(id), selected = new Set(), lists = new Map();
  let active = null, notice = '', manager;
  const size = value => (value / 1024 / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ';
  for (const button of mainDialog.querySelectorAll('[data-backup-tab]')) button.addEventListener('click', () => render());
  mainDialog.querySelector('.backup-tabs').addEventListener('keydown', () => render());
  const showTab = value => { navigation.select(value); render(); };
  const run = (action, current = () => true) => Promise.resolve().then(action).catch(error => { if (current()) { notice = error.message; render(); } });
  function button(text, action, disabled = false) {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'btn btn-outline'; node.textContent = text; node.disabled = disabled; node.onclick = action; return node;
  }
  function authorize(id) {
    notice = '';
    // Preserve synchronous user activation for GIS requestAccessToken.
    try { const result = manager.authorize(id); result?.catch(error => { notice = error.message; render(); }); }
    catch (error) { notice = error.message; }
    render();
  }
  function reconnectAccount(id) {
    notice = '';
    // Preserve synchronous user activation when GIS is already prepared.
    try { const result = manager.reconnect(id); result?.catch(error => { notice = error.message; render(); }); }
    catch (error) { notice = error.message; }
    render();
  }
  function continueAuth() {
    notice = '';
    try { const result = manager.continueAuthorization(); result?.catch(error => { notice = error.message; render(); }); }
    catch (error) { notice = error.message; }
    render();
  }
  function continueAccountAuth(id) {
    const view = manager.view();
    if (view.authorization?.mode === 'reconnect' && view.targetId === id) reconnectAccount(id);
    else authorize(id);
  }
  async function create(ids) {
    notice = '';
    const pre = libraryHost?.preflightBackup
      ? await libraryHost.preflightBackup({
          selectedIds: null,
          recipients: ids.map(id => 'google:' + id),
          entryPoint: 'google-drive',
        })
      : { ok: true };
    if (pre && pre.ok === false) {
      notice = pre.reason || 'Создание облачной копии отменено.';
      render();
      return;
    }
    const verifiedSnapshot = async () => {
      const data = await snapshot();
      await pre?.verifySnapshot?.(data);
      return data;
    };
    const results = await manager.createCopies(ids, { snapshot: verifiedSnapshot, preferences: () => readPreferences(localStorage), extensions: pre?.manifestExtension || {} });
    const base = results.every(r => r.saved)
      ? 'Выбранные загрузки подтверждены.'
      : 'Есть неподтверждённые загрузки. Проверь результат каждого аккаунта.';
    notice = pre?.partial ? `${base} ${pre.summary || 'Создана неполная копия.'}` : base;
    render();
  }
  async function refresh(id) {
    if (active !== id) manager.clearArchive();
    active = id; notice = ''; showTab('copies');
    await manager.task(id, async (op, a) => {
      const files = await a.client.list(op); op.check(); lists.set(id, files);
      a.result = files.length ? `Найдено копий: ${files.length}.` : 'Облачных копий пока нет. Папка создаётся при первой загрузке.';
    });
  }
  function render() {
    if (!manager) return;
    const view = manager.view(), accounts = manager.list(), auth = view.authorization;
    const supported = location.protocol === 'https:' || (location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname));
    const online = navigator.onLine;
    find('driveStatus').textContent = notice || view.message || (!supported ? 'Авторизация недоступна в file://. Открой КАРТОЧНУЮ на HTTPS-сайте.' : !online ? 'Отсутствует интернет. Локальные проекты и ZIP доступны.' : auth?.message || (!view.clientId ? 'Не настроен Client ID.' : !accounts.length ? 'Требуется повторное подключение. Нажми «Добавить Google-аккаунт».' : 'Аккаунтов: ' + accounts.length + '.'));
    if (mainDialog.classList.contains('drive-library-access') && !notice && !view.message && !auth && supported && online) {
      find('driveStatus').textContent = !view.clientId ? 'Сначала настрой вход в Google.' :
        !accounts.length ? 'Добавь аккаунт, чтобы открыть проекты в Google Drive.' : 'Для возврата нажми «К библиотеке».';
    }
    card.querySelector('.storage-status').textContent = view.message || (!online ? 'Нет интернета' : view.batch || auth?.busy || accounts.some(a => a.operation) ? 'Выполняется операция' : !view.clientId ? 'Не настроен' : accounts.some(a => a.session.view().status === 'connected') ? 'Подключён' : 'Требуется подключение');
    find('driveStatus').dataset.state = auth?.status || (accounts.some(a => a.session.view().status === 'connected') ? 'connected' : 'disconnected');
    find('driveAdd').disabled = !view.clientId || !online || !supported || !!auth?.busy;
    const connect = find('driveConnect'); connect.hidden = !auth;
    const connectBlocked = !!(auth?.mode === 'reconnect' && view.targetId && (manager.get(view.targetId)?.operation || manager.handoverBlocked?.(view.targetId)));
    connect.disabled = !online || !supported || !!auth?.busy || connectBlocked;
    connect.querySelector('span').textContent = auth?.busy ? 'Подключение…' : auth?.activationLost ? 'Открыть окно Google' : auth?.ready ? 'Подключить Google Drive' : 'Подготовить авторизацию';
    const gis = view.gis;
    find('driveGisPrewarmRow').hidden = !view.clientId || !supported;
    find('drivePrewarmGis').checked = !!gis?.enabled;
    find('driveGisState').textContent = gis?.enabled ? (gis.message || '') : '';
    find('driveGisRetry').hidden = !(gis?.enabled && gis.status === 'error');
    // Reuse row nodes while progress changes, preserving focus and Android selection.
    const rows = find('driveAccounts');
    for (const row of [...rows.children]) if (!manager.get(row.dataset.accountId)) row.remove();
    for (const a of accounts) {
      let row = [...rows.children].find(r => r.dataset.accountId === a.id);
      if (!row) {
        row = document.createElement('article'); row.dataset.accountId = a.id;
        const label = document.createElement('label'), check = document.createElement('input'), name = document.createElement('span'); check.type = 'checkbox'; check.onchange = () => { if (check.checked) selected.add(a.id); else selected.delete(a.id); render(); }; label.append(check, name);
        const state = document.createElement('p'), result = document.createElement('p'); result.setAttribute('role', 'status');
        const actions = document.createElement('div'); actions.className = 'backup-account-actions';
        row.append(label, state, result, actions);
        const refreshAccessBtn = button('Обновить доступ', () => reconnectAccount(a.id));
        refreshAccessBtn.dataset.preexpiryReconnect = '';
        actions.append(
          button('Подключить', () => continueAccountAuth(a.id)),
          button('Просмотр копий', () => run(() => refresh(a.id))),
          button('Создать копию', () => { showTab('create'); run(() => create([a.id])); }),
          button('Отключить', () => { libraryHost?.storage?.disconnect(a.id); manager.disconnect(a.id); }),
          button('Удалить из списка', () => run(() => { libraryHost?.storage?.disconnect(a.id); manager.remove(a.id); selected.delete(a.id); lists.delete(a.id); if (active === a.id) active = null; render(); })),
          button('Отменить операцию', () => a.operation?.abort()),
          refreshAccessBtn);
        for (const b of [...actions.children].slice(1, 3)) b.dataset.zipAction = '';
        for (const b of [...actions.children].slice(0, 5)) b.dataset.accountManage = '';
        refreshAccessBtn.dataset.accountManage = '';
        rows.append(row);
      }
      const state = a.session.view(), connected = state.status === 'connected';
      const remText = connected ? formatRemainingAccess(state.remainingMs) : '';
      const targetActivationLost = !!(auth && view.targetId === a.id && auth.activationLost);
      const isTargetReconnect = !!(auth && view.targetId === a.id && auth.mode === 'reconnect');
      const blocked = !!manager.handoverBlocked?.(a.id);
      row.querySelector('span').textContent = a.name || 'Google-аккаунт'; row.querySelector('input').checked = selected.has(a.id);
      row.querySelector('input').disabled = !connected || view.batch;
      const paragraphs = row.querySelectorAll('p');
      paragraphs[0].textContent = connected
        ? ('Подключён' + (state.expiringSoon ? ' · доступ истечёт через ' + remText : remText ? ' · ещё ' + remText : ''))
        : state.status === 'error' ? 'Ошибка: ' + state.message : 'Требуется подключение. ' + state.message;
      paragraphs[1].textContent = a.result;
      const buttons = row.querySelectorAll('button'); buttons[0].hidden = connected; buttons[0].disabled = !online || !supported || !!a.operation || !!auth?.busy || (isTargetReconnect && blocked);
      buttons[0].textContent = targetActivationLost ? 'Открыть окно Google' : auth && view.targetId === a.id && auth.ready ? 'Подключить Google Drive' : 'Подключить';
      buttons[1].disabled = !connected || !!a.operation; buttons[2].disabled = !connected || !!a.operation || view.batch;
      buttons[3].disabled = !connected && !a.operation; buttons[5].hidden = !a.operation;
      if (buttons[6]) {
        buttons[6].hidden = !(connected && (state.expiringSoon || targetActivationLost || isTargetReconnect));
        buttons[6].disabled = !online || !supported || !!a.operation || !!auth?.busy || blocked;
        buttons[6].textContent = targetActivationLost ? 'Открыть окно Google' : 'Обновить доступ';
      }
      if (!connected) lists.delete(a.id);
    }
    accountPages.update();
    find('driveCreateSelected').hidden = tab !== 'create' || !dialog.hidden;
    find('driveCreateSelected').disabled = view.batch || !accounts.some(a => selected.has(a.id)) || accounts.some(a => selected.has(a.id) && (a.operation || a.session.view().status !== 'connected'));
    if (!active && accounts.length) active = accounts[0].id;
    const a = manager.get(active), connected = a?.session.view().status === 'connected';
    const picker = find('driveActiveAccount');
    for (const option of [...picker.options]) if (!manager.get(option.value)) option.remove();
    for (const account of accounts) {
      let option = [...picker.options].find(item => item.value === account.id);
      if (!option) { option = document.createElement('option'); option.value = account.id; picker.append(option); }
      option.textContent = account.name + (account.session.view().status === 'connected' ? '' : ' · требуется подключение');
    }
    picker.value = active || '';
    find('driveAbort').hidden = !accounts.some(account => account.operation);
    find('driveVerified').hidden = !a?.verified;
    const verified = a?.verified;
    find('driveArchiveSummary').textContent = verified ? `${verified.filename} · ${size(verified.bytes.length)} · ${Number.isFinite(Date.parse(verified.createdAt)) ? new Date(verified.createdAt).toLocaleString('ru-RU') : 'Дата неизвестна'} · проектов: ${verified.projects}` : '';
    find('driveWarnings').textContent = verified?.warnings.length ? 'Предупреждения: ' + verified.warnings.join('; ') : '';
    find('driveBackups').hidden = !connected;
    if (!a) { find('driveList').replaceChildren(); filePages.update(true); return; }
    find('driveAccountTitle').textContent = 'Копии: ' + a.name;
    find('driveProgress').textContent = a.result;
    for (const id of ['driveCreate', 'driveRefresh', 'driveNewFolder', 'driveSaveZip', 'driveRestore']) find(id).disabled = !connected || !!a.operation || (id === 'driveCreate' && view.batch);
    find('driveRestore').disabled ||= !backupUI || !verified;
    find('driveSaveZip').disabled ||= !verified;
    find('driveNewFolder').hidden = !a.folderUnavailable;
    const list = find('driveList');
    const files = connected ? lists.get(a.id) : null;
    if (list._files === files && list._account === a.id) { for (const b of list.querySelectorAll('button')) b.disabled = !!a.operation; return; }
    list._files = files; list._account = a.id; list.replaceChildren();
    for (const file of files || []) {
      const row = document.createElement('div'), name = document.createElement('p'), details = document.createElement('p'); name.textContent = file.name;
      details.textContent = `${Number.isFinite(Date.parse(file.createdTime)) ? new Date(file.createdTime).toLocaleString('ru-RU') : 'Дата неизвестна'} · ${size(Number(file.size))} · Всё рабочее пространство`;
      row.append(name, details, button('Скачать', () => run(() => { if (active === a.id) return manager.downloadArchive(a.id, file.id, /Android/i.test(navigator.userAgent) ? 128 * 1024 * 1024 : MAX_CLOUD_BYTES); }, () => active === a.id), !!a.operation)); list.append(row);
    }
    filePages.update(true);
  }
  let library;
  manager = createDriveAccounts({ storage: localStorage, changed: () => { render(); library?.changed(); } });
  if (libraryHost) library = installLibrary({
    manager, host:libraryHost, download, refreshUi: render,
    manage(opener, closed) {
      // A library sign-in should not expose the separate ZIP backup workflow.
      const close = mainDialog.querySelector('[data-backup-close]');
      const configure = find('driveConfigure').querySelector('span'), title = find('driveSettingsTitle'), hint = dialog.querySelector('p');
      const original = [configure.textContent,title.textContent,hint.textContent];
      configure.textContent = 'Настройки входа';
      title.textContent = 'Настройка входа в Google';
      hint.textContent = 'Введи публичный Client ID для этого сайта. Его можно узнать у владельца сайта. Пароль не нужен. При смене настройки потребуется войти заново.';
      mainDialog.classList.add('drive-library-access');
      close.textContent = 'К библиотеке';
      close.setAttribute('aria-label','Вернуться к библиотеке');
      mainDialog.addEventListener('close', () => {
        [configure.textContent,title.textContent,hint.textContent] = original;
        mainDialog.classList.remove('drive-library-access');
        close.textContent = '×';
        close.setAttribute('aria-label','Закрыть');
        closed();
      }, {once:true});
      showTab('accounts');
      shell.open(opener);
      if (!manager.view().clientId) find('driveConfigure').click();
    },
  });
  try { manager.reload(); } catch { notice = 'Не удалось прочитать настройки Google Drive. Локальные проекты и ZIP доступны.'; render(); }
  find('driveAdd').onclick = () => { manager.cancelAuthorization(); authorize(null); };
  find('driveConnect').onclick = () => continueAuth();
  find('drivePrewarmGis').onchange = () => { void manager.setGisPrewarm?.(find('drivePrewarmGis').checked); };
  find('driveGisRetry').onclick = () => { void manager.retryGisPrewarm?.(); };
  find('driveCreateSelected').onclick = () => run(() => create([...selected]));
  find('driveCreate').onclick = () => run(() => create([active]));
  find('driveRefresh').onclick = () => run(() => refresh(active));
  find('driveDisconnect').onclick = () => { libraryHost?.storage?.disconnect(active); manager.disconnect(active); };
  find('driveAbort').onclick = () => { for (const a of manager.list()) a.operation?.abort(); };
  find('driveActiveAccount').onchange = event => { manager.clearArchive(); active = event.target.value; render(); };
  find('driveNewFolder').onclick = () => { const a = manager.get(active); a.client.newFolder(); a.folderUnavailable = false; lists.delete(active); a.result = 'При следующей загрузке папка будет найдена или создана. Старые файлы не переносятся.'; render(); };
  find('driveSaveZip').onclick = () => {
    const a = manager.get(active); if (!a?.verified || a.operation) return;
    try { manager.checkArchive(); } catch (error) { manager.clearArchive(); notice = error.message; render(); return; }
    try { download(new Blob([a.verified.bytes], { type: 'application/zip' }), a.verified.filename); a.result = 'Проверенный ZIP передан браузеру. Проверь загрузки: браузер может отменить сохранение.'; }
    catch { a.result = 'Не удалось передать ZIP браузеру. Возможно, недостаточно памяти.'; } render();
  };
  find('driveRestore').onclick = async event => {
    if (!event.isTrusted || !mainDialog.open || !backupUI) return;
    try {
      const { bytes, signal, check, release } = manager.takeArchive(active);
      render();
      // The modal helper returns focus in its earlier close listener.
      await new Promise(resolve => { mainDialog.addEventListener('close', resolve, { once: true }); mainDialog.close(); });
      check();
      await backupUI.openArchive(bytes, { signal, check, release, opener: card });
    } catch (error) { manager.clearArchive(); notice = error.message; render(); }
  };
  find('driveConfigure').onclick = () => { find('driveClientId').value = manager.view().clientId; find('driveSettingsError').textContent = ''; for (const panel of mainDialog.querySelectorAll('[data-backup-panel]')) panel.hidden = true; dialog.hidden = false; render(); find('driveClientId').focus(); };
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault(); const value = find('driveClientId').value.trim();
    if (value && !validClientId(value)) { find('driveSettingsError').textContent = 'Введи Web application Client ID вида ….apps.googleusercontent.com или очисти поле для сброса.'; return; }
    try { if (value !== manager.view().clientId) manager.configure(value); showTab('accounts'); find('driveConfigure').focus(); }
    catch { find('driveSettingsError').textContent = 'Не удалось сохранить настройки браузера.'; }
  };
  find('driveCancel').onclick = () => { showTab('accounts'); find('driveConfigure').focus(); };
  window.addEventListener('storage', event => { if ([CLIENT_ID_KEY, ACCOUNTS_KEY, GIS_PREWARM_KEY, null].includes(event.key)) { try { manager.reload(); } catch { notice = 'Не удалось обновить список аккаунтов.'; render(); } } });
  let online = navigator.onLine;
  function network() {
    if (online === navigator.onLine) return;
    online = navigator.onLine;
    manager.networkChanged();
  }
  window.addEventListener('online', network);
  window.addEventListener('offline', network);
  backupUI?.registerProvider({ recipients: () => manager.list().map(a => ({
    id: 'google:' + a.id, name: 'Google Drive · ' + a.name,
    available: a.session.view().status === 'connected' && !a.operation && !manager.view().batch, maxBytes: MAX_CLOUD_BYTES,
    reserve: signal => manager.reserveUpload(a.id, signal),
  })) });
  function resume(event) {
    if (event.type === 'focus' && event.target !== window) return;
    manager.checkExpiry();
    if (document.visibilityState !== 'hidden') network();
  }
  // Check a suspended timer before the workspace decides whether to poll.
  document.addEventListener('visibilitychange', resume, true);
  window.addEventListener('focus', resume, true);
  window.addEventListener('pageshow', resume, true);
  window.addEventListener('pagehide', event => { if (!event.persisted) manager.close(); });
}
