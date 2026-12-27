// Diagnostic for the synthetic DESIGN-2 model only. Chromium, offline file://.
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createHash } = require('node:crypto')
const { chromium } = require('playwright')
const { PNG } = require('pngjs')

const file = (name) => path.join(__dirname, name)
const url = pathToFileURL(file('index.html')).href
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const codes = fs
  .readFileSync(file('icons/symbols.codepoints'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((x) => x.split(' ')[0])
const extremes = ['#FFFFFF', '#FAFAFA', '#000000', '#111111', '#FFFF00', '#00FF00', '#FF0000']
const report = { html: digest(fs.readFileSync(file('index.html'))), themes: [], screens: [], failures: [] }
const fail = (...details) => report.failures.push(details)

// Resolve CSS colors through the browser, including color-mix and alpha.
// Compare opaque interiors, not anti-aliased glyph edges.
function contrastSamples() {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const color = (value) => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = value
    ctx.fillRect(0, 0, 1, 1)
    return Array.from(ctx.getImageData(0, 0, 1, 1).data)
  }
  const over = (base, top, alpha = top[3] / 255) => base.slice(0, 3).map((v, i) => v + (top[i] - v) * alpha)
  const luma = (rgb) =>
    rgb
      .map((x) => x / 255)
      .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
      .reduce((n, x, i) => n + x * [0.2126, 0.7152, 0.0722][i], 0)
  function sample(selector, mode = 'color') {
    const node = document.querySelector(selector)
    if (!node) throw Error(selector)
    const style = getComputedStyle(node)
    const outside = mode === 'outlineColor'
    if (outside && (style.outlineStyle === 'none' || !parseFloat(style.outlineWidth))) return 0
    const fg = color(mode === 'placeholder' ? getComputedStyle(node, '::placeholder').color : style[mode])
    let opacity = 1,
      bg = [255, 255, 255]
    const path = []
    for (let n = node; n; n = n.parentElement) path.unshift(n)
    if (outside) path.pop()
    for (const n of path) {
      const s = getComputedStyle(n),
        fill = color(s.backgroundColor)
      opacity *= Number(s.opacity)
      bg = over(bg, fill, (opacity * fill[3]) / 255)
    }
    const a = luma(bg),
      b = luma(over(bg, fg, (opacity * fg[3]) / 255))
    return Math.floor(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 1000) / 1000
  }
  return {
    text: sample('main .head strong'),
    secondary: sample('main .head small'),
    placeholder: sample('#query', 'placeholder'),
    primary: sample('header [data-a="export"]'),
    selected: sample('nav [data-a="pointer"] i'),
    selectedText: sample('.layer.on button.grow'),
    disabled: sample('header [data-a="undo"] i'),
    tool: sample('nav [data-a="pan"] i'),
    focus: sample('nav [data-a="pan"]', 'outlineColor'),
  }
}

async function themes(page, cdp) {
  const accents = [...extremes, ...(await page.evaluate(() => hues))]
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: 'nav [data-a="pan"]',
  })
  const pseudo = (forcedPseudoClasses) => cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses })
  const css = await page.addStyleTag({
    content:
      '.bounds,.bubble,#tip,#toast{visibility:hidden!important} *{transition:none!important;animation:none!important}',
  })
  let expected
  for (const mode of ['Светлая', 'Тёмная'])
    for (const hex of accents) {
      const applied = await page.evaluate(
        ([mode, hex]) => {
          appearance = mode
          accent = hex
          theme()
          return document.documentElement.style.getPropertyValue('--a')
        },
        [mode, hex],
      )
      const ratios = await page.evaluate(contrastSamples)
      delete ratios.focus
      for (const [name, states] of [
        ['hover', ['hover']],
        ['pressed', ['hover', 'active']],
        ['focus', ['focus', 'focus-visible']],
      ]) {
        await pseudo(states)
        const sample = await page.evaluate(contrastSamples)
        ratios[name] = name === 'focus' ? sample.focus : sample.tool
      }
      await pseudo([])
      for (const [name, value] of Object.entries(ratios)) {
        const min = ['text', 'secondary', 'placeholder', 'primary', 'selectedText'].includes(name) ? 4.5 : 3
        if (name !== 'disabled' && value < min) fail(mode, hex, name, value)
      }
      const box = await page.locator('#paper').boundingBox()
      // Browser antialiasing can blend a fractional boundary with the workspace.
      const clip = {
        x: Math.ceil(box.x) + 1,
        y: Math.ceil(box.y) + 1,
        width: Math.floor(box.width) - 3,
        height: Math.floor(box.height) - 3,
      }
      const pixels = PNG.sync.read(await page.screenshot({ clip })).data
      expected ??= pixels
      if (!pixels.equals(expected)) fail(mode, hex, 'document')
      report.themes.push({ mode, hex, applied, ratios, paper: digest(pixels) })
      report.clip = clip
    }
  await css.evaluate((n) => n.remove())
}

function measureIcons(dictionary) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  const names = new Set(),
    errors = []
  let total = 0
  for (const node of document.querySelectorAll('i')) {
    const name = node.textContent,
      s = getComputedStyle(node),
      box = node.getBoundingClientRect()
    if (!box.width || !box.height) continue
    const size = parseFloat(s.fontSize)
    ctx.font = s.fontWeight + ' ' + s.fontSize + ' ' + s.fontFamily
    const w = ctx.measureText(name).width
    const range = document.createRange()
    range.selectNodeContents(node)
    const glyph = range.getBoundingClientRect()
    const control = node.closest('button,label')
    const bounds = control?.getBoundingClientRect()
    if (
      !dictionary.includes(name) ||
      !s.fontFamily.includes('Symbols') ||
      node.getAttribute('aria-hidden') !== 'true' ||
      Math.abs(w - size) > 0.5 ||
      Math.abs(glyph.width - size) > 1 ||
      box.width < size - 1 ||
      box.height < size - 1 ||
      (control &&
        (glyph.left < bounds.left - 1 ||
          glyph.right > bounds.right + 1 ||
          box.top < bounds.top - 1 ||
          box.bottom > bounds.bottom + 1))
    ) {
      errors.push([name, size, box.width, box.height, glyph.width, control?.dataset.a])
    }
    names.add(name)
    total++
  }
  return { total, names: [...names], errors }
}

async function screens(page, cdp, width, height) {
  await page.setViewportSize({ width, height })
  await page.reload()
  const keys = await page.evaluate(() => ({ panels: Object.keys(panels), sections: Object.keys(sections) }))
  const states = [
    ...[[], [1], [7], [9], [10], [1, 7]].map((ids) => ({ ids })),
    ...keys.panels.map((key) => ({ key, ids: ['crop', 'mask', 'replace'].includes(key) ? [9] : [1] })),
    ...keys.sections.map((area) => ({ area })),
  ]
  const actions = new Set([
    'button',
    'textbox',
    'spinbutton',
    'searchbox',
    'combobox',
    'slider',
    'checkbox',
    'radio',
    'ColorWell',
    'dialog',
    'tab',
  ])
  const names = new Set()
  let icons = 0,
    controls = 0
  for (const state of states) {
    await page.evaluate(({ ids = [1], key = '', area }) => {
      home = !!area
      section = area || 'Все документы'
      d.ids = ids
      panel = key
      render()
      return document.fonts.ready.then(() => true)
    }, state)
    const audit = await page.evaluate(measureIcons, codes)
    icons += audit.total
    audit.names.forEach((name) => names.add(name))
    if (audit.errors.length) fail(width, state, 'glyphs', audit.errors.slice(0, 6))
    const { nodes } = await cdp.send('Accessibility.getFullAXTree')
    for (const node of nodes)
      if (!node.ignored && actions.has(node.role?.value)) {
        controls++
        if (!node.name?.value?.trim()) fail(width, state, 'unnamed', node.role.value)
      }
  }
  report.screens.push({ width, height, states: states.length, icons, controls, names: [...names].sort() })
}

async function main() {
  const browser = await chromium.launch()
  report.chromium = browser.version()
  try {
    const page = await browser.newPage({
      offline: true,
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
    })
    const cdp = await page.context().newCDPSession(page)
    page.on('pageerror', (error) => fail(error.message))
    page.on('request', (req) => {
      if (/^https?:/.test(req.url())) fail('external request')
    })
    await page.goto(url)
    await page.evaluate(() => document.fonts.ready)
    await themes(page, cdp)
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
      [320, 640],
    ])
      await screens(page, cdp, w, h)
    fs.writeFileSync(file('access.json'), JSON.stringify(report, null, 2) + '\n')
    console.log(
      report.chromium,
      report.themes.length,
      'theme samples',
      report.screens.map((s) => [s.width, s.states, s.controls, s.icons, s.names.length]),
      report.failures.length,
      'failures',
    )
    if (report.failures.length) {
      console.log(report.failures.slice(0, 6))
      process.exitCode = 1
    }
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
