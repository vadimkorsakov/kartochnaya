// Only static labels and icons go into HTML. Account, Drive and local data use textContent.
const paths = {
  more:'M5 11a1 1 0 1 1 0 2 1 1 0 1 1 0-2M12 11a1 1 0 1 1 0 2 1 1 0 1 1 0-2M19 11a1 1 0 1 1 0 2 1 1 0 1 1 0-2',
  pin:'M9 3h6v5l4 5v2H5v-2l4-5zM12 15v6',
  synced:'M7 19h11a4.5 4.5 0 0 0 0-9 6.5 6.5 0 0 0-12.5-1A5 5 0 0 0 7 19Z M9 12l2 2 4-5',
  alert:'M12 3 2 21h20ZM12 10v4m0 3v.2',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
  edit:'M4 20h4L21 7l-4-4L4 16ZM14 6l4 4',
  trash:'M3 6h18M9 3h6M6 6l1 15h10l1-15M10 10v7m4-7v7',
  cloud:'M7 19h11a4.5 4.5 0 0 0 0-9 6.5 6.5 0 0 0-12.5-1A5 5 0 0 0 7 19Z',
  device:'M3 5h18v12H3z M9 21h6m-3-4v4',
  folder:'M2 7V5a1 1 0 0 1 1-1h6l3 3h9a1 1 0 0 1 1 1v11H2z M2 10h20',
  refresh:'M20 6v5h-5 M4 18v-5h5 M4 9a8.3 8.3 0 0 1 15-2l1 4M4 13l1 4a8.3 8.3 0 0 0 15-2',
  user:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21a8 7 0 0 1 16 0',
  back:'M20 12H4m7-7-7 7 7 7', right:'m9 6 6 6-6 6', close:'M6 6l12 12M6 18 18 6',
  down:'m6 9 6 6 6-6', plus:'M12 4v16M4 12h16', check:'m4 12 5 5L20 6',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  card:'M4 3h16v18H4z M4 16l5-6 5 5 2-2 4 4M15 7h1',
  template:'M3 3h18v18H3zM3 10h18M10 10v11',
  series:'m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  save:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  copy:'M9 9h12v12H9zM5 15H3V3h12v2',
  list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  sort:'M8 5h13M8 10h10M8 15h7M3 4v16l3-3',
  shield:'M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6z',
  compare:'M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M14 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5M12 2v20',
};
export const icon = key => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
export function node(tag,text,style) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (style) el.className = style;
  return el;
}
export function choice(symbol,title,caption,action) {
  const b = node('button',null,'cl-choice');
  b.type = 'button';
  b.innerHTML = icon(symbol)+'<span><strong></strong><small></small></span>'+icon('right');
  b.querySelector('strong').textContent = title;
  b.querySelector('small').textContent = caption;
  b.onclick = action;
  return b;
}
// Number namesakes in the original catalog order, independent of filters and sorting.
export function distinguish(rows,key = 'title') {
  const count = new Map(), seen = new Map();
  for (const row of rows) count.set(row[key],(count.get(row[key]) || 0)+1);
  return rows.map(row => {
    const n = count.get(row[key]);
    if (n === 1) return row;
    const i = (seen.get(row[key]) || 0)+1;
    seen.set(row[key],i);
    return {...row,position:i+' из '+n};
  });
}
export const label = r => r.title+(r.titleTruncated ? '…' : '')+(r.position ? ' · '+r.position : '');
export const kind = r => (r.docType === 'template' ? 'Шаблон' : 'Карточка') +
  (r.slideCount > 1 ? ' · Серия × '+r.slideCount : '');
const date = new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short'});
export const when = time => time && Number.isFinite(+new Date(time)) ? date.format(time) : '';
export const number = n => n+' '+(n%100 >= 11 && n%100 <= 14 ? 'документов' :
  n%10 === 1 ? 'документ' : [2,3,4].includes(n%10) ? 'документа' : 'документов');
export const unavailable = row => row.duplicate || row.deleted || row.missingRemote;
export function problem(r) {
  if (r.duplicate) return 'Дубликат версии. Проверь файлы в Google Drive.';
  if (r.deleted || r.missingRemote) return r.deleted ? 'Удалено из облака' : 'Нет в Google Drive';
  if (r.cycle || r.missingParent) return 'Нарушена история версий. Проверь файлы в Drive.';
  if (r.conflict) return 'Несколько версий. Сравни их перед выбором.';
  return r.head === false ? 'Ранняя версия' : '';
}
export function preview(row,images,local = false) {
  const frame = node('span',null,'cl-preview');
  const img = node('img'), fallback = node('span',null,'cl-placeholder');
  fallback.innerHTML = icon(row.slideCount > 1 ? 'series' : row.docType);
  img.alt = '';
  img.onload = () => { fallback.hidden = true; img.classList.add('ready'); };
  img.onerror = () => {
    img.remove();
    fallback.append(node('small','Нет миниатюры'));
  };
  frame.append(fallback,img);
  if (local || (row.thumbFileId && !row.duplicate)) images.add(img,row);
  else img.onerror();
  return frame;
}

export const workspace = `
<div class="backup-content">
  <header class="cl-bar"><div class="cl-wrap cl-line">
    <h2 id="cloudHeading">${icon('cloud')}Перенос документов</h2>
    <div id="cloudGlobal" class="cl-line" hidden>
      <button id="cloudAccount">${icon('user')}<span></span>${icon('down')}</button>
      <button id="cloudRefresh" aria-label="Обновить список" title="Обновить список">${icon('refresh')}</button>
      <button id="cloudCreate">${icon('plus')}Новый проект</button>
    </div>
    <button data-backup-close aria-label="Закрыть библиотеку" title="Закрыть библиотеку">${icon('close')}</button>
  </div></header>
  <div class="cl-wrap cl-main">
    <div id="cloudSession" role="status" hidden></div>
    <section id="cloudAccounts" hidden>
      <div class="cl-intro">${icon('cloud')}<h3 tabindex="-1"></h3><p></p></div>
      <div class="cl-options"></div>
      <button class="cl-primary" id="cloudManage">Подключить Google Drive</button>
    </section>
    <section id="cloudProjects" hidden>
      <h3 tabindex="-1">Проекты в Google Drive</h3>
      <input type="search" placeholder="Поиск проектов" aria-label="Поиск проектов" hidden>
      <div class="cl-options"></div>
    </section>
    <form id="cloudNew" hidden>
      <h3>Новый проект в Google Drive</h3>
      <label for="cloudName">Название проекта</label>
      <input id="cloudName" maxlength="180" required autocomplete="off" placeholder="Например, Летняя коллекция">
      <div class="cl-line"><button type="button" id="cloudCancelNew">Отмена</button><button class="cl-primary">Создать проект</button></div>
    </form>
    <section id="cloudCurrent" hidden>
      <div class="cl-line cl-heading">
        <button id="cloudBack" aria-label="Все проекты" title="Все проекты">${icon('back')}<span>Все проекты</span></button>
        <div><h3 id="cloudProject" tabindex="-1"></h3><small id="cloudFresh" role="status"></small></div>
        <nav class="cl-tabs" aria-label="Документы проекта">
          <button id="cloudBrowse">${icon('cloud')}В облаке</button>
          <button id="cloudUpload">${icon('device')}С устройства</button>
        </nav>
      </div>
      <div id="cloudWarning" role="alert" hidden></div>
      <div id="cloudSource" hidden>
        <button id="cloudFrom">${icon('folder')}<span></span>${icon('down')}</button>
        <span>Выбери документы. Копии не синхронизируются.</span>
      </div>
      <div id="cloudSummary" hidden>
        <strong role="status"></strong><p></p>
        <details><summary>Подробнее</summary>
          <ol id="cloudReport"></ol><button id="cloudSaveReport">${icon('save')}Скачать отчёт</button>
        </details>
      </div>
      <div id="cloudTools" class="cl-line">
        <div class="cl-search">${icon('search')}<input id="cloudQuery" type="search" placeholder="Поиск по названию" aria-label="Поиск по названию"></div>
        <button id="cloudOptions" aria-expanded="false" aria-controls="cloudType cloudSort cloudView">Фильтры</button>
        <div id="cloudType" role="group" aria-label="Тип документа">
          <button data-type="" aria-label="Все документы">Все</button><button data-type="card">Карточки</button><button data-type="template">Шаблоны</button><button data-type="series">Серии</button>
        </div>
        <button id="cloudSort">${icon('sort')}<span></span></button>
        <button id="cloudView"></button>
      </div>
      <div class="cl-line cl-meta"><span id="cloudCount" role="status"></span><button id="cloudAll">Выбрать все</button><span id="cloudHint">Отметь галочкой для копирования или открой документ</span></div>
      <div id="cloudRows"></div>
      <nav class="cl-line" aria-label="Страницы" hidden><button id="cloudPrev">Назад</button><span></span><button id="cloudNext">Далее</button></nav>
    </section>
    <section id="cloudPanel" hidden>
      <button id="cloudReturn">${icon('back')}Назад</button>
      <div></div>
    </section>
  </div>
</div>
<footer>
  <div class="cl-wrap">
    <div id="cloudPicked" class="cl-line" hidden>
      <div role="status"><strong></strong><small></small></div>
      <button id="cloudNone">Снять выбор</button>
      <button id="cloudSend" class="cl-primary">${icon('cloud')}Скопировать в облако</button>
    </div>
    <div id="cloudFeedback" class="cl-line" hidden>
      <div><span id="cloudMessage" role="status"></span>
        <small id="cloudLatest"></small><progress hidden aria-label="Копирование в облако"></progress></div>
      <button id="cloudStop" hidden>Остановить</button>
      <button id="cloudDismiss" aria-label="Скрыть сообщение">${icon('close')}</button>
    </div>
  </div>
</footer>`;
