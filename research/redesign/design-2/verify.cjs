const fs = require('node:fs'),
  assert = require('node:assert/strict'),
  { chromium } = require('playwright')
process.chdir(__dirname)
const url = require('node:url').pathToFileURL(process.cwd() + '/index.html').href
const dimensions = [
  [1280, 720],
  [1366, 768],
  [1440, 900],
  [1536, 864],
  [1920, 1080],
  [2560, 1440],
  [320, 640],
  [360, 800],
  [375, 812],
  [390, 844],
  [412, 915],
  [430, 932],
  [768, 1024],
  [820, 1180],
  [1024, 768],
  [844, 390],
]
const data = {
  viewports: [],
  errors: [],
  scenarios: [],
  html: require('crypto').createHash('sha256').update(fs.readFileSync('index.html')).digest('hex'),
}
function measure() {
  let report = { n: 0, occluded: [], clipped: [], small: [], outside: [], scroll: [] }
  const els = $$('button,.field,textarea,input[type=range],input[type=color]').filter(
    (x) => x.offsetHeight && !x.closest('[inert]'),
  )
  for (const el of els) {
    const { x, y, width: w, height: h } = el.getBoundingClientRect(),
      cx = x + w / 2,
      cy = y + h / 2
    const name = el.dataset.a || el.dataset.tip || el.ariaLabel || el.textContent.slice(0, 20)
    let cut = false
    for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const box = parent.getBoundingClientRect()
      if (
        ['auto', 'scroll'].includes(getComputedStyle(parent).overflowX) &&
        (cx < box.left || cx > box.right || cy < box.top || cy > box.bottom)
      )
        cut = true
    }
    if (cut) {
      report.scroll.push(name)
      continue
    }
    report.n++
    if (Math.min(w, h) < (mobile() ? 47.9 : 23.9)) report.small.push([name, w, h])
    if (x < -0.5 || x + w > innerWidth + 0.5 || y < -0.5 || y + h > innerHeight + 0.5)
      report.outside.push(name)
    if (!el.contains(document.elementFromPoint(cx, cy))) report.occluded.push(name)
    if (
      el.scrollWidth > el.clientWidth + 1 ||
      el.querySelector('span')?.scrollWidth > el.querySelector('span')?.clientWidth + 1
    )
      report.clipped.push(name)
  }
  report.unreachable = []
  const positions = $$('*')
    .filter((el) => el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
    .map((el) => [el, el.scrollLeft, el.scrollTop])
  for (const el of els) {
    const r = el.getBoundingClientRect()
    if (
      r.top < 0 ||
      r.bottom > innerHeight ||
      r.left < 0 ||
      r.right > innerWidth ||
      !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    ) {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
      const t = el.getBoundingClientRect()
      if (!el.contains(document.elementFromPoint(t.x + t.width / 2, t.y + t.height / 2)))
        report.unreachable.push(el.dataset.a || el.ariaLabel || el.dataset.tip)
    }
  }
  positions.forEach(([el, x, y]) => {
    el.scrollLeft = x
    el.scrollTop = y
  })
  report.paper = Math.round($('#paper')?.getBoundingClientRect().width || 0)
  return report
}
async function check(p) {
  p.setDefaultTimeout(3000)
  p.on('pageerror', (err) => data.errors.push(err.message))
  p.on('request', (req) => {
    if (/^https?:/.test(req.url())) data.errors.push(req.url())
  })
  const boot = async (width, height) => {
    await p.setViewportSize({ width, height })
    await p.goto(url)
    await p.evaluate(() => document.fonts.ready)
  }
  for (let [width, height] of dimensions) {
    await boot(width, height)
    const item = { width, height }
    for (const test of ['editor', 'font', 'advanced', 'fill', 'layers', 'library']) {
      await p.evaluate((test) => {
        finish()
        if (test === 'library') run('home')
        else if (test !== 'editor') open(test)
      }, test)
      item[test] = await p.evaluate(measure)
    }
    data.viewports.push(item)
  }
  data.zoomProxy = []
  for (const factor of [1, 1.25, 1.5, 2]) {
    await boot(Math.floor(1440 / factor), Math.floor(900 / factor))
    data.zoomProxy.push({ factor, result: await p.evaluate(measure) })
  }
  const button = (a) => p.locator(`[data-a="${a}"]:visible`).first(),
    tap = (a) => button(a).tap(),
    click = (a) => button(a).click()
  const test = async (name, fn) => {
    try {
      await fn()
      data.scenarios.push(name)
    } catch (err) {
      data.errors.push(name + ' ' + err.message.slice(0, 300))
    }
  }
  for (let mode of ['apply', 'cancel', 'Escape'])
    await test('number ' + mode, async () => {
      await boot(390, 844)
      await tap('size')
      await p.locator('input[type=number][data-key=size]').fill('257')
      if (mode === 'Escape') await p.keyboard.press(mode)
      else await tap(mode)
      assert.deepEqual(await p.evaluate(() => [panel, one().size, d.past.length]), [
        '',
        mode === 'apply' ? 257 : 380,
        mode === 'apply' ? 1 : 0,
      ])
    })
  await test('range, font and undo', async () => {
    await boot(390, 844)
    await tap('edit')
    await p.locator('#copy').evaluate((el) => el.setSelectionRange(0, 3))
    await p.waitForTimeout(70)
    await tap('font')
    await tap('families')
    await tap('font:1')
    await tap('back')
    assert.deepEqual(await p.evaluate(() => [range.a, range.b, one().runs[0].style.font]), [0, 3, 'Manrope'])
    await tap('apply')
    await tap('undo')
    assert.equal(await p.evaluate(() => one().runs.length), 0)
  })
  await test('IME viewport, final command, keyboard', async () => {
    await boot(320, 640)
    await tap('edit')
    await p.setViewportSize({ width: 320, height: 345 })
    await p.waitForTimeout(120)
    await tap('apply')
    await p.setViewportSize({ width: 320, height: 640 })
    await p.waitForTimeout(150)
    await p.locator('.strip button:last-child').tap()
    assert.equal(await p.evaluate(() => panel), 'actions')
  })
  await test('focus return and modal boundary', async () => {
    await boot(1280, 720)
    await button('settings').focus()
    await p.keyboard.press('Enter')
    await p.keyboard.press('Shift+Tab')
    assert.equal(await p.evaluate(() => !!document.activeElement.closest('.sheet')), true)
    await p.keyboard.press('Escape')
    assert.equal(await p.evaluate(() => document.activeElement.dataset.a), 'settings')
  })
  await test('font search and keyboard', async () => {
    await boot(1440, 900)
    await p.locator('#query').fill('монт')
    await p.keyboard.press('Enter')
    await p.keyboard.press('Enter')
    assert.equal(await p.evaluate(() => one().font), 'Montserrat')
    await click('category')
    await click('cat:2')
    assert.equal(await p.locator('#results p').count(), 1)
    await click('resetFonts')
    await p.locator('#query').fill('lit')
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Enter')
    assert.equal(await p.evaluate(() => one().font), 'Literata')
  })
  await test('drag resize undo redo and background Delete', async () => {
    await boot(1440, 900)
    const drag = async (selector, x, y) => {
      const box = await p.locator(selector).boundingBox(),
        a = box.x + box.width / 2,
        b = box.y + box.height / 2
      await p.mouse.move(a, b)
      await p.mouse.down()
      await p.mouse.move(a + x, b + y, { steps: 5 })
      await p.mouse.up()
    }
    await drag('[data-id="1"]', 30, 20)
    await drag('[data-corner=se]', 10, 10)
    assert.ok(await p.evaluate(() => one().x > 90 && one().w > 1820))
    await click('undo')
    await click('undo')
    assert.deepEqual(await p.evaluate(() => [one().x, one().w]), [90, 1820])
    await click('redo')
    await click('home')
    await p.keyboard.press('Delete')
    await click('return')
    assert.ok(await p.evaluate(() => one().x > 90 && layers().length === 10))
  })
  await test('lock ancestor and group', async () => {
    await boot(1280, 720)
    await click('lock:10')
    await click('pick:2')
    await p.keyboard.press('Delete')
    assert.ok(await p.evaluate(() => !!by(2)))
    await click('lock:10')
    await click('multi')
    await click('pick:3')
    await click('actions')
    await click('group')
    assert.equal(await p.evaluate(() => kind()), 'group')
  })
  await test('document and library scale', async () => {
    await boot(1280, 720)
    for (let n of [1, 5, 15, 30]) {
      await p.evaluate((n) => run('tabsCount:' + n), n)
      await click('tabs')
      await p.locator('.sheet [data-a="doc:' + (n - 1) + '"]').click()
      assert.equal(await p.evaluate(() => d.n), n - 1)
    }
    for (let n of [1, 12, 50, 200]) {
      await p.evaluate((n) => run('count:' + n), n)
      assert.equal(await p.locator('article').count(), n)
      await p.locator('article').last().locator('button').first().click()
      assert.equal(await p.evaluate(() => d.n), n - 1)
    }
  })
  await test('long layer tree', async () => {
    await boot(390, 844)
    await p.evaluate(() => {
      switchDoc(3)
      choose([119])
    })
    await tap('layers')
    assert.ok(
      await button('pick:119').evaluate((e) => {
        let b = e.getBoundingClientRect()
        return e.contains(document.elementFromPoint(b.x + 12, b.y + 12))
      }),
    )
  })
}
;(async () => {
  const b = await chromium.launch()
  try {
    data.version = b.version()
    await check(await b.newPage({ offline: true, hasTouch: true }))
  } finally {
    await b.close()
  }
  fs.writeFileSync('checks.json', JSON.stringify(data, null, 2) + '\n')
  for (const field of ['unreachable', 'small', 'occluded', 'outside', 'clipped'])
    console.log(
      field,
      [
        ...new Set(
          data.viewports.flatMap((v) =>
            Object.entries(v).flatMap(([k, r]) => r[field]?.map((s) => k + ' ' + s) || []),
          ),
        ),
      ].slice(0, 30),
    )
  console.log(data.scenarios.length, data.errors)
  if (data.errors.length) process.exitCode = 1
})()
