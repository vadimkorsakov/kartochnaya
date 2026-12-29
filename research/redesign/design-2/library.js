let section = 'Все документы',
  limit = 12,
  filter = '',
  sort = false,
  view = false,
  checked = [],
  state = 'ready',
  storage = 'Все',
  folder = false,
  account = 0,
  created = []
const sections = {
  'Все документы': 'grid_view',
  Проекты: 'folder',
  Шаблоны: 'dashboard',
  Карточки: 'style',
  Шрифты: 'font_download',
  Ресурсы: 'image',
  'Google Drive': 'cloud',
  Копии: 'backup',
  'История версий': 'history',
}
function navList() {
  return Object.entries(sections)
    .map(([s, i]) => action('section:' + s, i, s, section === s ? 'on' : ''))
    .join('')
}
function collection() {
  if (section === 'Шрифты')
    return (
      note('Образцы · «Мои» представлены тестовыми файлами') +
      fonts
        .map(
          (f) =>
            `<section style="font:22px ${f},sans-serif">${f}${f === fonts.at(-1) ? ' · недоступен' : ''}</section>`,
        )
        .join('')
    )
  if (section === 'Ресурсы') return action('assets', 'image', 'Скульптура · 2000 × 2000')
  if (section === 'Копии') return panels.backup[1]()
  if (section === 'История версий') return panels.versions[1]()
  if (section === 'Проекты' && !folder)
    return ['Летняя серия концертов электронной музыки на набережной', 'Камерная сцена', ...created]
      .map((s, i) => action('folder:' + i, 'folder', s))
      .join('')
  if (state !== 'ready')
    return (
      note(
        {
          offline: 'Без сети · доступны локальные проекты',
          empty: 'Здесь ещё нет документов',
          loading: 'Загружаем список…',
          error: 'Не удалось прочитать список. Документы не изменены.',
          conflict: 'Есть две версии документа.',
        }[state],
      ) +
      action('ready', 'refresh', 'Вернуться к списку') +
      (state === 'conflict' ? action('versions', 'history', 'Сравнить версии') : '') +
      (state !== 'offline' ? '' : '')
    )
  let items = list(limit, (i) => get(i)).filter(
    (x) =>
      x.name.toLowerCase().includes(filter.toLowerCase()) &&
      (section !== 'Шаблоны' || x.kind === 'Шаблон') &&
      (section !== 'Карточки' || x.kind === 'Карточка') &&
      (section !== 'Google Drive' || x.cloud) &&
      (storage === 'Все' || x.cloud === (storage === 'Drive')) &&
      (section !== 'Проекты' || x.project === folder || (!x.project && (x.n % 2) + 1 === folder)),
  )
  if (sort) items.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  return (
    (section === 'Проекты' ? action('section:Проекты', 'arrow_back', 'К проектам') : '') +
    (section === 'Google Drive'
      ? action('account', 'account_circle', 'Демо · аккаунт ' + (account + 1))
      : '') +
    (items.length
      ? `<div class="grid ${view ? 'list' : ''}">${items
          .map(
            (x) => `<article data-doc="${x.n}" class="${checked.includes(x.n) ? 'chosen' : ''}">
 <button data-a="doc:${x.n}" aria-label="${esc(x.name)}">${preview(x)}<div><strong>${esc(x.name)}</strong><small>${x.kind} · ${x.cloud ? 'Drive' : 'На устройстве'}</small></div></button>${btn('check:' + x.n, checked.includes(x.n) ? 'check_box' : 'check_box_outline_blank', 'Выбрать ' + x.name, 'tick')}${btn('context:' + x.n, 'more_horiz', 'Меню ' + x.name, 'etc')}</article>`,
          )
          .join('')}</div>`
      : note('Ничего не найдено. Измените фильтр или создайте документ.'))
  )
}
function library() {
  return `<header>${mobile() ? btn('nav', 'menu', 'Разделы') : logo()}<strong class="grow">${mobile() ? section : 'Карточная'}</strong>${btn('settings', 'settings', 'Оформление')}${btn('return', 'arrow_forward', 'В редактор', 'fieldBtn', mobile() ? '' : 'В редактор')}${btn('new', 'add', 'Создать', 'primary', mobile() ? '' : 'Создать')}</header>
 <div class="work">${mobile() ? '' : `<aside class="libraryNav">${navList()}${flex}${action('import', 'upload', 'Импорт')}${action('account', 'account_circle', 'Демо · аккаунт ' + (account + 1))}</aside>`}
 <div class="library scroll"><div class="libtop">${!mobile() ? `<h2>${section}</h2>` : ''}${row(search('search', 'Искать документы', filter), btn('filter', 'filter_list', 'Хранилище · ' + storage, storage === 'Все' ? '' : 'on'), btn('sort', 'sort_by_alpha', 'По имени', sort ? 'on' : ''), btn('view', view ? 'grid_view' : 'view_list', 'Сменить вид'))}
 ${checked.length ? row(`<strong>Выбрано · ${checked.length}</strong>`, flex, btn('batch', 'more_horiz', 'Пакетные действия'), btn('uncheck', 'close', 'Снять выбор')) : ''}</div>
 <div id="collection">${collection()}</div></div></div>`
}
const commands = [
  'new',
  'document',
  'pages',
  'layers',
  'shapes',
  'history',
  'export',
  'import',
  'settings',
  'sync',
  'assets',
  'pen',
  'brush',
  'tabs',
]
let format = 'PNG',
  series = false
Object.assign(panels, {
  nav: [
    'Библиотека',
    () =>
      navList() +
      action('import', 'upload', 'Импорт') +
      action('account', 'account_circle', 'Сменить аккаунт'),
  ],
  new: [
    'Создать',
    () =>
      `<label class="field"><input id="name" aria-label="Название" placeholder="Название"></label>` +
      menu(
        ['create:Карточка', 'style', 'Карточка'],
        ['create:Шаблон', 'dashboard', 'Шаблон'],
        ['create:Проект', 'folder', 'Проект'],
        ['import', 'upload', 'Импорт'],
      ),
  ],
  batch: [
    'Выбрано',
    () =>
      note(checked.length + ' документов · только в памяти') +
      menu(
        ['copies', 'content_copy', 'Сделать копии'],
        ['export', 'ios_share', 'Пакетный экспорт'],
        ['uncheck', 'close', 'Снять выбор'],
      ),
  ],
  account: [
    'Аккаунты',
    () =>
      note('Синтетические аккаунты · файлы Drive не загружаются') +
      row(
        ...['А', 'Б'].map((t, i) => action('account:' + i, 'account_circle', t, i === account ? 'on' : '')),
      ) +
      action('backup', 'backup', 'Резервные копии'),
  ],
  backup: [
    'Резервные копии',
    () =>
      note(
        'Демо · отдельный ZIP проекта, 24 августа · 12 документов. Перед заменой нужны проверка манифеста и копия текущего состояния.',
      ) + action('restore', 'restore', 'Восстановление'),
  ],
  restore: [
    'Восстановление',
    () =>
      note(
        'Демо остановлено до записи. Проверьте проект, состав файлов и дату. В рабочем приложении замена должна быть атомарной.',
      ),
  ],
  versions: [
    'Версии',
    () =>
      note('Демо · локальная правка в 18:20 и версия Drive в 18:24. История обеих ветвей сохраняется.') +
      menu(['both', 'file_copy', 'Сохранить обе в демо'], ['restore', 'restore', 'Проверить восстановление']),
  ],
  sync: [
    'Сохранение',
    () =>
      note('Демо · ' + status[d.status][1] + '. После перезагрузки изменения исчезнут.') +
      menu(
        ['account', 'cloud', 'Google Drive'],
        ['versions', 'history', 'Версии'],
        ['backup', 'backup', 'Архив ZIP'],
        ['export', 'download', 'Выгрузить копию'],
        ['lab', 'science', 'Состояния демо'],
      ) +
      (d.status !== 'ok' ? action('status:ok', 'refresh', 'Повторить в демо') : ''),
  ],
  export: [
    'Экспорт',
    () =>
      note(home ? `Выбрано документов · ${checked.length}` : `${esc(d.name)} · ${d.w} × ${d.h} px`) +
      row(
        ...['PNG', 'JSON', 'ZIP', 'Figma'].map((k) => action('format:' + k, '', k, k === format ? 'on' : '')),
      ) +
      (home
        ? ''
        : action(
            'series',
            'view_carousel',
            series ? 'Вся серия · ' + d.count : 'Текущий холст',
            series ? 'on' : '',
          )) +
      note(
        {
          PNG: 'Растровое изображение',
          JSON: 'Документ с параметрами слоёв',
          ZIP: 'Обменный архив с ресурсами',
          Figma: 'Обмен .kartofx для импорта плагином',
        }[format] + '. Демо без создания файла.',
      ) +
      action('demo', 'download', 'Проверить в демо', 'primary'),
  ],
  import: [
    'Импорт',
    () =>
      note('Демо без чтения файлов. В продукте проверьте ресурсы, контрольные суммы и состав до открытия.') +
      menu(
        ['demo', 'description', 'Документ JSON'],
        ['demo', 'folder_zip', 'Архив ZIP'],
        ['demo', 'design_services', 'Из Figma · .kartofx'],
      ),
  ],
  assets: [
    'Ресурсы',
    () =>
      `<div class="art sample"></div>` +
      note('Скульптура · авторская графика 2000 × 2000') +
      action('image', 'add', 'Вставить в редактор'),
  ],
  commands: [
    'Команды',
    () =>
      search('command', 'Найти команду') +
      commands.map((k) => action(k, 'arrow_forward', panels[k][0])).join('') +
      action('focus', 'fullscreen', 'Свободный холст'),
  ],
  lab: [
    'DESIGN-2',
    () =>
      note(
        'Исследование · только синтетические данные. Ctrl + K — команды. F2 — открыть или скрыть этот экран.',
      ) +
      group('Вкладки', row(...[1, 5, 15, 30].map((n) => action('tabsCount:' + n, '', String(n))))) +
      group(
        'Библиотека',
        row(...[1, 12, 50, 200].map((n) => action('count:' + n, '', String(n)))) +
          Object.entries({
            empty: 'Пусто',
            loading: 'Загрузка',
            error: 'Ошибка',
            offline: 'Без сети',
            conflict: 'Конфликт',
          })
            .map(([k, t]) => action('state:' + k, 'folder', t))
            .join(''),
      ) +
      group(
        'Запись',
        Object.entries(status)
          .map(([k, [i, t]]) => action('status:' + k, i, t))
          .join(''),
      ) +
      action('catalog', 'widgets', 'Каталог компонентов'),
  ],
  catalog: [
    'Компоненты',
    () =>
      row(
        btn('settings', 'settings', 'Настройки'),
        btn('lab', 'science', 'Демо', 'on'),
        btn('lab', 'lock', 'Недоступно', '', '', true),
        btn('settings', 'palette', 'Акцент', 'primary', 'Акцент'),
      ) +
      group('Поля', search('example', 'Пример поиска') + palette('accent', accent, hues)) +
      group(
        'Состояния',
        Object.entries(status)
          .map(([k, [i, t]]) => action('status:' + k, i, t))
          .join(''),
      ) +
      action('lab', 'arrow_back', 'Все сценарии'),
  ],
})
