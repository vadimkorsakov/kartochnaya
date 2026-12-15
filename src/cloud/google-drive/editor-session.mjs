import { signature } from './linked-local.mjs';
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
function substitute(doc, names) {
  for (const canvas of [doc,...(doc.slides || [])]) for (const layer of canvas.elements) {
    if (layer.type !== 'text') continue;
    for (const style of [layer,...(layer.textRuns || []).map(r => r.style)]) {
      const replacement = names.get(style?.fontFamily?.toLowerCase());
      if (replacement) style.fontFamily = replacement;
    }
  }
  return doc;
}

async function prepare(data, warnings) {
  const aliases = new Map(), originals = new Map(), faces = [];
  const shapes = new Map(data.dependencies.shapeCatalogEntries.map(({shape}) => [shape.id,shape]));
  for (const canvas of [data.doc,...(data.doc.slides || [])]) for (const e of canvas.elements) {
    const shape = shapes.get(e.vectorId);
    if (shape && !e.vectorD && !e.vectorParts?.length) {
      e.vectorD = shape.d;
      if (shape.parts) e.vectorParts = shape.parts;
    }
  }
  for (const font of data.dependencies.fonts) {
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
  substitute(data.doc,aliases);
  for (const face of faces) document.fonts.add(face);
  return {aliases, originals, dispose:() => faces.forEach(face => document.fonts.delete(face))};
}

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
  return {fonts:selectArchiveFonts(candidates,[doc],'needed').selected,shapeCatalogEntries};
}

export function installDriveEditor({manager,host,manage,back,refresh}) {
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
  const save = node('button','Сохранить сейчас'), rescue = node('button','Скачать свои правки .kartodoc');
  const leave = node('button','К проектам');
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
  menu.append(title,detail,warning,explanation,save,rescue,leave,offline);
  const sessions = new Map();
  let active, local;
  function show(value) {
    menu.hidden = !value;
    button.setAttribute('aria-expanded',String(value));
  }
  button.onclick = () => {
    show(menu.hidden);
    if (!menu.hidden && button.matches(':focus-visible')) menu.querySelector('button:not([hidden]):not(:disabled)')?.focus();
  };
  document.addEventListener('pointerdown',e => {
    if (!button.contains(e.target) && !menu.contains(e.target)) show(false);
  },true);
  document.addEventListener('keydown',e => {
    if (!active && !local) return;
    if (e.key === 'Escape' && !menu.hidden) { e.stopImmediatePropagation(); show(false); button.focus(); }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyS') {
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) active ? void active.saveNow() : void saveLocal(false);
    }
  },true);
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
      show(false);
      manage(button,() => active?.saveNow());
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
      const conflict = state?.conflict || ctx?.conflicts.has(key);
      const issue = ctx?.errors.get(key) || state?.error || changed;
      const label = history ? 'Предпросмотр' : localError ? 'Ошибка записи на устройстве' :
        writing ? 'Сохранение…' : !navigator.onLine ? 'Нет интернета' :
        conflict ? 'Есть другая версия' : sending ? 'Отправка в облако…' :
        issue ? 'Не удалось отправить' : linked && !sync.online ? 'Войдите в Google' :
        state?.dirty ? 'Ожидает синхронизации' : linked ? 'Сохранено в облаке' : 'На устройстве';
      badge.textContent = title.textContent = label;
      detail.textContent = history ? 'Выйди из предпросмотра, чтобы сохранить правки.' :
        localError ? 'Не закрывай вкладку. Повтори запись или скачай документ.' :
        writing ? 'Запись на устройство ещё не завершена.' :
        conflict ? 'Изменения на устройстве защищены. Скачай их и сравни версии.' :
        changed ? 'Локальная версия изменилась вне синхронизации. Проверь документ перед отправкой.' :
        issue ? 'Правки на устройстве. '+(ctx.errors.get(key) || 'Проверь подключение к Drive.') :
        linked && !state.dirty ? 'Сохранено на устройстве и в облаке.' :
        linked ? 'На устройстве сохранено. Ждём подтверждения Google Drive.' : 'Сохранено только на этом устройстве.';
      button.title = label+' · '+detail.textContent;
      button.dataset.tone = localError ? 'danger' : issue || conflict || !navigator.onLine || linked && !sync.online ? 'warn' : '';
      button.querySelector('svg').outerHTML = icon(linked ? 'cloud' : 'device');
      explanation.textContent = ctx ? 'Google Drive · '+ctx.account.name : 'Локальный режим';
      warning.hidden = true;
      save.textContent = localError ? 'Повторить запись' : !ctx || !navigator.onLine ? 'Сохранить на устройстве' :
        !sync.online ? 'Подключить Google Drive' : !linked ? 'Сохранить в облаке' : issue ? 'Повторить отправку' : 'Сохранить сейчас';
      save.hidden = history || (!localError && !!conflict);
      save.disabled = !!sending && !localError;
      rescue.classList.toggle('primary',save.hidden);
      return;
    }
    if (!active) {
      badge.textContent = button.title = '';
      title.textContent = detail.textContent = warning.textContent = explanation.textContent = '';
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
    const data = await work.open(row,signal);
    const id = 'drive-'+crypto.randomUUID();
    let resources, timer, transfer, error, closed = false, retry = false;
    const warnings = new Set(data.warnings);
    const embedded = data.dependencies;
    try {
      resources = await prepare(data,warnings);
      signal.throwIfAborted();
      if (!valid()) throw Error('Выбран другой аккаунт.');
      const session = {
        id,key:JSON.stringify([clientId,accountId,projectId,docId]),valid,connected,render,saveNow,close,
        project,fonts:embedded.fonts.map(f => ({...f,family:resources.aliases.get(f.family.toLowerCase())})),
        async write(rec,signal) {
          await work.save(snapshot(rec),signal);
          host.storage.publish(row,work.state,transfer);
          schedule();
        },
        export:rec => pack(snapshot(rec),work.state.base.revisionId,true),
        json(rec) {
          const {doc,dependencies} = snapshot(rec);
          return {document:doc,fonts:dependencies.fonts,shapeCatalog:shapeSections(dependencies.shapeCatalogEntries)};
        },
        changed() {
          if (!valid()) { void host.close(id); return; }
          if (connected() && !session.online) { error = null; schedule(); }
          session.online = connected();
          render();
        },
        returnToProject() { if (!fromWorkspace && valid()) back(accountId,project); },
      };
      function connected() { return valid() && navigator.onLine && library.connected(); }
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
      async function pack({doc,dependencies},parentRevisionId,emergency = false) {
        const cover = host.cover(doc);
        let preview;
        try { preview = await host.preview(substitute(cover,resources.aliases)); }
        catch (failure) { if (!emergency) throw failure; }
        const packed = await packDocumentPackage({doc,project:{id:projectId,name:project.name},
          preview,fonts:dependencies.fonts,shapeCatalog:shapeSections(dependencies.shapeCatalogEntries),
          limits:host.limits(),parentRevisionId});
        for (const note of packed.warnings) warnings.add(note);
        return emergency ? packed : host.derivatives(packed,doc,cover => substitute(cover,resources.aliases));
      }
      function render() {
        if (active !== session) return;
        const {dirty,conflict} = work.state;
        const label = session.localError ? 'Ошибка записи на устройстве' : session.writing ? 'Сохранение…' :
          conflict ? 'Есть другая версия' : !navigator.onLine ? 'Нет интернета' :
          !connected() ? 'Войдите в Google' : transfer ? 'Отправка в облако…' :
          error ? 'Не удалось отправить' : dirty || !work.fresh ? 'Сохранено на устройстве' : 'Сохранено в облаке';
        const hint = session.localError ? 'Не закрывай вкладку. Повтори запись или скачай правки.' :
          session.writing ? 'Запись на устройство ещё не завершена.' :
          conflict ? 'Версия в Drive изменилась или недоступна. Правки на устройстве защищены. Скачай их отдельным файлом.' :
          error && connected() ? 'Правки сохранены на устройстве. '+advice(error) :
          dirty ? 'Правки сохранены на устройстве. '+(!navigator.onLine ? 'Отправим их после подключения.' : 'Ждём подтверждения Google Drive.') :
          connected() && work.fresh ? 'Google Drive подтвердил эту версию.' : 'Открыта копия с устройства. Актуальность в Drive не проверена.';
        badge.textContent = label;
        button.title = label+' · '+hint;
        button.dataset.tone = session.localError ? 'danger' : conflict || error || !connected() ? 'warn' : '';
        title.textContent = label;
        detail.textContent = hint;
        warning.hidden = !warnings.size;
        warning.textContent = [...warnings].join(' ');
        explanation.textContent = 'Автоотправка '+(connected() && !conflict && !error ? 'включена, пока приложение открыто.' : 'приостановлена.')+
          ' '+project.name+' · '+account.name;
        save.textContent = session.localError ? 'Повторить запись' : !navigator.onLine ? 'Сохранить на устройстве' :
          !connected() ? 'Подключить Google Drive' : error ? 'Повторить отправку' : 'Сохранить сейчас';
        save.hidden = conflict && !session.localError;
        rescue.classList.toggle('primary',save.hidden);
        save.disabled = !!transfer && !session.localError;
        document.querySelector('#saveStatus').textContent = label;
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
        transfer = work.send(pack).catch(reason => { error = reason; }).finally(() => {
          transfer = null;
          if (!connected()) error = null;
          host.storage.publish(row,work.state,false);
          if (!error && !closed) refresh(accountId,projectId);
          render();
          if (closed) {
            if (!error && work.state.dirty && connected()) send();
            else dispose();
          } else if (retry && !error) { retry = false; send(); }
          else schedule();
        });
        host.storage.publish(row,work.state,true);
        render();
        return transfer;
      }
      async function saveNow() {
        if (!await host.flush(id)) { render(); return; }
        if (transfer) retry = true;
        else send();
        render();
        if (!work.state.conflict && !error) show(false);
      }
      async function dispose() {
        await work.close();
        resources.dispose();
        refresh(accountId,projectId);
      }
      function close() {
        sessions.delete(id);
        clearTimeout(timer);
        closed = true;
        if (!error && !transfer) send();
        if (!transfer) dispose();
      }
      sessions.set(id,session);
      session.online = connected();
      host.open({...data.doc,id,projectId:id},session);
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
  async function packDraft({doc,dependencies},parentRevisionId,project) {
    const cover = host.cover(doc);
    const resources = await prepare({doc:cover,dependencies},new Set());
    try {
      return await host.derivatives(await packDocumentPackage({doc,project:{id:doc.projectId,name:project.name},
        fonts:dependencies.fonts,shapeCatalog:shapeSections(dependencies.shapeCatalogEntries),
        preview:await host.preview(cover),limits:host.limits(),parentRevisionId}),doc,c => substitute(c,resources.aliases));
    } finally { resources.dispose(); }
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
  return {open,packDraft,owns,exportCopy,has:() => !!sessions.size,changed() { for (const session of sessions.values()) session.changed(); }};
}
