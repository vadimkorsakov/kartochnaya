export const viewMarkup = `
<svg class="symbols" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
 <symbol id="undo-icon" viewBox="0 0 24 24"><path d="M9 10H4V5m0 5 3-3a7 7 0 1 1 0 10"/></symbol>
 <symbol id="redo-icon" viewBox="0 0 24 24"><path d="M15 10h5V5m0 5-3-3a7 7 0 1 0 0 10"/></symbol>
 <symbol id="view-icon" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m6 16 4-4 3 3 2-2 3 3m-2-7h.01"/></symbol>
 <symbol id="collapse-icon" viewBox="0 0 24 24"><path d="m7 14 5-5 5 5"/></symbol>
 <symbol id="zoom-plus-icon" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5M7 10h6m-3-3v6"/></symbol>
 <symbol id="zoom-minus-icon" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5M7 10h6"/></symbol>
 <symbol id="done-icon" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></symbol>
 <symbol id="copy-icon" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></symbol>
 <symbol id="cut-icon" viewBox="0 0 24 24"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="m8 8 12 12M14 10l6-6M8 16l4-4"/></symbol>
 <symbol id="paste-icon" viewBox="0 0 24 24"><rect x="8" y="3" width="8" height="4" rx="1"/><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M8 12h8m-8 4h6"/></symbol>
 <symbol id="select-all-icon" viewBox="0 0 24 24"><path d="M8 4H4v4m12-4h4v4m0 8v4h-4M4 16v4h4M8 9h8m-8 3h8m-8 3h5"/></symbol>
 <symbol id="more-icon" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></symbol>
 <symbol id="expand-icon" viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></symbol>
</svg>
 <header class="top">
  <div><span class="brand">КАРТОЧНАЯ</span><h1>Текст на карточке</h1></div>
  <div class="top-actions">
   <button type="button" id="restore-preview" aria-label="Показать предпросмотр" hidden><svg aria-hidden="true"><use href="#expand-icon"/></svg></button>
   <button type="button" class="quiet" id="more-button" aria-label="Дополнительно" aria-expanded="false"><svg aria-hidden="true"><use href="#more-icon"/></svg></button>
  </div>
 </header>
 <div class="workspace" id="workspace" hidden>
  <section class="preview" id="preview" aria-label="Предпросмотр всей карточки">
   <div class="preview-viewport" id="preview-viewport">
    <div class="artboard" id="artboard"><canvas id="card" role="img" aria-label="Карточка с подтверждённым текстом"></canvas><div id="outline" aria-hidden="true"></div></div>
   </div>
   <div class="preview-controls" id="preview-controls" role="group" aria-label="Управление предпросмотром">
    <button type="button" id="zoom-in" aria-label="Увеличить масштаб"><svg aria-hidden="true"><use href="#zoom-plus-icon"/></svg></button>
    <button type="button" id="zoom-out" aria-label="Уменьшить масштаб"><svg aria-hidden="true"><use href="#zoom-minus-icon"/></svg></button>
    <button type="button" id="full" aria-label="Вся карточка"><svg aria-hidden="true"><use href="#view-icon"/></svg></button>
    <button type="button" id="toggle" aria-label="Свернуть предпросмотр"><svg aria-hidden="true"><use href="#collapse-icon"/></svg></button>
   </div>
  </section>
  <section class="editing" id="editing" aria-label="Редактирование слоя">
   <div class="editor-heading">
    <button type="button" id="layer-button" aria-expanded="false">Слой ▾</button>
    <div class="editor-actions" role="group" aria-label="История и буфер обмена">
     <button type="button" id="undo" aria-label="Отменить"><svg aria-hidden="true"><use href="#undo-icon"/></svg></button>
     <button type="button" id="redo" aria-label="Повторить"><svg aria-hidden="true"><use href="#redo-icon"/></svg></button>
     <button type="button" id="clipboard-button" aria-label="Операции с текстом" aria-controls="clipboard" aria-expanded="false"><svg aria-hidden="true"><use href="#paste-icon"/></svg></button>
     <button type="button" id="about-button" class="quiet" aria-expanded="false" aria-label="Оформление текста">ⓘ</button>
    </div>
    <div id="clipboard" class="clipboard-panel" role="group" aria-label="Операции с текстом" hidden>
     <button type="button" data-clipboard="cut" aria-label="Вырезать"><svg aria-hidden="true"><use href="#cut-icon"/></svg></button>
     <button type="button" data-clipboard="copy" aria-label="Копировать"><svg aria-hidden="true"><use href="#copy-icon"/></svg></button>
     <button type="button" data-clipboard="paste" aria-label="Вставить"><svg aria-hidden="true"><use href="#paste-icon"/></svg></button>
     <button type="button" data-clipboard="select-all" aria-label="Выделить всё"><svg aria-hidden="true"><use href="#select-all-icon"/></svg></button>
    </div>
    <div id="clipboard-feedback" role="status" aria-live="polite"></div>
   </div>
   <div id="source" role="textbox" aria-label="Текст слоя" aria-multiline="true" contenteditable="true" spellcheck="true" inputmode="text" lang="ru"></div>
  </section>
 </div>
 <div class="notice" id="notice" role="status" hidden></div>
 <div class="tools" id="tools" role="group" aria-label="Инструменты текста" hidden>
  <button type="button" id="bold" aria-label="Жирность" aria-pressed="false"><b>Ж</b></button>
  <button type="button" id="color-button" aria-label="Сплошной цвет" aria-expanded="false"><span class="color-icon"></span></button>
  <button type="button" class="primary" id="done" aria-label="Готово"><svg aria-hidden="true"><use href="#done-icon"/></svg></button>
 </div>
 <div class="tools return" id="return-bar" hidden>
  <button type="button" class="primary" id="back">К редактированию</button>
 </div>
 <section class="panel" id="text-layers" aria-label="Слои текста" hidden></section>
 <section class="panel" id="colors" aria-label="Сплошной цвет" hidden>
  <div class="panel-head"><strong>Цвет выделения</strong><button type="button" class="quiet" data-close>Закрыть</button></div>
  <div class="swatches">
   <button type="button" data-color="#1b1624" aria-label="Графитовый"></button>
   <button type="button" data-color="#5233a8" aria-label="Фиолетовый"></button>
   <button type="button" data-color="#a52842" aria-label="Малиновый"></button>
   <button type="button" data-color="#34584a" aria-label="Зелёный"></button>
   <button type="button" data-color="#0b5192" aria-label="Синий"></button>
  </div>
 </section>
 <section class="panel" id="about" aria-label="Оформление текста" hidden>
  <div class="panel-head"><strong>Оформление</strong><button type="button" class="quiet" data-close>Закрыть</button></div>
  <p>В тексте видны цвет, размеры, шрифты, обычное подчёркивание и зачёркивание. Списки, расширенное подчёркивание, индексы, регистр и типографика отображаются на карточке.</p>
 </section>
 <section class="panel" id="more" aria-label="Дополнительно" hidden>
  <div class="panel-head"><button type="button" id="trace-button" aria-expanded="false">Диагностика ввода</button><button type="button" class="quiet" data-close>Закрыть</button></div>
  <p>Показывает события ввода и клавиатуры для проверки редактора. Трассу можно скопировать.</p>
  <div class="source-background-settings" role="group" aria-label="Фон текстового поля">
   <strong>Фон редактора</strong>
   <div class="background-choices">
    <button type="button" data-source-background="auto" aria-pressed="true">Авто</button>
    <button type="button" data-source-background="light" aria-pressed="false">Светлый</button>
    <button type="button" data-source-background="dark" aria-pressed="false">Тёмный</button>
   </div>
  </div>
 </section>
 <section class="panel" id="trace" aria-label="Диагностическая трасса" hidden>
  <div class="panel-head"><strong>Трасса событий</strong><button type="button" class="quiet" data-close>Закрыть</button></div>
  <textarea id="trace-data" aria-label="События без текста карточки" readonly rows="6"></textarea>
  <button type="button" class="primary" id="copy">Копировать трассу</button>
  <span id="copy-status" role="status"></span>
 </section>
`;
