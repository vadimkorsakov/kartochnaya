const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
process.chdir(__dirname)
const result = { geometry: [], series: [], contrast: [], passed: [] },
  errors = []
;(async () => {
  const b = await chromium.launch()
  try {
    result.chromium = b.version()
    const p = await b.newPage({ offline: true, colorScheme: 'light' })
    p.setDefaultTimeout(2800)
    p.on('pageerror', (e) => {
      errors.push(e.message)
      console.error(e.message)
    })
    p.on('request', (r) => {
      if (/^https?:/.test(r.url())) errors.push(r.url())
    })
    const loc = (s) => p.locator(s).first(),
      btn = (a) => loc('[data-a="' + a + '"]'),
      tap = (a) => btn(a).click(),
      key = (k) => p.keyboard.press(k)
    const box = (s) => loc(s).boundingBox(),
      ev = (fn) => p.evaluate(fn)
    const reset = async () => {
      await p.goto(pathToFileURL('desktop.html').href)
      await p.reload()
      await ev(() => document.fonts.ready)
    }
    const shot = async (n) => {
      await p.mouse.move(1, 1)
      await p.waitForTimeout(170)
      await p.screenshot({ path: 'shots/' + n + '.jpg', quality: 90 })
    }
    fs.mkdirSync('shots', { recursive: true })
    async function bounds(s) {
      const r = await box(s),
        v = p.viewportSize()
      assert(
        r && r.x >= 0 && r.y >= 0 && r.x + r.width <= v.width + 1 && r.y + r.height <= v.height + 1,
        JSON.stringify({ s, r, v }),
      )
      return r
    }
    async function layout() {
      const failures = await ev(() => {
        const bad = []
        for (const el of document.querySelectorAll(
          'main,header,.work,.right,.scroll,.sheet,.segments,.head,.row,.channels,.library,.ctx,.presets,.field,.wide span,.segments span',
        )) {
          if (!el.clientWidth) continue
          if (el.scrollWidth > el.clientWidth + 2)
            bad.push([el.className, el.innerText.slice(0, 20), el.scrollWidth - el.clientWidth])
          if (!el.matches('.head,.row,.segments,.channels,.presets,header,.work')) continue
          let prev
          for (const c of el.children) {
            if (!c.offsetWidth || getComputedStyle(c).position === 'absolute') continue
            const r = c.getBoundingClientRect()
            if (prev && prev.right > r.left + 1 && prev.bottom > r.top + 1) bad.push(['overlap', c.className])
            prev = r
          }
        }
        for (const i of document.querySelectorAll('i')) {
          const range = document.createRange()
          range.selectNodeContents(i)
          if (range.getBoundingClientRect().width > parseFloat(getComputedStyle(i).fontSize) * 1.5)
            bad.push(['glyph', i.textContent])
        }
        return bad
      })
      assert.deepEqual(failures, [])
    }
    const enter = async (s, v) => {
      await loc(s).fill(v)
      await key('Enter')
    }
    const drag = async (s, dx, dy, x = 8, y = 8) => {
      const r = await box(s)
      await p.mouse.move(r.x + x, r.y + y)
      await p.mouse.down()
      await p.mouse.move(r.x + x + dx, r.y + y + dy, { steps: 6 })
      await p.mouse.up()
    }
    const ok = (msg) => {
      result.passed.push(msg)
      console.log(msg)
    }
    if (!process.argv.includes('--routing')) {
      for (const [width, height] of [
        [1024, 768],
        [1280, 720],
        [1440, 900],
        [1920, 1080],
        [2560, 1440],
      ]) {
        await p.setViewportSize({ width, height })
        await reset()
        await layout()
        await shot('size' + width)
        await drag('[data-resize=right]', width < 1300 ? 20 : -64, 0, 4, 50)
        await drag('[data-resize=left]', width < 1300 ? -30 : 40, 0, 4, 50)
        const rw = (await box('.right')).width
        const grid = (await box('.thumbs')).height
        await drag('#divider', 0, -32, 45, 6)
        assert((await box('.thumbs')).height < grid)
        await tap('treeMode')
        assert(await loc('.tree.icons').isVisible())
        await layout()
        await tap('fill')
        const r = await bounds('.floatingTool')
        const col = await box('.right')
        assert(Math.abs(col.x - r.x - r.width - 10) < 2)
        assert.equal(await loc('.shade').count(), 0)
        await layout()
        const original = await ev(() => [snapshot(), d.sx, d.sy])
        await drag('.floatingTool>.head', -300, -120, 70, 20)
        const moved = await bounds('.floatingTool')
        assert(moved.x < r.x - 100)
        assert.deepEqual(await ev(() => [snapshot(), d.sx, d.sy]), original)
        await drag('.floatingTool>.head', width, height, 70, 20)
        await bounds('.floatingTool')
        await p.setViewportSize({ width: 1024, height: 620 })
        await ev(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
        await bounds('.floatingTool')
        await tap('paint:gradient')
        await bounds('.floatingTool')
        assert(await ev(() => $('.sheet .body').scrollHeight > $('.sheet .body').clientHeight))
        await layout()
        await key('Escape')
        assert.equal(await ev(() => document.activeElement.dataset.a), 'fill')
        await p.setViewportSize({ width, height })
        await p.waitForTimeout(70)
        await tap('settings')
        await tap('mode:side')
        await key('Escape')
        await tap('fill')
        assert.equal((await box('.side')).width, rw)
        assert(await loc('#ramp').isVisible())
        await layout()
        await tap('paint:solid')
        await tap('dismiss')
        assert.equal((await box('.right')).width, rw)
        await loc('#scale').fill('137')
        await key('Enter')
        assert.equal(await ev(() => scale), 1.37)
        await tap('fit')
        const viewport = await box('#viewport'),
          paper = await box('#paper')
        for (const [x, w] of [
          ['x', 'width'],
          ['y', 'height'],
        ])
          assert(Math.abs(viewport[x] + viewport[w] / 2 - paper[x] - paper[w] / 2) < 1)
        await tap('settings')
        await tap('mode:popup')
        await key('Escape')
        await tap('shapes')
        const railTool = await bounds('.floatingTool')
        const trigger = await box('[data-a=shapes]')
        assert(railTool.x >= trigger.x + trigger.width || railTool.x + railTool.width <= trigger.x)
        await key('Escape')
        await tap('home')
        await layout()
        await tap('project:1')
        await layout()
        result.geometry.push({ width, height, rw, float: r, fit: paper.width })
        console.log(width)
      }
      ok('Viewport, drag, scroll, inspector width, layout, zoom')
      await p.setViewportSize({ width: 1440, height: 900 })
      await reset()
      for (const n of [1, 2, 0, 4, 3]) {
        await p.evaluate((n) => switchDoc(n), n)
        const count = await ev(() => d.count)
        assert.equal(await p.locator('.thumbs button').count(), count)
        assert.equal(await ev(() => getComputedStyle($('.thumbs')).gridTemplateColumns.split(' ').length), 3)
        result.series.push({ count, layers: await ev(() => layers().length) })
        if (n === 2) {
          await tap('fold:11')
          assert.equal(await btn('pick:10').count(), 0)
          await tap('fold:11')
          await shot('nested')
        }
        if (n === 3) {
          assert((await p.locator('[data-layer]').count()) > 100)
          await tap('treeMode')
          await btn('pick:119').scrollIntoViewIfNeeded()
          await shot('compact')
        }
        await tap('page:' + (count - 1))
        assert.equal(await ev(() => d.i), count - 1)
      }
      ok('Series, nested groups, compact 110 layers')
      await reset()
      await tap('fill')

      await enter('[data-channel]', '#224466')
      assert.equal(await ev(() => one().fill), '#224466')
      await tap('saveColor')
      await tap('dismiss')
      await tap('undo')
      assert.equal(await ev(() => one().fill), '#ffffff')
      await tap('redo')
      for (const [fmt, vals, hex] of [
        ['RGB', [255, 0, 0], '#ff0000'],
        ['HSL', [120, 100, 50], '#00ff00'],
        ['HSB', [240, 100, 100], '#0000ff'],
        ['CSS', ['rgb(7, 12, 20)'], '#070c14'],
      ]) {
        await tap('fill')
        await p.selectOption('#channel', fmt)
        for (const [i, v] of vals.entries()) await enter('[data-channel="' + i + '"]', String(v))
        assert.equal(await ev(() => one().fill), hex)
        await key('Escape')
      }
      await tap('fill')
      await loc('#sv').click({ position: { x: 80, y: 65 } })
      await loc('#tone').focus()
      await key('Home')
      await loc('#opacity').focus()
      await key('ArrowLeft')
      assert.equal(await ev(() => one().opacity), 99)
      await tap('paint:gradient')
      await tap('moreStop')
      await drag('[data-stop="2"]', 46, 0)
      assert(await ev(() => one().stops[2].pos > 55))
      await drag('[data-handle="0"]', 48, 0, 9, 9)
      assert(await ev(() => one().stops[0].pos > 3))
      await tap('lessStop')
      assert.equal(await ev(() => one().stops.length), 2)
      await p.selectOption('#gradType', { index: 1 })
      assert.match(await ev(() => getComputedStyle($('[data-id="1"]')).backgroundImage), /radial/)
      await tap('paint:photo')
      const [chooser] = await Promise.all([p.waitForEvent('filechooser'), tap('photoSwap')])
      await chooser.setFiles('../design-2/art.jpg')
      await p.waitForFunction(() => one().photo)
      assert.equal(await ev(() => one().fit), 'fit')
      await tap('placement:crop')
      await enter('[data-paint=zoom]', '176')
      assert.equal(await ev(() => one().zoom), 176)
      await tap('paint:none')
      assert.equal(await ev(() => one().paint), 'none')
      await tap('paint:solid')
      const x0 = await ev(() => one().x)
      await drag('[data-id="1"]', 30, 20, 45, 30)
      assert(await ev(() => panel === 'fill'))
      assert((await ev(() => one().x)) > x0)
      await tap('advanced')
      assert.equal(await ev(() => panel), 'advanced')
      await tap('pick:7')
      assert.equal(await ev(() => panel), '')
      await tap('fill')
      await tap('paint:gradient')
      await key('Escape')
      assert.equal(await ev(() => by(7).paint), 'gradient')
      await ev(() => switchDoc(4))
      await tap('pick:15')
      await tap('fill')
      await tap('paint:photo')
      assert(
        await ev(
          () =>
            getComputedStyle($('[data-id="15"]')).clipPath.startsWith('polygon') &&
            getComputedStyle($('[data-id="15"]')).backgroundImage.startsWith('url'),
        ),
      )
      await key('Escape')
      await ev(() => choose([]))
      await tap('background')
      assert.equal(await loc('.segments').count(), 0)
      await enter('[data-paint=opacity]', '52')
      await key('Escape')
      assert.equal(await ev(() => page().opacity), 52)
      ok('Live paint, Undo/Redo, five formats, stops, photo, text, shape, contour, background, canvas drag')
    }
    await p.setViewportSize({ width: 1440, height: 900 })
    await reset()
    const menu = async () => {
      await p.waitForTimeout(80)
      await bounds('.ctx')
      assert(await ev(() => document.activeElement.matches('.ctx button:enabled')))
      await layout()
    }
    await btn('pick:2').focus()
    await key('Shift+F10')
    await menu()
    await key('End')
    assert.equal(await ev(() => document.activeElement.dataset.command), 'delete')
    await key('Enter')
    assert(await ev(() => !by(2) && !!by(1)))
    await tap('undo')
    await btn('pick:10').click({ button: 'right' })
    await menu()
    await key('End')
    await key('Enter')
    assert(await loc('.shade').isVisible())
    await key('Escape')
    assert(await ev(() => !!by(10) && !!by(2)))
    await tap('lock:1')
    await btn('pick:1').click({ button: 'right' })
    await menu()
    assert(await loc('[data-command=delete]').isDisabled())
    await key('Escape')
    assert.equal(await ev(() => document.activeElement.dataset.a), 'pick:1')
    await tap('lock:1')
    await tap('pick:1')
    await btn('pick:4').click({ modifiers: ['Shift'] })
    await tap('actions')
    await menu()
    assert(await loc('[data-command=group]').isEnabled())
    await key('Escape')
    await loc('[data-id="1"]').click({ button: 'right', position: { x: 16, y: 30 } })
    await menu()
    assert.equal(await ev(() => d.ids.length), 2)
    await key('Escape')
    await btn('page:2').click({ button: 'right' })
    await menu()
    await key('Enter')
    assert.equal(await ev(() => d.i), 2)
    const v = await box('#viewport')
    await p.mouse.click(v.x + v.width - 4, v.y + v.height - 5, { button: 'right' })
    await menu()
    await key('Escape')
    const unchanged = await ev(() => snapshot())
    await tap('home')
    await key('Delete')
    assert.equal(await ev(() => snapshot()), unchanged)
    await loc('.dots').click()
    await menu()
    await key('Escape')
    assert(await ev(() => document.activeElement.matches('.dots')))
    const [coverDialog] = await Promise.all([
      p.waitForEvent('filechooser'),
      (async () => {
        await loc('.dots').click()
        await loc('[data-command="custom:1"]').click()
      })(),
    ])
    await coverDialog.setFiles('../design-2/art.jpg')
    await p.waitForFunction(() => covers.has(1))
    assert(await ev(() => !covers.has(2)))
    await loc('.dots').click()
    await loc('[data-command="auto:1"]').click()
    assert(await ev(() => !covers.has(1)))
    await tap('project:1')
    await loc('.dots').click()
    await menu()
    await key('Escape')
    await tap('section:Ресурсы')
    await loc('.dots').click()
    await menu()
    await key('Escape')
    ok('Nine context targets, keyboard, disabled, confirmation, focus restoration')
    await tap('home')
    await loc('#search').fill('фестиваль')
    assert.equal(await p.locator('article').count(), 1)
    await p.selectOption('#sort', 'az')
    await tap('project:2')
    assert(await ev(() => members(1)[0].name === members(2)[0].name))
    await tap('doc:6')
    assert(await ev(() => d.project === 2 && tabs.every((i) => get(i).project === 2)))
    await tap('fill')
    await p.selectOption('#channel', 'HEX')
    await enter('[data-channel]', '#abcedf')
    await tap('saveColor')
    await key('Escape')
    await tap('project:2')
    await tap('home')
    await tap('project:1')
    await tap('doc:0')
    assert(await ev(() => !saved().includes('#abcedf') && get(6).pages[0].ls[0].fill === '#abcedf'))
    assert.equal(await ev(() => snapshot()), unchanged)
    await tap('home')
    await tap('new')
    await loc('#name').fill('Тестовый проект')
    await tap('create:Проект')
    assert(await loc('.empty').isVisible())
    await tap('new')
    await loc('#name').fill('Новая работа')
    await tap('create:Карточка')
    assert(await ev(() => d.project === projects.length && d.name === 'Новая работа'))
    ok('Project search, sort, creation, document and palette isolation')
    await reset()
    const snap = await ev(() => snapshot())
    await tap('settings')
    for (const theme of ['Светлая', 'Тёмная']) {
      await tap('theme:' + theme)
      for (const name of ['Ирис', 'Хвоя', 'Рубин', 'Синий']) {
        await tap('accent:' + name)
        assert.equal(await ev(() => snapshot()), snap)
        const ratios = await ev(() => {
          const css = getComputedStyle(document.documentElement),
            lum = (k) => brightness(normalizeHex(css.getPropertyValue('--' + k).trim()))
          const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
          return ['sub', 'ink', 'a']
            .map((k) => contrast(lum(k), lum('surface')))
            .concat(contrast(lum('a'), lum('on')))
        })
        assert(
          ratios.every((x) => x >= 4.5),
          JSON.stringify(ratios),
        )
        result.contrast.push({ theme, name, ratios: ratios.map((x) => +x.toFixed(2)) })
        await layout()
      }
    }
    await tap('theme:Системная')
    await p.emulateMedia({ colorScheme: 'dark' })
    await p.waitForFunction(() => document.documentElement.classList.contains('dark'))
    assert.deepEqual(errors, [])
    ok('Themes, accent contrast, document invariance, no runtime or network errors')
    if (!process.argv.includes('--routing'))
      fs.writeFileSync('checks.json', JSON.stringify(result, null, 2) + '\n')
  } finally {
    await b.close()
  }
})()
