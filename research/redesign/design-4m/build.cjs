// Reproducible isolated offline builder for DESIGN-4M mobile prototype.
// Compiles clean main (a45e694) into:
//   1. mobile.html          — DESIGN-4M skinned isolated mobile prototype
//   2. work/stock-main.html — unskinned isolated main baseline (for exact 3-way comparisons)
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const dir = __dirname;
const mainDir = path.resolve(process.argv[2] || 'E:/Development/kartochnaya');
const read = f => fs.readFileSync(path.join(dir, f), 'utf8');
const data = f => fs.readFileSync(path.resolve(dir, '../design-2', f)).toString('base64');

function resolvePlaywright() {
  try {
    return require('playwright');
  } catch {
    return require(path.join(mainDir, 'node_modules/playwright'));
  }
}

async function encodeSamplePoster() {
  const { chromium } = resolvePlaywright();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    return await page.evaluate(async src => {
      const img = new Image();
      img.src = 'data:image/jpeg;base64,' + src;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 840;
      canvas.getContext('2d').drawImage(img, 0, 0, 840, 840);
      return canvas.toDataURL('image/jpeg', 0.84);
    }, data('art.jpg'));
  } finally {
    await browser.close();
  }
}

function isolateHTML(html) {
  return html
    .replace(/^ +$/gm, '')
    .replaceAll('kartochnaya_local_v1', 'design4m_lab_v1')
    .replace(/(const name\d* = )"kartochnaya-workspace-v1";/, '$1"design4m-workspace";')
    .replace(/\b(localStorage|sessionStorage)\b/g, 'lab_$1')
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data: blob:; img-src data: blob:; worker-src blob:; connect-src data: blob:; base-uri 'none'; form-action 'none'">
<script>
(function(){
  function wrap(store, prefix){
    return {
      getItem: function(k){ return store.getItem(prefix + k); },
      setItem: function(k, v){ return store.setItem(prefix + k, v); },
      removeItem: function(k){ return store.removeItem(prefix + k); },
      clear: function(){
        for(var i = store.length - 1; i >= 0; i--){
          var k = store.key(i);
          if(k && k.indexOf(prefix) === 0) store.removeItem(k);
        }
      }
    };
  }
  try { window.lab_localStorage = wrap(window.localStorage, 'design4m:'); } catch(e){}
  try { window.lab_sessionStorage = wrap(window.sessionStorage, 'design4m:'); } catch(e){}
})();
</script>`);
}

function assertIsolation(html, label) {
  if (!html.includes('design4m_lab_v1')) throw new Error(`${label}: missing design4m_lab_v1`);
  if (html.includes('kartochnaya_local_v1')) throw new Error(`${label}: leaked kartochnaya_local_v1`);
  if (html.includes('serviceWorker.register')) throw new Error(`${label}: leaked serviceWorker.register`);
  if (!html.includes('= "design4m-workspace";') || !html.includes('payload.format === "kartochnaya-workspace-v1"')) {
    throw new Error(`${label}: workspace lock or import format mismatch`);
  }
  if (!html.includes('Content-Security-Policy')) throw new Error(`${label}: missing CSP`);
}

async function build() {
  let mainSha = 'unknown';
  try {
    mainSha = execFileSync('git', ['-C', mainDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch (e) {
    console.warn('Could not read main git SHA:', e.message);
  }
  console.log(`Building DESIGN-4M from main checkout: ${mainDir} (${mainSha.slice(0, 8)})`);

  const { compileHTML } = await import(pathToFileURL(path.join(mainDir, 'scripts/compile-html.mjs')).href);
  const sourceSha = 'a45e694daeb9fe32abec0a777d26ceebe76a5a4e';
  if (mainSha !== sourceSha && mainDir === path.join(dir,'work','base')) {
    // The local archive is exported from the pinned commit, outside the mutable checkout.
    for (const folder of ['src','scripts','tests']) {
      const expected = execFileSync('git',['-C',dir,'ls-tree','--full-tree',sourceSha,folder],{encoding:'utf8'}).trim().split(/\s+/)[2];
      if (!expected) throw new Error('Missing source tree '+folder);
      const files = execFileSync('git',['-C',dir,'ls-tree','--full-tree','-r',sourceSha,folder],{encoding:'utf8'}).trim().split('\n');
      for(const row of files) {
        const [header,file] = row.split('\t');
        const bytes = fs.readFileSync(path.join(mainDir,file));
        const digest = require('node:crypto').createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
        if (digest !== header.split(' ')[2]) {
          const normalized = Buffer.from(bytes.toString('utf8').replaceAll('\r\n','\n'));
          const normalizedDigest = require('node:crypto').createHash('sha1').update('blob '+normalized.length+'\0').update(normalized).digest('hex');
          if (normalizedDigest !== header.split(' ')[2]) throw new Error('Source mismatch '+file);
        }
      }
    }
    mainSha = sourceSha;
  }
  if (mainSha !== sourceSha) throw new Error('Expected C8.2-LIVE-1');
  const poster = await encodeSamplePoster();

  const rawHtml = (await compileHTML(undefined, {
    transformEditor: src => src
      .replace(/^if\('serviceWorker'in navigator.*$/m, '')
      .replace(/\];return d\}\s*function ensureGroupData/, () => `];
   d.elements.splice(1,1,mk('image',{fillType:'image',name:'Скульптура · изображение',w:1080,h:900,imageSrc:'${poster}'}));
   for(const e of d.elements.slice(4,7))e.groupId='label';
   return d}
   function ensureGroupData`)
  })).toString().replace(/const sha = false \? "local\/unknown" : "[a-f0-9]{40}"/, 'const sha = "'+mainSha+'"');

  // 1. Unskinned isolated main baseline for exact 3-way comparisons
  const stockIsolated = isolateHTML(rawHtml);
  assertIsolation(stockIsolated, 'stock-main.html');
  const workDir = path.join(dir, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'stock-main.html'), stockIsolated);

  // 2. DESIGN-4M skinned isolated prototype
  const symbolsCss = require('./symbols.cjs');
  const tokensCss = read('tokens.css');
  const appCss = read('design4m.css') + '\n' + read('r1.css');
  const manrope = ['cyrillic','latin'].map(range =>
    `@font-face{font-family:Manrope;font-weight:200 800;src:url(data:font/woff2;base64,${data('fonts/manrope-'+range+'-wght-normal.woff2')});unicode-range:${range==='latin'?'U+0000-03FF,U+2000-206F,U+20AC':'U+0400-052F'}}`
  ).join('');
  const appJs = read('design4m.js') + '\n' + read('r1.js');
  const fontBase64 = data('icons/symbols.woff2');
  const license = (read('../design-2/icons/LICENSE') + '\n' + read('../design-2/fonts/manrope.txt')).replaceAll('--', '- -');

  const metaScript = `<script>window.__D4M_META__=${JSON.stringify({ mainSha, poster: '__POSTER_OMITTED_USE_DOC__', builtAt: new Date().toISOString() })};</script>`;
  const design4mHtml = stockIsolated
    .replace('</head>', () => `${metaScript}
<style id="d4m-symbols">@font-face{font-family:Symbols;font-style:normal;font-weight:400;font-display:block;src:url(data:font/woff2;base64,${fontBase64}) format('woff2')}</style>
<style id="skin">${manrope}\n${tokensCss}\n${appCss}\n@media (max-width:760px){\n${symbolsCss}\n}</style>
</head>`)
    .replace('</body>', () => `<script id="d4m-script">${appJs}</script>\n<!--\n${license}\n-->\n</body>`);

  assertIsolation(design4mHtml, 'mobile.html');
  fs.writeFileSync(path.join(dir, 'mobile.html'), design4mHtml);

  // Save compact sample poster URL for lab scenario creation (e.g. C8.2 vector-with-photo)
  fs.writeFileSync(path.join(workDir, 'sample-poster.txt'), poster);

  console.log(`OK mobile.html (${(design4mHtml.length / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`OK work/stock-main.html (${(stockIsolated.length / 1024 / 1024).toFixed(2)} MB)`);
}

build().catch(err => {
  console.error(err);
  process.exit(1);
});
