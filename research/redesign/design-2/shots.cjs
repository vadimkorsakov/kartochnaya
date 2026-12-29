const { chromium } = require('playwright'),
  fs = require('fs')
process.chdir(__dirname)
;(async () => {
  let b = await chromium.launch(),
    p = await b.newPage({ offline: true }),
    dir = process.argv[2] || 'shots'
  fs.mkdirSync(dir, { recursive: true })
  p.on('pageerror', console.error)
  async function shot(name, width, height, fn = () => {}) {
    await p.setViewportSize({ width, height })
    await p.goto(require('url').pathToFileURL(process.cwd() + '/index.html').href)
    await p.evaluate(fn)
    await p.evaluate(() => (document.querySelector('#tip').textContent = ''))
    await p.evaluate(() => document.fonts.ready)
    await p.waitForTimeout(140)
    await p.screenshot({ path: `${dir}/${name}.jpg`, quality: 89 })
  }
  await shot('editor', 1440, 900)
  await shot('phone', 390, 844)
  await shot('font', 390, 844, () => open('font'))
  await shot('small', 320, 640, () => open('settings'))
  await shot('library', 1366, 768, () => run('home'))
  if (dir === 'shots') {
    for (let [name, fn] of Object.entries({
      dark: () => {
        appearance = 'Тёмная'
        accent = '#39bdff'
        render()
      },
      blank: () => choose([]),
      shape: () => choose([7]),
      image: () => choose([9]),
      advanced: () => open('advanced'),
      search: () => {
        query = 'ро'
        open('families')
      },
      fill: () => open('fill'),
      fx: () => open('fx'),
      stroke: () => open('stroke'),
      layers: () => {
        switchDoc(3)
        choose([119])
      },
      export: () => open('export'),
      settings: () => open('settings'),
      error: () => run('status:error'),
      conflict: () => run('status:conflict'),
      wide: () => switchDoc(5),
      complex: () => switchDoc(2),
      light: () => switchDoc(1),
      tablet: () => switchDoc(4),
    }))
      await shot(name, name === 'tablet' ? 768 : 1280, name === 'tablet' ? 1024 : 720, fn)
    for (let [name, fn] of Object.entries({
      empty: () => choose([]),
      crop: () => {
        choose([9])
        open('crop')
      },
      shape: () => choose([7]),
      color: () => open('fill'),
      edit: () => open('edit'),
      library: () => run('home'),
      layers: () => open('layers'),
      multi: () => choose([1, 2]),
      series: () => open('pages'),
      export: () => open('export'),
      more: () => open('more'),
      history: () => open('history'),
      docs: () => open('tabs'),
      photo: () => choose([9]),
      group: () => choose([10]),
      stroke: () => open('stroke'),
      spacing: () => open('spacing'),
      format: () => open('advanced'),
      effects: () => open('fx'),
      import: () => open('import'),
      range: () => {
        open('edit')
        range = { a: 0, b: 3 }
        update('fill', '#ceff56')
      },
      dark: () => {
        appearance = 'Тёмная'
        accent = '#ff8228'
        render()
      },
      list: () => open('lists'),
    }))
      await shot('mobile-' + name, 360, 800, fn)
  }
  await b.close()
})()
