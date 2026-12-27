// The same live editor serves both hosts. One pointer gesture = one history step.
const paintNames = { solid: 'Цвет', gradient: 'Градиент', photo: 'Фото', none: 'Нет' }
const palettes = new Map()
let stopIndex = 0,
  channel = 'HEX',
  paintBefore,
  lastHue = 263
function saved() {
  if (!palettes.has(d.project)) palettes.set(d.project, ['#7457ed', '#ceff56', '#ffaa83', '#191829'])
  return palettes.get(d.project)
}
const rgba = (hex, a = 100) => `rgba(${hexRgb(hex)},${a / 100})`
const paperColor = (p) => rgba(p.bg, p.opacity)
const stopsCSS = (l) =>
  [...l.stops]
    .sort((a, b) => a.pos - b.pos)
    .map((s) => rgba(s.fill, s.opacity) + ' ' + s.pos + '%')
    .join(',')
function paintCSS(l) {
  if (l.paint === 'none') return 'transparent'
  if (l.paint === 'gradient')
    return (
      (l.radial
        ? `radial-gradient(circle at ${l.cx ?? 50}% ${l.cy ?? 50}%,`
        : `linear-gradient(${l.deg ?? 90}deg,`) +
      stopsCSS(l) +
      ')'
    )
  if (l.paint === 'photo')
    return `${l.photo ? 'url(' + l.photo + ')' : 'var(--sample)'} ${l.fit === 'crop' ? (l.px ?? 50) + '% ' + (l.py ?? 50) + '%' : 'center'}/${l.fit === 'fit' ? 'contain' : l.fit === 'crop' ? (l.zoom ?? 130) + '%' : 'cover'} no-repeat`
  return rgba(l.fill, l.opacity)
}
const surface = () => (panel === 'background' ? page() : one())
const current = () =>
  surface().stops?.[stopIndex] && surface().paint === 'gradient' ? surface().stops[stopIndex] : surface()
const color = () =>
  range && one().runs ? value('fill') || one().fill : current()[panel === 'background' ? 'bg' : 'fill']
function flushPaint() {
  if (paintBefore && !draft) record(paintBefore)
  paintBefore = null
}
function changePaint(fn, live = false) {
  if (panel !== 'background' && locked()) return
  paintBefore ??= snapshot()
  fn()
  if (live) {
    refreshPaper()
    indicators()
  } else {
    flushPaint()
    render()
  }
}
function setColor(hex) {
  if (range && one().runs) {
    if (one().paint && one().paint !== 'solid') {
      notify('Для фрагмента нужна сплошная заливка')
      return
    }
    one().runs.push({ ...range, style: { fill: hex } })
    return
  }
  current()[panel === 'background' ? 'bg' : 'fill'] = hex
  if (current() === one()) for (const r of one().runs || []) delete r.style.fill
}
function replacePhoto(coverId) {
  const owner = surface(),
    doc = d,
    target = page(),
    mode = panel
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/jpeg,image/png,image/webp'
  input.onchange = async () => {
    const file = input.files[0]
    if (!file) return
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return notify('Выберите PNG, JPEG или WebP')
    const url = URL.createObjectURL(file)
    const im = new Image()
    im.src = url
    try {
      await im.decode()
    } catch {
      URL.revokeObjectURL(url)
      return notify('Не удалось прочитать изображение')
    }
    if (coverId) {
      covers.set(coverId, url)
      render()
      return
    }
    if (home || d !== doc || target !== page() || owner !== surface() || panel !== mode || locked()) {
      URL.revokeObjectURL(url)
      return notify('Выбор изменился')
    }
    changePaint(() => Object.assign(owner, { photo: url, fit: 'fit', crop: 100, dx: 0, dy: 0 }))
  }
  input.click()
}
const fieldNumber = (k, title, val, min = 0, max = 100) =>
  `<label class="field"><small>${title}</small><input type="number" aria-label="${title}" min="${min}" max="${max}" data-paint="${k}" value="${val}"></label>`
const channels = () =>
  cpFormatValues(color(), channel)
    .map(
      (v, i) =>
        `<input aria-label="${channel.length === 3 && ['RGB', 'HSB', 'HSL'].includes(channel) ? channel[i] : channel}" data-channel="${i}" value="${v}">`,
    )
    .join('')
const swatches = (arr) =>
  arr
    .map(
      (x) =>
        `<button aria-label="${x}" data-color="${x}" style="background:${x}" class="${x === color() ? 'selectedColor' : ''}"></button>`,
    )
    .join('')
function picker() {
  const l = surface(),
    mode = range ? 'solid' : l.paint || 'solid',
    bg = panel === 'background'
  const top =
    bg || range
      ? ''
      : `<div class="segments">${Object.entries(paintNames)
          .map(([m, t]) => btn('paint:' + m, '', t, m === mode ? 'on' : '', t))
          .join('')}</div>`
  if (mode === 'none')
    return top + note('Заливка отключена. Цвет и параметры сохранены до следующего выбора.')
  if (mode === 'photo')
    return (
      top +
      `<div class="photoView" style="background:${paintCSS(l)}"></div>` +
      action('photoSwap', 'add_photo_alternate', 'Заменить фото') +
      `<div class="segments">${['Заполнить', 'Вписать', 'Кадр']
        .map((t, i) => {
          const a = ['fill', 'fit', 'crop'][i]
          return btn('placement:' + a, '', t, (l.fit || 'fill') === a ? 'on' : '', t)
        })
        .join('')}</div>` +
      (l.fit === 'crop'
        ? row(fieldNumber('zoom', 'Масштаб %', l.zoom ?? 130, 2, 2000)) +
          row(
            fieldNumber('px', 'X %', l.px ?? 50, -200, 200),
            fieldNumber('py', 'Y %', l.py ?? 50, -200, 200),
          )
        : '')
    )
  stopIndex = Math.min(stopIndex, (l.stops?.length || 1) - 1)
  const c = current(),
    hex = color(),
    [h, s, v] = rgbHSV(...hexRgb(hex))
  if (s) lastHue = h
  const grad =
    mode === 'gradient'
      ? `<div class="row"><label class="field"><select id="gradType" aria-label="Тип градиента"><option>Линейный</option><option ${l.radial ? 'selected' : ''}>Радиальный</option></select></label>${!l.radial ? fieldNumber('deg', 'Угол °', l.deg ?? 90, -360, 360) : ''}</div>
 ${l.radial ? row(fieldNumber('cx', 'Центр X', l.cx ?? 50), fieldNumber('cy', 'Центр Y', l.cy ?? 50)) : ''}
 <div id="ramp" style="background:linear-gradient(90deg,${stopsCSS(l)})">${l.stops.map((st, i) => `<button data-stop="${i}" aria-label="Точка ${i + 1}, ${st.pos}%" style="left:${st.pos}%;background:${st.fill}" class="${stopIndex === i ? 'activeStop' : ''}"></button>`).join('')}</div>
 ${row(fieldNumber('pos', 'Точка ' + (stopIndex + 1) + ' · %', c.pos), btn('moreStop', 'add', 'Добавить точку'), btn('lessStop', 'remove', 'Удалить точку', '', '', l.stops.length <= 2))}`
      : ''
  const used = canvasColors()
  return `<div class="picker">${top}${grad}
 <div id="sv" tabindex="0" role="slider" aria-label="Насыщенность и яркость" aria-valuenow="${Math.round(s)}" aria-valuetext="${Math.round(s)}%, ${Math.round(v)}%" style="--hue:${lastHue}"><b style="left:${s}%;top:${100 - v}%"></b></div>
 <div class="sliders"><div class="well"><div style="background:${rgba(hex, c.opacity)}"></div></div><div class="grow">
 <input id="tone" type="range" min="0" max="360" value="${lastHue}" aria-label="Оттенок">
 ${range ? '' : `<input id="opacity" aria-label="Прозрачность · значение непрозрачности" type="range" min="0" max="100" value="${c.opacity ?? 100}" style="--color:${hex}">`}</div></div>
 <div class="channels"><select id="channel" aria-label="Формат цвета">${['HEX', 'RGB', 'CSS', 'HSL', 'HSB'].map((f) => `<option ${channel === f ? 'selected' : ''}>${f}</option>`).join('')}</select><div>${channels()}</div>${range ? '' : fieldNumber('opacity', '%', c.opacity ?? 100)}</div>
 <div class="head"><strong>Цвета проекта</strong>${flex}${btn('saveColor', 'add', 'Сохранить цвет')}${btn('forgetColor', 'remove', 'Убрать выбранный цвет', '', '', !saved().includes(hex))}</div>
 <div class="chips">${swatches(saved())}</div><strong>На холсте</strong><div class="chips">${swatches(used)}</div></div>`
}
function indicators(updateInputs = true) {
  if (!$('#sv')) return
  const hex = color(),
    [h, s, v] = rgbHSV(...hexRgb(hex))
  $('#sv').style.setProperty('--hue', lastHue)
  $('#sv b').style.cssText = `left:${s}%;top:${100 - v}%`
  $('#sv').setAttribute('aria-valuenow', Math.round(s))
  $('#sv').setAttribute('aria-valuetext', Math.round(s) + '%, ' + Math.round(v) + '%')
  $('.well div').style.background = rgba(hex, current().opacity)
  if ($('#opacity')) {
    $('#opacity').style.setProperty('--color', hex)
    $('[data-paint=opacity]').value = current().opacity ?? 100
  }
  if (updateInputs) $('.channels div').innerHTML = channels()
  if ($('#ramp')) {
    $('#ramp').style.background = 'linear-gradient(90deg,' + stopsCSS(one()) + ')'
    const pin = $('[data-stop="' + stopIndex + '"]')
    pin.style.left = current().pos + '%'
    pin.style.background = hex
    $('[data-paint=pos]').value = current().pos
  }
}
function addStop(pos) {
  const l = one()
  changePaint(() => {
    const order = [...l.stops].sort((a, b) => a.pos - b.pos)
    const gaps = order.slice(1).map((x, i) => [x.pos - order[i].pos, (x.pos + order[i].pos) / 2])
    const p = Math.round(pos ?? gaps.sort((a, b) => b[0] - a[0])[0][1])
    const a = order.findLast((x) => x.pos <= p) || order[0],
      b = order.find((x) => x.pos >= p) || order.at(-1)
    const mix = (x, y) => Math.round(x + ((y - x) * (p - a.pos)) / (b.pos - a.pos || 1))
    const fill = rgbHex(...hexRgb(a.fill).map((x, i) => mix(x, hexRgb(b.fill)[i])))
    stopIndex = l.stops.push({ pos: p, fill, opacity: mix(a.opacity ?? 100, b.opacity ?? 100) }) - 1
  })
}
function paintAction(a, b) {
  if (a === 'paint')
    changePaint(() => {
      const l = one()
      l.paint = b
      stopIndex = 0
      if (b === 'gradient')
        l.stops ??= [
          { pos: 0, fill: l.fill },
          { pos: 100, fill: l.end },
        ]
    })
  else if (a === 'placement') changePaint(() => (one().fit = b))
  else if (a === 'saveColor') {
    if (!saved().includes(color())) saved().push(color())
    render()
  } else if (a === 'forgetColor') {
    if (saved().includes(color())) saved().splice(saved().indexOf(color()), 1)
    render()
  } else if (a === 'moreStop') addStop()
  else if (a === 'lessStop' && one().stops.length > 2)
    changePaint(() => {
      one().stops.splice(stopIndex, 1)
      stopIndex = 0
    })
  else return false
  return true
}
function canvasColors() {
  const values = [page().bg]
  for (const l of layers()) {
    if (l.line) values.push(l.stroke)
    if (l.paint === 'gradient') values.push(...l.stops.map((s) => s.fill))
    else if (l.type !== 'image' && l.type !== 'group' && !['none', 'photo'].includes(l.paint)) {
      values.push(l.fill)
      for (const run of l.runs || []) if (run.style.fill) values.push(run.style.fill)
    }
  }
  return [...new Set(values)]
}
function syncColor() {
  for (const button of $$('.chips [data-color]'))
    button.classList.toggle('selectedColor', button.dataset.color === color())
  $('.chips:last-child').innerHTML = swatches(canvasColors())
  placeTool()
  const [h, s] = rgbHSV(...hexRgb(color()))
  if (s) lastHue = h
  $('#tone').value = lastHue
  $('#sv').style.setProperty('--hue', lastHue)
  const btn = $('.right .fieldBtn[data-a=fill]')
  if (btn) {
    btn.querySelector('.swatch').style.background = paintCSS(one())
    if (!one().paint || one().paint === 'solid') btn.lastChild.textContent = one().fill.toUpperCase()
  }
  const remove = $('[data-a=forgetColor]')
  if (remove) remove.disabled = !saved().includes(color())
}
function parseChannels() {
  const vals = $$('[data-channel]').map((el) => el.value.trim()),
    raw = vals[0]
  if (channel === 'HEX') return normalizeHex(raw)
  if (channel === 'CSS') {
    if (!CSS.supports('color', raw) || /currentcolor|var\(|inherit/i.test(raw)) return
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.fillStyle = raw
    ctx.fillRect(0, 0, 1, 1)
    return rgbHex(...ctx.getImageData(0, 0, 1, 1).data)
  }
  if (
    vals.some(
      (x, i) => !x || !Number.isFinite(+x) || +x < 0 || +x > (channel === 'RGB' ? 255 : i ? 100 : 360),
    )
  )
    return
  return rgbHex(...(channel === 'RGB' ? vals : (channel === 'HSB' ? hsvRGB : hslRGB)(...vals.map(Number))))
}
function applyHSV(s, v, live) {
  changePaint(() => setColor(rgbHex(...hsvRGB(lastHue, s, v))), live)
}
document.addEventListener('change', ({ target: t }) => {
  if (t.id === 'channel') {
    channel = t.value
    render()
    $('#channel').focus()
  }
  if (t.id === 'gradType') changePaint(() => (one().radial = !!t.selectedIndex))
  if (t.matches('[data-paint]')) {
    const k = t.dataset.paint
    if (t.value) {
      t.value = clamp(+t.value, +t.min, +t.max)
      changePaint(() => ((['pos', 'opacity'].includes(k) ? current() : one())[k] = +t.value), true)
      flushPaint()
      if (k === 'opacity') $('#opacity').value = t.value
      if (panel === 'fill' && one().paint === 'photo') $('.photoView').style.background = paintCSS(one())
    } else render()
  }
  if (t.matches('[data-channel]')) {
    const hex = parseChannels()
    if (hex) {
      paintBefore ??= snapshot()
      setColor(hex)
      flushPaint()
      refreshPaper()
      indicators(false)
      syncColor()
    } else {
      notify('Проверьте значение ' + channel)
      indicators()
    }
  }
  if (t.matches('#tone,#opacity')) {
    flushPaint()
    render()
    $('#' + t.id)?.focus({ preventScroll: true })
  }
})
document.addEventListener('input', ({ target: t }) => {
  if (t.id === 'opacity') changePaint(() => (current().opacity = +t.value), true)
  if (t.id === 'tone') {
    lastHue = +t.value
    const [, s, v] = rgbHSV(...hexRgb(color()))
    applyHSV(s, v, true)
  }
})
document.addEventListener('click', (event) => {
  const t = event.target
  if (t.dataset.color) changePaint(() => setColor(t.dataset.color))
  if (t.id === 'ramp') addStop(((event.clientX - t.getBoundingClientRect().left) * 100) / t.clientWidth)
  if (t.matches('[data-stop]')) {
    stopIndex = +t.dataset.stop
    render()
    $('[data-stop="' + stopIndex + '"]').focus()
  }
})
document.addEventListener('pointerdown', (e) => {
  const t = e.target
  if (e.button || !t.matches('#sv,[data-stop]')) return
  const pin = t.id !== 'sv',
    r = (pin ? $('#ramp') : t).getBoundingClientRect()
  if (pin) stopIndex = +t.dataset.stop
  t.setPointerCapture(e.pointerId)
  t.onpointermove = (ev) => {
    const x = clamp((100 * (ev.clientX - r.left)) / r.width, 0, 100)
    if (pin) changePaint(() => (current().pos = Math.round(x)), true)
    else applyHSV(x, clamp(100 - (100 * (ev.clientY - r.top)) / r.height, 0, 100), true)
  }
  if (!pin) t.onpointermove(e)
  t.onlostpointercapture = () => {
    t.onpointermove = null
    flushPaint()
    render()
    $(pin ? '[data-stop="' + stopIndex + '"]' : '#sv')?.focus({ preventScroll: true })
  }
})
document.addEventListener('keydown', (e) => {
  if (
    e.target.matches('[data-stop],[data-handle]') &&
    ['ArrowLeft', 'ArrowRight', 'Delete'].includes(e.key)
  ) {
    e.preventDefault()
    stopIndex = +(e.target.dataset.stop ?? e.target.dataset.handle)
    if (e.key === 'Delete') paintAction('lessStop')
    else changePaint(() => (current().pos = clamp(current().pos + (e.key === 'ArrowRight' ? 1 : -1), 0, 100)))
    $('[data-stop="' + stopIndex + '"]')?.focus()
    return
  }
  if (e.target.id !== 'sv' || !e.key.startsWith('Arrow')) return
  e.preventDefault()
  const [, s, v] = rgbHSV(...hexRgb(color()))
  applyHSV(
    s + (e.key === 'ArrowRight') - (e.key === 'ArrowLeft'),
    v + (e.key === 'ArrowUp') - (e.key === 'ArrowDown'),
    false,
  )
  $('#sv').focus()
})
