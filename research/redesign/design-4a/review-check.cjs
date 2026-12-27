const { chromium } = require('playwright')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
process.chdir(__dirname)
;(async () => {
  const b = await chromium.launch()
  try {
    const p = await b.newPage({ offline: true })
    const seen = new Set()
    await p.goto(pathToFileURL('review.html').href)
    const count = await p.locator('option').count()
    assert(count > 10)
    for (let i = 0; i < count; i++) {
      await p.selectOption('select', { index: i })
      const list = await p.evaluate(async () => {
        await Promise.all([...document.images].map((im) => im.decode()))
        return [...document.images].map((im) => im.getAttribute('src').split('/').pop())
      })
      list.forEach((file) => seen.add(file))
      assert.equal(await p.locator('#pair img').count(), 2)
    }
    assert.deepEqual([...seen].sort(), fs.readdirSync('shots').sort())
    await p.click('#zoom')
    assert(await p.locator('#pair.stack').isVisible())
    console.log(count, 'pairs,', seen.size, 'local images')
  } finally {
    await b.close()
  }
})()
