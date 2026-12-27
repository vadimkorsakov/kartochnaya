const fs = require('node:fs')
process.chdir(__dirname + '/../design-2')
const read = (f) => fs.readFileSync(f, 'utf8').replaceAll('\r\n', '\n'),
  uri = (f, type = 'font/woff2') => 'data:' + type + ';base64,' + fs.readFileSync(f).toString('base64')
let css = '',
  licenses = read('icons/LICENSE')
for (let file of fs.readdirSync('fonts')) {
  if (file.endsWith('.txt')) {
    licenses += '\n' + read('fonts/' + file)
    continue
  }
  css += `@font-face{font-family:${file.split('-')[0]};font-weight:100 900;src:url(${uri('fonts/' + file)});unicode-range:${file.includes('cyrillic') ? 'U+0400-052F' : 'U+0000-03FF,U+2000-206F,U+20AC'}}`
}
fs.writeFileSync(
  '../design-4a/desktop.html',
  `<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"><title>Карточная · DESIGN-4A · Демо</title>
<style>@font-face{font-family:Symbols;font-weight:100 700;src:url(${uri('icons/symbols.woff2')})}${css}:root{--sample:url(${uri('art.jpg', 'image/jpeg')})}.art{background-image:var(--sample)}
${read('style.css').replaceAll('959px', '559px') + read('../design-3/desktop.css') + read('../design-4a/style.css')}</style><body><main></main><div id="tip" role="tooltip"></div><div id="toast" role="status"></div>
<script>'use strict'
${read('../design-3/model.js')}
${read('../../../src/core/colors.mjs').replace(/^import .*|^export .*/gm, '')}
${['editor', 'panels', 'library', 'projects', 'paint', 'gradient', 'surfaces', 'events'].map((x) => read('../design-4a/' + x + '.js')).join('\n')}
</script><!--${licenses.replaceAll('--', '- -')}--></body></html>`,
)
