const icon = (k) => (k ? `<i aria-hidden="true">${k}</i>` : '')
function btn(a, k, t, c = '', label = '', off = false) {
  return `<button data-a="${esc(a)}" class="${c}" aria-label="${esc(t)}" ${off ? 'disabled' : ''} ${c.split(' ').includes('on') ? 'aria-pressed="true"' : ''}>${icon(k)}${label ? `<span>${esc(label)}</span>` : ''}</button>`
}
const row = (...x) => `<div class="row">${x.join('')}</div>`,
  flex = '<div class="grow"></div>'
const action = (a, k, t, c = '') => btn(a, k, t, 'wide ' + c, t)
const group = (t, body, a = '', k = 'tune') =>
  `<section><div class="head"><strong>${t}</strong>${a ? btn(a, k, t + ' · параметры') : ''}</div>${body}</section>`
const options = (items) => items.map(([a, k, t, on]) => btn(a, k, t, on ? 'on' : '')).join('')
const logo = () => btn('home', 'stacks', 'Библиотека', 'logo')
const status = {
  ok: ['sync_saved_locally', 'Демо · в памяти'],
  saving: ['sync', 'Запись…'],
  error: ['error', 'Ошибка записи'],
  offline: ['cloud_off', 'Нет сети'],
  conflict: ['sync_problem', 'Конфликт версий'],
}
function sync() {
  let [k, t] = status[d.status]
  return btn('sync', k, t, ['ok', 'saving'].includes(d.status) ? 'quiet' : 'warn', mobile() ? '' : t)
}
function header() {
  const history =
    btn('undo', 'undo', 'Отменить', '', '', !d.past.length || !!draft) +
    btn('redo', 'redo', 'Повторить', '', '', !d.future.length || !!draft)
  if (focusMode) return ''
  return `<header>${logo()}${btn('project:' + d.project, 'folder', projects[d.project - 1], 'projectName', projects[d.project - 1])}${mobile() ? btn('tabs', 'tab', 'Документы · ' + d.name, 'grow', d.name.split(' · ')[0]) : `<div class="tabs">${tabs.map((i) => `<div class="tab ${d.n === i ? 'on' : ''}">${btn('doc:' + i, '', get(i).name, 'grow', innerWidth < 1250 ? get(i).name.split(' · ')[0] : get(i).name)}${btn('close:' + i, 'close', 'Закрыть ' + get(i).name)}</div>`).join('')}</div>${btn('new', 'add', 'Создать')}${btn('tabs', 'expand_more', 'Вкладки проекта')}<em></em>${history}${btn('history', 'history', 'История')}${flex}`}<div id="sync">${sync()}</div>${mobile() ? history : btn('commands', 'search', 'Поиск команд') + btn('settings', 'settings', 'Оформление')}${btn('export', 'ios_share', 'Экспорт', 'primary', mobile() ? '' : 'Экспорт')}${mobile() ? btn('more', 'more_horiz', 'Ещё') : ''}</header>`
}
const toolbox = [
  ['pointer', 'arrow_selector_tool', 'Выбрать'],
  ['pan', 'pan_tool', 'Рука'],
  ['text', 'title', 'Текст'],
  ['shapes', 'category', 'Фигуры'],
  ['pen', 'stylus_fountain_pen', 'Перо'],
  ['brush', 'brush', 'Кисть'],
  ['image', 'image', 'Фото'],
  ['assets', 'folder', 'Ресурсы'],
]
function rail() {
  return `<nav>${toolbox.map(([a, k, t], i) => (i === 2 || i === 7 ? '<hr>' : '') + btn(a, k, t, (a === 'pointer' && !pan) || (a === 'pan' && pan) ? 'on' : '')).join('')}${flex}${btn('rulers', 'square_foot', 'Линейки', rulers ? 'on' : '')}${btn('focus', 'fullscreen', 'Свободный холст')}</nav>`
}
let iconsOnly = false,
  split = 0
function miniature(l) {
  const ratio = l.w / l.h
  const fill = paintCSS(l)
  return `<div class="mini"><div class="${l.type === 'image' ? 'art' : ''}" style="clip-path:${l.contour || 'none'};width:${Math.min(26, 26 * ratio)}px;height:${Math.max(2, Math.min(26, 26 / ratio))}px;border-radius:${(l.radius / Math.max(l.w, l.h)) * 26}px;${l.type === 'image' ? 'filter:' + artFilter(l) : 'background:' + fill}"></div></div>`
}
function tree() {
  return `<div class="head"><strong>Слои</strong>${flex}${btn('treeMode', iconsOnly ? 'grid_view' : 'density_small', iconsOnly ? 'Миниатюры' : 'Компактные слои', iconsOnly ? 'on' : '')}${btn('multi', 'select_all', 'Несколько слоёв', multi ? 'on' : '')}${btn('actions', 'more_horiz', 'Действия со слоем')}</div><div data-place="tree-${d.n}-${d.i}" class="tree scroll ${iconsOnly ? 'icons' : 'pictures'}">${layers()
    .filter((l) => !has(parent(l), 'fold'))
    .map((l) => {
      const g = l.type === 'group'
      return `<div data-layer="${l.id}" class="layer ${d.ids.includes(l.id) ? 'on' : ''}" style="padding-left:${parent(parent(l)) ? 32 : parent(l) ? 16 : 0}px">
 ${g ? btn('fold:' + l.id, l.fold ? 'chevron_right' : 'expand_more', l.fold ? 'Раскрыть группу' : 'Свернуть группу') : ''}${btn('pick:' + l.id, iconsOnly || g || l.type === 'text' ? (l.contour ? 'polyline' : glyph[l.type]) : '', l.name, 'grow ' + (has(l, 'hide') ? 'quiet' : ''), l.name).replace('<span>', iconsOnly || g || l.type === 'text' ? '<span>' : miniature(l) + '<span>')}${btn('lock:' + l.id, l.lock ? 'lock' : 'lock_open', 'Блокировка · ' + l.name, l.lock ? '' : 'hover')}${btn('hide:' + l.id, l.hide ? 'visibility_off' : 'visibility', 'Видимость · ' + l.name, l.hide ? '' : 'quiet')}</div>`
    })
    .join('')}</div>`
}
function thumbs() {
  return `<div class="head"><strong>Холсты</strong><small>${d.i + 1} / ${d.count}</small>${flex}${btn('pages', 'grid_view', 'Все холсты')}${btn('addpage', 'add', 'Добавить холст')}</div><div class="thumbs" data-place="grid-${d.n}" style="--split:${split ? split + 'px' : d.count <= 3 ? 'auto' : '36%'}">${list(d.count, (i) => `<button data-a="page:${i}" aria-current="${i === d.i}" aria-label="Холст ${i + 1}" class="${i === d.i ? 'on' : ''}">${preview(d, i)}${i + 1}</button>`).join('')}</div><div id="divider" role="separator" aria-label="Высота сетки холстов" tabindex="0"></div>`
}
function preview(doc, i = 0) {
  const p = doc.pages[i] || poster(doc.n, i),
    l = p.ls.find((x) => x.type === 'image'),
    t = p.ls.find((x) => x.type === 'text' && !x.hide)
  return `<div class="preview" style="background:${paperColor(p)}">${l && !l.hide ? `<div class="art" style="${l.photo ? `background-image:url(${l.photo});` : ``}filter:${artFilter(l)}"></div>` : ''}<b style="color:${t?.fill || '#fff'};${t?.paint ? `background:${paintCSS(t)};background-clip:text;color:transparent` : ''}">${esc(t?.str || '')}</b></div>`
}
function artFilter(l) {
  return `hue-rotate(${l.hue || 0}deg) invert(${l.negative ? 1 : 0})`
}
function styleText(l) {
  return `font-family:${l.font},sans-serif;font-weight:${l.weight};font-size:${l.size}px;letter-spacing:${l.track}px;color:${l.fill};text-decoration:${l.under ? 'underline ' + (l.decoration || 'solid') : ''} ${l.strike ? 'line-through' : ''};text-decoration-color:${l.underColor || 'currentColor'};text-decoration-thickness:${l.underWeight}px;text-underline-offset:${l.underOffset}px;text-transform:${l.casing || 'none'};font-style:${l.italic ? 'italic' : 'normal'};vertical-align:${l.base || 'baseline'};-webkit-text-stroke:${l.line}px ${l.stroke};`
}
function rich(l) {
  let chars = '',
    prev = 0
  const cuts = [...new Set([0, l.str.length, ...l.runs.flatMap((r) => [r.a, r.b])])].sort((a, b) => a - b)
  for (let end of cuts.slice(1)) {
    const st = Object.assign({}, l, ...l.runs.filter((r) => prev >= r.a && end <= r.b).map((r) => r.style))
    chars += `<span style="${styleText(st)}">${esc(l.str.slice(prev, end))}</span>`
    prev = end
  }
  return chars
}
const pos = (l) => `left:${l.x}px;top:${l.y}px;width:${l.w}px;height:${l.h}px;transform:rotate(${l.angle}deg)`
function draw() {
  const p = page()
  return `<div id="paper" style="width:${d.w}px;height:${d.h}px;background:${paperColor(p)}">${[...p.ls]
    .reverse()
    .map((l) => {
      if (has(l, 'hide') || l.type === 'group') return ''
      const t = l.type === 'text',
        pic = l.type === 'image',
        paint = paintCSS(l)
      return `<div tabindex="0" aria-label="${esc(l.name)}" data-id="${l.id}" class="object" style="clip-path:${l.contour || 'none'};${pos(l)} scaleX(${l.flip ? -1 : 1});opacity:${((l.alpha / 100) * (parent(l)?.alpha ?? 100)) / 100};mix-blend-mode:${l.mode};filter:blur(${l.blur}px) ${l.shadow ? 'drop-shadow(10px 18px 22px #0009)' : ''};border-radius:${l.radius}px;${t ? styleText(l) + `line-height:${l.leading}%;text-align:${l.align};padding-left:${l.indent}px;white-space:${l.wrap ? 'pre-wrap' : 'pre'};${l.paint || l.opacity != null ? `background:${paint};background-clip:text;-webkit-text-fill-color:transparent` : ''}` : `border:${l.line}px solid ${l.stroke};overflow:hidden;${pic ? '' : 'background:' + paint}`}">${t ? (l.marker ? `<span style="color:${l.markColor || l.fill};font-size:${l.markSize}%;margin-right:${l.markGap}px">${esc(l.marker)}</span>` : '') + rich(l) : pic ? `<div class="art" style="${l.photo ? `background-image:url(${l.photo});` : ``}filter:${artFilter(l)};transform:translate(${l.dx}%,${l.dy}%) scale(${l.crop / 100});${l.mask ? 'clip-path:ellipse(47% 40% at 50% 52%)' : ''}"></div>` : ''}</div>`
    })
    .join('')}</div>`
}
function scene() {
  return `<div id="scene" class="${pan ? 'pan' : ''}">${!mobile() && !focusMode && rulers ? '<div class="ruler"></div><div class="ruler vertical"></div>' : ''}<div id="viewport" tabindex="0" role="region" aria-label="Холст ${d.i + 1} · ${esc(one().name || d.name)}"><div id="plane">${draw()}</div></div>${focusMode ? btn('focus', 'fullscreen_exit', 'Вернуть панели', 'restore') : mobile() ? (panel ? '' : `<div class="floating">${btn('pages', 'view_carousel', 'Холсты', '', d.i + 1 + ' / ' + d.count)}${d.status !== 'ok' ? sync() : ''}${flex}${btn('layers', 'layers', 'Слои')}${btn('fit', 'fit_screen', 'Вписать')}${btn('focus', 'fullscreen', 'Просмотр')}</div>`) : `<footer>${btn('left', left && (innerWidth >= 970 || smallLeft) ? 'left_panel_close' : 'left_panel_open', 'Панель слоёв')}<small>${d.w} × ${d.h} px</small>${flex}${btn('minus', 'remove', 'Уменьшить')}<label class="percent"><input id="scale" inputmode="numeric" aria-label="Масштаб от 4 до 800 процентов">%</label>${btn('plus', 'add', 'Увеличить')}${btn('fit', 'fit_screen', 'Вписать и центрировать')}${btn('right', right ? 'right_panel_close' : 'right_panel_open', 'Инспектор')}</footer>`}</div>`
}
let scale = 1
function fit() {
  let el = $('#viewport')
  if (!el) return
  let plane = $('#plane'),
    w = el.clientWidth,
    h = el.clientHeight,
    pad = mobile() ? 26 : 72
  scale = d.manual ?? clamp(Math.min((w - pad) / d.w, (h - pad) / d.h), 0.04, 3)
  plane.style.cssText = `left:${(w - d.w * scale) / 2 + d.sx}px;top:${(h - d.h * scale) / 2 + d.sy}px;width:${d.w * scale}px;height:${d.h * scale}px;--s:${scale}`
  if ($('#scale')) $('#scale').value = Math.round(scale * 100)
  $$('.bounds,.bubble', plane).forEach((e) => e.remove())
  if (focusMode) return
  for (let l of selected().filter((x) => !has(x, 'hide'))) {
    plane.insertAdjacentHTML(
      'beforeend',
      `<div data-box="${l.id}" class="bounds" style="left:${l.x * scale}px;top:${l.y * scale}px;width:${l.w * scale}px;height:${l.h * scale}px;transform:rotate(${l.angle}deg)">${locked() ? icon('lock') : ['nw', 'ne', 'sw', 'se'].map((c) => `<div data-corner="${c}"></div>`).join('')}</div>`,
    )
  }
  if (panel === 'fill' && one().paint === 'gradient' && !has(one(), 'hide')) gradientHandles(plane, one())
  if (mobile() && !panel && d.ids.length && !has(one(), 'hide') && h > 300 && plane.offsetTop > 58) {
    const top = plane.offsetTop - 58
    plane.insertAdjacentHTML(
      'beforeend',
      `<div class="bubble" style="top:${top - plane.offsetTop}px;left:${(w - 146) / 2 - plane.offsetLeft}px">${btn('dup', 'content_copy', 'Дублировать', '', '', locked())}${btn('actions', 'more_horiz', 'Действия')}${btn('delete', 'delete', 'Удалить', '', '', locked())}</div>`,
    )
  }
}
