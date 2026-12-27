const fonts = [
  'Arial',
  'Manrope',
  'Montserrat',
  'Oswald',
  'Nunito',
  'Literata',
  'Roboto',
  'Unbounded',
  'Georgia',
  'Times New Roman',
  'Verdana',
  'Courier New',
  'Гротеск Северного побережья Display Extra Wide',
]
const aliases = [
  'ариал',
  'манроп',
  'монтсеррат',
  'освальд',
  'нунито',
  'литерата',
  'робото',
  'анбаундед',
  'джорджия',
  'таймс',
  'вердана',
  'курьер',
  'grotesk',
]
const cats = ['Все', 'Гротески', 'С засечками', 'Мои', 'Недоступны']
function matches(f, i) {
  return (
    (category === 'Все' ||
      [1, 1, 1, 1, 1, 2, 1, 1, 2, 2, 1, 3, 4][i] === cats.indexOf(category) ||
      (category === 'Мои' && [5, 7].includes(i))) &&
    (f + ' ' + aliases[i]).toLowerCase().includes(query.trim().toLowerCase())
  )
}
function value(k) {
  const l = one(),
    runs = l.runs || []
  if (runs.length) {
    const { a, b } = range || { a: 0, b: l.str.length }
    const values = new Set(
      [a, ...runs.flatMap((r) => [r.a, r.b])]
        .filter((i) => i >= a && i < b)
        .map((i) => Object.assign({}, l, ...runs.filter((r) => r.a <= i && i < r.b).map((r) => r.style))[k]),
    )
    if (values.size) return values.size === 1 ? [...values][0] : ''
  }
  if (selected().some((x) => x[k] !== l[k])) return ''
  return l[k]
}
function number(k, i, t, min = -5000, max = 5000, from = value(k)) {
  return `<label class="field" data-tip="${t}">${icon(i)}<input type="number" step="any" min="${min}" max="${max}" data-key="${k}" aria-label="${t}" value="${from ?? 0}" placeholder="Разные"></label>`
}
const select = (key, t, items, v = value(key)) =>
  `<label class="field" data-tip="${t}"><select data-key="${key}" aria-label="${t}">${v === '' ? '<option disabled selected>Разные</option>' : ''}${Object.entries(
    items,
  )
    .map(([k, l]) => `<option value="${esc(k)}" ${String(v) === k ? 'selected' : ''}>${esc(l)}</option>`)
    .join('')}</select></label>`
const search = (id, t, v = '') =>
  `<label class="field">${icon('search')}<input type="search" id="${id}" placeholder="${t}" aria-label="${t}" value="${esc(v)}"></label>`
const toggle = (k, i, t) => ['toggle:' + k, i, t, value(k)]
const advanced = () =>
  row(
    options([
      toggle('italic', 'format_italic', 'Курсив'),
      toggle('under', 'format_underlined', 'Подчеркнуть'),
      toggle('strike', 'strikethrough_s', 'Зачеркнуть'),
      ['set:base:super', 'superscript', 'Верхний индекс', value('base') === 'super'],
      ['set:base:sub', 'subscript', 'Нижний индекс', value('base') === 'sub'],
    ]),
  )
const txtAlign = () =>
  row(
    options(
      ['left', 'center', 'right', 'justify'].map((a, i) => [
        'set:align:' + a,
        'format_align_' + a,
        ['Слева', 'По центру', 'Справа', 'По ширине'][i],
        one().align === a,
      ]),
    ),
  )
function sizes() {
  return row(
    number('size', 'format_size', 'Размер, px', 1),
    number('leading', 'format_line_spacing', 'Интерлиньяж, %', 10, 500),
    number('track', 'format_letter_spacing', 'Трекинг, px', -500, 500),
  )
}
function fontSearch() {
  return row(
    search('query', 'Поиск шрифта', query),
    btn(
      'category',
      'filter_list',
      'Категория · ' + category,
      category === 'Все' ? 'fieldBtn' : 'on',
      category,
    ),
  )
}
function fontList() {
  return (
    fonts
      .map((f, i) =>
        matches(f, i)
          ? `<button data-a="font:${i}" style="font-family:${f},sans-serif" class="wide ${value('font') === f ? 'on' : ''}" ${i === 12 ? 'disabled' : ''}>${f} ${i === 12 ? ' · нет файла' : ' · Яя'}</button>`
          : '',
      )
      .join('') || '<p>Шрифты не найдены</p>' + action('resetFonts', 'restart_alt', 'Сбросить фильтры')
  )
}
function typography() {
  const n = fonts.filter(matches).length
  return group(
    'Типографика',
    fontSearch() +
      row(
        btn(
          'families',
          'expand_more',
          'Семейство шрифта',
          'fieldBtn grow',
          query || category !== 'Все' ? `Найдено · ${n}` : value('font') || 'Разные',
        ),
        select('weight', 'Начертание', {
          300: 'Light',
          400: 'Regular',
          500: 'Medium',
          600: 'SemiBold',
          700: 'Bold',
          800: 'ExtraBold',
          900: 'Black',
        }),
      ) +
      sizes(),
    'advanced',
  )
}
function position() {
  return (
    row(
      number('x', 'horizontal_distribute', 'Положение X'),
      number('y', 'vertical_distribute', 'Положение Y'),
    ) +
    row(number('w', 'width', 'Ширина', 1), number('h', 'height', 'Высота', 1)) +
    row(
      kind() === 'group' ? '' : number('angle', 'rotate_right', 'Поворот, °', -360, 360),
      number('alpha', 'opacity', 'Непрозрачность, %', 0, 100),
    ) +
    row(
      options(
        [
          'horizontal_left',
          'horizontal_center',
          'horizontal_right',
          'vertical_top',
          'vertical_center',
          'vertical_bottom',
        ].map((a, i) => [
          'align:' + i,
          'align_' + a,
          ['Левый край', 'Центр по горизонтали', 'Правый край', 'Верх', 'Центр по вертикали', 'Низ'][i],
        ]),
      ),
    )
  )
}
const blend = () =>
  select('mode', 'Наложение', {
    normal: 'Обычное',
    multiply: 'Умножение',
    screen: 'Экран',
    overlay: 'Перекрытие',
    difference: 'Разница',
  })
const swatch = (c) => `<span class="swatch" style="background:${c}"></span>`
function paintRow(k, t) {
  const c = value(k)
  return row(
    `<button data-a="${k}" class="fieldBtn grow" aria-label="${t}">${swatch(c || 'transparent')}${c ? c.toUpperCase() : 'Разные'}</button>`,
    k === 'fill' ? blend() : number('line', 'line_weight', 'Толщина, px', 0, 500),
  )
}
function inspector() {
  const k = kind(),
    l = one()
  if (k === 'doc')
    return (
      group('Холст', documentFields()) +
      group(
        'Вид',
        action('rulers', 'square_foot', 'Линейки', rulers ? 'on' : '') +
          action('focus', 'fullscreen', 'Свободный холст'),
      )
    )
  return (
    `<section>${row(icon(glyph[k]), `<strong class="grow">${k === 'many' ? d.ids.length + ' объекта' : esc(l.name)}</strong>`, k === 'text' ? btn('edit', 'edit', 'Править текст') : '', btn('actions', 'more_horiz', 'Действия'))}</section>` +
    (locked()
      ? action('actions', 'lock', 'Слой заблокирован')
      : group('Положение', position(), 'position') +
        (k === 'text' || (k === 'many' && selected().every((x) => x.type === 'text'))
          ? typography()
          : k === 'image'
            ? group(
                'Изображение',
                row(action('crop', 'crop', 'Обрезка'), action('mask', 'vignette', 'Маска')),
                'replace',
                'change_circle',
              )
            : k === 'shape'
              ? group('Фигура', number('radius', 'rounded_corner', 'Радиус', 0))
              : '') +
        (['many', 'group'].includes(k)
          ? group(
              'Объекты',
              action(
                k === 'many' ? 'group' : 'ungroup',
                'group',
                k === 'many' ? 'Сгруппировать' : 'Разгруппировать',
              ),
            )
          : (k === 'image'
              ? group('Наложение', blend())
              : group('Заливка', paintRow('fill', 'Цвет'), 'fill')) +
            group('Обводка', l.line ? paintRow('stroke', 'Обводка') : '', 'stroke', l.line ? 'tune' : 'add') +
            group(
              'Эффекты',
              l.shadow || l.blur
                ? `<small>${l.shadow ? 'Тень ' : ''}${l.blur ? 'Размытие ' + l.blur : ''}</small>`
                : '',
              'fx',
              l.shadow || l.blur ? 'tune' : 'add',
            )))
  )
}
function documentFields() {
  return (
    row(
      number('width', 'width', 'Ширина холста', 100, 5000, d.w),
      number('height', 'height', 'Высота холста', 100, 5000, d.h),
    ) +
    action('background', 'palette', 'Цвет фона') +
    action('pages', 'view_carousel', 'Холсты серии')
  )
}
const colors = [
  '#ffffff',
  '#151321',
  '#798299',
  '#ceff56',
  '#6cf1ea',
  '#598fff',
  '#9261ff',
  '#eb6dd8',
  '#fb5555',
  '#ff9255',
  '#ffce45',
  '#37bd84',
]
function palette(k, c, cs = colors) {
  return (
    row(
      `<input aria-label="Выбрать цвет" data-key="${k}" type="color" value="${c}"><label class="field"><input aria-label="HEX" data-key="${k}" value="${c}" maxlength="7"></label>`,
    ) +
    `<div class="colors">${cs.map((x) => `<button aria-label="${x}" data-a="set:${k}:${x}" class="${x === c ? 'on' : ''}">${swatch(x)}</button>`).join('')}</div>`
  )
}
const menu = (...items) => items.map(([a, i, t, c]) => action(a, i, t, c)).join('')
const note = (t) => `<p>${t}</p>`
const route = (a, i, t) => [a, i, t]
const panels = {
  font: [
    'Шрифт',
    () =>
      fontSearch() +
      row(
        btn('families', 'expand_more', 'Семейство шрифта', 'fieldBtn grow', value('font') || 'Разные'),
        select('weight', 'Начертание', { 400: 'Regular', 500: 'Medium', 700: 'Bold', 800: 'ExtraBold' }),
      ) +
      `<div class="fastFonts">${fonts
        .slice(0, 8)
        .map((f, i) => `<button style="font-family:${f}" data-a="font:${i}">${f}</button>`)
        .join('')}</div>`,
  ],
  families: ['Семейство', () => fontSearch() + '<div id="results">' + fontList() + '</div>'],
  category: [
    'Категория',
    () => cats.map((c, i) => action('cat:' + i, c === category ? 'check' : 'folder', c)).join(''),
  ],
  size: ['Размер', () => sizes() + slider('size', 1, 500, 'Размер')],
  spacing: ['Интервалы', () => sizes() + txtAlign() + action('advanced', 'tune', 'Все параметры')],
  advanced: [
    'Типографика',
    () =>
      advanced() +
      txtAlign() +
      row(
        select(
          'casing',
          'Регистр',
          { none: 'Исходный', uppercase: 'ПРОПИСНЫЕ', lowercase: 'строчные', capitalize: 'С заглавной' },
          value('casing') || 'none',
        ),
      ) +
      menu(
        ['lists', 'format_list_bulleted', 'Списки и отступы'],
        ['underline', 'format_underlined', 'Подчёркивание'],
        ['rules', 'spellcheck', 'Автотипографика'],
        ['toggle:wrap', 'wrap_text', 'Перенос по словам', one().wrap ? 'on' : ''],
        ['fitText', 'format_size', 'Автоподбор кегля'],
        ['fitBox', 'fit_width', 'Подогнать рамку'],
        ['path', 'gesture', 'Текст по контуру'],
      ),
  ],
  lists: [
    'Списки',
    () =>
      row(
        action('marker:1', 'format_list_numbered', 'Номера'),
        action('marker:2', 'format_list_bulleted', 'Маркеры'),
      ) +
      note('Свой маркер и отступ в px') +
      row(
        `<label class="field"><input aria-label="Свой маркер" data-key="marker" value="${esc(one().marker || '')}" maxlength="10"></label>`,
        number('indent', 'format_indent_increase', 'Отступ', 0),
      ) +
      row(
        number('markSize', 'format_size', 'Размер маркера, %', 10, 300),
        number('markGap', 'space_bar', 'Зазор', 0, 500),
      ) +
      group('Цвет маркера', palette('markColor', one().markColor || one().fill)) +
      action('marker:0', 'format_clear', 'Без списка') +
      note('Демо первого маркера. Продолжение нумерации и уровни требуют движка абзацев.'),
  ],
  underline: [
    'Подчёркивание',
    () =>
      row(action('toggle:under', 'format_underlined', 'Линия', value('under') ? 'on' : '')) +
      select(
        'decoration',
        'Стиль',
        { solid: 'Сплошная', dotted: 'Точечная', wavy: 'Волнистая' },
        value('decoration') || 'solid',
      ) +
      row(
        number('underWeight', 'line_weight', 'Толщина линии', 0, 100),
        number('underOffset', 'vertical_align_bottom', 'Смещение линии', -100, 100),
      ) +
      group('Цвет линии', palette('underColor', one().underColor || one().fill)),
  ],
  rules: [
    'Автотипографика',
    () =>
      note('Макет правил слоя. Текст остаётся исходным.') +
      [
        'Кавычки',
        'Вложенные кавычки',
        'Тире',
        'Минус',
        'Знак умножения',
        'Товарные знаки',
        'Дроби',
        'Время',
        'Неразрывные пробелы',
      ]
        .map((s, i) =>
          action('toggle:rule' + i, one()['rule' + i] ? 'check_box' : 'check_box_outline_blank', s),
        )
        .join('') +
      group(
        'Неразрывные пробелы',
        ['Короткие слова', 'Частицы', 'Единицы', 'Инициалы', 'Даты', 'Обозначения', 'Тире']
          .map((s, i) =>
            action('toggle:space' + i, one()['space' + i] ? 'check_box' : 'check_box_outline_blank', s),
          )
          .join(''),
      ),
  ],
  path: [
    'Текст по контуру',
    () =>
      note(
        'Демо маршрута. Вдоль границ фигуры — привязка и направление. Для прежних кривых сохраняются смещение начала и сторона.',
      ),
  ],
  edit: [
    'Правка текста',
    () =>
      `<textarea id="copy" aria-label="Текст">${esc(one().str)}</textarea><small id="selection">${range ? `Выделено · ${range.b - range.a}` : 'Весь слой'}</small>` +
      row(
        action('font', 'font_download', 'Шрифт'),
        action('fill', 'palette', 'Цвет'),
        btn('advanced', 'tune', 'Формат'),
      ) +
      note('Выделите фрагмент для форматирования. Замена текста сбрасывает стили фрагментов в демо.'),
  ],
  fill: [
    'Заливка',
    () =>
      palette('fill', value('fill') || one().fill) +
      action('toggle:gradient', 'gradient', 'Градиент', one().gradient ? 'on' : '') +
      (one().gradient ? group('Второй цвет', palette('end', one().end)) : ''),
  ],
  background: ['Фон', () => palette('bg', page().bg)],
  stroke: [
    'Обводка',
    () =>
      row(number('line', 'line_weight', 'Толщина', 0, 500), slider('line', 0, 50, 'Толщина')) +
      palette('stroke', value('stroke') || one().stroke) +
      note('Толщина 0 отключает обводку.'),
  ],
  fx: [
    'Эффекты',
    () =>
      action('toggle:shadow', 'shadow', 'Тень', one().shadow ? 'on' : '') +
      group('Размытие', row(number('blur', 'blur_on', 'Радиус', 0, 100), slider('blur', 0, 100, 'Радиус'))) +
      (kind() === 'image' ? group('Тон', slider('hue', 0, 360, 'Тон')) : ''),
  ],
  crop: [
    'Кадрирование',
    () =>
      row(number('crop', 'zoom_in', 'Масштаб, %', 10, 500), slider('crop', 10, 500, 'Масштаб')) +
      row(number('dx', 'swap_horiz', 'X, %', -100, 100), number('dy', 'swap_vert', 'Y, %', -100, 100)) +
      action('resetCrop', 'restart_alt', 'Сбросить'),
  ],
  mask: [
    'Маска',
    () =>
      action('toggle:mask', 'vignette', 'Эллипс', one().mask ? 'on' : '') +
      note('Демо отсечения. Рисование по маске и инверсия потребуют растрового движка.'),
  ],
  alpha: [
    'Прозрачность',
    () =>
      row(number('alpha', 'opacity', 'Непрозрачность', 0, 100), slider('alpha', 0, 100, 'Непрозрачность')) +
      blend(),
  ],
  position: [
    'Преобразования',
    () =>
      position() +
      (kind() === 'group'
        ? ''
        : action('toggle:flip', 'flip', 'Отразить по горизонтали', one().flip ? 'on' : '')) +
      row(
        options(
          ['back', 'upward', 'downward', 'forward'].map((x, i) => [
            'nudge:' + i,
            'arrow_' + x,
            'Сдвиг ' + ['влево', 'вверх', 'вниз', 'вправо'][i],
          ]),
        ),
      ) +
      (kind() === 'shape' ? number('radius', 'rounded_corner', 'Скругление', 0) : ''),
  ],
  layers: ['Структура', () => thumbs() + tree()],
  pages: [
    'Холсты',
    () =>
      thumbs() +
      list(d.count, (i) =>
        action(
          'page:' + i,
          'crop_square',
          `${i + 1} · ${d.pages[i]?.ls.find((l) => l.type === 'text')?.name || titles[i % 10]}`,
          i === d.i ? 'on' : '',
        ),
      ).join(''),
  ],
  document: ['Холст', documentFields],
  actions: [
    'Слой',
    () =>
      !d.ids.length
        ? action('layers', 'layers', 'Выберите слой')
        : menu(
            [
              'lock:' + one().id,
              one().lock ? 'lock_open' : 'lock',
              one().lock ? 'Разблокировать' : 'Заблокировать',
            ],
            ['hide:' + one().id, 'visibility', 'Показать / скрыть'],
            ['multi', 'select_all', 'Несколько слоёв'],
          ) +
          (locked()
            ? note('Для изменения снимите замок со слоя и родительских групп.')
            : menu(
                ['dup', 'content_copy', 'Дублировать'],
                ['up', 'flip_to_front', 'На уровень выше'],
                ['down', 'flip_to_back', 'На уровень ниже'],
                ['bottom', 'vertical_align_bottom', 'На задний план'],
                ['position', 'open_with', 'Расположение'],
                ['delete', 'delete', 'Удалить', 'danger'],
              ) +
              (kind() === 'group'
                ? action('ungroup', 'ungroup', 'Разгруппировать')
                : kind() === 'many'
                  ? action('group', 'stack_group', 'Создать группу')
                  : '')),
  ],
  settings: [
    'Оформление',
    () =>
      row(
        ['Системная', 'Светлая', 'Тёмная']
          .map((s, i) =>
            btn('theme:' + s, ['contrast', 'light_mode', 'dark_mode'][i], s, appearance === s ? 'on' : '', s),
          )
          .join(''),
      ) +
      group(
        'Акцент',
        palette('accent', accent, hues) + action('resetTheme', 'restart_alt', 'Сбросить оформление'),
      ) +
      group('Расширенные свойства',row(action('mode:side','right_panel_open','В панели',popup?'':'on'),action('mode:popup','open_in_new','В окне',popup?'on':''))) +
      action('density', 'density_small', 'Компактно на ПК', compact ? 'on' : '') +
      action('lab', 'science', 'Исследование DESIGN-3'),
  ],
  tabs: [
    'Документы',
    () =>
      action('new', 'add', 'Создать') +
      tabs
        .map((i) =>
          row(
            action('doc:' + i, 'description', get(i).name, i === d.n ? 'on' : ''),
            btn('close:' + i, 'close', 'Закрыть ' + get(i).name),
          ),
        )
        .join(''),
  ],
  history: [
    'История',
    () =>
      note(`Демо · ${d.past.length} изменений, ${d.future.length} повторов`) +
      row(
        btn('undo', 'undo', 'Отменить', '', 'Отменить', !d.past.length),
        btn('redo', 'redo', 'Повторить', '', 'Повторить', !d.future.length),
      ) +
      action('versions', 'history', 'Версии Drive'),
  ],
  more: [
    'Меню',
    () =>
      menu(
        ['history', 'history', 'История'],
        ['commands', 'search', 'Поиск команд'],
        ['new', 'add', 'Создать'],
        ['settings', 'settings', 'Оформление'],
        ['document', 'crop_square', 'Холст'],
        ['import', 'upload', 'Импорт'],
        ['sync', 'cloud', 'Хранение'],
        ['focus', 'fullscreen', 'Просмотр'],
      ),
  ],
  shapes: [
    'Фигуры',
    () =>
      menu(
        ['shape:0', 'rectangle', 'Прямоугольник'],
        ['shape:1', 'circle', 'Круг'],
        ['shape:2', 'horizontal_rule', 'Линия'],
      ),
  ],
  pen: [
    'Перо',
    () =>
      note('Демо маршрута. Узлы, ручки и замыкание пути требуют векторного движка.') +
      action('shapes', 'category', 'Вставить фигуру'),
  ],
  brush: [
    'Кисть',
    () =>
      note('Рисование на прозрачном слое, ластик и сведение в растр не моделируются.') +
      action('shapes', 'category', 'Вставить фигуру'),
  ],
  replace: [
    'Замена изображения',
    () =>
      note('Демо ресурса в разных цветах.') +
      row(
        ...[0, 90, 180].map(
          (h) =>
            `<button data-a="set:hue:${h}" aria-label="Оттенок ${h}" class="art sample" style="filter:hue-rotate(${h}deg)"></button>`,
        ),
      ),
  ],
}
function slider(k, min, max, t) {
  return `<input type="range" min="${min}" max="${max}" aria-label="${t}" data-key="${k}" value="${value(k)}">`
}
