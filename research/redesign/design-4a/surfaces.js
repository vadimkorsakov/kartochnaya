let toolOrigin, manualPoint, menuState, toolLabel
function placeTool() {
  const el = $('.floatingTool')
  if (!el) return
  const buttons = $$('.right button,nav button').filter((x) => x.dataset.a === anchor)
  const ref = buttons.find((x) => x.ariaLabel === toolLabel) || buttons[0]
  const r = ref?.getBoundingClientRect() || toolOrigin || { left: innerWidth, top: 80, right: 0 }
  const w = el.offsetWidth,
    h = el.offsetHeight,
    margin = 10
  const edge = ref?.closest('.right')?.getBoundingClientRect().left ?? r.left
  const candidates = [edge - w - margin, r.right + margin, r.left - w - margin]
  const initial = candidates.find((x) => x >= margin && x + w <= innerWidth - margin) ?? r.left
  const top = manualPoint?.y ?? r.top - 10
  const minY = Math.min(($('header')?.offsetHeight || 0) + 8, Math.max(8, innerHeight - h - margin))
  el.style.left = clamp(manualPoint?.x ?? initial, margin, innerWidth - w - margin) + 'px'
  el.style.top = clamp(top, minY, innerHeight - h - margin) + 'px'
}
document.addEventListener('pointerdown', (e) => {
  const head = e.target.closest('.floatingTool>.head')
  if (!head || e.button || e.target.closest('button')) return
  e.preventDefault()
  head.setPointerCapture(e.pointerId)
  const el = head.parentElement,
    x = e.clientX - el.offsetLeft,
    y = e.clientY - el.offsetTop
  head.onpointermove = (ev) => {
    manualPoint = { x: ev.clientX - x, y: ev.clientY - y }
    placeTool()
  }
  head.onlostpointercapture = () => (head.onpointermove = null)
})
panels.confirmGroup = [
  'Удалить группу?',
  () =>
    note('Вместе с выделением будут удалены вложенные слои. Всего объектов · ' + targets().length) +
    row(action('dismiss', '', 'Отмена'), action('eraseGroup', 'delete', 'Удалить', 'danger')),
]
function removeGroup() {
  finish()
  edit(() => {
    const del = targets()
    page().ls = layers().filter((l) => !del.includes(l))
    d.ids = []
  })
  $('#viewport').focus()
}
const contextSelector =
  'article[data-kind],[data-layer],[data-id],[data-box],[data-a^="page:"],#viewport,[data-a="actions"]'
function entries(type, id) {
  if (type === 'project')
    return [
      ['project:' + id, 'folder_open', 'Открыть проект'],
      ['options:' + id, 'settings', 'Параметры'],
      null,
      ['custom:' + id, 'image', 'Своя обложка…'],
      ['auto:' + id, 'refresh', 'Из содержимого', '', !covers.has(id)],
    ]
  if (type === 'document')
    return [
      ['doc:' + id, 'open_in_new', 'Открыть'],
      ['copyDoc:' + id, 'content_copy', 'Сделать копию'],
      null,
      ['versionsOf:' + id, 'history', 'Версии · демо'],
    ]
  if (type === 'resource')
    return [
      ['inspectResource:' + id, 'zoom_in', 'Просмотреть'],
      ['useResource:' + id, 'image', 'На обложку проекта'],
    ]
  if (type === 'page')
    return [
      ['page:' + id, 'grid_view', 'Выбрать холст', '', id === d.i],
      ['clonePage:' + id, 'content_copy', 'Копия в конец'],
      null,
      ['addpage', 'add', 'Пустой холст'],
    ]
  if (!d.ids.length || type === 'empty')
    return [
      ['text', 'title', 'Добавить текст'],
      ['shapes', 'category', 'Фигуры'],
      ['background', 'palette', 'Фон холста'],
      null,
      ['fit', 'fit_screen', 'Вписать и центрировать', '0'],
    ]
  const l = one(),
    many = kind() === 'many',
    blocked = locked(),
    siblings = layers().filter((x) => x.parent === l.parent)
  return [
    ['dup', 'content_copy', 'Дублировать', 'Ctrl+D', blocked],
    ...(many
      ? [
          [
            'group',
            'stack_group',
            'Сгруппировать',
            '',
            blocked || !selected().every((x) => x.parent === l.parent),
          ],
        ]
      : l.type === 'group'
        ? [['ungroup', 'ungroup', 'Разгруппировать', '', blocked]]
        : l.type === 'image'
          ? [['crop', 'crop', 'Кадрировать', '', blocked]]
          : [['fill', 'palette', 'Заливка', '', blocked]]),
    ...(!many
      ? [
          null,
          ['up', 'flip_to_front', 'На уровень выше', '', blocked || siblings[0] === l],
          ['down', 'flip_to_back', 'На уровень ниже', '', blocked || siblings.at(-1) === l],
          null,
          [
            'lock:' + l.id,
            l.lock ? 'lock_open' : 'lock',
            l.lock ? 'Разблокировать' : 'Заблокировать',
            '',
            has(parent(l), 'lock'),
          ],
          ['hide:' + l.id, l.hide ? 'visibility' : 'visibility_off', l.hide ? 'Показать' : 'Скрыть'],
        ]
      : []),
    null,
    [
      'delete',
      'delete',
      many ? 'Удалить выделение' : l.type === 'group' ? 'Удалить группу…' : 'Удалить',
      'Del',
      blocked,
    ],
  ]
}
function dismissMenu(focus = true) {
  if (!menuState) return
  const { origin } = menuState
  $('.ctx')?.remove()
  menuState = null
  if (focus) (origin.isConnected ? origin : $('#viewport') || $('#search'))?.focus({ preventScroll: true })
}
function showMenu(target, event) {
  const node = target.closest(contextSelector)
  if (!node || $('.shade') || focusMode) return
  dismissMenu(false)
  const r = target.getBoundingClientRect()
  const { kind: k, id: obj, layer: layerId, box, a } = node.dataset
  const more = target.closest('[data-a="actions"]')
  let type =
    k ||
    (a?.startsWith('page:')
      ? 'page'
      : more
        ? 'selection'
        : node.id === 'viewport'
          ? event
            ? 'empty'
            : 'selection'
          : 'layer')
  let id = +(obj || box || layerId || a?.split(':')[1] || 0)
  const act = target.closest('button')?.dataset.a
  if (panel) {
    finish()
    render()
  }
  if (type === 'layer' && ((layerId && d.ids.length > 1) || !d.ids.includes(id))) choose([id])
  if (type === 'empty') choose([])
  const origin =
    (target.isConnected && target.closest('button')) ||
    (obj && $('#paper [data-id="' + id + '"]')) ||
    $$('button').find((b) => act && b.dataset.a === act) ||
    $(type === 'layer' && layerId ? '[data-a="pick:' + id + '"]' : '#viewport') ||
    $('#search')
  const el = document.createElement('div')
  el.className = 'ctx'
  el.setAttribute('role', 'menu')
  el.dataset.type = type
  el.innerHTML = entries(type, id)
    .map((item) => {
      if (!item) return '<hr>'
      const [cmd, i, t, key = '', off] = item
      return `<button role="menuitem" tabindex="-1" data-command="${cmd}" ${off ? 'disabled' : ''} class="${cmd === 'delete' ? 'danger' : ''}">${icon(i)}${t}<kbd>${key}</kbd></button>`
    })
    .join('')
  document.body.append(el)
  const keyboardRect = node.id === 'viewport' ? $('.bounds')?.getBoundingClientRect() || r : r
  const x = event?.clientX ?? keyboardRect.left,
    y = event?.clientY ?? keyboardRect.bottom + 4
  el.style.left = clamp(x, 8, innerWidth - el.offsetWidth - 8) + 'px'
  el.style.top =
    clamp(
      y + el.offsetHeight > innerHeight - 8 ? (event?.clientY ?? keyboardRect.top) - el.offsetHeight - 4 : y,
      8,
      innerHeight - el.offsetHeight - 8,
    ) + 'px'
  menuState = { origin, doc: d, ids: d.ids.join(), index: d.i, folder, home }
  $('#tip').textContent = ''
  $('button:enabled', el)?.focus()
  el.onclick = (e) => {
    const cmd = e.target.closest('button:enabled')?.dataset.command
    if (!cmd || !menuState) return
    const m = menuState
    dismissMenu()
    if (m.doc !== d || m.ids !== d.ids.join() || m.index !== d.i || m.folder !== folder || m.home !== home)
      return
    run(cmd)
    if (document.activeElement === document.body)
      ($('#viewport') || $('#search'))?.focus({ preventScroll: true })
  }
}
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest('input,textarea,select,.sheet,.shade')) return
  if (e.target.closest(contextSelector)) {
    e.preventDefault()
    showMenu(e.target, e)
  }
})
document.addEventListener(
  'click',
  (e) => {
    const b = e.target.closest('[data-a="actions"],[data-more]')
    if (b && !$('.shade')) {
      e.stopImmediatePropagation()
      showMenu(b)
    }
  },
  true,
)
document.addEventListener(
  'pointerdown',
  (e) => {
    if (menuState && !e.target.closest('.ctx')) dismissMenu(false)
  },
  true,
)
window.addEventListener('resize', () => dismissMenu())
document.addEventListener(
  'wheel',
  (e) => {
    if (menuState && !e.target.closest('.ctx')) dismissMenu(false)
  },
  true,
)
document.addEventListener(
  'keydown',
  (e) => {
    if (e.isComposing || e.defaultPrevented || e.keyCode === 229 || e.getModifierState('AltGraph')) return
    if (menuState) {
      e.stopImmediatePropagation()
      e.preventDefault()
      const items = $$('.ctx button:enabled'),
        index = items.indexOf(document.activeElement)
      if (['Enter', ' '].includes(e.key)) items[index]?.click()
      if (['Escape', 'Tab'].includes(e.key)) dismissMenu()
      if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key))
        items[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        ].focus()
    } else if (
      (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) &&
      !e.target.closest('input,textarea,select,.sheet,.shade') &&
      e.target.closest(contextSelector)
    ) {
      e.preventDefault()
      showMenu(e.target)
    }
  },
  true,
)
