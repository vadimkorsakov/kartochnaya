// CSS linear gradients span the projection of the bounding rectangle.
// Radial gradients use the distance to the farthest corner.
function gradientHandles(plane, l) {
  const theta = ((l.radial ? 0 : (l.deg ?? 90) - 90) * Math.PI) / 180
  const rotation = (l.angle * Math.PI) / 180
  const cos = Math.cos(theta + rotation),
    sin = Math.sin(theta + rotation)
  const cx = l.radial ? ((l.cx ?? 50) / 100 - 0.5) * l.w : 0
  const cy = l.radial ? ((l.cy ?? 50) / 100 - 0.5) * l.h : 0
  const length =
    scale *
    (l.radial
      ? Math.hypot(l.w / 2 + Math.abs(cx), l.h / 2 + Math.abs(cy))
      : Math.abs(l.w * Math.cos(theta)) + Math.abs(l.h * Math.sin(theta)))
  const offset = l.radial ? 0 : length / 2
  const x = (l.x + l.w / 2 + cx * Math.cos(rotation) - cy * Math.sin(rotation)) * scale - offset * cos
  const y = (l.y + l.h / 2 + cx * Math.sin(rotation) + cy * Math.cos(rotation)) * scale - offset * sin
  const axis = document.createElement('div')
  axis.className = 'gradientAxis'
  axis.style.cssText = `left:${x}px;top:${y - 1}px;width:${length}px;transform:rotate(${theta + rotation}rad)`
  axis.innerHTML = l.stops
    .map(
      (s, i) =>
        `<button aria-label="Точка на холсте ${i + 1}" class="${i === stopIndex ? 'activeStop' : ''}" data-handle="${i}" style="left:${s.pos}%;background:${s.fill}"></button>`,
    )
    .join('')
  plane.append(axis)
  axis.onpointerdown = (e) => {
    if (e.button) return
    e.preventDefault()
    e.stopPropagation()
    const ref = plane.getBoundingClientRect()
    const project = (ev) =>
      clamp((((ev.clientX - ref.x - x) * cos + (ev.clientY - ref.y - y) * sin) * 100) / length, 0, 100)
    if (e.target === axis) {
      addStop(project(e))
      return
    }
    stopIndex = +e.target.dataset.handle
    const viewport = $('#viewport')
    viewport.setPointerCapture(e.pointerId)
    viewport.onpointermove = (ev) => changePaint(() => (current().pos = Math.round(project(ev))), true)
    viewport.onlostpointercapture = () => {
      viewport.onpointermove = null
      viewport.onlostpointercapture = null
      flushPaint()
      render()
      $('[data-handle="' + stopIndex + '"]')?.focus({ preventScroll: true })
    }
  }
}
