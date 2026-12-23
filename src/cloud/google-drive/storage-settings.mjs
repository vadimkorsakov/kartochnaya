import { inventory, trimCache } from './storage-budget.mjs';
import { keyFor } from './unified-model.mjs';
import { node } from './library-view.mjs';

const preference = 'kartochnaya-device-cache-v1';
const limits = [500,1000,2000,5000,10000,20000,0];
const defaults = {auto:false,mb:2000};
function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(preference));
    if ((saved?.mb===0 || Number.isFinite(saved?.mb) && saved.mb>=0.01 && saved.mb<=100000) && typeof saved.auto==='boolean') return saved;
  } catch {}
  return defaults;
}
const size = n => {
  const i = n<1000 ? 0 : n<1e6 ? 1 : n<1e9 ? 2 : 3;
  return (n/1000**i).toLocaleString('ru',{maximumFractionDigits:2})+' '+['Б','КБ','МБ','ГБ'][i];
};
const offline = 'Для проверки копий подключи Google Drive и интернет.';
const safe = 'Локальные оригиналы, сохранённые офлайн документы, правки, ресурсы и шрифты останутся на устройстве.';
const insufficient = 'Лимит пока недостижим. Часть копий защищена или требует проверки.';
const reasons = s => Object.entries(s.excluded).map(([label,n])=>label+' · '+size(n)).join('. ');
const protectedDocs = s=>s.originals+s.linked+s.work+s.queue+s.offline;

export function storageSettings({settings,host,sync,multi,editor,operations,update}) {
  const panel = node('section',null,'home-tool-card ws-settings device-storage');
  panel.id = 'deviceStorage';
  panel.innerHTML = `
    <header><h2>Хранилище устройства</h2><strong></strong></header>
    <div class="storage-chart" aria-hidden="true"></div><div class="storage-legend"></div>
    <p class="storage-quota"></p>
    <div class="storage-controls">
      <label><input id="cacheAuto" type="checkbox">Автоматическая очистка кэша</label>
      <label>Лимит кэша<select id="cacheLimit"></select></label>
    </div>
    <label hidden id="customLimit">Лимит в МБ<input data-no-stepper type="number" step="0.01" min="0.01" max="100000" required></label>
    <p>Сначала убираем временные копии, которые давно не открывали. Проверяем каждую в Google Drive. Офлайн-доступ можно сохранить в меню документа.</p>
    <div class="storage-controls"><button class="btn btn-outline" id="clearCache">Очистить кэш</button><span></span></div>
    <p role="status"></p><details><summary>Подробности хранения</summary><div></div>
    <button class="btn btn-outline" id="persistStorage" hidden>Запросить устойчивое хранение</button></details>`;
  settings.after(panel);
  panel.after((() => {
    const hPanel = node('section',null,'home-tool-card ws-settings cloud-history-stats');
    hPanel.id = 'cloudHistoryStats';
    hPanel.innerHTML = `
      <header><h2>История в Google Drive</h2><strong></strong></header>
      <div class="cloud-history-metrics"></div>
      <p class="cloud-history-incomplete" hidden></p>
      <p class="cloud-history-policy">Политика хранения: хранится вся история версий. Автоматическое удаление файлов в Google Drive не выполняется.</p>
      <p class="cloud-history-note">Учитываются только известные приложению файлы из каталога (без запроса полного доступа к Google Drive). Отсутствующие удалённые размеры не скачиваются и не принимаются за ноль.</p>
      <details><summary>Диагностика облачной истории</summary><div class="cloud-history-diag"></div></details>`;
    return hPanel;
  })());
  const hPanel = document.querySelector('#cloudHistoryStats');
  const hEl = selector => hPanel.querySelector(selector);
  const rPanel = node('section', null, 'home-tool-card ws-settings cloud-history-stats cloud-resource-stats');
  rPanel.id = 'cloudResourceStats';
  rPanel.innerHTML = `
    <header><h2>Ресурсы и шрифты в Google Drive</h2><strong></strong></header>
    <div class="cloud-history-metrics cloud-resource-metrics"></div>
    <p class="cloud-history-note">Объёмы показывают только известные приложению файлы (<code>drive.file</code>), а не общую квоту Google Drive. Недостающие удалённые файлы не скачиваются для подсчёта.</p>
    <details><summary>Диагностика общих бинарных объектов</summary><div class="cloud-resource-diag"></div></details>`;
  hPanel.after(rPanel);
  const rEl = selector => rPanel.querySelector(selector);
  const el = selector=>panel.querySelector(selector);
  const auto = el('#cacheAuto'), limit = el('#cacheLimit'), clear = el('#clearCache');
  const status = el('[role=status]'), info = el('details div'), persist = el('#persistStorage');
  for (const n of limits) limit.add(new Option(!n?'Без лимита':size(n*1e6),n));
  limit.add(new Option('Другой…','custom'));
  const custom = el('#customLimit input');
  const chosen = ()=>limit.value==='custom' ? custom.valueAsNumber : +limit.value;
  let timer, running = false, last = '', context, epoch, synced;
  const visible = ()=>!!panel.getClientRects().length;
  function restore() {
    const prefs = read();
    auto.checked = prefs.auto;
    limit.value = limits.includes(prefs.mb) ? prefs.mb : 'custom';
    custom.value = prefs.mb || 500;
    el('#customLimit').hidden = limit.value!=='custom';
  }
  restore();
  function save() {
    if (limit.value==='custom' && !custom.reportValidity()) { auto.checked = read().auto; return; }
    try { localStorage.setItem(preference,JSON.stringify({auto:auto.checked,mb:chosen()})); }
    catch { restore(); status.textContent = 'Не удалось сохранить настройку.'; return; }
    last = '';
    schedule();
    void refresh();
  }
  auto.onchange = ()=>{
    if (!auto.checked && limit.value==='custom' && !custom.validity.valid) {
      restore();
      auto.checked = false;
    }
    if (auto.checked && !confirm('При превышении лимита приложение будет автоматически удалять давно не открывавшиеся временные копии после проверки в Drive. '+safe+' Включить очистку?')) return restore();
    save();
  };
  custom.onchange = save;
  limit.onchange = ()=>{
    el('#customLimit').hidden = limit.value!=='custom';
    if (limit.value==='custom') custom.focus();
    else save();
  };
  window.addEventListener('storage',e=>{ if (e.key===preference || !e.key) { restore(); schedule(); void refresh(); } });
  persist.onclick = async ()=>{
    try {
      persist.textContent = await navigator.storage.persist() ? 'Устойчивое хранение включено' : 'Браузер отклонил запрос';
      persist.disabled = true;
    } catch { status.textContent = 'Браузер не смог изменить режим хранения.'; }
  };
  function blocked(row) {
    const ctx = sync.context;
    const id = keyFor(row.projectId,row.docId);
    const project = ctx?.projects.get(row.projectId);
    return !ctx || !project || project.ambiguous || project.retired || !sync.online || !host.canWrite() || ctx.removing || ctx.foreign.has(row.projectId) ||
      ctx.removingKeys?.has(id) || ctx.busy.has(id) || ctx.errors.has(id) || ctx.conflicts.has(id) ||
      ctx.titleWrites || ctx.titleSending.has(id) || ctx.titleErrors.has(id) || ctx.metaPending.has(row.projectId) ||
      ctx.metaErrors.has(row.projectId) || project.missingRemote ||
      operations.has(id) || multi.reserved(id) || editor.sessionFor(ctx,row.projectId,row.docId);
  }
  function display(snapshot,quota,persistent) {
    const {sizes:s,total,available,diagnostics:d,history:h,resources:r} = snapshot;
    el('header strong').textContent = '≈ '+size(total);
    const chart = el('.storage-chart'), legend = el('.storage-legend');
    chart.replaceChildren();
    legend.replaceChildren();
    for (const [label,n,color] of [
      ['Защищённые документы',protectedDocs(s),'#b79afe'],
      ['Управляемый кэш',s.cache,'#65d6c6'],
      ['Ресурсы и шрифты',s.resources+s.fonts,'#f1ba70'],
      ['Миниатюры и служебные данные',s.thumbs+s.service,'#8ba8df'],
    ]) {
      const part = node('i'), line = node('div',label);
      part.style.background = color;
      part.style.flex = String(n);
      line.style.setProperty('--swatch',color);
      line.append(node('b',size(n)));
      legend.append(line);
      chart.append(part);
    }
    el('.storage-quota').textContent = 'Оценка данных приложения в IndexedDB.'+
      (quota?.quota && Number.isFinite(quota.usage) ? ' Квота сайта в браузере · ≈ '+size(quota.usage)+' из '+size(quota.quota) : '');
    el('.storage-controls span').textContent = 'Можно освободить до '+size(available);
    const budget = read().mb*1e6;
    status.textContent = [last,!sync.online && s.cache ? offline : '',
      budget && budget<s.cache-available && !last.includes(insufficient) ? insufficient : ''].filter(Boolean).join(' ');
    const metric = (name, value) => {
      const item = node('div', null, 'cloud-history-metric');
      item.append(node('span', name), node('strong', value));
      return item;
    };
    if (!sync.context) {
      hPanel.hidden = true;
    } else {
      hPanel.hidden = false;
      const ctx = sync.context;
      const incomplete = !ctx.bootstrapped || !!ctx.connectionError || !sync.online;
      hEl('header strong').textContent = h.count ? `${h.count} ревизий · ≈ ${size(h.bytes)}` : 'Нет облачных версий';
      hEl('.cloud-history-metrics').replaceChildren(
        metric('Облачных документов', String(h.docCount)),
        metric('Графических ревизий', `${h.count} (исторических: ${h.older})`),
        metric('Важных защищённых версий', String(h.protectedCount)),
        metric('Объём актуальных пакетов', h.currentCount ? size(h.currentBytes) : 'нет данных'),
        metric('Объём исторических пакетов', h.older ? size(h.olderBytes) : '0 Б (нет старых версий)'),
        metric('Миниатюры и метаданные', `${h.thumbs} ссылок · на устройстве: ${h.hasCachedThumb ? size(h.cachedThumbBytes) : 'нет данных'} / мета: ${h.hasCachedMeta ? size(h.cachedMetaBytes) : 'нет данных'}`),
      );
      const incEl = hEl('.cloud-history-incomplete');
      incEl.hidden = !incomplete;
      incEl.textContent = incomplete
        ? 'Каталог неполный или нет подключения к Drive — показаны последние локально известные сведения каталога.'
        : '';
      const a = h.archive;
      hEl('.cloud-history-diag').replaceChildren(
        node('p', a && a.totalHistorical
          ? `Неразрушающая диагностика (пример порога 5 последних версий на документ): кандидатов для компактного архива — ${a.archivableCount} (${size(a.archivableBytes)}); обязательно сохраняются актуальные головы, конфликты, защищённые важные версии и предки слияний (${a.protectedHistorical} · ${size(a.protectedHistoricalBytes)}).`
          : 'Исторических версий для архивирования пока нет.'),
        node('p', 'При локальном просмотре старой версии её пакет попадает во временный кэш и очищается по LRU без превращения в постоянную копию.'),
      );
      if (r) {
        rPanel.hidden = false;
        rEl('header strong').textContent = `${r.resourceCount} ресурсов · ${r.fontCount} шрифтов`;
        rEl('.cloud-resource-metrics').replaceChildren(
          metric('Ресурсы и папки', `${r.resourceCount} · папок: ${r.folderCount}`),
          metric('Пользовательские шрифты', String(r.fontCount)),
          metric('Локальные и защищённые данные', size(r.protectedBytes)),
          metric('Управляемый кэш ресурсов и шрифтов', size(r.cacheBytes)),
          metric('Известный объём в Google Drive', r.knownTotalCloudBytes ? size(r.knownTotalCloudBytes) : '0 Б'),
          metric('Уникальных бинарных объектов', `${r.totalUniqueBlobs} (ассеты: ${r.uniqueAssetBlobs}, шрифты: ${r.uniqueFontBlobs})`),
          metric('Экономия дедупликации', r.avoidedUploadCount ? `${r.avoidedUploadCount} · ${size(r.avoidedUploadBytes)}` : '0 Б'),
        );
        rEl('.cloud-resource-diag').replaceChildren(
          node('p', `Потенциальных физических дубликатов в Drive: ${r.totalDuplicateFiles}. Потенциально осиротевших бинарных объектов: ${r.totalOrphanedBlobs}.`),
          node('p', 'Отсутствие ссылки в локальном каталоге не доказывает отсутствие ссылок на других устройствах или в исторических версиях. Автоматическое удаление общих бинарных объектов в C6.2 отключено.'),
        );
      } else {
        rPanel.hidden = true;
      }
    }
    if (!sync.context) rPanel.hidden = true;
    const details = [
      'Только на устройстве · '+size(s.originals)+'. Связанные оригиналы · '+size(s.linked)+'. Офлайн-копии · '+size(s.offline)+'.',
      'Рабочие данные · '+size(s.work)+'. Очереди · '+size(s.queue)+'. Ресурсы · '+size(s.resources)+'. Шрифты · '+size(s.fonts)+'. Миниатюры · '+size(s.thumbs)+'.',
      reasons(snapshot),safe,
      'Без записи в каталоге · пакеты '+d.orphans+', миниатюры '+d.unmatchedThumbs+'. Незавершённые отправки · '+d.uploads+'. Журналы операций · '+d.operations+'. Эти записи не очищаем.',
      sync.context && 'По каталогу текущего аккаунта · '+h.count+' ревизий ('+size(h.bytes)+'), в том числе предыдущих · '+h.older+'. Ссылок на миниатюры · '+h.thumbs+'. Размеры удалённых миниатюр и истории имён не скачиваются.',
      'Квота сайта не показывает свободное место устройства. Даже устойчивое хранение не заменяет резервные копии.',
      persistent && 'Браузер разрешил устойчивое хранение.',
    ];
    info.replaceChildren(...details.filter(Boolean).map(t=>node('p',t)));
    persist.hidden = persistent!==false || !navigator.storage?.persist;
  }
  let refreshing = false, again = false;
  async function refresh() {
    if (!visible()) return;
    if (refreshing) { again = true; return; }
    refreshing = true;
    const ctx = sync.context;
    if (!el('header strong').textContent) el('header strong').textContent = 'Считаем…';
    const blockedResource = item => !!host.isResourceOrFontBusy?.(item, sync.context);
    try {
      const [snapshot,quota,persistent] = await Promise.all([
        inventory(host.db(),ctx,blocked,false,(p,d,r)=>!!sync.isHistoryBusy?.(p,d,r),blockedResource),navigator.storage?.estimate?.().catch(()=>null),
        navigator.storage?.persisted?.().catch(()=>null),
      ]);
      if (!again && ctx===sync.context) display(snapshot,quota,persistent);
    } catch {
      if (!again && ctx===sync.context) {
        el('header strong').textContent = 'Нет данных';
        status.textContent = 'Не удалось прочитать данные хранилища.';
      }
    } finally {
      refreshing = false;
      if (again) { again = false; void refresh(); }
    }
  }
  const dialog = node('dialog',null,'ws-confirm');
  dialog.id = 'cacheConfirm';
  dialog.setAttribute('aria-label','Очистить кэш');
  dialog.onkeydown = e=>e.stopPropagation();
  document.body.append(dialog);
  function confirmCache(s) {
    const cancel = node('button','Отмена'), accept = node('button','Очистить кэш','primary');
    const footer = node('footer');
    footer.append(cancel,accept);
    accept.disabled = !s.available;
    dialog.replaceChildren(node('h2','Очистить кэш?'),
      node('p','Предварительно можно освободить до '+size(s.available)+' · документов '+s.candidates.length+'.'),
      node('p','Защищённые документы · '+size(protectedDocs(s.sizes))+'. '+safe),
      node('p',!sync.online ? offline : reasons(s) || 'Открытые документы и копии без подтверждения Drive пропустим.'),
      node('p','Для повторной загрузки потребуется интернет. Файлы в Drive сохранятся.'),footer);
    return new Promise(resolve=>{
      dialog.onclose = ()=>resolve(dialog.returnValue==='yes');
      cancel.onclick = ()=>dialog.close('no');
      accept.onclick = ()=>dialog.close('yes');
      dialog.returnValue = '';
      dialog.showModal();
    });
  }
  function run(manual) {
    if (!navigator.locks) { status.textContent = 'Для очистки нужна поддержка Web Locks.'; return; }
    return navigator.locks.request('karto-device-cache',{ifAvailable:true},lock=>{
      if (lock) return cleanup(manual);
      if (manual) status.textContent = 'Очистка уже выполняется в другом окне.';
    }).catch(()=>{ status.textContent = 'Не удалось начать очистку.'; });
  }
  async function cleanup(manual) {
    if (running) return;
    const ctx = sync.context, prefs = read(), budget = manual ? 0 : prefs.mb*1e6;
    const connection = ctx?.connectionEpoch;
    if (!manual && (!ctx || !prefs.auto || !budget || !sync.online || ctx.syncedEpoch !== connection || ctx.syncPaused)) return;
    running = true;
    clear.disabled = true;
    try {
      const blockedResource = item => !!host.isResourceOrFontBusy?.(item, ctx);
      const s = await inventory(host.db(),ctx,blocked,!manual,(p,d,r)=>!!sync.isHistoryBusy?.(p,d,r),blockedResource);
      if (ctx!==sync.context || !manual && s.sizes.cache<=budget) return;
      if (manual && !await confirmCache(s)) return;
      if (!manual && !s.available) {
        if (last!==insufficient) host.notify(insufficient);
        last = insufficient;
        return;
      }
      if (ctx!==sync.context || !ctx) return;
      const allowed = ()=>{
        const current = read();
        return ctx===sync.context && ctx.connectionEpoch===connection && sync.online && (manual || !ctx.syncPaused && current.auto && current.mb===prefs.mb);
      };
      const job = {mode:'cache',label:'Очистка кэша',total:s.candidates.length,success:0,skips:[],failed:[]};
      const changed = new Set();
      const progress = multi.cacheJob(job);
      try {
        const freed = await trimCache(s,budget,async item=>{
          if (!allowed()) { job.cancelled = true; throw Error(); }
          if (item.kind === 'history-cache') {
            const bytes = await ctx.library.evictHistoryCache(item.projectId,item.docId,item.revisionId,item.sha256,ctx.controller.signal,()=>allowed());
            changed.add(item.projectId);
            return bytes;
          }
          if (item.kind === 'asset-blob') {
            const bytes = await ctx.library.evictAssetBlob(item.sha256,{expectedSize:item.bytes,fileId:item.fileId},ctx.controller.signal,()=>allowed() && !host.isResourceOrFontBusy?.(item,ctx));
            return bytes;
          }
          if (item.kind === 'cloud-font') {
            const bytes = await ctx.library.evictCloudFont(item.sha256,{expectedSize:item.bytes,fileId:item.fileId},ctx.controller.signal,()=>allowed() && !host.isResourceOrFontBusy?.(item,ctx));
            return bytes;
          }
          const {head,access} = item;
          const work = ctx.library.workingCopy(head.projectId,head.docId);
          const bytes = await work.evict(head,ctx.controller.signal,current=>
            allowed() && !blocked(head) && work.state?.lastAccessedAt===access &&
            (!current || current.lastAccessedAt===head.lastAccessedAt));
          changed.add(head.projectId);
          return bytes;
        },job,n=>{
          job.result = 'Освобождено · '+size(n);
          status.textContent = job.result;
          progress();
          if (!allowed()) job.cancelled = true;
        });
        if (ctx!==sync.context) return;
        last = (job.cancelled ? 'Остановлено. ' : '')+'Освобождено '+size(freed)+' · документов '+job.success+'.'+
          (job.failed.length ? ' Не удалось проверить · '+job.failed.length+'.' : '')+
          (!manual && !job.cancelled && s.sizes.cache-freed>budget ? ' '+insufficient : '');
        job.result = last;
        host.notify(last);
        for (const id of changed) await sync.readProject(ctx,id,false);
        update();
      } finally {
        job.finished = true;
        job.total = job.success+job.failed.length;
        progress();
      }
    } catch { last = 'Не удалось завершить проверку хранилища. Обнови статистику.'; host.notify(last); }
    finally { running = false; clear.disabled = false; void refresh(); }
  }
  function schedule() {
    clearTimeout(timer);
    const prefs = read();
    if (prefs.auto && prefs.mb) timer = setTimeout(()=>{
      if (running) schedule();
      else void run(false);
    },2000);
  }
  clear.onclick = ()=>void run(true);
  document.addEventListener('karto-screen-change',()=>queueMicrotask(refresh));
  document.addEventListener('karto-workspace-ready',schedule,{once:true});
  window.addEventListener('online',schedule);
  return {schedule,isRunning:()=>running,changed(){
    if (context!==sync.context || epoch!==sync.context?.connectionEpoch || synced!==sync.context?.syncedEpoch) {
      epoch = sync.context?.connectionEpoch;
      synced = sync.context?.syncedEpoch;
      context = sync.context;
      last = '';
      dialog.close('no');
      void refresh();
      schedule();
    }
  }};
}
