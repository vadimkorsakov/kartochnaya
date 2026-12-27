let smallLeft = false
const propertyPanels =
  'edit font families category advanced fill background stroke fx size spacing lists underline rules path position alpha crop mask replace document'.split(
    ' ',
  )
let popup = true
const positions = new Map()
const side = () =>
  !popup &&
  right &&
  !focusMode &&
  !home &&
  (propertyPanels.includes(panel) || ['shapes', 'brush', 'pen', 'assets'].includes(panel))
const floating = () =>
  !home && !side() && (propertyPanels.includes(panel) || ['shapes', 'brush', 'pen', 'assets'].includes(panel))
function sheet() {
  if (!panel) return ''
  const [title, content] = panels[panel]
  return `<div style="--width:${rw}px" class="sheet ${side() ? 'side' : floating() ? 'floatingTool' : 'modal'}" data-panel="${panel}" role="dialog" aria-modal="${!side() && !floating()}" aria-label="${title}">
 <div class="head">${stack.length ? btn('back', 'arrow_back', 'Назад') : ''}<strong>${title}</strong>${flex}${btn('dismiss', 'close', 'Закрыть')}</div><div class="body scroll" data-place="panel-${panel}">${content()}</div></div>`
}
function render() {
  const focused = document.activeElement
  const keep = focused?.dataset.a
  theme()
  for (const el of $$('.scroll,.thumbs,.tabs,.strip'))
    positions.set(el.dataset.place || el.className, [el.scrollTop, el.scrollLeft])
  const single = innerWidth < 970
  const showR = !focusMode && right,
    showL = !focusMode && left && (!single || smallLeft)
  const rpanel = side()
  $('main').innerHTML =
    (home
      ? library()
      : header() +
        `<div class="work">
 ${showL ? `<aside style="width:${lw}px">${thumbs()}${tree()}<div data-resize="left"></div></aside>` : ''}${!focusMode ? rail() : ''}${scene()}
 ${rpanel ? sheet() : showR ? `<aside class="right" style="width:${rw}px"><div class="scroll" data-place="inspector-${d.n}-${d.i}-${d.ids}">${inspector()}</div><div data-resize="right"></div></aside>` : ''}</div>`) +
    (floating() ? sheet() : panel && !side() ? `<div class="shade">${sheet()}</div>` : '')

  if ($('.shade')) $$('main > :not(.shade)').forEach((e) => (e.inert = true))
  for (const el of $$('.scroll,.thumbs,.tabs,.strip')) {
    const pos = positions.get(el.dataset.place || el.className)
    if (pos) {
      el.scrollTop = pos[0]
      el.scrollLeft = pos[1]
    }
  }
  fit()
  placeTool()
  if (keep && !focused.isConnected) focusAction(keep)
  if (panel && focused?.closest?.('.sheet') && document.activeElement === document.body)
    $('.sheet button')?.focus({ preventScroll: true })
  $('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if ($('#copy') && range) $('#copy').setSelectionRange(range.a, range.b)
  $('#tip').textContent = ''
}
function focusAction(a, label) {
  if (!a) return
  const buttons = $$('button').filter((e) => e.dataset.a === a && !e.closest('[inert]'))
  const target = buttons.find((x) => x.ariaLabel === label) || buttons[0]
  target?.focus({ preventScroll: true })
}
function resizeGrid(px) {
  const el = $('.thumbs')
  split = clamp(px, 82, el.parentElement.clientHeight * 0.65)
  el.style.setProperty('--split', split + 'px')
}
function zoomStep(dir, e) {
  const grid = Math.round(scale * 1e10) / 1e9
  const next = clamp((dir > 0 ? Math.floor(grid) + 1 : Math.ceil(grid) - 1) / 10, 0.04, 8)
  const r = $('#viewport').getBoundingClientRect()
  const x = e ? e.clientX - r.left - r.width / 2 : 0,
    y = e ? e.clientY - r.top - r.height / 2 : 0
  d.sx = x + ((d.sx - x) * next) / scale
  d.sy = y + ((d.sy - y) * next) / scale
  d.manual = next
}
document.addEventListener('focusin', (e) => {
  if (e.target.id === 'scale') e.target.select()
})
document.addEventListener('focusout', (e) => {
  if (e.target.id === 'scale') {
    e.target.removeAttribute('aria-invalid')
    fit()
  }
})
const previousFocus = []
function open(k) {
  if (!panel) {
    toolOrigin = document.activeElement?.getBoundingClientRect()
    toolLabel = document.activeElement?.ariaLabel
    manualPoint = null
    stopIndex = 0
  }
  if (k === 'actions') return showMenu(document.activeElement)

  if (!panel) {
    anchor = document.activeElement?.dataset.a || (k === 'fill' ? 'fill' : anchor)
    stack = []
  } else if (k !== panel) {
    previousFocus[stack.length] = document.activeElement?.dataset.a
    stack.push(panel)
  }
  if (propertyPanels.includes(k) && !draft && !['fill', 'background'].includes(k)) draft = snapshot()
  panel = k
  render()
  if ($('.body')) $('.body').scrollTop = 0
  if (panel === 'layers') $('.layer.on')?.scrollIntoView({ block: 'nearest' })
  const el = $('#name') || $('#copy') || $('#command') || $('.sheet button')
  el?.focus({ preventScroll: true })
  if ($('#copy') && !range) $('#copy').select()
}
function finish(commit = true) {
  flushPaint()
  if (document.activeElement?.matches('input,textarea')) document.activeElement.blur()
  if (draft) {
    if (commit) record(draft)
    else restore(draft)
  }
  draft = null
  range = null
  panel = ''
  stack = []
}
function closePanel(commit = false) {
  finish(commit)
  render()
  focusAction(anchor, toolLabel)
  if (document.activeElement === document.body) $('#viewport')?.focus()
}
function choose(ids) {
  finish()
  d.ids = ids.filter((id) => by(id))
  for (let l of selected()) for (let p = parent(l); p; p = parent(p)) p.fold = false
  render()
  $('.layer.on')?.scrollIntoView({ block: 'nearest' })
  if ($('.strip')) $('.strip').scrollLeft = 0
}
function pick(id, toggle = false) {
  choose(toggle || multi ? (d.ids.includes(id) ? d.ids.filter((x) => x !== id) : [...d.ids, id]) : [id])
}
function switchDoc(i) {
  finish()
  home = false
  multi = false
  pan = false
  focusMode = false
  if (d.project !== get(i).project) tabs = []
  folder = get(i).project
  checked = []
  if (!tabs.includes(i)) tabs.push(i)
  d = get(i)
  render()
}
function refreshPaper() {
  if ($('#paper')) {
    $('#paper').outerHTML = draw()
    fit()
  }
  if ($('#sync')) $('#sync').innerHTML = sync()
  for (const a of ['undo', 'redo']) {
    let b = $('header [data-a=' + a + ']')
    if (b) b.disabled = !!draft || !(a === 'undo' ? d.past : d.future).length
  }
}
function update(k, v, inline = false) {
  if (k === 'accent') {
    accent = v
    if (inline) theme()
    else render()
    return
  }
  edit(
    () => {
      if (k === 'bg') {
        page().bg = v
        return
      }
      if (k === 'width' || k === 'height') {
        d[k === 'width' ? 'w' : 'h'] = v
        return
      }
      if (k === 'weight' || k === 'hue') v = +v
      for (const l of selected()) {
        if (
          range &&
          l.runs &&
          [
            'fill',
            'font',
            'size',
            'weight',
            'italic',
            'under',
            'strike',
            'track',
            'casing',
            'base',
            'decoration',
            'line',
            'stroke',
          ].includes(k)
        ) {
          l.runs.push({ ...range, style: { [k]: v } })
          continue
        }
        if (l.runs) for (const r of l.runs) delete r.style[k]
        if (l.type === 'group' && ['x', 'y', 'w', 'h'].includes(k)) {
          const axis = k === 'w' ? 'x' : k === 'h' ? 'y' : k
          for (const a of targets().filter((a) => a !== l)) {
            if (axis === k) a[k] += v - l[k]
            else {
              a[axis] = l[axis] + ((a[axis] - l[axis]) * v) / l[k]
              a[k] *= v / l[k]
            }
          }
        }
        l[k] = v
      }
    },
    ['bg', 'width', 'height'].includes(k),
    inline,
  )
}
function insert(l) {
  finish()
  pan = false
  edit(() => {
    layers().unshift(l)
    d.ids = [l.id]
  }, true)
}
function duplicate() {
  const ls = targets(),
    map = new Map(ls.map((l) => [l.id, ++serial]))
  const copies = structuredClone(ls).map((l) => ({
    ...l,
    id: map.get(l.id),
    parent: map.get(l.parent) ?? l.parent,
    x: l.x + 55,
    y: l.y + 55,
  }))
  layers().unshift(...copies)
  d.ids = d.ids.map((x) => map.get(x))
}
function run(action, shift = false) {
  const [a, b, c] = action.split(':'),
    i = +b
  if (a === 'dismiss') return closePanel(true)
  if (a === 'photoSwap') return replacePhoto()
  if (a === 'delete' && selected().some((l) => l.type === 'group') && !locked()) return open('confirmGroup')
  if (a === 'eraseGroup') return removeGroup()
  if (projectAction(a, b, i)) return
  if (Object.hasOwn(panels, action)) return open(action)
  if (a === 'cancel' || a === 'apply') return closePanel(a === 'apply')
  if (a === 'back') {
    panel = stack.pop()
    render()
    focusAction(previousFocus[stack.length])
    return
  }
  if (a === 'set') return update(b, ['base'].includes(b) && value(b) === c ? 'baseline' : c)
  if (a === 'toggle') return update(b, !value(b))
  if (a === 'theme') appearance = b
  else if (a === 'density') compact = !compact
  else if (a === 'resetTheme') {
    appearance = 'Системная'
    accent = hues[0]
    compact = false
  } else if (a === 'marker') return update('marker', !i ? '' : i === 1 ? '1.' : '•')
  else if (a === 'cat') {
    category = cats[i]
    if (stack.at(-1) === 'families') stack.pop()
    panel = 'families'
  } else if (a === 'font') {
    update('font', fonts[i])
    if (stack.length) {
      panel = stack.pop()
      render()
      return
    }
    return closePanel(true)
  } else if (a === 'resetFonts') {
    category = 'Все'
    query = ''
  } else if (a === 'fitText' || a === 'fitBox') {
    const ctx = document.createElement('canvas').getContext('2d'),
      l = one()
    ctx.font = `${l.weight} ${l.size}px ${l.font}`
    ctx.letterSpacing = l.track + 'px'
    const w = ctx.measureText(l.str).width
    return a === 'fitBox'
      ? update('w', Math.ceil(w) || 1)
      : update('size', clamp(Math.floor((l.size * l.w) / Math.max(1, w)), 1, 5000))
  } else if (a === 'resetCrop') return edit(() => Object.assign(one(), { dx: 0, dy: 0, crop: 100 }))
  else if (a === 'align')
    return edit(() => {
      const objects = targets(),
        horizontal = i < 3,
        k = horizontal ? 'x' : 'y',
        size = horizontal ? 'w' : 'h'
      const delta = new Map(
        selected().map((l) => [l, (((horizontal ? d.w : d.h) - l[size]) * (i % 3)) / 2 - l[k]]),
      )
      for (const obj of objects) {
        let p = obj
        while (p && !delta.has(p)) p = parent(p)
        if (p) obj[k] += delta.get(p)
      }
    })
  else if (a === 'nudge')
    return edit(() =>
      targets().forEach((l) => {
        l.x += [-1, 0, 0, 1][i]
        l.y += [0, -1, 1, 0][i]
      }),
    )
  else if (a === 'undo' || a === 'redo') {
    if (!draft) step(a === 'redo')
    return
  } else if (a === 'pick') {
    return pick(i, shift)
  } else if (a === 'fold') {
    by(i).fold = !by(i).fold
  } else if (a === 'lock' || a === 'hide') {
    if (panel === 'actions') finish()
    return edit(() => (by(i)[a] = !by(i)[a]), true)
  } else if (a === 'format') format = b
  else if (a === 'series') series = !series
  else if (a === 'demo') {
    finish()
    notify('Демо · файл не создаётся и данные не передаются')
  } else if (a === 'both') {
    finish()
    d.status = 'ok'
    notify('Демо · обе версии сохранены в сценарии')
  } else if (a === 'account') {
    account = i
    finish()
    checked = []
    notify('Демо · аккаунт ' + (i + 1))
  } else if (a === 'doc') return switchDoc(i)
  else if (a === 'return') return switchDoc(d.n)
  else if (a === 'close') {
    if (['conflict', 'error'].includes(get(i).status)) {
      notify('Проверьте состояние сохранения')
      return
    }
    tabs = tabs.filter((x) => x !== i)
    if (!tabs.length) {
      resetLibrary()
      finish()
      home = true
    } else if (i === d.n) return switchDoc(tabs.at(-1))
  } else if (a === 'create') {
    const name = $('#name').value.trim() || 'Новый ' + b.toLowerCase()
    if (b === 'Проект') {
      projects.push(name)
      resetLibrary()
      section = 'Обзор'
      folder = projects.length
      home = true
      finish()
    } else {
      const doc = get(Math.max(limit, docs.length))
      limit = doc.n + 1
      doc.name = name
      doc.kind = b
      doc.cloud = false
      doc.pages = [{ ls: [], bg: '#ffffff' }]
      doc.ids = []
      doc.w = doc.h = 2000
      doc.project = home ? folder : d.project
      doc.count = 1
      return switchDoc(doc.n)
    }
  } else if (a === 'check') {
    checked = checked.includes(i) ? checked.filter((x) => x !== i) : [...checked, i]
  } else if (a === 'context') {
    checked = [i]
    return open('batch')
  } else if (a === 'copies') {
    for (let id of checked) {
      const n = Math.max(limit, docs.length)
      docs[n] = { ...structuredClone(get(id)), n, name: get(id).name + ' · копия', cloud: false }
      limit = n + 1
    }
    checked = []
    finish()
  } else if (a === 'uncheck') {
    checked = []
    finish()
  } else if (a === 'home') {
    finish()
    resetLibrary()
    home = true
  } else if (a === 'status') {
    finish()
    home = false
    d.status = b
    if (['error', 'conflict'].includes(b)) return open('sync')
  } else if (a === 'left') {
    if (innerWidth < 970) {
      smallLeft = !smallLeft
      left = true
    } else left = !left
  } else if (a === 'right') right = !right
  else if (a === 'rulers') rulers = !rulers
  else if (a === 'focus') {
    finish()
    focusMode = !focusMode
  } else if (a === 'multi') {
    multi = !multi
    finish()
    if (multi) notify('Касайтесь объектов для выбора')
  } else if (a === 'clear') {
    multi = false
    return choose([])
  } else if (a === 'pan' || a === 'pointer') pan = a === 'pan'
  else if (['fit', 'plus', 'minus'].includes(a)) {
    if (a === 'fit') {
      d.manual = null
      d.sx = d.sy = 0
    } else zoomStep(a === 'plus' ? 1 : -1)
    fit()
    return
  } else if (a === 'page' || a === 'addpage') {
    finish()
    if (a === 'addpage') {
      d.i = d.count++
      d.pages[d.i] = { bg: '#ffffff', ls: [] }
    } else d.i = i
    d.sx = d.sy = 0
    d.manual = null
    choose([])
    $('.thumbs .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return
  } else if (a === 'text') {
    insert(textLayer(++serial, 'Новый текст', 240, 800, 1500, 300, 190))
    return open('edit')
  } else if (a === 'shape')
    return insert(
      layer(++serial, 'shape', ['Прямоугольник', 'Круг', 'Линия'][i], 550, 570, 900, i === 2 ? 24 : 900, {
        radius: i === 1 ? 450 : 0,
        fill: '#ceff56',
      }),
    )
  else if (a === 'image') {
    home = false
    return insert(layer(++serial, 'image', 'Скульптура', 400, 400, 1200, 1200))
  } else if (['up', 'down', 'bottom', 'delete', 'group', 'ungroup', 'dup'].includes(a)) {
    finish()
    if (!d.ids.length) return
    return edit(() => {
      const l = one(),
        ls = layers(),
        idx = ls.indexOf(l)
      if (a === 'dup') duplicate()
      if (a === 'delete') {
        const del = targets()
        page().ls = ls.filter((x) => !del.includes(x))
        d.ids = []
      }
      if (['up', 'down', 'bottom'].includes(a)) {
        const children = (root) =>
          ls.filter((x) => {
            for (let p = x; p; p = parent(p)) if (p === root) return true
          })
        const siblings = ls.filter((x) => x.parent === l.parent),
          index = siblings.indexOf(l)
        const next = siblings[a === 'bottom' ? siblings.length - 1 : index + (a === 'up' ? -1 : 1)]
        if (next && next !== l) {
          const moving = children(l),
            others = ls.filter((x) => !moving.includes(x))
          others.splice(
            a === 'up' ? others.indexOf(next) : others.indexOf(children(next).at(-1)) + 1,
            0,
            ...moving,
          )
          page().ls = others
        } else notify('Достигнут край списка')
      }
      if (a === 'group') {
        if (!selected().every((x) => x.parent === l.parent)) return notify('Выберите слои одного уровня')
        const group = selected().filter((l) => !d.ids.includes(l.parent)),
          x = Math.min(...group.map((a) => a.x)),
          y = Math.min(...group.map((a) => a.y))
        const g = layer(
          ++serial,
          'group',
          'Группа',
          x,
          y,
          Math.max(...group.map((a) => a.x + a.w)) - x,
          Math.max(...group.map((a) => a.y + a.h)) - y,
        )
        g.parent = l.parent
        group.forEach((a) => (a.parent = g.id))
        ls.splice(Math.min(...group.map((a) => ls.indexOf(a))), 0, g)
        d.ids = [g.id]
        multi = false
      }
      if (a === 'ungroup') {
        d.ids = ls
          .filter((x) => x.parent === l.id)
          .map((x) => {
            x.parent = l.parent
            return x.id
          })
        ls.splice(idx, 1)
      }
    })
  }
  render()
}
document.addEventListener('click', (e) => {
  const button = e.target.closest('button[data-a]')
  if (button) {
    if (
      panel &&
      !button.closest('.sheet') &&
      !['fit', 'minus', 'plus', 'rulers', 'pan', 'pointer', 'treeMode', 'fold'].includes(
        button.dataset.a.split(':')[0],
      )
    ) {
      finish()
      if (['undo', 'redo'].includes(button.dataset.a)) render()
    }
    run(button.dataset.a, e.shiftKey)
    if (!panel && $('.sheet')) render()
    return
  }
  if (e.target.matches('.shade')) closePanel(true)
})
document.addEventListener('input', (e) => {
  const el = e.target,
    v = el.value
  if (el.id === 'query') {
    query = v
    if ($('.fastFonts')) $('.fastFonts').innerHTML = fontList()
    if ($('#results')) $('#results').innerHTML = fontList()
    else $('button[data-a=families] span').textContent = 'Найдено · ' + fonts.filter(matches).length
  }
  if (el.id === 'search') {
    filter = v
    $('#collection').innerHTML = collection()
  }
  if (el.id === 'command')
    $$('.body button').forEach((b) => (b.hidden = !b.textContent.toLowerCase().includes(v.toLowerCase())))
  if (el.type === 'range' && draft && el.dataset.key) {
    one()[el.dataset.key] = +v
    $('#paper').outerHTML = draw()
  }
  if (el.id === 'copy') {
    const l = one()
    l.name = l.str = v
    l.runs = []
    range = null
    $('#paper').outerHTML = draw()
  }
})
document.addEventListener(
  'select',
  (e) => {
    if (e.target.id !== 'copy' || !$('#selection')) return
    const { selectionStart: a, selectionEnd: b } = e.target
    range = b > a ? { a, b } : null
    $('#selection').textContent = range ? 'Выделено · ' + (b - a) : 'Весь слой'
  },
  true,
)
document.addEventListener('change', (e) => {
  const el = e.target,
    k = el.dataset.key
  if (!k) return
  let v = el.value
  if (el.type === 'number') {
    if (!v) {
      el.value = value(k) ?? ''
      return
    }
    v = clamp(+v, +el.min, +el.max)
  }
  if (el.type === 'range') v = +v
  if (
    ['fill', 'stroke', 'end', 'underColor', 'markColor', 'bg', 'accent'].includes(k) &&
    !/^#[0-9a-f]{6}$/i.test(v)
  ) {
    notify('Введите HEX в формате #7457ed')
    el.value = k === 'accent' ? accent : value(k)
    return
  }
  const inline = el.type === 'number' || el.type === 'text' || el.type === 'color'
  if (inline) for (const peer of $$('[data-key="' + k + '"]')) peer.value = v
  update(k, v, inline)
})
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.defaultPrevented || e.keyCode === 229 || e.getModifierState('AltGraph')) return
  if (e.target.id === 'scale') {
    if (e.key === 'Escape') {
      fit()
      e.target.blur()
    }
    if (e.key === 'Enter') {
      const v = e.target.value.trim()
      if (!/^\d+$/.test(v) || +v < 4 || +v > 800) {
        e.target.setAttribute('aria-invalid', 'true')
        notify('Введите от 4 до 800')
        return
      }
      d.manual = +v / 100
      fit()
      e.target.blur()
    }
    return
  }
  if (e.target.id === 'divider' && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault()
    resizeGrid($('.thumbs').offsetHeight + (e.key === 'ArrowUp' ? -20 : 20))
    return
  }
  if (
    !home &&
    !$('.shade') &&
    !e.target.closest('input,textarea,select') &&
    ['+', '=', '-', '0'].includes(e.key)
  ) {
    e.preventDefault()
    run(e.key === '0' ? 'fit' : e.key === '-' ? 'minus' : 'plus')
    return
  }
  if (e.key === 'Tab' && $('.shade')) {
    const buttons = $$('.sheet :is(button,input,textarea,select):not(:disabled)').filter(
      (x) => x.offsetHeight,
    )
    const first = buttons[0],
      last = buttons.at(-1)
    if ((e.shiftKey && e.target === first) || (!e.shiftKey && e.target === last)) {
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
      return
    }
  }
  if (e.key === 'Escape') {
    if (!panel && smallLeft && !home) {
      smallLeft = false
      render()
      return
    }
    if (stack.length) run('back')
    else if (panel) closePanel(true)
    else if (focusMode) run('focus')
    else if (!home) run('clear')
    return
  }
  if (e.key === 'F2' && !draft) {
    e.preventDefault()
    if (panel === 'lab') closePanel()
    else open('lab')
    return
  }
  if (e.target.id === 'query' && ['Enter', 'ArrowDown'].includes(e.key)) {
    e.preventDefault()
    if (panel !== 'families') open('families')
    $('#results button:not(:disabled)')?.focus()
    return
  }
  if (e.target.closest('#results') && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault()
    ;(e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling)?.focus()
    return
  }
  if (e.target.matches('input,textarea,select')) {
    if (e.key === 'Enter' && e.target.matches('input')) e.target.blur()
    return
  }
  if (home || $('.shade')) return
  if (panel) {
    if ((e.ctrlKey || e.metaKey) && ['KeyZ', 'KeyY'].includes(e.code) && !draft) {
      e.preventDefault()
      finish()
      step(e.code === 'KeyY' || e.shiftKey)
      render()
    }
    return
  }
  if (e.ctrlKey || e.metaKey) {
    const a = { KeyZ: e.shiftKey ? 'redo' : 'undo', KeyY: 'redo', KeyK: 'commands', KeyD: 'dup' }[e.code]
    if (a) {
      e.preventDefault()
      run(a)
    }
  } else if (e.key === 'Delete') run('delete')
  else if (e.key === 'F4') run('focus')
  else if (e.key.startsWith('Arrow') && !e.target.closest('button') && d.ids.length)
    run('nudge:' + ['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'].indexOf(e.key))
})
let drag
document.addEventListener('pointerdown', (e) => {
  if (!panel && e.target.closest('button[data-a]')) anchor = e.target.closest('button').dataset.a
  if (e.button === 1 && e.target.closest('#viewport')) {
    e.preventDefault()
    drag = { move: true, x: e.clientX, y: e.clientY, x0: d.sx, y0: d.sy }
    return
  }
  if (e.button || e.target.closest('button,input,textarea,select,.gradientAxis')) return
  const start = { x: e.clientX, y: e.clientY },
    resize = e.target.dataset.resize
  if (e.target.id === 'divider') {
    drag = { ...start, split: $('.thumbs').offsetHeight }
    return
  }
  if (resize) {
    drag = { ...start, resize, w: resize === 'left' ? lw : rw }
    return
  }
  if (!e.target.closest('#viewport')) return
  if (panel && !floating() && !side()) return
  const el = e.target.closest('[data-box],[data-id]'),
    corner = e.target.dataset.corner,
    id = +(el?.dataset.box || el?.dataset.id)
  if (pan || focusMode || !id) {
    drag = { ...start, move: true, x0: d.sx, y0: d.sy }
    return
  }
  if (!corner && (multi || e.shiftKey || !targets().some((l) => l.id === id))) pick(id, e.shiftKey)
  if (locked() || !targets().some((l) => l.id === id)) return
  if (draft) {
    record(draft)
    draft = snapshot()
  }
  drag = { ...start, id, corner, s: snapshot(), ls: structuredClone(targets()) }
})
document.addEventListener('pointermove', (e) => {
  if (!drag) return
  const g = drag,
    x = e.clientX - g.x,
    y = e.clientY - g.y
  if (!g.active && Math.hypot(x, y) < 4) return
  g.active = true
  if (g.split) {
    resizeGrid(g.split + y)
    return
  }
  if (g.resize) {
    if (g.resize === 'left') lw = clamp(g.w + x, 210, 354)
    else rw = clamp(g.w - x, 288, 390)
    render()
    return
  }
  if (g.move) {
    d.sx = g.x0 + x
    d.sy = g.y0 + y
    fit()
    return
  }
  const dx = Math.round(x / scale),
    dy = Math.round(y / scale)
  for (const l of g.ls) {
    const a = by(l.id)
    if (!g.corner) {
      a.x = l.x + dx
      a.y = l.y + dy
    } else {
      const west = g.corner.endsWith('w'),
        north = g.corner.startsWith('n')
      a.w = Math.max(10, l.w + (west ? -dx : dx))
      a.h = Math.max(10, l.h + (north ? -dy : dy))
      if (west) a.x = l.x + l.w - a.w
      if (north) a.y = l.y + l.h - a.h
    }
  }
  $('#paper').outerHTML = draw()
  fit()
  $('#plane').classList.toggle('guide', Math.abs(one().x + one().w / 2 - d.w / 2) * scale < 6)
})
document.addEventListener('pointerup', () => {
  const g = drag
  drag = null
  if (!g) return
  if (g.s && g.active) {
    record(g.s)
    if (draft) draft = snapshot()
    render()
  }
  if (g.move && !g.active && !pan && !focusMode && kind() !== 'doc') run('clear')
})
document.addEventListener('pointercancel', () => {
  if (drag?.s) restore(drag.s)
  drag = null
  render()
})
document.addEventListener('dblclick', (e) => {
  if (e.target.closest('#plane') && kind() === 'text' && !locked() && !panel && !focusMode) open('edit')
})
document.addEventListener(
  'wheel',
  (e) => {
    if (e.target.closest('#viewport')) {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) zoomStep(e.deltaY < 0 ? 1 : -1, e)
      else {
        d.sx -= e.shiftKey ? e.deltaY : e.deltaX
        d.sy -= e.shiftKey ? 0 : e.deltaY
      }
      fit()
    }
  },
  { passive: false },
)
let hold
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return
  const target = e.target.closest('button[aria-label],[data-tip]')
  if (!target) return
  hold = setTimeout(() => {
    const message = target.dataset.tip || target.ariaLabel
    notify(message)
    const stop = (ev) => {
      ev.preventDefault()
      ev.stopImmediatePropagation()
    }
    target.addEventListener('click', stop, { once: true, capture: true })
    setTimeout(() => target.removeEventListener('click', stop, true), 1800)
  }, 550)
})
for (const event of ['pointermove', 'pointercancel', 'pointerup'])
  document.addEventListener(event, () => clearTimeout(hold))
function tip(e) {
  const el = e.target.closest?.('[data-tip],button[aria-label]')
  if (
    !el ||
    el.closest('.ctx,.picker,.library') ||
    (el.querySelector('span') && !el.closest('.layer')) ||
    e.buttons ||
    e.pointerType === 'touch' ||
    (e.type === 'focusin' && !el.matches(':focus-visible'))
  )
    return
  const p = $('#tip'),
    r = el.getBoundingClientRect()
  p.textContent = el.dataset.tip || el.ariaLabel
  p.style.left = clamp(r.left, 4, innerWidth - p.offsetWidth - 5) + 'px'
  p.style.top =
    (r.bottom + p.offsetHeight + 6 < innerHeight ? r.bottom + 4 : r.top - p.offsetHeight - 4) + 'px'
}
for (let ev of ['focusin', 'pointerover'])
  document.addEventListener(ev, (e) => {
    clearTimeout(tip.timer)
    tip.timer = setTimeout(() => {
      if (e.target.isConnected && e.target.matches(':hover,:focus-visible')) tip(e)
    }, 550)
  })
for (let ev of ['focusout', 'pointerout', 'pointerdown'])
  document.addEventListener(ev, () => {
    clearTimeout(tip.timer)
    $('#tip').textContent = ''
  })
window.onresize = () => {
  if (innerWidth >= 970) smallLeft = false
  if (!document.activeElement?.matches('input,textarea')) render()
  else {
    fit()
    placeTool()
  }
}
render()
if (location.hash === '#catalog') open('catalog')
if (location.hash === '#lab') open('lab')
