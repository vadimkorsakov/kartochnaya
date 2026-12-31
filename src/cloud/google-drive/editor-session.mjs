import { signature } from './linked-local.mjs';
import { formatRemainingAccess } from './session.mjs';
import { keyFor } from './unified-model.mjs';
import { createCloudLibrary } from './library.mjs';
import { advice } from './library-feedback.mjs';
import { icon, node } from './library-view.mjs';
import { packDocumentPackage, shapeSections } from '../package.mjs';
import { selectArchiveFonts, collectReferencedFontFaces } from '../../backup/selective-restore.mjs';
import { fontBuffer } from '../../render/font-metadata.mjs';
import { embeddedFontPermitted, isSystemFont, fontFamilyLabel } from '../../render/system-fonts.mjs';

// FontFaceSet is shared by the entire page. Never install a Drive face under
// a local family's name. The aliases exist only in the live editor and history.
export function substituteCloudFonts(doc, names) {
  for (const canvas of [doc,...(doc.slides || [])]) for (const layer of canvas.elements) {
    if (layer.type !== 'text') continue;
    for (const style of [layer,...(layer.textRuns || []).map(r => r.style)]) {
      const replacement = names.get(style?.fontFamily?.toLowerCase());
      if (replacement) style.fontFamily = replacement;
    }
  }
  return doc;
}

export async function prepareCloudPreviewResources(data, warnings = new Set()) {
  const aliases = new Map(), originals = new Map(), faces = [];
  const shapes = new Map((data.dependencies?.shapeCatalogEntries || []).map(({shape}) => [shape.id,shape]));
  for (const canvas of [data.doc,...(data.doc.slides || [])]) for (const e of canvas.elements) {
    const shape = shapes.get(e.vectorId);
    if (shape && !e.vectorD && !e.vectorParts?.length) {
      e.vectorD = shape.d;
      if (shape.parts) e.vectorParts = shape.parts;
    }
  }
  for (const font of data.dependencies?.fonts || []) {
    const buffer = fontBuffer(font.data);
    if (!buffer || (isSystemFont(font.family) && !embeddedFontPermitted(buffer)))
      throw Object.assign(Error('Проверь разрешение на встраивание системного шрифта.'),{userMessage:true});
    const key = font.family.toLowerCase();
    if (!aliases.has(key)) {
      const alias = fontFamilyLabel(font.family)+' · Облако '+crypto.randomUUID().slice(0,4);
      aliases.set(key,alias);
      originals.set(alias.toLowerCase(),font.family);
    }
    try {
      const face = new FontFace(aliases.get(key),buffer,{weight:String(font.weight),style:font.style});
      await face.load();
      faces.push(face);
    } catch { warnings.add('Не удалось загрузить шрифт '+font.family+'. Проверь оформление.'); }
  }
  substituteCloudFonts(data.doc,aliases);
  for (const face of faces) document.fonts.add(face);
  return {aliases, originals, dispose:() => faces.forEach(face => document.fonts.delete(face))};
}

const substitute = substituteCloudFonts;
const prepare = prepareCloudPreviewResources;

function dependencies(doc, embedded, host) {
  const ids = new Set(), families = new Set(embedded.fonts.map(f => f.family.toLowerCase()));
  for (const canvas of [doc,...(doc.slides || [])]) for (const e of canvas.elements) if (e.vectorId) ids.add(e.vectorId);
  const shapeCatalogEntries = embedded.shapeCatalogEntries.filter(({shape}) => ids.delete(shape.id));
  if (ids.size) for (const section of host.shapes()) for (const shape of section.shapes) {
    if (ids.delete(shape.id)) shapeCatalogEntries.push({sectionName:section.name,shape});
  }
  // Existing C2 attachments follow their document. Never collect system files
  // from the device or ask for font permissions during background work.
  const fonts = [...embedded.fonts,...host.fonts().filter(f => !isSystemFont(f.family) && !families.has(f.family.toLowerCase()))];
  const refs = new Set(collectReferencedFontFaces([doc]).map(face => face.family.toLowerCase()));
  const candidates = fonts.filter(f => refs.has(f.family.toLowerCase()) || refs.has(f.name?.toLowerCase()));
  return {
    fonts: selectArchiveFonts(candidates,[doc],'needed').selected,
    shapeCatalogEntries,
    listMarkers: Array.isArray(embedded.listMarkers) ? embedded.listMarkers : [],
  };
}

export function installDriveEditor({manager,host,manage,back,refresh,onTransferChange = () => {}}) {
  const button = node('button');
  button.id = 'driveDocumentStatus';
  button.hidden = true;
  button.innerHTML = icon('cloud')+'<span aria-live="polite"></span>';
  const badge = button.querySelector('span');
  const menu = node('div');
  menu.id = 'cloudActions';
  menu.hidden = true;
  button.setAttribute('aria-controls',menu.id);
  document.querySelector('#documentTabs').append(button);
  document.body.append(menu);
  const title = node('strong'), detail = node('p'), warning = node('p'), explanation = node('small');
  const quickReconnectBtn = node('button','Переподключить Google Drive','primary');
  quickReconnectBtn.id = 'driveQuickReconnect';
  const resolveBtn = node('button','Разрешить конфликт'), updateBtn = node('button','Обновить до новой версии');
  const historyBtn = node('button','История версий');
  const save = node('button','Сохранить сейчас'), rescue = node('button','Скачать свои правки .kartodoc');
  const leave = node('button','К проектам');
  quickReconnectBtn.hidden = resolveBtn.hidden = updateBtn.hidden = historyBtn.hidden = true;
  const offline = node('button');
  offline.id = 'workspaceOffline';
  offline.setAttribute('aria-controls','pwaStatus');
  offline.onclick = () => {
    show(false);
    document.querySelector('#pwaToggle').click();
    document.querySelector('#pwaClose').focus();
  };
  const worker = document.querySelector('#pwaMessage');
  if (worker) new MutationObserver(() => { offline.textContent = 'Приложение · '+worker.textContent; })
    .observe(worker,{subtree:true,childList:true,characterData:true});
  offline.textContent = worker ? 'Приложение · '+worker.textContent : '';
  const head = node('div',undefined,'cloud-actions-head');
  const actionsList = node('div',undefined,'cloud-actions-list');
  const footer = node('div',undefined,'cloud-actions-footer');
  warning.className = 'cloud-actions-warning';
  detail.className = 'cloud-actions-detail';
  explanation.className = 'cloud-actions-meta';
  head.append(title,explanation,detail);
  actionsList.append(save,quickReconnectBtn,resolveBtn,updateBtn,historyBtn,rescue,leave);
  footer.append(offline);
  menu.append(head,warning,actionsList,footer);
  function positionCloudActions() {
    if (menu.hidden || button.hidden || typeof window === 'undefined' || typeof button.getBoundingClientRect !== 'function') return;
    const r = button.getBoundingClientRect();
    const mw = menu.offsetWidth || 320;
    const pad = 8;
    const right = Math.max(pad, Math.min(window.innerWidth - mw - pad, window.innerWidth - r.right));
    const top = Math.max(pad, Math.min(window.innerHeight - 120, r.bottom + 8));
    menu.style.right = right + 'px';
    menu.style.left = 'auto';
    menu.style.top = top + 'px';
    menu.style.maxHeight = Math.max(160, window.innerHeight - top - pad) + 'px';
  }
  if (typeof window !== 'undefined') window.addEventListener('resize', () => { if (!menu.hidden) positionCloudActions(); });
  const updateBanner = node('div');
  updateBanner.id = 'cloudUpdateBanner';
  updateBanner.hidden = true;
  updateBanner.setAttribute('role','status');
  updateBanner.innerHTML = '<span>Доступна новая версия</span><button type="button" class="ws-update-apply">Обновить</button><button type="button" class="ws-update-dismiss" aria-label="Скрыть">×</button>';
  document.body.append(updateBanner);
  const sessions = new Map();
  const activeTransfers = new Set();
  const pendingUpdates = new Map();
  const inFlightUpdates = new Map();
  let active, local, conflictOpener, historyOpener;
  function refreshBanner() {
    const id = active ? active.docKey : local ? keyFor(local.projectId,local.id) : null;
    const row = id && host.storage?.rows().find(r => r.key === id);
    if (id && row && !row.outdated) pendingUpdates.delete(id);
    const pending = id && pendingUpdates.get(id);
    updateBanner.hidden = !pending || !!pending.dismissed;
  }
  updateBanner.querySelector('.ws-update-dismiss').onclick = () => {
    const id = active ? active.docKey : local ? keyFor(local.projectId,local.id) : null;
    const pending = id && pendingUpdates.get(id);
    if (pending) pending.dismissed = true;
    refreshBanner();
  };
  updateBanner.querySelector('.ws-update-apply').onclick = () => {
    void applyManualUpdate();
  };
  updateBtn.onclick = () => {
    show(false);
    void applyManualUpdate();
  };
  resolveBtn.onclick = () => {
    show(false);
    const sync = host.storage;
    if (!sync?.context || !conflictOpener) return;
    const key = active ? active.docKey : local ? keyFor(local.projectId,local.id) : null;
    const row = key && sync.rows().find(r => r.key === key);
    if (row) conflictOpener(row);
  };
  historyBtn.onclick = () => {
    show(false);
    const sync = host.storage;
    if (!sync?.context || !historyOpener) return;
    const key = active ? active.docKey : local ? keyFor(local.projectId,local.id) : null;
    const row = key && sync.rows().find(r => r.key === key);
    if (row && (row.cloud || row.remote)) historyOpener(row);
  };
  function show(value) {
    menu.hidden = !value;
    button.setAttribute('aria-expanded',String(value));
    if (value) positionCloudActions();
  }
  button.onclick = () => {
    show(menu.hidden);
    if (!menu.hidden && button.matches(':focus-visible')) menu.querySelector('button:not([hidden]):not(:disabled)')?.focus();
  };
  document.addEventListener('pointerdown',e => {
    if (!button.contains(e.target) && !menu.contains(e.target)) show(false);
  },true);
  document.addEventListener('keydown',e => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.target?.isContentEditable ||
        document.querySelector('dialog[open], [aria-modal=true]:not(.hidden):not(#shapeSaveShade *), #shapeSaveShade:not(.hidden)')) return;
    if (host.home?.()) return;
    if (!active && !local) return;
    if (e.key === 'Escape' && !menu.hidden) { e.stopImmediatePropagation(); show(false); button.focus(); }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyS') {
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) active ? void active.saveNow() : void saveLocal(false);
    }
  },true);
  function triggerQuickReconnect(accountId) {
    if (!accountId || !manager.get(accountId)) return false;
    show(false);
    void manager.reconnect(accountId).catch(err => host.notify?.(advice(err)));
    return true;
  }
  quickReconnectBtn.onclick = () => {
    const accountId = active ? active.accountId : host.storage?.context?.accountId;
    if (!triggerQuickReconnect(accountId)) {
      show(false);
      manage(button, () => host.refreshStatus());
    }
  };
  async function saveLocal(manual) {
    const doc = local, sync = host.storage, ctx = sync.context;
    if (!doc || !await host.flush(doc.id) || local !== doc || ctx !== sync.context) return;
    const confirmed = host.localDocs().find(d => d.id === doc.id);
    if (!confirmed) return;
    const state = ctx?.states.get(keyFor(doc.projectId,doc.id));
    if (state?.linked && signature(confirmed) !== state.digest &&
        (!manual || !confirm('Отправить изменённую локальную версию в Google Drive ('+ctx.account.name+')?'))) return;
    if (sync.protect(doc) && sync.online) await sync.retry(confirmed);
    else if (manual && ctx && !sync.online && navigator.onLine) manage(button,() => host.refreshStatus());
    else if (manual && ctx && sync.online && confirm('Сохранить документ в Google Drive ('+ctx.account.name+') и отправлять последующие изменения?'))
      await sync.attach([confirmed]);
    show(false);
  }
  save.onclick = () => {
    if (local) { void saveLocal(true); return; }
    if (active && !active.connected() && navigator.onLine && !active.localError) {
      const target = active;
      show(false);
      manage(button,() => { if (active === target) void target.saveNow(); });
    } else void active?.saveNow();
  };
  rescue.onclick = () => { show(false); host.export(); };
  leave.onclick = () => { show(false); host.leave(); };
  host.indicate = (session,localError,writing,doc,history) => {
    const next = !session && doc;
    if (active !== session || local !== next) show(false);
    local = next;
    active = session;
    button.hidden = !active && !local;
    if (local) {
      const sync = host.storage, ctx = sync.context;
      const key = keyFor(doc.projectId,doc.id), state = ctx?.states.get(key);
      const linked = state?.linked, sending = ctx?.busy.has(key);
      const confirmed = linked && host.localDocs().find(d => d.id === doc.id);
      const changed = confirmed && signature(confirmed) !== state.digest;
      const row = ctx && sync.rows().find(r => r.key === key);
      if (pendingUpdates.has(key) && row && !row.outdated) pendingUpdates.delete(key);
      const conflict = !!(state?.conflict || ctx?.conflicts.has(key) || row?.conflict);
      const hasUpdate = !!pendingUpdates.get(key) && !conflict;
      const issue = row?.titleError || ctx?.errors.get(key) || state?.error || changed;
      const sessionView = ctx?.account.session.view();
      const expired = sessionView?.status === 'expired';
      const permission = ctx?.connectionCode === 'insufficient_permissions';
      const needsReconnect = !!(ctx && navigator.onLine && (!sync.online || permission));
      const expiringSoon = !!(ctx && navigator.onLine && sync.online && sessionView?.expiringSoon);
      const remText = formatRemainingAccess(sessionView?.remainingMs);
      const { authorization, targetId, authNotice } = manager.view();
      const authBusy = !!(ctx && targetId === ctx.accountId && authorization?.busy);
      const authActivationLost = !!(ctx && targetId === ctx.accountId && authorization?.activationLost);
      const blocked = !!(ctx && manager.handoverBlocked?.(ctx.accountId));
      const label = history ? 'Предпросмотр' : localError ? 'Ошибка записи на устройстве' :
        writing ? 'Сохранение…' : !navigator.onLine ? 'Нет интернета' :
        conflict ? 'Есть другая версия' : sending ? 'Отправка в облако…' :
        issue ? 'Не удалось отправить' : expired ? 'Переподключить Drive' :
        linked && !sync.online ? 'Войдите в Google' : linked && ctx.connectionError ? 'Drive недоступен' :
        hasUpdate ? 'Доступна новая версия' :
        row?.pending ? 'Ожидает синхронизации' : linked ? 'Сохранено в облаке' : 'На устройстве';
      badge.textContent = title.textContent = label;
      detail.textContent = history ? 'Выйди из предпросмотра, чтобы сохранить правки.' :
        localError ? 'Не закрывай вкладку. Повтори запись или скачай документ.' :
        writing ? 'Запись на устройство ещё не завершена.' :
        conflict ? 'Изменения на устройстве защищены. Сравни и выбери нужную версию.' :
        changed ? 'Локальная версия изменилась вне синхронизации. Проверь документ перед отправкой.' :
        hasUpdate ? 'В Google Drive появилась более новая версия этого документа.' :
        issue ? 'Правки на устройстве. '+(row?.titleError || ctx.errors.get(key) || 'Проверь подключение к Drive.') :
        needsReconnect ? 'Сеанс Google Drive требует переподключения ('+ctx.account.name+').' :
        expiringSoon ? 'Доступ к Google Drive ('+ctx.account.name+') истечёт через '+remText+'.' :
        linked && !row?.pending ? 'Сохранено на устройстве и в облаке.' :
        linked ? 'На устройстве сохранено. Ждём подтверждения Google Drive.' : 'Сохранено только на этом устройстве.';
      button.title = label+' · '+detail.textContent;
      button.dataset.tone = localError ? 'danger' : issue || conflict || hasUpdate || !navigator.onLine || needsReconnect || expiringSoon ? 'warn' : '';
      button.querySelector('svg').outerHTML = icon(linked ? 'cloud' : 'device');
      explanation.textContent = ctx ? 'Google Drive · '+ctx.account.name : 'Локальный режим';
      warning.textContent = [linked && ctx.warning, authActivationLost ? authorization.message : '', authNotice].filter(Boolean).join(' ');
      warning.hidden = !warning.textContent;
      quickReconnectBtn.hidden = history || !(needsReconnect || expiringSoon);
      quickReconnectBtn.disabled = authBusy || !!ctx?.account.operation || blocked;
      quickReconnectBtn.textContent = authBusy ? 'Подключаем…' :
        authActivationLost ? 'Открыть окно Google ('+ctx?.account.name+')' :
        expiringSoon && !needsReconnect ? 'Обновить доступ ('+ctx?.account.name+')' :
        'Переподключить ('+ctx?.account.name+')';
      resolveBtn.hidden = history || !conflict || !conflictOpener || !ctx;
      resolveBtn.classList.toggle('primary',!resolveBtn.hidden);
      updateBtn.hidden = history || !hasUpdate;
      updateBtn.classList.toggle('primary',!updateBtn.hidden);
      historyBtn.hidden = history || !historyOpener || !ctx || !(row?.cloud || row?.remote);
      save.textContent = localError ? 'Повторить запись' : !ctx || !navigator.onLine ? 'Сохранить на устройстве' :
        !sync.online ? 'Подключить Google Drive' : !linked ? 'Сохранить в облаке' : issue ? 'Повторить отправку' : 'Сохранить сейчас';
      save.hidden = history || (!!conflict && !localError);
      save.disabled = !!sending && !localError;
      rescue.classList.toggle('primary',quickReconnectBtn.hidden && save.hidden && resolveBtn.hidden && updateBtn.hidden);
      refreshBanner();
      return;
    }
    if (!active) {
      badge.textContent = button.title = '';
      title.textContent = detail.textContent = warning.textContent = explanation.textContent = '';
      quickReconnectBtn.hidden = resolveBtn.hidden = updateBtn.hidden = historyBtn.hidden = true;
      refreshBanner();
      return;
    }
    button.querySelector('svg').outerHTML = icon('cloud');
    active.localError = localError;
    active.writing = writing;
    active.render();
  };

  async function open(row,project,signal,fromWorkspace = false) {
    const {clientId,accountId,docId,projectId} = row;
    const account = manager.get(accountId);
    const valid = () => account && manager.get(accountId) === account && manager.view().clientId === clientId;
    if (!valid() || project.projectId !== projectId) throw Error('Выбран другой аккаунт или проект.');
    for (const session of sessions.values()) if (session.key === JSON.stringify([clientId,accountId,projectId,docId])) {
      host.activate(session.id);
      return;
    }
    // The catalog dialog aborts its controller when it closes. An open
    // editor owns its own account-bound library for the lifetime of the tab.
    const library = createCloudLibrary({db:host.db(),manager,accountId,limits:host.limits(),verifyImage:host.verifyImage});
    const work = library.workingCopy(projectId,docId);
    const opened = await work.open(row,signal);
    const data = host.storage.decorate(opened,row);
    const id = 'drive-'+crypto.randomUUID();
    let resources, timer, transfer, error, authInterrupted = false, closed = false, retry = false;
    const warnings = new Set(data.warnings);
    let embedded = data.dependencies, updatingFrom;
    const docKey = keyFor(projectId,docId);
    try {
      resources = await prepare(data,warnings);
      signal.throwIfAborted();
      if (!valid()) throw Error('Выбран другой аккаунт.');
      const session = {
        id,key:JSON.stringify([clientId,accountId,projectId,docId]),docKey,projectId,docId,clientId,accountId,
        valid,connected,render,saveNow,close,
        isTransferring:() => !!transfer,
        async pin(row,pinned,signal) {
          const state = await work.pin(row,pinned,signal);
          host.storage.publish(row,state,transfer);
        },
        project,fonts:embedded.fonts.map(f => ({...f,family:resources.aliases.get(f.family.toLowerCase())})),
        async write(rec,signal) {
          await work.save(snapshot(rec),signal,updatingFrom);
          updatingFrom = undefined;
          host.storage.publish(row,work.state,transfer);
          schedule();
        },
        export:(rec,parentId,mergedRevisionIds) => pack(snapshot(rec),parentId || work.state.base.revisionId,true,mergedRevisionIds),
        json(rec) {
          const {doc,dependencies} = snapshot(rec);
          return {document:doc,fonts:dependencies.fonts,shapeCatalog:shapeSections(dependencies.shapeCatalogEntries)};
        },
        changed() {
          if (!valid()) { void host.close(id); return; }
          if (connected() && (!session.online || session.grant !== account.session)) {
            const wasAuthError = authInterrupted || error?.code === 'auth_expired' || error?.code === 'auth_required';
            if (wasAuthError) { authInterrupted = false; error = null; }
            if (wasAuthError && work.state.dirty && !transfer && !work.state.conflict) void send();
            else schedule();
          }
          session.grant = account.session;
          session.online = connected();
          render();
        },
        returnToProject() { if (!fromWorkspace && valid()) back(accountId,project); },
        async applyDecodedUpdate(decoded,nextHead,prepared) {
          const nextData = prepared?.data || {doc:structuredClone(decoded.doc),dependencies:decoded.dependencies,warnings:decoded.warnings};
          const nextResources = prepared?.resources || await prepare(nextData,warnings);
          try { checkTab(); }
          catch (error) { nextResources.dispose(); throw error; }
          nextData.doc = host.storage.decorate(nextData,row).doc;
          resources?.dispose();
          resources = nextResources;
          embedded = nextData.dependencies;
          session.fonts = embedded.fonts.map(f => ({...f,family:resources.aliases.get(f.family.toLowerCase())}));
          pendingUpdates.delete(docKey);
          host.replaceOpenDoc(id,nextData.doc,{sessionFonts:session.fonts});
          if (nextHead) host.storage.publish(row,work.state,false);
          render();
        },
        async fastForwardHead(headRow) {
          if (transfer || work.state.dirty || work.state.pending || work.state.conflict) return false;
          let prepared;
          updatingFrom = work.state.base;
          try {
            const decoded = await work.fastForward(headRow,undefined,async data => {
              prepared = {data,resources:await prepare(data,warnings)};
              return checkTab;
            });
            await session.applyDecodedUpdate(decoded,headRow,prepared);
            updatingFrom = undefined;
            return true;
          } catch (error) {
            if (prepared && prepared.resources !== resources) prepared.resources.dispose();
            if (work.state.base === updatingFrom) updatingFrom = undefined;
            else if (!closed) session.markExternalConflict();
            throw error;
          }
        },
        markExternalConflict() {
          clearTimeout(timer);
          pendingUpdates.delete(docKey);
          work.state.conflict = true;
          host.storage.publish(row,work.state,false);
          render();
        },
        async withLock(fn) {
          clearTimeout(timer);
          if (transfer) await transfer.catch(() => {});
          return fn({
            work,
            packDoc:({doc,dependencies},parentRev,mergedIds,restoredFromRevisionId = null) => pack({doc,dependencies},parentRev,false,mergedIds,restoredFromRevisionId),
            snapshot,
            applyResolution:async result => {
              if (result.detached) {
                pendingUpdates.delete(docKey);
                void host.close(id);
                return;
              }
              if (result.head) {
                await work.resolveWithRevision(result.head,null);
                if (result.decoded) await session.applyDecodedUpdate(result.decoded,result.head);
                else {
                  pendingUpdates.delete(docKey);
                  host.storage.publish(row,work.state,false);
                  render();
                }
              }
            },
          });
        },
      };
      function checkTab() {
        const tab = host.tabSyncState(id);
        if (closed || !valid() || fromWorkspace && !sameWorkspace() || !tab.open || !tab.clean)
          throw Error('Документ изменился во время обновления.');
      }
      function sameWorkspace() {
        const ctx = host.storage?.context;
        return ctx?.clientId === clientId && ctx.accountId === accountId;
      }
      function connected() { return valid() && (!fromWorkspace || sameWorkspace()) && navigator.onLine && library.connected(); }
      function snapshot(rec) {
        const doc = {...rec,id:docId,projectId};
        if (resources.originals.size) {
          // Other consumers of this editor snapshot still compare it with
          // the live tab. Copy only fields touched by font substitution.
          const detach = canvas => ({...canvas,elements:canvas.elements.map(layer =>
            layer.type === 'text' ? structuredClone(layer) : layer)});
          doc.elements = detach(doc).elements;
          if (doc.slides) doc.slides = doc.slides.map(detach);
          substitute(doc,resources.originals);
        }
        return {doc,dependencies:dependencies(doc,embedded,host),warnings:[...warnings]};
      }
      async function pack({doc,dependencies},parentRevisionId,emergency = false,mergedRevisionIds = [],restoredFromRevisionId = null) {
        const cover = host.cover(doc);
        let preview;
        try { preview = await host.preview(substitute(cover,resources.aliases)); }
        catch (failure) { if (!emergency) throw failure; }
        const packed = await packDocumentPackage({doc,project:{id:projectId,name:project.name},
          preview,fonts:dependencies?.fonts || [],shapeCatalog:shapeSections(dependencies?.shapeCatalogEntries || []),
          limits:host.limits(),parentRevisionId,mergedRevisionIds,restoredFromRevisionId});
        for (const note of packed.warnings) warnings.add(note);
        return emergency ? packed : host.derivatives(packed,doc,cover => substitute(cover,resources.aliases));
      }
      function render() {
        if (active !== session) return;
        const {dirty,conflict} = work.state;
        const syncRow = sameWorkspace() && host.storage.rows().find(r => r.key === docKey);
        if (pendingUpdates.has(docKey) && syncRow && !syncRow.outdated) pendingUpdates.delete(docKey);
        const effectiveConflict = !!(conflict || syncRow?.conflict);
        const hasUpdate = !!pendingUpdates.get(docKey) && !effectiveConflict;
        const sessionView = account.session.view();
        const expired = sessionView.status === 'expired';
        const permission = host.storage?.context?.connectionCode === 'insufficient_permissions';
        const isConnected = connected();
        const needsReconnect = !!(navigator.onLine && (!isConnected || permission));
        const expiringSoon = !!(navigator.onLine && isConnected && sessionView.expiringSoon);
        const remText = formatRemainingAccess(sessionView.remainingMs);
        const { authorization, targetId, authNotice } = manager.view();
        const authBusy = !!(targetId === accountId && authorization?.busy);
        const authActivationLost = !!(targetId === accountId && authorization?.activationLost);
        const blocked = !!manager.handoverBlocked?.(accountId);
        const label = session.localError ? 'Ошибка записи на устройстве' : session.writing ? 'Сохранение…' :
          effectiveConflict ? 'Есть другая версия' : !navigator.onLine ? 'Нет интернета' :
          expired ? 'Переподключить Drive' : !isConnected ? 'Войдите в Google' : transfer ? 'Отправка в облако…' :
          syncRow?.titleError ? 'Проверь название' : syncRow?.titleState?.pending ? 'Ожидает синхронизации' :
          error ? 'Не удалось отправить' : host.storage?.context?.connectionError ? 'Drive недоступен' : hasUpdate ? 'Доступна новая версия' :
          dirty || !work.fresh ? 'Сохранено на устройстве' : 'Сохранено в облаке';
        const hint = session.localError ? 'Не закрывай вкладку. Повтори запись или скачай правки.' :
          session.writing ? 'Запись на устройство ещё не завершена.' :
          effectiveConflict ? 'Версия в Drive изменилась или недоступна. Правки на устройстве защищены. Сравни версии перед выбором.' :
          hasUpdate ? 'В Google Drive появилась новая версия. Нажми «Обновить до новой версии».' :
          syncRow?.titleError ? syncRow.titleError : syncRow?.titleState?.pending ? 'Название сохранено на устройстве. Ждём Drive.' :
          error && isConnected ? 'Правки сохранены на устройстве. '+advice(error) :
          needsReconnect ? 'Сеанс Google Drive требует переподключения ('+account.name+').' :
          expiringSoon ? 'Доступ к Google Drive ('+account.name+') истечёт через '+remText+'.' :
          dirty ? 'Правки сохранены на устройстве. '+(!navigator.onLine ? 'Отправим их после подключения.' : 'Ждём подтверждения Google Drive.') :
          isConnected && work.fresh ? 'Google Drive подтвердил эту версию.' : 'Открыта копия с устройства. Актуальность в Drive не проверена.';
        badge.textContent = label;
        button.title = label+' · '+hint;
        button.dataset.tone = session.localError ? 'danger' : effectiveConflict || hasUpdate || error || !isConnected || permission || expiringSoon ? 'warn' : '';
        title.textContent = label;
        detail.textContent = hint;
        warning.textContent = [...warnings,host.storage?.context?.warning, authActivationLost ? authorization.message : '', authNotice].filter(Boolean).join(' ');
        warning.hidden = !warning.textContent;
        explanation.textContent = 'Автоотправка '+(isConnected && !effectiveConflict && !error ? 'включена, пока приложение открыто.' : 'приостановлена.')+
          ' '+project.name+' · '+account.name;
        quickReconnectBtn.hidden = !(needsReconnect || expiringSoon);
        quickReconnectBtn.disabled = authBusy || !!account.operation || !!transfer || blocked;
        quickReconnectBtn.textContent = authBusy ? 'Подключаем…' :
          authActivationLost ? 'Открыть окно Google ('+account.name+')' :
          expiringSoon && !needsReconnect ? 'Обновить доступ ('+account.name+')' :
          'Переподключить ('+account.name+')';
        resolveBtn.hidden = !effectiveConflict || !conflictOpener;
        resolveBtn.classList.toggle('primary',!resolveBtn.hidden);
        updateBtn.hidden = !hasUpdate;
        updateBtn.classList.toggle('primary',!updateBtn.hidden);
        historyBtn.hidden = !historyOpener || !sameWorkspace();
        save.textContent = session.localError ? 'Повторить запись' : !navigator.onLine ? 'Сохранить на устройстве' :
          !connected() ? 'Подключить Google Drive' : error ? 'Повторить отправку' : 'Сохранить сейчас';
        save.hidden = effectiveConflict && !session.localError;
        rescue.classList.toggle('primary',quickReconnectBtn.hidden && save.hidden && resolveBtn.hidden && updateBtn.hidden);
        save.disabled = !!transfer && !session.localError;
        const statusEl = document.querySelector('#saveStatus');
        if (statusEl) {
          statusEl.textContent = label;
          statusEl.title = label;
          if (typeof statusEl.setAttribute === 'function') statusEl.setAttribute('aria-label', label);
          if (statusEl.dataset) statusEl.dataset.saveState = session.localError ? 'error'
            : effectiveConflict || permission ? 'conflict'
            : !navigator.onLine ? 'offline'
            : transfer ? 'saving'
            : error ? 'error'
            : hasUpdate || expiringSoon || !isConnected ? 'offline'
            : work.state.dirty ? 'saving'
            : work.fresh ? 'cloud' : 'local';
        }
        refreshBanner();
      }
      function schedule() {
        clearTimeout(timer);
        if (!closed && connected() && work.state.dirty && !work.state.conflict && !error)
          timer = setTimeout(send,work.state.base.sourceSizeBytes >= 4*1024*1024 ? 45000 : 12000);
      }
      function send() {
        clearTimeout(timer);
        if (transfer || !connected() || !work.state.dirty || work.state.conflict) return transfer;
        error = null;
        let failed = false;
        const grant = account.session, generation = grant.view().generation;
        const op = { accountId, id };
        activeTransfers.add(op);
        transfer = work.send(pack).then(() => {
          authInterrupted = false;
        }, reason => {
          failed = true;
          if (reason?.code === 'auth_expired' || reason?.code === 'auth_required' || !connected()) authInterrupted = true;
          if (grant === account.session && generation === grant.view().generation) error = reason;
        }).finally(() => {
          transfer = null;
          if (!connected()) error = null;
          host.storage.publish(row,work.state,false);
          if (!failed && !error && !closed) refresh(accountId,projectId);
          if (closed) {
            if (!failed && !error && work.state.dirty && connected()) send();
            else dispose();
          } else if (retry && !failed && !error) { retry = false; send(); }
          else schedule();
          activeTransfers.delete(op);
          render();
          onTransferChange();
        });
        host.storage.publish(row,work.state,true);
        render();
        onTransferChange();
        return transfer;
      }
      async function saveNow() {
        if (!await host.flush(id)) { render(); return; }
        if (transfer) retry = true;
        else send();
        render();
        if (session === active && !work.state.conflict && !error) show(false);
      }
      async function dispose() {
        await work.close();
        host.storage.scheduleCache?.();
        resources.dispose();
        refresh(accountId,projectId);
      }
      function close() {
        sessions.delete(id);
        pendingUpdates.delete(docKey);
        clearTimeout(timer);
        closed = true;
        if (!error && !transfer) send();
        if (!transfer) dispose();
      }
      sessions.set(id,session);
      session.online = connected();
      host.open({...data.doc,id,projectId},session);
      host.storage.publish(row,work.state,false);
      data.doc = null;
      if (warnings.size || work.state.conflict) show(true);
      schedule();
    } catch (failure) {
      sessions.delete(id);
      resources?.dispose();
      work.close();
      throw failure;
    }
  }
  // Resume a closed offline tab without activating it or downloading its
  // source. Reuse C4's embedded font aliases only for the cover.
  async function packDraft({doc,dependencies},parentRevisionId,project,mergedRevisionIds = []) {
    const cover = host.cover(doc);
    const resources = await prepare({doc:cover,dependencies},new Set());
    try {
      return await host.derivatives(await packDocumentPackage({doc,project:{id:doc.projectId,name:project.name},
        fonts:dependencies.fonts,shapeCatalog:shapeSections(dependencies.shapeCatalogEntries),
        preview:await host.preview(cover),limits:host.limits(),parentRevisionId,mergedRevisionIds}),doc,c => substitute(c,resources.aliases));
    } finally { resources.dispose(); }
  }
  function findSession(ctx,docKey) {
    for (const session of sessions.values()) {
      if (session.clientId === ctx.clientId && session.accountId === ctx.accountId && session.docKey === docKey)
        return session;
    }
    return null;
  }
  async function applyManualUpdate() {
    const sync = host.storage, ctx = sync?.context;
    const key = active ? active.docKey : local ? keyFor(local.projectId,local.id) : null;
    if (!ctx || !key || inFlightUpdates.has(key)) return;
    const row = sync.rows().find(r => r.key === key);
    if (!row || !row.outdated || !row.remote) {
      pendingUpdates.delete(key);
      refreshBanner();
      return;
    }
    const tabId = active ? active.id : local.id;
    const state = host.tabSyncState(tabId);
    if (!state.open || !state.clean) {
      pendingUpdates.delete(key);
      refreshBanner();
      if (row && conflictOpener) conflictOpener(row);
      return;
    }
    const updateAccountId = active ? active.accountId : ctx.accountId;
    inFlightUpdates.set(key, updateAccountId);
    onTransferChange();
    try {
      if (active) {
        const applied = await active.fastForwardHead(row.remote);
        if (!applied) {
          host.notify('Пока загружалась новая версия, документ был изменён. Проверь конфликт версий.');
          return;
        }
      } else {
        const decoded = await ctx.library.source(row.projectId,row.docId,row.remote.revisionId);
        const recheck = host.tabSyncState(tabId);
        if (ctx !== sync.context || !recheck.open || !recheck.clean) {
          ctx.conflicts.add(key);
          host.refreshStatus();
          host.notify('Документ изменился во время загрузки. Проверь версии.');
          return;
        }
        await host.applyLinkedCloudUpdate(row.docId,decoded,row.remote,ctx,row.work?.base?.revisionId,row.work?.digest);
        pendingUpdates.delete(key);
      }
      await sync.readProject(ctx,row.projectId,false);
      host.notify('Документ обновлён до последней версии');
      host.refreshStatus();
      refreshBanner();
    } catch (error) {
      host.notify(advice(error));
    } finally {
      inFlightUpdates.delete(key);
      onTransferChange();
    }
  }
  async function onExternalChanges(ctx,changedKeys) {
    if (!ctx || !changedKeys?.size) return;
    const allRows = host.storage?.rows() || [];
    for (const row of allRows) {
      if (!changedKeys.has(row.key)) continue;
      const session = findSession(ctx,row.key);
      const tabId = session ? session.id : row.local ? row.docId : null;
      if (!tabId) continue;
      const tabState = host.tabSyncState(tabId);
      if (!tabState.open) continue;
      if (row.conflict) {
        pendingUpdates.delete(row.key);
        if (session) session.markExternalConflict();
        else { ctx.conflicts.add(row.key); host.refreshStatus(); }
        continue;
      }
      if (!row.outdated || !row.remote) {
        pendingUpdates.delete(row.key);
        if (session) session.render(); else host.refreshStatus();
        continue;
      }
      if (!tabState.clean) {
        pendingUpdates.delete(row.key);
        if (session) session.markExternalConflict();
        else { ctx.conflicts.add(row.key); host.refreshStatus(); }
        continue;
      }
      if (tabState.hasUndoHistory || tabState.busyGesture) {
        pendingUpdates.set(row.key,{ headRow:row.remote, dismissed:pendingUpdates.get(row.key)?.dismissed || false });
        if (session) session.render(); else host.refreshStatus();
        continue;
      }
      if (inFlightUpdates.has(row.key)) continue;
      inFlightUpdates.set(row.key, ctx.accountId);
      onTransferChange();
      try {
        if (session) {
          const ok = await session.fastForwardHead(row.remote);
          if (ok) {
            await host.storage.readProject(ctx,row.projectId,false);
            host.notify('Документ обновлён до последней версии');
          } else {
            session.markExternalConflict();
          }
        } else {
          const decoded = await ctx.library.source(row.projectId,row.docId,row.remote.revisionId);
          const recheck = host.tabSyncState(row.docId);
          if (!recheck.open || !recheck.clean || recheck.hasUndoHistory || recheck.busyGesture) {
            if (recheck.open && recheck.clean) {
              pendingUpdates.set(row.key,{ headRow:row.remote, dismissed:false });
            } else {
              ctx.conflicts.add(row.key);
            }
          } else {
            await host.applyLinkedCloudUpdate(row.docId,decoded,row.remote,ctx,row.work?.base?.revisionId,row.work?.digest);
            pendingUpdates.delete(row.key);
            await host.storage.readProject(ctx,row.projectId,false);
            host.notify('Документ обновлён до последней версии');
          }
          host.refreshStatus();
        }
      } catch {
        // Leave safe state for manual refresh/retry if transient error during background update.
      } finally {
        inFlightUpdates.delete(row.key);
        refreshBanner();
        onTransferChange();
      }
    }
  }
  function sessionFor(ctx,projectId,docId) {
    return ctx && findSession(ctx,keyFor(projectId,docId));
  }
  function owns(ctx,row) {
    const key = JSON.stringify([ctx.clientId,ctx.accountId,row.projectId,row.docId]);
    return [...sessions.values()].some(session => session.key === key);
  }
  async function exportCopy(format,data,name,signal) {
    const resources = format === 'png' && await prepare(data,new Set());
    try {
      signal.throwIfAborted();
      await host.exportSnapshot(format,data.doc,name,data,resources?.dispose);
    } catch (error) { resources?.dispose?.(); throw error; }
  }
  return {open,packDraft,owns,sessionFor,onExternalChanges,exportCopy,
    hasActiveTransfer: accountId =>
      [...activeTransfers].some(op => !accountId || op.accountId === accountId) ||
      [...inFlightUpdates.values()].some(id => !accountId || id === accountId),
    setConflictOpener(fn) { conflictOpener = fn; },
    setHistoryOpener(fn) { historyOpener = fn; },
    has:() => !!sessions.size,changed() { for (const session of sessions.values()) session.changed(); }};
}
