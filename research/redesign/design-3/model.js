const $ = (s, p = document) => p.querySelector(s),
  $$ = (s, p = document) => [...p.querySelectorAll(s)]
const esc = (s) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const list = (n, f) => Array.from({ length: n }, (_, i) => f(i)),
  clamp = (x, a, b) => Math.max(a, Math.min(x, b))
const hues = [
  '#7457ed',
  '#285add',
  '#39bdff',
  '#32994c',
  '#009e91',
  '#ff8228',
  '#ec324b',
  '#dd378b',
  '#ffd600',
  '#747474',
]
const titles = ['ОРБИТА', 'ПУЛЬС', 'МИРАЖ', 'СФЕРА', 'ИМПУЛЬС', 'НЕОН', 'ВОЗДУХ', 'КОНТУР', 'СЕВЕР', 'ЭХО']
const types = {
  text: 'Текст',
  image: 'Изображение',
  shape: 'Фигура',
  group: 'Группа',
  doc: 'Холст',
  many: 'Выделение',
}
const glyph = {
  text: 'title',
  image: 'image',
  shape: 'rectangle',
  group: 'folder_open',
  doc: 'crop_square',
  many: 'select_all',
}
let serial = 1000
function layer(id, type, name, x, y, w, h, extra = {}) {
  return {
    id,
    type,
    name,
    x,
    y,
    w,
    h,
    angle: 0,
    alpha: 100,
    fill: '#ffffff',
    end: '#7457ed',
    stroke: '#7457ed',
    line: 0,
    blur: 0,
    radius: 0,
    crop: 100,
    dx: 0,
    dy: 0,
    mode: 'normal',
    ...extra,
  }
}
function textLayer(id, str, x, y, w, h, size, track = 0, weight = 700) {
  return layer(id, 'text', str, x, y, w, h, {
    str,
    size,
    track,
    weight,
    font: 'Arial',
    leading: 100,
    align: 'left',
    runs: [],
    indent: 0,
    markSize: 100,
    markGap: 20,
    underWeight: 8,
    underOffset: 10,
  })
}
function poster(n, i) {
  const light = n === 1 || n % 7 === 5,
    ink = light ? '#141125' : '#ffffff',
    title = titles[(i + n) % 10]
  const ls = [
    textLayer(1, title, 90, 130, 1820, 370, title.length > 6 ? 320 : 380, -22),
    textLayer(
      2,
      `${i < 8 ? 24 + i + '.08' : '0' + (i - 7) + '.09'}   /   20:00`,
      90,
      1710,
      1000,
      170,
      115,
      -4,
    ),
    textLayer(3, ['Сцена «Волна»', 'Зал «Союз»', 'Клуб «Сигнал»'][i % 3], 1050, 1730, 850, 130, 90, -2, 500),
    textLayer(4, 'ЭЛЕКТРОННАЯ МУЗЫКА', 96, 70, 1300, 65, 46, 6),
    textLayer(5, `LIVE    /    ${String(i + 1).padStart(2, '0')}`, 1380, 70, 510, 65, 46, 6),
    layer(6, 'shape', 'Линия', 96, 1680, 1808, 5),
    layer(7, 'shape', 'Маркер', 94, 1900, 86, 26, { fill: '#ceff56', radius: 15 }),
    textLayer(8, 'ЛЕТНЯЯ СЕРИЯ    /    2027', 220, 1887, 1600, 70, 45, 5),
    layer(9, 'image', 'Скульптура', 0, 0, 2000, 2000, { hue: ((i + n) * 54) % 360, negative: light }),
  ]
  ls[2].align = ls[4].align = 'right'
  for (let l of ls) {
    if (l.id < 9 && l.id !== 7) l.fill = ink
    if ([2, 3, 6, 7, 8].includes(l.id)) l.parent = 10
  }
  ls.sort((a, b) => [1, 2, 3, 6, 7, 8, 4, 5, 9].indexOf(a.id) - [1, 2, 3, 6, 7, 8, 4, 5, 9].indexOf(b.id))
  ls.splice(1, 0, layer(10, 'group', 'Событие', 90, 1680, 1820, 280))
  if (n === 2) {
    ls[1].parent = 11
    ls.unshift(layer(11, 'group', 'Композиция', 90, 1680, 1820, 280))
    ls.at(-1).mask = true
    ls[1].shadow = true
  }
  if (n === 3 && i === 0)
    ls.splice(
      -1,
      0,
      ...list(100, (j) => layer(20 + j, 'shape', 'Точка ' + (j + 1) + ' · Декоративные элементы летней серии', 90 + j * 18, 550, 9, 9, { radius: 5 })),
    )
  if (n === 4) {
    ls.unshift(layer(15,'shape','Вектор · Сигнал',1500,195,310,175,{
      fill:'#ceff56', contour:'polygon(0 40%,24% 40%,38% 0,58% 65%,74% 10%,87% 45%,100% 45%,100% 62%,80% 62%,75% 48%,59% 100%,38% 35%,32% 58%,0 58%)'
    }))
    for (const l of ls) {
      if (l.id === 9) l.y = 470
      if ([10, 2, 3, 6, 7, 8].includes(l.id)) l.y += 1000
    }
    ls.push(textLayer(12, 'БОЛЬШАЯ СЦЕНА    /    ВХОД С 19:00', 90, 2500, 1800, 120, 67, 2))
  }
  if (n === 5) {
    for (const l of ls) {
      if (l.id === 9) l.x = 970
      if (l.id === 1) {
        l.size = 275
        l.w = 1250
        l.y = 650
      }
      if (l.id === 3) {
        l.x = 90
        l.y = 1520
        l.align = 'left'
      }
      if (l.id === 6) l.w = 960
      if (l.id === 5) l.x += 1000
    }
  }
  return { ls, bg: light ? '#f4f4ff' : '#100e20' }
}
const names = [
  'Орбита · Летняя серия',
  'Пульс · Афиша',
  'Мираж · Свет и звук',
  'Сфера · 100 точек',
  'Вертикальная афиша',
  'Программа фестиваля электронной музыки на набережной · Главная сцена',
]
const docs = []
function get(n) {
  return (docs[n] ??= {
    n,
    project: Math.floor(n/6)+1,
    name: n>=6 && n%6<2 ? names[n%6] : names[n] || titles[n % 10] + ' · Концерт № ' + (n + 1),
    kind: ['Карточка', 'Шаблон', 'Карточка'][n % 3],
    cloud: n % 3 === 2 && n < 18,
    w: n === 5 ? 3000 : 2000,
    h: n === 4 ? 3000 : 2000,
    pages: [poster(n, 0)],
    count: [10,1,3,100,30,1][n%6],
    i: 0,
    ids: [1],
    zoom: 1,
    sx: 0,
    sy: 0,
    past: [],
    future: [],
    status: 'ok',
  })
}
let tabs = [0, 1, 2],
  d = get(0),
  home = false,
  multi = false,
  pan = false,
  focusMode = false,
  rulers = true,
  left = true,
  right = true,
  lw = 248,
  rw = 308
let panel = '',
  stack = [],
  draft = null,
  anchor = '',
  range = null,
  query = '',
  category = 'Все',
  appearance = 'Системная',
  accent = hues[0],
  compact = false
let mobile = () => false
const page = () => (d.pages[d.i] ??= poster(d.n, d.i)),
  layers = () => page().ls,
  by = (id) => layers().find((l) => l.id === +id)
const selected = () => d.ids.map(by).filter(Boolean),
  one = () => selected()[0] || {},
  kind = () => (d.ids.length > 1 ? 'many' : one().type || 'doc')
const parent = (l) => l && by(l.parent),
  has = (l, key) => !!l && (l[key] || has(parent(l), key))
const targets = () =>
  layers().filter((l) => {
    for (let a = l; a; a = parent(a)) if (d.ids.includes(a.id)) return true
  })
const locked = () => targets().some((l) => has(l, 'lock'))
function snapshot() {
  return JSON.stringify([d.i, page(), d.ids, d.w, d.h])
}
function restore(s) {
  let [i, p, ids, w, h] = JSON.parse(s)
  Object.assign(d, { i, ids, w, h })
  d.pages[i] = p
  range = null
}
function record(s) {
  if (snapshot() === s) return
  d.past.push(s)
  if (d.past.length > 80) d.past.shift()
  d.future = []
  if (d.status === 'ok') {
    const doc = d
    doc.status = 'saving'
    setTimeout(() => {
      if (doc.status === 'saving') {
        doc.status = 'ok'
        if (doc === d && $('#sync')) $('#sync').innerHTML = sync()
      }
    }, 800)
  }
}
function edit(f, force = false, inline = false) {
  if (!force && locked()) return notify('Сначала снимите блокировку')
  let s = snapshot()
  f()
  if (!draft) record(s)
  if (inline) refreshPaper()
  else render()
}
function step(redo) {
  const [a, b] = redo ? [d.future, d.past] : [d.past, d.future]
  if (!a.length) return
  b.push(snapshot())
  restore(a.pop())
  render()
}
function brightness(hex) {
  let [r, g, b] = hex
    .slice(1)
    .match(/../g)
    .map((x) => parseInt(x, 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const system = matchMedia('(prefers-color-scheme: dark)')
function theme() {
  const root = document.documentElement,
    dark = appearance === 'Тёмная' || (appearance === 'Системная' && system.matches)
  root.classList.toggle('dark', dark)
  root.classList.toggle('dense', compact)
  let c = accent
  while (dark ? brightness(c) < 0.405 : brightness(c) > 0.14)
    c =
      '#' +
      c
        .slice(1)
        .match(/../g)
        .map((v) =>
          Math.round(parseInt(v, 16) * 0.94 + (dark ? 15.3 : 0))
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')
  root.style.setProperty('--a', c)
}
system.onchange = theme
function notify(s) {
  $('#toast').textContent = s
  clearTimeout(notify.id)
  notify.id = setTimeout(() => ($('#toast').textContent = ''), 2900)
}
