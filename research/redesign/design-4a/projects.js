const projects = [
  'Летняя серия',
  'Фестиваль света',
  'Сцена на набережной',
  'Ночная программа',
  'Архив гастролей · Москва и Санкт-Петербург',
  'Новый сезон',
  'Радио «Контур»',
  'Выставка звукового искусства и экспериментальной электроники в Нижнем Новгороде',
  'Театр форм',
  'Волна',
  'Клуб «Сигнал»',
  'Новый звук',
  'Резиденты',
  'Точки света',
  'Плакаты 2026',
  'Утренний эфир',
  'Мастерская',
  'Линии города',
  'Модуль',
  'Практика',
  'Весенний тур',
  'Двор',
  'Север',
  'Фонотека',
]
const covers = new Map(),
  syncPaused = new Set(),
  sections = ['Обзор', 'Шаблоны', 'Карточки', 'Ресурсы', 'Версии', 'Параметры']
const accents = { Ирис: '#7457ed', Хвоя: '#006d65', Рубин: '#b73559', Синий: '#2759c6' }
const presets = () =>
  `<div class="presets">${Object.entries(accents)
    .map(
      ([name, c]) =>
        `<button data-a="accent:${name}" aria-pressed="${accent === c}" style="--preset:${c}"><b>${accent === c ? icon('check') : ''}</b>${name}</button>`,
    )
    .join('')}</div>`
let folder = false,
  section = 'Проекты',
  filter = '',
  account = 0,
  checked = [],
  limit = 30,
  sort = 'default',
  selectedVersion = null
list(limit, get)
for (let id = 7; id <= projects.length; id++) get(limit++).project = id
const members = (id) => docs.filter((x) => x.project === id)
const projectState = (id) =>
  syncPaused.has(id) ? 'На паузе' : id === 3 ? 'Ошибка синхронизации' : id <= 2 ? 'Синхронизация' : 'Локально'
function resetLibrary() {
  folder = false
  section = 'Проекты'
  filter = ''
  checked = []
  selectedVersion = null
}
function projectAction(a, b, i) {
  if (paintAction(a, b)) return true
  if (a === 'accent') accent = accents[b]
  else if (a === 'pauseSync') {
    if (syncPaused.has(folder)) syncPaused.delete(folder)
    else syncPaused.add(folder)
  } else if (a === 'mode') popup = b === 'popup'
  else if (a === 'treeMode') iconsOnly = !iconsOnly
  else if (a === 'custom') {
    replacePhoto(i)
    return true
  } else if (a === 'auto') covers.delete(i)
  else if (a === 'useResource') {
    covers.set(folder, 'art')
    notify('Обложка обновлена')
  } else if (a === 'inspectResource') {
    open('resourceView')
    return true
  } else if (a === 'copyDoc') {
    checked = [i]
    run('copies')
    return true
  } else if (a === 'clonePage') {
    d.pages[d.count] = structuredClone(d.pages[i] || poster(d.n, i))
    d.count++
    run('page:' + (d.count - 1))
    return true
  } else if (['project', 'options', 'section', 'versionsOf'].includes(a)) {
    finish()
    home = true
    if (a === 'project' || a === 'options') folder = i
    selectedVersion = a === 'versionsOf' ? i : null
    section = a === 'section' ? b : a === 'options' ? 'Параметры' : a === 'versionsOf' ? 'Версии' : 'Обзор'
    filter = ''
    checked = []
  } else return false
  render()
  return true
}
panels.resourceView = [
  'Скульптура',
  () =>
    `<div class="art sample"></div>` +
    note(esc(projects[folder - 1]) + ' · JPG') +
    action('dismiss', 'check', 'Готово'),
]
const tones = [
  ['#dcd6ff', '#4e36b1'],
  ['#ffb08e', '#522044'],
  ['#c4f6df', '#005942'],
  ['#202434', '#d1ff65'],
  ['#ffdcdc', '#922a48'],
  ['#e1e4ef', '#65677e'],
  ['#b6d6ff', '#134f99'],
]
function cover(id, doc) {
  const own = members(id),
    custom = !doc && covers.get(id),
    [bg, ink] = tones[(id - 1) % tones.length]
  if (custom)
    return `<div class="cover ${custom === 'art' ? 'art' : ''}" style="${custom === 'art' ? '' : 'background-image:url(' + custom + ')'}"></div>`
  if (!doc && !own.length) return `<div class="cover vacant">${icon('folder_open')}</div>`
  const first = doc || own[0]
  const pic = first.pages[0].ls.find((l) => l.type === 'image')
  if (!doc && !pic)
    return `<div class="cover" style="background:${first.pages[0].bg}">${preview(first)}</div>`
  return `<div class="cover look${doc ? 0 : id % 5}" style="--paper:${bg};--print:${ink};--turn:${id * 43}deg">
 ${doc ? preview(doc) : `<div class="print">${preview(first)}</div><div class="cut art" style="${pic?.photo ? 'background-image:url(' + pic.photo + ')' : ''}"></div><b>${esc(first.pages[0].ls.find((l) => l.type === 'text')?.str || first.name)}</b>`}</div>`
}
function tile(type, id, title, sub, visual, command) {
  return `<article data-kind="${type}" data-id="${id}"><button class="cardBody" title="${esc(title)}" data-a="${command}">${visual}<strong>${esc(title)}</strong><small>${sub}</small></button>
 <button class="dots" aria-label="Ещё · ${esc(title)}" data-more>${icon('more_horiz')}</button></article>`
}
function collection() {
  const match = (t) => t.toLowerCase().includes(filter.toLowerCase().trim())
  const order = (ls, key) =>
    sort === 'default'
      ? ls
      : [...ls].sort((a, b) => key(a).localeCompare(key(b), 'ru') * (sort === 'az' ? 1 : -1))
  const nothing = note('Ничего не найдено. Измените запрос.')
  if (!folder)
    return (
      order(
        projects.map((t, i) => ({ t, id: i + 1 })),
        (o) => o.t,
      )
        .filter((o) => match(o.t))
        .map(({ id, t }) =>
          tile(
            'project',
            id,
            t,
            `<span class="state ${id === 3 && !syncPaused.has(id) ? 'danger' : ''}">${icon(syncPaused.has(id) ? 'pause' : id === 3 ? 'sync_problem' : id <= 2 ? 'sync' : 'computer')}${projectState(id)}${id <= 3 ? ' · демо' : ''}</span>`,
            cover(id),
            'project:' + id,
          ),
        )
        .join('') || nothing
    )
  const own = members(folder)
  if (section === 'Параметры')
    return `<div class="prefs">${group('Обложка проекта', cover(folder) + row(action('custom:' + folder, 'image', 'Выбрать файл'), action('auto:' + folder, 'refresh', 'Из содержимого'))) + group('Синхронизация · демо', note(projectState(folder)) + (folder <= 3 ? action('pauseSync', 'sync', syncPaused.has(folder) ? 'Возобновить' : 'Приостановить') : '') + action('account', 'cloud', 'Аккаунты · демо') + action('backup', 'backup', 'Архив проекта · демо'))}</div>`
  if (!own.length)
    return `<div class="empty">${icon('folder_open')}<h2>Пока здесь пусто</h2>${btn('new', 'add', 'Создать документ', 'primary', 'Создать документ')}</div>`
  if (section === 'Ресурсы')
    return match('Скульптура') && own.some((x) => x.pages.some((p) => p?.ls.some((l) => l.type === 'image')))
      ? tile(
          'resource',
          folder,
          'Скульптура',
          'JPG',
          '<div class="art cover"></div>',
          'inspectResource:' + folder,
        )
      : note('Ресурсы не найдены')
  const cards = (set) =>
    order(set, (x) => x.name)
      .filter((x) => match(x.name))
      .map((x) =>
        tile(
          'document',
          x.n,
          x.name,
          x.kind + ' · ' + x.count + ' ' + (x.count === 1 ? 'холст' : x.count === 3 ? 'холста' : 'холстов'),
          cover(folder, x),
          'doc:' + x.n,
        ),
      )
      .join('')
  if (section === 'Версии')
    return (
      order(own, (x) => x.name)
        .filter((x) => (selectedVersion === null || x.n === selectedVersion) && match(x.name))
        .map((x) => action('doc:' + x.n, 'history', x.name + ' · Версия 1 · демо', 'version'))
        .join('') || nothing
    )
  if (section === 'Обзор')
    return (
      ['Шаблоны', 'Карточки']
        .map((t, i) => {
          const body = cards(own.filter((x) => x.kind === (i ? 'Карточка' : 'Шаблон')))
          return body ? ' <h2>' + t + '</h2>' + body : ''
        })
        .join('') || nothing
    )
  return cards(own.filter((x) => x.kind === (section === 'Карточки' ? 'Карточка' : 'Шаблон'))) || nothing
}
function library() {
  const title = folder ? projects[folder - 1] : 'Проекты'
  const nav = sections
    .map((s, i) =>
      action(
        'section:' + s,
        ['dashboard', 'grid_view', 'style', 'image', 'history', 'settings'][i],
        s,
        section === s ? 'on' : '',
      ),
    )
    .join('')
  return `<div class="library"><aside>
 <div class="brand">${logo()}КАРТОЧНАЯ</div>
 ${action('home', folder ? 'arrow_back' : 'folder', folder ? 'Все проекты' : 'Проекты', folder ? '' : 'on')}
 ${folder ? `<h3>${esc(title)}</h3>${nav}` : ''}
 ${flex}${action('settings', 'settings', 'Оформление') + action('return', 'arrow_forward', 'В редактор')}<small>${esc(projects[d.project - 1])} · ${esc(d.name)}</small></aside>
 <div class="scroll hubPage" data-place="library-${folder}-${section}"><div class="shelf">
 <div class="row"><h1 class="grow">${esc(folder ? section : title)}</h1>${section === 'Параметры' ? '' : search('search', folder ? 'Поиск в проекте' : 'Поиск проектов', filter) + `<select aria-label="Сортировка" id="sort"><option value="default">По порядку</option><option value="az" ${sort === 'az' ? 'selected' : ''}>А — Я</option><option value="za" ${sort === 'za' ? 'selected' : ''}>Я — А</option></select>`}${btn('new', 'add', 'Создать', 'primary', folder ? 'Создать' : 'Проект')}</div>
 <div id="collection">${collection()}</div></div></div></div>`
}
document.addEventListener('change', (e) => {
  if (e.target.id === 'sort') {
    sort = e.target.value
    $('#collection').innerHTML = collection()
  }
})
