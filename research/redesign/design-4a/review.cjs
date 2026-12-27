const { chromium } = require('playwright'),
  fs = require('fs'),
  { pathToFileURL } = require('url')
process.chdir(__dirname)
;(async () => {
  const b = await chromium.launch()
  try {
    const p = await b.newPage({ viewport: { width: 1440, height: 900 }, offline: true, colorScheme: 'light' })
    p.on('pageerror', (err) => {
      console.error(err)
      process.exitCode = 1
    })
    p.setDefaultTimeout(2500)
    fs.mkdirSync('shots', { recursive: true })
    const open = async (old) => {
      await p.goto(pathToFileURL((old ? '../design-3/' : '') + 'desktop.html').href)
      await p.evaluate(() => document.fonts.ready)
    }
    const act = (a) =>
      p
        .locator('[data-a="' + a + '"]')
        .first()
        .click()
    const key = (k) => p.keyboard.press(k)
    let names = [],
      before = ''
    const shot = async (n) => {
      await p.mouse.move(1, 1)
      await p.waitForTimeout(170)
      if (!before && /menu/i.test(n) && !(await p.locator('.ctx').isVisible())) throw Error(n)
      await p.screenshot({ path: 'shots/' + before + n + '.jpg', quality: 90 })
      const issues = await p.evaluate(() =>
        [
          ...document.querySelectorAll(
            '.sheet,.scroll,.row,.head,header,.work,.segments button span,.library,.channels,.field,.wide span',
          ),
        ]
          .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 2)
          .map(
            (el) => el.className + ':' + el.innerText.slice(0, 20) + ' +' + (el.scrollWidth - el.clientWidth),
          ),
      )
      if (issues.length && !before) console.log(n, issues.slice(0, 4))
      names.push(before + n)
    }
    for (const old of [true, false]) {
      before = old ? 'd3-' : ''
      await open(old)
      await shot('editor')
      await act('fill')
      await shot('sideOrFloat')
      if (!old) {
        await act('paint:gradient')
        await act('moreStop')
        await p.locator('#sv').click({ position: { x: 202, y: 16 } })
        await shot('gradient')
        const h = await p.locator('.sheet>.head').boundingBox()
        await p.mouse.move(h.x + 90, h.y + 24)
        await p.mouse.down()
        await p.mouse.move(112, 117, { steps: 10 })
        await p.mouse.up()
        await shot('moved')
        await act('paint:photo')
        await act('placement:crop')
        await shot('photo')
        await act('paint:none')
        await shot('none')
        await act('paint:solid')
      }
      await key('Escape')
      await act('settings')
      await shot('settings')
      await act(old ? 'mode:popup' : 'mode:side')
      await key('Escape')
      await act('fill')
      await shot('otherMode')
      await key('Escape')
      await act('settings')
      await act('mode:side')
      await key('Escape')
      await act('advanced')
      await shot('type')
      await key('Escape')
      if (old) {
        await act('settings')
        await act('mode:popup')
        await key('Escape')
      }
      await p.locator('[data-a="pick:1"]').click({ button: 'right' })
      await shot('menu')
      await key('Escape')
      await act('settings')
      await act('mode:popup')
      await act('theme:Тёмная')
      await shot('darkSettings')
      await key('Escape')
      await shot('dark')
      await act('settings')
      await act('theme:Светлая')
      await key('Escape')
      await act('home')
      await shot('projects')
      if (!old) {
        await act('settings')
        await act('mode:side')
        await act('theme:Тёмная')
        await key('Escape')
        await shot('darkProjects')
        await act('settings')
        await act('theme:Светлая')
        await key('Escape')
        await p.locator('#search').fill('свет')
        await p.selectOption('#sort', 'az')
        await shot('search')
        await p.locator('#search').fill('')
        await p.selectOption('#sort', 'default')
        await act('new')
        await p.locator('#name').fill('Летняя мастерская')
        await shot('newProject')
        await key('Escape')
      }
      if (!old) {
        await p.locator('.dots').first().click()
        await shot('projectMenu')
        await key('Escape')
      }
      await act('project:1')
      await shot('inside')
      if (old) {
        for (const [i, t] of ['Шаблоны', 'Карточки', 'Ресурсы', 'Версии', 'Параметры'].entries()) {
          await act('section:' + t)
          await shot('section' + i)
        }
      } else {
        for (const [i, t] of ['Шаблоны', 'Карточки', 'Ресурсы', 'Версии', 'Параметры'].entries()) {
          await act('section:' + t)
          await shot('section' + i)
          if (i === 1 || i === 2) {
            await p.locator('.dots').first().click()
            await shot(i === 1 ? 'documentMenu' : 'resourceMenu')
            await key('Escape')
          }
        }
        await act('home')
        await act('project:3')
        await act('section:Параметры')
        await shot('syncError')
        await act('home')
        await act('project:6')
        await shot('empty')
        await act('new')
        await shot('create')
        await key('Escape')
        await act('home')
        await act('project:1')
        await act('doc:3')
        await shot('large')
        await act('home')
        await act('project:1')
        await act('doc:4')
        await act('pick:15')
        await act('fill')
        await act('paint:photo')
        await shot('vector')
        await key('Escape')
        await act('settings')
        await act('mode:popup')
        await key('Escape')
        await act('shapes')
        await act('shape:1')
        await act('fill')
        await act('paint:gradient')
        await p.selectOption('#gradType', { index: 1 })
        await shot('shape')
        await key('Escape')
        await act('pick:1')
        await p.locator('[data-a="pick:2"]').click({ modifiers: ['Shift'] })
        for (const [n, sel] of Object.entries({
          multi: '#viewport',
          group: '[data-a="pick:10"]',
          page: '[data-a="page:1"]',
          object: '[data-id="1"]',
          blank: '#viewport',
        })) {
          if (n === 'multi') {
            await p.locator(sel).focus()
            await key('Shift+F10')
          } else if (n === 'object') {
            await p.locator(sel).focus()
            await key('Shift+F10')
          } else
            await p
              .locator(sel)
              .click({ button: 'right', ...(n === 'blank' ? { position: { x: 12, y: 12 } } : {}) })
          await shot(n + 'Menu')
          await key('Escape')
        }
        await act('background')
        await shot('background')
        await key('Escape')
        await act('settings')
        await act('theme:Тёмная')
        await act('accent:Хвоя')
        await key('Escape')
        await act('pick:1')
        await act('fill')
        await shot('darkTool')
        await key('Escape')
        await act('pick:10')
        await key('Delete')
        await shot('confirm')
        await p.goto(pathToFileURL('desktop.html').href + '#catalog')
        await p.reload()
        await shot('kit')
      }
    }
    fs.writeFileSync('shots.json', JSON.stringify(names, null, 2) + '\n')
  } finally {
    await b.close()
  }
})()
