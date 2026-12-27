// Project navigation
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
  new: [
    'Создать',
    () =>
      `<label class="field"><input id="name" aria-label="Название" placeholder="Название"></label>` +
      menu(
        ...(home && !folder
          ? []
          : [
              ['create:Карточка', 'style', 'Карточка'],
              ['create:Шаблон', 'dashboard', 'Шаблон'],
            ]),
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
        'Демо · отдельный ZIP проекта, 24 августа · синтетические данные. Перед заменой нужны проверка манифеста и копия текущего состояния.',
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
      note(esc(projects[d.project - 1]) + ' · ' + esc(d.name)) +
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
      note(esc(projects[d.project - 1]) + ' · Скульптура · авторская графика 2000 × 2000') +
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
    'DESIGN-4A',
    () =>
      note(
        'Исследование · только синтетические данные. Ctrl + K — команды. F2 — открыть или скрыть этот экран.',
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
      group('Поля', search('example', 'Пример поиска') + presets()) +
      group(
        'Состояния',
        Object.entries(status)
          .map(([k, [i, t]]) => action('status:' + k, i, t))
          .join(''),
      ) +
      action('lab', 'arrow_back', 'Все сценарии'),
  ],
})
